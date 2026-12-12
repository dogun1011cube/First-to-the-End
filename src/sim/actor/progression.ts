/**
 * SYSTEM 03 — Experience & progression, SYSTEM 04 — skill tree.
 * XP is earned from many activities (never only combat). Repeating the identical action yields
 * diminishing returns that recover over time, so farming one exploit loop cannot produce unlimited
 * progression. Progression is event-driven: other systems emit domain events; this module listens.
 */
import { notify, type SimContext } from '../context';
import type { AttrId } from '../content/types';
import type { PlayerState } from '../state';
import { stat } from './stats';

export interface ProgressionCurve {
  base: number;
  exponent: number;
  maxLevel: number;
}

export const DEFAULT_CURVE: ProgressionCurve = { base: 100, exponent: 1.55, maxLevel: 100 };

export function xpForLevel(level: number, curve: ProgressionCurve = DEFAULT_CURVE): number {
  return Math.round(curve.base * Math.pow(level, curve.exponent));
}

/** Use-based attribute growth: XP in a category slowly develops the related attribute. */
export const CATEGORY_ATTRIBUTE: Record<string, AttrId> = {
  gathering: 'strength',
  crafting: 'dexterity',
  construction: 'engineering',
  combat: 'strength',
  exploration: 'perception',
  research: 'intelligence',
  trade: 'social',
  diplomacy: 'social',
  survival: 'adaptability',
  discovery: 'creativity',
  restoration: 'adaptability',
  automation: 'engineering',
  endurance: 'endurance',
  medicine: 'constitution',
};
export const GROWTH_STEP = 500;
export const GROWTH_CAP = 8;

const RECENT_DECAY = 600; // seconds for diminishing-returns memory to fade by e

export function diminishing(p: PlayerState, key: string, now: number): number {
  const r = p.progression.recent[key];
  let n = 0;
  if (r) n = r.n * Math.exp(-(now - r.t) / RECENT_DECAY);
  const mult = 1 / (1 + 0.12 * n);
  p.progression.recent[key] = { n: n + 1, t: now };
  // Keep the memory bounded.
  const keys = Object.keys(p.progression.recent);
  if (keys.length > 300) {
    keys.sort((a, b) => p.progression.recent[a]!.t - p.progression.recent[b]!.t);
    for (const k of keys.slice(0, keys.length - 300)) delete p.progression.recent[k];
  }
  return mult;
}

export function grantXp(ctx: SimContext, p: PlayerState, category: string, base: number, actionKey: string, curve = DEFAULT_CURVE): number {
  if (base <= 0 || !p.status.alive) return 0;
  const amount = Math.max(0, base * diminishing(p, actionKey, ctx.now) * stat(ctx, p, 'xp_gain'));
  if (amount < 0.01) return 0;
  const prog = p.progression;
  const beforeCat = prog.categoryXp[category] ?? 0;
  prog.categoryXp[category] = beforeCat + amount;
  // Attribute growth from practice.
  const attr = CATEGORY_ATTRIBUTE[category];
  if (attr) {
    const steps = Math.floor(prog.categoryXp[category]! / GROWTH_STEP) - Math.floor(beforeCat / GROWTH_STEP);
    const grown = Math.floor(beforeCat / GROWTH_STEP);
    if (steps > 0 && grown < GROWTH_CAP) {
      const def = ctx.content.maps.attributes.get(attr);
      p.attributes.base[attr] = Math.min(def?.max ?? 50, p.attributes.base[attr] + Math.min(steps, GROWTH_CAP - grown));
      ctx.transient.statVersion++;
      notify(ctx, p.id, 'msg.attrGrowth', { attr }, 'good');
    }
  }
  prog.xp += amount;
  prog.totalXp += amount;
  ctx.events.emit('xp.gained', { playerId: p.id, amount, category, source: actionKey });
  while (prog.level < curve.maxLevel && prog.xp >= xpForLevel(prog.level, curve)) {
    prog.xp -= xpForLevel(prog.level, curve);
    prog.level++;
    p.skills.points += 1;
    p.attributes.unspent += 1;
    ctx.events.emit('player.levelUp', { playerId: p.id, level: prog.level });
    notify(ctx, p.id, 'msg.levelUp', { level: prog.level }, 'good');
  }
  if (prog.level >= curve.maxLevel) prog.xp = Math.min(prog.xp, xpForLevel(prog.level, curve));
  return amount;
}

