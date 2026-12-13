/**
 * SYSTEM: how settlers get on with each other.
 *
 * Every settler keeps an opinion (−100..100) of every other settler. Chats move it: most go well
 * (both warm to each other, more so toward someone charming), some turn into arguments — likelier
 * between abrasive or gloomy people and between those who already dislike each other, rarer
 * between friends and kind souls. At FRIEND_AT they count as friends (good for mood, first choice
 * to chat with, a death that hurts); at RIVAL_AT as rivals (bad for mood, avoided). Two rivals in a
 * foul mood near each other can come to blows: a short, non-lethal fist fight a player can break up
 * by talking to either of them.
 *
 * A good chat also passes on know-how: when one of the two is TEACH_GAP or more levels ahead in
 * a trade, the other (a settler) learns a little of it — more from a friend — and never comes
 * closer than a level to the teacher this way: real mastery still takes work.
 *
 * All rolls come from named ctx.rng streams, so a village's friendships are as deterministic as
 * the rest of the simulation.
 */
import { fx, notify, type SimContext } from '../context';
import { DAY } from '../state';
import { wrapDx } from '../world/constants';
import { BRAWL_AT, FRIEND_AT, RIVAL_AT, settlement, type NpcState, type SkillId } from './state';
import { fallSick, isSick, NPC_H, practise, remember, settlers, traitsOf } from './npcs';
import { learnMult, teachMult } from './body';
import { maybeBreakUp, maybeCouple } from './family';

/** Chance a chat turns sour before traits, mood and history. */
const BASE_ARGUE = 0.12;
const BRAWL_SECONDS = 10;
/** A fist fight stops before anyone drops below this share of their health. */
const BRAWL_FLOOR = 0.35;
/** Chance a chat with someone feverish passes it on. */
export const CONTAGION = 0.25;
/** How many levels ahead in a trade someone must be to teach it in a chat. */
export const TEACH_GAP = 2;
/** Skill a lesson passes on per level of the gap (a friend's lesson counts FRIEND_TEACH times). */
export const TEACH_RATE = 0.06;
export const FRIEND_TEACH = 1.5;
const SKILLS: readonly SkillId[] = ['farming', 'hauling', 'building', 'combat'];

function traitMul(ctx: SimContext, n: NpcState, key: 'argue' | 'charm'): number {
  let v = 1;
  for (const t of traitsOf(ctx, n)) v *= t[key] ?? 1;
  return v;
}

const names = (a: NpcState, b: NpcState) => ({ nameKo: a.name.ko, nameEn: a.name.en, otherKo: b.name.ko, otherEn: b.name.en });

function shift(n: NpcState, otherId: string, by: number): void {
  n.opinion[otherId] = Math.max(-100, Math.min(100, Math.round(((n.opinion[otherId] ?? 0) + by) * 10) / 10));
}

const mutual = (a: NpcState, b: NpcState, test: (v: number) => boolean) => test(a.opinion[b.id] ?? 0) && test(b.opinion[a.id] ?? 0);

/** Announce friendships and rivalries (between settlers) the moment both sides feel it. */
function milestones(ctx: SimContext, a: NpcState, b: NpcState, wereFriends: boolean, wereRivals: boolean): void {
  if (a.role !== 'settler' || b.role !== 'settler') return;
  const friends = mutual(a, b, (v) => v >= FRIEND_AT);
  const rivals = mutual(a, b, (v) => v <= RIVAL_AT);
  if (friends && !wereFriends) {
    notify(ctx, undefined, 'msg.becameFriends', names(a, b), 'good');
    ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.friends', data: names(a, b), importance: 0.4 });
  }
  if (rivals && !wereRivals) {
    notify(ctx, undefined, 'msg.becameRivals', names(a, b), 'warn');
    ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.rivals', data: names(a, b), importance: 0.4 });
  }
}

/** Chance that a chat between a and b turns into an argument. */
export function argueChance(ctx: SimContext, a: NpcState, b: NpcState): number {
  let p = BASE_ARGUE * traitMul(ctx, a, 'argue') * traitMul(ctx, b, 'argue');
  const mood = (a.mood + b.mood) / 2;
  if (mood < 40) p *= 1.8;
  else if (mood > 70) p *= 0.6;
  const op = ((a.opinion[b.id] ?? 0) + (b.opinion[a.id] ?? 0)) / 2;
  if (op <= RIVAL_AT) p *= 1.8;
  else if (op >= FRIEND_AT) p *= 0.4;
  return Math.max(0.02, Math.min(0.85, p));
}

