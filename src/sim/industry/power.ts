/**
 * SYSTEM: electric power and automated machines (a deliberately small Factorio-style chain).
 *
 * Objects with a 'power' function join networks: poles ('node') link anything within their range,
 * other power objects link when they touch (centres within TOUCH_RANGE). Each second, per network:
 * capacity = Σ generator output (fuel generators burn fuel items from their own inventory or a
 * touching chest; solar panels follow the sun, cloud cover and sky exposure), demand = Σ active
 * consumers, satisfaction = min(1, capacity / demand) scales every consumer, and generators burn
 * fuel in proportion to the load. Machines with a 'crafter' function run a chosen recipe, taking
 * inputs from their own inventory or touching chests and putting outputs into touching chests (or
 * their own inventory); they stall when inputs are missing or there is nowhere for the result.
 *
 * Consumers have a priority (`state.prio`: 1 high, 2 normal — the default, 3 low). When supply
 * falls short, higher priorities are served in full first and the lowest go without (load
 * shedding); within a priority every consumer gets the same share. Each consumer's share is kept in
 * `state.supply` for the systems that run it (sinkShare).
 *
 * Overload (wanting more than generators and batteries give) heats generators until they trip;
 * fuse boxes blow first and cut low-priority consumers instead (./overload).
 *
 * Batteries ('battery') store joules: production beyond demand charges them (fuel generators spin
 * up to fill them too), and they discharge only when production falls short — solar by day keeps
 * the lamps on at night.
 *
 * Networks are derived data, rebuilt when power objects are placed or removed and after loading.
 * Everything persistent lives in ObjectState.state (burn, recipe, progress, status), so saves need
 * no migration and a reload resumes exactly.
 */
import { notify, type SimContext } from '../context';
import type { ObjectFunction, RecipeDef } from '../content/types';
import type { ObjectState, PlayerState } from '../state';
import { Transaction, capacityFor, countItem, getInventory } from '../actor/inventory';
import { recipeLock } from '../actor/crafting';
import { canUseObject } from '../world/objects';
import { wrapDx } from '../world/constants';
import { sunlight } from '../world/weather';
import { inserterFn, inserterReady } from './logistics';
import { cutFrom, fuseFn, isTripped, settleOverload } from './overload';

export type PowerFn = Extract<ObjectFunction, { type: 'power' }>;
export type CrafterFn = Extract<ObjectFunction, { type: 'crafter' }>;

/** Electrical joules a generator gets from one unit of an item's fuel energy. */
export const FUEL_JOULES = 1000;
/** Centre distance at which two power objects connect without a pole. */
export const TOUCH_RANGE = 3;

export interface PowerNetwork {
  id: number;
  members: string[];
  /** Watts the generators could produce this second. */
  capacity: number;
  demand: number;
  /** Share of demand that is met this second (0..1). */
  satisfaction: number;
  /** Share met per priority (index 1 high, 2 normal, 3 low; 1 where nobody of that priority wants power). */
  tiers?: number[];
  /** Consumers with work that got no power at all this second. */
  shed?: number;
  /** What consumers wanted over what they got while past the generators' rating (1: within it). */
  overload?: number;
  /** Lowest priority cut off by a blown fuse (undefined: none). */
  cut?: number;
  /** Joules held by the network's batteries, and their total size. */
  stored: number;
  storeMax: number;
  /** Net battery power this second (+ charging, − discharging). */
  flow: number;
}

interface PowerCache {
  dirty: boolean;
  nets: PowerNetwork[];
  netOf: Map<string, number>;
  /** Pole-to-member links for drawing wires (object id pairs). */
  links: Array<[string, string]>;
}

function cache(ctx: SimContext): PowerCache {
  let c = ctx.transient.caches.get('power') as PowerCache | undefined;
  if (!c) {
    c = { dirty: true, nets: [], netOf: new Map(), links: [] };
    ctx.transient.caches.set('power', c);
  }
  return c;
}

