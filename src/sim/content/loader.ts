/**
 * SYSTEM 94 (foundation) — content registry and mod loading.
 *
 * Mods are loaded in dependency order. Every entry is schema-validated, then the merged database is
 * cross-reference validated (recipes reference real items, skill/tech graphs are acyclic, ...).
 * A mod with errors is rejected as a whole and the rest of the game keeps working (safe loading).
 */
import { validate } from '../../core/schema';
import { satisfies } from '../../core/semver';
import { CONTENT_SCHEMAS, MANIFEST_SCHEMA } from './schemas';
import {
  CONTENT_KINDS, type AttributeDef, type BiomeDef, type BuildingDef, type BuildingFunction, type ContentKind, type ContentPack,
  type DamageTypeDef, type EffectDef, type ItemDef, type MaterialDef, type ModManifest, type ModPack, type NodeDef,
  type RecipeDef, type SkillDef, type SpeciesArchetypeDef, type StatDef, type TechDef, type EquipmentSetDef, type BackgroundDef,
} from './types';

export const GAME_VERSION = '0.1.0';

type KindMap = {
  attributes: AttributeDef; stats: StatDef; damageTypes: DamageTypeDef; materials: MaterialDef; items: ItemDef;
  recipes: RecipeDef; buildings: BuildingDef; nodes: NodeDef; biomes: BiomeDef; skills: SkillDef; techs: TechDef;
  effects: EffectDef; species: SpeciesArchetypeDef; sets: EquipmentSetDef; backgrounds: BackgroundDef;
};

export interface LoadReport {
  loaded: ModManifest[];
  rejected: Array<{ id: string; errors: string[] }>;
  warnings: string[];
  overrides: string[];
}

export class ContentDB {
  readonly maps: { [K in ContentKind]: Map<string, KindMap[K]> } = {
    attributes: new Map(), stats: new Map(), damageTypes: new Map(), materials: new Map(), items: new Map(), recipes: new Map(),
    buildings: new Map(), nodes: new Map(), biomes: new Map(), skills: new Map(), techs: new Map(), effects: new Map(), species: new Map(),
    sets: new Map(), backgrounds: new Map(),
  };
  /** Recipes and buildings gated by each tech (derived from their `requires.techs`). */
  readonly techUnlocks = new Map<string, { recipes: string[]; buildings: string[] }>();
  readonly mods: ModManifest[] = [];
  /** Recipe ids grouped by workstation tag ('' = hand crafting). */
  readonly recipesByStation = new Map<string, string[]>();
  /** Recipes producing each item id (for analytics, logistics and AI planning). */
  readonly recipesProducing = new Map<string, string[]>();

  item(id: string): ItemDef {
    const d = this.maps.items.get(id);
    if (!d) throw new Error(`Unknown item: ${id}`);
    return d;
  }
  building(id: string): BuildingDef {
    const d = this.maps.buildings.get(id);
    if (!d) throw new Error(`Unknown building: ${id}`);
    return d;
  }
  recipe(id: string): RecipeDef {
    const d = this.maps.recipes.get(id);
    if (!d) throw new Error(`Unknown recipe: ${id}`);
    return d;
  }
  node(id: string): NodeDef {
    const d = this.maps.nodes.get(id);
    if (!d) throw new Error(`Unknown node: ${id}`);
    return d;
  }
  material(id: string): MaterialDef {
    const d = this.maps.materials.get(id);
    if (!d) throw new Error(`Unknown material: ${id}`);
    return d;
  }
  effect(id: string): EffectDef | undefined {
    return this.maps.effects.get(id);
  }
  skill(id: string): SkillDef | undefined {
    return this.maps.skills.get(id);
  }
  tech(id: string): TechDef | undefined {
    return this.maps.techs.get(id);
  }
  biome(id: string): BiomeDef {
    const d = this.maps.biomes.get(id);
    if (!d) throw new Error(`Unknown biome: ${id}`);
    return d;
  }
  functionsOf(buildingId: string): BuildingFunction[] {
    return this.maps.buildings.get(buildingId)?.functions ?? [];
  }
  fn<T extends BuildingFunction['type']>(buildingId: string, type: T): Extract<BuildingFunction, { type: T }> | undefined {
    return this.functionsOf(buildingId).find((f) => f.type === type) as Extract<BuildingFunction, { type: T }> | undefined;
  }
  list<K extends ContentKind>(kind: K): KindMap[K][] {
    return [...this.maps[kind].values()] as KindMap[K][];
  }

