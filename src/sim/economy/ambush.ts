/**
 * SYSTEM: caravan ambushes and escorts (slow tier, before arrivals).
 *
 * Each leg a caravan sets out on with goods aboard may meet trouble: with AMBUSH_CHANCE the leg
 * gets an ambush a third to two thirds of the way along (planned at departure from a stream of
 * the route's own, so it is the same on every copy of a save). When the caravan gets there:
 * - If a player is within LIVE_R, it happens before their eyes: a pack of the beasts that raid
 *   that ground (settlement/director raidSpecies) springs at it from both sides and the caravan
 *   halts. Kill them all within LIVE_TIME and it goes on with every good, and the players who
 *   stood by it are paid from the treasury of the market whose goods it carries. Otherwise (time
 *   runs out, or everyone walks away) the beasts make off with part of the cargo.
 * - With nobody to see it, it is settled at once: guards (hired for the leg) drive them off
 *   ESCORT_SAVE of the time; an unguarded caravan loses part of its cargo LOOT_CHANCE of the time.
 * Escorts: whoever may close a player's route may hire guards for it (`routeEscort`). Each leg
 * then costs ESCORT_FEE from the home market's treasury when it starts (burned: the guards' pay
 * leaves the economy); a treasury short of it sends that leg out unguarded.
 *
 * Lost goods are gone (the beasts scatter them). The halt pushes the caravan's arrival back by as
 * long as it stood (see routes caravanAt, which stands it still while `halt` is set).
 */
import { Rng } from '../../core/rng';
import { tr } from '../../core/text';
import { notify, type SimContext } from '../context';
import { DAY } from '../state';
import { wrapDx } from '../world/constants';
import { findStandSpot } from '../world/spawn';
import { regionIndex, spawnCreature } from '../ecology/creatures';
import { raidSpecies } from '../settlement/director';
import { burn } from './market';
import { caravanAt, caravanGround, routeList, tradeState, WORLD_ROUTE, type TradeRoute } from './routes';

export const AMBUSH_CHANCE = 0.3;
export const LIVE_R = 80;
/** How long players have to drive a live ambush off (s). */
export const LIVE_TIME = 120;
export const ESCORT_FEE = 20;
export const ESCORT_SAVE = 0.85;
export const LOOT_CHANCE = 0.75;
/** Share of the cargo an ambush takes (each good alike). */
export const LOOT_MIN = 0.3, LOOT_MAX = 0.6;
/** What defending a caravan pays: a base, plus a little per unit of cargo, up to a cap. */
export const REWARD_BASE = 15, REWARD_PER = 0.5, REWARD_MAX = 80;

export function cargoCount(r: TradeRoute): number {
  return Object.values(r.cargo).reduce((s, n) => s + n, 0);
}

/** A stream of the route's own for this leg (no draw from ctx.rng, whose counter other systems share). */
function legRng(ctx: SimContext, r: TradeRoute, salt: string): Rng {
  return new Rng(`ambush:${ctx.state.meta.seed}:${r.id}:${r.trips}:${salt}`);
}

/** A caravan sets off: pay its guards (if hired) and see whether trouble waits on the way. */
export function planLeg(ctx: SimContext, r: TradeRoute): void {
  delete r.ambush;
  delete r.halt;
  delete r.guarded;
  if (r.escort && r.by !== WORLD_ROUTE) {
    const home = ctx.state.markets[r.a];
    if (home && home.treasury >= ESCORT_FEE) {
      home.treasury -= ESCORT_FEE;
      burn(ctx, ESCORT_FEE, `escort:${r.id}`);
      r.guarded = true;
    } else notify(ctx, r.by, 'msg.escortUnpaid', { fee: ESCORT_FEE }, 'warn');
  }
  if (!cargoCount(r)) return;
  const rng = legRng(ctx, r, 'plan');
  if (!rng.chance(AMBUSH_CHANCE)) return;
  r.ambush = { at: ctx.now + r.leg * rng.range(0.3, 0.7) };
}

