/**
 * Site access helpers: terrain samplers, deterministic resource-node spawning (SYSTEM 17),
 * lazy regeneration, regions, spatial queries and fog-of-war.
 */
import { hash2, hash3, deriveSeed } from '../../core/rng';
import { clamp } from '../../core/math';
import { cache, type SimContext } from '../context';
import { DAY, REGION_GRID, type SiteState, type StructureState } from '../state';
import { CHUNK, NODE_MINERAL, TerrainSampler, type SiteParams } from './terrain';
import { generateCells, CELLS_X, type PlanetPhysical } from './planetgen';
import type { NodeDef } from '../content/types';

export interface NodeSpawn {
  id: string;
  def: string;
  x: number;
  y: number;
  z: number;
  scale: number;
  rot: number;
}

export function getSite(ctx: SimContext, siteId: string): SiteState {
  const s = ctx.state.sites[siteId];
  if (!s) throw new Error(`Unknown site ${siteId}`);
  return s;
}

export function siteParams(ctx: SimContext, site: SiteState): SiteParams {
  return cache(ctx, `site-params:${site.id}`, () => {
    const planet = ctx.state.planets[site.planetId]!;
    const phys = planet.physical as Record<string, number>;
    const cells = generateCells({ ...(planet.physical as unknown as PlanetPhysical), seed: planet.seed }, planet.deltas as never);
    const cell = cells[site.cell.y * CELLS_X + site.cell.x]!;
    return {
      seed: site.seed,
      size: site.size,
      baseTemp: cell.temp,
      baseMoisture: cell.moisture,
      elevation: Math.max(cell.elevation, 0.12),
      volcanism: phys.volcanism ?? 0.2,
      gravity: phys.gravity ?? 1,
      mountainness: 0.5 + (hash2(site.seed, 7, 7) - 0.5) * 0.6,
    };
  });
}

export function terrainOf(ctx: SimContext, siteId: string): TerrainSampler {
  return cache(ctx, `terrain:${siteId}`, () => new TerrainSampler(siteParams(ctx, getSite(ctx, siteId))));
}

export function inBounds(site: SiteState, x: number, z: number, margin = 0): boolean {
  return x >= margin && z >= margin && x <= site.size - margin && z <= site.size - margin;
}

// ───────────── nodes ─────────────

/** Candidate spacing in meters for node placement. */
const NODE_CELL = 4;

export function chunkNodes(ctx: SimContext, siteId: string, cx: number, cz: number): NodeSpawn[] {
  return cache(ctx, `nodes:${siteId}:${cx}:${cz}`, () => generateChunkNodes(ctx, siteId, cx, cz));
}

function generateChunkNodes(ctx: SimContext, siteId: string, cx: number, cz: number): NodeSpawn[] {
  const site = getSite(ctx, siteId);
  const t = terrainOf(ctx, siteId);
  const out: NodeSpawn[] = [];
  const seed = deriveSeed(site.seed, 'nodes');
  const per = CHUNK / NODE_CELL;
  const area = NODE_CELL * NODE_CELL;
  let idx = 0;
  for (let j = 0; j < per; j++) {
    for (let i = 0; i < per; i++, idx++) {
      const gx = cx * per + i, gz = cz * per + j;
      const x = gx * NODE_CELL + hash3(seed, gx, gz, 1) * NODE_CELL;
      const z = gz * NODE_CELL + hash3(seed, gx, gz, 2) * NODE_CELL;
      if (!inBounds(site, x, z, 2)) continue;
      const h = t.height(x, z);
      if (h < 0.3) continue;
      const biomeId = t.biome(x, z, h);
      const biome = ctx.content.maps.biomes.get(biomeId);
      if (!biome || biome.nodes.length === 0) continue;
      const roll = hash3(seed, gx, gz, 3);
      // Total probability for this candidate cell; ores get boosted by underlying deposits.
      let acc = 0;
      let chosen: string | null = null;
      for (const entry of biome.nodes) {
        let p = (entry.density * area) / 1000;
        const mineral = NODE_MINERAL[entry.node];
        if (mineral) p *= 0.25 + 3 * t.deposit(x, z, mineral);
        acc += p;
        if (roll < acc) {
          chosen = entry.node;
          break;
        }
      }
      if (!chosen) continue;
      const def = ctx.content.maps.nodes.get(chosen);
      if (!def) continue;
      if (def.kind !== 'rock' && def.kind !== 'ore' && def.kind !== 'crystal' && t.slope(x, z) > 1.1) continue;
      out.push({
        id: `${cx}_${cz}_${idx}`,
        def: chosen,
        x,
        y: h,
        z,
        scale: def.model.scale * (0.75 + hash3(seed, gx, gz, 4) * 0.5),
        rot: hash3(seed, gx, gz, 5) * Math.PI * 2,
      });
    }
  }
  return out;
}

