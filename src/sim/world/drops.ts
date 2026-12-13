/**
 * Dropped item entities: spawned by mining, felling, deaths and loot; they fall with gravity,
 * merge with nearby identical stacks, are pulled toward players who can carry them and picked up
 * on contact. Items never vanish silently while being carried: pickup is a transaction, and only
 * the amount that fits is taken. Drops that another system holds this frame (items riding a
 * conveyor belt, listed in the 'drops.held' transient cache) skip physics, the magnet and despawn,
 * and are only picked up on direct contact.
 */
import { newId, type SimContext } from '../context';
import type { ItemStackDef } from '../content/types';
import type { DropState, ItemStack } from '../state';
import { DAY } from '../state';
import { capacityFor, getInventory, isUnique, makeStack, Transaction } from '../actor/inventory';
import { moveBody, type Body } from '../actor/physics';
import { WORLD_HEIGHT, wrapDx } from './constants';
import { gravityAt, worldGravity, ZERO_G } from './gravity';

const PICK_RANGE = 1.6;
const MAGNET_RANGE = 4.5;
const MERGE_RANGE = 1.2;
const DESPAWN = DAY * 2;
const MAX_DROPS = 600;
/** Pickup range for items held by a belt (no magnet). */
const HELD_PICK_RANGE = 0.9;

function heldSet(ctx: SimContext): ReadonlySet<string> | undefined {
  return ctx.transient.caches.get('drops.held') as Set<string> | undefined;
}

export function spawnDrop(ctx: SimContext, stack: ItemStack, x: number, y: number, opts: { vx?: number; vy?: number; by?: string } = {}): DropState | null {
  if (stack.count <= 0) return null;
  const rng = ctx.rng('drop');
  const id = newId(ctx, 'd');
  const d: DropState = {
    id, stack, x: ctx.world.wrap(x), y: Math.min(y, WORLD_HEIGHT - 1), vx: opts.vx ?? rng.range(-2.5, 2.5), vy: opts.vy ?? rng.range(-7, -3), t: ctx.now,
    ...(opts.by ? { by: opts.by } : {}),
  };
  ctx.state.drops[id] = d;
  // Bound entity count: merge the oldest drops away by despawning non-valuable ones first.
  const ids = Object.keys(ctx.state.drops);
  if (ids.length > MAX_DROPS) {
    const held = heldSet(ctx);
    const oldest = ids.map((k) => ctx.state.drops[k]!).filter((o) => o.stack.item !== 'death_pack' && !held?.has(o.id)).sort((a, b) => a.t - b.t)[0];
    if (oldest) delete ctx.state.drops[oldest.id];
  }
  return d;
}

/** Roll a drop table (chances) into concrete stacks (scaled by yield). */
export function rollStacks(ctx: SimContext, defs: ItemStackDef[], stream: string, yieldMult = 1): ItemStack[] {
  const rng = ctx.rng(stream);
  const out: ItemStack[] = [];
  for (const d of defs) {
    if (d.chance !== undefined && !rng.chance(Math.min(1, d.chance * (yieldMult > 1 ? Math.sqrt(yieldMult) : 1)))) continue;
    if (!ctx.content.maps.items.has(d.item)) continue;
    let n = d.count;
    if (yieldMult !== 1) n = Math.max(1, Math.floor(n * yieldMult + rng.next() * 0.999));
    const def = ctx.content.item(d.item);
    if (isUnique(def)) for (let i = 0; i < n; i++) out.push(makeStack(ctx, d.item, 1));
    else out.push(makeStack(ctx, d.item, n));
  }
  return out;
}

export function spawnStacks(ctx: SimContext, stacks: ItemStack[], x: number, y: number, by?: string): void {
  for (const s of stacks) spawnDrop(ctx, s, x, y, by ? { by } : {});
}

