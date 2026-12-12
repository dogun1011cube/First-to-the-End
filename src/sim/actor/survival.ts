/**
 * Survival mechanics: hunger, thirst, fatigue, body temperature, oxygen, stamina and health
 * regeneration, driven by the environment (local air temperature by climate/depth/time/weather,
 * shelter from tiles and back walls, nearby heat sources and lava, water, breathable atmosphere)
 * and by activity. Thresholds apply conditional status effects; effects contribute modifiers and
 * periodic damage. Everything scales with world difficulty settings and can be disabled.
 */
import { clamp } from '../../core/math';
import type { SimContext } from '../context';
import type { PlayerState } from '../state';
import { DAY } from '../state';
import { localTemperature, precipitationAt, WEATHER, weatherAt } from '../world/weather';
import { objectsInRange } from '../world/objects';
import { LIQ_LAVA, LIQ_WATER } from '../world/constants';
import { stat, thermalProtection } from './stats';
import { applyEffect, removeByTrigger, setConditional, tickEffects, hasEffect } from './effects';
import { getInventory, inventoryWeight } from './inventory';
import { damagePlayer, healPlayer } from '../combat/damage';
import { motionOf, PLAYER_H } from './physics';
import { airAt } from '../world/lifesupport';

export const DIFFICULTY_MULT: Record<string, number> = { peaceful: 0.5, easy: 0.75, normal: 1, hard: 1.3 };
const HUNGER_DAYS = 1.6;
const THIRST_DAYS = 1.1;
const AWAKE_DAYS = 2.0;
export const COMFORT_LOW = 12;
export const COMFORT_HIGH = 28;

export interface Shelter {
  /** Solid tiles overhead within reach. */
  roof: boolean;
  /** Fraction of the surrounding area backed by walls (0..1). */
  walls: number;
  /** Enclosed: roof + walls on both sides + back walls. */
  enclosed: boolean;
}

/** Shelter at a position: roof above, side walls, and background walls behind. */
export function shelterAt(ctx: SimContext, x: number, y: number): Shelter {
  const w = ctx.world;
  const xi = Math.floor(x), yi = Math.floor(y);
  let roof = false;
  for (let dy = 3; dy <= 14; dy++) if (w.solidAt(xi, yi - dy)) {
    roof = true;
    break;
  }
  let bg = 0, n = 0;
  for (let dy = -4; dy <= 0; dy++) for (let dx = -3; dx <= 3; dx++) {
    n++;
    if (w.tiles.bg(xi + dx, yi + dy) !== 0 || w.solidAt(xi + dx, yi + dy)) bg++;
  }
  const side = (dir: number) => {
    for (let d = 1; d <= 12; d++) if (w.solidAt(xi + d * dir, yi - 1) || w.solidAt(xi + d * dir, yi - 2)) return true;
    return false;
  };
  const walls = bg / n;
  return { roof, walls, enclosed: roof && walls > 0.85 && side(1) && side(-1) };
}

/** Warmth (°C) from nearby lit heat sources and lava. */
export function heatAt(ctx: SimContext, x: number, y: number): number {
  let heat = 0;
  for (const o of objectsInRange(ctx, x, y, 12)) {
    const f = ctx.content.fn(o.def, 'heat');
    if (!f) continue;
    if (f.fuel && !(Number(o.state.fuel ?? 0) > 0)) continue;
    const def = ctx.content.maps.objects.get(o.def)!;
    const d = Math.hypot(o.x + def.size[0] / 2 - x, o.y - y);
    if (d < f.radius) heat += f.amount * (1 - d / f.radius);
  }
  const T = ctx.world.tiles;
  const xi = Math.floor(x), yi = Math.floor(y);
  for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    if (T.liqType(xi + dx, yi + dy) === LIQ_LAVA && T.liq(xi + dx, yi + dy) > 30) heat += 3 / (1 + Math.abs(dx) + Math.abs(dy));
  }
  return heat;
}

export function gearHasTag(ctx: SimContext, p: PlayerState, tag: string): boolean {
  for (const s of Object.values(p.equipment)) if (s && ctx.content.maps.items.get(s.item)?.tags?.includes(tag)) return true;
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
  raining: boolean;
  breathable: boolean;
}

export function exposure(ctx: SimContext, p: PlayerState): Exposure {
  const { x, y } = p.location;
  const room = airAt(ctx, x, y - 1);
  const outside = localTemperature(ctx, x, y - 1);
  const ambient = room === undefined ? outside : Math.max(outside, room);
  const shelter = shelterAt(ctx, x, y - 1);
  const heat = heatAt(ctx, x, y - 1);
  const m = motionOf(ctx, p);
  const inWater = m.inLiquid === LIQ_WATER;
  const underwater = inWater && m.headInLiquid;
  const w = WEATHER[weatherAt(ctx, x).kind];
  const raining = !!precipitationAt(ctx, x, y) && !shelter.roof && y <= ctx.world.surfaceY(x) + 6;
  let effective = ambient + heat;
  if (shelter.roof) effective += 1.5;
  if (shelter.enclosed) effective += 4 + (ambient < 10 ? 4 : 0);
  if (!shelter.roof && shelter.walls < 0.3) effective -= w.wind * 0.25;
  if (inWater) effective -= 6;
  const prot = thermalProtection(ctx, p);
  const comfortLow = COMFORT_LOW - prot.insulation - stat(ctx, p, 'cold_resist', ['cold']);
  const comfortHigh = COMFORT_HIGH + prot.heat + stat(ctx, p, 'heat_resist', ['hot']);
  const atmo = ctx.state.world.planet.atmosphere ?? 1;
  const breathable = gearHasTag(ctx, p, 'breathing') || atmo >= 0.5 || room !== undefined;
  return { ambient, effective, comfortLow, comfortHigh, shelter, heat, inWater, underwater, raining, breathable };
}

