/**
 * Placed world objects (workstations, furniture, containers, doors, lights) and worldgen objects
 * (structure chests, terminals). Objects occupy a w×h footprint anchored at the bottom-left tile,
 * are indexed in the runtime occupancy map for collision/placement, and validate their anchor
 * (floor, wall, ceiling) on placement and whenever supporting tiles change.
 *
 * Worldgen objects get deterministic ids (`wg<x>_<y>`) so regenerating a chunk never duplicates
 * them, and removals are tombstoned in `world.removedWg`.
 */
import { newId, notify, type SimContext } from '../context';
import type { ObjectDef } from '../content/types';
import type { ObjectState, PlayerState } from '../state';
import { createInventory, makeStack, Transaction } from '../actor/inventory';
import type { WorldgenObject } from './chunks';
import { WORLD_HEIGHT, wrapDx } from './constants';
import { rollStacks, spawnDrop, spawnStacks } from './drops';

export function objectFootprint(def: ObjectDef): { w: number; h: number } {
  return { w: def.size[0], h: def.size[1] };
}

/** Bottom-left placement position for an object centered on an aim tile. */
export function placementOrigin(def: ObjectDef, aimX: number, aimY: number): { x: number; y: number } {
  const w = def.size[0];
  return { x: Math.floor(aimX) - Math.floor((w - 1) / 2), y: Math.floor(aimY) };
}

function floorSupport(ctx: SimContext, x: number, y: number): boolean {
  const w = ctx.world;
  return w.solidAt(x, y) || w.platformAt(x, y);
}

/** Check an object's anchor rule at (x, y = bottom row). */
export function anchorOk(ctx: SimContext, def: ObjectDef, x: number, y: number): boolean {
  const w = ctx.world;
  const [ow, oh] = def.size;
  const floor = () => {
    for (let dx = 0; dx < ow; dx++) if (!floorSupport(ctx, x + dx, y + 1)) return false;
    return true;
  };
  const wall = () => {
    for (let dy = 0; dy < oh; dy++) for (let dx = 0; dx < ow; dx++) if (w.tiles.bg(x + dx, y - dy) === 0) return false;
    return true;
  };
  const ceiling = () => {
    for (let dx = 0; dx < ow; dx++) if (!w.solidAt(x + dx, y - oh)) return false;
    return true;
  };
  const side = () => w.solidAt(x - 1, y) || w.solidAt(x + ow, y);
  switch (def.anchor) {
    case 'floor': return floor();
    case 'wall': return wall();
    case 'ceiling': return ceiling();
    case 'floorOrWall': return floor() || wall() || side();
    case 'any': return true;
  }
}

/** Validate placing an object; returns an error key or null. */
export function canPlaceObject(ctx: SimContext, def: ObjectDef, x: number, y: number, ignoreId?: string): string | null {
  const w = ctx.world;
  const [ow, oh] = def.size;
  if (y >= WORLD_HEIGHT - 1 || y - oh + 1 < 1) return 'out_of_bounds';
  for (let dy = 0; dy < oh; dy++) {
    for (let dx = 0; dx < ow; dx++) {
      const tx = x + dx, ty = y - dy;
      const t = w.tiles.fg(tx, ty);
      const k = w.reg.kind[t]!;
      // Air or replaceable vegetation only.
      if (t !== 0 && k !== 6 && k !== 9) return 'blocked';
      const o = w.objectAt(tx, ty);
      if (o && o.id !== ignoreId) return 'blocked';
      if (w.tiles.liqType(tx, ty) === 2 && w.tiles.liq(tx, ty) > 30) return 'lava';
    }
  }
  if (!anchorOk(ctx, def, x, y)) return `anchor_${def.anchor}`;
  return null;
}

/** Players, creatures and settlers overlapping a rectangle (for solid placements). */
export function bodiesOverlap(ctx: SimContext, x0: number, y0: number, x1: number, y1: number): boolean {
  const W = ctx.world.width;
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive) continue;
    const dx = wrapDx(x0, p.location.x, W);
    if (dx + 0.62 > 0 && dx - 0.62 < x1 - x0 && p.location.y > y0 && p.location.y - 2.75 < y1) return true;
  }
  for (const c of Object.values(ctx.state.creatures)) {
    const sp = ctx.content.maps.species.get(c.species);
    if (!sp) continue;
    const dx = wrapDx(x0, c.x, W);
    if (dx + sp.body.w / 2 > 0 && dx - sp.body.w / 2 < x1 - x0 && c.y > y0 && c.y - sp.body.h < y1) return true;
  }
  // Settlers and merchants (settlement state; read loosely to keep this module dependency-free).
  const npcs = (ctx.state.ext.settlement as { npcs?: Record<string, { x: number; y: number }> } | undefined)?.npcs;
  for (const n of Object.values(npcs ?? {})) {
    const dx = wrapDx(x0, n.x, W);
    if (dx + 0.62 > 0 && dx - 0.62 < x1 - x0 && n.y > y0 && n.y - 2.75 < y1) return true;
  }
  return false;
}

