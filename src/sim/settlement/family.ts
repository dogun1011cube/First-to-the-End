/**
 * SYSTEM: families (slow tier, every 10 s, authority only).
 *
 * - Couples: after a good chat, two unattached grown settlers (COUPLE_MIN_AGE and over, not kin)
 *   who each think the world of the other (opinion COUPLE_AT both ways) may become a couple
 *   (COUPLE_CHANCE a chat). After an argument that leaves either of them cold (opinion 0 or less),
 *   they part.
 * - Births: a couple both of an age for it (COUPLE_MIN_AGE..PARENT_MAX_AGE), both in a fair mood
 *   (BIRTH_MOOD) and with a valid house standing empty may have a baby: about once in BIRTH_DAYS
 *   days, never twice within BIRTH_GAP, and only while the village has room (MAX_SETTLERS). The
 *   baby is a settler with `parents` and `child`, takes the empty house nearest the parents' home,
 *   and has their skin and hair. Children do no work and take no part in fights (see
 *   state.workPriority, ai); their childhood passes in one world year (body.CHILDHOOD) and they come
 *   of age at 16 (npcs.comeOfAge).
 * - Old age: from OLD_AGE a settler may die peacefully, the chance rising each year (OLD_AGE_RATE a
 *   day per year past it). Family grieve hardest (npcs.killNpc).
 */
import type { Rng } from '../../core/rng';
import { notify, type SimContext } from '../context';
import { DAY } from '../state';
import { wrapDx } from '../world/constants';
import { ageOf } from './body';
import { CHILD_HP, createNpc, killNpc, MAX_SETTLERS, remember, settlers } from './npcs';
import { settlement, type NpcState } from './state';
import { moveIn, vacantHouses } from './village';

export const COUPLE_AT = 70;
export const COUPLE_CHANCE = 0.25;
export const COUPLE_MIN_AGE = 18;
export const PARENT_MAX_AGE = 50;
export const BIRTH_DAYS = 3;
export const BIRTH_GAP = DAY * 2;
export const BIRTH_MOOD = 50;
export const OLD_AGE = 75;
export const OLD_AGE_RATE = 0.03;
/** The slow tier's step (s). */
const STEP = 10;

const names = (a: NpcState, b: NpcState) => ({ nameKo: a.name.ko, nameEn: a.name.en, otherKo: b.name.ko, otherEn: b.name.en });

/** Parent and child, or brothers and sisters. */
export function kin(a: NpcState, b: NpcState): boolean {
  if (a.parents?.includes(b.id) || b.parents?.includes(a.id)) return true;
  return !!a.parents && !!b.parents && a.parents.some((p) => b.parents!.includes(p));
}

/** The children of a settler still in the village (born here, oldest first). */
export function childrenOf(ctx: SimContext, n: NpcState): NpcState[] {
  return Object.values(settlement(ctx).npcs).filter((o) => o.parents?.includes(n.id)).sort((a, b) => (a.born ?? 0) - (b.born ?? 0) || (a.id < b.id ? -1 : 1));
}

/** After a good chat: two unattached grown settlers who think the world of each other may become a couple. */
export function maybeCouple(ctx: SimContext, a: NpcState, b: NpcState): boolean {
  if (a.role !== 'settler' || b.role !== 'settler' || a.partner || b.partner || a.child || b.child || a.leaving || b.leaving) return false;
  if (ageOf(ctx, a) < COUPLE_MIN_AGE || ageOf(ctx, b) < COUPLE_MIN_AGE || kin(a, b)) return false;
  if ((a.opinion[b.id] ?? 0) < COUPLE_AT || (b.opinion[a.id] ?? 0) < COUPLE_AT) return false;
  if (!ctx.rng('family.couple').chance(COUPLE_CHANCE)) return false;
  a.partner = b.id;
  b.partner = a.id;
  remember(ctx, a, 'fell_in_love', b.id);
  remember(ctx, b, 'fell_in_love', a.id);
  notify(ctx, undefined, 'msg.couple', names(a, b), 'good');
  ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.couple', data: names(a, b), importance: 0.6 });
  return true;
}

/** After an argument: a couple where either has gone cold on the other part ways. */
export function maybeBreakUp(ctx: SimContext, a: NpcState, b: NpcState): boolean {
  if (a.partner !== b.id || b.partner !== a.id) return false;
  if ((a.opinion[b.id] ?? 0) > 0 && (b.opinion[a.id] ?? 0) > 0) return false;
  delete a.partner;
  delete b.partner;
  remember(ctx, a, 'broke_up', b.id);
  remember(ctx, b, 'broke_up', a.id);
  notify(ctx, undefined, 'msg.breakUp', names(a, b), 'warn');
  return true;
}

