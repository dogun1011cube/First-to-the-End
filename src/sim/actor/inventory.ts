/**
 * SYSTEM 05 — Inventory with transactional, all-or-nothing operations.
 *
 * Every mutation goes through a Transaction: operations are applied to scratch copies of the affected
 * inventories, validated (counts, slots, weight, accepted categories), and only then swapped in.
 * A failed or interrupted transaction therefore cannot duplicate or lose items. The server is the only
 * party that commits transactions in multiplayer.
 */
import { newId, type SimContext } from '../context';
import type { ItemDef } from '../content/types';
import type { InventoryState, ItemStack } from '../state';

export function createInventory(
  ctx: SimContext,
  opts: { slots: number; maxWeight: number; owner?: string; accepts?: string[]; env?: InventoryState['env']; id?: string },
): InventoryState {
  const inv: InventoryState = {
    id: opts.id ?? newId(ctx, 'inv'),
    slots: new Array(opts.slots).fill(null),
    maxWeight: opts.maxWeight,
    owner: opts.owner,
    accepts: opts.accepts,
    env: opts.env,
  };
  ctx.state.inventories[inv.id] = inv;
  return inv;
}

export function getInventory(ctx: SimContext, id: string): InventoryState {
  const inv = ctx.state.inventories[id];
  if (!inv) throw new Error(`Unknown inventory ${id}`);
  return inv;
}

export function isUnique(def: ItemDef): boolean {
  return def.stackSize <= 1 || def.durability !== undefined;
}

/** Create a stack, assigning a persistent unique id to non-stackable items. */
export function makeStack(ctx: SimContext, itemId: string, count: number, opts: { quality?: number; durability?: number } = {}): ItemStack {
  const def = ctx.content.item(itemId);
  if (isUnique(def)) {
    return { item: itemId, count: 1, inst: { uid: newId(ctx, 'i'), durability: opts.durability ?? def.durability, quality: opts.quality ?? 1 } };
  }
  const s: ItemStack = { item: itemId, count };
  if (def.perishable) s.fresh = 1;
  return s;
}

export function stackWeight(ctx: SimContext, s: ItemStack): number {
  return (ctx.content.maps.items.get(s.item)?.weight ?? 0) * s.count;
}

export function inventoryWeight(ctx: SimContext, inv: InventoryState): number {
  let w = 0;
  for (const s of inv.slots) if (s) w += stackWeight(ctx, s);
  return w;
}

export function countItem(inv: InventoryState, itemId: string): number {
  let n = 0;
  for (const s of inv.slots) if (s && s.item === itemId) n += s.count;
  return n;
}

export function freeSlots(inv: InventoryState): number {
  return inv.slots.filter((s) => !s).length;
}

export function accepts(ctx: SimContext, inv: InventoryState, itemId: string): boolean {
  if (!inv.accepts || inv.accepts.length === 0) return true;
  const def = ctx.content.maps.items.get(itemId);
  if (!def) return false;
  return inv.accepts.includes(def.category) || (def.tags ?? []).some((t) => inv.accepts!.includes(t)) || (inv.accepts.includes('food') && def.material === 'food');
}

/** How many units of an item could be added (respecting slots, stack size and weight). */
export function capacityFor(ctx: SimContext, inv: InventoryState, itemId: string): number {
  const def = ctx.content.maps.items.get(itemId);
  if (!def || !accepts(ctx, inv, itemId)) return 0;
  const byWeight = def.weight > 0 ? Math.floor((inv.maxWeight - inventoryWeight(ctx, inv)) / def.weight + 1e-9) : Infinity;
  let bySlots = 0;
  if (isUnique(def)) bySlots = freeSlots(inv);
  else {
    for (const s of inv.slots) {
      if (!s) bySlots += def.stackSize;
      else if (s.item === itemId && !s.inst) bySlots += def.stackSize - s.count;
    }
  }
  return Math.max(0, Math.min(byWeight, bySlots));
}

type Op =
  | { kind: 'add'; inv: string; stack: ItemStack }
  | { kind: 'remove'; inv: string; item: string; count: number }
  | { kind: 'removeSlot'; inv: string; slot: number; count: number }
  | { kind: 'removeUid'; inv: string; uid: string };

