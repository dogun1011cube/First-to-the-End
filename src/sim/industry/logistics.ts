/**
 * SYSTEM: logistics — conveyor belts and inserters (the item half of the factory chain).
 *
 * Belts carry real dropped items: a drop resting on a belt's top surface is "held" by the belt and
 * slides along it at the belt's speed instead of running normal drop physics (and is not pulled
 * toward players). Items keep a minimum spacing and queue up behind each other. At the end of a
 * belt an item moves onto the next belt if it faces the same way, goes into a storage object in
 * front (a chest, or a machine that wants it as a recipe input or fuel), waits if that is full or
 * blocked, or falls off the end when nothing is there. Players standing on a belt ride it.
 *
 * Inserters (powered, 1×1) take one item at a time from the storage behind them and put it into
 * the storage in front, or onto the belt in front. From a machine they only take what is not an
 * input of its recipe (its products); they never take a generator's fuel. An optional filter limits
 * them to one item.
 *
 * Ramp belts lift items one tile: a ramp sits one row above the belt that feeds it, its low end
 * toward that belt, and items climb it onto the belt (or ramp) beyond its high end. (Going down
 * needs no ramp: items fall off the end of a belt onto whatever is below.) Sorter belts carry items
 * like a belt, but an item matching the sorter's filter drops out through its bottom at the middle,
 * into the chest or machine below or onto the belt below; if nothing there takes it, it waits.
 * Merger belts join lines: a belt line that ends right above a merger (one row up, the next column)
 * drops its items into the merger's middle only where the line below has room, and waits otherwise.
 *
 * Direction (`state.dir`, 1 = right, -1 = left) is set from the placer's facing and flipped by
 * right-clicking a belt or with the inserter's panel. Everything persistent lives in object state
 * and the drops themselves, so belts resume exactly after loading.
 */
import { type SimContext } from '../context';
import type { ObjectFunction } from '../content/types';
import type { DropState, ItemStack, ObjectState, PlayerState } from '../state';
import { Transaction, capacityFor, countItem, getInventory } from '../actor/inventory';
import { canUseObject } from '../world/objects';
import { spawnDrop } from '../world/drops';
import { wrapDx } from '../world/constants';
import { beltAt, dirOf } from '../world/belts';
import { crafterFn, fuelValue, powerFn, powerNetworks, sinkShare } from './power';
import { conditionHolds } from './circuits';

export { beltAt, dirOf };

export type ConveyorFn = Extract<ObjectFunction, { type: 'conveyor' }>;
export type InserterFn = Extract<ObjectFunction, { type: 'inserter' }>;
export type SorterFn = Extract<ObjectFunction, { type: 'sorter' }>;

/** Minimum distance between item centres on a belt. */
export const BELT_GAP = 0.55;
/** Half the width an item occupies on a belt. */
const HALF = 0.28;
/** Most units of one recipe input a machine accepts from belts (in batches). */
const INPUT_BATCHES = 4;
/** Most fuel units a generator accepts from belts. */
const FUEL_STOCK = 10;
/** Transient cache key: ids of drops held by belts this frame (drop physics skips them). */
export const HELD_DROPS = 'drops.held';

export function conveyorFn(ctx: SimContext, def: string): ConveyorFn | undefined {
  return ctx.content.fn(def, 'conveyor');
}

export function inserterFn(ctx: SimContext, def: string): InserterFn | undefined {
  return ctx.content.fn(def, 'inserter');
}

export function sorterFn(ctx: SimContext, def: string): SorterFn | undefined {
  return ctx.content.fn(def, 'sorter');
}

export function isRamp(ctx: SimContext, o: ObjectState): boolean {
  return !!conveyorFn(ctx, o.def)?.ramp;
}

// ───────────────────────── what a storage object accepts ─────────────────────────

/** How many of `item` this storage object will take from automation right now. */
export function acceptCount(ctx: SimContext, target: ObjectState, item: string): number {
  if (!target.inventoryId) return 0;
  const inv = getInventory(ctx, target.inventoryId);
  const cap = capacityFor(ctx, inv, item);
  if (cap <= 0) return 0;
  if (crafterFn(ctx, target.def)) {
    const r = typeof target.state.recipe === 'string' ? ctx.content.maps.recipes.get(target.state.recipe) : undefined;
    const need = r?.inputs.find((i) => i.item === item);
    if (!need) return 0;
    return Math.max(0, Math.min(cap, need.count * INPUT_BATCHES - countItem(inv, item)));
  }
  const pw = powerFn(ctx, target.def);
  if (pw) {
    if (pw.role !== 'source' || pw.source !== 'fuel' || fuelValue(ctx, item) <= 0) return 0;
    return Math.max(0, Math.min(cap, FUEL_STOCK - countItem(inv, item)));
  }
  return cap;
}

