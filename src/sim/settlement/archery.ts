/**
 * Archers and watchtowers. A guard who carries a bow or crossbow from the stores, and arrows for
 * it, shoots instead of closing in: from where they stand, at a monster within SHOOT_R tiles that
 * they can see (nothing solid on the straight line between them — a closed palisade or gate
 * blocks a shot from the ground), aiming a little high for the arrow's drop. Each shot uses an
 * arrow (a miss may leave it on the ground for haulers) and wears the bow. Closer than SHOOT_MIN
 * they fight hand to hand as any guard does.
 *
 * A watchtower (an object with a ladder column and a platform on its top row) is where archers
 * gather when a raid comes from its side: they climb its ladder and shoot over the wall from its
 * platform, and never come down to chase. Guards without a bow hold the guard post or gate as
 * before. Guards fetch arrows from the stores while they have fewer than AMMO_LOW, up to AMMO_KEEP,
 * and keep them (they are not handed in).
 */
import { cache, type SimContext } from '../context';
import type { CreatureState, ObjectState } from '../state';
import { countItem, getInventory, Transaction } from '../actor/inventory';
import { PROJECTILE_GRAVITY, spawnProjectile } from '../combat/combat';
import { TILE_METERS, wrapDx } from '../world/constants';
import { heldTool, storesOf, wearTool } from './stores';
import type { NpcState } from './state';

/** Tiles an archer shoots from, and closer than which they strike by hand instead. */
export const SHOOT_R = 18;
export const SHOOT_MIN = 2.5;
/** Arrows a guard carries at most, and fetches more below. */
export const AMMO_KEEP = 30;
export const AMMO_LOW = 10;
/** Settlers draw and loose slower than a player with the same bow. */
export const DRAW_SLOWER = 1.6;
/** An archer's eyes (and the arrow's start) above their feet. */
const EYE = 2.1;

export function watchtowerFn(ctx: SimContext, def: string) {
  return ctx.content.fn(def, 'watchtower');
}

/** The bow a guard carries, and the arrows for it (null without either). */
export function archerKit(ctx: SimContext, n: NpcState): { slot: number; ammo: string; arrows: number; power: number } | null {
  const bow = heldTool(ctx, n, 'shoot');
  const ammo = bow?.def.weapon?.ammo;
  if (!bow || !ammo) return null;
  return { slot: bow.slot, ammo, arrows: countItem(getInventory(ctx, n.inventoryId), ammo), power: bow.power };
}

/** A guard who can shoot right now (a bow and at least one arrow). */
export function isArcher(ctx: SimContext, n: NpcState): boolean {
  return (archerKit(ctx, n)?.arrows ?? 0) > 0;
}

/** Nothing solid on the straight line between two points (checked every 0.4 tiles). */
export function clearShot(ctx: SimContext, x0: number, y0: number, x1: number, y1: number): boolean {
  const w = ctx.world;
  const dx = wrapDx(x0, x1, w.width), dy = y1 - y0;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 0.4));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (w.solidAt(Math.floor(w.wrap(x0 + dx * t)), Math.floor(y0 + dy * t))) return false;
  }
  return true;
}

function aimPoint(ctx: SimContext, c: CreatureState): { x: number; y: number } {
  const h = ctx.content.maps.species.get(c.species)?.body.h ?? 1;
  return { x: c.x, y: c.y - h / 2 };
}

/** The archer has a clear shot at the monster from where they stand (in range, not too close, nothing in the way). */
export function canShoot(ctx: SimContext, n: NpcState, c: CreatureState): boolean {
  if (!isArcher(ctx, n)) return false;
  const a = aimPoint(ctx, c);
  const dx = wrapDx(n.x, a.x, ctx.world.width), dy = a.y - (n.y - EYE);
  const d = Math.hypot(dx, dy);
  if (d > SHOOT_R || Math.abs(dx) < SHOOT_MIN && Math.abs(dy) < 3) return false;
  return clearShot(ctx, n.x, n.y - EYE, a.x, a.y);
}

/**
 * Loose an arrow at the monster if the bow is drawn (a cooldown per archer, not saved). True when
 * an arrow flew.
 */
