/**
 * SYSTEM 14 — Structural integrity (gameplay model, not FEM).
 *
 * Support: pieces touching terrain are grounded (support 1). Support flows to touching
 * neighbours: straight down→up with minimal loss, sideways multiplied by the piece material's
 * `supportDecay`. Each piece keeps the neighbour that gives it the most support as its parent.
 * Load: piece mass accumulates down the parent tree; capacity = material.loadCapacity × piece
 * factor × health fraction. Pieces below MIN_SUPPORT or above capacity collapse; collapses
 * cascade until stable. Values are exposed for the structural debug view.
 */
import type { SimContext } from '../context';
import type { StructureState } from '../state';
import { bumpStructures, getSite, structureExtents, structuresNear, terrainOf } from '../world/site';
import { ext } from '../context';

export const MIN_SUPPORT = 0.15;
const TOUCH = 0.08;
const PIECE_CAPACITY: Record<string, number> = { foundation: 8, pillar: 4, wall: 3, door: 1.5, window: 1.5, floor: 1.5, roof: 1, stairs: 2, beam: 2.5, object: 2 };
const HOLLOW: Record<string, number> = { foundation: 0.35, wall: 0.5, floor: 0.6, roof: 0.5, pillar: 0.8, stairs: 0.3, door: 0.4, window: 0.3, beam: 0.8, object: 0.15 };

export interface StructuralInfo {
  support: number;
  load: number;
  capacity: number;
  parent: string | null;
  grounded: boolean;
}

export function structuralStore(ctx: SimContext): Record<string, Record<string, StructuralInfo>> {
  return ext(ctx, 'structural', () => ({}));
}

export function pieceMass(ctx: SimContext, s: StructureState): number {
  const def = ctx.content.building(s.def);
  const mat = ctx.content.material(def.material);
  const [w, h, d] = def.size;
  return w * h * d * (mat?.density ?? 1000) * (HOLLOW[def.piece] ?? 0.3);
}

export function pieceCapacity(ctx: SimContext, s: StructureState): number {
  const def = ctx.content.building(s.def);
  const mat = ctx.content.material(def.material);
  const cap = (mat?.structural?.loadCapacity ?? 1500) * (PIECE_CAPACITY[def.piece] ?? 1.5);
  return cap * Math.max(0.2, s.hp / def.hp) * (def.size[0] * def.size[2] > 8 ? 4 : 1);
}

export function isGrounded(ctx: SimContext, s: StructureState): boolean {
  const e = structureExtents(ctx, s);
  const t = terrainOf(ctx, s.siteId);
  const pts: Array<[number, number]> = [[(e.minX + e.maxX) / 2, (e.minZ + e.maxZ) / 2], [e.minX + 0.05, e.minZ + 0.05], [e.maxX - 0.05, e.minZ + 0.05], [e.minX + 0.05, e.maxZ - 0.05], [e.maxX - 0.05, e.maxZ - 0.05]];
  for (const [x, z] of pts) if (t.height(x, z) >= e.minY - 0.35) return true;
  return false;
}

interface Edge { id: string; vertical: boolean }

function neighbours(ctx: SimContext, s: StructureState): Edge[] {
  const e = structureExtents(ctx, s);
  const out: Edge[] = [];
  const r = Math.max(e.maxX - e.minX, e.maxZ - e.minZ) / 2 + TOUCH + 0.5;
  for (const o of structuresNear(ctx, s.siteId, s.x, s.z, r)) {
    if (o.id === s.id) continue;
    const f = structureExtents(ctx, o);
    const ox = Math.min(e.maxX, f.maxX) - Math.max(e.minX, f.minX);
    const oy = Math.min(e.maxY, f.maxY) - Math.max(e.minY, f.minY);
    const oz = Math.min(e.maxZ, f.maxZ) - Math.max(e.minZ, f.minZ);
    if (ox < -TOUCH || oy < -TOUCH || oz < -TOUCH) continue;
    // Vertical contact: o's top meets s's bottom with horizontal overlap.
    const vertical = Math.abs(f.maxY - e.minY) <= 0.2 + TOUCH && ox > 0.05 && oz > 0.05;
    out.push({ id: o.id, vertical });
  }
  return out;
}

