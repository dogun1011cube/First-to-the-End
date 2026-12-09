/**
 * In-game controller: frame loop, camera, crosshair targeting, contextual interaction, build mode,
 * movement input and autosave. Reads the authority's SimContext and only ever changes the world by
 * sending commands (so the same client works against a remote authoritative server).
 */
import * as THREE from 'three';
import type { Authority } from './authority';
import { WorldScene } from './render/world';
import { TerrainRenderer } from './render/terrain';
import { NodeRenderer } from './render/nodes';
import { StructureRenderer } from './render/structures';
import { ActorRenderer } from './render/actors';
import { Input } from './input';
import { AudioEngine } from './audio';
import { t, L } from './i18n';
import type { ClientSettings } from './storage';
import { writeSave } from './storage';
import { Hud } from './ui/hud';
import { Panels } from './ui/panels';
import type { NodeDef, BuildingDef } from '../sim/content/types';
import type { StructureState, GroundItem, PlayerState } from '../sim/state';
import type { GameEvents } from '../sim/events';
import { terrainOf, findNode, getSite, distanceToStructure, nodesNear, nodeAmount } from '../sim/world/site';
import { SEA_LEVEL } from '../sim/world/terrain';
import { siteWeather, WEATHER, dayFraction, sunElevation } from '../sim/world/weather';
import { INTERACT_RANGE } from '../sim/actor/actions';
import { planPlacement, canModify, type PlacementPlan } from '../sim/build/placement';
import { getInventory, countItem } from '../sim/actor/inventory';
import { serializeGame } from '../sim/persistence';
import { CROPS } from '../sim/build/buildings';
import { PLAYER_HEIGHT } from '../sim/actor/movement';
import { CreatureRenderer } from './render/creatures';
import { weaponOf, cooldownRemaining } from '../sim/combat/combat';
import type { CreatureState } from '../sim/state';

export type Target =
  | { kind: 'node'; id: string; def: NodeDef; x: number; y: number; z: number; dist: number }
  | { kind: 'structure'; id: string; s: StructureState; def: BuildingDef; x: number; y: number; z: number; dist: number }
  | { kind: 'item'; id: string; gi: GroundItem; x: number; y: number; z: number; dist: number }
  | { kind: 'creature'; id: string; c: CreatureState; x: number; y: number; z: number; dist: number }
  | { kind: 'water'; fresh: boolean; x: number; y: number; z: number; dist: number }
  | { kind: 'ground'; x: number; y: number; z: number; dist: number };

export interface InteractOption {
  key: 'E' | 'F' | 'G' | 'R' | 'LMB';
  label: string;
  run: () => void;
}

export interface GameOptions {
  settings: ClientSettings;
  audio: AudioEngine;
  slot: string;
  onExit: () => void;
}

const UP = new THREE.Vector3(0, 1, 0);

export class Game {
  readonly world: WorldScene;
  readonly terrain: TerrainRenderer;
  readonly nodes: NodeRenderer;
  readonly structures: StructureRenderer;
  readonly actors: ActorRenderer;
  readonly creatures: CreatureRenderer;
  readonly input: Input;
  readonly hud: Hud;
  readonly panels: Panels;
  camYaw = 0;
  camPitch = -0.2;
  camDist = 5;
  firstPerson = false;
  build: { def: string; rot: number; plan?: PlacementPlan } | null = null;
  target: Target | null = null;
  options: InteractOption[] = [];
  readonly frameStats = { fps: 0, frameMs: 0, simMs: 0, renderMs: 0 };
  private raf = 0;
  private last = 0;
  private running = false;
  private inputSentAt = 0;
  private lastInputKey = '';
  private moveYaw = 0;
  private fpsAcc = { n: 0, t: 0 };
  private autosaveAt = 0;
  private raycaster = new THREE.Raycaster();
  private renderPos = new Map<string, { x: number; y: number; z: number; yaw: number }>();
  private siteId: string;
  private unsub: Array<() => void> = [];
  private lastHealth = 100;
  /** Last attack time (performance.now) — keeps the body facing the aim briefly. */
  private attackAt = 0;
  private blocking = false;
  /** Seconds since the local player last took damage (HUD vignette). */
  hurtAge = 99;
  hitMarker = { age: 99, crit: false };

