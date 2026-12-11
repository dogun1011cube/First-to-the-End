/**
 * The village's stores: where settlers find food and tools, and where they hand in what they
 * gather. A storehouse (a storage object with `village: true`) serves everyone living within
 * STORE_R of it and is always preferred; ordinary player chests serve only those whose home is
 * within CHEST_R. Settlers fetch the best tool for their work from the stores (a hoe or sickle for
 * farming, a melee weapon for guarding, a hammer for building), carry it, wear it out with use and
 * go back for another when it breaks; a tool their work no longer needs goes back with the next
 * delivery. A tool worn below REPAIR_AT is mended the way a player mends one (`repairCost`: its
 * material, more the more worn, and a little quality lost each time), with the material from the
 * stores, at the station the tool is made at (a workbench for hand-made ones) near home.
 * `villageStock` sums what the village has for the village panel and the low-food warning.
 */
import { cache, newId, notify, type SimContext } from '../context';
import type { ItemStack, ObjectState } from '../state';
import { DAY } from '../state';
import type { DamageMap, ItemDef } from '../content/types';
import { countItem, getInventory, Transaction } from '../actor/inventory';
import { repairCost } from '../actor/equipment';
import { wrapDx } from '../world/constants';
import { anchorOf, does, settlement, type NpcState, type WorkType } from './state';
import { foodValue, NEED_SPAN, settlers } from './npcs';

/** A chest serves a settler whose home is this close; a storehouse, from further away. */
export const CHEST_R = 40;
export const STORE_R = 64;

/** What a settler carries a tool for: farming, fighting hand to hand, shooting (guards' bows), building. */
export type ToolUse = 'farm' | 'guard' | 'shoot' | 'build';
export const TOOL_USES: readonly ToolUse[] = ['farm', 'guard', 'shoot', 'build'];

export function distTo(ctx: SimContext, ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(wrapDx(ax, bx, ctx.world.width), by - ay);
}

export function isStorehouse(ctx: SimContext, o: ObjectState | undefined): boolean {
  const fns = o ? ctx.content.maps.objects.get(o.def)?.functions ?? [] : [];
  return fns.some((f) => f.type === 'storage' && !!f.village);
}

/** Player-built chests and storehouses (storage that is not a machine or a loot container), refreshed every 5 s. */
export function chests(ctx: SimContext): ObjectState[] {
  const c = cache(ctx, 'npc.chests', () => ({ t: -1e9, ids: [] as string[] }));
  if (ctx.now - c.t > 5) {
    c.t = ctx.now;
    c.ids = [];
    for (const o of Object.values(ctx.state.objects)) {
      if (!o.inventoryId || o.owner === 'world') continue;
      const fns = ctx.content.maps.objects.get(o.def)?.functions ?? [];
      if (!fns.some((f) => f.type === 'storage') || fns.some((f) => f.type === 'power' || f.type === 'crafter' || f.type === 'loot')) continue;
      c.ids.push(o.id);
    }
    c.ids.sort();
  }
  return c.ids.map((id) => ctx.state.objects[id]).filter((o): o is ObjectState => !!o && !!o.inventoryId);
}

/** Whether this chest is within reach of a settler's home (storehouses reach further). */
export function servesNpc(ctx: SimContext, n: NpcState, o: ObjectState): boolean {
  const a = anchorOf(ctx, n);
  return distTo(ctx, a.x, a.y, o.x + 1, o.y) <= (isStorehouse(ctx, o) ? STORE_R : CHEST_R);
}

/** The stores a settler may use, storehouses first. */
export function storesOf(ctx: SimContext, n: NpcState): ObjectState[] {
  const list = chests(ctx).filter((o) => servesNpc(ctx, n, o));
  return [...list.filter((o) => isStorehouse(ctx, o)), ...list.filter((o) => !isStorehouse(ctx, o))];
}

// ───────────── tools ─────────────

function damageOf(d: DamageMap): number {
  let s = 0;
  for (const v of Object.values(d)) s += v ?? 0;
  return s;
}

/** How good an item is for a use (0: no good). */
export function toolPower(def: ItemDef | undefined, use: ToolUse): number {
  if (!def) return 0;
  if (use === 'farm') return def.tool && (def.tool.type === 'hoe' || def.tool.type === 'sickle') ? def.tool.speed : 0;
  if (use === 'build') return def.tool?.type === 'hammer' ? def.tool.speed : 0;
  if (use === 'shoot') return def.weapon?.kind === 'ranged' && def.weapon.ammo ? damageOf(def.weapon.damage) : 0;
  return def.weapon?.kind === 'melee' && !def.weapon.ammo ? damageOf(def.weapon.damage) : 0;
}

function durabilityOf(def: ItemDef, st: ItemStack): number {
  return st.inst?.durability ?? def.durability ?? 1;
}

/** The uses a settler's work calls for. */
export function toolUsesOf(n: NpcState): ToolUse[] {
  if (n.role !== 'settler') return [];
  return TOOL_USES.filter((u) => does(n, (u === 'shoot' ? 'guard' : u) as WorkType));
}

