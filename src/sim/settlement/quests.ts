/**
 * SYSTEM: quests (errands villagers ask players for). Slow tier for deadlines and places reached;
 * kills are counted as they happen ('entity.died').
 *
 * Each villager may have one errand a day for each player. The offer is worked out, not stored: a
 * stream of the villager's own for the day (`quest:seed:npc:day`) decides whether there is one and
 * which (content `quests.json`: bring goods, kill beasts, or carry word to another place), so it
 * is the same on every copy of the world and draws nothing from ctx.rng. Accepting it (`questAccept`,
 * within talking range) makes it the player's: up to MAX_ACTIVE at once, each with its giver, its
 * goods or beasts or place, a reward and perhaps a deadline.
 * - deliver: the goods are counted in the player's bag; handing them over takes them.
 * - hunt: kills by the player of that species count (wherever they are).
 * - visit: getting within REACH of the place counts (on the world it was given on).
 * When the work is done, the player goes back to the giver (`questTurnIn`, within talking range):
 * the reward's coin comes from the village market's till (moved, not minted), any reward item is
 * made, the giver likes the player more and the village's reputation with the player rises.
 * Reputation (per village and player) opens harder, better-paid errands (`minRep`).
 * A quest fails when its deadline passes or its giver dies or leaves; the player may also give it
 * up (`questAbandon`). Finished ones are kept in a short log.
 *
 * Saved in `ext.quests` (shared by every world: a player's log travels with them; givers belong to
 * the world the quest was given on, so turning in and visiting happen there).
 */
import { Rng } from '../../core/rng';
import { tr } from '../../core/text';
import { ext, notify, type SimContext } from '../context';
import type { QuestDef } from '../content/types';
import { DAY, type PlayerState } from '../state';
import { wrapDx } from '../world/constants';
import { locationOf } from '../world/planets';
import { addItems, countItem, getInventory, makeStack, removeItems, capacityFor } from '../actor/inventory';
import { marketIdFor } from '../economy/market';
import { raidSpecies } from './director';
import { settlement, type NpcState } from './state';
import { villageAt, villagesState } from './villages';

export const MAX_ACTIVE = 4;
/** Chance a villager has an errand on a given day. */
export const OFFER_CHANCE = 0.6;
/** How near a visit's place counts as reached (tiles). */
export const REACH = 24;
/** How far a visit's place may be (tiles), and how near it may not be. */
export const VISIT_MAX = 2600, VISIT_MIN = 120;
/** Talking range for taking and handing in (as for talking, see settlement/commands). */
export const QUEST_RANGE = 6;
const LOG_MAX = 40;
const REP_UP = ['msg.repUp1', 'msg.repUp2', 'msg.repUp3'];

export type QuestOutcome = 'done' | 'failed' | 'abandoned' | 'expired';

export interface QuestPlace { kind: 'trader_camp' | 'village'; x: number; y: number; name?: { ko: string; en: string } }

/** What a villager asks for today (not stored until accepted). */
export interface QuestOffer {
  def: string;
  giver: string;
  count: number;
  item?: string;
  species?: string;
  place?: QuestPlace;
  coin: number;
  rewardItem?: { item: string; count: number };
  rep: number;
  /** Seconds it may take (absent: no limit). */
  time?: number;
}

export interface QuestState extends QuestOffer {
  id: string;
  player: string;
  giverName: { ko: string; en: string };
  village?: string;
  /** The planet it was given on (givers and visits are there). */
  world: string;
  taken: number;
  due?: number;
  /** Kills (hunt) or 1 once the place is reached (visit); deliver reads the bag. */
  progress: number;
}

export interface QuestLogEntry {
  id: string;
  def: string;
  player: string;
  giverName: { ko: string; en: string };
  outcome: QuestOutcome;
  time: number;
  coin: number;
}

export interface QuestsState {
  nextId: number;
  active: Record<string, QuestState>;
  log: QuestLogEntry[];
  /** `${npcId}:${playerId}` → the day an errand was last taken from that villager. */
  taken: Record<string, number>;
  /** Village id → player id → reputation. */
  rep: Record<string, Record<string, number>>;
}

export function questsState(ctx: SimContext): QuestsState {
  return ext(ctx, 'quests', () => ({ nextId: 1, active: {}, log: [], taken: {}, rep: {} }) as QuestsState);
}

function peek(ctx: SimContext): QuestsState | undefined {
  return ctx.state.ext.quests as QuestsState | undefined;
}

export function questsOf(ctx: SimContext, playerId: string): QuestState[] {
  return Object.values(peek(ctx)?.active ?? {}).filter((q) => q.player === playerId).sort((a, b) => a.taken - b.taken || (a.id < b.id ? -1 : 1));
}

export function reputation(ctx: SimContext, villageId: string, playerId: string): number {
  return peek(ctx)?.rep[villageId]?.[playerId] ?? 0;
}