/** Target body temperature deviation for an effective ambient temperature. */
export function bodyTempTarget(e: Exposure): number {
  if (e.effective < e.comfortLow) return clamp((e.effective - e.comfortLow) * 0.5, -25, 0);
  if (e.effective > e.comfortHigh) return clamp((e.effective - e.comfortHigh) * 0.5, 0, 25);
  return 0;
}

function activityFactor(ctx: SimContext, p: PlayerState): number {
  const m = ctx.transient.motion[p.id];
  let f = 1;
  if (m?.mode === 'run') f = 1.6;
  else if (m?.mode === 'swim' || m?.mode === 'climb') f = 1.45;
  if (ctx.transient.mining[p.id]) f = Math.max(f, 1.25);
  return f;
}

/** Fast-tier update for every living player. */
export function survivalUpdate(ctx: SimContext, dt: number): void {
  const settings = ctx.state.meta.settings;
  const diff = DIFFICULTY_MULT[settings.difficulty] ?? 1;
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false) continue;
    const v = p.vitals;
    const survival = settings.survival.enabled && p.status.mode === 'survival';
    const act = activityFactor(ctx, p);
    const e = exposure(ctx, p);
    if (survival) {
      v.hunger = clamp(v.hunger - (100 / (HUNGER_DAYS * DAY)) * stat(ctx, p, 'hunger_rate') * settings.survival.hungerRate * diff * act * dt, 0, 100);
      v.thirst = clamp(v.thirst - (100 / (THIRST_DAYS * DAY)) * stat(ctx, p, 'thirst_rate') * settings.survival.thirstRate * diff * act * (e.ambient > 30 ? 1.4 : 1) * dt, 0, 100);
      v.fatigue = clamp(v.fatigue + (100 / (AWAKE_DAYS * DAY)) * act * diff * dt, 0, 100);
      if (settings.survival.temperature > 0) {
        const target = bodyTempTarget(e) * settings.survival.temperature;
        const rate = target === 0 ? 1 / 20 : 1 / 45;
        v.bodyTemp += (target - v.bodyTemp) * Math.min(1, rate * dt);
      } else v.bodyTemp = 0;
    } else {
      v.hunger = Math.max(v.hunger, 60);
      v.thirst = Math.max(v.thirst, 60);
      v.fatigue = Math.min(v.fatigue, 40);
      v.bodyTemp = 0;
    }
    // Oxygen
    if (survival && (e.underwater || !e.breathable)) v.oxygen = clamp(v.oxygen - (100 / 30) * dt, 0, 100);
    else v.oxygen = clamp(v.oxygen + 30 * dt, 0, 100);
    // Regeneration
    const maxSt = stat(ctx, p, 'max_stamina');
    const m = motionOf(ctx, p);
    const exerting = m.mode === 'run' || m.mode === 'climb' || (m.mode === 'swim' && Math.abs(m.vx) > 0.5);
    if (!exerting) v.stamina = clamp(v.stamina + stat(ctx, p, 'stamina_regen') * (v.hunger < 10 ? 0.3 : 1) * dt, 0, maxSt);
    v.stamina = Math.min(v.stamina, maxSt);
    if (v.hunger > 30 && v.thirst > 30 && Math.abs(v.bodyTemp) < 4 && v.oxygen > 0) healPlayer(ctx, p, stat(ctx, p, 'health_regen') * (e.shelter.enclosed ? 2 : 1) * dt);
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
        else damagePlayer(ctx, p, -delta, 'internal', 'condition', { ignoreArmor: true, dot: true });
      } else if (k in v) {
        const key = k as keyof typeof v;
        v[key] = clamp(v[key] + delta, key === 'bodyTemp' ? -30 : 0, key === 'stamina' ? maxSt : key === 'bodyTemp' ? 30 : 100);
      }
    }
    for (const d of res.damage) damagePlayer(ctx, p, d.amount, d.type, 'effect', { dot: true });
    void PLAYER_H;
  }
}

/** Sleep in a bed: skips to morning if it is night, restoring fatigue and costing food/water. */
export function sleepUntilMorning(ctx: SimContext, p: PlayerState): string | null {
  const frac = (((ctx.now % DAY) + DAY) % DAY) / DAY;
  const night = frac > 0.78 || frac < 0.22;
  if (!night && p.vitals.fatigue < 50) return 'not_tired';
  // Wake at 06:00 (fraction 0.25).
  const target = frac < 0.25 ? 0.25 - frac : 1.25 - frac;
  const skip = night ? target * DAY : DAY * 0.08;
  // In multiplayer only skip time if everyone online is in bed; otherwise rest only.
  const others = Object.values(ctx.state.players).filter((o) => o.id !== p.id && o.online !== false && o.status.alive);
  if (others.length === 0) {
    ctx.state.meta.time += skip;
    ctx.events.emit('time.skipped', { seconds: skip, reason: 'sleep' });
  }
  const frac2 = skip / DAY;
  p.vitals.fatigue = 0;
  if (ctx.state.meta.settings.survival.enabled && p.status.mode === 'survival') {
    p.vitals.hunger = Math.max(5, p.vitals.hunger - 100 / HUNGER_DAYS * frac2 * 0.4);
    p.vitals.thirst = Math.max(5, p.vitals.thirst - 100 / THIRST_DAYS * frac2 * 0.4);
  }
  healPlayer(ctx, p, stat(ctx, p, 'max_health') * 0.5);
  removeByTrigger(ctx, p, p.id, 'rest');
  applyEffect(ctx, p, p.id, 'rested', { source: 'sleep' });
  return null;
}
