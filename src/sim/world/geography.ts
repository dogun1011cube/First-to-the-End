/**
 * SYSTEM: multiscale world generation, levels 1–3 (planetary geography → continents → climate/biomes).
 *
 * The planet is a ring of columns (x wraps). Every column gets a coherent elevation, temperature,
 * moisture and biome by layering:
 *   1. Planetary: continentalness from very low-frequency periodic noise (oceans vs continents,
 *      plus volcanic island chains) and climate belts (a cosine temperature pattern around the ring).
 *   2. Continental: mountain ranges (ridged noise, masked to continental interiors), hills, detail.
 *   3. Regional climate: temperature lapse with altitude; moisture carried from oceans by prevailing
 *      winds with distance decay and orographic rain shadows behind mountains.
 *   4. Biomes: Whittaker-style envelopes from content data + special rules (ocean, beach, alpine,
 *      volcanic hotspots), then rivers and lakes filled in basins with enough catchment rainfall.
 * Everything is a pure function of (seed, planet params) so seeds are shareable.
 */
import { SimplexNoise } from '../../core/noise';
import { deriveSeed, hash2 } from '../../core/rng';
import { clamp, smoothstep } from '../../core/math';
import type { BiomeDef } from '../content/types';
import { SEA_LEVEL, WORLD_HEIGHT } from './constants';

export interface PlanetParams {
  width: number;
  seaLevel: number;
  /** Mean annual temperature at sea level (°C). */
  baseTemp: number;
  /** Amplitude of the climate belts (°C). */
  tempAmp: number;
  /** Ocean bias: positive = more ocean. */
  ocean: number;
  mountains: number;
  roughness: number;
  /** Physics gravity multiplier (1 = home world). */
  gravity: number;
  /** 0 = vacuum, 1 = breathable. */
  atmosphere: number;
  /** Empty space (an orbital station): no ground, no water, no caves. */
  void?: boolean;
  /** NPC villages to place (worlds created before villages existed have none). */
  villages?: number;
}

export function homePlanetParams(width: number): PlanetParams {
  return { width, seaLevel: SEA_LEVEL, baseTemp: 15, tempAmp: 22, ocean: -0.3, mountains: 1, roughness: 1, gravity: 1, atmosphere: 1 };
}

export interface RiverInfo {
  x0: number;
  x1: number;
  level: number;
  kind: 'river' | 'lake' | 'pond';
}

export interface Geography {
  params: PlanetParams;
  /** Planet id (content `planets`) this geography belongs to. */
  location: string;
  width: number;
  /** y of the first ground tile in each column. */
  surface: Int16Array;
  /** y of the water surface (ocean, lake, river) or NO_WATER. Water fills [water, surface). */
  water: Int16Array;
  temp: Float32Array;
  moist: Float32Array;
  continent: Float32Array;
  biome: Uint8Array;
  biomes: BiomeDef[];
  rivers: RiverInfo[];
  spawnX: number;
}

export const NO_WATER = 32767;

function circle(width: number, x: number, wavelength: number): [number, number] {
  const a = (x / width) * Math.PI * 2;
  const r = width / (Math.PI * 2 * wavelength);
  return [Math.cos(a) * r, Math.sin(a) * r];
}

export interface GeographyOptions {
  /** Planet id, kept on the result (ore rules and structures depend on it). Default 'home'. */
  location?: string;
  /** Biomes preferred for the spawn / landing column. */
  landing?: string[];
}

/** Empty space: every column open down to the bottom of the world. */
function voidGeography(params: PlanetParams, biomeDefs: BiomeDef[], location: string): Geography {
  const W = params.width;
  return {
    params, location, width: W, surface: new Int16Array(W).fill(WORLD_HEIGHT), water: new Int16Array(W).fill(NO_WATER),
    temp: new Float32Array(W).fill(params.baseTemp), moist: new Float32Array(W), continent: new Float32Array(W),
    biome: new Uint8Array(W), biomes: biomeDefs, rivers: [], spawnX: Math.floor(W / 2),
  };
}

