/**
 * SYSTEM 11 — Creature AI.
 *
 * Finite-state behaviour per materialized individual:
 *   idle/graze → wander → alert → flee | chase → windup → recover → return
 *   hunt → eat (predators feeding on nearby prey individuals)
 * Perception depends on species senses, day/night (nocturnal species see better at night), weather
 * visibility and the observed player's stance (crouching hides, running is loud). Hostile species
 * attack only when the world allows it (enemies enabled, difficulty not peaceful, aggression > 0);
 * strong neutral species retaliate when hurt; prey flees. Attacks are telegraphed (windup) so
 * guarding and dodging are meaningful. Movement is kinematic over the terrain with structure/tree
 * collision, water avoidance for land animals, cliffs, local obstacle avoidance and leashing.
 */
import { clamp, wrapAngle } from '../../core/math';
import { hashString } from '../../core/rng';
import type { SimContext } from '../context';
import type { CreatureState, PlayerState, SiteState } from '../state';
import { DAY } from '../state';
import type { SpeciesArchetypeDef } from '../content/types';
import { hasEffect, tickEffects } from '../actor/effects';
import { resolveCollisions } from '../actor/movement';
import { groundHeight, inBounds, terrainOf } from '../world/site';
import { SEA_LEVEL } from '../world/terrain';
import { WEATHER, siteWeather } from '../world/weather';
import { creatureRadius, isNight, mediumOf } from '../ecology/fauna';
import { creatureHitsPlayer, killCreature, updateCreatureEffects } from './combat';

export const LEASH = 60;
export const WINDUP = 0.45;
const AIR_ALTITUDE = 12;

export type AiState = 'idle' | 'graze' | 'wander' | 'alert' | 'flee' | 'chase' | 'windup' | 'recover' | 'return' | 'hunt' | 'eat';

function speciesOf(ctx: SimContext, c: CreatureState): SpeciesArchetypeDef | undefined {
  return ctx.content.maps.species.get(c.species);
}

export function reachOf(ctx: SimContext, c: CreatureState, sp: SpeciesArchetypeDef): number {
  return (sp.reach ?? 1.2) * (c.traits?.size ?? 1) * (c.boss ? 1.25 : 1);
}

/** May this individual start fights with players at all? */
export function canAggro(ctx: SimContext, sp: SpeciesArchetypeDef): boolean {
  const s = ctx.state.meta.settings;
  return !!sp.hostile && s.enemies.enabled && s.difficulty !== 'peaceful' && s.enemies.aggression > 0;
}

/** Will it fight back when hurt? */
export function canRetaliate(ctx: SimContext, c: CreatureState, sp: SpeciesArchetypeDef): boolean {
  if (ctx.state.meta.settings.difficulty === 'peaceful') return false;
  if (c.boss || sp.hostile) return true;
  const mass = (sp.mass[0] + sp.mass[1]) / 2;
  return (sp.role === 'carnivore' || sp.role === 'omnivore') && mass >= 30;
}

/** Detection range of this creature for a given player. */
export function detectionRange(ctx: SimContext, site: SiteState, c: CreatureState, sp: SpeciesArchetypeDef, p: PlayerState): number {
  let r = sp.perception ?? 20;
  if (isNight(ctx.now)) r *= sp.nocturnal ? 1.1 : 0.6;
  const vis = WEATHER[siteWeather(ctx, site.id).kind]?.visibility ?? 1;
  r *= 0.4 + 0.6 * vis;
  const input = ctx.transient.inputs[p.id];
  const motion = ctx.transient.motion[p.id];
  if (input?.crouch || motion?.mode === 'crouch') r *= 0.45;
  else if (motion?.mode === 'run') r *= 1.4;
  return r;
}

interface Threat {
  p: PlayerState;
  d: number;
  range: number;
}

function perceive(ctx: SimContext, site: SiteState, c: CreatureState, sp: SpeciesArchetypeDef): Threat | null {
  let best: Threat | null = null;
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false || p.location.siteId !== site.id) continue;
    if (p.status.mode === 'creative') continue;
    const d = Math.hypot(p.location.x - c.x, p.location.z - c.z);
    const range = detectionRange(ctx, site, c, sp, p);
    if (d > range) continue;
    if (!best || d / range < best.d / best.range) best = { p, d, range };
  }
  return best;
}

