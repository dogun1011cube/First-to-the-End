/**
 * Fauna populations and materialization (SYSTEM 11 ↔ SYSTEMS 41–43 bridge).
 *
 * Every region keeps statistical populations per species (RegionState.pop, individuals). Only the
 * area around players is simulated individually: the spawner materializes representatives drawn
 * from the local population and despawns them when nobody is near. Killing an individual removes
 * it from the population, so hunting pressure, habitat loss, pollution and predation all act on the
 * same numbers. Daily population dynamics are logistic with a carrying capacity derived from
 * habitat, vegetation biomass, pollution and (for predators) prey abundance.
 */
import { clamp } from '../../core/math';
import { ext, newId, type SimContext } from '../context';
import type { CreatureState, RegionState, SiteState } from '../state';
import { DAY, REGION_GRID } from '../state';
import type { SpeciesArchetypeDef } from '../content/types';
import { getSite, groundHeight, inBounds, regionCenter, regionIndex, structuresNear, terrainOf } from '../world/site';
import { SEA_LEVEL } from '../world/terrain';
import { sunElevation } from '../world/weather';

export type Medium = 'land' | 'water' | 'air';

/** Radius around each player inside which individuals are simulated. */
export const SIM_RADIUS = 110;
export const DESPAWN_RADIUS = 150;
export const SPAWN_MIN = 42;
export const SPAWN_MAX = 95;
/** Target number of materialized creatures per player at density 1. */
export const PER_PLAYER_CAP = 14;
const SAFE_STRUCTURE_RADIUS = 16;
const LIGHT_REPEL_RADIUS = 24;

export interface FaunaStore {
  /** Sites whose populations have been seeded. */
  seeded: Record<string, true>;
  /** Day of the last population update per site. */
  lastDay: Record<string, number>;
}

export function faunaStore(ctx: SimContext): FaunaStore {
  return ext(ctx, 'fauna', () => ({ seeded: {}, lastDay: {} }) as FaunaStore);
}

export function mediumOf(sp: SpeciesArchetypeDef): Medium {
  if (sp.habitat === 'aerial') return 'air';
  if (sp.habitat === 'aquatic' && sp.biomes.every((b) => b === 'ocean')) return 'water';
  return 'land';
}

export function isNight(time: number): boolean {
  return sunElevation(time) < -0.05;
}

/** Fraction of each biome inside a region (5×5 samples), cached per site. */
export function regionBiomes(ctx: SimContext, site: SiteState, ri: number): Record<string, number> {
  const key = `fauna:biomes:${site.id}`;
  let cache = ctx.transient.caches.get(key) as Array<Record<string, number>> | undefined;
  if (!cache) {
    cache = [];
    ctx.transient.caches.set(key, cache);
  }
  let r = cache[ri];
  if (!r) {
    r = {};
    const t = terrainOf(ctx, site.id);
    const c = regionCenter(site, ri);
    const rs = site.size / REGION_GRID;
    for (let i = 0; i < 25; i++) {
      const x = c.x + ((i % 5) - 2) * rs * 0.2, z = c.z + (Math.floor(i / 5) - 2) * rs * 0.2;
      const b = t.biome(x, z);
      r[b] = (r[b] ?? 0) + 1 / 25;
    }
    cache[ri] = r;
  }
  return r;
}

/** Fraction of the region suitable for a species. */
export function suitability(ctx: SimContext, site: SiteState, ri: number, sp: SpeciesArchetypeDef): number {
  const fr = regionBiomes(ctx, site, ri);
  let s = 0;
  for (const b of sp.biomes) s += fr[b] ?? 0;
  return clamp(s, 0, 1);
}

const ROLE_DENSITY: Record<string, number> = { herbivore: 1, omnivore: 0.6, carnivore: 0.35, producer: 0, decomposer: 0.5 };
const ROLE_GROWTH: Record<string, number> = { herbivore: 0.09, omnivore: 0.06, carnivore: 0.035, producer: 0, decomposer: 0.1 };

/** Base carrying capacity (individuals) for a species in a region before prey limitation. */
export function baseCapacity(ctx: SimContext, site: SiteState, ri: number, sp: SpeciesArchetypeDef): number {
  const suit = suitability(ctx, site, ri, sp);
  if (suit <= 0) return 0;
  const region = site.regions[ri]!;
  const mass = (sp.mass[0] + sp.mass[1]) / 2;
  const massFactor = clamp(12 / Math.pow(Math.max(0.1, mass), 0.35), 0.6, 16);
  const veg = sp.role === 'herbivore' || sp.role === 'omnivore' ? 0.4 + region.biomass * 0.8 : 1;
  const env = region.habitat * (1 / (1 + region.pollution * 0.02)) * (0.5 + region.water * 0.5);
  return suit * massFactor * (ROLE_DENSITY[sp.role] ?? 0.5) * veg * env;
}