export interface TxResult {
  ok: boolean;
  error?: string;
  /** Stacks removed by removeSlot/removeUid operations (for transfers). */
  removed: ItemStack[];
}

export class Transaction {
  private ops: Op[] = [];
  private touched = new Set<string>();

  constructor(private ctx: SimContext) {}

  /** Move a uniquely identified item (tool, weapon...) to another inventory. */
  transferUid(fromInv: string, uid: string, toInv: string): this {
    this.ops.push({ kind: 'removeUid', inv: fromInv, uid });
    this.ops.push({ kind: 'add', inv: toInv, stack: { item: '__sink__', count: 0 } });
    this.touched.add(fromInv).add(toInv);
    return this;
  }

  add(invId: string, stack: ItemStack): this {
    if (stack.count > 0) this.ops.push({ kind: 'add', inv: invId, stack: { ...stack, inst: stack.inst ? { ...stack.inst } : undefined } });
    this.touched.add(invId);
    return this;
  }

  addItem(invId: string, itemId: string, count: number, opts?: { quality?: number }): this {
    const def = this.ctx.content.item(itemId);
    if (isUnique(def)) for (let i = 0; i < count; i++) this.add(invId, makeStack(this.ctx, itemId, 1, opts));
    else this.add(invId, makeStack(this.ctx, itemId, count));
    return this;
  }

  remove(invId: string, itemId: string, count: number): this {
    if (count > 0) this.ops.push({ kind: 'remove', inv: invId, item: itemId, count });
    this.touched.add(invId);
    return this;
  }

  removeSlot(invId: string, slot: number, count: number): this {
    this.ops.push({ kind: 'removeSlot', inv: invId, slot, count });
    this.touched.add(invId);
    return this;
  }

  removeUid(invId: string, uid: string): this {
    this.ops.push({ kind: 'removeUid', inv: invId, uid });
    this.touched.add(invId);
    return this;
  }

  /** Move a whole or partial slot from one inventory to another. */
  transferSlot(fromInv: string, slot: number, count: number, toInv: string): this {
    // The '__sink__' add re-inserts exactly the stacks removed by the preceding op (filled at commit).
    this.ops.push({ kind: 'removeSlot', inv: fromInv, slot, count });
    this.ops.push({ kind: 'add', inv: toInv, stack: { item: '__sink__', count: 0 } });
    this.touched.add(fromInv).add(toInv);
    return this;
  }

  commit(): TxResult {
    const ctx = this.ctx;
    const scratch = new Map<string, InventoryState>();
    for (const id of this.touched) {
      const inv = ctx.state.inventories[id];
      if (!inv) return { ok: false, error: `unknown inventory ${id}`, removed: [] };
      scratch.set(id, { ...inv, slots: inv.slots.map((s) => (s ? { ...s, inst: s.inst ? { ...s.inst } : undefined } : null)) });
    }
    const removed: ItemStack[] = [];
    let lastSink: ItemStack[] = [];
    for (const op of this.ops) {
      const inv = scratch.get(op.inv)!;
      let err: string | null = null;
      if (op.kind === 'remove') err = removeFrom(inv, op.item, op.count, removed);
      else if (op.kind === 'removeSlot') {
        lastSink = [];
        err = removeSlotFrom(inv, op.slot, op.count, lastSink);
        removed.push(...lastSink);
      } else if (op.kind === 'removeUid') {
        const idx = inv.slots.findIndex((s) => s?.inst?.uid === op.uid);
        if (idx < 0) err = 'item_not_found';
        else {
          lastSink = [inv.slots[idx]!];
          removed.push(inv.slots[idx]!);
          inv.slots[idx] = null;
        }
      } else if (op.kind === 'add') {
        const stacks = op.stack.item === '__sink__' ? lastSink : [op.stack];
        for (const st of stacks) {
          err = addTo(ctx, inv, st);
          if (err) break;
        }
      }
      if (err) return { ok: false, error: err, removed: [] };
    }
    for (const [id, inv] of scratch) {
      if (inventoryWeight(ctx, inv) > inv.maxWeight + 1e-6) {
        // Removing items is always allowed even when currently over weight; adding is not.
        const before = inventoryWeight(ctx, ctx.state.inventories[id]!);
        if (inventoryWeight(ctx, inv) > before + 1e-6) return { ok: false, error: 'too_heavy', removed: [] };
      }
    }
    for (const [id, inv] of scratch) {
      ctx.state.inventories[id]!.slots = inv.slots;
      ctx.events.emit('inventory.changed', { inventoryId: id });
    }
    return { ok: true, removed };
  }
}

