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
import { objectsInRange } from '../world/objects';
import { wrapDx, zoneAt } from '../world/constants';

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

export function factionHasBuilt(ctx: SimContext, factionId: string, objectId: string): boolean {
  for (const o of Object.values(ctx.state.objects)) if (o.def === objectId && o.owner === factionId) return true;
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

// ───────────── research facilities ─────────────

/**
 * Medium tier: research objects produce points for their owning faction — a lot when a member is
 * working nearby (active study), a trickle when unattended (passive).
 */
export function updatePassiveResearch(ctx: SimContext, dt: number): void {
  for (const o of Object.values(ctx.state.objects)) {
    if (o.owner === 'world') continue;
    const fn = ctx.content.fn(o.def, 'research');
    if (!fn) continue;
    const f = ctx.state.factions[o.owner];
    if (!f) continue;
    let studying: PlayerState | null = null;
    for (const m of f.members) {
      const p = ctx.state.players[m];
      if (!p || !p.status.alive || p.online === false) continue;
      if (Math.abs(wrapDx(p.location.x, o.x + 1, ctx.world.width)) < 5 && Math.abs(p.location.y - o.y) < 4) {
        studying = p;
        break;
      }
    }
    if (studying) {
      addResearchPoints(ctx, o.owner, fn.points * STUDY_RATE * stat(ctx, studying, 'research_speed') * dt, `study:${o.def}`);
      studying.vitals.fatigue = Math.min(100, studying.vitals.fatigue + 0.005 * dt);
    } else addResearchPoints(ctx, o.owner, fn.points * PASSIVE_RATE * dt, `passive:${o.def}`);
  }
  void objectsInRange;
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

/** Medium tier: biome, depth and structure discoveries as players explore. */
export function updateDiscoveries(ctx: SimContext): void {
  const w = ctx.world;
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false) continue;
    const biome = w.biomeAt(p.location.x).id;
    if (!p.knowledge.biomes.includes(biome)) p.knowledge.biomes.push(biome);
    discover(ctx, p, `biome:${biome}`, 'biome', 8);
    const zone = zoneAt(p.location.y, w.groundLine(p.location.x));
    if (zone !== 'surface') discover(ctx, p, `zone:${zone}`, 'depth', zone === 'abyss' ? 40 : zone === 'cavern' ? 20 : 6);
    for (const st of w.gen.structures) {
      const dx = wrapDx(p.location.x, st.x + st.w / 2, w.width);
      if (Math.abs(dx) > st.w / 2 + 6 || p.location.y < st.y - 6 || p.location.y > st.y + st.h + 6) continue;
      if (!ctx.state.world.discovered.includes(st.id)) {
        ctx.state.world.discovered.push(st.id);
        ctx.events.emit('history.recorded', { kind: 'discovery', text: 'hist.structure', data: { name: p.identity.name, kind: st.kind }, importance: st.kind === 'vault' ? 0.6 : 0.3 });
      }
      if (!p.knowledge.structures.includes(st.id)) p.knowledge.structures.push(st.id);
      discover(ctx, p, `structure:${st.kind}`, 'structure', st.kind === 'vault' ? 60 : 15);
    }
  }
}

export function registerResearchListeners(ctx: SimContext): void {
  ctx.events.on('resource.gathered', (e) => {
    const p = ctx.state.players[e.playerId];
    if (!p) return;
    if (e.tile.endsWith('_ore') || e.tile === 'crystal_block') discover(ctx, p, `tile:${e.tile}`, 'resource', 6);
  }, { name: 'research.discover-resource' });
  ctx.events.on('item.picked', (e) => {
    const p = ctx.state.players[e.playerId];
    if (!p) return;
    if (e.item === 'data_sample' || e.item === 'ancient_relic' || e.item === 'exotic_crystal') discover(ctx, p, `item:${e.item}`, 'artifact', 10);
  }, { name: 'research.discover-item' });
  ctx.events.on('entity.died', (e) => {
    const p = e.killer ? ctx.state.players[e.killer] : undefined;
    if (!p || !e.species) return;
    discover(ctx, p, `species:${e.species}`, 'species', 5);
  }, { name: 'research.discover-species' });
}
