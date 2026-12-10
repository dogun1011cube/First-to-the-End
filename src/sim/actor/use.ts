/**
 * Primary action ("use") driven by continuous input: what happens depends on the held item.
 *   tool / empty hand  → mine the aimed tile, object or (hammer) back wall
 *   hoe                → till dirt or grass into farmland (otherwise mines like a tool)
 *   placeable item     → place its tile, wall or object at the aimed tile
 *   melee weapon       → swing (combat module resolves hits)
 *   ranged weapon      → fire a projectile (consumes ammo)
 *   consumable         → eat / drink / apply
 * Everything is validated server-side: reach, line of sight to the target tile, tool tier,
 * placement rules, cooldowns and inventory transactions.
 */
import { clamp } from '../../core/math';
import { notify, type MiningState, type SimContext } from '../context';
import type { ItemDef } from '../content/types';
import type { ItemStack, PlayerState } from '../state';
import { K_CROP, K_LEAVES, K_PLANT, K_TRUNK } from '../content/tiles';
import { META_PLACED, META_VAR_MASK, wrapDx } from '../world/constants';
import { breakTile, breakWall, placeTile, placeWall } from '../world/terrain';
import { bodiesOverlap, canPlaceObject, placementOrigin, placeObject, removeObject } from '../world/objects';
import { getInventory, Transaction } from './inventory';
import { stat } from './stats';
import { inputOf, motionOf, PLAYER_H } from './physics';
import { wear } from './equipment';
import { useConsumable } from './consume';
import { meleeSwing, fireRanged } from '../combat/combat';
import { grantXp } from './progression';

export const REACH = 5.5;
const HAND = { type: 'hand', tier: 0, power: 0.5, speed: 1 } as const;
const MINE_RATE = 2;

export function heldStack(ctx: SimContext, p: PlayerState): ItemStack | null {
  const inv = ctx.state.inventories[p.inventoryId];
  return inv?.slots[p.selected] ?? null;
}

export function heldDef(ctx: SimContext, p: PlayerState): ItemDef | null {
  const s = heldStack(ctx, p);
  return s ? ctx.content.maps.items.get(s.item) ?? null : null;
}

export function reachOf(p: PlayerState): number {
  return p.status.mode === 'creative' ? 40 : REACH;
}

/** Eye/hand position used for reach checks. */
export function handPos(p: PlayerState): { x: number; y: number } {
  return { x: p.location.x, y: p.location.y - PLAYER_H * 0.6 };
}

export function inReach(ctx: SimContext, p: PlayerState, tx: number, ty: number, extra = 0): boolean {
  const h = handPos(p);
  const dx = wrapDx(h.x, tx + 0.5, ctx.world.width), dy = ty + 0.5 - h.y;
  return dx * dx + dy * dy <= (reachOf(p) + extra) * (reachOf(p) + extra);
}

/** Mining power for a tile given the held tool. Returns null when the tile cannot be mined. */
export function miningRate(ctx: SimContext, p: PlayerState, tileIdx: number, def: ItemDef | null): { rate: number } | { error: string } {
  const reg = ctx.world.reg;
  const t = reg.tiles[tileIdx];
  if (!t || t.hardness < 0) return { error: 'unbreakable' };
  const tool = def?.tool ?? HAND;
  const kind = reg.kind[tileIdx]!;
  const want = t.tool;
  let match = false;
  if (!want) match = true;
  else if (tool.type === want) match = true;
  else if (tool.type === 'drill') match = true;
  else if (tool.type === 'pickaxe' && want === 'shovel') match = true;
  else if (tool.type === 'axe' && (kind === K_TRUNK || kind === K_LEAVES || kind === K_PLANT)) match = true;
  else if (tool.type === 'sickle' && (kind === K_PLANT || kind === K_CROP || kind === K_LEAVES)) match = true;
  else if (tool.type === 'hoe' && (kind === K_PLANT || kind === K_CROP)) match = true;
  const tier = match ? tool.tier : 0;
  if (t.minTier > tier) return { error: `need_tier:${t.minTier}` };
  let power = match ? tool.power * tool.speed : HAND.power;
  if (!def?.tool && (want === 'pickaxe')) power *= 0.6; // bare hands on rock-like blocks (tier 0 only)
  const rate = (MINE_RATE * power * stat(ctx, p, 'gather_speed', want ? [want] : undefined)) / Math.max(0.04, t.hardness);
  return { rate: p.status.mode === 'creative' ? Math.max(rate, 20) : rate };
}

