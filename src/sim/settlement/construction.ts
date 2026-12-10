/**
 * Construction plans. A player marks where blocks, back walls and objects should go (plan mode in
 * the client sends `planPlace` / `planCancel` / `planClear`); nothing is spent until it is built.
 * Builders (settlers with the build work) pick the lowest unclaimed plan near home whose spot is
 * free and attachable, fetch the item that builds it from the stores (a storehouse first), walk
 * within reach and build it with the same placement rules a player has: support, attachment, floor
 * for objects, nobody standing in the way. A plan that cannot be built yet says why (`blocked`) and
 * is tried again later; one the world already has (built by hand) is dropped.
 *
 * Removal plans (`planRemove`: a tool in hand in plan mode) mark a block, back wall or object for
 * taking down. Builders do those first, from the top down, with no material; what comes down drops
 * where it stood and haulers carry it to the stores. Only things the player could take down
 * themselves qualify: their own (or their faction's) objects, breakable blocks a stone pickaxe can
 * mine, and back walls.
 */
import { S } from '../../core/schema';
import { registerCommand } from '../commands';
import { newId, type SimContext } from '../context';
import type { PlayerState } from '../state';
import { countItem, getInventory, Transaction } from '../actor/inventory';
import { K_DECOR, K_PLANT } from '../content/tiles';
import { WORLD_HEIGHT, wrapDx } from '../world/constants';
import { bodiesOverlap, canPlaceObject, placementOrigin, placeObject, removeObject } from '../world/objects';
import { breakTile, breakWall, canPlaceTileAt, hasAttachment, placeTile, placeWall } from '../world/terrain';
import { settlement, type NpcState, type PlanLayer, type PlanState } from './state';

/** How many plans a village may hold at once, and how far from the player one may be placed. */
export const MAX_PLANS = 400;
export const PLAN_RANGE = 48;
/** Seconds of work to build one plan (before skill and a hammer). */
export const BUILD_TIME: Record<PlanLayer, number> = { fg: 1.2, bg: 1, obj: 3 };
/** Seconds of work to take one down: a base plus the material's hardness. */
export const REMOVE_TIME: Record<PlanLayer, number> = { fg: 1, bg: 0.8, obj: 2 };
/** Blocks harder to mine than a stone pickaxe can manage are left to the player. */
export const REMOVE_MAX_TIER = 1;

/** Seconds of work a plan takes (before skill and a hammer). */
export function planWork(ctx: SimContext, p: PlanState): number {
  if (!p.remove) return BUILD_TIME[p.layer];
  const r = ctx.world.reg;
  const hard = p.layer === 'fg' ? r.tiles[r.tileIndex.get(p.item) ?? 0]?.hardness : p.layer === 'bg' ? r.walls[r.wallIndex.get(p.item) ?? 0]?.hardness : ctx.content.maps.objects.get(p.item)?.hardness;
  return REMOVE_TIME[p.layer] + Math.max(0, hard ?? 0) * 0.5;
}

/** The object a plan builds or takes down (null for blocks and walls). */
export function planObject(ctx: SimContext, p: PlanState): string | null {
  if (p.layer !== 'obj') return null;
  return p.remove ? p.item : ctx.content.maps.items.get(p.item)?.place?.object ?? null;
}
/** A builder works this close to a plan (horizontally, and from mid-body vertically). */
export const BUILD_REACH_X = 4.5;
export const BUILD_REACH_Y = 5;

export function plans(ctx: SimContext): Record<string, PlanState> {
  return (settlement(ctx).plans ??= {});
}

/** Plans, read-only and without creating state (for the client). */
export function planList(ctx: SimContext): PlanState[] {
  const s = ctx.state.ext.settlement as { plans?: Record<string, PlanState> } | undefined;
  return Object.values(s?.plans ?? {});
}

/** The layer an item builds in (null: it builds nothing a plan can hold). */
export function planLayerOf(ctx: SimContext, item: string): PlanLayer | null {
  const def = ctx.content.maps.items.get(item);
  if (!def?.place || def.tool) return null;
  if (def.place.object) {
    // Belts and inserters face the way their placer aims: plans cannot say which way.
    const od = ctx.content.maps.objects.get(def.place.object);
    if (!od || (od.functions ?? []).some((f) => f.type === 'conveyor' || f.type === 'inserter')) return null;
    return 'obj';
  }
  if (def.place.tile) return ctx.world.reg.tileIndex.has(def.place.tile) ? 'fg' : null;
  if (def.place.wall) return ctx.world.reg.wallIndex.has(def.place.wall) ? 'bg' : null;
  return null;
}

