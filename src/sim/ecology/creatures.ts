/**
 * Ecology and creature AI.
 *
 * The planet ring is split into ecological regions (REGION_W tiles). Each region tracks a
 * population per species, seeded from biome/zone suitability and updated daily with logistic
 * growth, predation pressure (carnivores eat herbivores) and recolonization from neighbours.
 * Hunting depletes populations; habitat destruction lowers carrying capacity.
 *
 * Only individuals near players are simulated as entities: they are drawn from (and returned to)
 * the regional population as players move, so the ecosystem persists without simulating every
 * animal. Entities run a small state machine (wander / flee / chase / attack) with platformer
 * locomotion per body type (walk, hop, fly, swim). Bosses have health-based phases.
 */
import { clamp } from '../../core/math';
import { fx, newId, notify, type SimContext } from '../context';
import type { SpeciesArchetypeDef } from '../content/types';
import type { CreatureState, PlayerState, RegionState } from '../state';
import { DAY, REGION_W } from '../state';
import { ABYSS_TOP, CAVERN_TOP, LIQ_WATER, TILE_METERS, WORLD_HEIGHT, wrapDx, zoneAt, type Zone } from '../world/constants';
import { moveBody, type Body } from '../actor/physics';
import { closedDoorAhead, damageDoor, shutBetween } from '../world/doors';
import { canStand } from '../world/spawn';
import { sunElevation } from '../world/weather';
import { creatureAttack } from '../combat/combat';
import { tickEffects } from '../actor/effects';
import { gravityOn, worldGravity, ZERO_G } from '../world/gravity';

const ACTIVE_RADIUS = 150;
const SPAWN_MIN = 42;
const SPAWN_MAX = 95;
const ROLE_K: Record<string, number> = { herbivore: 14, omnivore: 6, carnivore: 3, decomposer: 8, producer: 0 };

// ───────────── regions ─────────────

export function regionIndex(ctx: SimContext, x: number): number {
  return Math.floor(ctx.world.wrap(Math.floor(x)) / REGION_W);
}

function speciesZones(sp: SpeciesArchetypeDef): Set<string> {
  return new Set(sp.zone);
}

function suits(sp: SpeciesArchetypeDef, biome: string): boolean {
  return sp.biomes.includes('*') || sp.biomes.includes(biome);
}

/** Carrying capacity of a species in a region. */
export function capacity(ctx: SimContext, idx: number, sp: SpeciesArchetypeDef, r?: RegionState): number {
  if (sp.boss) return 0;
  const x = idx * REGION_W + REGION_W / 2;
  const biome = ctx.world.biomeAt(x);
  if (!suits(sp, biome.id)) {
    // Universal cave dwellers live everywhere underground.
    return 0;
  }
  const subterranean = sp.zone.every((z) => z === 'underground' || z === 'cavern' || z === 'abyss');
  const fert = subterranean ? 0.8 : clamp(biome.fertility, 0.1, 1.5);
  const habitat = r ? r.habitat : 1;
  const base = ROLE_K[sp.role] ?? 4;
  const size = clamp(80 / Math.max(5, (sp.mass[0] + sp.mass[1]) / 2), 0.4, 2.5);
  return Math.round(base * fert * (subterranean ? 1 : habitat) * size);
}

export function getRegion(ctx: SimContext, idx: number): RegionState {
  const key = String(idx);
  let r = ctx.state.world.regions[key];
  if (!r) {
    r = { habitat: 1, pollution: 0, pop: {}, biomass: 1, lastDay: Math.floor(ctx.now / DAY) };
    for (const sp of ctx.content.list('species')) {
      const k = capacity(ctx, idx, sp, r);
      if (k > 0) r.pop[sp.id] = Math.round(k * 0.75);
    }
    ctx.state.world.regions[key] = r;
  }
  return r;
}

