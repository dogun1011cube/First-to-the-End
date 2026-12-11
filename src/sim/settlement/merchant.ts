/**
 * SYSTEM: the walking merchant. Once a settlement has a settler, a trader from the wanderer
 * culture visits every few days: arrives in the morning from beyond the village, sets up near
 * it, trades through an ordinary market (stall stock and half a stall's coin, minted on arrival
 * and recorded in the ledger) and leaves in the evening, taking what is left of their till (burned)
 * and their goods with them. Visits only start while a player is near the village to see them.
 *
 * Each merchant follows a trade (the wanderer culture's `merchants` in content/core/cultures.json):
 * a peddler, a smith, a herbalist, a tinker… and brings that trade's wares. The trade is picked
 * per visit by weight among those the village has had visits enough for (`after`), never the same
 * one twice running when another can come. Without any trades in content, a merchant sells a
 * caravan stall's supplies.
 *
 * A trade also has leanings: a markup on its own wares (the peddler sells cheap, the tinker dear),
 * the goods it looks for and pays more for (the smith wants ore and metal, the herbalist herbs),
 * and what it pays for anything else — nothing at all, for a smith or a tinker.
 */
import { notify, type SimContext } from '../context';
import type { MarketState } from '../state';
import type { MerchantKindDef } from '../content/types';
import { DAY } from '../state';
import { burn, ensureGood, goodPrice, marketFn, mint } from '../economy/market';
import { wrapDx } from '../world/constants';
import { dayFraction } from '../world/weather';
import { findStandSpot, nearestStandSpot } from '../world/spawn';
import { settlement, type NpcState } from './state';
import { createNpc, NPC_H, NPC_W, onNpcMarketClosed, settlers, startLeaving } from './npcs';
import { anchorOf } from './state';

/** Days between visits, and how long a visit lasts at most. */
export const VISIT_EVERY = 3;
export const VISIT_LENGTH = DAY * 0.45;
/** A visit starts between these day fractions (07:12–14:24) and ends by 19:00. */
const OPEN_FROM = 0.3;
const OPEN_UNTIL = 0.6;
const CLOSE_AT = 0.79;
const SEEN_R = 120;

