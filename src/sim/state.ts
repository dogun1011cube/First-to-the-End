/**
 * GameState — the complete persistent world as plain JSON.
 * No classes, Maps or Sets: everything here serializes directly into saves and network snapshots.
 * High-frequency or derivable data lives in `Transient` (see context.ts) and is never saved.
 */
import type { AttrId, EquipSlot } from './content/types';
import type { ModRef } from '../core/serialize';

export const SAVE_VERSION = 1;
/** Simulated seconds per in-game day. */
export const DAY = 1200;
export const SEASON_DAYS = 8;
export const YEAR_DAYS = SEASON_DAYS * 4;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

// ───────────────────────── Items & inventories (SYSTEM 05) ─────────────────────────

export interface ItemInstance {
  /** Persistent unique id for non-stackable items (tools, weapons, armor, artifacts). */
  uid: string;
  durability?: number;
  quality?: number; // 0..3 crafted quality multiplier
  mods?: string[]; // technological modifications
  meta?: Record<string, string | number>;
}

export interface ItemStack {
  item: string;
  count: number;
  inst?: ItemInstance;
  /** Freshness 0..1 for perishables (1 = fresh). */
  fresh?: number;
}

export interface InventoryState {
  id: string;
  slots: Array<ItemStack | null>;
  maxWeight: number;
  owner?: string;
  /** Restrict accepted item categories/tags (empty = anything). */
  accepts?: string[];
  /** Storage environment (refrigerated slows spoilage). */
  env?: 'normal' | 'cold' | 'sealed';
}

// ───────────────────────── Player entity (SYSTEM 01..08) ─────────────────────────

export interface EffectInstance {
  id: string; // effect def id
  stacks: number;
  startedAt: number;
  expiresAt: number; // Infinity is not JSON-safe: use -1 for permanent
  nextTickAt: number;
  source: string;
  intensity: number;
}

export interface Vitals {
  health: number;
  stamina: number;
  hunger: number; // 100 = full, 0 = starving
  thirst: number; // 100 = hydrated
  fatigue: number; // 0 = rested, 100 = exhausted
  bodyTemp: number; // deviation from comfort in °C (0 = comfortable)
  oxygen: number; // 0..100
}

export interface PlayerState {
  id: string;
  identity: {
    name: string;
    accountId?: string;
    appearance: { body: number; skin: string; hair: string; outfit: string };
    createdAt: number;
    background: string;
  };
  attributes: { base: Record<AttrId, number>; unspent: number };
  progression: {
    level: number;
    xp: number; // xp into current level
    totalXp: number;
    categoryXp: Record<string, number>;
    /** Recent action keys -> diminishing returns memory (exploit resistance). */
    recent: Record<string, { n: number; t: number }>;
    achievements: string[];
    specialization?: string;
  };
  skills: { unlocked: string[]; points: number; respecs: number };
  inventoryId: string;
  equipment: Partial<Record<EquipSlot, ItemStack>>;
  hotbar: Array<string | null>; // item ids
  vitals: Vitals;
  effects: EffectInstance[];
  location: { siteId: string; x: number; y: number; z: number; yaw: number };
  social: { reputation: Record<string, number>; factions: string[] };
  knowledge: { recipes: string[]; discoveries: string[]; sites: string[]; surveyed: string[] };
  wallet: number;
  status: { alive: boolean; mode: 'survival' | 'creative'; respawn?: { siteId: string; x: number; y: number; z: number }; deaths: number };
  stats: Record<string, number>;
  online?: boolean;
}

// ───────────────────────── World (SYSTEM 13..17, 48, 61) ─────────────────────────

export interface NodeDelta {
  amount: number;
  t: number; // last update time (regeneration is integrated lazily)
  cleared?: boolean; // permanently removed (e.g. built over)
}

export interface StructureState {
  id: string;
  def: string;
  siteId: string;
  x: number;
  y: number;
  z: number;
  rot: number; // quarter turns 0..3
  owner: string; // player id or faction id
  hp: number;
  /** Construction progress 0..1. Functions only operate when complete. */
  built: number;
  condition: number; // maintenance 0..1
  support: number; // structural stability 0..1 (cached by structural system)
  inventoryId?: string;
  placedAt: number;
  state: Record<string, number | string | boolean>;
}

export interface GroundItem {
  id: string;
  stack: ItemStack;
  x: number;
  y: number;
  z: number;
  t: number;
}

export interface RegionState {
  /** Habitat quality 0..1 (reduced by harvesting/construction, restored by ecology). */
  habitat: number;
  pollution: number; // arbitrary units, decays naturally
  soil: number; // fertility 0..1
  water: number; // water quality 0..1
  /** Species populations (individuals) in this region. */
  pop: Record<string, number>;
  /** Producer biomass index 0..1 (vegetation cover). */
  biomass: number;
}

export interface CreatureState {
  id: string;
  species: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  regionIndex: number;
  ai: {
    state: string;
    target?: string;
    since: number;
    homeX: number;
    homeZ: number;
    alert: number;
    /** Time the creature was last damaged by an attacker. */
    hurtAt?: number;
    /** State-specific timer (idle/wander/flee/attack phases). */
    until?: number;
    /** Current movement goal. */
    gx?: number;
    gz?: number;
    /** Earliest time of the next attack. */
    nextAttack?: number;
  };
  effects: EffectInstance[];
  traits?: Record<string, number>;
  boss?: boolean;
}

