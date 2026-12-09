/**
 * SYSTEM 08 — Survival mechanics.
 *
 * Hunger, thirst, fatigue, body temperature, oxygen, stamina and health regeneration, driven by
 * the environment (ambient temperature, weather, water, shelter, heat sources, planet atmosphere)
 * and by activity. Thresholds apply conditional status effects; effects contribute modifiers and
 * periodic damage. Everything scales with world difficulty settings, and can be disabled.
 */
import { clamp } from '../../core/math';
import type { SimContext } from '../context';
import type { PlayerState } from '../state';
import { DAY } from '../state';
import { SEA_LEVEL } from '../world/terrain';
import { getSite, structureExtents, structuresNear, terrainOf, groundHeight } from '../world/site';
import { ambientTemperature, siteWeather, WEATHER } from '../world/weather';
import { stat, thermalProtection } from './stats';
import { applyEffect, removeByTrigger, setConditional, tickEffects, hasEffect } from './effects';
import { getInventory, inventoryWeight } from './inventory';
import { damagePlayer, healPlayer } from '../combat/damage';
import { motionOf } from './movement';

export const DIFFICULTY_MULT: Record<string, number> = { peaceful: 0.5, easy: 0.75, normal: 1, hard: 1.3 };
const HUNGER_DAYS = 1.6;
const THIRST_DAYS = 1.1;
const AWAKE_DAYS = 2.0;
const SLEEP_DAYS = 0.2;
export const COMFORT_LOW = 12;
export const COMFORT_HIGH = 28;

export interface Shelter {
  roof: boolean;
  walls: number; // number of horizontal directions (0..4) blocked by walls
}

export function shelterAt(ctx: SimContext, siteId: string, x: number, y: number, z: number): Shelter {
  let roof = false;
  const dirs = new Set<number>();
  for (const s of structuresNear(ctx, siteId, x, z, 6)) {
    if (s.built < 1) continue;
    const def = ctx.content.building(s.def);
    const e = structureExtents(ctx, s);
    if ((def.piece === 'roof' || def.piece === 'floor' || def.piece === 'foundation') && x >= e.minX && x <= e.maxX && z >= e.minZ && z <= e.maxZ && e.minY >= y + 1.2 && e.minY < y + 9) roof = true;
    if ((def.piece === 'wall' || def.piece === 'door' || def.piece === 'window') && e.maxY > y + 0.5 && e.minY < y + 2) {
      const cx = clamp(x, e.minX, e.maxX), cz = clamp(z, e.minZ, e.maxZ);
      const dx = cx - x, dz = cz - z;
      if (Math.hypot(dx, dz) > 6) continue;
      dirs.add(Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 0 : 1) : dz > 0 ? 2 : 3);
    }
  }
  return { roof, walls: dirs.size };
}

/** Warmth (°C) contributed by nearby lit heat sources. */
export function heatAt(ctx: SimContext, siteId: string, x: number, z: number): number {
  let heat = 0;
  for (const s of structuresNear(ctx, siteId, x, z, 12)) {
    if (s.built < 1) continue;
    const f = ctx.content.fn(s.def, 'heat');
    if (!f) continue;
    if (f.fuel && !(Number(s.state.fuel ?? 0) > 0)) continue;
    const d = Math.hypot(s.x - x, s.z - z);
    if (d < f.radius) heat += f.amount * (1 - d / f.radius);
  }
  return heat;
}

export function gearHasTag(ctx: SimContext, p: PlayerState, tag: string): boolean {
  for (const s of Object.values(p.equipment)) {
    if (s && ctx.content.maps.items.get(s.item)?.tags?.includes(tag)) return true;
  }
  return false;
}

export interface Exposure {
  ambient: number;
  effective: number;
  comfortLow: number;
  comfortHigh: number;
  shelter: Shelter;
  heat: number;
  inWater: boolean;
  underwater: boolean;
  waterKind: 'ocean' | 'fresh' | 'none';
  raining: boolean;
  breathable: boolean;
  radiation: number;
}

