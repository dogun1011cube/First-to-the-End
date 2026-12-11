/**
 * SYSTEMS 21–22 — Resource economy and dynamic markets.
 *
 * Money is a conserved quantity: it only moves between wallets, market treasuries, enterprise
 * cash, household cash and faction treasuries. The only sources/sinks are explicit boundary
 * flows (external caravans, world-start endowment) recorded in the ledger, so tests can check
 * conservation. Prices respond to stock relative to target stock with bounded elasticity (asks up
 * to 4× base when scarce, bids never above BID_CAP×, so scarcity cannot be farmed by selling);
 * trades are priced marginally (unit by unit) so large orders move the price. Markets have
 * finite treasuries: they cannot buy more than they can pay for. Taxes go to the owner faction.
 */
import { clamp } from '../../core/math';
import { ext, type SimContext } from '../context';
import type { MarketGood, MarketState, ObjectState, PlayerState } from '../state';
import type { ObjectFunction } from '../content/types';
import { DAY } from '../state';
import { stat } from '../actor/stats';
import { Transaction, getInventory, countItem } from '../actor/inventory';
import { distanceToObject } from '../world/objects';
import { wrapDx } from '../world/constants';
import { npcById } from '../settlement/state';

export const SPREAD = 0.12;
export const ELASTICITY = 0.65;
export const MARKET_RANGE = 8;

export interface Ledger {
  minted: number;
  burned: number;
  entries: Array<{ t: number; kind: string; amount: number; note: string }>;
}

export function ledger(ctx: SimContext): Ledger {
  return ext(ctx, 'ledger', () => ({ minted: 0, burned: 0, entries: [] }) as Ledger);
}

export function mint(ctx: SimContext, amount: number, note: string): void {
  const l = ledger(ctx);
  l.minted += amount;
  l.entries.push({ t: ctx.now, kind: 'mint', amount, note });
  if (l.entries.length > 200) l.entries.splice(0, l.entries.length - 200);
}

export function burn(ctx: SimContext, amount: number, note: string): void {
  const l = ledger(ctx);
  l.burned += amount;
  l.entries.push({ t: ctx.now, kind: 'burn', amount, note });
  if (l.entries.length > 200) l.entries.splice(0, l.entries.length - 200);
}

/** Total money in the world (for conservation checks). */
export function moneySupply(ctx: SimContext): number {
  let m = 0;
  for (const p of Object.values(ctx.state.players)) m += p.wallet;
  for (const mk of Object.values(ctx.state.markets)) m += mk.treasury;
  for (const f of Object.values(ctx.state.factions)) m += f.treasury;
  return m;
}

/** Most a market will pay, relative to base value, however scarce a good is (asks can reach 4×). */
export const BID_CAP = 1.25;

export function goodPrice(g: MarketGood, stock = g.stock, cap = 4): number {
  const ratio = (g.target + 1) / (Math.max(0, stock) + 1);
  return g.basePrice * clamp(Math.pow(ratio, ELASTICITY), 0.25, cap);
}

export function ensureGood(ctx: SimContext, m: MarketState, item: string): MarketGood | null {
  let g = m.goods[item];
  if (g) return g;
  const def = ctx.content.maps.items.get(item);
  if (!def || def.value <= 0 || def.tags?.includes('no_trade')) return null;
  g = { stock: 0, target: Math.max(4, Math.round(60 / Math.max(0.5, def.value))), basePrice: def.value, price: def.value, demand: 0, supply: 0, history: [] };
  g.price = goodPrice(g);
  m.goods[item] = g;
  return g;
}

/**
 * How much a market's trader pays for an item relative to the market price: the first of their
 * wants that matches it (item id, `cat:<category>`, `tag:<tag>`), else what they pay for anything
 * else (0: they will not buy it). 1 for a market without leanings.
 */
export function wantMult(ctx: SimContext, m: MarketState, item: string): number {
  if (!m.wants && m.others === undefined) return 1;
  const def = ctx.content.maps.items.get(item);
  for (const w of m.wants ?? []) {
    if (w.match === item) return w.mult;
    if (!def) continue;
    if (w.match.startsWith('cat:') && def.category === w.match.slice(4)) return w.mult;
    if (w.match.startsWith('tag:') && def.tags?.includes(w.match.slice(4))) return w.mult;
  }
  return m.others ?? 1;
}

export interface Quote {
  unit: number;
  total: number;
  tax: number;
  count: number;
}

