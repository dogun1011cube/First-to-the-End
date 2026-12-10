/**
 * SYSTEM: robot logistics — drone ports and the chests they serve.
 *
 * A chest within a port's range can be marked as a provider (drones may take from it) or a
 * requester (it asks for an item up to a count). Each quarter second, a powered port sends an idle
 * drone from the port to a provider holding what a requester still lacks (counting what drones
 * already carry there), the drone flies straight there (drones ignore terrain), takes the items
 * into its own one-slot hold, flies to the requester, puts in what fits and flies home. A drone
 * that could not unload looks for another requester or any provider with room before it rests.
 * Drones fly at the port's share of power; without power they hover where they are.
 *
 * Everything persistent is saved: the drones of each port in `ext.drones` (port id → position,
 * task, hold inventory id) and a chest's `logi`, `reqItem`, `reqCount` in its object state. A drone's hold is an ordinary inventory, so
 * items move only through transactions and are never made or lost; taking the port away drops
 * what the drones hold.
 */
import { cache, ext, type SimContext } from '../context';
import type { ObjectFunction } from '../content/types';
import type { ObjectState, PlayerState } from '../state';
import { Transaction, capacityFor, countItem, createInventory, getInventory } from '../actor/inventory';
import { canUseObject } from '../world/objects';
import { spawnDrop } from '../world/drops';
import { wrapDx } from '../world/constants';
import { crafterFn, powerFn, registerSinkDemand, sinkShare } from './power';

export type DronePortFn = Extract<ObjectFunction, { type: 'droneport' }>;

export type DroneStage = 'idle' | 'pickup' | 'deliver' | 'return';

export interface Drone {
  /** The drone's hold: a one-slot inventory. */
  inv: string;
  x: number;
  y: number;
  s: DroneStage;
  /** Provider and requester object ids, and what is being moved. */
  from?: string;
  to?: string;
  item?: string;
  n?: number;
}

export type LogiMode = 'provide' | 'request';

export function portFn(ctx: SimContext, def: string): DronePortFn | undefined {
  return ctx.content.fn(def, 'droneport');
}

function droneState(ctx: SimContext): Record<string, Drone[]> {
  return ext(ctx, 'drones', () => ({}) as Record<string, Drone[]>);
}

/** Every port's drones, read-only (for drawing; does not create the record). */
export function droneList(ctx: SimContext): Readonly<Record<string, readonly Drone[]>> {
  return (ctx.state.ext.drones ?? {}) as Record<string, Drone[]>;
}

/** Drones of a port (made on placement; [] for anything else). */
export function dronesOf(ctx: SimContext, o: ObjectState): Drone[] {
  return droneState(ctx)[o.id] ?? [];
}

/** Centre of an object, in world tiles. */
function centre(ctx: SimContext, o: ObjectState): { x: number; y: number } {
  const [w, h] = ctx.content.maps.objects.get(o.def)?.size ?? [1, 1];
  return { x: o.x + w / 2, y: o.y - h / 2 + 0.5 };
}

function within(ctx: SimContext, port: ObjectState, o: ObjectState, range: number): boolean {
  const a = centre(ctx, port), b = centre(ctx, o);
  return Math.hypot(wrapDx(a.x, b.x, ctx.world.width), b.y - a.y) <= range;
}

/** Whether a chest can take part in drone logistics (plain storage, not a machine or a stall). */
export function logisticsCapable(ctx: SimContext, o: ObjectState): boolean {
  return !!o.inventoryId && !!ctx.content.fn(o.def, 'storage') && !crafterFn(ctx, o.def) && !powerFn(ctx, o.def) && !ctx.content.fn(o.def, 'market');
}

/** Ports whose range covers an object. */
export function portsInRange(ctx: SimContext, o: ObjectState): ObjectState[] {
  return Object.values(ctx.state.objects).filter((p) => {
    const f = portFn(ctx, p.def);
    return !!f && within(ctx, p, o, f.range);
  });
}

/** Marked chests, refreshed once a second (objects come and go rarely). */
function logisticChests(ctx: SimContext): ObjectState[] {
  const c = cache(ctx, 'drones.chests', () => ({ t: -1e9, list: [] as string[] }));
  if (ctx.now - c.t >= 1) {
    c.t = ctx.now;
    c.list = Object.values(ctx.state.objects).filter((o) => o.state.logi && logisticsCapable(ctx, o)).map((o) => o.id).sort();
  }
  return c.list.map((id) => ctx.state.objects[id]).filter((o): o is ObjectState => !!o && !!o.state.logi);
}