/** Tiles a plan covers (an object's footprint grows up from its origin). */
export function planCells(ctx: SimContext, p: PlanState): Array<[number, number]> {
  if (p.layer !== 'obj') return [[p.x, p.y]];
  const od = ctx.content.maps.objects.get(planObject(ctx, p) ?? '');
  const [w, h] = od?.size ?? [1, 1];
  const out: Array<[number, number]> = [];
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) out.push([ctx.world.wrap(p.x + dx), p.y - dy]);
  return out;
}

/** The plan covering a tile in a layer group (blocks and objects share space; walls are behind). */
export function planAt(ctx: SimContext, x: number, y: number, back: boolean): PlanState | undefined {
  const wx = ctx.world.wrap(x);
  for (const p of planList(ctx)) {
    if ((p.layer === 'bg') !== back) continue;
    if (planCells(ctx, p).some(([cx, cy]) => cx === wx && cy === y)) return p;
  }
  return undefined;
}

function freeForBlock(ctx: SimContext, x: number, y: number): boolean {
  const w = ctx.world;
  const t = w.tiles.fg(x, y);
  return (t === 0 || w.reg.kind[t] === K_PLANT || w.reg.kind[t] === K_DECOR) && !w.objectAt(x, y);
}

/** Validate and record a plan for `item` aimed at (aimX, aimY). Returns the plan or an error code. */
export function addPlan(ctx: SimContext, p: PlayerState, item: string, aimX: number, aimY: number): PlanState | string {
  const layer = planLayerOf(ctx, item);
  if (!layer) return 'plan_unsupported';
  const W = ctx.world.width;
  if (Math.hypot(wrapDx(p.location.x, aimX, W), aimY - p.location.y) > PLAN_RANGE) return 'too_far';
  if (planList(ctx).length >= MAX_PLANS) return 'too_many_plans';
  const def = ctx.content.maps.items.get(item)!;
  let x = ctx.world.wrap(Math.floor(aimX)), y = Math.floor(aimY);
  if (layer === 'obj') {
    const od = ctx.content.maps.objects.get(def.place!.object!)!;
    const o = placementOrigin(od, ctx.world.wrap(aimX), aimY);
    x = ctx.world.wrap(o.x);
    y = o.y;
  }
  const plan: PlanState = { id: '', item, layer, x, y, owner: p.social.factions[0] ?? p.id, by: p.id, at: ctx.now };
  for (const [cx, cy] of planCells(ctx, plan)) {
    if (cy < 1 || cy >= WORLD_HEIGHT - 1) return 'out_of_bounds';
    if (layer === 'bg') {
      if (ctx.world.tiles.bg(cx, cy) !== 0 || planAt(ctx, cx, cy, true)) return 'occupied';
    } else if (!freeForBlock(ctx, cx, cy) || planAt(ctx, cx, cy, false)) return 'occupied';
  }
  plan.id = newId(ctx, 'plan');
  plans(ctx)[plan.id] = plan;
  return plan;
}

/**
 * Mark what stands at (aimX, aimY) for taking down: the object there, else the block, else (with
 * `back`, or when the front is empty) the back wall. Returns the plan or an error code.
 */
export function addRemovalPlan(ctx: SimContext, p: PlayerState, aimX: number, aimY: number, back: boolean): PlanState | string {
  const w = ctx.world;
  if (Math.hypot(wrapDx(p.location.x, aimX, w.width), aimY - p.location.y) > PLAN_RANGE) return 'too_far';
  if (planList(ctx).length >= MAX_PLANS) return 'too_many_plans';
  const x = w.wrap(Math.floor(aimX)), y = Math.floor(aimY);
  if (y < 1 || y >= WORLD_HEIGHT - 1) return 'out_of_bounds';
  const owner = p.social.factions[0] ?? p.id;
  const plan: PlanState = { id: '', item: '', layer: 'fg', x, y, owner, by: p.id, at: ctx.now, remove: true };
  const o = back ? undefined : w.objectAt(x, y);
  const fg = back ? 0 : w.tiles.fg(x, y);
  if (o) {
    const od = ctx.content.maps.objects.get(o.def);
    if (!od || od.hardness < 0) return 'plan_unsupported';
    if (o.owner !== p.id && !p.social.factions.includes(o.owner)) return 'not_yours';
    Object.assign(plan, { layer: 'obj', item: o.def, x: o.x, y: o.y });
  } else if (fg !== 0) {
    const td = w.reg.tiles[fg]!;
    if (td.hardness < 0 || w.reg.kind[fg] === K_PLANT || w.reg.kind[fg] === K_DECOR) return 'plan_unsupported';
    if (td.minTier > REMOVE_MAX_TIER) return 'plan_too_hard';
    Object.assign(plan, { layer: 'fg', item: td.id });
  } else {
    const b = w.tiles.bg(x, y);
    if (b === 0) return 'nothing_there';
    const wd = w.reg.walls[b]!;
    if (wd.hardness < 0) return 'plan_unsupported';
    Object.assign(plan, { layer: 'bg', item: wd.id });
  }
  for (const [cx, cy] of planCells(ctx, plan)) if (planAt(ctx, cx, cy, plan.layer === 'bg')) return 'occupied';
  plan.id = newId(ctx, 'plan');
  plans(ctx)[plan.id] = plan;
  return plan;
}