function removeFrom(inv: InventoryState, itemId: string, count: number, out: ItemStack[]): string | null {
  let need = count;
  // Take from the least fresh / smallest stacks first.
  const idxs = inv.slots.map((s, i) => [s, i] as const).filter(([s]) => s && s.item === itemId).sort((a, b) => (a[0]!.fresh ?? 1) - (b[0]!.fresh ?? 1) || a[0]!.count - b[0]!.count);
  let have = 0;
  for (const [s] of idxs) have += s!.count;
  if (have < need) return 'missing_items';
  for (const [s, i] of idxs) {
    if (need <= 0) break;
    const take = Math.min(need, s!.count);
    out.push({ ...s!, count: take });
    if (take === s!.count) inv.slots[i] = null;
    else inv.slots[i] = { ...s!, count: s!.count - take };
    need -= take;
  }
  return null;
}

function removeSlotFrom(inv: InventoryState, slot: number, count: number, out: ItemStack[]): string | null {
  const s = inv.slots[slot];
  if (!s) return 'empty_slot';
  if (count <= 0 || count > s.count || !Number.isInteger(count)) return 'bad_count';
  out.push({ ...s, count });
  inv.slots[slot] = count === s.count ? null : { ...s, count: s.count - count };
  return null;
}

/**
 * Add a stack straight into `inv` (no transaction, no event): for inventories outside the world in
 * play, such as a frozen world's chest receiving cargo. Callers check capacity first.
 */
export function addStackTo(ctx: SimContext, inv: InventoryState, stack: ItemStack): string | null {
  return addTo(ctx, inv, stack);
}

function addTo(ctx: SimContext, inv: InventoryState, stack: ItemStack): string | null {
  const def = ctx.content.maps.items.get(stack.item);
  if (!def) return 'unknown_item';
  if (!accepts(ctx, inv, stack.item)) return 'not_accepted';
  if (!Number.isInteger(stack.count) || stack.count <= 0) return 'bad_count';
  if (isUnique(def) || stack.inst) {
    for (let n = 0; n < stack.count; n++) {
      const idx = inv.slots.indexOf(null);
      if (idx < 0) return 'inventory_full';
      inv.slots[idx] = { ...stack, count: 1 };
    }
    return null;
  }
  let left = stack.count;
  for (let i = 0; i < inv.slots.length && left > 0; i++) {
    const s = inv.slots[i];
    if (s && s.item === stack.item && !s.inst && s.count < def.stackSize) {
      const add = Math.min(left, def.stackSize - s.count);
      const fresh = s.fresh !== undefined || stack.fresh !== undefined ? ((s.fresh ?? 1) * s.count + (stack.fresh ?? 1) * add) / (s.count + add) : undefined;
      inv.slots[i] = { ...s, count: s.count + add, ...(fresh !== undefined ? { fresh } : {}) };
      left -= add;
    }
  }
  for (let i = 0; i < inv.slots.length && left > 0; i++) {
    if (!inv.slots[i]) {
      const add = Math.min(left, def.stackSize);
      inv.slots[i] = { item: stack.item, count: add, ...(stack.fresh !== undefined ? { fresh: stack.fresh } : {}) };
      left -= add;
    }
  }
  return left > 0 ? 'inventory_full' : null;
}

// ───────────── convenience operations (each is one transaction) ─────────────

export function addItems(ctx: SimContext, invId: string, stacks: ItemStack[]): TxResult {
  const tx = new Transaction(ctx);
  for (const s of stacks) tx.add(invId, s);
  return tx.commit();
}

export function removeItems(ctx: SimContext, invId: string, items: Array<{ item: string; count: number }>): TxResult {
  const tx = new Transaction(ctx);
  for (const s of items) tx.remove(invId, s.item, s.count);
  return tx.commit();
}

