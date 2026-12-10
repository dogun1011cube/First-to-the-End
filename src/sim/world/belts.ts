/**
 * Belt geometry shared by drop logistics and walker physics: which conveyor (if any) a point
 * rests on, and which way it runs. Conveyors are 1×1 objects with a solid top; `state.dir` is
 * 1 (right) or -1 (left).
 */
import type { SimContext } from '../context';
import type { ObjectState } from '../state';

export function dirOf(o: ObjectState): 1 | -1 {
  return o.state.dir === -1 ? -1 : 1;
}

/** The belt whose top surface the point (an item's or walker's feet) rests on. */
export function beltAt(ctx: SimContext, x: number, y: number): { o: ObjectState; dir: 1 | -1; speed: number } | null {
  const ty = Math.round(y);
  if (Math.abs(y - ty) > 0.02) return null;
  const o = ctx.world.objectAt(ctx.world.wrap(Math.floor(x)), ty);
  if (!o || o.y !== ty) return null;
  const f = ctx.content.fn(o.def, 'conveyor');
  return f ? { o, dir: dirOf(o), speed: f.speed } : null;
}

/** Extra horizontal speed for a walker whose feet rest on a belt (0 when not on one). */
export function beltPush(ctx: SimContext, x: number, y: number): number {
  const b = beltAt(ctx, x, y);
  return b ? b.dir * b.speed : 0;
}