/** Whether automation may take `item` out of this storage object. */
function canTake(ctx: SimContext, src: ObjectState, item: string): boolean {
  if (crafterFn(ctx, src.def)) {
    const r = typeof src.state.recipe === 'string' ? ctx.content.maps.recipes.get(src.state.recipe) : undefined;
    return !r || !r.inputs.some((i) => i.item === item);
  }
  if (powerFn(ctx, src.def)) return false; // never a generator's fuel
  return true;
}

function storageAt(ctx: SimContext, x: number, y: number, self: string): ObjectState | undefined {
  const o = ctx.world.objectAt(ctx.world.wrap(x), y);
  return o && o.id !== self && o.inventoryId ? o : undefined;
}

// ───────────────────────── belts ─────────────────────────

type Exit = 'pass' | 'climb' | 'merge' | 'blocked' | 'consumed' | 'fall';

/** Whether an item could be put down on a belt row at x without crowding another. */
function beltEntryFree(ctx: SimContext, x: number, y: number): boolean {
  const W = ctx.world.width;
  for (const d of Object.values(ctx.state.drops)) {
    if (Math.abs(d.y - y) < 0.3 && Math.abs(wrapDx(d.x, x, W)) < BELT_GAP) return false;
  }
  return true;
}

/** What happens to an item reaching the edge of its belt tile. */
function beltExit(ctx: SimContext, d: DropState, belt: ObjectState, dir: 1 | -1): Exit {
  const w = ctx.world;
  const tx = belt.x + dir, row = belt.y;
  const level = w.objectAt(w.wrap(tx), row);
  const up = w.objectAt(w.wrap(tx), row - 1);
  // A ramp one row up, low end this way: climb onto it if its foot is clear.
  if (!level && up && up.y === row - 1 && isRamp(ctx, up) && dirOf(up) === dir) {
    return beltEntryFree(ctx, dir > 0 ? tx + HALF : tx + 1 - HALF, row - 1) ? 'climb' : 'blocked';
  }
  const next = level ?? up;
  if (next) {
    // Ramps are only entered from below; a flat belt passes items on along the same row.
    if (conveyorFn(ctx, next.def)) return next.y === row && dirOf(next) === dir && !isRamp(ctx, next) ? 'pass' : 'blocked';
    if (next.inventoryId) {
      const n = Math.min(d.stack.count, acceptCount(ctx, next, d.stack.item));
      if (n <= 0) return 'blocked';
      const part: ItemStack = { ...d.stack, count: n };
      if (!new Transaction(ctx).add(next.inventoryId, part).commit().ok) return 'blocked';
      d.stack.count -= n;
      ctx.events.emit('item.delivered', { objectId: next.id, item: part.item, count: n });
      if (d.stack.count > 0) return 'blocked';
      delete ctx.state.drops[d.id];
      return 'consumed';
    }
    return 'blocked';
  }
  if (w.solidAt(w.wrap(tx), row - 1)) return 'blocked';
  // A merger just below the open end: drop in where the line below has a gap.
  const down = w.objectAt(w.wrap(tx), row + 1);
  if (down && down.y === row + 1 && ctx.content.fn(down.def, 'merger')) return beltEntryFree(ctx, tx + 0.5, row + 1) ? 'merge' : 'blocked';
  return 'fall';
}

/**
 * Drop an item out of a sorter: into the storage below (as much as it takes), or onto the belt
 * below if there is room there. 'blocked' leaves it waiting at the sorter's middle.
 */
function sortDown(ctx: SimContext, d: DropState, sorter: ObjectState): 'consumed' | 'moved' | 'blocked' {
  const w = ctx.world;
  const below = w.objectAt(sorter.x, sorter.y + 1);
  if (!below) return 'blocked';
  if (conveyorFn(ctx, below.def)) {
    if (below.y !== sorter.y + 1 || isRamp(ctx, below) || !beltEntryFree(ctx, sorter.x + 0.5, below.y)) return 'blocked';
    d.x = w.wrap(sorter.x + 0.5);
    d.y = below.y;
    d.vx = 0;
    d.vy = 0;
    return 'moved';
  }
  if (!below.inventoryId) return 'blocked';
  const n = Math.min(d.stack.count, acceptCount(ctx, below, d.stack.item));
  if (n <= 0) return 'blocked';
  const part: ItemStack = { ...d.stack, count: n };
  if (!new Transaction(ctx).add(below.inventoryId, part).commit().ok) return 'blocked';
  d.stack.count -= n;
  ctx.events.emit('item.delivered', { objectId: below.id, item: part.item, count: n });
  if (d.stack.count > 0) return 'blocked';
  delete ctx.state.drops[d.id];
  return 'consumed';
}

