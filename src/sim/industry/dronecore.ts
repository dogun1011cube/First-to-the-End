/**
 * Drone basics shared by item logistics (./drones) and construction (./dronebuild): the saved drone
 * records, a port's reach, flight, and the request list a chest keeps.
 *
 * A requester chest keeps its requests in one string, `req` = "item=count;item=count" (ids never
 * hold `=` or `;`), at most MAX_REQUESTS of them. Older saves kept a single `reqItem` / `reqCount`;
 * those are read as a one-entry list and rewritten as `req` the next time the list changes.
 */
import { cache, ext, type SimContext } from '../context';
import type { ObjectFunction } from '../content/types';
import type { ObjectState } from '../state';
import { wrapDx } from '../world/constants';
import { crafterFn, powerFn } from './power';

export type DronePortFn = Extract<ObjectFunction, { type: 'droneport' }>;

/**
 * idle → pickup → deliver → return moves items between chests; fetch → build fetches a plan's
 * material and builds it; build alone takes down what a removal plan marks.
 */
export type DroneStage = 'idle' | 'pickup' | 'deliver' | 'return' | 'fetch' | 'build';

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
  /** The construction plan this drone works on, and seconds of work done there. */
  plan?: string;
  t?: number;
  /** Battery, 0..1 (absent = full: drones from older saves). */
  e?: number;
}

export type LogiMode = 'provide' | 'request';

export interface Request { item: string; count: number }

/** How many different items one requester chest can ask for. */
export const MAX_REQUESTS = 4;

/** Tiles a drone flies on a full battery. */
export const DRONE_ENDURANCE = 240;
/** Battery a docked drone regains per second at full power (empty to full in 10 s). */
export const DRONE_CHARGE_RATE = 0.1;
/** A drone takes a new job only with at least this much battery left. */
export const DRONE_MIN_JOB = 0.35;
/** An empty drone still crawls home at this fraction of its speed. */
export const DRONE_CRAWL = 0.3;

export function battery(d: Drone): number {
  return d.e ?? 1;
}

export function portFn(ctx: SimContext, def: string): DronePortFn | undefined {
  return ctx.content.fn(def, 'droneport');
}