export interface SiteState {
  id: string;
  name: string;
  planetId: string;
  cell: { x: number; y: number };
  seed: number;
  size: number; // meters along each side
  nodes: Record<string, NodeDelta>;
  structures: Record<string, StructureState>;
  creatures: Record<string, CreatureState>;
  groundItems: Record<string, GroundItem>;
  regions: RegionState[]; // REGION_GRID x REGION_GRID
  /** Deposits extracted by machines: key = "mineral:gx:gz" -> remaining units. */
  deposits: Record<string, number>;
  /** Fog of war: explored 16 m cells as a bitset (array of 32-bit ints). */
  explored: number[];
  spawn: Vec3;
  settlements: string[];
}

// ───────────────────────── Strategic layers (filled by later systems) ─────────────────────────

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
  points: number; // banked research points
  active: string | null;
  progress: Record<string, number>;
  completed: string[];
  /** Running log of discoveries that granted research. */
  log: Array<{ t: number; source: string; points: number }>;
}

export interface MarketGood {
  stock: number;
  target: number; // desired stock (days of demand)
  basePrice: number;
  price: number;
  demand: number; // units per day (moving average)
  supply: number; // units per day (moving average)
  history: number[]; // daily closing prices (bounded)
}

export interface MarketState {
  id: string;
  name: string;
  siteId: string;
  ownerFaction: string;
  structureId?: string;
  treasury: number;
  taxRate: number;
  goods: Record<string, MarketGood>;
  /** Units traded today per item (for analytics). */
  volume: Record<string, number>;
  lastDay: number;
}

export interface EnterpriseState {
  id: string;
  name: string;
  kind: string; // business category
  ownerFaction: string;
  owner: string; // player id or faction id
  settlementId: string;
  structureIds: string[];
  /** Production lines: recipe -> runs per day target. */
  recipe: string;
  employees: number;
  wage: number;
  cash: number;
  inventoryId: string;
  efficiency: number;
  revenue: number; // today
  expenses: number; // today
  history: Array<{ day: number; revenue: number; expenses: number; output: number }>;
  status: 'active' | 'idle' | 'insolvent' | 'closed';
  reputation: number;
}

export interface SettlementState {
  id: string;
  name: string;
  siteId: string;
  factionId: string;
  center: Vec3;
  radius: number;
  founded: number;
  population: number;
  /** Aggregated household money (NPC savings). */
  householdCash: number;
  marketId: string;
  enterprises: string[];
  housing: number;
  jobs: number;
  employed: number;
  happiness: number; // 0..1
  needs: Record<string, number>; // satisfaction 0..1 per need (food, water, goods, housing, safety)
  taxRate: number;
  history: Array<{ day: number; pop: number; happiness: number; cash: number }>;
  culture?: string;
}

export interface HistoryEntry {
  t: number;
  day: number;
  kind: string;
  text: string;
  actor?: string;
  siteId?: string;
  importance: number; // 0..1
  data?: Record<string, string | number>;
}

export interface WorldSettings {
  preset: string;
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
  survival: { enabled: boolean; hungerRate: number; thirstRate: number; temperature: number };
  enemies: { enabled: boolean; density: number; aggression: number };
  physicsFidelity: 'low' | 'medium' | 'high';
  economyComplexity: 'simple' | 'standard' | 'detailed';
  timeScale: number;
  creativeAllowed: boolean;
  /** FTL communication enabled as a world rule (SYSTEM 76). */
  ftlComms: boolean;
  /** Player-versus-player damage (multiplayer servers). */
  pvp?: boolean;
}

export interface UniverseState {
  id: string;
  seed: number;
  name: string;
  params: Record<string, number>;
  homeSystem: string;
  homePlanet: string;
  discoveredSystems: string[];
}

export interface GameState {
  version: number;
  meta: {
    id: string;
    name: string;
    seed: string;
    createdAt: string;
    time: number; // simulated seconds since world start
    tick: number;
    gameVersion: string;
    mods: ModRef[];
    settings: WorldSettings;
  };
  ids: { next: number };
  universe: UniverseState;
  planets: Record<string, PlanetRecord>;
  sites: Record<string, SiteState>;
  players: Record<string, PlayerState>;
  inventories: Record<string, InventoryState>;
  factions: Record<string, FactionState>;
  research: Record<string, ResearchState>;
  markets: Record<string, MarketState>;
  enterprises: Record<string, EnterpriseState>;
  settlements: Record<string, SettlementState>;
  history: HistoryEntry[];
  /** Extension slots for later systems (each system owns one key). Kept JSON-only. */
  ext: Record<string, unknown>;
}

export interface PlanetRecord {
  id: string;
  systemId: string;
  name: string;
  seed: number;
  /** Physical parameters snapshot (generated once, stored for stability across generator updates). */
  physical: Record<string, number | string | boolean>;
  /** Persistent environmental deltas (terraforming, pollution, temperature offset). */
  deltas: Record<string, number>;
  sites: string[];
  discovered: boolean;
}

export const REGION_GRID = 8;
