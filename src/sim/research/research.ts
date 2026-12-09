/**
 * SYSTEMS 33–35 — Research, technology tree and discovery.
 *
 * Research points come from (a) players studying at research facilities (active), (b) owned
 * facilities running unattended at a lower rate (passive, needs power if the building consumes
 * it), (c) analysing samples/artifacts, and (d) discoveries (new biomes, resources, species).
 * Points go to the faction's active technology or are banked. Technologies have prerequisites,
 * alternative pathways (anyOf), material costs, optional facility requirements, and unlock
 * recipes, buildings, capabilities and permanent modifiers.
 */
import { notify, type SimContext } from '../context';
import type { PlayerState, ResearchState } from '../state';
import type { TechDef } from '../content/types';
import { stat } from '../actor/stats';
import { Transaction, getInventory, hasItems } from '../actor/inventory';
import { registerAction, parseTarget, INTERACT_RANGE } from '../actor/actions';
import { distanceToStructure, getSite, terrainOf } from '../world/site';

export const STUDY_RATE = 6 / 60; // points per second per facility point at research_speed 1
export const PASSIVE_RATE = 0.5 / 60;
export const SAMPLE_POINTS: Record<string, number> = { data_sample: 15, ancient_relic: 140, exotic_crystal: 60 };

export function researchOf(ctx: SimContext, factionId: string): ResearchState {
  let r = ctx.state.research[factionId];
  if (!r) {
    r = { factionId, points: 0, active: null, progress: {}, completed: [], log: [] };
    ctx.state.research[factionId] = r;
  }
  return r;
}

export function primaryFaction(p: PlayerState): string {
  return p.social.factions[0] ?? p.id;
}

export function techLock(ctx: SimContext, factionId: string, t: TechDef): string | null {
  const f = ctx.state.factions[factionId];
  if (!f) return 'no_faction';
  if (f.techs.includes(t.id)) return 'completed';
  for (const pre of t.prerequisites) if (!f.techs.includes(pre)) return `need_tech:${pre}`;
  if (t.anyOf?.length && !t.anyOf.some((a) => f.techs.includes(a))) return `need_any:${t.anyOf.join('|')}`;
  if (t.facility && !factionHasBuilt(ctx, factionId, t.facility)) return `need_facility:${t.facility}`;
  return null;
}

export function factionHasBuilt(ctx: SimContext, factionId: string, buildingId: string): boolean {
  for (const site of Object.values(ctx.state.sites)) for (const s of Object.values(site.structures)) if (s.def === buildingId && s.owner === factionId && s.built >= 1) return true;
  return false;
}

/** Technologies available to start now (prerequisites satisfied, not completed). */
export function availableTechs(ctx: SimContext, factionId: string): TechDef[] {
  return ctx.content.list('techs').filter((t) => techLock(ctx, factionId, t) === null);
}

export function startResearch(ctx: SimContext, p: PlayerState, techId: string): string | null {
  const fid = primaryFaction(p);
  const t = ctx.content.tech(techId);
  if (!t) return 'unknown_tech';
  const lock = techLock(ctx, fid, t);
  if (lock) return lock;
  const r = researchOf(ctx, fid);
  if (r.active === techId) return 'already_active';
  // Material samples are consumed once, the first time the project starts.
  if (t.items?.length && r.progress[techId] === undefined) {
    if (!hasItems(getInventory(ctx, p.inventoryId), t.items)) return 'missing_items';
    const tx = new Transaction(ctx);
    for (const i of t.items) tx.remove(p.inventoryId, i.item, i.count);
    const res = tx.commit();
    if (!res.ok) return res.error ?? 'missing_items';
  }
  r.progress[techId] = r.progress[techId] ?? 0;
  r.active = techId;
  if (r.points > 0) {
    const banked = r.points;
    r.points = 0;
    addResearchPoints(ctx, fid, banked, 'banked');
  }
  return null;
}

export function addResearchPoints(ctx: SimContext, factionId: string, pts: number, source: string): void {
  if (!(pts > 0)) return;
  const r = researchOf(ctx, factionId);
  r.log.push({ t: ctx.now, source, points: Math.round(pts * 100) / 100 });
  if (r.log.length > 60) r.log.splice(0, r.log.length - 60);
  if (!r.active) {
    r.points += pts;
    return;
  }
  const t = ctx.content.tech(r.active);
  if (!t) {
    r.active = null;
    r.points += pts;
    return;
  }
  const cur = (r.progress[t.id] ?? 0) + pts;
  if (cur >= t.cost) {
    r.progress[t.id] = t.cost;
    completeTech(ctx, factionId, t.id);
    const overflow = cur - t.cost;
    if (overflow > 0) r.points += overflow;
  } else r.progress[t.id] = cur;
}

export function completeTech(ctx: SimContext, factionId: string, techId: string): void {
  const f = ctx.state.factions[factionId];
  if (!f || f.techs.includes(techId)) return;
  const r = researchOf(ctx, factionId);
  f.techs.push(techId);
  r.completed.push(techId);
  if (r.active === techId) r.active = null;
  ctx.transient.statVersion++;
  ctx.events.emit('tech.unlocked', { factionId, tech: techId });
  for (const m of f.members) notify(ctx, m, 'msg.techUnlocked', { tech: techId }, 'good');
  ctx.events.emit('history.recorded', { kind: 'technology', text: 'hist.tech', data: { faction: f.name, tech: techId }, importance: 0.2 + (ctx.content.tech(techId)?.era ?? 1) * 0.08 });
}

