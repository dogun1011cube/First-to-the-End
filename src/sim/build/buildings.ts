/**
 * SYSTEM 15 — Building functionality, construction progress, maintenance and destruction.
 *
 * Functions come from building data. This module implements the generic, player-facing ones:
 * construction (build action), repair, dismantle, fuel-burning heat sources, storage containers,
 * doors, beds (respawn), farm plots (growth from fertility, water, season, sunlight) and
 * maintenance decay. Industrial functions (generators, producers, extractors) live in industry/,
 * research in research/, markets in economy/ and housing/admin in society/.
 */
import { clamp } from '../../core/math';
import { newId, notify, type SimContext } from '../context';
import type { ItemStack, PlayerState, StructureState } from '../state';
import { DAY } from '../state';
import { bumpStructures, distanceToStructure, getSite, groundHeight, regionIndex, terrainOf } from '../world/site';
import { siteWeather, seasonOf, sunlight, WEATHER } from '../world/weather';
import { stat } from '../actor/stats';
import { wear } from '../actor/equipment';
import { Transaction, getInventory, hasItems, makeStack } from '../actor/inventory';
import { registerAction, parseTarget, INTERACT_RANGE } from '../actor/actions';
import { canModify, hasHammer } from './placement';
import { settleStructures } from './structural';
import { ext } from '../context';

export function getStructure(ctx: SimContext, siteId: string, id: string): StructureState | undefined {
  return ctx.state.sites[siteId]?.structures[id];
}

function structureTarget(ctx: SimContext, p: PlayerState, target: string): StructureState | string {
  const t = parseTarget(target);
  if (t.type !== 'structure') return 'bad_target';
  const s = getStructure(ctx, p.location.siteId, t.id);
  if (!s) return 'no_structure';
  if (distanceToStructure(ctx, s, p.location.x, p.location.z) > INTERACT_RANGE + 0.5) return 'too_far';
  return s;
}

/** Mark a site for structural recomputation at the next medium tick. */
export function markStructuralDirty(ctx: SimContext, siteId: string): void {
  const d = ext(ctx, 'structuralDirty', () => ({}) as Record<string, boolean>);
  d[siteId] = true;
}

/** Drop items as ground items around a point (used by destruction, death, overflow). */
export function dropItems(ctx: SimContext, siteId: string, x: number, z: number, stacks: ItemStack[]): string[] {
  const site = getSite(ctx, siteId);
  const ids: string[] = [];
  const rng = ctx.rng(`drop:${siteId}`);
  for (const st of stacks) {
    if (!st || st.count <= 0) continue;
    const id = newId(ctx, 'g');
    const gx = x + rng.range(-1, 1), gz = z + rng.range(-1, 1);
    site.groundItems[id] = { id, stack: { ...st }, x: gx, y: groundHeight(ctx, siteId, gx, gz) + 0.15, z: gz, t: ctx.now };
    ids.push(id);
  }
  return ids;
}

/** Remove a structure; contents and a share of its materials drop on the ground. */
export function destroyStructure(ctx: SimContext, s: StructureState, cause: string, materialShare = 0.25): void {
  const site = getSite(ctx, s.siteId);
  if (!site.structures[s.id]) return;
  const def = ctx.content.building(s.def);
  const drops: ItemStack[] = [];
  if (s.inventoryId) {
    const inv = ctx.state.inventories[s.inventoryId];
    for (const st of inv?.slots ?? []) if (st) drops.push(st);
    delete ctx.state.inventories[s.inventoryId];
  }
  const share = materialShare * s.built * clamp(s.hp / def.hp, 0.2, 1);
  for (const c of def.cost) {
    const n = Math.floor(c.count * share);
    if (n > 0) drops.push(makeStack(ctx, c.item, n));
  }
  delete site.structures[s.id];
  bumpStructures(ctx, s.siteId);
  dropItems(ctx, s.siteId, s.x, s.z, drops);
  markStructuralDirty(ctx, s.siteId);
  ctx.events.emit('structure.destroyed', { structureId: s.id, def: s.def, siteId: s.siteId, cause, owner: s.owner });
}

export function damageStructure(ctx: SimContext, s: StructureState, amount: number, cause: string): void {
  if (amount <= 0) return;
  s.hp -= amount;
  ctx.events.emit('structure.damaged', { structureId: s.id, amount, cause });
  if (s.hp <= 0) destroyStructure(ctx, s, cause, 0.15);
  else markStructuralDirty(ctx, s.siteId);
}

// ───────────── construction ─────────────

export function buildRate(ctx: SimContext, p: PlayerState, s: StructureState): number {
  const def = ctx.content.building(s.def);
  return stat(ctx, p, 'build_speed', [def.material === 'stone' || def.material === 'brick' || def.material === 'concrete' ? 'stone' : 'wood']) / Math.max(0.5, def.buildTime);
}

