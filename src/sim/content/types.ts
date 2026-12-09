/**
 * Data-driven content definitions. Everything here is loaded from mod packs (the base game is the
 * "core" mod) and validated against schemas in ./schemas.ts.
 */
import type { LocalizedText } from '../../core/text';

export type AttrId =
  | 'strength' | 'dexterity' | 'intelligence' | 'constitution' | 'perception'
  | 'endurance' | 'creativity' | 'engineering' | 'social' | 'adaptability';

export const ATTRIBUTES: readonly AttrId[] = [
  'strength', 'dexterity', 'intelligence', 'constitution', 'perception',
  'endurance', 'creativity', 'engineering', 'social', 'adaptability',
];

export interface ModifierDef {
  stat: string;
  op: 'add' | 'mul';
  value: number;
  /** Only applies when a query includes this context (e.g. "mining", "cold", "melee"). */
  context?: string;
}

export interface AttributeDef {
  id: AttrId;
  name: LocalizedText;
  desc?: LocalizedText;
  base: number;
  min: number;
  max: number;
}

/** Derived stat: base + sum(attr * weight), then modifiers. */
export interface StatDef {
  id: string;
  name: LocalizedText;
  base: number;
  attr?: Partial<Record<AttrId, number>>;
  min?: number;
  max?: number;
  unit?: string;
}

export type DamageMap = Partial<Record<string, number>>;

export interface DamageTypeDef {
  id: string;
  name: LocalizedText;
  color: string;
}

export interface MaterialDef {
  id: string;
  name: LocalizedText;
  category: 'wood' | 'stone' | 'metal' | 'ore' | 'organic' | 'mineral' | 'fuel' | 'liquid' | 'gas' | 'synthetic' | 'exotic' | 'ceramic' | 'fabric';
  density: number; // kg/m^3
  hardness: number; // 0..10
  durability: number; // 0..100
  thermal: { conductivity: number; heatCapacity: number; meltingPoint?: number; flammability: number };
  electrical: { conductivity: number };
  rarity: number; // 0..1
  occurrence?: { biomes?: string[]; geology?: string[] };
  processing?: string[];
  value: number;
  color: string;
  /** Structural strength used by the stability model (0..1 support retained per hop). */
  structural?: { supportDecay: number; loadCapacity: number };
  recycle?: { into: string; ratio: number };
}

export interface ToolDef {
  type: 'axe' | 'pickaxe' | 'hammer' | 'sickle' | 'shovel' | 'drill' | 'scanner' | 'knife';
  tier: number;
  power: number;
  speed: number;
}

export interface WeaponDef {
  kind: 'melee' | 'ranged' | 'energy' | 'utility';
  damage: DamageMap;
  range: number;
  cooldown: number;
  staminaCost: number;
  ammo?: string;
  projectileSpeed?: number;
  knockback?: number;
  /** Status effects applied on hit, e.g. bleeding. */
  onHit?: Array<{ effect: string; chance: number; duration?: number }>;
  components?: string[];
}

export type EquipSlot = 'head' | 'body' | 'hands' | 'legs' | 'feet' | 'accessory' | 'accessory2' | 'mainhand' | 'offhand' | 'back';

export const EQUIP_SLOTS: readonly EquipSlot[] = ['head', 'body', 'hands', 'legs', 'feet', 'accessory', 'accessory2', 'mainhand', 'offhand', 'back'];

export interface EquipDef {
  slot: EquipSlot;
  modifiers?: ModifierDef[];
  armor?: DamageMap; // resistance points per damage type
  insulation?: number; // degrees C of cold protection
  heatProtection?: number;
  set?: string;
  requires?: { attr?: Partial<Record<AttrId, number>>; skill?: string };
}

export type ConsumableEffect =
  | { type: 'vital'; vital: 'health' | 'stamina' | 'hunger' | 'thirst' | 'fatigue' | 'oxygen' | 'bodyTemp'; amount: number }
  | { type: 'effect'; id: string; duration?: number }
  | { type: 'cure'; ids: string[] };

export type ItemCategory =
  | 'material' | 'tool' | 'weapon' | 'armor' | 'consumable' | 'component' | 'placeable'
  | 'blueprint' | 'quest' | 'container' | 'fuel' | 'seed' | 'ammo' | 'artifact' | 'data';

export interface ItemDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  category: ItemCategory;
  material?: string;
  stackSize: number;
  weight: number; // kg per unit
  volume: number; // liters per unit
  value: number; // base price in credits
  color: string;
  icon?: string;
  tool?: ToolDef;
  weapon?: WeaponDef;
  equip?: EquipDef;
  durability?: number;
  consumable?: { effects: ConsumableEffect[] };
  fuel?: { energy: number }; // MJ
  placeable?: string; // building id
  tags?: string[];
  /** Items with spoilage lose freshness over time unless stored cold. */
  perishable?: { days: number };
}

