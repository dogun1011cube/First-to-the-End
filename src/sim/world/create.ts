/**
 * New world creation: settings presets, planet parameters and the initial GameState.
 * The terrain itself is never stored at creation — it is generated from the seed on demand.
 */
import { GAME_VERSION, type ContentDB } from '../content/loader';
import { SAVE_VERSION, type GameState, type WorldSettings } from '../state';
import { SIZE_PRESETS, type WorldSize } from './constants';
import { geographyFor } from './runtime';
import { homePlanetParams, type PlanetParams } from './geography';

export const SETTINGS_PRESETS: Record<string, Omit<WorldSettings, 'preset'>> = {
  relaxed: {
    difficulty: 'easy', survival: { enabled: true, hungerRate: 0.6, thirstRate: 0.6, temperature: 0.5 },
    enemies: { enabled: true, density: 0.6, aggression: 0.7 }, economyComplexity: 'simple', timeScale: 1, creativeAllowed: true, pvp: false,
  },
  standard: {
    difficulty: 'normal', survival: { enabled: true, hungerRate: 1, thirstRate: 1, temperature: 1 },
    enemies: { enabled: true, density: 1, aggression: 1 }, economyComplexity: 'standard', timeScale: 1, creativeAllowed: false, pvp: false,
  },
  hardcore: {
    difficulty: 'hard', survival: { enabled: true, hungerRate: 1.3, thirstRate: 1.3, temperature: 1.3 },
    enemies: { enabled: true, density: 1.4, aggression: 1.3 }, economyComplexity: 'detailed', timeScale: 1, creativeAllowed: false, pvp: false,
  },
  peaceful: {
    difficulty: 'peaceful', survival: { enabled: false, hungerRate: 0, thirstRate: 0, temperature: 0 },
    enemies: { enabled: false, density: 0, aggression: 0 }, economyComplexity: 'simple', timeScale: 1, creativeAllowed: true, pvp: false,
  },
  creative: {
    difficulty: 'peaceful', survival: { enabled: false, hungerRate: 0, thirstRate: 0, temperature: 0 },
    enemies: { enabled: false, density: 0, aggression: 0 }, economyComplexity: 'simple', timeScale: 1, creativeAllowed: true, pvp: false,
  },
};

export interface CreateWorldOptions {
  name: string;
  seed: string;
  size?: WorldSize;
  preset?: keyof typeof SETTINGS_PRESETS | string;
  settings?: Partial<WorldSettings>;
  planet?: Partial<PlanetParams>;
  id?: string;
  createdAt?: string;
}

export function makeSettings(preset: string, overrides: Partial<WorldSettings> = {}): WorldSettings {
  const base = SETTINGS_PRESETS[preset] ?? SETTINGS_PRESETS.standard!;
  return { preset, ...JSON.parse(JSON.stringify(base)), ...overrides } as WorldSettings;
}

export function createGameState(content: ContentDB, opts: CreateWorldOptions): GameState {
  const size: WorldSize = opts.size ?? 'medium';
  const width = SIZE_PRESETS[size];
  const planet: PlanetParams = { ...homePlanetParams(width), villages: Math.max(1, Math.round(width / 4096)), ...(opts.planet ?? {}), width };
  const seed = opts.seed.trim() || String(Date.now());
  const geo = geographyFor(content, { seed, planet });
  const sx = geo.spawnX;
  const state: GameState = {
    version: SAVE_VERSION,
    meta: {
      id: opts.id ?? `w${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: opts.name.trim() || 'World',
      seed,
      createdAt: opts.createdAt ?? new Date().toISOString(),
      time: 1200 * 0.3, // start at morning (DAY * 0.3)
      tick: 0,
      gameVersion: GAME_VERSION,
      mods: content.mods.map((m) => ({ id: m.id, version: m.version })),
      settings: makeSettings(opts.preset ?? 'standard', opts.settings),
    },
    ids: { next: 1 },
    world: {
      seed, size, width, planet,
      spawn: { x: sx + 0.5, y: geo.surface[sx]! },
      removedWg: {}, regions: {}, explored: '', plants: {}, discovered: [],
    },
    players: {},
    inventories: {},
    objects: {},
    creatures: {},
    drops: {},
    factions: {},
    research: {},
    markets: {},
    history: [],
    ext: {},
  };
  return state;
}
