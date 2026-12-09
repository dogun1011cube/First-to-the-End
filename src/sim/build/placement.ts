/**
 * SYSTEM 13 — Building placement.
 *
 * Snapping (2 m structural grid with edge snapping for walls), rotation, terrain fit, slope
 * limits, water rules, collisions with structures/players/resource nodes (vegetation is cleared,
 * trees and rocks must be harvested first), structural support preview, land permissions,
 * technology/skill requirements, tool requirement (hammer) and material costs. Valid placement
 * consumes materials and creates a scaffold whose construction progresses via the `build` action.
 */
import { clamp } from '../../core/math';
import { newId, type SimContext } from '../context';
import type { PlayerState, StructureState } from '../state';
import type { BuildingDef } from '../content/types';
import { SEA_LEVEL } from '../world/terrain';
import { bumpStructures, clearNode, getSite, groundHeight, inBounds, isNodeAlive, nodesNear, structureExtents, structuresNear, terrainOf } from '../world/site';
import { Transaction, getInventory, hasItems, createInventory } from '../actor/inventory';
import { equipped, isBroken } from '../actor/equipment';
import { playerHasTech } from '../actor/crafting';
import { previewSupport, MIN_SUPPORT } from './structural';

export const GRID = 2;
export const PLACE_RANGE = 9;

export interface PlacementRequest {
  def: string;
  x: number;
  y?: number;
  z: number;
  rot: number;
}

export interface PlacementPlan {
  ok: boolean;
  error?: string;
  x: number;
  y: number;
  z: number;
  rot: number;
  clears: string[];
  support: number;
}

export function buildingLock(ctx: SimContext, p: PlayerState, def: BuildingDef): string | null {
  if (def.hidden) return 'hidden';
  for (const t of def.requires?.techs ?? []) if (!playerHasTech(ctx, p, t)) return `need_tech:${t}`;
  for (const s of def.requires?.skills ?? []) if (!p.skills.unlocked.includes(s)) return `need_skill:${s}`;
  return null;
}

function isStructural(def: BuildingDef): boolean {
  return def.piece !== 'object';
}

/** Snap a requested position/rotation according to the piece type. */
export function snapPosition(ctx: SimContext, siteId: string, def: BuildingDef, req: PlacementRequest): { x: number; y: number; z: number; rot: number } {
  const rot = ((Math.round(req.rot) % 4) + 4) % 4;
  let { x, z } = req;
  const terrain = terrainOf(ctx, siteId);
  if (def.piece === 'foundation' || def.piece === 'floor' || def.piece === 'roof' || def.piece === 'stairs') {
    x = Math.floor(x / GRID) * GRID + GRID / 2;
    z = Math.floor(z / GRID) * GRID + GRID / 2;
  } else if (def.piece === 'wall' || def.piece === 'door' || def.piece === 'window') {
    // Walls lie on grid edges: rot 0/2 along x (edge at z multiple of GRID), rot 1/3 along z.
    if (rot % 2 === 0) {
      x = Math.floor(x / GRID) * GRID + GRID / 2;
      z = Math.round(z / GRID) * GRID;
    } else {
      x = Math.round(x / GRID) * GRID;
      z = Math.floor(z / GRID) * GRID + GRID / 2;
    }
  } else if (def.piece === 'pillar') {
    x = Math.round(x / GRID) * GRID;
    z = Math.round(z / GRID) * GRID;
  } else {
    const snap = def.placement?.snap ?? 0.5;
    if (snap > 0) {
      x = Math.round(x / snap) * snap;
      z = Math.round(z / snap) * snap;
    }
  }
  let y: number;
  if (def.piece === 'foundation') {
    const [w, h, d] = def.size;
    const hs = [terrain.height(x - w / 2, z - d / 2), terrain.height(x + w / 2, z - d / 2), terrain.height(x - w / 2, z + d / 2), terrain.height(x + w / 2, z + d / 2), terrain.height(x, z)];
    y = Math.max(...hs) + 0.25 - h;
    // Stack on an existing foundation top if requested higher.
    if (req.y !== undefined) {
      const top = topSurfaceNear(ctx, siteId, x, z, req.y);
      if (top !== null && top > y + h - 0.3) y = top;
    }
  } else if (def.piece === 'floor' || def.piece === 'roof') {
    const hint = req.y ?? groundHeight(ctx, siteId, x, z) + 2.5;
    y = snapToSupportTop(ctx, siteId, x, z, hint) ?? hint;
  } else {
    const from = req.y !== undefined ? req.y + 0.3 : Infinity;
    y = groundHeight(ctx, siteId, x, z, from);
    if (def.piece === 'wall' || def.piece === 'door' || def.piece === 'window' || def.piece === 'pillar') {
      const top = topSurfaceNear(ctx, siteId, x, z, req.y ?? y);
      if (top !== null) y = top;
    }
  }
  return { x, y, z, rot };
}