/** A reputation's standing: 0 stranger, 1 neighbour (1+), 2 friend (3+), 3 hero (6+). */
export function standing(rep: number): number {
  return rep >= 6 ? 3 : rep >= 3 ? 2 : rep >= 1 ? 1 : 0;
}

export function hereLocation(ctx: SimContext): string {
  return locationOf(ctx.content, ctx.state.world);
}

/** Fill a quest text's {n}/{item}/{species}/{place} in one language. */
export function questText(ctx: SimContext, q: Pick<QuestOffer, 'def' | 'count' | 'item' | 'species' | 'place'>, lang: 'ko' | 'en'): { name: string; desc: string } {
  const def = ctx.content.maps.quests.get(q.def);
  const item = q.item ? tr(ctx.content.maps.items.get(q.item)?.name, lang, q.item) : '';
  const species = q.species ? tr(ctx.content.maps.species.get(q.species)?.name, lang, q.species) : '';
  const place = q.place ? placeName(q.place, lang) : '';
  return { name: tr(def?.name, lang, q.def), desc: tr(def?.desc, lang, '').replace(/\{(\w+)\}/g, (m, k: string) => (k === 'n' ? String(q.count) : k === 'item' ? item : k === 'species' ? species : k === 'place' ? place : m)) };
}

function placeName(p: QuestPlace, lang: 'ko' | 'en'): string {
  if (p.name) return p.name[lang];
  return lang === 'ko' ? (p.kind === 'village' ? '이웃 마을' : '상인 야영지') : (p.kind === 'village' ? 'a neighbouring village' : 'a trader camp');
}

// ───────────── offers ─────────────

function canGive(n: NpcState | undefined): n is NpcState {
  return !!n && n.role === 'villager' && !!n.village && !n.child && !n.leaving && n.hp > 0;
}

/** Another place of this kind, not too near nor too far from x (the nearest that fits, else one picked). */
function placeFor(ctx: SimContext, kind: 'trader_camp' | 'village', x: number, rng: Rng): QuestPlace | null {
  const W = ctx.world.width;
  const fits = ctx.world.gen.structures
    .filter((s) => s.kind === kind)
    .map((s) => ({ s, cx: ctx.world.wrap(Math.floor(s.x + s.w / 2)), d: 0 }))
    .map((e) => ({ ...e, d: Math.abs(wrapDx(x, e.cx, W)) }))
    .filter((e) => e.d >= VISIT_MIN && e.d <= VISIT_MAX)
    .sort((a, b) => a.d - b.d || a.cx - b.cx);
  if (!fits.length) return null;
  const e = fits[Math.min(fits.length - 1, Math.floor(rng.next() * Math.min(2, fits.length)))]!;
  const v = kind === 'village' ? villageAt(ctx, e.cx) : undefined;
  return { kind, x: e.cx, y: e.s.y + e.s.h, ...(v ? { name: { ...v.name } } : {}) };
}

function resolve(ctx: SimContext, def: QuestDef, n: NpcState, rng: Rng): QuestOffer | null {
  const [lo, hi] = def.count ?? [1, 1];
  const count = def.kind === 'visit' ? 1 : rng.int(lo, hi);
  const o: QuestOffer = {
    def: def.id, giver: n.id, count,
    coin: Math.round(def.reward.coin + (def.reward.perUnit ?? 0) * count),
    rep: def.reward.rep ?? 1,
    ...(def.reward.item ? { rewardItem: { item: def.reward.item, count: def.reward.itemCount ?? 1 } } : {}),
    ...(def.days ? { time: def.days * DAY } : {}),
  };
  if (def.kind === 'deliver') {
    const items = (def.items ?? []).filter((i) => ctx.content.maps.items.has(i));
    if (!items.length) return null;
    o.item = items[rng.int(0, items.length - 1)];
  } else if (def.kind === 'hunt') {
    const list = (def.species ?? []).flatMap((s) => (s === 'local' ? [raidSpecies(ctx, n.x, () => rng.next())?.id ?? ''] : [s])).filter((s) => s && ctx.content.maps.species.has(s));
    if (!list.length) return null;
    o.species = list[rng.int(0, list.length - 1)];
  } else {
    const p = def.place ? placeFor(ctx, def.place, n.x, rng) : null;
    if (!p) return null;
    o.place = p;
  }
  return o;
}

/**
 * Today's errand from villager n for this player, if any: none when they already took one from
 * them today or are still doing one for them.
 */
