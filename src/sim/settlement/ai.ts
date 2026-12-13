/**
 * SYSTEM: what settlers do, and how they move.
 *
 * Decisions (twice a second, staggered) pick one task by priority:
 *   leave → threat (guards and the brave fight, others flee) → sleep at night (own bed, or rough)
 *   → eat when hungry (carried food, then a player chest near home) → chat when lonely
 *   → job (farmer: harvest ripe crops near home, replant, deliver; hauler: carry loose items to a
 *     chest; guard: patrol and fight) → wander near home.
 *
 * Movement is the platformer body players use: walk, step up one tile, jump three, climb ladders,
 * drop through platforms, open closed doors on the way and shut them behind. A bounded A* route
 * (./path) is planned when the task's target moves and re-planned when stuck; with no route in
 * range they steer straight at the target. A settler who stays stuck gives the task up (and, if
 * nobody is watching, is moved to where they were going). Settlers in unloaded chunks do not move;
 * they eat from chests near home and sleep at night in the abstract, and do no field work until a
 * player is near.
 */
import { cache, notify, type SimContext } from '../context';
import type { DropState, ObjectState } from '../state';
import { DAY } from '../state';
import { capacityFor, countItem, getInventory, Transaction } from '../actor/inventory';
import { GRAVITY, moveBody, type Body } from '../actor/physics';
import { gravityOn, worldGravity, ZERO_G } from '../world/gravity';

/** Least gravity settlers and creatures feel in a weightless world. */
export const NPC_MIN_G = 0.3;
import { damageCreature } from '../combat/combat';
import { K_CROP } from '../content/tiles';
import { CHUNK_SHIFT, META_VAR_MASK, WORLD_HEIGHT, wrapDx } from '../world/constants';
import { dayFraction } from '../world/weather';
import { findStandSpot, nearestStandSpot } from '../world/spawn';
import { rollStacks, spawnDrop } from '../world/drops';
import { breakTile, placeTile, tileDropDefs } from '../world/terrain';
import { shutBetween } from '../world/doors';
import { anchorOf, does, settlement, workOrder, type NpcState, type NpcTask, type PlanState } from './state';
import { ammoSource, AMMO_KEEP, archerKit, canShoot, isArcher, shoot, takeAmmo, towerSpot, towerTopAt, towerUnder } from './archery';
import { buildPlan, droneOnPlan, inBuildReach, materialsNeeded, planDone, planError, planObject, plans, plansNear, planWork, standsInPlan } from './construction';
import { chests, distTo, heldTool, isStorehouse, keptToolSlots, mendTool, repairNeed, repairSource, repairStation, REPAIR_TIME, servesNpc, storedTool, storesOf, takeTool, toolUsesOf, wearTool, type ToolUse } from './stores';
export { anchorOf } from './state';
export { CHEST_R } from './stores';
import { findRoute, SPAN, type Waypoint } from './path';
import { brawlFoe, brawlStep, chatPartner, finishChat, startBrawl } from './social';
import { attend, festivalOn, raidAlarm, type RaidAlarm } from './director';
import { walkMult } from './body';
import {
  settlers, eatFromSlot, feed, foodValue, isBrave, killNpc, NPC_H, NPC_W, practise, remember, removeNpc, workSpeed,
} from './npcs';

export const WALK = 4.2;
export const HURRY = 6;
/** Work radius around home (crops, loose items) and how far they look for a chest. */
export const WORK_R = 32;
/** Hostile creatures this close make settlers react. */
export const THREAT_R = 10;
export const GUARD_R = 16;
/** Extra reach for a blow through a shut gate or over a palisade (the barrier's thickness and a spear's length). */
export const THROUGH_REACH = 1.6;
const DECIDE_EVERY = 30; // ticks (0.5 s)
const DELIVER_AT = 8;
const SEEDS_KEPT = 10;
/** A builder fetches (and keeps) at most this many of one material at a time. */
const MATERIAL_CARRY = 20;
const STUCK_TELEPORT = 6;
const STUCK_GIVE_UP = 12;
const WATCH_R = 28;

interface NpcMotion {
  grounded: boolean;
  stuck: number;
  jumpCd: number;
  hitCd: number;
  /** Door this settler opened and should close behind them. */
  door?: string;
  /** Targets that failed recently (unreachable): id → time. */
  failed: Record<string, number>;
  /** When the stores were last searched for a better tool. */
  toolAt?: number;
  /** Last look for a worn tool to mend. */
  repairAt?: number;
  /** Planned route to the task's position (`none`: no route found, steer straight). */
  route?: { pts: Waypoint[]; i: number; tx: number; ty: number; at: number; none: boolean; sx: number };
}

/** Route searches allowed per frame across everyone (the rest steer straight until next frame). */
const ROUTES_PER_TICK = 2;
const REPLAN_EVERY = 10;

function motions(ctx: SimContext): Map<string, NpcMotion> {
  return cache(ctx, 'npc.motion', () => new Map<string, NpcMotion>());
}

export function motionOfNpc(ctx: SimContext, id: string): NpcMotion {
  const all = motions(ctx);
  let m = all.get(id);
  if (!m) {
    m = { grounded: false, stuck: 0, jumpCd: 0, hitCd: 0, failed: {} };
    all.set(id, m);
  }
  return m;
}

export function isNight(time: number): boolean {
  const f = dayFraction(time);
  return f >= 0.85 || f < 0.25;
}

/** Is the ground around this person loaded? (Unloaded areas are not simulated tile by tile.) */
export function npcLoaded(ctx: SimContext, x: number, y: number): boolean {
  const t = ctx.world.tiles;
  const xi = Math.floor(x), yi = Math.floor(y);
  for (const dx of [-3, 3]) for (const dy of [-4, 2]) {
    const cy = (yi + dy) >> CHUNK_SHIFT;
    if (cy < 0 || cy >= WORLD_HEIGHT >> CHUNK_SHIFT) continue;
    if (!t.hasChunk((xi + dx) >> CHUNK_SHIFT, cy)) return false;
  }
  return true;
}


function bedSpot(ctx: SimContext, n: NpcState): { x: number; y: number } | null {
  if (!n.home) return null;
  const bed = ctx.state.objects[n.home];
  // Villagers sleep in their village's own beds (the world's houses, not checked as players' are).
  if (n.role === 'villager') return bed ? { x: bed.x + 1.5, y: bed.y + 1 } : null;
  const h = settlement(ctx).houses[n.home];
  if (!h?.ok || !bed) return null;
  return { x: bed.x + 1.5, y: bed.y + 1 };
}

function setTask(ctx: SimContext, n: NpcState, t: Omit<NpcTask, 'since'>): void {
  n.task = { ...t, since: ctx.now };
}

function playerNear(ctx: SimContext, x: number, y: number, r: number): boolean {
  for (const p of Object.values(ctx.state.players)) {
    if (p.online === false || !p.status.alive) continue;
    if (Math.hypot(wrapDx(x, p.location.x, ctx.world.width), p.location.y - y) < r) return true;
  }
  return false;
}

// ───────────── lookups ─────────────

function hostileNear(ctx: SimContext, x: number, y: number, r: number): { id: string; d: number; dx: number } | null {
  let best: { id: string; d: number; dx: number } | null = null;
  for (const c of Object.values(ctx.state.creatures)) {
    const sp = ctx.content.maps.species.get(c.species);
    if (!sp?.hostile) continue;
    const dx = wrapDx(x, c.x, ctx.world.width);
    const d = Math.hypot(dx, c.y - y);
    if (d <= r && (!best || d < best.d)) best = { id: c.id, d, dx };
  }
  return best;
}


/** Best food in the stores a settler uses (a storehouse first, then chests near home): [chest, slot, food value]. */
function chestFood(ctx: SimContext, n: NpcState): { chest: ObjectState; slot: number; food: number } | null {
  const a = anchorOf(ctx, n);
  let best: { chest: ObjectState; slot: number; food: number; d: number } | null = null;
  for (const o of chests(ctx)) {
    if (!servesNpc(ctx, n, o)) continue;
    // The storehouse is where the village keeps its food: it counts as 30 tiles nearer.
    const d = distTo(ctx, a.x, a.y, o.x + 1, o.y) - (isStorehouse(ctx, o) ? 30 : 0);
    const inv = ctx.state.inventories[o.inventoryId!];
    if (!inv) continue;
    for (let i = 0; i < inv.slots.length; i++) {
      const st = inv.slots[i];
      if (!st) continue;
      const food = foodValue(ctx.content.maps.items.get(st.item));
      if (food <= 0) continue;
      // Prefer cooked food, then the nearest chest.
      const score = (st.item.startsWith('raw_') ? 0 : food) - d * 0.1;
      if (!best || score > (best.food - best.d * 0.1)) best = { chest: o, slot: i, food: st.item.startsWith('raw_') ? 0 : food, d };
    }
  }
  return best ? { chest: best.chest, slot: best.slot, food: best.food } : null;
}