registerAction({
  kind: 'build',
  begin(ctx, p, target) {
    const s = structureTarget(ctx, p, target);
    if (typeof s === 'string') return s;
    if (s.built >= 1) return 'already_built';
    if (!canModify(ctx, p, s)) return 'not_permitted';
    if (!hasHammer(ctx, p) && p.status.mode !== 'creative') return 'need_hammer';
    return { duration: (1 - s.built) / buildRate(ctx, p, s) };
  },
  tick(ctx, p, a, dt) {
    const s = structureTarget(ctx, p, a.target);
    if (typeof s === 'string') return s;
    const def = ctx.content.building(s.def);
    const before = s.built;
    s.built = Math.min(1, s.built + buildRate(ctx, p, s) * dt);
    s.hp = Math.min(def.hp, s.hp + def.hp * 0.9 * (s.built - before));
    p.vitals.stamina = Math.max(0, p.vitals.stamina - 1.2 * dt);
    if (Math.floor(before * 10) !== Math.floor(s.built * 10)) wear(ctx, p, 'mainhand', 0.5 * stat(ctx, p, 'tool_wear'));
    a.progress = s.built >= 1 ? 1 : Math.min(0.999, a.progress);
    return null;
  },
  complete(ctx, p, a) {
    const s = structureTarget(ctx, p, a.target);
    if (typeof s === 'string') return s;
    const def = ctx.content.building(s.def);
    s.built = 1;
    s.hp = Math.max(s.hp, def.hp * 0.999);
    bumpStructures(ctx, s.siteId);
    markStructuralDirty(ctx, s.siteId);
    ctx.events.emit('structure.built', { structureId: s.id, def: s.def, siteId: s.siteId, owner: p.id });
    return 'done';
  },
});

export function repairCostFor(ctx: SimContext, s: StructureState): Array<{ item: string; count: number }> {
  const def = ctx.content.building(s.def);
  const missing = 1 - Math.min(s.hp / def.hp, s.condition);
  return def.cost.map((c) => ({ item: c.item, count: Math.max(1, Math.ceil(c.count * 0.3 * missing)) }));
}

registerAction({
  kind: 'repair',
  begin(ctx, p, target) {
    const s = structureTarget(ctx, p, target);
    if (typeof s === 'string') return s;
    const def = ctx.content.building(s.def);
    if (s.built < 1) return 'not_built';
    if (s.hp >= def.hp - 0.01 && s.condition >= 0.999) return 'not_damaged';
    if (!hasHammer(ctx, p)) return 'need_hammer';
    if (!hasItems(getInventory(ctx, p.inventoryId), repairCostFor(ctx, s))) return 'missing_items';
    return { duration: Math.max(1.5, def.buildTime * 0.3) / stat(ctx, p, 'build_speed') };
  },
  complete(ctx, p, a) {
    const s = structureTarget(ctx, p, a.target);
    if (typeof s === 'string') return s;
    const def = ctx.content.building(s.def);
    const tx = new Transaction(ctx);
    for (const c of repairCostFor(ctx, s)) tx.remove(p.inventoryId, c.item, c.count);
    const r = tx.commit();
    if (!r.ok) return r.error ?? 'missing_items';
    s.hp = def.hp;
    s.condition = 1;
    wear(ctx, p, 'mainhand', 1);
    markStructuralDirty(ctx, s.siteId);
    return 'done';
  },
});

registerAction({
  kind: 'dismantle',
  begin(ctx, p, target) {
    const s = structureTarget(ctx, p, target);
    if (typeof s === 'string') return s;
    if (!canModify(ctx, p, s)) return 'not_permitted';
    return { duration: 1.5 };
  },
  complete(ctx, p, a) {
    const s = structureTarget(ctx, p, a.target);
    if (typeof s === 'string') return s;
    const def = ctx.content.building(s.def);
    // Refund half of the materials (scaled by progress and condition) to the player; contents too.
    // Unfinished scaffolds return 90% (little work invested); finished pieces 50% × condition.
    const share = s.built < 1 ? 0.9 : 0.5 * s.condition;
    const refund = def.cost.map((c) => ({ item: c.item, count: Math.floor(c.count * share) })).filter((c) => c.count > 0);
    const contents = s.inventoryId ? (ctx.state.inventories[s.inventoryId]?.slots.filter((x): x is ItemStack => !!x) ?? []) : [];
    const tx = new Transaction(ctx);
    for (const c of refund) tx.add(p.inventoryId, makeStack(ctx, c.item, c.count));
    for (const c of contents) tx.add(p.inventoryId, c);
    const r = tx.commit();
    if (!r.ok) {
      // Inventory full: drop everything instead of losing it.
      dropItems(ctx, s.siteId, s.x, s.z, [...refund.map((c) => makeStack(ctx, c.item, c.count)), ...contents]);
    }
    if (s.inventoryId) delete ctx.state.inventories[s.inventoryId];
    const site = getSite(ctx, s.siteId);
    delete site.structures[s.id];
    bumpStructures(ctx, s.siteId);
    markStructuralDirty(ctx, s.siteId);
    ctx.events.emit('structure.destroyed', { structureId: s.id, def: s.def, siteId: s.siteId, cause: 'dismantled', owner: s.owner });
    return 'done';
  },
});