function preyOf(ctx: SimContext, sp: SpeciesArchetypeDef): SpeciesArchetypeDef[] {
  return (sp.diet ?? []).map((d) => ctx.content.maps.species.get(d)).filter((x): x is SpeciesArchetypeDef => !!x);
}

/** Effective capacity: predators are limited by how much of their prey is present. */
export function capacity(ctx: SimContext, site: SiteState, ri: number, sp: SpeciesArchetypeDef): number {
  const base = baseCapacity(ctx, site, ri, sp);
  if (base <= 0) return 0;
  const prey = preyOf(ctx, sp);
  if (sp.role !== 'carnivore' || !prey.length) return base;
  const region = site.regions[ri]!;
  let have = 0, cap = 0;
  for (const q of prey) {
    have += region.pop[q.id] ?? 0;
    cap += baseCapacity(ctx, site, ri, q);
  }
  const ratio = cap > 0 ? clamp(have / cap, 0, 1.5) : 0;
  return base * (0.2 + 0.8 * ratio);
}

/** Seed populations at roughly 70–100% of capacity. Idempotent per site. */
export function seedPopulations(ctx: SimContext, site: SiteState): void {
  const store = faunaStore(ctx);
  if (store.seeded[site.id]) return;
  store.seeded[site.id] = true;
  const rng = ctx.rng(`fauna:seed:${site.id}`);
  const species = ctx.content.list('species');
  for (let ri = 0; ri < site.regions.length; ri++) {
    const region = site.regions[ri]!;
    for (const sp of species) {
      const k = baseCapacity(ctx, site, ri, sp);
      const roll = rng.range(0.7, 1.0);
      if (k <= 0.05 || region.pop[sp.id] !== undefined) continue;
      region.pop[sp.id] = Math.round(k * roll * 100) / 100;
    }
  }
  store.lastDay[site.id] = Math.floor(ctx.now / DAY);
}

/**
 * One day of population dynamics for a site: logistic growth toward capacity, predation removing
 * prey in proportion to predator numbers, and diffusion toward neighbouring regions with room.
 */
export function populationDay(ctx: SimContext, site: SiteState): void {
  const species = ctx.content.list('species').filter((s) => s.role !== 'producer');
  const n = REGION_GRID;
  for (let ri = 0; ri < site.regions.length; ri++) {
    const region = site.regions[ri]!;
    const next: Record<string, number> = { ...region.pop };
    for (const sp of species) {
      const N = region.pop[sp.id] ?? 0;
      const K = capacity(ctx, site, ri, sp);
      const r = ROLE_GROWTH[sp.role] ?? 0.05;
      let dN = K > 0 ? r * N * (1 - N / K) : -N * 0.2;
      // Small immigration so locally extinct species can recolonize suitable habitat.
      if (N < 0.5 && K > 1) dN += 0.05 * K;
      next[sp.id] = (next[sp.id] ?? 0) + dN;
      // Predation: each predator removes a share of prey biomass per day.
      if (sp.role === 'carnivore' || sp.role === 'omnivore') {
        const prey = preyOf(ctx, sp);
        const total = prey.reduce((a, q) => a + (region.pop[q.id] ?? 0), 0);
        if (total > 0) {
          const eaten = N * (sp.role === 'carnivore' ? 0.12 : 0.04);
          for (const q of prey) next[q.id] = (next[q.id] ?? 0) - (eaten * (region.pop[q.id] ?? 0)) / total;
        }
      }
    }
    for (const [k, v] of Object.entries(next)) {
      const val = Math.max(0, Math.round(v * 100) / 100);
      if (val <= 0.01 && !(k in region.pop)) continue;
      region.pop[k] = val;
    }
  }
  // Diffusion: 6% of the surplus over capacity moves to neighbours with spare capacity.
  for (const sp of species) {
    const moves: Array<[number, number, number]> = [];
    for (let ri = 0; ri < site.regions.length; ri++) {
      const N = site.regions[ri]!.pop[sp.id] ?? 0;
      if (N < 1) continue;
      const K = capacity(ctx, site, ri, sp);
      const gx = ri % n, gz = Math.floor(ri / n);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = gx + dx, nz = gz + dz;
        if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
        const nj = nz * n + nx;
        const Kn = capacity(ctx, site, nj, sp);
        const Nn = site.regions[nj]!.pop[sp.id] ?? 0;
        if (Kn <= 0) continue;
        const pressure = N / Math.max(0.5, K) - Nn / Kn;
        if (pressure > 0.2) moves.push([ri, nj, Math.min(N * 0.06, pressure * 0.5)]);
      }
    }
    for (const [from, to, amt] of moves) {
      const a = site.regions[from]!.pop;
      const b = site.regions[to]!.pop;
      const m = Math.min(amt, a[sp.id] ?? 0);
      a[sp.id] = Math.round(((a[sp.id] ?? 0) - m) * 100) / 100;
      b[sp.id] = Math.round(((b[sp.id] ?? 0) + m) * 100) / 100;
    }
  }
}

