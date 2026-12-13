/**
 * SYSTEM: circuit conditions — machines that switch on and off by what a chest holds.
 *
 * An inserter, a signal belt (conveyor with a `gate` function) or a pump, pump jack or outlet can
 * carry one condition, kept in its object state as `cond` = "item<count" or "item>count". The
 * machine runs only while the condition holds:
 *
 *   - an inserter or a signal belt counts the item in the chest it watches: an inserter watches the
 *     chest it puts into (or, feeding a belt, the one it takes from); a signal belt watches the
 *     storage it touches (usually the chest at the end of its line);
 *   - a pump, jack or outlet compares its pipe network's fill, in percent (item `@fill`).
 *
 * With no chest to watch the condition cannot be read and the machine stays off. Results are cached
 * per object and refreshed every fast tick (0.25 s); belts, running every frame, read the cache.
 * A machine waiting on its condition asks for no power.
 */
import { cache, type SimContext } from '../context';
import type { ObjectState, PlayerState } from '../state';
import { countItem, getInventory } from '../actor/inventory';
import { canUseObject } from '../world/objects';
import { dirOf } from '../world/belts';
import { touchingStorage } from './power';
import { fluidFn, fluidNetworkOf } from './fluids';

/** Pseudo-item: a pipe network's fill in percent. */
export const FILL = '@fill';
export const MAX_COUNT = 99999;

export interface Condition { item: string; op: '<' | '>'; count: number }

export type CircuitKind = 'items' | 'fill';

export interface CircuitReading {
  ok: boolean;
  /** The counted value, or null when there is nothing to read. */
  value: number | null;
  /** The chest watched (for item conditions). */
  chest?: string;
}

export function conditionOf(o: ObjectState): Condition | null {
  const s = o.state.cond;
  if (typeof s !== 'string') return null;
  const m = /^(.+?)([<>])(\d+)$/.exec(s);
  if (!m) return null;
  return { item: m[1]!, op: m[2] as '<' | '>', count: Number(m[3]) };
}

/** What kind of condition an object can carry, if any. */
export function circuitKind(ctx: SimContext, def: string): CircuitKind | null {
  if (ctx.content.fn(def, 'inserter')) return 'items';
  if (ctx.content.fn(def, 'gate') && ctx.content.fn(def, 'conveyor')) return 'items';
  const f = fluidFn(ctx, def);
  if (f && (f.role === 'pump' || f.role === 'well' || f.role === 'outlet')) return 'fill';
  return null;
}

/** The chest an item condition counts in. */
export function watchedChest(ctx: SimContext, o: ObjectState): ObjectState | undefined {
  const w = ctx.world;
  if (ctx.content.fn(o.def, 'inserter')) {
    const dir = dirOf(o);
    const front = w.objectAt(w.wrap(o.x + dir), o.y);
    if (front && front.id !== o.id && front.inventoryId) return front;
    const back = w.objectAt(w.wrap(o.x - dir), o.y);
    return back && back.id !== o.id && back.inventoryId ? back : undefined;
  }
  return touchingStorage(ctx, o).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
}

/** Read a condition now (no cache). */
export function readCondition(ctx: SimContext, o: ObjectState, c: Condition): CircuitReading {
  let value: number | null = null;
  let chest: string | undefined;
  if (c.item === FILL) {
    const n = fluidNetworkOf(ctx, o.id);
    if (n && n.capacity > 0) value = Math.floor((n.amount / n.capacity) * 1000) / 10;
  } else {
    const ch = watchedChest(ctx, o);
    if (ch?.inventoryId) { value = countItem(getInventory(ctx, ch.inventoryId), c.item); chest = ch.id; }
  }
  const ok = value !== null && (c.op === '<' ? value < c.count : value > c.count);
  return { ok, value, chest };
}

function readings(ctx: SimContext): Map<string, CircuitReading> {
  return cache(ctx, 'circuits', () => new Map<string, CircuitReading>());
}

/** The latest reading of an object's condition (computed on a miss); undefined if it has none. */
export function circuitReading(ctx: SimContext, o: ObjectState): CircuitReading | undefined {
  const c = conditionOf(o);
  if (!c) return undefined;
  const map = readings(ctx);
  let r = map.get(o.id);
  if (!r) { r = readCondition(ctx, o, c); map.set(o.id, r); }
  return r;
}

/** Whether a machine may run: true with no condition, else the condition's latest reading. */
export function conditionHolds(ctx: SimContext, o: ObjectState): boolean {
  if (typeof o.state.cond !== 'string') return true;
  return circuitReading(ctx, o)?.ok ?? true;
}

/**
 * A chest's contents changed: drop the cached readings, so a gate belt or inserter watching it sees
 * the change at once (else an item or two could slip through before the next fast tick).
 */
export function registerCircuitListeners(ctx: SimContext): void {
  ctx.events.on('inventory.changed', () => {
    const map = readings(ctx);
    if (map.size) map.clear();
  }, { name: 'circuits.inventory' });
}

/** Fast tier: re-read every condition. */
export function updateCircuits(ctx: SimContext): void {
  const map = readings(ctx);
  map.clear();
  for (const o of Object.values(ctx.state.objects)) {
    const c = conditionOf(o);
    if (c) map.set(o.id, readCondition(ctx, o, c));
  }
}

/** Set (item, op and count) or clear (no item) a machine's condition. */
export function setCondition(ctx: SimContext, p: PlayerState, objectId: string, item?: string, op?: string, count?: number): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  const kind = circuitKind(ctx, o.def);
  if (!kind) return 'no_circuit';
  if (!item) {
    delete o.state.cond;
    readings(ctx).delete(o.id);
    return null;
  }
  if (kind === 'fill' ? item !== FILL : !ctx.content.maps.items.has(item)) return 'unknown_item';
  if (op !== '<' && op !== '>') return 'bad_op';
  const n = Math.floor(Number(count));
  const max = kind === 'fill' ? 100 : MAX_COUNT;
  if (!(n >= 0 && n <= max)) return 'bad_count';
  o.state.cond = `${item}${op}${n}`;
  readings(ctx).delete(o.id);
  return null;
}
