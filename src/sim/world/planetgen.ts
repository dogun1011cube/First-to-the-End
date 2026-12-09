/**
 * SYSTEM 61 — Procedural planet generation (physical parameters + coarse climate grid).
 * The coarse grid (CELLS_X × CELLS_Y lat/long cells) drives planet-scale climate, population and
 * colonization. Any cell can be instanced as a detailed playable Site (see terrain.ts).
 */
import { Rng, deriveSeed, makeName } from '../../core/rng';
import { SimplexNoise } from '../../core/noise';
import { clamp, smoothstep } from '../../core/math';

export const CELLS_X = 24;
export const CELLS_Y = 12;

export type PlanetClass = 'terran' | 'ocean' | 'desert' | 'ice' | 'volcanic' | 'barren' | 'toxic' | 'gas_giant' | 'jungle';

export interface PlanetPhysical {
  seed: number;
  name: string;
  class: PlanetClass;
  radius: number; // km
  mass: number; // earth masses
  gravity: number; // g
  rotationHours: number;
  axialTilt: number; // degrees
  orbitAU: number;
  yearDays: number; // local days per orbit (game days)
  starLuminosity: number; // solar units
  pressure: number; // atm
  o2: number; // fraction
  co2: number; // fraction
  n2: number;
  toxic: number; // 0..1 toxic gas fraction (abstract)
  waterCoverage: number; // 0..1
  meanTemp: number; // °C
  magneticField: number; // 0..1
  radiation: number; // surface radiation index 0..1
  volcanism: number; // 0..1
  habitability: number; // 0..1
  breathable: boolean;
}

export interface PlanetCell {
  x: number;
  y: number;
  lat: number; // -90..90
  elevation: number; // -1..1 (0 = sea level)
  temp: number; // mean annual °C
  moisture: number; // 0..1
  biome: string;
  land: boolean;
}

/** Equilibrium-temperature style estimate with greenhouse term (gameplay approximation). */
export function estimateMeanTemp(luminosity: number, orbitAU: number, pressure: number, co2: number, albedo = 0.3): number {
  const teq = 278.6 * Math.pow(luminosity, 0.25) * Math.pow(1 - albedo, 0.25) / Math.sqrt(Math.max(0.05, orbitAU));
  const greenhouse = 33 * Math.min(4, Math.log1p(pressure * (1 + co2 * 60)) / Math.log1p(1.0004));
  return teq - 273.15 + greenhouse;
}

export function computeHabitability(p: Pick<PlanetPhysical, 'meanTemp' | 'pressure' | 'o2' | 'gravity' | 'waterCoverage' | 'toxic' | 'radiation'>): number {
  const t = 1 - smoothstep(12, 45, Math.abs(p.meanTemp - 14));
  const pr = 1 - smoothstep(0.4, 2.5, Math.abs(p.pressure - 1));
  const o = smoothstep(0.08, 0.18, p.o2) * (1 - smoothstep(0.35, 0.5, p.o2));
  const g = 1 - smoothstep(0.35, 1.2, Math.abs(p.gravity - 1));
  const w = smoothstep(0.05, 0.3, p.waterCoverage) * (1 - smoothstep(0.92, 1, p.waterCoverage));
  return clamp(t * 0.3 + pr * 0.15 + o * 0.2 + g * 0.1 + w * 0.15 + (1 - p.toxic) * 0.05 + (1 - p.radiation) * 0.05, 0, 1);
}

export interface PlanetGenOptions {
  orbitAU?: number;
  starLuminosity?: number;
  forceClass?: PlanetClass;
  /** Universe-level physical constant multipliers (SYSTEM 81). */
  constants?: Record<string, number>;
}

