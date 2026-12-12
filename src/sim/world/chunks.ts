/**
 * SYSTEM: chunked tile world (terrain, back walls, liquids, per-tile meta).
 *
 * Chunks are generated lazily from the seed; only chunks that differ from generation ("modified")
 * are persisted, with an id palette. A saved chunk is either its full layers RLE-packed, or (marked
 * with a leading DELTA_MARK) only the tiles that differ from what generation makes there, every
 * unchanged tile a run of SAME: a cave with a torch and a short tunnel in it saves a few dozen
 * bytes instead of the whole cave. Whichever is shorter is written. A delta is decoded by
 * generating the chunk (or taking the worldgen worker's copy) and applying the changes; the
 * generated layers are kept (packed) on the chunk so later saves need not generate again.
 * The world wraps horizontally.
 * Every mutation bumps the chunk revision (renderers redraw on change) and notifies change hooks
 * (liquids, falling blocks, structural support, lighting) with the exact tile touched.
 */
import { packLayers, unpackLayers } from '../../core/codec';
import type { TileRegistry } from '../content/tiles';
import { CHUNK, CHUNK_AREA, CHUNK_MASK, CHUNK_ROWS, CHUNK_SHIFT, LIQ_NONE, WORLD_HEIGHT, wrapX } from './constants';

export class Chunk {
  readonly fg = new Uint16Array(CHUNK_AREA);
  readonly bg = new Uint16Array(CHUNK_AREA);
  readonly liq = new Uint8Array(CHUNK_AREA);
  readonly liqType = new Uint8Array(CHUNK_AREA);
  readonly meta = new Uint8Array(CHUNK_AREA);
  /** Differs from generated content (must be saved). */
  modified = false;
  /** Bumped on every change (render/light invalidation). */
  rev = 0;
  /** Revision persisted by the last save. */
  savedRev = -1;
  /** Real-time stamp of last access (for unloading). */
  touched = 0;
  /** The chunk as generated, packed: taken before its first change, so saves can store a delta. */
  base?: string;
  constructor(readonly cx: number, readonly cy: number) {}
}

/** Marks a saved chunk stored as changes against generation. */
export const DELTA_MARK = '~';
/** In a delta, a tile left as generated. */
const SAME = 0xffff;

function layersOf(c: Chunk): [Uint16Array, Uint16Array, Uint8Array, Uint8Array, Uint8Array] {
  return [c.fg, c.bg, c.liq, c.liqType, c.meta];
}

export function isDelta(data: string | undefined): boolean {
  return !!data && data.charCodeAt(0) === 126; // '~'
}

export interface WorldgenObject {
  def: string;
  x: number;
  y: number; // bottom-left tile
  loot?: string;
}

export interface ChunkSource {
  generate(chunk: Chunk): WorldgenObject[];
}

/**
 * A chunk generated somewhere else (the client's worldgen Web Worker) and handed to the TileWorld
 * before anything asked for it. Generation is a pure function of seed and coordinates, so using
 * it is identical to generating on access; it only moves the cost off the main thread.
 */
export interface PregenChunk {
  cx: number;
  cy: number;
  fg: Uint16Array;
  bg: Uint16Array;
  liq: Uint8Array;
  liqType: Uint8Array;
  meta: Uint8Array;
  objects: WorldgenObject[];
}

export type ChangeLayer = 'fg' | 'bg' | 'liq';
export type ChangeHook = (x: number, y: number, layer: ChangeLayer) => void;

export interface SavedChunks {
  palette: { tiles: string[]; walls: string[] };
  chunks: Record<string, string>;
}

export class TileWorld {
  readonly width: number;
  readonly height = WORLD_HEIGHT;
  readonly chunksX: number;
  readonly wmask: number;
  private readonly chunks = new Map<number, Chunk>();
  private saved = new Map<number, string>();
  private savedRemap: { tiles: Uint16Array; walls: Uint16Array } | null = null;
  readonly hooks: ChangeHook[] = [];
  /** Called once per chunk the first time it is generated (not when loaded from a save). */
  onGenerated: ((chunk: Chunk, objects: WorldgenObject[]) => void) | null = null;
  readonly bedrock: number;
  /** Count of chunk generations (diagnostics/profiling), including chunks taken from `offer`. */
  generatedCount = 0;
  /** Of those, chunks whose generation ran elsewhere (pregenerated data was offered). */
  pregenUsed = 0;
  /** Most pregenerated chunks held at once (oldest offers are dropped first). */
  maxPregen = 384;
  private readonly pregen = new Map<number, PregenChunk>();
  clock = 0;