  rebuildIndexes(): void {
    this.recipesByStation.clear();
    this.recipesProducing.clear();
    this.techUnlocks.clear();
    const tu = (t: string) => {
      let e = this.techUnlocks.get(t);
      if (!e) this.techUnlocks.set(t, (e = { recipes: [], buildings: [] }));
      return e;
    };
    for (const r of this.maps.recipes.values()) for (const t of r.requires?.techs ?? []) tu(t).recipes.push(r.id);
    for (const b of this.maps.buildings.values()) for (const t of b.requires?.techs ?? []) tu(t).buildings.push(b.id);
    for (const t of this.maps.techs.values()) {
      for (const r of t.unlocks.recipes ?? []) if (!tu(t.id).recipes.includes(r)) tu(t.id).recipes.push(r);
      for (const b of t.unlocks.buildings ?? []) if (!tu(t.id).buildings.includes(b)) tu(t.id).buildings.push(b);
    }
    for (const r of this.maps.recipes.values()) {
      const key = r.station ?? '';
      const l = this.recipesByStation.get(key) ?? [];
      l.push(r.id);
      this.recipesByStation.set(key, l);
      for (const o of r.outputs) {
        const p = this.recipesProducing.get(o.item) ?? [];
        p.push(r.id);
        this.recipesProducing.set(o.item, p);
      }
    }
  }
}

/** Order mods so dependencies load first. Returns order and errors for missing/cyclic deps. */
export function resolveModOrder(mods: ModPack[]): { order: ModPack[]; errors: Array<{ id: string; error: string }> } {
  const byId = new Map(mods.map((m) => [m.manifest.id, m] as const));
  const errors: Array<{ id: string; error: string }> = [];
  const state = new Map<string, number>();
  const order: ModPack[] = [];
  const bad = new Set<string>();
  const visit = (m: ModPack, stack: string[]): boolean => {
    const id = m.manifest.id;
    if (state.get(id) === 2) return !bad.has(id);
    if (state.get(id) === 1) {
      errors.push({ id, error: `dependency cycle: ${[...stack, id].join(' -> ')}` });
      bad.add(id);
      return false;
    }
    state.set(id, 1);
    let ok = true;
    for (const [dep, range] of Object.entries(m.manifest.dependencies ?? {})) {
      const d = byId.get(dep);
      if (!d) {
        errors.push({ id, error: `missing dependency ${dep}@${range}` });
        ok = false;
        continue;
      }
      if (!satisfies(d.manifest.version, range)) {
        errors.push({ id, error: `dependency ${dep}@${d.manifest.version} does not satisfy ${range}` });
        ok = false;
      }
      if (!visit(d, [...stack, id])) ok = false;
    }
    state.set(id, 2);
    if (ok) order.push(m);
    else bad.add(id);
    return ok;
  };
  for (const m of mods) visit(m, []);
  return { order, errors };
}

/** Detect cycles in a prerequisite graph. Returns the first cycle path found, or null. */
export function findCycle(nodes: Array<{ id: string; prerequisites: string[] }>): string[] | null {
  const map = new Map(nodes.map((n) => [n.id, n.prerequisites] as const));
  const state = new Map<string, number>();
  let found: string[] | null = null;
  const visit = (id: string, path: string[]): void => {
    if (found) return;
    const s = state.get(id) ?? 0;
    if (s === 2) return;
    if (s === 1) {
      found = [...path.slice(path.indexOf(id)), id];
      return;
    }
    state.set(id, 1);
    for (const p of map.get(id) ?? []) if (map.has(p)) visit(p, [...path, id]);
    state.set(id, 2);
  };
  for (const n of nodes) visit(n.id, []);
  return found;
}

