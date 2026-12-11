/**
 * SYSTEM: construction drones. A powered drone port's idle drones work the construction plans
 * (./settlement/construction) of its owner within its range, before any chest-to-chest delivery:
 *
 * - a removal plan: the drone flies there, takes it down (top first) and carries what comes down
 *   in its hold to a provider chest with room (what does not fit stays on the ground for haulers);
 * - a build plan (bottom first, only once its spot is ready): the drone fetches one of the item from
 *   a provider chest that has it, flies to the plan and builds it with the player's placement rules.
 *
 * Drones and settlers never take the same plan: each skips plans the other has claimed. A plan a
 * drone could not finish (someone standing in the way, the spot no longer fits) records why and is
 * left alone for a while; the drone takes the material back. A port counts what its drones built
 * in its `built` state.
 */
import { cache, type SimContext } from '../context';
import type { ObjectState } from '../state';
import { Transaction, capacityFor, countItem, getInventory } from '../actor/inventory';
import { buildPlan, planCells, planDone, planError, planList, plans, planWork, settlerClaims } from '../settlement/construction';
import type { PlanState } from '../settlement/state';
import { centre, clearTask, droneState, fly, logisticChests, portFn, withinPoint, type Drone, type DronePortFn } from './dronecore';

/** Drones work faster than settlers: this share of a plan's work time. */
export const DRONE_WORK = 0.5;
/** Seconds a plan a drone failed on is left alone. */
export const DRONE_RETRY = 20;

/** Centre of a plan's footprint. */
export function planCentre(ctx: SimContext, p: PlanState): { x: number; y: number } {
  const cells = planCells(ctx, p);
  let sx = 0, sy = 0;
  const x0 = cells[0]![0];
  for (const [x, y] of cells) { sx += x0 + ((x - x0 + ctx.world.width) % ctx.world.width); sy += y; }
  return { x: ctx.world.wrap(sx / cells.length + 0.5), y: sy / cells.length + 0.5 };
}

/** A port serves the plans of its owner: the owner's own, or their faction's. */
export function portServes(ctx: SimContext, port: ObjectState, p: PlanState): boolean {
  return p.owner === port.owner || p.by === port.owner || !!ctx.state.factions[p.owner]?.members.includes(port.owner);
}

/** Plans some drone works on. */
export function droneClaims(ctx: SimContext): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(droneState(ctx))) for (const d of list) if (d.plan) out.add(d.plan);
  return out;
}

function failed(ctx: SimContext): Map<string, number> {
  return cache(ctx, 'drones.failed', () => new Map<string, number>());
}

/** One of an item is spoken for at a provider by drones fetching it for plans or deliveries. */
function spoken(ctx: SimContext, from: string, item: string): number {
  let n = 0;
  for (const list of Object.values(droneState(ctx))) {
    for (const d of list) {
      if (d.from !== from || d.item !== item) continue;
      if (d.s === 'fetch') n += 1;
      else if (d.s === 'pickup') n += d.n ?? 0;
    }
  }
  return n;
}

export interface BuildJob { plan: PlanState; from?: ObjectState }

/**
 * A plan for an idle drone of this port: removals first (top down), then the lowest buildable plan
 * whose material a provider in range holds. `claimed` lists plans already taken this tick.
 */
