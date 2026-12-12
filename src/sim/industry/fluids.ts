/**
 * SYSTEM: liquid networks — pumps, pipes, tanks, outlets and sprinklers.
 *
 * Objects with a 'fluid' function form networks with the fluid objects they touch edge to edge.
 * Machines with an 'intake' (steam engines, lava generators) are members too and drink from the
 * network through the power system's source feeds (registered here). Pump jacks ('well') are
 * members that bring crude oil up from an oil field under them. Machines that run liquid recipes
 * (the oil refinery) are not members: they draw from every network they touch, so an oil line and
 * a water line can both feed one machine without joining.
 * A network holds one liquid at a time (water, lava or oil) and spreads it over its members in
 * proportion to their capacity, so a tank shows how full the network is. Every quarter second:
 * powered pumps draw liquid from the world around their base (their own tiles, the tiles below,
 * and either side) into the network while there is room; outlets that are open let it out into
 * their tile (or the one below) while that tile has room; sprinklers use a little water and keep
 * crops around them watered. Liquid is counted in whole units and moved, never made: what a pump
 * takes from the world is in the network until an outlet puts it back or a sprinkler uses it.
 *
 * Networks are derived data (rebuilt when fluid objects come or go); contents live in each member's
 * ObjectState.state (`liq`, `liqType`), so saves need no migration.
 */
import { cache as ctxCache, type SimContext } from '../context';
import type { ObjectFunction } from '../content/types';
import type { ObjectState, PlayerState } from '../state';
import { canUseObject } from '../world/objects';
import { LIQ_FULL, LIQ_LAVA, LIQ_OIL, LIQ_WATER } from '../world/constants';
import { oilUnder } from '../world/oil';
import { registerFluidSupply, sinkShare, registerSinkDemand, registerSourceFeed, type PowerFn, type SourceFeed } from './power';
import { conditionHolds } from './circuits';

export type FluidFn = Extract<ObjectFunction, { type: 'fluid' }>;

export interface FluidNetwork {
  id: number;
  members: string[];
  capacity: number;
  amount: number;
  /** LIQ_WATER, LIQ_LAVA, LIQ_OIL or 0 when empty. */
  type: number;
}

interface FluidCache {
  dirty: boolean;
  nets: FluidNetwork[];
  netOf: Map<string, number>;
}

export function fluidFn(ctx: SimContext, def: string): FluidFn | undefined {
  return ctx.content.fn(def, 'fluid');
}

function cache(ctx: SimContext): FluidCache {
  return ctxCache(ctx, 'fluids', () => ({ dirty: true, nets: [], netOf: new Map() }));
}

export function markFluidsDirty(ctx: SimContext): void {
  cache(ctx).dirty = true;
}

/** Tiles an object covers (its origin is the bottom-left; it grows up). */
function cells(ctx: SimContext, o: ObjectState): Array<[number, number]> {
  const [w, h] = ctx.content.maps.objects.get(o.def)?.size ?? [1, 1];
  const out: Array<[number, number]> = [];
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) out.push([ctx.world.wrap(o.x + dx), o.y - dy]);
  return out;
}

/** Fluid objects sharing an edge with this one. */
export function fluidNeighbours(ctx: SimContext, o: ObjectState): ObjectState[] {
  const out = new Map<string, ObjectState>();
  for (const [x, y] of cells(ctx, o)) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const n = ctx.world.objectAt(x + dx, y + dy);
      if (n && n.id !== o.id && fluidFn(ctx, n.def)) out.set(n.id, n);
    }
  }
  return [...out.values()];
}

function rebuild(ctx: SimContext, c: FluidCache): void {
  const ids = Object.keys(ctx.state.objects).filter((id) => fluidFn(ctx, ctx.state.objects[id]!.def)).sort();
  const index = new Map(ids.map((id, i) => [id, i]));
  const parent = ids.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  ids.forEach((id, i) => {
    for (const n of fluidNeighbours(ctx, ctx.state.objects[id]!)) parent[find(i)] = find(index.get(n.id)!);
  });
  const byRoot = new Map<number, FluidNetwork>();
  c.nets = [];
  c.netOf = new Map();
  ids.forEach((id, i) => {
    const root = find(i);
    let n = byRoot.get(root);
    if (!n) {
      n = { id: c.nets.length, members: [], capacity: 0, amount: 0, type: 0 };
      byRoot.set(root, n);
      c.nets.push(n);
    }
    n.members.push(id);
    c.netOf.set(id, n.id);
  });
  for (const n of c.nets) tally(ctx, n);
  c.dirty = false;
}

