/**
 * Combat: melee swings (arc/thrust hit tests), ranged weapons with ballistic projectiles and ammo,
 * creature damage/death with drops, and creature attacks on players. Damage types and armor use
 * the shared mitigation curve; on-hit status effects come from weapon and species data.
 */
import { clamp } from '../../core/math';
import { fx, notify, type Projectile, type SimContext } from '../context';
import type { ItemDef } from '../content/types';
import type { CreatureState, PlayerState } from '../state';
import { TILE_METERS, wrapDx } from '../world/constants';
import { rollStacks, spawnDrop, spawnStacks } from '../world/drops';
import { applyEffect } from '../actor/effects';
import { getInventory, makeStack, Transaction } from '../actor/inventory';
import { motionOf, PLAYER_H, PLAYER_W } from '../actor/physics';
import { stat } from '../actor/stats';
import { damagePlayer, mitigation } from './damage';

export const PROJECTILE_GRAVITY = 30;

function heldInfo(ctx: SimContext, p: PlayerState): { quality: number } {
  const s = getInventory(ctx, p.inventoryId).slots[p.selected];
  return { quality: s?.inst?.quality ?? 1 };
}

function scaledDamage(dmg: Partial<Record<string, number>>, mult: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(dmg)) if (v) out[k] = v * mult;
  return out;
}

function creatureBox(ctx: SimContext, c: CreatureState): { w: number; h: number } {
  const sp = ctx.content.maps.species.get(c.species);
  return { w: sp?.body.w ?? 1, h: sp?.body.h ?? 1 };
}

/** Melee attack toward an aim point. */
export function meleeSwing(ctx: SimContext, p: PlayerState, def: ItemDef, aimX: number, aimY: number): void {
  const wpn = def.weapon;
  if (!wpn) return;
  const m = motionOf(ctx, p);
  const speed = Math.max(0.2, stat(ctx, p, 'attack_speed'));
  m.useCd = wpn.cooldown / speed;
  m.swing = Math.min(0.35, m.useCd);
  const creative = p.status.mode === 'creative';
  if (!creative) {
    if (p.vitals.stamina < wpn.staminaCost * 0.5) {
      m.useCd = 0.4;
      return;
    }
    p.vitals.stamina = Math.max(0, p.vitals.stamina - wpn.staminaCost);
  }
  const hx = p.location.x, hy = p.location.y - PLAYER_H * 0.55;
  let ax = wrapDx(hx, aimX, ctx.world.width), ay = aimY - hy;
  const al = Math.hypot(ax, ay) || 1;
  ax /= al;
  ay /= al;
  m.swingDir = ax >= 0 ? 1 : -1;
  p.location.facing = ax >= 0 ? 1 : -1;
  const range = (wpn.range / TILE_METERS) * 0.85 + 0.6;
  const cone = wpn.swing === 'thrust' ? 0.9 : 0.25; // cos of half-angle
  const { quality } = heldInfo(ctx, p);
  const mult = stat(ctx, p, 'melee_damage', ['melee']) * quality;
  let hits = 0;
  for (const c of Object.values(ctx.state.creatures)) {
    const box = creatureBox(ctx, c);
    const cx = wrapDx(hx, c.x, ctx.world.width), cy = c.y - box.h / 2 - hy;
    const d = Math.hypot(cx, cy);
    if (d > range + Math.max(box.w, box.h) / 2) continue;
    const dot = d > 0.01 ? (cx * ax + cy * ay) / d : 1;
    if (dot < cone && d > Math.max(box.w, box.h) / 2 + 0.5) continue;
    const crit = ctx.rng(`crit:${p.id}`).chance(stat(ctx, p, 'crit_chance'));
    damageCreature(ctx, c, scaledDamage(wpn.damage, mult * (crit ? 1.8 : 1)), p.id, { dir: Math.sign(cx) || p.location.facing, power: 6 + (wpn.knockback ?? 0) * 3 }, crit);
    for (const oh of wpn.onHit ?? []) if (ctx.rng(`onhit:${p.id}`).chance(oh.chance)) applyCreatureEffect(ctx, c, oh.effect, oh.duration);
    hits++;
  }
  if (hits && !creative) {
    const s = getInventory(ctx, p.inventoryId).slots[p.selected];
    if (s?.inst?.durability !== undefined) s.inst.durability = Math.max(0, s.inst.durability - 0.5 * hits);
  }
  fx(ctx, 'swing', hx, hy, Math.atan2(ay, ax), def.id);
}

