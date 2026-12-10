/**
 * Damage pipeline shared by environment, combat and hazards.
 * Mitigation: dealt = raw · K / (K + armor[type]) with K = 50; armor pieces wear proportionally.
 * Death drops the inventory into a recoverable pack (difficulty-dependent) and respawn restores
 * the player at their bed or the world spawn point.
 */
import { clamp } from '../../core/math';
import { fx, newId, notify, type SimContext } from '../context';
import type { PlayerState } from '../state';
import { armorValues, stat } from '../actor/stats';
import { createInventory, getInventory } from '../actor/inventory';
import { wear } from '../actor/equipment';
import { bumpStat } from '../actor/progression';
import { freshVitals } from '../actor/player';
import { motionOf } from '../actor/physics';
import { EQUIP_SLOTS } from '../content/types';
import { objectsInRange } from '../world/objects';
import { findStandSpot } from '../world/spawn';

export const ARMOR_K = 50;

export function mitigation(armor: number): number {
  return ARMOR_K / (ARMOR_K + Math.max(0, armor));
}

export interface DamageOptions {
  attacker?: string;
  ignoreArmor?: boolean;
  /** Knockback direction (+1 east, -1 west) and strength in tiles/s. */
  knock?: { dir: number; power: number };
  /** Ignore the post-hit invulnerability window (damage over time). */
  dot?: boolean;
}

/** Apply typed damage to a player. Returns the health actually removed. */
export function damagePlayer(ctx: SimContext, p: PlayerState, raw: number, type: string, source: string, opts: DamageOptions = {}): number {
  if (!p.status.alive || raw <= 0) return 0;
  if (p.status.mode === 'creative') return 0;
  const m = motionOf(ctx, p);
  if (!opts.dot && m.iframes > 0) return 0;
  if (ctx.state.meta.settings.difficulty === 'peaceful' && source !== 'fall' && !opts.attacker) raw *= 0.5;
  const armor = opts.ignoreArmor ? 0 : armorValues(ctx, p)[type] ?? 0;
  const dealt = raw * mitigation(armor);
  p.vitals.health = Math.max(0, p.vitals.health - dealt);
  bumpStat(p, 'damageTaken', dealt);
  if (!opts.dot) {
    m.iframes = 0.45;
    fx(ctx, 'hurt', p.location.x, p.location.y - 1.4, dealt, 'player');
  }
  if (opts.knock) {
    m.knockX = opts.knock.dir * opts.knock.power;
    m.vy = Math.min(m.vy, -opts.knock.power * 0.45);
  }
  if (!opts.ignoreArmor && armor > 0) {
    for (const slot of EQUIP_SLOTS) {
      const s = p.equipment[slot];
      if (!s) continue;
      const def = ctx.content.maps.items.get(s.item);
      if (def?.equip?.armor?.[type]) wear(ctx, p, slot, Math.max(0.2, dealt * 0.15));
    }
  }
  const max = stat(ctx, p, 'max_health');
  if (p.vitals.health <= 0) killPlayer(ctx, p, source, opts.attacker);
  else if (p.vitals.health < max * 0.25) ctx.events.emit('vitals.critical', { playerId: p.id, vital: 'health' }, { dedupeKey: `crit:${p.id}:health:${Math.floor(ctx.now / 10)}` });
  return dealt;
}

export function healPlayer(ctx: SimContext, p: PlayerState, amount: number): number {
  if (!p.status.alive) return 0;
  const max = stat(ctx, p, 'max_health');
  const before = p.vitals.health;
  p.vitals.health = clamp(p.vitals.health + amount, 0, max);
  return p.vitals.health - before;
}

/** Kill a player: drop belongings (per difficulty), record the death and await respawn. */
export function killPlayer(ctx: SimContext, p: PlayerState, cause: string, killer?: string): void {
  if (!p.status.alive) return;
  p.status.alive = false;
  p.vitals.health = 0;
  p.status.deaths++;
  delete ctx.transient.mining[p.id];
  delete p.openObject;
  const loc = p.location;
  const diff = ctx.state.meta.settings.difficulty;
  if (diff === 'normal' || diff === 'hard') {
    const inv = getInventory(ctx, p.inventoryId);
    const stacks = inv.slots.filter((s): s is NonNullable<typeof s> => !!s);
    if (stacks.length) {
      const pack = createInventory(ctx, { slots: Math.max(stacks.length, 1), maxWeight: 1e9, owner: p.id });
      pack.slots = stacks.map((s) => ({ ...s }));
      inv.slots = inv.slots.map(() => null);
      if (diff === 'hard') {
        for (const slot of EQUIP_SLOTS) {
          const e = p.equipment[slot];
          if (e) {
            pack.slots.push(e);
            delete p.equipment[slot];
          }
        }
      }
      const gid = newId(ctx, 'd');
      ctx.state.drops[gid] = {
        id: gid,
        stack: { item: 'death_pack', count: 1, inst: { uid: gid, meta: { inventoryId: pack.id, owner: p.id } } },
        x: loc.x, y: loc.y - 0.5, vx: 0, vy: 0, t: ctx.now,
      };
      ctx.events.emit('inventory.changed', { inventoryId: inv.id });
      ctx.transient.statVersion++;
    }
  }
  fx(ctx, 'death', loc.x, loc.y - 1.2);
  ctx.events.emit('entity.died', { entityId: p.id, kind: 'player', killer, x: loc.x, y: loc.y });
  ctx.events.emit('history.recorded', { kind: 'death', text: 'hist.death', data: { name: p.identity.name, cause }, importance: 0.25 });
  notify(ctx, p.id, 'msg.died', { cause }, 'bad');
}

/** Is there still a bed at the player's respawn point? */
function bedAt(ctx: SimContext, x: number, y: number): boolean {
  return objectsInRange(ctx, x, y - 1, 3, (_o, def) => !!def.functions?.some((f) => f.type === 'bed')).length > 0;
}

export function respawnPlayer(ctx: SimContext, p: PlayerState): string | null {
  if (p.status.alive) return 'not_dead';
  let target = p.status.respawn;
  if (target && !bedAt(ctx, target.x, target.y)) {
    target = undefined;
    p.status.respawn = undefined;
    notify(ctx, p.id, 'msg.bedLost', {}, 'warn');
  }
  const spot = target ?? ctx.state.world.spawn;
  const stand = findStandSpot(ctx, spot.x, spot.y);
  p.location = { x: stand.x, y: stand.y, facing: p.location.facing };
  const fresh = freshVitals();
  p.vitals = { ...fresh, health: stat(ctx, p, 'max_health') * 0.6, stamina: stat(ctx, p, 'max_stamina') * 0.5, hunger: Math.max(p.vitals.hunger, 50), thirst: Math.max(p.vitals.thirst, 50) };
  p.effects = p.effects.filter((e) => ctx.content.effect(e.id)?.kind === 'technology');
  p.status.alive = true;
  delete ctx.transient.motion[p.id];
  ctx.transient.statVersion++;
  ctx.events.emit('player.respawned', { playerId: p.id });
  return null;
}