export function hasItems(inv: InventoryState, items: Array<{ item: string; count: number }>): boolean {
  const need: Record<string, number> = {};
  for (const s of items) need[s.item] = (need[s.item] ?? 0) + s.count;
  return Object.entries(need).every(([id, n]) => countItem(inv, id) >= n);
}

export function transfer(ctx: SimContext, fromInv: string, slot: number, count: number, toInv: string): TxResult {
  return new Transaction(ctx).transferSlot(fromInv, slot, count, toInv).commit();
}

/** Split part of a stack into an empty slot of the same inventory. */
export function splitStack(ctx: SimContext, invId: string, slot: number, count: number): TxResult {
  const inv = getInventory(ctx, invId);
  const s = inv.slots[slot];
  if (!s || s.inst || count <= 0 || count >= s.count) return { ok: false, error: 'bad_split', removed: [] };
  const empty = inv.slots.indexOf(null);
  if (empty < 0) return { ok: false, error: 'inventory_full', removed: [] };
  inv.slots[slot] = { ...s, count: s.count - count };
  inv.slots[empty] = { ...s, count };
  ctx.events.emit('inventory.changed', { inventoryId: invId });
  return { ok: true, removed: [] };
}

/** Move/merge slot a onto slot b within one inventory. */
export function moveSlot(ctx: SimContext, invId: string, from: number, to: number): TxResult {
  const inv = getInventory(ctx, invId);
  if (from === to || from < 0 || to < 0 || from >= inv.slots.length || to >= inv.slots.length) return { ok: false, error: 'bad_slot', removed: [] };
  const a = inv.slots[from], b = inv.slots[to];
  if (!a) return { ok: false, error: 'empty_slot', removed: [] };
  const def = ctx.content.item(a.item);
  if (b && b.item === a.item && !a.inst && !b.inst) {
    const add = Math.min(a.count, def.stackSize - b.count);
    inv.slots[to] = { ...b, count: b.count + add };
    inv.slots[from] = a.count - add > 0 ? { ...a, count: a.count - add } : null;
  } else {
    inv.slots[to] = a;
    inv.slots[from] = b ?? null;
  }
  ctx.events.emit('inventory.changed', { inventoryId: invId });
  return { ok: true, removed: [] };
}

const CATEGORY_ORDER = ['tool', 'weapon', 'armor', 'consumable', 'ammo', 'material', 'component', 'fuel', 'seed', 'placeable', 'data', 'artifact', 'blueprint', 'quest', 'container'];

/** Sort and compact: merges partial stacks, orders by category then id. */
export function sortInventory(ctx: SimContext, invId: string): void {
  const inv = getInventory(ctx, invId);
  const stacks = inv.slots.filter((s): s is ItemStack => !!s);
  const merged: ItemStack[] = [];
  for (const s of stacks) {
    const def = ctx.content.item(s.item);
    if (s.inst || isUnique(def)) {
      merged.push(s);
      continue;
    }
    let left = s.count;
    for (const m of merged) {
      if (left <= 0) break;
      if (m.item === s.item && !m.inst && m.count < def.stackSize) {
        const add = Math.min(left, def.stackSize - m.count);
        m.count += add;
        left -= add;
      }
    }
    if (left > 0) merged.push({ ...s, count: left });
  }
  merged.sort((a, b) => {
    const da = ctx.content.item(a.item), db = ctx.content.item(b.item);
    return CATEGORY_ORDER.indexOf(da.category) - CATEGORY_ORDER.indexOf(db.category) || a.item.localeCompare(b.item) || b.count - a.count;
  });
  inv.slots = [...merged, ...new Array(Math.max(0, inv.slots.length - merged.length)).fill(null)];
  ctx.events.emit('inventory.changed', { inventoryId: invId });
}

/** Filter helper for UI search: by text predicate and/or category. */
export function filterSlots(ctx: SimContext, inv: InventoryState, pred: (def: ItemDef, s: ItemStack) => boolean): number[] {
  const out: number[] = [];
  inv.slots.forEach((s, i) => {
    if (s && pred(ctx.content.item(s.item), s)) out.push(i);
  });
  return out;
}