  constructor(readonly container: HTMLElement, readonly authority: Authority, readonly opts: GameOptions) {
    const s = opts.settings;
    this.world = new WorldScene(container, { shadows: s.shadows, quality: s.quality });
    const ctx = authority.ctx;
    const p = authority.player();
    this.siteId = p.location.siteId;
    this.terrain = new TerrainRenderer(ctx, this.siteId);
    this.nodes = new NodeRenderer(ctx, s.quality);
    this.structures = new StructureRenderer(ctx, s.quality);
    this.actors = new ActorRenderer(ctx);
    this.creatures = new CreatureRenderer(ctx);
    this.world.scene.add(this.terrain.group, this.nodes.group, this.structures.group, this.actors.group, this.creatures.group);
    this.input = new Input(this.world.renderer.domElement);
    this.hud = new Hud(container, this);
    this.panels = new Panels(container, this);
    this.camYaw = p.location.yaw;
    this.moveYaw = p.location.yaw;
    this.lastHealth = p.vitals.health;
    this.autosaveAt = performance.now() + s.autosaveMin * 60_000;
    this.world.renderer.domElement.addEventListener('click', () => {
      opts.audio.unlock();
      if (!this.panels.isOpen()) this.input.lock();
    });
    window.addEventListener('resize', this.onResize);
    this.hookEvents();
  }

  get ctx() {
    return this.authority.ctx;
  }
  get player(): PlayerState {
    return this.authority.player();
  }

  private hookEvents(): void {
    const ev = this.ctx.events;
    const me = this.authority.playerId;
    const a = this.opts.audio;
    const on = <K extends keyof GameEvents & string>(k: K, f: (payload: GameEvents[K]) => void) => {
      this.unsub.push(ev.on(k, f, { name: `client:${k}` }));
    };
    on('resource.gathered', (e) => {
      this.nodes.invalidate();
      if (e.playerId !== me) return;
      const kind = this.ctx.content.node(e.node).kind;
      a.play(kind === 'tree' ? 'wood' : kind === 'rock' || kind === 'ore' || kind === 'crystal' || kind === 'ruin' ? 'stone' : 'plant');
    });
    on('structure.placed', () => { this.nodes.invalidate(); a.play('build'); });
    on('structure.built', (e) => { if (e.owner === me) a.play('build'); });
    on('structure.destroyed', (e) => { if (e.cause === 'unsupported' || e.cause === 'overloaded') a.play('collapse'); });
    on('item.crafted', (e) => { if (e.actor === me) a.play('craft'); });
    on('trade.completed', (e) => { if (e.buyer === me || e.seller === me) a.play('coin'); });
    on('player.levelUp', (e) => { if (e.playerId === me) a.play('levelup'); });
    on('item.consumed', (e) => { if (e.playerId === me) a.play('eat'); });
    on('combat.hit', (e) => {
      if (e.attacker === me) {
        this.creatures.flash(e.target);
        this.hitMarker = { age: 0, crit: e.crit };
        a.play(e.crit ? 'crit' : 'hit');
      } else if (e.target === me) {
        if (e.damage <= 0 && e.blocked <= 0) this.hud.notice({ key: 'msg.dodged', kind: 'good' });
        else if (e.blocked > 0) a.play('block');
        this.hurtAge = e.damage > 0 ? 0 : this.hurtAge;
        this.creatures.flash(e.attacker);
      }
    });
    on('entity.died', (e) => { if (e.kind === 'creature' && e.killer === me) a.play('kill'); });
  }

