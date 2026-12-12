/**
 * World saves in IndexedDB.
 *
 * Stores: `meta` (one summary per world, for the save list), `states` (the checksummed GameState
 * envelope plus the previous envelope as a recovery backup) and `chunks` (one record per modified
 * chunk, key "worldId|cx,cy"). A save writes all three in ONE transaction, so an interrupted save
 * (tab closed, crash, quota error) leaves the previous save intact. Saves are incremental: only
 * chunks changed since the last save are written, unless the tile palette changed (mod update),
 * in which case the world is rewritten whole. A world whose envelope fails validation falls back
 * to the backup; if both fail it is reported as damaged and kept untouched (export/delete are the
 * player's choice) — saves are never deleted silently.
 */
import type { SaveEnvelope } from '../../core/serialize';
import type { GameState } from '../../sim/state';
import { DAY } from '../../sim/state';
import { DEFAULT_HOME } from '../../sim/world/planets';
import type { ContentDB } from '../../sim/content/loader';
import { loadGame, serializeGame, validateChunks } from '../../sim/persistence';
import type { SavedChunks, TileWorld } from '../../sim/world/chunks';

export const DB_NAME = 'ftte-2d';
const DB_VERSION = 1;

export interface WorldMeta {
  id: string;
  name: string;
  seed: string;
  size: number;
  /** Planet the players were on when saved; absent = home. */
  location?: string;
  createdAt: string;
  savedAt: string;
  day: number;
  playerName: string;
  mode: string;
  preset: string;
  gameVersion: string;
  saveVersion: number;
  bytes: number;
  chunks: number;
  /** Set when the last load failed validation (both the save and its backup). */
  damaged?: string;
}

interface StateRecord {
  id: string;
  env: string;
  prev?: string;
  palette: { tiles: string[]; walls: string[] };
}

interface ChunkRecord {
  key: string;
  world: string;
  data: string;
}

export interface LoadedWorld {
  state: GameState;
  chunks: SavedChunks;
  warnings: string[];
  recoveredFromBackup: boolean;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('transaction failed'));
  });
}

export class SaveStore {
  private db: Promise<IDBDatabase>;

  constructor(private readonly idb: IDBFactory = indexedDB, name = DB_NAME) {
    this.db = new Promise((resolve, reject) => {
      const r = this.idb.open(name, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('states')) db.createObjectStore('states', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('chunks')) {
          const s = db.createObjectStore('chunks', { keyPath: 'key' });
          s.createIndex('world', 'world', { unique: false });
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('database blocked by another tab'));
    });
  }

