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
  CONTENT_KINDS, type AttributeDef, type BiomeDef, type ContentKind, type ContentPack,
  type DamageTypeDef, type EffectDef, type ItemDef, type MaterialDef, type ModManifest, type ModPack,
  type RecipeDef, type SkillDef, type SpeciesArchetypeDef, type StatDef, type TechDef, type EquipmentSetDef, type BackgroundDef,
  type TileDef, type WallDef, type ObjectDef, type ObjectFunction, type TreeDef, type LootTableDef, type TraitDef, type CultureDef, type GoalDef, type QuestDef, type OreDef, type PlanetDef,
} from './types';
import { TileRegistry } from './tiles';

export const GAME_VERSION = '0.1.0';

type KindMap = {
  attributes: AttributeDef; stats: StatDef; damageTypes: DamageTypeDef; materials: MaterialDef; items: ItemDef;
  recipes: RecipeDef; tiles: TileDef; walls: WallDef; objects: ObjectDef; trees: TreeDef; biomes: BiomeDef; skills: SkillDef; techs: TechDef;
  effects: EffectDef; species: SpeciesArchetypeDef; sets: EquipmentSetDef; backgrounds: BackgroundDef; loot: LootTableDef;
  traits: TraitDef; cultures: CultureDef; goals: GoalDef; quests: QuestDef; ores: OreDef; planets: PlanetDef;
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
    tiles: new Map(), walls: new Map(), objects: new Map(), trees: new Map(), biomes: new Map(), skills: new Map(), techs: new Map(), effects: new Map(), species: new Map(),
    sets: new Map(), backgrounds: new Map(), loot: new Map(), traits: new Map(), cultures: new Map(), goals: new Map(), quests: new Map(), ores: new Map(), planets: new Map(),
  };
  /** Recipes and objects gated by each tech (derived from their `requires.techs`). */
  readonly techUnlocks = new Map<string, { recipes: string[]; objects: string[] }>();
  /** Numeric tile/wall registry used by the chunked world (index 0 = air / no wall). */
  reg: TileRegistry = new TileRegistry();
  /** Items that place each tile/wall/object id. */
  readonly placedBy = new Map<string, string>();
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
  object(id: string): ObjectDef {
    const d = this.maps.objects.get(id);
    if (!d) throw new Error(`Unknown object: ${id}`);
    return d;
  }
  tile(id: string): TileDef {
    const d = this.maps.tiles.get(id);
    if (!d) throw new Error(`Unknown tile: ${id}`);
    return d;
  }
  wall(id: string): WallDef {
    const d = this.maps.walls.get(id);
    if (!d) throw new Error(`Unknown wall: ${id}`);
    return d;
  }
  tree(id: string): TreeDef {
    const d = this.maps.trees.get(id);
    if (!d) throw new Error(`Unknown tree: ${id}`);
    return d;
  }
  recipe(id: string): RecipeDef {
    const d = this.maps.recipes.get(id);
    if (!d) throw new Error(`Unknown recipe: ${id}`);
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
  functionsOf(objectId: string): ObjectFunction[] {
    return this.maps.objects.get(objectId)?.functions ?? [];
  }
  fn<T extends ObjectFunction['type']>(objectId: string, type: T): Extract<ObjectFunction, { type: T }> | undefined {
    return this.functionsOf(objectId).find((f) => f.type === type) as Extract<ObjectFunction, { type: T }> | undefined;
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
      if (!e) this.techUnlocks.set(t, (e = { recipes: [], objects: [] }));
      return e;
    };
    for (const r of this.maps.recipes.values()) for (const t of r.requires?.techs ?? []) tu(t).recipes.push(r.id);
    for (const b of this.maps.objects.values()) for (const t of b.requires?.techs ?? []) tu(t).objects.push(b.id);
    for (const t of this.maps.techs.values()) {
      for (const r of t.unlocks.recipes ?? []) if (!tu(t.id).recipes.includes(r)) tu(t.id).recipes.push(r);
      for (const b of t.unlocks.objects ?? []) if (!tu(t.id).objects.includes(b)) tu(t.id).objects.push(b);
    }
    this.reg = new TileRegistry(this);
    this.placedBy.clear();
    for (const it of this.maps.items.values()) {
      if (it.place?.tile) this.placedBy.set(`tile:${it.place.tile}`, it.id);
      if (it.place?.wall) this.placedBy.set(`wall:${it.place.wall}`, it.id);
      if (it.place?.object) this.placedBy.set(`object:${it.place.object}`, it.id);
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
    if (it.place?.tile && !db.maps.tiles.has(it.place.tile)) e.push(`item ${it.id}: unknown tile ${it.place.tile}`);
    if (it.place?.wall && !db.maps.walls.has(it.place.wall)) e.push(`item ${it.id}: unknown wall ${it.place.wall}`);
    if (it.place?.object && !db.maps.objects.has(it.place.object)) e.push(`item ${it.id}: unknown object ${it.place.object}`);
    if (it.weapon?.ammo && !hasItem(it.weapon.ammo)) e.push(`item ${it.id}: unknown ammo ${it.weapon.ammo}`);
    for (const c of it.consumable?.effects ?? []) {
      if (c.type === 'effect' && !db.maps.effects.has(c.id)) e.push(`item ${it.id}: unknown effect ${c.id}`);
      if (c.type === 'summon' && !db.maps.species.get(c.species)?.boss) e.push(`item ${it.id}: summons ${c.species}, which is not a boss`);
    }
    for (const oh of it.weapon?.onHit ?? []) if (!db.maps.effects.has(oh.effect)) e.push(`item ${it.id}: unknown onHit effect ${oh.effect}`);
    for (const d of Object.keys(it.weapon?.damage ?? {})) if (!db.maps.damageTypes.has(d)) e.push(`item ${it.id}: unknown damage type ${d}`);
  }
  for (const r of db.maps.recipes.values()) {
    for (const s of [...r.inputs, ...r.outputs, ...(r.byproducts ?? [])]) if (!hasItem(s.item)) e.push(`recipe ${r.id}: unknown item ${s.item}`);
    for (const s of r.requires?.skills ?? []) if (!db.maps.skills.has(s)) e.push(`recipe ${r.id}: unknown skill ${s}`);
    for (const t of r.requires?.techs ?? []) if (!db.maps.techs.has(t)) e.push(`recipe ${r.id}: unknown tech ${t}`);
    // Liquids come only from pipes, so a recipe that needs them is for machines alone.
    if (r.fluids?.length && !r.industrial) e.push(`recipe ${r.id}: liquid inputs need "industrial": true`);
  }
  for (const t of db.maps.tiles.values()) {
    if (t.material && !db.maps.materials.has(t.material)) e.push(`tile ${t.id}: unknown material ${t.material}`);
    for (const d of t.drops ?? []) if (!hasItem(d.item)) e.push(`tile ${t.id}: unknown drop ${d.item}`);
    for (const d of t.grow?.yields ?? []) if (!hasItem(d.item)) e.push(`tile ${t.id}: unknown yield ${d.item}`);
    if (t.grow?.tree && !db.maps.trees.has(t.grow.tree)) e.push(`tile ${t.id}: unknown tree ${t.grow.tree}`);
    for (const g of t.ground ?? []) if (!db.maps.tiles.has(g)) e.push(`tile ${t.id}: unknown ground ${g}`);
    if (t.spread && (!db.maps.tiles.has(t.spread.into) || !db.maps.tiles.has(t.spread.from))) e.push(`tile ${t.id}: bad spread`);
  }
  for (const w of db.maps.walls.values()) {
    if (w.material && !db.maps.materials.has(w.material)) e.push(`wall ${w.id}: unknown material ${w.material}`);
    for (const d of w.drops ?? []) if (!hasItem(d.item)) e.push(`wall ${w.id}: unknown drop ${d.item}`);
  }
  for (const b of db.maps.objects.values()) {
    if (b.item && !hasItem(b.item)) e.push(`object ${b.id}: unknown item ${b.item}`);
    if (b.ladder !== undefined && b.ladder >= b.size[0]) e.push(`object ${b.id}: ladder column outside the footprint`);
    for (const d of b.drops ?? []) if (!hasItem(d.item)) e.push(`object ${b.id}: unknown drop ${d.item}`);
    for (const f of b.functions ?? []) {
      if (f.type === 'heat' && f.fuel && !hasItem(f.fuel)) e.push(`object ${b.id}: unknown fuel ${f.fuel}`);
      if (f.type === 'loot' && !db.maps.loot.has(f.table)) e.push(`object ${b.id}: unknown loot table ${f.table}`);
      if (f.type === 'power') {
        if (!['source', 'sink', 'node', 'battery'].includes(f.role)) e.push(`object ${b.id}: bad power role`);
        if (f.role !== 'node' && !(Number(f.watts) > 0)) e.push(`object ${b.id}: power needs watts`);
        if (f.role === 'battery' && !(Number(f.store) > 0)) e.push(`object ${b.id}: a battery needs store (joules)`);
      }
      if (f.type === 'conveyor') {
        if (!(Number(f.speed) > 0)) e.push(`object ${b.id}: conveyor needs speed`);
        // Ramps carry items through their tile (from the row below to theirs), so nothing stands on them.
        if (f.ramp) {
          if (b.size[0] !== 1 || b.size[1] !== 1 || b.solid !== 'none') e.push(`object ${b.id}: a ramp conveyor must be 1×1 and not solid`);
        } else if (b.size[0] !== 1 || b.size[1] !== 1 || b.solid !== 'top') e.push(`object ${b.id}: a conveyor must be 1×1 with a solid top`);
      }
      if (f.type === 'lifesupport') {
        if (!(Number(f.area) >= 4 && Number(f.area) <= 2000)) e.push(`object ${b.id}: lifesupport area must be 4–2000 tiles`);
        if (b.solid === 'full') e.push(`object ${b.id}: a lifesupport object must not be fully solid (the air fills from its tiles)`);
        if (!(b.functions ?? []).some((g) => g.type === 'power' && g.role === 'sink')) e.push(`object ${b.id}: lifesupport needs power (sink)`);
      }
      if (f.type === 'gravity') {
        if (!(Number(f.area) >= 4 && Number(f.area) <= 2000)) e.push(`object ${b.id}: gravity area must be 4–2000 tiles`);
        if (!(Number(f.strength) >= 0.1 && Number(f.strength) <= 2)) e.push(`object ${b.id}: gravity strength must be 0.1–2`);
        if (b.solid === 'full') e.push(`object ${b.id}: a gravity object must not be fully solid (the field fills from its tiles)`);
        if (!(b.functions ?? []).some((g) => g.type === 'power' && g.role === 'sink')) e.push(`object ${b.id}: gravity needs power (sink)`);
      }
      if (f.type === 'cargopad' && !(b.functions ?? []).some((g) => g.type === 'storage')) e.push(`object ${b.id}: a cargo pad needs storage (its hold)`);
      if (f.type === 'door' && f.auto !== undefined && !(Number(f.auto) > 0)) e.push(`object ${b.id}: door auto must be > 0 seconds`);
      if (f.type === 'watchtower' && (b.solid !== 'top' || b.ladder === undefined || b.size[1] < 4)) e.push(`object ${b.id}: a watchtower needs a solid top, a ladder and at least 4 rows`);
      if (f.type === 'gate' && !(b.functions ?? []).some((g) => g.type === 'conveyor' && !g.ramp)) e.push(`object ${b.id}: a gate must also be a flat conveyor`);
      if ((f.type === 'sorter' || f.type === 'merger') && !(b.functions ?? []).some((g) => g.type === 'conveyor' && !g.ramp)) e.push(`object ${b.id}: a ${f.type} must also be a flat conveyor`);
      if (f.type === 'inserter') {
        if (!(Number(f.rate) > 0)) e.push(`object ${b.id}: inserter needs rate`);
        if (b.size[0] !== 1 || b.size[1] !== 1) e.push(`object ${b.id}: an inserter must be 1×1`);
        if (!(b.functions ?? []).some((g) => g.type === 'power' && g.role === 'sink')) e.push(`object ${b.id}: an inserter needs power (sink)`);
      }
      if (f.type === 'crafter' && !(b.functions ?? []).some((g) => g.type === 'storage')) e.push(`object ${b.id}: a crafter needs storage`);
      if (f.type === 'market') {
        if (!(f.treasury >= 0) || !Array.isArray(f.stock)) e.push(`object ${b.id}: bad market`);
        for (const g of f.stock ?? []) if (!hasItem(g.item) || !(g.target > 0)) e.push(`object ${b.id}: bad market good ${g.item}`);
      }
    }
    for (const t of b.requires?.techs ?? []) if (!db.maps.techs.has(t)) e.push(`object ${b.id}: unknown tech ${t}`);
    for (const s of b.requires?.skills ?? []) if (!db.maps.skills.has(s)) e.push(`object ${b.id}: unknown skill ${s}`);
  }
  for (const t of db.maps.trees.values()) {
    if (!db.maps.tiles.has(t.trunk)) e.push(`tree ${t.id}: unknown trunk ${t.trunk}`);
    if (t.leaves && !db.maps.tiles.has(t.leaves)) e.push(`tree ${t.id}: unknown leaves ${t.leaves}`);
    if (t.seed && !hasItem(t.seed)) e.push(`tree ${t.id}: unknown seed ${t.seed}`);
  }
  for (const m of db.maps.materials.values()) if (m.recycle && !hasItem(m.recycle.into)) e.push(`material ${m.id}: unknown recycle item ${m.recycle.into}`);
  for (const b of db.maps.biomes.values()) {
    for (const t of [b.surface, b.soil, ...(b.stone ? [b.stone] : []), ...(b.plants ?? []).map((p) => p.tile)]) if (!db.maps.tiles.has(t)) e.push(`biome ${b.id}: unknown tile ${t}`);
    if (!db.maps.walls.has(b.wall)) e.push(`biome ${b.id}: unknown wall ${b.wall}`);
    for (const t of b.trees ?? []) if (!db.maps.trees.has(t.tree)) e.push(`biome ${b.id}: unknown tree ${t.tree}`);
    for (const f of b.fauna ?? []) if (!db.maps.species.has(f)) e.push(`biome ${b.id}: unknown species ${f}`);
  }
  for (const s of db.maps.skills.values()) {
    for (const p of s.prerequisites) if (!db.maps.skills.has(p)) e.push(`skill ${s.id}: unknown prerequisite ${p}`);
    for (const ef of s.effects) {
      if (ef.type === 'unlock_recipe' && ef.id && !db.maps.recipes.has(ef.id)) e.push(`skill ${s.id}: unknown recipe ${ef.id}`);
      if (ef.type === 'unlock_object' && ef.id && !db.maps.objects.has(ef.id)) e.push(`skill ${s.id}: unknown object ${ef.id}`);
    }
  }
  for (const t of db.maps.techs.values()) {
    for (const p of [...t.prerequisites, ...(t.anyOf ?? [])]) if (!db.maps.techs.has(p)) e.push(`tech ${t.id}: unknown prerequisite ${p}`);
    for (const r of t.unlocks.recipes ?? []) if (!db.maps.recipes.has(r)) e.push(`tech ${t.id}: unknown recipe ${r}`);
    for (const b of t.unlocks.objects ?? []) if (!db.maps.objects.has(b)) e.push(`tech ${t.id}: unknown object ${b}`);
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
    for (const b of sp.biomes) if (b !== '*' && !db.maps.biomes.has(b)) e.push(`species ${sp.id}: unknown biome ${b}`);
  }
  for (const l of db.maps.loot.values()) {
    for (const en of l.entries) if (!hasItem(en.item)) e.push(`loot ${l.id}: unknown item ${en.item}`);
    for (const g of l.guaranteed ?? []) if (!hasItem(g.item)) e.push(`loot ${l.id}: unknown item ${g.item}`);
  }
  for (const tr of db.maps.traits.values()) {
    for (const o of tr.opposes ?? []) if (!db.maps.traits.has(o)) e.push(`trait ${tr.id}: unknown opposed trait ${o}`);
  }
  for (const g of db.maps.goals.values()) {
    for (const t of g.traits ?? []) if (!db.maps.traits.has(t)) e.push(`goal ${g.id}: unknown trait ${t}`);
    if (g.measure === 'skill' && !g.skill) e.push(`goal ${g.id}: measure skill needs a skill`);
    for (const k of Object.keys(g.reward?.skills ?? {})) if (!['farming', 'hauling', 'building', 'combat'].includes(k)) e.push(`goal ${g.id}: unknown reward skill ${k}`);
    if (g.reward?.gift && !db.maps.loot.has(g.reward.gift)) e.push(`goal ${g.id}: unknown gift loot table ${g.reward.gift}`);
  }
  for (const q of db.maps.quests.values()) {
    for (const it of q.items ?? []) if (!hasItem(it)) e.push(`quest ${q.id}: unknown item ${it}`);
    for (const s of q.species ?? []) if (s !== 'local' && !db.maps.species.has(s)) e.push(`quest ${q.id}: unknown species ${s}`);
    if (q.reward.item && !hasItem(q.reward.item)) e.push(`quest ${q.id}: unknown reward item ${q.reward.item}`);
    if (q.kind === 'deliver' && !q.items?.length) e.push(`quest ${q.id}: a deliver quest needs items`);
    if (q.kind === 'hunt' && !q.species?.length) e.push(`quest ${q.id}: a hunt quest needs species`);
    if (q.kind === 'visit' && !q.place) e.push(`quest ${q.id}: a visit quest needs a place`);
    if (q.count && q.count[0] > q.count[1]) e.push(`quest ${q.id}: count min above max`);
  }
  const kinds = new Set<string>();
  const cats = new Set<string>(db.list('items').map((i) => i.category));
  for (const c of db.maps.cultures.values()) {
    for (const k of c.merchants ?? []) {
      if (kinds.has(k.id)) e.push(`culture ${c.id}: merchant kind ${k.id} defined twice`);
      kinds.add(k.id);
      for (const st of k.stock) if (!hasItem(st.item)) e.push(`culture ${c.id}: merchant ${k.id} sells unknown item ${st.item}`);
      for (const w of k.wants ?? []) {
        const [kind, rest] = w.match.includes(':') ? w.match.split(':', 2) as [string, string] : ['item', w.match];
        if (kind === 'cat' ? !cats.has(rest) : kind === 'tag' ? !rest : kind !== 'item' || !hasItem(rest)) e.push(`culture ${c.id}: merchant ${k.id} wants unknown ${w.match}`);
      }
    }
  }
  const planetIds = new Set(db.maps.planets.keys());
  const onPlanets = (what: string, ids: string[] | undefined) => {
    for (const pl of ids ?? []) if (!planetIds.has(pl)) e.push(`${what}: unknown planet ${pl}`);
  };
  for (const o of db.maps.ores.values()) {
    if (!db.maps.tiles.has(o.tile)) e.push(`ore ${o.id}: unknown tile ${o.tile}`);
    if (o.minY > o.maxY) e.push(`ore ${o.id}: minY above maxY`);
    onPlanets(`ore ${o.id}`, o.planets);
  }
  for (const b of db.maps.biomes.values()) onPlanets(`biome ${b.id}`, b.planets);
  const homes = [...db.maps.planets.values()].filter((p) => p.home);
  if (db.maps.planets.size && homes.length !== 1) e.push(`planets: exactly one home planet expected, found ${homes.length}`);
  for (const p of db.maps.planets.values()) {
    if (p.width !== undefined && (p.width & (p.width - 1)) !== 0) e.push(`planet ${p.id}: width must be a power of two`);
    for (const t of p.requires ?? []) if (!db.maps.techs.has(t)) e.push(`planet ${p.id}: unknown tech ${t}`);
    for (const b of p.landing ?? []) if (!db.maps.biomes.has(b)) e.push(`planet ${p.id}: unknown landing biome ${b}`);
    if (p.kind === 'planet' && !p.home && !db.list('biomes').some((b) => b.planets?.includes(p.id))) e.push(`planet ${p.id}: no biome grows there`);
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