function ownFoodSlot(ctx: SimContext, n: NpcState): number {
  const inv = getInventory(ctx, n.inventoryId);
  let best = -1, bestV = 0;
  for (let i = 0; i < inv.slots.length; i++) {
    const st = inv.slots[i];
    if (!st) continue;
    const v = foodValue(ctx.content.maps.items.get(st.item));
    if (v > bestV) { best = i; bestV = v; }
  }
  return best;
}

function claimed(ctx: SimContext, n: NpcState, target: string): boolean {
  for (const o of Object.values(settlement(ctx).npcs)) if (o.id !== n.id && o.task.target === target) return true;
  return false;
}

function ripeCrop(ctx: SimContext, n: NpcState, m: NpcMotion): { x: number; y: number; key: string } | null {
  const w = ctx.world;
  const a = anchorOf(ctx, n);
  let best: { x: number; y: number; key: string; d: number } | null = null;
  for (const key of Object.keys(ctx.state.world.plants)) {
    const comma = key.indexOf(',');
    const x = Number(key.slice(0, comma)), y = Number(key.slice(comma + 1));
    if (Math.abs(wrapDx(a.x, x + 0.5, w.width)) > WORK_R || Math.abs(y - a.y) > WORK_R) continue;
    if (!w.tiles.hasChunk(x >> CHUNK_SHIFT, y >> CHUNK_SHIFT)) continue;
    const t = w.tiles.fg(x, y);
    const def = w.reg.tiles[t];
    if (!def?.grow || w.reg.kind[t] !== K_CROP) continue;
    if ((w.tiles.meta(x, y) & META_VAR_MASK) < def.grow.stages - 1) continue;
    const id = `crop:${key}`;
    if ((m.failed[id] ?? -1e9) > ctx.now - 60 || claimed(ctx, n, id)) continue;
    const d = distTo(ctx, n.x, n.y, x + 0.5, y + 1);
    if (!best || d < best.d) best = { x, y, key: id, d };
  }
  return best;
}

function looseDrop(ctx: SimContext, n: NpcState, m: NpcMotion): DropState | null {
  const a = anchorOf(ctx, n);
  const held = ctx.transient.caches.get('drops.held') as Set<string> | undefined;
  const inv = getInventory(ctx, n.inventoryId);
  let best: DropState | null = null, bestD = Infinity;
  for (const d of Object.values(ctx.state.drops)) {
    if (d.stack.item === 'death_pack' || held?.has(d.id) || ctx.now - d.t < 20) continue;
    if (Math.abs(wrapDx(a.x, d.x, ctx.world.width)) > WORK_R || Math.abs(d.y - a.y) > WORK_R) continue;
    if ((m.failed[d.id] ?? -1e9) > ctx.now - 60 || claimed(ctx, n, d.id)) continue;
    if (capacityFor(ctx, inv, d.stack.item) <= 0) continue;
    const dist = distTo(ctx, n.x, n.y, d.x, d.y);
    if (dist < bestD) { best = d; bestD = dist; }
  }
  return best;
}

/** What a settler keeps rather than hands in, item → count: a farmer's seeds, a builder's materials for plans near home. */
function keepAllowance(ctx: SimContext, n: NpcState): Map<string, number> {
  const keep = new Map<string, number>();
  if (does(n, 'farm')) {
    const inv = getInventory(ctx, n.inventoryId);
    for (const st of inv.slots) {
      const tile = st ? ctx.content.maps.items.get(st.item)?.place?.tile : undefined;
      if (tile && ctx.world.reg.tiles[ctx.world.reg.tileIndex.get(tile) ?? 0]?.grow) keep.set(st!.item, SEEDS_KEPT);
    }
  }
  if (does(n, 'build')) {
    const a = anchorOf(ctx, n);
    for (const [item, k] of materialsNeeded(ctx, a.x, a.y, WORK_R)) keep.set(item, (keep.get(item) ?? 0) + Math.min(k, MATERIAL_CARRY));
  }
  // A guard's arrows for the bow they carry.
  if (does(n, 'guard')) {
    const kit = archerKit(ctx, n);
    if (kit) keep.set(kit.ammo, (keep.get(kit.ammo) ?? 0) + AMMO_KEEP);
  }
  // The material for mending a worn tool.
  const job = repairNeed(ctx, n);
  if (job) keep.set(job.cost.item, (keep.get(job.cost.item) ?? 0) + job.cost.count);
  return keep;
}

/** For each slot, how many of it to hand in (tools for the settler's work and kept items stay). */
function handInCounts(ctx: SimContext, n: NpcState): number[] {
  const inv = getInventory(ctx, n.inventoryId);
  const keep = keepAllowance(ctx, n);
  const tools = keptToolSlots(ctx, n);
  return inv.slots.map((st, i) => {
    if (!st || tools.has(i)) return 0;
    const k = Math.min(st.count, keep.get(st.item) ?? 0);
    if (k) keep.set(st.item, (keep.get(st.item) ?? 0) - k);
    return st.count - k;
  });
}

/** Items this settler should hand in. */
function deliverable(ctx: SimContext, n: NpcState): number {
  return handInCounts(ctx, n).reduce((a, b) => a + b, 0);
}

function stacksUsed(ctx: SimContext, n: NpcState): number {
  return getInventory(ctx, n.inventoryId).slots.filter((s) => s).length;
}

/** Where to hand things in: a storehouse in reach (counted 30 tiles nearer), else the nearest chest near home. */
function nearestChest(ctx: SimContext, n: NpcState, m: NpcMotion): ObjectState | null {
  let best: ObjectState | null = null, bestD = Infinity;
  for (const o of chests(ctx)) {
    if ((m.failed[o.id] ?? -1e9) > ctx.now - 60) continue;
    if (!servesNpc(ctx, n, o) || !ctx.state.inventories[o.inventoryId!]) continue;
    // A full chest may still top up stacks; a delivery that moves nothing marks it failed for a minute.
    const d = distTo(ctx, n.x, n.y, o.x + 1, o.y) - (isStorehouse(ctx, o) ? 30 : 0);
    if (d < bestD) { best = o; bestD = d; }
  }
  return best;
}

function onceADay(ctx: SimContext, n: NpcState, key: string): boolean {
  const c = cache(ctx, 'npc.nag', () => new Map<string, number>());
  const k = `${n.id}:${key}`;
  if ((c.get(k) ?? -1e9) > ctx.now - DAY) return false;
  c.set(k, ctx.now);
  return true;
}

// ───────────── decisions ─────────────

