/**
 * GameState — the complete persistent world as plain JSON (tile chunks are persisted alongside it
 * as RLE deltas, see world/chunks.ts). No classes, Maps or Sets: everything here serializes
 * directly into saves and network snapshots. High-frequency or derivable data lives in `Transient`.
 */
import type { AttrId, EquipSlot } from './content/types';
import type { ModRef } from '../core/serialize';
import type { PlanetParams } from './world/geography';
import type { WorldSize } from './world/constants';

/** v1 = 3D prototype (incompatible world model), v2 = 2D tile world. */
export const SAVE_VERSION = 3;
/** Simulated seconds per in-game day. */
export const DAY = 1200;
export const SEASON_DAYS = 8;
export const YEAR_DAYS = SEASON_DAYS * 4;
export const HOTBAR = 10;

export interface Vec2 {
  x: number;
  y: number;
}

// ───────────────────────── Items & inventories ─────────────────────────

export interface ItemInstance {
  uid: string;
  durability?: number;
  quality?: number;
  mods?: string[];
  meta?: Record<string, string | number>;
}

export interface ItemStack {
  item: string;
  count: number;
  inst?: ItemInstance;
  /** Freshness 0..1 for perishables. */
  fresh?: number;
}

export interface InventoryState {
  id: string;
  slots: Array<ItemStack | null>;
  maxWeight: number;
  owner?: string;
  accepts?: string[];
  env?: 'normal' | 'cold' | 'sealed';
}

// ───────────────────────── Player ─────────────────────────

export interface EffectInstance {
  id: string;
  stacks: number;
  startedAt: number;
  expiresAt: number; // -1 = permanent
  nextTickAt: number;
  source: string;
  intensity: number;
}

export interface Vitals {
  health: number;
  stamina: number;
  hunger: number; // 100 = full
  thirst: number; // 100 = hydrated
  fatigue: number; // 0 = rested
  bodyTemp: number; // deviation from comfort (°C)
  oxygen: number;
}

/**
 * How a person (player or settler) looks. The first five are set for everyone; the rest were added
 * later (absent = none: no beard, no hat, the plain belt, no grey).
 */
export interface Appearance {
  /** Build: 0 average, 1 broad, 2 slim, 3 stout (settlement/body.ts). */
  body: number;
  skin: string;
  hair: string;
  outfit: string;
  /** 0 short, 1 long, 2 spiky, 3 buzzed, 4 ponytail, 5 bun, 6 bald. */
  hairStyle?: number;
  /** 0 none, 1 stubble, 2 short beard, 3 full beard. */
  beard?: number;
  /** 0 none, 1 cap, 2 headscarf, 3 straw hat, 4 hood. */
  hat?: number;
  hatColor?: string;
  /** Belt, collar and buckle colour. */
  trim?: string;
  /** 0..1: how grey the hair has gone. */
  grey?: number;
  /** -1 short, 0 middling (absent), 1 tall. */
  height?: number;
}

export interface PlayerState {
  id: string;
  identity: {
    name: string;
    accountId?: string;
    appearance: Appearance;
    createdAt: number;
    background: string;
  };
  attributes: { base: Record<AttrId, number>; unspent: number };
  progression: {
    level: number;
    xp: number;
    totalXp: number;
    categoryXp: Record<string, number>;
    recent: Record<string, { n: number; t: number }>;
    achievements: string[];
    specialization?: string;
  };
  skills: { unlocked: string[]; points: number; respecs: number };
  /** Inventory slots 0..HOTBAR-1 are the hotbar. */
  inventoryId: string;
  selected: number;
  equipment: Partial<Record<EquipSlot, ItemStack>>;
  vitals: Vitals;
  effects: EffectInstance[];
  /** Feet position (center-bottom of the body) in tiles. */
  location: { x: number; y: number; facing: 1 | -1 };
  social: { reputation: Record<string, number>; factions: string[] };
  knowledge: { recipes: string[]; discoveries: string[]; biomes: string[]; structures: string[] };
  wallet: number;
  status: { alive: boolean; mode: 'survival' | 'creative'; respawn?: Vec2; deaths: number };
  stats: Record<string, number>;
  /** Container (object id) the player currently has open. */
  openObject?: string;
  online?: boolean;
}

// ───────────────────────── World entities ─────────────────────────

export interface ObjectState {
  id: string;
  def: string;
  /** Bottom-left tile. */
  x: number;
  y: number;
  owner: string;
  hp: number;
  placedAt: number;
  inventoryId?: string;
  /** Worldgen origin key (so removed worldgen objects are not regenerated). */
  wg?: string;
  state: Record<string, number | string | boolean>;
}

export interface DropState {
  id: string;
  stack: ItemStack;
  x: number;
  y: number;
  vx: number;
  vy: number;
  t: number;
  /** Player that dropped it (cannot re-pick for a moment). */
  by?: string;
}