/** A chat between two settlers has run its course: needs, opinions and memories for both. */
export function finishChat(ctx: SimContext, a: NpcState, b: NpcState): 'good' | 'argument' {
  const rng = ctx.rng('npc.chat');
  const wereFriends = mutual(a, b, (v) => v >= FRIEND_AT);
  const wereRivals = mutual(a, b, (v) => v <= RIVAL_AT);
  const argued = rng.chance(argueChance(ctx, a, b));
  for (const [x, y] of [[a, b], [b, a]] as const) {
    const friend = (x.opinion[y.id] ?? 0) >= FRIEND_AT;
    x.needs.social = Math.min(100, x.needs.social + (argued ? 8 : 20));
    x.lastChat = ctx.now;
    if (argued) {
      shift(x, y.id, -rng.range(4, 9));
      remember(ctx, x, 'argued', y.id);
    } else {
      shift(x, y.id, rng.range(3, 7) * traitMul(ctx, y, 'charm'));
      remember(ctx, x, friend ? 'chatted_friend' : 'chatted', y.id);
    }
  }
  milestones(ctx, a, b, wereFriends, wereRivals);
  if (argued) maybeBreakUp(ctx, a, b);
  else {
    teach(ctx, a, b);
    maybeCouple(ctx, a, b);
  }
  // A fever passes from one to the other now and then.
  const [ill, well] = isSick(ctx, a) ? [a, b] : [b, a];
  if (isSick(ctx, ill) && !isSick(ctx, well) && rng.chance(CONTAGION) && fallSick(ctx, well)) {
    remember(ctx, well, 'fell_sick');
    notify(ctx, undefined, 'msg.sickSpread', names(well, ill), 'warn');
  }
  return argued ? 'argument' : 'good';
}

export interface Lesson {
  teacher: NpcState;
  learner: NpcState;
  skill: SkillId;
  gain: number;
}

/**
 * After a good chat: the one far ahead in a trade shows the other (a settler) a thing or two —
 * the widest gap of the four skills, TEACH_GAP levels or more. Returns what was taught, if anything.
 */
export function teach(ctx: SimContext, a: NpcState, b: NpcState): Lesson | null {
  let best: { t: NpcState; l: NpcState; k: SkillId; gap: number } | null = null;
  for (const [t, l] of [[a, b], [b, a]] as const) {
    if (l.role !== 'settler') continue;
    for (const k of SKILLS) {
      const gap = (t.skills[k] ?? 0) - (l.skills[k] ?? 0);
      if (gap >= TEACH_GAP && (!best || gap > best.gap)) best = { t, l, k, gap };
    }
  }
  if (!best) return null;
  const { t: teacher, l: learner, k: skill, gap } = best;
  const friend = (learner.opinion[teacher.id] ?? 0) >= FRIEND_AT;
  const before = learner.skills[skill] ?? 0;
  // The young pick things up faster; elders are the better teachers.
  const gain = Math.min(gap - 1, TEACH_RATE * gap * (friend ? FRIEND_TEACH : 1) * learnMult(ctx, learner) * teachMult(ctx, teacher));
  practise(learner, skill, gain);
  const after = learner.skills[skill] ?? 0;
  remember(ctx, learner, 'learned_from', teacher.id);
  remember(ctx, teacher, 'taught', learner.id);
  shift(learner, teacher.id, 2);
  learner.stats.learned = (learner.stats.learned ?? 0) + 1;
  teacher.stats.taught = (teacher.stats.taught ?? 0) + 1;
  if (Math.floor(after) > Math.floor(before)) {
    notify(ctx, undefined, 'msg.settlerLearned', { ...names(learner, teacher), skill, level: Math.floor(after) }, 'info');
  }
  ctx.events.emit('npc.taught', { teacher: teacher.id, learner: learner.id, skill, gain: Math.round((after - before) * 1000) / 1000 });
  return { teacher, learner, skill, gain: after - before };
}