export function parseNodeId(id: string): { cx: number; cz: number; idx: number } | null {
  const m = /^(-?\d+)_(-?\d+)_(\d+)$/.exec(id);
  return m ? { cx: Number(m[1]), cz: Number(m[2]), idx: Number(m[3]) } : null;
}

export function findNode(ctx: SimContext, siteId: string, nodeId: string): NodeSpawn | undefined {
  const p = parseNodeId(nodeId);
  if (!p) return undefined;
  return chunkNodes(ctx, siteId, p.cx, p.cz).find((n) => n.id === nodeId);
}

/** Current remaining amount, integrating regeneration lazily since the last change. */
export function nodeAmount(ctx: SimContext, site: SiteState, spawn: NodeSpawn, def: NodeDef = ctx.content.node(spawn.def)): number {
  const d = site.nodes[spawn.id];
  if (!d) return def.amount;
  if (d.cleared) return 0;
  if (def.regenPerDay <= 0) return d.amount;
  return Math.min(def.amount, d.amount + (def.regenPerDay * Math.max(0, ctx.now - d.t)) / DAY);
}

export function setNodeAmount(ctx: SimContext, site: SiteState, spawn: NodeSpawn, amount: number): void {
  const def = ctx.content.node(spawn.def);
  if (amount >= def.amount) delete site.nodes[spawn.id];
  else site.nodes[spawn.id] = { amount: Math.max(0, amount), t: ctx.now };
}

export function clearNode(ctx: SimContext, site: SiteState, nodeId: string): void {
  site.nodes[nodeId] = { amount: 0, t: ctx.now, cleared: true };
}

export function isNodeAlive(ctx: SimContext, site: SiteState, spawn: NodeSpawn): boolean {
  return nodeAmount(ctx, site, spawn) >= 1;
}

export function nodesNear(ctx: SimContext, siteId: string, x: number, z: number, r: number): NodeSpawn[] {
  const out: NodeSpawn[] = [];
  const c0x = Math.floor((x - r) / CHUNK), c1x = Math.floor((x + r) / CHUNK);
  const c0z = Math.floor((z - r) / CHUNK), c1z = Math.floor((z + r) / CHUNK);
  const r2 = r * r;
  for (let cz = c0z; cz <= c1z; cz++) {
    for (let cx = c0x; cx <= c1x; cx++) {
      for (const n of chunkNodes(ctx, siteId, cx, cz)) {
        const dx = n.x - x, dz = n.z - z;
        if (dx * dx + dz * dz <= r2) out.push(n);
      }
    }
  }
  return out;
}

// ───────────── regions ─────────────

export function regionIndex(site: SiteState, x: number, z: number): number {
  const rs = site.size / REGION_GRID;
  const gx = clamp(Math.floor(x / rs), 0, REGION_GRID - 1);
  const gz = clamp(Math.floor(z / rs), 0, REGION_GRID - 1);
  return gz * REGION_GRID + gx;
}

export function regionCenter(site: SiteState, index: number): { x: number; z: number } {
  const rs = site.size / REGION_GRID;
  return { x: ((index % REGION_GRID) + 0.5) * rs, z: (Math.floor(index / REGION_GRID) + 0.5) * rs };
}

// ───────────── structures: spatial index ─────────────

const SPATIAL_CELL = 8;

interface SpatialIndex {
  version: number;
  cells: Map<string, string[]>;
}

export function structureExtents(ctx: SimContext, s: StructureState): { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } {
  const def = ctx.content.building(s.def);
  const [w, h, d] = def.size;
  const sw = s.rot % 2 === 0 ? w : d;
  const sd = s.rot % 2 === 0 ? d : w;
  return { minX: s.x - sw / 2, maxX: s.x + sw / 2, minY: s.y, maxY: s.y + h, minZ: s.z - sd / 2, maxZ: s.z + sd / 2 };
}

export function bumpStructures(ctx: SimContext, siteId: string): void {
  ctx.transient.caches.delete(`spatial:${siteId}`);
}

function spatial(ctx: SimContext, siteId: string): SpatialIndex {
  return cache(ctx, `spatial:${siteId}`, () => {
    const idx: SpatialIndex = { version: 0, cells: new Map() };
    const site = getSite(ctx, siteId);
    for (const s of Object.values(site.structures)) {
      const e = structureExtents(ctx, s);
      for (let gz = Math.floor(e.minZ / SPATIAL_CELL); gz <= Math.floor(e.maxZ / SPATIAL_CELL); gz++) {
        for (let gx = Math.floor(e.minX / SPATIAL_CELL); gx <= Math.floor(e.maxX / SPATIAL_CELL); gx++) {
          const k = `${gx},${gz}`;
          const l = idx.cells.get(k);
          if (l) l.push(s.id);
          else idx.cells.set(k, [s.id]);
        }
      }
    }
    return idx;
  });
}

