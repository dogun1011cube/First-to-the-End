/**
 * SYSTEM: settlers as people. Generation from data (cultures, traits), needs that decay and are
 * met by eating, sleeping and talking, memories that colour mood for a while, mood that decides
 * whether a settler stays, and death (with what they carried dropped where they fell).
 *
 *   mood = 50 + traits + Σ live memories + need penalties + home (homeless −8, comfort up to +8)
 *
 * Everything here is deterministic (ctx.rng streams) and stored as plain JSON in the settlement
 * state, so a saved village loads exactly as it was.
 */
import { Rng } from '../../core/rng';
import { rollLooks } from './looks';
import { ADULT_AGE, YEAR, YOUNG_UNTIL, ageGrey, ageOf, buildOf, hardiness, restMult, rollAge, rollBody, stageOf, yearsOf } from './body';
import { cache, fx, newId, notify, type SimContext } from '../context';
import type { CultureDef, ItemDef, TraitDef } from '../content/types';
import type { CreatureState, ItemStack } from '../state';
import { DAY } from '../state';
import { createInventory, getInventory } from '../actor/inventory';
import { spawnDrop } from '../world/drops';
import { wrapDx } from '../world/constants';
import { FRIEND_AT, JOBS, relationOf, settlement, type Memory, type NeedId, type NpcJob, type NpcState, type SettlementState, type SkillId } from './state';

/** Body size (same as players, so doors, beds and rooms fit both). */
export const NPC_W = 1.25;
export const NPC_H = 2.75;
export const NPC_HP = 60;
export const MAX_SETTLERS = 12;
/** Mood below which a settler starts thinking about leaving, and how long until they do. */
export const LEAVE_MOOD = 20;
export const LEAVE_AFTER = DAY;
/** Seconds for a need to fall from 100 to 0 (before trait multipliers). */
export const NEED_SPAN: Record<NeedId, number> = { hunger: DAY * 1.5, rest: DAY, social: DAY * 3 };

export interface ThoughtDef {
  mood: number;
  /** Lifetime in days. */
  days: number;
}

/** Memory kinds (i18n `thought.<id>`). */
export const THOUGHTS: Record<string, ThoughtDef> = {
  ate_meal: { mood: 3, days: 0.5 },
  fine_meal: { mood: 7, days: 0.5 },
  ate_raw: { mood: -4, days: 0.5 },
  slept_in_bed: { mood: 5, days: 1 },
  slept_outside: { mood: -8, days: 1 },
  new_home: { mood: 12, days: 2 },
  house_lost: { mood: -12, days: 1 },
  talked: { mood: 5, days: 1 },
  chatted: { mood: 3, days: 0.5 },
  chatted_friend: { mood: 5, days: 0.5 },
  learned_from: { mood: 3, days: 1 },
  taught: { mood: 4, days: 1 },
  argued: { mood: -5, days: 0.5 },
  brawled: { mood: -8, days: 1 },
  gift: { mood: 8, days: 1 },
  attacked: { mood: -10, days: 1 },
  saw_monster: { mood: -4, days: 0.5 },
  defended: { mood: 6, days: 1 },
  friend_died: { mood: -14, days: 2 },
  settler_died: { mood: -4, days: 1 },
  friend_left: { mood: -5, days: 1 },
  good_work: { mood: 2, days: 0.5 },
  hungry_no_food: { mood: -6, days: 0.5 },
  festival: { mood: 10, days: 2 },
  raid_repelled: { mood: 5, days: 1 },
  raid_lost: { mood: -6, days: 1 },
  fell_sick: { mood: -3, days: 1 },
  cured: { mood: 6, days: 1 },
  goal_done: { mood: 10, days: 2 },
  birthday: { mood: 6, days: 1 },
  fell_in_love: { mood: 12, days: 3 },
  broke_up: { mood: -10, days: 2 },
  new_baby: { mood: 14, days: 3 },
  village_baby: { mood: 3, days: 1 },
  grew_up: { mood: 10, days: 2 },
  partner_died: { mood: -22, days: 4 },
  parent_died: { mood: -16, days: 3 },
  child_died: { mood: -24, days: 4 },
  partner_left: { mood: -12, days: 2 },
};

/** A child's health, as a share of what they will have grown up. */
export const CHILD_HP = 0.6;
const MAX_MEMORIES = 14;