/** Daily population dynamics for regions that exist (touched by players). */
export function ecologyDay(ctx: SimContext): void {
  const today = Math.floor(ctx.now / DAY);
  const nRegions = Math.max(1, Math.floor(ctx.world.width / REGION_W));
  for (const [key, r] of Object.entries(ctx.state.world.regions)) {
    const idx = Number(key);
    const days = clamp(today - r.lastDay, 0, 30);
    if (days <= 0) continue;
    r.lastDay = today;
    // Habitat slowly recovers toward 1 (regrowth) unless polluted.
    r.habitat = clamp(r.habitat + 0.01 * days * (1 - r.pollution), 0.05, 1);
    r.pollution = clamp(r.pollution * Math.pow(0.97, days), 0, 1);
    let herb = 0, carn = 0;
    for (const [id, n] of Object.entries(r.pop)) {
      const sp = ctx.content.maps.species.get(id);
      if (!sp) continue;
      if (sp.role === 'herbivore') herb += n;
      if (sp.role === 'carnivore') carn += n;
    }
    for (let d = 0; d < days; d++) {
      for (const sp of ctx.content.list('species')) {
        const K = capacity(ctx, idx, sp, r);
        const n = r.pop[sp.id] ?? 0;
        if (K <= 0 && n <= 0) continue;
        let growth = 0.25 * n * (1 - n / Math.max(1, K));
        if (sp.role === 'herbivore') growth -= 0.04 * carn * (n / Math.max(1, herb));
        if (sp.role === 'carnivore') growth *= herb > 4 ? 1 : 0.3;
        let next = n + growth;
        // Recolonization from neighbours when locally extinct.
        if (next < 1 && K > 0) {
          const left = ctx.state.world.regions[String((idx - 1 + nRegions) % nRegions)]?.pop[sp.id] ?? K;
          const right = ctx.state.world.regions[String((idx + 1) % nRegions)]?.pop[sp.id] ?? K;
          if (left + right > 2) next += 1;
        }
        r.pop[sp.id] = Math.max(0, Math.round(next * 100) / 100);
      }
    }
  }
}

// ───────────── spawning / despawning ─────────────

function activeCount(ctx: SimContext, region: number, species: string): number {
  let n = 0;
  for (const c of Object.values(ctx.state.creatures)) if (c.region === region && c.species === species) n++;
  return n;
}

function isNight(ctx: SimContext): boolean {
  return sunElevation(ctx.now) < -0.05;
}

function spawnCandidate(ctx: SimContext, p: PlayerState, zone: Zone | 'water', sp: SpeciesArchetypeDef, x: number): { x: number; y: number } | null {
  const w = ctx.world;
  const surf = w.surfaceY(x);
  const bw = sp.body.w, bh = sp.body.h;
  if (sp.body.move === 'swim' || zone === 'water') {
    for (let y = surf - 2; y < surf + 40; y++) {
      if (w.tiles.liq(Math.floor(x), y) > 200 && w.tiles.liqType(Math.floor(x), y) === LIQ_WATER && w.tiles.liq(Math.floor(x), y - 1) > 100) return { x, y: y + 0.9 };
    }
    return null;
  }
  if (sp.body.move === 'fly' && (zone === 'sky' || zone === 'surface')) {
    const y = surf - 6 - Math.floor(ctx.rng('flyy').range(0, 18));
    if (!w.solidAt(Math.floor(x), y) && !w.solidAt(Math.floor(x), y - 1)) return { x, y };
    return null;
  }
  if (zone === 'surface') {
    for (let y = surf - 12; y <= surf + 12; y++) if (canStand(ctx, x, y, bw, bh)) return { x, y };
    return null;
  }
  // Underground: random depth near the player within the zone band.
  const py = Math.floor(p.location.y);
  for (let t = 0; t < 6; t++) {
    const y0 = clamp(py + Math.floor(ctx.rng('cavey').range(-35, 35)), surf + 20, WORLD_HEIGHT - 12);
    if (zoneAt(y0, surf) !== zone) continue;
    for (let y = y0; y < y0 + 24 && y < WORLD_HEIGHT - 2; y++) {
      if (sp.body.move === 'fly') {
        if (!w.solidAt(Math.floor(x), y) && !w.solidAt(Math.floor(x), y - 1) && !w.solidAt(Math.floor(x), y + 1)) return { x, y: y + 0.9 };
      } else if (canStand(ctx, x, y, bw, bh)) return { x, y };
    }
  }
  return null;
}