/** Remove the plan(s) covering a tile: the block or object, else the back wall. Returns how many. */
export function cancelPlanAt(ctx: SimContext, x: number, y: number): number {
  const p = planAt(ctx, x, y, false) ?? planAt(ctx, x, y, true);
  if (!p) return 0;
  delete plans(ctx)[p.id];
  return 1;
}

/** The world already holds what the plan asks for (someone built it by hand). */
export function planDone(ctx: SimContext, p: PlanState): boolean {
  const w = ctx.world;
  if (p.remove) {
    if (p.layer === 'fg') return w.reg.tiles[w.tiles.fg(p.x, p.y)]?.id !== p.item;
    if (p.layer === 'bg') return w.reg.walls[w.tiles.bg(p.x, p.y)]?.id !== p.item;
    const o = w.objectAt(p.x, p.y);
    return !o || o.def !== p.item || o.x !== p.x || o.y !== p.y;
  }
  const place = ctx.content.maps.items.get(p.item)?.place;
  if (!place) return true;
  if (p.layer === 'fg') return w.reg.tiles[w.tiles.fg(p.x, p.y)]?.id === place.tile;
  if (p.layer === 'bg') return w.reg.walls[w.tiles.bg(p.x, p.y)]?.id === place.wall;
  const o = w.objectAt(p.x, p.y);
  return !!o && o.def === place.object && o.x === p.x && o.y === p.y;
}

/** Why a plan cannot be built right now (null: it can, as far as the spot goes). */
export function planError(ctx: SimContext, p: PlanState): string | null {
  const w = ctx.world;
  if (p.remove) return null;
  const place = ctx.content.maps.items.get(p.item)?.place;
  if (!place) return 'plan_unsupported';
  if (p.layer === 'fg') return canPlaceTileAt(ctx, w.reg.tileIndex.get(place.tile!) ?? 0, p.x, p.y);
  if (p.layer === 'bg') return w.tiles.bg(p.x, p.y) !== 0 ? 'occupied' : hasAttachment(ctx, p.x, p.y) ? null : 'no_attachment';
  const od = ctx.content.maps.objects.get(place.object!);
  return od ? canPlaceObject(ctx, od, p.x, p.y) : 'plan_unsupported';
}

/** Whether a settler stands close enough to work on a plan. */
export function inBuildReach(ctx: SimContext, n: NpcState, p: PlanState): boolean {
  const W = ctx.world.width;
  return planCells(ctx, p).some(([cx, cy]) => Math.abs(wrapDx(n.x, cx + 0.5, W)) <= BUILD_REACH_X && Math.abs(n.y - 1.4 - (cy + 0.5)) <= BUILD_REACH_Y);
}

/** Whether a settler's body overlaps the plan's tiles (they would build themselves in). */
export function standsInPlan(ctx: SimContext, n: NpcState, p: PlanState): boolean {
  if (p.layer === 'bg' || p.remove) return false;
  const W = ctx.world.width;
  return planCells(ctx, p).some(([cx, cy]) => {
    const dx = wrapDx(cx, n.x, W);
    return dx + 0.62 > 0 && dx - 0.62 < 1 && n.y > cy && n.y - 2.75 < cy + 1;
  });
}

/**
 * Build a plan with one of the item carried by `n`. Returns null when built (the plan is gone),
 * else why not (the plan stays).
 */