export function generateGeography(seed: string, params: PlanetParams, biomeDefs: BiomeDef[], opts: GeographyOptions = {}): Geography {
  const location = opts.location ?? 'home';
  if (params.void) return voidGeography(params, biomeDefs, location);
  const W = params.width;
  const s = (k: string) => new SimplexNoise(deriveSeed(seed, 'geo', k));
  const nCont = s('continent'), nMount = s('mount'), nMask = s('mask'), nHill = s('hill'), nDetail = s('detail');
  const nTemp = s('temp'), nMoist = s('moist'), nWind = s('wind'), nHot = s('hotspot'), nIsle = s('isle');
  const sea = params.seaLevel;

  const HOT = 0.5;
  const isHot = (x: number) => hot[x]! > HOT && continent[x]! > 0.08;
  const continent = new Float32Array(W);
  const elev = new Float32Array(W); // tiles above sea level (negative = ocean depth)
  const hot = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const [a, b] = circle(W, x, Math.max(900, W / 2.6));
    let c = nCont.fbm2(a, b, 4) * 1.7 - params.ocean;
    const [ia, ib] = circle(W, x, 140);
    const isle = nIsle.ridged2(ia, ib, 2);
    // Island chains rise in open ocean.
    if (c < -0.12 && isle > 0.78) c = Math.max(c, (isle - 0.78) * 4 - 0.02);
    continent[x] = c;
    const [ma, mb] = circle(W, x, 520);
    const [ka, kb] = circle(W, x, 1400);
    const mask = smoothstep(0.0, 0.45, nMask.fbm2(ka, kb, 2) + c * 0.6);
    const ridge = nMount.ridged2(ma, mb, 4);
    const [ha, hb] = circle(W, x, 110);
    const [da, db] = circle(W, x, 22);
    const hills = nHill.fbm2(ha, hb, 3);
    const detail = nDetail.fbm2(da, db, 2);
    let e: number;
    if (c >= 0) {
      const land = smoothstep(0, 0.35, c);
      e = 2 + land * 22 + mask * Math.pow(ridge, 1.6) * 150 * params.mountains + hills * 16 * params.roughness * (0.4 + land) + detail * 3 * params.roughness;
    } else {
      const depth = smoothstep(0, 0.5, -c);
      e = -4 - depth * 90 + detail * 3 + hills * 4;
    }
    elev[x] = e;
    const [pa, pb] = circle(W, x, 700);
    hot[x] = nHot.fbm2(pa, pb, 3);
  }
  // Volcanic hotspots build broad cones.
  for (let x = 0; x < W; x++) if (isHot(x)) elev[x] = elev[x]! + smoothstep(HOT, HOT + 0.2, hot[x]!) * 70;

  const surface = new Int16Array(W);
  for (let x = 0; x < W; x++) surface[x] = clamp(Math.round(sea - elev[x]!), 90, 700);
  erode(surface, W);

  // Temperature: climate belts around the ring, altitude lapse rate, regional noise.
  const temp = new Float32Array(W);
  const phase = hash2(deriveSeed(seed, 'phase'), 1, 2) * Math.PI * 2;
  for (let x = 0; x < W; x++) {
    const [a, b] = circle(W, x, 1100);
    const belt = Math.cos((x / W) * Math.PI * 4 + phase);
    const above = Math.max(0, sea - surface[x]!);
    temp[x] = params.baseTemp + belt * params.tempAmp * 0.5 + nTemp.fbm2(a, b, 3) * 9 - above * 0.17 + (isHot(x) ? 18 : 0);
  }

  // Moisture: two wind sweeps (east and west) blended by a slow wind-regime noise.
  const sweep = (dir: 1 | -1): Float32Array => {
    const out = new Float32Array(W);
    let m = 1;
    let start = 0;
    for (let x = 0; x < W; x++) if (elev[x]! < 0) { start = x; break; }
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < W; i++) {
        const x = (((start + dir * i) % W) + W) % W;
        const prev = (((x - dir) % W) + W) % W;
        if (elev[x]! < 0) {
          m = Math.min(1, m + 0.05);
          out[x] = m;
          continue;
        }
        const rise = Math.max(0, surface[prev]! - surface[x]!);
        const rain = Math.min(m, m * rise * 0.006);
        m = Math.max(0, m - rain * 0.6) * 0.99972;
        if (pass === 1) out[x] = 0.1 + m * 0.85 + rain * 12;
      }
    }
    return out;
  };
  const east = sweep(1), west = sweep(-1);
  const moist = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const [a, b] = circle(W, x, 1600);
    const w = smoothstep(-0.3, 0.3, nWind.fbm2(a, b, 2));
    const [ma, mb] = circle(W, x, 300);
    moist[x] = clamp(east[x]! * w + west[x]! * (1 - w) + nMoist.fbm2(ma, mb, 3) * 0.22 - (temp[x]! > 30 ? (temp[x]! - 30) * 0.012 : 0), 0, 1);
  }

  // Rivers: carve channels in wet lowlands before biome classification.
  const water = new Int16Array(W).fill(NO_WATER);
  const rivers: RiverInfo[] = [];
  const rseed = deriveSeed(seed, 'river');
  for (let x = 0; x < W; x += 1) {
    if (hash2(rseed, x, 0) > 0.004 || moist[x]! < 0.42 || elev[x]! < 4 || elev[x]! > 60 || temp[x]! < -3) continue;
    const width = 6 + Math.floor(hash2(rseed, x, 1) * 10);
    if (x + width + 4 >= W) continue;
    let flat = true;
    for (let i = -3; i < width + 3; i++) if (Math.abs(surface[(x + i) % W]! - surface[x]!) > 5) flat = false;
    if (!flat) continue;
    const depth = 3 + Math.floor(hash2(rseed, x, 2) * 4 + moist[x]! * 3);
    const bank = Math.max(surface[x]!, surface[(x + width - 1) % W]!);
    for (let i = 0; i < width; i++) {
      const t = (i + 0.5) / width;
      const profile = Math.sin(t * Math.PI);
      const xi = (x + i) % W;
      surface[xi] = Math.max(surface[xi]!, Math.round(bank + 1 + profile * depth));
      water[xi] = bank + 1;
    }
    rivers.push({ x0: x, x1: x + width - 1, level: bank + 1, kind: 'river' });
    x += width + 40;
  }

  // Lakes: fill local basins whose catchment is wet enough.
  for (let x = 1; x < W - 1; x++) {
    if (water[x] !== NO_WATER || elev[x]! < 0) continue;
    if (!(surface[x]! > surface[x - 1]! || surface[x]! > surface[x + 1]!)) continue;
    // Find basin bounds: walk outward while ground is lower than the rim.
    let l = x, r = x;
    while (l > 1 && surface[l - 1]! >= surface[l]!) l--;
    while (r < W - 2 && surface[r + 1]! >= surface[r]!) r++;
    // Climb to rims.
    let lr = l, rr = r;
    while (lr > 1 && surface[lr - 1]! <= surface[lr]! && x - lr < 160) lr--;
    while (rr < W - 2 && surface[rr + 1]! <= surface[rr]! && rr - x < 160) rr++;
    const rim = Math.max(surface[lr]!, surface[rr]!) + 0; // lower rim = higher y
    const level = Math.min(rim, surface[x]! - 1);
    if (level >= surface[x]! - 1) continue;
    let catchRain = 0, width = 0, ocean = false;
    for (let i = lr; i <= rr; i++) {
      catchRain += moist[i]!;
      if (surface[i]! > level) width++;
      if (elev[i]! < 0) ocean = true;
    }
    const depth = surface[x]! - level;
    if (ocean || width < 3 || width > 140 || depth < 2) continue;
    if (catchRain / Math.max(1, rr - lr) < 0.38 || temp[x]! > 34) continue;
    for (let i = lr; i <= rr; i++) if (surface[i]! > level && water[i] === NO_WATER) water[i] = level;
    rivers.push({ x0: lr, x1: rr, level, kind: width > 30 ? 'lake' : 'pond' });
    x = rr;
  }

  // Ocean water and biome classification.
  const biome = new Uint8Array(W);
  const idx = new Map(biomeDefs.map((b, i) => [b.id, i] as const));
  const regular = biomeDefs.filter((b) => !b.special);
  const special = (k: string) => idx.get(biomeDefs.find((b) => b.special === k)?.id ?? '') ?? 0;
  const oceanB = special('ocean'), beachB = special('beach'), mountB = special('mountain'), volcB = special('volcanic');
  const snowB = idx.get('snow');
  const coastDist = new Int32Array(W).fill(1 << 20);
  for (let pass = 0; pass < 2; pass++) {
    let d = 1 << 20;
    for (let i = 0; i < W * 2; i++) {
      const x = pass === 0 ? i % W : (W * 2 - 1 - i) % W;
      d = elev[x]! < 0 ? 0 : d + 1;
      if (i >= W) coastDist[x] = Math.min(coastDist[x]!, d);
    }
  }
  for (let x = 0; x < W; x++) {
    if (surface[x]! > sea) water[x] = Math.min(water[x]!, sea);
    const t = temp[x]!, m = moist[x]!;
    let b: number;
    if (surface[x]! >= sea + 3 && elev[x]! < 0) b = oceanB;
    else if (coastDist[x]! < 26 && elev[x]! < 10) b = beachB;
    else if (isHot(x)) b = volcB;
    else if (elev[x]! > 95) b = t < -10 && snowB !== undefined ? snowB : mountB;
    else {
      let best = 0, bestScore = -Infinity;
      for (const def of regular) {
        const ct = (def.temp[0] + def.temp[1]) / 2, cm = (def.moisture[0] + def.moisture[1]) / 2;
        const inside = t >= def.temp[0] && t <= def.temp[1] && m >= def.moisture[0] && m <= def.moisture[1];
        const score = (inside ? 100 : 0) - Math.abs(t - ct) / Math.max(1, def.temp[1] - def.temp[0]) - Math.abs(m - cm) / Math.max(0.05, def.moisture[1] - def.moisture[0]);
        if (score > bestScore) { bestScore = score; best = idx.get(def.id)!; }
      }
      b = best;
    }
    biome[x] = b;
  }

  // Spawn: a temperate, dry-land column far enough from water with gentle slope.
  const prefer = new Set(opts.landing ?? ['grassland', 'forest', 'savanna']);
  let spawnX = Math.floor(W / 2);
  const startX = Math.floor(hash2(deriveSeed(seed, 'spawn'), 3, 4) * W);
  for (let i = 0; i < W; i++) {
    const x = (startX + i) % W;
    const id = biomeDefs[biome[x]!]!.id;
    if (!prefer.has(id) || water[x] !== NO_WATER) continue;
    let ok = true;
    for (let k = -6; k <= 6; k++) {
      const xx = (x + k + W) % W;
      if (water[xx] !== NO_WATER || Math.abs(surface[xx]! - surface[x]!) > 3) ok = false;
    }
    if (ok) { spawnX = x; break; }
  }

  return { params, location, width: W, surface, water, temp, moist, continent, biome, biomes: biomeDefs, rivers, spawnX };
}