/** Recount a network's capacity and contents from its members. */
function tally(ctx: SimContext, n: FluidNetwork): void {
  n.capacity = 0;
  n.amount = 0;
  n.type = 0;
  for (const id of n.members) {
    const o = ctx.state.objects[id];
    const f = o ? fluidFn(ctx, o.def) : undefined;
    if (!o || !f) continue;
    n.capacity += f.capacity;
    const liq = Number(o.state.liq ?? 0);
    if (liq > 0) {
      n.amount += liq;
      n.type ||= Number(o.state.liqType ?? LIQ_WATER);
    }
  }
}

export function fluidNetworks(ctx: SimContext): FluidNetwork[] {
  const c = cache(ctx);
  if (c.dirty) rebuild(ctx, c);
  return c.nets;
}

export function fluidNetworkOf(ctx: SimContext, objectId: string): FluidNetwork | undefined {
  const c = cache(ctx);
  if (c.dirty) rebuild(ctx, c);
  const i = c.netOf.get(objectId);
  return i === undefined ? undefined : c.nets[i];
}

/** World tiles a pump draws from, nearest first: its own tiles, the row below, then either side of its base. */
export function intakeCells(ctx: SimContext, o: ObjectState): Array<[number, number]> {
  const [w] = ctx.content.maps.objects.get(o.def)?.size ?? [1, 1];
  const out = cells(ctx, o);
  for (let dx = 0; dx < w; dx++) out.push([ctx.world.wrap(o.x + dx), o.y + 1]);
  out.push([ctx.world.wrap(o.x - 1), o.y], [ctx.world.wrap(o.x + w), o.y]);
  return out;
}

/** Liquid of a usable kind around a pump (0 if none, or only of a kind the network cannot take). */
function intakeAvailable(ctx: SimContext, o: ObjectState, type: number): { amount: number; type: number } {
  const T = ctx.world.tiles;
  let amount = 0, kind = type;
  for (const [x, y] of intakeCells(ctx, o)) {
    const a = T.liq(x, y), t = T.liqType(x, y);
    if (a <= 0 || (kind && t !== kind)) continue;
    kind = t;
    amount += a;
  }
  return { amount, type: kind };
}

/** Where an outlet lets liquid out: its own tile, or the one below if its own is solid. */
export function outletCell(ctx: SimContext, o: ObjectState): [number, number] {
  return ctx.world.solidAt(o.x, o.y) ? [o.x, o.y + 1] : [o.x, o.y];
}

/** Whether a pump has something to do (power demand): liquid to take and room to put it. */
export function pumpWants(ctx: SimContext, o: ObjectState): boolean {
  if (!conditionHolds(ctx, o)) return false;
  const n = fluidNetworkOf(ctx, o.id);
  if (!n || n.amount >= n.capacity) return false;
  return intakeAvailable(ctx, o, n.type).amount > 0;
}

/** How rich the oil field under a pump jack is (0..1). */
export function wellRichness(ctx: SimContext, o: ObjectState): number {
  return oilUnder(ctx, o.x, ctx.content.maps.objects.get(o.def)?.size[0] ?? 1);
}

/** Whether a pump jack has something to do: oil under it and room for oil in its network. */
export function wellWants(ctx: SimContext, o: ObjectState): boolean {
  if (!conditionHolds(ctx, o)) return false;
  const n = fluidNetworkOf(ctx, o.id);
  if (!n || n.amount >= n.capacity || (n.type && n.type !== LIQ_OIL)) return false;
  return wellRichness(ctx, o) > 0;
}

