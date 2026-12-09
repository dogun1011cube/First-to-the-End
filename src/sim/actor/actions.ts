/**
 * SYSTEM 16 — Interaction framework: timed actions with validation, progress, interruption and
 * completion. Each action kind registers a handler; commands start actions, the scheduler advances
 * them, movement or damage interrupts them. Instant interactions are handled directly by commands.
 *
 * Target strings: node:<id> | structure:<id> | ground:<id> | water:<x>,<z> | creature:<id> |
 * npc:<id> | self | recipe:<id>.
 */
import type { ActionState, SimContext } from '../context';
import type { PlayerState } from '../state';

export interface ActionBegin {
  duration: number;
  data?: Record<string, string | number>;
}

export interface ActionHandler {
  kind: string;
  /** Validate and compute duration. Return a string error to refuse. */
  begin(ctx: SimContext, p: PlayerState, target: string, data: Record<string, string | number>): ActionBegin | string;
  /** Optional per-tick hook (e.g. construction progresses gradually). Return an error to abort. */
  tick?(ctx: SimContext, p: PlayerState, a: ActionState, dt: number): string | null;
  /** Called at progress 1. Return 'repeat' to restart with a freshly validated duration. */
  complete(ctx: SimContext, p: PlayerState, a: ActionState): 'done' | 'repeat' | string;
  /** Whether moving cancels the action (default true). */
  stationary?: boolean;
}

const HANDLERS = new Map<string, ActionHandler>();

export function registerAction(h: ActionHandler): void {
  HANDLERS.set(h.kind, h);
}

export function actionHandler(kind: string): ActionHandler | undefined {
  return HANDLERS.get(kind);
}

export function currentAction(ctx: SimContext, playerId: string): ActionState | undefined {
  return ctx.transient.actions[playerId];
}

export function startAction(ctx: SimContext, p: PlayerState, kind: string, target: string, data: Record<string, string | number> = {}): string | null {
  if (!p.status.alive) return 'dead';
  const h = HANDLERS.get(kind);
  if (!h) return 'unknown_action';
  const r = h.begin(ctx, p, target, data);
  if (typeof r === 'string') return r;
  const prev = ctx.transient.actions[p.id];
  if (prev) cancelAction(ctx, p.id, 'replaced');
  ctx.transient.actions[p.id] = {
    kind,
    target,
    startedAt: ctx.now,
    duration: Math.max(0.05, r.duration),
    progress: 0,
    data: { ...data, ...(r.data ?? {}) },
    origin: { x: p.location.x, z: p.location.z },
  };
  ctx.events.emit('interaction.started', { playerId: p.id, action: kind, target });
  return null;
}

export function cancelAction(ctx: SimContext, playerId: string, reason: string): boolean {
  const a = ctx.transient.actions[playerId];
  if (!a) return false;
  delete ctx.transient.actions[playerId];
  ctx.events.emit('interaction.interrupted', { playerId, action: a.kind, target: a.target, reason });
  return true;
}

/** Advance all actions. Runs at the frame tier so progress bars are smooth. */
export function updateActions(ctx: SimContext, dt: number): void {
  for (const [pid, a] of Object.entries(ctx.transient.actions)) {
    const p = ctx.state.players[pid];
    const h = HANDLERS.get(a.kind);
    if (!p || !h || !p.status.alive) {
      delete ctx.transient.actions[pid];
      continue;
    }
    if (h.stationary !== false && Math.hypot(p.location.x - a.origin.x, p.location.z - a.origin.z) > 1.5) {
      cancelAction(ctx, pid, 'moved');
      continue;
    }
    if (h.tick) {
      const err = h.tick(ctx, p, a, dt);
      if (err) {
        cancelAction(ctx, pid, err);
        continue;
      }
    }
    if (a.duration > 0 && Number.isFinite(a.duration)) a.progress = Math.min(1, a.progress + dt / a.duration);
    if (a.progress < 1) continue;
    const res = h.complete(ctx, p, a);
    if (ctx.transient.actions[pid] !== a) continue; // handler replaced/cancelled it
    if (res === 'repeat') {
      const again = h.begin(ctx, p, a.target, a.data);
      if (typeof again === 'string') {
        delete ctx.transient.actions[pid];
        ctx.events.emit('interaction.completed', { playerId: pid, action: a.kind, target: a.target });
        if (again !== 'done') ctx.events.emit('interaction.interrupted', { playerId: pid, action: a.kind, target: a.target, reason: again });
      } else {
        a.progress = 0;
        a.duration = Math.max(0.05, again.duration);
        Object.assign(a.data, again.data ?? {});
        a.startedAt = ctx.now;
      }
    } else {
      delete ctx.transient.actions[pid];
      if (res === 'done') ctx.events.emit('interaction.completed', { playerId: pid, action: a.kind, target: a.target });
      else ctx.events.emit('interaction.interrupted', { playerId: pid, action: a.kind, target: a.target, reason: res });
    }
  }
}

export function parseTarget(target: string): { type: string; id: string } {
  const i = target.indexOf(':');
  return i < 0 ? { type: target, id: '' } : { type: target.slice(0, i), id: target.slice(i + 1) };
}

/** Horizontal distance from the player to a world point. */
export function reach(p: PlayerState, x: number, z: number): number {
  return Math.hypot(p.location.x - x, p.location.z - z);
}

export const INTERACT_RANGE = 3.2;