export function decide(ctx: SimContext, n: NpcState, m: NpcMotion, loaded: boolean): void {
  const t = n.task;
  if (n.leaving) return;
  if (!loaded) return abstractLife(ctx, n);
  if (n.role === 'merchant') return decideMerchant(ctx, n);
  if (n.role === 'visitor') return decideVisitor(ctx, n, m);
  if (n.role === 'villager') return decideVillager(ctx, n, m);
  const night = isNight(ctx.now);
  // ── threat ──
  const guard = does(n, 'guard');
  const threat = hostileNear(ctx, n.x, n.y - 1.3, t.kind === 'sleep' ? 6 : guard ? GUARD_R : THREAT_R);
  if (threat) {
    // Caught (bitten just now, the monster at arm's length): running is hopeless, fight back.
    const cornered = !n.child && threat.d < 2.4 && ctx.now - (n.hurtAt ?? -1e9) < 4;
    if (guard || isBrave(ctx, n) || cornered) {
      if (t.kind !== 'guard' || t.target !== threat.id) setTask(ctx, n, { kind: 'guard', x: n.x, y: n.y, target: threat.id });
    } else {
      if (t.kind !== 'flee') remember(ctx, n, 'saw_monster', undefined, traitsFear(ctx, n));
      const bed = bedSpot(ctx, n);
      // Run home if home lies away from the monster, else just away.
      const away = bed && Math.sign(wrapDx(n.x, bed.x, ctx.world.width)) !== Math.sign(threat.dx) ? bed.x : n.x - Math.sign(threat.dx || 1) * 14;
      setTask(ctx, n, { kind: 'flee', x: ctx.world.wrap(away), y: n.y, target: threat.id, until: ctx.now + 4 });
    }
    return;
  }
  if (t.kind === 'flee' && (t.until ?? 0) > ctx.now) return;
  // ── raid alarm: guards gather on the side the raiders come from, everyone else goes indoors ──
  const alarm = n.role === 'settler' ? raidAlarm(ctx) : null;
  if (alarm) {
    if (does(n, 'guard')) {
      if (t.kind === 'sleep') wake(ctx, n);
      rally(ctx, n, m, alarm);
      return;
    }
    const bed = bedSpot(ctx, n);
    if (bed && t.kind !== 'sleep' && !routeFailed(ctx, n, m, bed.x, bed.y)) {
      const home = Math.abs(wrapDx(n.x, bed.x, ctx.world.width)) < 0.9 && Math.abs(bed.y - n.y) < 1.5;
      if (home) {
        if (night) setTask(ctx, n, { kind: 'sleep', x: bed.x, y: bed.y, target: n.home });
        else if (t.kind !== 'shelter') setTask(ctx, n, { kind: 'shelter', x: bed.x, y: bed.y, target: n.home });
      } else if (t.kind !== 'go_home') setTask(ctx, n, { kind: 'go_home', x: bed.x, y: bed.y, target: n.home });
      return;
    }
  } else if (t.kind === 'shelter') setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 2 });
  // ── sleep ──
  if (t.kind === 'sleep') {
    if (!night && n.needs.rest > 60) wake(ctx, n);
    else return;
  }
  const tired = night || n.needs.rest < 12;
  if (tired) {
    const bed = bedSpot(ctx, n);
    if (bed) {
      if (Math.abs(wrapDx(n.x, bed.x, ctx.world.width)) < 0.9 && Math.abs(bed.y - n.y) < 1.5) setTask(ctx, n, { kind: 'sleep', x: bed.x, y: bed.y, target: n.home });
      else if (routeFailed(ctx, n, m, bed.x, bed.y)) {
        // No way in (a door only reachable over a wall, say): sleep rough and say so.
        setTask(ctx, n, { kind: 'sleep', x: n.x, y: n.y });
        if (n.role === 'settler' && onceADay(ctx, n, 'nopath')) notify(ctx, undefined, 'msg.settlerNoPath', { nameKo: n.name.ko, nameEn: n.name.en }, 'warn');
      } else if (t.kind !== 'go_home') setTask(ctx, n, { kind: 'go_home', x: bed.x, y: bed.y, target: n.home });
      return;
    }
    setTask(ctx, n, { kind: 'sleep', x: n.x, y: n.y });
    return;
  }
  // ── festival: everyone who can, comes ──
  if (joinFestival(ctx, n)) return;
  // Keep working on a started job (or fight).
  if ((t.kind === 'eat' || t.kind === 'harvest' || t.kind === 'pick' || t.kind === 'deliver' || t.kind === 'fetch' || t.kind === 'build' || t.kind === 'repair' || t.kind === 'chat' || t.kind === 'go_home' || t.kind === 'brawl') && stillValid(ctx, n, m)) return;
  // ── grudges: two rivals in a foul mood can come to blows ──
  const foe = brawlFoe(ctx, n);
  if (foe && ctx.rng(`brawl:${n.id}`).chance(0.03)) {
    startBrawl(ctx, n, foe);
    return;
  }
  // ── eat ──
  if (n.needs.hunger < 40) {
    const slot = ownFoodSlot(ctx, n);
    if (slot >= 0) {
      setTask(ctx, n, { kind: 'eat', x: n.x, y: n.y, progress: 0 });
      return;
    }
    const cf = chestFood(ctx, n);
    if (cf) {
      setTask(ctx, n, { kind: 'eat', x: cf.chest.x + 1, y: cf.chest.y + 1, target: cf.chest.id, progress: 0 });
      return;
    }
    if (n.needs.hunger < 20) {
      remember(ctx, n, 'hungry_no_food');
      if (onceADay(ctx, n, 'hungry')) notify(ctx, undefined, 'msg.settlerHungry', { nameKo: n.name.ko, nameEn: n.name.en }, 'warn');
    }
  }
  // ── chat ──
  if (n.needs.social < 50 && ctx.now - (n.lastChat ?? -1e9) > 120) {
    const friend = chatPartner(ctx, n, 14);
    if (friend) {
      setTask(ctx, n, { kind: 'chat', x: friend.x, y: friend.y, target: friend.id, progress: 0 });
      setTask(ctx, friend, { kind: 'chat', x: n.x, y: n.y, target: n.id, progress: 0 });
      return;
    }
  }
  // ── work, most urgent first: each kind is tried in turn until one has something to do ──
  const order = workOrder(n);
  const carries = order.includes('farm') || order.includes('haul') || order.includes('build');
  const full = carries && stacksUsed(ctx, n) >= getInventory(ctx, n.inventoryId).slots.length;
  // Everyone hands in what their work has no use for (a tool from a job they no longer do, say).
  const toHand = deliverable(ctx, n);
  if (carries && (toHand >= DELIVER_AT || full && toHand > 0) && startDeliver(ctx, n, m)) return;
  if (!full && fetchTool(ctx, n, m)) return;
  if (startRepair(ctx, n, m)) return;
  for (const w of order) {
    if (w === 'farm' && !full) {
      const c = ripeCrop(ctx, n, m);
      if (c) {
        setTask(ctx, n, { kind: 'harvest', x: c.x + 0.5, y: c.y + 1, target: c.key, progress: 0 });
        return;
      }
    } else if (w === 'haul' && !full) {
      const d = looseDrop(ctx, n, m);
      if (d) {
        setTask(ctx, n, { kind: 'pick', x: d.x, y: d.y, target: d.id, progress: 0 });
        return;
      }
    } else if (w === 'build') {
      if (startBuild(ctx, n, m)) return;
    } else if (w === 'guard') {
      // Patrolling always has something to do: lower priorities wait.
      if (toHand > 0 && startDeliver(ctx, n, m)) return;
      patrol(ctx, n, 12);
      return;
    }
  }
  if (toHand > 0 && startDeliver(ctx, n, m)) return;
  if (full && toHand > 0 && onceADay(ctx, n, 'nochest')) notify(ctx, undefined, 'msg.settlerNoChest', { nameKo: n.name.ko, nameEn: n.name.en }, 'warn');
  wander(ctx, n, 10, m);
}

/** Others already on a plan (building it, or fetching its material). */
function planClaimed(ctx: SimContext, n: NpcState, planId: string): boolean {
  for (const o of Object.values(settlement(ctx).npcs)) {
    if (o.id === n.id) continue;
    if (o.task.kind === 'build' && o.task.target === planId || o.task.kind === 'fetch' && o.task.item === `plan:${planId}`) return true;
  }
  return droneOnPlan(ctx, planId);
}

/** Where to stand to build a plan: beside it, on the side nearer the builder. */
function buildSpot(ctx: SimContext, n: NpcState, plan: PlanState): { x: number; y: number } {
  const w = plan.layer === 'obj' ? ctx.content.maps.objects.get(planObject(ctx, plan) ?? '')?.size[0] ?? 1 : 1;
  const left = wrapDx(plan.x, n.x, ctx.world.width) < w / 2;
  return nearestStandSpot(ctx, plan.x + (left ? -1.5 : w + 1.5), plan.y + (plan.layer === 'obj' ? 0 : 1));
}

/**
 * Builder: clear what is marked for removal first (from the top down: nothing is left hanging),
 * then take the lowest buildable plan near home (things are built bottom-up), carrying its
 * material or fetching it from the stores. Plans that cannot go up yet record why.
 */
function startBuild(ctx: SimContext, n: NpcState, m: NpcMotion): boolean {
  const a = anchorOf(ctx, n);
  const W = ctx.world.width;
  const list = plansNear(ctx, a.x, a.y, WORK_R)
    .filter((p) => (m.failed[p.id] ?? -1e9) <= ctx.now - 30 && !planClaimed(ctx, n, p.id))
    .sort((p, q) => (p.remove ? 0 : 1) - (q.remove ? 0 : 1) || (p.remove ? p.y - q.y : q.y - p.y) || Math.abs(wrapDx(n.x, p.x, W)) - Math.abs(wrapDx(n.x, q.x, W)) || (p.id < q.id ? -1 : 1));
  const inv = getInventory(ctx, n.inventoryId);
  const stores = storesOf(ctx, n).filter((o) => (m.failed[o.id] ?? -1e9) <= ctx.now - 60);
  for (const p of list) {
    if (planDone(ctx, p)) { delete plans(ctx)[p.id]; continue; }
    const err = planError(ctx, p);
    if (err) { p.blocked = err; continue; }
    if (p.remove || countItem(inv, p.item) > 0) {
      delete p.blocked;
      const spot = buildSpot(ctx, n, p);
      setTask(ctx, n, { kind: 'build', x: spot.x, y: spot.y, target: p.id, progress: 0 });
      return true;
    }
    const src = stores.find((o) => countItem(getInventory(ctx, o.inventoryId!), p.item) > 0);
    if (src) {
      delete p.blocked;
      setTask(ctx, n, { kind: 'fetch', x: src.x + 1, y: src.y + 1, target: src.id, item: `plan:${p.id}`, progress: 0 });
      return true;
    }
    p.blocked = 'no_material';
  }
  return false;
}