/** Spread a network's liquid over its members by capacity, in whole units (remainders to the first). */
function spread(ctx: SimContext, n: FluidNetwork): void {
  const members = n.members.map((id) => ctx.state.objects[id]).filter((o): o is ObjectState => !!o);
  let left = n.amount;
  const shares = members.map((o) => {
    const f = fluidFn(ctx, o.def)!;
    const s = n.capacity > 0 ? Math.floor((n.amount * f.capacity) / n.capacity) : 0;
    left -= s;
    return s;
  });
  for (let i = 0; left > 0 && members.length; i = (i + 1) % members.length) {
    const cap = fluidFn(ctx, members[i]!.def)!.capacity;
    if (shares[i]! < cap) { shares[i]!++; left--; }
  }
  members.forEach((o, i) => {
    if (shares[i]! > 0) {
      o.state.liq = shares[i]!;
      o.state.liqType = n.type;
    } else {
      delete o.state.liq;
      delete o.state.liqType;
    }
  });
  if (n.amount <= 0) n.type = 0;
}

/** Fast tier (0.25 s): pumps draw, outlets release, sprinklers water; contents are spread again. */
export function updateFluids(ctx: SimContext, dt: number): void {
  const T = ctx.world.tiles;
  for (const n of fluidNetworks(ctx)) {
    tally(ctx, n);
    const objs = n.members.map((id) => ctx.state.objects[id]).filter((o): o is ObjectState => !!o);
    for (const o of objs) {
      const f = fluidFn(ctx, o.def)!;
      if (f.role === 'pump') {
        const sat = ctx.content.fn(o.def, 'power') ? sinkShare(ctx, o) : 1;
        const room = n.capacity - n.amount;
        const avail = intakeAvailable(ctx, o, n.type);
        if (!conditionHolds(ctx, o)) { o.state.status = 'waiting'; o.state.running = false; continue; }
        if (avail.amount <= 0) { o.state.status = 'no_liquid'; o.state.running = false; continue; }
        if (room <= 0) { o.state.status = 'full'; o.state.running = false; continue; }
        if (sat <= 0) { o.state.status = 'no_power'; o.state.running = false; continue; }
        let want = Math.min(room, Math.round((f.rate ?? LIQ_FULL) * dt * sat));
        for (const [x, y] of intakeCells(ctx, o)) {
          if (want <= 0) break;
          const a = T.liq(x, y), t = T.liqType(x, y);
          if (a <= 0 || t !== avail.type) continue;
          const take = Math.min(a, want);
          T.setLiquid(x, y, a - take, t);
          want -= take;
          n.amount += take;
          n.type = t;
        }
        o.state.status = 'working';
        o.state.running = true;
      } else if (f.role === 'well') {
        const sat = sinkShare(ctx, o);
        const rich = wellRichness(ctx, o);
        const stop = (status: string) => { o.state.status = status; o.state.running = false; };
        if (!conditionHolds(ctx, o)) { stop('waiting'); continue; }
        if (rich <= 0) { stop('no_oil'); continue; }
        if (n.type && n.type !== LIQ_OIL) { stop('wrong_liquid'); continue; }
        if (n.amount >= n.capacity) { stop('full'); continue; }
        if (sat <= 0) { stop('no_power'); continue; }
        // Fractions carry over so a slow jack still brings up every unit it should.
        const acc = Number(o.state.wellAcc ?? 0) + (f.rate ?? 8) * rich * sat * dt;
        const units = Math.min(Math.floor(acc), n.capacity - n.amount);
        o.state.wellAcc = Math.round((acc - Math.floor(acc)) * 1000) / 1000;
        if (units > 0) { n.amount += units; n.type = LIQ_OIL; }
        o.state.status = 'working';
        o.state.running = true;
      }
    }
    for (const o of objs) {
      const f = fluidFn(ctx, o.def)!;
      if (f.role === 'outlet') {
        if (o.state.closed || n.amount <= 0 || !conditionHolds(ctx, o)) { o.state.running = false; continue; }
        const [x, y] = outletCell(ctx, o);
        const a = T.liq(x, y), t = T.liqType(x, y);
        if (ctx.world.solidAt(x, y) || (a > 0 && t !== n.type)) { o.state.running = false; continue; }
        const out = Math.min(n.amount, LIQ_FULL - a, Math.round((f.rate ?? LIQ_FULL) * dt));
        if (out <= 0) { o.state.running = false; continue; }
        T.setLiquid(x, y, a + out, n.type);
        n.amount -= out;
        o.state.running = true;
      } else if (f.role === 'sprinkler') {
        if (o.state.closed) { o.state.watering = false; o.state.running = false; continue; }
        const use = Math.min(n.amount, Math.max(1, Math.round((f.rate ?? 4) * dt)));
        const ok = n.type === LIQ_WATER && use > 0;
        if (ok) n.amount -= use;
        o.state.watering = ok;
        o.state.running = ok;
      }
    }
    if (n.amount <= 0) n.type = 0;
    spread(ctx, n);
  }
}