/** The best tool a settler carries for a use: its slot, definition and power. */
export function heldTool(ctx: SimContext, n: NpcState, use: ToolUse): { slot: number; def: ItemDef; power: number } | null {
  const inv = ctx.state.inventories[n.inventoryId];
  if (!inv) return null;
  let best: { slot: number; def: ItemDef; power: number } | null = null;
  for (let i = 0; i < inv.slots.length; i++) {
    const st = inv.slots[i];
    if (!st) continue;
    const def = ctx.content.maps.items.get(st.item);
    const power = toolPower(def, use);
    if (power > 0 && durabilityOf(def!, st) > 0 && (!best || power > best.power)) best = { slot: i, def: def!, power };
  }
  return best;
}

/** Slots holding the tool kept for each of a settler's uses (never handed in). */
export function keptToolSlots(ctx: SimContext, n: NpcState): Set<number> {
  const out = new Set<number>();
  for (const u of toolUsesOf(n)) {
    const t = heldTool(ctx, n, u);
    if (t) out.add(t.slot);
  }
  return out;
}

/** A better tool for a use waiting in the stores than the one carried (or the only one). */
export function storedTool(ctx: SimContext, n: NpcState, use: ToolUse, skip?: (id: string) => boolean): { chest: ObjectState; slot: number; power: number } | null {
  const have = heldTool(ctx, n, use)?.power ?? 0;
  let best: { chest: ObjectState; slot: number; power: number } | null = null;
  for (const o of storesOf(ctx, n)) {
    if (skip?.(o.id)) continue;
    const inv = ctx.state.inventories[o.inventoryId!];
    if (!inv) continue;
    for (let i = 0; i < inv.slots.length; i++) {
      const st = inv.slots[i];
      if (!st) continue;
      const def = ctx.content.maps.items.get(st.item);
      const power = toolPower(def, use);
      if (power > have && durabilityOf(def!, st) > 0 && (!best || power > best.power)) best = { chest: o, slot: i, power };
    }
  }
  return best;
}

// ───────────── mending ─────────────

/** A carried tool is mended once worn below this share of its durability. */
export const REPAIR_AT = 0.4;
/** Seconds of work at the station to mend one (before skill). */
export const REPAIR_TIME = 4;
/** How far from home a settler goes to a station to mend a tool. */
export const STATION_R = 40;

export interface RepairJob {
  use: ToolUse;
  slot: number;
  def: ItemDef;
  cost: { item: string; count: number };
  /** Workstation tag it is mended at. */
  station: string;
}

/** Where an item is mended: the station its recipe uses (a workbench for hand-made things). */
export function repairStationTag(ctx: SimContext, item: string): string {
  const c = cache(ctx, 'npc.madeAt', () => new Map<string, string>());
  let tag = c.get(item);
  if (tag === undefined) {
    const r = ctx.content.list('recipes').filter((x) => x.outputs.some((o) => o.item === item)).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
    tag = r?.station ?? 'workbench';
    c.set(item, tag);
  }
  return tag;
}

/** The worn tool a settler should mend next (one they carry for their work, below REPAIR_AT), or null. */
export function repairNeed(ctx: SimContext, n: NpcState, only?: ToolUse): RepairJob | null {
  const inv = ctx.state.inventories[n.inventoryId];
  if (!inv) return null;
  for (const use of toolUsesOf(n)) {
    if (only && use !== only) continue;
    const t = heldTool(ctx, n, use);
    const st = t ? inv.slots[t.slot] : null;
    if (!t || !st?.inst || !t.def.durability || st.count > 1) continue;
    if ((st.inst.durability ?? t.def.durability) >= t.def.durability * REPAIR_AT) continue;
    const cost = repairCost(ctx, t.def, st);
    if (cost) return { use, slot: t.slot, def: t.def, cost, station: repairStationTag(ctx, t.def.id) };
  }
  return null;
}

/** The nearest station with this tag near a settler's home. */
export function repairStation(ctx: SimContext, n: NpcState, tag: string): ObjectState | null {
  const a = anchorOf(ctx, n);
  let best: ObjectState | null = null, bestD = Infinity;
  for (const o of Object.values(ctx.state.objects)) {
    const fns = ctx.content.maps.objects.get(o.def)?.functions ?? [];
    if (!fns.some((f) => f.type === 'workstation' && f.tags.includes(tag))) continue;
    const d = distTo(ctx, a.x, a.y, o.x + 1, o.y);
    if (d <= STATION_R && (d < bestD || d === bestD && best && o.id < best.id)) { best = o; bestD = d; }
  }
  return best;
}

/** A chest in the settler's stores that holds a repair's material. */
export function repairSource(ctx: SimContext, n: NpcState, job: RepairJob, skip?: (id: string) => boolean): ObjectState | null {
  return storesOf(ctx, n).find((o) => !skip?.(o.id) && countItem(getInventory(ctx, o.inventoryId!), job.cost.item) >= job.cost.count) ?? null;
}