/** Players near enough to a caravan at column x to stand by it. */
function watchers(ctx: SimContext, x: number, r = LIVE_R) {
  return Object.values(ctx.state.players)
    .filter((p) => p.online !== false && p.status.alive && Math.abs(wrapDx(x, p.location.x, ctx.world.width)) < r)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Part of the cargo is lost; returns how many units. */
function loot(ctx: SimContext, r: TradeRoute): number {
  const rng = legRng(ctx, r, 'loot');
  const frac = rng.range(LOOT_MIN, LOOT_MAX);
  let lost = 0;
  for (const item of Object.keys(r.cargo).sort()) {
    const n = r.cargo[item]!;
    const k = Math.floor(n * frac);
    if (k <= 0) continue;
    r.cargo[item] = n - k;
    if (r.cargo[item]! <= 0) delete r.cargo[item];
    lost += k;
  }
  if (!lost) {
    // A small load still loses something: one of the commonest good.
    const top = Object.keys(r.cargo).sort((a, b) => r.cargo[b]! - r.cargo[a]! || (a < b ? -1 : 1))[0];
    if (top) {
      r.cargo[top]!--;
      if (r.cargo[top]! <= 0) delete r.cargo[top];
      lost = 1;
    }
  }
  return lost;
}

/** The ambush is over: record it, tell whoever should hear, and let the caravan go on. */
function settle(ctx: SimContext, r: TradeRoute, outcome: 'defended' | 'escorted' | 'slipped' | 'robbed', live: boolean): void {
  const lost = outcome === 'robbed' ? loot(ctx, r) : 0;
  if (r.halt !== undefined) {
    r.next += Math.max(0, ctx.now - r.halt);
    delete r.halt;
  }
  delete r.ambush;
  if (outcome === 'robbed') r.robbed = (r.robbed ?? 0) + 1;
  else if (outcome !== 'slipped') r.defended = (r.defended ?? 0) + 1;
  r.lastAmbush = { time: ctx.now, outcome, lost, live };
  ctx.events.emit('caravan.ambushed', { routeId: r.id, outcome, lost, live });
  const mine = r.by !== WORLD_ROUTE;
  if (outcome === 'robbed') {
    if (mine) notify(ctx, r.by, 'msg.caravanRobbed', { n: lost }, 'bad');
    ctx.events.emit('history.recorded', { kind: 'trade', text: 'hist.caravanRobbed', data: { n: lost }, importance: 0.3 });
  } else if (outcome === 'escorted' && mine) notify(ctx, r.by, 'msg.caravanEscorted', {}, 'good');
}

/** It happens with players by: beasts spring at the caravan from both sides, and it stands still. */
function startLive(ctx: SimContext, r: TradeRoute, x: number): boolean {
  const ground = caravanGround(ctx, x);
  const sp = raidSpecies(ctx, x);
  if (!ground || !sp) return false;
  const day = Math.floor(ctx.now / DAY);
  const diff = ({ easy: -1, normal: 0, hard: 1 } as Record<string, number>)[ctx.state.meta.settings.difficulty] ?? 0;
  const size = Math.max(2, Math.min(5, 2 + Math.floor(day / 10) + diff));
  const rng = legRng(ctx, r, 'spawn');
  const foes: string[] = [];
  for (let i = 0; i < size; i++) {
    const side = i % 2 ? 1 : -1;
    const sx = ctx.world.wrap(x + side * rng.range(8, 14));
    const spot = findStandSpot(ctx, sx, ground.y - 4, sp.body.w, sp.body.h);
    const c = spawnCreature(ctx, sp, spot.x, spot.y, regionIndex(ctx, spot.x));
    c.ai.homeX = x;
    c.ai.alert = Math.max(c.ai.alert, 10);
    foes.push(c.id);
  }
  r.ambush = { ...r.ambush!, started: ctx.now, foes, species: sp.id };
  r.halt = ctx.now;
  for (const p of watchers(ctx, x)) notify(ctx, p.id, 'msg.caravanAmbush', { nameKo: tr(sp.name, 'ko', sp.id), nameEn: tr(sp.name, 'en', sp.id), count: size }, 'bad');
  if (r.by !== WORLD_ROUTE && !watchers(ctx, x).some((p) => p.id === r.by)) notify(ctx, r.by, 'msg.caravanAmbush', { nameKo: tr(sp.name, 'ko', sp.id), nameEn: tr(sp.name, 'en', sp.id), count: size }, 'bad');
  return true;
}

/** Everyone who stood by is paid from the treasury of the market whose goods the caravan carries. */
function reward(ctx: SimContext, r: TradeRoute, x: number): number {
  const owner = ctx.state.markets[r.to === 'b' ? r.a : r.b];
  const by = watchers(ctx, x, LIVE_R * 1.5);
  if (!owner || !by.length) return 0;
  const total = Math.min(owner.treasury, Math.min(REWARD_MAX, Math.round(REWARD_BASE + cargoCount(r) * REWARD_PER)));
  if (total <= 0) return 0;
  const each = Math.floor((total / by.length) * 100) / 100;
  for (const p of by) {
    owner.treasury -= each;
    p.wallet += each;
    notify(ctx, p.id, 'msg.caravanSaved', { coin: Math.round(each) }, 'good');
  }
  return each;
}

/** Slow tier: ambushes that are due happen; live ones end when the beasts are gone or time is up. */
export function updateAmbushes(ctx: SimContext): void {
  if (!ctx.authority || !ctx.state.ext.trade) return;
  for (const r of routeList(ctx)) {
    const a = r.ambush;
    if (!a) continue;
    if (a.started === undefined) {
      if (ctx.now < a.at) continue;
      if (!cargoCount(r)) { delete r.ambush; continue; }
      const at = caravanAt(ctx, r);
      if (!at) { delete r.ambush; continue; }
      if (watchers(ctx, at.x).length && startLive(ctx, r, at.x)) continue;
      const rng = legRng(ctx, r, 'settle');
      if (r.guarded) settle(ctx, r, rng.chance(ESCORT_SAVE) ? 'escorted' : 'robbed', false);
      else settle(ctx, r, rng.chance(LOOT_CHANCE) ? 'robbed' : 'slipped', false);
      continue;
    }
    const at = caravanAt(ctx, r);
    const x = at?.x ?? 0;
    const alive = (a.foes ?? []).filter((id) => ctx.state.creatures[id]);
    if (!alive.length) {
      reward(ctx, r, x);
      settle(ctx, r, 'defended', true);
    } else if (ctx.now - a.started >= LIVE_TIME || !watchers(ctx, x, LIVE_R * 1.5).length) {
      // Nobody (left) to fight them off in time: guards may still hold, else the beasts take their share.
      const saved = r.guarded && legRng(ctx, r, 'settle').chance(ESCORT_SAVE);
      settle(ctx, r, saved ? 'escorted' : 'robbed', true);
    }
  }
}

/** Hire (or dismiss) guards for a route; they go with it from the next leg. */
export function setEscort(ctx: SimContext, playerId: string, routeId: string, on: boolean): string | null {
  const r = tradeState(ctx).routes[routeId];
  if (!r) return 'no_route';
  if (r.by === WORLD_ROUTE) return 'not_owner';
  const p = ctx.state.players[playerId];
  if (!p) return 'not_owner';
  if (r.by !== p.id) {
    const home = ctx.state.markets[r.a];
    const o = home?.objectId ? ctx.state.objects[home.objectId] : undefined;
    if (!o || (o.owner !== p.id && !p.social.factions.includes(o.owner))) return 'not_owner';
  }
  if (on) r.escort = true;
  else delete r.escort;
  return null;
}

/** Plan each leg as its caravan sets out (on the authority; clients get the result in state). */
export function registerAmbushListeners(ctx: SimContext): void {
  ctx.events.on('caravan.departed', (e) => {
    if (!ctx.authority) return;
    const r = tradeState(ctx).routes[e.routeId];
    if (r) planLeg(ctx, r);
  }, { name: 'ambush.plan' });
}