  async list(): Promise<WorldMeta[]> {
    const db = await this.db;
    const all = await req(db.transaction('meta').objectStore('meta').getAll() as IDBRequest<WorldMeta[]>);
    return all.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  async meta(id: string): Promise<WorldMeta | undefined> {
    const db = await this.db;
    return req(db.transaction('meta').objectStore('meta').get(id) as IDBRequest<WorldMeta | undefined>);
  }

  /**
   * Save a world. `full` rewrites every modified chunk and removes stale chunk records.
   * Returns the number of chunk records written.
   */
  async save(state: GameState, tiles: TileWorld, opts: { full?: boolean; playerName?: string } = {}): Promise<{ chunks: number; bytes: number; full: boolean }> {
    const db = await this.db;
    const id = state.meta.id;
    const existing = await this.meta(id);
    const full = !!opts.full || !existing || tiles.paletteChanged;
    const exp = tiles.exportChunks(!full);
    const env = JSON.stringify(serializeGame(state, id));
    const tx = db.transaction(['meta', 'states', 'chunks'], 'readwrite');
    const states = tx.objectStore('states'), chunks = tx.objectStore('chunks'), metas = tx.objectStore('meta');
    const prevRec = await req(states.get(id) as IDBRequest<StateRecord | undefined>);
    if (full) {
      // Remove chunk records of this world that are no longer modified.
      const keys = await req(chunks.index('world').getAllKeys(IDBKeyRange.only(id)));
      const keep = new Set(Object.keys(exp.chunks).map((k) => `${id}|${k}`));
      for (const k of keys) if (!keep.has(String(k))) chunks.delete(k);
    }
    let bytes = env.length;
    for (const [k, data] of Object.entries(exp.chunks)) {
      chunks.put({ key: `${id}|${k}`, world: id, data } satisfies ChunkRecord);
      bytes += data.length;
    }
    states.put({ id, env, prev: prevRec?.env, palette: exp.palette } satisfies StateRecord);
    const p = Object.values(state.players)[0];
    const meta: WorldMeta = {
      id, name: state.meta.name, seed: state.meta.seed, size: homeWidth(state), location: awayAt(state), createdAt: state.meta.createdAt, savedAt: new Date().toISOString(),
      day: Math.floor(state.meta.time / DAY) + 1, playerName: opts.playerName ?? p?.identity.name ?? '', mode: p?.status.mode ?? 'survival',
      preset: state.meta.settings.preset, gameVersion: state.meta.gameVersion, saveVersion: state.version,
      bytes: (existing && !full ? existing.bytes - (prevRec?.env.length ?? 0) : 0) + bytes, chunks: full ? exp.dirty.length : Math.max(existing?.chunks ?? 0, exp.dirty.length),
    };
    metas.put(meta);
    await done(tx);
    tiles.markSaved(exp.revs);
    return { chunks: exp.dirty.length, bytes, full };
  }

  async load(id: string, content: ContentDB): Promise<{ ok: true; world: LoadedWorld } | { ok: false; error: string }> {
    const db = await this.db;
    const tx = db.transaction(['states', 'chunks'], 'readonly');
    const rec = await req(tx.objectStore('states').get(id) as IDBRequest<StateRecord | undefined>);
    const chunkRecs = await req(tx.objectStore('chunks').index('world').getAll(IDBKeyRange.only(id)) as IDBRequest<ChunkRecord[]>);
    if (!rec) return { ok: false, error: 'missing_state' };
    const chunks: SavedChunks = { palette: rec.palette, chunks: {} };
    for (const c of chunkRecs) chunks.chunks[c.key.slice(id.length + 1)] = c.data;
    if (!validateChunks(chunks)) return { ok: false, error: 'bad_chunks' };
    const attempt = (text: string | undefined) => {
      if (!text) return { ok: false, error: 'missing', warnings: [] as string[] } as ReturnType<typeof loadGame>;
      try {
        return loadGame(JSON.parse(text), content);
      } catch (e) {
        return { ok: false, error: `parse: ${(e as Error).message}`, warnings: [] } as ReturnType<typeof loadGame>;
      }
    };
    const main = attempt(rec.env);
    if (main.ok && main.state) return { ok: true, world: { state: main.state, chunks, warnings: main.warnings, recoveredFromBackup: false } };
    const backup = attempt(rec.prev);
    if (backup.ok && backup.state) {
      return { ok: true, world: { state: backup.state, chunks, warnings: [...backup.warnings, `primary save damaged (${main.error}); restored the previous save`], recoveredFromBackup: true } };
    }
    // Mark damaged (kept for export), never delete.
    const meta = await this.meta(id);
    if (meta) {
      const wtx = db.transaction('meta', 'readwrite');
      wtx.objectStore('meta').put({ ...meta, damaged: main.error ?? 'invalid' });
      await done(wtx).catch(() => undefined);
    }
    return { ok: false, error: main.error ?? 'invalid_save' };
  }

  async delete(id: string): Promise<void> {
    const db = await this.db;
    const tx = db.transaction(['meta', 'states', 'chunks'], 'readwrite');
    tx.objectStore('meta').delete(id);
    tx.objectStore('states').delete(id);
    const chunks = tx.objectStore('chunks');
    const keys = await req(chunks.index('world').getAllKeys(IDBKeyRange.only(id)));
    for (const k of keys) chunks.delete(k);
    await done(tx);
  }

  /** Portable export (raw records, so damaged saves can be exported too). */
  async export(id: string): Promise<string> {
    const db = await this.db;
    const tx = db.transaction(['meta', 'states', 'chunks'], 'readonly');
    const meta = await req(tx.objectStore('meta').get(id));
    const rec = await req(tx.objectStore('states').get(id) as IDBRequest<StateRecord | undefined>);
    const chunkRecs = await req(tx.objectStore('chunks').index('world').getAll(IDBKeyRange.only(id)) as IDBRequest<ChunkRecord[]>);
    const chunks: Record<string, string> = {};
    for (const c of chunkRecs) chunks[c.key.slice(id.length + 1)] = c.data;
    // Damaged text is exported verbatim (as a string) so nothing is lost.
    const parse = (t?: string) => {
      if (!t) return null;
      try { return JSON.parse(t); } catch { return t; }
    };
    return JSON.stringify({ format: 'FTTE-WORLD', version: 1, meta, envelope: parse(rec?.env), backup: parse(rec?.prev), chunks: { palette: rec?.palette, chunks } });
  }

  /** Import an exported world; returns the new world id. Validates before writing. */
  async import(text: string, content: ContentDB): Promise<{ ok: true; id: string; warnings: string[] } | { ok: false; error: string }> {
    let data: { format?: string; envelope?: SaveEnvelope<GameState>; backup?: SaveEnvelope<GameState>; chunks?: SavedChunks };
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, error: 'not_json' };
    }
    if (data.format !== 'FTTE-WORLD') return { ok: false, error: 'not_a_world_file' };
    const chunks = validateChunks(data.chunks);
    if (!chunks) return { ok: false, error: 'bad_chunks' };
    let res = loadGame(data.envelope, content);
    if (!res.ok) res = loadGame(data.backup, content);
    if (!res.ok || !res.state) return { ok: false, error: res.error ?? 'invalid_save' };
    const state = res.state;
    const existing = await this.meta(state.meta.id);
    if (existing) state.meta.id = `${state.meta.id}-${Date.now().toString(36)}`;
    // Write through a temporary tile world snapshot: chunks are stored verbatim with their palette.
    const db = await this.db;
    const tx = db.transaction(['meta', 'states', 'chunks'], 'readwrite');
    const id = state.meta.id;
    const env = JSON.stringify(serializeGame(state, id));
    tx.objectStore('states').put({ id, env, palette: chunks.palette } satisfies StateRecord);
    let bytes = env.length;
    for (const [k, d] of Object.entries(chunks.chunks)) {
      tx.objectStore('chunks').put({ key: `${id}|${k}`, world: id, data: d } satisfies ChunkRecord);
      bytes += d.length;
    }
    const p = Object.values(state.players)[0];
    tx.objectStore('meta').put({
      id, name: state.meta.name, seed: state.meta.seed, size: homeWidth(state), location: awayAt(state), createdAt: state.meta.createdAt, savedAt: new Date().toISOString(),
      day: Math.floor(state.meta.time / DAY) + 1, playerName: p?.identity.name ?? '', mode: p?.status.mode ?? 'survival', preset: state.meta.settings.preset,
      gameVersion: state.meta.gameVersion, saveVersion: state.version, bytes, chunks: Object.keys(chunks.chunks).length,
    } satisfies WorldMeta);
    await done(tx);
    return { ok: true, id, warnings: res.warnings };
  }
}

/** The home world's width, even while the players are on another planet. */
function homeWidth(state: GameState): number {
  const at = state.world.location;
  if (!at || at === DEFAULT_HOME) return state.world.width;
  return state.away?.[DEFAULT_HOME]?.world.width ?? state.world.width;
}

function awayAt(state: GameState): string | undefined {
  const at = state.world.location;
  return at && at !== DEFAULT_HOME ? at : undefined;
}