/** Fast tier: keep a population of creature entities around each player. */
export function updateSpawning(ctx: SimContext): void {
  const settings = ctx.state.meta.settings;
  const w = ctx.world;
  const players = Object.values(ctx.state.players).filter((p) => p.online !== false && p.status.alive);
  // Despawn far creatures (returning them to their region's population).
  for (const c of Object.values(ctx.state.creatures)) {
    let near = false;
    for (const p of players) {
      if (Math.abs(wrapDx(c.x, p.location.x, w.width)) < ACTIVE_RADIUS + (c.boss ? 200 : 0) && Math.abs(c.y - p.location.y) < 120) {
        near = true;
        break;
      }
    }
    if (!near) {
      delete ctx.state.creatures[c.id];
      delete ctx.transient.creatureMotion[c.id];
    }
  }
  // Nothing lives in empty space.
  if (!players.length || w.geo.params.void) return;
  const night = isNight(ctx);
  const density = settings.enemies.density ?? 1;
  for (const p of players) {
    let nearby = 0, hostileNear = 0;
    for (const c of Object.values(ctx.state.creatures)) {
      if (Math.abs(wrapDx(c.x, p.location.x, w.width)) < 110 && Math.abs(c.y - p.location.y) < 80) {
        nearby++;
        if (ctx.content.maps.species.get(c.species)?.hostile) hostileNear++;
      }
    }
    const surf = w.surfaceY(p.location.x);
    const pzone = zoneAt(p.location.y, w.groundLine(p.location.x));
    const cap = Math.round((pzone === 'surface' || pzone === 'sky' ? 9 : 7) * Math.max(0.3, density));
    if (nearby >= cap) continue;
    const rng = ctx.rng(`spawn:${p.id}`);
    if (!rng.chance(0.35)) continue;
    const side = rng.chance(0.5) ? 1 : -1;
    const x = w.wrap(p.location.x + side * rng.range(SPAWN_MIN, SPAWN_MAX));
    const zone: Zone = pzone === 'sky' ? 'surface' : pzone;
    const ridx = regionIndex(ctx, x);
    const region = getRegion(ctx, ridx);
    const biome = w.biomeAt(x).id;
    // Candidate species: suitable zone/biome, available population, time-of-day rules.
    const cands: Array<[SpeciesArchetypeDef, number]> = [];
    for (const [id, n] of Object.entries(region.pop)) {
      const sp = ctx.content.maps.species.get(id);
      if (!sp || sp.boss || n < 1) continue;
      const zones = speciesZones(sp);
      const z = zones.has(zone) || (zone === 'surface' && zones.has('water') && sp.body.move === 'swim');
      if (!z || !suits(sp, biome)) continue;
      if (sp.hostile) {
        if (!settings.enemies.enabled || settings.difficulty === 'peaceful') continue;
        if (zone === 'surface' && sp.nocturnal && !night) continue;
        if (zone === 'surface' && !night && sp.role === 'decomposer') continue;
        if (hostileNear >= Math.ceil(cap * 0.6)) continue;
      } else if (sp.nocturnal && !night) continue;
      if (activeCount(ctx, ridx, id) >= Math.floor(n)) continue;
      cands.push([sp, n * (sp.hostile && zone !== 'surface' ? 1.5 : 1)]);
    }
    if (!cands.length) continue;
    const sp = rng.weighted(cands, (c) => c[1])[0];
    const spot = spawnCandidate(ctx, p, zone, sp, x);
    if (!spot) continue;
    const group = sp.group ? rng.int(sp.group[0], sp.group[1]) : 1;
    for (let i = 0; i < group; i++) {
      if (activeCount(ctx, ridx, sp.id) >= Math.floor(region.pop[sp.id] ?? 0)) break;
      const gx = w.wrap(spot.x + i * (sp.body.w + 0.6) * (rng.chance(0.5) ? 1 : -1));
      const s2 = i === 0 ? spot : (canStand(ctx, gx, spot.y, sp.body.w, sp.body.h) || sp.body.move === 'fly' ? { x: gx, y: spot.y } : null);
      if (s2) spawnCreature(ctx, sp, s2.x, s2.y, ridx);
    }
  }
}