/** Marginal pricing for buying `count` units from the market. */
export function quoteBuy(ctx: SimContext, m: MarketState, item: string, count: number, p?: PlayerState): Quote | null {
  const g = m.goods[item];
  if (!g || count <= 0) return null;
  const bonus = p ? stat(ctx, p, 'trade_bonus') : 0;
  const lean = m.markup ?? 1;
  let total = 0;
  for (let i = 0; i < count; i++) total += goodPrice(g, g.stock - i) * lean * (1 + SPREAD / 2) * (1 - bonus);
  const tax = total * m.taxRate;
  total = round2(total + tax);
  return { unit: round2(total / count), total, tax: round2(tax), count };
}

export function quoteSell(ctx: SimContext, m: MarketState, item: string, count: number, p?: PlayerState): Quote | null {
  const g = m.goods[item] ?? (ctx.content.maps.items.get(item) ? { stock: 0, target: 10, basePrice: ctx.content.item(item).value, price: 0, demand: 0, supply: 0, history: [] } : null);
  if (!g || count <= 0) return null;
  const want = wantMult(ctx, m, item);
  if (want <= 0) return null;
  const bonus = p ? stat(ctx, p, 'trade_bonus') : 0;
  let gross = 0;
  for (let i = 0; i < count; i++) gross += goodPrice(g, g.stock + i, BID_CAP) * want * (1 - SPREAD / 2) * (1 + bonus);
  const tax = gross * m.taxRate;
  const total = round2(gross - tax);
  return { unit: round2(total / count), total, tax: round2(tax), count };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function marketAccess(ctx: SimContext, p: PlayerState, m: MarketState): string | null {
  if (m.objectId) {
    const o = ctx.state.objects[m.objectId];
    if (!o) return 'market_closed';
    if (distanceToObject(ctx, o, p.location.x, p.location.y - 1) > MARKET_RANGE) return 'too_far';
  }
  if (m.npcId) {
    const n = npcById(ctx, m.npcId);
    if (!n || n.leaving) return 'market_closed';
    if (Math.hypot(wrapDx(n.x, p.location.x, ctx.world.width), n.y - p.location.y) > MARKET_RANGE) return 'too_far';
  }
  return null;
}

function payTax(ctx: SimContext, m: MarketState, tax: number): void {
  const f = ctx.state.factions[m.ownerFaction];
  if (f) f.treasury = round2(f.treasury + tax);
  else m.treasury = round2(m.treasury + tax);
}

/** Player buys from a market. Atomic: money and items move together or not at all. */
export function buyFromMarket(ctx: SimContext, p: PlayerState, marketId: string, item: string, count: number): string | null {
  const m = ctx.state.markets[marketId];
  if (!m) return 'no_market';
  if (!Number.isInteger(count) || count <= 0 || count > 999) return 'bad_count';
  const access = marketAccess(ctx, p, m);
  if (access) return access;
  const g = m.goods[item];
  if (!g || g.stock < count) return 'out_of_stock';
  const q = quoteBuy(ctx, m, item, count, p)!;
  if (p.wallet + 1e-9 < q.total) return 'insufficient_funds';
  const tx = new Transaction(ctx);
  tx.addItem(p.inventoryId, item, count);
  const r = tx.commit();
  if (!r.ok) return r.error ?? 'inventory_full';
  p.wallet = round2(p.wallet - q.total);
  m.treasury = round2(m.treasury + q.total - q.tax);
  payTax(ctx, m, q.tax);
  g.stock -= count;
  g.demand += count;
  m.volume[item] = (m.volume[item] ?? 0) + count;
  refreshPrice(ctx, m, item);
  ctx.events.emit('trade.completed', { marketId, buyer: p.id, seller: marketId, item, count, unitPrice: q.unit, total: q.total, tax: q.tax });
  return null;
}

/** Player sells inventory items to a market (limited by the market's treasury). */
export function sellToMarket(ctx: SimContext, p: PlayerState, marketId: string, item: string, count: number): string | null {
  const m = ctx.state.markets[marketId];
  if (!m) return 'no_market';
  if (!Number.isInteger(count) || count <= 0 || count > 999) return 'bad_count';
  const access = marketAccess(ctx, p, m);
  if (access) return access;
  if (countItem(getInventory(ctx, p.inventoryId), item) < count) return 'missing_items';
  if (wantMult(ctx, m, item) <= 0) return 'not_wanted';
  const g = ensureGood(ctx, m, item);
  if (!g) return 'not_traded';
  const q = quoteSell(ctx, m, item, count, p)!;
  if (m.treasury + 1e-9 < q.total + q.tax) return 'market_cannot_afford';
  // Remove specific units: prefer stacks without unique instances (tools are sold one by one).
  const r = new Transaction(ctx).remove(p.inventoryId, item, count).commit();
  if (!r.ok) return r.error ?? 'missing_items';
  // Damaged/low-quality unique items sell for less.
  let factor = 1;
  if (r.removed.length && r.removed.every((s) => s.inst)) {
    const def = ctx.content.item(item);
    factor = r.removed.reduce((a, s) => a + (def.durability ? (s.inst!.durability ?? def.durability) / def.durability : 1) * (s.inst!.quality ?? 1), 0) / r.removed.length;
    factor = clamp(factor, 0.1, 2);
  }
  const payout = round2(q.total * factor), tax = round2(q.tax * factor);
  m.treasury = round2(m.treasury - payout - tax);
  payTax(ctx, m, tax);
  p.wallet = round2(p.wallet + payout);
  g.stock += count;
  g.supply += count;
  m.volume[item] = (m.volume[item] ?? 0) + count;
  refreshPrice(ctx, m, item);
  ctx.events.emit('trade.completed', { marketId, buyer: marketId, seller: p.id, item, count, unitPrice: round2(payout / count), total: payout, tax });
  return null;
}

export function refreshPrice(ctx: SimContext, m: MarketState, item: string): void {
  const g = m.goods[item];
  if (!g) return;
  const prev = g.price;
  g.price = round2(goodPrice(g));
  if (prev > 0 && Math.abs(g.price - prev) / prev > 0.02) ctx.events.emit('price.changed', { marketId: m.id, item, price: g.price, previous: prev }, { dedupeKey: `price:${m.id}:${item}:${ctx.state.meta.tick}` });
}

/**
 * NPC-side transfers used by settlements and enterprises: deliver goods into market stock for
 * payment, or withdraw goods for payment. Money moves between the given accounts; never minted.
 */
export function npcSell(ctx: SimContext, m: MarketState, item: string, count: number, payee: { cash: number }): number {
  const g = ensureGood(ctx, m, item);
  if (!g || count <= 0) return 0;
  let paid = 0, sold = 0;
  for (let i = 0; i < count; i++) {
    const unit = goodPrice(g, g.stock, BID_CAP) * (1 - SPREAD / 2);
    if (m.treasury < unit) break;
    m.treasury -= unit;
    paid += unit;
    g.stock++;
    sold++;
  }
  payee.cash = round2(payee.cash + paid);
  m.treasury = round2(m.treasury);
  g.supply += sold;
  refreshPrice(ctx, m, item);
  return sold;
}

export function npcBuy(ctx: SimContext, m: MarketState, item: string, count: number, payer: { cash: number }): number {
  const g = m.goods[item];
  if (!g || count <= 0) return 0;
  let spent = 0, bought = 0;
  for (let i = 0; i < count && g.stock > 0; i++) {
    const unit = goodPrice(g, g.stock) * (1 + SPREAD / 2);
    if (payer.cash - spent < unit) break;
    spent += unit;
    g.stock--;
    bought++;
  }
  payer.cash = round2(payer.cash - spent);
  m.treasury = round2(m.treasury + spent);
  g.demand += bought;
  refreshPrice(ctx, m, item);
  return bought;
}

/** Daily close: moving averages, price history, gradual target adaptation. */
export function closeMarketDay(ctx: SimContext, m: MarketState): void {
  for (const [item, g] of Object.entries(m.goods)) {
    g.demand *= 0.7;
    g.supply *= 0.7;
    g.history.push(g.price);
    if (g.history.length > 60) g.history.splice(0, g.history.length - 60);
    // Targets drift toward observed demand (≈3 days of demand) but never below a floor.
    const floor = Math.max(3, Math.round(30 / Math.max(0.5, g.basePrice)));
    g.target = Math.max(floor, Math.round(g.target * 0.9 + g.demand * 3 * 0.1));
    refreshPrice(ctx, m, item);
  }
  m.volume = {};
  m.lastDay = Math.floor(ctx.now / DAY);
}

/** Find the market nearest the player (UI helper). */
export function nearestMarket(ctx: SimContext, p: PlayerState): MarketState | null {
  let best: MarketState | null = null, bd = Infinity;
  for (const m of Object.values(ctx.state.markets)) {
    if (!m.objectId) continue;
    const o = ctx.state.objects[m.objectId];
    if (!o) continue;
    const d = distanceToObject(ctx, o, p.location.x, p.location.y - 1);
    if (d < bd) { bd = d; best = m; }
  }
  return best && bd <= MARKET_RANGE ? best : null;
}


// ───────────────────────── trading posts ─────────────────────────

export type MarketFn = Extract<ObjectFunction, { type: 'market' }>;

/** Share of the gap to target stock that caravans deliver each day. */
export const RESTOCK_RATE = 0.35;
/** Share of the surplus above twice the target (or of unlisted goods) that caravans haul away. */
export const HAUL_RATE = 0.25;
/** Share of the gap to the endowed treasury that caravans bring in coin each day. */
export const TREASURY_REFILL = 0.3;

export function marketFn(ctx: SimContext, defId: string): MarketFn | undefined {
  return ctx.content.fn(defId, 'market');
}

export function marketIdFor(objectId: string): string {
  return `mk_${objectId}`;
}

/** The market of a trading-post object, created on first need (endowment minted in the ledger). */
export function ensureObjectMarket(ctx: SimContext, o: ObjectState): MarketState | null {
  const fn = marketFn(ctx, o.def);
  if (!fn) return null;
  const id = marketIdFor(o.id);
  const existing = ctx.state.markets[id];
  if (existing) return existing;
  const m: MarketState = { id, name: o.def, ownerFaction: o.owner, objectId: o.id, x: o.x, treasury: round2(fn.treasury), taxRate: fn.tax ?? 0.05, goods: {}, volume: {}, lastDay: Math.floor(ctx.now / DAY) };
  ctx.state.markets[id] = m;
  if (fn.treasury > 0) mint(ctx, round2(fn.treasury), `market:${id}`);
  for (const s of fn.stock) {
    const g = ensureGood(ctx, m, s.item);
    if (!g) continue;
    g.target = s.target;
    g.stock = Math.round(s.target * 0.8);
    g.price = round2(goodPrice(g));
  }
  return m;
}

/** A trading post was destroyed: its till leaves the world with the caravan. */
export function closeObjectMarket(ctx: SimContext, objectId: string): void {
  const id = marketIdFor(objectId);
  const m = ctx.state.markets[id];
  if (!m) return;
  if (m.treasury > 0) burn(ctx, m.treasury, `market.closed:${id}`);
  delete ctx.state.markets[id];
}

/**
 * Daily caravan visit for one trading post: deliver listed goods toward their targets, haul away
 * surpluses, bring coin toward the endowment (or carry off a hoard above three times it), then the
 * normal daily close. Goods appear/disappear at this boundary; money changes are in the ledger.
 */
export function caravanDay(ctx: SimContext, m: MarketState, fn: MarketFn): void {
  closeMarketDay(ctx, m);
  const listed = new Map(fn.stock.map((s) => [s.item, s.target]));
  for (const [item, target] of listed) {
    const g = ensureGood(ctx, m, item);
    if (!g) continue;
    g.target = Math.max(g.target, target);
    if (g.stock < g.target) g.stock += Math.ceil((g.target - g.stock) * RESTOCK_RATE);
  }
  for (const [item, g] of Object.entries(m.goods)) {
    const keep = listed.has(item) ? g.target * 2 : 0;
    if (g.stock > keep) g.stock -= Math.max(listed.has(item) ? 0 : 1, Math.floor((g.stock - keep) * HAUL_RATE));
    if (!listed.has(item) && g.stock <= 0) delete m.goods[item];
    else refreshPrice(ctx, m, item);
  }
  if (m.treasury < fn.treasury) {
    const add = round2((fn.treasury - m.treasury) * TREASURY_REFILL);
    m.treasury = round2(m.treasury + add);
    mint(ctx, add, `caravan:${m.id}`);
  } else if (m.treasury > fn.treasury * 3) {
    const take = round2((m.treasury - fn.treasury * 3) * 0.5);
    m.treasury = round2(m.treasury - take);
    burn(ctx, take, `caravan:${m.id}`);
  }
}

/** Day rollover for every market: caravans for trading posts, the plain close for the rest. */
export function marketsDay(ctx: SimContext): void {
  for (const m of Object.values(ctx.state.markets)) {
    if (m.objectId) {
      const o = ctx.state.objects[m.objectId];
      if (!o) { closeObjectMarket(ctx, m.objectId); continue; }
      const fn = marketFn(ctx, o.def);
      if (fn) { caravanDay(ctx, m, fn); continue; }
    }
    closeMarketDay(ctx, m);
  }
}

export function registerMarketListeners(ctx: SimContext): void {
  ctx.events.on('object.placed', (e) => {
    if (!ctx.authority) return;
    const o = ctx.state.objects[e.objectId];
    if (o) ensureObjectMarket(ctx, o);
  }, { name: 'market.open' });
  ctx.events.on('object.removed', (e) => closeObjectMarket(ctx, e.objectId), { name: 'market.close' });
}