/** Fire a ranged weapon (consumes ammo from the inventory). */
export function fireRanged(ctx: SimContext, p: PlayerState, def: ItemDef, aimX: number, aimY: number): void {
  const wpn = def.weapon!;
  const m = motionOf(ctx, p);
  const creative = p.status.mode === 'creative';
  m.useCd = wpn.cooldown / Math.max(0.2, stat(ctx, p, 'attack_speed'));
  if (wpn.ammo && !creative) {
    const inv = getInventory(ctx, p.inventoryId);
    const r = new Transaction(ctx).remove(inv.id, wpn.ammo, 1).commit();
    if (!r.ok) {
      notify(ctx, p.id, 'err.no_ammo', { item: wpn.ammo }, 'warn');
      m.useCd = 0.5;
      return;
    }
  }
  if (!creative) p.vitals.stamina = Math.max(0, p.vitals.stamina - wpn.staminaCost);
  const hx = p.location.x, hy = p.location.y - PLAYER_H * 0.6;
  let ax = wrapDx(hx, aimX, ctx.world.width), ay = aimY - hy;
  const al = Math.hypot(ax, ay) || 1;
  ax /= al;
  ay /= al;
  p.location.facing = ax >= 0 ? 1 : -1;
  const speed = (wpn.projectileSpeed ?? 40) / TILE_METERS * 0.6;
  const { quality } = heldInfo(ctx, p);
  const energy = wpn.kind === 'energy';
  spawnProjectile(ctx, {
    owner: p.id, x: hx + ax * 0.8, y: hy + ay * 0.8, vx: ax * speed, vy: ay * speed,
    damage: scaledDamage(wpn.damage, stat(ctx, p, 'ranged_damage', ['ranged']) * quality),
    item: energy ? undefined : wpn.ammo, gravity: energy ? 0 : PROJECTILE_GRAVITY, life: 3, hostile: false,
    knockback: 5 + (wpn.knockback ?? 0) * 2, onHit: wpn.onHit,
  });
  m.swing = 0.15;
  fx(ctx, energy ? 'zap' : 'shoot', hx, hy, Math.atan2(ay, ax), def.id);
}

export function spawnProjectile(ctx: SimContext, pr: Omit<Projectile, 'id'>): Projectile {
  const p: Projectile = { ...pr, id: ctx.transient.nextProjectile++ };
  ctx.transient.projectiles.push(p);
  if (ctx.transient.projectiles.length > 300) ctx.transient.projectiles.shift();
  return p;
}

/** Frame tier: move projectiles, collide with tiles and bodies. */
export function updateProjectiles(ctx: SimContext, dt: number): void {
  const w = ctx.world;
  const list = ctx.transient.projectiles;
  const keep: Projectile[] = [];
  for (const pr of list) {
    pr.life -= dt;
    if (pr.life <= 0) continue;
    pr.vy += pr.gravity * dt;
    // Sub-step to avoid tunnelling through thin walls.
    const steps = Math.max(1, Math.ceil((Math.hypot(pr.vx, pr.vy) * dt) / 0.4));
    let alive = true;
    for (let s = 0; s < steps && alive; s++) {
      pr.x = w.wrap(pr.x + (pr.vx * dt) / steps);
      pr.y += (pr.vy * dt) / steps;
      if (pr.y < 0 || pr.y > w.tiles.height) { alive = false; break; }
      if (w.solidAt(Math.floor(pr.x), Math.floor(pr.y))) {
        alive = false;
        fx(ctx, 'impact', pr.x, pr.y);
        if (pr.item && ctx.rng('arrowkeep').chance(0.55)) spawnDrop(ctx, makeStack(ctx, pr.item, 1), pr.x - Math.sign(pr.vx) * 0.5, pr.y - 0.3, { vx: 0, vy: 0 });
        break;
      }
      if (pr.hostile) {
        for (const p of Object.values(ctx.state.players)) {
          if (!p.status.alive || p.online === false) continue;
          const dx = wrapDx(p.location.x, pr.x, w.width);
          if (Math.abs(dx) < PLAYER_W / 2 + 0.2 && pr.y > p.location.y - PLAYER_H && pr.y < p.location.y) {
            for (const [type, amt] of Object.entries(pr.damage)) damagePlayer(ctx, p, amt, type, `projectile:${pr.owner}`, { attacker: pr.owner, knock: { dir: Math.sign(pr.vx) || 1, power: pr.knockback } });
            alive = false;
            break;
          }
        }
      } else {
        for (const c of Object.values(ctx.state.creatures)) {
          const box = creatureBox(ctx, c);
          const dx = wrapDx(c.x, pr.x, w.width);
          if (Math.abs(dx) < box.w / 2 + 0.15 && pr.y > c.y - box.h - 0.15 && pr.y < c.y + 0.15) {
            damageCreature(ctx, c, pr.damage, pr.owner, { dir: Math.sign(pr.vx) || 1, power: pr.knockback }, false);
            for (const oh of pr.onHit ?? []) if (ctx.rng('ponhit').chance(oh.chance)) applyCreatureEffect(ctx, c, oh.effect, oh.duration);
            alive = false;
            break;
          }
        }
      }
    }
    if (alive) keep.push(pr);
  }
  ctx.transient.projectiles = keep;
}