export function generatePlanet(seed: number, opts: PlanetGenOptions = {}): PlanetPhysical {
  const rng = new Rng(seed);
  const lum = opts.starLuminosity ?? rng.range(0.4, 2.2);
  const orbit = opts.orbitAU ?? rng.range(0.3, 4);
  const gConst = opts.constants?.gravity ?? 1;
  let radius = rng.range(2500, 9500);
  let massDensity = rng.range(0.7, 1.15);
  let pressure = Math.pow(rng.next(), 2) * 3;
  let o2 = 0;
  let co2 = rng.range(0, 0.3);
  let toxic = rng.next() < 0.25 ? rng.range(0.2, 0.9) : rng.range(0, 0.1);
  let water = rng.next();
  let volcanism = Math.pow(rng.next(), 2);
  const magnetic = rng.range(0, 1);
  let cls: PlanetClass = 'barren';
  if (opts.forceClass === 'gas_giant' || (!opts.forceClass && rng.next() < 0.18 && orbit > 1.5)) {
    radius = rng.range(24000, 70000);
    massDensity = rng.range(0.2, 0.35);
    pressure = 100;
    cls = 'gas_giant';
  }
  const mass = Math.pow(radius / 6371, 3) * massDensity;
  const gravity = (mass / Math.pow(radius / 6371, 2)) * gConst;
  if (radius < 3500 && cls !== 'gas_giant') pressure *= 0.2; // small worlds lose atmosphere
  let meanTemp = estimateMeanTemp(lum, orbit, pressure, co2);
  if (cls !== 'gas_giant') {
    if (opts.forceClass) cls = opts.forceClass;
    else if (pressure < 0.05) cls = 'barren';
    else if (volcanism > 0.75) cls = 'volcanic';
    else if (toxic > 0.5) cls = 'toxic';
    else if (meanTemp < -25) cls = 'ice';
    else if (meanTemp > 55) cls = 'desert';
    else if (water > 0.85) cls = 'ocean';
    else if (meanTemp > 24 && water > 0.5) cls = 'jungle';
    else if (water < 0.2) cls = 'desert';
    else cls = 'terran';
  }
  // Forced/terran classes get a plausible, life-bearing atmosphere.
  if (cls === 'terran' || cls === 'ocean' || cls === 'jungle') {
    pressure = rng.range(0.8, 1.3);
    o2 = rng.range(0.17, 0.25);
    co2 = rng.range(0.0003, 0.004);
    toxic = rng.range(0, 0.03);
    water = cls === 'ocean' ? rng.range(0.85, 0.95) : cls === 'jungle' ? rng.range(0.55, 0.75) : rng.range(0.45, 0.72);
    volcanism = Math.min(volcanism, 0.5);
    // Solve orbit so the world is temperate when forced.
    if (opts.forceClass) {
      const target = cls === 'jungle' ? 24 : 14;
      let lo = 0.2, hi = 5;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (estimateMeanTemp(lum, mid, pressure, co2) > target) lo = mid;
        else hi = mid;
      }
      return finish({ orbit: (lo + hi) / 2 });
    }
  } else if (cls === 'desert') water = Math.min(water, 0.15);
  else if (cls === 'ice') water = Math.max(water, 0.3);
  else if (cls === 'barren') { water = Math.min(water, 0.05); pressure = Math.min(pressure, 0.05); }
  return finish({ orbit });

  function finish(o: { orbit: number }): PlanetPhysical {
    meanTemp = estimateMeanTemp(lum, o.orbit, pressure, co2);
    const radiation = clamp((1 - magnetic) * 0.6 + (pressure < 0.3 ? 0.4 : 0) - pressure * 0.05, 0, 1);
    const yearDays = Math.max(4, Math.round(32 * Math.pow(o.orbit, 1.5) / Math.sqrt(Math.max(0.2, lum))));
    const base = {
      seed, name: makeName(Rng.fromParts(seed, 'name'), 2, 3), class: cls, radius, mass, gravity,
      rotationHours: rng.range(10, 40), axialTilt: rng.range(0, 35), orbitAU: o.orbit, yearDays, starLuminosity: lum,
      pressure, o2, co2, n2: Math.max(0, 1 - o2 - co2 - toxic), toxic, waterCoverage: water, meanTemp, magneticField: magnetic,
      radiation, volcanism,
    };
    const habitability = cls === 'gas_giant' ? 0 : computeHabitability(base);
    return { ...base, habitability, breathable: o2 > 0.15 && o2 < 0.4 && toxic < 0.08 && pressure > 0.5 && pressure < 3 };
  }
}