export function exposure(ctx: SimContext, p: PlayerState): Exposure {
  const { siteId, x, y, z } = p.location;
  const site = getSite(ctx, siteId);
  const planet = ctx.state.planets[site.planetId];
  const t = terrainOf(ctx, siteId);
  const ambient = ambientTemperature(ctx, siteId, x, z);
  const shelter = shelterAt(ctx, siteId, x, y, z);
  const heat = heatAt(ctx, siteId, x, z);
  const ground = groundHeight(ctx, siteId, x, z, y);
  const inWater = ground < SEA_LEVEL - 0.3 && y < SEA_LEVEL - 0.2;
  const underwater = inWater && y < SEA_LEVEL - 1.3;
  const w = WEATHER[siteWeather(ctx, siteId).kind];
  const raining = w.precip > 0 && !shelter.roof;
  // Shelter blocks wind chill; full enclosure retains heat.
  let effective = ambient + heat;
  if (shelter.roof) effective += 2;
  if (shelter.walls >= 3 && shelter.roof) effective += 5 + (ambient < 10 ? 3 : 0);
  if (!shelter.roof && !shelter.walls) effective -= w.wind * 0.25;
  if (inWater) effective -= 6;
  const prot = thermalProtection(ctx, p);
  const comfortLow = COMFORT_LOW - prot.insulation - stat(ctx, p, 'cold_resist', ['cold']);
  const comfortHigh = COMFORT_HIGH + prot.heat + stat(ctx, p, 'heat_resist', ['hot']);
  const sealed = gearHasTag(ctx, p, 'breathing');
  const breathable = sealed || planet?.physical.breathable !== false;
  const radiation = gearHasTag(ctx, p, 'radiation_shield') ? 0 : Number(planet?.physical.radiation ?? 0);
  return { ambient, effective, comfortLow, comfortHigh, shelter, heat, inWater, underwater, waterKind: t.waterKind(x, z), raining, breathable, radiation };
}

/** Target body temperature deviation for an effective ambient temperature. */
export function bodyTempTarget(e: Exposure): number {
  if (e.effective < e.comfortLow) return clamp((e.effective - e.comfortLow) * 0.5, -25, 0);
  if (e.effective > e.comfortHigh) return clamp((e.effective - e.comfortHigh) * 0.5, 0, 25);
  return 0;
}

function activityFactor(ctx: SimContext, p: PlayerState): number {
  const m = ctx.transient.motion[p.id];
  const a = ctx.transient.actions[p.id];
  let f = 1;
  if (m?.mode === 'run') f = 1.6;
  else if (m?.mode === 'swim' || m?.mode === 'climb') f = 1.45;
  if (a && a.kind !== 'sleep' && a.kind !== 'study') f = Math.max(f, 1.2);
  return f;
}

