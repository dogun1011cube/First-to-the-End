/**
 * Site terrain (SYSTEM 4 world generation, 48 geology).
 * A deterministic heightfield with continents, ridged mountains, hills, river channels and lake basins,
 * plus biome, climate, geology and mineral-deposit fields. Everything derives from the site seed and
 * the planet cell parameters, so revisiting a site regenerates identical terrain.
 */
import { SimplexNoise } from '../../core/noise';
import { deriveSeed } from '../../core/rng';
import { clamp, lerp, smoothstep } from '../../core/math';

export const SEA_LEVEL = 0;
export const CHUNK = 32;

export interface SiteParams {
  seed: number;
  size: number;
  baseTemp: number; // cell mean annual temperature
  baseMoisture: number;
  elevation: number; // cell elevation -1..1 (biases land/sea)
  volcanism: number;
  gravity: number;
  mountainness: number;
}

export type RockType = 'igneous' | 'sedimentary' | 'metamorphic' | 'volcanic';

export const MINERALS = ['coal', 'iron_ore', 'copper_ore', 'tin_ore', 'gold_ore', 'quartz', 'sulfur', 'titanium_ore', 'uranium_ore', 'oil'] as const;
export type Mineral = (typeof MINERALS)[number];

const MINERAL_ROCK: Record<Mineral, RockType[]> = {
  coal: ['sedimentary'],
  iron_ore: ['igneous', 'metamorphic'],
  copper_ore: ['igneous', 'sedimentary'],
  tin_ore: ['igneous'],
  gold_ore: ['metamorphic', 'igneous'],
  quartz: ['metamorphic', 'igneous'],
  sulfur: ['volcanic'],
  titanium_ore: ['metamorphic'],
  uranium_ore: ['igneous'],
  oil: ['sedimentary'],
};

/** Node defs whose spawn density is boosted by an underlying deposit. */
export const NODE_MINERAL: Record<string, Mineral> = {
  coal_seam: 'coal', iron_vein: 'iron_ore', copper_vein: 'copper_ore', tin_vein: 'tin_ore', gold_vein: 'gold_ore',
  quartz_cluster: 'quartz', sulfur_vent: 'sulfur', titanium_vein: 'titanium_ore', uranium_vein: 'uranium_ore',
};

export class TerrainSampler {
  readonly p: SiteParams;
  private nCont: SimplexNoise;
  private nMount: SimplexNoise;
  private nHill: SimplexNoise;
  private nRiver: SimplexNoise;
  private nLake: SimplexNoise;
  private nClim: SimplexNoise;
  private nGeo: SimplexNoise;
  private nMin: SimplexNoise[];
  private landBias: number;

  constructor(p: SiteParams) {
    this.p = p;
    const s = p.seed;
    this.nCont = new SimplexNoise(deriveSeed(s, 'cont'));
    this.nMount = new SimplexNoise(deriveSeed(s, 'mount'));
    this.nHill = new SimplexNoise(deriveSeed(s, 'hill'));
    this.nRiver = new SimplexNoise(deriveSeed(s, 'river'));
    this.nLake = new SimplexNoise(deriveSeed(s, 'lake'));
    this.nClim = new SimplexNoise(deriveSeed(s, 'clim'));
    this.nGeo = new SimplexNoise(deriveSeed(s, 'geo'));
    this.nMin = MINERALS.map((m) => new SimplexNoise(deriveSeed(s, 'min', m)));
    this.landBias = clamp(p.elevation * 0.9 - 0.12, -0.6, 0.6);
  }

  /** Continental base in roughly [-1, 1]; < 0 tends to ocean. */
  continent(x: number, z: number): number {
    return this.nCont.fbm2(x / 650, z / 650, 4) * 0.8 + this.landBias + 0.1;
  }

  /** River channel factor 0..1 (1 = river center). */
  river(x: number, z: number): number {
    const warp = this.nRiver.noise2(x / 300 + 11, z / 300) * 60;
    const r = Math.abs(this.nRiver.fbm2((x + warp) / 380, (z - warp) / 380, 3));
    return 1 - smoothstep(0.018, 0.055, r);
  }

  lake(x: number, z: number): number {
    return smoothstep(0.55, 0.75, this.nLake.fbm2(x / 260 + 5, z / 260 - 3, 3));
  }

  height(x: number, z: number): number {
    const c = this.continent(x, z);
    // Ocean floor below 0, land rising with continent value.
    let h = c < 0 ? c * 40 : c * 22;
    const landMask = smoothstep(-0.05, 0.25, c);
    const mountMask = smoothstep(0.2, 0.65, this.nMount.fbm2(x / 900 + 3, z / 900 - 7, 3) * 0.5 + 0.5 + (this.p.mountainness - 0.5) * 0.6);
    h += landMask * mountMask * this.nMount.ridged2(x / 260, z / 260, 5) * 125;
    h += landMask * this.nHill.fbm2(x / 90, z / 90, 4) * 7;
    h += this.nHill.noise2(x / 18, z / 18) * 0.7;
    if (h > -2) {
      const lowland = 1 - smoothstep(14, 48, h);
      const r = this.river(x, z);
      if (r > 0) h = lerp(h, lowland > 0.05 ? -1.6 : h - 6 * r, r * Math.max(lowland, 0.35));
      const l = this.lake(x, z) * landMask;
      if (l > 0) h = lerp(h, -2.5, l * lowland);
    }
    return h;
  }

