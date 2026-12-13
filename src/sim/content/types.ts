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
  type: ToolType;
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
  /** Melee motion: arc swing (default) or forward thrust. */
  swing?: 'arc' | 'thrust';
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
  | { type: 'cure'; ids: string[] }
  /** Wake a boss nearby; only in the listed depth zones (e.g. a beacon for the vault guardian). */
  | { type: 'summon'; species: string; zones?: string[] };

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
  consumable?: { effects: ConsumableEffect[]; /** Item given back after use (empty flask). */ returns?: string };
  fuel?: { energy: number }; // MJ
  /** Placing this item creates a tile, back wall or object. */
  place?: { tile?: string; wall?: string; object?: string };
  /** Icon shape override for the procedural icon generator. */
  art?: { shape: string; colors?: string[] };
  /** Use time in seconds for placing/using (default 0.25). */
  useTime?: number;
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
  /** Liquids a machine draws from the pipe networks it touches, per batch (machine recipes only). */
  fluids?: FluidInputDef[];
}

export interface FluidInputDef {
  liquid: 'water' | 'lava' | 'oil';
  amount: number;
}

/** Pixel-art recipe for procedurally generated textures (see src/client/art). */
export interface ArtDef {
  /** Texture generator style, e.g. "soil", "stone", "ore", "brick", "plank", "leaves", "glass". */
  style: string;
  /** Palette, darkest to lightest (2..6 colors). */
  colors: string[];
  /** Secondary palette (ore flecks, grass tops, flower petals...). */
  accent?: string[];
}

export type ToolType = 'axe' | 'pickaxe' | 'hammer' | 'sickle' | 'shovel' | 'drill' | 'scanner' | 'knife' | 'hoe';

/**
 * Tile kinds decide collision and interaction:
 * solid = full collision, platform = one-way from above, climb = ladder/rope/vine,
 * trunk/leaves = tree parts (non-solid, felled together), plant/crop/sapling = breakable vegetation,
 * decor = non-solid ornament.
 */
export type TileKind = 'solid' | 'platform' | 'climb' | 'trunk' | 'leaves' | 'plant' | 'crop' | 'sapling' | 'decor';

export interface TileDef {
  id: string;
  name: LocalizedText;
  kind: TileKind;
  material?: string;
  /** Work units to break (seconds at mining power 1). -1 = unbreakable. */
  hardness: number;
  tool?: ToolType;
  minTier: number;
  /** Items dropped when broken. Default: one item with the same id, if such an item exists. */
  drops?: ItemStackDef[];
  /** Emitted light, RGB 0..1. */
  light?: [number, number, number];
  /** Fraction of light passing through (solid default 0.1, others 0.9). */
  transparency?: number;
  /** Falls when unsupported (sand, gravel). */
  falls?: boolean;
  /** Cantilever span in tiles for player-placed blocks (structural support). 0 = no limit check. */
  span?: number;
  /** Placed on top of this soil when a crop/plant/sapling: list of allowed ground tiles. */
  ground?: string[];
  /** Grass-like: converts adjacent exposed `spreadsTo` tiles over time. */
  spread?: { into: string; from: string; chancePerDay: number };
  /** Surface friction multiplier (ice < 1). */
  friction?: number;
  /** Thermal insulation contributed when part of a shelter. */
  insulation?: number;
  /** Damage per second while overlapping (cactus, thorns). */
  hurts?: number;
  /** Crops and saplings: growth stages and timing. */
  grow?: { stages: number; days: number; yields?: ItemStackDef[]; tree?: string; light?: number; temp?: [number, number]; needsWater?: boolean };
  /** Visually merges edges with these tiles (e.g. grass with dirt). */
  blend?: string[];
  art: ArtDef;
  flammable?: number;
  /** Generated only (no item places it). */
  natural?: boolean;
}

export interface WallDef {
  id: string;
  name: LocalizedText;
  material?: string;
  hardness: number;
  minTier: number;
  drops?: ItemStackDef[];
  /** Natural walls are generated underground; they drop nothing unless `drops` is set. */
  natural?: boolean;
  transparency?: number;
  insulation?: number;
  art: ArtDef;
}