/** Recompute support and load for every structure in a site. Returns ids that must collapse. */
export function computeStructure(ctx: SimContext, siteId: string): { info: Record<string, StructuralInfo>; failing: string[] } {
  const site = getSite(ctx, siteId);
  const list = Object.values(site.structures);
  const info: Record<string, StructuralInfo> = {};
  const adj = new Map<string, Edge[]>();
  for (const s of list) {
    adj.set(s.id, neighbours(ctx, s));
    const g = isGrounded(ctx, s);
    info[s.id] = { support: g ? 1 : 0, load: 0, capacity: pieceCapacity(ctx, s), parent: null, grounded: g };
  }
  // Max-product propagation (Dijkstra variant): process highest support first.
  const done = new Set<string>();
  const frontier = list.filter((s) => info[s.id]!.grounded).map((s) => s.id);
  while (frontier.length) {
    let bi = 0;
    for (let i = 1; i < frontier.length; i++) if (info[frontier[i]!]!.support > info[frontier[bi]!]!.support) bi = i;
    const id = frontier.splice(bi, 1)[0]!;
    if (done.has(id)) continue;
    done.add(id);
    const src = site.structures[id]!;
    const srcDef = ctx.content.building(src.def);
    if (srcDef.piece === 'object' && !isStructuralObject(ctx, src)) continue; // furniture carries no one
    for (const e of adj.get(id) ?? []) {
      if (done.has(e.id)) continue;
      const tgt = site.structures[e.id]!;
      const tdef = ctx.content.building(tgt.def);
      const decay = ctx.content.material(tdef.material)?.structural?.supportDecay ?? 0.75;
      // Is src below tgt? Then it's vertical support for tgt.
      const sE = structureExtents(ctx, src), tE = structureExtents(ctx, tgt);
      const below = Math.abs(sE.maxY - tE.minY) <= 0.28;
      const f = below ? Math.pow(decay, 0.15) : tdef.piece === 'object' ? 0 : decay;
      const v = info[id]!.support * f;
      if (v > info[e.id]!.support) {
        info[e.id]!.support = v;
        info[e.id]!.parent = id;
        frontier.push(e.id);
      }
    }
  }
  // Loads flow down the parent tree; process from least supported (top of trees) to grounded.
  const order = list.map((s) => s.id).sort((a, b) => info[a]!.support - info[b]!.support);
  for (const id of order) {
    const i = info[id]!;
    const total = i.load + pieceMass(ctx, site.structures[id]!);
    if (i.parent) info[i.parent]!.load += total;
  }
  const failing: string[] = [];
  for (const s of list) {
    const i = info[s.id]!;
    if (i.support < MIN_SUPPORT || i.load > i.capacity) failing.push(s.id);
  }
  return { info, failing };
}

function isStructuralObject(ctx: SimContext, s: StructureState): boolean {
  const def = ctx.content.building(s.def);
  return def.size[0] * def.size[2] >= 9 || def.functions?.some((f) => f.type === 'housing' || f.type === 'storage' && def.size[1] >= 3) === true;
}

/**
 * Recompute a site and collapse failing pieces until stable. `onCollapse` handles item drops and
 * events. Returns collapsed ids.
 */
export function settleStructures(ctx: SimContext, siteId: string, onCollapse: (s: StructureState, cause: string) => void): string[] {
  const collapsed: string[] = [];
  const store = structuralStore(ctx);
  for (let iter = 0; iter < 12; iter++) {
    const { info, failing } = computeStructure(ctx, siteId);
    const site = getSite(ctx, siteId);
    for (const [id, i] of Object.entries(info)) {
      const s = site.structures[id];
      if (s) s.support = Math.round(i.support * 1000) / 1000;
    }
    store[siteId] = info;
    if (!failing.length) break;
    for (const id of failing) {
      const s = site.structures[id];
      if (!s) continue;
      const i = info[id]!;
      onCollapse(s, i.support < MIN_SUPPORT ? 'unsupported' : 'overloaded');
      collapsed.push(id);
    }
    bumpStructures(ctx, siteId);
  }
  return collapsed;
}

/** Preview the support a new piece would receive (placement validation). */
export function previewSupport(ctx: SimContext, candidate: StructureState): number {
  const site = getSite(ctx, candidate.siteId);
  if (isGrounded(ctx, candidate)) return 1;
  let best = 0;
  const def = ctx.content.building(candidate.def);
  const decay = ctx.content.material(def.material)?.structural?.supportDecay ?? 0.75;
  const e = structureExtents(ctx, candidate);
  const r = Math.max(e.maxX - e.minX, e.maxZ - e.minZ) / 2 + TOUCH + 0.5;
  for (const o of structuresNear(ctx, candidate.siteId, candidate.x, candidate.z, r)) {
    const f = structureExtents(ctx, o);
    const odef = ctx.content.building(o.def);
    if (odef.piece === 'object' && !isStructuralObject(ctx, o)) continue;
    const ox = Math.min(e.maxX, f.maxX) - Math.max(e.minX, f.minX);
    const oy = Math.min(e.maxY, f.maxY) - Math.max(e.minY, f.minY);
    const oz = Math.min(e.maxZ, f.maxZ) - Math.max(e.minZ, f.minZ);
    if (ox < -TOUCH || oy < -TOUCH || oz < -TOUCH) continue;
    const below = Math.abs(f.maxY - e.minY) <= 0.28 && ox > 0.05 && oz > 0.05;
    const v = (site.structures[o.id]?.support ?? 0) * (below ? Math.pow(decay, 0.15) : def.piece === 'object' ? 0 : decay);
    if (v > best) best = v;
  }
  return best;
}