/** Mend the worn tool for a use with the material carried: full durability, a little quality lost. */
export function mendTool(ctx: SimContext, n: NpcState, use: ToolUse): boolean {
  const job = repairNeed(ctx, n, use);
  if (!job) return false;
  const inv = getInventory(ctx, n.inventoryId);
  if (countItem(inv, job.cost.item) < job.cost.count) return false;
  if (!new Transaction(ctx).remove(n.inventoryId, job.cost.item, job.cost.count).commit().ok) return false;
  const st = inv.slots[job.slot]!;
  st.inst!.durability = job.def.durability;
  st.inst!.quality = Math.max(0.5, (st.inst!.quality ?? 1) - 0.02);
  ctx.events.emit('inventory.changed', { inventoryId: inv.id });
  notify(ctx, undefined, 'msg.settlerRepaired', { nameKo: n.name.ko, nameEn: n.name.en, item: st.item }, 'info');
  return true;
}

/** Take one tool from a chest slot into the settler's pack. */
export function takeTool(ctx: SimContext, n: NpcState, chestId: string, slot: number, use: ToolUse): boolean {
  const chest = ctx.state.objects[chestId];
  const inv = chest?.inventoryId ? ctx.state.inventories[chest.inventoryId] : undefined;
  const st = inv?.slots[slot];
  if (!inv || !st || toolPower(ctx.content.maps.items.get(st.item), use) <= 0) return false;
  return new Transaction(ctx).transferSlot(inv.id, slot, 1, n.inventoryId).commit().ok;
}

/**
 * Wear the tool used for this work by `amount`. A tool with no wear record gets one (stores filled
 * by hand may hold bare stacks). At zero it breaks, is gone, and the village is told.
 */
export function wearTool(ctx: SimContext, n: NpcState, use: ToolUse, amount = 1): void {
  const t = heldTool(ctx, n, use);
  if (!t?.def.durability) return;
  const inv = getInventory(ctx, n.inventoryId);
  const st = inv.slots[t.slot]!;
  if (st.count > 1) return; // a stack of bare tools: wear the one in hand once it is alone
  st.inst ??= { uid: newId(ctx, 'i'), durability: t.def.durability, quality: 1 };
  st.inst.durability = Math.max(0, (st.inst.durability ?? t.def.durability) - amount);
  if (st.inst.durability > 0) return;
  inv.slots[t.slot] = null;
  ctx.events.emit('inventory.changed', { inventoryId: inv.id });
  notify(ctx, undefined, 'msg.settlerToolBroke', { nameKo: n.name.ko, nameEn: n.name.en, item: st.item }, 'info');
}

// ───────────── village stock ─────────────

export interface VillageStock {
  storehouses: number;
  /** Food items and their total hunger value, in storehouses and chests settlers can reach. */
  meals: number;
  food: number;
  /** How many days that food feeds everyone (Infinity with nobody to feed). */
  days: number;
  /** Tools for each use: in the stores, and carried by settlers. */
  tools: Record<ToolUse, { stored: number; held: number }>;
}

/** Hunger value one settler eats in a day (food is worth 1.2× its value when eaten). */
export const FOOD_PER_DAY = (100 * DAY) / NEED_SPAN.hunger / 1.2;

export function villageStock(ctx: SimContext): VillageStock {
  const people = settlers(ctx);
  const seen = new Set<string>();
  const stock: VillageStock = {
    storehouses: 0, meals: 0, food: 0, days: Infinity,
    tools: { farm: { stored: 0, held: 0 }, guard: { stored: 0, held: 0 }, shoot: { stored: 0, held: 0 }, build: { stored: 0, held: 0 } },
  };
  const count = (st: ItemStack, into: 'stored' | 'held') => {
    const def = ctx.content.maps.items.get(st.item);
    for (const u of TOOL_USES) if (toolPower(def, u) > 0) stock.tools[u][into] += st.count;
    return def;
  };
  for (const o of chests(ctx)) {
    if (!people.some((n) => servesNpc(ctx, n, o)) || seen.has(o.id)) continue;
    seen.add(o.id);
    if (isStorehouse(ctx, o)) stock.storehouses++;
    for (const st of ctx.state.inventories[o.inventoryId!]?.slots ?? []) {
      if (!st) continue;
      const food = foodValue(count(st, 'stored'));
      if (food > 0) { stock.meals += st.count; stock.food += food * st.count; }
    }
  }
  for (const n of people) for (const st of ctx.state.inventories[n.inventoryId]?.slots ?? []) if (st) count(st, 'held');
  if (people.length) stock.days = stock.food / (FOOD_PER_DAY * people.length);
  return stock;
}

/** Food for less than this many days brings a warning (at most once a day). */
export const FOOD_LOW_DAYS = 1;

/** Slow tier: warn when the village's food is about to run out. */
export function checkFood(ctx: SimContext): void {
  const s = settlement(ctx);
  if (!settlers(ctx).length || ctx.now - (s.foodWarnAt ?? -1e9) < DAY) return;
  const st = villageStock(ctx);
  if (st.days >= FOOD_LOW_DAYS) return;
  s.foodWarnAt = ctx.now;
  notify(ctx, undefined, 'msg.foodLow', { meals: st.meals, days: Math.round(st.days * 10) / 10 }, 'warn');
}
