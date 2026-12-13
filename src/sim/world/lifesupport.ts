/**
 * SYSTEM: life support and airlocks.
 *
 * An oxygen generator (object function `lifesupport`) with power fills the room it stands in with
 * air. The room is a flood fill from the generator's tiles through open space, stopping at solid
 * tiles, full-solid objects and closed airtight doors (door function with `airtight`). The air
 * holds only if the fill closes within the generator's `area` tiles and every open tile has a
 * back wall; an open door, a door that is not airtight or a missing back wall lets it out.
 *
 * Sealed rooms live in a transient cache keyed by tile and are rebuilt every medium tick (≈ 1 s),
 * so knocking out a wall tile empties the room within a second. A player standing in one breathes
 * whatever the planet's air, and the room is kept at least `warm` °C (see survival exposure()).
 *
 * Doors with `auto` (the airlock) close themselves that many seconds after being opened, once
 * nobody stands in the doorway.
 */
import { cache, type SimContext } from '../context';
import type { ObjectDef, ObjectFunction } from '../content/types';
import type { ObjectState } from '../state';
import { WORLD_HEIGHT } from './constants';
import { bodiesOverlap } from './objects';

type LifeFn = Extract<ObjectFunction, { type: 'lifesupport' }>;
type DoorFn = Extract<ObjectFunction, { type: 'door' }>;

export const DEFAULT_WARM = 18;

export type AirStatus = 'working' | 'no_power' | 'leak' | 'door_leak' | 'no_wall';

interface AirCache {
  /** Tile key → the warmest room temperature kept there. */
  tiles: Map<number, number>;
}

function airCache(ctx: SimContext): AirCache {
  return cache(ctx, 'lifesupport', () => ({ tiles: new Map<number, number>() }));
}

export function lifeFn(ctx: SimContext, def: string): LifeFn | undefined {
  return ctx.content.fn(def, 'lifesupport') as LifeFn | undefined;
}

function doorFn(def: ObjectDef | undefined): DoorFn | undefined {
  return def?.functions?.find((f) => f.type === 'door') as DoorFn | undefined;
}

export interface RoomFill {
  status: Exclude<AirStatus, 'no_power'>;
  tiles: number[];
  /** Where the air escapes: the first open tile without a back wall, or the leaking door. */
  at?: { x: number; y: number };
}

export interface FillOptions {
  /** Every open tile needs a back wall (air does; gravity does not). Default true. */
  walls?: boolean;
  /** Doors bound the room whether open or not (gravity). Default false: only closed airtight doors hold. */
  doorsBound?: boolean;
}

/** Flood-fill the room around an object, as the air would (or as `opts` say). */
export function fillRoom(ctx: SimContext, o: ObjectState, limit: number, opts: FillOptions = {}): RoomFill {
  const needWalls = opts.walls ?? true;
  const w = ctx.world;
  const def = ctx.content.maps.objects.get(o.def);
  const [ow, oh] = def?.size ?? [1, 1];
  const seen = new Set<number>();
  const queue: Array<[number, number]> = [];
  for (let dx = 0; dx < ow; dx++) for (let dy = 0; dy < oh; dy++) {
    const x = w.wrap(o.x + dx), y = o.y - dy;
    const k = w.key(x, y);
    if (!seen.has(k)) { seen.add(k); queue.push([x, y]); }
  }
  const tiles: number[] = [];
  let noWall: { x: number; y: number } | undefined;
  while (queue.length) {
    const [x, y] = queue.pop()!;
    tiles.push(w.key(x, y));
    if (tiles.length > limit) return { status: 'leak', tiles: [] };
    if (needWalls && !noWall && w.tiles.bg(x, y) === 0) noWall = { x, y };
    for (const [nx0, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
      if (ny < 0 || ny >= WORLD_HEIGHT) return { status: 'leak', tiles: [] };
      const nx = w.wrap(nx0);
      const k = w.key(nx, ny);
      if (seen.has(k)) continue;
      if (w.reg.solid[w.tiles.fg(nx, ny)] === 1) continue;
      const n = w.objectAt(nx, ny);
      if (n && n.id !== o.id) {
        const nd = ctx.content.maps.objects.get(n.def);
        const door = doorFn(nd);
        if (door) {
          if (opts.doorsBound || (!n.state.open && door.airtight)) continue;
          return { status: 'door_leak', tiles: [], at: { x: n.x, y: n.y } };
        }
        if (nd?.solid === 'full') continue;
      }
      seen.add(k);
      queue.push([nx, ny]);
    }
  }
  if (noWall) return { status: 'no_wall', tiles: [], at: noWall };
  return { status: 'working', tiles };
}

/** Medium-tier update: rebuild sealed rooms and close airlocks. */
export function updateLifeSupport(ctx: SimContext): void {
  const air = airCache(ctx);
  air.tiles.clear();
  for (const o of Object.values(ctx.state.objects)) {
    const def = ctx.content.maps.objects.get(o.def);
    if (!def?.functions) continue;
    const door = doorFn(def);
    if (door?.auto) closeBehind(ctx, o, def, door.auto);
    const f = def.functions.find((fn) => fn.type === 'lifesupport') as LifeFn | undefined;
    if (!f) continue;
    const powered = !!o.state.powered && Number(o.state.supply ?? 1) > 0;
    if (!powered) { setStatus(o, 'no_power'); continue; }
    const room = fillRoom(ctx, o, f.area);
    setStatus(o, room.status, room.status === 'working' ? room.tiles.length : undefined, room.at);
    if (room.status !== 'working') continue;
    const warm = f.warm ?? DEFAULT_WARM;
    for (const k of room.tiles) air.tiles.set(k, Math.max(warm, air.tiles.get(k) ?? -Infinity));
  }
}

function setStatus(o: ObjectState, status: AirStatus, area?: number, at?: { x: number; y: number }): void {
  o.state.status = status;
  if (area === undefined) delete o.state.room;
  else o.state.room = area;
  if (at) { o.state.leakX = at.x; o.state.leakY = at.y; }
  else { delete o.state.leakX; delete o.state.leakY; }
}

function closeBehind(ctx: SimContext, o: ObjectState, def: ObjectDef, after: number): void {
  if (!o.state.open) { delete o.state.openSince; return; }
  const since = typeof o.state.openSince === 'number' ? o.state.openSince : (o.state.openSince = ctx.now);
  if (ctx.now - since < after) return;
  const [ow, oh] = def.size;
  if (bodiesOverlap(ctx, o.x, o.y - oh + 1, o.x + ow, o.y + 1)) return;
  o.state.open = false;
  delete o.state.openSince;
  ctx.events.emit('door.toggled', { objectId: o.id, open: false });
}

/** The temperature a sealed, aired room keeps at a tile, or undefined outside one. */
export function airAt(ctx: SimContext, x: number, y: number): number | undefined {
  const tiles = airCache(ctx).tiles;
  if (!tiles.size) return undefined;
  const w = ctx.world;
  return tiles.get(w.key(w.wrap(Math.floor(x)), Math.floor(y)));
}