export function buildPlan(ctx: SimContext, n: NpcState, p: PlanState): string | null {
  const w = ctx.world;
  if (p.remove) return takeDown(ctx, n, p);
  const inv = getInventory(ctx, n.inventoryId);
  if (countItem(inv, p.item) <= 0) return 'no_material';
  const place = ctx.content.maps.items.get(p.item)?.place;
  if (!place) return 'plan_unsupported';
  let err: string | null;
  if (p.layer === 'fg') {
    const idx = w.reg.tileIndex.get(place.tile!) ?? 0;
    err = w.reg.solid[idx] && bodiesOverlap(ctx, p.x, p.y, p.x + 1, p.y + 1) ? 'blocked_body' : placeTile(ctx, idx, p.x, p.y);
  } else if (p.layer === 'bg') {
    err = placeWall(ctx, w.reg.wallIndex.get(place.wall!) ?? 0, p.x, p.y);
  } else {
    const od = ctx.content.maps.objects.get(place.object!);
    if (!od) return 'plan_unsupported';
    err = canPlaceObject(ctx, od, p.x, p.y);
    if (!err && od.solid === 'full' && bodiesOverlap(ctx, p.x, p.y - od.size[1] + 1, p.x + od.size[0], p.y + 1)) err = 'blocked_body';
    if (!err) placeObject(ctx, od, p.x, p.y, p.owner);
  }
  if (err) return err;
  new Transaction(ctx).remove(n.inventoryId, p.item, 1).commit();
  delete plans(ctx)[p.id];
  ctx.events.emit('plan.built', { planId: p.id, npcId: n.id, item: p.item, layer: p.layer, x: p.x, y: p.y });
  return null;
}

/**
 * Take down what a removal plan marks. The builder picks up what comes down (what does not fit
 * stays on the ground for haulers) and later hands it in at the stores. Null when done.
 */
function takeDown(ctx: SimContext, n: NpcState, p: PlanState): string | null {
  const w = ctx.world;
  const before = new Set(Object.keys(ctx.state.drops));
  if (!planDone(ctx, p)) {
    if (p.layer === 'fg') {
      if (!breakTile(ctx, p.x, p.y, { by: n.id })) return 'plan_unsupported';
    } else if (p.layer === 'bg') {
      if (!breakWall(ctx, p.x, p.y, { by: n.id })) return 'plan_unsupported';
    } else {
      const o = w.objectAt(p.x, p.y);
      if (o) removeObject(ctx, o, 'deconstructed', { by: n.id });
    }
  }
  for (const [id, d] of Object.entries(ctx.state.drops)) {
    if (before.has(id) || d.by !== n.id) continue;
    if (new Transaction(ctx).add(n.inventoryId, d.stack).commit().ok) delete ctx.state.drops[id];
  }
  delete plans(ctx)[p.id];
  ctx.events.emit('plan.built', { planId: p.id, npcId: n.id, item: p.item, layer: p.layer, x: p.x, y: p.y, removed: true });
  return null;
}

/** Plans near a point that a builder there would work on. */
export function plansNear(ctx: SimContext, x: number, y: number, r: number): PlanState[] {
  const W = ctx.world.width;
  return planList(ctx).filter((p) => Math.abs(wrapDx(x, p.x + 0.5, W)) <= r && Math.abs(p.y - y) <= r);
}

/** Materials the plans near a point still need, item → count. */
export function materialsNeeded(ctx: SimContext, x: number, y: number, r: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of plansNear(ctx, x, y, r)) if (!p.remove) out.set(p.item, (out.get(p.item) ?? 0) + 1);
  return out;
}

// ───────────── commands ─────────────

const str = S.str();
const num = S.num();

// Plans are painted by dragging: failures (an occupied tile under the brush) are not announced.
registerCommand('planPlace', {
  schema: S.obj({ type: str, item: str, x: num, y: num }),
  quiet: true,
  run: (ctx, p, c) => {
    const r = addPlan(ctx, p, c.item, c.x, c.y);
    return typeof r === 'string' ? r : { data: { planId: r.id } };
  },
});
registerCommand('planRemove', {
  schema: S.obj({ type: str, x: num, y: num, back: S.opt(S.bool()) }),
  quiet: true,
  run: (ctx, p, c) => {
    const r = addRemovalPlan(ctx, p, c.x, c.y, !!c.back);
    return typeof r === 'string' ? r : { data: { planId: r.id } };
  },
});
registerCommand('planCancel', {
  schema: S.obj({ type: str, x: num, y: num }),
  quiet: true,
  run: (ctx, _p, c) => (cancelPlanAt(ctx, Math.floor(c.x), Math.floor(c.y)) ? null : 'no_plan'),
});
registerCommand('planClear', {
  schema: S.obj({ type: str }),
  run: (ctx, p) => {
    let n = 0;
    for (const pl of planList(ctx)) if (pl.by === p.id) { delete plans(ctx)[pl.id]; n++; }
    return { data: { removed: n } };
  },
});