export function spawnCreature(ctx: SimContext, sp: SpeciesArchetypeDef, x: number, y: number, region: number, opts: { boss?: boolean } = {}): CreatureState {
  const id = newId(ctx, 'c');
  const rng = ctx.rng(`cspawn:${id}`);
  const sizeVar = sp.boss ? 1 : rng.range(0.9, 1.1);
  const maxHp = Math.round(sp.hp * sizeVar * (sp.boss ? ({ peaceful: 0.5, easy: 0.75, normal: 1, hard: 1.3 }[ctx.state.meta.settings.difficulty] ?? 1) : 1));
  const c: CreatureState = {
    id, species: sp.id, x: ctx.world.wrap(x), y, vx: 0, vy: 0, facing: rng.chance(0.5) ? 1 : -1, hp: maxHp, maxHp, region,
    ai: { state: 'wander', since: ctx.now, homeX: x, alert: 0 }, effects: [],
    ...(opts.boss || sp.boss ? { boss: true } : {}),
  };
  ctx.state.creatures[id] = c;
  ctx.events.emit('creature.spawned', { creatureId: id, species: sp.id, x: c.x, y });
  return c;
}

// ───────────── AI + locomotion ─────────────

function nearestPlayer(ctx: SimContext, c: CreatureState, range: number): { p: PlayerState; dx: number; dy: number; d: number } | null {
  let best: { p: PlayerState; dx: number; dy: number; d: number } | null = null;
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false || p.status.mode === 'creative') continue;
    const dx = wrapDx(c.x, p.location.x, ctx.world.width);
    const dy = p.location.y - c.y;
    const d = Math.hypot(dx, dy);
    if (d <= range && (!best || d < best.d)) best = { p, dx, dy, d };
  }
  return best;
}

/** Feet position of whatever a creature is targeting (a player or a registered target), or null. */
function targetPos(ctx: SimContext, id: string | undefined): { x: number; y: number; player?: PlayerState } | null {
  if (!id) return null;
  const p = ctx.state.players[id];
  if (p) return p.status.alive && p.online !== false ? { x: p.location.x, y: p.location.y, player: p } : null;
  for (const t of ctx.transient.targets) {
    const pos = t.position(id);
    if (pos) return pos;
  }
  return null;
}

/** Nearest non-player prey (settlers…) within range. */
function nearestOther(ctx: SimContext, c: CreatureState, range: number): { id: string; d: number } | null {
  let best: { id: string; d: number } | null = null;
  for (const t of ctx.transient.targets) {
    const n = t.nearest(c, range);
    if (n && (!best || n.d < best.d)) best = { id: n.id, d: n.d };
  }
  return best;
}