export function traitsOf(ctx: SimContext, n: NpcState): TraitDef[] {
  const out: TraitDef[] = [];
  for (const id of n.traits) {
    const t = ctx.content.maps.traits.get(id);
    if (t) out.push(t);
  }
  return out;
}

function traitProduct(ctx: SimContext, n: NpcState, key: 'work' | 'hunger' | 'rest' | 'social' | 'mealMood' | 'fear'): number {
  let v = 1;
  for (const t of traitsOf(ctx, n)) v *= t[key] ?? 1;
  return v;
}

export function isBrave(ctx: SimContext, n: NpcState): boolean {
  return !n.child && traitsOf(ctx, n).some((t) => t.brave);
}

/** Work speed: traits times skill (each skill level +5 %), +20 % while inspired, halved while sick. */
export function workSpeed(ctx: SimContext, n: NpcState, skill: SkillId): number {
  return traitProduct(ctx, n, 'work') * (1 + n.skills[skill] * 0.05) * (isInspired(ctx, n) ? INSPIRED_WORK : 1) * (isSick(ctx, n) ? 0.5 : 1);
}

/** Work pace while inspired (a goal reward). */
export const INSPIRED_WORK = 1.2;

export function isInspired(ctx: SimContext, n: NpcState): boolean {
  return (n.inspiredUntil ?? -Infinity) > ctx.now;
}

// ───────────── sickness ─────────────

export function isSick(ctx: SimContext, n: NpcState): boolean {
  return n.sickUntil !== undefined && n.sickUntil > ctx.now;
}

/** Medicine for a fever: anything that cures a cold or poison (herbal tea, a medkit). */
export function isMedicine(def: ItemDef | undefined): boolean {
  return !!def?.consumable?.effects?.some((e) => e.type === 'cure' && (e.ids ?? []).some((id) => id === 'cold' || id === 'poisoned'));
}

/** Fall ill (unless immune or already ill). */
export function fallSick(ctx: SimContext, n: NpcState, days = 1.5): boolean {
  if (n.role !== 'settler' || isSick(ctx, n) || (n.immuneUntil ?? 0) > ctx.now) return false;
  n.sickUntil = ctx.now + days * DAY;
  return true;
}

/** Get better (by medicine or by time): immune for a few days. */
export function recover(ctx: SimContext, n: NpcState, cured: boolean): void {
  if (n.sickUntil === undefined) return;
  delete n.sickUntil;
  n.immuneUntil = ctx.now + 4 * DAY;
  notify(ctx, undefined, cured ? 'msg.cured' : 'msg.recovered', { nameKo: n.name.ko, nameEn: n.name.en }, 'good');
}

export function practise(n: NpcState, skill: SkillId, amount: number): void {
  n.skills[skill] = Math.min(10, Math.round(((n.skills[skill] ?? 0) + amount) * 1000) / 1000);
}

// ───────────── generation ─────────────

function pick<T>(arr: readonly T[], r: number): T {
  return arr[Math.min(arr.length - 1, Math.floor(r * arr.length))]!;
}

