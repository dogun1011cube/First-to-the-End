/**
 * Save/load. A save is a versioned, checksummed envelope of the JSON GameState plus the modified
 * tile chunks (RLE deltas with an id palette). Storage backends (browser IndexedDB, server files,
 * JSON export) wrap these pure functions.
 *
 * Version history: v1 = 3D prototype (incompatible world model: such saves are reported, never
 * deleted), v2 = 2D tile world, v3 = settlers' later looks (beard, hat, trim, grey).
 */
import { MigrationRegistry, makeEnvelope, openEnvelope, type LoadResult, type SaveEnvelope } from '../core/serialize';
import type { ContentDB } from './content/loader';
import { GAME_VERSION } from './content/loader';
import { SAVE_VERSION, type Appearance, type GameState } from './state';
import { fillLooks } from './settlement/looks';
import type { SavedChunks } from './world/chunks';

export const migrations = new MigrationRegistry();
migrations.add(0, (s) => {
  const st = s as Record<string, unknown>;
  st.ext = st.ext ?? {};
  st.history = st.history ?? [];
  return st;
});
migrations.add(1, () => {
  throw new Error('incompatible_3d_save');
});
migrations.add(2, (s) => {
  // v3: settlers get beards, hats, trims and grey hair (rolled from their id).
  const st = s as { ext?: { settlement?: { npcs?: Record<string, { id: string; appearance?: Appearance }> } } };
  for (const n of Object.values(st.ext?.settlement?.npcs ?? {})) if (n.appearance) fillLooks(n.appearance, n.id);
  return st;
});

migrations.add(3, (s) => {
  // v4: orbital stations are weightless (they had a light 0.45 g); gravity generators give it back.
  const st = s as { world?: { location?: string; planet?: { gravity?: number; void?: boolean } }; away?: Record<string, { world?: { planet?: { gravity?: number; void?: boolean } } }> };
  const fix = (pl?: { gravity?: number; void?: boolean }) => { if (pl?.void) pl.gravity = 0; };
  fix(st.world?.planet);
  for (const a of Object.values(st.away ?? {})) fix(a.world?.planet);
  return st;
});

export interface SaveBundle {
  envelope: SaveEnvelope<GameState>;
  chunks: SavedChunks;
}

export function serializeGame(state: GameState, slot: string): SaveEnvelope<GameState> {
  return makeEnvelope(state, { version: SAVE_VERSION, gameVersion: GAME_VERSION, slot, mods: state.meta.mods });
}

export function makeBundle(state: GameState, chunks: SavedChunks, slot: string): SaveBundle {
  return { envelope: serializeGame(state, slot), chunks };
}

