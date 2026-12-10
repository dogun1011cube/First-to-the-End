/**
 * SYSTEM: the walking merchant. Once a settlement has a settler, a trader from the wanderer
 * culture visits every few days: arrives in the morning from beyond the village, sets up near
 * it, trades through an ordinary market (stall stock and half a stall's coin, minted on arrival
 * and recorded in the ledger) and leaves in the evening, taking what is left of their till (burned)
 * and their goods with them. Visits only start while a player is near the village to see them.
 */
import { notify, type SimContext } from '../context';
import type { MarketState } from '../state';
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

function openMarket(ctx: SimContext, n: NpcState): MarketState | null {
  const fn = marketFn(ctx, 'trader_stall');
  if (!fn) return null;
  const id = npcMarketId(n.id);
  const treasury = round2(fn.treasury * 0.5);
  const m: MarketState = { id, name: 'merchant', ownerFaction: 'wanderers', npcId: n.id, x: n.x, treasury, taxRate: 0, goods: {}, volume: {}, lastDay: Math.floor(ctx.now / DAY) };
  ctx.state.markets[id] = m;
  if (treasury > 0) mint(ctx, treasury, `merchant:${id}`);
  for (const s of fn.stock) {
    const g = ensureGood(ctx, m, s.item);
    if (!g) continue;
    g.target = Math.max(2, Math.round(s.target * 0.6));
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
  n.post = post;
  n.task = { kind: 'visit', x: post.x, y: post.y, since: ctx.now };
  const endOfDay = Math.floor(ctx.now / DAY) * DAY + CLOSE_AT * DAY;
  n.departAt = Math.min(ctx.now + VISIT_LENGTH, endOfDay);
  openMarket(ctx, n);
  s.merchant.visits++;
  s.merchant.nextVisit = Math.floor(ctx.now / DAY) * DAY + VISIT_EVERY * DAY;
  notify(ctx, undefined, 'msg.merchantArrived', { nameKo: n.name.ko, nameEn: n.name.en }, 'good');
  ctx.events.emit('history.recorded', { kind: 'merchant', text: 'hist.merchantVisit', data: { nameKo: n.name.ko, nameEn: n.name.en }, importance: 0.3 });
}