export function structuresNear(ctx: SimContext, siteId: string, x: number, z: number, r: number): StructureState[] {
  const site = getSite(ctx, siteId);
  const idx = spatial(ctx, siteId);
  const seen = new Set<string>();
  const out: StructureState[] = [];
  for (let gz = Math.floor((z - r) / SPATIAL_CELL); gz <= Math.floor((z + r) / SPATIAL_CELL); gz++) {
    for (let gx = Math.floor((x - r) / SPATIAL_CELL); gx <= Math.floor((x + r) / SPATIAL_CELL); gx++) {
      for (const id of idx.cells.get(`${gx},${gz}`) ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        const s = site.structures[id];
        if (!s) continue;
        const e = structureExtents(ctx, s);
        const px = clamp(x, e.minX, e.maxX), pz = clamp(z, e.minZ, e.maxZ);
        if ((px - x) ** 2 + (pz - z) ** 2 <= r * r) out.push(s);
      }
    }
  }
  return out;
}

/** Distance from a point to a structure's footprint (0 if inside). */
export function distanceToStructure(ctx: SimContext, s: StructureState, x: number, z: number): number {
  const e = structureExtents(ctx, s);
  const px = clamp(x, e.minX, e.maxX), pz = clamp(z, e.minZ, e.maxZ);
  return Math.hypot(px - x, pz - z);
}

// ───────────── fog of war ─────────────

export const EXPLORE_CELL = 16;

export function exploreCellsPerSide(site: SiteState): number {
  return Math.ceil(site.size / EXPLORE_CELL);
}

export function markExplored(site: SiteState, x: number, z: number, radius: number): number {
  const n = exploreCellsPerSide(site);
  let newly = 0;
  const r = Math.ceil(radius / EXPLORE_CELL);
  const cx = Math.floor(x / EXPLORE_CELL), cz = Math.floor(z / EXPLORE_CELL);
  for (let j = cz - r; j <= cz + r; j++) {
    for (let i = cx - r; i <= cx + r; i++) {
      if (i < 0 || j < 0 || i >= n || j >= n) continue;
      if ((i - cx) ** 2 + (j - cz) ** 2 > r * r) continue;
      const bit = j * n + i;
      const w = bit >> 5, b = 1 << (bit & 31);
      while (site.explored.length <= w) site.explored.push(0);
      if (!(site.explored[w]! & b)) {
        site.explored[w] = site.explored[w]! | b;
        newly++;
      }
    }
  }
  return newly;
}

export function isExplored(site: SiteState, x: number, z: number): boolean {
  const n = exploreCellsPerSide(site);
  const i = Math.floor(x / EXPLORE_CELL), j = Math.floor(z / EXPLORE_CELL);
  if (i < 0 || j < 0 || i >= n || j >= n) return false;
  const bit = j * n + i;
  return ((site.explored[bit >> 5] ?? 0) & (1 << (bit & 31))) !== 0;
}

export function exploredFraction(site: SiteState): number {
  const n = exploreCellsPerSide(site);
  let c = 0;
  for (const w of site.explored) {
    let v = w >>> 0;
    while (v) {
      v &= v - 1;
      c++;
    }
  }
  return c / (n * n);
}

/** Ground height including walkable structure tops (floors, foundations) under a point. */
export function groundHeight(ctx: SimContext, siteId: string, x: number, z: number, fromY = Infinity): number {
  let h = terrainOf(ctx, siteId).height(x, z);
  for (const s of structuresNear(ctx, siteId, x, z, 0.01)) {
    const def = ctx.content.building(s.def);
    if (def.piece !== 'foundation' && def.piece !== 'floor' && def.piece !== 'stairs' && def.piece !== 'object') continue;
    const e = structureExtents(ctx, s);
    if (x < e.minX || x > e.maxX || z < e.minZ || z > e.maxZ) continue;
    let top = e.maxY;
    if (def.piece === 'stairs') {
      // Ramp along the structure's local +z axis.
      const t = s.rot % 2 === 0 ? (z - e.minZ) / (e.maxZ - e.minZ) : (x - e.minX) / (e.maxX - e.minX);
      const dir = s.rot >= 2 ? 1 - t : t;
      top = e.minY + dir * (e.maxY - e.minY);
    }
    if (def.piece === 'object' && def.size[1] > 1.2) continue; // tall objects are obstacles, not floors
    if (top <= fromY + 0.6 && top > h) h = top;
  }
  return h;
}