/** Take the material for a plan (and for others like it near home, up to MATERIAL_CARRY) from a chest. */
function takeMaterial(ctx: SimContext, n: NpcState, chestId: string, item: string): boolean {
  const chest = ctx.state.objects[chestId];
  if (!chest?.inventoryId) return false;
  const a = anchorOf(ctx, n);
  const want = Math.min(MATERIAL_CARRY, materialsNeeded(ctx, a.x, a.y, WORK_R).get(item) ?? 1) - countItem(getInventory(ctx, n.inventoryId), item);
  const from = getInventory(ctx, chest.inventoryId);
  let left = Math.min(want, capacityFor(ctx, getInventory(ctx, n.inventoryId), item));
  let took = false;
  for (let i = 0; i < from.slots.length && left > 0; i++) {
    const st = from.slots[i];
    if (st?.item !== item) continue;
    const k = Math.min(left, st.count);
    if (new Transaction(ctx).transferSlot(from.id, i, k, n.inventoryId).commit().ok) { left -= k; took = true; }
  }
  return took;
}

/** Go and get a better tool for this settler's work from the stores (looked for every 15 s). */
function fetchTool(ctx: SimContext, n: NpcState, m: NpcMotion): boolean {
  if (ctx.now - (m.toolAt ?? -1e9) < 15) return false;
  m.toolAt = ctx.now;
  for (const use of toolUsesOf(n)) {
    const t = storedTool(ctx, n, use, (id) => (m.failed[id] ?? -1e9) > ctx.now - 60);
    if (!t) continue;
    setTask(ctx, n, { kind: 'fetch', x: t.chest.x + 1, y: t.chest.y + 1, target: t.chest.id, item: use, progress: 0 });
    return true;
  }
  // Arrows for a guard's bow.
  const ammo = does(n, 'guard') ? ammoSource(ctx, n, (id) => (m.failed[id] ?? -1e9) > ctx.now - 60) : null;
  if (ammo) {
    setTask(ctx, n, { kind: 'fetch', x: ammo.chest.x + 1, y: ammo.chest.y + 1, target: ammo.chest.id, item: `ammo:${ammo.item}:${ammo.want}`, progress: 0 });
    return true;
  }
  return false;
}

/**
 * Mend a worn tool: with its material carried, go to the station it is made at near home; without,
 * fetch the material from the stores first. Nothing happens without both a station and material.
 */
function startRepair(ctx: SimContext, n: NpcState, m: NpcMotion): boolean {
  if (ctx.now - (m.repairAt ?? -1e9) < 20) return false;
  m.repairAt = ctx.now;
  const job = repairNeed(ctx, n);
  if (!job) return false;
  const station = repairStation(ctx, n, job.station);
  if (!station) return false;
  if (countItem(getInventory(ctx, n.inventoryId), job.cost.item) >= job.cost.count) {
    const w = ctx.content.maps.objects.get(station.def)?.size[0] ?? 1;
    const spot = nearestStandSpot(ctx, station.x + w / 2, station.y + 1);
    setTask(ctx, n, { kind: 'repair', x: spot.x, y: spot.y, target: station.id, item: job.use, progress: 0 });
    return true;
  }
  const src = repairSource(ctx, n, job, (id) => (m.failed[id] ?? -1e9) > ctx.now - 60);
  if (!src) return false;
  setTask(ctx, n, { kind: 'fetch', x: src.x + 1, y: src.y + 1, target: src.id, item: `repair:${job.cost.item}:${job.cost.count}`, progress: 0 });
  return true;
}

function traitsFear(ctx: SimContext, n: NpcState): number {
  let f = 1;
  for (const id of n.traits) f *= ctx.content.maps.traits.get(id)?.fear ?? 1;
  return f;
}

function startDeliver(ctx: SimContext, n: NpcState, m: NpcMotion): boolean {
  const chest = nearestChest(ctx, n, m);
  if (!chest) return false;
  setTask(ctx, n, { kind: 'deliver', x: chest.x + 1, y: chest.y + 1, target: chest.id, progress: 0 });
  return true;
}

/**
 * The last route planned toward (x, y) found no way there (within route range, recently). Out of
 * range is not a failure: they steer straight and try again when closer.
 */
function routeFailed(ctx: SimContext, n: NpcState, m: NpcMotion, x: number, y: number): boolean {
  const r = m.route;
  const W = ctx.world.width;
  return !!r && r.none && ctx.now - r.at < 30 && Math.abs(wrapDx(r.tx, x, W)) < 2.5 && Math.abs(r.ty - y) < 3
    && Math.abs(wrapDx(n.x, x, W)) < SPAN - 6;
}

function stillValid(ctx: SimContext, n: NpcState, m: NpcMotion): boolean {
  const t = n.task;
  if (ctx.now - t.since > 60) return false;
  switch (t.kind) {
    case 'eat': return !t.target || !!ctx.state.objects[t.target];
    case 'deliver': return !!t.target && !!ctx.state.objects[t.target];
    case 'fetch': return !!t.target && !!ctx.state.objects[t.target] && (!t.item?.startsWith('plan:') || !!plans(ctx)[t.item.slice(5)]);
    case 'build': {
      const plan = t.target ? plans(ctx)[t.target] : undefined;
      return !!plan && (!!plan.remove || countItem(getInventory(ctx, n.inventoryId), plan.item) > 0);
    }
    case 'pick': return !!t.target && !!ctx.state.drops[t.target];
    case 'repair': return !!t.target && !!ctx.state.objects[t.target] && !!repairNeed(ctx, n, t.item as ToolUse);
    case 'harvest': return true;
    // A newcomer (or someone sent home) keeps walking until they are at the bed.
    case 'go_home': return !!n.home && n.home === t.target && Math.abs(wrapDx(n.x, t.x, ctx.world.width)) > 1.5 && !routeFailed(ctx, n, m, t.x, t.y);
    case 'chat': {
      const o = t.target ? settlement(ctx).npcs[t.target] : undefined;
      return !!o && o.task.kind === 'chat' && o.task.target === n.id;
    }
    case 'brawl': {
      const o = t.target ? settlement(ctx).npcs[t.target] : undefined;
      return !!o && o.task.kind === 'brawl' && o.task.target === n.id;
    }
    default: return false;
  }
}

function wake(ctx: SimContext, n: NpcState): void {
  const slept = ctx.now - n.task.since;
  if (slept > 90 && n.role === 'settler') remember(ctx, n, n.task.target && n.task.target === n.home && bedSpot(ctx, n) ? 'slept_in_bed' : 'slept_outside');
  setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 2 });
}

function wander(ctx: SimContext, n: NpcState, range: number, m?: NpcMotion): void {
  const t = n.task;
  const W = ctx.world.width;
  const a = anchorOf(ctx, n);
  // Far from home (after fleeing, a long haul, or a fresh arrival): walk straight back, no dawdling
  // (unless the way back was just found blocked).
  const far = Math.abs(wrapDx(n.x, a.x, W)) > range + 4 && !(m && routeFailed(ctx, n, m, a.x, a.y));
  const headingHome = Math.abs(wrapDx(t.x, a.x, W)) <= range;
  if (t.kind === 'wander' && (t.until ?? 0) > ctx.now && (!far || headingHome)) return;
  const rng = ctx.rng(`npcwander:${n.id}`);
  if (far) {
    setTask(ctx, n, { kind: 'wander', x: ctx.world.wrap(a.x + rng.range(-2, 2)), y: a.y, until: ctx.now + 40 });
    return;
  }
  const idle = rng.chance(0.4);
  const x = idle ? n.x : ctx.world.wrap(a.x + rng.range(-range, range));
  setTask(ctx, n, { kind: 'wander', x, y: n.y, until: ctx.now + rng.range(3, 8) });
}

/**
 * Stand watch near the rally point on the raid side, a few steps either way — at a gate only on
 * its village side, at a guard post close by — or near home if there is no way there.
 */
function rally(ctx: SimContext, n: NpcState, m: NpcMotion, at: RaidAlarm): void {
  const t = n.task;
  // Archers climb the watchtower on the raid side and stay up there.
  const tower = at.tower && isArcher(ctx, n) ? ctx.state.objects[at.tower] : undefined;
  if (tower) {
    const archers = settlers(ctx).filter((o) => does(o, 'guard')).map((o) => o.id).sort();
    const spot = towerSpot(ctx, tower, Math.max(0, archers.indexOf(n.id)));
    if (!routeFailed(ctx, n, m, spot.x, spot.y)) {
      if (t.kind !== 'guard' || t.target || Math.abs(wrapDx(t.x, spot.x, ctx.world.width)) > 0.1 || t.y !== spot.y) {
        setTask(ctx, n, { kind: 'guard', x: spot.x, y: spot.y, until: ctx.now + 30 });
      }
      return;
    }
  }
  if (routeFailed(ctx, n, m, at.x, at.y) || routeFailed(ctx, n, m, t.x, t.y) && Math.abs(wrapDx(t.x, at.x, ctx.world.width)) < 5) {
    patrol(ctx, n, 12);
    return;
  }
  const near = Math.abs(wrapDx(t.x, at.x, ctx.world.width)) < 5;
  if (t.kind === 'guard' && !t.target && near && (t.until ?? 0) > ctx.now) return;
  const rng = ctx.rng(`npcrally:${n.id}`);
  const off = at.at === 'gate' ? -at.side * rng.range(0, 3) : at.at === 'post' ? rng.range(-2, 2) : rng.range(-4, 4);
  setTask(ctx, n, { kind: 'guard', x: ctx.world.wrap(at.x + off), y: at.y, until: ctx.now + rng.range(4, 8) });
}

