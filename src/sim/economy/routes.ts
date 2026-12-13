/**
 * SYSTEM: trade routes. A player opens a route from their trading post to another market on the
 * map (a trader camp's caravan stall, or another trading post of theirs). A caravan then plies it
 * for good: it loads what the market it stands at has too much of and the far end pays more for,
 * travels (abstractly — the world between need not be loaded), and sells it there. The market that
 * receives goods pays the market that sent them, at the receiving end's price, so coin and goods
 * both move and neither is made or lost: a post the player has sold a glut of ore to gets coin back
 * for it, and its price recovers; the camp that lacked ore has it and its price falls. Whatever the
 * far end cannot afford rides home and goes back on the shelf it came from.
 *
 * Trader camps open routes of their own: once two camps' stalls exist (both found, so their ground
 * has been generated), each camp without a camp route links to the nearest other camp. These routes
 * are the world's (`by: 'world'`): nobody is told of their arrivals and no player can close them.
 *
 * Caravans are drawn walking the ground between the ends: where one is follows from its route
 * (caravanAt), so nothing more is saved and loading puts it back exactly where it was.
 *
 * On the way a caravan may be ambushed, and its owner may hire guards (./ambush).
 *
 * Saved in `ext.trade` (see docs/SAVE_FORMAT.md). Caravans arrive on the slow tier.
 */
import { ext, newId, notify, type SimContext } from '../context';
import type { MarketState, PlayerState } from '../state';
import { DAY } from '../state';
import { WORLD_HEIGHT, wrapDx } from '../world/constants';
import { BID_CAP, ensureGood, ensureObjectMarket, goodPrice, marketAccess, marketFn, refreshPrice, wantMult } from './market';

/** Tiles a caravan covers in a day, and the shortest and longest leg (in days). */
export const CARAVAN_SPEED = 800;
export const LEG_MIN = 0.25;
export const LEG_MAX = 3;
/** Units a caravan carries on one leg. */
export const CAPACITY = 60;
/** Routes from one post, and how far apart the ends must be. */
export const MAX_ROUTES = 3;
export const MIN_DISTANCE = 40;
/** A good is worth carrying when the far end pays this much more than here. */
const MARGIN = 1.1;

export interface TradeRoute {
  id: string;
  /** The home end (the player's trading post's market) and the far end. */
  a: string;
  b: string;
  /** Who opened it (told of arrivals at their post). */
  by: string;
  opened: number;
  /** One leg, in sim seconds. */
  leg: number;
  /** Which end the caravan is heading for, and when it gets there. */
  to: 'a' | 'b';
  next: number;
  /** Goods on the way to be sold at `to`, and unsold goods riding back to the end they came from. */
  cargo: Record<string, number>;
  back: Record<string, number>;
  trips: number;
  /** The last arrival: where, when, what was sold for how much coin, what was loaded. */
  last?: { at: string; time: number; sold: number; coin: number; loaded: number };
  /** Guards hired for the route (paid each leg), and whether this leg has them. */
  escort?: boolean;
  guarded?: boolean;
  /** Trouble waiting on this leg (see ./ambush): when, and once sprung, since when and by whom. */
  ambush?: { at: number; started?: number; foes?: string[]; species?: string };
  /** Standing still since this time (an ambush is under way); the arrival moves back by as long. */
  halt?: number;
  /** Ambushes lost and survived, and the latest. */
  robbed?: number;
  defended?: number;
  lastAmbush?: { time: number; outcome: 'defended' | 'escorted' | 'slipped' | 'robbed'; lost: number; live: boolean };
}

export interface TradeState {
  routes: Record<string, TradeRoute>;
  /** When the camps last looked for partners (sim seconds). */
  campCheck?: number;
}

/** Who owns the routes trader camps open between themselves. */
export const WORLD_ROUTE = 'world';
/** How often camps look for a partner, and the farthest they will send a caravan. */
const CAMP_CHECK = 60;
export const CAMP_LINK_MAX = 2400;

export function tradeState(ctx: SimContext): TradeState {
  return ext(ctx, 'trade', () => ({ routes: {} }) as TradeState);
}