export function droneState(ctx: SimContext): Record<string, Drone[]> {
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
export function centre(ctx: SimContext, o: ObjectState): { x: number; y: number } {
  const [w, h] = ctx.content.maps.objects.get(o.def)?.size ?? [1, 1];
  return { x: o.x + w / 2, y: o.y - h / 2 + 0.5 };
}

export function withinPoint(ctx: SimContext, port: ObjectState, x: number, y: number, range: number): boolean {
  const a = centre(ctx, port);
  return Math.hypot(wrapDx(a.x, x, ctx.world.width), y - a.y) <= range;
}

export function within(ctx: SimContext, port: ObjectState, o: ObjectState, range: number): boolean {
  const b = centre(ctx, o);
  return withinPoint(ctx, port, b.x, b.y, range);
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

export interface DroneNetwork {
  /** Port ids, sorted. */
  ports: string[];
}

/**
 * Ports of one owner whose ranges overlap share their drones' work: a drone of any of them takes
 * jobs anywhere in the network's reach and docks at whichever of them is nearest. Refreshed once a
 * second, like the chest list.
 */
export function droneNetworks(ctx: SimContext): { nets: DroneNetwork[]; netOf: Map<string, DroneNetwork> } {
  const c = netCache(ctx);
  if (ctx.now - c.t < 1) return c;
  c.t = ctx.now;
  const ports = Object.values(ctx.state.objects).filter((o) => portFn(ctx, o.def)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const parent = ports.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < ports.length; i++) {
    const a = ports[i]!, ra = portFn(ctx, a.def)!.range;
    for (let j = i + 1; j < ports.length; j++) {
      const b = ports[j]!;
      if (a.owner !== b.owner) continue;
      const cb = centre(ctx, b);
      if (withinPoint(ctx, a, cb.x, cb.y, ra + portFn(ctx, b.def)!.range)) parent[find(i)] = find(j);
    }
  }
  const byRoot = new Map<number, DroneNetwork>();
  c.nets = [];
  c.netOf = new Map();
  ports.forEach((o, i) => {
    let n = byRoot.get(find(i));
    if (!n) { n = { ports: [] }; byRoot.set(find(i), n); c.nets.push(n); }
    n.ports.push(o.id);
    c.netOf.set(o.id, n);
  });
  return c;
}

function netCache(ctx: SimContext): { t: number; nets: DroneNetwork[]; netOf: Map<string, DroneNetwork> } {
  return cache(ctx, 'drones.nets', () => ({ t: -1e9, nets: [] as DroneNetwork[], netOf: new Map<string, DroneNetwork>() }));
}

/** Rebuild the networks on next use (a port was placed or taken away). */
export function markDroneNetsDirty(ctx: SimContext): void {
  netCache(ctx).t = -1e9;
}

/** Whether a point lies in the reach of any port of a network. */
export function networkReaches(ctx: SimContext, net: DroneNetwork, x: number, y: number): boolean {
  return net.ports.some((id) => {
    const o = ctx.state.objects[id];
    const f = o ? portFn(ctx, o.def) : undefined;
    return !!o && !!f && withinPoint(ctx, o, x, y, f.range);
  });
}

/** Distance between two points, across the world's wrap. */
export function dist(ctx: SimContext, a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(wrapDx(a.x, b.x, ctx.world.width), b.y - a.y);
}

/** Marked chests, refreshed once a second (objects come and go rarely). */
export function logisticChests(ctx: SimContext): ObjectState[] {
  const c = cache(ctx, 'drones.chests', () => ({ t: -1e9, list: [] as string[] }));
  if (ctx.now - c.t >= 1) {
    c.t = ctx.now;
    c.list = Object.values(ctx.state.objects).filter((o) => o.state.logi && logisticsCapable(ctx, o)).map((o) => o.id).sort();
  }
  return c.list.map((id) => ctx.state.objects[id]).filter((o): o is ObjectState => !!o && !!o.state.logi);
}

/** What a chest asks for (empty unless it is a requester). */
export function requestsOf(o: ObjectState): Request[] {
  if (o.state.logi !== 'request') return [];
  if (typeof o.state.req === 'string') {
    const out: Request[] = [];
    for (const part of o.state.req.split(';')) {
      const [item, n] = part.split('=');
      const count = Math.floor(Number(n));
      if (item && count >= 1) out.push({ item, count });
    }
    return out.slice(0, MAX_REQUESTS);
  }
  if (typeof o.state.reqItem === 'string' && o.state.reqItem) return [{ item: o.state.reqItem, count: Math.max(1, Math.floor(Number(o.state.reqCount ?? 1))) }];
  return [];
}

/** Store a request list (and drop the old single-request fields). */
export function writeRequests(o: ObjectState, list: Request[]): void {
  delete o.state.reqItem; delete o.state.reqCount;
  if (list.length) o.state.req = list.map((r) => `${r.item}=${r.count}`).join(';');
  else delete o.state.req;
}

/** Fly a drone toward a point; true once there. */
export function fly(ctx: SimContext, d: Drone, tx: number, ty: number, step: number): boolean {
  const W = ctx.world.width;
  const dx = wrapDx(d.x, tx, W), dy = ty - d.y;
  const dist = Math.hypot(dx, dy);
  const moved = Math.min(dist, step);
  if (moved > 0) d.e = Math.max(0, battery(d) - moved / DRONE_ENDURANCE);
  if (dist <= step || dist < 0.05) {
    d.x = ctx.world.wrap(tx);
    d.y = ty;
    return true;
  }
  d.x = ctx.world.wrap(d.x + (dx / dist) * step);
  d.y += (dy / dist) * step;
  return false;
}

export function clearTask(d: Drone): void {
  delete d.from; delete d.to; delete d.item; delete d.n; delete d.plan; delete d.t;
}