export function findBuildJob(ctx: SimContext, port: ObjectState, f: DronePortFn, claimed: Set<string>): BuildJob | null {
  const fails = failed(ctx);
  const list = planList(ctx).filter((p) => {
    if (!portServes(ctx, port, p) || claimed.has(p.id) || (fails.get(p.id) ?? -1e9) > ctx.now - DRONE_RETRY) return false;
    // A drone does not take down a drone port (its own fleet would go with it).
    if (p.remove && p.layer === 'obj' && portFn(ctx, p.item)) return false;
    const c = planCentre(ctx, p);
    return withinPoint(ctx, port, c.x, c.y, f.range);
  }).sort((p, q) => (p.remove ? 0 : 1) - (q.remove ? 0 : 1) || (p.remove ? p.y - q.y : q.y - p.y) || (p.id < q.id ? -1 : 1));
  if (!list.length) return null;
  const providers = logisticChests(ctx).filter((o) => o.state.logi === 'provide' && withinPoint(ctx, port, centre(ctx, o).x, centre(ctx, o).y, f.range));
  for (const p of list) {
    if (planDone(ctx, p)) { delete plans(ctx)[p.id]; continue; }
    if (p.remove) return { plan: p };
    if (planError(ctx, p)) continue;
    const from = providers.find((o) => countItem(getInventory(ctx, o.inventoryId!), p.item) - spoken(ctx, o.id, p.item) > 0);
    if (from) return { plan: p, from };
  }
  return null;
}

/** Start a construction job on an idle drone. */
export function takeBuildJob(d: Drone, job: BuildJob): void {
  if (job.from) Object.assign(d, { s: 'fetch', from: job.from.id, item: job.plan.item, plan: job.plan.id, t: 0 });
  else Object.assign(d, { s: 'build', plan: job.plan.id, t: 0 });
}

/** Advance a drone on a construction job by one fast tick. */
export function stepBuild(ctx: SimContext, port: ObjectState, d: Drone, step: number, work: number): void {
  const plan = d.plan ? plans(ctx)[d.plan] : undefined;
  if (!plan || planDone(ctx, plan)) {
    if (plan) delete plans(ctx)[plan.id];
    d.s = 'return';
    clearTask(d);
    return;
  }
  if (d.s === 'fetch') {
    const from = d.from ? ctx.state.objects[d.from] : undefined;
    if (!from?.inventoryId || from.state.logi !== 'provide') { d.s = 'return'; clearTask(d); return; }
    const c = centre(ctx, from);
    if (!fly(ctx, d, c.x, c.y, step)) return;
    const inv = getInventory(ctx, from.inventoryId);
    const i = inv.slots.findIndex((st) => st?.item === plan.item);
    if (i < 0 || capacityFor(ctx, getInventory(ctx, d.inv), plan.item) < 1) { d.s = 'return'; clearTask(d); return; }
    new Transaction(ctx).transferSlot(from.inventoryId, i, 1, d.inv).commit();
    d.s = 'build';
    delete d.from;
    return;
  }
  // d.s === 'build'
  const c = planCentre(ctx, plan);
  if (!fly(ctx, d, c.x, c.y, step)) return;
  d.t = (d.t ?? 0) + work;
  if (d.t < workOf(ctx, plan)) return;
  const err = buildPlan(ctx, { id: port.id, inventoryId: d.inv }, plan);
  if (err) {
    plan.blocked = err;
    failed(ctx).set(plan.id, ctx.now);
  } else {
    port.state.built = Number(port.state.built ?? 0) + 1;
  }
  d.s = 'return';
  clearTask(d);
}

function workOf(ctx: SimContext, p: PlanState): number {
  return planWork(ctx, p) * DRONE_WORK;
}

/** Plans in a port's range that its owner has marked, and how many of them drones could start now. */
export function plansInReach(ctx: SimContext, port: ObjectState, f: DronePortFn): { total: number; removal: number } {
  let total = 0, removal = 0;
  for (const p of planList(ctx)) {
    if (!portServes(ctx, port, p)) continue;
    const c = planCentre(ctx, p);
    if (!withinPoint(ctx, port, c.x, c.y, f.range)) continue;
    total++;
    if (p.remove) removal++;
  }
  return { total, removal };
}

/** Claims settlers hold, for the update loop (plans a builder is on or fetching for). */
export function busyPlans(ctx: SimContext): Set<string> {
  const s = settlerClaims(ctx);
  for (const id of droneClaims(ctx)) s.add(id);
  return s;
}