export function offerFor(ctx: SimContext, npcId: string, playerId: string): QuestOffer | null {
  const n = settlement(ctx).npcs[npcId];
  if (!canGive(n)) return null;
  const day = Math.floor(ctx.now / DAY);
  const qs = peek(ctx);
  if (qs?.taken[`${n.id}:${playerId}`] === day) return null;
  if (Object.values(qs?.active ?? {}).some((q) => q.player === playerId && q.giver === n.id)) return null;
  const rng = new Rng(`quest:${ctx.state.meta.seed}:${n.id}:${day}`);
  if (!rng.chance(OFFER_CHANCE)) return null;
  const rep = reputation(ctx, n.village!, playerId);
  const defs = [...ctx.content.maps.quests.values()]
    .filter((d) => (d.minDay ?? 0) <= day && (d.minRep ?? 0) <= rep)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  // Try in weighted order until one resolves (a visit needs another place, a hunt a beast).
  const pool = defs.map((d) => ({ d, w: d.weight ?? 1 })).filter((e) => e.w > 0);
  while (pool.length) {
    const total = pool.reduce((s, e) => s + e.w, 0);
    let roll = rng.next() * total, i = 0;
    for (; i < pool.length - 1; i++) { roll -= pool[i]!.w; if (roll < 0) break; }
    const pick = pool.splice(i, 1)[0]!;
    const o = resolve(ctx, pick.d, n, rng);
    if (o) return o;
  }
  return null;
}

function near(ctx: SimContext, p: PlayerState, n: NpcState): boolean {
  return Math.hypot(wrapDx(p.location.x, n.x, ctx.world.width), p.location.y - n.y) <= QUEST_RANGE;
}

// ───────────── taking, handing in, giving up ─────────────

export function acceptQuest(ctx: SimContext, p: PlayerState, npcId: string): string | { data: { questId: string } } {
  const n = settlement(ctx).npcs[npcId];
  if (!n || n.hp <= 0) return 'no_npc';
  if (!canGive(n)) return 'no_quest';
  if (!near(ctx, p, n)) return 'too_far';
  if (questsOf(ctx, p.id).length >= MAX_ACTIVE) return 'too_many_quests';
  const o = offerFor(ctx, npcId, p.id);
  if (!o) return 'no_quest';
  const qs = questsState(ctx);
  const id = `q${qs.nextId++}`;
  const q: QuestState = {
    ...o, id, player: p.id, giverName: { ...n.name }, village: n.village, world: hereLocation(ctx),
    taken: ctx.now, progress: 0, ...(o.time ? { due: ctx.now + o.time } : {}),
  };
  qs.active[id] = q;
  qs.taken[`${n.id}:${p.id}`] = Math.floor(ctx.now / DAY);
  ctx.events.emit('quest.accepted', { questId: id, playerId: p.id, def: q.def });
  const txt = questText(ctx, q, 'ko'), en = questText(ctx, q, 'en');
  notify(ctx, p.id, 'msg.questAccepted', { questKo: txt.name, questEn: en.name }, 'info');
  return { data: { questId: id } };
}

/** How far along a quest is (deliver: goods in the bag), and whether it can be handed in. */
export function questProgress(ctx: SimContext, q: QuestState): { have: number; need: number; ready: boolean } {
  if (q.item) {
    const p = ctx.state.players[q.player];
    const inv = p ? ctx.state.inventories[p.inventoryId] : undefined;
    const have = inv ? countItem(inv, q.item) : 0;
    return { have: Math.min(have, q.count), need: q.count, ready: have >= q.count };
  }
  return { have: Math.min(q.progress, q.count), need: q.count, ready: q.progress >= q.count };
}

function finish(ctx: SimContext, q: QuestState, outcome: QuestOutcome, coin = 0): void {
  const qs = questsState(ctx);
  delete qs.active[q.id];
  qs.log.unshift({ id: q.id, def: q.def, player: q.player, giverName: q.giverName, outcome, time: ctx.now, coin });
  if (qs.log.length > LOG_MAX) qs.log.length = LOG_MAX;
  ctx.events.emit('quest.finished', { questId: q.id, playerId: q.player, def: q.def, outcome });
}