function rollTraits(ctx: SimContext, stream: string): string[] {
  const rng = ctx.rng(stream);
  const all = [...ctx.content.maps.traits.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const want = rng.chance(0.35) ? 3 : 2;
  const out: string[] = [];
  for (let tries = 0; tries < 30 && out.length < want && all.length; tries++) {
    const t = pick(all, rng.next());
    if (out.includes(t.id)) continue;
    if (out.some((o) => t.opposes?.includes(o) || ctx.content.maps.traits.get(o)?.opposes?.includes(t.id))) continue;
    out.push(t.id);
  }
  return out;
}

export interface NpcSpawn {
  role: 'settler' | 'merchant' | 'visitor' | 'villager';
  culture?: string;
  x: number;
  y: number;
  job?: NpcJob;
}

/** Create a person (settler or merchant) at a standing spot. */
export function createNpc(ctx: SimContext, opts: NpcSpawn): NpcState {
  const s = settlement(ctx);
  const id = newId(ctx, 'n');
  const cultures = [...ctx.content.maps.cultures.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const rng = ctx.rng(`npc:${id}`);
  const culture: CultureDef | undefined = (opts.culture ? ctx.content.maps.cultures.get(opts.culture) : undefined) ?? (cultures.length ? pick(cultures, rng.next()) : undefined);
  const a = culture ? pick(culture.first, rng.next()) : { ko: '이', en: 'I' };
  const b = culture ? pick(culture.second, rng.next()) : { ko: '름', en: 'rum' };
  const traits = rollTraits(ctx, `npctraits:${id}`);
  const skills: Record<SkillId, number> = { farming: rng.int(0, 3), hauling: rng.int(0, 3), building: 0, combat: rng.int(0, 3) };
  const tdefs = traits.map((t) => ctx.content.maps.traits.get(t)).filter((t): t is TraitDef => !!t);
  for (const t of tdefs) for (const [k, v] of Object.entries(t.skills ?? {})) if (k in skills) skills[k as SkillId] = Math.min(10, skills[k as SkillId] + v);
  const hpMult = tdefs.reduce((m, t) => m * (t.health ?? 1), 1);
  const maxHp = Math.round(NPC_HP * hpMult);
  const inv = createInventory(ctx, { slots: opts.role === 'merchant' ? 4 : 8, maxWeight: 60, owner: id });
  const n: NpcState = {
    id, role: opts.role,
    name: { ko: a.ko + b.ko, en: a.en + b.en },
    culture: culture?.id ?? 'frontier',
    appearance: {
      body: rng.int(0, 1),
      skin: culture ? pick(culture.skins, rng.next()) : '#d9a77c',
      hair: culture ? pick(culture.hairs, rng.next()) : '#3a2a1c',
      outfit: culture ? pick(culture.outfits, rng.next()) : '#4a6a8a',
      hairStyle: rng.int(0, 2),
    },
    traits, x: ctx.world.wrap(opts.x), y: opts.y, vx: 0, vy: 0, facing: rng.chance(0.5) ? 1 : -1,
    hp: maxHp, maxHp,
    needs: { hunger: rng.range(70, 95), rest: rng.range(70, 95), social: rng.range(55, 85) },
    mood: 55, memories: [], opinion: {},
    job: opts.job ?? 'idle',
    skills, inventoryId: inv.id,
    task: { kind: 'wander', x: opts.x, y: opts.y, since: ctx.now },
    arrivedAt: ctx.now, talkedAt: {},
    stats: { harvested: 0, hauled: 0, kills: 0, meals: 0 },
  };
  // Drawn last so that names, looks and the other skills stay what they were before building existed.
  n.skills.building = Math.min(10, n.skills.building + rng.int(0, 2));
  // The later looks (all hair styles, beard, hat, trim, grey) from a stream of their own.
  Object.assign(n.appearance, rollLooks(ctx.rng(`npclook:${id}`), culture));
  // Build, height and age, from the world seed and their id: no ctx.rng draw, so every draw after
  // this one (in this tick) stays what it was before builds and ages existed.
  const brng = new Rng(`npcbody:${ctx.state.meta.seed}:${id}`);
  Object.assign(n.appearance, rollBody(brng));
  if (!n.appearance.height) delete n.appearance.height;
  const age = rollAge(brng);
  n.born = ctx.now - age * YEAR;
  n.years = Math.floor(age);
  // Grey from age instead of chance, and the experience of years in whatever they are best at.
  n.appearance.grey = Math.max(ageGrey(age), stageOf(age) === 'young' ? 0 : n.appearance.grey ?? 0);
  const build = buildOf(n.appearance);
  if (build === 'broad') n.skills.hauling = Math.min(10, n.skills.hauling + 1);
  const seasoned = Math.max(0, Math.min(2, Math.floor((age - YOUNG_UNTIL) / 15)));
  if (seasoned) {
    const top = (['farming', 'hauling', 'building', 'combat'] as const).reduce<SkillId>((a, b) => (n.skills[b] > n.skills[a] ? b : a), 'farming');
    n.skills[top] = Math.min(10, n.skills[top] + seasoned);
  }
  n.maxHp = Math.round(n.maxHp * hardiness(build));
  n.hp = n.maxHp;
  if (opts.role === 'settler' && !opts.job) n.job = bestJob(n);
  s.npcs[id] = n;
  return n;
}

/** The job a new settler starts with: whatever they are best at (idle if nothing stands out). */
export function bestJob(n: NpcState): NpcJob {
  const ranked: Array<[NpcJob, number]> = [['farmer', n.skills.farming], ['hauler', n.skills.hauling], ['guard', n.skills.combat]];
  ranked.sort((a, b) => b[1] - a[1]);
  return ranked[0]![1] >= 2 ? ranked[0]![0] : 'hauler';
}

export function isJob(v: string): v is NpcJob {
  return (JOBS as readonly string[]).includes(v);
}

// ───────────── memories and mood ─────────────

/** Remember something. The same memory (kind + subject) refreshes instead of stacking. */
export function remember(ctx: SimContext, n: NpcState, id: string, about?: string, scale = 1): void {
  const def = THOUGHTS[id];
  if (!def) return;
  const mood = Math.round(def.mood * scale * 10) / 10;
  const until = ctx.now + def.days * DAY;
  const same = n.memories.find((m) => m.id === id && m.about === about);
  if (same) {
    same.t = ctx.now;
    same.until = until;
    same.mood = mood;
    return;
  }
  const m: Memory = { id, t: ctx.now, until, mood, ...(about ? { about } : {}) };
  n.memories.push(m);
  if (n.memories.length > MAX_MEMORIES) {
    // Forget the weakest feeling first.
    let weakest = 0;
    for (let i = 1; i < n.memories.length; i++) if (Math.abs(n.memories[i]!.mood) < Math.abs(n.memories[weakest]!.mood)) weakest = i;
    n.memories.splice(weakest, 1);
  }
}

export interface MoodPart {
  key: string;
  value: number;
  params?: Record<string, string | number>;
}

/** Mood broken into its parts (what the settler panel lists). */
/** Memories that name the other person while they are still here (`thought.<id>.anon` once gone). */
const NAMED_THOUGHTS = new Set(['learned_from', 'taught', 'fell_in_love', 'broke_up']);

export function moodParts(ctx: SimContext, n: NpcState): MoodPart[] {
  const parts: MoodPart[] = [];
  for (const t of traitsOf(ctx, n)) if (t.mood) parts.push({ key: 'mood.trait', value: t.mood, params: { trait: t.id } });
  for (const m of n.memories) {
    if (m.until <= ctx.now) continue;
    const named = NAMED_THOUGHTS.has(m.id);
    const who = named && m.about ? settlement(ctx).npcs[m.about] : undefined;
    const params: Record<string, string> | undefined = m.id === 'goal_done' && m.about ? { goal: m.about } : who ? { nameKo: who.name.ko, nameEn: who.name.en } : undefined;
    // Someone who has since left is no longer named.
    const anon = named && !who;
    parts.push({ key: `thought.${m.id}${anon ? '.anon' : ''}`, value: m.mood, ...(params ? { params } : {}) });
  }
  if (isSick(ctx, n)) parts.push({ key: 'mood.sick', value: -8 });
  const h = n.needs.hunger, r = n.needs.rest, so = n.needs.social;
  if (h < 10) parts.push({ key: 'mood.starving', value: -18 });
  else if (h < 30) parts.push({ key: 'mood.hungry', value: -8 });
  if (r < 25) parts.push({ key: 'mood.tired', value: -6 });
  if (so < 25) parts.push({ key: 'mood.lonely', value: -5 });
  if (n.role === 'settler') {
    // Friends and rivals living in the same village.
    let friends = 0, rivals = 0;
    for (const o of Object.values(settlement(ctx).npcs)) {
      if (o.id === n.id || o.role !== 'settler' || o.leaving) continue;
      const rel = relationOf(n, o.id);
      if (rel === 'friend') friends++;
      else if (rel === 'rival') rivals++;
    }
    if (friends) parts.push({ key: 'mood.friends', value: Math.min(6, friends * 3), params: { n: friends } });
    if (rivals) parts.push({ key: 'mood.rivals', value: -Math.min(8, rivals * 4), params: { n: rivals } });
    const house = n.home ? settlement(ctx).houses[n.home] : undefined;
    if (!house?.ok) parts.push({ key: 'mood.homeless', value: -8 });
    else parts.push({ key: 'mood.comfort', value: Math.min(8, Math.round(house.comfort * 0.6 * 10) / 10) });
  }
  return parts;
}

export function computeMood(ctx: SimContext, n: NpcState): number {
  let m = 50;
  for (const p of moodParts(ctx, n)) m += p.value;
  return Math.max(0, Math.min(100, Math.round(m * 10) / 10));
}

export function moodLabel(mood: number): 'happy' | 'content' | 'okay' | 'unhappy' | 'miserable' {
  return mood >= 75 ? 'happy' : mood >= 55 ? 'content' : mood >= 40 ? 'okay' : mood >= LEAVE_MOOD ? 'unhappy' : 'miserable';
}

/** A settler's birthday: a good day, and the village hears of it. */
function birthday(ctx: SimContext, n: NpcState): void {
  const y = yearsOf(ctx, n);
  if (n.years === undefined) { n.years = y; return; }
  if (y <= n.years) return;
  n.years = y;
  remember(ctx, n, 'birthday');
  // A child's years go by quickly: the village only hears when they come of age.
  if (n.child) {
    if (y >= ADULT_AGE) comeOfAge(ctx, n);
    return;
  }
  notify(ctx, undefined, 'msg.birthday', { nameKo: n.name.ko, nameEn: n.name.en, age: y }, 'good');
}

/** A child born here is grown: full health, a job of their own, and a party of a memory. */
export function comeOfAge(ctx: SimContext, n: NpcState): void {
  delete n.child;
  n.maxHp = Math.round(n.maxHp / CHILD_HP);
  n.hp = Math.min(n.maxHp, Math.round(n.hp / CHILD_HP));
  n.job = bestJob(n);
  remember(ctx, n, 'grew_up');
  notify(ctx, undefined, 'msg.grewUp', { nameKo: n.name.ko, nameEn: n.name.en, age: yearsOf(ctx, n) }, 'good');
  ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.grewUp', data: { nameKo: n.name.ko, nameEn: n.name.en }, importance: 0.5 });
}

/** Medium tier (1 s): needs decay, memories expire, mood is recomputed, unhappy settlers decide to leave. */
export function updateNeeds(ctx: SimContext, dt: number): void {
  const s = settlement(ctx);
  for (const n of Object.values(s.npcs)) {
    const sleeping = n.task.kind === 'sleep';
    n.needs.hunger = Math.max(0, n.needs.hunger - (100 / NEED_SPAN.hunger) * traitProduct(ctx, n, 'hunger') * dt * (sleeping ? 0.5 : 1));
    const sick = isSick(ctx, n);
    const inBed = sleeping && !!n.home && !!settlement(ctx).houses[n.home]?.ok && n.task.target === n.home;
    if (sleeping) n.needs.rest = Math.min(100, n.needs.rest + (inBed ? 0.3 : 0.15) * dt);
    else n.needs.rest = Math.max(0, n.needs.rest - (100 / NEED_SPAN.rest) * traitProduct(ctx, n, 'rest') * restMult(ctx, n) * (sick ? 1.5 : 1) * dt);
    // A fever runs its course, twice as fast in a proper bed.
    if (n.sickUntil !== undefined) {
      if (inBed) n.sickUntil -= dt;
      if (n.sickUntil <= ctx.now) recover(ctx, n, false);
    }
    n.needs.social = Math.max(0, n.needs.social - (100 / NEED_SPAN.social) * traitProduct(ctx, n, 'social') * dt);
    if (n.memories.some((m) => m.until <= ctx.now)) n.memories = n.memories.filter((m) => m.until > ctx.now);
    // Slow healing while not starving.
    if (n.hp < n.maxHp && !sick && n.needs.hunger > 20 && (n.hurtAt === undefined || ctx.now - n.hurtAt > 10)) n.hp = Math.min(n.maxHp, n.hp + (sleeping ? 1 : 0.25) * dt);
    n.mood = computeMood(ctx, n);
    if (n.role !== 'settler' || n.leaving) continue;
    birthday(ctx, n);
    if (n.mood < LEAVE_MOOD && !n.child) {
      n.unhappySince ??= ctx.now;
      if (ctx.now - n.unhappySince >= LEAVE_AFTER) startLeaving(ctx, n, 'unhappy');
    } else delete n.unhappySince;
  }
}

// ───────────── leaving and death ─────────────

/** Drop everything a person carries at their feet (no item ever vanishes). */
export function spillInventory(ctx: SimContext, n: NpcState): void {
  const inv = ctx.state.inventories[n.inventoryId];
  if (!inv) return;
  for (let i = 0; i < inv.slots.length; i++) {
    const st = inv.slots[i];
    if (!st) continue;
    spawnDrop(ctx, st as ItemStack, n.x, n.y - 1);
    inv.slots[i] = null;
  }
  ctx.events.emit('inventory.changed', { inventoryId: inv.id });
}

function releaseHome(ctx: SimContext, n: NpcState): void {
  if (!n.home) return;
  const h = settlement(ctx).houses[n.home];
  if (h?.owner === n.id) delete h.owner;
  delete n.home;
}

/** A settler packs up: leaves what they carry by their house and walks off the map edge. */
export function startLeaving(ctx: SimContext, n: NpcState, why: 'unhappy' | 'merchant' | 'visitor'): void {
  if (n.leaving) return;
  n.leaving = true;
  if (why === 'unhappy') {
    spillInventory(ctx, n);
    releaseHome(ctx, n);
    notify(ctx, undefined, 'msg.settlerLeft', { nameKo: n.name.ko, nameEn: n.name.en }, 'bad');
    ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.settlerLeft', data: { nameKo: n.name.ko, nameEn: n.name.en }, importance: 0.6 });
    // Only friends miss them, and a partner most of all.
    for (const o of Object.values(settlement(ctx).npcs)) {
      if (o.id === n.id || o.role !== 'settler' || o.leaving) continue;
      if (o.partner === n.id) remember(ctx, o, 'partner_left', n.id);
      else if (relationOf(o, n.id) === 'friend') remember(ctx, o, 'friend_left', n.id);
    }
  }
  const dir = n.facing;
  n.task = { kind: 'leave', x: ctx.world.wrap(n.x + dir * 90), y: n.y, since: ctx.now };
}

/** Remove a person from the world (left the map or died). Their inventory record goes with them. */
export function removeNpc(ctx: SimContext, n: NpcState): void {
  const s = settlement(ctx);
  releaseHome(ctx, n);
  const partner = n.partner ? s.npcs[n.partner] : undefined;
  if (partner?.partner === n.id) delete partner.partner;
  delete s.npcs[n.id];
  const inv = ctx.state.inventories[n.inventoryId];
  if (inv && inv.slots.every((x) => !x)) delete ctx.state.inventories[n.inventoryId];
  else if (inv) {
    spillInventory(ctx, n);
    delete ctx.state.inventories[n.inventoryId];
  }
}

export function damageNpc(ctx: SimContext, n: NpcState, amount: number, attacker?: string, kind = 'physical'): void {
  if (amount <= 0 || n.hp <= 0) return;
  n.hp -= amount;
  n.hurtAt = ctx.now;
  fx(ctx, 'hit', n.x, n.y - NPC_H / 2, Math.round(amount), kind);
  if (n.task.kind === 'sleep') n.task = { kind: 'wander', x: n.x, y: n.y, since: ctx.now };
  remember(ctx, n, 'attacked');
  if (n.hp <= 0) {
    killNpc(ctx, n, attacker);
    return;
  }
  // Tell the players (once a minute per person) so someone can come and help.
  const told = cache(ctx, 'npc.attackedNotice', () => new Map<string, number>());
  if (n.role === 'settler' && ctx.now - (told.get(n.id) ?? -1e9) > 60) {
    told.set(n.id, ctx.now);
    notify(ctx, undefined, 'msg.settlerAttacked', { nameKo: n.name.ko, nameEn: n.name.en }, 'warn');
  }
}

/** Someone dies: killed, or (`cause` 'old_age') peacefully in their old age. */
export function killNpc(ctx: SimContext, n: NpcState, killer?: string, cause: 'killed' | 'old_age' = 'killed'): void {
  const s = settlement(ctx);
  spillInventory(ctx, n);
  if (cause === 'killed') fx(ctx, 'death', n.x, n.y - NPC_H / 2, 0, 'npc');
  ctx.events.emit('entity.died', { entityId: n.id, kind: 'npc', killer, x: n.x, y: n.y });
  if (n.role === 'settler') {
    const data = { nameKo: n.name.ko, nameEn: n.name.en, age: Math.floor(ageOf(ctx, n)) };
    const old = cause === 'old_age';
    notify(ctx, undefined, old ? 'msg.diedOld' : 'msg.settlerDied', data, 'bad');
    ctx.events.emit('history.recorded', { kind: 'settler', text: old ? 'hist.diedOld' : 'hist.settlerDied', data, importance: 0.8 });
    // Grief follows fondness: family hardest, a friend hard (harder the closer they were), others
    // a little, a rival not at all.
    for (const o of Object.values(s.npcs)) {
      if (o.id === n.id || o.role !== 'settler') continue;
      const op = o.opinion[n.id] ?? 0;
      if (o.partner === n.id) remember(ctx, o, 'partner_died', n.id);
      else if (n.parents?.includes(o.id)) remember(ctx, o, 'child_died', n.id);
      else if (o.parents?.includes(n.id)) remember(ctx, o, 'parent_died', n.id);
      else if (op >= FRIEND_AT) remember(ctx, o, 'friend_died', n.id, Math.min(1.5, op / 60));
      else if (relationOf(o, n.id) !== 'rival') remember(ctx, o, 'settler_died', n.id);
    }
  }
  if (n.marketId) closeNpcMarketHook?.(ctx, n);
  removeNpc(ctx, n);
}

/** Set by the merchant module (avoids an import cycle). */
let closeNpcMarketHook: ((ctx: SimContext, n: NpcState) => void) | undefined;
export function onNpcMarketClosed(fn: (ctx: SimContext, n: NpcState) => void): void {
  closeNpcMarketHook = fn;
}

// ───────────── food ─────────────

/** Hunger restored by an item (0 if it is not food). */
export function foodValue(def: ItemDef | undefined): number {
  let v = 0;
  for (const e of def?.consumable?.effects ?? []) if (e.type === 'vital' && e.vital === 'hunger' && e.amount > 0) v += e.amount;
  return v;
}

/** Eat one item from the NPC's own inventory slot. */
export function eatFromSlot(ctx: SimContext, n: NpcState, slot: number): boolean {
  const inv = getInventory(ctx, n.inventoryId);
  const st = inv.slots[slot];
  if (!st) return false;
  const def = ctx.content.maps.items.get(st.item);
  const food = foodValue(def);
  if (food <= 0) return false;
  st.count -= 1;
  if (st.count <= 0) inv.slots[slot] = null;
  ctx.events.emit('inventory.changed', { inventoryId: inv.id });
  feed(ctx, n, st.item, food);
  return true;
}

export function feed(ctx: SimContext, n: NpcState, item: string, food: number): void {
  n.needs.hunger = Math.min(100, n.needs.hunger + food * 1.2);
  n.stats.meals++;
  const meal = traitProduct(ctx, n, 'mealMood');
  if (item.startsWith('raw_')) remember(ctx, n, 'ate_raw');
  else if (food >= 30) remember(ctx, n, 'fine_meal', undefined, meal);
  else remember(ctx, n, 'ate_meal', undefined, meal);
  n.memories = n.memories.filter((m) => m.id !== 'hungry_no_food');
}

// ───────────── creatures and settlers ─────────────

/** Hostile creatures hunt settlers too (registered with ctx.transient.targets). */
export function npcTargetProvider(ctx: SimContext) {
  return {
    nearest(c: CreatureState, range: number) {
      const s = ctx.state.ext.settlement as SettlementState | undefined;
      if (!s) return null;
      let best: { id: string; x: number; y: number; d: number } | null = null;
      for (const n of Object.values(s.npcs)) {
        if (n.hp <= 0 || n.leaving) continue;
        const dx = wrapDx(c.x, n.x, ctx.world.width), dy = n.y - c.y;
        const d = Math.hypot(dx, dy);
        if (d <= range && (!best || d < best.d)) best = { id: n.id, x: n.x, y: n.y, d };
      }
      return best;
    },
    position(id: string) {
      const n = (ctx.state.ext.settlement as SettlementState | undefined)?.npcs[id];
      return n && n.hp > 0 ? { x: n.x, y: n.y } : null;
    },
    hit(id: string, c: CreatureState, amount: number, type: string) {
      const n = (ctx.state.ext.settlement as SettlementState | undefined)?.npcs[id];
      if (!n) return;
      const dir = Math.sign(wrapDx(c.x, n.x, ctx.world.width)) || 1;
      n.vx = dir * 7;
      n.vy = Math.min(n.vy, -5);
      damageNpc(ctx, n, amount, c.id, type);
    },
  };
}

/** Settlers alive and staying (not merchants, not leaving). */
export function settlers(ctx: SimContext): NpcState[] {
  return Object.values(settlement(ctx).npcs).filter((n) => n.role === 'settler' && !n.leaving);
}