function setState(ctx: SimContext, c: CreatureState, s: AiState, until = 0): void {
  c.ai.state = s;
  c.ai.since = ctx.now;
  c.ai.until = until;
}

function targetPlayer(ctx: SimContext, site: SiteState, c: CreatureState): PlayerState | null {
  const t = c.ai.target ? ctx.state.players[c.ai.target] : undefined;
  if (!t || !t.status.alive || t.online === false || t.location.siteId !== site.id) return null;
  return t;
}

/** Terrain/medium check for a candidate position. */
function passable(ctx: SimContext, site: SiteState, c: CreatureState, sp: SpeciesArchetypeDef, x: number, z: number): boolean {
  if (!inBounds(site, x, z, 2)) return false;
  const medium = mediumOf(sp);
  if (medium === 'air') return true;
  const h = terrainOf(ctx, site.id).height(x, z);
  if (medium === 'water') return h < SEA_LEVEL - 1;
  if (h < SEA_LEVEL + 0.05 && sp.habitat !== 'aquatic') return false;
  const rise = h - c.y;
  return rise < 1.2; // cliffs block land animals
}

/**
 * Move toward (tx,tz) at speed. Local avoidance: if the direct step is blocked, try ±45° and ±90°.
 * Returns true if the creature moved.
 */
export function moveToward(ctx: SimContext, site: SiteState, c: CreatureState, sp: SpeciesArchetypeDef, tx: number, tz: number, speed: number, dt: number, away = false): boolean {
  let dx = tx - c.x, dz = tz - c.z;
  if (away) { dx = -dx; dz = -dz; }
  const d = Math.hypot(dx, dz);
  if (d < 1e-3) return false;
  const want = Math.atan2(dx, dz);
  const step = Math.min(speed * dt, away ? speed * dt : d);
  const medium = mediumOf(sp);
  const tries = [0, 0.785, -0.785, 1.571, -1.571, 2.356, -2.356];
  // Prefer the side chosen last time so detours are stable.
  const side = (c.traits?.side ?? 1) >= 0 ? 1 : -1;
  for (const off of tries) {
    const a = want + off * side;
    let nx = c.x + Math.sin(a) * step, nz = c.z + Math.cos(a) * step;
    if (!passable(ctx, site, c, sp, nx, nz)) continue;
    if (medium === 'land') {
      const col = resolveCollisions(ctx, site.id, nx, c.y, nz);
      if (col.blocked && Math.hypot(col.x - c.x, col.z - c.z) < step * 0.3) continue;
      nx = col.x; nz = col.z;
    }
    if (off !== 0 && c.traits) c.traits.side = off > 0 ? side : -side;
    c.x = nx; c.z = nz;
    c.yaw = turnToward(c.yaw, a, dt * 8);
    settleHeight(ctx, site, c, sp, dt);
    return true;
  }
  return false;
}

function turnToward(cur: number, want: number, maxStep: number): number {
  const diff = wrapAngle(want - cur);
  return wrapAngle(cur + clamp(diff, -maxStep, maxStep));
}

function settleHeight(ctx: SimContext, site: SiteState, c: CreatureState, sp: SpeciesArchetypeDef, dt: number, targetY?: number): void {
  const medium = mediumOf(sp);
  const g = groundHeight(ctx, site.id, c.x, c.z, c.y + 0.6);
  if (medium === 'land') c.y = g < SEA_LEVEL - 0.2 && sp.habitat === 'aquatic' ? SEA_LEVEL - 0.2 : g;
  else if (medium === 'water') c.y = clamp(c.y, g + 0.3, SEA_LEVEL - 0.5);
  else {
    const want = targetY ?? Math.max(g, SEA_LEVEL) + AIR_ALTITUDE;
    c.y += clamp(want - c.y, -6 * dt, 4 * dt);
    if (c.y < g + 0.2) c.y = g + 0.2;
  }
}

