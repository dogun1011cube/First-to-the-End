/**
 * SYSTEMS 09–10 — Combat and weapons.
 *
 * Server-validated melee and ranged attacks: cooldown (scaled by attack_speed), stamina, reach,
 * facing cone, vertical tolerance, ammunition. Damage is typed (DamageMap) and mitigated by armor
 * with the same K/(K+armor) curve players use. Critical hits (crit_chance), sneak attacks on
 * unaware targets, weapon quality and durability, weapon wear, knockback and on-hit status effects
 * are all applied here. Projectiles are transient simulated entities (swept sphere tests against
 * creatures, players, terrain and structures). Creature death drops loot, removes the individual
 * from its regional population and feeds progression (XP, kill stats, achievements).
 *
 * Defensive options: a held guard (input.block) mitigates frontal hits by block_power at a stamina
 * cost (guard breaks when stamina runs out) and a dodge dash grants brief invulnerability.
 */
import { clamp } from '../../core/math';
import { newId, notify, type SimContext } from '../context';
import type { CreatureState, GroundItem, ItemStack, PlayerState, SiteState } from '../state';
import type { DamageMap, SpeciesArchetypeDef, WeaponDef } from '../content/types';
import { stat } from '../actor/stats';
import { equipped, isBroken, wear } from '../actor/equipment';
import { applyEffect, hasEffect } from '../actor/effects';
import { bumpStat, grantXp } from '../actor/progression';
import { cancelAction, currentAction } from '../actor/actions';
import { motionOf } from '../actor/movement';
import { countItem, getInventory, Transaction } from '../actor/inventory';
import { damagePlayer, ARMOR_K } from './damage';
import { groundHeight, inBounds, structureExtents, structuresNear, terrainOf } from '../world/site';
import { SEA_LEVEL } from '../world/terrain';
import { creatureHeight, creatureRadius, removeFromPopulation, sizeOf } from '../ecology/fauna';

export const FISTS: WeaponDef = { kind: 'melee', damage: { physical: 3 }, range: 1.6, cooldown: 0.6, staminaCost: 4 };
export const CRIT_MULT = 1.75;
export const MELEE_CONE = 0.5; // cos(60°)
export const REACH_TOLERANCE = 0.45; // latency allowance (m)
export const DODGE_SPEED = 9;
export const DODGE_TIME = 0.22;
export const IFRAME_TIME = 0.35;
export const DIFFICULTY_DAMAGE: Record<string, number> = { peaceful: 0, easy: 0.6, normal: 1, hard: 1.45 };

export interface WeaponInfo {
  id: string;
  def: WeaponDef;
  quality: number;
  broken: boolean;
  equipped: boolean;
}

export interface Projectile {
  id: string;
  owner: string;
  siteId: string;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  gravity: number;
  damage: DamageMap;
  crit: boolean;
  weapon: string;
  ammo?: string;
  expires: number;
  onHit?: WeaponDef['onHit'];
  knockback: number;
}

export interface AttackResult {
  hit: boolean;
  target?: string;
  damage?: number;
  crit?: boolean;
  killed?: boolean;
  projectile?: string;
}

export function weaponOf(ctx: SimContext, p: PlayerState): WeaponInfo {
  const e = equipped(ctx, p, 'mainhand');
  if (e?.def.weapon) return { id: e.def.id, def: e.def.weapon, quality: e.stack.inst?.quality ?? 1, broken: isBroken(e.def, e.stack), equipped: true };
  return { id: 'fists', def: FISTS, quality: 1, broken: false, equipped: false };
}

export function attackCooldown(ctx: SimContext, p: PlayerState, w: WeaponInfo = weaponOf(ctx, p)): number {
  return w.def.cooldown / Math.max(0.2, stat(ctx, p, 'attack_speed'));
}

/** Seconds until the player may attack again (0 = ready). */
export function cooldownRemaining(ctx: SimContext, playerId: string): number {
  return Math.max(0, (ctx.transient.timers[`atk:${playerId}`] ?? 0) - ctx.now);
}