export function placeObject(ctx: SimContext, def: ObjectDef, x: number, y: number, owner: string, opts: { wg?: string; loot?: string; id?: string } = {}): ObjectState {
  const w = ctx.world;
  // Clear replaceable vegetation in the footprint (dropping its yield).
  for (let dy = 0; dy < def.size[1]; dy++) {
    for (let dx = 0; dx < def.size[0]; dx++) {
      const t = w.tiles.fg(x + dx, y - dy);
      if (t !== 0) w.tiles.setFg(x + dx, y - dy, 0);
    }
  }
  const id = opts.id ?? newId(ctx, 'o');
  const o: ObjectState = { id, def: def.id, x: w.wrap(x), y, owner, hp: Math.max(1, def.hardness * 10), placedAt: ctx.now, state: {} };
  if (opts.wg) o.wg = opts.wg;
  const storage = ctx.content.fn(def.id, 'storage');
  if (storage) o.inventoryId = createInventory(ctx, { slots: storage.slots, maxWeight: storage.maxWeight, owner: id }).id;
  const loot = ctx.content.fn(def.id, 'loot');
  if (loot) o.state.loot = opts.loot ?? loot.table;
  if (ctx.content.fn(def.id, 'door')) o.state.open = false;
  const heat = ctx.content.fn(def.id, 'heat');
  if (heat?.fuel) o.state.fuel = 0;
  ctx.state.objects[id] = o;
  w.indexObject(o, def);
  ctx.events.emit('object.placed', { objectId: id, def: def.id, owner, x: o.x, y });
  return o;
}

/** Remove an object, dropping its item and contents. */
export function removeObject(ctx: SimContext, o: ObjectState, cause: string, opts: { drop?: boolean; by?: string } = {}): void {
  const def = ctx.content.maps.objects.get(o.def);
  const w = ctx.world;
  const cx = o.x + (def ? def.size[0] / 2 : 0.5), cy = o.y - (def ? def.size[1] / 2 : 0.5) + 0.5;
  ctx.events.emit('object.removing', { objectId: o.id, def: o.def, cause });
  if (def) w.unindexObject(o, def);
  delete ctx.state.objects[o.id];
  if (o.wg) ctx.state.world.removedWg[o.wg] = 1;
  for (const p of Object.values(ctx.state.players)) if (p.openObject === o.id) delete p.openObject;
  if (opts.drop !== false && def) {
    if (def.drops) spawnStacks(ctx, rollStacks(ctx, def.drops, `odrop:${o.id}`), cx, cy, opts.by);
    else if (def.item) spawnDrop(ctx, makeStack(ctx, def.item, 1), cx, cy, opts.by ? { by: opts.by } : {});
  }
  if (o.inventoryId) {
    const inv = ctx.state.inventories[o.inventoryId];
    if (inv) {
      if (o.state.loot && !o.state.looted) rollLoot(ctx, o);
      for (const s of inv.slots) if (s) spawnDrop(ctx, s, cx, cy);
      delete ctx.state.inventories[o.inventoryId];
    }
  }
  ctx.events.emit('object.removed', { objectId: o.id, def: o.def, cause, owner: o.owner, x: o.x, y: o.y });
}

/** Roll a loot table: the stacks it gives (unknown items left out) and its coins. */
export function rollLootTable(ctx: SimContext, tableId: string, rngKey: string): { picks: Array<{ item: string; count: number }>; coins: number } {
  const table = ctx.content.maps.loot.get(tableId);
  if (!table) return { picks: [], coins: 0 };
  const rng = ctx.rng(rngKey);
  const picks: Array<{ item: string; count: number }> = [...(table.guaranteed ?? []).map((g) => ({ item: g.item, count: g.count }))];
  const rolls = rng.int(table.rolls[0], table.rolls[1]);
  const total = table.entries.reduce((s, e) => s + e.weight, 0);
  for (let i = 0; i < rolls && total > 0; i++) {
    let r = rng.next() * total;
    for (const e of table.entries) {
      r -= e.weight;
      if (r <= 0) {
        picks.push({ item: e.item, count: rng.int(e.count[0], e.count[1]) });
        break;
      }
    }
  }
  const coins = table.coins ? Math.round(rng.range(table.coins[0], table.coins[1])) : 0;
  return { picks: picks.filter((pk) => ctx.content.maps.items.has(pk.item)), coins };
}

