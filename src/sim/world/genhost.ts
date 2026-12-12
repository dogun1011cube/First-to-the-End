/**
 * SYSTEM: off-thread chunk generation (the engine half of the client's worldgen Web Worker).
 *
 * The worker builds its own content, geography and WorldGenerator from the same seed and planet
 * parameters, then answers chunk requests with transferable typed arrays. Because every chunk is a
 * pure function of seed and coordinates, the result is byte-identical to generating on the main
 * thread; the TileWorld simply takes it through `offer()` instead of running the generator.
 *
 * Worlds with mods enabled send the same mod packs with the init message, so the worker loads
 * the same content (same tile palette, same biomes) as the main thread; the content is kept
 * between worlds while the mod list stays the same.
 *
 * Kept free of DOM/worker globals so tests run the exact code path in Node.
 */
import type { ContentDB } from '../content/loader';
import type { ModPack } from '../content/types';
import type { WorldState } from '../state';
import { Chunk, type PregenChunk } from './chunks';
import { CHUNK_SHIFT } from './constants';
import { WorldGenerator } from './generator';
import { geographyFor } from './runtime';

export interface GenInit {
  /** Replies carry it back so a client can ignore answers meant for a previous world. */
  token: number;
  seed: string;
  width: number;
  planet: WorldState['planet'];
  /** Planet id (absent: home). */
  location?: string;
  /** The main thread's tile/wall palette: ids must match index for index or the data is useless. */
  palette: { tiles: string[]; walls: string[] };
  /** Mod packs loaded after core on the main thread, in the same order (none = core only). */
  mods?: ModPack[];
}

export type ToWorker =
  | ({ type: 'init' } & GenInit)
  | { type: 'gen'; token: number; cx: number; cy: number };

export type FromWorker =
  | { type: 'ready'; token: number; ms: number }
  | { type: 'error'; token: number; error: string }
  | ({ type: 'chunk'; token: number; ms: number } & PregenChunk);

export interface GenHost {
  readonly width: number;
  generate(cx: number, cy: number): PregenChunk & { ms: number };
}

function samePalette(a: { tiles: string[]; walls: string[] }, b: { tiles: string[]; walls: string[] }): boolean {
  if (a.tiles.length !== b.tiles.length || a.walls.length !== b.walls.length) return false;
  for (let i = 0; i < a.tiles.length; i++) if (a.tiles[i] !== b.tiles[i]) return false;
  for (let i = 0; i < a.walls.length; i++) if (a.walls[i] !== b.walls[i]) return false;
  return true;
}

/** Build a generator for one world, or explain why this content cannot serve it. */
export function createGenHost(content: ContentDB, init: GenInit): GenHost | { error: string } {
  if (!samePalette(content.reg.palette(), init.palette)) return { error: 'content_mismatch' };
  const world = { seed: init.seed, width: init.width, planet: init.planet, location: init.location };
  const geo = geographyFor(content, world);
  if (geo.width !== init.width) return { error: 'width_mismatch' };
  const gen = new WorldGenerator(init.seed, geo, content);
  const chunksX = init.width >> CHUNK_SHIFT;
  return {
    width: init.width,
    generate(cx: number, cy: number) {
      const t0 = performance.now();
      const c = new Chunk(((cx % chunksX) + chunksX) % chunksX, cy);
      const objects = gen.generate(c);
      return { cx: c.cx, cy: c.cy, fg: c.fg, bg: c.bg, liq: c.liq, liqType: c.liqType, meta: c.meta, objects, ms: performance.now() - t0 };
    },
  };
}

/** Identity of a mod list: content is rebuilt only when it changes. */
export function modsKey(mods: readonly ModPack[] | undefined): string {
  return mods?.length ? JSON.stringify(mods) : '';
}

/** Keep the last loaded content and reuse it while the mod list stays the same. */
export function contentCache(load: (mods: ModPack[]) => ContentDB): (mods: ModPack[]) => ContentDB {
  let key: string | null = null;
  let db: ContentDB | null = null;
  return (mods) => {
    const k = modsKey(mods);
    if (db && k === key) return db;
    db = load(mods);
    key = k;
    return db;
  };
}

/** Message handler shared by the worker script and tests: one world at a time. */
export function genHostHandler(loadContent: (mods: ModPack[]) => ContentDB, post: (msg: FromWorker, transfer: ArrayBuffer[]) => void): (msg: ToWorker) => void {
  let host: GenHost | null = null;
  let token = -1;
  return (msg) => {
    if (msg.type === 'init') {
      const t0 = performance.now();
      token = msg.token;
      host = null;
      try {
        const res = createGenHost(loadContent(msg.mods ?? []), msg);
        if ('error' in res) return post({ type: 'error', token, error: res.error }, []);
        host = res;
        post({ type: 'ready', token, ms: performance.now() - t0 }, []);
      } catch (e) {
        post({ type: 'error', token, error: (e as Error).message }, []);
      }
      return;
    }
    if (msg.token !== token || !host) return; // stale request for a previous world
    const r = host.generate(msg.cx, msg.cy);
    post({ type: 'chunk', token, ...r }, [r.fg.buffer as ArrayBuffer, r.bg.buffer as ArrayBuffer, r.liq.buffer as ArrayBuffer, r.liqType.buffer as ArrayBuffer, r.meta.buffer as ArrayBuffer]);
  };
}