export function powerFn(ctx: SimContext, def: string): PowerFn | undefined {
  return ctx.content.fn(def, 'power');
}

export function crafterFn(ctx: SimContext, def: string): CrafterFn | undefined {
  return ctx.content.fn(def, 'crafter');
}

function centre(ctx: SimContext, o: ObjectState): { x: number; y: number } {
  const d = ctx.content.maps.objects.get(o.def);
  const [w, h] = d?.size ?? [1, 1];
  return { x: o.x + w / 2, y: o.y - h / 2 + 0.5 };
}

/** Rebuild networks (union-find over power objects in id order, so the result is deterministic). */
function rebuild(ctx: SimContext, c: PowerCache): void {
  const ids = Object.keys(ctx.state.objects).filter((id) => powerFn(ctx, ctx.state.objects[id]!.def)).sort();
  const parent = ids.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const pos = ids.map((id) => centre(ctx, ctx.state.objects[id]!));
  const fns = ids.map((id) => powerFn(ctx, ctx.state.objects[id]!.def)!);
  const range = (f: PowerFn) => (f.role === 'node' ? f.range ?? 10 : TOUCH_RANGE);
  c.links = [];
  const W = ctx.world.width;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const r = Math.max(range(fns[i]!), range(fns[j]!));
      const dx = wrapDx(pos[i]!.x, pos[j]!.x, W), dy = pos[j]!.y - pos[i]!.y;
      if (dx * dx + dy * dy > r * r) continue;
      parent[find(i)] = find(j);
      if (fns[i]!.role === 'node' || fns[j]!.role === 'node') c.links.push([ids[i]!, ids[j]!]);
    }
  }
  const byRoot = new Map<number, PowerNetwork>();
  c.nets = [];
  c.netOf = new Map();
  ids.forEach((id, i) => {
    const root = find(i);
    let n = byRoot.get(root);
    if (!n) {
      n = { id: c.nets.length, members: [], capacity: 0, demand: 0, satisfaction: 0, stored: 0, storeMax: 0, flow: 0 };
      byRoot.set(root, n);
      c.nets.push(n);
    }
    n.members.push(id);
    c.netOf.set(id, n.id);
  });
  c.dirty = false;
}

export function powerNetworks(ctx: SimContext): PowerNetwork[] {
  const c = cache(ctx);
  if (c.dirty) rebuild(ctx, c);
  return c.nets;
}

export function networkOf(ctx: SimContext, objectId: string): PowerNetwork | undefined {
  const c = cache(ctx);
  if (c.dirty) rebuild(ctx, c);
  const n = c.netOf.get(objectId);
  return n === undefined ? undefined : c.nets[n];
}

/** Wire segments between poles and what they connect (for rendering). */
export function powerLinks(ctx: SimContext): ReadonlyArray<[string, string]> {
  const c = cache(ctx);
  if (c.dirty) rebuild(ctx, c);
  return c.links;
}

export function markPowerDirty(ctx: SimContext): void {
  cache(ctx).dirty = true;
}

// ───────────────────────── neighbours (chests a machine touches) ─────────────────────────