export function npcMarketId(npcId: string): string {
  return `mk_npc_${npcId}`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** The village centre: the home of the settler who arrived first. */
export function villageCentre(ctx: SimContext): { x: number; y: number } | null {
  const list = settlers(ctx).sort((a, b) => a.arrivedAt - b.arrivedAt || (a.id < b.id ? -1 : 1));
  const first = list.find((n) => n.home) ?? list[0];
  return first ? anchorOf(ctx, first) : null;
}

export function currentMerchant(ctx: SimContext): NpcState | undefined {
  return Object.values(settlement(ctx).npcs).find((n) => n.role === 'merchant');
}

/** The trades walking merchants follow (the wanderer culture's merchant kinds). */
export function merchantKinds(ctx: SimContext): MerchantKindDef[] {
  return ctx.content.maps.cultures.get('wanderer')?.merchants ?? [];
}

export function merchantKind(ctx: SimContext, id: string | undefined): MerchantKindDef | undefined {
  return id ? merchantKinds(ctx).find((k) => k.id === id) : undefined;
}

/** The trade of the next visit: by weight among those due, not the last one again if another can come. */
export function pickMerchantKind(ctx: SimContext): MerchantKindDef | undefined {
  const s = settlement(ctx).merchant;
  let due = merchantKinds(ctx).filter((k) => (k.after ?? 0) <= s.visits && (k.weight ?? 1) > 0);
  if (due.length > 1) due = due.filter((k) => k.id !== s.lastKind);
  if (!due.length) return undefined;
  const total = due.reduce((a, k) => a + (k.weight ?? 1), 0);
  let r = ctx.rng('merchant.kind').next() * total;
  for (const k of due) {
    r -= k.weight ?? 1;
    if (r < 0) return k;
  }
  return due[due.length - 1];
}

export function openMarket(ctx: SimContext, n: NpcState, kind?: MerchantKindDef): MarketState | null {
  const fn = marketFn(ctx, 'trader_stall');
  if (!fn) return null;
  const id = npcMarketId(n.id);
  const treasury = round2(fn.treasury * 0.5);
  const m: MarketState = { id, name: 'merchant', ownerFaction: 'wanderers', npcId: n.id, x: n.x, treasury, taxRate: 0, goods: {}, volume: {}, lastDay: Math.floor(ctx.now / DAY) };
  // Their trade's leanings: dearer or cheaper wares, what they look for, what they turn down.
  if (kind?.markup !== undefined) m.markup = kind.markup;
  if (kind?.wants) m.wants = kind.wants.map((w) => ({ ...w }));
  if (kind?.others !== undefined) m.others = kind.others;
  ctx.state.markets[id] = m;
  if (treasury > 0) mint(ctx, treasury, `merchant:${id}`);
  // A trade brings its own wares; without one, a share of a caravan stall's.
  const stock = kind ? kind.stock : fn.stock.map((s) => ({ item: s.item, target: Math.max(2, Math.round(s.target * 0.6)) }));
  for (const s of stock) {
    const g = ensureGood(ctx, m, s.item);
    if (!g) continue;
    g.target = s.target;
    g.stock = g.target;
    g.price = round2(goodPrice(g));
  }
  n.marketId = id;
  return m;
}

export function closeNpcMarket(ctx: SimContext, n: NpcState): void {
  const id = n.marketId;
  if (!id) return;
  const m = ctx.state.markets[id];
  if (m) {
    if (m.treasury > 0) burn(ctx, m.treasury, `merchant.left:${id}`);
    delete ctx.state.markets[id];
  }
  delete n.marketId;
}

onNpcMarketClosed(closeNpcMarket);

/** Slow tier: start a visit when due, end it in the evening. */
export function updateMerchant(ctx: SimContext): void {
  const s = settlement(ctx);
  const here = currentMerchant(ctx);
  const f = dayFraction(ctx.now);
  if (here) {
    if (!here.leaving && (ctx.now >= (here.departAt ?? 0) || f >= CLOSE_AT)) {
      closeNpcMarket(ctx, here);
      startLeaving(ctx, here, 'merchant');
      notify(ctx, undefined, 'msg.merchantLeft', { nameKo: here.name.ko, nameEn: here.name.en }, 'info');
    }
    return;
  }
  if (ctx.now < s.merchant.nextVisit || f < OPEN_FROM || f > OPEN_UNTIL) return;
  const centre = villageCentre(ctx);
  if (!centre) return;
  const seen = Object.values(ctx.state.players).some((p) => p.online !== false && p.status.alive && Math.abs(wrapDx(centre.x, p.location.x, ctx.world.width)) < SEEN_R);
  if (!seen) return;
  const rng = ctx.rng('merchant.visit');
  const side = rng.chance(0.5) ? 1 : -1;
  const from = findStandSpot(ctx, ctx.world.wrap(centre.x + side * 40), ctx.world.surfaceY(ctx.world.wrap(centre.x + side * 40)) - 4, NPC_W, NPC_H);
  const post = nearestStandSpot(ctx, ctx.world.wrap(centre.x + side * 7), centre.y, NPC_W, NPC_H);
  const n = createNpc(ctx, { role: 'merchant', culture: 'wanderer', x: from.x, y: from.y });
  const kind = pickMerchantKind(ctx);
  if (kind) {
    n.trade = kind.id;
    s.merchant.lastKind = kind.id;
  }
  n.post = post;
  n.task = { kind: 'visit', x: post.x, y: post.y, since: ctx.now };
  const endOfDay = Math.floor(ctx.now / DAY) * DAY + CLOSE_AT * DAY;
  n.departAt = Math.min(ctx.now + VISIT_LENGTH, endOfDay);
  openMarket(ctx, n, kind);
  s.merchant.visits++;
  s.merchant.nextVisit = Math.floor(ctx.now / DAY) * DAY + VISIT_EVERY * DAY;
  const who = { nameKo: n.name.ko, nameEn: n.name.en, ...(kind ? { trade: kind.id } : {}) };
  notify(ctx, undefined, kind ? 'msg.merchantArrivedTrade' : 'msg.merchantArrived', who, 'good');
  ctx.events.emit('history.recorded', { kind: 'merchant', text: kind ? 'hist.merchantVisitTrade' : 'hist.merchantVisit', data: who, importance: 0.3 });
}
