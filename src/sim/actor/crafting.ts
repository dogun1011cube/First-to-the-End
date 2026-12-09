/**
 * SYSTEM 18 — Crafting and fabrication.
 *
 * Recipes are data. Availability = technology (faction techs), skills, level and discovery
 * (hidden recipes must be known). Station recipes need a completed, powered workstation with the
 * matching tag within reach. Inputs are verified at start and consumed atomically at completion
 * together with outputs (no duplication, no loss on failure). Quality of unique outputs depends on
 * craft_quality, station quality and randomness. Industrial recipes run only in machines.
 */
import { clamp } from '../../core/math';
import type { SimContext } from '../context';
import type { ItemStack, PlayerState, StructureState } from '../state';
import type { RecipeDef } from '../content/types';
import { structuresNear } from '../world/site';
import { stat } from './stats';
import { Transaction, getInventory, hasItems, isUnique, makeStack } from './inventory';
import { registerAction } from './actions';
import { notify } from '../context';

export const STATION_RANGE = 4;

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
  for (const t of r.requires?.techs ?? []) if (!playerHasTech(ctx, p, t)) return `need_tech:${t}`;
  for (const s of r.requires?.skills ?? []) if (!p.skills.unlocked.includes(s)) return `need_skill:${s}`;
  if (r.requires?.level && p.progression.level < r.requires.level) return `need_level:${r.requires.level}`;
  return null;
}

export function isStationUsable(ctx: SimContext, s: StructureState): boolean {
  if (s.built < 1) return false;
  const def = ctx.content.building(s.def);
  if (def.power?.consume && s.state.powered === false) return false;
  if (s.condition <= 0.05) return false;
  const heat = ctx.content.fn(s.def, 'heat');
  if (heat?.fuel && !(Number(s.state.fuel ?? 0) > 0)) return false; // fire must be lit
  return true;
}

/** Find a usable workstation with the given tag near the player. */
export function findStation(ctx: SimContext, p: PlayerState, tag: string): StructureState | null {
  let best: StructureState | null = null;
  let bestD = Infinity;
  for (const s of structuresNear(ctx, p.location.siteId, p.location.x, p.location.z, STATION_RANGE)) {
    const ws = ctx.content.fn(s.def, 'workstation');
    if (!ws || !ws.tags.includes(tag) || !isStationUsable(ctx, s)) continue;
    const d = Math.hypot(s.x - p.location.x, s.z - p.location.z);
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}

export interface RecipeStatus {
  recipe: RecipeDef;
  lock: string | null;
  station: StructureState | null;
  stationOk: boolean;
  materialsOk: boolean;
  maxCount: number;
}

export function recipeStatus(ctx: SimContext, p: PlayerState, r: RecipeDef): RecipeStatus {
  const inv = getInventory(ctx, p.inventoryId);
  const lock = recipeLock(ctx, p, r);
  const station = r.station ? findStation(ctx, p, r.station) : null;
  let maxCount = Infinity;
  for (const i of r.inputs) {
    let have = 0;
    for (const s of inv.slots) if (s?.item === i.item) have += s.count;
    maxCount = Math.min(maxCount, Math.floor(have / i.count));
  }
  if (!Number.isFinite(maxCount)) maxCount = 99;
  return { recipe: r, lock, station, stationOk: !r.station || !!station, materialsOk: maxCount >= 1, maxCount };
}

/** All recipes visible to the player (unlocked or with a discoverable lock), for the crafting UI. */
export function visibleRecipes(ctx: SimContext, p: PlayerState): RecipeStatus[] {
  return ctx.content.list('recipes').filter((r) => !r.industrial && (!r.hidden || p.knowledge.recipes.includes(r.id))).map((r) => recipeStatus(ctx, p, r));
}

export function craftDuration(ctx: SimContext, p: PlayerState, r: RecipeDef, station: StructureState | null): number {
  const ws = station ? ctx.content.fn(station.def, 'workstation') : undefined;
  const ctxTags = r.station ? [r.station] : ['hand'];
  return r.time / Math.max(0.05, stat(ctx, p, 'craft_speed', ctxTags) * (ws?.speed ?? 1) * (station ? 0.5 + 0.5 * station.condition : 1));
}

export function rollQuality(ctx: SimContext, p: PlayerState, r: RecipeDef, station: StructureState | null): number {
  const rng = ctx.rng(`quality:${p.id}`);
  const base = 0.75 + stat(ctx, p, 'craft_quality', r.station ? [r.station] : ['hand']) * 0.5;
  const cond = station ? 0.9 + station.condition * 0.1 : 1;
  return Math.round(clamp((base + rng.gaussian() * 0.08) * cond, 0.5, 3) * 100) / 100;
}

/** Execute a recipe atomically between inventories. Returns produced stacks or an error. */
export function executeRecipe(ctx: SimContext, r: RecipeDef, fromInv: string, toInv: string, quality: number, rngStream: string): { ok: true; outputs: ItemStack[] } | { ok: false; error: string } {
  const tx = new Transaction(ctx);
  for (const i of r.inputs) tx.remove(fromInv, i.item, i.count);
  const outputs: ItemStack[] = [];
  const rng = ctx.rng(rngStream);
  for (const o of [...r.outputs, ...(r.byproducts ?? [])]) {
    if (o.chance !== undefined && !rng.chance(o.chance)) continue;
    const def = ctx.content.item(o.item);
    if (isUnique(def)) for (let n = 0; n < o.count; n++) outputs.push(makeStack(ctx, o.item, 1, { quality }));
    else outputs.push(makeStack(ctx, o.item, o.count));
  }
  for (const s of outputs) tx.add(toInv, s);
  const res = tx.commit();
  if (!res.ok) return { ok: false, error: res.error ?? 'failed' };
  return { ok: true, outputs };
}

registerAction({
  kind: 'craft',
  begin(ctx, p, target, data) {
    const r = ctx.content.maps.recipes.get(target.replace(/^recipe:/, ''));
    if (!r) return 'unknown_recipe';
    const remaining = Number(data.remaining ?? data.count ?? 1);
    if (remaining <= 0) return 'done';
    const st = recipeStatus(ctx, p, r);
    if (st.lock) return st.lock;
    if (!st.stationOk) return `need_station:${r.station}`;
    if (!hasItems(getInventory(ctx, p.inventoryId), r.inputs)) return 'missing_items';
    return { duration: craftDuration(ctx, p, r, st.station), data: { remaining, station: st.station?.id ?? '' } };
  },
  complete(ctx, p, a) {
    const r = ctx.content.maps.recipes.get(a.target.replace(/^recipe:/, ''));
    if (!r) return 'unknown_recipe';
    const st = recipeStatus(ctx, p, r);
    if (st.lock) return st.lock;
    if (!st.stationOk) return `need_station:${r.station}`;
    const quality = rollQuality(ctx, p, r, st.station);
    const res = executeRecipe(ctx, r, p.inventoryId, p.inventoryId, quality, `craft:${p.id}`);
    if (!res.ok) {
      notify(ctx, p.id, `err.${res.error}`, {}, 'warn');
      return res.error;
    }
    if (st.station) st.station.condition = Math.max(0, st.station.condition - 0.002);
    ctx.events.emit('item.crafted', { actor: p.id, recipe: r.id, outputs: res.outputs, quality, station: st.station?.def });
    a.data.remaining = Number(a.data.remaining ?? 1) - 1;
    return Number(a.data.remaining) > 0 ? 'repeat' : 'done';
  },
});