/** What drones of every port already carry to (or are fetching for) a requester. */
function incoming(ctx: SimContext, to: string, item: string): number {
  let n = 0;
  for (const list of Object.values(droneState(ctx))) {
    for (const d of list) {
      if (d.to !== to || d.item !== item || (d.s !== 'pickup' && d.s !== 'deliver')) continue;
      n += d.s === 'deliver' ? countItem(getInventory(ctx, d.inv), item) : d.n ?? 0;
    }
  }
  return n;
}

/** What drones are on their way to take from a provider. */
function outgoing(ctx: SimContext, from: string, item: string): number {
  let n = 0;
  for (const list of Object.values(droneState(ctx))) for (const d of list) if (d.s === 'pickup' && d.from === from && d.item === item) n += d.n ?? 0;
  return n;
}

/** How many more a requester wants: its count, less what it holds and what is on the way. */
export function requestShort(ctx: SimContext, r: ObjectState): number {
  const item = typeof r.state.reqItem === 'string' ? r.state.reqItem : '';
  if (r.state.logi !== 'request' || !item || !r.inventoryId) return 0;
  const want = Math.max(0, Number(r.state.reqCount ?? 0));
  const inv = getInventory(ctx, r.inventoryId);
  return Math.max(0, Math.min(want - countItem(inv, item) - incoming(ctx, r.id, item), capacityFor(ctx, inv, item)));
}

/** Find a job for an idle drone: a requester short of something a provider has. */
function findJob(ctx: SimContext, port: ObjectState, f: DronePortFn): { from: ObjectState; to: ObjectState; item: string; n: number } | null {
  const chests = logisticChests(ctx).filter((o) => within(ctx, port, o, f.range));
  const providers = chests.filter((o) => o.state.logi === 'provide');
  for (const r of chests) {
    if (r.state.logi !== 'request') continue;
    const short = requestShort(ctx, r);
    if (short <= 0) continue;
    const item = String(r.state.reqItem);
    const stackMax = ctx.content.maps.items.get(item)?.stackSize ?? 1;
    for (const p of providers) {
      if (p.id === r.id) continue;
      const avail = countItem(getInventory(ctx, p.inventoryId!), item) - outgoing(ctx, p.id, item);
      if (avail <= 0) continue;
      return { from: p, to: r, item, n: Math.min(short, avail, f.carry, stackMax) };
    }
  }
  return null;
}

/** Where a drone carrying something it could not deliver takes it: a requester for it, else a provider with room. */
function findDropOff(ctx: SimContext, port: ObjectState, f: DronePortFn, item: string): ObjectState | null {
  const chests = logisticChests(ctx).filter((o) => within(ctx, port, o, f.range));
  return chests.find((o) => o.state.logi === 'request' && o.state.reqItem === item && requestShort(ctx, o) > 0)
    ?? chests.find((o) => o.state.logi === 'provide' && capacityFor(ctx, getInventory(ctx, o.inventoryId!), item) > 0)
    ?? null;
}

/** Fly a drone toward a point; true once there. */
function fly(ctx: SimContext, d: Drone, tx: number, ty: number, step: number): boolean {
  const W = ctx.world.width;
  const dx = wrapDx(d.x, tx, W), dy = ty - d.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= step || dist < 0.05) {
    d.x = ctx.world.wrap(tx);
    d.y = ty;
    return true;
  }
  d.x = ctx.world.wrap(d.x + (dx / dist) * step);
  d.y += (dy / dist) * step;
  return false;
}

function clearTask(d: Drone): void {
  delete d.from; delete d.to; delete d.item; delete d.n;
}

