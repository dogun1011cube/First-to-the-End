/** The base game is itself a mod pack, loaded and validated exactly like community content. */
import manifest from '../../../content/core/mod.json';
import attributes from '../../../content/core/attributes.json';
import stats from '../../../content/core/stats.json';
import damageTypes from '../../../content/core/damage.json';
import materials from '../../../content/core/materials.json';
import items from '../../../content/core/items.json';
import recipes from '../../../content/core/recipes.json';
import tiles from '../../../content/core/tiles.json';
import walls from '../../../content/core/walls.json';
import objects from '../../../content/core/objects.json';
import trees from '../../../content/core/trees.json';
import biomes from '../../../content/core/biomes.json';
import skills from '../../../content/core/skills.json';
import techs from '../../../content/core/techs.json';
import effects from '../../../content/core/effects.json';
import species from '../../../content/core/species.json';
import sets from '../../../content/core/sets.json';
import backgrounds from '../../../content/core/backgrounds.json';
import loot from '../../../content/core/loot.json';
import traits from '../../../content/core/traits.json';
import goals from '../../../content/core/goals.json';
import quests from '../../../content/core/quests.json';
import cultures from '../../../content/core/cultures.json';
import ores from '../../../content/core/ores.json';
import planets from '../../../content/core/planets.json';
import type { ContentPack, ModManifest, ModPack } from './types';
import { loadContent, type ContentDB, type LoadReport } from './loader';

export function coreModPack(): ModPack {
  const content = {
    attributes, stats, damageTypes, materials, items, recipes, tiles, walls, objects, trees, biomes, skills, techs, effects, species, sets, backgrounds, loot, traits, cultures, goals, quests, ores, planets,
  } as unknown as ContentPack;
  // Deep copy so callers (tests, mod tools) can never mutate the shared JSON modules.
  return { manifest: manifest as ModManifest, content: JSON.parse(JSON.stringify(content)) as ContentPack };
}

let cached: { db: ContentDB; report: LoadReport } | null = null;

/** Load the core content (plus optional extra mods). Core-only loads are cached. */
export function loadGameContent(extraMods: ModPack[] = []): { db: ContentDB; report: LoadReport } {
  if (extraMods.length === 0 && cached) return cached;
  const result = loadContent([coreModPack(), ...extraMods]);
  if (extraMods.length === 0) cached = result;
  return result;
}