/** Crops within reach of a working sprinkler count as watered (see world/growth). */
export function sprinklerWaters(ctx: SimContext, x: number, y: number): boolean {
  const list = ctxCache(ctx, 'fluids.sprinklers', () => ({ t: -1e9, at: [] as Array<{ x: number; y: number; r: number }> }));
  if (ctx.now - list.t > 2) {
    list.t = ctx.now;
    list.at = [];
    for (const o of Object.values(ctx.state.objects)) {
      const f = fluidFn(ctx, o.def);
      if (f?.role === 'sprinkler' && o.state.watering) list.at.push({ x: o.x, y: o.y, r: f.radius ?? 6 });
    }
  }
  const W = ctx.world.width;
  return list.at.some((s) => {
    const dx = Math.abs(((x - s.x) % W + W + W / 2) % W - W / 2);
    return dx <= s.r && Math.abs(y - s.y) <= s.r;
  });
}

export function liquidName(type: number): 'water' | 'lava' | 'oil' | 'none' {
  return type === LIQ_WATER ? 'water' : type === LIQ_LAVA ? 'lava' : type === LIQ_OIL ? 'oil' : 'none';
}

export function liquidId(name: string): number {
  return name === 'water' ? LIQ_WATER : name === 'lava' ? LIQ_LAVA : name === 'oil' ? LIQ_OIL : 0;
}

/**
 * The networks a machine that is not itself a member touches (one fluid object of each, to draw
 * through). Sorted by network id so draws are deterministic.
 */
export function touchingNetworks(ctx: SimContext, o: ObjectState): Array<{ net: FluidNetwork; via: ObjectState }> {
  const out = new Map<number, { net: FluidNetwork; via: ObjectState }>();
  for (const m of fluidNeighbours(ctx, o)) {
    const net = fluidNetworkOf(ctx, m.id);
    if (net && !out.has(net.id)) out.set(net.id, { net, via: m });
  }
  return [...out.values()].sort((a, b) => a.net.id - b.net.id);
}

/** Liquid of a kind a machine can reach through the networks it touches. */
export function machineLiquid(ctx: SimContext, o: ObjectState, liquid: string): number {
  const type = liquidId(liquid);
  let sum = 0;
  for (const { net } of touchingNetworks(ctx, o)) {
    tally(ctx, net);
    if (net.type === type) sum += net.amount;
  }
  return sum;
}

const MACHINE_SUPPLY = {
  available: machineLiquid,
  draw(ctx: SimContext, o: ObjectState, liquid: string, amount: number): number {
    const type = liquidId(liquid);
    let left = amount;
    for (const { via } of touchingNetworks(ctx, o)) {
      if (left <= 0) break;
      left -= drawFromNetwork(ctx, via, type, left);
    }
    return amount - left;
  },
};

/**
 * A fluid object taken away spills what it held into its own tiles (open ones holding nothing or
 * the same liquid), up to a full tile each; anything left over is lost with it.
 */
function spill(ctx: SimContext, o: ObjectState): void {
  let left = Number(o.state.liq ?? 0);
  const type = Number(o.state.liqType ?? LIQ_WATER);
  if (left <= 0) return;
  const T = ctx.world.tiles;
  for (const [x, y] of cells(ctx, o)) {
    if (left <= 0) break;
    if (ctx.world.solidAt(x, y)) continue;
    const a = T.liq(x, y);
    if (a > 0 && T.liqType(x, y) !== type) continue;
    const put = Math.min(left, LIQ_FULL - a);
    if (put <= 0) continue;
    T.setLiquid(x, y, a + put, type);
    left -= put;
  }
  delete o.state.liq;
  delete o.state.liqType;
}