export function isInvulnerable(ctx: SimContext, id: string): boolean {
  return (ctx.transient.timers[`iframe:${id}`] ?? 0) > ctx.now;
}

/** Mitigation multiplier for a creature; negative armor means vulnerability. */
export function creatureMitigation(sp: SpeciesArchetypeDef | undefined, type: string, boss = false): number {
  const armor = sp?.armor?.[type] ?? 0;
  return (ARMOR_K / (ARMOR_K + Math.max(-ARMOR_K / 2, armor))) * (boss ? 0.8 : 1);
}

/** True if the creature has not noticed anyone (sneak attacks deal bonus damage). */
export function isUnaware(c: CreatureState): boolean {
  return c.ai.alert < 0.35 && (c.ai.state === 'idle' || c.ai.state === 'wander' || c.ai.state === 'graze');
}

/** Roll the outgoing damage of a player's weapon (before target mitigation). */
export function rollPlayerDamage(ctx: SimContext, p: PlayerState, w: WeaponInfo, stream: string): { damage: DamageMap; crit: boolean } {
  const kindStat = w.def.kind === 'melee' ? 'melee_damage' : 'ranged_damage';
  const crit = ctx.rng(stream).chance(clamp(stat(ctx, p, 'crit_chance'), 0, 0.95));
  const mult = stat(ctx, p, kindStat) * (0.7 + 0.3 * w.quality) * (w.broken ? 0.25 : 1) * (crit ? CRIT_MULT : 1);
  const damage: DamageMap = {};
  for (const [type, v] of Object.entries(w.def.damage)) if (v) damage[type] = v * mult;
  return { damage, crit };
}

function sumDamage(d: DamageMap): number {
  let s = 0;
  for (const v of Object.values(d)) s += v ?? 0;
  return s;
}

function dropAt(ctx: SimContext, site: SiteState, stack: ItemStack, x: number, z: number): GroundItem {
  const id = newId(ctx, 'g');
  const g: GroundItem = { id, stack, x, y: Math.max(groundHeight(ctx, site.id, x, z), SEA_LEVEL - 0.5) + 0.15, z, t: ctx.now };
  site.groundItems[id] = g;
  return g;
}

export interface Attacker {
  id: string;
  kind: 'player' | 'creature';
  x: number;
  z: number;
}

export interface CreatureHitOptions {
  crit?: boolean;
  knockback?: number;
  weapon?: string;
  onHit?: WeaponDef['onHit'];
  /** Damage-over-time ticks do not provoke or knock back. */
  periodic?: boolean;
}

/** Apply typed damage to a creature. Returns damage dealt; kills it at 0 hp. */
export function damageCreature(ctx: SimContext, site: SiteState, c: CreatureState, damage: DamageMap, attacker: Attacker | undefined, opts: CreatureHitOptions = {}): number {
  if (c.hp <= 0 || !site.creatures[c.id]) return 0;
  const sp = ctx.content.maps.species.get(c.species);
  let dealt = 0;
  for (const [type, v] of Object.entries(damage)) if (v) dealt += v * creatureMitigation(sp, type, c.boss);
  dealt = Math.max(0, dealt);
  c.hp = Math.max(0, c.hp - dealt);
  if (!opts.periodic && attacker) {
    c.ai.alert = 1;
    c.ai.target = attacker.id;
    c.ai.hurtAt = ctx.now;
    const kb = (opts.knockback ?? 0.4) / Math.max(0.5, sizeOf(c) * (c.boss ? 2 : 1));
    const dx = c.x - attacker.x, dz = c.z - attacker.z;
    const d = Math.hypot(dx, dz) || 1;
    const nx = c.x + (dx / d) * kb, nz = c.z + (dz / d) * kb;
    if (inBounds(site, nx, nz, 2)) { c.x = nx; c.z = nz; }
    if (opts.onHit) {
      const rng = ctx.rng(`combat:onhit:${c.id}`);
      for (const h of opts.onHit) if (rng.chance(h.chance)) applyEffect(ctx, c, c.id, h.effect, { duration: h.duration, source: attacker.id });
    }
    ctx.events.emit('combat.hit', { attacker: attacker.id, target: c.id, damage: dealt, crit: !!opts.crit, blocked: 0, weapon: opts.weapon });
  }
  if (c.hp <= 0) killCreature(ctx, site, c, attacker);
  return dealt;
}