export function totalPopulation(region: RegionState): number {
  let s = 0;
  for (const v of Object.values(region.pop)) s += v;
  return s;
}

/** Remove one individual from the population it was drawn from. */
export function removeFromPopulation(site: SiteState, c: CreatureState): void {
  const region = site.regions[c.regionIndex];
  if (!region) return;
  region.pop[c.species] = Math.max(0, Math.round(((region.pop[c.species] ?? 0) - 1) * 100) / 100);
}

function lightNear(ctx: SimContext, siteId: string, x: number, z: number, r: number): boolean {
  for (const s of structuresNear(ctx, siteId, x, z, r)) {
    if (s.built < 1) continue;
    const light = ctx.content.fn(s.def, 'light') as { radius?: number } | undefined;
    if (!light) continue;
    const heat = ctx.content.fn(s.def, 'heat') as { fuel?: string } | undefined;
    if (heat?.fuel && Number(s.state.fuel ?? 0) <= 0) continue;
    return true;
  }
  return false;
}

function insideSettlement(ctx: SimContext, siteId: string, x: number, z: number): boolean {
  for (const st of Object.values(ctx.state.settlements)) {
    if (st.siteId !== siteId) continue;
    if (Math.hypot(st.center.x - x, st.center.z - z) < st.radius + 20) return true;
  }
  return false;
}

/** Spawn rules shared by the spawner and tests. Returns null when the point is acceptable. */
export function spawnBlocker(ctx: SimContext, site: SiteState, x: number, z: number, sp: SpeciesArchetypeDef): string | null {
  if (!inBounds(site, x, z, 4)) return 'bounds';
  const t = terrainOf(ctx, site.id);
  const h = t.height(x, z);
  const medium = mediumOf(sp);
  if (medium === 'water' ? h > SEA_LEVEL - 1.5 : h < SEA_LEVEL + 0.2 && sp.habitat !== 'aquatic') return 'medium';
  if (!sp.biomes.includes(t.biome(x, z, h))) return 'biome';
  for (const p of Object.values(ctx.state.players)) {
    if (p.online === false || p.location.siteId !== site.id) continue;
    if (Math.hypot(p.location.x - x, p.location.z - z) < SPAWN_MIN - 6) return 'player';
  }
  if (insideSettlement(ctx, site.id, x, z)) return 'settlement';
  if (structuresNear(ctx, site.id, x, z, SAFE_STRUCTURE_RADIUS).length) return 'structure';
  if (sp.hostile && isNight(ctx.now) && lightNear(ctx, site.id, x, z, LIGHT_REPEL_RADIUS)) return 'light';
  return null;
}

export function sizeOf(c: CreatureState): number {
  return c.traits?.size ?? 1;
}

/** Collision/hit radius of a creature (m). */
export function creatureRadius(ctx: SimContext, c: CreatureState): number {
  const sp = ctx.content.maps.species.get(c.species);
  const mass = sp ? (sp.mass[0] + sp.mass[1]) / 2 : 20;
  return clamp(0.18 * Math.cbrt(mass), 0.15, 1.4) * sizeOf(c) * (c.boss ? 1.3 : 1);
}

export function creatureHeight(ctx: SimContext, c: CreatureState): number {
  const sp = ctx.content.maps.species.get(c.species);
  const mass = sp ? (sp.mass[0] + sp.mass[1]) / 2 : 20;
  return clamp(0.32 * Math.cbrt(mass), 0.15, 2.4) * sizeOf(c) * (c.boss ? 1.3 : 1);
}

/** Create one individual (does not touch populations; they are already counted). */
export function createCreature(ctx: SimContext, site: SiteState, sp: SpeciesArchetypeDef, x: number, z: number, opts: { boss?: boolean; size?: number } = {}): CreatureState {
  const id = newId(ctx, 'c');
  const size = opts.size ?? 1;
  const boss = !!opts.boss;
  const hp = Math.round(sp.hp * size * (boss ? 2.5 : 1));
  const medium = mediumOf(sp);
  const ground = groundHeight(ctx, site.id, x, z);
  const y = medium === 'air' ? ground + 10 : medium === 'water' ? Math.max(ground + 0.4, SEA_LEVEL - 1.2) : ground;
  const c: CreatureState = {
    id, species: sp.id, x, y, z, yaw: ctx.rng(`fauna:yaw:${id}`).range(-Math.PI, Math.PI), hp, maxHp: hp,
    regionIndex: regionIndex(site, x, z),
    ai: { state: 'idle', since: ctx.now, homeX: x, homeZ: z, alert: 0 },
    effects: [], traits: { size, hunger: 0 },
  };
  if (boss) c.boss = true;
  site.creatures[id] = c;
  return c;
}

