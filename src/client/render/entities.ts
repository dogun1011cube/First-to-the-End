/**
 * Entity rendering: placed objects (animated / state frames), players and settlers (appearance
 * sprite sheets with walk/jump/climb/swing/sleep frames, the held item, names and mood emotes), creatures (species sprites, hurt flash,
 * boss scale, health bars), item drops, projectiles, power wires and "no power" warnings, the
 * mining crack overlay and the build cursor/placement ghost. Sprites are pooled by entity id and tinted by the light map. All x
 * coordinates are unwrapped to the copy of the world nearest the camera.
 */
import { raidAlarm as settlementAlarm } from '../../sim/settlement/director';
import { heldTool, type ToolUse } from '../../sim/settlement/stores';
import { planAt, planLayerOf, planList } from '../../sim/settlement/construction';
import { doorMaxHp } from '../../sim/world/doors';
import Phaser from 'phaser';
import type { SimContext } from '../../sim/context';
import type { ObjectState, PlayerState } from '../../sim/state';
import { TS } from '../art/tileart';
import { PF, PLAYER_FH, handOffset, CREATURE_FRAMES } from '../art/sprites';
import type { ArtLibrary } from './art';
import type { LightMap } from './lighting';
import { PixelBuf, hex } from '../art/pixel';
import { bufToCanvas } from './art';
import { canPlaceObject, placementOrigin } from '../../sim/world/objects';
import { canPlaceTileAt } from '../../sim/world/terrain';
import { inReach, tillError } from '../../sim/actor/use';
import { powerLinks } from '../../sim/industry/power';
import { fluidFn, fluidNetworkOf } from '../../sim/industry/fluids';
import { droneList } from '../../sim/industry/drones';
import { conditionHolds } from '../../sim/industry/circuits';
import { ageGrey, ageOf, childScale, stageOf } from '../../sim/settlement/body';
import { caravanAt, caravanGround, routeList } from '../../sim/economy/routes';
import { LIQ_LAVA, LIQ_OIL } from '../../sim/world/constants';
import { beltAt } from '../../sim/world/belts';
import { wrapDx } from '../../sim/world/constants';
import type { NpcState, SettlementState } from '../../sim/settlement/state';

/** Tools that mark things for taking down in plan mode (as in the scene's input). */
const REMOVE_TOOLS: ReadonlySet<string> = new Set(['pickaxe', 'axe', 'shovel', 'drill', 'hammer']);
import { getLang } from '../i18n';

const near = (x: number, ref: number, width: number) => x + width * Math.round((ref - x) / width);

function lightTint(l: [number, number, number], min = 0.12): number {
  const r = Math.max(min, l[0]), g = Math.max(min, l[1]), b = Math.max(min, l[2]);
  return Phaser.Display.Color.GetColor(Math.round(Math.min(1, r) * 255), Math.round(Math.min(1, g) * 255), Math.round(Math.min(1, b) * 255));
}

interface NpcView {
  body: Phaser.GameObjects.Sprite;
  held: Phaser.GameObjects.Image;
  name: Phaser.GameObjects.Text;
  emote: Phaser.GameObjects.Text;
  bar: Phaser.GameObjects.Graphics;
  texKey: string;
  label: string;
  walkPhase: number;
  workPhase: number;
}

/** The tool use behind a task or a job (what a settler would have in hand for it). */
function toolUseFor(task: string, job: string): ToolUse | null {
  if (task === 'guard' || task === 'harvest' || task === 'build') return task === 'harvest' ? 'farm' : task;
  return job === 'farmer' ? 'farm' : job === 'guard' ? 'guard' : job === 'builder' ? 'build' : null;
}

interface PlayerView {
  body: Phaser.GameObjects.Sprite;
  held: Phaser.GameObjects.Image;
  name: Phaser.GameObjects.Text | null;
  texKey: string;
  walkPhase: number;
  lastX: number;
}

export class EntityRenderer {
  private objects = new Map<string, Phaser.GameObjects.Sprite>();
  private creatures = new Map<string, { s: Phaser.GameObjects.Sprite; bar: Phaser.GameObjects.Graphics; phase: number }>();
  private drops = new Map<string, Phaser.GameObjects.Image>();
  private projectiles = new Map<number, Phaser.GameObjects.Image>();
  private players = new Map<string, PlayerView>();
  private npcs = new Map<string, NpcView>();
  private crack: Phaser.GameObjects.Image;
  private cursor: Phaser.GameObjects.Graphics;
  private ghost: Phaser.GameObjects.Image;
  private wires: Phaser.GameObjects.Graphics;
  private warnings: Phaser.GameObjects.Graphics;
  private doorMarks: Phaser.GameObjects.Graphics;
  private planSprites = new Map<string, Phaser.GameObjects.Image>();
  private planMarks: Phaser.GameObjects.Graphics;
  /** Liquid seen in pipes and tank windows. */
  private fluidMarks: Phaser.GameObjects.Graphics;
  /** Drones in flight, drawn where they are (smoothed between simulation steps). */
  private droneMarks: Phaser.GameObjects.Graphics;
  private droneAt = new Map<string, { x: number; y: number }>();
  /** Trade caravans walking between markets (one sprite per route). */
  private caravans = new Map<string, Phaser.GameObjects.Sprite>();
  private seen = new Set<string>();
  time = 0;