/** Open or close an outlet (closed outlets hold the network's liquid) or switch a sprinkler on or off. */
export function toggleFluid(ctx: SimContext, p: PlayerState, objectId: string): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  const f = fluidFn(ctx, o.def);
  if (f?.role !== 'outlet' && f?.role !== 'sprinkler') return 'not_a_machine';
  if (o.state.closed) delete o.state.closed;
  else o.state.closed = true;
  return null;
}

/**
 * Take up to `units` of a liquid out of the network an object belongs to: from the object itself
 * first, then from the other members. Returns what was taken.
 */
export function drawFromNetwork(ctx: SimContext, o: ObjectState, type: number, units: number): number {
  const n = fluidNetworkOf(ctx, o.id);
  if (!n || units <= 0) return 0;
  tally(ctx, n);
  if (n.type !== type) return 0;
  let left = Math.min(units, n.amount);
  const order = [o.id, ...n.members.filter((id) => id !== o.id)];
  for (const id of order) {
    if (left <= 0) break;
    const m = ctx.state.objects[id];
    const have = Number(m?.state.liq ?? 0);
    if (!m || have <= 0) continue;
    const take = Math.min(have, left);
    if (have - take > 0) m.state.liq = have - take;
    else { delete m.state.liq; delete m.state.liqType; }
    left -= take;
  }
  const taken = Math.min(units, n.amount) - left;
  n.amount -= taken;
  return taken;
}

/** Liquid of a kind in an object's network (0 if the network holds another, or none). */
function networkHolds(ctx: SimContext, o: ObjectState, type: number): number {
  const n = fluidNetworkOf(ctx, o.id);
  if (!n) return 0;
  tally(ctx, n);
  return n.type === type ? n.amount : 0;
}

/** Steam engines drink water, lava generators lava: watts are limited by what the network holds. */
function liquidFeed(type: number): SourceFeed {
  const jpu = (ctx: SimContext, o: ObjectState) => fluidFn(ctx, o.def)?.joulesPerUnit ?? 100;
  return {
    capacity: (ctx, o, _f: PowerFn, dt) => (networkHolds(ctx, o, type) * jpu(ctx, o)) / dt,
    use: (ctx, o, _f, joules) => {
      const debt = Number(o.state.liqDebt ?? 0) + joules / jpu(ctx, o);
      const want = Math.floor(debt);
      const got = drawFromNetwork(ctx, o, type, want);
      const rest = debt - got;
      // What could not be drawn is forgiven (the capacity check keeps this tiny), so no debt piles up.
      if (rest > 0 && rest < 1) o.state.liqDebt = rest;
      else delete o.state.liqDebt;
    },
  };
}
const WATER_FEED = liquidFeed(LIQ_WATER);
const LAVA_FEED = liquidFeed(LIQ_LAVA);

/** Pumps and pump jacks ask the grid for power only while they have something to pump. */
const pumpDemand = (ctx: SimContext, o: ObjectState): boolean | undefined => {
  const role = fluidFn(ctx, o.def)?.role;
  return role === 'pump' ? pumpWants(ctx, o) : role === 'well' ? wellWants(ctx, o) : undefined;
};

export function registerFluidListeners(ctx: SimContext): void {
  const dirty = (def: string) => { if (fluidFn(ctx, def)) markFluidsDirty(ctx); };
  ctx.events.on('object.placed', (e) => dirty(e.def), { name: 'fluids.placed' });
  ctx.events.on('object.removing', (e) => {
    const o = ctx.state.objects[e.objectId];
    if (o && fluidFn(ctx, o.def)) spill(ctx, o);
  }, { name: 'fluids.spill' });
  ctx.events.on('object.removed', (e) => dirty(e.def), { name: 'fluids.removed' });
  registerSinkDemand(pumpDemand);
  registerSourceFeed('steam', WATER_FEED);
  registerSourceFeed('lava', LAVA_FEED);
  registerFluidSupply(MACHINE_SUPPLY);
}