/** Frame-tier: process held "use" input for every player. */
export function updateUse(ctx: SimContext, dt: number): void {
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false) continue;
    const m = motionOf(ctx, p);
    m.useCd = Math.max(0, m.useCd - dt);
    m.swing = Math.max(0, m.swing - dt);
    const inp = inputOf(ctx, p.id);
    if (!inp.use) {
      delete ctx.transient.mining[p.id];
      continue;
    }
    const def = heldDef(ctx, p);
    const tx = Math.floor(inp.aimX), ty = Math.floor(inp.aimY);
    const aimDx = wrapDx(p.location.x, inp.aimX, ctx.world.width);
    if (Math.abs(aimDx) > 0.3) p.location.facing = aimDx > 0 ? 1 : -1;
    if (def?.weapon && (def.weapon.kind === 'ranged' || def.weapon.kind === 'energy')) {
      if (m.useCd <= 0) fireRanged(ctx, p, def, inp.aimX, inp.aimY);
      continue;
    }
    if (def?.place && !def.tool) {
      if (m.useCd <= 0) tryPlace(ctx, p, def, tx, ty, inp.aimX, inp.aimY);
      continue;
    }
    if (def?.consumable && !def.tool && !def.weapon) {
      if (m.useCd <= 0) {
        const err = useConsumable(ctx, p, p.selected);
        m.useCd = 0.6;
        if (err) notify(ctx, p.id, `err.${err}`, {}, 'warn');
      }
      continue;
    }
    // Melee weapons (without a tool role) swing; tools mine but also swing at creatures in reach.
    if (def?.weapon && !def.tool) {
      if (m.useCd <= 0) meleeSwing(ctx, p, def, inp.aimX, inp.aimY);
      continue;
    }
    if (def?.tool?.type === 'hoe' && !tillError(ctx, tx, ty)) {
      if (m.useCd <= 0) tillStep(ctx, p, def, tx, ty);
      continue;
    }
    mineStep(ctx, p, def, tx, ty, dt);
  }
}

/** Soil a hoe turns into farmland. */
const TILLABLE = new Set(['dirt', 'grass', 'jungle_grass', 'mud']);

/** Why the tile at (x, y) cannot be tilled, or null when it can (soil with open space above). */
export function tillError(ctx: SimContext, x: number, y: number): string | null {
  const w = ctx.world;
  if (!TILLABLE.has(w.reg.tileId(w.tiles.fg(x, y)))) return 'not_tillable';
  if (w.reg.tileIndex.get('farmland') === undefined) return 'not_tillable';
  const above = w.tiles.fg(x, y - 1);
  if (above !== 0 && w.reg.kind[above] !== K_PLANT) return 'blocked';
  if (w.objectAt(x, y - 1) || w.objectAt(x, y)) return 'blocked';
  return null;
}

/** Till one tile: wild plants on top are cleared (dropping their yield), the soil becomes farmland. */
function tillStep(ctx: SimContext, p: PlayerState, def: ItemDef, tx: number, ty: number): void {
  const w = ctx.world;
  const m = motionOf(ctx, p);
  if (!inReach(ctx, p, tx, ty)) return;
  const tool = def.tool!;
  m.useCd = 0.45 / Math.max(0.3, tool.speed);
  m.swing = Math.max(m.swing, 0.25);
  m.swingDir = p.location.facing;
  if (w.tiles.fg(tx, ty - 1) !== 0) breakTile(ctx, tx, ty - 1, { by: p.id });
  w.tiles.setFg(tx, ty, w.reg.tileIndex.get('farmland')!, META_PLACED);
  ctx.events.emit('tile.tilled', { x: tx & w.wmask, y: ty, by: p.id });
  grantXp(ctx, p, 'gathering', 0.3, 'till');
  if (p.status.mode !== 'creative') {
    p.vitals.stamina = Math.max(0, p.vitals.stamina - 1.5);
    wearHeld(ctx, p, 0.5 * stat(ctx, p, 'tool_wear'));
  }
}