/** Materialized individuals per region and species. */
function materializedCounts(site: SiteState): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of Object.values(site.creatures)) {
    const k = `${c.regionIndex}:${c.species}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

/**
 * Medium-tier spawner: seed populations lazily, despawn far individuals, and top up every player's
 * surroundings from the local populations. Deterministic per tick.
 */
export function updateSpawner(ctx: SimContext): void {
  const settings = ctx.state.meta.settings;
  const bySite = new Map<string, Array<{ x: number; z: number; id: string }>>();
  for (const p of Object.values(ctx.state.players)) {
    if (p.online === false || !p.status.alive) continue;
    const list = bySite.get(p.location.siteId) ?? [];
    list.push({ x: p.location.x, z: p.location.z, id: p.id });
    bySite.set(p.location.siteId, list);
  }
  for (const site of Object.values(ctx.state.sites)) {
    const players = bySite.get(site.id);
    if (!players) {
      // Nobody here: individuals return to the statistical layer.
      if (Object.keys(site.creatures).length) site.creatures = {};
      continue;
    }
    if (!site.regions.length) continue;
    seedPopulations(ctx, site);
    for (const c of Object.values(site.creatures)) {
      let near = Infinity;
      for (const p of players) near = Math.min(near, Math.hypot(p.x - c.x, p.z - c.z));
      if (near > DESPAWN_RADIUS) delete site.creatures[c.id];
    }
    if (settings.enemies.density <= 0) continue;
    const counts = materializedCounts(site);
    const cap = Math.round(PER_PLAYER_CAP * clamp(settings.enemies.density, 0, 3));
    const species = ctx.content.list('species');
    const night = isNight(ctx.now);
    for (const p of players) {
      let around = 0;
      for (const c of Object.values(site.creatures)) if (Math.hypot(p.x - c.x, p.z - c.z) < SIM_RADIUS) around++;
      const rng = ctx.rng(`fauna:spawn:${site.id}:${p.id}`);
      for (let attempt = 0; attempt < 4 && around < cap; attempt++) {
        const a = rng.range(0, Math.PI * 2), d = rng.range(SPAWN_MIN, SPAWN_MAX);
        const x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d;
        if (!inBounds(site, x, z, 4)) continue;
        const ri = regionIndex(site, x, z);
        const region = site.regions[ri]!;
        const candidates: Array<[SpeciesArchetypeDef, number]> = [];
        for (const sp of species) {
          if (sp.role === 'producer') continue;
          if (sp.hostile && !settings.enemies.enabled) continue;
          const avail = Math.floor(region.pop[sp.id] ?? 0) - (counts.get(`${ri}:${sp.id}`) ?? 0);
          if (avail < 1) continue;
          let w = Math.sqrt(avail);
          if (sp.nocturnal) w *= night ? 1.8 : 0.5;
          else if (sp.hostile && night) w *= 1.4;
          candidates.push([sp, w]);
        }
        if (!candidates.length) continue;
        const sp = rng.weighted(candidates, (c) => c[1])[0];
        if (spawnBlocker(ctx, site, x, z, sp)) continue;
        const avail = Math.floor(region.pop[sp.id] ?? 0) - (counts.get(`${ri}:${sp.id}`) ?? 0);
        const [gmin, gmax] = sp.group ?? [1, 1];
        const groupN = Math.max(1, Math.min(avail, rng.int(gmin, gmax), cap - around));
        for (let i = 0; i < groupN; i++) {
          const gx = i === 0 ? x : x + rng.range(-5, 5), gz = i === 0 ? z : z + rng.range(-5, 5);
          if (i > 0 && spawnBlocker(ctx, site, gx, gz, sp)) continue;
          const boss = !!sp.hostile && i === 0 && rng.chance(0.03);
          const size = rng.range(0.85, 1.15);
          createCreature(ctx, site, sp, gx, gz, { boss, size });
          counts.set(`${ri}:${sp.id}`, (counts.get(`${ri}:${sp.id}`) ?? 0) + 1);
          around++;
        }
      }
    }
  }
}

/** Day hook: run population dynamics for every seeded site. */
export function faunaDay(ctx: SimContext): void {
  const store = faunaStore(ctx);
  for (const site of Object.values(ctx.state.sites)) {
    if (!store.seeded[site.id]) continue;
    populationDay(ctx, site);
    store.lastDay[site.id] = Math.floor(ctx.now / DAY);
  }
}

export function siteOf(ctx: SimContext, siteId: string): SiteState {
  return getSite(ctx, siteId);
}