export interface CreatureState {
  id: string;
  species: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  hp: number;
  maxHp: number;
  region: number;
  ai: {
    state: string;
    target?: string;
    since: number;
    homeX: number;
    alert: number;
    hurtAt?: number;
    until?: number;
    gx?: number;
    gy?: number;
    nextAttack?: number;
    phase?: number;
  };
  effects: EffectInstance[];
  traits?: Record<string, number>;
  boss?: boolean;
}

export interface RegionState {
  /** Habitat quality 0..1 (reduced by clearing and building). */
  habitat: number;
  pollution: number;
  /** Species populations (individuals) in this region. */
  pop: Record<string, number>;
  biomass: number;
  lastDay: number;
}

export interface WorldState {
  seed: string;
  size: WorldSize;
  width: number;
  planet: PlanetParams;
  /** Planet id (content `planets`) this world is; absent = the home planet. */
  location?: string;
  spawn: Vec2;
  /** Worldgen objects removed by players (keys "x,y"). */
  removedWg: Record<string, 1>;
  /** Ecology regions (index = floor(x / REGION_W)). */
  regions: Record<string, RegionState>;
  /** Explored chunk bitset (base64 of bytes, 1 bit per chunk). */
  explored: string;
  /** Planted tiles awaiting growth: key "x,y" -> planted time. */
  plants: Record<string, number>;
  /** Discovered structures (ids). */
  discovered: string[];
}

export interface FactionState {
  id: string;
  name: string;
  kind: 'player' | 'settlement' | 'civilization' | 'enterprise';
  members: string[];
  treasury: number;
  reputation: Record<string, number>;
  techs: string[];
  color: string;
}

export interface ResearchState {
  factionId: string;
  points: number;
  active: string | null;
  progress: Record<string, number>;
  completed: string[];
  log: Array<{ t: number; source: string; points: number }>;
}

export interface MarketGood {
  stock: number;
  target: number;
  basePrice: number;
  price: number;
  demand: number;
  supply: number;
  history: number[];
}

export interface MarketState {
  id: string;
  name: string;
  ownerFaction: string;
  objectId?: string;
  /** Visiting merchant (settlement NPC) who carries this market; trade within reach of them. */
  npcId?: string;
  /** A trader's leanings (copied from their trade when the stall opens): their price on what they
   * sell, what they look for when buying (first match: an item id, `cat:<category>`, `tag:<tag>`)
   * and what they pay for anything else (0 = nothing). Absent: market prices, buys anything. */
  markup?: number;
  wants?: Array<{ match: string; mult: number }>;
  others?: number;
  x?: number;
  treasury: number;
  taxRate: number;
  goods: Record<string, MarketGood>;
  volume: Record<string, number>;
  lastDay: number;
}

export interface HistoryEntry {
  t: number;
  day: number;
  kind: string;
  text: string;
  actor?: string;
  importance: number;
  data?: Record<string, string | number>;
}

export interface WorldSettings {
  preset: string;
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
  survival: { enabled: boolean; hungerRate: number; thirstRate: number; temperature: number };
  enemies: { enabled: boolean; density: number; aggression: number };
  economyComplexity: 'simple' | 'standard' | 'detailed';
  timeScale: number;
  creativeAllowed: boolean;
  pvp?: boolean;
}

export interface GameState {
  version: number;
  meta: {
    id: string;
    name: string;
    seed: string;
    createdAt: string;
    time: number;
    tick: number;
    gameVersion: string;
    mods: ModRef[];
    settings: WorldSettings;
  };
  ids: { next: number };
  world: WorldState;
  players: Record<string, PlayerState>;
  inventories: Record<string, InventoryState>;
  objects: Record<string, ObjectState>;
  creatures: Record<string, CreatureState>;
  drops: Record<string, DropState>;
  factions: Record<string, FactionState>;
  research: Record<string, ResearchState>;
  markets: Record<string, MarketState>;
  history: HistoryEntry[];
  /** Extension slots for later systems (each system owns one key). Kept JSON-only. */
  ext: Record<string, unknown>;
  /** Worlds not in play (other planets), each kept whole while nobody is there (see world/travel). */
  away?: Record<string, AwayWorld>;
}

/** A world nobody is on: everything that lives on it, frozen until someone comes back. */
export interface AwayWorld {
  world: WorldState;
  objects: Record<string, ObjectState>;
  creatures: Record<string, CreatureState>;
  drops: Record<string, DropState>;
  markets: Record<string, MarketState>;
  /** Inventories of its objects, settlers, drones and dropped packs. */
  inventories: Record<string, InventoryState>;
  /** Its share of `ext` (settlement, drones, trade routes, weather, climate). */
  ext: Record<string, unknown>;
  /** Its modified chunks, as a save stores them. */
  chunks: { palette: { tiles: string[]; walls: string[] }; chunks: Record<string, string> };
  /** Respawn points players chose on it. */
  respawn: Record<string, Vec2>;
  /** Game time it was left at. */
  left: number;
}

export const REGION_W = 256;