/** Frame-tier: drop physics, merging, magnet and pickup. */
export function updateDrops(ctx: SimContext, dt: number): void {
  const w = ctx.world;
  const drops = Object.values(ctx.state.drops);
  if (!drops.length) return;
  const players = Object.values(ctx.state.players).filter((p) => p.status.alive && p.online !== false);
  const held = heldSet(ctx);
  const weightless = worldGravity(ctx) < ZERO_G;
  for (const d of drops) {
    if (!ctx.state.drops[d.id]) continue;
    if (held?.has(d.id)) {
      // Riding a belt: the belt moves it; players take it only by touching it.
      for (const p of players) {
        const dist = Math.hypot(wrapDx(d.x, p.location.x, w.width), p.location.y - 1.2 - d.y);
        if (dist < HELD_PICK_RANGE && !(d.by === p.id && ctx.now - d.t < 1.5) && pickup(ctx, p.id, d)) break;
      }
      continue;
    }
    if (d.stack.item !== 'death_pack' && ctx.now - d.t > DESPAWN) {
      delete ctx.state.drops[d.id];
      continue;
    }
    // Magnet toward the nearest player that can take it.
    let pulled = false;
    for (const p of players) {
      if (d.by === p.id && ctx.now - d.t < 1.5) continue;
      const dx = wrapDx(d.x, p.location.x, w.width);
      const dy = p.location.y - 1.2 - d.y;
      const dist = Math.hypot(dx, dy);
      if (dist > MAGNET_RANGE) continue;
      const inv = getInventory(ctx, p.inventoryId);
      if (d.stack.item !== 'death_pack' && capacityFor(ctx, inv, d.stack.item) <= 0) continue;
      if (dist < PICK_RANGE) {
        pickup(ctx, p.id, d);
        pulled = true;
        break;
      }
      const sp = 14 / Math.max(0.5, dist);
      d.vx = (dx / dist) * Math.min(18, sp * 2.2);
      d.vy = (dy / dist) * Math.min(18, sp * 2.2);
      d.x = w.wrap(d.x + d.vx * dt);
      d.y += d.vy * dt;
      pulled = true;
      break;
    }
    if (pulled || !ctx.state.drops[d.id]) continue;
    // Settled drops are cheap: skip physics when resting on ground.
    if (d.vx === 0 && d.vy === 0 && w.solidAt(Math.floor(d.x), Math.floor(d.y + 0.05))) continue;
    // Weightless: loose items hang where they are and slow to a stop (a gravity room pulls them down).
    const floating = weightless && gravityAt(ctx, d.x, d.y - 0.3) < ZERO_G;
    if (floating && d.vx === 0 && d.vy === 0) continue;
    const body: Body = { x: d.x, y: d.y, vx: d.vx, vy: d.vy, w: 0.6, h: 0.6, grounded: false };
    const inLiquid = w.tiles.liq(Math.floor(d.x), Math.floor(d.y - 0.3)) > 60;
    if (floating) {
      const damp = 1 - Math.min(1, 1.5 * dt);
      body.vx *= damp;
      body.vy *= damp;
      if (Math.hypot(body.vx, body.vy) < 0.05) { body.vx = 0; body.vy = 0; }
    } else body.vy = Math.min(inLiquid ? 3 : 40, body.vy + (inLiquid ? 10 : 60) * dt);
    moveBody(w, body, dt);
    if (body.grounded) {
      body.vx *= 0.8;
      if (Math.abs(body.vx) < 0.05) body.vx = 0;
    }
    d.x = w.wrap(body.x);
    d.y = body.y;
    d.vx = body.vx;
    d.vy = body.grounded && !floating ? 0 : body.vy;
  }
  // Merge identical stackable drops lying close together (slow path, every ~0.5s).
  if (ctx.state.meta.tick % 30 === 0) mergeDrops(ctx);
}

function mergeDrops(ctx: SimContext): void {
  const held = heldSet(ctx);
  const list = Object.values(ctx.state.drops).filter((d) => !d.stack.inst && d.stack.item !== 'death_pack');
  list.sort((a, b) => a.x - b.x);
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (!ctx.state.drops[a.id]) continue;
    const max = ctx.content.maps.items.get(a.stack.item)?.stackSize ?? 1;
    for (let j = i + 1; j < list.length && list[j]!.x - a.x < MERGE_RANGE; j++) {
      const b = list[j]!;
      if (!ctx.state.drops[b.id] || b.stack.item !== a.stack.item || Math.abs(b.y - a.y) > MERGE_RANGE) continue;
      // Items on belts stay separate (they queue); never merge a belt item with one on the ground.
      if (held?.has(a.id) || held?.has(b.id)) continue;
      if (a.stack.count + b.stack.count > max) continue;
      a.stack.count += b.stack.count;
      if (a.stack.fresh !== undefined && b.stack.fresh !== undefined) a.stack.fresh = Math.min(a.stack.fresh, b.stack.fresh);
      a.t = Math.max(a.t, b.t);
      delete ctx.state.drops[b.id];
    }
  }
}

/** Pick up a drop into a player's inventory (partial if it does not all fit). */
export function pickup(ctx: SimContext, playerId: string, d: DropState): boolean {
  const p = ctx.state.players[playerId];
  if (!p) return false;
  if (d.stack.item === 'death_pack') return recoverDeathPack(ctx, p.id, d);
  const inv = getInventory(ctx, p.inventoryId);
  const cap = capacityFor(ctx, inv, d.stack.item);
  if (cap <= 0) return false;
  const n = Math.min(cap, d.stack.count);
  const part: ItemStack = { ...d.stack, count: n };
  const r = new Transaction(ctx).add(inv.id, part).commit();
  if (!r.ok) return false;
  d.stack.count -= n;
  if (d.stack.count <= 0) delete ctx.state.drops[d.id];
  ctx.events.emit('item.picked', { playerId: p.id, item: part.item, count: n });
  return true;
}

function recoverDeathPack(ctx: SimContext, playerId: string, d: DropState): boolean {
  const p = ctx.state.players[playerId]!;
  const packId = String(d.stack.inst?.meta?.inventoryId ?? '');
  const owner = String(d.stack.inst?.meta?.owner ?? '');
  if (owner && owner !== p.id && ctx.state.meta.settings.pvp !== true && ctx.now - d.t < DAY) return false; // owner-only for a day
  const pack = ctx.state.inventories[packId];
  if (!pack) {
    delete ctx.state.drops[d.id];
    return true;
  }
  let moved = 0;
  for (let i = 0; i < pack.slots.length; i++) {
    const s = pack.slots[i];
    if (!s) continue;
    const r = new Transaction(ctx).transferSlot(packId, i, s.count, p.inventoryId).commit();
    if (r.ok) moved++;
  }
  if (pack.slots.every((s) => !s)) {
    delete ctx.state.inventories[packId];
    delete ctx.state.drops[d.id];
  }
  return moved > 0;
}