/** Remove a creature: loot for player kills, population bookkeeping, progression and events. */
export function killCreature(ctx: SimContext, site: SiteState, c: CreatureState, killer?: Attacker): void {
  if (!site.creatures[c.id]) return;
  delete site.creatures[c.id];
  c.hp = 0;
  removeFromPopulation(site, c);
  const sp = ctx.content.maps.species.get(c.species);
  const player = killer?.kind === 'player' ? ctx.state.players[killer.id] : undefined;
  if (player && sp) {
    const rng = ctx.rng(`combat:loot:${c.id}`);
    const yieldMul = clamp(stat(ctx, player, 'gather_yield'), 0.5, 3);
    for (const d of sp.drops ?? []) {
      const base = d.count * sizeOf(c) * (c.boss ? 2.2 : 1) * (0.75 + 0.25 * yieldMul);
      const count = Math.max(1, Math.floor(base + rng.next()));
      dropAt(ctx, site, { item: d.item, count }, c.x + rng.range(-0.6, 0.6), c.z + rng.range(-0.6, 0.6));
    }
    // Base kill XP, the kill counter and achievements come from the progression listener on
    // 'entity.died'; alphas grant an extra bounty here.
    bumpStat(player, `kills:${c.species}`);
    if (c.boss) {
      bumpStat(player, 'bossKills');
      grantXp(ctx, player, 'combat', sp.hp * 0.5, `alpha:${c.species}`);
    }
    notify(ctx, player.id, 'msg.killed', { species: c.species }, 'good');
    if (c.boss) ctx.events.emit('history.recorded', { kind: 'combat', text: 'hist.alphaKilled', data: { name: player.identity.name, species: c.species }, importance: 0.6 });
  }
  ctx.events.emit('entity.died', { entityId: c.id, kind: 'creature', species: c.species, killer: killer?.id, siteId: site.id, x: c.x, z: c.z });
}