/** Frame tier: AI decisions (throttled) and movement for every creature. */
export function updateCreatures(ctx: SimContext, dt: number): void {
  const w = ctx.world;
  const weightless = worldGravity(ctx) < ZERO_G;
  const Gw = 64 * worldGravity(ctx);
  const tick = ctx.state.meta.tick;
  for (const c of Object.values(ctx.state.creatures)) {
    // Creatures have no thrusters either: a weightless world keeps a little pull on them.
    const G = weightless ? 64 * Math.max(0.3, gravityOn(ctx, c.x, c.y, 1)) : Gw;
    const sp = ctx.content.maps.species.get(c.species);
    if (!sp) {
      delete ctx.state.creatures[c.id];
      continue;
    }
    let cm = ctx.transient.creatureMotion[c.id];
    if (!cm) cm = ctx.transient.creatureMotion[c.id] = { grounded: false, stuck: 0, jumpCd: 0 };
    cm.jumpCd = Math.max(0, cm.jumpCd - dt);
    const speed = (sp.speed / TILE_METERS) * 0.55 * (c.boss ? 1 + (c.ai.phase ?? 0) * 0.25 : 1);
    const perception = sp.perception ?? (sp.hostile ? 16 : 10);
    // ── decide (every 6 ticks, staggered) ──
    if ((tick + c.id.length * 7 + c.id.charCodeAt(c.id.length - 1)) % 6 === 0) decide(ctx, c, sp, perception);
    // ── steer ──
    const target = targetPos(ctx, c.ai.target);
    let dir = 0, wantUp = 0;
    const st = c.ai.state;
    if ((st === 'chase' || st === 'attack') && target) {
      const dx = wrapDx(c.x, target.x, w.width);
      dir = Math.abs(dx) > 0.4 ? Math.sign(dx) : 0;
      wantUp = target.y - 1.2 - (c.y - sp.body.h / 2);
    } else if (st === 'flee' && target) {
      dir = -Math.sign(wrapDx(c.x, target.x, w.width)) || c.facing;
      wantUp = -4;
    } else if (st === 'wander') {
      const gx = c.ai.gx ?? c.x;
      const dx = wrapDx(c.x, gx, w.width);
      dir = Math.abs(dx) > 0.6 ? Math.sign(dx) : 0;
      wantUp = (c.ai.gy ?? c.y) - c.y;
    }
    if (dir !== 0) c.facing = dir > 0 ? 1 : -1;
    const mult = st === 'flee' ? 1.15 : st === 'chase' || st === 'attack' ? 1 : 0.4;
    const body: Body = { x: c.x, y: c.y, vx: c.vx, vy: c.vy, w: sp.body.w, h: sp.body.h, grounded: cm.grounded };
    const inWater = w.tiles.liq(Math.floor(c.x), Math.floor(c.y - sp.body.h / 2)) > 80;
    const knocked = Math.abs(c.vx) > speed * 1.2;
    if (sp.body.move === 'fly') {
      const tvx = dir * speed * mult;
      const tvy = clamp(wantUp, -1, 1) * speed * 0.7 * (st === 'wander' ? 0.5 : 1) + Math.sin((ctx.now + c.hp) * 3) * 1.2;
      body.vx += (tvx - body.vx) * Math.min(1, 4 * dt);
      body.vy += (tvy - body.vy) * Math.min(1, 4 * dt);
    } else if (sp.body.move === 'swim') {
      if (inWater) {
        body.vx += (dir * speed * mult - body.vx) * Math.min(1, 3 * dt);
        body.vy += (clamp(wantUp, -1, 1) * speed * 0.5 - body.vy) * Math.min(1, 3 * dt);
      } else {
        body.vy = Math.min(40, body.vy + G * dt);
        body.vx *= 0.9;
      }
    } else {
      if (!knocked) {
        const tvx = dir * speed * mult * (inWater ? 0.5 : 1);
        if (sp.body.move === 'hop') {
          if (cm.grounded) {
            body.vx *= 0.7;
            if (dir !== 0 && cm.jumpCd <= 0) {
              body.vy = -Math.sqrt(2 * G * (st === 'chase' ? 5 : 2.5));
              body.vx = tvx * 1.4;
              cm.jumpCd = st === 'chase' ? 0.5 : 1.2;
            }
          }
        } else body.vx += (tvx - body.vx) * Math.min(1, (cm.grounded ? 10 : 3) * dt);
      } else body.vx *= cm.grounded ? 0.85 : 0.97;
      body.vy = Math.min(inWater ? 4 : 44, body.vy + G * (inWater ? 0.3 : 1) * dt);
      if (inWater && dir !== 0) body.vy = Math.min(body.vy, -2);
    }
    const prevX = body.x;
    const r = moveBody(w, body, dt, { canStep: sp.body.move === 'walk' });
    // A closed door between a hostile and its prey: batter it down instead of trying to climb it.
    const door = sp.hostile && r.hitWall && dir !== 0 && target && (st === 'chase' || st === 'attack') && Math.sign(wrapDx(c.x, target.x, w.width)) === dir
      ? closedDoorAhead(ctx, body.x, body.y, sp.body.w, sp.body.h, dir) : null;
    if (door) {
      if (ctx.now >= (c.ai.nextAttack ?? 0)) {
        c.ai.nextAttack = ctx.now + (sp.attackCooldown ?? 1.4);
        const diff = { peaceful: 0, easy: 0.6, normal: 1, hard: 1.4 }[ctx.state.meta.settings.difficulty] ?? 1;
        const dmg = Object.values(sp.damage ?? {}).reduce<number>((a, v) => a + (v ?? 0), 0) * diff * (c.boss ? 3 : 1);
        damageDoor(ctx, door, Math.max(1, dmg), c.id);
      }
    } else if (sp.body.move === 'walk' && r.hitWall && cm.grounded && cm.jumpCd <= 0) {
      body.vy = -Math.sqrt(2 * G * Math.min(4.5, sp.body.h + 1.6));
      cm.jumpCd = 0.6;
    }
    cm.stuck = Math.abs(body.x - prevX) < 0.01 && dir !== 0 ? cm.stuck + dt : 0;
    c.x = w.wrap(body.x);
    c.y = clamp(body.y, sp.body.h + 0.1, WORLD_HEIGHT - 0.1);
    c.vx = body.vx;
    c.vy = body.vy;
    cm.grounded = body.grounded;
    // Lava kills non-abyss creatures.
    if (w.tiles.liqType(Math.floor(c.x), Math.floor(c.y - 0.3)) === 2 && !sp.zone.includes('abyss')) {
      c.hp -= 40 * dt;
      if (c.hp <= 0) {
        delete ctx.state.creatures[c.id];
        continue;
      }
    }
    // ── attack ──
    if (st === 'attack' && target && sp.damage) {
      const reach = (sp.reach ?? 1.1) / TILE_METERS * 0.6 + sp.body.w / 2 + 0.6;
      const dx = Math.abs(wrapDx(c.x, target.x, w.width));
      const dy = Math.abs(target.y - 1.3 - (c.y - sp.body.h / 2));
      const next = c.ai.nextAttack ?? 0;
      // No bite through a shut door or palisade: they batter it instead (above).
      const shut = dx < reach && shutBetween(ctx, c.x, c.y, sp.body.h, wrapDx(c.x, target.x, w.width));
      if (!shut && dx < reach && dy < sp.body.h / 2 + 1.8 && ctx.now >= next) {
        if (target.player) creatureAttack(ctx, c, target.player);
        else attackOther(ctx, c, sp, c.ai.target!);
        c.ai.nextAttack = ctx.now + (sp.attackCooldown ?? 1.4) / (c.boss ? 1 + (c.ai.phase ?? 0) * 0.3 : 1);
        fx(ctx, 'bite', target.x, target.y - 1.3, 0, c.species);
      }
    }
  }
}