  isWater(x: number, z: number): boolean {
    return this.height(x, z) < SEA_LEVEL;
  }

  /** Salt water if part of the continental ocean, otherwise fresh (rivers and lakes). */
  waterKind(x: number, z: number): 'ocean' | 'fresh' | 'none' {
    const h = this.height(x, z);
    if (h >= SEA_LEVEL) return 'none';
    return this.continent(x, z) < 0.02 ? 'ocean' : 'fresh';
  }

  slope(x: number, z: number): number {
    const e = 1;
    const dx = this.height(x + e, z) - this.height(x - e, z);
    const dz = this.height(x, z + e) - this.height(x, z - e);
    return Math.sqrt(dx * dx + dz * dz) / (2 * e);
  }

  normal(x: number, z: number): [number, number, number] {
    const e = 1;
    const dx = this.height(x + e, z) - this.height(x - e, z);
    const dz = this.height(x, z + e) - this.height(x, z - e);
    const nx = -dx, ny = 2 * e, nz = -dz;
    const l = Math.hypot(nx, ny, nz);
    return [nx / l, ny / l, nz / l];
  }

  /** Mean annual temperature at a point (°C), before weather and seasons. */
  temperature(x: number, z: number, h = this.height(x, z)): number {
    return this.p.baseTemp + this.nClim.fbm2(x / 420, z / 420, 2) * 7 - Math.max(0, h) * 0.12;
  }

  moisture(x: number, z: number, h = this.height(x, z)): number {
    const nearWater = Math.max(this.river(x, z) * 0.6, this.lake(x, z) * 0.5);
    return clamp(this.p.baseMoisture + this.nClim.fbm2(x / 300 + 40, z / 300, 3) * 0.42 + nearWater * 0.25 - Math.max(0, h - 60) * 0.002, 0, 1);
  }

  biome(x: number, z: number, h = this.height(x, z)): string {
    if (h < SEA_LEVEL) return 'ocean';
    const c = this.continent(x, z);
    const t = this.temperature(x, z, h);
    if (h < 1.6 && c < 0.12) return t > 2 ? 'beach' : 'tundra';
    if (this.p.volcanism > 0.55 && this.nGeo.noise2(x / 350 + 70, z / 350) > 1.15 - this.p.volcanism) return 'volcanic';
    if (h > 78) return t < -6 ? 'snow' : 'mountain';
    const m = this.moisture(x, z, h);
    if (t < -16) return 'snow';
    if (t < -5) return 'tundra';
    if (t < 3) return 'taiga';
    if (t > 22) return m < 0.22 ? 'desert' : m < 0.48 ? 'savanna' : 'jungle';
    if (m < 0.16) return 'desert';
    if (m > 0.84) return 'swamp';
    if (m > 0.5) return 'forest';
    return 'grassland';
  }

  rock(x: number, z: number, h = this.height(x, z)): RockType {
    const g = this.nGeo.fbm2(x / 380, z / 380, 3);
    if (this.p.volcanism > 0.4 && g > 0.55 - this.p.volcanism * 0.3) return 'volcanic';
    if (h > 60) return g > 0 ? 'metamorphic' : 'igneous';
    if (h < 12) return g > -0.2 ? 'sedimentary' : 'igneous';
    return g > 0.25 ? 'metamorphic' : g < -0.25 ? 'igneous' : 'sedimentary';
  }

  /** Mineral richness 0..1 at a point (geology-constrained). */
  deposit(x: number, z: number, mineral: Mineral, rock = this.rock(x, z)): number {
    const i = MINERALS.indexOf(mineral);
    if (i < 0) return 0;
    const fits = MINERAL_ROCK[mineral].includes(rock) ? 1 : 0.15;
    const v = this.nMin[i]!.fbm2(x / 140, z / 140, 3);
    return smoothstep(0.35, 0.8, v) * fits;
  }

  deposits(x: number, z: number): Array<{ mineral: Mineral; richness: number }> {
    const rock = this.rock(x, z);
    return MINERALS.map((m) => ({ mineral: m, richness: this.deposit(x, z, m, rock) })).filter((d) => d.richness > 0.02).sort((a, b) => b.richness - a.richness);
  }

  /** Height grid for a chunk with optional step (LOD). Returns (n+1)^2 samples. */
  chunkHeights(cx: number, cz: number, step = 1): Float32Array {
    const n = CHUNK / step;
    const out = new Float32Array((n + 1) * (n + 1));
    const ox = cx * CHUNK, oz = cz * CHUNK;
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) out[j * (n + 1) + i] = this.height(ox + i * step, oz + j * step);
    return out;
  }
}