function patrol(ctx: SimContext, n: NpcState, range: number): void {
  const t = n.task;
  if (t.kind === 'guard' && !t.target && (t.until ?? 0) > ctx.now) return;
  const rng = ctx.rng(`npcpatrol:${n.id}`);
  const a = anchorOf(ctx, n);
  const side = t.x > a.x ? -1 : 1;
  setTask(ctx, n, { kind: 'guard', x: ctx.world.wrap(a.x + side * rng.range(range * 0.5, range)), y: n.y, until: ctx.now + rng.range(5, 10) });
}

/** Head for (or stay at) the festival, if one is on. */
function joinFestival(ctx: SimContext, n: NpcState): boolean {
  const fe = festivalOn(ctx);
  if (!fe) return false;
  if (n.task.kind === 'party') return true;
  if (n.task.kind === 'brawl' || n.task.kind === 'eat' && n.needs.hunger < 20) return false;
  const rng = ctx.rng(`party:${n.id}`);
  setTask(ctx, n, { kind: 'party', x: ctx.world.wrap(fe.x + rng.range(-4, 4)), y: fe.y });
  return true;
}

/** A visitor: settle near the spot they were shown, chat with the locals, enjoy any festival. */
function decideVisitor(ctx: SimContext, n: NpcState, m: NpcMotion): void {
  const threat = hostileNear(ctx, n.x, n.y - 1.3, THREAT_R);
  if (threat) {
    setTask(ctx, n, { kind: 'flee', x: ctx.world.wrap(n.x - Math.sign(threat.dx || 1) * 12), y: n.y, target: threat.id, until: ctx.now + 4 });
    return;
  }
  if (n.task.kind === 'flee' && (n.task.until ?? 0) > ctx.now) return;
  if (joinFestival(ctx, n)) return;
  if (n.task.kind === 'chat' && stillValid(ctx, n, m)) return;
  const post = n.post ?? { x: n.x, y: n.y };
  if (Math.abs(wrapDx(n.x, post.x, ctx.world.width)) > 8) {
    if (n.task.kind !== 'visit') setTask(ctx, n, { kind: 'visit', x: post.x, y: post.y });
    return;
  }
  if (n.needs.social < 70 && ctx.now - (n.lastChat ?? -1e9) > 90) {
    const o = chatPartner(ctx, n, 14);
    if (o) {
      setTask(ctx, n, { kind: 'chat', x: o.x, y: o.y, target: o.id, progress: 0 });
      setTask(ctx, o, { kind: 'chat', x: n.x, y: n.y, target: n.id, progress: 0 });
      return;
    }
  }
  wander(ctx, n, 6, m);
}

/**
 * A villager of an NPC village: about the market square by day (chatting with neighbours), in
 * their own bed at night; they run home from monsters unless brave or cornered. They have no jobs:
 * the village feeds them (settlement/villages).
 */
function decideVillager(ctx: SimContext, n: NpcState, m: NpcMotion): void {
  const t = n.task;
  const night = isNight(ctx.now);
  const threat = hostileNear(ctx, n.x, n.y - 1.3, t.kind === 'sleep' ? 6 : THREAT_R);
  if (threat) {
    const cornered = !n.child && threat.d < 2.4 && ctx.now - (n.hurtAt ?? -1e9) < 4;
    if (cornered || isBrave(ctx, n)) {
      if (t.kind !== 'guard' || t.target !== threat.id) setTask(ctx, n, { kind: 'guard', x: n.x, y: n.y, target: threat.id });
    } else {
      if (t.kind !== 'flee') remember(ctx, n, 'saw_monster', undefined, traitsFear(ctx, n));
      const bed = bedSpot(ctx, n);
      const away = bed && Math.sign(wrapDx(n.x, bed.x, ctx.world.width)) !== Math.sign(threat.dx) ? bed.x : n.x - Math.sign(threat.dx || 1) * 14;
      setTask(ctx, n, { kind: 'flee', x: ctx.world.wrap(away), y: n.y, target: threat.id, until: ctx.now + 4 });
    }
    return;
  }
  if (t.kind === 'flee' && (t.until ?? 0) > ctx.now) return;
  if (t.kind === 'guard' && t.target) setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 2 });
  if (t.kind === 'sleep') {
    if (!night && n.needs.rest > 60) wake(ctx, n);
    else return;
  }
  if (night || n.needs.rest < 12) {
    const bed = bedSpot(ctx, n);
    if (bed && !routeFailed(ctx, n, m, bed.x, bed.y)) {
      if (Math.abs(wrapDx(n.x, bed.x, ctx.world.width)) < 0.9 && Math.abs(bed.y - n.y) < 1.5) setTask(ctx, n, { kind: 'sleep', x: bed.x, y: bed.y, target: n.home });
      else if (t.kind !== 'go_home') setTask(ctx, n, { kind: 'go_home', x: bed.x, y: bed.y, target: n.home });
    } else setTask(ctx, n, { kind: 'sleep', x: n.x, y: n.y });
    return;
  }
  if ((t.kind === 'chat' || t.kind === 'go_home') && stillValid(ctx, n, m)) return;
  if (n.needs.social < 50 && ctx.now - (n.lastChat ?? -1e9) > 120) {
    const o = chatPartner(ctx, n, 14);
    if (o) {
      setTask(ctx, n, { kind: 'chat', x: o.x, y: o.y, target: o.id, progress: 0 });
      setTask(ctx, o, { kind: 'chat', x: n.x, y: n.y, target: n.id, progress: 0 });
      return;
    }
  }
  wander(ctx, n, 16, m);
}

function decideMerchant(ctx: SimContext, n: NpcState): void {
  const threat = hostileNear(ctx, n.x, n.y - 1.3, THREAT_R);
  if (threat) {
    setTask(ctx, n, { kind: 'flee', x: ctx.world.wrap(n.x - Math.sign(threat.dx || 1) * 12), y: n.y, target: threat.id, until: ctx.now + 4 });
    return;
  }
  if (n.task.kind === 'flee' && (n.task.until ?? 0) > ctx.now) return;
  const post = n.post ?? { x: n.x, y: n.y };
  if (Math.abs(wrapDx(n.x, post.x, ctx.world.width)) > 5) {
    if (n.task.kind !== 'visit') setTask(ctx, n, { kind: 'visit', x: post.x, y: post.y });
    return;
  }
  // Face a nearby customer, else browse the spot.
  const p = Object.values(ctx.state.players).find((pl) => pl.status.alive && Math.abs(wrapDx(n.x, pl.location.x, ctx.world.width)) < 6 && Math.abs(pl.location.y - n.y) < 4);
  if (p) {
    n.facing = wrapDx(n.x, p.location.x, ctx.world.width) >= 0 ? 1 : -1;
    setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 2 });
    return;
  }
  wander(ctx, n, 3);
}

/** Life away from players: eat from chests near home, sleep at night (no walking, no field work). */
function abstractLife(ctx: SimContext, n: NpcState): void {
  if (n.role === 'merchant' || n.role === 'visitor') return;
  const night = isNight(ctx.now);
  if (n.task.kind === 'sleep') {
    if (!night && n.needs.rest > 60) wake(ctx, n);
    return;
  }
  if (night || n.needs.rest < 12) {
    setTask(ctx, n, { kind: 'sleep', x: n.x, y: n.y, ...(bedSpot(ctx, n) ? { target: n.home } : {}) });
    return;
  }
  if (n.needs.hunger < 40) {
    const slot = ownFoodSlot(ctx, n);
    if (slot >= 0) { eatFromSlot(ctx, n, slot); return; }
    const cf = chestFood(ctx, n);
    if (cf) takeAndEat(ctx, n, cf.chest, cf.slot);
  }
  if (n.task.kind !== 'wander') setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y });
}

function takeAndEat(ctx: SimContext, n: NpcState, chest: ObjectState, slot: number): boolean {
  const inv = chest.inventoryId ? ctx.state.inventories[chest.inventoryId] : undefined;
  const st = inv?.slots[slot];
  if (!inv || !st) return false;
  const food = foodValue(ctx.content.maps.items.get(st.item));
  if (food <= 0) return false;
  const item = st.item;
  const r = new Transaction(ctx).removeSlot(inv.id, slot, 1).commit();
  if (!r.ok) return false;
  feed(ctx, n, item, food);
  return true;
}