export interface ItemStackDef {
  item: string;
  count: number;
  chance?: number;
}

export interface RecipeDef {
  id: string;
  name?: LocalizedText;
  category: string;
  inputs: ItemStackDef[];
  outputs: ItemStackDef[];
  byproducts?: ItemStackDef[];
  time: number; // seconds at craft_speed 1
  station?: string; // workstation tag; absent = hand crafting
  energy?: number; // kJ per craft for powered machines
  requires?: { skills?: string[]; techs?: string[]; level?: number };
  xp?: number;
  /** Hidden until discovered (by research, experimentation, or exploration). */
  hidden?: boolean;
  /** Industrial (machine-only) recipe. */
  industrial?: boolean;
}

export type BuildingFunction =
  | { type: 'storage'; slots: number; maxWeight: number; tags?: string[] }
  | { type: 'workstation'; tags: string[]; speed?: number }
  | { type: 'housing'; capacity: number; comfort?: number }
  | { type: 'heat'; radius: number; amount: number; fuel?: string; burnRate?: number }
  | { type: 'light'; radius: number }
  | { type: 'shelter' }
  | { type: 'bed' }
  | { type: 'market' }
  | { type: 'farm'; crops: string[]; growDays: number }
  | { type: 'producer'; recipes: string[]; speed: number }
  | { type: 'extractor'; resource: 'deposit' | 'water' | 'oil' | 'air'; rate: number }
  | { type: 'generator'; source: 'fuel' | 'solar' | 'wind' | 'hydro' | 'geothermal' | 'nuclear' | 'fusion' | 'exotic'; output: number; fuel?: string; burnRate?: number }
  | { type: 'battery'; capacity: number; chargeRate: number; efficiency: number }
  | { type: 'pole'; range: number }
  | { type: 'conveyor'; speed: number }
  | { type: 'research'; points: number; fields?: string[] }
  | { type: 'water'; rate: number }
  | { type: 'door' }
  | { type: 'admin'; radius: number }
  | { type: 'clinic'; healRate: number }
  | { type: 'school'; capacity: number }
  | { type: 'defense'; damage: number; range: number }
  | { type: 'launchpad' }
  | { type: 'shipyard' }
  | { type: 'telescope'; range: number }
  | { type: 'scanner'; range: number }
  | { type: 'restoration'; rate: number }
  | { type: 'portal' };

export type StructuralPiece = 'foundation' | 'wall' | 'floor' | 'roof' | 'door' | 'window' | 'stairs' | 'pillar' | 'beam' | 'object';

export interface BuildingDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  category: string;
  piece: StructuralPiece;
  size: [number, number, number]; // width(x), height(y), depth(z) meters
  material: string;
  color?: string;
  cost: ItemStackDef[];
  buildTime: number; // seconds of work at build_speed 1
  hp: number;
  placement?: { snap?: number; maxSlope?: number; requiresGround?: boolean; onWater?: boolean; freeform?: boolean };
  maintenance?: { decayPerDay: number };
  power?: { consume?: number; produce?: number }; // kW
  functions?: BuildingFunction[];
  impact?: { pollution?: number; habitat?: number; noise?: number; water?: number };
  requires?: { skills?: string[]; techs?: string[] };
  /** Number of workers (NPC labor) needed to operate at full efficiency. */
  workers?: number;
  hidden?: boolean;
}

export interface NodeDef {
  id: string;
  name: LocalizedText;
  kind: 'tree' | 'rock' | 'ore' | 'bush' | 'plant' | 'crystal' | 'deposit' | 'carcass' | 'ruin';
  tool?: ToolDef['type'];
  minTier: number;
  hardness: number;
  amount: number;
  yields: ItemStackDef[];
  regenPerDay: number; // units regained per in-game day (0 = finite)
  xp: number;
  model: { shape: 'conifer' | 'broadleaf' | 'palm' | 'cactus' | 'bush' | 'rock' | 'ore' | 'crystal' | 'grass' | 'deadtree' | 'ruin' | 'mushroom'; color: string; color2?: string; scale: number };
  /** Ecology link: harvesting reduces this habitat value in the region. */
  habitat?: number;
}

export interface BiomeDef {
  id: string;
  name: LocalizedText;
  temp: [number, number]; // mean annual temperature range (C)
  moisture: [number, number]; // 0..1
  ground: string; // hex color
  ground2: string;
  fertility: number; // 0..1
  nodes: Array<{ node: string; density: number }>; // per 1000 m^2
  fauna?: string[]; // species archetypes
  windiness?: number;
  /** Movement surface: friction (acceleration multiplier) and speed multiplier. */
  surface?: { friction: number; speed: number };
}