// ───────────── instant interactions ─────────────

/** Add one fuel item to a fuel-burning structure (campfire, generator buffers use storage). */
export function addFuel(ctx: SimContext, p: PlayerState, s: StructureState, count = 1): string | null {
  const heat = ctx.content.fn(s.def, 'heat');
  if (!heat?.fuel) return 'no_fuel_slot';
  if (s.built < 1) return 'not_built';
  if (distanceToStructure(ctx, s, p.location.x, p.location.z) > INTERACT_RANGE + 0.5) return 'too_far';
  const r = new Transaction(ctx).remove(p.inventoryId, heat.fuel, count).commit();
  if (!r.ok) return r.error ?? 'missing_items';
  const perItem = 60 / Math.max(0.001, heat.burnRate ?? 0.25);
  s.state.fuel = Math.min(perItem * 20, Number(s.state.fuel ?? 0) + perItem * count);
  return null;
}

export function toggleDoor(ctx: SimContext, p: PlayerState, s: StructureState): string | null {
  if (!ctx.content.fn(s.def, 'door')) return 'not_a_door';
  if (distanceToStructure(ctx, s, p.location.x, p.location.z) > INTERACT_RANGE + 0.5) return 'too_far';
  if (!canModify(ctx, p, s) && s.state.locked) return 'locked';
  s.state.open = !s.state.open;
  bumpStructures(ctx, s.siteId);
  return null;
}

export function setRespawn(ctx: SimContext, p: PlayerState, s: StructureState): string | null {
  if (!ctx.content.fn(s.def, 'bed')) return 'not_a_bed';
  if (s.built < 1) return 'not_built';
  if (!canModify(ctx, p, s)) return 'not_permitted';
  p.status.respawn = { siteId: s.siteId, x: s.x, y: s.y, z: s.z };
  notify(ctx, p.id, 'msg.respawnSet', {}, 'good');
  return null;
}

registerAction({
  kind: 'sleep',
  begin(ctx, p, target) {
    const s = structureTarget(ctx, p, target);
    if (typeof s === 'string') return s;
    if (!ctx.content.fn(s.def, 'bed') || s.built < 1) return 'not_a_bed';
    if (p.vitals.fatigue < 10) return 'not_tired';
    return { duration: Number.POSITIVE_INFINITY };
  },
  complete() {
    return 'done';
  },
});

// ───────────── farming ─────────────

export const CROPS: Record<string, { seed: string; growDays: number; yields: Array<{ item: string; count: number }>; minTemp: number }> = {
  grain: { seed: 'grain_seeds', growDays: 3, yields: [{ item: 'grain', count: 6 }, { item: 'grain_seeds', count: 2 }], minTemp: 4 },
  potato: { seed: 'potato_seeds', growDays: 4, yields: [{ item: 'potato', count: 5 }, { item: 'potato_seeds', count: 2 }], minTemp: 3 },
};

export function plantCrop(ctx: SimContext, p: PlayerState, s: StructureState, crop: string): string | null {
  const farm = ctx.content.fn(s.def, 'farm');
  const c = CROPS[crop];
  if (!farm || !c || !farm.crops.includes(crop)) return 'cannot_plant';
  if (s.built < 1) return 'not_built';
  if (s.state.crop) return 'occupied';
  if (distanceToStructure(ctx, s, p.location.x, p.location.z) > INTERACT_RANGE + 0.5) return 'too_far';
  const r = new Transaction(ctx).remove(p.inventoryId, c.seed, 2).commit();
  if (!r.ok) return r.error ?? 'missing_items';
  s.state.crop = crop;
  s.state.growth = 0;
  s.state.plantedAt = ctx.now;
  return null;
}