/** Frame-tier: move items lying on belts. Runs before drop physics, which skips held drops. */
export function updateBelts(ctx: SimContext, dt: number): void {
  const held = new Set<string>();
  ctx.transient.caches.set(HELD_DROPS, held);
  const groups = new Map<string, Array<{ d: DropState; belt: ObjectState; dir: 1 | -1; speed: number }>>();
  for (const d of Object.values(ctx.state.drops)) {
    if (d.vy !== 0 || d.stack.item === 'death_pack') continue;
    const b = beltAt(ctx, d.x, d.y);
    if (!b) continue;
    const key = `${b.o.y}:${b.dir}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    // A signal belt stands still while its condition does not hold.
    const speed = ctx.content.fn(b.o.def, 'gate') && !conditionHolds(ctx, b.o) ? 0 : b.speed;
    g.push({ d, belt: b.o, dir: b.dir, speed });
  }
  const W = ctx.world.width;
  for (const g of groups.values()) {
    const dir = g[0]!.dir;
    // Front of the queue first, so each item knows where the one ahead of it ended up.
    g.sort((a, b) => (b.d.x - a.d.x) * dir);
    let ahead: number | null = null;
    for (const r of g) {
      const { d, belt, speed } = r;
      held.add(d.id);
      const x0 = d.x;
      let nx = x0 + dir * speed * dt;
      if (ahead !== null && Math.abs(wrapDx(x0, ahead, W)) < 3) {
        const limit = x0 + wrapDx(x0, ahead, W) - dir * BELT_GAP;
        if ((nx - limit) * dir > 0) nx = limit;
        if ((nx - x0) * dir < 0) nx = x0;
      }
      // A sorter drops items matching its filter out through its middle.
      const filter = typeof belt.state.filter === 'string' && sorterFn(ctx, belt.def) ? belt.state.filter : null;
      if (filter && d.stack.item === filter) {
        const mid = belt.x + 0.5;
        if ((x0 - mid) * dir <= 0.001 && (nx - mid) * dir >= 0) {
          const res = sortDown(ctx, d, belt);
          belt.state.status = res === 'blocked' ? 'blocked' : 'working';
          if (res === 'consumed') { held.delete(d.id); continue; }
          if (res === 'moved') continue;
          nx = mid;
          d.x = ctx.world.wrap(nx);
          d.vx = 0;
          ahead = nx;
          continue;
        }
      }
      // Crossing out of this belt tile?
      // (x0 lies on this belt tile, so both are in the same wrapped frame.)
      const edgeLocal = dir > 0 ? belt.x + 1 : belt.x;
      if ((nx + dir * HALF - edgeLocal) * dir > 0) {
        const res = beltExit(ctx, d, belt, dir);
        if (res === 'consumed') { held.delete(d.id); continue; }
        if (res === 'blocked') {
          const stop = edgeLocal - dir * HALF;
          if ((nx - stop) * dir > 0) nx = stop;
          if ((nx - x0) * dir < 0) nx = x0;
        }
        // 'climb': once its centre is past the edge it is on the ramp, one row up.
        if (res === 'climb' && (nx - edgeLocal) * dir >= 0) d.y = belt.y - 1;
        // 'merge': once its centre is past the edge it drops into the merger's middle, one row down.
        if (res === 'merge' && (nx - edgeLocal) * dir >= 0) {
          d.x = ctx.world.wrap(belt.x + dir + 0.5);
          d.y = belt.y + 1;
          d.vx = 0;
          continue;
        }
        // 'fall': keep going; once its centre passes the end, hop it clear of the belt so it does not
        // rest half on the edge, and let normal drop physics take over.
        if (res === 'fall' && (nx - edgeLocal) * dir > 0) {
          nx = edgeLocal + dir * Math.max(0.31, (nx - edgeLocal) * dir);
          held.delete(d.id);
        }
      }
      d.x = ctx.world.wrap(nx);
      d.vx = dir * speed;
      ahead = nx;
    }
  }
}

// ───────────────────────── inserters ─────────────────────────

export type InserterStatus = 'working' | 'no_source' | 'no_target' | 'empty' | 'blocked' | 'waiting';

interface InserterPlan {
  status: InserterStatus;
  src?: ObjectState;
  slot?: number;
  store?: ObjectState;
  belt?: { x: number; y: number };
}

function plan(ctx: SimContext, o: ObjectState): InserterPlan {
  const dir = dirOf(o);
  const w = ctx.world;
  const fx = o.x + dir;
  const front = w.objectAt(w.wrap(fx), o.y);
  let out: Pick<InserterPlan, 'store' | 'belt'> | null = null;
  if (front && conveyorFn(ctx, front.def) && front.y === o.y) out = { belt: { x: fx + 0.5, y: front.y } };
  else if (front?.inventoryId && front.id !== o.id) out = { store: front };
  if (!out) return { status: 'no_target' };
  const src = storageAt(ctx, o.x - dir, o.y, o.id);
  if (!src) return { status: 'no_source' };
  if (out.belt && !beltEntryFree(ctx, out.belt.x, out.belt.y)) return { status: 'blocked' };
  const filter = typeof o.state.filter === 'string' ? o.state.filter : null;
  const slots = getInventory(ctx, src.inventoryId!).slots;
  let any = false;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!s || (filter && s.item !== filter) || !canTake(ctx, src, s.item)) continue;
    any = true;
    if (out.store && acceptCount(ctx, out.store, s.item) <= 0) continue;
    return { status: 'working', src, slot: i, ...out };
  }
  return { status: any ? 'blocked' : 'empty' };
}

/** The storage object an inserter takes from (behind it), if any. */
export function inserterSource(ctx: SimContext, o: ObjectState): ObjectState | undefined {
  return storageAt(ctx, o.x - dirOf(o), o.y, o.id);
}

/** Whether an inserter has something to move (used by the power system to count its demand). */
export function inserterReady(ctx: SimContext, o: ObjectState): InserterStatus {
  const st = conditionHolds(ctx, o) ? plan(ctx, o).status : 'waiting';
  o.state.status = st;
  return st;
}

/** Move one item. Atomic: the item ends up in exactly one place. */
function moveOne(ctx: SimContext, o: ObjectState): boolean {
  const pl = plan(ctx, o);
  if (pl.status !== 'working' || !pl.src || pl.slot === undefined) {
    o.state.status = pl.status;
    return false;
  }
  if (pl.store) return new Transaction(ctx).transferSlot(pl.src.inventoryId!, pl.slot, 1, pl.store.inventoryId!).commit().ok;
  const r = new Transaction(ctx).removeSlot(pl.src.inventoryId!, pl.slot, 1).commit();
  const st = r.removed[0];
  if (!r.ok || !st) return false;
  spawnDrop(ctx, { ...st, count: 1 }, pl.belt!.x, pl.belt!.y, { vx: 0, vy: 0 });
  return true;
}

/** Fast-tier: powered inserters work at their rate times their share of power. */
export function updateInserters(ctx: SimContext, dt: number): void {
  const objs = ctx.state.objects;
  for (const n of powerNetworks(ctx)) {
    for (const id of n.members) {
      const o = objs[id];
      if (!o) continue;
      const f = inserterFn(ctx, o.def);
      if (!f) continue;
      const share = sinkShare(ctx, o);
      if (!conditionHolds(ctx, o)) { o.state.status = 'waiting'; continue; }
      if (o.state.status !== 'working' || share <= 0) continue;
      const prog = Number(o.state.progress ?? 0) + dt * f.rate * share;
      if (prog < 1) { o.state.progress = prog; continue; }
      o.state.progress = moveOne(ctx, o) ? Math.min(1, prog - 1) : 0;
    }
  }
}

// ───────────────────────── player configuration ─────────────────────────

/** Flip a belt's or inserter's direction. */
export function rotateObject(ctx: SimContext, p: PlayerState, objectId: string): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  if (!conveyorFn(ctx, o.def) && !inserterFn(ctx, o.def)) return 'cannot_rotate';
  o.state.dir = dirOf(o) === 1 ? -1 : 1;
  o.state.progress = 0;
  return null;
}

/** Limit an inserter to one item, or choose what a sorter drops out (null clears the filter). */
export function setInserterFilter(ctx: SimContext, p: PlayerState, objectId: string, item: string | null): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  if (!inserterFn(ctx, o.def) && !sorterFn(ctx, o.def)) return 'not_a_machine';
  if (item === null || item === '') delete o.state.filter;
  else if (!ctx.content.maps.items.has(item)) return 'unknown_item';
  else o.state.filter = item;
  return null;
}

export function registerLogisticsListeners(ctx: SimContext): void {
  // Belts and inserters face the way their builder faces (players face what they aim at).
  ctx.events.on('object.placed', (e) => {
    if (!conveyorFn(ctx, e.def) && !inserterFn(ctx, e.def)) return;
    const o = ctx.state.objects[e.objectId];
    const p = ctx.state.players[e.owner];
    if (o && o.state.dir === undefined) o.state.dir = p && p.location.facing < 0 ? -1 : 1;
  }, { name: 'logistics.placed' });
}