/** Who n would most like to chat with nearby (friends first, never a rival), if anyone: a settler or a visitor. */
export function chatPartner(ctx: SimContext, n: NpcState, range: number): NpcState | null {
  let best: NpcState | null = null;
  let bestScore = -Infinity;
  for (const o of Object.values(settlement(ctx).npcs)) {
    if (o.id === n.id || o.leaving || o.role === 'merchant') continue;
    if (o.task.kind !== 'wander' && !(o.task.kind === 'guard' && !o.task.target)) continue;
    if (ctx.now - (o.lastChat ?? -1e9) <= 60) continue;
    if ((n.opinion[o.id] ?? 0) <= RIVAL_AT || (o.opinion[n.id] ?? 0) <= RIVAL_AT) continue;
    const d = Math.hypot(wrapDx(n.x, o.x, ctx.world.width), o.y - n.y);
    if (d >= range) continue;
    const score = (n.opinion[o.id] ?? 0) - d * 2;
    if (score > bestScore) {
      best = o;
      bestScore = score;
    }
  }
  return best;
}

// ───────────── fist fights ─────────────

/** A rival near a settler in a foul mood, spoiling for a fight (or null). */
export function brawlFoe(ctx: SimContext, n: NpcState): NpcState | null {
  if (n.role !== 'settler' || n.child || n.mood >= 35 || ctx.now - (n.lastBrawl ?? -1e9) < DAY / 2) return null;
  for (const o of settlers(ctx)) {
    if (o.id === n.id || o.child || (n.opinion[o.id] ?? 0) > BRAWL_AT) continue;
    if (o.task.kind === 'sleep' || o.task.kind === 'brawl' || o.task.kind === 'flee' || ctx.now - (o.lastBrawl ?? -1e9) < DAY / 2) continue;
    if (Math.abs(wrapDx(n.x, o.x, ctx.world.width)) < 8 && Math.abs(o.y - n.y) < 3) return o;
  }
  return null;
}

export function startBrawl(ctx: SimContext, a: NpcState, b: NpcState): void {
  for (const [x, y] of [[a, b], [b, a]] as const) {
    x.task = { kind: 'brawl', x: y.x, y: y.y, target: y.id, since: ctx.now, progress: 0 };
    x.lastBrawl = ctx.now;
  }
  notify(ctx, undefined, 'msg.brawl', names(a, b), 'warn');
}

/** Both walk away bruised: memories, a worse opinion, a line in the chronicle. */
export function endBrawl(ctx: SimContext, a: NpcState, b?: NpcState): void {
  for (const [x, y] of b ? ([[a, b], [b, a]] as const) : ([[a, undefined]] as const)) {
    if (x.task.kind === 'brawl') x.task = { kind: 'wander', x: x.x, y: x.y, since: ctx.now, until: ctx.now + 3 };
    if (!y) continue;
    shift(x, y.id, -10);
    remember(ctx, x, 'brawled', y.id);
  }
  if (b) ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.brawl', data: names(a, b), importance: 0.4 });
}

/** Frame tier, for one brawler: close in and trade blows until time, health or a player stops it. */
export function brawlStep(ctx: SimContext, n: NpcState, dt: number, near: boolean): void {
  const t = n.task;
  const o = t.target ? settlement(ctx).npcs[t.target] : undefined;
  if (!o || o.task.kind !== 'brawl' || o.task.target !== n.id) {
    endBrawl(ctx, n, o);
    return;
  }
  t.x = o.x;
  t.y = o.y;
  if (ctx.now - t.since > BRAWL_SECONDS) {
    endBrawl(ctx, n, o);
    return;
  }
  if (!near) return;
  t.progress = (t.progress ?? 0) + dt;
  if (t.progress < 1) return;
  t.progress = 0;
  const dmg = 3 + n.skills.combat * 0.5;
  if (o.hp - dmg < o.maxHp * BRAWL_FLOOR) {
    endBrawl(ctx, n, o);
    return;
  }
  o.hp -= dmg;
  o.hurtAt = ctx.now;
  o.vx = Math.sign(wrapDx(n.x, o.x, ctx.world.width) || 1) * 4;
  n.facing = wrapDx(n.x, o.x, ctx.world.width) >= 0 ? 1 : -1;
  fx(ctx, 'hit', o.x, o.y - NPC_H / 2, Math.round(dmg), 'physical');
}

/** A player talks a brawler down: the fight ends for both. */
export function breakUpBrawl(ctx: SimContext, n: NpcState): boolean {
  if (n.task.kind !== 'brawl') return false;
  const o = n.task.target ? settlement(ctx).npcs[n.task.target] : undefined;
  endBrawl(ctx, n, o && o.task.kind === 'brawl' && o.task.target === n.id ? o : undefined);
  notify(ctx, undefined, 'msg.brawlStopped', { nameKo: n.name.ko, nameEn: n.name.en }, 'info');
  return true;
}