/** Creature → player attack resolution (guard, dodge, difficulty, on-hit effects). Returns dealt (−1 = dodged). */
export function creatureHitsPlayer(ctx: SimContext, c: CreatureState, p: PlayerState): number {
  const sp = ctx.content.maps.species.get(c.species);
  if (!sp || !p.status.alive) return 0;
  if (isInvulnerable(ctx, p.id)) {
    ctx.events.emit('combat.hit', { attacker: c.id, target: p.id, damage: 0, crit: false, blocked: 0 });
    return -1;
  }
  const diff = DIFFICULTY_DAMAGE[ctx.state.meta.settings.difficulty] ?? 1;
  const mult = sizeOf(c) * (c.boss ? 1.6 : 1) * diff;
  const raw: DamageMap = {};
  for (const [type, v] of Object.entries(sp.damage ?? { physical: 2 })) if (v) raw[type] = v * mult;
  let total = sumDamage(raw);
  if (total <= 0) return 0;
  // Guard: frontal hits are reduced by block_power at a stamina cost.
  let blocked = 0;
  const input = ctx.transient.inputs[p.id];
  if (input?.block) {
    const fx = Math.sin(p.location.yaw), fz = Math.cos(p.location.yaw);
    const dx = c.x - p.location.x, dz = c.z - p.location.z;
    const d = Math.hypot(dx, dz) || 1;
    if ((fx * dx + fz * dz) / d > 0.3) {
      let frac = clamp(stat(ctx, p, 'block_power'), 0, 0.9);
      const cost = total * frac * 0.8;
      if (p.vitals.stamina < cost) {
        frac *= p.vitals.stamina / Math.max(cost, 1e-6);
        applyEffect(ctx, p, p.id, 'stunned', { duration: 0.8, source: c.id });
        notify(ctx, p.id, 'msg.guardBroken', {}, 'warn');
      }
      p.vitals.stamina = Math.max(0, p.vitals.stamina - cost);
      blocked = total * frac;
      for (const k of Object.keys(raw)) raw[k] = (raw[k] ?? 0) * (1 - frac);
      total -= blocked;
      if (equipped(ctx, p, 'offhand')?.def.equip?.modifiers?.some((m) => m.stat === 'block_power')) wear(ctx, p, 'offhand', Math.max(0.3, blocked * 0.2));
    }
  }
  let dealt = 0;
  for (const [type, v] of Object.entries(raw)) if (v) dealt += damagePlayer(ctx, p, v, type, `creature:${c.species}`, { attacker: c.id });
  if (dealt > 0.5 && p.status.alive) {
    const rng = ctx.rng(`combat:creaturehit:${c.id}`);
    for (const h of sp.onHit ?? []) if (rng.chance(h.chance * (blocked > 0 ? 0.4 : 1))) applyEffect(ctx, p, p.id, h.effect, { duration: h.duration, source: c.id });
    // Interrupt timed actions (gathering, crafting) when struck.
    const act = currentAction(ctx, p.id);
    if (act && act.kind !== 'sleep') cancelAction(ctx, p.id, 'hit');
    else if (act?.kind === 'sleep') cancelAction(ctx, p.id, 'attacked');
  }
  ctx.events.emit('combat.hit', { attacker: c.id, target: p.id, damage: dealt, crit: false, blocked });
  return dealt;
}

interface TargetCandidate {
  kind: 'creature' | 'player';
  id: string;
  dist: number;
  dot: number;
}

/** Find what a melee swing from the player connects with (server-authoritative). */
export function meleeTarget(ctx: SimContext, p: PlayerState, yaw: number, reach: number, hint?: string): TargetCandidate | null {
  const site = ctx.state.sites[p.location.siteId];
  if (!site) return null;
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const px = p.location.x, pz = p.location.z, chestY = p.location.y + 1.1;
  const cands: TargetCandidate[] = [];
  const consider = (kind: 'creature' | 'player', id: string, x: number, z: number, cy: number, radius: number) => {
    const dx = x - px, dz = z - pz;
    const d = Math.hypot(dx, dz);
    const edge = d - radius;
    if (edge > reach + REACH_TOLERANCE) return;
    if (Math.abs(cy - chestY) > 2.2 + radius) return;
    const dot = d > 1e-3 ? (dx * fx + dz * fz) / d : 1;
    if (dot < (edge < 0.6 ? 0 : MELEE_CONE)) return;
    cands.push({ kind, id, dist: Math.max(0, edge), dot });
  };
  for (const c of Object.values(site.creatures)) {
    const h = creatureHeight(ctx, c);
    consider('creature', c.id, c.x, c.z, c.y + h * 0.5, creatureRadius(ctx, c));
  }
  if (ctx.state.meta.settings.pvp) {
    for (const o of Object.values(ctx.state.players)) {
      if (o.id === p.id || !o.status.alive || o.online === false || o.location.siteId !== site.id) continue;
      consider('player', o.id, o.location.x, o.location.z, o.location.y + 0.9, 0.35);
    }
  }
  if (!cands.length) return null;
  if (hint) {
    const h = cands.find((c) => `${c.kind}:${c.id}` === hint || c.id === hint);
    if (h) return h;
  }
  cands.sort((a, b) => a.dist * (2 - a.dot) - b.dist * (2 - b.dot));
  return cands[0]!;
}

function projectileStore(ctx: SimContext): Projectile[] {
  return ctx.transient.projectiles;
}

export function projectiles(ctx: SimContext): readonly Projectile[] {
  return ctx.transient.projectiles;
}