/** Structural invariants every loaded state must satisfy. */
export function validateGameState(state: GameState, content?: ContentDB): string[] {
  const errs: string[] = [];
  if (!state || typeof state !== 'object') return ['state is not an object'];
  for (const k of ['meta', 'world', 'players', 'inventories', 'objects', 'factions', 'markets'] as const) if (!state[k]) errs.push(`missing ${k}`);
  if (errs.length) return errs;
  if (!Number.isFinite(state.meta.time) || state.meta.time < 0) errs.push('bad time');
  if (!Number.isInteger(state.ids?.next)) errs.push('bad id counter');
  const W = state.world.width;
  if (!Number.isInteger(W) || W < 32 || (W & (W - 1)) !== 0) errs.push('bad world width');
  for (const p of Object.values(state.players)) {
    if (!state.inventories[p.inventoryId]) errs.push(`player ${p.id} inventory missing`);
    if (!Number.isFinite(p.location?.x) || !Number.isFinite(p.location?.y)) errs.push(`player ${p.id} location invalid`);
    if (!Number.isFinite(p.wallet) || p.wallet < 0) errs.push(`player ${p.id} wallet invalid`);
    for (const v of Object.values(p.vitals)) if (!Number.isFinite(v)) errs.push(`player ${p.id} vitals invalid`);
  }
  for (const inv of Object.values(state.inventories)) {
    for (const s of inv.slots) {
      if (!s) continue;
      if (!Number.isInteger(s.count) || s.count <= 0) errs.push(`inventory ${inv.id} bad count`);
    }
  }
  for (const o of Object.values(state.objects)) {
    if (!Number.isFinite(o.x) || !Number.isFinite(o.y)) errs.push(`object ${o.id} invalid position`);
    if (o.inventoryId && !state.inventories[o.inventoryId]) errs.push(`object ${o.id} inventory missing`);
  }
  for (const c of Object.values(state.creatures ?? {})) if (![c.x, c.y, c.hp, c.maxHp].every(Number.isFinite) || !c.ai) errs.push(`creature ${c.id} invalid`);
  for (const m of Object.values(state.markets)) if (!Number.isFinite(m.treasury) || m.treasury < -0.01) errs.push(`market ${m.id} treasury invalid`);
  // Other planets: each a whole world with its own chunks.
  for (const [id, a] of Object.entries(state.away ?? {})) {
    const aw = a?.world?.width;
    if (!a || !a.world || !a.objects || !a.inventories || !a.chunks?.palette || !Number.isInteger(aw) || aw < 32 || (aw & (aw - 1)) !== 0) errs.push(`away world ${id} invalid`);
    else if (a.world.location !== id) errs.push(`away world ${id} misfiled`);
  }
  if (content && state.world.location && content.maps.planets.size && !content.maps.planets.has(state.world.location)) errs.push(`unknown planet ${state.world.location}`);
  return errs;
}

/**
 * Non-fatal content repair after load: items/objects/species removed by a mod change are dropped
 * with warnings instead of failing the whole save.
 */
export function repairContent(state: GameState, content: ContentDB): string[] {
  const warnings: string[] = [];
  // Worlds nobody is on are repaired the same way as the one in play.
  for (const w of [state, ...Object.values(state.away ?? {})]) repairWorld(w, content, warnings);
  for (const p of Object.values(state.players)) {
    for (const [slot, s] of Object.entries(p.equipment)) {
      if (s && !content.maps.items.has(s.item)) {
        warnings.push(`removed unknown equipment ${s.item}`);
        delete p.equipment[slot as keyof typeof p.equipment];
      }
    }
  }
  return warnings;
}

function repairWorld(state: Pick<GameState, 'inventories' | 'objects' | 'creatures' | 'drops'>, content: ContentDB, warnings: string[]): void {
  for (const inv of Object.values(state.inventories)) {
    inv.slots = inv.slots.map((s) => {
      if (s && !content.maps.items.has(s.item)) {
        warnings.push(`removed unknown item ${s.item}`);
        return null;
      }
      return s;
    });
  }
  for (const o of Object.values(state.objects)) {
    if (!content.maps.objects.has(o.def)) {
      warnings.push(`removed unknown object ${o.def}`);
      delete state.objects[o.id];
    }
  }
  for (const c of Object.values(state.creatures)) if (!content.maps.species.has(c.species)) delete state.creatures[c.id];
  for (const d of Object.values(state.drops)) if (!content.maps.items.has(d.stack.item)) delete state.drops[d.id];
}

export function loadGame(raw: unknown, content: ContentDB): LoadResult<GameState> {
  const res = openEnvelope<GameState>(raw, {
    currentVersion: SAVE_VERSION,
    migrations,
    availableMods: content.mods.map((m) => ({ id: m.id, version: m.version })),
    validateState: (s) => validateGameState(s, content),
  });
  if (res.ok && res.state) res.warnings.push(...repairContent(res.state, content));
  return res;
}

export function validateChunks(raw: unknown): SavedChunks | null {
  const c = raw as SavedChunks;
  if (!c || typeof c !== 'object' || !c.palette || !Array.isArray(c.palette.tiles) || !Array.isArray(c.palette.walls) || typeof c.chunks !== 'object') return null;
  return c;
}
