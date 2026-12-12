/**
 * The world scene: draws a Session's world with three cameras (unzoomed sky backdrop, zoomed
 * pixel-art world, unzoomed screen effects), turns mouse/keyboard into simulation commands,
 * follows the player across the horizontally wrapping world, and turns simulation events into
 * particles, floating text and sounds. The DOM UI talks to it through a few hooks.
 *
 * The scene lives for the whole page; worlds are swapped with attach()/detach(), which create and
 * destroy the per-world renderers (and their textures).
 */
import Phaser from 'phaser';
import { ArtLibrary, setIconProvider } from '../render/art';
import { ChunkRenderer } from '../render/chunks';
import { LightMap, type LightSource } from '../render/lighting';
import { SkyRenderer } from '../render/sky';
import { EntityRenderer } from '../render/entities';
import { Effects } from '../render/effects';
import { TS } from '../art/tileart';
import { hex, type RGBA } from '../art/pixel';
import { input, type Action } from './input';
import { audio } from '../audio';
import type { Session } from './session';
import { autoZoom, saveSettings, type ClientSettings } from '../settings';
import { hashString } from '../../core/rng';
import { clamp } from '../../core/math';
import { WORLD_HEIGHT } from '../../sim/world/constants';
import { daylight, dayFraction, precipitationAt, sunElevation, WEATHER, weatherAt, windAt } from '../../sim/world/weather';
import { HOTBAR } from '../../sim/state';
import { noticeText } from '../ui/format';
import type { SimContext } from '../../sim/context';
import type { PlayerState } from '../../sim/state';
import { WorldgenStreamer } from './worldgen';
import type { ModPack } from '../../sim/content/types';
import { planLayerOf } from '../../sim/settlement/construction';

/** Tools that mark things for taking down in plan mode (a hammer marks back walls). */
const REMOVE_TOOLS: ReadonlySet<string> = new Set(['pickaxe', 'axe', 'shovel', 'drill', 'hammer']);

const near = (x: number, ref: number, width: number) => x + width * Math.round((ref - x) / width);

export interface Diagnostics {
  fps: number;
  simMs: number;
  chunkViews: number;
  chunkMs: number;
  redraws: number;
  loadedChunks: number;
  generated: number;
  /** Of `generated`, chunks whose generation ran in the worldgen worker. */
  genWorker: number;
  /** Worker requests outstanding, pregenerated chunks waiting, mean worker ms per chunk. */
  genQueue: number;
  genWaiting: number;
  genMs: number;
  genState: string;
  lightMs: number;
  creatures: number;
  drops: number;
  objects: number;
  x: number;
  y: number;
  biome: string;
}

export class WorldScene extends Phaser.Scene {
  art: ArtLibrary | null = null;
  session: Session | null = null;
  settings!: ClientSettings;
  private bgCam!: Phaser.Cameras.Scene2D.Camera;
  private worldCam!: Phaser.Cameras.Scene2D.Camera;
  private fxCam!: Phaser.Cameras.Scene2D.Camera;
  private L!: {
    bg: Phaser.GameObjects.Layer; chunks: Phaser.GameObjects.Layer; objects: Phaser.GameObjects.Layer; actors: Phaser.GameObjects.Layer;
    worldFx: Phaser.GameObjects.Layer; light: Phaser.GameObjects.Layer; overlay: Phaser.GameObjects.Layer; screen: Phaser.GameObjects.Layer;
  };
  private chunks: ChunkRenderer | null = null;
  private light: LightMap | null = null;
  private sky: SkyRenderer | null = null;
  private entities: EntityRenderer | null = null;
  effects: Effects | null = null;
  private worldgen: WorldgenStreamer | null = null;
  private unsub: Array<() => void> = [];
  /** Camera center in tiles (x unwrapped: continuous across the world seam). */
  camX = 0;
  camY = 0;
  private lightTimer = 0;
  private digTimer = 0;
  private stormTimer = 3;
  private wasGrounded = true;
  private wasInLiquid = false;
  private overCanvas = false;
  private aim = { x: 0, y: 0 };
  debug = false;
  /** Cause of the local player's last death (from the death notice), for the death screen. */
  lastDeathCause = '';
  diag: Diagnostics = { fps: 0, simMs: 0, chunkViews: 0, chunkMs: 0, redraws: 0, loadedChunks: 0, generated: 0, genWorker: 0, genQueue: 0, genWaiting: 0, genMs: 0, genState: 'off', lightMs: 0, creatures: 0, drops: 0, objects: 0, x: 0, y: 0, biome: '' };

