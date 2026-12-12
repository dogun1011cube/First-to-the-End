/**
 * Time of day, seasons and weather.
 *
 * The planet ring is divided into weather zones (WEATHER_ZONE tiles wide). Each active zone runs
 * a Markov process whose transition weights come from the zone's climate (temperature, moisture,
 * biome) and the season. Precipitation falls as snow where it is freezing. Weather feeds survival
 * (temperature, wetness), farming (rain), rendering (rain/snow particles, fog, clouds, lightning)
 * and later power (solar/wind).
 */
import { clamp } from '../../core/math';
import { ext, type SimContext } from '../context';
import { DAY, SEASON_DAYS, YEAR_DAYS } from '../state';
import { baseTemperatureAt } from './geography';

export type WeatherKind = 'clear' | 'cloudy' | 'rain' | 'storm' | 'snow' | 'fog' | 'heatwave' | 'sandstorm' | 'blizzard';

export interface WeatherDef {
  temp: number; // offset °C
  precip: number; // 0..1
  cloud: number; // 0..1
  wind: number; // m/s
  visibility: number; // 0..1
}

export const WEATHER: Record<WeatherKind, WeatherDef> = {
  clear: { temp: 1, precip: 0, cloud: 0.05, wind: 2, visibility: 1 },
  cloudy: { temp: -1, precip: 0, cloud: 0.7, wind: 4, visibility: 0.9 },
  rain: { temp: -3, precip: 0.6, cloud: 0.9, wind: 6, visibility: 0.7 },
  storm: { temp: -5, precip: 1, cloud: 1, wind: 14, visibility: 0.45 },
  snow: { temp: -5, precip: 0.6, cloud: 0.9, wind: 5, visibility: 0.6 },
  blizzard: { temp: -12, precip: 1, cloud: 1, wind: 18, visibility: 0.25 },
  fog: { temp: -1, precip: 0, cloud: 0.6, wind: 1, visibility: 0.35 },
  heatwave: { temp: 8, precip: 0, cloud: 0, wind: 2, visibility: 0.95 },
  sandstorm: { temp: 2, precip: 0, cloud: 0.4, wind: 16, visibility: 0.2 },
};

export const WEATHER_ZONE = 512;

export interface ZoneWeather {
  kind: WeatherKind;
  since: number;
  until: number;
  /** -1 (west) .. 1 (east). */
  windDir: number;
  /** Accumulated precipitation today (farming/water). */
  rainToday: number;
}

export function weatherStore(ctx: SimContext): Record<string, ZoneWeather> {
  return ext(ctx, 'weather', () => ({}) as Record<string, ZoneWeather>);
}

export function zoneOf(ctx: SimContext, x: number): number {
  return Math.floor(ctx.world.wrap(Math.floor(x)) / WEATHER_ZONE);
}

export function zoneWeather(ctx: SimContext, zone: number): ZoneWeather {
  const store = weatherStore(ctx);
  let w = store[zone];
  if (!w) {
    w = { kind: 'clear', since: ctx.now, until: ctx.now + DAY * 0.2, windDir: 1, rainToday: 0 };
    store[zone] = w;
  }
  return w;
}

export function weatherAt(ctx: SimContext, x: number): ZoneWeather {
  return zoneWeather(ctx, zoneOf(ctx, x));
}

export function dayFraction(time: number): number {
  return (((time % DAY) + DAY) % DAY) / DAY;
}

export function dayNumber(time: number): number {
  return Math.floor(time / DAY);
}

/** -1 (midnight) .. 1 (noon). Day starts at fraction 0 = midnight; sunrise ~0.25. */
export function sunElevation(time: number): number {
  return Math.sin(2 * Math.PI * (dayFraction(time) - 0.25));
}

/** Ambient daylight 0.06 (night) .. 1 (noon), as used by lighting and plants. */
export function daylight(time: number, cloud = 0): number {
  const s = sunElevation(time);
  const d = clamp((s + 0.18) / 0.5, 0, 1);
  return (0.06 + 0.94 * d * d * (3 - 2 * d)) * (1 - cloud * 0.35);
}

export function seasonOf(time: number): { season: number; year: number; yearFraction: number } {
  const d = dayNumber(time);
  return { season: Math.floor(d / SEASON_DAYS) % 4, year: Math.floor(d / YEAR_DAYS), yearFraction: (d % YEAR_DAYS) / YEAR_DAYS + dayFraction(time) / YEAR_DAYS };
}

export const SEASON_KEYS = ['spring', 'summer', 'autumn', 'winter'] as const;

/** Seasonal offset in °C; stronger in cold (high-latitude-like) climates. */
export function seasonalOffset(baseTemp: number, time: number): number {
  const amp = 3 + clamp((20 - baseTemp) * 0.18, 0, 7);
  const { yearFraction } = seasonOf(time);
  return amp * Math.sin(2 * Math.PI * (yearFraction - 0.125));
}

/** Planet-level warming/cooling from the climate system (greenhouse, terraforming). */
export function climateOffset(ctx: SimContext): number {
  return Number((ctx.state.ext.climate as { tempOffset?: number } | undefined)?.tempOffset ?? 0);
}