export function farmGrowthRate(ctx: SimContext, s: StructureState): { rate: number; factors: Record<string, number> } {
  const crop = CROPS[String(s.state.crop ?? '')];
  if (!crop) return { rate: 0, factors: {} };
  const site = getSite(ctx, s.siteId);
  const t = terrainOf(ctx, s.siteId);
  const biome = ctx.content.biome(t.biome(s.x, s.z));
  const region = site.regions[regionIndex(site, s.x, s.z)];
  const fertility = clamp(biome.fertility * 0.6 + (region?.soil ?? 0.5) * 0.6, 0.05, 1.2);
  const w = siteWeather(ctx, s.siteId);
  const nearWater = Object.values(site.structures).some((o) => o.built >= 1 && ctx.content.fn(o.def, 'water') && Math.hypot(o.x - s.x, o.z - s.z) < 24);
  const water = clamp(0.35 + (WEATHER[w.kind].precip > 0 ? 0.5 : 0) + w.rainToday * 0.3 + (nearWater ? 0.6 : 0), 0, 1);
  const { season } = seasonOf(ctx.now);
  const seasonF = [1, 1.15, 0.8, 0.25][season]!;
  const light = 0.4 + 0.6 * Math.max(0.2, sunlight(ctx, s.siteId));
  const pollution = clamp(1 - (region?.pollution ?? 0) / 200, 0.2, 1);
  const factors = { fertility, water, season: seasonF, light, pollution };
  return { rate: (fertility * water * seasonF * light * pollution) / (crop.growDays * DAY), factors };
}

export function harvestCrop(ctx: SimContext, p: PlayerState, s: StructureState): string | null {
  const crop = CROPS[String(s.state.crop ?? '')];
  if (!crop) return 'nothing_planted';
  if (Number(s.state.growth ?? 0) < 1) return 'not_ready';
  if (distanceToStructure(ctx, s, p.location.x, p.location.z) > INTERACT_RANGE + 0.5) return 'too_far';
  const site = getSite(ctx, s.siteId);
  const region = site.regions[regionIndex(site, s.x, s.z)];
  const mult = stat(ctx, p, 'gather_yield', ['farming']) * (0.6 + (region?.soil ?? 0.5) * 0.6);
  const tx = new Transaction(ctx);
  const items: ItemStack[] = [];
  for (const y of crop.yields) {
    const n = Math.max(1, Math.round(y.count * mult));
    const st = makeStack(ctx, y.item, n);
    items.push(st);
    tx.add(p.inventoryId, st);
  }
  const r = tx.commit();
  if (!r.ok) return r.error ?? 'inventory_full';
  delete s.state.crop;
  s.state.growth = 0;
  if (region) region.soil = Math.max(0.1, region.soil - 0.01);
  ctx.events.emit('resource.gathered', { playerId: p.id, siteId: s.siteId, nodeId: s.id, node: 'farm', items, x: s.x, z: s.z, depleted: false });
  return null;
}

// ───────────── periodic updates ─────────────

/** Fast-tier: burning fuel. */
export function updateFuel(ctx: SimContext, dt: number): void {
  for (const site of Object.values(ctx.state.sites)) {
    for (const s of Object.values(site.structures)) {
      const f = Number(s.state.fuel ?? 0);
      if (f <= 0) continue;
      const heat = ctx.content.fn(s.def, 'heat');
      if (!heat?.fuel) continue;
      const raining = WEATHER[siteWeather(ctx, site.id).kind].precip > 0.8;
      s.state.fuel = Math.max(0, f - dt * (raining ? 1.6 : 1));
    }
  }
}

/** Medium-tier: crop growth, maintenance decay, structural settling. */
export function updateBuildings(ctx: SimContext, dt: number): void {
  const dirty = ext(ctx, 'structuralDirty', () => ({}) as Record<string, boolean>);
  for (const site of Object.values(ctx.state.sites)) {
    const wet = WEATHER[siteWeather(ctx, site.id).kind].precip > 0;
    for (const s of Object.values(site.structures)) {
      if (s.built < 1) continue;
      const def = ctx.content.building(s.def);
      if (s.state.crop) {
        const { rate } = farmGrowthRate(ctx, s);
        s.state.growth = Math.min(1, Number(s.state.growth ?? 0) + rate * dt);
      }
      if (def.maintenance) {
        const m = def.material === 'wood' && wet ? 1.5 : 1;
        s.condition = Math.max(0, s.condition - (def.maintenance.decayPerDay / 100) * m * (dt / DAY));
        if (s.condition < 0.25) {
          s.hp -= def.hp * 0.02 * (dt / DAY);
          if (s.hp <= 0) {
            destroyStructure(ctx, s, 'decay', 0.1);
            continue;
          }
          dirty[site.id] = true;
        }
      }
    }
  }
  for (const siteId of Object.keys(dirty)) {
    if (!dirty[siteId] || !ctx.state.sites[siteId]) continue;
    dirty[siteId] = false;
    settleStructures(ctx, siteId, (s, cause) => {
      destroyStructure(ctx, s, cause, 0.3);
      for (const p of Object.values(ctx.state.players)) if (p.location.siteId === siteId && Math.hypot(p.location.x - s.x, p.location.z - s.z) < 20) notify(ctx, p.id, 'msg.collapse', { def: s.def, cause }, 'warn');
    });
    dirty[siteId] = false; // settle already iterated to a stable state
  }
}