/** A creature's attack on a registered (non-player) target, scaled like attacks on players. */
function attackOther(ctx: SimContext, c: CreatureState, sp: SpeciesArchetypeDef, id: string): void {
  const diff = { peaceful: 0, easy: 0.6, normal: 1, hard: 1.4 }[ctx.state.meta.settings.difficulty] ?? 1;
  const aggr = ctx.state.meta.settings.enemies.aggression ?? 1;
  const phase = c.boss ? 1 + (c.ai.phase ?? 0) * 0.35 : 1;
  for (const t of ctx.transient.targets) {
    if (!t.position(id)) continue;
    for (const [type, amt] of Object.entries(sp.damage ?? {})) if (amt) t.hit(id, c, amt * diff * aggr * phase, type);
    return;
  }
}

function decide(ctx: SimContext, c: CreatureState, sp: SpeciesArchetypeDef, perception: number): void {
  const w = ctx.world;
  const range = perception * (c.ai.alert > 0 ? 1.8 : 1);
  const near = nearestPlayer(ctx, c, range);
  c.ai.alert = Math.max(0, c.ai.alert - 0.1);
  const hurtRecently = c.ai.hurtAt !== undefined && ctx.now - c.ai.hurtAt < 6;
  const lowHp = c.hp < c.maxHp * 0.3;
  const prev = c.ai.state;
  if (c.boss) bossPhase(ctx, c, sp);
  // Hostiles also hunt settlers when one is closer than any player.
  const other = sp.hostile && ctx.transient.targets.length ? nearestOther(ctx, c, range) : null;
  const prey = other && (!near || other.d < near.d) ? other : near ? { id: near.p.id, d: near.d } : null;
  if (sp.hostile && prey && !(lowHp && !c.boss && sp.role !== 'decomposer' && ctx.rng(`fleeroll:${c.id}`).chance(0.3))) {
    c.ai.target = prey.id;
    const reach = (sp.reach ?? 1.1) / TILE_METERS * 0.6 + sp.body.w / 2 + 1.2;
    c.ai.state = prey.d < reach + 1 ? 'attack' : 'chase';
  } else if (!sp.hostile && near && (hurtRecently || near.d < 5)) {
    // Prey flees; large omnivores (boar) retaliate when hurt.
    if (hurtRecently && sp.role === 'omnivore' && sp.mass[1] > 40) {
      c.ai.target = near.p.id;
      c.ai.state = near.d < 3 ? 'attack' : 'chase';
    } else {
      c.ai.target = near.p.id;
      c.ai.state = 'flee';
    }
  } else if (hurtRecently && targetPos(ctx, c.ai.target)) {
    c.ai.state = sp.hostile || sp.role === 'omnivore' ? 'chase' : 'flee';
  } else {
    c.ai.state = 'wander';
    c.ai.target = undefined;
    const until = c.ai.until ?? 0;
    if (ctx.now > until) {
      const rng = ctx.rng(`wander:${c.id}`);
      const range = sp.body.move === 'fly' ? 20 : 14;
      c.ai.gx = w.wrap(c.ai.homeX + rng.range(-range, range));
      c.ai.gy = sp.body.move === 'fly' || sp.body.move === 'swim' ? c.y + rng.range(-5, 5) : c.y;
      c.ai.until = ctx.now + rng.range(2, 7);
      if (rng.chance(0.35)) c.ai.gx = c.x; // idle a while
    }
  }
  if (c.ai.state !== prev) c.ai.since = ctx.now;
  // Effects (bleeding, poison) tick on creatures too.
  const res = tickEffects(ctx, c, c.id);
  for (const d of res.damage) c.hp -= d.amount;
  if (res.vitals.health && res.vitals.health < 0) c.hp += res.vitals.health;
  if (c.hp <= 0) delete ctx.state.creatures[c.id];
}