export type ObjectFunction =
  | { type: 'workstation'; tags: string[]; speed?: number }
  /** `village`: a storehouse — settlers keep the village's food and tools here first. */
  | { type: 'storage'; slots: number; maxWeight: number; tags?: string[]; village?: boolean }
  | { type: 'bed' }
  /** `airtight`: holds air in when closed (see world/lifesupport); `auto`: closes itself this many seconds after opening. */
  | { type: 'door'; hp?: number; airtight?: boolean; auto?: number }
  /** A conveyor that carries only while its circuit condition holds (see industry/circuits). */
  | { type: 'gate' }
  /** Oxygen generator: with power, a sealed room of up to `area` tiles around it holds air kept at least `warm` °C. */
  | { type: 'lifesupport'; area: number; warm?: number }
  /** A wall piece monsters batter (to `hp`) rather than climb; settlers cannot pass it (see world/doors). */
  | { type: 'barrier'; hp?: number }
  /** Where guards gather when a raid comes from this side of the village (see settlement/director). */
  | { type: 'guardpost' }
  | { type: 'light'; radius: number }
  | { type: 'heat'; radius: number; amount: number; fuel?: string; burnRate?: number }
  | { type: 'research'; points: number; fields?: string[] }
  | { type: 'comfort'; value: number }
  | { type: 'loot'; table: string }
  /** Trading post: a market whose stock is restocked daily by caravans (an external boundary). */
  | { type: 'market'; treasury: number; tax?: number; stock: Array<{ item: string; target: number }> }
  /** Electric network member: generator ('source', fuel or solar), consumer ('sink') or pole ('node'). */
  /** Power grid member. Batteries charge and discharge at up to `watts` and hold `store` joules. */
  /**
   * Power: sources burn fuel, follow the sun, or (steam / lava) feed on the liquid network they
   * touch; `efficiency` scales the joules a fuel unit gives (steam engines get more than burners).
   */
  | { type: 'power'; role: 'source' | 'sink' | 'node' | 'battery'; watts?: number; range?: number; source?: 'fuel' | 'solar' | 'steam' | 'lava'; store?: number; efficiency?: number }
  /** A 1×1 belt that carries dropped items lying on it (and walkers) at `speed` tiles/s. */
  /** Belt; a `ramp` lifts what it carries one tile up (entered from the belt below its low end). */
  | { type: 'conveyor'; speed: number; ramp?: boolean }
  /** On a belt: items matching its filter drop out through the bottom into what is below. */
  | { type: 'sorter' }
  /** On a belt: a belt line ending just above it drops items in only where the line has a gap. */
  | { type: 'merger' }
  /** Blows when its power network is overloaded, cutting consumers of priority `cut` (3 low, 2 normal) and lower until replaced. */
  | { type: 'fuse'; cut?: number }
  /** A lookout: archers stand on its top and shoot raiders from above (`archers`: how many fit). */
  | { type: 'watchtower'; archers: number }
  /** A rocket stands on it once it holds `parts` rocket parts; fuel in it flies the rocket (see world/rocket). */
  /** `dock`: a station docking port — needs no open sky above it there, and rockets arriving at a station berth at one first. */
  | { type: 'launchpad'; parts: number; dock?: boolean }
  /** Gravity generator: with power, the closed room of up to `area` tiles around it has `strength` gravity (see world/gravity). */
  | { type: 'gravity'; area: number; strength: number }
  /** Cargo pad: a cargo rocket in its hold carries the rest of the hold to a cargo pad on another world (see world/cargo). */
  | { type: 'cargopad' }
  | { type: 'droneport'; drones: number; range: number; /** tiles a second */ speed?: number; /** items a drone carries */ carry: number }
  /** Moves items from the storage behind it to the belt or storage in front, `rate` items/s (needs power). */
  | { type: 'inserter'; rate: number }
  /** Automatic crafting machine: runs a chosen recipe of these station tags while powered. */
  | { type: 'crafter'; tags: string[]; speed?: number }
  /**
   * Liquid network member (joined to fluid objects it touches edge to edge). `capacity` in liquid
   * units (255 = one full tile); pumps draw and outlets release up to `rate` units/s; sprinklers
   * use `rate` units/s of water to water crops within `radius`.
   */
  | { type: 'fluid'; role: 'pipe' | 'pump' | 'tank' | 'outlet' | 'sprinkler' | 'intake' | 'well'; capacity: number; /** units a second (a well's at richness 1) */ rate?: number; radius?: number; /** intake: joules a unit of liquid gives a machine */ joulesPerUnit?: number };

