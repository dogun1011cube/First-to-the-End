/**
 * SimContext bundles the persistent state with read-only content, the event bus, deterministic
 * randomness, the tile-world runtime and non-persistent transient caches. Every system and
 * command receives one.
 */
import { EventBus } from '../core/events';
import { Rng, deriveSeed, hashString } from '../core/rng';
import type { ContentDB } from './content/loader';
import type { GameEvents, Notice } from './events';
import type { CreatureState, GameState } from './state';
import type { WorldRuntime } from './world/runtime';

/** Continuous player input (held keys + aim), sent every frame by the client. */
export interface PlayerInput {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  jump: boolean;
  run: boolean;
  /** Primary action held (mine / place / attack / use). */
  use: boolean;
  /** Aim point in world tile coordinates (x may be unwrapped; it is wrapped by the sim). */
  aimX: number;
  aimY: number;
}

export function emptyInput(): PlayerInput {
  return { left: false, right: false, up: false, down: false, jump: false, run: false, use: false, aimX: 0, aimY: 0 };
}

export interface MotionState {
  vx: number;
  vy: number;
  grounded: boolean;
  /** `float`: weightless (station without a gravity field), moved by suit thrusters. */
  mode: 'walk' | 'run' | 'swim' | 'climb' | 'fall' | 'idle' | 'float';
  /** Previous position for render interpolation. */
  px: number;
  py: number;
  /** Highest point (smallest y) since last grounded, for fall damage. */
  fallStart: number;
  jumpHeld: boolean;
  /** Tick of the last jump (variable-height jump release). */
  jumpCut: boolean;
  inLiquid: number; // liquid type at body center (0 = none)
  headInLiquid: boolean;
  /** Seconds until the held item can be used again. */
  useCd: number;
  /** Swing animation: time remaining and direction. */
  swing: number;
  swingDir: number;
  /** Damage invulnerability window after a hit. */
  iframes: number;
  knockX: number;
}

export interface MiningState {
  x: number;
  y: number;
  layer: 'fg' | 'bg' | 'obj';
  progress: number; // 0..1
  /** Real tile work required (seconds at current rate), for UI. */
  time: number;
}

export interface Projectile {
  id: number;
  owner: string; // player or creature id
  x: number;
  y: number;
  vx: number;
  vy: number;
  damage: Record<string, number>;
  item?: string; // ammo item recovered on miss
  gravity: number;
  life: number;
  hostile: boolean;
  knockback: number;
  onHit?: Array<{ effect: string; chance: number; duration?: number }>;
}

/**
 * Something hostile creatures can hunt besides players (settlers…), registered by a system module so
 * the ecology code needs no import of it.
 */
export interface TargetProvider {
  nearest(c: CreatureState, range: number): { id: string; x: number; y: number; d: number } | null;
  /** Feet position of a target id this provider owns, or null. */
  position(id: string): { x: number; y: number } | null;
  /** A creature's attack lands on the target. */
  hit(id: string, c: CreatureState, amount: number, type: string): void;
}

export interface Transient {
  inputs: Record<string, PlayerInput>;
  motion: Record<string, MotionState>;
  mining: Record<string, MiningState>;
  /** Per-context caches owned by modules (spatial indexes...). */
  caches: Map<string, unknown>;
  /** Pending UI notices per player id (undefined playerId = broadcast). */
  notices: Notice[];
  statVersion: number;
  rngCounter: number;
  rngTick: number;
  timers: Record<string, number>;
  projectiles: Projectile[];
  nextProjectile: number;
  /** Visual-only events for the client (hits, breaks, splashes). Drained by the renderer. */
  fx: Array<{ kind: string; x: number; y: number; a?: number; b?: string }>;
  /** Creature motion caches (grounded flags...). */
  creatureMotion: Record<string, { grounded: boolean; stuck: number; jumpCd: number }>;
  /** Extra creature targets (see TargetProvider). */
  targets: TargetProvider[];
  /** A rocket has lifted off: the host swaps worlds (see world/travel `departTo`) and starts anew. */
  travel?: { to: string; rocket?: { parts: number; owner?: string } };
}

export interface SimContext {
  state: GameState;
  content: ContentDB;
  events: EventBus<GameEvents>;
  transient: Transient;
  world: WorldRuntime;
  /** Deterministic RNG stream for this tick: same seed + tick + stream + call order => same numbers. */
  rng(stream: string): Rng;
  readonly now: number;
  /** True for the process that owns authoritative state (local single-player or server). */
  authority: boolean;
}

export function createTransient(): Transient {
  return {
    inputs: {}, motion: {}, mining: {}, caches: new Map(), notices: [], statVersion: 0, rngCounter: 0, rngTick: -1,
    timers: {}, projectiles: [], nextProjectile: 1, fx: [], creatureMotion: {}, targets: [],
  };
}

export function createContext(state: GameState, content: ContentDB, world: WorldRuntime, opts: { authority?: boolean } = {}): SimContext {
  const transient = createTransient();
  const worldSeed = hashString(state.meta.seed);
  const events = new EventBus<GameEvents>(() => ({ tick: state.meta.tick, time: state.meta.time }), { historySize: 2000 });
  const ctx: SimContext = {
    state,
    content,
    events,
    transient,
    world,
    authority: opts.authority ?? true,
    get now() {
      return ctx.state.meta.time;
    },
    rng(stream: string) {
      const t = ctx.state.meta.tick;
      if (transient.rngTick !== t) {
        transient.rngTick = t;
        transient.rngCounter = 0;
      }
      return new Rng(deriveSeed(worldSeed, t, stream, transient.rngCounter++));
    },
  };
  events.on('notice', (n) => {
    transient.notices.push(n);
    if (transient.notices.length > 200) transient.notices.splice(0, transient.notices.length - 200);
  }, { name: 'notice-queue' });
  return ctx;
}

export function notify(ctx: SimContext, playerId: string | undefined, key: string, params?: Record<string, string | number>, kind: Notice['kind'] = 'info'): void {
  ctx.events.emit('notice', { playerId, key, params, kind });
}

export function fx(ctx: SimContext, kind: string, x: number, y: number, a?: number, b?: string): void {
  const q = ctx.transient.fx;
  q.push({ kind, x, y, a, b });
  if (q.length > 400) q.splice(0, q.length - 400);
}

/** Allocate a stable id. Ids are persisted (state.ids) so they never collide after load. */
export function newId(ctx: SimContext, prefix: string): string {
  return `${prefix}${(ctx.state.ids.next++).toString(36)}`;
}

/** Typed accessor for system-owned extension state. */
export function ext<T>(ctx: SimContext, key: string, init: () => T): T {
  let v = ctx.state.ext[key] as T | undefined;
  if (v === undefined) {
    v = init();
    ctx.state.ext[key] = v as unknown;
  }
  return v;
}

/** Per-context cache helper (transient, never saved). */
export function cache<T>(ctx: SimContext, key: string, init: () => T): T {
  let v = ctx.transient.caches.get(key) as T | undefined;
  if (v === undefined) {
    v = init();
    ctx.transient.caches.set(key, v);
  }
  return v;
}

export function invalidateCache(ctx: SimContext, prefix: string): void {
  for (const k of [...ctx.transient.caches.keys()]) if (k.startsWith(prefix)) ctx.transient.caches.delete(k);
}