// ───────────── doing the task once there ─────────────

function arrived(ctx: SimContext, n: NpcState, reach = 0.8): boolean {
  const t = n.task;
  return Math.abs(wrapDx(n.x, t.x, ctx.world.width)) < reach && Math.abs(t.y - n.y) < 2.6;
}

function work(ctx: SimContext, n: NpcState, m: NpcMotion, dt: number): void {
  const t = n.task;
  switch (t.kind) {
    case 'eat': {
      if (!arrived(ctx, n, t.target ? 2.2 : 0.8)) return;
      t.progress = (t.progress ?? 0) + dt;
      if (t.progress < 1.5) return;
      if (t.target) {
        const chest = ctx.state.objects[t.target];
        const cf = chest ? chestFood(ctx, n) : null;
        if (!cf || cf.chest.id !== t.target || !takeAndEat(ctx, n, cf.chest, cf.slot)) m.failed[t.target] = ctx.now;
      } else {
        const slot = ownFoodSlot(ctx, n);
        if (slot >= 0) eatFromSlot(ctx, n, slot);
      }
      setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 1 });
      return;
    }
    case 'harvest': {
      if (!arrived(ctx, n, 1.4)) return;
      t.progress = (t.progress ?? 0) + dt * workSpeed(ctx, n, 'farming') * toolFactor(ctx, n, 'farm');
      if (t.progress < 1.6) return;
      harvest(ctx, n, t.target!);
      setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 0.5 });
      return;
    }
    case 'pick': {
      const d = t.target ? ctx.state.drops[t.target] : undefined;
      if (!d) { setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 0.5 }); return; }
      t.x = d.x;
      t.y = d.y;
      if (!arrived(ctx, n, 1.2)) return;
      pickDrop(ctx, n, d);
      setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 0.3 });
      return;
    }
    case 'deliver': {
      if (!arrived(ctx, n, 2.2)) return;
      t.progress = (t.progress ?? 0) + dt * workSpeed(ctx, n, 'hauling');
      if (t.progress < 1) return;
      const moved = deliver(ctx, n, t.target!);
      if (!moved) m.failed[t.target!] = ctx.now;
      setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 1 });
      return;
    }
    case 'fetch': {
      if (!arrived(ctx, n, 2.2)) return;
      t.progress = (t.progress ?? 0) + dt;
      if (t.progress < 0.8) return;
      if (t.item?.startsWith('plan:')) {
        const plan = plans(ctx)[t.item.slice(5)];
        if (!plan || !takeMaterial(ctx, n, t.target!, plan.item)) m.failed[t.target!] = ctx.now;
      } else if (t.item?.startsWith('ammo:')) {
        const [, item, want] = t.item.split(':');
        if (!item || !takeAmmo(ctx, n, t.target!, item, Number(want))) m.failed[t.target!] = ctx.now;
      } else if (t.item?.startsWith('repair:')) {
        const [, item, count] = t.item.split(':');
        const chest = ctx.state.objects[t.target!];
        const k = Number(count);
        const ok = !!chest?.inventoryId && !!item && k > 0 && new Transaction(ctx).remove(chest.inventoryId, item, k).addItem(n.inventoryId, item, k).commit().ok;
        if (ok) m.repairAt = -1e9; // off to the station next
        else m.failed[t.target!] = ctx.now;
      } else {
        const use = t.item as ToolUse;
        const best = storedTool(ctx, n, use, (id) => id !== t.target);
        if (!best || !takeTool(ctx, n, t.target!, best.slot, use)) m.failed[t.target!] = ctx.now;
        m.toolAt = -1e9; // another use may want a tool too
      }
      setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 0.5 });
      return;
    }
    case 'build': {
      const plan = t.target ? plans(ctx)[t.target] : undefined;
      if (!plan) { setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 0.5 }); return; }
      if (standsInPlan(ctx, n, plan)) {
        // Step out of the way first: nobody builds a wall around themselves.
        const spot = buildSpot(ctx, n, plan);
        t.x = spot.x;
        t.y = spot.y;
        return;
      }
      if (!inBuildReach(ctx, n, plan)) return;
      n.facing = wrapDx(n.x, plan.x + 0.5, ctx.world.width) >= 0 ? 1 : -1;
      t.progress = (t.progress ?? 0) + dt * workSpeed(ctx, n, 'building') * toolFactor(ctx, n, 'build');
      if (t.progress < planWork(ctx, plan)) return;
      const err = buildPlan(ctx, n, plan);
      if (err) {
        plan.blocked = err;
        m.failed[plan.id] = ctx.now;
      } else {
        if (plan.remove) n.stats.removed = (n.stats.removed ?? 0) + 1;
        else n.stats.built = (n.stats.built ?? 0) + 1;
        practise(n, 'building', plan.layer === 'obj' ? 0.08 : 0.03);
        wearTool(ctx, n, 'build');
        remember(ctx, n, 'good_work');
      }
      setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 0.3 });
      return;
    }
    case 'repair': {
      if (!arrived(ctx, n, 1.6)) return;
      const st = t.target ? ctx.state.objects[t.target] : undefined;
      if (st) n.facing = wrapDx(n.x, st.x + 1, ctx.world.width) >= 0 ? 1 : -1;
      t.progress = (t.progress ?? 0) + dt * workSpeed(ctx, n, 'building');
      if (t.progress < REPAIR_TIME) return;
      if (mendTool(ctx, n, t.item as ToolUse)) practise(n, 'building', 0.02);
      setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 0.5 });
      return;
    }
    case 'chat': {
      const o = t.target ? settlement(ctx).npcs[t.target] : undefined;
      if (!o) { setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y }); return; }
      t.x = o.x;
      t.y = o.y;
      if (!arrived(ctx, n, 2)) return;
      t.progress = (t.progress ?? 0) + dt;
      if (t.progress < 4) return;
      finishChat(ctx, n, o);
      for (const a of [n, o]) setTask(ctx, a, { kind: 'wander', x: a.x, y: a.y, until: ctx.now + 2 });
      return;
    }
    case 'party': {
      if (!festivalOn(ctx)) { setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 1 }); return; }
      if (arrived(ctx, n, 1.5)) attend(ctx, n, dt);
      return;
    }
    case 'brawl': {
      const o = t.target ? settlement(ctx).npcs[t.target] : undefined;
      brawlStep(ctx, n, dt, !!o && Math.abs(wrapDx(n.x, o.x, ctx.world.width)) < 1.6 && Math.abs(o.y - n.y) < 1.5);
      return;
    }
    case 'guard': {
      const c = t.target ? ctx.state.creatures[t.target] : undefined;
      if (!t.target) return;
      if (!c) {
        // Gone (killed or fled).
        setTask(ctx, n, { kind: 'guard', x: n.x, y: n.y, until: ctx.now + 1 });
        return;
      }
      m.hitCd = Math.max(0, m.hitCd - dt);
      // An archer with a clear shot holds where they stand and shoots; on a watchtower they hold
      // even without one (they never climb down to chase).
      const aim = canShoot(ctx, n, c);
      if (aim || towerUnder(ctx, n)) {
        t.x = n.x;
        t.y = n.y;
        if (aim && shoot(ctx, n, c)) practise(n, 'combat', 0.02);
        return;
      }
      t.x = c.x;
      t.y = c.y;
      const sp = ctx.content.maps.species.get(c.species);
      const dx = wrapDx(n.x, c.x, ctx.world.width);
      // A shut gate, door or palisade between them: strike through the bars (or over the stakes)
      // with a longer reach, so guards can hold a gate without opening it.
      const through = Math.abs(dx) < 4.5 && !!shutBetween(ctx, n.x, n.y, NPC_H, dx);
      const reach = 1.4 + (sp?.body.w ?? 1) / 2 + (through ? THROUGH_REACH : 0);
      if (Math.abs(dx) < reach && Math.abs(c.y - (sp?.body.h ?? 1) / 2 - (n.y - 1.3)) < 2.4 && m.hitCd <= 0) {
        m.hitCd = 0.9;
        n.facing = dx >= 0 ? 1 : -1;
        // Guards hit properly; anyone else defending themselves, bare-handed, less so. A weapon from
        // the stores hits as hard as it does for a player, scaled by skill, and wears with each blow.
        const bare = (6 + 1.5 * n.skills.combat) * (does(n, 'guard') ? 1 : 0.6);
        const weapon = heldTool(ctx, n, 'guard');
        const scale = 0.8 + 0.05 * n.skills.combat;
        const dmg: Record<string, number> = weapon && weapon.power * scale > bare
          ? Object.fromEntries(Object.entries(weapon.def.weapon!.damage).map(([k, v]) => [k, (v ?? 0) * scale]))
          : { physical: bare };
        damageCreature(ctx, c, dmg, n.id, { dir: n.facing, power: 6 }, false);
        if (weapon) wearTool(ctx, n, 'guard');
        practise(n, 'combat', 0.03);
        // A kill (by blow or arrow) is counted where the monster dies: settlerKilled.
      }
      return;
    }
    default:
      return;
  }
}