  constructor(private readonly scene: Phaser.Scene, private readonly layers: { objects: Phaser.GameObjects.Layer; actors: Phaser.GameObjects.Layer; overlay: Phaser.GameObjects.Layer }, private readonly art: ArtLibrary) {
    // Crack stages texture (4 frames).
    const crackFrames: PixelBuf[] = [];
    for (let s = 0; s < 4; s++) {
      const b = new PixelBuf(TS, TS);
      const c = hex('#0a0a0e', 200);
      const lines = [[[3, 3, 5, 5]], [[3, 3, 5, 5], [5, 5, 7, 4], [3, 3, 1, 2]], [[3, 3, 5, 5], [5, 5, 7, 4], [3, 3, 1, 2], [5, 5, 4, 7], [3, 3, 3, 0]], [[3, 3, 5, 5], [5, 5, 7, 4], [3, 3, 1, 2], [5, 5, 4, 7], [3, 3, 3, 0], [1, 2, 0, 5], [7, 4, 7, 1], [4, 7, 1, 7]]][s]!;
      for (const [x0, y0, x1, y1] of lines) b.line(x0!, y0!, x1!, y1!, c);
      crackFrames.push(b);
    }
    const sheet = new PixelBuf(TS * 4, TS);
    crackFrames.forEach((f, i) => sheet.blit(f, i * TS, 0));
    if (!scene.textures.exists('crack')) {
      const tex = scene.textures.addCanvas('crack', bufToCanvas(sheet))!;
      for (let i = 0; i < 4; i++) tex.add(i, 0, i * TS, 0, TS, TS);
    }
    this.crack = scene.add.image(0, 0, 'crack', 0).setOrigin(0, 0).setVisible(false);
    this.cursor = scene.add.graphics();
    this.ghost = scene.add.image(0, 0, 'px').setOrigin(0, 1).setAlpha(0.55).setVisible(false);
    layers.overlay.add([this.crack, this.ghost, this.cursor]);
    this.wires = scene.add.graphics();
    layers.objects.add(this.wires);
    this.warnings = scene.add.graphics();
    layers.overlay.add(this.warnings);
    this.doorMarks = scene.add.graphics();
    layers.overlay.add(this.doorMarks);
    this.planMarks = scene.add.graphics();
    layers.overlay.add(this.planMarks);
    this.fluidMarks = scene.add.graphics();
    layers.objects.add(this.fluidMarks);
    this.droneMarks = scene.add.graphics();
    layers.actors.add(this.droneMarks);
  }