/** Fast tier (0.25 s): drones take jobs, fly, load and unload. */
export function updateDrones(ctx: SimContext, dt: number): void {
  const objs = ctx.state.objects;
  for (const [id, drones] of Object.entries(droneState(ctx))) {
    const port = objs[id];
    const f = port ? portFn(ctx, port.def) : undefined;
    if (!port || !f) continue;
    const share = sinkShare(ctx, port);
    const home = centre(ctx, port);
    const step = (f.speed ?? 8) * share * dt;
    let busy = false;
    for (const d of drones) {
      const held = getInventory(ctx, d.inv).slots[0];
      if (d.s === 'idle') {
        const job = held ? null : findJob(ctx, port, f);
        if (job) {
          Object.assign(d, { s: 'pickup', from: job.from.id, to: job.to.id, item: job.item, n: job.n });
        } else if (held) {
          const to = findDropOff(ctx, port, f, held.item);
          if (to) Object.assign(d, { s: 'deliver', to: to.id, item: held.item });
        }
      }
      if (d.s === 'idle') continue;
      busy = true;
      if (step <= 0) continue;
      if (d.s === 'pickup') {
        const from = d.from ? objs[d.from] : undefined;
        if (!from?.inventoryId || from.state.logi !== 'provide') { d.s = 'return'; clearTask(d); continue; }
        const c = centre(ctx, from);
        if (!fly(ctx, d, c.x, c.y, step)) continue;
        // Move slot by slot (keeping quality and wear) into the hold, all in one transaction.
        const fromInv = getInventory(ctx, from.inventoryId);
        let want = Math.min(d.n ?? 0, countItem(fromInv, d.item!), capacityFor(ctx, getInventory(ctx, d.inv), d.item!));
        const tx = new Transaction(ctx);
        fromInv.slots.forEach((st, i) => {
          if (want <= 0 || !st || st.item !== d.item) return;
          const k = Math.min(st.count, want);
          tx.transferSlot(from.inventoryId!, i, k, d.inv);
          want -= k;
        });
        tx.commit();
        const got = countItem(getInventory(ctx, d.inv), d.item!);
        if (got > 0) {
          d.s = 'deliver';
          d.n = got;
          delete d.from;
        } else {
          d.s = 'return';
          clearTask(d);
        }
      } else if (d.s === 'deliver') {
        const to = d.to ? objs[d.to] : undefined;
        if (!to?.inventoryId || !to.state.logi) { d.s = 'return'; clearTask(d); continue; }
        const c = centre(ctx, to);
        if (!fly(ctx, d, c.x, c.y, step)) continue;
        if (held) {
          const fit = Math.min(held.count, capacityFor(ctx, getInventory(ctx, to.inventoryId), held.item));
          if (fit > 0) new Transaction(ctx).transferSlot(d.inv, 0, fit, to.inventoryId).commit();
        }
        d.s = 'return';
        clearTask(d);
      } else if (d.s === 'return') {
        if (fly(ctx, d, home.x, home.y, step)) d.s = 'idle';
      }
    }
    port.state.busy = busy;
  }
}

/** Ports ask for power while a drone is out or has a job waiting. */
const portDemand = (ctx: SimContext, o: ObjectState): boolean | undefined => (portFn(ctx, o.def) ? !!o.state.busy : undefined);

/** Mark a chest as a provider or a requester (item and count), or take it out of logistics. */
export function setLogistics(ctx: SimContext, p: PlayerState, objectId: string, mode: string, item?: string, count?: number): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  if (!logisticsCapable(ctx, o)) return 'not_a_chest';
  if (mode === 'none') {
    delete o.state.logi; delete o.state.reqItem; delete o.state.reqCount;
    return null;
  }
  if (mode === 'provide') {
    o.state.logi = 'provide';
    delete o.state.reqItem; delete o.state.reqCount;
    return null;
  }
  if (mode !== 'request') return 'bad_mode';
  if (!item || !ctx.content.maps.items.has(item)) return 'unknown_item';
  const n = Math.floor(Number(count ?? 0));
  if (!(n >= 1 && n <= 9999)) return 'bad_count';
  o.state.logi = 'request';
  o.state.reqItem = item;
  o.state.reqCount = n;
  return null;
}

export function registerDroneListeners(ctx: SimContext): void {
  ctx.events.on('object.placed', (e) => {
    const o = ctx.state.objects[e.objectId];
    const f = o ? portFn(ctx, o.def) : undefined;
    if (!o || !f) return;
    const c = centre(ctx, o);
    const drones: Drone[] = [];
    for (let i = 0; i < f.drones; i++) {
      drones.push({ inv: createInventory(ctx, { slots: 1, maxWeight: 1000, owner: o.id }).id, x: c.x, y: c.y, s: 'idle' });
    }
    droneState(ctx)[o.id] = drones;
  }, { name: 'drones.placed' });
  ctx.events.on('object.removing', (e) => {
    const o = ctx.state.objects[e.objectId];
    if (!o) return;
    // What the drones hold falls where each drone is.
    for (const d of dronesOf(ctx, o)) {
      const inv = ctx.state.inventories[d.inv];
      if (inv) for (const st of inv.slots) if (st) spawnDrop(ctx, st, d.x, d.y);
      delete ctx.state.inventories[d.inv];
    }
    delete droneState(ctx)[o.id];
  }, { name: 'drones.removing' });
  registerSinkDemand(portDemand);
}
