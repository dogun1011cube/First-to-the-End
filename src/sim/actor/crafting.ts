/**
 * Crafting. Recipes are data; availability = technology, skills, level and discovery. Station
 * recipes need a matching workstation object within range (or, for the "water" station, water
 * nearby). Hand crafting is instant per batch (Terraria-style), atomically consuming inputs and
 * producing outputs in one inventory transaction — no duplication, no loss on failure. Unique
 * outputs (tools, weapons, armor) roll a quality from craft_quality.
 */
import { clamp } from '../../core/math';
import { notify, type SimContext } from '../context';
import type { ItemStack, ObjectState, PlayerState } from '../state';
import type { RecipeDef } from '../content/types';
import { LIQ_WATER } from '../world/constants';
import { objectsInRange } from '../world/objects';
import { stat } from './stats';
import { Transaction, getInventory, isUnique, makeStack } from './inventory';

export const STATION_RANGE = 6;

export function playerTechs(ctx: SimContext, p: PlayerState): Set<string> {
  const out = new Set<string>();
  for (const fid of p.social.factions) for (const t of ctx.state.factions[fid]?.techs ?? []) out.add(t);
  return out;
}

export function playerHasTech(ctx: SimContext, p: PlayerState, tech: string): boolean {
  return p.social.factions.some((f) => ctx.state.factions[f]?.techs.includes(tech));
}

/** Why a recipe is unavailable to this player regardless of materials/station (null = known). */
export function recipeLock(ctx: SimContext, p: PlayerState, r: RecipeDef): string | null {
  if (r.industrial) return 'industrial_only';
  if (r.hidden && !p.knowledge.recipes.includes(r.id)) return 'undiscovered';
  if (p.status.mode === 'creative') return null;
  for (const t of r.requires?.techs ?? []) if (!playerHasTech(ctx, p, t)) return `need_tech:${t}`;
  for (const s of r.requires?.skills ?? []) if (!p.skills.unlocked.includes(s)) return `need_skill:${s}`;
  if (r.requires?.level && p.progression.level < r.requires.level) return `need_level:${r.requires.level}`;
  return null;
}

/** Workstation tags available near the player (+ 'water' when standing by water). */
export function nearbyStations(ctx: SimContext, p: PlayerState): { tags: Set<string>; objects: Map<string, ObjectState> } {
  const tags = new Set<string>();
  const objects = new Map<string, ObjectState>();
  const cx = p.location.x, cy = p.location.y - 1.3;
  for (const o of objectsInRange(ctx, cx, cy, STATION_RANGE)) {
    const ws = ctx.content.fn(o.def, 'workstation');
    if (!ws) continue;
    for (const t of ws.tags) {
      tags.add(t);
      if (!objects.has(t)) objects.set(t, o);
    }
  }
  const T = ctx.world.tiles;
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  outer: for (let dy = -4; dy <= 4; dy++) for (let dx = -5; dx <= 5; dx++) {
    if (T.liq(x0 + dx, y0 + dy) > 64 && T.liqType(x0 + dx, y0 + dy) === LIQ_WATER) {
      tags.add('water');
      break outer;
    }
  }
  return { tags, objects };
}

export interface RecipeStatus {
  recipe: RecipeDef;
  lock: string | null;
  stationOk: boolean;
  materialsOk: boolean;
  maxCount: number;
}

export function recipeStatus(ctx: SimContext, p: PlayerState, r: RecipeDef, stations = nearbyStations(ctx, p).tags): RecipeStatus {
  const inv = getInventory(ctx, p.inventoryId);
  const lock = recipeLock(ctx, p, r);
  let maxCount = Infinity;
  for (const i of r.inputs) {
    let have = 0;
    for (const s of inv.slots) if (s?.item === i.item) have += s.count;
    maxCount = Math.min(maxCount, Math.floor(have / i.count));
  }
  if (!Number.isFinite(maxCount)) maxCount = 99;
  if (p.status.mode === 'creative') maxCount = 99;
  const stationOk = !r.station || stations.has(r.station) || p.status.mode === 'creative';
  return { recipe: r, lock, stationOk, materialsOk: maxCount >= 1, maxCount };
}

/** All recipes visible to the player, for the crafting UI. */
export function visibleRecipes(ctx: SimContext, p: PlayerState): RecipeStatus[] {
  const stations = nearbyStations(ctx, p).tags;
  return ctx.content.list('recipes').filter((r) => !r.industrial && (!r.hidden || p.knowledge.recipes.includes(r.id))).map((r) => recipeStatus(ctx, p, r, stations));
}

export function rollQuality(ctx: SimContext, p: PlayerState, r: RecipeDef): number {
  const rng = ctx.rng(`quality:${p.id}`);
  const base = 0.75 + stat(ctx, p, 'craft_quality', r.station ? [r.station] : ['hand']) * 0.5;
  return Math.round(clamp(base + rng.gaussian() * 0.08, 0.5, 3) * 100) / 100;
}

/** Execute a recipe atomically between inventories. */
export function executeRecipe(ctx: SimContext, r: RecipeDef, fromInv: string, toInv: string, quality: number, rngStream: string, times = 1, free = false): { ok: true; outputs: ItemStack[] } | { ok: false; error: string } {
  const tx = new Transaction(ctx);
  if (!free) for (const i of r.inputs) tx.remove(fromInv, i.item, i.count * times);
  const outputs: ItemStack[] = [];
  const rng = ctx.rng(rngStream);
  for (let n = 0; n < times; n++) {
    for (const o of [...r.outputs, ...(r.byproducts ?? [])]) {
      if (o.chance !== undefined && !rng.chance(o.chance)) continue;
      const def = ctx.content.item(o.item);
      if (isUnique(def)) for (let k = 0; k < o.count; k++) outputs.push(makeStack(ctx, o.item, 1, { quality }));
      else outputs.push(makeStack(ctx, o.item, o.count));
    }
  }
  for (const s of outputs) tx.add(toInv, s);
  const res = tx.commit();
  if (!res.ok) return { ok: false, error: res.error ?? 'failed' };
  return { ok: true, outputs };
}

/** Craft `count` batches of a recipe right now. */
export function craft(ctx: SimContext, p: PlayerState, recipeId: string, count = 1): string | null {
  const r = ctx.content.maps.recipes.get(recipeId);
  if (!r) return 'unknown_recipe';
  const st = recipeStatus(ctx, p, r);
  if (st.lock) return st.lock;
  if (!st.stationOk) return `need_station:${r.station}`;
  const n = Math.max(1, Math.min(count, st.maxCount, 99));
  if (st.maxCount < 1) return 'missing_items';
  const quality = rollQuality(ctx, p, r);
  const res = executeRecipe(ctx, r, p.inventoryId, p.inventoryId, quality, `craft:${p.id}`, n, p.status.mode === 'creative');
  if (!res.ok) return res.error;
  ctx.events.emit('item.crafted', { actor: p.id, recipe: r.id, outputs: res.outputs, quality, station: r.station });
  void notify;
  return null;
}