function pickWander(ctx: SimContext, site: SiteState, c: CreatureState, sp: SpeciesArchetypeDef): void {
  const rng = ctx.rng(`ai:wander:${c.id}`);
  for (let i = 0; i < 4; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(4, 16);
    const x = c.ai.homeX + Math.cos(a) * r, z = c.ai.homeZ + Math.sin(a) * r;
    if (passable(ctx, site, { ...c, y: terrainOf(ctx, site.id).height(x, z) - 0.1 }, sp, x, z)) {
      c.ai.gx = x; c.ai.gz = z;
      setState(ctx, c, 'wander', ctx.now + rng.range(8, 16));
      return;
    }
  }
  setState(ctx, c, sp.role === 'herbivore' ? 'graze' : 'idle', ctx.now + rng.range(2, 5));
}

function startFlee(ctx: SimContext, c: CreatureState, from: string | undefined, dur = 6): void {
  c.ai.target = from;
  setState(ctx, c, 'flee', ctx.now + dur);
}

function threatPos(ctx: SimContext, site: SiteState, id: string | undefined): { x: number; z: number; y: number } | null {
  if (!id) return null;
  const p = ctx.state.players[id];
  if (p && p.location.siteId === site.id) return { x: p.location.x, z: p.location.z, y: p.location.y };
  const o = site.creatures[id];
  return o ? { x: o.x, z: o.z, y: o.y } : null;
}

/** React to damage taken since the last decision. */
function onHurt(ctx: SimContext, site: SiteState, c: CreatureState, sp: SpeciesArchetypeDef): void {
  const lowHp = c.hp < c.maxHp * 0.25 && !c.boss;
  const attacker = c.ai.target;
  if (canRetaliate(ctx, c, sp) && !lowHp && attacker && ctx.state.players[attacker]) {
    if (c.ai.state !== 'chase' && c.ai.state !== 'windup' && c.ai.state !== 'recover') setState(ctx, c, 'chase', ctx.now + 30);
  } else {
    startFlee(ctx, c, attacker, lowHp ? 10 : 7);
  }
}

