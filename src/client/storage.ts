/** Browser persistence: save slots in IndexedDB (localStorage fallback), settings in localStorage. */
import type { SaveEnvelope } from '../core/serialize';
import type { GameState } from '../sim/state';

const DB = 'first-to-the-end';
const STORE = 'saves';

export interface SaveMeta {
  slot: string;
  name: string;
  savedAt: string;
  day: number;
  player?: string;
  bytes: number;
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

export async function writeSave(env: SaveEnvelope<GameState>, playerName?: string): Promise<void> {
  const json = JSON.stringify(env);
  const meta: SaveMeta = { slot: env.slot, name: env.state.meta.name, savedAt: env.savedAt, day: Math.floor(env.state.meta.time / 1200), player: playerName, bytes: json.length };
  const ok = await idb('readwrite', (s) => s.put({ meta, json }, env.slot)).then(() => true).catch(() => false);
  if (!ok) localStorage.setItem(`ftte-save:${env.slot}`, JSON.stringify({ meta, json }));
}

export async function readSave(slot: string): Promise<string | null> {
  const rec = await idb<{ json: string }>('readonly', (s) => s.get(slot)).catch(() => undefined);
  if (rec?.json) return rec.json;
  const ls = localStorage.getItem(`ftte-save:${slot}`);
  return ls ? (JSON.parse(ls) as { json: string }).json : null;
}

export async function listSaves(): Promise<SaveMeta[]> {
  const out: SaveMeta[] = [];
  const all = await idb<Array<{ meta: SaveMeta }>>('readonly', (s) => s.getAll()).catch(() => undefined);
  for (const r of all ?? []) out.push(r.meta);
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    if (k.startsWith('ftte-save:')) out.push((JSON.parse(localStorage.getItem(k)!) as { meta: SaveMeta }).meta);
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function deleteSave(slot: string): Promise<void> {
  await idb('readwrite', (s) => s.delete(slot)).catch(() => undefined);
  localStorage.removeItem(`ftte-save:${slot}`);
}

export interface ClientSettings {
  lang: 'ko' | 'en';
  volume: number;
  sensitivity: number;
  renderDistance: number; // meters
  quality: 'low' | 'medium' | 'high';
  shadows: boolean;
  invertY: boolean;
  uiScale: number;
  colorblind: boolean;
  reduceMotion: boolean;
  autosaveMin: number;
  lastSlot?: string;
}

export const DEFAULT_SETTINGS: ClientSettings = { lang: 'ko', volume: 0.6, sensitivity: 1, renderDistance: 180, quality: 'medium', shadows: true, invertY: false, uiScale: 1, colorblind: false, reduceMotion: false, autosaveMin: 3 };

export function loadSettings(): ClientSettings {
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem('ftte-settings') ?? '{}') as Partial<ClientSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function storeSettings(s: ClientSettings): void {
  localStorage.setItem('ftte-settings', JSON.stringify(s));
}
