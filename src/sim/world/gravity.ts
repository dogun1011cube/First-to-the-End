/**
 * SYSTEM: gravity. A planet's gravity (`planet.gravity`, 1 = home) pulls everything on it. Where it
 * is (almost) nothing — the orbital station — players float: their suit's thrusters push them in
 * any direction and they drift to a stop (see actor/physics), and loose items hang where they are.
 *
 * A powered gravity generator (object function `gravity`) gives the room it stands in `strength`
 * gravity. The room is a flood fill like the oxygen generator's (world/lifesupport), bounded by
 * solid tiles, full-solid objects and doors, but it needs no back walls; a room bigger than the
 * generator's `area` (or open to space) gets none. Rooms are rebuilt every medium tick (≈ 1 s).
 * Generators do nothing on worlds that have gravity of their own.
 */
import { cache, type SimContext } from '../context';
import type { ObjectFunction } from '../content/types';
import { fillRoom } from './lifesupport';

type GravFn = Extract<ObjectFunction, { type: 'gravity' }>;

/** Below this a world counts as weightless. */
export const ZERO_G = 0.05;

export type GravityStatus = 'working' | 'no_power' | 'too_big' | 'not_needed';

interface GravCache {
  /** Tile key → the strongest field over it. */
  tiles: Map<number, number>;
}

function gravCache(ctx: SimContext): GravCache {
  return cache(ctx, 'gravity', () => ({ tiles: new Map<number, number>() }));
}

export function gravFn(ctx: SimContext, def: string): GravFn | undefined {
  return ctx.content.fn(def, 'gravity') as GravFn | undefined;
}

/** The world's own gravity (1 = home). */
export function worldGravity(ctx: SimContext): number {
  return ctx.state.world.planet.gravity ?? 1;
}

/** Gravity at a point: the world's, or a generator's field inside a weightless world. */
export function gravityAt(ctx: SimContext, x: number, y: number): number {
  const g = worldGravity(ctx);
  if (g >= ZERO_G) return g;
  const tiles = gravCache(ctx).tiles;
  if (!tiles.size) return g;
  const w = ctx.world;
  return tiles.get(w.key(w.wrap(Math.floor(x)), Math.floor(y))) ?? g;
}

/**
 * Gravity on a body standing at (x, y) (its feet) and `h` tall: the stronger of the field at its
 * feet and at its middle, so a tall body in a low room still feels the room's gravity.
 */
export function gravityOn(ctx: SimContext, x: number, y: number, h: number): number {
  const g = worldGravity(ctx);
  if (g >= ZERO_G) return g;
  return Math.max(gravityAt(ctx, x, y - 0.3), gravityAt(ctx, x, y - h * 0.5));
}

/** Medium tier: rebuild the fields of working gravity generators. */
export function updateGravity(ctx: SimContext): void {
  const fields = gravCache(ctx).tiles;
  fields.clear();
  const weightless = worldGravity(ctx) < ZERO_G;
  for (const o of Object.values(ctx.state.objects)) {
    const f = gravFn(ctx, o.def);
    if (!f) continue;
    let status: GravityStatus;
    if (!weightless) status = 'not_needed';
    else if (!o.state.powered || Number(o.state.supply ?? 1) <= 0) status = 'no_power';
    else {
      const room = fillRoom(ctx, o, f.area, { walls: false, doorsBound: true });
      if (room.status === 'working') {
        status = 'working';
        for (const k of room.tiles) fields.set(k, Math.max(f.strength, fields.get(k) ?? 0));
        o.state.room = room.tiles.length;
      } else status = 'too_big';
    }
    o.state.status = status;
    if (status !== 'working') delete o.state.room;
  }
}