function crossValidate(db: ContentDB): string[] {
  const e: string[] = [];
  const hasItem = (id: string) => db.maps.items.has(id);
  for (const it of db.maps.items.values()) {
    if (it.material && !db.maps.materials.has(it.material)) e.push(`item ${it.id}: unknown material ${it.material}`);
    if (it.placeable && !db.maps.buildings.has(it.placeable)) e.push(`item ${it.id}: unknown building ${it.placeable}`);
    if (it.weapon?.ammo && !hasItem(it.weapon.ammo)) e.push(`item ${it.id}: unknown ammo ${it.weapon.ammo}`);
    for (const c of it.consumable?.effects ?? []) {
      if (c.type === 'effect' && !db.maps.effects.has(c.id)) e.push(`item ${it.id}: unknown effect ${c.id}`);
    }
    for (const oh of it.weapon?.onHit ?? []) if (!db.maps.effects.has(oh.effect)) e.push(`item ${it.id}: unknown onHit effect ${oh.effect}`);
    for (const d of Object.keys(it.weapon?.damage ?? {})) if (!db.maps.damageTypes.has(d)) e.push(`item ${it.id}: unknown damage type ${d}`);
  }
  for (const r of db.maps.recipes.values()) {
    for (const s of [...r.inputs, ...r.outputs, ...(r.byproducts ?? [])]) if (!hasItem(s.item)) e.push(`recipe ${r.id}: unknown item ${s.item}`);
    for (const s of r.requires?.skills ?? []) if (!db.maps.skills.has(s)) e.push(`recipe ${r.id}: unknown skill ${s}`);
    for (const t of r.requires?.techs ?? []) if (!db.maps.techs.has(t)) e.push(`recipe ${r.id}: unknown tech ${t}`);
  }
  for (const b of db.maps.buildings.values()) {
    if (!db.maps.materials.has(b.material)) e.push(`building ${b.id}: unknown material ${b.material}`);
    for (const s of b.cost) if (!hasItem(s.item)) e.push(`building ${b.id}: unknown cost item ${s.item}`);
    for (const f of b.functions ?? []) {
      if (f.type === 'producer') for (const r of f.recipes) if (!db.maps.recipes.has(r)) e.push(`building ${b.id}: unknown producer recipe ${r}`);
      if ((f.type === 'generator' || f.type === 'heat') && f.fuel && !hasItem(f.fuel)) e.push(`building ${b.id}: unknown fuel ${f.fuel}`);
      if (f.type === 'farm') for (const c of f.crops) if (!hasItem(c)) e.push(`building ${b.id}: unknown crop ${c}`);
    }
    for (const t of b.requires?.techs ?? []) if (!db.maps.techs.has(t)) e.push(`building ${b.id}: unknown tech ${t}`);
    for (const s of b.requires?.skills ?? []) if (!db.maps.skills.has(s)) e.push(`building ${b.id}: unknown skill ${s}`);
  }
  for (const m of db.maps.materials.values()) if (m.recycle && !hasItem(m.recycle.into)) e.push(`material ${m.id}: unknown recycle item ${m.recycle.into}`);
  for (const n of db.maps.nodes.values()) for (const y of n.yields) if (!hasItem(y.item)) e.push(`node ${n.id}: unknown yield ${y.item}`);
  for (const b of db.maps.biomes.values()) {
    for (const n of b.nodes) if (!db.maps.nodes.has(n.node)) e.push(`biome ${b.id}: unknown node ${n.node}`);
    for (const f of b.fauna ?? []) if (!db.maps.species.has(f)) e.push(`biome ${b.id}: unknown species ${f}`);
  }
  for (const s of db.maps.skills.values()) {
    for (const p of s.prerequisites) if (!db.maps.skills.has(p)) e.push(`skill ${s.id}: unknown prerequisite ${p}`);
    for (const ef of s.effects) {
      if (ef.type === 'unlock_recipe' && ef.id && !db.maps.recipes.has(ef.id)) e.push(`skill ${s.id}: unknown recipe ${ef.id}`);
      if (ef.type === 'unlock_building' && ef.id && !db.maps.buildings.has(ef.id)) e.push(`skill ${s.id}: unknown building ${ef.id}`);
    }
  }
  for (const t of db.maps.techs.values()) {
    for (const p of [...t.prerequisites, ...(t.anyOf ?? [])]) if (!db.maps.techs.has(p)) e.push(`tech ${t.id}: unknown prerequisite ${p}`);
    for (const r of t.unlocks.recipes ?? []) if (!db.maps.recipes.has(r)) e.push(`tech ${t.id}: unknown recipe ${r}`);
    for (const b of t.unlocks.buildings ?? []) if (!db.maps.buildings.has(b)) e.push(`tech ${t.id}: unknown building ${b}`);
    for (const s of t.items ?? []) if (!hasItem(s.item)) e.push(`tech ${t.id}: unknown item ${s.item}`);
  }
  for (const bg of db.maps.backgrounds.values()) {
    for (const it of bg.items) if (!hasItem(it.item)) e.push(`background ${bg.id}: unknown item ${it.item}`);
    for (const sk of bg.skills ?? []) if (!db.maps.skills.has(sk)) e.push(`background ${bg.id}: unknown skill ${sk}`);
  }
  for (const it of db.maps.items.values()) if (it.equip?.set && !db.maps.sets.has(it.equip.set)) e.push(`item ${it.id}: unknown set ${it.equip.set}`);
  for (const sp of db.maps.species.values()) {
    for (const d of sp.drops ?? []) if (!hasItem(d.item)) e.push(`species ${sp.id}: unknown drop ${d.item}`);
    for (const h of sp.onHit ?? []) if (!db.maps.effects.has(h.effect)) e.push(`species ${sp.id}: unknown effect ${h.effect}`);
    for (const b of sp.biomes) if (!db.maps.biomes.has(b)) e.push(`species ${sp.id}: unknown biome ${b}`);
  }
  const sc = findCycle(db.list('skills'));
  if (sc) e.push(`skill prerequisite cycle: ${sc.join(' -> ')}`);
  const tc = findCycle(db.list('techs').map((t) => ({ id: t.id, prerequisites: [...t.prerequisites, ...(t.anyOf ?? [])] })));
  if (tc) e.push(`tech prerequisite cycle: ${tc.join(' -> ')}`);
  return e;
}