export function routeList(ctx: SimContext): TradeRoute[] {
  return Object.values(tradeState(ctx).routes).sort((x, y) => (x.id < y.id ? -1 : 1));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Tiles between two markets (the short way round). */
export function marketDistance(ctx: SimContext, a: MarketState, b: MarketState): number {
  return Math.abs(wrapDx(a.x ?? 0, b.x ?? 0, ctx.world.width));
}

export function legSeconds(distance: number): number {
  return Math.min(LEG_MAX, Math.max(LEG_MIN, distance / CARAVAN_SPEED)) * DAY;
}

/** Markets a route from `m` could go to: other object markets far enough away, not already linked to it. */
export function routeTargets(ctx: SimContext, m: MarketState): Array<{ market: MarketState; distance: number }> {
  const linked = new Set(routeList(ctx).filter((r) => r.a === m.id || r.b === m.id).map((r) => (r.a === m.id ? r.b : r.a)));
  const out: Array<{ market: MarketState; distance: number }> = [];
  for (const o of Object.values(ctx.state.markets)) {
    if (o.id === m.id || !o.objectId || linked.has(o.id) || !ctx.state.objects[o.objectId]) continue;
    const distance = marketDistance(ctx, m, o);
    if (distance >= MIN_DISTANCE) out.push({ market: o, distance });
  }
  return out.sort((x, y) => x.distance - y.distance || (x.market.id < y.market.id ? -1 : 1));
}

/**
 * Load a caravan at `from` for `to`: goods `from` holds more of than it wants (above its target)
 * that `to` will buy and pays enough more for, best margin first, up to CAPACITY units. The goods
 * leave `from`'s shelves now; `to` pays for them on arrival.
 */
export function loadCaravan(ctx: SimContext, from: MarketState, to: MarketState): Record<string, number> {
  const picks: Array<{ item: string; surplus: number; margin: number }> = [];
  for (const [item, g] of Object.entries(from.goods)) {
    const surplus = g.stock - g.target;
    if (surplus <= 0) continue;
    const want = wantMult(ctx, to, item);
    if (want <= 0) continue;
    const there = to.goods[item];
    const def = ctx.content.maps.items.get(item);
    if (!def) continue;
    const farPrice = (there ? goodPrice(there, there.stock, BID_CAP) : def.value) * want;
    const herePrice = goodPrice(g);
    if (farPrice < herePrice * MARGIN) continue;
    picks.push({ item, surplus, margin: farPrice / Math.max(0.01, herePrice) });
  }
  picks.sort((x, y) => y.margin - x.margin || (x.item < y.item ? -1 : 1));
  const cargo: Record<string, number> = {};
  let room = CAPACITY;
  for (const p of picks) {
    if (room <= 0) break;
    const n = Math.min(room, p.surplus);
    from.goods[p.item]!.stock -= n;
    refreshPrice(ctx, from, p.item);
    cargo[p.item] = n;
    room -= n;
  }
  return cargo;
}

/** Sell a caravan's goods to `to`, paid to `from`, unit by unit while `to` can pay. Returns units sold, coin and what is left. */
export function unloadCaravan(ctx: SimContext, cargo: Record<string, number>, from: MarketState, to: MarketState): { sold: number; coin: number; left: Record<string, number> } {
  let sold = 0, coin = 0;
  const left: Record<string, number> = {};
  for (const [item, n] of Object.entries(cargo)) {
    const g = ensureGood(ctx, to, item);
    const want = wantMult(ctx, to, item);
    let k = 0;
    if (g && want > 0) {
      for (; k < n; k++) {
        const unit = round2(goodPrice(g, g.stock, BID_CAP) * want);
        if (to.treasury + 1e-9 < unit) break;
        to.treasury = round2(to.treasury - unit);
        from.treasury = round2(from.treasury + unit);
        coin += unit;
        g.stock += 1;
      }
      if (k > 0) {
        g.supply += k;
        to.volume[item] = (to.volume[item] ?? 0) + k;
        refreshPrice(ctx, to, item);
      }
    }
    sold += k;
    if (n - k > 0) left[item] = n - k;
  }
  return { sold, coin: round2(coin), left };
}

/** Put goods back on a market's shelves unpaid (its own goods coming home). */
function restock(ctx: SimContext, m: MarketState, goods: Record<string, number>): void {
  for (const [item, n] of Object.entries(goods)) {
    const g = ensureGood(ctx, m, item);
    if (!g) continue;
    g.stock += n;
    refreshPrice(ctx, m, item);
  }
}

function endsOf(ctx: SimContext, r: TradeRoute): { a?: MarketState; b?: MarketState } {
  return { a: ctx.state.markets[r.a], b: ctx.state.markets[r.b] };
}

/** Open a route from the player's trading post (object id) to another market. */
export function openRoute(ctx: SimContext, p: PlayerState, postId: string, to: string): string | TradeRoute {
  const o = ctx.state.objects[postId];
  if (!o || !marketFn(ctx, o.def)) return 'no_market';
  if (o.owner !== p.id && !p.social.factions.includes(o.owner)) return 'not_owner';
  const home = ensureObjectMarket(ctx, o);
  if (!home) return 'no_market';
  const access = marketAccess(ctx, p, home);
  if (access) return access;
  const far = ctx.state.markets[to];
  if (!far || !far.objectId || !ctx.state.objects[far.objectId] || far.id === home.id) return 'no_market';
  if (routeList(ctx).some((r) => (r.a === home.id && r.b === far.id) || (r.a === far.id && r.b === home.id))) return 'route_exists';
  if (routeList(ctx).filter((r) => r.a === home.id || r.b === home.id).length >= MAX_ROUTES) return 'too_many_routes';
  const distance = marketDistance(ctx, home, far);
  if (distance < MIN_DISTANCE) return 'route_too_short';
  const leg = legSeconds(distance);
  const r: TradeRoute = {
    id: newId(ctx, 'tr'), a: home.id, b: far.id, by: p.id, opened: ctx.now, leg,
    to: 'b', next: ctx.now + leg, cargo: loadCaravan(ctx, home, far), back: {}, trips: 0,
  };
  tradeState(ctx).routes[r.id] = r;
  ctx.events.emit('route.opened', { routeId: r.id, from: home.id, to: far.id, by: p.id });
  ctx.events.emit('caravan.departed', { routeId: r.id });
  return r;
}

/** Close a route: whatever the caravan carries goes back to the shelves it came from. */
export function closeRoute(ctx: SimContext, p: PlayerState | null, id: string): string | null {
  const r = tradeState(ctx).routes[id];
  if (!r) return 'no_route';
  if (p && r.by !== p.id) {
    const home = ctx.state.markets[r.a];
    const o = home?.objectId ? ctx.state.objects[home.objectId] : undefined;
    if (!o || (o.owner !== p.id && !p.social.factions.includes(o.owner))) return 'not_owner';
  }
  const { a, b } = endsOf(ctx, r);
  // Heading for b: the cargo is a's, what rides back is b's (and the other way round).
  const cargoHome = r.to === 'b' ? a : b, backHome = r.to === 'b' ? b : a;
  if (cargoHome) restock(ctx, cargoHome, r.cargo);
  if (backHome) restock(ctx, backHome, r.back);
  delete tradeState(ctx).routes[id];
  ctx.events.emit('route.closed', { routeId: id });
  return null;
}

/** A caravan reaches the end it was heading for: sells, takes home what is unsold, loads, sets off. */
export function arrive(ctx: SimContext, r: TradeRoute): void {
  const { a, b } = endsOf(ctx, r);
  if (!a || !b || !(a.objectId && ctx.state.objects[a.objectId]) || !(b.objectId && ctx.state.objects[b.objectId])) {
    // An end is gone: the route ends, goods go back where they can.
    notify(ctx, r.by, 'msg.routeLost', {}, 'warn');
    closeRoute(ctx, null, r.id);
    return;
  }
  const dest = r.to === 'b' ? b : a, origin = r.to === 'b' ? a : b;
  // Goods of this end's own riding back from the far end go back on its shelves.
  restock(ctx, dest, r.back);
  const sale = unloadCaravan(ctx, r.cargo, origin, dest);
  r.back = sale.left;
  r.cargo = loadCaravan(ctx, dest, origin);
  const loaded = Object.values(r.cargo).reduce((s, n) => s + n, 0);
  r.trips++;
  r.last = { at: dest.id, time: ctx.now, sold: sale.sold, coin: sale.coin, loaded };
  r.to = r.to === 'b' ? 'a' : 'b';
  r.next = ctx.now + r.leg;
  ctx.events.emit('caravan.departed', { routeId: r.id });
  ctx.events.emit('caravan.arrived', { routeId: r.id, marketId: dest.id, sold: sale.sold, coin: sale.coin, loaded });
  if (dest.id === r.a && r.by !== WORLD_ROUTE) notify(ctx, r.by, 'msg.caravanHome', { sold: sale.sold, coin: Math.round(sale.coin), loaded });
}

/** Markets of the world's own trader stalls (made on first sight, as a player opening one would). */
function campMarkets(ctx: SimContext): MarketState[] {
  const out: MarketState[] = [];
  for (const o of Object.values(ctx.state.objects)) {
    if (o.owner !== WORLD_ROUTE || !marketFn(ctx, o.def)) continue;
    const m = ensureObjectMarket(ctx, o);
    if (m) out.push(m);
  }
  return out.sort((x, y) => (x.id < y.id ? -1 : 1));
}

/** Each camp without a route to another camp opens one to the nearest camp it can reach. */
export function linkCamps(ctx: SimContext): TradeRoute[] {
  const camps = campMarkets(ctx);
  const opened: TradeRoute[] = [];
  if (camps.length < 2) return opened;
  const ids = new Set(camps.map((m) => m.id));
  for (const m of camps) {
    const mine = routeList(ctx).filter((r) => r.a === m.id || r.b === m.id);
    if (mine.some((r) => ids.has(r.a === m.id ? r.b : r.a)) || mine.length >= MAX_ROUTES) continue;
    let best: { far: MarketState; d: number } | null = null;
    for (const far of camps) {
      if (far.id === m.id) continue;
      if (routeList(ctx).filter((r) => r.a === far.id || r.b === far.id).length >= MAX_ROUTES) continue;
      const d = marketDistance(ctx, m, far);
      if (d < MIN_DISTANCE || d > CAMP_LINK_MAX) continue;
      if (!best || d < best.d) best = { far, d };
    }
    if (!best) continue;
    const r: TradeRoute = {
      id: newId(ctx, 'tr'), a: m.id, b: best.far.id, by: WORLD_ROUTE, opened: ctx.now, leg: legSeconds(best.d),
      to: 'b', next: ctx.now + legSeconds(best.d), cargo: loadCaravan(ctx, m, best.far), back: {}, trips: 0,
    };
    tradeState(ctx).routes[r.id] = r;
    ctx.events.emit('route.opened', { routeId: r.id, from: m.id, to: best.far.id, by: WORLD_ROUTE });
    ctx.events.emit('caravan.departed', { routeId: r.id });
    opened.push(r);
  }
  return opened;
}

export interface CaravanPos {
  /** Column the caravan is at, and which way it walks (+1 east, -1 west). */
  x: number;
  dir: 1 | -1;
  /** 0 at the end it left, 1 at the end it is heading for. */
  progress: number;
  from: string;
  to: string;
}

/** Where a route's caravan is now: on the ground between the two ends, the short way round. */
export function caravanAt(ctx: SimContext, r: TradeRoute, now = ctx.now): CaravanPos | null {
  const { a, b } = endsOf(ctx, r);
  if (!a || !b) return null;
  const dest = r.to === 'b' ? b : a, origin = r.to === 'b' ? a : b;
  // Standing still through an ambush: where it was when it halted.
  const t = r.halt !== undefined ? Math.min(now, r.halt) : now;
  const progress = Math.min(1, Math.max(0, 1 - (r.next - t) / Math.max(1, r.leg)));
  const span = wrapDx(origin.x ?? 0, dest.x ?? 0, ctx.world.width);
  const W = ctx.world.width;
  const x = ((((origin.x ?? 0) + span * progress) % W) + W) % W;
  return { x, dir: span >= 0 ? 1 : -1, progress, from: origin.id, to: dest.id };
}

/**
 * The row a caravan stands on at column x: the first solid or wet row searched from a little above
 * the ground line. On open water (where the ground line is the sea floor) it climbs to the water's
 * top row, and `wet` says the caravan crosses there on a raft.
 */
export function caravanGround(ctx: SimContext, x: number): { y: number; wet: boolean } | null {
  const w = ctx.world;
  const xi = Math.floor(x);
  const top = Math.max(1, w.surfaceY(xi) - 40);
  for (let y = top; y < top + 120 && y < WORLD_HEIGHT; y++) {
    if (w.solidAt(xi, y)) return { y, wet: false };
    if (w.tiles.liq(xi, y) > 0) {
      let ty = y;
      while (ty > 1 && w.tiles.liq(xi, ty - 1) > 0 && !w.solidAt(xi, ty - 1)) ty--;
      return { y: ty, wet: true };
    }
  }
  return null;
}

/** Slow tier: caravans that are due arrive. */
export function updateRoutes(ctx: SimContext): void {
  if (!ctx.authority) return;
  // Camps look for partners now and then (cheap: a scan of objects for world stalls).
  const ts = ctx.state.ext.trade as TradeState | undefined;
  if (ctx.now - (ts?.campCheck ?? -1e9) >= CAMP_CHECK) {
    linkCamps(ctx);
    tradeState(ctx).campCheck = ctx.now;
  }
  if (!ctx.state.ext.trade) return;
  for (const r of routeList(ctx)) if (r.next <= ctx.now && r.halt === undefined) arrive(ctx, r);
}

/** Routes touching a market, for panels. */
export function routesOf(ctx: SimContext, marketId: string): TradeRoute[] {
  return routeList(ctx).filter((r) => r.a === marketId || r.b === marketId);
}
