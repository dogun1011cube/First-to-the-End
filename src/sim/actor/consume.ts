/**
 * Item use (eat, drink, heal), drinking from water, dropping/picking up ground items and food
 * spoilage. Part of SYSTEMS 05/08/16.
 */
import { clamp } from '../../core/math';
import { newId, notify, type SimContext } from '../context';
import type { ItemStack, PlayerState } from '../state';
import { DAY } from '../state';
import { stat } from './stats';
import { applyEffect, removeByTrigger, removeEffect } from './effects';
import { Transaction, getInventory, isUnique } from './inventory';
import { healPlayer } from '../combat/damage';
import { registerAction, parseTarget, reach, INTERACT_RANGE } from './actions';
import { getSite, groundHeight, terrainOf } from '../world/site';
import { SEA_LEVEL } from '../world/terrain';

export function useItem(ctx: SimContext, p: PlayerState, slot: number): string | null {
  if (!p.status.alive) return 'dead';
  const inv = getInventory(ctx, p.inventoryId);
  const st = inv.slots[slot];
  if (!st) return 'empty_slot';
  const def = ctx.content.item(st.item);
  if (!def.consumable) return 'not_consumable';
  const r = new Transaction(ctx).removeSlot(inv.id, slot, 1).commit();
  if (!r.ok) return r.error ?? 'failed';
  const spoiled = st.fresh !== undefined && st.fresh < 0.25;
  const v = p.vitals;
  let ate = false, drank = false;
  for (const e of def.consumable.effects) {
    if (e.type === 'vital') {
      const amt = e.amount * (spoiled && e.amount > 0 ? 0.5 : 1);
      if (e.vital === 'health') healPlayer(ctx, p, amt);
      else if (e.vital === 'stamina') v.stamina = clamp(v.stamina + amt, 0, stat(ctx, p, 'max_stamina'));
      else if (e.vital === 'bodyTemp') v.bodyTemp = clamp(v.bodyTemp + amt, -30, 30);
      else v[e.vital] = clamp(v[e.vital] + amt, 0, 100);
      if (e.vital === 'hunger' && amt > 0) ate = true;
      if (e.vital === 'thirst' && amt > 0) drank = true;
    } else if (e.type === 'effect') applyEffect(ctx, p, p.id, e.id, { duration: e.duration, source: `item:${def.id}` });
    else if (e.type === 'cure') for (const id of e.ids) removeEffect(ctx, p, p.id, id);
  }
  if (ate) removeByTrigger(ctx, p, p.id, 'eat');
  if (drank) removeByTrigger(ctx, p, p.id, 'drink');
  if (def.id === 'bandage') removeByTrigger(ctx, p, p.id, 'bandage');
  if (spoiled) applyEffect(ctx, p, p.id, 'poisoned', { duration: 12, source: 'spoiled_food' });
  ctx.events.emit('item.consumed', { playerId: p.id, item: def.id });
  return null;
}

/** Parse "water:x,z" and check it's fresh water near the player. */
function waterTarget(ctx: SimContext, p: PlayerState, target: string): { x: number; z: number; kind: string } | string {
  const t = parseTarget(target);
  if (t.type !== 'water') return 'bad_target';
  const [xs, zs] = t.id.split(',');
  const x = Number(xs), z = Number(zs);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return 'bad_target';
  if (reach(p, x, z) > INTERACT_RANGE + 1) return 'too_far';
  const kind = terrainOf(ctx, p.location.siteId).waterKind(x, z);
  if (kind === 'none') return 'no_water';
  return { x, z, kind };
}

registerAction({
  kind: 'drink',
  begin(ctx, p, target) {
    const w = waterTarget(ctx, p, target);
    if (typeof w === 'string') return w;
    if (w.kind === 'ocean') return 'salt_water';
    if (p.vitals.thirst >= 99.5) return 'not_thirsty';
    return { duration: 1.6 };
  },
  complete(ctx, p, a) {
    const w = waterTarget(ctx, p, a.target);
    if (typeof w === 'string') return w;
    if (w.kind === 'ocean') return 'salt_water';
    p.vitals.thirst = clamp(p.vitals.thirst + 18, 0, 100);
    removeByTrigger(ctx, p, p.id, 'drink');
    // Untreated surface water: small chance of illness scaled by regional water quality.
    const site = getSite(ctx, p.location.siteId);
    const quality = site.regions[0] ? site.regions.reduce((s, r) => s + r.water, 0) / site.regions.length : 1;
    if (ctx.rng(`drink:${p.id}`).chance(0.04 * (1.5 - quality))) applyEffect(ctx, p, p.id, 'poisoned', { duration: 10, source: 'water' });
    return p.vitals.thirst >= 99.5 ? 'done' : 'repeat';
  },
});