  /** Set by the UI: true while a panel blocks world input (inventory, menus...). */
  uiBlocking: () => boolean = () => false;
  /** Set by the UI: offered every key action first; return true when the UI consumed it. */
  onAction: (a: Action) => boolean = () => false;
  /** Plan mode (B): placeable items mark construction plans for builders instead of being placed. */
  planMode = false;
  private planBrush = '';
  /** Set by the UI: say why a plan was refused (rate-limited by the caller). */
  onPlanError: (code: string) => void = () => {};
  /** Called once when Phaser has created the scene (boot waits on it). */
  onCreated: () => void = () => {};
  /** Mod packs the content was loaded with (after core), passed on to the worldgen worker. */
  modPacks: ModPack[] = [];
  /** Set by the UI: called every frame after the world is drawn (HUD refresh). */
  onFrame: (dt: number) => void = () => {};

  constructor() {
    super('world');
  }

  create(): void {
    const add = () => this.add.layer();
    // Actors sit above the light overlay and are tinted from the light map themselves (with a floor so
    // the player and creatures stay readable at night); terrain, objects and particles are shaded by it.
    this.L = { bg: add(), chunks: add(), objects: add(), worldFx: add(), light: add(), actors: add(), overlay: add(), screen: add() };
    const { width, height } = this.scale;
    this.bgCam = this.cameras.main.setBackgroundColor('#000000');
    this.worldCam = this.cameras.add(0, 0, width, height);
    this.fxCam = this.cameras.add(0, 0, width, height);
    const worldLayers = [this.L.chunks, this.L.objects, this.L.worldFx, this.L.light, this.L.actors, this.L.overlay];
    this.bgCam.ignore([...worldLayers, this.L.screen]);
    this.worldCam.ignore([this.L.bg, this.L.screen]);
    this.fxCam.ignore([this.L.bg, ...worldLayers]);
    this.scale.on('resize', (size: Phaser.Structs.Size) => this.resize(size.width, size.height));
    this.input.mouse?.disableContextMenu();
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      audio.unlock();
      if (p.rightButtonDown()) input.rightClicked = true;
    });
    this.input.on(Phaser.Input.Events.GAME_OVER, () => (this.overCanvas = true));
    this.input.on(Phaser.Input.Events.GAME_OUT, () => (this.overCanvas = false));
    this.input.on('pointermove', () => (this.overCanvas = true));
    this.input.on('wheel', (_p: unknown, _o: unknown, _dx: number, dy: number) => {
      input.wheel += Math.sign(dy);
    });
    this.applyZoom();
    this.onCreated();
  }

  private resize(w: number, h: number): void {
    this.bgCam.setSize(w, h);
    this.worldCam.setSize(w, h);
    this.fxCam.setSize(w, h);
    this.applyZoom();
  }

  get zoom(): number {
    return this.settings?.zoom > 0 ? this.settings.zoom : autoZoom(this.scale.height);
  }

  applyZoom(): void {
    if (this.worldCam) this.worldCam.setZoom(this.zoom);
  }

  /** Apply client settings that affect rendering (called by the settings panel). */
  applySettings(): void {
    this.applyZoom();
    if (this.effects) {
      this.effects.enabled = this.settings.particles;
      this.effects.weatherEnabled = this.settings.weatherFx;
    }
    if (this.light) {
      this.light.enabled = this.settings.lighting;
      this.lightTimer = 0;
    }
    audio.volume = this.settings.volume;
  }

  attach(s: Session): void {
    this.detach();
    this.session = s;
    const sim = s.sim;
    if (!this.art) {
      this.art = new ArtLibrary(this, s.content, s.content.reg);
      const art = this.art;
      setIconProvider((id) => art.iconUrl(id));
    }
    this.chunks = new ChunkRenderer(this, this.L.chunks, sim.world, this.art);
    this.light = new LightMap(this, this.L.light, sim.world);
    this.sky = new SkyRenderer(this, this.L.bg, hashString(sim.state.meta.seed));
    this.entities = new EntityRenderer(this, { objects: this.L.objects, actors: this.L.actors, overlay: this.L.overlay }, this.art);
    this.effects = new Effects(this, this.L.worldFx, this.L.screen);
    this.worldgen = new WorldgenStreamer(sim.world, sim.state.world, this.modPacks);
    this.applySettings();
    this.subscribe(s);
    const p = s.player;
    const start = p ? p.location : sim.state.world.spawn;
    this.camX = start.x;
    this.camY = start.y - 2;
    this.lightTimer = 0;
    this.wasGrounded = true;
    input.releaseAll();
  }

  detach(): void {
    for (const u of this.unsub) u();
    this.unsub = [];
    this.chunks?.destroy();
    this.light?.destroy();
    this.sky?.destroy();
    this.entities?.destroy();
    this.effects?.destroy();
    this.worldgen?.destroy();
    this.chunks = this.light = this.sky = this.entities = this.effects = this.worldgen = null;
    this.session = null;
  }

  // ───────────────────────── events → feedback ─────────────────────────

  private subscribe(s: Session): void {
    const ctx = s.sim.ctx;
    const ev = ctx.events;
    const me = () => s.playerId ?? '';
    const W = ctx.world.width;
    const vis = (x: number, y: number) => Math.abs(near(x, this.camX, W) - this.camX) < 70 && Math.abs(y - this.camY) < 50;
    const ux = (x: number) => near(x, this.camX, W);
    const tileColor = (id: string): RGBA => {
      const i = ctx.world.reg.tileIndex.get(id);
      return i !== undefined && this.art ? this.art.tileRGB[i]! : hex('#8a7a6a');
    };
    const wallColor = (id: string): RGBA => {
      const i = ctx.world.reg.wallIndex.get(id);
      return i !== undefined && this.art ? this.art.wallRGB[i]! : hex('#6a5a4a');
    };
    const posOf = (id: string): { x: number; y: number; h: number } | null => {
      const p = ctx.state.players[id];
      if (p) return { x: p.location.x, y: p.location.y, h: 2.75 };
      const c = ctx.state.creatures[id];
      if (c) {
        const sp = ctx.content.maps.species.get(c.species);
        return { x: c.x, y: c.y, h: sp?.body.h ?? 1 };
      }
      return null;
    };
    const fx = this.effects!;
    this.unsub.push(
      ev.on('tile.broken', (e) => {
        if (!vis(e.x, e.y)) return;
        fx.debris(ux(e.x + 0.5), e.y + 0.5, tileColor(e.tile));
        audio.play('break');
      }),
      ev.on('wall.broken', (e) => {
        if (!vis(e.x, e.y)) return;
        fx.debris(ux(e.x + 0.5), e.y + 0.5, wallColor(e.wall), 5);
        audio.play('break');
      }),
      ev.on('tree.felled', (e) => {
        if (!vis(e.x, e.y)) return;
        fx.debris(ux(e.x + 0.5), e.y - 2, hex('#8a6a40'), 14);
        fx.debris(ux(e.x + 0.5), e.y - 5, hex('#3e7a32'), 14);
        audio.play('break');
      }),
      ev.on('tile.tilled', (e) => {
        if (!vis(e.x, e.y)) return;
        fx.debris(ux(e.x + 0.5), e.y + 0.2, hex('#5a3622'), 6);
        if (e.by === me()) audio.play('dig');
      }),
      ev.on('block.placed', (e) => {
        if (e.playerId === me()) audio.play('place');
      }),
      // A builder finished a plan: a puff of dust and the knock of the hammer, if it is on screen.
      ev.on('plan.built', (e) => {
        if (!vis(e.x, e.y)) return;
        fx.debris(ux(e.x + 0.5), e.y + 0.5, hex('#b0a080'), 5);
        audio.play('place', 0.15);
      }),
      ev.on('object.placed', (e) => {
        if (e.owner === me()) audio.play('place');
      }),
      ev.on('object.removed', (e) => {
        if (!vis(e.x, e.y) || e.cause === 'moved') return;
        fx.debris(ux(e.x + 0.5), e.y, hex('#9a7a50'), 9);
        audio.play('break');
      }),
      ev.on('door.toggled', () => audio.play('door')),
      ev.on('structure.collapsed', (e) => {
        if (!vis(e.x, e.y)) return;
        fx.debris(ux(e.x + 0.5), e.y + 0.5, hex('#8a8a90'), 10);
        fx.shake = Math.max(fx.shake, 0.25);
        audio.play('break', 0.15);
      }),
      ev.on('liquid.reacted', (e) => {
        if (!vis(e.x, e.y)) return;
        fx.smoke(ux(e.x + 0.5), e.y + 0.5, 3);
        audio.play('splash', 0.3);
      }),
      ev.on('combat.hit', (e) => {
        const p = posOf(e.target);
        if (!p || !vis(p.x, p.y)) return;
        const x = ux(p.x), y = p.y - p.h * 0.6;
        const isMe = e.target === me();
        if (isMe) {
          fx.blood(x, y);
          fx.shake = Math.max(fx.shake, 0.35);
          audio.play('hurt');
        } else {
          const sp = ctx.state.creatures[e.target] ? ctx.content.maps.species.get(ctx.state.creatures[e.target]!.species) : undefined;
          const shape = sp?.body.shape;
          if (shape === 'golem' || shape === 'crawler') fx.sparks(x, y);
          else fx.blood(x, y, shape === 'blob' ? 0x60c060 : shape === 'imp' ? 0x7a30c0 : 0xb02020);
          if (e.attacker === me()) audio.play('hit');
        }
        const dmg = Math.max(1, Math.round(e.damage));
        fx.text(x, y - p.h * 0.5, String(dmg), isMe ? '#ff6a6a' : e.crit ? '#ffd040' : '#ffffff', e.crit);
      }),
      ev.on('entity.died', (e) => {
        if (!vis(e.x, e.y)) return;
        fx.poof(ux(e.x), e.y - 0.6);
        if (e.entityId === me()) audio.play('death');
      }),
      ev.on('item.picked', (e) => {
        if (e.playerId !== me()) return;
        audio.play('pickup', 0.06);
        const p = ctx.state.players[e.playerId];
        if (p) {
          const def = ctx.content.maps.items.get(e.item);
          fx.text(ux(p.location.x), p.location.y - 3, `+${e.count} ${def ? noticeName(def.name) : e.item}`, '#d8ffd0');
        }
      }),
      ev.on('item.crafted', (e) => {
        if (e.actor === me()) audio.play('craft');
      }),
      ev.on('player.levelUp', (e) => {
        if (e.playerId !== me()) return;
        const p = ctx.state.players[e.playerId];
        if (p) fx.text(ux(p.location.x), p.location.y - 3.5, `LEVEL ${e.level}`, '#ffe070', true);
        audio.play('alert');
      }),
      ev.on('player.respawned', (e) => {
        if (e.playerId !== me()) return;
        const p = ctx.state.players[e.playerId];
        if (p) { this.camX = near(p.location.x, this.camX, W); this.camY = p.location.y - 2; }
      }),
    );
  }

  // ───────────────────────── input ─────────────────────────

  private handleInput(s: Session, ctx: SimContext): void {
    const pressed = input.takePressed();
    const wheel = input.takeWheel();
    const me = s.player;
    const blocked = this.uiBlocking();
    for (const a of pressed) {
      if (this.onAction(a)) continue;
      if (!me) continue;
      if (a.startsWith('hot') && !blocked) s.command({ type: 'select', slot: Number(a.slice(3)) });
      else if (a === 'drop' && !blocked) s.command({ type: 'drop', slot: me.selected, count: 1 });
      else if (a === 'zoomIn' || a === 'zoomOut') this.changeZoom(a === 'zoomIn' ? 1 : -1);
      else if (a === 'debug') this.debug = !this.debug;
      else if (a === 'plan' && !blocked) this.planMode = !this.planMode;
      else if (a === 'respawn' && !me.status.alive) s.command({ type: 'respawn' });
      else if (a === 'quicksave') void s.save();
    }
    if (!me) return;
    if (wheel && !blocked && this.overCanvas) s.command({ type: 'select', slot: (((me.selected + wheel) % HOTBAR) + HOTBAR) % HOTBAR });
    // Aim in tiles (unwrapped near the camera), sent as the copy nearest the player.
    const ptr = this.input.activePointer;
    const wp = this.worldCam.getWorldPoint(ptr.x, ptr.y);
    this.aim.x = wp.x / TS;
    this.aim.y = wp.y / TS;
    const W = ctx.world.width;
    const aimX = near(this.aim.x, me.location.x, W);
    const active = !blocked && input.enabled;
    let use = active && this.overCanvas && ptr.leftButtonDown() && me.status.alive;
    // Plan mode: a placeable item in hand paints plans (one per tile the cursor crosses), spending nothing.
    const held = ctx.state.inventories[me.inventoryId]?.slots[me.selected];
    const plannable = this.planMode && !!held && !!planLayerOf(ctx, held.item);
    // A digging tool in hand marks things for taking down instead (a hammer: back walls).
    const tool = this.planMode && held ? ctx.content.maps.items.get(held.item)?.tool?.type : undefined;
    const removing = !plannable && !!tool && REMOVE_TOOLS.has(tool);
    if ((plannable || removing) && use) {
      const tile = `${Math.floor(ctx.world.wrap(aimX))},${Math.floor(this.aim.y)}`;
      if (tile !== this.planBrush) {
        this.planBrush = tile;
        const r = removing
          ? s.command({ type: 'planRemove', x: aimX, y: this.aim.y, back: tool === 'hammer' })
          : s.command({ type: 'planPlace', item: held!.item, x: aimX, y: this.aim.y });
        if (!r.ok && r.error && r.error !== 'occupied' && r.error !== 'nothing_there') this.onPlanError(r.error);
      }
      use = false;
    } else this.planBrush = '';
    s.command({
      type: 'input',
      left: active && input.isHeld('left'), right: active && input.isHeld('right'), up: active && input.isHeld('up'), down: active && input.isHeld('down'),
      jump: active && input.isHeld('jump'), run: active && input.isHeld('run'), use, aimX, aimY: this.aim.y,
    });
    if (input.rightClicked) {
      input.rightClicked = false;
      // In plan mode a right-click on a plan takes it back; anywhere else it is the usual interact.
      if (active && this.overCanvas && this.planMode && s.command({ type: 'planCancel', x: aimX, y: this.aim.y }).ok) return;
      if (active && this.overCanvas && me.status.alive) {
        const r = s.command({ type: 'interact', x: aimX, y: this.aim.y });
        const d = r.data as { open?: string; objectId?: string; npcId?: string; marketId?: string } | undefined;
        if (r.ok && d?.open) s.emit({ type: 'open', panel: d.open, objectId: d.objectId, npcId: d.npcId, marketId: d.marketId });
      }
    }
  }

  changeZoom(dir: number): void {
    const z = clamp(Math.round(this.zoom) + dir, 1, 8);
    this.settings.zoom = z;
    saveSettings(this.settings);
    this.applyZoom();
  }

  // ───────────────────────── frame ─────────────────────────

  override update(_time: number, delta: number): void {
    const dt = Math.min(delta / 1000, 0.1);
    const s = this.session;
    if (!s || !this.chunks || !this.light || !this.sky || !this.entities || !this.effects) {
      this.onFrame(dt);
      return;
    }
    const sim = s.sim, ctx = sim.ctx, world = sim.world, W = world.width;
    if (!s.demo) this.handleInput(s, ctx);
    s.update(dt);
    const me = s.player;
    // Camera target.
    let tx: number, ty: number;
    if (me) {
      tx = near(me.location.x, this.camX, W);
      ty = me.location.y - 1.4;
      if (Math.abs(tx - this.camX) > 40 || Math.abs(ty - this.camY) > 40) { this.camX = tx; this.camY = ty; }
    } else {
      // Title demo: glide along the surface.
      tx = this.camX + 7 * dt;
      ty = world.surfaceY(world.wrap(Math.floor(this.camX + 12))) - 7;
    }
    const k = me ? 1 - Math.exp(-dt * 12) : 1 - Math.exp(-dt * 1.5);
    this.camX = me ? this.camX + (tx - this.camX) * k : tx;
    this.camY += (ty - this.camY) * k;
    const zoom = this.worldCam.zoom;
    const sw = this.scale.width, sh = this.scale.height;
    const vw = sw / zoom / TS, vh = sh / zoom / TS;
    this.camY = clamp(this.camY, vh / 2, WORLD_HEIGHT - vh / 2);
    let shx = 0, shy = 0;
    if (this.effects.shake > 0 && this.settings.screenShake) {
      shx = (Math.random() - 0.5) * this.effects.shake * 6;
      shy = (Math.random() - 0.5) * this.effects.shake * 6;
    }
    const cx = Math.round((this.camX * TS + shx) * zoom) / zoom, cy = Math.round((this.camY * TS + shy) * zoom) / zoom;
    this.worldCam.centerOn(cx, cy);
    const view = { x0: this.camX - vw / 2, y0: this.camY - vh / 2, x1: this.camX + vw / 2, y1: this.camY + vh / 2 };
    this.worldgen?.update(view, dt);
    // After a jump the worker fills the new view first: keep terrain hidden, then fade it in.
    const hold = this.worldgen?.holding(view) ?? false;
    if (hold) this.worldCam.setAlpha(0);
    else if (this.worldCam.alpha < 1) this.worldCam.setAlpha(Math.min(1, this.worldCam.alpha + dt / 0.2));
    if (!hold) this.chunks.update(view.x0, view.y0, view.x1, view.y1, 6);

    // Environment.
    const time = sim.state.meta.time;
    const wx = world.wrap(Math.floor(this.camX));
    const weather = weatherAt(ctx, wx);
    const wdef = WEATHER[weather.kind];
    const surface = world.surfaceY(wx);
    const depth = this.camY - surface;
    const el = sunElevation(time);
    const day = daylight(time, wdef.cloud);
    const dusk = clamp(1 - Math.abs(el) / 0.25, 0, 1) * (day > 0.1 ? 1 : 0);
    this.light.sun = [Math.max(0.13, day * (1 + 0.08 * dusk)), Math.max(0.15, day * (1 - 0.14 * dusk)), Math.max(0.25, day * (1 - 0.32 * dusk))];

    // Light at ~20 Hz (sources + sun), over the view plus a margin so light enters from offscreen.
    this.lightTimer -= dt;
    if (this.lightTimer <= 0 && !hold) {
      this.lightTimer = 0.05;
      const m = 14;
      const lx0 = Math.floor(view.x0) - m, ly0 = Math.max(0, Math.floor(view.y0) - m);
      const lw = Math.ceil(vw) + 2 * m + 1, lh = Math.min(WORLD_HEIGHT - ly0, Math.ceil(vh) + 2 * m + 1);
      this.light.compute(lx0, ly0, lw, lh, this.lightSources(ctx, view));
    }
    this.entities.update(ctx, dt, this.camX, view, this.light, s.playerId ?? '', { x: this.aim.x, y: this.aim.y, show: this.overCanvas && !this.uiBlocking(), plan: this.planMode });

    const biome = world.biomeAt(wx);
    const bc = biome.colors;
    const skyBiome = { far: hex(bc?.far ?? '#7a9cb0'), mid: hex(bc?.mid ?? '#5a8a5a'), near: hex(bc?.near ?? '#3e6e3e') };
    // Thin air shows the biome's own sky colours (Ember's rust); no air shows black space.
    const air = world.geo.params.atmosphere ?? 1;
    const alien = air < 0.5 && bc ? { air, sky: hex(bc.sky), horizon: hex(bc.horizon) } : air < 0.5 ? { air } : undefined;
    this.sky.update({ dt, w: sw, h: sh, sunEl: el, dayFrac: dayFraction(time), cloud: wdef.cloud, depth, scrollX: cx * zoom, scrollY: cy * zoom, biome: skyBiome, flash: this.effects.flash, alien, space: !!world.geo.params.void });
    // Weather particles near the surface only.
    const outside = depth < 10;
    let precip: 'rain' | 'snow' | 'sand' | null = outside ? precipitationAt(ctx, wx, Math.max(0, this.camY)) : null;
    let intensity = wdef.precip;
    if (outside && weather.kind === 'sandstorm') { precip = 'sand'; intensity = 0.8; }
    const fog = outside ? (1 - wdef.visibility) * 0.5 : 0;
    const wv = this.worldCam.worldView;
    const visibleAt = (sx: number, sy: number): number => {
      const tx = (wv.x + sx / zoom) / TS, ty = (wv.y + sy / zoom) / TS;
      if (world.solidAt(Math.floor(tx), Math.floor(ty))) return 0;
      const l = this.light?.sample(tx, ty);
      if (!l) return 1;
      return Math.min(1, Math.max(l[0], l[1], l[2]) * 1.4);
    };
    this.effects.update(dt, sw, sh, precip, intensity, fog, windAt(ctx, wx), wv, day, precip ? visibleAt : undefined);
    if (outside && (weather.kind === 'storm' || weather.kind === 'blizzard')) {
      this.stormTimer -= dt;
      if (this.stormTimer <= 0) {
        this.stormTimer = 4 + Math.random() * 10;
        if (weather.kind === 'storm') this.effects.flash = 0.85;
      }
    }
    this.localFeedback(s, ctx, me, dt);
    this.simFx(s, ctx);
    this.notices(s);
    this.updateDiag(s, ctx, biome.id);
    this.onFrame(dt);
  }

  private lightSources(ctx: SimContext, view: { x0: number; y0: number; x1: number; y1: number }): LightSource[] {
    const out: LightSource[] = [];
    const W = ctx.world.width;
    const m = 16;
    for (const o of Object.values(ctx.state.objects)) {
      const def = ctx.content.maps.objects.get(o.def);
      if (!def?.light) continue;
      const x = near(o.x + def.size[0] / 2, this.camX, W), y = o.y - def.size[1] / 2 + 0.5;
      if (x < view.x0 - m || x > view.x1 + m || y < view.y0 - m || y > view.y1 + m) continue;
      if (o.state.lit === false) continue;
      const flick = 0.92 + 0.08 * Math.sin(performance.now() / 90 + o.x);
      out.push({ x, y, r: def.light[0] * flick, g: def.light[1] * flick, b: def.light[2] * flick });
    }
    for (const p of Object.values(ctx.state.players)) {
      if (!p.status.alive || p.online === false) continue;
      const st = ctx.state.inventories[p.inventoryId]?.slots[p.selected];
      const def = st ? ctx.content.maps.items.get(st.item) : undefined;
      const od = def?.place?.object ? ctx.content.maps.objects.get(def.place.object) : undefined;
      if (!od?.light) continue;
      const f = 0.85;
      out.push({ x: near(p.location.x + p.location.facing * 0.6, this.camX, W), y: p.location.y - 1.6, r: od.light[0] * f, g: od.light[1] * f, b: od.light[2] * f });
    }
    return out;
  }

  private localFeedback(s: Session, ctx: SimContext, me: PlayerState | null, dt: number): void {
    if (!me || !this.effects) return;
    const W = ctx.world.width;
    const m = ctx.transient.motion[me.id];
    if (m) {
      if (this.wasGrounded && !m.grounded && m.vy < -1 && !m.inLiquid && m.mode !== 'climb') audio.play('jump', 0.2);
      if (!this.wasInLiquid && !!m.inLiquid) {
        this.effects.splash(near(me.location.x, this.camX, W), me.location.y - 0.3, ctx.world.tiles.liqType(Math.floor(me.location.x), Math.floor(me.location.y - 0.5)) === 2);
        audio.play('splash', 0.3);
      }
      this.wasGrounded = m.grounded;
      this.wasInLiquid = !!m.inLiquid;
    }
    const mining = ctx.transient.mining[me.id];
    if (mining && mining.progress > 0 && me.status.alive) {
      this.digTimer -= dt;
      if (this.digTimer <= 0) {
        this.digTimer = 0.22;
        const x = near(mining.x + 0.5, this.camX, W);
        let c: RGBA = hex('#9a8a7a');
        if (this.art) {
          if (mining.layer === 'fg') c = this.art.tileRGB[ctx.world.tiles.fg(mining.x, mining.y)] ?? c;
          else if (mining.layer === 'bg') c = this.art.wallRGB[ctx.world.tiles.bg(mining.x, mining.y)] ?? c;
        }
        this.effects.chips(x, mining.y + 0.5, c);
        audio.play('dig', 0.1);
      }
    } else this.digTimer = 0;
    void s;
  }

  /** Visual-only events queued by the simulation (impacts, boss roars). */
  private simFx(s: Session, ctx: SimContext): void {
    const fx = this.effects!;
    const W = ctx.world.width;
    for (const f of s.sim.takeFx()) {
      const x = near(f.x, this.camX, W);
      if (Math.abs(x - this.camX) > 70) continue;
      if (f.kind === 'impact') fx.sparks(x, f.y, 0xffe0a0, 5);
      else if (f.kind === 'doorHit') {
        // Splinters (or sparks off iron) from a door being battered.
        const art = s.content.maps.objects.get(f.b ?? '')?.art as { colors?: string[] } | undefined;
        fx.debris(x, f.y, hex(art?.colors?.[2] ?? '#8a6038'), 4);
        audio.play('hit', 0.5);
      }
      else if (f.kind === 'roar') {
        fx.shake = Math.max(fx.shake, 0.6);
        audio.play('alert', 0.5);
      }
    }
  }

  private notices(s: Session): void {
    const ctx = s.sim.ctx;
    if (!s.playerId) {
      ctx.transient.notices = [];
      return;
    }
    for (const n of s.sim.takeNotices(s.playerId)) {
      if (n.key === 'msg.died') this.lastDeathCause = String(n.params?.cause ?? '');
      s.emit({ type: 'toast', text: noticeText(s.content, n), kind: n.kind === 'xp' ? 'good' : n.kind });
      if (n.key === 'msg.bossAwakens') audio.play('alert');
    }
  }

  private updateDiag(s: Session, ctx: SimContext, biome: string): void {
    if (!this.debug) return;
    const d = this.diag;
    d.fps = this.game.loop.actualFps;
    d.simMs = s.simMs;
    d.chunkViews = this.chunks!.count;
    d.chunkMs = this.chunks!.msLastFrame;
    d.redraws = this.chunks!.redrawsLastFrame;
    let n = 0;
    for (const _ of ctx.world.tiles.loadedChunks()) n++;
    d.loadedChunks = n;
    d.generated = ctx.world.tiles.generatedCount;
    d.genWorker = ctx.world.tiles.pregenUsed;
    d.genWaiting = ctx.world.tiles.pregenCount;
    d.genQueue = this.worldgen?.inFlight ?? 0;
    d.genMs = this.worldgen?.workerMs ?? 0;
    d.genState = this.worldgen?.state ?? 'off';
    d.lightMs = this.light!.lastMs;
    d.creatures = Object.keys(ctx.state.creatures).length;
    d.drops = Object.keys(ctx.state.drops).length;
    d.objects = Object.keys(ctx.state.objects).length;
    const me = s.player;
    d.x = me ? me.location.x : this.camX;
    d.y = me ? me.location.y : this.camY;
    d.biome = biome;
  }

  /** Tile under the mouse (wrapped x), for tooltips. */
  get aimTile(): { x: number; y: number } | null {
    if (!this.session || !this.overCanvas) return null;
    return { x: this.session.sim.world.wrap(Math.floor(this.aim.x)), y: Math.floor(this.aim.y) };
  }
}

function noticeName(name: { en?: string; ko?: string } | string): string {
  if (typeof name === 'string') return name;
  return (document.documentElement.lang === 'en' ? name.en : name.ko) ?? name.en ?? '';
}