/** How much faster a tool from the stores makes the work (1 without one). */
export function toolFactor(ctx: SimContext, n: NpcState, use: ToolUse): number {
  const t = heldTool(ctx, n, use);
  return t ? 1 + 0.5 * t.power : 1;
}

function harvest(ctx: SimContext, n: NpcState, key: string): void {
  const w = ctx.world;
  const [xs, ys] = key.slice('crop:'.length).split(',');
  const x = Number(xs), y = Number(ys);
  const t = w.tiles.fg(x, y);
  const def = w.reg.tiles[t];
  if (!def?.grow || w.reg.kind[t] !== K_CROP || (w.tiles.meta(x, y) & META_VAR_MASK) < def.grow.stages - 1) return;
  const stacks = rollStacks(ctx, tileDropDefs(ctx, t, w.tiles.meta(x, y)), `npcharv:${x},${y}`);
  if (!breakTile(ctx, x, y, { by: n.id, drop: false })) return;
  const inv = getInventory(ctx, n.inventoryId);
  for (const st of stacks) {
    const fit = Math.min(st.count, capacityFor(ctx, inv, st.item));
    if (fit > 0 && new Transaction(ctx).add(inv.id, { ...st, count: fit }).commit().ok) st.count -= fit;
    if (st.count > 0) spawnDrop(ctx, st, x + 0.5, y + 0.5);
  }
  // Replant with a seed from the harvest (or carried ones).
  const seed = ctx.content.placedBy.get(`tile:${def.id}`);
  if (seed && countItem(inv, seed) > 0 && placeTile(ctx, t, x, y) === null) new Transaction(ctx).remove(inv.id, seed, 1).commit();
  n.stats.harvested++;
  wearTool(ctx, n, 'farm');
  practise(n, 'farming', 0.05);
  remember(ctx, n, 'good_work');
}

function pickDrop(ctx: SimContext, n: NpcState, d: DropState): void {
  const inv = getInventory(ctx, n.inventoryId);
  const cap = capacityFor(ctx, inv, d.stack.item);
  const take = Math.min(cap, d.stack.count);
  if (take <= 0) return;
  if (!new Transaction(ctx).add(inv.id, { ...d.stack, count: take }).commit().ok) return;
  d.stack.count -= take;
  if (d.stack.count <= 0) delete ctx.state.drops[d.id];
  n.stats.hauled += take;
  practise(n, 'hauling', 0.03);
}

/** Hand everything deliverable to a chest. Returns whether anything moved. */
function deliver(ctx: SimContext, n: NpcState, chestId: string): boolean {
  const chest = ctx.state.objects[chestId];
  if (!chest?.inventoryId) return false;
  const inv = getInventory(ctx, n.inventoryId);
  let moved = false;
  const counts = handInCounts(ctx, n);
  for (let i = 0; i < inv.slots.length; i++) {
    const st = inv.slots[i];
    const count = counts[i] ?? 0;
    if (!st || count <= 0) continue;
    const target = ctx.state.inventories[chest.inventoryId];
    if (!target) return moved;
    const fit = Math.min(count, capacityFor(ctx, target, st.item));
    if (fit <= 0) continue;
    if (new Transaction(ctx).transferSlot(inv.id, i, fit, chest.inventoryId).commit().ok) moved = true;
  }
  if (moved) {
    ctx.events.emit('item.delivered', { objectId: chestId, item: 'npc', count: 0 });
    remember(ctx, n, 'good_work');
  }
  return moved;
}

// ───────────── movement ─────────────

function doorAhead(ctx: SimContext, n: NpcState, dir: number): ObjectState | null {
  const w = ctx.world;
  const tx = Math.floor(n.x + dir * (NPC_W / 2 + 0.3));
  for (let ty = Math.floor(n.y - 0.5); ty >= Math.floor(n.y - NPC_H + 0.2); ty--) {
    const o = w.objectAt(tx, ty);
    if (!o || o.state.open) continue;
    if (ctx.content.maps.objects.get(o.def)?.functions?.some((f) => f.type === 'door')) return o;
  }
  return null;
}

/** How far beyond a closed door a monster keeps it shut: nobody opens a door onto one. */
export const DOOR_HOLD_R = 5;

/** A hostile creature just beyond this door (on the `dir` side), within DOOR_HOLD_R. */
export function monsterBeyond(ctx: SimContext, door: ObjectState, dir: number): boolean {
  const W = ctx.world.width;
  const h = ctx.content.maps.objects.get(door.def)?.size[1] ?? 3;
  for (const c of Object.values(ctx.state.creatures)) {
    if (!ctx.content.maps.species.get(c.species)?.hostile) continue;
    const out = dir * wrapDx(door.x + 0.5, c.x, W);
    if (out > 0 && out <= DOOR_HOLD_R && c.y > door.y - h - 1 && c.y < door.y + 3) return true;
  }
  return false;
}

function closeDoorBehind(ctx: SimContext, n: NpcState, m: NpcMotion): void {
  if (!m.door) return;
  const o = ctx.state.objects[m.door];
  if (!o || !o.state.open) { delete m.door; return; }
  if (Math.abs(wrapDx(o.x + 0.5, n.x, ctx.world.width)) < 1.7) return;
  // Never shut a door on anyone.
  const def = ctx.content.maps.objects.get(o.def);
  const h = def?.size[1] ?? 3;
  for (const p of Object.values(ctx.state.players)) if (p.status.alive && Math.abs(wrapDx(o.x + 0.5, p.location.x, ctx.world.width)) < 1.2 && p.location.y > o.y - h && p.location.y - 2.75 < o.y + 1) return;
  for (const other of Object.values(settlement(ctx).npcs)) if (Math.abs(wrapDx(o.x + 0.5, other.x, ctx.world.width)) < 1.2 && other.y > o.y - h && other.y - NPC_H < o.y + 1) return;
  o.state.open = false;
  ctx.events.emit('door.toggled', { objectId: o.id, open: false });
  delete m.door;
}

