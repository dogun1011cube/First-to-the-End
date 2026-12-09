/**
 * SYSTEM 46 (foundation) — Time of day, seasons and site weather.
 *
 * Weather is a per-site Markov process: each front lasts a random duration, the next state is
 * weighted by the site's climate (temperature, moisture, windiness) and the season. Weather feeds
 * survival (temperature, wetness), farming (rain), power (solar cloud cover, wind) and rendering.
 * Planet-wide circulation and climate change are layered on top by the climate system (SYSTEM 45).
 */
import { clamp } from '../../core/math';
import { ext, type SimContext } from '../context';
import { DAY, SEASON_DAYS, YEAR_DAYS } from '../state';
import { getSite, terrainOf } from './site';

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

export interface SiteWeather {
  kind: WeatherKind;
  since: number;
  until: number;
  windDir: number; // radians
  /** Accumulated rain today (0..n) for farming/water systems. */
  rainToday: number;
}

export function weatherStore(ctx: SimContext): Record<string, SiteWeather> {
  return ext(ctx, 'weather', () => ({}) as Record<string, SiteWeather>);
}

export function siteWeather(ctx: SimContext, siteId: string): SiteWeather {
  const store = weatherStore(ctx);
  let w = store[siteId];
  if (!w) {
    w = { kind: 'clear', since: ctx.now, until: ctx.now + DAY * 0.25, windDir: 0, rainToday: 0 };
    store[siteId] = w;
  }
  return w;
}

export function dayFraction(time: number): number {
  return (((time % DAY) + DAY) % DAY) / DAY;
}

export function dayNumber(time: number): number {
  return Math.floor(time / DAY);
}

/** -1 (midnight) .. 1 (noon). Day starts at fraction 0 = midnight, sunrise ~0.25. */
export function sunElevation(time: number): number {
  return Math.sin(2 * Math.PI * (dayFraction(time) - 0.25));
}

export function seasonOf(time: number): { season: number; year: number; yearFraction: number } {
  const d = dayNumber(time);
  return { season: Math.floor(d / SEASON_DAYS) % 4, year: Math.floor(d / YEAR_DAYS), yearFraction: (d % YEAR_DAYS) / YEAR_DAYS + dayFraction(time) / YEAR_DAYS };
}

export const SEASON_KEYS = ['spring', 'summer', 'autumn', 'winter'] as const;

/** Seasonal offset in °C at a site, depends on planet axial tilt and the site's latitude. */
export function seasonalOffset(ctx: SimContext, siteId: string, time = ctx.now): number {
  const site = getSite(ctx, siteId);
  const planet = ctx.state.planets[site.planetId];
  const tilt = Number(planet?.physical.axialTilt ?? 23);
  const lat = ((site.cell.y + 0.5) / 12) * 180 - 90;
  const amp = (tilt / 23) * (4 + Math.abs(lat) * 0.18);
  const { yearFraction } = seasonOf(time);
  // Summer peaks at yearFraction 0.375 (middle of season 1) in the northern hemisphere.
  const s = Math.sin(2 * Math.PI * (yearFraction - 0.125));
  return amp * s * (lat >= 0 ? 1 : -1);
}

/** Air temperature at a point: climate + elevation + day/night + season + weather. */
export function ambientTemperature(ctx: SimContext, siteId: string, x: number, z: number, time = ctx.now): number {
  const t = terrainOf(ctx, siteId);
  const base = t.temperature(x, z);
  const w = WEATHER[siteWeather(ctx, siteId).kind];
  const diurnal = 5 * sunElevation(time) * (1 - w.cloud * 0.6);
  return base + diurnal + seasonalOffset(ctx, siteId, time) + w.temp + climateOffset(ctx, siteId);
}

/** Planet-level warming/cooling from the climate system (greenhouse, terraforming). */
export function climateOffset(ctx: SimContext, siteId: string): number {
  const site = getSite(ctx, siteId);
  const d = ctx.state.planets[site.planetId]?.deltas as { tempOffset?: number } | undefined;
  return d?.tempOffset ?? 0;
}

export function windVector(ctx: SimContext, siteId: string): { x: number; z: number; speed: number } {
  const w = siteWeather(ctx, siteId);
  const site = getSite(ctx, siteId);
  const biome = ctx.content.biome(terrainOf(ctx, siteId).biome(site.spawn.x, site.spawn.z));
  const speed = WEATHER[w.kind].wind * (biome?.windiness ?? 1);
  return { x: Math.cos(w.windDir) * speed, z: Math.sin(w.windDir) * speed, speed };
}

/** Solar irradiance factor 0..1 for solar generators and plant growth. */
export function sunlight(ctx: SimContext, siteId: string, time = ctx.now): number {
  const w = WEATHER[siteWeather(ctx, siteId).kind];
  const site = getSite(ctx, siteId);
  const lum = Number(ctx.state.planets[site.planetId]?.physical.starLuminosity ?? 1);
  return clamp(sunElevation(time), 0, 1) * (1 - w.cloud * 0.75) * clamp(lum, 0, 2);
}

function nextWeather(ctx: SimContext, siteId: string, current: WeatherKind): WeatherKind {
  const site = getSite(ctx, siteId);
  const t = terrainOf(ctx, siteId);
  const temp = t.temperature(site.spawn.x, site.spawn.z) + seasonalOffset(ctx, siteId) + climateOffset(ctx, siteId);
  const moist = t.moisture(site.spawn.x, site.spawn.z);
  const biome = t.biome(site.spawn.x, site.spawn.z);
  const cold = temp < 1;
  const weights: Array<[WeatherKind, number]> = [
    ['clear', 3 + (1 - moist) * 3],
    ['cloudy', 2 + moist * 2],
    [cold ? 'snow' : 'rain', moist * 3.5],
    [cold ? 'blizzard' : 'storm', moist * 0.8 + (current === 'rain' || current === 'snow' ? 1.2 : 0)],
    ['fog', moist > 0.5 ? 0.8 : 0.2],
    ['heatwave', temp > 18 ? 0.8 : 0],
    ['sandstorm', biome === 'desert' ? 1.2 : 0],
  ];
  return ctx.rng(`weather:${siteId}`).weighted(weights.filter((w) => w[1] > 0), (w) => w[1])[0];
}

/** Medium-tier update: advance fronts for every site that has players or settlements. */
export function updateWeather(ctx: SimContext): void {
  const active = new Set<string>();
  for (const p of Object.values(ctx.state.players)) active.add(p.location.siteId);
  for (const s of Object.values(ctx.state.settlements)) active.add(s.siteId);
  for (const siteId of active) {
    if (!ctx.state.sites[siteId]) continue;
    const w = siteWeather(ctx, siteId);
    if (WEATHER[w.kind].precip > 0) w.rainToday += WEATHER[w.kind].precip / 60;
    if (ctx.now < w.until) continue;
    const prev = w.kind;
    const rng = ctx.rng(`weather-dur:${siteId}`);
    w.kind = nextWeather(ctx, siteId, prev);
    w.since = ctx.now;
    w.until = ctx.now + DAY * rng.range(0.08, 0.35);
    w.windDir = (w.windDir + rng.range(-0.8, 0.8) + Math.PI * 2) % (Math.PI * 2);
    if (w.kind !== prev) ctx.events.emit('weather.changed', { siteId, weather: w.kind, previous: prev });
  }
}

export function resetDailyWeather(ctx: SimContext): void {
  for (const w of Object.values(weatherStore(ctx))) w.rainToday = 0;
}
