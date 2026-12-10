/**
 * SYSTEM 06 — Equipment slots, durability, repair and modifications.
 * Equipment effects are data (item defs + sets); this module only moves items between the inventory
 * and slots (transactionally) and tracks durability.
 */
import { notify, type SimContext } from '../context';
import { EQUIP_SLOTS, type EquipSlot, type ItemDef } from '../content/types';
import type { ItemStack, PlayerState } from '../state';
import { Transaction, getInventory, countItem, removeItems } from './inventory';
import { attribute } from './stats';

export function slotFor(def: ItemDef, p: PlayerState): EquipSlot | null {
  if (!def.equip) return null;
  if (def.equip.slot === 'accessory' && p.equipment.accessory && !p.equipment.accessory2) return 'accessory2';
  return def.equip.slot;
}

export function meetsRequirements(ctx: SimContext, p: PlayerState, def: ItemDef): string | null {
  const req = def.equip?.requires;
  if (!req) return null;
  for (const [a, v] of Object.entries(req.attr ?? {})) if (attribute(ctx, p, a as never) < (v ?? 0)) return 'requirement_not_met';
  if (req.skill && !p.skills.unlocked.includes(req.skill)) return 'requirement_not_met';
  return null;
}

/** Equip the item in an inventory slot; any item already in the target slot returns to the inventory. */
export function equipFromSlot(ctx: SimContext, p: PlayerState, invSlot: number, target?: EquipSlot): string | null {
  const inv = getInventory(ctx, p.inventoryId);
  const stack = inv.slots[invSlot];
  if (!stack) return 'empty_slot';
  const def = ctx.content.item(stack.item);
  if (!def.equip) return 'not_equippable';
  let slot = target ?? slotFor(def, p);
  if (!slot) return 'not_equippable';
  // Accessories may go in either accessory slot; everything else must match.
  const compatible = slot === def.equip.slot || (def.equip.slot === 'accessory' && slot === 'accessory2');
  if (!compatible) return 'incompatible_slot';
  const req = meetsRequirements(ctx, p, def);
  if (req) return req;
  const previous = p.equipment[slot];
  const tx = new Transaction(ctx).removeSlot(inv.id, invSlot, 1);
  if (previous) tx.add(inv.id, previous);
  const res = tx.commit();
  if (!res.ok) return res.error ?? 'failed';
  p.equipment[slot] = { ...res.removed[0]!, count: 1 };
  ctx.transient.statVersion++;
  ctx.events.emit('equipment.changed', { playerId: p.id, slot, item: stack.item });
  return null;
}

export function unequip(ctx: SimContext, p: PlayerState, slot: EquipSlot): string | null {
  const stack = p.equipment[slot];
  if (!stack) return 'empty_slot';
  const res = new Transaction(ctx).add(p.inventoryId, stack).commit();
  if (!res.ok) return res.error ?? 'inventory_full';
  delete p.equipment[slot];
  ctx.transient.statVersion++;
  ctx.events.emit('equipment.changed', { playerId: p.id, slot });
  return null;
}

export function equipped(ctx: SimContext, p: PlayerState, slot: EquipSlot): { stack: ItemStack; def: ItemDef } | null {
  const s = p.equipment[slot];
  if (!s) return null;
  const def = ctx.content.maps.items.get(s.item);
  return def ? { stack: s, def } : null;
}

export function isBroken(def: ItemDef, s: ItemStack): boolean {
  return def.durability !== undefined && (s.inst?.durability ?? def.durability) <= 0;
}

/** Wear down an equipped item. Returns true if it broke on this use. */
export function wear(ctx: SimContext, p: PlayerState, slot: EquipSlot, amount: number): boolean {
  const e = equipped(ctx, p, slot);
  if (!e || !e.def.durability || !e.stack.inst) return false;
  const before = e.stack.inst.durability ?? e.def.durability;
  if (before <= 0) return false;
  e.stack.inst.durability = Math.max(0, before - amount);
  if (e.stack.inst.durability <= 0) {
    ctx.transient.statVersion++;
    ctx.events.emit('item.broken', { playerId: p.id, item: e.stack.item });
    notify(ctx, p.id, 'msg.itemBroken', { item: e.stack.item }, 'warn');
    return true;
  }
  return false;
}

/**
 * The raw material item used to repair an item (same material, category "material"): the one its
 * recipe uses when there is one (stone for a stone hoe, iron ingots for an iron sword), else the
 * most refined form of that material.
 */
export function repairMaterial(ctx: SimContext, def: ItemDef): string | null {
  if (!def.material) return null;
  const isMat = (id: string) => {
    const i = ctx.content.maps.items.get(id);
    return !!i && i.material === def.material && i.category === 'material';
  };
  const recipe = ctx.content.list('recipes').filter((r) => r.outputs.some((o) => o.item === def.id)).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
  const fromRecipe = recipe?.inputs.filter((s) => isMat(s.item)).sort((a, b) => b.count - a.count || (a.item < b.item ? -1 : 1))[0];
  if (fromRecipe) return fromRecipe.item;
  const candidates = ctx.content.list('items').filter((i) => i.material === def.material && i.category === 'material');
  // Prefer refined forms (ingots/planks/leather) — highest value per weight.
  candidates.sort((a, b) => b.value / Math.max(0.1, b.weight) - a.value / Math.max(0.1, a.weight));
  return candidates[0]?.id ?? null;
}

export function repairCost(ctx: SimContext, def: ItemDef, s: ItemStack): { item: string; count: number } | null {
  if (!def.durability || !s.inst) return null;
  const missing = def.durability - (s.inst.durability ?? def.durability);
  if (missing <= 0) return null;
  const mat = repairMaterial(ctx, def);
  if (!mat) return null;
  return { item: mat, count: Math.max(1, Math.ceil((missing / def.durability) * 4)) };
}

/** Repair an equipped item using materials from the inventory. */
export function repairEquipped(ctx: SimContext, p: PlayerState, slot: EquipSlot): string | null {
  const e = equipped(ctx, p, slot);
  if (!e) return 'empty_slot';
  const cost = repairCost(ctx, e.def, e.stack);
  if (!cost) return 'nothing_to_repair';
  const inv = getInventory(ctx, p.inventoryId);
  if (countItem(inv, cost.item) < cost.count) return 'missing_items';
  const res = removeItems(ctx, inv.id, [cost]);
  if (!res.ok) return res.error ?? 'failed';
  // Each repair slightly reduces maximum quality (wear accumulates), keeping repair meaningful.
  e.stack.inst!.durability = e.def.durability;
  e.stack.inst!.quality = Math.max(0.5, (e.stack.inst!.quality ?? 1) - 0.02);
  ctx.transient.statVersion++;
  return null;
}

export function allSlots(): readonly EquipSlot[] {
  return EQUIP_SLOTS;
}
