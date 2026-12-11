/**
 * Doors under attack. A closed door stops creatures as it stops players, so a hostile chasing
 * prey on the far side of one batters it instead (see updateCreatures). Each door has hit points
 * (its door function's `hp`, default DOOR_HP), kept in `o.state.doorHp` once damaged (apart from `o.hp`, which is how hard a
 * player's tool finds it); at zero it breaks
 * (removed, nothing dropped) and every player is told. A damaged door left alone for a minute is
 * mended a little every slow tick (5 % of its hit points per 10 s): a simplification standing in
 * for whoever lives behind it fixing the hinges.
 *
 * Barriers (a palisade: function `barrier`) take blows and mend the same way, but never open:
 * a hostile meeting one on its way to prey batters it instead of vaulting it.
 */
import { fx, notify, type SimContext } from '../context';
import type { ObjectState } from '../state';
import { removeObject } from './objects';
import { wrapDx } from './constants';

export const DOOR_HP = 60;
/** Seconds without a blow before a damaged door starts to mend. */
export const MEND_AFTER = 60;

export function isDoor(ctx: SimContext, o: ObjectState): boolean {
  return !!ctx.content.maps.objects.get(o.def)?.functions?.some((f) => f.type === 'door');
}

/** A door or a barrier: something hostiles batter down. */
export function isBreakable(ctx: SimContext, o: ObjectState): boolean {
  return !!ctx.content.maps.objects.get(o.def)?.functions?.some((f) => f.type === 'door' || f.type === 'barrier');
}

export function doorMaxHp(ctx: SimContext, o: ObjectState): number {
  const f = ctx.content.maps.objects.get(o.def)?.functions?.find((fn) => fn.type === 'door' || fn.type === 'barrier') as { hp?: number } | undefined;
  return f?.hp ?? DOOR_HP;
}

export function doorHp(ctx: SimContext, o: ObjectState): number {
  return typeof o.state.doorHp === 'number' ? o.state.doorHp : doorMaxHp(ctx, o);
}

/** A closed door, or a barrier, in the column just ahead of a body (feet at footY), if any. */
export function closedDoorAhead(ctx: SimContext, x: number, footY: number, w: number, h: number, dir: number): ObjectState | null {
  const tx = Math.floor(x + dir * (w / 2 + 0.3));
  for (let ty = Math.floor(footY - 0.5); ty >= Math.floor(footY - h + 0.2); ty--) {
    const o = ctx.world.objectAt(tx, ty);
    if (o && !o.state.open && isBreakable(ctx, o)) return o;
  }
  return null;
}

/**
 * The nearest closed door or barrier between x and x + dx, at the height of a body (feet at
 * footY, h tall), if any. Nobody bites or strikes through one, save guards' spears (see
 * settlement/ai THROUGH_REACH).
 */
export function shutBetween(ctx: SimContext, x: number, footY: number, h: number, dx: number): ObjectState | null {
  const dir = Math.sign(dx);
  if (!dir) return null;
  const W = ctx.world.width;
  for (let step = 0; step <= Math.ceil(Math.abs(dx)); step++) {
    const tx = Math.floor(ctx.world.wrap(x + dir * step));
    for (let ty = Math.floor(footY - 0.5); ty >= Math.floor(footY - h + 0.2); ty--) {
      const o = ctx.world.objectAt(tx, ty);
      if (!o || o.state.open || !isBreakable(ctx, o)) continue;
      const ox = dir * wrapDx(x, o.x + 0.5, W);
      if (ox > 0 && ox < Math.abs(dx)) return o;
    }
  }
  return null;
}

/** Hit a door. Returns true if it broke. */
export function damageDoor(ctx: SimContext, o: ObjectState, amount: number, by?: string): boolean {
  if (amount <= 0 || !ctx.state.objects[o.id]) return false;
  const hp = Math.round((doorHp(ctx, o) - amount) * 10) / 10;
  o.state.doorHitAt = ctx.now;
  fx(ctx, 'doorHit', o.x + 0.5, o.y - 1.5, Math.round(amount), o.def);
  if (hp > 0) {
    o.state.doorHp = hp;
    return false;
  }
  const def = ctx.content.maps.objects.get(o.def);
  const pos = { x: Math.floor(o.x), y: Math.floor(o.y) };
  removeObject(ctx, o, 'broken', { drop: false, ...(by ? { by } : {}) });
  notify(ctx, undefined, 'msg.doorBroken', { object: def?.id ?? o.def, x: pos.x, y: pos.y }, 'bad');
  ctx.events.emit('door.broken', { objectId: o.id, def: o.def, x: o.x, y: o.y, by });
  return true;
}

/** Slow tier: damaged doors left alone mend a little. */
export function mendDoors(ctx: SimContext): void {
  for (const o of Object.values(ctx.state.objects)) {
    if (typeof o.state.doorHp !== 'number' || ctx.now - Number(o.state.doorHitAt ?? 0) < MEND_AFTER) continue;
    const max = doorMaxHp(ctx, o);
    const hp = Math.min(max, o.state.doorHp + max * 0.05);
    if (hp >= max) {
      delete o.state.doorHp;
      delete o.state.doorHitAt;
    } else o.state.doorHp = Math.round(hp * 10) / 10;
  }
}