  constructor(width: number, readonly reg: TileRegistry, private readonly source: ChunkSource) {
    if ((width & (width - 1)) !== 0 || width < CHUNK) throw new Error(`world width must be a power of two >= ${CHUNK}`);
    this.width = width;
    this.chunksX = width >> CHUNK_SHIFT;
    this.wmask = width - 1;
    this.bedrock = reg.tileIndex.get('bedrock') ?? 0;
  }

  /** Install persisted chunk deltas (decoded lazily on first access). */
  loadSaved(data: SavedChunks): string[] {
    const remap = this.reg.remapFrom(data.palette);
    this.savedRemap = remap;
    this.saved = new Map();
    for (const [k, v] of Object.entries(data.chunks)) {
      const [cx, cy] = k.split(',').map(Number) as [number, number];
      if (!Number.isInteger(cx) || !Number.isInteger(cy) || cy < 0 || cy >= CHUNK_ROWS || cx < 0 || cx >= this.chunksX) continue;
      this.saved.set(cy * this.chunksX + cx, v);
    }
    this.chunks.clear();
    this.pregen.clear();
    return remap.lost;
  }

  private key(cx: number, cy: number): number {
    return cy * this.chunksX + cx;
  }

  hasChunk(cx: number, cy: number): boolean {
    return this.chunks.has(this.key(((cx % this.chunksX) + this.chunksX) % this.chunksX, cy));
  }

  /** Would touching (cx, cy) run the generator? (not loaded, no saved delta, nothing offered). cx wraps. */
  needsGeneration(cx: number, cy: number): boolean {
    if (cy < 0 || cy >= CHUNK_ROWS) return false;
    const k = this.key(((cx % this.chunksX) + this.chunksX) % this.chunksX, cy);
    return !this.chunks.has(k) && !this.pregen.has(k) && (!this.saved.has(k) || isDelta(this.saved.get(k)));
  }

  /** Pregenerated chunks waiting to be used. */
  get pregenCount(): number {
    return this.pregen.size;
  }

  /**
   * Hand over a chunk generated off-thread. Used on first access instead of running the generator.
   * Refused (false) when the chunk is already loaded or saved whole, or the data is malformed (a
   * chunk saved as a delta is taken: its generated layers are what the delta applies to).
   */
  offer(p: PregenChunk): boolean {
    const { cx, cy } = p;
    if (!Number.isInteger(cx) || !Number.isInteger(cy) || cy < 0 || cy >= CHUNK_ROWS || cx < 0 || cx >= this.chunksX) return false;
    if (p.fg.length !== CHUNK_AREA || p.bg.length !== CHUNK_AREA || p.liq.length !== CHUNK_AREA || p.liqType.length !== CHUNK_AREA || p.meta.length !== CHUNK_AREA) return false;
    const k = this.key(cx, cy);
    if (this.chunks.has(k) || this.saved.has(k) && !isDelta(this.saved.get(k))) return false;
    this.pregen.delete(k);
    this.pregen.set(k, p);
    while (this.pregen.size > this.maxPregen) {
      const oldest = this.pregen.keys().next().value as number;
      this.pregen.delete(oldest);
    }
    return true;
  }