export interface ObjectDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  category: string;
  /** Footprint in tiles [width, height]; anchored at the bottom-left tile. */
  size: [number, number];
  /** Collision: none, full (closed door) or top (one-way platform on its top row). */
  solid?: 'none' | 'full' | 'top';
  /** A ladder up the whole height in this column of the footprint (0 = leftmost), climbable like a ladder tile. */
  ladder?: number;
  /** Placement anchor: floor = needs solid tiles below every column, wall = needs back walls, ceiling = solid above. */
  anchor: 'floor' | 'wall' | 'ceiling' | 'floorOrWall' | 'any';
  hardness: number;
  /** Item that places this object (dropped when removed unless `drops` is set). */
  item?: string;
  drops?: ItemStackDef[];
  light?: [number, number, number];
  functions?: ObjectFunction[];
  requires?: { skills?: string[]; techs?: string[] };
  /** Procedural sprite id (src/client/art/sprites) and palette; `tall`: drawn this many tiles high (above the footprint). */
  art: { sprite: string; colors: string[]; tall?: number };
  /** Worldgen-only object (ancient chests, terminals). */
  natural?: boolean;
}

export interface TreeDef {
  id: string;
  name: LocalizedText;
  trunk: string; // tile id
  leaves?: string; // tile id
  shape: 'round' | 'pine' | 'palm' | 'tall' | 'cactus' | 'dead' | 'mushroom' | 'bush';
  height: [number, number];
  /** Item dropped occasionally when felled (seeds/saplings). */
  seed?: string;
}

export interface BiomeDef {
  id: string;
  name: LocalizedText;
  /** Climate envelope used by the Whittaker-style classifier. */
  temp: [number, number];
  moisture: [number, number];
  /** Special placement rules handled by the geography generator. */
  special?: 'ocean' | 'beach' | 'mountain' | 'volcanic';
  surface: string; // top tile
  soil: string; // tiles under the surface
  soilDepth: [number, number];
  stone?: string; // shallow stone override (sandstone in deserts)
  wall: string; // natural background wall underground
  trees?: Array<{ tree: string; density: number }>;
  plants?: Array<{ tile: string; density: number }>;
  fauna?: string[];
  fertility: number;
  windiness?: number;
  /** Parallax/sky palette. */
  colors: { sky: string; horizon: string; far: string; mid: string; near: string };
  /** Precipitation becomes snow here. */
  snowy?: boolean;
  /** Planets (ids from `planets`) this biome grows on. Absent: the home world only. */
  planets?: string[];
}

/**
 * An ore rule: veins of `tile` replace rock between depths minY..maxY wherever the rule's noise
 * (sampled at `scale`) is above `threshold` (higher = rarer). Rules run in load order and the first
 * match wins. `planets` limits a rule to some worlds; absent = the home world only.
 */
export interface OreDef {
  id: string;
  tile: string;
  minY: number;
  maxY: number;
  scale: number;
  threshold: number;
  planets?: string[];
}

/**
 * A place a rocket can fly to: a planet (generated from home-world parameters with overrides,
 * from its own biomes) or an orbital station (empty space around a starting platform).
 */