/** Couples in the village, each once (lower id first), in a stable order. */
export function couples(ctx: SimContext): Array<[NpcState, NpcState]> {
  const s = settlement(ctx);
  const out: Array<[NpcState, NpcState]> = [];
  for (const a of Object.values(s.npcs)) {
    const b = a.partner ? s.npcs[a.partner] : undefined;
    if (!b || b.partner !== a.id || a.id > b.id) continue;
    out.push([a, b]);
  }
  return out.sort((x, y) => (x[0].id < y[0].id ? -1 : 1));
}

function ofParentAge(ctx: SimContext, n: NpcState): boolean {
  const age = ageOf(ctx, n);
  return !n.child && !n.leaving && n.hp > 0 && age >= COUPLE_MIN_AGE && age <= PARENT_MAX_AGE;
}

/** Why a couple cannot have a baby just now (null: they can). */
export function babyBlock(ctx: SimContext, a: NpcState, b: NpcState): 'age' | 'recent' | 'mood' | 'no_house' | 'full' | null {
  if (!ofParentAge(ctx, a) || !ofParentAge(ctx, b)) return 'age';
  if (Math.max(a.babyAt ?? -1e12, b.babyAt ?? -1e12) > ctx.now - BIRTH_GAP) return 'recent';
  if (a.mood < BIRTH_MOOD || b.mood < BIRTH_MOOD) return 'mood';
  if (settlers(ctx).length >= MAX_SETTLERS) return 'full';
  if (!vacantHouses(ctx).length) return 'no_house';
  return null;
}

/** A baby is born to a and b, in the empty house nearest their home. */
export function haveBaby(ctx: SimContext, a: NpcState, b: NpcState): NpcState | null {
  const houses = vacantHouses(ctx);
  if (!houses.length) return null;
  const home = a.home ? ctx.state.objects[a.home] : undefined;
  const refX = home ? home.x : a.x;
  const W = ctx.world.width;
  const h = houses.map((h) => ({ h, o: ctx.state.objects[h.bed] })).filter((x) => x.o)
    .sort((p, q) => Math.abs(wrapDx(refX, p.o!.x, W)) - Math.abs(wrapDx(refX, q.o!.x, W)) || (p.h.bed < q.h.bed ? -1 : 1))[0];
  if (!h) return null;
  const r = ctx.rng('family.baby');
  const baby = createNpc(ctx, { role: 'settler', culture: (r.chance(0.5) ? a : b).culture, x: a.x, y: a.y, job: 'idle' });
  baby.born = ctx.now;
  baby.years = 0;
  baby.parents = [a.id, b.id];
  baby.child = true;
  baby.job = 'idle';
  delete baby.work;
  baby.skills = { farming: 0, hauling: 0, building: 0, combat: 0 };
  baby.appearance.skin = (r.chance(0.5) ? a : b).appearance.skin;
  baby.appearance.hair = (r.chance(0.5) ? a : b).appearance.hair;
  baby.appearance.grey = 0;
  delete baby.appearance.beard;
  delete baby.appearance.hat;
  baby.maxHp = Math.max(1, Math.round(baby.maxHp * CHILD_HP));
  baby.hp = baby.maxHp;
  baby.needs = { hunger: 90, rest: 90, social: 80 };
  for (const p of [a, b]) {
    baby.opinion[p.id] = 60;
    p.opinion[baby.id] = 70;
  }
  moveIn(ctx, baby, h.h);
  a.babyAt = b.babyAt = ctx.now;
  remember(ctx, a, 'new_baby', baby.id);
  remember(ctx, b, 'new_baby', baby.id);
  for (const o of settlers(ctx)) if (o !== a && o !== b && o !== baby) remember(ctx, o, 'village_baby', baby.id);
  const data = { nameKo: baby.name.ko, nameEn: baby.name.en, parentKo: a.name.ko, parentEn: a.name.en, otherKo: b.name.ko, otherEn: b.name.en };
  notify(ctx, undefined, 'msg.babyBorn', data, 'good');
  ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.baby', data, importance: 0.7 });
  return baby;
}

export function updateFamilies(ctx: SimContext): void {
  if (!ctx.authority || !ctx.state.ext.settlement) return;
  // Drawn only when someone needs it: every ctx.rng call moves the tick's counter, and so the
  // draws of every system after this one.
  let rng: Rng | undefined;
  const roll = (p: number) => (rng ??= ctx.rng('family')).chance(p);
  for (const [a, b] of couples(ctx)) {
    if (babyBlock(ctx, a, b)) continue;
    if (roll(STEP / (BIRTH_DAYS * DAY))) haveBaby(ctx, a, b);
  }
  for (const n of settlers(ctx)) {
    const age = ageOf(ctx, n);
    if (age < OLD_AGE || n.hp <= 0) continue;
    if (roll(((age - OLD_AGE + 1) * OLD_AGE_RATE * STEP) / DAY)) killNpc(ctx, n, undefined, 'old_age');
  }
}