export function shoot(ctx: SimContext, n: NpcState, c: CreatureState): boolean {
  const next = cache(ctx, 'npc.shootAt', () => new Map<string, number>());
  if ((next.get(n.id) ?? -1e9) > ctx.now) return false;
  const kit = archerKit(ctx, n);
  if (!kit || kit.arrows <= 0) return false;
  const inv = getInventory(ctx, n.inventoryId);
  const bow = ctx.content.maps.items.get(inv.slots[kit.slot]!.item)!;
  const wpn = bow.weapon!;
  if (!new Transaction(ctx).remove(n.inventoryId, kit.ammo, 1).commit().ok) return false;
  next.set(n.id, ctx.now + wpn.cooldown * DRAW_SLOWER);
  const a = aimPoint(ctx, c);
  const sx = n.x, sy = n.y - EYE;
  const speed = (wpn.projectileSpeed ?? 40) / TILE_METERS * 0.6;
  const dx = wrapDx(sx, a.x, ctx.world.width);
  // Aim above the target by the drop over the flight time (straight-line time is close enough).
  const t = Math.hypot(dx, a.y - sy) / speed;
  const ay = a.y - sy - 0.5 * PROJECTILE_GRAVITY * t * t;
  const len = Math.hypot(dx, ay) || 1;
  n.facing = dx >= 0 ? 1 : -1;
  const scale = 0.8 + 0.05 * n.skills.combat;
  spawnProjectile(ctx, {
    owner: n.id, x: ctx.world.wrap(sx + (dx / len) * 0.6), y: sy + (ay / len) * 0.6, vx: (dx / len) * speed, vy: (ay / len) * speed,
    damage: Object.fromEntries(Object.entries(wpn.damage).map(([k, v]) => [k, (v ?? 0) * scale])),
    item: kit.ammo, gravity: PROJECTILE_GRAVITY, life: 3, hostile: false, knockback: 4 + (wpn.knockback ?? 0) * 2,
  });
  wearTool(ctx, n, 'shoot');
  return true;
}

/** The watchtower whose platform is under feet at (x, y), if any. */
export function towerTopAt(ctx: SimContext, x: number, y: number): ObjectState | undefined {
  const row = Math.floor(y + 0.05);
  const o = ctx.world.objectAt(Math.floor(x), row);
  if (!o || !watchtowerFn(ctx, o.def)) return undefined;
  const h = ctx.content.maps.objects.get(o.def)!.size[1];
  return row === o.y - h + 1 ? o : undefined;
}

/** The watchtower whose platform a settler stands on (feet on its top row), if any. */
export function towerUnder(ctx: SimContext, n: NpcState): ObjectState | undefined {
  return towerTopAt(ctx, n.x, n.y);
}

/** Where on a tower's platform an archer stands: off the ladder column, spread by index. */
export function towerSpot(ctx: SimContext, o: ObjectState, i: number): { x: number; y: number } {
  const def = ctx.content.maps.objects.get(o.def)!;
  const cols: number[] = [];
  for (let c = 0; c < def.size[0]; c++) if (c !== def.ladder) cols.push(c);
  const c = cols[i % cols.length] ?? 0;
  return { x: ctx.world.wrap(o.x + c + 0.5), y: o.y - def.size[1] + 1 };
}

/** A chest in the guard's stores holding arrows for their bow, while they carry fewer than AMMO_LOW. */
export function ammoSource(ctx: SimContext, n: NpcState, skip?: (id: string) => boolean): { chest: ObjectState; item: string; want: number } | null {
  const kit = archerKit(ctx, n);
  if (!kit || kit.arrows >= AMMO_LOW) return null;
  const chest = storesOf(ctx, n).find((o) => !skip?.(o.id) && countItem(getInventory(ctx, o.inventoryId!), kit.ammo) > 0);
  return chest ? { chest, item: kit.ammo, want: AMMO_KEEP - kit.arrows } : null;
}

/** Take arrows from a chest, up to what the guard wants. */
export function takeAmmo(ctx: SimContext, n: NpcState, chestId: string, item: string, want: number): boolean {
  const chest = ctx.state.objects[chestId];
  if (!chest?.inventoryId) return false;
  const k = Math.min(want, countItem(getInventory(ctx, chest.inventoryId), item));
  return k > 0 && new Transaction(ctx).remove(chest.inventoryId, item, k).addItem(n.inventoryId, item, k).commit().ok;
}