export function factionHasCapability(ctx: SimContext, factionId: string, cap: string): boolean {
  const f = ctx.state.factions[factionId];
  return !!f?.techs.some((t) => ctx.content.tech(t)?.unlocks.capabilities?.includes(cap));
}

export function playerHasCapability(ctx: SimContext, p: PlayerState, cap: string): boolean {
  return p.social.factions.some((f) => factionHasCapability(ctx, f, cap));
}

// ───────────── active study ─────────────

function researchStructure(ctx: SimContext, p: PlayerState, target: string) {
  const t = parseTarget(target);
  if (t.type !== 'structure') return 'bad_target';
  const s = getSite(ctx, p.location.siteId).structures[t.id];
  if (!s) return 'no_structure';
  const fn = ctx.content.fn(s.def, 'research');
  if (!fn) return 'not_research';
  if (s.built < 1) return 'not_built';
  const def = ctx.content.building(s.def);
  if (def.power?.consume && s.state.powered === false) return 'no_power';
  if (distanceToStructure(ctx, s, p.location.x, p.location.z) > INTERACT_RANGE + 0.5) return 'too_far';
  return { s, fn };
}

registerAction({
  kind: 'study',
  begin(ctx, p, target) {
    const r = researchStructure(ctx, p, target);
    if (typeof r === 'string') return r;
    return { duration: Number.POSITIVE_INFINITY };
  },
  tick(ctx, p, a, dt) {
    const r = researchStructure(ctx, p, a.target);
    if (typeof r === 'string') return r;
    if (p.vitals.fatigue >= 98) return 'exhausted';
    const pts = r.fn.points * STUDY_RATE * stat(ctx, p, 'research_speed') * r.s.condition * dt;
    addResearchPoints(ctx, primaryFaction(p), pts, `study:${r.s.def}`);
    r.s.state.studiedAt = ctx.now;
    p.vitals.fatigue = Math.min(100, p.vitals.fatigue + 0.01 * dt);
    return null;
  },
  complete() {
    return 'done';
  },
});

/** Medium-tier passive research from unattended facilities. */
export function updatePassiveResearch(ctx: SimContext, dt: number): void {
  for (const site of Object.values(ctx.state.sites)) {
    for (const s of Object.values(site.structures)) {
      if (s.built < 1) continue;
      const fn = ctx.content.fn(s.def, 'research');
      if (!fn) continue;
      if (!ctx.state.factions[s.owner]) continue;
      const def = ctx.content.building(s.def);
      if (def.power?.consume && s.state.powered === false) continue;
      if (Number(s.state.studiedAt ?? -1e9) > ctx.now - 2) continue; // being studied actively
      addResearchPoints(ctx, s.owner, fn.points * PASSIVE_RATE * s.condition * dt, `passive:${s.def}`);
    }
  }
}

/** Analyze a sample or artifact from the inventory into research points. */
export function analyzeItem(ctx: SimContext, p: PlayerState, slot: number): string | null {
  const inv = getInventory(ctx, p.inventoryId);
  const st = inv.slots[slot];
  if (!st) return 'empty_slot';
  const pts = SAMPLE_POINTS[st.item];
  if (!pts) return 'not_analyzable';
  const r = new Transaction(ctx).removeSlot(inv.id, slot, 1).commit();
  if (!r.ok) return r.error ?? 'failed';
  const total = pts * stat(ctx, p, 'research_speed');
  addResearchPoints(ctx, primaryFaction(p), total, `analyze:${st.item}`);
  ctx.events.emit('discovery.made', { playerId: p.id, discovery: `analysis:${st.item}`, kind: 'analysis', points: total });
  return null;
}

// ───────────── discoveries ─────────────

export function discover(ctx: SimContext, p: PlayerState, key: string, kind: string, points: number): boolean {
  if (p.knowledge.discoveries.includes(key)) return false;
  p.knowledge.discoveries.push(key);
  addResearchPoints(ctx, primaryFaction(p), points, `discovery:${key}`);
  ctx.events.emit('discovery.made', { playerId: p.id, discovery: key, kind, points });
  notify(ctx, p.id, 'msg.discovery', { key }, 'good');
  return true;
}

/** Medium-tier: biome discovery as players explore. */
export function updateDiscoveries(ctx: SimContext): void {
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false) continue;
    const biome = terrainOf(ctx, p.location.siteId).biome(p.location.x, p.location.z);
    discover(ctx, p, `biome:${biome}`, 'biome', 8);
  }
}

export function registerResearchListeners(ctx: SimContext): void {
  ctx.events.on('resource.gathered', (e) => {
    const p = ctx.state.players[e.playerId];
    if (!p || e.node === 'farm') return;
    discover(ctx, p, `node:${e.node}`, 'resource', 4);
    for (const s of e.items) if (s.item === 'data_sample' || s.item === 'ancient_relic') discover(ctx, p, `item:${s.item}`, 'artifact', 10);
  }, { name: 'research.discover-node' });
}