/** Highest structure top within 1.1 m horizontally and near the hint height (for stacking). */
function topSurfaceNear(ctx: SimContext, siteId: string, x: number, z: number, hint: number): number | null {
  let best: number | null = null;
  for (const s of structuresNear(ctx, siteId, x, z, 1.1)) {
    const def = ctx.content.building(s.def);
    if (def.piece === 'object' || def.piece === 'door' || def.piece === 'window' || def.piece === 'roof') continue;
    const e = structureExtents(ctx, s);
    if (Math.abs(e.maxY - hint) > 1.4) continue;
    if (best === null || Math.abs(e.maxY - hint) < Math.abs(best - hint)) best = e.maxY;
  }
  return best;
}

/** Floors/roofs: snap to the top of walls/pillars around the cell or to an adjacent floor. */
function snapToSupportTop(ctx: SimContext, siteId: string, x: number, z: number, hint: number): number | null {
  let best: number | null = null;
  for (const s of structuresNear(ctx, siteId, x, z, GRID * 0.75 + 0.3)) {
    const def = ctx.content.building(s.def);
    const e = structureExtents(ctx, s);
    let top: number | null = null;
    if (def.piece === 'wall' || def.piece === 'pillar' || def.piece === 'door' || def.piece === 'window') top = e.maxY;
    else if (def.piece === 'floor' || def.piece === 'roof') top = e.minY;
    if (top === null || Math.abs(top - hint) > 1.6) continue;
    if (best === null || Math.abs(top - hint) < Math.abs(best - hint)) best = top;
  }
  return best;
}

/** Faction/player that controls land at a point (settlements, administrative buildings). */
export function claimAt(ctx: SimContext, siteId: string, x: number, z: number): string | null {
  for (const st of Object.values(ctx.state.settlements)) {
    if (st.siteId === siteId && Math.hypot(st.center.x - x, st.center.z - z) < st.radius) return st.factionId;
  }
  const site = getSite(ctx, siteId);
  for (const s of Object.values(site.structures)) {
    const admin = ctx.content.fn(s.def, 'admin');
    if (admin && s.built >= 1 && Math.hypot(s.x - x, s.z - z) < admin.radius) return s.owner;
  }
  return null;
}

export function mayBuildAt(ctx: SimContext, p: PlayerState, siteId: string, x: number, z: number): boolean {
  const claim = claimAt(ctx, siteId, x, z);
  if (!claim || claim === p.id || p.social.factions.includes(claim)) return true;
  const ownerPlayer = ctx.state.players[claim];
  const factionId = ownerPlayer ? ownerPlayer.social.factions[0] : claim;
  const f = factionId ? ctx.state.factions[factionId] : undefined;
  const rep = f ? Math.max(f.reputation[p.id] ?? 0, ...p.social.factions.map((pf) => f.reputation[pf] ?? 0)) : 0;
  return rep >= 50;
}

export function canModify(ctx: SimContext, p: PlayerState, s: StructureState): boolean {
  if (p.status.mode === 'creative' && ctx.state.meta.settings.creativeAllowed) return true;
  return s.owner === p.id || p.social.factions.includes(s.owner);
}