/** Storage objects whose footprint touches (or is within one tile of) this object's. */
export function touchingStorage(ctx: SimContext, o: ObjectState): ObjectState[] {
  const def = ctx.content.maps.objects.get(o.def);
  if (!def) return [];
  const [w, h] = def.size;
  const W = ctx.world.width;
  const out: ObjectState[] = [];
  for (const other of Object.values(ctx.state.objects)) {
    if (other.id === o.id || !other.inventoryId) continue;
    const od = ctx.content.maps.objects.get(other.def);
    if (!od) continue;
    // Machines are endpoints: they never feed each other directly.
    if (ctx.content.fn(od.id, 'crafter') || ctx.content.fn(od.id, 'power')) continue;
    const dx = wrapDx(o.x, other.x, W);
    const gapX = dx >= 0 ? dx - w : -dx - od.size[0];
    const top = o.y - h + 1, otop = other.y - od.size[1] + 1;
    const gapY = Math.max(otop - o.y, top - other.y) - 1;
    if (gapX <= 1 && gapY <= 1) out.push(other);
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Inventories a machine draws from: its own first, then touching chests. */
function sources(ctx: SimContext, o: ObjectState): string[] {
  return [o.inventoryId, ...touchingStorage(ctx, o).map((s) => s.inventoryId)].filter((x): x is string => !!x);
}

function available(ctx: SimContext, invs: string[], item: string): number {
  let n = 0;
  for (const id of invs) n += countItem(getInventory(ctx, id), item);
  return n;
}

/** Plan removals of `count` units spread over the inventories, in order. */
function planTake(ctx: SimContext, tx: Transaction, invs: string[], item: string, count: number): boolean {
  let left = count;
  for (const id of invs) {
    if (left <= 0) break;
    const n = Math.min(left, countItem(getInventory(ctx, id), item));
    if (n > 0) { tx.remove(id, item, n); left -= n; }
  }
  return left <= 0;
}

// ───────────────────────── generators ─────────────────────────

export function fuelValue(ctx: SimContext, item: string): number {
  return ctx.content.maps.items.get(item)?.fuel?.energy ?? 0;
}

/**
 * Sources fed by another system (steam engines and lava generators drink from the liquid network):
 * how many watts the feed could give this second, and taking what `joules` of output used up.
 * Registered by that system so this module need not know about liquids.
 */
export interface SourceFeed {
  /** Watts the liquid allows this second (Infinity if the liquid is not the limit). */
  capacity(ctx: SimContext, o: ObjectState, f: PowerFn, dt: number): number;
  use(ctx: SimContext, o: ObjectState, f: PowerFn, joules: number): void;
}
const FEEDS = new Map<string, SourceFeed>();

export function registerSourceFeed(source: 'steam' | 'lava', feed: SourceFeed): void {
  FEEDS.set(source, feed);
}

/** Whether a source burns fuel from its slots (burners and steam engines). */
export function burnsFuel(f: PowerFn): boolean {
  return f.source === 'fuel' || f.source === 'steam';
}

/** Watts a generator can supply this second (refuelling a fuel generator if it needs to). */
function generatorCapacity(ctx: SimContext, o: ObjectState, f: PowerFn, dt: number): number {
  const watts = f.watts ?? 0;
  const feed = f.source ? FEEDS.get(f.source) : undefined;
  if (f.source === 'lava') {
    const cap = feed ? Math.min(watts, feed.capacity(ctx, o, f, dt)) : 0;
    o.state.status = cap > 0 ? 'working' : 'no_lava';
    return cap;
  }
  if (f.source === 'steam') {
    const water = feed ? feed.capacity(ctx, o, f, dt) : 0;
    if (water <= 0) { o.state.status = 'no_water'; return 0; }
    const burn = burnerCapacity(ctx, o, f, dt);
    o.state.status = burn > 0 ? 'working' : 'no_fuel';
    return Math.min(water, burn);
  }
  if (f.source === 'solar') {
    const def = ctx.content.maps.objects.get(o.def);
    const [w, h] = def?.size ?? [1, 1];
    const open = ctx.world.skyExposed(o.x + w / 2, o.y - h + 1);
    return open ? watts * sunlight(ctx, o.x) : 0;
  }
  return burnerCapacity(ctx, o, f, dt);
}

/** A burner's watts this second, refuelling from its slots or a touching chest when low. */
function burnerCapacity(ctx: SimContext, o: ObjectState, f: PowerFn, dt: number): number {
  const watts = f.watts ?? 0;
  // Keep at least one second of full output in the burner.
  let burn = Number(o.state.burn ?? 0);
  if (burn < watts * dt) {
    const invs = sources(ctx, o);
    let pick: { inv: string; item: string } | null = null;
    for (const id of invs) {
      const s = getInventory(ctx, id).slots.find((st) => st && fuelValue(ctx, st.item) > 0);
      if (s) { pick = { inv: id, item: s.item }; break; }
    }
    if (pick && new Transaction(ctx).remove(pick.inv, pick.item, 1).commit().ok) {
      burn += fuelValue(ctx, pick.item) * FUEL_JOULES * (f.efficiency ?? 1);
      o.state.fuelItem = pick.item;
    }
    o.state.burn = burn;
  }
  return burn > 0 ? Math.min(watts, burn / dt) : 0;
}

// ───────────────────────── crafters ─────────────────────────

export function crafterRecipes(ctx: SimContext, def: string): RecipeDef[] {
  const f = crafterFn(ctx, def);
  if (!f) return [];
  return ctx.content.list('recipes').filter((r) => (r.station ? f.tags.includes(r.station) : f.tags.includes('hand')) && !r.hidden);
}

type CrafterStatus = 'idle' | 'working' | 'no_inputs' | 'no_fluid' | 'output_full' | 'no_power';

/**
 * Liquids for machine recipes, from the pipe networks a machine touches. Registered by the liquid
 * module so this one need not import it.
 */
export interface FluidSupply {
  available(ctx: SimContext, o: ObjectState, liquid: string): number;
  draw(ctx: SimContext, o: ObjectState, liquid: string, amount: number): number;
}
let FLUIDS: FluidSupply | null = null;

export function registerFluidSupply(supply: FluidSupply): void {
  FLUIDS = supply;
}

/** Whether every liquid a recipe needs is in the networks the machine touches. */
function fluidsReady(ctx: SimContext, o: ObjectState, r: RecipeDef): boolean {
  for (const f of r.fluids ?? []) if (!FLUIDS || FLUIDS.available(ctx, o, f.liquid) < f.amount) return false;
  return true;
}

/** Whether a crafter could make progress right now (ignoring power). */
function crafterReady(ctx: SimContext, o: ObjectState, r: RecipeDef): CrafterStatus {
  const invs = sources(ctx, o);
  for (const i of r.inputs) if (available(ctx, invs, i.item) < i.count) return 'no_inputs';
  if (!fluidsReady(ctx, o, r)) return 'no_fluid';
  const outs = outputTargets(ctx, o);
  for (const out of r.outputs) if (!outs.some((id) => capacityFor(ctx, getInventory(ctx, id), out.item) >= out.count)) return 'output_full';
  return 'working';
}

function outputTargets(ctx: SimContext, o: ObjectState): string[] {
  return [...touchingStorage(ctx, o).map((s) => s.inventoryId!), ...(o.inventoryId ? [o.inventoryId] : [])];
}

/** Finish one batch: take inputs (items and liquids), place outputs. Atomic. */
function completeBatch(ctx: SimContext, o: ObjectState, r: RecipeDef): boolean {
  if (!fluidsReady(ctx, o, r)) return false;
  const tx = new Transaction(ctx);
  const invs = sources(ctx, o);
  for (const i of r.inputs) if (!planTake(ctx, tx, invs, i.item, i.count)) return false;
  const outs = outputTargets(ctx, o);
  for (const out of r.outputs) {
    const target = outs.find((id) => capacityFor(ctx, getInventory(ctx, id), out.item) >= out.count);
    if (!target) return false;
    tx.addItem(target, out.item, out.count);
  }
  if (!tx.commit().ok) return false;
  // Checked just above in the same step, so the networks still hold this much.
  for (const f of r.fluids ?? []) FLUIDS!.draw(ctx, o, f.liquid, f.amount);
  ctx.events.emit('item.crafted', { actor: o.id, recipe: r.id, outputs: r.outputs.map((s) => ({ item: s.item, count: s.count })), quality: 1, station: r.station });
  return true;
}

// ───────────────────────── the system ─────────────────────────

/** Whether a consumer has work this second (and so draws power). */
/** Other systems' say on whether a sink of theirs has work (undefined: not theirs). */
type SinkDemand = (ctx: SimContext, o: ObjectState) => boolean | undefined;
const SINK_DEMAND: SinkDemand[] = [];

export function registerSinkDemand(fn: SinkDemand): void {
  if (!SINK_DEMAND.includes(fn)) SINK_DEMAND.push(fn);
}

function sinkWants(ctx: SimContext, o: ObjectState): boolean {
  for (const fn of SINK_DEMAND) {
    const w = fn(ctx, o);
    if (w !== undefined) return w;
  }
  const cr = crafterFn(ctx, o.def);
  if (cr) {
    const r = typeof o.state.recipe === 'string' ? ctx.content.maps.recipes.get(o.state.recipe) : undefined;
    const st = r ? crafterReady(ctx, o, r) : 'idle';
    o.state.status = st;
    return st === 'working';
  }
  if (inserterFn(ctx, o.def)) return inserterReady(ctx, o) === 'working';
  return true; // lamps
}

export const PRIORITIES = [1, 2, 3] as const;
export type Priority = (typeof PRIORITIES)[number];

/** A consumer's priority (2, normal, unless set). */
export function sinkPriority(o: ObjectState): Priority {
  const p = Number(o.state.prio);
  return p === 1 || p === 3 ? p : 2;
}

/**
 * The share of its demand a consumer got this second: its priority's share on its network. Other
 * systems (pumps, inserters) scale their work by this.
 */
export function sinkShare(ctx: SimContext, o: ObjectState): number {
  if (!o.state.powered) return 0;
  const n = networkOf(ctx, o.id);
  if (!n) return 0;
  return n.tiers?.[sinkPriority(o)] ?? n.satisfaction;
}

/** Set a consumer's priority. */
export function setPriority(ctx: SimContext, p: PlayerState, objectId: string, prio: number): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  if (powerFn(ctx, o.def)?.role !== 'sink') return 'not_a_machine';
  if (prio !== 1 && prio !== 2 && prio !== 3) return 'bad_priority';
  if (prio === 2) delete o.state.prio;
  else o.state.prio = prio;
  return null;
}

/** Medium-tier update (dt ≈ 1 s): power balance per network, then machines. */
export function updatePower(ctx: SimContext, dt: number): void {
  const nets = powerNetworks(ctx);
  const objs = ctx.state.objects;
  for (const n of nets) {
    // Demand first (who has work), then batteries, then generation.
    let demand = 0;
    const tierDemand = [0, 0, 0, 0];
    const active = new Set<ObjectState>();
    const sinks: ObjectState[] = [];
    const solar: Array<{ o: ObjectState; f: PowerFn; cap: number }> = [];
    const fuel: Array<{ o: ObjectState; f: PowerFn; cap: number }> = [];
    const bats: Array<{ o: ObjectState; max: number; charge: number; room: number; avail: number }> = [];
    // A blown fuse cuts consumers of its priority and lower: they ask for nothing.
    const cut = cutFrom(ctx, n.members);
    for (const id of n.members) {
      const o = objs[id];
      if (!o) continue;
      const f = powerFn(ctx, o.def)!;
      if (f.role === 'sink') {
        sinks.push(o);
        if (sinkPriority(o) >= cut) { o.state.cutOff = true; continue; }
        delete o.state.cutOff;
        if (sinkWants(ctx, o)) { demand += f.watts ?? 0; tierDemand[sinkPriority(o)]! += f.watts ?? 0; active.add(o); }
      } else if (f.role === 'source') (f.source === 'solar' ? solar : fuel).push({ o, f, cap: 0 });
      else if (f.role === 'battery') {
        const max = f.store ?? 0, rate = f.watts ?? 0;
        const charge = Math.min(max, Math.max(0, Number(o.state.charge ?? 0)));
        bats.push({ o, max, charge, room: Math.min(rate, (max - charge) / dt), avail: Math.min(rate, charge / dt) });
      }
    }
    let room = 0, avail = 0, stored = 0, storeMax = 0;
    for (const b of bats) { room += b.room; avail += b.avail; stored += b.charge; storeMax += b.max; }
    const need = demand + room;
    let solarCap = 0;
    for (const g of solar) { g.cap = generatorCapacity(ctx, g.o, g.f, dt); solarCap += g.cap; }
    // An overheated generator gives nothing until it has cooled (./overload).
    const live = fuel.filter((g) => !isTripped(g.o));
    const solarUse = Math.min(solarCap, need);
    // Fuel generators only spin up (and burn fuel) for what the sun does not cover.
    let fuelCap = 0, standby = 0;
    for (const g of live) {
      const spin = need - solarUse > 0;
      g.cap = spin ? generatorCapacity(ctx, g.o, g.f, dt) : 0;
      fuelCap += g.cap;
      const feed = g.f.source ? FEEDS.get(g.f.source) : undefined;
      if (!spin && feed) g.o.state.status = 'idle';
      if (g.cap === 0 && (burnsFuel(g.f) ? Number(g.o.state.burn ?? 0) > 0 || hasFuel(ctx, g.o) : !!feed && feed.capacity(ctx, g.o, g.f, dt) > 0)) standby += g.f.watts ?? 0;
    }
    const fuelUse = Math.min(fuelCap, need - solarUse);
    const production = solarUse + fuelUse;
    const toDemand = Math.min(production, demand);
    const toBattery = Math.max(0, production - toDemand);
    const discharge = Math.min(avail, demand - toDemand);
    n.capacity = solarCap + fuelCap;
    n.demand = demand;
    n.satisfaction = demand > 0 ? Math.min(1, (toDemand + discharge) / demand) : n.capacity + standby + avail > 0 ? 1 : 0;
    // Serve the priorities in order: each gets what is left, up to its whole demand.
    let left = demand > 0 ? toDemand + discharge : 0;
    n.tiers = [1, 1, 1, 1];
    for (const pr of PRIORITIES) {
      const d = tierDemand[pr]!;
      if (d <= 0) { n.tiers[pr] = demand > 0 ? (left > 0 ? 1 : 0) : n.satisfaction; continue; }
      const share = Math.max(0, Math.min(1, left / d));
      n.tiers[pr] = share > 0.9999 ? 1 : share;
      left -= d * share;
    }
    n.flow = Math.round(toBattery - discharge);
    const running = new Set<string>();
    for (const [list, cap, use] of [[solar, solarCap, solarUse], [fuel, fuelCap, fuelUse]] as const) {
      for (const g of list) {
        const out = cap > 0 ? g.cap * (use / cap) : 0;
        if (out > 0) running.add(g.o.id);
        if (burnsFuel(g.f)) drain(g.o, out * dt);
        const feed = g.f.source ? FEEDS.get(g.f.source) : undefined;
        if (feed && out > 0) feed.use(ctx, g.o, g.f, out * dt);
        g.o.state.running = out > 0;
        g.o.state.output = Math.round(out);
        if (ctx.content.fn(g.o.def, 'light')) g.o.state.lit = out > 0;
      }
    }
    stored = 0;
    for (const b of bats) {
      const w = (room > 0 ? toBattery * (b.room / room) : 0) - (avail > 0 ? discharge * (b.avail / avail) : 0);
      b.o.state.charge = Math.min(b.max, Math.max(0, b.charge + w * dt));
      b.o.state.flow = Math.round(w);
      stored += Number(b.o.state.charge);
    }
    n.stored = stored;
    n.storeMax = storeMax;
    const anyPower = n.capacity + standby + avail > 0;
    // Wanting more than the generators and batteries give pushes them past their rating.
    const supplied = toDemand + discharge;
    n.overload = demand > supplied + 0.5 && supplied > 0 ? demand / supplied : 1;
    settleOverload(ctx, n.members, n.overload, running, dt);
    n.cut = cut < 4 ? cut : undefined;
    for (const id of n.members) {
      const o = objs[id];
      if (o && fuseFn(ctx, o.def)) o.state.running = !o.state.blown && anyPower;
    }
    n.shed = 0;
    for (const o of sinks) {
      if (o.state.cutOff) {
        delete o.state.supply;
        o.state.powered = false;
        if (crafterFn(ctx, o.def) || inserterFn(ctx, o.def)) o.state.status = 'no_power';
        if (ctx.content.fn(o.def, 'light')) o.state.lit = false;
        continue;
      }
      // Working machines need actual power; idle ones show whether power would be there.
      const share = n.tiers[sinkPriority(o)]!;
      if (active.has(o)) {
        o.state.supply = Math.round(share * 1000) / 1000;
        if (share <= 0) n.shed++;
      } else delete o.state.supply;
      o.state.powered = active.has(o) ? share > 0 : anyPower;
      // Lamps glow when powered; machines with a light (furnace mouth) only while working.
      if (ctx.content.fn(o.def, 'light')) o.state.lit = crafterFn(ctx, o.def) ? active.has(o) && share > 0 : !!o.state.powered;
      if (inserterFn(ctx, o.def) && active.has(o) && share <= 0) o.state.status = 'no_power';
    }
    // Machines progress at their priority's share.
    for (const o of active) {
      const cr = crafterFn(ctx, o.def);
      if (!cr) continue;
      const r = ctx.content.maps.recipes.get(String(o.state.recipe))!;
      const share = n.tiers[sinkPriority(o)]!;
      if (share <= 0) { o.state.status = 'no_power'; continue; }
      const progress = Number(o.state.progress ?? 0) + dt * (cr.speed ?? 1) * share;
      if (progress >= r.time) {
        o.state.progress = completeBatch(ctx, o, r) ? progress - r.time : progress;
        if (Number(o.state.progress) > r.time) o.state.progress = 0; // never bank more than one batch
      } else o.state.progress = progress;
    }
  }
}

function hasFuel(ctx: SimContext, o: ObjectState): boolean {
  return sources(ctx, o).some((id) => getInventory(ctx, id).slots.some((st) => st && fuelValue(ctx, st.item) > 0));
}

function drain(o: ObjectState, joules: number): void {
  o.state.burn = Math.max(0, Number(o.state.burn ?? 0) - joules);
}

/** Choose (or clear) the recipe a machine runs. */
export function setMachineRecipe(ctx: SimContext, p: PlayerState, objectId: string, recipeId: string | null): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  const f = crafterFn(ctx, o.def);
  if (!f) return 'not_a_machine';
  if (recipeId === null || recipeId === '') {
    delete o.state.recipe;
    o.state.progress = 0;
    o.state.status = 'idle';
    return null;
  }
  const r = ctx.content.maps.recipes.get(recipeId);
  if (!r) return 'unknown_recipe';
  if (!crafterRecipes(ctx, o.def).includes(r)) return 'wrong_machine';
  const lock = recipeLock(ctx, p, r);
  if (lock && lock !== 'industrial_only') return lock;
  if (o.state.recipe !== recipeId) o.state.progress = 0;
  o.state.recipe = recipeId;
  o.state.status = 'idle';
  notify(ctx, p.id, 'msg.recipeSet', { recipe: r.outputs[0]?.item ?? r.id }, 'info');
  return null;
}

export function registerPowerListeners(ctx: SimContext): void {
  const dirty = (def: string) => { if (powerFn(ctx, def)) markPowerDirty(ctx); };
  ctx.events.on('object.placed', (e) => {
    dirty(e.def);
    // Electric lights start dark until the network says otherwise.
    const o = ctx.state.objects[e.objectId];
    if (o && powerFn(ctx, e.def) && ctx.content.fn(e.def, 'light')) o.state.lit = false;
  }, { name: 'power.placed' });
  ctx.events.on('object.removed', (e) => dirty(e.def), { name: 'power.removed' });
}