/** Player attack command. Validates everything server-side; never trusts client hit claims. */
export function playerAttack(ctx: SimContext, p: PlayerState, input: { yaw: number; pitch?: number; target?: string }): string | { data: AttackResult } {
  const site = ctx.state.sites[p.location.siteId];
  if (!site) return 'no_site';
  const w = weaponOf(ctx, p);
  if (w.def.kind === 'utility') return 'not_weapon';
  if (cooldownRemaining(ctx, p.id) > 0.03) return 'cooldown';
  if (hasEffect(p, 'stunned')) return 'stunned';
  const cost = w.def.staminaCost;
  if (p.vitals.stamina < cost * 0.5) return 'no_stamina';
  const ranged = w.def.kind === 'ranged' || w.def.kind === 'energy';
  if (ranged && w.def.ammo && countItem(getInventory(ctx, p.inventoryId), w.def.ammo) < 1) return 'no_ammo';
  const yaw = Number.isFinite(input.yaw) ? input.yaw : p.location.yaw;
  const pitch = clamp(Number.isFinite(input.pitch) ? input.pitch! : 0, -1.5, 1.5);
  const act = currentAction(ctx, p.id);
  if (act) cancelAction(ctx, p.id, 'attack');
  ctx.transient.timers[`atk:${p.id}`] = ctx.now + attackCooldown(ctx, p, w);
  ctx.transient.timers[`swing:${p.id}`] = ctx.now;
  p.vitals.stamina = Math.max(0, p.vitals.stamina - cost);
  p.location.yaw = yaw;
  if (ranged) {
    if (w.def.ammo) {
      const r = new Transaction(ctx).remove(p.inventoryId, w.def.ammo, 1).commit();
      if (!r.ok) return 'no_ammo';
    }
    const { damage, crit } = rollPlayerDamage(ctx, p, w, `combat:roll:${p.id}`);
    const speed = w.def.projectileSpeed ?? 40;
    const cp = Math.cos(pitch);
    const dir = { x: Math.sin(yaw) * cp, y: Math.sin(pitch), z: Math.cos(yaw) * cp };
    const pr: Projectile = {
      id: newId(ctx, 'pr'), owner: p.id, siteId: site.id,
      x: p.location.x + dir.x * 0.4, y: p.location.y + 1.5 + dir.y * 0.4, z: p.location.z + dir.z * 0.4,
      vx: dir.x * speed, vy: dir.y * speed, vz: dir.z * speed,
      gravity: w.def.kind === 'energy' ? 0 : 4.9, damage, crit, weapon: w.id, ammo: w.def.ammo,
      expires: ctx.now + (w.def.range / speed) * 1.6 + 0.2, onHit: w.def.onHit, knockback: w.def.knockback ?? 0.3,
    };
    projectileStore(ctx).push(pr);
    if (w.equipped) wear(ctx, p, 'mainhand', stat(ctx, p, 'tool_wear') * 0.5);
    return { data: { hit: false, projectile: pr.id } };
  }
  const t = meleeTarget(ctx, p, yaw, w.def.range, input.target);
  if (!t) return { data: { hit: false } };
  const { damage, crit } = rollPlayerDamage(ctx, p, w, `combat:roll:${p.id}`);
  if (w.equipped) wear(ctx, p, 'mainhand', stat(ctx, p, 'tool_wear'));
  const attacker: Attacker = { id: p.id, kind: 'player', x: p.location.x, z: p.location.z };
  if (t.kind === 'creature') {
    const c = site.creatures[t.id]!;
    const sneak = isUnaware(c);
    if (sneak) for (const k of Object.keys(damage)) damage[k] = (damage[k] ?? 0) * 2;
    const species = c.species;
    const dealt = damageCreature(ctx, site, c, damage, attacker, { crit, knockback: w.def.knockback, weapon: w.id, onHit: w.def.onHit });
    const killed = !site.creatures[t.id];
    grantXp(ctx, p, 'combat', 1.5, `hit:${species}`);
    return { data: { hit: true, target: `creature:${t.id}`, damage: dealt, crit, killed } };
  }
  const o = ctx.state.players[t.id]!;
  let dealt = 0;
  for (const [type, v] of Object.entries(damage)) if (v) dealt += damagePlayer(ctx, o, v, type, `player:${p.id}`, { attacker: p.id });
  if (w.def.onHit && dealt > 0) {
    const rng = ctx.rng(`combat:pvp:${o.id}`);
    for (const h of w.def.onHit) if (rng.chance(h.chance)) applyEffect(ctx, o, o.id, h.effect, { duration: h.duration, source: p.id });
  }
  ctx.events.emit('combat.hit', { attacker: p.id, target: o.id, damage: dealt, crit, blocked: 0, weapon: w.id });
  return { data: { hit: true, target: `player:${o.id}`, damage: dealt, crit, killed: !o.status.alive } };
}