export function hasHammer(ctx: SimContext, p: PlayerState): boolean {
  const m = equipped(ctx, p, 'mainhand');
  return !!m && m.def.tool?.type === 'hammer' && !isBroken(m.def, m.stack);
}

function candidateStructure(def: BuildingDef, siteId: string, x: number, y: number, z: number, rot: number): StructureState {
  return { id: '__candidate__', def: def.id, siteId, x, y, z, rot, owner: '', hp: def.hp, built: 0, condition: 1, support: 0, placedAt: 0, state: {} };
}

/** Full validation; returns the snapped plan or an error. Never mutates state. */
export function planPlacement(ctx: SimContext, p: PlayerState, req: PlacementRequest): PlacementPlan {
  const fail = (error: string, extra: Partial<PlacementPlan> = {}): PlacementPlan => ({ ok: false, error, x: req.x, y: req.y ?? 0, z: req.z, rot: req.rot, clears: [], support: 0, ...extra });
  const def = ctx.content.maps.buildings.get(req.def);
  if (!def) return fail('unknown_building');
  if (!Number.isFinite(req.x) || !Number.isFinite(req.z) || (req.y !== undefined && !Number.isFinite(req.y))) return fail('bad_position');
  const siteId = p.location.siteId;
  const site = getSite(ctx, siteId);
  const pos = snapPosition(ctx, siteId, def, req);
  const plan: PlacementPlan = { ok: true, ...pos, clears: [], support: 1 };
  const creative = p.status.mode === 'creative' && ctx.state.meta.settings.creativeAllowed;
  if (!p.status.alive) return fail('dead', pos);
  const lock = buildingLock(ctx, p, def);
  if (lock && !creative) return fail(lock, pos);
  if (!inBounds(site, pos.x, pos.z, 3)) return fail('out_of_bounds', pos);
  if (Math.hypot(pos.x - p.location.x, pos.z - p.location.z) > PLACE_RANGE) return fail('too_far', pos);
  if (!creative && !hasHammer(ctx, p)) return fail('need_hammer', pos);
  if (!mayBuildAt(ctx, p, siteId, pos.x, pos.z)) return fail('not_permitted', pos);
  if (!creative && !hasItems(getInventory(ctx, p.inventoryId), def.cost)) return fail('missing_items', pos);
  const terrain = terrainOf(ctx, siteId);
  const groundAtCenter = terrain.height(pos.x, pos.z);
  const wet = groundAtCenter < SEA_LEVEL;
  if (def.placement?.onWater) {
    let nearWater = false;
    for (let a = 0; a < 8 && !nearWater; a++) if (terrain.height(pos.x + Math.cos(a) * 3, pos.z + Math.sin(a) * 3) < SEA_LEVEL) nearWater = true;
    if (!nearWater) return fail('needs_water', pos);
  } else if (wet && (def.piece === 'foundation' || def.piece === 'object') && pos.y < SEA_LEVEL + 0.1) {
    return fail('on_water', pos);
  }
  if (def.piece === 'object' || def.piece === 'foundation') {
    const onStructure = pos.y > groundAtCenter + 0.3;
    if (!onStructure) {
      const maxSlope = def.placement?.maxSlope ?? (def.piece === 'foundation' ? 1.2 : 0.8);
      if (terrain.slope(pos.x, pos.z) > maxSlope) return fail('too_steep', pos);
    }
  }
  const cand = candidateStructure(def, siteId, pos.x, pos.y, pos.z, pos.rot);
  const e = structureExtents(ctx, cand);
  // Structure collisions (touching allowed).
  const SHRINK = 0.06;
  for (const s of structuresNear(ctx, siteId, pos.x, pos.z, Math.max(e.maxX - e.minX, e.maxZ - e.minZ))) {
    const f = structureExtents(ctx, s);
    if (e.minX + SHRINK < f.maxX && e.maxX - SHRINK > f.minX && e.minY + SHRINK < f.maxY && e.maxY - SHRINK > f.minY && e.minZ + SHRINK < f.maxZ && e.maxZ - SHRINK > f.minZ) {
      return fail('blocked', pos);
    }
  }
  // Players standing inside solid pieces.
  if (def.piece !== 'floor' && def.piece !== 'roof' && def.piece !== 'foundation') {
    for (const other of Object.values(ctx.state.players)) {
      if (!other.status.alive || other.location.siteId !== siteId) continue;
      const l = other.location;
      if (l.x > e.minX - 0.3 && l.x < e.maxX + 0.3 && l.z > e.minZ - 0.3 && l.z < e.maxZ + 0.3 && l.y < e.maxY && l.y + 1.8 > e.minY) return fail('player_in_way', pos);
    }
  }
  // Resource nodes in the footprint: vegetation is cleared, solid nodes block.
  for (const n of nodesNear(ctx, siteId, pos.x, pos.z, Math.hypot(e.maxX - e.minX, e.maxZ - e.minZ) / 2 + 0.5)) {
    if (n.x < e.minX - 0.3 || n.x > e.maxX + 0.3 || n.z < e.minZ - 0.3 || n.z > e.maxZ + 0.3) continue;
    if (!isNodeAlive(ctx, site, n)) continue;
    const nd = ctx.content.node(n.def);
    if (nd.kind === 'plant' || nd.kind === 'bush' || nd.kind === 'deposit') plan.clears.push(n.id);
    else return fail('blocked_by_node', pos);
  }
  if (isStructural(def) || pos.y > groundAtCenter + 0.4) {
    const support = previewSupport(ctx, cand);
    plan.support = support;
    if (support < MIN_SUPPORT + 0.02) return fail('no_support', { ...pos, support });
  }
  return plan;
}