  /** Get (load or generate) a chunk. cx wraps; cy must be in range. */
  chunk(cx: number, cy: number): Chunk {
    const cxw = ((cx % this.chunksX) + this.chunksX) % this.chunksX;
    const k = this.key(cxw, cy);
    let c = this.chunks.get(k);
    if (c) {
      c.touched = this.clock;
      return c;
    }
    c = new Chunk(cxw, cy);
    c.touched = this.clock;
    const saved = this.saved.get(k);
    if (saved !== undefined) {
      try {
        if (isDelta(saved)) this.applyDelta(c, saved.slice(1));
        else {
          unpackLayers(saved, layersOf(c));
          const rm = this.savedRemap;
          if (rm) {
            for (let i = 0; i < CHUNK_AREA; i++) {
              c.fg[i] = rm.tiles[c.fg[i]!] ?? 0;
              c.bg[i] = rm.walls[c.bg[i]!] ?? 0;
            }
          }
        }
        c.modified = true;
        c.savedRev = 0;
        this.chunks.set(k, c);
        return c;
      } catch {
        // Corrupt chunk delta: fall back to generation but keep the raw data for recovery.
        c = new Chunk(cxw, cy);
      }
    }
    this.chunks.set(k, c);
    let objects: WorldgenObject[];
    const pre = this.pregen.get(k);
    if (pre) {
      this.pregen.delete(k);
      c.fg.set(pre.fg);
      c.bg.set(pre.bg);
      c.liq.set(pre.liq);
      c.liqType.set(pre.liqType);
      c.meta.set(pre.meta);
      objects = pre.objects;
      this.pregenUsed++;
    } else {
      objects = this.source.generate(c);
    }
    this.generatedCount++;
    if (this.onGenerated) this.onGenerated(c, objects);
    return c;
  }

  /** Fill a chunk with what generation makes there (the worker's copy if one was offered); objects are not placed. */
  private generateInto(c: Chunk): void {
    const k = this.key(c.cx, c.cy);
    const pre = this.pregen.get(k);
    if (pre) {
      this.pregen.delete(k);
      c.fg.set(pre.fg);
      c.bg.set(pre.bg);
      c.liq.set(pre.liq);
      c.liqType.set(pre.liqType);
      c.meta.set(pre.meta);
      this.pregenUsed++;
    } else this.source.generate(c);
    this.generatedCount++;
  }

  /** Decode a delta onto the generated chunk (changed tiles remapped from the save's palette). */
  private applyDelta(c: Chunk, data: string): void {
    this.generateInto(c);
    c.base = packLayers(layersOf(c));
    const d = [0, 1, 2, 3, 4].map(() => new Uint16Array(CHUNK_AREA));
    unpackLayers(data, d);
    const rm = this.savedRemap;
    const layers = layersOf(c);
    for (let l = 0; l < 5; l++) {
      const src = d[l]!, dst = layers[l]!;
      for (let i = 0; i < CHUNK_AREA; i++) {
        const v = src[i]!;
        if (v === SAME) continue;
        dst[i] = l === 0 && rm ? rm.tiles[v] ?? 0 : l === 1 && rm ? rm.walls[v] ?? 0 : v;
      }
    }
  }

  /** The generated layers of a chunk, packed (generated afresh for a chunk loaded whole from an older save). */
  private baseOf(c: Chunk): string {
    if (c.base === undefined) {
      const s = new Chunk(c.cx, c.cy);
      this.source.generate(s);
      c.base = packLayers(layersOf(s));
    }
    return c.base;
  }

  loadedChunks(): IterableIterator<Chunk> {
    return this.chunks.values();
  }

  /** Drop unmodified chunks not touched since `before` (memory budget). Modified chunks are kept. */
  unloadStale(before: number, keepModified = true): number {
    let n = 0;
    for (const [k, c] of this.chunks) {
      if (c.touched >= before) continue;
      if (c.modified) {
        if (keepModified) continue;
        this.saved.set(k, this.encodeChunk(c));
      }
      this.chunks.delete(k);
      n++;
    }
    return n;
  }

  // ───────────── tile access ─────────────