/**
 * Natural erosion (talus): no column may stand more than MAX_SLOPE tiles above a neighbour.
 * Peaks are cut down (material sheds into valleys), leaving climbable but varied slopes; a few
 * cliffs survive where the ridge noise is very sharp.
 */
function erode(surface: Int16Array, W: number): void {
  const MAX_SLOPE = 3;
  for (let iter = 0; iter < 3; iter++) {
    for (let i = 0; i < W * 2; i++) {
      const x = i % W, p = (x - 1 + W) % W;
      // Higher ground = smaller y. Cut the higher of the pair down to within MAX_SLOPE.
      if (surface[p]! - surface[x]! > MAX_SLOPE) surface[x] = surface[p]! - MAX_SLOPE;
    }
    for (let i = W * 2; i > 0; i--) {
      const x = i % W, n = (x + 1) % W;
      if (surface[n]! - surface[x]! > MAX_SLOPE) surface[x] = surface[n]! - MAX_SLOPE;
    }
  }
}

export function biomeAt(g: Geography, x: number): BiomeDef {
  const W = g.width;
  return g.biomes[g.biome[((x % W) + W) % W]!]!;
}

/** Ambient temperature at a tile: column climate, altitude, depth (geothermal) and caves. */
export function baseTemperatureAt(g: Geography, x: number, y: number): number {
  const W = g.width;
  const xi = ((Math.floor(x) % W) + W) % W;
  const surf = g.surface[xi]!;
  const t = g.temp[xi]!;
  if (y < surf) return t - Math.max(0, surf - y) * 0.05;
  const depth = y - surf;
  // Underground converges to a stable ~12°C, then geothermal warming deeper down.
  const stable = 12 + (t - 12) * Math.exp(-depth / 25);
  return stable + Math.max(0, y - 600) * 0.11;
}
