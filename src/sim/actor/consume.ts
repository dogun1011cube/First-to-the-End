/**
 * Eating, drinking and applying items; drinking straight from water; food spoilage.
 */
import { clamp } from '../../core/math';
import { notify, type SimContext } from '../context';
import type { PlayerState } from '../state';
import { DAY } from '../state';
import { stat } from './stats';
import { applyEffect, removeByTrigger, removeEffect } from './effects';
import { Transaction, getInventory } from './inventory';
import { healPlayer } from '../combat/damage';
import { LIQ_WATER } from '../world/constants';
import { spawnDrop } from '../world/drops';
import { makeStack } from './inventory';
import { zoneAt } from '../world/constants';
import { summonBoss } from '../ecology/creatures';

export function useConsumable(ctx: SimContext, p: PlayerState, slot: number): string | null {
  if (!p.status.alive) return 'dead';
  const inv = getInventory(ctx, p.inventoryId);
  const st = inv.slots[slot];
  if (!st) return 'empty_slot';
  const def = ctx.content.item(st.item);
  if (!def.consumable) return 'not_consumable';
  // Summoning items act first and are only used up if the boss actually appears.
  for (const e of def.consumable.effects) {
    if (e.type !== 'summon') continue;
    if (e.zones && !e.zones.includes(zoneAt(p.location.y, ctx.world.groundLine(p.location.x)))) return 'wrong_depth';
    if (Object.values(ctx.state.creatures).some((c) => c.species === e.species)) return 'boss_present';
    if (!summonBoss(ctx, e.species, p.location.x + p.location.facing * 8, p.location.y, p.id)) return 'no_room';
  }
  const tx = new Transaction(ctx).removeSlot(inv.id, slot, 1);
  const r = tx.commit();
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
  if (def.consumable.returns && ctx.content.maps.items.has(def.consumable.returns)) {
    const back = makeStack(ctx, def.consumable.returns, 1);
    if (!new Transaction(ctx).add(inv.id, back).commit().ok) spawnDrop(ctx, back, p.location.x, p.location.y - 1);
  }
  ctx.events.emit('item.consumed', { playerId: p.id, item: def.id });
  return null;
}

/** Drink directly from a water tile (fresh water only; ocean biomes are salty). */
export function drinkAt(ctx: SimContext, p: PlayerState, x: number, y: number): string | null {
  const T = ctx.world.tiles;
  if (T.liq(x, y) < 32 || T.liqType(x, y) !== LIQ_WATER) return 'no_water';
  const biome = ctx.world.biomeAt(x);
  if (biome.special === 'ocean' && y < ctx.world.surfaceY(x) + 2) return 'salt_water';
  if (p.vitals.thirst >= 99.5) return 'not_thirsty';
  p.vitals.thirst = clamp(p.vitals.thirst + 12, 0, 100);
  removeByTrigger(ctx, p, p.id, 'drink');
  // Untreated surface water: small chance of illness (cave water is filtered by rock).
  const surfaceWater = y < ctx.world.surfaceY(x) + 12;
  if (surfaceWater && ctx.rng(`drink:${p.id}`).chance(0.03)) applyEffect(ctx, p, p.id, 'poisoned', { duration: 10, source: 'water' });
  ctx.events.emit('item.consumed', { playerId: p.id, item: 'water' });
  return null;
}

/** Slow-tier: perishable items lose freshness; cold storage slows it. */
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
  void notify;
}