/** Fill a worldgen container from its loot table the first time it is opened (or broken). */
export function rollLoot(ctx: SimContext, o: ObjectState): void {
  if (!o.state.loot || o.state.looted || !o.inventoryId) return;
  o.state.looted = true;
  const table = ctx.content.maps.loot.get(String(o.state.loot));
  if (!table) return;
  const { picks, coins } = rollLootTable(ctx, table.id, `loot:${o.id}`);
  // Add one by one so a full container never loses the rest; overflow spills on the floor.
  const def = ctx.content.maps.objects.get(o.def);
  for (const pk of picks) {
    const ok = new Transaction(ctx).addItem(o.inventoryId, pk.item, pk.count).commit().ok;
    if (!ok) spawnDrop(ctx, makeStack(ctx, pk.item, pk.count), o.x + (def?.size[0] ?? 1) / 2, o.y - 0.5);
  }
  if (table.coins) o.state.coins = coins;
}

/** Instantiate worldgen objects for a freshly generated chunk (authority only). */
export function spawnWorldgenObjects(ctx: SimContext, list: WorldgenObject[]): void {
  for (const g of list) {
    const key = `${g.x},${g.y}`;
    if (ctx.state.world.removedWg[key]) continue;
    const id = `wg${g.x}_${g.y}`;
    if (ctx.state.objects[id]) continue;
    const def = ctx.content.maps.objects.get(g.def);
    if (!def) continue;
    placeObject(ctx, def, g.x, g.y, 'world', { wg: key, loot: g.loot, id });
  }
}

export function objectsInRange(ctx: SimContext, x: number, y: number, r: number, pred?: (o: ObjectState, def: ObjectDef) => boolean): ObjectState[] {
  const out: ObjectState[] = [];
  const W = ctx.world.width;
  for (const o of Object.values(ctx.state.objects)) {
    const def = ctx.content.maps.objects.get(o.def);
    if (!def) continue;
    const ox = o.x + def.size[0] / 2, oy = o.y - def.size[1] / 2 + 0.5;
    const dx = wrapDx(x, ox, W), dy = oy - y;
    if (dx * dx + dy * dy > r * r) continue;
    if (pred && !pred(o, def)) continue;
    out.push(o);
  }
  return out;
}

/** Distance from a point to an object's footprint (0 inside). */
export function distanceToObject(ctx: SimContext, o: ObjectState, x: number, y: number): number {
  const def = ctx.content.maps.objects.get(o.def);
  const [w, h] = def?.size ?? [1, 1];
  const dx0 = wrapDx(o.x, x, ctx.world.width);
  const dx = dx0 < 0 ? -dx0 : dx0 > w ? dx0 - w : 0;
  const top = o.y - h + 1, bottom = o.y + 1;
  const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
  return Math.hypot(dx, dy);
}

/** Re-check the anchors of objects touching a changed tile; unsupported objects break. */
export function checkObjectAnchors(ctx: SimContext, x: number, y: number): void {
  const w = ctx.world;
  const seen = new Set<string>();
  for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0], [0, 0]] as const) {
    const o = w.objectAt(x + dx, y + dy);
    if (!o || seen.has(o.id)) continue;
    seen.add(o.id);
    const def = ctx.content.maps.objects.get(o.def);
    if (!def || o.wg && def.natural && def.hardness < 0) continue;
    if (!anchorOk(ctx, def, o.x, o.y)) removeObject(ctx, o, 'unsupported');
  }
}

export function canUseObject(ctx: SimContext, p: PlayerState, o: ObjectState, range = 5.5): boolean {
  return distanceToObject(ctx, o, p.location.x, p.location.y - 1.3) <= range;
}

export function noticeBlocked(ctx: SimContext, p: PlayerState, err: string): void {
  notify(ctx, p.id, `err.${err}`, {}, 'warn');
}