function mineStep(ctx: SimContext, p: PlayerState, def: ItemDef | null, tx: number, ty: number, dt: number): void {
  const w = ctx.world;
  const m = motionOf(ctx, p);
  if (!inReach(ctx, p, tx, ty)) {
    delete ctx.transient.mining[p.id];
    // Swinging a tool at air still attacks creatures in front.
    if (def?.weapon && m.useCd <= 0) meleeSwing(ctx, p, def, tx + 0.5, ty + 0.5);
    return;
  }
  const fg = w.tiles.fg(tx, ty);
  const obj = fg === 0 ? w.objectAt(tx, ty) : undefined;
  let layer: MiningState['layer'] | null = null;
  let rate = 0;
  if (fg !== 0) {
    const r = miningRate(ctx, p, fg, def);
    if ('error' in r) {
      if (ctx.transient.timers[`tierMsg:${p.id}`] === undefined || ctx.now - ctx.transient.timers[`tierMsg:${p.id}`]! > 2) {
        ctx.transient.timers[`tierMsg:${p.id}`] = ctx.now;
        notify(ctx, p.id, `err.${r.error.split(':')[0]}`, { tier: r.error.split(':')[1] ?? '' }, 'warn');
      }
      return;
    }
    layer = 'fg';
    rate = r.rate;
  } else if (obj) {
    const odef = ctx.content.maps.objects.get(obj.def);
    if (!odef || odef.hardness < 0) return;
    if (obj.owner !== 'world' && obj.owner !== p.id && !p.social.factions.includes(obj.owner) && ctx.state.meta.settings.pvp === false) return;
    layer = 'obj';
    const power = def?.tool ? def.tool.power * def.tool.speed : HAND.power;
    rate = (MINE_RATE * power) / Math.max(0.1, odef.hardness);
  } else if (w.tiles.bg(tx, ty) !== 0 && (def?.tool?.type === 'hammer' || def?.tool?.type === 'drill')) {
    const b = w.tiles.bg(tx, ty);
    const wdef = w.reg.walls[b]!;
    if (wdef.hardness < 0 || wdef.minTier > (def?.tool?.tier ?? 0)) return;
    layer = 'bg';
    rate = (MINE_RATE * def!.tool!.power * def!.tool!.speed) / Math.max(0.1, wdef.hardness);
  } else {
    delete ctx.transient.mining[p.id];
    if (def?.weapon && m.useCd <= 0) meleeSwing(ctx, p, def, tx + 0.5, ty + 0.5);
    return;
  }
  let st = ctx.transient.mining[p.id];
  if (!st || st.x !== (tx & w.wmask) || st.y !== ty || st.layer !== layer) {
    st = { x: tx & w.wmask, y: ty, layer, progress: 0, time: 1 / Math.max(rate, 1e-6) };
    ctx.transient.mining[p.id] = st;
  }
  st.time = 1 / Math.max(rate, 1e-6);
  st.progress += rate * dt;
  m.swing = Math.max(m.swing, 0.25);
  m.swingDir = p.location.facing;
  if (p.status.mode !== 'creative') p.vitals.stamina = Math.max(0, p.vitals.stamina - 0.6 * dt);
  if (st.progress < 1) return;
  delete ctx.transient.mining[p.id];
  const yieldMult = stat(ctx, p, 'gather_yield');
  let ok = false;
  if (layer === 'fg') {
    const tdef = w.reg.tiles[fg]!;
    const ripe = tdef.grow && (w.tiles.meta(tx, ty) & META_VAR_MASK) >= tdef.grow.stages - 1;
    ok = breakTile(ctx, tx, ty, { by: p.id, yieldMult: tdef.natural || ripe ? yieldMult : 1 });
    if (ok) {
      const cat = w.reg.kind[fg] === K_TRUNK ? 'gathering' : tdef.tool === 'pickaxe' ? 'mining' : 'gathering';
      grantXp(ctx, p, cat, clamp(tdef.hardness * 1.5, 0.2, 12), `break:${tdef.id}`);
      ctx.events.emit('resource.gathered', { playerId: p.id, tile: tdef.id, x: tx & w.wmask, y: ty });
    }
  } else if (layer === 'bg') {
    ok = breakWall(ctx, tx, ty, { by: p.id });
  } else if (layer === 'obj' && obj) {
    removeObject(ctx, obj, 'mined', { by: p.id });
    ok = true;
  }
  if (ok && def?.tool && p.status.mode !== 'creative') wearHeld(ctx, p, 1 * stat(ctx, p, 'tool_wear'));
}