export function dropItem(ctx: SimContext, p: PlayerState, slot: number, count: number): string | null {
  const inv = getInventory(ctx, p.inventoryId);
  const st = inv.slots[slot];
  if (!st) return 'empty_slot';
  const r = new Transaction(ctx).removeSlot(inv.id, slot, count).commit();
  if (!r.ok) return r.error ?? 'failed';
  const site = getSite(ctx, p.location.siteId);
  const id = newId(ctx, 'g');
  const fx = p.location.x + Math.sin(p.location.yaw) * 1.2, fz = p.location.z + Math.cos(p.location.yaw) * 1.2;
  site.groundItems[id] = { id, stack: r.removed[0]!, x: fx, y: Math.max(groundHeight(ctx, site.id, fx, fz), SEA_LEVEL - 0.5) + 0.15, z: fz, t: ctx.now };
  return null;
}

export function pickupItem(ctx: SimContext, p: PlayerState, groundId: string): string | null {
  const site = getSite(ctx, p.location.siteId);
  const g = site.groundItems[groundId];
  if (!g) return 'gone';
  if (reach(p, g.x, g.z) > INTERACT_RANGE) return 'too_far';
  if (g.stack.item === 'death_pack') {
    const packId = String(g.stack.inst?.meta?.inventoryId ?? '');
    const pack = ctx.state.inventories[packId];
    if (!pack) {
      delete site.groundItems[groundId];
      return null;
    }
    // Move as much as fits; the pack remains if anything is left.
    let moved = 0;
    for (let i = 0; i < pack.slots.length; i++) {
      const s = pack.slots[i];
      if (!s) continue;
      const r = new Transaction(ctx).transferSlot(packId, i, s.count, p.inventoryId).commit();
      if (r.ok) moved++;
    }
    if (pack.slots.every((s) => !s)) {
      delete ctx.state.inventories[packId];
      delete site.groundItems[groundId];
    } else notify(ctx, p.id, 'err.inventory_full', {}, 'warn');
    return moved ? null : 'inventory_full';
  }
  const r = new Transaction(ctx).add(p.inventoryId, g.stack).commit();
  if (!r.ok) {
    // Partial pickup for stackables.
    const def = ctx.content.item(g.stack.item);
    if (isUnique(def) || g.stack.count <= 1) return r.error ?? 'inventory_full';
    for (let n = g.stack.count - 1; n >= 1; n--) {
      const part: ItemStack = { ...g.stack, count: n };
      if (new Transaction(ctx).add(p.inventoryId, part).commit().ok) {
        g.stack = { ...g.stack, count: g.stack.count - n };
        return null;
      }
    }
    return r.error ?? 'inventory_full';
  }
  delete site.groundItems[groundId];
  return null;
}

/** Slow-tier: perishable items lose freshness; cold storage slows it; ground items despawn. */
export function updateSpoilage(ctx: SimContext, dt: number): void {
  for (const inv of Object.values(ctx.state.inventories)) {
    const envMult = inv.env === 'cold' ? 0.25 : inv.env === 'sealed' ? 0.1 : 1;
    let changed = false;
    for (let i = 0; i < inv.slots.length; i++) {
      const s = inv.slots[i];
      if (!s || s.fresh === undefined) continue;
      const def = ctx.content.maps.items.get(s.item);
      if (!def?.perishable) continue;
      s.fresh = Math.max(0, s.fresh - (dt / (def.perishable.days * DAY)) * envMult);
      if (s.fresh <= 0) {
        inv.slots[i] = ctx.content.maps.items.has('spoiled_food') ? { item: 'spoiled_food', count: s.count } : null;
        changed = true;
      }
    }
    if (changed) ctx.events.emit('inventory.changed', { inventoryId: inv.id });
  }
  for (const site of Object.values(ctx.state.sites)) {
    for (const g of Object.values(site.groundItems)) {
      if (g.stack.item === 'death_pack') continue; // kept until recovered
      if (ctx.now - g.t > DAY * 2) delete site.groundItems[g.id];
    }
  }
}