export function spendAttributePoint(ctx: SimContext, p: PlayerState, attr: AttrId): string | null {
  if (p.attributes.unspent <= 0) return 'no_points';
  const def = ctx.content.maps.attributes.get(attr);
  if (!def) return 'invalid_attribute';
  if (p.attributes.base[attr] >= def.max) return 'attribute_max';
  p.attributes.base[attr]++;
  p.attributes.unspent--;
  ctx.transient.statVersion++;
  return null;
}

// ───────────── skills ─────────────

export function canUnlockSkill(ctx: SimContext, p: PlayerState, skillId: string): string | null {
  const sk = ctx.content.skill(skillId);
  if (!sk) return 'unknown_skill';
  if (p.skills.unlocked.includes(skillId)) return 'already_unlocked';
  for (const pre of sk.prerequisites) if (!p.skills.unlocked.includes(pre)) return 'missing_prerequisite';
  if (sk.requiresLevel && p.progression.level < sk.requiresLevel) return 'level_too_low';
  if (p.skills.points < sk.cost) return 'not_enough_points';
  return null;
}

export function unlockSkill(ctx: SimContext, p: PlayerState, skillId: string): string | null {
  const err = canUnlockSkill(ctx, p, skillId);
  if (err) return err;
  const sk = ctx.content.skill(skillId)!;
  p.skills.points -= sk.cost;
  p.skills.unlocked.push(skillId);
  ctx.transient.statVersion++;
  ctx.events.emit('skill.unlocked', { playerId: p.id, skill: skillId });
  return null;
}

export function respecCost(p: PlayerState): number {
  return 40 * (p.skills.respecs + 1);
}

/** Refund every purchased skill (background skills are innate and kept). */
export function respecSkills(ctx: SimContext, p: PlayerState): string | null {
  const cost = respecCost(p);
  if (p.wallet < cost) return 'insufficient_funds';
  const bg = ctx.content.maps.backgrounds.get(p.identity.background);
  const innate = new Set(bg?.skills ?? []);
  let refund = 0;
  for (const s of p.skills.unlocked) if (!innate.has(s)) refund += ctx.content.skill(s)?.cost ?? 0;
  p.skills.unlocked = p.skills.unlocked.filter((s) => innate.has(s));
  p.skills.points += refund;
  p.skills.respecs++;
  p.wallet -= cost;
  ctx.transient.statVersion++;
  return null;
}

export function hasAction(ctx: SimContext, p: PlayerState, action: string): boolean {
  return p.skills.unlocked.some((s) => ctx.content.skill(s)?.effects.some((e) => e.type === 'unlock_action' && e.id === action));
}

/** Depth of each skill in its prerequisite graph — used to lay out the skill tree UI. */
export function skillDepths(ctx: SimContext): Map<string, number> {
  const depth = new Map<string, number>();
  const visit = (id: string, guard = 0): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (guard > 64) return 0;
    const sk = ctx.content.skill(id);
    const d = sk && sk.prerequisites.length ? 1 + Math.max(...sk.prerequisites.map((p) => visit(p, guard + 1))) : 0;
    depth.set(id, d);
    return d;
  };
  for (const s of ctx.content.list('skills')) visit(s.id);
  return depth;
}

/**
 * Achievements (event driven, cheap): each is a counter read from the player's stats and a target.
 * The HUD shows the closest unearned ones as the player's next goals.
 */
export interface Achievement {
  id: string;
  target: number;
  progress: (p: PlayerState) => number;
}

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first_harvest', target: 1, progress: (p) => p.stats.gathered ?? 0 },
  { id: 'lumberjack', target: 100, progress: (p) => p.stats['gathered:tree'] ?? 0 },
  { id: 'miner', target: 100, progress: (p) => p.stats['gathered:ore'] ?? 0 },
  { id: 'craftsman', target: 50, progress: (p) => p.stats.crafted ?? 0 },
  { id: 'builder', target: 25, progress: (p) => p.stats.built ?? 0 },
  { id: 'merchant_prince', target: 2000, progress: (p) => p.stats.traded ?? 0 },
  { id: 'explorer', target: 500, progress: (p) => p.stats.explored ?? 0 },
  { id: 'hunter', target: 20, progress: (p) => p.stats.kills ?? 0 },
  { id: 'scientist', target: 10, progress: (p) => p.stats.techs ?? 0 },
  { id: 'veteran', target: 10, progress: (p) => p.progression.level },
];