/** One AI step for one creature. */
export function updateCreature(ctx: SimContext, site: SiteState, c: CreatureState, dt: number): void {
  const sp = speciesOf(ctx, c);
  if (!sp) { delete site.creatures[c.id]; return; }
  if (hasEffect(c, 'stunned')) return;
  const walk = sp.speed * 0.32, run = sp.speed * (c.boss ? 1.05 : 1);
  const traits = (c.traits ??= { size: 1, hunger: 0 });
  traits.hunger = clamp((traits.hunger ?? 0) + dt / (DAY * 0.5), 0, 1);

  // Damage reaction has priority (once per hit).
  if (c.ai.hurtAt !== undefined && c.ai.hurtAt >= c.ai.since && c.ai.state !== 'return') {
    c.ai.hurtAt = undefined;
    onHurt(ctx, site, c, sp);
  }
  const state = c.ai.state as AiState;

  // Perception of players (not while returning, eating or already engaged).
  const calm = state === 'idle' || state === 'graze' || state === 'wander' || state === 'eat' || state === 'alert';
  if (calm) {
    const threat = perceive(ctx, site, c, sp);
    if (threat) {
      const gain = 2.2 * (1 - threat.d / threat.range) + (threat.d < threat.range * 0.25 ? 3 : 0);
      c.ai.alert = clamp(c.ai.alert + dt * gain * (sp.hostile ? Math.max(0.3, ctx.state.meta.settings.enemies.aggression) : 1), 0, 1.5);
      if (c.ai.alert >= 0.5 && state !== 'alert') {
        c.ai.target = threat.p.id;
        setState(ctx, c, 'alert', ctx.now + (canAggro(ctx, sp) ? 0.8 : 0.6));
      }
    } else {
      c.ai.alert = Math.max(0, c.ai.alert - dt * 0.25);
    }
  }

  switch (c.ai.state as AiState) {
    case 'idle':
    case 'graze':
    case 'eat':
      if (c.hp < c.maxHp) c.hp = Math.min(c.maxHp, c.hp + c.maxHp * 0.004 * dt);
      if (mediumOf(sp) === 'air') {
        // Birds circle their home.
        const a = ctx.now * 0.3 + (hashString(c.id) % 628) / 100;
        moveToward(ctx, site, c, sp, c.ai.homeX + Math.cos(a) * 14, c.ai.homeZ + Math.sin(a) * 14, walk * 1.5, dt);
      } else settleHeight(ctx, site, c, sp, dt);
      if (ctx.now >= (c.ai.until ?? 0)) pickWander(ctx, site, c, sp);
      maybeHunt(ctx, site, c, sp);
      break;
    case 'wander': {
      const gx = c.ai.gx ?? c.ai.homeX, gz = c.ai.gz ?? c.ai.homeZ;
      const moved = moveToward(ctx, site, c, sp, gx, gz, walk, dt);
      if (!moved || Math.hypot(gx - c.x, gz - c.z) < 1 || ctx.now >= (c.ai.until ?? 0)) {
        setState(ctx, c, sp.role === 'herbivore' ? 'graze' : 'idle', ctx.now + ctx.rng(`ai:idle:${c.id}`).range(2, 7));
      }
      maybeHunt(ctx, site, c, sp);
      break;
    }
    case 'alert': {
      const t = threatPos(ctx, site, c.ai.target);
      if (t) c.yaw = turnToward(c.yaw, Math.atan2(t.x - c.x, t.z - c.z), dt * 6);
      settleHeight(ctx, site, c, sp, dt);
      if (ctx.now >= (c.ai.until ?? 0)) {
        const p = targetPlayer(ctx, site, c);
        if (!p || c.ai.alert < 0.5) { setState(ctx, c, 'idle', ctx.now + 2); break; }
        if (canAggro(ctx, sp)) setState(ctx, c, 'chase', ctx.now + 30);
        else if (c.ai.alert >= 1 || sp.role === 'herbivore') startFlee(ctx, c, p.id, 6 + (sp.mass[1] < 10 ? 2 : 0));
        else setState(ctx, c, 'idle', ctx.now + 1);
      }
      break;
    }
    case 'flee': {
      const t = threatPos(ctx, site, c.ai.target);
      const far = t ? Math.hypot(t.x - c.x, t.z - c.z) > 48 : true;
      if (!t || far || ctx.now >= (c.ai.until ?? 0)) {
        c.ai.homeX = c.x; c.ai.homeZ = c.z; // settle where it escaped to
        c.ai.alert = 0.4;
        setState(ctx, c, 'idle', ctx.now + 3);
        break;
      }
      const moved = moveToward(ctx, site, c, sp, t.x, t.z, run, dt, true);
      if (!moved) moveToward(ctx, site, c, sp, c.ai.homeX, c.ai.homeZ, run, dt);
      if (mediumOf(sp) === 'air') settleHeight(ctx, site, c, sp, dt, Math.max(c.y, t.y + 18));
      break;
    }
    case 'chase': {
      const p = targetPlayer(ctx, site, c);
      const homeD = Math.hypot(c.x - c.ai.homeX, c.z - c.ai.homeZ);
      if (!p || homeD > (c.boss ? LEASH * 1.4 : LEASH) || ctx.now >= (c.ai.until ?? 0) || p.status.mode === 'creative') {
        setState(ctx, c, 'return');
        break;
      }
      if (c.hp < c.maxHp * 0.2 && !c.boss) { startFlee(ctx, c, p.id, 8); break; }
      const d = Math.hypot(p.location.x - c.x, p.location.z - c.z) - 0.35 - creatureRadius(ctx, c);
      const reach = reachOf(ctx, c, sp);
      if (d <= reach && ctx.now >= (c.ai.nextAttack ?? 0)) {
        setState(ctx, c, 'windup', ctx.now + WINDUP / (c.boss ? 1.2 : 1));
        break;
      }
      if (d > reach * 0.8) moveToward(ctx, site, c, sp, p.location.x, p.location.z, run, dt);
      else c.yaw = turnToward(c.yaw, Math.atan2(p.location.x - c.x, p.location.z - c.z), dt * 8);
      if (mediumOf(sp) === 'air') settleHeight(ctx, site, c, sp, dt, p.location.y + 1);
      break;
    }
    case 'windup': {
      const p = targetPlayer(ctx, site, c);
      if (!p) { setState(ctx, c, 'return'); break; }
      c.yaw = turnToward(c.yaw, Math.atan2(p.location.x - c.x, p.location.z - c.z), dt * 4);
      if (ctx.now >= (c.ai.until ?? 0)) {
        const d = Math.hypot(p.location.x - c.x, p.location.z - c.z) - 0.35 - creatureRadius(ctx, c);
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
        const dx = p.location.x - c.x, dz = p.location.z - c.z;
        const facing = (fx * dx + fz * dz) / (Math.hypot(dx, dz) || 1);
        if (d <= reachOf(ctx, c, sp) + 0.6 && facing > 0.2 && Math.abs(p.location.y - c.y) < 2.5) creatureHitsPlayer(ctx, c, p);
        c.ai.nextAttack = ctx.now + (sp.attackCooldown ?? 1.5) / (c.boss ? 1.2 : 1);
        setState(ctx, c, 'recover', ctx.now + 0.35);
      }
      break;
    }
    case 'recover':
      settleHeight(ctx, site, c, sp, dt);
      if (ctx.now >= (c.ai.until ?? 0)) {
        const p = targetPlayer(ctx, site, c);
        if (p && p.status.alive) setState(ctx, c, 'chase', ctx.now + 30);
        else setState(ctx, c, 'return');
      }
      break;
    case 'return': {
      c.hp = Math.min(c.maxHp, c.hp + c.maxHp * 0.03 * dt);
      c.ai.alert = 0;
      const d = Math.hypot(c.ai.homeX - c.x, c.ai.homeZ - c.z);
      const moved = moveToward(ctx, site, c, sp, c.ai.homeX, c.ai.homeZ, d > 25 ? run * 0.7 : walk, dt);
      if (d < 5 || !moved) {
        if (!moved) { c.ai.homeX = c.x; c.ai.homeZ = c.z; }
        c.ai.target = undefined;
        setState(ctx, c, 'idle', ctx.now + 3);
      }
      break;
    }
    case 'hunt': {
      const prey = c.ai.target ? site.creatures[c.ai.target] : undefined;
      if (!prey || ctx.now >= (c.ai.until ?? 0)) { c.ai.target = undefined; setState(ctx, c, 'return'); break; }
      const d = Math.hypot(prey.x - c.x, prey.z - c.z) - creatureRadius(ctx, prey) - creatureRadius(ctx, c);
      if (d <= reachOf(ctx, c, sp)) {
        killCreature(ctx, site, prey, { id: c.id, kind: 'creature', x: c.x, z: c.z });
        traits.hunger = 0;
        c.ai.target = undefined;
        setState(ctx, c, 'eat', ctx.now + 8);
        break;
      }
      moveToward(ctx, site, c, sp, prey.x, prey.z, run * 0.95, dt);
      if (mediumOf(sp) === 'air') settleHeight(ctx, site, c, sp, dt, prey.y + 0.5);
      break;
    }
    default:
      setState(ctx, c, 'idle', ctx.now + 2);
  }
  if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) delete site.creatures[c.id];
}