/** Fast-tier update for every living player. */
export function survivalUpdate(ctx: SimContext, dt: number): void {
  const settings = ctx.state.meta.settings;
  const diff = DIFFICULTY_MULT[settings.difficulty] ?? 1;
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false) continue;
    const v = p.vitals;
    const sleeping = ctx.transient.actions[p.id]?.kind === 'sleep';
    const survival = settings.survival.enabled && p.status.mode === 'survival';
    const act = activityFactor(ctx, p);
    const e = exposure(ctx, p);

    if (survival) {
      const sleepSlow = sleeping ? 0.4 : 1;
      v.hunger = clamp(v.hunger - (100 / (HUNGER_DAYS * DAY)) * stat(ctx, p, 'hunger_rate') * settings.survival.hungerRate * diff * act * sleepSlow * dt, 0, 100);
      v.thirst = clamp(v.thirst - (100 / (THIRST_DAYS * DAY)) * stat(ctx, p, 'thirst_rate') * settings.survival.thirstRate * diff * act * sleepSlow * dt, 0, 100);
      if (sleeping) v.fatigue = clamp(v.fatigue - (100 / (SLEEP_DAYS * DAY)) * dt, 0, 100);
      else v.fatigue = clamp(v.fatigue + (100 / (AWAKE_DAYS * DAY)) * act * diff * dt, 0, 100);
      if (settings.survival.temperature > 0) {
        const target = bodyTempTarget(e) * settings.survival.temperature;
        const rate = target === 0 ? 1 / 20 : 1 / 45;
        v.bodyTemp += (target - v.bodyTemp) * Math.min(1, rate * dt);
      } else v.bodyTemp = 0;
    } else {
      v.hunger = Math.max(v.hunger, 60);
      v.thirst = Math.max(v.thirst, 60);
      if (sleeping) v.fatigue = clamp(v.fatigue - (100 / (SLEEP_DAYS * DAY)) * dt, 0, 100);
      v.bodyTemp = 0;
    }

    // Oxygen
    if (survival && (e.underwater || !e.breathable)) v.oxygen = clamp(v.oxygen - (100 / 40) * dt, 0, 100);
    else v.oxygen = clamp(v.oxygen + 25 * dt, 0, 100);

    // Regeneration
    const maxSt = stat(ctx, p, 'max_stamina');
    const m = motionOf(ctx, p);
    const exerting = m.mode === 'run' || m.mode === 'climb' || (m.mode === 'swim' && Math.hypot(m.vx, m.vz) > 0.2);
    if (!exerting) v.stamina = clamp(v.stamina + stat(ctx, p, 'stamina_regen') * (v.hunger < 10 ? 0.3 : 1) * dt, 0, maxSt);
    v.stamina = Math.min(v.stamina, maxSt);
    if (v.hunger > 30 && v.thirst > 30 && Math.abs(v.bodyTemp) < 4 && v.oxygen > 0) healPlayer(ctx, p, stat(ctx, p, 'health_regen') * (sleeping ? 4 : 1) * dt);

    // Conditional effects
    const id = p.id;
    setConditional(ctx, p, id, 'hungry', survival && v.hunger < 25 && v.hunger > 0);
    setConditional(ctx, p, id, 'starving', survival && v.hunger <= 0);
    setConditional(ctx, p, id, 'dehydrated', survival && v.thirst <= 0);
    setConditional(ctx, p, id, 'exhausted', survival && v.fatigue >= 90);
    setConditional(ctx, p, id, 'cold', v.bodyTemp <= -4 && v.bodyTemp > -10);
    setConditional(ctx, p, id, 'freezing', v.bodyTemp <= -10);
    setConditional(ctx, p, id, 'hot', v.bodyTemp >= 4 && v.bodyTemp < 10);
    setConditional(ctx, p, id, 'overheated', v.bodyTemp >= 10);
    setConditional(ctx, p, id, 'suffocating', v.oxygen <= 0);
    if (e.shelter.roof) setConditional(ctx, p, id, 'sheltered', true);
    if (e.heat > 3) {
      setConditional(ctx, p, id, 'warmed', true);
      if (hasEffect(p, 'wet')) removeByTrigger(ctx, p, id, 'dry');
    }
    if (e.inWater || e.raining) applyEffect(ctx, p, id, 'wet', { source: e.inWater ? 'water' : 'rain' });
    if (e.inWater && hasEffect(p, 'burning')) removeByTrigger(ctx, p, id, 'wet');
    if (survival && e.radiation > 0.45 && ctx.rng(`rad:${id}`).chance(e.radiation * dt * 0.05)) applyEffect(ctx, p, id, 'irradiated', { source: 'radiation' });

    // Encumbrance and carrying capacity
    const inv = getInventory(ctx, p.inventoryId);
    const carry = stat(ctx, p, 'carry_weight');
    inv.maxWeight = carry * 1.5;
    setConditional(ctx, p, id, 'encumbered', inventoryWeight(ctx, inv) > carry);

    // Periodic effects (starvation, poison, bleeding, regeneration...)
    const res = tickEffects(ctx, p, id);
    for (const [k, delta] of Object.entries(res.vitals)) {
      if (!delta) continue;
      if (k === 'health') {
        if (delta > 0) healPlayer(ctx, p, delta);
        else damagePlayer(ctx, p, -delta, 'internal', 'condition', { ignoreArmor: true });
      } else if (k in v) {
        const key = k as keyof typeof v;
        v[key] = clamp(v[key] + delta, key === 'bodyTemp' ? -30 : 0, key === 'stamina' ? maxSt : key === 'bodyTemp' ? 30 : 100);
      }
    }
    for (const d of res.damage) damagePlayer(ctx, p, d.amount, d.type, 'effect');
    if (!p.status.alive) continue;

    // Sleep completion
    if (sleeping && v.fatigue <= 0.5) {
      delete ctx.transient.actions[p.id];
      removeByTrigger(ctx, p, id, 'rest');
      applyEffect(ctx, p, id, 'rested', { source: 'sleep' });
      ctx.events.emit('interaction.completed', { playerId: id, action: 'sleep', target: 'bed' });
    }
  }
}