/** Validate and place. Consumes materials and returns the new structure. */
export function placeStructure(ctx: SimContext, p: PlayerState, req: PlacementRequest): { ok: true; structure: StructureState } | { ok: false; error: string } {
  const plan = planPlacement(ctx, p, req);
  if (!plan.ok) return { ok: false, error: plan.error ?? 'invalid' };
  const def = ctx.content.building(req.def);
  const creative = p.status.mode === 'creative' && ctx.state.meta.settings.creativeAllowed;
  if (!creative) {
    const tx = new Transaction(ctx);
    for (const c of def.cost) tx.remove(p.inventoryId, c.item, c.count);
    const r = tx.commit();
    if (!r.ok) return { ok: false, error: r.error ?? 'missing_items' };
  }
  const site = getSite(ctx, p.location.siteId);
  for (const nid of plan.clears) clearNode(ctx, site, nid);
  const id = newId(ctx, 's');
  const s: StructureState = {
    id, def: def.id, siteId: site.id, x: plan.x, y: plan.y, z: plan.z, rot: plan.rot,
    owner: p.social.factions[0] ?? p.id,
    hp: creative ? def.hp : Math.max(1, def.hp * 0.1),
    built: creative ? 1 : 0,
    condition: 1,
    support: plan.support,
    placedAt: ctx.now,
    state: {},
  };
  const storage = ctx.content.fn(def.id, 'storage');
  if (storage) s.inventoryId = createInventory(ctx, { slots: storage.slots, maxWeight: storage.maxWeight, owner: s.owner, accepts: storage.tags }).id;
  site.structures[id] = s;
  bumpStructures(ctx, site.id);
  ctx.events.emit('structure.placed', { structureId: id, def: def.id, siteId: site.id, owner: s.owner });
  if (creative) ctx.events.emit('structure.built', { structureId: id, def: def.id, siteId: site.id, owner: p.id });
  return { ok: true, structure: s };
}

/** Clamp helper exposed for the client ghost preview. */
export function rotationExtents(def: BuildingDef, rot: number): { w: number; d: number } {
  const r = clamp(rot, 0, 3);
  return r % 2 === 0 ? { w: def.size[0], d: def.size[2] } : { w: def.size[2], d: def.size[0] };
}

