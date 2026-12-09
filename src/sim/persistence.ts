/**
 * SYSTEM: save/load. Versioned envelopes with checksums, migrations, mod requirements and
 * state invariant validation. Storage backends (browser IndexedDB/localStorage, server files)
 * wrap these pure functions.
 */
import { MigrationRegistry, makeEnvelope, openEnvelope, type LoadResult, type SaveEnvelope } from '../core/serialize';
import type { ContentDB } from './content/loader';
import { GAME_VERSION } from './content/loader';
import { SAVE_VERSION, type GameState } from './state';

export const migrations = new MigrationRegistry();
// Example of how future format changes are migrated (v0 = pre-release prototype saves).
migrations.add(0, (s) => {
  const st = s as Record<string, unknown>;
  st.ext = st.ext ?? {};
  st.history = st.history ?? [];
  return st;
});

export function serializeGame(state: GameState, slot: string): SaveEnvelope<GameState> {
  return makeEnvelope(state, { version: SAVE_VERSION, gameVersion: GAME_VERSION, slot, mods: state.meta.mods });
}

/** Structural invariants every loaded state must satisfy (cheap, no content lookups beyond ids). */
export function validateGameState(state: GameState, content?: ContentDB): string[] {
  const errs: string[] = [];
  if (!state || typeof state !== 'object') return ['state is not an object'];
  for (const k of ['meta', 'universe', 'planets', 'sites', 'players', 'inventories', 'factions', 'markets'] as const) if (!state[k]) errs.push(`missing ${k}`);
  if (errs.length) return errs;
  if (!Number.isFinite(state.meta.time) || state.meta.time < 0) errs.push('bad time');
  if (!Number.isInteger(state.ids?.next)) errs.push('bad id counter');
  for (const p of Object.values(state.players)) {
    if (!state.inventories[p.inventoryId]) errs.push(`player ${p.id} inventory missing`);
    if (!state.sites[p.location.siteId]) errs.push(`player ${p.id} on unknown site`);
    if (!Number.isFinite(p.wallet) || p.wallet < 0) errs.push(`player ${p.id} wallet invalid`);
    for (const v of Object.values(p.vitals)) if (!Number.isFinite(v)) errs.push(`player ${p.id} vitals invalid`);
  }
  for (const inv of Object.values(state.inventories)) {
    for (const s of inv.slots) {
      if (!s) continue;
      if (!Number.isInteger(s.count) || s.count <= 0) errs.push(`inventory ${inv.id} bad count`);
      if (content && !content.maps.items.has(s.item)) errs.push(`inventory ${inv.id} unknown item ${s.item}`);
    }
  }
  for (const site of Object.values(state.sites)) {
    for (const s of Object.values(site.structures)) {
      if (content && !content.maps.buildings.has(s.def)) errs.push(`structure ${s.id} unknown def ${s.def}`);
      if (s.inventoryId && !state.inventories[s.inventoryId]) errs.push(`structure ${s.id} inventory missing`);
    }
    for (const c of Object.values(site.creatures ?? {})) {
      if (![c.x, c.y, c.z, c.hp, c.maxHp].every(Number.isFinite) || !c.ai) errs.push(`creature ${c.id} invalid`);
    }
  }
  for (const m of Object.values(state.markets)) if (!Number.isFinite(m.treasury) || m.treasury < -0.01) errs.push(`market ${m.id} treasury invalid`);
  return errs;
}

export function loadGame(raw: unknown, content: ContentDB): LoadResult<GameState> {
  return openEnvelope<GameState>(raw, {
    currentVersion: SAVE_VERSION,
    migrations,
    availableMods: content.mods.map((m) => ({ id: m.id, version: m.version })),
    validateState: (s) => validateGameState(s, content),
  });
}
