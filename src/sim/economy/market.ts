/**
 * SYSTEMS 21–22 — Resource economy and dynamic markets.
 *
 * Money is a conserved quantity: it only moves between wallets, market treasuries, enterprise
 * cash, household cash and faction treasuries. The only sources/sinks are explicit boundary
 * flows (external caravans, world-start endowment) recorded in the ledger, so tests can check
 * conservation. Prices respond to stock relative to target stock with bounded elasticity;
 * trades are priced marginally (unit by unit) so large orders move the price. Markets have
 * finite treasuries: they cannot buy more than they can pay for. Taxes go to the owner faction.
 */
import { clamp } from '../../core/math';
import { ext, type SimContext } from '../context';
import type { MarketGood, MarketState, PlayerState } from '../state';
import { DAY } from '../state';
import { stat } from '../actor/stats';
import { Transaction, getInventory, countItem } from '../actor/inventory';
import { distanceToStructure, getSite } from '../world/site';

export const SPREAD = 0.12;
export const ELASTICITY = 0.65;
export const MARKET_RANGE = 5;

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
  for (const e of Object.values(ctx.state.enterprises)) m += e.cash;
  for (const s of Object.values(ctx.state.settlements)) m += s.householdCash;
  for (const f of Object.values(ctx.state.factions)) m += f.treasury;
  return m;
}

export function goodPrice(g: MarketGood, stock = g.stock): number {
  const ratio = (g.target + 1) / (Math.max(0, stock) + 1);
  return g.basePrice * clamp(Math.pow(ratio, ELASTICITY), 0.25, 4);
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
  let total = 0;
  for (let i = 0; i < count; i++) total += goodPrice(g, g.stock - i) * (1 + SPREAD / 2) * (1 - bonus);
  const tax = total * m.taxRate;
  total = round2(total + tax);
  return { unit: round2(total / count), total, tax: round2(tax), count };
}

export function quoteSell(ctx: SimContext, m: MarketState, item: string, count: number, p?: PlayerState): Quote | null {
  const g = m.goods[item] ?? (ctx.content.maps.items.get(item) ? { stock: 0, target: 10, basePrice: ctx.content.item(item).value, price: 0, demand: 0, supply: 0, history: [] } : null);
  if (!g || count <= 0) return null;
  const bonus = p ? stat(ctx, p, 'trade_bonus') : 0;
  let gross = 0;
  for (let i = 0; i < count; i++) gross += goodPrice(g, g.stock + i) * (1 - SPREAD / 2) * (1 + bonus);
  const tax = gross * m.taxRate;
  const total = round2(gross - tax);
  return { unit: round2(total / count), total, tax: round2(tax), count };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function marketAccess(ctx: SimContext, p: PlayerState, m: MarketState): string | null {
  if (m.siteId !== p.location.siteId) return 'wrong_site';
  if (m.structureId) {
    const s = getSite(ctx, m.siteId).structures[m.structureId];
    if (!s) return 'market_closed';
    if (distanceToStructure(ctx, s, p.location.x, p.location.z) > MARKET_RANGE) return 'too_far';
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
    const unit = goodPrice(g, g.stock) * (1 - SPREAD / 2);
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
    if (m.siteId !== p.location.siteId || !m.structureId) continue;
    const s = getSite(ctx, m.siteId).structures[m.structureId];
    if (!s) continue;
    const d = distanceToStructure(ctx, s, p.location.x, p.location.z);
    if (d < bd) { bd = d; best = m; }
  }
  return best && bd <= MARKET_RANGE ? best : null;
}

