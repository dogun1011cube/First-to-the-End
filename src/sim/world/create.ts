/**
 * World creation: universe record, home planet, home site, spawn point, regions and the first
 * NPC settlement. Everything derives from the world seed; only deltas are stored afterwards.
 */
import { deriveSeed, hashString } from '../../core/rng';
import { createContext, type SimContext } from '../context';
import type { ContentDB } from '../content/loader';
import { GAME_VERSION } from '../content/loader';
import { DAY, REGION_GRID, SAVE_VERSION, type GameState, type RegionState, type SiteState, type WorldSettings } from '../state';
import { generateCells, generateHomePlanet, pickLandingCell } from './planetgen';
import { SEA_LEVEL } from './terrain';
import { regionCenter, terrainOf } from './site';
import { createSettlement, findSettlementSpot } from '../society/settlement';

export const SITE_SIZE = 1024;
/** New worlds start shortly after dawn of day 1 (fraction of a day). */
export const START_TIME = Math.round(DAY * 0.28);

export function defaultSettings(overrides: Partial<WorldSettings> = {}): WorldSettings {
  return {
    preset: 'standard',
    difficulty: 'normal',
    survival: { enabled: true, hungerRate: 1, thirstRate: 1, temperature: 1 },
    enemies: { enabled: true, density: 1, aggression: 1 },
    physicsFidelity: 'medium',
    economyComplexity: 'standard',
    timeScale: 1,
    creativeAllowed: true,
    ftlComms: false,
    ...overrides,
  };
}

export interface WorldOptions {
  seed: string;
  name?: string;
  settings?: Partial<WorldSettings>;
  /** Skip the starting settlement (tests, creative sandboxes). */
  noSettlement?: boolean;
  createdAt?: string;
}

export function emptyState(opts: WorldOptions): GameState {
  return {
    version: SAVE_VERSION,
    meta: { id: `w-${hashString(opts.seed).toString(36)}`, name: opts.name ?? opts.seed, seed: opts.seed, createdAt: opts.createdAt ?? new Date(0).toISOString(), time: START_TIME, tick: 0, gameVersion: GAME_VERSION, mods: [], settings: defaultSettings(opts.settings) },
    ids: { next: 1 },
    universe: { id: 'u0', seed: hashString(opts.seed), name: opts.name ?? opts.seed, params: {}, homeSystem: 'sys0', homePlanet: 'pl0', discoveredSystems: ['sys0'] },
    planets: {},
    sites: {},
    players: {},
    inventories: {},
    factions: {},
    research: {},
    markets: {},
    enterprises: {},
    settlements: {},
    history: [],
    ext: {},
  };
}

/** Pick a dry, gentle spawn near the middle of the site, close to fresh water if possible. */
export function chooseSpawn(ctx: SimContext, site: SiteState): { x: number; y: number; z: number } {
  const t = terrainOf(ctx, site.id);
  let best = { x: site.size / 2, z: site.size / 2, score: Infinity };
  const step = 24;
  for (let r = 0; r < site.size * 0.38; r += step) {
    const n = Math.max(1, Math.floor((2 * Math.PI * r) / step));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = site.size / 2 + Math.cos(a) * r, z = site.size / 2 + Math.sin(a) * r;
      const h = t.height(x, z);
      if (h < SEA_LEVEL + 1.2 || h > 40) continue;
      const slope = t.slope(x, z);
      if (slope > 0.45) continue;
      const biome = t.biome(x, z, h);
      let water = 99;
      for (let k = 0; k < 12; k++) {
        const wa = (k / 12) * Math.PI * 2;
        for (const d of [15, 35, 60]) if (t.waterKind(x + Math.cos(wa) * d, z + Math.sin(wa) * d) === 'fresh') water = Math.min(water, d);
      }
      const score = slope * 20 + r * 0.01 + (biome === 'grassland' || biome === 'forest' ? 0 : biome === 'savanna' || biome === 'taiga' ? 4 : 10) + (water < 99 ? water * 0.05 : 8);
      if (score < best.score) best = { x, z, score };
    }
    if (best.score < 3 && r > 120) break;
  }
  return { x: best.x, y: t.height(best.x, best.z), z: best.z };
}

export function initRegions(ctx: SimContext, site: SiteState): RegionState[] {
  const t = terrainOf(ctx, site.id);
  const out: RegionState[] = [];
  for (let i = 0; i < REGION_GRID * REGION_GRID; i++) {
    const c = regionCenter(site, i);
    let fert = 0, water = 0, n = 0;
    for (let k = 0; k < 9; k++) {
      const x = c.x + ((k % 3) - 1) * 40, z = c.z + (Math.floor(k / 3) - 1) * 40;
      const b = t.biome(x, z);
      const def = ctx.content.maps.biomes.get(b);
      fert += def?.fertility ?? 0.3;
      if (b === 'ocean') water++;
      n++;
    }
    out.push({ habitat: 1, pollution: 0, soil: fert / n, water: 1, pop: {}, biomass: water / n > 0.8 ? 0.2 : Math.min(1, 0.3 + (fert / n) * 0.8) });
  }
  return out;
}

export function createWorld(content: ContentDB, opts: WorldOptions): GameState {
  const state = emptyState(opts);
  state.meta.mods = content.mods.map((m) => ({ id: m.id, version: m.version }));
  const ctx = createContext(state, content);
  const useed = state.universe.seed;
  const phys = generateHomePlanet(useed);
  const cells = generateCells(phys);
  const cell = pickLandingCell(cells);
  state.planets.pl0 = { id: 'pl0', systemId: 'sys0', name: phys.name, seed: phys.seed, physical: { ...phys }, deltas: {}, sites: ['pl0:home'], discovered: true };
  const site: SiteState = {
    id: 'pl0:home', name: phys.name, planetId: 'pl0', cell: { x: cell.x, y: cell.y }, seed: deriveSeed(useed, 'site', cell.x, cell.y), size: SITE_SIZE,
    nodes: {}, structures: {}, creatures: {}, groundItems: {}, regions: [], deposits: {}, explored: [], spawn: { x: SITE_SIZE / 2, y: 0, z: SITE_SIZE / 2 }, settlements: [],
  };
  state.sites[site.id] = site;
  site.spawn = chooseSpawn(ctx, site);
  site.regions = initRegions(ctx, site);
  if (!opts.noSettlement) {
    const spot = findSettlementSpot(ctx, site, site.spawn.x, site.spawn.z, 90, 210);
    if (spot) createSettlement(ctx, site.id, spot);
  }
  state.history.push({ t: state.meta.time, day: 0, kind: 'world', text: 'hist.world', data: { name: state.meta.name }, importance: 1 });
  return state;
}
