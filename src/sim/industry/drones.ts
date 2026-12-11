/**
 * SYSTEM: robot logistics — drone ports and the chests they serve.
 *
 * A chest within a port's range can be marked as a provider (drones may take from it) or a
 * requester (it asks for up to MAX_REQUESTS items, each up to a count). Each quarter second, a
 * powered port gives each idle drone a job: construction plans first (./dronebuild), else a
 * delivery — the drone flies from the port to a provider holding what a requester still lacks
 * (counting what drones already carry there), straight there (drones ignore terrain), takes the
 * items into its own one-slot hold, flies to the requester, puts in what fits and flies home. A
 * drone that could not unload looks for another requester or any provider with room before it
 * rests. Drones fly at the port's share of power; without power they hover where they are.
 *
 * Everything persistent is saved: the drones of each port in `ext.drones` (port id → position,
 * task, hold inventory id) and a chest's `logi` and `req` in its object state (./dronecore). A
 * drone's hold is an ordinary inventory, so items move only through transactions and are never
 * made or lost; taking the port away drops what the drones hold.
 */
import { type SimContext } from '../context';
import type { ObjectState, PlayerState } from '../state';
import { Transaction, capacityFor, countItem, createInventory, getInventory } from '../actor/inventory';
import { canUseObject } from '../world/objects';
import { spawnDrop } from '../world/drops';
import { registerSinkDemand, sinkShare } from './power';
import {
  MAX_REQUESTS, centre, clearTask, droneState, dronesOf, fly, logisticChests, logisticsCapable, portFn, requestsOf, within, writeRequests,
  type Drone, type DronePortFn,
} from './dronecore';
import { busyPlans, findBuildJob, stepBuild, takeBuildJob } from './dronebuild';

export {
  MAX_REQUESTS, droneList, dronesOf, logisticsCapable, portFn, portsInRange, requestsOf,
  type Drone, type DronePortFn, type DroneStage, type LogiMode, type Request,
} from './dronecore';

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

/** What drones are on their way to take from a provider (for deliveries, or one each for plans). */
function outgoing(ctx: SimContext, from: string, item: string): number {
  let n = 0;
  for (const list of Object.values(droneState(ctx))) {
    for (const d of list) {
      if (d.from !== from || d.item !== item) continue;
      if (d.s === 'pickup') n += d.n ?? 0;
      else if (d.s === 'fetch') n += 1;
    }
  }
  return n;
}

/** How many more of an item a requester wants: its count, less what it holds and what is on the way. */
export function requestShort(ctx: SimContext, r: ObjectState, item: string): number {
  if (!r.inventoryId) return 0;
  const want = requestsOf(r).find((q) => q.item === item)?.count ?? 0;
  if (want <= 0) return 0;
  const inv = getInventory(ctx, r.inventoryId);
  return Math.max(0, Math.min(want - countItem(inv, item) - incoming(ctx, r.id, item), capacityFor(ctx, inv, item)));
}

export interface RequestStatus { item: string; count: number; have: number; short: number }

/** Each request of a chest with what it holds and what it still lacks. */
export function requestStatus(ctx: SimContext, r: ObjectState): RequestStatus[] {
  if (!r.inventoryId) return [];
  const inv = getInventory(ctx, r.inventoryId);
  return requestsOf(r).map((q) => ({ ...q, have: countItem(inv, q.item), short: requestShort(ctx, r, q.item) }));
}

/** Find a delivery for an idle drone: a requester short of something a provider has. */
function findJob(ctx: SimContext, port: ObjectState, f: DronePortFn): { from: ObjectState; to: ObjectState; item: string; n: number } | null {
  const chests = logisticChests(ctx).filter((o) => within(ctx, port, o, f.range));
  const providers = chests.filter((o) => o.state.logi === 'provide');
  for (const r of chests) {
    for (const { item } of requestsOf(r)) {
      const short = requestShort(ctx, r, item);
      if (short <= 0) continue;
      const stackMax = ctx.content.maps.items.get(item)?.stackSize ?? 1;
      for (const p of providers) {
        if (p.id === r.id) continue;
        const avail = countItem(getInventory(ctx, p.inventoryId!), item) - outgoing(ctx, p.id, item);
        if (avail <= 0) continue;
        return { from: p, to: r, item, n: Math.min(short, avail, f.carry, stackMax) };
      }
    }
  }
  return null;
}

/** Where a drone carrying something it could not deliver takes it: a requester for it, else a provider with room. */
function findDropOff(ctx: SimContext, port: ObjectState, f: DronePortFn, item: string): ObjectState | null {
  const chests = logisticChests(ctx).filter((o) => within(ctx, port, o, f.range));
  return chests.find((o) => o.state.logi === 'request' && requestShort(ctx, o, item) > 0)
    ?? chests.find((o) => o.state.logi === 'provide' && capacityFor(ctx, getInventory(ctx, o.inventoryId!), item) > 0)
    ?? null;
}

/** Fast tier (0.25 s): drones take jobs, fly, load and unload. */
export function updateDrones(ctx: SimContext, dt: number): void {
  const objs = ctx.state.objects;
  // Plans settlers or drones are on, worked out only once some drone looks for work.
  let claims: Set<string> | undefined;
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
        const build = held ? null : findBuildJob(ctx, port, f, claims ??= busyPlans(ctx));
        const job = held || build ? null : findJob(ctx, port, f);
        if (build) {
          takeBuildJob(d, build);
          claims!.add(build.plan.id);
        } else if (job) {
          Object.assign(d, { s: 'pickup', from: job.from.id, to: job.to.id, item: job.item, n: job.n });
        } else if (held) {
          const to = findDropOff(ctx, port, f, held.item);
          if (to) Object.assign(d, { s: 'deliver', to: to.id, item: held.item });
        }
      }
      if (d.s === 'idle') continue;
      busy = true;
      if (step <= 0) continue;
      if (d.s === 'fetch' || d.s === 'build') {
        stepBuild(ctx, port, d, step, share * dt);
      } else if (d.s === 'pickup') {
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

/**
 * Mark a chest as a provider or a requester, or take it out of logistics. `request` with an item
 * adds that item to the chest's requests (or changes its count); `unrequest` takes one away (the
 * chest stays a requester). Switching to `request` keeps any requests the chest already had.
 */
export function setLogistics(ctx: SimContext, p: PlayerState, objectId: string, mode: string, item?: string, count?: number): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  if (!logisticsCapable(ctx, o)) return 'not_a_chest';
  if (mode === 'none' || mode === 'provide') {
    writeRequests(o, []);
    if (mode === 'none') delete o.state.logi;
    else o.state.logi = 'provide';
    return null;
  }
  const list = o.state.logi === 'request' ? requestsOf(o) : [];
  if (mode === 'unrequest') {
    if (!item) return 'unknown_item';
    writeRequests(o, list.filter((q) => q.item !== item));
    return null;
  }
  if (mode !== 'request') return 'bad_mode';
  if (!item) {
    o.state.logi = 'request';
    writeRequests(o, list);
    return null;
  }
  if (!ctx.content.maps.items.has(item)) return 'unknown_item';
  const n = Math.floor(Number(count ?? 0));
  if (!(n >= 1 && n <= 9999)) return 'bad_count';
  const at = list.findIndex((q) => q.item === item);
  if (at >= 0) list[at] = { item, count: n };
  else if (list.length >= MAX_REQUESTS) return 'too_many_requests';
  else list.push({ item, count: n });
  o.state.logi = 'request';
  writeRequests(o, list);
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