/** Frame tier: decisions (throttled), task work and movement for every person. */
export function updateNpcs(ctx: SimContext, dt: number): void {
  const s = ctx.state.ext.settlement as ReturnType<typeof settlement> | undefined;
  if (!s) return;
  const w = ctx.world;
  // Settlers have no thrusters: in a weightless world they keep a little pull (as if magnetic boots).
  const weightless = worldGravity(ctx) < ZERO_G;
  const Gw = GRAVITY * worldGravity(ctx);
  const tick = ctx.state.meta.tick;
  const all = motions(ctx);
  for (const id of all.keys()) if (!s.npcs[id]) all.delete(id);
  const budget = { left: ROUTES_PER_TICK };
  for (const n of Object.values(s.npcs)) {
    const m = motionOfNpc(ctx, n.id);
    const G = weightless ? GRAVITY * Math.max(NPC_MIN_G, gravityOn(ctx, n.x, n.y, 2)) : Gw;
    const loaded = npcLoaded(ctx, n.x, n.y);
    if ((tick + hash(n.id)) % DECIDE_EVERY === 0) decide(ctx, n, m, loaded);
    if (!loaded) {
      if (n.leaving) removeNpc(ctx, n);
      continue;
    }
    const t = n.task;
    // Leaving: gone once far enough (or after a while out of sight).
    if (t.kind === 'leave') {
      const far = Math.abs(wrapDx(n.x, t.x, w.width)) < 2 || ctx.now - t.since > 120;
      if (far && !playerNear(ctx, n.x, n.y, 40)) { removeNpc(ctx, n); continue; }
    }
    if (t.kind === 'sleep') {
      // Lie still in bed.
      if (t.target) {
        n.x = t.x;
        n.y = t.y;
      }
      n.vx = 0;
      n.vy = 0;
      continue;
    }
    work(ctx, n, m, dt);
    if (!s.npcs[n.id]) continue;
    // ── steer: toward the next waypoint of the route (or straight at the task) ──
    const goal = nextWaypoint(ctx, n, m, budget);
    const dx = wrapDx(n.x, goal.x, w.width);
    const k = n.task.kind;
    const plan = k === 'build' && n.task.target ? plans(ctx)[n.task.target] : undefined;
    const stand = plan ? inBuildReach(ctx, n, plan) && !standsInPlan(ctx, n, plan)
      : k === 'eat' || k === 'harvest' || k === 'deliver' || k === 'fetch' || k === 'chat' || k === 'brawl' || k === 'party' || k === 'shelter' || k === 'repair' ? arrived(ctx, n, k === 'chat' ? 1.6 : k === 'harvest' || k === 'brawl' || k === 'party' || k === 'repair' ? 1.2 : 0.8) : false;
    let dir = stand || Math.abs(dx) < 0.35 ? 0 : Math.sign(dx);
    if (n.task.kind === 'guard' && n.task.target) {
      // Close enough to strike: stand (measured to the creature itself, not to the next waypoint,
      // or a guard stops short of every waypoint and never reaches a monster that holds still).
      const c = ctx.state.creatures[n.task.target];
      const cw = c ? ctx.content.maps.species.get(c.species)?.body.w ?? 1 : 1;
      if (c && Math.abs(wrapDx(n.x, c.x, w.width)) < 0.6 + cw / 2 && Math.abs(c.y - n.y) < 2) dir = 0;
    }
    if (dir !== 0) n.facing = dir > 0 ? 1 : -1;
    const fast = n.task.kind === 'flee' || n.task.kind === 'guard' && !!n.task.target;
    const speed = (fast ? HURRY : WALK) * (n.task.kind === 'wander' ? 0.7 : 1) * walkMult(ctx, n);
    const body: Body = { x: n.x, y: n.y, vx: n.vx, vy: n.vy, w: NPC_W, h: NPC_H, grounded: m.grounded };
    m.jumpCd = Math.max(0, m.jumpCd - dt);
    const inWater = w.tiles.liq(Math.floor(n.x), Math.floor(n.y - 1.3)) > 80;
    const knocked = Math.abs(n.vx) > HURRY * 1.1;
    // Climbing out through a floor the ladder runs up into (a watchtower's platform): straight up
    // until the feet are above it, then step off onto it.
    const fx = Math.floor(n.x), feetRow = Math.ceil(n.y) - 1;
    const ontoTop = goal.y <= feetRow + 0.01 && w.climbAt(fx, feetRow) && w.platformAt(fx, feetRow);
    if (ontoTop) dir = 0;
    const climbing = ontoTop || w.climbAt(fx, Math.floor(n.y - 1)) && Math.abs(goal.y - n.y) > (goal.move === 'climb' ? 0.15 : 1);
    if (!knocked) body.vx += (dir * speed * (inWater ? 0.5 : 1) - body.vx) * Math.min(1, (m.grounded ? 12 : 4) * dt);
    else body.vx *= m.grounded ? 0.85 : 0.97;
    if (climbing) body.vy = Math.sign(goal.y - n.y) * 5;
    else {
      body.vy = Math.min(inWater ? 4 : 44, body.vy + G * (inWater ? 0.3 : 1) * dt);
      if (inWater && dir !== 0) body.vy = Math.min(body.vy, -2.5);
    }
    // Jump where the route says so (onto a ledge, through a platform, over a gap).
    if (goal.move === 'jump' && m.grounded && m.jumpCd <= 0 && !climbing && (goal.y < n.y - 0.5 || Math.abs(dx) > 1.2)) {
      const rise = Math.min(3.5, Math.max(1.4, n.y - goal.y + 0.6));
      body.vy = -Math.sqrt(2 * G * rise);
      m.jumpCd = 0.5;
    }
    // Drop through a platform toward a target below.
    const dropThrough = goal.y - n.y > 0.5 && Math.abs(dx) < 0.8 || n.task.y - n.y > 1.5 && Math.abs(wrapDx(n.x, n.task.x, w.width)) < 3 && !m.route?.pts.length;
    const prevX = body.x;
    const r = moveBody(w, body, dt, { canStep: true, dropThrough });
    if (r.hitWall && dir !== 0) {
      const door = doorAhead(ctx, n, dir);
      if (inWater && !door) {
        // Swimming into a bank: kick up and climb out (floating, they are never "grounded").
        body.vy = Math.min(body.vy, -6);
      } else if (door) {
        // Never open a door onto a monster: it stays shut and they stand fast behind it.
        if (!monsterBeyond(ctx, door, dir)) {
          door.state.open = true;
          ctx.events.emit('door.toggled', { objectId: door.id, open: true });
          m.door = door.id;
        }
      } else if (m.grounded && m.jumpCd <= 0) {
        body.vy = -Math.sqrt(2 * G * 3.3);
        m.jumpCd = 0.5;
      }
    }
    m.stuck = dir !== 0 && Math.abs(body.x - prevX) < 0.004 ? m.stuck + dt : Math.max(0, m.stuck - dt * 2);
    n.x = w.wrap(body.x);
    n.y = Math.max(NPC_H + 0.1, Math.min(WORLD_HEIGHT - 0.1, body.y));
    n.vx = body.vx;
    n.vy = body.vy;
    m.grounded = body.grounded;
    closeDoorBehind(ctx, n, m);
    // Lava and deep falls into lava hurt like they hurt players.
    if (w.tiles.liqType(Math.floor(n.x), Math.floor(n.y - 0.3)) === 2) {
      n.hp -= 30 * dt;
      n.hurtAt = ctx.now;
      if (n.hp <= 0) {
        killNpc(ctx, n);
        continue;
      }
    }
    if (m.stuck > STUCK_TELEPORT && !playerNear(ctx, n.x, n.y, WATCH_R) && !playerNear(ctx, n.task.x, n.task.y, WATCH_R) && npcLoaded(ctx, n.task.x, n.task.y)) {
      const spot = findStandSpot(ctx, n.task.x, n.task.y - 0.5, NPC_W, NPC_H);
      n.x = spot.x;
      n.y = spot.y;
      n.vx = n.vy = 0;
      m.stuck = 0;
    } else if (m.stuck > STUCK_GIVE_UP) {
      if (n.task.target) m.failed[n.task.target] = ctx.now;
      m.stuck = 0;
      setTask(ctx, n, { kind: 'wander', x: n.x, y: n.y, until: ctx.now + 3 });
    }
  }
}

/**
 * Where to steer now: the next unreached waypoint of the route to the task's position. Plans a
 * route when the target moved, the route is old, or the person has been stuck for a moment.
 */
function nextWaypoint(ctx: SimContext, n: NpcState, m: NpcMotion, budget: { left: number }): { x: number; y: number; move: Waypoint['move'] } {
  const t = n.task;
  const W = ctx.world.width;
  let r = m.route;
  let moved = !r || Math.abs(wrapDx(r.tx, t.x, W)) > 1.5 || Math.abs(r.ty - t.y) > 2;
  // A failed search costs the most (the whole bounded area): retry those less eagerly.
  const stale = !!r && (ctx.now - r.at > REPLAN_EVERY || m.stuck > 1.2 && ctx.now - r.at > (r.none ? 5 : 1.5));
  if ((moved || stale) && budget.left > 0) {
    budget.left--;
    const near = Math.abs(wrapDx(n.x, t.x, W)) < 1.5 && Math.abs(t.y - n.y) < 1.5;
    const pts = near ? [] : findRoute(ctx, n.x, n.y, t.x, t.y, 1, towerTopAt(ctx, t.x, t.y) ? 0 : 2);
    r = m.route = { pts: pts ?? [], i: 0, tx: t.x, ty: t.y, at: ctx.now, none: pts === null, sx: Math.floor(n.x) + 0.5 };
    moved = false;
  }
  if (!r || r.none || moved) return { x: t.x, y: t.y, move: 'walk' };
  const at = (p: Waypoint): boolean => (m.grounded || p.move === 'climb') && Math.abs(n.y - p.y) < 0.8
    && Math.abs(wrapDx(n.x, p.x, W)) < (p.move === 'fall' ? 1 : 0.45);
  while (r.i < r.pts.length) {
    // Momentum (a fall, a jump) can carry them onto the next point already.
    if (at(r.pts[r.i]!)) r.i++;
    else if (r.i + 1 < r.pts.length && at(r.pts[r.i + 1]!)) r.i += 2;
    else break;
  }
  if (r.i >= r.pts.length) return { x: t.x, y: t.y, move: 'walk' };
  const p = r.pts[r.i]!;
  if (p.move !== 'fall') return p;
  // Walking off an edge: aim past the column centre, or the body (wider than the gap between the
  // centre and the ledge) stays propped on the edge.
  const side = Math.sign(wrapDx(r.i > 0 ? r.pts[r.i - 1]!.x : r.sx, p.x, W));
  return side ? { x: p.x + side * 0.45, y: p.y, move: 'fall' } : p;
}

function hash(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** A monster died: if a settler struck the last blow or loosed the last arrow, they count it. */
export function settlerKilled(ctx: SimContext, killer: string | undefined): void {
  const n = killer ? settlement(ctx).npcs[killer] : undefined;
  if (!n) return;
  n.stats.kills++;
  practise(n, 'combat', 0.2);
  remember(ctx, n, 'defended');
}