/** Hungry predators occasionally pick a nearby prey individual from their diet. */
function maybeHunt(ctx: SimContext, site: SiteState, c: CreatureState, sp: SpeciesArchetypeDef): void {
  if ((c.traits?.hunger ?? 0) < 0.6 || !sp.diet?.length) return;
  if (sp.role !== 'carnivore' && sp.role !== 'omnivore') return;
  // Staggered: each individual looks around about once per second.
  if ((ctx.state.meta.tick + (hashString(c.id) % 20)) % 20 !== 0) return;
  const range = sp.perception ?? 20;
  let best: CreatureState | null = null, bd = Infinity;
  for (const o of Object.values(site.creatures)) {
    if (o.id === c.id || !sp.diet.includes(o.species)) continue;
    const d = Math.hypot(o.x - c.x, o.z - c.z);
    if (d < range && d < bd) { best = o; bd = d; }
  }
  if (!best) return;
  c.ai.target = best.id;
  setState(ctx, c, 'hunt', ctx.now + 20);
  // The prey notices the charge.
  best.ai.alert = 1;
  startFlee(ctx, best, c.id, 10);
}

/** Frame-tier system: every materialized creature. */
export function updateCreatures(ctx: SimContext, dt: number): void {
  for (const site of Object.values(ctx.state.sites)) {
    for (const c of Object.values(site.creatures)) updateCreature(ctx, site, c, dt);
  }
}

/** Fast-tier system: status effects on creatures. */
export function updateCreatureStatus(ctx: SimContext): void {
  updateCreatureEffects(ctx, (c) => tickEffects(ctx, c, c.id));
}