export function turnInQuest(ctx: SimContext, p: PlayerState, questId: string): string | { data: { coin: number } } {
  const qs = questsState(ctx);
  const q = qs.active[questId];
  if (!q || q.player !== p.id) return 'no_quest';
  if (q.world !== hereLocation(ctx)) return 'too_far';
  const n = settlement(ctx).npcs[q.giver];
  if (!n || n.hp <= 0) return 'no_npc';
  if (!near(ctx, p, n)) return 'too_far';
  const prog = questProgress(ctx, q);
  if (!prog.ready) return 'quest_not_done';
  const inv = getInventory(ctx, p.inventoryId);
  if (q.rewardItem && capacityFor(ctx, inv, q.rewardItem.item) < q.rewardItem.count && !(q.item && q.count >= q.rewardItem.count)) return 'inventory_full';
  if (q.item && !removeItems(ctx, inv.id, [{ item: q.item, count: q.count }]).ok) return 'quest_not_done';
  // Paid from the village market's till: moved, never minted; a poor till pays what it has.
  const v = q.village ? villagesState(ctx).list[q.village] : undefined;
  const m = v?.stall ? ctx.state.markets[marketIdFor(v.stall)] : undefined;
  const coin = m ? Math.max(0, Math.min(q.coin, Math.floor(m.treasury * 100) / 100)) : 0;
  if (m && coin > 0) {
    m.treasury -= coin;
    p.wallet += coin;
  }
  if (q.rewardItem) addItems(ctx, inv.id, [makeStack(ctx, q.rewardItem.item, q.rewardItem.count)]);
  if (q.village) {
    const r = (qs.rep[q.village] ??= {});
    const before = standing(r[p.id] ?? 0);
    r[p.id] = (r[p.id] ?? 0) + q.rep;
    const after = standing(r[p.id]!);
    if (after > before && v) notify(ctx, p.id, REP_UP[after - 1]!, { villageKo: v.name.ko, villageEn: v.name.en }, 'good');
  }
  n.opinion[p.id] = Math.min(100, (n.opinion[p.id] ?? 0) + 8);
  finish(ctx, q, 'done', coin);
  const ko = questText(ctx, q, 'ko'), en = questText(ctx, q, 'en');
  notify(ctx, p.id, 'msg.questDone', { questKo: ko.name, questEn: en.name, coin: Math.round(coin) }, 'good');
  ctx.events.emit('history.recorded', { kind: 'quest', text: 'hist.questDone', data: { player: p.identity.name, questKo: ko.name, questEn: en.name, nameKo: n.name.ko, nameEn: n.name.en }, importance: q.rep >= 3 ? 0.6 : 0.2 });
  return { data: { coin } };
}

export function abandonQuest(ctx: SimContext, p: PlayerState, questId: string): string | null {
  const q = peek(ctx)?.active[questId];
  if (!q || q.player !== p.id) return 'no_quest';
  finish(ctx, q, 'abandoned');
  return null;
}

// ───────────── progress ─────────────

function ready(ctx: SimContext, q: QuestState): void {
  const ko = questText(ctx, q, 'ko'), en = questText(ctx, q, 'en');
  notify(ctx, q.player, 'msg.questReady', { questKo: ko.name, questEn: en.name, nameKo: q.giverName.ko, nameEn: q.giverName.en }, 'good');
}

/** Kills by players count toward their hunts. */
export function registerQuestListeners(ctx: SimContext): void {
  ctx.events.on('entity.died', (e) => {
    if (!ctx.authority || e.kind !== 'creature' || !e.killer || !e.species) return;
    const qs = peek(ctx);
    if (!qs) return;
    for (const q of Object.values(qs.active)) {
      if (q.player !== e.killer || q.species !== e.species || q.progress >= q.count) continue;
      q.progress++;
      if (q.progress >= q.count) ready(ctx, q);
    }
  }, { name: 'quests.kills' });
}

/** Slow tier: deadlines, givers gone, places reached. */
export function updateQuests(ctx: SimContext): void {
  if (!ctx.authority) return;
  const qs = peek(ctx);
  if (!qs) return;
  const here = hereLocation(ctx);
  const W = ctx.world.width;
  for (const q of Object.values(qs.active).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const ko = questText(ctx, q, 'ko').name, en = questText(ctx, q, 'en').name;
    if (q.due !== undefined && ctx.now > q.due) {
      finish(ctx, q, 'expired');
      notify(ctx, q.player, 'msg.questExpired', { questKo: ko, questEn: en }, 'warn');
      continue;
    }
    if (q.world !== here) continue;
    const n = settlement(ctx).npcs[q.giver];
    if (!n || n.hp <= 0 || n.leaving) {
      finish(ctx, q, 'failed');
      notify(ctx, q.player, 'msg.questGiverGone', { questKo: ko, questEn: en, nameKo: q.giverName.ko, nameEn: q.giverName.en }, 'bad');
      continue;
    }
    if (q.place && q.progress < 1) {
      const p = ctx.state.players[q.player];
      if (p && p.status.alive && Math.abs(wrapDx(p.location.x, q.place.x, W)) <= REACH) {
        q.progress = 1;
        ready(ctx, q);
      }
    }
  }
}

/** Where a quest points the player now: its place until reached, then its giver (on its world). */
export function questTarget(ctx: SimContext, q: QuestState): { x: number; y: number; kind: 'place' | 'giver' } | null {
  if (q.world !== hereLocation(ctx)) return null;
  if (q.place && q.progress < 1) return { x: q.place.x, y: q.place.y, kind: 'place' };
  if (!questProgress(ctx, q).ready) return null;
  const n = settlement(ctx).npcs[q.giver];
  return n ? { x: n.x, y: n.y, kind: 'giver' } : null;
}