export function applyCreatureEffect(ctx: SimContext, c: CreatureState, effect: string, duration?: number): void {
  applyEffect(ctx, c as unknown as { effects: CreatureState['effects'] }, c.id, effect, { duration, source: 'hit' });
}

/** Apply typed damage to a creature. */
export function damageCreature(ctx: SimContext, c: CreatureState, damage: Record<string, number>, attacker: string | undefined, knock: { dir: number; power: number } | undefined, crit: boolean): number {
  const sp = ctx.content.maps.species.get(c.species);
  let total = 0;
  for (const [type, amt] of Object.entries(damage)) total += amt * mitigation(sp?.armor?.[type] ?? 0);
  if (total <= 0) return 0;
  c.hp -= total;
  c.ai.hurtAt = ctx.now;
  c.ai.alert = 1;
  if (attacker) c.ai.target = attacker;
  if (knock) {
    const massK = clamp(60 / Math.max(10, sp?.mass[1] ?? 60), 0.15, 1.5);
    c.vx = knock.dir * knock.power * massK;
    c.vy = Math.min(c.vy, -knock.power * 0.5 * massK);
  }
  fx(ctx, crit ? 'crit' : 'hit', c.x, c.y - (sp?.body.h ?? 1) / 2, Math.round(total), c.species);
  ctx.events.emit('combat.hit', { attacker: attacker ?? '', target: c.id, damage: total, crit, blocked: 0 });
  if (c.hp <= 0) killCreature(ctx, c, attacker);
  return total;
}

export function killCreature(ctx: SimContext, c: CreatureState, killer?: string): void {
  const sp = ctx.content.maps.species.get(c.species);
  delete ctx.state.creatures[c.id];
  delete ctx.transient.creatureMotion[c.id];
  if (sp?.drops) spawnStacks(ctx, rollStacks(ctx, sp.drops, `cdrop:${c.id}`), c.x, c.y - (sp.body.h ?? 1) / 2);
  const region = ctx.state.world.regions[String(c.region)];
  if (region && region.pop[c.species] !== undefined) region.pop[c.species] = Math.max(0, region.pop[c.species]! - 1);
  fx(ctx, 'death', c.x, c.y - (sp?.body.h ?? 1) / 2, 0, c.species);
  ctx.events.emit('entity.died', { entityId: c.id, kind: 'creature', species: c.species, killer, x: c.x, y: c.y });
  if (c.boss) {
    ctx.events.emit('history.recorded', { kind: 'boss', text: 'hist.bossDefeated', data: { boss: c.species, killer: killer ? ctx.state.players[killer]?.identity.name ?? killer : '?' }, importance: 0.9 });
    notify(ctx, undefined, 'msg.bossDefeated', { boss: c.species }, 'good');
  }
}

/** A creature attacks a player in reach. */
export function creatureAttack(ctx: SimContext, c: CreatureState, p: PlayerState): void {
  const sp = ctx.content.maps.species.get(c.species);
  if (!sp?.damage) return;
  const phaseMult = c.boss ? 1 + (c.ai.phase ?? 0) * 0.35 : 1;
  const diff = { peaceful: 0, easy: 0.6, normal: 1, hard: 1.4 }[ctx.state.meta.settings.difficulty] ?? 1;
  const aggr = ctx.state.meta.settings.enemies.aggression ?? 1;
  const dir = Math.sign(wrapDx(c.x, p.location.x, ctx.world.width)) || 1;
  for (const [type, amt] of Object.entries(sp.damage)) {
    if (!amt) continue;
    damagePlayer(ctx, p, amt * phaseMult * diff * aggr, type, `creature:${c.species}`, { attacker: c.id, knock: { dir, power: 7 + Math.min(10, sp.mass[1] / 40) } });
  }
  for (const oh of sp.onHit ?? []) if (ctx.rng(`conhit:${c.id}`).chance(oh.chance)) applyEffect(ctx, p, p.id, oh.effect, { duration: oh.duration, source: c.species });
}
