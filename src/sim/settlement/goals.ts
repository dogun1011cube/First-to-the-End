/**
 * Personal goals. A settler who has been in the village a little while takes up a goal from
 * `content/core/goals.json`, chosen with a lean toward their job and traits (a farmer hopes for a
 * good harvest, a sociable soul for friends). Progress is read from real state: counters (meals,
 * harvests, hauling, kills, festivals, gifts) from when the goal was taken up, levels (friends,
 * home comfort, a skill) as they are. Reaching it leaves a good memory, a notice and a line in the
 * chronicle, plus the goal's reward (content-driven): skill levels, a warmer opinion of the players,
 * a keepsake left in the village stores (or by their bed) and days of working faster. Half a day
 * later they find a new one. Slow tier, authority only.
 */
import { notify, type SimContext } from '../context';
import { DAY } from '../state';
import type { GoalDef, GoalMeasure } from '../content/types';
import { anchorOf, relationOf, settlement, type NpcState, type SkillId } from './state';
import { practise, remember, settlers } from './npcs';
import { storesOf } from './stores';
import { Transaction } from '../actor/inventory';
import { rollLootTable } from '../world/objects';
import { spawnStacks } from '../world/drops';

const COUNTERS: ReadonlySet<GoalMeasure> = new Set(['meals', 'harvested', 'hauled', 'kills', 'festivals', 'gifts']);
/** A newcomer settles in before taking up a goal; after reaching one, a pause before the next. */
export const FIRST_GOAL_AFTER = DAY * 0.25;
export const NEXT_GOAL_AFTER = DAY * 0.5;

/** The raw measure behind a goal, right now. */
export function measure(ctx: SimContext, n: NpcState, def: GoalDef): number {
  switch (def.measure) {
    case 'friends': {
      let k = 0;
      for (const o of settlers(ctx)) if (o.id !== n.id && relationOf(n, o.id) === 'friend' && relationOf(o, n.id) === 'friend') k++;
      return k;
    }
    case 'comfort': {
      const h = n.home ? settlement(ctx).houses[n.home] : undefined;
      return h?.ok ? h.comfort : 0;
    }
    case 'skill': return n.skills[(def.skill ?? 'farming') as SkillId] ?? 0;
    case 'meals': return n.stats.meals;
    case 'harvested': return n.stats.harvested;
    case 'hauled': return n.stats.hauled;
    case 'kills': return n.stats.kills;
    case 'festivals': return n.stats.festivals ?? 0;
    case 'gifts': return n.stats.gifts ?? 0;
  }
}

/** How far along a settler's goal is (null without one). */
export function goalProgress(ctx: SimContext, n: NpcState): { def: GoalDef; value: number; target: number } | null {
  const g = n.goal;
  const def = g ? ctx.content.maps.goals.get(g.id) : undefined;
  if (!g || !def) return null;
  const raw = measure(ctx, n, def);
  const value = Math.max(0, Math.round((COUNTERS.has(def.measure) ? raw - g.base : raw) * 10) / 10);
  return { def, value: Math.min(value, def.target), target: def.target };
}

/** Pick a goal for a settler: not one already met, likelier when it suits their job or traits. */
export function chooseGoal(ctx: SimContext, n: NpcState): GoalDef | null {
  const last = n.goalsDone?.[n.goalsDone.length - 1];
  const all = [...ctx.content.maps.goals.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    .filter((g) => g.id !== last && (COUNTERS.has(g.measure) || measure(ctx, n, g) < g.target));
  if (!all.length) return null;
  const weight = (g: GoalDef) => (g.jobs?.includes(n.job) ? 3 : 1) * (g.traits?.some((t) => n.traits.includes(t)) ? 3 : 1);
  const total = all.reduce((s, g) => s + weight(g), 0);
  let r = ctx.rng(`goal:${n.id}`).next() * total;
  let def = all[all.length - 1]!;
  for (const g of all) {
    r -= weight(g);
    if (r <= 0) { def = g; break; }
  }
  n.goal = { id: def.id, base: COUNTERS.has(def.measure) ? measure(ctx, n, def) : 0, since: ctx.now };
  return def;
}

/** Slow tier: hand out goals and celebrate the ones reached. */
export function updateGoals(ctx: SimContext): void {
  for (const n of settlers(ctx)) {
    if (n.child) continue; // goals come with growing up
    if (!n.goal) {
      if (ctx.now >= (n.nextGoalAt ?? n.arrivedAt + FIRST_GOAL_AFTER)) chooseGoal(ctx, n);
      continue;
    }
    const p = goalProgress(ctx, n);
    if (!p) { delete n.goal; continue; } // its definition is gone (a mod removed it)
    if (p.value < p.target) continue;
    const data = { nameKo: n.name.ko, nameEn: n.name.en, goal: p.def.id };
    remember(ctx, n, 'goal_done', p.def.id, p.def.mood / 10);
    n.goalsDone = [...(n.goalsDone ?? []), p.def.id].slice(-12);
    delete n.goal;
    n.nextGoalAt = ctx.now + NEXT_GOAL_AFTER;
    notify(ctx, undefined, 'msg.goalDone', data, 'good');
    ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.goal', data, importance: 0.35 });
    grantReward(ctx, n, p.def, n.goalsDone.length);
  }
}

/** Where a goal's keepsake went: the village stores, by their bed, or at their feet. */
export type GiftPlace = 'stores' | 'home' | 'here';

/** Hand out a reached goal's reward. Returns where a keepsake was left (if the goal has one). */
export function grantReward(ctx: SimContext, n: NpcState, def: GoalDef, nth: number): GiftPlace | null {
  const r = def.reward;
  if (!r) return null;
  for (const [skill, v] of Object.entries(r.skills ?? {}).sort()) practise(n, skill as SkillId, v);
  if (r.opinion) for (const pid of Object.keys(ctx.state.players).sort()) n.opinion[pid] = Math.min(100, (n.opinion[pid] ?? 0) + r.opinion);
  if (r.inspired) n.inspiredUntil = Math.max(n.inspiredUntil ?? 0, ctx.now + r.inspired * DAY);
  if (!r.gift) return null;
  const { picks } = rollLootTable(ctx, r.gift, `goalGift:${n.id}:${nth}`);
  if (!picks.length) return null;
  let place: GiftPlace | null = null;
  for (const chest of storesOf(ctx, n)) {
    const tx = new Transaction(ctx);
    for (const pk of picks) tx.addItem(chest.inventoryId!, pk.item, pk.count);
    if (tx.commit().ok) { place = 'stores'; break; }
  }
  if (!place) {
    const bed = n.home ? ctx.state.objects[n.home] : undefined;
    const at = bed ? anchorOf(ctx, n) : { x: n.x, y: n.y };
    spawnStacks(ctx, picks.map((pk) => ({ item: pk.item, count: pk.count })), at.x, at.y - 0.5, n.id);
    place = bed ? 'home' : 'here';
  }
  const first = picks[0]!;
  const count = picks.filter((pk) => pk.item === first.item).reduce((s, pk) => s + pk.count, 0);
  const kinds = new Set(picks.map((pk) => pk.item)).size;
  notify(ctx, undefined, `msg.goalGift.${place}${kinds > 1 ? 'More' : ''}`, { nameKo: n.name.ko, nameEn: n.name.en, item: first.item, count, more: kinds - 1 }, 'good');
  return place;
}
