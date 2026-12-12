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
 * Ports of one owner whose ranges overlap form a network (./dronecore droneNetworks): their drones
 * take jobs anywhere in its reach — the nearest requester first, from the provider giving the
 * shortest trip — and dock at whichever port is nearest when done. Flying drains a drone's
 * battery; docked drones recharge from the port they sit on, which asks for power while they do.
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
  DRONE_CHARGE_RATE, DRONE_CRAWL, DRONE_MIN_JOB, MAX_REQUESTS, battery, centre, clearTask, dist, droneNetworks, droneState, dronesOf, fly,
  logisticChests, logisticsCapable, markDroneNetsDirty, networkReaches, portFn, requestsOf, writeRequests,
  type Drone, type DroneNetwork,
} from './dronecore';
import { busyPlans, findBuildJob, stepBuild, takeBuildJob } from './dronebuild';

export {
  MAX_REQUESTS, battery, droneList, droneNetworks, dronesOf, logisticsCapable, portFn, portsInRange, requestsOf,
  type Drone, type DroneNetwork, type DronePortFn, type DroneStage, type LogiMode, type Request,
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

/**
 * Find a delivery for an idle drone: a requester in the network's reach short of something a
 * provider there has. Nearer requesters come first, and of the providers holding the item the one
 * giving the shortest trip (drone → provider → requester).
 */
function findJob(ctx: SimContext, net: DroneNetwork, d: Drone, carry: number): { from: ObjectState; to: ObjectState; item: string; n: number } | null {
  const chests = netChests(ctx, net);
  const providers = chests.filter((o) => o.state.logi === 'provide');
  if (!providers.length) return null;
  const at = { x: d.x, y: d.y };
  const requesters = chests.filter((o) => o.state.logi === 'request')
    .map((o) => ({ o, k: dist(ctx, at, centre(ctx, o)) }))
    .sort((a, b) => a.k - b.k || (a.o.id < b.o.id ? -1 : 1));
  for (const { o: r } of requesters) {
    const rc = centre(ctx, r);
    for (const { item } of requestsOf(r)) {
      const short = requestShort(ctx, r, item);
      if (short <= 0) continue;
      const stackMax = ctx.content.maps.items.get(item)?.stackSize ?? 1;
      let best: { p: ObjectState; avail: number; k: number } | null = null;
      for (const p of providers) {
        if (p.id === r.id) continue;
        const avail = countItem(getInventory(ctx, p.inventoryId!), item) - outgoing(ctx, p.id, item);
        if (avail <= 0) continue;
        const pc = centre(ctx, p);
        const k = dist(ctx, at, pc) + dist(ctx, pc, rc);
        if (!best || k < best.k - 1e-9) best = { p, avail, k };
      }
      if (best) return { from: best.p, to: r, item, n: Math.min(short, best.avail, carry, stackMax) };
    }
  }
  return null;
}

/** Marked chests within the reach of a network. */
function netChests(ctx: SimContext, net: DroneNetwork): ObjectState[] {
  return logisticChests(ctx).filter((o) => { const c = centre(ctx, o); return networkReaches(ctx, net, c.x, c.y); });
}

/** Where a drone carrying something it could not deliver takes it: the nearest requester for it, else the nearest provider with room. */
function findDropOff(ctx: SimContext, net: DroneNetwork, d: Drone, item: string): ObjectState | null {
  const at = { x: d.x, y: d.y };
  const byDist = netChests(ctx, net).map((o) => ({ o, k: dist(ctx, at, centre(ctx, o)) })).sort((a, b) => a.k - b.k || (a.o.id < b.o.id ? -1 : 1)).map((x) => x.o);
  return byDist.find((o) => o.state.logi === 'request' && requestShort(ctx, o, item) > 0)
    ?? byDist.find((o) => o.state.logi === 'provide' && capacityFor(ctx, getInventory(ctx, o.inventoryId!), item) > 0)
    ?? null;
}

/** The port of a network nearest a drone. */
function nearestPort(ctx: SimContext, net: DroneNetwork, d: Drone): ObjectState | null {
  let best: ObjectState | null = null, bk = Infinity;
  for (const id of net.ports) {
    const o = ctx.state.objects[id];
    if (!o) continue;
    const k = dist(ctx, d, centre(ctx, o));
    if (k < bk - 1e-9) { best = o; bk = k; }
  }
  return best;
}

/** The port a drone sits on, if any. */
function dockOf(ctx: SimContext, net: DroneNetwork, d: Drone): ObjectState | null {
  const p = nearestPort(ctx, net, d);
  return p && dist(ctx, d, centre(ctx, p)) < 0.05 ? p : null;
}

/**
 * Fast tier (0.25 s): drones take jobs, fly, load and unload. Flying drains a drone's battery
 * (DRONE_ENDURANCE tiles on a full one); a drone docked at any port of its network recharges there
 * from that port's power, and takes a new job only with DRONE_MIN_JOB left. A drone that runs flat
 * in the air still crawls on at DRONE_CRAWL of its speed, so it always gets home.
 */
export function updateDrones(ctx: SimContext, dt: number): void {
  const objs = ctx.state.objects;
  const { netOf } = droneNetworks(ctx);
  // Plans settlers or drones are on, worked out only once some drone looks for work.
  let claims: Set<string> | undefined;
  const wanting = new Set<string>();
  for (const [id, drones] of Object.entries(droneState(ctx))) {
    const port = objs[id];
    const f = port ? portFn(ctx, port.def) : undefined;
    const net = port ? netOf.get(port.id) : undefined;
    if (!port || !f || !net) continue;
    const share = sinkShare(ctx, port);
    for (const d of drones) {
      const held = getInventory(ctx, d.inv).slots[0];
      if (d.s === 'idle') {
        const dock = dockOf(ctx, net, d);
        if (!dock) { d.s = 'return'; }
        else {
          if (battery(d) < 1) {
            wanting.add(dock.id);
            d.e = Math.min(1, battery(d) + DRONE_CHARGE_RATE * sinkShare(ctx, dock) * dt);
            if (d.e >= 1) delete d.e;
          }
          if (battery(d) >= DRONE_MIN_JOB) {
            const df = portFn(ctx, dock.def) ?? f;
            const build = held ? null : findBuildJob(ctx, dock, df, claims ??= busyPlans(ctx));
            const job = held || build ? null : findJob(ctx, net, d, f.carry);
            if (build) {
              takeBuildJob(d, build);
              claims!.add(build.plan.id);
            } else if (job) {
              Object.assign(d, { s: 'pickup', from: job.from.id, to: job.to.id, item: job.item, n: job.n });
            } else if (held) {
              const to = findDropOff(ctx, net, d, held.item);
              if (to) Object.assign(d, { s: 'deliver', to: to.id, item: held.item });
            }
          }
        }
      }
      if (d.s === 'idle') continue;
      wanting.add(port.id);
      const step = (f.speed ?? 8) * share * dt * (battery(d) > 0 ? 1 : DRONE_CRAWL);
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
        const home = nearestPort(ctx, net, d) ?? port;
        const c = centre(ctx, home);
        if (fly(ctx, d, c.x, c.y, step)) d.s = 'idle';
      }
    }
  }
  // Ports ask for power while their drones are out or a drone charges on them.
  for (const id of Object.keys(droneState(ctx))) {
    const o = objs[id];
    if (o) o.state.busy = wanting.has(id);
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
    markDroneNetsDirty(ctx);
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
    if (portFn(ctx, o.def)) markDroneNetsDirty(ctx);
    delete droneState(ctx)[o.id];
  }, { name: 'drones.removing' });
  registerSinkDemand(portDemand);
}