function applyPack(db: ContentDB, pack: ContentPack, modId: string, overrides: string[]): void {
  for (const kind of CONTENT_KINDS) {
    const entries = pack[kind] as Array<{ id: string }> | undefined;
    if (!entries) continue;
    const map = db.maps[kind] as Map<string, unknown>;
    for (const entry of entries) {
      if (map.has(entry.id)) overrides.push(`${modId} overrides ${kind}.${entry.id}`);
      map.set(entry.id, entry);
    }
  }
  for (const [kind, ids] of Object.entries(pack.remove ?? {})) {
    const map = db.maps[kind as ContentKind] as Map<string, unknown> | undefined;
    for (const id of ids ?? []) map?.delete(id);
  }
}

function validatePack(mod: ModPack): string[] {
  const errors = validate(mod.manifest, MANIFEST_SCHEMA, 'manifest').map((x) => `${x.path}: ${x.message}`);
  if (mod.manifest.gameVersion && !satisfies(GAME_VERSION, mod.manifest.gameVersion)) {
    errors.push(`requires game ${mod.manifest.gameVersion}, running ${GAME_VERSION}`);
  }
  for (const kind of CONTENT_KINDS) {
    const entries = mod.content[kind] as unknown[] | undefined;
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) {
      errors.push(`${kind}: expected array`);
      continue;
    }
    const seen = new Set<string>();
    entries.forEach((entry, i) => {
      const id = (entry as { id?: string })?.id ?? `#${i}`;
      if (seen.has(id)) errors.push(`${kind}.${id}: duplicate id within mod`);
      seen.add(id);
      for (const err of validate(entry, CONTENT_SCHEMAS[kind], `${kind}.${id}`)) errors.push(`${err.path}: ${err.message}`);
    });
  }
  return errors;
}

/**
 * Load mods into a ContentDB. The `core` mod must load cleanly; other broken mods are rejected
 * without affecting the rest.
 */
export function loadContent(mods: ModPack[]): { db: ContentDB; report: LoadReport } {
  const report: LoadReport = { loaded: [], rejected: [], warnings: [], overrides: [] };
  const { order, errors } = resolveModOrder(mods);
  for (const err of errors) {
    const existing = report.rejected.find((r) => r.id === err.id);
    if (existing) existing.errors.push(err.error);
    else report.rejected.push({ id: err.id, errors: [err.error] });
  }
  let db = new ContentDB();
  for (const mod of order) {
    const errs = validatePack(mod);
    if (errs.length) {
      report.rejected.push({ id: mod.manifest.id, errors: errs });
      continue;
    }
    // Trial-merge: apply onto a copy and cross-validate so a bad mod can't break the database.
    const trial = cloneDB(db);
    const ov: string[] = [];
    applyPack(trial, mod.content, mod.manifest.id, ov);
    const xerrs = crossValidate(trial);
    if (xerrs.length) {
      report.rejected.push({ id: mod.manifest.id, errors: xerrs });
      continue;
    }
    db = trial;
    db.mods.push(mod.manifest);
    report.loaded.push(mod.manifest);
    report.overrides.push(...ov);
  }
  if (report.rejected.some((r) => r.id === 'core')) {
    const core = report.rejected.find((r) => r.id === 'core')!;
    throw new Error(`Core content failed validation:\n${core.errors.slice(0, 30).join('\n')}`);
  }
  db.rebuildIndexes();
  return { db, report };
}

function cloneDB(src: ContentDB): ContentDB {
  const db = new ContentDB();
  for (const kind of CONTENT_KINDS) {
    const target = db.maps[kind] as Map<string, unknown>;
    for (const [k, v] of src.maps[kind] as Map<string, unknown>) target.set(k, v);
  }
  db.mods.push(...src.mods);
  return db;
}