export interface PlanetDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  kind: 'planet' | 'station';
  /** Overrides of the home world's generation parameters (gravity, atmosphere, ocean, ...). */
  params?: Partial<Record<'seaLevel' | 'baseTemp' | 'tempAmp' | 'ocean' | 'mountains' | 'roughness' | 'gravity' | 'atmosphere', number>>;
  /** World width in tiles (a power of two). Absent: as wide as the home world. */
  width?: number;
  /** Biomes preferred for the landing site (absent: grassland, forest, savanna). */
  landing?: string[];
  /** Rocket fuel burned to take off from here. */
  launchFuel: number;
  /** Techs needed before a rocket can fly here. */
  requires?: string[];
  /** Where it sits on the orbit map: distance from the centre (0..1), angle (degrees), drawn size and colour. */
  orbit: { radius: number; angle: number; size: number; color: string };
  /** The world the game starts on. Exactly one planet is home. */
  home?: boolean;
}

export interface SkillEffect {
  type: 'modifier' | 'unlock_recipe' | 'unlock_object' | 'unlock_action';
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
  unlocks: { recipes?: string[]; objects?: string[]; modifiers?: ModifierDef[]; capabilities?: string[] };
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
  /** 2D body: size in tiles, locomotion and procedural sprite shape. */
  body: { w: number; h: number; move: 'walk' | 'hop' | 'fly' | 'swim'; shape: string; color2?: string };
  /** Vertical zone where the species lives. */
  zone: Array<'surface' | 'underground' | 'cavern' | 'abyss' | 'water' | 'sky'>;
  /** Boss encounter definition. */
  boss?: { phases: number; title?: LocalizedText };
}

/** Settler personality trait (data-driven: work speed, needs, mood, courage, skills). */
export interface TraitDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  /** Work speed multiplier (1 = normal). */
  work?: number;
  /** Constant mood offset. */
  mood?: number;
  /** Need decay multipliers. */
  hunger?: number;
  rest?: number;
  social?: number;
  /** Mood from meals multiplier. */
  mealMood?: number;
  /** Fights monsters instead of fleeing, and is not upset by them. */
  brave?: boolean;
  /** Multiplier for being upset by monsters. */
  fear?: number;
  /** Max health multiplier. */
  health?: number;
  /** Skill bonuses by job skill (farming, hauling, combat). */
  skills?: Record<string, number>;
  /** Traits that cannot be combined with this one. */
  opposes?: string[];
  /** Multiplier for how often a chat with them turns into an argument. */
  argue?: number;
  /** Multiplier for how much others warm to them in a good chat. */
  charm?: number;
}

/** A naming culture for generated people: name syllables and appearance palettes. */
export interface CultureDef {
  id: string;
  name: LocalizedText;
  /** Given name = one syllable from `first` + one from `second`, written per language. */
  first: Array<{ ko: string; en: string }>;
  second: Array<{ ko: string; en: string }>;
  skins: string[];
  hairs: string[];
  outfits: string[];
  /** Belt and collar colours (a default set when absent). */
  trims?: string[];
  /** Hats worn, one picked per person (0 none, 1 cap, 2 headscarf, 3 straw hat, 4 hood; repeat to weight). */
  hats?: number[];
  /** Chance of a beard (0..1). */
  beards?: number;
  /** The trades its walking merchants follow (one is picked per visit; see settlement/merchant). */
  merchants?: MerchantKindDef[];
}

export interface MerchantKindDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  /** What they bring: each item and how many (the stall's target stock). */
  stock: Array<{ item: string; target: number }>;
  /** Visits the village must have had before this trade first comes. */
  after?: number;
  /** Relative chance among the trades that can come (default 1). */
  weight?: number;
  /** Price leaning on their own wares (1 = the market price; 0.9 sells cheap, 1.3 dear). */
  markup?: number;
  /** What they look for and pay more (or less) for, first match wins: an item id, `cat:<category>` or `tag:<tag>`. */
  wants?: TradeWant[];
  /** What they pay for anything else, relative to the market (default 1; 0 = they buy nothing else). */
  others?: number;
}

export interface TradeWant {
  match: string;
  mult: number;
}

