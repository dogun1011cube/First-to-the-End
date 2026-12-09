/**
 * SimContext bundles the persistent state with read-only content, the event bus, deterministic
 * randomness and non-persistent transient caches. Every system and command receives one.
 */
import { EventBus } from '../core/events';
import { Rng, deriveSeed, hashString } from '../core/rng';
import type { ContentDB } from './content/loader';
import type { GameEvents, Notice } from './events';
import type { GameState } from './state';

export interface MoveInput {
  /** Desired horizontal direction in world space (normalized or zero). */
  dx: number;
  dz: number;
  run: boolean;
  jump: boolean;
  crouch: boolean;
  /** Up/down intent for swimming, climbing and flying. */
  dy: number;
  yaw: number;
  /** Holding a guard (blocks frontal hits, slows movement). */
  block?: boolean;
}

export interface MotionState {
  vx: number;
  vy: number;
  vz: number;
  grounded: boolean;
  mode: 'walk' | 'run' | 'crouch' | 'swim' | 'climb' | 'fly' | 'fall';
  px: number; // previous position (for render interpolation)
  py: number;
  pz: number;
  airTime: number;
  lastSafe?: { x: number; y: number; z: number };
  /** Active dodge dash velocity. */
  dash?: { vx: number; vz: number; until: number };
}

export interface ActionState {
  kind: string; // 'gather' | 'craft' | 'build' | 'study' | 'repair' | ...
  target: string;
  startedAt: number;
  duration: number;
  progress: number; // 0..1
  data: Record<string, string | number>;
  origin: { x: number; z: number };
}

export interface Transient {
  actions: Record<string, ActionState>;
  inputs: Record<string, MoveInput>;
  motion: Record<string, MotionState>;
  /** Per-site caches owned by world modules (terrain samplers, spatial indexes). */
  caches: Map<string, unknown>;
  /** Pending UI notices per player id ('*' = broadcast). */
  notices: Notice[];
  statVersion: number;
  rngCounter: number;
  rngTick: number;
  /** Combat cooldowns, attack timers and other short-lived timers. */
  timers: Record<string, number>;
  /** In-flight projectiles (short-lived; never persisted). */
  projectiles: import('./combat/combat').Projectile[];
}

export interface SimContext {
  state: GameState;
  content: ContentDB;
  events: EventBus<GameEvents>;
  transient: Transient;
  /** Deterministic RNG stream for this tick: same seed + tick + stream + call order => same numbers. */
  rng(stream: string): Rng;
  readonly now: number;
  /** True for the process that owns authoritative state (local single-player or server). */
  authority: boolean;
}

export function createTransient(): Transient {
  return { actions: {}, inputs: {}, motion: {}, caches: new Map(), notices: [], statVersion: 0, rngCounter: 0, rngTick: -1, timers: {}, projectiles: [] };
}

export function createContext(state: GameState, content: ContentDB, opts: { authority?: boolean } = {}): SimContext {
  const transient = createTransient();
  const worldSeed = hashString(state.meta.seed);
  const events = new EventBus<GameEvents>(() => ({ tick: state.meta.tick, time: state.meta.time }), { historySize: 2000 });
  const ctx: SimContext = {
    state,
    content,
    events,
    transient,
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