  /** Sagging wires from poles to what they connect, and a blinking bolt over unpowered machines. */
  private drawPower(ctx: SimContext, refX: number, inView: (x: number, y: number, m?: number) => boolean): void {
    const W = ctx.world.width;
    this.wires.clear();
    this.warnings.clear();
    const anchor = (id: string) => {
      const o = ctx.state.objects[id];
      const d = o && ctx.content.maps.objects.get(o.def);
      if (!o || !d) return null;
      const pole = ctx.content.fn(d.id, 'power')?.role === 'node';
      // Poles: the insulator at the top; machines: the middle of their top edge.
      return { x: near(o.x + d.size[0] / 2, refX, W), y: o.y - d.size[1] + 1 + (pole ? 0.2 : 0.4) };
    };
    for (const [a, b] of powerLinks(ctx)) {
      const p = anchor(a), q = anchor(b);
      if (!p || !q) continue;
      const qx = near(q.x, p.x, W);
      if (!inView(p.x, p.y, 16) && !inView(qx, q.y, 16)) continue;
      const len = Math.hypot(qx - p.x, q.y - p.y);
      const sag = Math.min(2.5, len * 0.12);
      this.wires.lineStyle(1, 0x15171c, 0.9);
      this.wires.beginPath();
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        const x = p.x + (qx - p.x) * t, y = p.y + (q.y - p.y) * t + sag * 4 * t * (1 - t);
        if (i === 0) this.wires.moveTo(x * TS, y * TS);
        else this.wires.lineTo(x * TS, y * TS);
      }
      this.wires.strokePath();
    }
    if (Math.floor(this.time * 2.5) % 2 === 0) return;
    for (const o of Object.values(ctx.state.objects)) {
      if (o.state.powered !== false) continue;
      const d = ctx.content.maps.objects.get(o.def);
      if (!d || ctx.content.fn(d.id, 'power')?.role !== 'sink') continue;
      // Idle machines with no recipe are not "missing" power.
      if (ctx.content.fn(d.id, 'crafter') && !o.state.recipe) continue;
      const x = near(o.x + d.size[0] / 2, refX, W), y = o.y - d.size[1] + 1 - 0.9;
      if (!inView(x, y)) continue;
      const px = x * TS, py = y * TS;
      this.warnings.fillStyle(0x000000, 0.6).fillCircle(px, py, 4);
      this.warnings.fillStyle(0xffd040, 1).fillTriangle(px + 1, py - 3.5, px - 2, py + 0.5, px + 0.5, py + 0.5);
      this.warnings.fillTriangle(px - 0.5, py - 0.5, px + 2, py - 0.5, px - 1, py + 3.5);
    }
  }

  update(ctx: SimContext, dt: number, refX: number, view: { x0: number; y0: number; x1: number; y1: number }, light: LightMap, localId: string, cursor: { x: number; y: number; show: boolean; plan?: boolean }): void {
    this.time += dt;
    const W = ctx.world.width;
    const inView = (x: number, y: number, m = 4) => x > view.x0 - m && x < view.x1 + m && y > view.y0 - m && y < view.y1 + m;
    const me = ctx.state.players[localId];

    // ── objects ──
    this.seen.clear();
    this.doorMarks.clear();
    this.fluidMarks.clear();
    for (const o of Object.values(ctx.state.objects)) {
      const def = ctx.content.maps.objects.get(o.def);
      if (!def) continue;
      const x = near(o.x, refX, W);
      if (!inView(x, o.y, 8)) continue;
      this.seen.add(o.id);
      let s = this.objects.get(o.id);
      const spr = this.art.objectSprite(o.def);
      if (!spr) continue;
      if (!s) {
        s = this.scene.add.sprite(0, 0, `obj:${o.def}`, 0).setOrigin(0, 1);
        this.layers.objects.add(s);
        this.objects.set(o.id, s);
      }
      let frame = 0;
      const st = o.state as { open?: boolean; running?: boolean; status?: string; lit?: boolean; dir?: number; charge?: number };
      const power = ctx.content.fn(o.def, 'power');
      const fluid = fluidFn(ctx, o.def);
      if (fluid && fluid.role !== 'pump' && fluid.role !== 'intake') {
        frame = this.fluidFrame(ctx, o, fluid.role, spr.frames.length, spr.fps);
        this.drawFluid(ctx, o, fluid.role, x, def.size);
      } else if (ctx.content.fn(o.def, 'gate')) {
        // Signal belts: running frames with a green lamp, or the last frame (red lamp) while held.
        frame = conditionHolds(ctx, o) ? Math.floor(this.time / spr.fps) % (spr.frames.length - 1) : spr.frames.length - 1;
      } else if (ctx.content.fn(o.def, 'conveyor')) {
        // Belts run in one phase so the chevrons flow across tile joins.
        frame = Math.floor(this.time / spr.fps) % spr.frames.length;
      } else if (ctx.content.fn(o.def, 'launchpad') || ctx.content.fn(o.def, 'cargopad')) {
        frame = Math.min(spr.frames.length - 1, Number(o.state.rocket ?? 0));
      } else if (power?.role === 'battery') {
        frame = Math.round((Math.min(1, Number(st.charge ?? 0) / (power.store ?? 1))) * (spr.frames.length - 1));
      } else if (spr.frames.length > 1 && power) {
        // Machines and lamps: frame 0 is "off"; the rest loop while running, working or lit.
        if (st.running || st.status === 'working' || st.lit === true) {
          frame = spr.fps > 0 ? 1 + (Math.floor(this.time / spr.fps + o.x * 0.37) % (spr.frames.length - 1)) : 1;
        }
      } else if (spr.fps > 0) frame = Math.floor(this.time / spr.fps + (o.x * 7 + o.y) * 0.37) % spr.frames.length;
      else if (spr.frames.length > 1) frame = st.open || (me?.openObject === o.id) ? 1 : 0;
      s.setFrame(frame);
      s.setFlipX(st.dir === -1);
      s.setPosition(x * TS, (o.y + 1) * TS);
      // A battered door: cracks across it and a health bar over it.
      if (typeof o.state.doorHp === 'number') {
        const f = Math.max(0, Math.min(1, o.state.doorHp / doorMaxHp(ctx, o)));
        const left = x * TS, top = (o.y + 1) * TS - (def.size[1] * TS);
        const g = this.doorMarks;
        g.lineStyle(1, 0x1a1008, 0.85);
        const cracks = Math.ceil((1 - f) * 4);
        for (let i = 0; i < cracks; i++) {
          const cy = top + 6 + i * 9;
          g.lineBetween(left + 1, cy, left + 5, cy + 3).lineBetween(left + 5, cy + 3, left + 3, cy + 6);
        }
        g.fillStyle(0x000000, 0.6).fillRect(left - 3, top - 5, def.size[0] * TS + 6, 3);
        g.fillStyle(f > 0.5 ? 0xd0c040 : 0xe05030, 1).fillRect(left - 2, top - 4, (def.size[0] * TS + 4) * f, 1);
      }
    }
    for (const [id, s] of this.objects) if (!this.seen.has(id)) { s.destroy(); this.objects.delete(id); }
    this.layers.objects.bringToTop(this.fluidMarks);
    this.drawPower(ctx, refX, inView);

    this.drawDrones(ctx, dt, refX, inView);
    this.drawCaravans(ctx, refX, inView, light);

    // ── drops ──
    this.seen.clear();
    for (const d of Object.values(ctx.state.drops)) {
      const x = near(d.x, refX, W);
      if (!inView(x, d.y)) continue;
      this.seen.add(d.id);
      let s = this.drops.get(d.id);
      if (!s) {
        s = this.scene.add.image(0, 0, this.art.iconTexture(d.stack.item)).setOrigin(0.5, 1).setScale(0.6);
        this.layers.actors.add(s);
        this.drops.set(d.id, s);
      }
      // Sit the icon's art (not its transparent margin) on the surface; loose drops hover and bob,
      // items on a belt ride flat on it.
      const pad = this.art.iconPad(d.stack.item) * 0.6;
      const belt = beltAt(ctx, d.x, d.y);
      let lift = belt ? 0 : 1 + (1 + Math.sin(this.time * 3 + d.t)) * 0.7;
      // On a ramp the item climbs from the low end (a tile down) to the high end.
      if (belt && ctx.content.fn(belt.o.def, 'conveyor')?.ramp) {
        const local = Math.max(0, Math.min(1, wrapDx(belt.o.x, d.x, W)));
        lift = -(1 - (belt.dir > 0 ? local : 1 - local)) * TS;
      }
      s.setPosition(x * TS, d.y * TS + pad - lift);
      s.setTint(lightTint(light.sample(x, d.y - 0.5), 0.35));
    }
    for (const [id, s] of this.drops) if (!this.seen.has(id)) { s.destroy(); this.drops.delete(id); }

    // ── creatures ──
    this.seen.clear();
    for (const c of Object.values(ctx.state.creatures)) {
      const x = near(c.x, refX, W);
      if (!inView(x, c.y, 10)) continue;
      this.seen.add(c.id);
      let v = this.creatures.get(c.id);
      if (!v) {
        const tex = this.art.creatureTexture(c.species);
        if (!tex) continue;
        const s = this.scene.add.sprite(0, 0, tex.key, 0).setOrigin(0.5, 1);
        const bar = this.scene.add.graphics();
        this.layers.actors.add([s, bar]);
        v = { s, bar, phase: Math.random() * 4 };
        this.creatures.set(c.id, v);
      }
      const moving = Math.abs(c.vx) > 0.2 || Math.abs(c.vy) > 0.5;
      const sp = ctx.content.maps.species.get(c.species);
      const flying = sp?.body.move === 'fly';
      if (moving || flying) v.phase += dt * (flying ? 10 : 7 + Math.abs(c.vx) * 0.8);
      v.s.setFrame(Math.floor(v.phase) % CREATURE_FRAMES);
      v.s.setPosition(x * TS, c.y * TS + 1);
      v.s.setFlipX(c.facing < 0);
      const hurt = c.ai.hurtAt !== undefined && ctx.now - c.ai.hurtAt < 0.15;
      v.s.setTint(hurt ? 0xff5050 : lightTint(light.sample(x, c.y - 0.5), 0.18));
      v.bar.clear();
      if (c.hp < c.maxHp && c.hp > 0) {
        const w = Math.max(10, v.s.width * 0.8), y = c.y * TS - v.s.height - 4;
        v.bar.fillStyle(0x000000, 0.6).fillRect(x * TS - w / 2 - 1, y - 1, w + 2, 4);
        v.bar.fillStyle(c.boss ? 0xc040ff : 0xe04040, 1).fillRect(x * TS - w / 2, y, w * (c.hp / c.maxHp), 2);
      }
    }
    for (const [id, v] of this.creatures) if (!this.seen.has(id)) { v.s.destroy(); v.bar.destroy(); this.creatures.delete(id); }

    // ── projectiles ──
    const live = new Set<number>();
    for (const pr of ctx.transient.projectiles) {
      live.add(pr.id);
      let s = this.projectiles.get(pr.id);
      if (!s) {
        const tex = pr.item && /arrow|bolt/.test(pr.item) ? 'arrow' : 'glow';
        s = this.scene.add.image(0, 0, tex).setOrigin(0.5, 0.5);
        if (tex === 'glow') s.setScale(0.25).setTint(pr.hostile ? 0xff6030 : 0x60e0ff).setBlendMode(Phaser.BlendModes.ADD);
        this.layers.actors.add(s);
        this.projectiles.set(pr.id, s);
      }
      const px = near(pr.x, refX, W);
      s.setPosition(px * TS, pr.y * TS).setRotation(Math.atan2(pr.vy, pr.vx));
      if (s.blendMode !== Phaser.BlendModes.ADD) s.setTint(lightTint(light.sample(px, pr.y), 0.3));
    }
    for (const [id, s] of this.projectiles) if (!live.has(id)) { s.destroy(); this.projectiles.delete(id); }

    // ── players ──
    this.seen.clear();
    for (const p of Object.values(ctx.state.players)) {
      if (p.online === false) continue;
      this.seen.add(p.id);
      this.drawPlayer(ctx, p, refX, dt, light, p.id === localId);
    }
    for (const [id, v] of this.players) if (!this.seen.has(id)) { v.body.destroy(); v.held.destroy(); v.name?.destroy(); this.players.delete(id); }

    this.drawPlans(ctx, refX, inView);

    // ── settlers and merchants ──
    this.seen.clear();
    const village = ctx.state.ext.settlement as SettlementState | undefined;
    for (const n of Object.values(village?.npcs ?? {})) {
      const x = near(n.x, refX, W);
      if (!inView(x, n.y, 6)) continue;
      this.seen.add(n.id);
      this.drawNpc(ctx, n, x, dt, light);
    }
    for (const [id, v] of this.npcs) if (!this.seen.has(id)) { this.destroyNpc(v); this.npcs.delete(id); }

    // ── mining crack & cursor ──
    const mine = ctx.transient.mining[localId];
    if (mine && mine.progress > 0) {
      const mx = near(mine.x, refX, W);
      this.crack.setVisible(true).setPosition(mx * TS, mine.y * TS).setFrame(Math.min(3, Math.floor(mine.progress * 4)));
    } else this.crack.setVisible(false);
    this.drawCursor(ctx, me, refX, cursor);
  }

  private drawPlayer(ctx: SimContext, p: PlayerState, refX: number, dt: number, light: LightMap, local: boolean): void {
    const key = this.art.playerTexture(p.identity.appearance);
    let v = this.players.get(p.id);
    if (!v || v.texKey !== key) {
      v?.body.destroy(); v?.held.destroy(); v?.name?.destroy();
      const body = this.scene.add.sprite(0, 0, key, 0).setOrigin(0.5, 1);
      const held = this.scene.add.image(0, 0, 'px').setVisible(false);
      const name = local ? null : this.scene.add.text(0, 0, p.identity.name, { fontFamily: 'sans-serif', fontSize: '8px', color: '#ffffff', stroke: '#000000', strokeThickness: 2 }).setOrigin(0.5, 1).setResolution(4);
      this.layers.actors.add([body, held]);
      if (name) this.layers.overlay.add(name);
      v = { body, held, name, texKey: key, walkPhase: 0, lastX: p.location.x };
      this.players.set(p.id, v);
    }
    const W = ctx.world.width;
    const x = near(p.location.x, refX, W), y = p.location.y;
    const m = ctx.transient.motion[p.id];
    let frame: number = PF.idle;
    const moved = Math.abs(((p.location.x - v.lastX + W * 1.5) % W) - W / 2);
    v.lastX = p.location.x;
    if (!p.status.alive) frame = PF.dead;
    else if (m && m.swing > 0) {
      const t = 1 - Math.min(1, m.swing / 0.3);
      frame = PF.swing0 + Math.min(PF.swingN - 1, Math.floor(t * PF.swingN));
    } else if (m?.mode === 'climb') {
      v.walkPhase += Math.abs(m.vy) * dt * 0.8;
      frame = Math.floor(v.walkPhase) % 2 ? PF.climb1 : PF.climb0;
    } else if (m?.mode === 'float') frame = PF.jump;
    else if (m && !m.grounded && !m.inLiquid) frame = m.vy < 0 ? PF.jump : PF.fall;
    else if (moved > 0.01) {
      v.walkPhase += moved * 1.6;
      frame = PF.walk0 + (Math.floor(v.walkPhase) % 6);
    }
    v.body.setFrame(frame).setPosition(x * TS, y * TS + 1).setFlipX(p.location.facing < 0);
    const iframes = m && m.iframes > 0 && Math.floor(this.time * 20) % 2 === 0;
    v.body.setAlpha(iframes ? 0.5 : 1);
    v.body.setTint(lightTint(light.sample(x, y - 1.4), local ? 0.3 : 0.24));
    // Held item.
    const inv = ctx.state.inventories[p.inventoryId];
    const stack = p.status.alive ? inv?.slots[p.selected] : null;
    if (stack) {
      v.held.setTexture(this.art.iconTexture(stack.item)).setVisible(true);
      const [hx, hy] = handOffset(frame);
      const dir = p.location.facing;
      const px = x * TS + (hx - 8) * dir, py = y * TS - PLAYER_FH + hy + 1 - (p.identity.appearance.height ?? 0);
      const def = ctx.content.maps.items.get(stack.item);
      const tool = def?.tool || (def?.weapon && def.weapon.kind === 'melee');
      let rot = 0;
      if (frame >= PF.swing0 && frame < PF.swing0 + PF.swingN) rot = (-2.0 + (frame - PF.swing0) * 1.1) * dir;
      else if (tool) rot = -0.6 * dir;
      v.held.setPosition(px, py).setScale(tool ? 0.75 : 0.55).setFlipX(dir < 0).setRotation(rot).setOrigin(dir > 0 ? 0.25 : 0.75, 0.75);
      v.held.setTint(lightTint(light.sample(x, y - 1.4), local ? 0.3 : 0.24));
    } else v.held.setVisible(false);
    if (v.name) v.name.setPosition(x * TS, y * TS - PLAYER_FH - 2);
  }

  private destroyNpc(v: NpcView): void {
    v.body.destroy(); v.held.destroy(); v.name.destroy(); v.emote.destroy(); v.bar.destroy();
  }

  private drawNpc(ctx: SimContext, n: NpcState, x: number, dt: number, light: LightMap): void {
    // Hair greys with the years; elders get lines under the eyes.
    const age = ageOf(ctx, n);
    const key = this.art.playerTexture({ ...n.appearance, grey: Math.max(n.appearance.grey ?? 0, ageGrey(age)) }, { elder: stageOf(age) === 'elder' });
    let v = this.npcs.get(n.id);
    const label = (getLang() === 'ko' ? n.name.ko : n.name.en) + (n.role === 'merchant' ? ' ⚖' : n.role === 'visitor' ? ' ✧' : n.role === 'villager' ? ' ⌂' : n.partner ? ' ♥' : '');
    const labelColor = n.role === 'merchant' ? '#ffd36a' : n.role === 'visitor' ? '#a8f0b8' : n.role === 'villager' ? '#f0c890' : '#e8f0ff';
    if (!v || v.texKey !== key) {
      if (v) this.destroyNpc(v);
      const body = this.scene.add.sprite(0, 0, key, 0).setOrigin(0.5, 1);
      const held = this.scene.add.image(0, 0, 'px').setVisible(false);
      const style = { fontFamily: 'sans-serif', fontSize: '8px', color: labelColor, stroke: '#000000', strokeThickness: 2 };
      const name = this.scene.add.text(0, 0, label, style).setOrigin(0.5, 1).setResolution(4);
      const emote = this.scene.add.text(0, 0, '', { ...style, fontSize: '9px', color: '#ffffff' }).setOrigin(0.5, 1).setResolution(4);
      const bar = this.scene.add.graphics();
      this.layers.actors.add([body, held]);
      this.layers.overlay.add([name, emote, bar]);
      v = { body, held, name, emote, bar, texKey: key, label, walkPhase: 0, workPhase: 0 };
      this.npcs.set(n.id, v);
    }
    if (v.label !== label) { v.name.setText(label).setColor(labelColor); v.label = label; }
    const t = n.task;
    const sleeping = t.kind === 'sleep';
    const working = (t.kind === 'harvest' || t.kind === 'deliver' || t.kind === 'build') && (t.progress ?? 0) > 0
      || t.kind === 'guard' && !!t.target && Math.abs(wrapDx(n.x, t.x, ctx.world.width)) < 2.2;
    let frame: number = PF.idle;
    if (sleeping) frame = PF.dead;
    else if (working) {
      v.workPhase += dt * 9;
      frame = PF.swing0 + (Math.floor(v.workPhase) % PF.swingN);
    } else if (t.kind === 'party' && Math.abs(n.vx) < 0.3) frame = Math.floor(this.time * 3 + (n.id.charCodeAt(n.id.length - 1) % 3)) % 2 ? PF.jump : PF.idle; // dancing
    else if (n.vy < -1.5) frame = PF.jump;
    else if (n.vy > 3) frame = PF.fall;
    else if (Math.abs(n.vx) > 0.3) {
      v.walkPhase += Math.abs(n.vx) * dt * 1.6;
      frame = PF.walk0 + (Math.floor(v.walkPhase) % 6);
    }
    const y = n.y;
    // Children are drawn smaller, growing towards full size as they come of age.
    const scale = n.child ? childScale(age) : 1;
    // Lying in bed: the sprite rests lower so the body sits on the mattress.
    v.body.setFrame(frame).setPosition(x * TS, y * TS + 1 + (sleeping ? 3 : 0)).setFlipX(n.facing < 0).setScale(scale);
    const hurt = n.hurtAt !== undefined && ctx.now - n.hurtAt < 0.15;
    const tint = lightTint(light.sample(x, y - 1.4), 0.24);
    v.body.setTint(hurt ? 0xff5050 : tint);
    // Held item: the real tool for the work in hand (from the stores), else the first thing carried.
    const inv = ctx.state.inventories[n.inventoryId];
    const use = n.role === 'settler' ? toolUseFor(t.kind, n.job) : null;
    // A guard with a bow shows the bow.
    const toolSlot = use === 'guard' ? heldTool(ctx, n, 'shoot')?.slot ?? heldTool(ctx, n, use)?.slot : use ? heldTool(ctx, n, use)?.slot : undefined;
    const tool = toolSlot !== undefined ? inv?.slots[toolSlot]?.item : undefined;
    const toolTask = t.kind === 'guard' || t.kind === 'harvest' || t.kind === 'build';
    const carried = toolTask && tool ? tool : inv?.slots.find((s) => s)?.item;
    const item = sleeping || n.child ? undefined : carried;
    if (item && ctx.content.maps.items.has(item)) {
      v.held.setTexture(this.art.iconTexture(item)).setVisible(true);
      const [hx, hy] = handOffset(frame);
      const dir = n.facing;
      const asTool = item === tool;
      let rot = asTool ? -0.6 * dir : 0;
      if (frame >= PF.swing0 && frame < PF.swing0 + PF.swingN) rot = (-2.0 + (frame - PF.swing0) * 1.1) * dir;
      v.held.setPosition(x * TS + (hx - 8) * dir, y * TS - PLAYER_FH + hy + 1 - (n.appearance.height ?? 0)).setScale(asTool ? 0.7 : 0.5).setFlipX(dir < 0).setRotation(rot).setOrigin(dir > 0 ? 0.25 : 0.75, 0.75).setTint(tint);
    } else v.held.setVisible(false);
    // Name, mood/emote and health.
    const top = y * TS - PLAYER_FH * scale - 2 + (sleeping ? 10 * scale : 0);
    v.name.setPosition(x * TS, top);
    let emote = '';
    if (sleeping) emote = Math.floor(this.time * 1.5) % 2 ? 'z Z' : 'Z z';
    else if (t.kind === 'flee') emote = '!';
    else if (t.kind === 'brawl') emote = Math.floor(this.time * 3) % 2 ? '✊' : '💢';
    else if (t.kind === 'chat') emote = Math.floor(this.time * 2) % 2 ? '…' : '♪';
    else if (t.kind === 'party') emote = Math.floor(this.time * 2) % 2 ? '♪' : '♫';
    else if (t.kind === 'shelter') emote = '⌂';
    else if (t.kind === 'guard' && !t.target && settlementAlarm(ctx)) emote = '⚔';
    else if (t.kind === 'eat' && (t.progress ?? 0) > 0) emote = '♨';
    else if ((n.sickUntil ?? 0) > ctx.now) emote = '✚';
    else if (n.leaving && n.role === 'settler') emote = '☁';
    else if (n.role === 'settler' && n.mood < 25) emote = '☹';
    v.emote.setText(emote).setPosition(x * TS, top - 9).setVisible(!!emote);
    v.bar.clear();
    if (n.hp < n.maxHp && n.hp > 0) {
      const w = 14;
      v.bar.fillStyle(0x000000, 0.6).fillRect(x * TS - w / 2 - 1, top + 1, w + 2, 4);
      v.bar.fillStyle(0x50d050, 1).fillRect(x * TS - w / 2, top + 2, w * (n.hp / n.maxHp), 2);
    }
  }

  /** Pipes pick the frame for the sides they join; outlets show open/closed; sprinklers spray while watering. */
  private fluidFrame(ctx: SimContext, o: ObjectState, role: string, n: number, fps: number): number {
    if (role === 'pipe') {
      let mask = 0;
      const sides: Array<[number, number, number]> = [[0, -1, 1], [1, 0, 2], [0, 1, 4], [-1, 0, 8]];
      for (const [dx, dy, bit] of sides) {
        const nb = ctx.world.objectAt(o.x + dx, o.y + dy);
        if (nb && nb.id !== o.id && fluidFn(ctx, nb.def)) mask |= bit;
      }
      return mask % n;
    }
    if (role === 'outlet') return o.state.closed ? 0 : 1;
    if (role === 'sprinkler' && o.state.watering && fps > 0) return 1 + (Math.floor(this.time / fps + o.x * 0.37) % (n - 1));
    return 0;
  }

  /** Caravans on trade routes, walking the ground where their route puts them (see economy/routes caravanAt). */
  private drawCaravans(ctx: SimContext, refX: number, inView: (x: number, y: number, m?: number) => boolean, light: LightMap): void {
    const live = new Set<string>();
    const routes = ctx.state.ext.trade ? routeList(ctx) : [];
    const W = ctx.world.width;
    for (const r of routes) {
      const at = caravanAt(ctx, r);
      // Resting at either end (just arrived or about to leave): the stall is there, no need to draw.
      if (!at || at.progress <= 0.002 || at.progress >= 0.998) continue;
      const x = near(at.x, refX, W);
      const ground = caravanGround(ctx, at.x);
      if (!ground || !inView(x, ground.y, 4)) continue;
      const gy = ground.y, wet = ground.wet;
      live.add(r.id);
      let s = this.caravans.get(r.id);
      if (!s) {
        const tex = this.art.caravanTexture();
        s = this.scene.add.sprite(0, 0, tex.key, 0).setOrigin(0.5, 1);
        this.layers.actors.add(s);
        this.caravans.set(r.id, s);
      }
      // Over open water the caravan crosses on a raft (frames 4..7), riding a little low. Halted by
      // an ambush, it stands on one frame.
      const fps = this.art.caravanTexture().fps;
      const step = r.halt !== undefined ? 0 : Math.floor(this.time / fps) % 4;
      s.setFrame(step + (wet ? 4 : 0)).setFlipX(at.dir < 0)
        .setPosition(Math.round(x * TS), gy * TS + (wet ? 3 : 1))
        .setTint(lightTint(light.sample(x, gy - 1), 0.2));
    }
    for (const [id, s] of this.caravans) if (!live.has(id)) { s.destroy(); this.caravans.delete(id); }
  }

  private drawDrones(ctx: SimContext, dt: number, refX: number, inView: (x: number, y: number, m?: number) => boolean): void {
    drawDronesImpl({ g: this.droneMarks, at: this.droneAt, time: this.time }, ctx, dt, refX, inView);
  }

  /** Liquid in a pipe's bore and a tank's window (the tank shows how full its whole network is). */
  private drawFluid(ctx: SimContext, o: ObjectState, role: string, x: number, size: [number, number]): void {
    const liq = Number(o.state.liq ?? 0);
    if (liq <= 0 && role !== 'tank') return;
    const color = liquidColor(Number(o.state.liqType));
    const g = this.fluidMarks;
    const left = x * TS, bottom = (o.y + 1) * TS;
    if (role === 'pipe') {
      const f = fluidFn(ctx, o.def)!;
      g.fillStyle(color, 0.45 + 0.55 * Math.min(1, liq / f.capacity));
      g.fillRect(left + 3, bottom - 5, 2, 2);
      const mask = this.fluidFrame(ctx, o, 'pipe', 16, 0);
      if (mask & 1) g.fillRect(left + 3, bottom - 8, 2, 3);
      if (mask & 4) g.fillRect(left + 3, bottom - 3, 2, 3);
      if (mask & 2) g.fillRect(left + 5, bottom - 5, 3, 2);
      if (mask & 8) g.fillRect(left, bottom - 5, 3, 2);
    } else if (role === 'tank') {
      const n = fluidNetworkOf(ctx, o.id);
      const frac = n && n.capacity > 0 ? Math.min(1, n.amount / n.capacity) : 0;
      // Window: x 5..W-6, y 5..H-7 in the sprite (see the tank painter).
      const wx = left + 5, ww = size[0] * TS - 10, wTop = bottom - size[1] * TS + 5, wh = size[1] * TS - 11;
      const fh = Math.round(wh * frac);
      if (fh > 0) {
        g.fillStyle(liquidColor(Number(n?.type)), 0.9).fillRect(wx, wTop + wh - fh, ww, fh);
        g.fillStyle(0xffffff, 0.35).fillRect(wx, wTop + wh - fh, ww, 1);
      }
    }
  }

  /**
   * Construction plans as blueprints: the item's look, faded and tinted, in a frame whose colour says
   * how it stands (blue: ready for a builder, amber: waiting for material, grey: waiting for support).
   * Removal plans are a red frame crossed out over what is to come down.
   */
  private drawPlans(ctx: SimContext, refX: number, inView: (x: number, y: number, m?: number) => boolean): void {
    const W = ctx.world.width;
    const g = this.planMarks;
    g.clear();
    const live = new Set<string>();
    for (const pl of planList(ctx)) {
      const px = near(pl.x, refX, W);
      if (!inView(px, pl.y, 6)) continue;
      if (pl.remove) {
        const od = pl.layer === 'obj' ? ctx.content.maps.objects.get(pl.item) : undefined;
        const [w, h] = od?.size ?? [1, 1];
        const x0 = px * TS + 0.5, y0 = (pl.y - h + 1) * TS + 0.5, ww = w * TS - 1, hh = h * TS - 1;
        const a = pl.layer === 'bg' ? 0.55 : 0.9;
        g.fillStyle(0xff5a4a, pl.layer === 'bg' ? 0.08 : 0.16).fillRect(x0, y0, ww, hh);
        g.lineStyle(1, 0xff5a4a, a).strokeRect(x0, y0, ww, hh);
        g.lineBetween(x0, y0, x0 + ww, y0 + hh).lineBetween(x0 + ww, y0, x0, y0 + hh);
        continue;
      }
      const color = !pl.blocked ? 0x7fb0ff : pl.blocked === 'no_material' ? 0xffb050 : 0x9a9aa6;
      let img = this.planSprites.get(pl.id);
      if (!img) {
        img = this.scene.add.image(0, 0, 'px').setOrigin(0, 1);
        this.layers.overlay.add(img);
        this.planSprites.set(pl.id, img);
      }
      live.add(pl.id);
      const od = pl.layer === 'obj' ? ctx.content.maps.objects.get(ctx.content.maps.items.get(pl.item)?.place?.object ?? '') : undefined;
      if (od && this.art.objectSprite(od.id)) {
        const [w, h] = od.size;
        img.setTexture(`obj:${od.id}`, 0).setDisplaySize(w * TS, h * TS).setPosition(px * TS, (pl.y + 1) * TS).setAlpha(0.4).setTint(color);
        g.lineStyle(1, color, 0.85).strokeRect(px * TS + 0.5, (pl.y - h + 1) * TS + 0.5, w * TS - 1, h * TS - 1);
      } else {
        img.setTexture(this.art.iconTexture(pl.item)).setDisplaySize(TS, TS).setPosition(px * TS, (pl.y + 1) * TS).setAlpha(pl.layer === 'bg' ? 0.25 : 0.45).setTint(color);
        g.lineStyle(1, color, pl.layer === 'bg' ? 0.45 : 0.85).strokeRect(px * TS + 0.5, pl.y * TS + 0.5, TS - 1, TS - 1);
      }
    }
    for (const [id, img] of this.planSprites) if (!live.has(id)) { img.destroy(); this.planSprites.delete(id); }
  }

  private drawCursor(ctx: SimContext, me: PlayerState | undefined, refX: number, cur: { x: number; y: number; show: boolean; plan?: boolean }): void {
    this.cursor.clear();
    this.ghost.setVisible(false);
    if (!me || !me.status.alive || !cur.show) return;
    const W = ctx.world.width;
    const tx = Math.floor(cur.x), ty = Math.floor(cur.y);
    const wx = ctx.world.wrap(tx);
    const reach = inReach(ctx, me, wx, ty);
    const stack = ctx.state.inventories[me.inventoryId]?.slots[me.selected];
    const def = stack ? ctx.content.maps.items.get(stack.item) : undefined;
    const vx = near(tx, refX, W);
    const removeTool = cur.plan && def?.tool && REMOVE_TOOLS.has(def.tool.type) && !(stack && planLayerOf(ctx, stack.item));
    if (removeTool) {
      // Plan mode with a digging tool: outline what a click would mark for taking down.
      const back = def!.tool!.type === 'hammer';
      const o = back ? undefined : ctx.world.objectAt(wx, ty);
      const od = o ? ctx.content.maps.objects.get(o.def) : undefined;
      const has = back ? ctx.world.tiles.bg(wx, ty) !== 0 : !!o || ctx.world.tiles.fg(wx, ty) !== 0;
      const [w, h] = od?.size ?? [1, 1];
      const bx = o ? near(o.x, refX, W) : vx, by = o ? o.y : ty;
      this.cursor.lineStyle(1, has ? 0xff6a5a : 0x9a9aa6, 0.95).strokeRect(bx * TS + 0.5, (by - h + 1) * TS + 0.5, w * TS - 1, h * TS - 1);
      return;
    }
    if (cur.plan && stack && planLayerOf(ctx, stack.item)) {
      // Plan mode: the blueprint goes where the item would, reach aside (builders do the walking).
      const layer = planLayerOf(ctx, stack.item)!;
      const od = layer === 'obj' ? ctx.content.maps.objects.get(def!.place!.object!) : undefined;
      if (od && this.art.objectSprite(od.id)) {
        const o = placementOrigin(od, ctx.world.wrap(cur.x), cur.y);
        const free = !Array.from({ length: od.size[0] * od.size[1] }, (_, i) => [o.x + (i % od.size[0]), o.y - Math.floor(i / od.size[0])])
          .some(([cx, cy]) => planAt(ctx, cx!, cy!, false) || ctx.world.tiles.fg(ctx.world.wrap(cx!), cy!) !== 0 && ctx.world.solidAt(ctx.world.wrap(cx!), cy!) || ctx.world.objectAt(ctx.world.wrap(cx!), cy!));
        this.ghost.setTexture(`obj:${od.id}`, 0).setVisible(true).setFlipX(false).setPosition(near(o.x, refX, W) * TS, (o.y + 1) * TS).setTint(free ? 0x80b0ff : 0xff6060);
        return;
      }
      const taken = layer === 'bg' ? ctx.world.tiles.bg(wx, ty) !== 0 || !!planAt(ctx, wx, ty, true) : ctx.world.solidAt(wx, ty) || !!ctx.world.objectAt(wx, ty) || !!planAt(ctx, wx, ty, false);
      this.cursor.lineStyle(1, taken ? 0xff6a6a : 0x80b0ff, 0.95).strokeRect(vx * TS + 0.5, ty * TS + 0.5, TS - 1, TS - 1);
      return;
    }
    if (def?.place && !def.tool) {
      if (def.place.object) {
        const od = ctx.content.maps.objects.get(def.place.object);
        const spr = od && this.art.objectSprite(od.id);
        if (od && spr) {
          const o = placementOrigin(od, ctx.world.wrap(cur.x), cur.y);
          const ok = reach && !canPlaceObject(ctx, od, o.x, o.y);
          const gx = near(o.x, refX, W);
          // Belts and inserters face the way the player aims (see the placement listener).
          const directional = !!(ctx.content.fn(od.id, 'conveyor') || ctx.content.fn(od.id, 'inserter'));
          const left = directional && wrapDx(me.location.x, cur.x + 0.5, W) < -0.3;
          this.ghost.setTexture(`obj:${od.id}`, 0).setVisible(true).setFlipX(left).setPosition(gx * TS, (o.y + 1) * TS).setTint(ok ? 0xb0ffb0 : 0xff6060);
          return;
        }
      }
      if (def.place.tile) {
        const ti = ctx.world.reg.tileIndex.get(def.place.tile) ?? 0;
        const ok = reach && !canPlaceTileAt(ctx, ti, wx, ty);
        this.cursor.lineStyle(1, ok ? 0x9cff9c : 0xff6a6a, 0.9).strokeRect(vx * TS + 0.5, ty * TS + 0.5, TS - 1, TS - 1);
        return;
      }
    }
    if (def?.tool?.type === 'hoe' && reach && !tillError(ctx, wx, ty)) {
      this.cursor.lineStyle(1, 0x9cff9c, 0.9).strokeRect(vx * TS + 0.5, ty * TS + 0.5, TS - 1, TS - 1);
      return;
    }
    const fg = ctx.world.tiles.fg(wx, ty);
    const solidish = fg !== 0 || ctx.world.objectAt(wx, ty) !== undefined || ctx.world.tiles.bg(wx, ty) !== 0;
    this.cursor.lineStyle(1, !reach ? 0xff6a6a : solidish ? 0xffffff : 0xffffff, reach ? (solidish ? 0.85 : 0.35) : 0.5).strokeRect(vx * TS + 0.5, ty * TS + 0.5, TS - 1, TS - 1);
  }

  destroy(): void {
    for (const s of this.objects.values()) s.destroy();
    for (const v of this.creatures.values()) { v.s.destroy(); v.bar.destroy(); }
    for (const s of this.drops.values()) s.destroy();
    for (const s of this.projectiles.values()) s.destroy();
    for (const v of this.players.values()) { v.body.destroy(); v.held.destroy(); v.name?.destroy(); }
    for (const v of this.npcs.values()) this.destroyNpc(v);
    this.objects.clear(); this.creatures.clear(); this.drops.clear(); this.projectiles.clear(); this.players.clear(); this.npcs.clear();
    this.crack.destroy(); this.cursor.destroy(); this.ghost.destroy(); this.planMarks.destroy(); this.fluidMarks.destroy();
    for (const img of this.planSprites.values()) img.destroy();
    this.planSprites.clear();
  }

  /** Sprite of the local player (camera follow target). */
  playerSprite(id: string): Phaser.GameObjects.Sprite | null {
    return this.players.get(id)?.body ?? null;
  }
}