/** Loot table rolled when a worldgen container is first opened. */
export interface LootTableDef {
  id: string;
  /** Number of weighted rolls [min, max]. */
  rolls: [number, number];
  entries: Array<{ item: string; count: [number, number]; weight: number }>;
  /** Always included. */
  guaranteed?: ItemStackDef[];
  /** Credits found. */
  coins?: [number, number];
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
  tiles?: TileDef[];
  walls?: WallDef[];
  objects?: ObjectDef[];
  trees?: TreeDef[];
  biomes?: BiomeDef[];
  skills?: SkillDef[];
  techs?: TechDef[];
  effects?: EffectDef[];
  species?: SpeciesArchetypeDef[];
  sets?: EquipmentSetDef[];
  backgrounds?: BackgroundDef[];
  loot?: LootTableDef[];
  traits?: TraitDef[];
  cultures?: CultureDef[];
  goals?: GoalDef[];
  quests?: QuestDef[];
  ores?: OreDef[];
  planets?: PlanetDef[];
  /** Ids to remove from earlier packs (mods may disable content). */
  remove?: Partial<Record<ContentKind, string[]>>;
}

export type ContentKind = Exclude<keyof ContentPack, 'remove'>;

export const CONTENT_KINDS: readonly ContentKind[] = [
  'attributes', 'stats', 'damageTypes', 'materials', 'items', 'recipes', 'tiles', 'walls', 'objects', 'trees', 'biomes', 'skills', 'techs', 'effects', 'species', 'sets', 'backgrounds', 'loot', 'traits', 'cultures', 'goals', 'quests', 'ores', 'planets',
];

export interface ModPack {
  manifest: ModManifest;
  content: ContentPack;
}

/**
 * A settler's personal goal. Counter measures (meals, harvested, hauled, kills, festivals, gifts)
 * count from when the goal was taken up; level measures (friends, comfort, skill) are read as they are.
 */
/** A kind of errand villagers ask players for (see settlement/quests). */
export type QuestKind = 'deliver' | 'hunt' | 'visit';

export interface QuestDef {
  id: string;
  name: LocalizedText;
  /** What the giver says; {n}, {item}, {species} and {place} are filled in. */
  desc: LocalizedText;
  kind: QuestKind;
  /** deliver: the goods it may ask for (one is picked). */
  items?: string[];
  /** hunt: the species it may ask for (one is picked); 'local' is whatever raids the village's ground. */
  species?: string[];
  /** visit: the kind of place to reach (another one than the giver's village). */
  place?: 'trader_camp' | 'village';
  /** How many to bring or kill [min, max] (visit: always 1). */
  count?: [number, number];
  /** Days to finish it in (absent: no limit). */
  days?: number;
  /** World day from which it is asked, and reputation with the village it needs. */
  minDay?: number;
  minRep?: number;
  /** How likely it is to be picked against the others (default 1). */
  weight?: number;
  /** Coin from the village market (base + perUnit × count), a thing to keep, and reputation (default 1). */
  reward: { coin: number; perUnit?: number; item?: string; itemCount?: number; rep?: number };
}

export type GoalMeasure = 'friends' | 'meals' | 'comfort' | 'harvested' | 'hauled' | 'kills' | 'festivals' | 'skill' | 'gifts';
export interface GoalDef {
  id: string;
  name: LocalizedText;
  desc?: LocalizedText;
  measure: GoalMeasure;
  target: number;
  /** For measure 'skill': which skill (farming, hauling, combat). */
  skill?: string;
  /** Mood of the memory left when it is reached. */
  mood: number;
  /** Jobs and traits that make this goal three times likelier to be chosen. */
  jobs?: string[];
  traits?: string[];
  reward?: GoalReward;
}

/** What reaching a goal brings besides its good memory. */
export interface GoalReward {
  /** Skill levels gained (farming, hauling, combat), each capped at 10. */
  skills?: Record<string, number>;
  /** Opinion of every player (−100..100) raised by this much. */
  opinion?: number;
  /** A keepsake rolled from this loot table, left in the village stores (or at their home) for the players. */
  gift?: string;
  /** Days of working 20 % faster. */
  inspired?: number;
}