export interface SkillEffect {
  type: 'modifier' | 'unlock_recipe' | 'unlock_building' | 'unlock_action';
  modifier?: ModifierDef;
  id?: string;
}

export interface SkillDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  category: 'combat' | 'engineering' | 'construction' | 'exploration' | 'science' | 'economics' | 'diplomacy' | 'ecology' | 'automation' | 'spaceflight';
  tier: number;
  cost: number;
  prerequisites: string[];
  requiresLevel?: number;
  effects: SkillEffect[];
}

export interface TechDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  field: 'physics' | 'chemistry' | 'biology' | 'materials' | 'computing' | 'robotics' | 'energy' | 'construction' | 'transportation' | 'medicine' | 'agriculture' | 'astronomy' | 'space' | 'civilization' | 'speculative';
  era: number;
  cost: number; // research points
  items?: ItemStackDef[]; // material samples consumed when research starts
  prerequisites: string[]; // all required
  anyOf?: string[]; // at least one required (alternative pathways)
  unlocks: { recipes?: string[]; buildings?: string[]; modifiers?: ModifierDef[]; capabilities?: string[] };
  /** Requires a facility with research function of at least this tier. */
  facility?: string;
}

export interface EffectDef {
  id: string;
  name: LocalizedText;
  kind: 'buff' | 'debuff' | 'injury' | 'environment' | 'technology';
  duration: number; // seconds; 0 = permanent until removed
  stacking: 'refresh' | 'stack' | 'independent' | 'max';
  maxStacks?: number;
  modifiers?: ModifierDef[]; // per stack
  periodic?: { interval: number; vitals?: Partial<Record<'health' | 'stamina' | 'hunger' | 'thirst' | 'fatigue' | 'bodyTemp', number>>; damage?: { type: string; amount: number } };
  removeOn?: string[];
  color: string;
  icon?: string;
}

export interface SpeciesArchetypeDef {
  id: string;
  name: LocalizedText;
  role: 'producer' | 'herbivore' | 'carnivore' | 'omnivore' | 'decomposer';
  habitat: 'terrestrial' | 'aquatic' | 'aerial' | 'subterranean';
  biomes: string[];
  mass: [number, number]; // kg
  temp: [number, number]; // tolerated C
  diet?: string[]; // archetype ids or 'plants'
  hostile?: boolean;
  drops?: ItemStackDef[];
  speed: number;
  hp: number;
  damage?: DamageMap;
  color: string;
  /** Combat/behaviour tuning (optional; derived from mass and role when absent). */
  reach?: number;
  attackCooldown?: number;
  perception?: number;
  nocturnal?: boolean;
  /** Typical group size when encountered [min, max]. */
  group?: [number, number];
  armor?: DamageMap;
  onHit?: Array<{ effect: string; chance: number; duration?: number }>;
}

export interface EquipmentSetDef {
  id: string;
  name: LocalizedText;
  /** Bonus tiers: modifiers applied when at least `pieces` items of the set are equipped. */
  tiers: Array<{ pieces: number; modifiers: ModifierDef[]; armor?: DamageMap }>;
}

export interface BackgroundDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  attributes: Partial<Record<AttrId, number>>;
  items: ItemStackDef[];
  wallet: number;
  skills?: string[];
}

export interface ModManifest {
  id: string;
  name: string;
  version: string;
  gameVersion: string; // semver range: ">=0.1.0" or "0.1.x"
  dependencies?: Record<string, string>;
  description?: string;
  author?: string;
}

export interface ContentPack {
  attributes?: AttributeDef[];
  stats?: StatDef[];
  damageTypes?: DamageTypeDef[];
  materials?: MaterialDef[];
  items?: ItemDef[];
  recipes?: RecipeDef[];
  buildings?: BuildingDef[];
  nodes?: NodeDef[];
  biomes?: BiomeDef[];
  skills?: SkillDef[];
  techs?: TechDef[];
  effects?: EffectDef[];
  species?: SpeciesArchetypeDef[];
  sets?: EquipmentSetDef[];
  backgrounds?: BackgroundDef[];
  /** Ids to remove from earlier packs (mods may disable content). */
  remove?: Partial<Record<ContentKind, string[]>>;
}

export type ContentKind = Exclude<keyof ContentPack, 'remove'>;

export const CONTENT_KINDS: readonly ContentKind[] = [
  'attributes', 'stats', 'damageTypes', 'materials', 'items', 'recipes', 'buildings', 'nodes', 'biomes', 'skills', 'techs', 'effects', 'species', 'sets', 'backgrounds',
];

export interface ModPack {
  manifest: ModManifest;
  content: ContentPack;
}
