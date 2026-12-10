/**
 * SYSTEM: housing check. A house is the room around a player's bed:
 *
 *   flood fill from the bed through open space, stopping at solid tiles, platforms and doors.
 *   It must close within MAX_AREA tiles (else it leaks / is outdoors), be at least MIN_AREA,
 *   have a back wall behind every open tile, hold exactly one bed, and have a door on its edge,
 *   a light source and another piece of furniture (table, chair, lamp…) inside.
 *
 * The result is cached per bed in the settlement state and refreshed every slow tick, so a broken
 * wall or a stolen torch costs the occupant their home (and their mood) within seconds.
 */
import type { SimContext } from '../context';
import type { ObjectDef } from '../content/types';
import type { ObjectState } from '../state';
import { K_PLATFORM } from '../content/tiles';
import { CHUNK_SHIFT, WORLD_HEIGHT } from '../world/constants';
import { settlement, type HouseState } from './state';

export const MIN_AREA = 20;
export const MAX_AREA = 400;

export type HouseReason = 'not_enclosed' | 'too_small' | 'missing_wall' | 'two_beds' | 'no_door' | 'no_light' | 'no_furniture' | 'no_bed';

export interface HouseReport {
  ok: boolean;
  reason?: HouseReason;
  at?: { x: number; y: number };
  area: number;
  comfort: number;
  door?: string;
  /** Every door on the room's edge. */
  doors: string[];
  light?: string;
  furniture: string[];
  beds: string[];
}

function fnOf(def: ObjectDef, type: string): boolean {
  return !!def.functions?.some((f) => f.type === type);
}

function comfortOf(def: ObjectDef): number {
  let v = 0;
  for (const f of def.functions ?? []) if (f.type === 'comfort') v += (f as { value?: number }).value ?? 1;
  return v;
}

/** Check the room around a bed object. */
export function checkHouse(ctx: SimContext, bed: ObjectState): HouseReport {
  const w = ctx.world;
  const bedDef = ctx.content.maps.objects.get(bed.def);
  const report: HouseReport = { ok: false, area: 0, comfort: 0, furniture: [], beds: [], doors: [] };
  if (!bedDef || !fnOf(bedDef, 'bed')) return { ...report, reason: 'no_bed' };
  const isDoor = (o: ObjectState | undefined): boolean => {
    const d = o ? ctx.content.maps.objects.get(o.def) : undefined;
    return !!d && fnOf(d, 'door');
  };
  const boundary = (x: number, y: number): boolean => {
    if (y < 0 || y >= WORLD_HEIGHT) return true;
    const t = w.tiles.fg(x, y);
    if (w.reg.solid[t] === 1 || w.reg.kind[t] === K_PLATFORM) return true;
    const o = w.objectAt(x, y);
    if (!o) return false;
    if (isDoor(o)) return true;
    const d = ctx.content.maps.objects.get(o.def);
    return d?.solid === 'full';
  };
  const seen = new Set<number>();
  const queue: Array<[number, number]> = [];
  const [bw, bh] = bedDef.size;
  for (let dx = 0; dx < bw; dx++) for (let dy = 0; dy < bh; dy++) {
    const x = bed.x + dx, y = bed.y - dy;
    const k = w.key(x, y);
    if (!seen.has(k)) { seen.add(k); queue.push([x, y]); }
  }
  const inside: Array<[number, number]> = [];
  let missing: { x: number; y: number } | undefined;
  let door: string | undefined;
  const doors: string[] = [];
  while (queue.length) {
    const [x, y] = queue.pop()!;
    inside.push([x, y]);
    if (inside.length > MAX_AREA) return { ...report, reason: 'not_enclosed', area: inside.length };
    if (!missing && w.tiles.bg(x, y) === 0) missing = { x: w.wrap(x), y };
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
      const k = w.key(nx, ny);
      if (seen.has(k)) continue;
      if (boundary(nx, ny)) {
        const o = w.objectAt(nx, ny);
        if (isDoor(o)) {
          door ??= o!.id;
          if (!doors.includes(o!.id)) doors.push(o!.id);
        }
        continue;
      }
      seen.add(k);
      queue.push([nx, ny]);
    }
  }
  report.area = inside.length;
  report.door = door;
  report.doors = doors.sort();
  // Objects standing in the room.
  const objs = new Map<string, ObjectState>();
  for (const [x, y] of inside) {
    const o = w.objectAt(x, y);
    if (o) objs.set(o.id, o);
  }
  let comfort = Math.min(10, inside.length / 20);
  for (const o of objs.values()) {
    const d = ctx.content.maps.objects.get(o.def);
    if (!d) continue;
    if (fnOf(d, 'bed')) report.beds.push(o.id);
    else if (fnOf(d, 'comfort')) report.furniture.push(o.id);
    if (fnOf(d, 'light') && !report.light) report.light = o.id;
    comfort += comfortOf(d);
  }
  report.comfort = Math.round(comfort * 10) / 10;
  if (inside.length < MIN_AREA) return { ...report, reason: 'too_small' };
  if (missing) return { ...report, reason: 'missing_wall', at: missing };
  if (report.beds.length > 1) return { ...report, reason: 'two_beds' };
  if (!door) return { ...report, reason: 'no_door' };
  if (!report.light) return { ...report, reason: 'no_light' };
  if (!report.furniture.length) return { ...report, reason: 'no_furniture' };
  return { ...report, ok: true };
}

/** Is this object a bed a player owns (a potential house)? */
export function isPlayerBed(ctx: SimContext, o: ObjectState): boolean {
  if (o.owner === 'world') return false;
  const d = ctx.content.maps.objects.get(o.def);
  return !!d && fnOf(d, 'bed');
}

/** Re-check one house and store the result. Returns the stored state. */
export function refreshHouse(ctx: SimContext, bedId: string): HouseState | null {
  const s = settlement(ctx);
  const bed = ctx.state.objects[bedId];
  if (!bed || !isPlayerBed(ctx, bed)) {
    delete s.houses[bedId];
    return null;
  }
  const r = checkHouse(ctx, bed);
  const prev = s.houses[bedId];
  const h: HouseState = { bed: bedId, ok: r.ok, area: r.area, comfort: r.comfort, checkedAt: ctx.now, ...(r.reason ? { reason: r.reason } : {}), ...(r.at ? { at: r.at } : {}), ...(r.doors.length ? { doors: r.doors } : {}), ...(prev?.owner ? { owner: prev.owner } : {}) };
  s.houses[bedId] = h;
  return h;
}

/** Re-check every house (only beds in loaded chunks; others keep their last result). */
export function refreshHouses(ctx: SimContext): void {
  const s = settlement(ctx);
  for (const id of Object.keys(s.houses)) {
    const bed = ctx.state.objects[id];
    if (!bed) { delete s.houses[id]; continue; }
    if (!ctx.world.tiles.hasChunk(bed.x >> CHUNK_SHIFT, bed.y >> CHUNK_SHIFT)) continue;
    refreshHouse(ctx, id);
  }
}