  start(): void {
    this.running = true;
    this.last = performance.now();
    this.hud.notice({ key: 'msg.welcome', params: { name: this.player.identity.name }, kind: 'good' });
    const loop = (now: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      this.frame(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  dispose(): void {
    this.stop();
    this.input.unlock();
    this.input.dispose();
    for (const u of this.unsub) u();
    window.removeEventListener('resize', this.onResize);
    this.hud.dispose();
    this.panels.dispose();
    this.world.renderer.dispose();
    this.world.renderer.domElement.remove();
    this.authority.dispose();
  }

  private onResize = () => this.world.resize(this.container);

  /** Advance one rendered frame (also used by automated tests through window.__game). */
  frame(now: number): void {
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const t0 = performance.now();
    this.handleGlobalKeys();
    this.input.enabled = !this.panels.isOpen() && this.player.status.alive;
    this.handleCamera(dt);
    this.sendMovement(now);
    const ff = this.isSleeping() && this.authority.kind === 'local' ? 10 : 1;
    this.authority.update(dt * ff);
    const t1 = performance.now();
    for (const n of this.authority.takeNotices()) this.hud.notice(n);
    const p = this.player;
    this.hurtAge += dt;
    this.hitMarker.age += dt;
    if (p.vitals.health < this.lastHealth - 0.5) this.opts.audio.play('hurt');
    this.lastHealth = p.vitals.health;
    if (p.location.siteId !== this.siteId) {
      this.siteId = p.location.siteId;
      this.terrain.setSite(this.siteId);
      this.nodes.invalidate();
    }
    this.updateRenderPositions();
    this.watchThreats();
    this.updateTarget();
    this.updateBuildMode();
    this.updateInteraction();
    this.renderWorld(dt);
    const t2 = performance.now();
    this.hud.update(dt);
    this.panels.update(dt);
    this.input.endFrame();
    this.maybeAutosave(now);
    // Stats
    this.frameStats.simMs = t1 - t0;
    this.frameStats.renderMs = t2 - t1;
    this.frameStats.frameMs = performance.now() - t0;
    this.fpsAcc.n++;
    this.fpsAcc.t += dt;
    if (this.fpsAcc.t >= 0.5) {
      this.frameStats.fps = this.fpsAcc.n / this.fpsAcc.t;
      this.fpsAcc = { n: 0, t: 0 };
    }
  }

  private aiSeen = new Map<string, string>();
  /** Growl when an animal near the player starts charging. */
  private watchThreats(): void {
    const site = this.ctx.state.sites[this.siteId];
    if (!site) return;
    const l = this.player.location;
    const next = new Map<string, string>();
    for (const c of Object.values(site.creatures)) {
      next.set(c.id, c.ai.state);
      const before = this.aiSeen.get(c.id);
      if (c.ai.state === 'chase' && before && before !== 'chase' && before !== 'windup' && before !== 'recover' && c.ai.target === this.authority.playerId && Math.hypot(c.x - l.x, c.z - l.z) < 40) this.opts.audio.play('growl');
    }
    this.aiSeen = next;
  }

  isSleeping(): boolean {
    return this.ctx.transient.actions[this.authority.playerId]?.kind === 'sleep';
  }

  // ───────────────────────── input ─────────────────────────

  private handleGlobalKeys(): void {
    const i = this.input;
    if (i.hit('Escape')) {
      if (this.build) this.exitBuild();
      else if (this.panels.isOpen()) this.panels.close();
      else this.panels.open('menu');
    }
    const panelKeys: Record<string, string> = { KeyI: 'inventory', Tab: 'inventory', KeyK: 'character', KeyJ: 'crafting', KeyB: 'build', KeyT: 'research', KeyM: 'map', KeyH: 'help', KeyL: 'history' };
    for (const [code, name] of Object.entries(panelKeys)) {
      if (i.hit(code)) {
        if (code === 'KeyB' && this.build) { this.exitBuild(); continue; }
        this.panels.toggle(name);
      }
    }
    if (i.hit('F3')) this.hud.toggleDiagnostics();
    if (i.hit('F1')) this.hud.toggleHidden();
    if (this.panels.isOpen()) this.input.unlock();
    if (!this.input.enabled) return;
    if (i.hit('KeyV')) this.firstPerson = !this.firstPerson;
    if (i.hit('KeyQ')) {
      if (this.ctx.transient.actions[this.authority.playerId]) this.send({ type: 'cancel' });
    }
    for (let n = 1; n <= 8; n++) if (i.hit(`Digit${n}`)) this.useHotbar(n - 1);
    if (i.hit('KeyX') && !this.build) {
      const d = this.moveDir();
      this.send({ type: 'dodge', dx: round3(d.x), dz: round3(d.z) });
    }
  }

  /** World-space movement direction from WASD (zero when idle). */
  private moveDir(): { x: number; z: number } {
    const i = this.input;
    let fx = 0, fz = 0;
    if (i.key('KeyW') || i.key('ArrowUp')) fz += 1;
    if (i.key('KeyS') || i.key('ArrowDown')) fz -= 1;
    if (i.key('KeyD') || i.key('ArrowRight')) fx += 1;
    if (i.key('KeyA') || i.key('ArrowLeft')) fx -= 1;
    const sy = Math.sin(this.camYaw), cy = Math.cos(this.camYaw);
    // forward = (sin, cos); right = (-cos, sin)
    let dx = sy * fz - cy * fx;
    let dz = cy * fz + sy * fx;
    const len = Math.hypot(dx, dz);
    if (len > 0) { dx /= len; dz /= len; }
    return { x: dx, z: dz };
  }

  private handleCamera(dt: number): void {
    const s = this.opts.settings;
    if (this.input.locked) {
      const k = 0.0023 * s.sensitivity;
      this.camYaw -= this.input.dx * k;
      this.camPitch -= this.input.dy * k * (s.invertY ? -1 : 1);
      this.camPitch = Math.max(-1.45, Math.min(1.3, this.camPitch));
    }
    if (!this.build && this.input.wheel && this.input.enabled) this.camDist = Math.max(2.2, Math.min(14, this.camDist + this.input.wheel * 0.8));
    void dt;
  }

  private sendMovement(now: number): void {
    const i = this.input;
    const { x: dx, z: dz } = this.moveDir();
    const len = Math.hypot(dx, dz);
    if (len > 0) this.moveYaw = Math.atan2(dx, dz);
    const action = this.ctx.transient.actions[this.authority.playerId];
    // Guard with the right mouse button (not in build mode, where it cancels placement).
    this.blocking = i.enabled && !this.build && i.mouse(2);
    let yaw = this.firstPerson ? this.camYaw : this.moveYaw;
    if (action && this.target && len === 0) yaw = Math.atan2(this.target.x - this.player.location.x, this.target.z - this.player.location.z);
    // Fighting: face where the crosshair points.
    if (this.blocking || now - this.attackAt < 600) yaw = this.aimYaw();
    const cmd = {
      type: 'input',
      dx: round3(dx), dz: round3(dz),
      dy: i.key('Space') ? 1 : i.key('ControlLeft') || i.key('KeyC') ? -1 : 0,
      run: i.key('ShiftLeft') || i.key('ShiftRight'),
      jump: i.key('Space'),
      crouch: i.key('ControlLeft') || i.key('KeyC'),
      block: this.blocking,
      yaw: round3(yaw),
    };
    const key = JSON.stringify(cmd);
    if (key !== this.lastInputKey || now - this.inputSentAt > 250) {
      this.authority.send(cmd);
      this.lastInputKey = key;
      this.inputSentAt = now;
    }
  }

  send(cmd: { type: string; [k: string]: unknown }): boolean {
    const r = this.authority.send(cmd);
    if (!r.ok && cmd.type !== 'input') this.opts.audio.play('error');
    return r.ok;
  }

  private useHotbar(index: number): void {
    const p = this.player;
    const itemId = p.hotbar[index];
    this.hud.selectedHotbar = index;
    if (!itemId) return;
    const def = this.ctx.content.maps.items.get(itemId);
    if (!def) return;
    const inv = getInventory(this.ctx, p.inventoryId);
    const slot = inv.slots.findIndex((s) => s?.item === itemId);
    if (def.placeable) {
      if (slot < 0 && p.status.mode !== 'creative') return void this.hud.notice({ key: 'err.missing_items', kind: 'warn' });
      this.enterBuild(def.placeable);
      return;
    }
    if (slot < 0) {
      // Equipped tools stay usable from the hotbar: toggle off.
      for (const [slotName, st] of Object.entries(p.equipment)) if (st?.item === itemId) return void this.send({ type: 'unequip', slot: slotName });
      return;
    }
    if (def.consumable) this.send({ type: 'use', slot });
    else if (def.equip || def.tool || def.weapon) this.send({ type: 'equip', slot });
  }

  // ───────────────────────── camera & render ─────────────────────────

  private updateRenderPositions(): void {
    const alpha = this.authority.alpha();
    for (const p of Object.values(this.ctx.state.players)) {
      const m = this.ctx.transient.motion[p.id];
      const l = p.location;
      if (!m) { this.renderPos.set(p.id, { x: l.x, y: l.y, z: l.z, yaw: l.yaw }); continue; }
      const jump = Math.hypot(l.x - m.px, l.z - m.pz) > 5; // teleport/respawn: no smoothing
      this.renderPos.set(p.id, jump ? { x: l.x, y: l.y, z: l.z, yaw: l.yaw } : {
        x: m.px + (l.x - m.px) * alpha,
        y: m.py + (l.y - m.py) * alpha,
        z: m.pz + (l.z - m.pz) * alpha,
        yaw: l.yaw,
      });
    }
  }

  private eye(): THREE.Vector3 {
    const rp = this.renderPos.get(this.authority.playerId)!;
    const crouch = this.ctx.transient.motion[this.authority.playerId]?.mode === 'crouch';
    return new THREE.Vector3(rp.x, rp.y + (crouch ? PLAYER_HEIGHT * 0.62 : PLAYER_HEIGHT * 0.92), rp.z);
  }

  private placeCamera(): void {
    const cam = this.world.camera;
    cam.rotation.order = 'YXZ';
    cam.rotation.set(this.camPitch, this.camYaw + Math.PI, 0);
    const eye = this.eye();
    if (this.firstPerson) {
      cam.position.copy(eye);
      return;
    }
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const right = new THREE.Vector3().crossVectors(dir, UP).normalize();
    const pos = eye.clone().addScaledVector(dir, -this.camDist).addScaledVector(right, 0.45).addScaledVector(UP, 0.25);
    // Keep the camera above terrain and water surface along the boom.
    const terrain = terrainOf(this.ctx, this.siteId);
    const minY = Math.max(terrain.height(pos.x, pos.z), SEA_LEVEL - 50) + 0.4;
    if (pos.y < minY) pos.y = minY;
    cam.position.copy(pos);
  }

  private renderWorld(dt: number): void {
    this.placeCamera();
    const p = this.player;
    const rp = this.renderPos.get(p.id)!;
    const s = this.opts.settings;
    const viewR = s.renderDistance;
    this.terrain.update(rp.x, rp.z, viewR, 6);
    this.nodes.update(this.siteId, rp.x, rp.z, Math.min(140, viewR * 0.75));
    this.structures.update(this.siteId, rp.x, rp.z, viewR, dt);
    this.actors.update(this.siteId, dt, this.renderPos, this.firstPerson ? p.id : null);
    this.creatures.update(this.siteId, dt, this.world.camera, Math.min(160, viewR), rp);
    const w = siteWeather(this.ctx, this.siteId);
    const wd = WEATHER[w.kind];
    const now = this.ctx.now;
    this.world.updateSky(sunElevation(now), dayFraction(now), new THREE.Vector3(rp.x, rp.y, rp.z), {
      cloud: wd.cloud, visibility: wd.visibility, precip: wd.precip,
      snow: w.kind === 'snow' || w.kind === 'blizzard',
      wind: { x: Math.cos(w.windDir) * wd.wind, z: Math.sin(w.windDir) * wd.wind },
    }, viewR, s.reduceMotion ? 0 : dt);
    this.opts.audio.ambient(wd.wind / 18, wd.precip);
    this.world.render();
  }

  // ───────────────────────── targeting ─────────────────────────

  /** March the crosshair ray against terrain/water, then raycast scene objects. */
  private updateTarget(): void {
    this.placeCamera();
    const cam = this.world.camera;
    const origin = cam.position.clone();
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const far = (this.firstPerson ? 0 : this.camDist) + 10;
    const terrain = terrainOf(this.ctx, this.siteId);
    let hit: Target | null = null;
    // Terrain / water march (exactly the simulation's height field).
    const step = 0.2;
    for (let d = 0.3; d < far; d += step) {
      const x = origin.x + dir.x * d, y = origin.y + dir.y * d, z = origin.z + dir.z * d;
      const ground = terrain.height(x, z);
      if (y <= SEA_LEVEL && ground < SEA_LEVEL) {
        const kind = terrain.waterKind(x, z);
        hit = { kind: 'water', fresh: kind === 'fresh', x, y: SEA_LEVEL, z, dist: d };
        break;
      }
      if (y <= ground) {
        hit = { kind: 'ground', x, y: ground, z, dist: d };
        break;
      }
    }
    this.raycaster.set(origin, dir);
    this.raycaster.far = hit ? hit.dist : far;
    const objs = [...this.nodes.pickables(), ...this.structures.pickables(), ...this.actors.pickables(), ...this.creatures.pickables()];
    const hits = this.raycaster.intersectObjects(objs, true);
    for (const h of hits) {
      const o = h.object;
      if (o.userData.creatureId) {
        const c = getSite(this.ctx, this.siteId).creatures[o.userData.creatureId as string];
        if (c) { hit = { kind: 'creature', id: c.id, c, x: c.x, y: c.y, z: c.z, dist: h.distance }; break; }
      }
      if (o.userData.groundItemId) {
        const gi = getSite(this.ctx, this.siteId).groundItems[o.userData.groundItemId as string];
        if (gi) { hit = { kind: 'item', id: gi.id, gi, x: gi.x, y: gi.y, z: gi.z, dist: h.distance }; break; }
      }
      if (o.userData.structureId) {
        const s = getSite(this.ctx, this.siteId).structures[o.userData.structureId as string];
        if (s) { hit = { kind: 'structure', id: s.id, s, def: this.ctx.content.building(s.def), x: h.point.x, y: h.point.y, z: h.point.z, dist: h.distance }; break; }
      }
      const nodeId = this.nodes.nodeIdFromHit(o, h.instanceId);
      if (nodeId) {
        const n = findNode(this.ctx, this.siteId, nodeId);
        if (n) { hit = { kind: 'node', id: n.id, def: this.ctx.content.node(n.def), x: n.x, y: h.point.y, z: n.z, dist: h.distance }; break; }
      }
    }
    // Animals further out (bow range) are still identified when nothing nearer is under the crosshair.
    if (!hit || hit.kind === 'ground' || hit.kind === 'water') {
      this.raycaster.far = hit ? hit.dist : 70;
      const far2 = this.raycaster.intersectObjects(this.creatures.pickables(), true)[0];
      const id = far2?.object.userData.creatureId as string | undefined;
      const c = id ? getSite(this.ctx, this.siteId).creatures[id] : undefined;
      if (c && far2) hit = { kind: 'creature', id: c.id, c, x: c.x, y: c.y, z: c.z, dist: far2.distance };
    }
    this.target = hit;
    this.creatures.highlight = hit?.kind === 'creature' ? hit.id : null;
  }

  /** Point under the crosshair (target hit or 40 m along the camera ray). */
  aimPoint(): THREE.Vector3 {
    const cam = this.world.camera;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    if (this.target && this.target.kind === 'creature') {
      const c = this.target.c;
      return new THREE.Vector3(c.x, c.y + 0.5, c.z);
    }
    if (this.target && this.target.dist > 0.5) return cam.position.clone().addScaledVector(dir, this.target.dist);
    return cam.position.clone().addScaledVector(dir, 40);
  }

  private aimYaw(): number {
    const a = this.aimPoint();
    const l = this.player.location;
    const d = Math.hypot(a.x - l.x, a.z - l.z);
    return d < 0.3 ? this.camYaw : Math.atan2(a.x - l.x, a.z - l.z);
  }

  /** Attack toward the crosshair (melee swing or ranged shot); the server validates everything. */
  attack(): boolean {
    const p = this.player;
    if (cooldownRemaining(this.ctx, p.id) > 0.03) return false;
    const a = this.aimPoint();
    const l = p.location;
    const eyeY = l.y + 1.5;
    const yaw = this.aimYaw();
    const pitch = Math.atan2(a.y - eyeY, Math.max(0.5, Math.hypot(a.x - l.x, a.z - l.z)));
    const w = weaponOf(this.ctx, p);
    const ranged = w.def.kind === 'ranged' || w.def.kind === 'energy';
    // Compensate arrow drop for distant targets.
    const dist = Math.hypot(a.x - l.x, a.z - l.z);
    const drop = ranged && w.def.kind === 'ranged' ? 0.5 * 4.9 * (dist / (w.def.projectileSpeed ?? 40)) ** 2 : 0;
    const finalPitch = ranged ? Math.atan2(a.y - eyeY + drop, Math.max(0.5, dist)) : pitch;
    const target = this.target?.kind === 'creature' ? `creature:${this.target.id}` : undefined;
    this.attackAt = performance.now();
    this.moveYaw = yaw;
    const ok = this.send({ type: 'attack', yaw: round3(yaw), pitch: round3(finalPitch), ...(target ? { target } : {}) });
    if (ok) this.opts.audio.play(ranged ? 'shoot' : 'swing');
    return ok;
  }

  /** True when the primary button should attack rather than interact. */
  private wantsAttack(): boolean {
    const tg = this.target;
    if (tg?.kind === 'creature') return true;
    const w = weaponOf(this.ctx, this.player);
    if (w.def.kind === 'ranged' || w.def.kind === 'energy') return !(tg && (tg.kind === 'item' || tg.kind === 'structure') && this.reachTo(tg) < INTERACT_RANGE);
    return !this.options.some((o) => o.key === 'LMB');
  }

  /** Horizontal distance from the player to the target's interaction point. */
  reachTo(tg: Target): number {
    const l = this.player.location;
    if (tg.kind === 'structure') return distanceToStructure(this.ctx, tg.s, l.x, l.z);
    return Math.hypot(tg.x - l.x, tg.z - l.z);
  }

  // ───────────────────────── interaction ─────────────────────────

  private updateInteraction(): void {
    this.options = this.build ? [] : this.computeOptions();
    if (!this.input.enabled || this.build) return;
    const i = this.input;
    if (this.input.locked && this.wantsAttack()) {
      // Click to attack; holding keeps attacking whenever the weapon is ready.
      if (i.click(0) || (i.mouse(0) && cooldownRemaining(this.ctx, this.authority.playerId) <= 0.03)) this.attack();
      for (const o of this.options) if (o.key !== 'LMB' && i.hit(`Key${o.key}`)) { o.run(); break; }
      return;
    }
    for (const o of this.options) {
      const pressed = o.key === 'LMB' ? i.click(0) : i.hit(`Key${o.key}`);
      if (pressed) { o.run(); break; }
    }
    // Holding the primary button keeps gathering (the sim repeats until depleted or interrupted).
    if (i.mouse(0) && !this.ctx.transient.actions[this.authority.playerId] && this.target?.kind === 'node') {
      const gather = this.options.find((o) => o.key === 'LMB');
      if (gather && performance.now() - this.inputSentAt > 120) gather.run();
    }
    if (i.click(0) && !this.input.locked) this.input.lock();
  }

  computeOptions(): InteractOption[] {
    const tg = this.target;
    const p = this.player;
    if (!tg || !p.status.alive) return [];
    const out: InteractOption[] = [];
    const reach = this.reachTo(tg);
    if (reach > INTERACT_RANGE + 0.6 && tg.kind !== 'creature') return [];
    const act = (kind: string, target: string, data?: Record<string, string | number>) => () => this.send({ type: 'action', kind, target, ...(data ? { data } : {}) });
    const interact = (verb: string, target: string, arg?: string) => () => this.send({ type: 'interact', verb, target, ...(arg ? { arg } : {}) });
    switch (tg.kind) {
      case 'node':
        out.push({ key: 'LMB', label: t('act.gatherX', { name: L(tg.def.name) }), run: act('gather', `node:${tg.id}`) });
        out.push({ key: 'E', label: t('act.gatherX', { name: L(tg.def.name) }), run: act('gather', `node:${tg.id}`) });
        break;
      case 'item': {
        const def = this.ctx.content.maps.items.get(tg.gi.stack.item);
        out.push({ key: 'E', label: t('act.pickupX', { name: `${def ? L(def.name) : tg.gi.stack.item} ×${tg.gi.stack.count}` }), run: interact('pickup', `ground:${tg.id}`) });
        break;
      }
      case 'water':
        if (tg.fresh) out.push({ key: 'E', label: t('act.drink'), run: act('drink', `water:${tg.x.toFixed(2)},${tg.z.toFixed(2)}`) });
        break;
      case 'structure': {
        const s = tg.s, def = tg.def, c = this.ctx.content;
        const target = `structure:${s.id}`;
        const mine = canModify(this.ctx, p, s);
        const name = L(def.name);
        if (s.built < 1) {
          if (mine) out.push({ key: 'E', label: t('act.buildX', { name: `${name} (${Math.floor(s.built * 100)}%)` }), run: act('build', target) });
        } else {
          if (def.piece === 'door') out.push({ key: 'E', label: t('act.door'), run: interact('door', target) });
          const farm = c.fn(s.def, 'farm');
          if (farm) {
            if (s.state.crop && Number(s.state.growth ?? 0) >= 1) out.push({ key: 'E', label: t('act.harvest'), run: interact('harvest', target) });
            else if (!s.state.crop) {
              const inv = getInventory(this.ctx, p.inventoryId);
              for (const [crop, cd] of Object.entries(CROPS)) {
                if (countItem(inv, cd.seed) > 0) { out.push({ key: 'E', label: `${t('act.plant')}: ${L(c.item(crop).name)}`, run: interact('plant', target, crop) }); break; }
              }
            }
          }
          if (c.fn(s.def, 'market')) {
            const market = Object.values(this.ctx.state.markets).find((m) => m.structureId === s.id) ?? Object.values(this.ctx.state.markets).find((m) => m.siteId === s.siteId);
            if (market) out.push({ key: 'E', label: t('act.trade'), run: () => this.panels.open('market', market.id) });
          }
          if (c.fn(s.def, 'storage') && s.inventoryId && !c.fn(s.def, 'market')) out.push({ key: 'E', label: t('act.openX', { name }), run: () => this.panels.open('container', s.id) });
          const ws = c.fn(s.def, 'workstation');
          if (ws) out.push({ key: out.some((o) => o.key === 'E') ? 'F' : 'E', label: `${t('act.craft')} (${name})`, run: () => this.panels.open('crafting', ws.tags[0]) });
          if (c.fn(s.def, 'research')) {
            out.push({ key: 'E', label: t('act.study'), run: act('study', target) });
            out.push({ key: 'F', label: t('panel.research'), run: () => this.panels.open('research') });
          }
          if (c.fn(s.def, 'bed')) {
            out.push({ key: 'E', label: t('act.sleep'), run: act('sleep', target) });
            out.push({ key: 'F', label: t('act.respawn'), run: interact('respawn', target) });
          }
          const heat = c.fn(s.def, 'heat');
          if (heat?.fuel && !out.some((o) => o.key === 'F')) out.push({ key: 'F', label: `${t('act.fuel')} (${Math.round(Number(s.state.fuel ?? 0))})`, run: interact('fuel', target) });
          if (mine && (s.hp < def.hp - 0.5 || s.condition < 0.95)) out.push({ key: 'R', label: t('act.repair'), run: act('repair', target) });
        }
        if (mine) out.push({ key: 'G', label: t('act.dismantle'), run: act('dismantle', target) });
        // Only the first option per key is reachable.
        const seen = new Set<string>();
        return out.filter((o) => (seen.has(o.key) ? false : (seen.add(o.key), true)));
      }
      case 'creature': {
        const w = weaponOf(this.ctx, p);
        const ranged = w.def.kind === 'ranged' || w.def.kind === 'energy';
        const sp = this.ctx.content.maps.species.get(tg.c.species);
        out.push({ key: 'LMB', label: t(ranged ? 'combat.shootX' : 'combat.attackX', { name: sp ? L(sp.name) : '' }), run: () => void this.attack() });
        break;
      }
      case 'ground':
        break;
    }
    return out;
  }

  // ───────────────────────── build mode ─────────────────────────

  enterBuild(defId: string): void {
    this.build = { def: defId, rot: this.build?.rot ?? 0 };
    this.panels.close();
    this.input.lock();
  }

  exitBuild(): void {
    this.build = null;
    this.structures.setGhost(null);
  }

  private updateBuildMode(): void {
    if (!this.build) return;
    const def = this.ctx.content.maps.buildings.get(this.build.def);
    if (!def) return this.exitBuild();
    const i = this.input;
    if (i.enabled) {
      if (i.hit('KeyR')) this.build.rot = (this.build.rot + 1) % 4;
      if (i.wheel) this.build.rot = (this.build.rot + (i.wheel > 0 ? 1 : 3)) % 4;
      if (i.click(2)) return this.exitBuild();
    }
    const tg = this.target;
    const p = this.player;
    let x: number, z: number, y: number | undefined;
    if (tg && tg.kind !== 'water') {
      x = tg.x; z = tg.z;
      y = tg.kind === 'structure' ? tg.y : undefined;
    } else {
      const fwd = 4;
      x = p.location.x + Math.sin(this.camYaw) * fwd;
      z = p.location.z + Math.cos(this.camYaw) * fwd;
    }
    const req = { def: def.id, x, z, rot: this.build.rot, ...(y !== undefined ? { y } : {}) };
    const plan = planPlacement(this.ctx, p, req);
    this.build.plan = plan;
    this.structures.setGhost(def, plan, plan.ok);
    if (i.enabled && i.click(0)) {
      if (!plan.ok) {
        this.opts.audio.play('error');
        this.hud.notice({ key: `err.${(plan.error ?? 'blocked').split(':')[0]}`, params: { detail: plan.error ?? '' }, kind: 'warn' });
      } else if (this.send({ type: 'place', ...req })) {
        // Leave build mode when materials for another copy are missing.
        const inv = getInventory(this.ctx, p.inventoryId);
        const more = p.status.mode === 'creative' || def.cost.every((c) => countItem(inv, c.item) >= c.count);
        if (!more) this.exitBuild();
      }
    }
  }

  // ───────────────────────── diagnostics helpers ─────────────────────────

  /** Nearest live resource node (diagnostics, tutorials and automated UI tests). */
  nearestNode(maxDist = 60, kind?: string): { id: string; x: number; y: number; z: number; def: string } | null {
    const l = this.player.location;
    const site = getSite(this.ctx, this.siteId);
    let best: { id: string; x: number; y: number; z: number; def: string } | null = null;
    let bestD = Infinity;
    for (const n of nodesNear(this.ctx, this.siteId, l.x, l.z, maxDist)) {
      const def = this.ctx.content.node(n.def);
      if (kind && def.kind !== kind) continue;
      if (nodeAmount(this.ctx, site, n, def) < 1) continue;
      const d = Math.hypot(n.x - l.x, n.z - l.z);
      if (d < bestD) { bestD = d; best = { id: n.id, x: n.x, y: terrainOf(this.ctx, this.siteId).height(n.x, n.z), z: n.z, def: n.def }; }
    }
    return best;
  }

  /** Aim the camera at a world point (first-person exact; third-person approximate). */
  lookAt(x: number, y: number, z: number): void {
    const eye = this.eye();
    const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z;
    this.camYaw = Math.atan2(dx, dz);
    this.camPitch = Math.atan2(dy, Math.hypot(dx, dz));
  }

  // ───────────────────────── persistence ─────────────────────────

  async save(slot = this.opts.slot): Promise<boolean> {
    if (this.authority.kind !== 'local') return false;
    try {
      const env = serializeGame(this.ctx.state, slot);
      await writeSave(env, this.player.identity.name);
      this.hud.notice({ key: 'menu.saved', params: { slot: this.ctx.state.meta.name }, kind: 'good' });
      return true;
    } catch (e) {
      this.hud.notice({ key: 'err.save_failed', params: { detail: String(e) }, kind: 'bad' });
      return false;
    }
  }

  private maybeAutosave(now: number): void {
    if (now < this.autosaveAt) return;
    this.autosaveAt = now + Math.max(1, this.opts.settings.autosaveMin) * 60_000;
    void this.save();
  }
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