/** Dodge dash with invulnerability frames. */
export function playerDodge(ctx: SimContext, p: PlayerState, dx: number, dz: number): string | null {
  if ((ctx.transient.timers[`dodge:${p.id}`] ?? 0) > ctx.now) return 'cooldown';
  if (hasEffect(p, 'stunned')) return 'stunned';
  const m = motionOf(ctx, p);
  if (!m.grounded || m.mode === 'swim' || m.mode === 'fly') return 'not_grounded';
  const cost = stat(ctx, p, 'dodge_cost');
  if (p.vitals.stamina < cost) return 'no_stamina';
  let len = Math.hypot(dx, dz);
  if (len < 1e-3) {
    dx = -Math.sin(p.location.yaw);
    dz = -Math.cos(p.location.yaw);
    len = 1;
  }
  m.dash = { vx: (dx / len) * DODGE_SPEED, vz: (dz / len) * DODGE_SPEED, until: ctx.now + DODGE_TIME };
  ctx.transient.timers[`iframe:${p.id}`] = ctx.now + IFRAME_TIME;
  ctx.transient.timers[`dodge:${p.id}`] = ctx.now + 0.7;
  p.vitals.stamina -= cost;
  return null;
}

/** Segment (a→b) vs sphere test; returns the entry parameter in [0,1] or -1. */
export function segmentSphere(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, r: number): number {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const fx = ax - cx, fy = ay - cy, fz = az - cz;
  const a = dx * dx + dy * dy + dz * dz;
  const b = 2 * (fx * dx + fy * dy + fz * dz);
  const c = fx * fx + fy * fy + fz * fz - r * r;
  if (c <= 0) return 0;
  if (a < 1e-12) return -1;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return -1;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : -1;
}

function pointInStructure(ctx: SimContext, siteId: string, x: number, y: number, z: number): boolean {
  for (const s of structuresNear(ctx, siteId, x, z, 0.3)) {
    if (s.built < 1) continue;
    const def = ctx.content.building(s.def);
    if (def.piece === 'door' && s.state.open) continue;
    const e = structureExtents(ctx, s);
    if (x >= e.minX && x <= e.maxX && z >= e.minZ && z <= e.maxZ && y >= e.minY && y <= e.maxY) return true;
  }
  return false;
}