/** Draw drones (body, blinking rotors and what they carry), easing toward their simulated positions. */
function drawDronesImpl(r: { g: Phaser.GameObjects.Graphics; at: Map<string, { x: number; y: number }>; time: number }, ctx: SimContext, dt: number, refX: number, inView: (x: number, y: number, m?: number) => boolean): void {
  const g = r.g;
  g.clear();
  const W = ctx.world.width;
  const k = 1 - Math.exp(-dt * 12);
  const live = new Set<string>();
  for (const [portId, list] of Object.entries(droneList(ctx))) {
    list.forEach((d, i) => {
      const key = `${portId}:${i}`;
      live.add(key);
      const tx = near(d.x, refX, W);
      let p = r.at.get(key);
      if (!p || Math.abs(p.x - tx) > 30 || Math.abs(p.y - d.y) > 30) { p = { x: tx, y: d.y }; r.at.set(key, p); }
      p.x += (tx - p.x) * k;
      p.y += (d.y - p.y) * k;
      if (d.s === 'idle' || !inView(p.x, p.y, 2)) return;
      const px = Math.round(p.x * TS), py = Math.round(p.y * TS) - 4;
      g.fillStyle(0x1e2228, 1).fillRect(px - 2, py, 5, 2);
      g.fillStyle(0x6ac0e0, 1).fillRect(px - 1, py, 3, 1);
      const blink = Math.floor(r.time * 16 + i) % 2 === 0;
      g.fillStyle(0xdde4ee, blink ? 0.9 : 0.4).fillRect(px - 3, py - 1, 3, 1).fillRect(px + 1, py - 1, 3, 1);
      // Battery light: green, amber when low, blinking red when flat.
      const e = d.e ?? 1;
      const lamp = e > 0.4 ? 0x6ad070 : e > 0 ? 0xe0b040 : 0xe04040;
      if (e > 0 || Math.floor(r.time * 4) % 2 === 0) g.fillStyle(lamp, 1).fillRect(px + 2, py + 1, 1, 1);
      const held = ctx.state.inventories[d.inv]?.slots[0];
      if (held) {
        const col = ctx.content.maps.items.get(held.item)?.color ?? '#c0a080';
        g.fillStyle(Phaser.Display.Color.HexStringToColor(col).color, 1).fillRect(px - 1, py + 2, 3, 2);
      }
    });
  }
  for (const key of [...r.at.keys()]) if (!live.has(key)) r.at.delete(key);
}

/**
 * The row a walker at column x stands on: the first solid tile or liquid surface found going down
 * from a little above the terrain's surface line (loaded chunks only — callers draw only in view).
 */
/** Fill colour of a liquid in tanks and pipes. */
function liquidColor(type: number): number {
  return type === LIQ_LAVA ? 0xff7a28 : type === LIQ_OIL ? 0x5a4630 : 0x3a8ae8;
}
