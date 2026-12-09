/**
 * Damage pipeline shared by environment, combat (SYSTEM 09) and hazards.
 * Mitigation: dealt = raw · K / (K + armor[type]) with K = 50; armor pieces wear proportionally.
 * Death drops the inventory into a recoverable pack (difficulty-dependent) and respawn restores
 * the player at their bed or the site's spawn point.
 */
import { clamp } from '../../core/math';
import { newId, notify, type SimContext } from '../context';
import type { PlayerState } from '../state';
import { armorValues, stat } from '../actor/stats';
import { createInventory, getInventory } from '../actor/inventory';
import { wear } from '../actor/equipment';
import { bumpStat } from '../actor/progression';
import { groundHeight } from '../world/site';
import { freshVitals } from '../actor/player';
import { EQUIP_SLOTS } from '../content/types';

export const ARMOR_K = 50;

export function mitigation(armor: number): number {
  return ARMOR_K / (ARMOR_K + Math.max(0, armor));
}

export interface DamageOptions {
  attacker?: string;
  ignoreArmor?: boolean;
}

/** Apply typed damage to a player. Returns the health actually removed. */
export function damagePlayer(ctx: SimContext, p: PlayerState, raw: number, type: string, source: string, opts: DamageOptions = {}): number {
  if (!p.status.alive || raw <= 0) return 0;
  if (p.status.mode === 'creative') return 0;
  if (ctx.state.meta.settings.difficulty === 'peaceful' && source !== 'fall' && !opts.attacker) raw *= 0.5;
  const armor = opts.ignoreArmor ? 0 : armorValues(ctx, p)[type] ?? 0;
  const dealt = raw * mitigation(armor);
  p.vitals.health = Math.max(0, p.vitals.health - dealt);
  bumpStat(p, 'damageTaken', dealt);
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
  delete ctx.transient.actions[p.id];
  const loc = p.location;
  const diff = ctx.state.meta.settings.difficulty;
  const site = ctx.state.sites[loc.siteId];
  if (site && (diff === 'normal' || diff === 'hard')) {
    const inv = getInventory(ctx, p.inventoryId);
    const stacks = inv.slots.filter((s): s is NonNullable<typeof s> => !!s);
    if (stacks.length) {
      const pack = createInventory(ctx, { slots: Math.max(stacks.length, 1), maxWeight: 1e9, owner: p.id });
      pack.slots = stacks.map((s) => ({ ...s }));
      inv.slots = inv.slots.map(() => null);
      if (diff === 'hard') {
        // Hard: equipped items are dropped too.
        for (const slot of EQUIP_SLOTS) {
          const e = p.equipment[slot];
          if (e) { pack.slots.push(e); delete p.equipment[slot]; }
        }
      }
      const gid = newId(ctx, 'g');
      site.groundItems[gid] = {
        id: gid,
        stack: { item: 'death_pack', count: 1, inst: { uid: gid, meta: { inventoryId: pack.id, owner: p.id } } },
        x: loc.x, y: groundHeight(ctx, loc.siteId, loc.x, loc.z, loc.y) + 0.2, z: loc.z, t: ctx.now,
      };
      ctx.events.emit('inventory.changed', { inventoryId: inv.id });
      ctx.transient.statVersion++;
    }
  }
  ctx.events.emit('entity.died', { entityId: p.id, kind: 'player', killer, siteId: loc.siteId, x: loc.x, z: loc.z });
  notify(ctx, p.id, 'msg.died', { cause }, 'bad');
}

export function respawnPlayer(ctx: SimContext, p: PlayerState): string | null {
  if (p.status.alive) return 'not_dead';
  let target = p.status.respawn;
  if (target) {
    const site = ctx.state.sites[target.siteId];
    const bedOk = site && Object.values(site.structures).some((s) => s.built >= 1 && Math.hypot(s.x - target!.x, s.z - target!.z) < 2 && ctx.content.fn(s.def, 'bed'));
    if (!bedOk) {
      target = undefined;
      p.status.respawn = undefined;
      notify(ctx, p.id, 'msg.bedLost', {}, 'warn');
    }
  }
  const site = ctx.state.sites[target?.siteId ?? p.location.siteId] ?? Object.values(ctx.state.sites)[0]!;
  const x = target?.x ?? site.spawn.x, z = target?.z ?? site.spawn.z;
  p.location = { siteId: site.id, x, y: groundHeight(ctx, site.id, x, z) + 0.05, z, yaw: p.location.yaw };
  const fresh = freshVitals();
  p.vitals = { ...fresh, health: stat(ctx, p, 'max_health') * 0.6, stamina: stat(ctx, p, 'max_stamina') * 0.5, hunger: Math.max(p.vitals.hunger, 50), thirst: Math.max(p.vitals.thirst, 50) };
  p.effects = p.effects.filter((e) => ctx.content.effect(e.id)?.kind === 'technology');
  p.status.alive = true;
  delete ctx.transient.motion[p.id];
  ctx.transient.statVersion++;
  ctx.events.emit('player.respawned', { playerId: p.id });
  return null;
}