function bossPhase(ctx: SimContext, c: CreatureState, sp: SpeciesArchetypeDef): void {
  const phases = sp.boss?.phases ?? 1;
  const phase = Math.min(phases - 1, Math.floor((1 - c.hp / c.maxHp) * phases));
  if (phase > (c.ai.phase ?? 0)) {
    c.ai.phase = phase;
    notify(ctx, undefined, 'msg.bossPhase', { boss: sp.id, phase: phase + 1 }, 'warn');
    fx(ctx, 'roar', c.x, c.y - sp.body.h / 2, phase, sp.id);
    // Summon minions from the deep.
    const minion = ctx.content.maps.species.get('cave_crawler');
    if (minion) for (let i = 0; i < phase + 1; i++) spawnCreature(ctx, minion, ctx.world.wrap(c.x + (i % 2 ? 4 : -4)), c.y, c.region);
  }
}

/** Awaken a boss near a position (e.g. activating an ancient terminal). */
export function summonBoss(ctx: SimContext, speciesId: string, x: number, y: number, by?: string): CreatureState | null {
  const sp = ctx.content.maps.species.get(speciesId);
  if (!sp?.boss) return null;
  for (const c of Object.values(ctx.state.creatures)) if (c.species === speciesId) return null; // only one at a time
  // Find room for the body near (x, y).
  for (let off = 0; off < 30; off++) {
    for (const s of [1, -1]) {
      const cx = ctx.world.wrap(x + off * s);
      for (let dy = -6; dy <= 10; dy++) {
        if (canStand(ctx, cx, Math.floor(y) + dy, sp.body.w, sp.body.h)) {
          const c = spawnCreature(ctx, sp, cx, Math.floor(y) + dy, regionIndex(ctx, cx), { boss: true });
          if (by) c.ai.target = by;
          c.ai.alert = 1;
          notify(ctx, undefined, 'msg.bossAwakens', { boss: sp.id }, 'bad');
          ctx.events.emit('history.recorded', { kind: 'boss', text: 'hist.bossAwakens', data: { boss: sp.id }, importance: 0.6 });
          return c;
        }
      }
    }
  }
  return null;
}

/** Clearing land (felling, digging grass) lowers habitat quality of the region. */
export function disturbHabitat(ctx: SimContext, x: number, amount: number): void {
  const r = getRegion(ctx, regionIndex(ctx, x));
  r.habitat = clamp(r.habitat - amount, 0.05, 1);
}

export { CAVERN_TOP, ABYSS_TOP };