/** Air temperature at a tile: climate + altitude/depth + day/night + season + weather. */
export function localTemperature(ctx: SimContext, x: number, y: number, time = ctx.now): number {
  const g = ctx.world.geo;
  const base = baseTemperatureAt(g, x, y);
  const surf = ctx.world.surfaceY(x);
  const depth = y - surf;
  // Day/night, seasons and weather fade out underground.
  const exposure = depth < 4 ? 1 : depth > 40 ? 0 : 1 - (depth - 4) / 36;
  if (exposure <= 0) return base + climateOffset(ctx) * 0.3;
  const w = WEATHER[weatherAt(ctx, x).kind];
  const diurnal = 5 * sunElevation(time) * (1 - w.cloud * 0.6);
  return base + (diurnal + seasonalOffset(g.temp[Math.floor(x) & (g.width - 1)]!, time) + w.temp) * exposure + climateOffset(ctx);
}

export function windAt(ctx: SimContext, x: number): number {
  const w = weatherAt(ctx, x);
  const biome = ctx.world.biomeAt(x);
  return WEATHER[w.kind].wind * (biome.windiness ?? 1) * w.windDir;
}

/** Solar irradiance factor 0..1 (solar power, plant growth). */
export function sunlight(ctx: SimContext, x: number, time = ctx.now): number {
  // In orbit the sun never sets behind the ground, and nothing clouds it.
  if (ctx.world.geo.params.void) return 1;
  const w = WEATHER[weatherAt(ctx, x).kind];
  return clamp(sunElevation(time), 0, 1) * (1 - w.cloud * 0.75);
}

/** Effective precipitation kind at a position ('rain' | 'snow' | null). */
export function precipitationAt(ctx: SimContext, x: number, y: number): 'rain' | 'snow' | null {
  const w = weatherAt(ctx, x);
  if (WEATHER[w.kind].precip <= 0) return null;
  if (w.kind === 'snow' || w.kind === 'blizzard') return 'snow';
  return localTemperature(ctx, x, y) < 0.5 ? 'snow' : 'rain';
}

function nextWeather(ctx: SimContext, zone: number, current: WeatherKind): WeatherKind {
  const g = ctx.world.geo;
  const cx = Math.floor((zone + 0.5) * WEATHER_ZONE) & (g.width - 1);
  const temp = g.temp[cx]! + seasonalOffset(g.temp[cx]!, ctx.now) + climateOffset(ctx);
  const moist = g.moist[cx]!;
  const biome = ctx.world.biomeAt(cx).id;
  const cold = temp < 1;
  // No air, no weather; thin air carries dust but no rain, snow or fog.
  const air = g.params.atmosphere ?? 1;
  if (air < 0.05) return 'clear';
  if (air < 0.5) {
    const dry: Array<[WeatherKind, number]> = [['clear', 4], ['cloudy', 1.5], ['heatwave', temp > 20 ? 1 : 0], ['sandstorm', biome === 'rust_dunes' || biome === 'desert' ? 1.4 : 0.4]];
    return ctx.rng(`weather:${zone}`).weighted(dry.filter((w) => w[1] > 0), (w) => w[1])[0];
  }
  const weights: Array<[WeatherKind, number]> = [
    ['clear', 3 + (1 - moist) * 3],
    ['cloudy', 2 + moist * 2],
    [cold ? 'snow' : 'rain', moist * 3.5],
    [cold ? 'blizzard' : 'storm', moist * 0.8 + (current === 'rain' || current === 'snow' ? 1.2 : 0)],
    ['fog', moist > 0.5 ? 0.8 : 0.2],
    ['heatwave', temp > 20 ? 0.8 : 0],
    ['sandstorm', biome === 'desert' ? 1.2 : 0],
  ];
  return ctx.rng(`weather:${zone}`).weighted(weights.filter((w) => w[1] > 0), (w) => w[1])[0];
}

/** Medium-tier update: advance fronts for zones that have players in or next to them. */
export function updateWeather(ctx: SimContext): void {
  const zones = Math.max(1, Math.floor(ctx.world.width / WEATHER_ZONE));
  const active = new Set<number>();
  for (const p of Object.values(ctx.state.players)) {
    if (p.online === false) continue;
    const z = zoneOf(ctx, p.location.x);
    active.add(z);
    active.add((z + 1) % zones);
    active.add((z - 1 + zones) % zones);
  }
  for (const zone of active) {
    const w = zoneWeather(ctx, zone);
    if (WEATHER[w.kind].precip > 0) w.rainToday += WEATHER[w.kind].precip / 60;
    if (ctx.now < w.until) continue;
    const prev = w.kind;
    const rng = ctx.rng(`weather-dur:${zone}`);
    w.kind = nextWeather(ctx, zone, prev);
    w.since = ctx.now;
    w.until = ctx.now + DAY * rng.range(0.08, 0.35);
    if (rng.chance(0.3)) w.windDir = -w.windDir;
    if (w.kind !== prev) ctx.events.emit('weather.changed', { zone, weather: w.kind, previous: prev });
  }
}

export function resetDailyWeather(ctx: SimContext): void {
  for (const w of Object.values(weatherStore(ctx))) w.rainToday = 0;
}