/** Unearned achievements, closest to done first (ties keep list order). */
export function nextGoals(p: PlayerState, n = 2): Array<{ id: string; have: number; target: number }> {
  return ACHIEVEMENTS.filter((a) => !p.progression.achievements.includes(a.id))
    .map((a, i) => ({ id: a.id, have: Math.min(a.target, Math.floor(a.progress(p))), target: a.target, i }))
    .sort((a, b) => b.have / b.target - a.have / a.target || a.i - b.i)
    .slice(0, n)
    .map(({ id, have, target }) => ({ id, have, target }));
}

export function checkAchievements(ctx: SimContext, p: PlayerState): void {
  for (const a of ACHIEVEMENTS) {
    if (!p.progression.achievements.includes(a.id) && a.progress(p) >= a.target) {
      p.progression.achievements.push(a.id);
      notify(ctx, p.id, 'msg.achievement', { id: a.id }, 'good');
      ctx.events.emit('history.recorded', { kind: 'achievement', text: 'hist.achievement', data: { name: p.identity.name, id: a.id }, importance: 0.3 });
    }
  }
}

export function bumpStat(p: PlayerState, key: string, amount = 1): void {
  p.stats[key] = (p.stats[key] ?? 0) + amount;
}

/** Wire event-driven XP sources. Called once per context. */
export function registerProgressionListeners(ctx: SimContext): void {
  const P = (id: string | undefined) => (id ? ctx.state.players[id] : undefined);
  ctx.events.on('resource.gathered', (e) => {
    const p = P(e.playerId);
    if (!p) return;
    // XP is granted by the mining code (scaled by hardness); here only statistics/achievements.
    const kind = e.tile.includes('ore') ? 'ore' : e.tile.startsWith('trunk') || e.tile === 'cactus' ? 'tree' : 'other';
    bumpStat(p, 'gathered', 1);
    bumpStat(p, `gathered:${kind}`, 1);
    checkAchievements(ctx, p);
  }, { name: 'progression.gather' });
  ctx.events.on('item.crafted', (e) => {
    const p = P(e.actor);
    if (!p) return;
    const r = ctx.content.maps.recipes.get(e.recipe);
    grantXp(ctx, p, 'crafting', r?.xp ?? 1, `craft:${e.recipe}`);
    bumpStat(p, 'crafted', 1);
    checkAchievements(ctx, p);
  }, { name: 'progression.craft' });
  ctx.events.on('block.placed', (e) => {
    const p = P(e.playerId);
    if (!p) return;
    bumpStat(p, 'built', 1);
    if ((p.stats.built ?? 0) % 25 === 0) checkAchievements(ctx, p);
  }, { name: 'progression.build' });
  ctx.events.on('trade.completed', (e) => {
    for (const id of [e.buyer, e.seller]) {
      const p = P(id);
      if (!p) continue;
      grantXp(ctx, p, 'trade', Math.min(40, e.total * 0.08), `trade:${e.item}`);
      bumpStat(p, 'traded', e.total);
      checkAchievements(ctx, p);
    }
  }, { name: 'progression.trade' });
  ctx.events.on('discovery.made', (e) => {
    const p = P(e.playerId);
    if (!p) return;
    grantXp(ctx, p, 'discovery', 25 + e.points * 0.5, `discovery:${e.discovery}`);
    bumpStat(p, 'discoveries', 1);
  }, { name: 'progression.discovery' });
  ctx.events.on('tech.unlocked', (e) => {
    const f = ctx.state.factions[e.factionId];
    for (const m of f?.members ?? []) {
      const p = P(m);
      if (!p) continue;
      const tech = ctx.content.tech(e.tech);
      grantXp(ctx, p, 'research', 20 + (tech?.cost ?? 0) * 0.1, `tech:${e.tech}`);
      bumpStat(p, 'techs', 1);
      checkAchievements(ctx, p);
    }
  }, { name: 'progression.research' });
  ctx.events.on('entity.died', (e) => {
    const p = P(e.killer);
    if (!p || e.kind === 'player') return;
    const sp = e.species ? ctx.content.maps.species.get(e.species) : undefined;
    grantXp(ctx, p, 'combat', 5 + (sp?.hp ?? 20) * 0.25, `kill:${e.species ?? 'x'}`);
    bumpStat(p, 'kills', 1);
    checkAchievements(ctx, p);
  }, { name: 'progression.combat' });
}