/** Frame-tier: integrate projectiles with swept hit tests. */
export function updateProjectiles(ctx: SimContext, dt: number): void {
  const list = projectileStore(ctx);
  if (!list.length) return;
  const keep: Projectile[] = [];
  for (const pr of list) {
    const site = ctx.state.sites[pr.siteId];
    if (!site || ctx.now > pr.expires) continue;
    const speed = Math.hypot(pr.vx, pr.vy, pr.vz);
    const steps = Math.max(1, Math.ceil((speed * dt) / 0.6));
    const sdt = dt / steps;
    let alive = true;
    const t = terrainOf(ctx, site.id);
    for (let s = 0; s < steps && alive; s++) {
      const ax = pr.x, ay = pr.y, az = pr.z;
      pr.vy -= pr.gravity * sdt;
      const bx = ax + pr.vx * sdt, by = ay + pr.vy * sdt, bz = az + pr.vz * sdt;
      // Creatures and players (closest entry wins).
      let best = 2, hitC: CreatureState | null = null, hitP: PlayerState | null = null;
      for (const c of Object.values(site.creatures)) {
        if (Math.abs(c.x - ax) > 6 || Math.abs(c.z - az) > 6) continue;
        const h = creatureHeight(ctx, c);
        const r = Math.max(creatureRadius(ctx, c), h * 0.5) + 0.05;
        const k = segmentSphere(ax, ay, az, bx, by, bz, c.x, c.y + h * 0.5, c.z, r);
        if (k >= 0 && k < best) { best = k; hitC = c; hitP = null; }
      }
      if (ctx.state.meta.settings.pvp) {
        for (const o of Object.values(ctx.state.players)) {
          if (o.id === pr.owner || !o.status.alive || o.online === false || o.location.siteId !== site.id) continue;
          const k = segmentSphere(ax, ay, az, bx, by, bz, o.location.x, o.location.y + 0.9, o.location.z, 0.5);
          if (k >= 0 && k < best) { best = k; hitP = o; hitC = null; }
        }
      }
      const owner = ctx.state.players[pr.owner];
      if (hitC) {
        const c = hitC;
        const dmg: DamageMap = { ...pr.damage };
        if (isUnaware(c)) for (const k of Object.keys(dmg)) dmg[k] = (dmg[k] ?? 0) * 1.5;
        const species = c.species;
        damageCreature(ctx, site, c, dmg, { id: pr.owner, kind: 'player', x: ax, z: az }, { crit: pr.crit, knockback: pr.knockback, weapon: pr.weapon, onHit: pr.onHit });
        if (owner) grantXp(ctx, owner, 'combat', 2, `shot:${species}`);
        alive = false;
        break;
      }
      if (hitP) {
        let dealt = 0;
        for (const [type, v] of Object.entries(pr.damage)) if (v) dealt += damagePlayer(ctx, hitP, v, type, `player:${pr.owner}`, { attacker: pr.owner });
        ctx.events.emit('combat.hit', { attacker: pr.owner, target: hitP.id, damage: dealt, crit: pr.crit, blocked: 0, weapon: pr.weapon });
        alive = false;
        break;
      }
      const ground = t.height(bx, bz);
      const solid = by <= ground || pointInStructure(ctx, site.id, bx, by, bz) || !inBounds(site, bx, bz, 0);
      if (solid) {
        alive = false;
        // Arrows and bolts can be recovered where they land.
        if (pr.ammo && pr.ammo !== 'energy_cell' && by > SEA_LEVEL - 0.3 && inBounds(site, bx, bz, 1) && ctx.rng(`combat:arrow:${pr.id}`).chance(0.5)) {
          dropAt(ctx, site, { item: pr.ammo, count: 1 }, ax, az);
        }
        break;
      }
      pr.x = bx; pr.y = by; pr.z = bz;
    }
    if (alive) keep.push(pr);
  }
  ctx.transient.projectiles = keep;
}

/** Fast-tier: periodic effects (bleeding, poison, burning) on creatures. */
export function updateCreatureEffects(ctx: SimContext, tick: (c: CreatureState) => { damage: Array<{ type: string; amount: number }> }): void {
  for (const site of Object.values(ctx.state.sites)) {
    for (const c of Object.values(site.creatures)) {
      if (!c.effects.length) continue;
      const r = tick(c);
      if (!r.damage.length) continue;
      const dmg: DamageMap = {};
      for (const d of r.damage) dmg[d.type] = (dmg[d.type] ?? 0) + d.amount;
      const source = c.effects.find((e) => e.source && ctx.state.players[e.source])?.source;
      const attacker: Attacker | undefined = source ? { id: source, kind: 'player', x: c.x, z: c.z } : undefined;
      // Kills by damage-over-time credit the effect's source (loot + XP).
      damageCreature(ctx, site, c, dmg, attacker, { periodic: true });
    }
  }
}