/** Classify a coarse cell into a biome id (content ids; falls back gracefully). */
export function classifyBiome(elevation: number, temp: number, moisture: number, volcanic: number): string {
  if (elevation < 0) return 'ocean';
  if (elevation < 0.03) return temp > 0 ? 'beach' : 'tundra';
  if (volcanic > 0.8) return 'volcanic';
  if (elevation > 0.62) return temp < -8 ? 'snow' : 'mountain';
  if (temp < -18) return 'snow';
  if (temp < -5) return 'tundra';
  if (temp < 4) return 'taiga';
  if (temp > 22) {
    if (moisture < 0.22) return 'desert';
    if (moisture < 0.5) return 'savanna';
    return 'jungle';
  }
  if (moisture < 0.18) return 'desert';
  if (moisture > 0.82) return 'swamp';
  if (moisture > 0.52) return 'forest';
  return 'grassland';
}

export function generateCells(p: PlanetPhysical, deltas: Record<string, number> = {}): PlanetCell[] {
  const n = new SimplexNoise(deriveSeed(p.seed, 'cells'));
  const cells: PlanetCell[] = [];
  const tempOffset = deltas.tempOffset ?? 0;
  const waterLevel = (p.waterCoverage - 0.5) * 0.9 + (deltas.seaLevel ?? 0);
  for (let y = 0; y < CELLS_Y; y++) {
    for (let x = 0; x < CELLS_X; x++) {
      const lat = 90 - (y + 0.5) * (180 / CELLS_Y);
      const lon = (x / CELLS_X) * Math.PI * 2;
      // Sample noise on a cylinder so longitude wraps seamlessly.
      const cx = Math.cos(lon) * 1.6, cz = Math.sin(lon) * 1.6, cy = lat / 45;
      const e = n.fbm3(cx, cy, cz, 5) * 0.9 + n.noise3(cx * 3, cy * 3, cz * 3) * 0.15 - waterLevel;
      const elevation = clamp(e, -1, 1);
      const latFactor = Math.cos((lat * Math.PI) / 180);
      const temp = p.meanTemp + tempOffset + (latFactor - 0.64) * 55 - Math.max(0, elevation) * 30 + n.noise3(cx + 9, cy, cz) * 4;
      const moisture = clamp(0.5 + n.fbm3(cx + 20, cy + 3, cz, 3) * 0.5 + (p.waterCoverage - 0.5) * 0.4 - Math.max(0, elevation) * 0.2, 0, 1);
      const volcanic = clamp(p.volcanism * 1.2 + n.noise3(cx * 2 + 40, cy * 2, cz * 2) * 0.5 - 0.3, 0, 1);
      const biome = p.class === 'gas_giant' ? 'ocean' : classifyBiome(elevation, temp, moisture, volcanic);
      cells.push({ x, y, lat, elevation, temp, moisture, biome, land: elevation >= 0 });
    }
  }
  return cells;
}

/** Find a temperate land cell suitable for a first landing site. */
export function pickLandingCell(cells: PlanetCell[]): PlanetCell {
  let best = cells[0]!;
  let bestScore = -Infinity;
  for (const c of cells) {
    if (!c.land) continue;
    const score = -Math.abs(c.temp - 15) - Math.abs(c.moisture - 0.55) * 20 - Math.abs(c.elevation - 0.25) * 10 + (c.biome === 'grassland' || c.biome === 'forest' ? 15 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/** Search seeds deterministically for a habitable home world. */
export function generateHomePlanet(universeSeed: number): PlanetPhysical {
  return generatePlanet(deriveSeed(universeSeed, 'home-planet'), { forceClass: 'terran', starLuminosity: 1, orbitAU: 1 });
}