/** Reduce durability of the held item; breaks it at 0. */
export function wearHeld(ctx: SimContext, p: PlayerState, amount: number): void {
  const inv = getInventory(ctx, p.inventoryId);
  const s = inv.slots[p.selected];
  if (!s?.inst || s.inst.durability === undefined) return;
  s.inst.durability = Math.max(0, s.inst.durability - amount);
  if (s.inst.durability <= 0) {
    inv.slots[p.selected] = null;
    ctx.events.emit('item.broken', { playerId: p.id, item: s.item });
    ctx.events.emit('inventory.changed', { inventoryId: inv.id });
    notify(ctx, p.id, 'msg.itemBroke', { item: s.item }, 'warn');
  }
  void wear;
}

function tryPlace(ctx: SimContext, p: PlayerState, def: ItemDef, tx: number, ty: number, ax: number, ay: number): void {
  const w = ctx.world;
  const m = motionOf(ctx, p);
  const place = def.place!;
  const useTime = (def.useTime ?? 0.18) / Math.max(0.3, stat(ctx, p, 'build_speed') / 0.8);
  if (!inReach(ctx, p, tx, ty)) return;
  let err: string | null = null;
  if (place.object) {
    const odef = ctx.content.maps.objects.get(place.object);
    if (!odef) return;
    const o = placementOrigin(odef, ax, ay);
    err = canPlaceObject(ctx, odef, o.x, o.y);
    if (!err && odef.solid === 'full' && bodiesOverlap(ctx, o.x, o.y - odef.size[1] + 1, o.x + odef.size[0], o.y + 1)) err = 'blocked_body';
    if (!err) err = consumeHeld(ctx, p, def.id);
    if (!err) {
      placeObject(ctx, odef, o.x, o.y, p.social.factions[0] ?? p.id);
      grantXp(ctx, p, 'construction', 2, `place:${odef.id}`);
    }
  } else if (place.tile) {
    const idx = w.reg.tileIndex.get(place.tile);
    if (idx === undefined) return;
    if (w.reg.solid[idx] && bodiesOverlap(ctx, tx, ty, tx + 1, ty + 1)) err = 'blocked_body';
    if (!err) {
      err = placeTile(ctx, idx, tx, ty);
      if (!err) {
        const c = consumeHeld(ctx, p, def.id);
        if (c) {
          // Inventory changed between validation and commit: undo the placement.
          w.tiles.setFg(tx, ty, 0, 0);
          err = c;
        } else grantXp(ctx, p, 'construction', 0.4, `place:${place.tile}`);
      }
    }
  } else if (place.wall) {
    const idx = w.reg.wallIndex.get(place.wall);
    if (idx === undefined) return;
    err = placeWall(ctx, idx, tx, ty);
    if (!err) {
      const c = consumeHeld(ctx, p, def.id);
      if (c) {
        w.tiles.setBg(tx, ty, 0);
        err = c;
      }
    }
  }
  m.useCd = useTime;
  if (!err) {
    m.swing = 0.2;
    ctx.events.emit('block.placed', { playerId: p.id, item: def.id, x: tx & w.wmask, y: ty });
  } else if (err !== 'occupied' && err !== 'blocked') {
    const key = `placeMsg:${p.id}:${err}`;
    if (ctx.transient.timers[key] === undefined || ctx.now - ctx.transient.timers[key]! > 1.5) {
      ctx.transient.timers[key] = ctx.now;
      notify(ctx, p.id, `err.${err.split(':')[0]}`, {}, 'warn');
    }
  }
}

/** Remove one of the held item (creative mode is free). */
function consumeHeld(ctx: SimContext, p: PlayerState, itemId: string): string | null {
  if (p.status.mode === 'creative') return null;
  const inv = getInventory(ctx, p.inventoryId);
  const s = inv.slots[p.selected];
  if (!s || s.item !== itemId) return 'missing_items';
  const r = new Transaction(ctx).removeSlot(inv.id, p.selected, 1).commit();
  return r.ok ? null : r.error ?? 'failed';
}