  fg(x: number, y: number): number {
    if (y < 0) return 0;
    if (y >= this.height) return this.bedrock;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    return c.fg[((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK)]!;
  }

  bg(x: number, y: number): number {
    if (y < 0 || y >= this.height) return 0;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    return c.bg[((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK)]!;
  }

  liq(x: number, y: number): number {
    if (y < 0 || y >= this.height) return 0;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    return c.liq[((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK)]!;
  }

  liqType(x: number, y: number): number {
    if (y < 0 || y >= this.height) return 0;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    return c.liqType[((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK)]!;
  }

  meta(x: number, y: number): number {
    if (y < 0 || y >= this.height) return 0;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    return c.meta[((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK)]!;
  }

  isSolid(x: number, y: number): boolean {
    return this.reg.solid[this.fg(x, y)] === 1;
  }

  // ───────────── mutation ─────────────

  /** Before the first change to a generated chunk, keep what it was (for delta saves). */
  private prepare(c: Chunk): void {
    if (!c.modified && c.base === undefined) c.base = packLayers(layersOf(c));
  }

  private touch(c: Chunk): void {
    c.modified = true;
    c.rev++;
  }

  private emit(x: number, y: number, layer: ChangeLayer): void {
    for (const h of this.hooks) h(x, y, layer);
  }

  setFg(x: number, y: number, id: number, meta = 0): void {
    if (y < 0 || y >= this.height) return;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    const i = ((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK);
    if (c.fg[i] === id && c.meta[i] === meta) return;
    this.prepare(c);
    c.fg[i] = id;
    c.meta[i] = meta;
    if (this.reg.liquidOk[id] === 0 && c.liq[i]) {
      c.liq[i] = 0;
      c.liqType[i] = LIQ_NONE;
    }
    this.touch(c);
    this.emit(xi, y, 'fg');
  }

  setMeta(x: number, y: number, meta: number): void {
    if (y < 0 || y >= this.height) return;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    const i = ((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK);
    if (c.meta[i] === meta) return;
    this.prepare(c);
    c.meta[i] = meta;
    this.touch(c);
  }

  setBg(x: number, y: number, id: number): void {
    if (y < 0 || y >= this.height) return;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    const i = ((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK);
    if (c.bg[i] === id) return;
    this.prepare(c);
    c.bg[i] = id;
    this.touch(c);
    this.emit(xi, y, 'bg');
  }

  /** Set liquid without hooks (used by the liquid solver, which tracks activity itself). */
  setLiquidRaw(x: number, y: number, amount: number, type: number): void {
    if (y < 0 || y >= this.height) return;
    const xi = x & this.wmask;
    const c = this.chunk(xi >> CHUNK_SHIFT, y >> CHUNK_SHIFT);
    const i = ((y & CHUNK_MASK) << CHUNK_SHIFT) | (xi & CHUNK_MASK);
    const a = amount <= 0 ? 0 : amount > 255 ? 255 : amount | 0;
    const t = a === 0 ? LIQ_NONE : type;
    if (c.liq[i] === a && c.liqType[i] === t) return;
    this.prepare(c);
    c.liq[i] = a;
    c.liqType[i] = t;
    this.touch(c);
  }

  setLiquid(x: number, y: number, amount: number, type: number): void {
    this.setLiquidRaw(x, y, amount, type);
    this.emit(x & this.wmask, y, 'liq');
  }

  wrap(x: number): number {
    return wrapX(x, this.width);
  }

  // ───────────── network copies (multiplayer) ─────────────

  /** A chunk's five layers packed for sending (fg, bg, liq, liqType, meta). */
  packChunk(c: Chunk): string {
    return packLayers(layersOf(c));
  }

  /**
   * Take a chunk the server sent: it replaces whatever is here (generated locally or older) and
   * never runs the generator. Returns the chunk.
   */
  putChunk(cx: number, cy: number, packed: string): Chunk {
    const cxw = ((cx % this.chunksX) + this.chunksX) % this.chunksX;
    const k = this.key(cxw, cy);
    let c = this.chunks.get(k);
    if (!c) {
      c = new Chunk(cxw, cy);
      this.chunks.set(k, c);
      this.pregen.delete(k);
    }
    unpackLayers(packed, layersOf(c));
    c.touched = this.clock;
    c.modified = true;
    c.rev++;
    return c;
  }

  /** Apply changed cells the server sent ([index, fg, bg, liq, liqType, meta] repeated) to a loaded chunk. */
  putCells(cx: number, cy: number, cells: number[]): boolean {
    const cxw = ((cx % this.chunksX) + this.chunksX) % this.chunksX;
    const c = this.chunks.get(this.key(cxw, cy));
    if (!c) return false;
    for (let j = 0; j + 5 < cells.length; j += 6) {
      const i = cells[j]!;
      if (i < 0 || i >= CHUNK_AREA) continue;
      c.fg[i] = cells[j + 1]!;
      c.bg[i] = cells[j + 2]!;
      c.liq[i] = cells[j + 3]!;
      c.liqType[i] = cells[j + 4]!;
      c.meta[i] = cells[j + 5]!;
    }
    c.rev++;
    return true;
  }

  /** The loaded chunk at (cx, cy), or undefined (never loads or generates). */
  peekChunk(cx: number, cy: number): Chunk | undefined {
    const cxw = ((cx % this.chunksX) + this.chunksX) % this.chunksX;
    return this.chunks.get(this.key(cxw, cy));
  }

  // ───────────── persistence ─────────────

  /** A chunk's full layers, packed (the older save format, still read). */
  encodeFull(c: Chunk): string {
    return packLayers(layersOf(c));
  }

  /** A modified chunk for saving: the shorter of its full layers and its changes against generation. */
  encodeChunk(c: Chunk): string {
    const layers = layersOf(c);
    const full = packLayers(layers);
    const base = [0, 1, 2, 3, 4].map((l) => (l < 2 ? new Uint16Array(CHUNK_AREA) : new Uint8Array(CHUNK_AREA)));
    try {
      unpackLayers(this.baseOf(c), base);
    } catch {
      return full;
    }
    const diff = [0, 1, 2, 3, 4].map(() => new Uint16Array(CHUNK_AREA));
    for (let l = 0; l < 5; l++) {
      const cur = layers[l]!, b = base[l]!, d = diff[l]!;
      for (let i = 0; i < CHUNK_AREA; i++) d[i] = cur[i] === b[i] ? SAME : cur[i]!;
    }
    const delta = DELTA_MARK + packLayers(diff);
    return delta.length < full.length ? delta : full;
  }

  /**
   * Encode modified chunks. `onlyDirty` returns only chunks changed since the last save (deltas
   * loaded from the save and never touched are already persisted, so they are skipped). `revs`
   * records the revision of each exported chunk for `markSaved` (edits made while an async write
   * is in flight stay dirty).
   */
  exportChunks(onlyDirty = false): { palette: { tiles: string[]; walls: string[] }; chunks: Record<string, string>; dirty: string[]; revs: Record<string, number> } {
    const chunks: Record<string, string> = {};
    const dirty: string[] = [];
    const revs: Record<string, number> = {};
    if (!onlyDirty) {
      // Saved-but-unloaded chunks: written as they are while the palette is unchanged; otherwise
      // they are in the old save palette, so load (and remap) them first.
      const keep = !this.paletteChanged;
      for (const [k, data] of this.saved) {
        if (this.chunks.has(k)) continue;
        const cx = k % this.chunksX, cy = Math.floor(k / this.chunksX);
        if (keep) {
          const key = `${cx},${cy}`;
          chunks[key] = data;
          dirty.push(key);
        } else this.chunk(cx, cy);
      }
    }
    for (const c of this.chunks.values()) {
      if (!c.modified) continue;
      const key = `${c.cx},${c.cy}`;
      if (onlyDirty && c.savedRev === c.rev) continue;
      chunks[key] = this.encodeChunk(c);
      dirty.push(key);
      revs[key] = c.rev;
    }
    return { palette: this.reg.palette(), chunks, dirty, revs };
  }

  /** Mark chunks persisted (all modified chunks, or exactly the revisions given). */
  markSaved(revs?: Record<string, number>): void {
    if (!revs) {
      for (const c of this.chunks.values()) if (c.modified) c.savedRev = c.rev;
      return;
    }
    for (const [key, rev] of Object.entries(revs)) {
      const [cx, cy] = key.split(',').map(Number) as [number, number];
      const c = this.chunks.get(this.key(cx, cy));
      if (c) c.savedRev = rev;
    }
  }

  /** True when the save palette differs from the current registry (saves must be rewritten whole). */
  get paletteChanged(): boolean {
    const rm = this.savedRemap;
    if (!rm) return false;
    const cur = this.reg.palette();
    if (rm.tiles.length !== cur.tiles.length || rm.walls.length !== cur.walls.length) return true;
    for (let i = 0; i < rm.tiles.length; i++) if (rm.tiles[i] !== i) return true;
    for (let i = 0; i < rm.walls.length; i++) if (rm.walls[i] !== i) return true;
    return false;
  }

  /** Column scan: y of the first solid tile at or below `fromY` (or height if none). */
  groundBelow(x: number, fromY: number): number {
    for (let y = Math.max(0, fromY); y < this.height; y++) if (this.isSolid(x, y)) return y;
    return this.height;
  }
}

export function tileIndex(lx: number, ly: number): number {
  return (ly << CHUNK_SHIFT) | lx;
}

export { CHUNK };
