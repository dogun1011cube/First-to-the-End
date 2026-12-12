/**
 * Worldgen streaming: keeps a Web Worker generating the chunks the camera is about to need, and
 * hands them to the TileWorld (`offer`) before the renderer, lighting or simulation touch them.
 *
 * Correctness never depends on the worker. A chunk that is touched before its data arrives is
 * generated on the main thread exactly as before, with byte-identical output (generation is a
 * pure function of seed and coordinates). The worker only removes the 1–4 ms per chunk (and the
 * 30+ chunk bursts when lighting first reads a deep column) from the frame.
 *
 * After a jump (teleport, respawn, world start) the scene holds terrain and lighting back for up to
 * a quarter second while the worker fills the new view, then fades it in; the simulation and input
 * keep running meanwhile, instead of the frame freezing while 100+ chunks generate.
 *
 * Worlds with mods on send the same mod packs to the worker, which loads the same content.
 *
 * Safety checks: the worker refuses a world whose tile palette differs from the main thread's, and
 * the first chunks it returns are compared against the main-thread generator; any mismatch turns
 * streaming off for this world. `?worldgen=main` in the URL disables the worker (for profiling).
 */
import type { ModPack } from '../../sim/content/types';
import type { WorldState } from '../../sim/state';
import { Chunk, type PregenChunk } from '../../sim/world/chunks';
import { CHUNK, CHUNK_ROWS } from '../../sim/world/constants';
import type { FromWorker, ToWorker } from '../../sim/world/genhost';
import type { WorldRuntime } from '../../sim/world/runtime';

export type StreamerState = 'off' | 'starting' | 'ready' | 'failed';

/** One worker for the page: content loads once, each world re-initialises it with a new token. */
let shared: Worker | null = null;
let unavailable = false;
let nextToken = 1;

function workerDisabledByUrl(): boolean {
  try {
    return new URLSearchParams(location.search).get('worldgen') === 'main';
  } catch {
    return false;
  }
}

function sharedWorker(): Worker | null {
  if (shared || unavailable) return shared;
  if (typeof Worker === 'undefined' || workerDisabledByUrl()) {
    unavailable = true;
    return null;
  }
  try {
    shared = new Worker(new URL('./worldgen.worker.ts', import.meta.url), { type: 'module', name: 'worldgen' });
  } catch (e) {
    console.warn('[worldgen] Web Worker unavailable; generating chunks on the main thread', e);
    unavailable = true;
  }
  return shared;
}

/** Chunks verified against the main-thread generator before results are trusted. */
const VERIFY_FIRST = 2;
/** Requests outstanding at once (small, so the queue follows the camera). */
const MAX_IN_FLIGHT = 6;
/** Extra chunk columns/rows prefetched beyond the view. */
const MARGIN_X = 2, MARGIN_Y = 2;
/** Seconds of camera motion to look ahead. */
const LEAD_S = 0.8;
/** While the view waits for the worker (after a jump) everything it needs is requested at once. */
const MAX_IN_FLIGHT_HOLD = 256;
/** A camera move longer than this in one frame is a jump (teleport, respawn, world start). */
const JUMP_TILES = 64;
/** Longest the scene holds terrain back for the worker before generating on the main thread. */
const HOLD_JUMP_MS = 250, HOLD_START_MS = 900;

function sameChunk(a: PregenChunk, b: Chunk, objects: unknown[]): boolean {
  const eq = (x: ArrayLike<number>, y: ArrayLike<number>) => {
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return x.length === y.length;
  };
  return eq(a.fg, b.fg) && eq(a.bg, b.bg) && eq(a.liq, b.liq) && eq(a.liqType, b.liqType) && eq(a.meta, b.meta) && JSON.stringify(a.objects) === JSON.stringify(objects);
}

export class WorldgenStreamer {
  state: StreamerState = 'off';
  error = '';
  /** Chunks received from the worker / requests outstanding. */
  received = 0;
  /** Mean worker time per chunk (ms) and the worker's init time. */
  workerMs = 0;
  readyMs = 0;
  private readonly worker: Worker | null;
  private readonly token: number;
  private readonly pending = new Set<number>();
  private toVerify = VERIFY_FIRST;
  /** performance.now() deadline of the current hold (0 = not holding). */
  private holdUntil = 0;
  private lastX = NaN;
  private lastY = NaN;
  private velX = 0;
  private velY = 0;
  private readonly onMessage = (e: MessageEvent<FromWorker>) => this.receive(e.data);
  private readonly onError = (e: ErrorEvent) => {
    unavailable = true;
    shared?.terminate();
    shared = null;
    this.fail(`worker error: ${e.message || 'load failed'}`);
  };

  constructor(private readonly world: WorldRuntime, w: Pick<WorldState, 'seed' | 'width' | 'planet' | 'location'>, mods: ModPack[] = []) {
    this.token = nextToken++;
    this.worker = sharedWorker();
    if (!this.worker) return;
    this.worker.onmessage = this.onMessage;
    this.worker.onerror = this.onError;
    const init: ToWorker = { type: 'init', token: this.token, seed: w.seed, width: w.width, planet: w.planet, ...(w.location ? { location: w.location } : {}), palette: world.reg.palette(), mods };
    this.worker.postMessage(init);
    this.state = 'starting';
    this.holdUntil = performance.now() + HOLD_START_MS;
  }

  get inFlight(): number {
    return this.pending.size;
  }

  /** Request the next chunks around (and ahead of) the view, in tile coordinates. */
  update(view: { x0: number; y0: number; x1: number; y1: number }, dt: number): void {
    const cxm = (view.x0 + view.x1) / 2, cym = (view.y0 + view.y1) / 2;
    if (Number.isFinite(this.lastX)) {
      const W = this.world.width;
      let mx = cxm - this.lastX;
      mx -= W * Math.round(mx / W);
      const my = cym - this.lastY;
      if (Math.abs(mx) > JUMP_TILES || Math.abs(my) > JUMP_TILES) {
        // Teleport or respawn: not motion, but the whole new view is needed at once.
        if (this.worker && this.state !== 'failed') this.holdUntil = performance.now() + HOLD_JUMP_MS;
      } else if (dt > 0) {
        const k = Math.min(1, dt * 4);
        this.velX += (mx / dt - this.velX) * k;
        this.velY += (my / dt - this.velY) * k;
      }
    }
    this.lastX = cxm;
    this.lastY = cym;
    if (this.state !== 'ready' || !this.worker) return;
    const hold = this.holdUntil > 0;
    let free = (hold ? MAX_IN_FLIGHT_HOLD : MAX_IN_FLIGHT) - this.pending.size;
    if (free <= 0) return;
    const leadX = hold ? 0 : Math.max(-96, Math.min(96, this.velX * LEAD_S));
    const leadY = hold ? 0 : Math.max(-96, Math.min(96, this.velY * LEAD_S));
    const cx0 = Math.floor(Math.min(view.x0, view.x0 + leadX) / CHUNK) - MARGIN_X;
    const cx1 = Math.floor(Math.max(view.x1, view.x1 + leadX) / CHUNK) + MARGIN_X;
    // Lighting walks every column from the sky down to the view, so whole columns are needed.
    const cy1 = Math.min(CHUNK_ROWS - 1, Math.floor(Math.max(view.y1, view.y1 + leadY) / CHUNK) + MARGIN_Y);
    const ccx = (cxm + leadX) / CHUNK, ccy = (cym + leadY) / CHUNK;
    const tiles = this.world.tiles;
    const n = tiles.chunksX;
    const cand: Array<{ cx: number; cy: number; s: number }> = [];
    for (let cx = cx0; cx <= cx1; cx++) {
      const cxw = ((cx % n) + n) % n;
      for (let cy = 0; cy <= cy1; cy++) {
        if (this.pending.has(cy * n + cxw) || !tiles.needsGeneration(cxw, cy)) continue;
        // Columns nearest the (lead) centre first, then rows nearest the camera.
        cand.push({ cx: cxw, cy, s: Math.abs(cx + 0.5 - ccx) * 64 + Math.abs(cy + 0.5 - ccy) });
      }
    }
    if (!cand.length) return;
    cand.sort((a, b) => a.s - b.s);
    for (const c of cand) {
      if (free-- <= 0) break;
      this.pending.add(c.cy * n + c.cx);
      const msg: ToWorker = { type: 'gen', token: this.token, cx: c.cx, cy: c.cy };
      this.worker.postMessage(msg);
    }
  }

  /**
   * True while the scene should hold terrain drawing and lighting back: right after a jump (or the
   * world start) the worker is still producing chunks the view needs. Ends as soon as every chunk
   * under the view (and the columns above it, for lighting) is ready, or after a short deadline,
   * after which anything still missing is generated on the main thread as usual.
   */
  holding(view: { x0: number; y0: number; x1: number; y1: number }): boolean {
    if (!this.holdUntil) return false;
    if (this.state === 'failed' || this.state === 'off' || performance.now() > this.holdUntil) {
      this.holdUntil = 0;
      return false;
    }
    const tiles = this.world.tiles;
    const cx0 = Math.floor(view.x0 / CHUNK) - 1, cx1 = Math.floor(view.x1 / CHUNK) + 1;
    const cy1 = Math.min(CHUNK_ROWS - 1, Math.floor(view.y1 / CHUNK) + 1);
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = 0; cy <= cy1; cy++) if (tiles.needsGeneration(cx, cy)) return true;
    this.holdUntil = 0;
    return false;
  }

  destroy(): void {
    if (this.worker && this.worker.onmessage === this.onMessage) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
    }
    this.pending.clear();
    if (this.state !== 'failed') this.state = 'off';
  }

  private fail(error: string): void {
    this.state = 'failed';
    this.error = error;
    this.pending.clear();
    console.warn(`[worldgen] streaming off, generating on the main thread: ${error}`);
  }

  private receive(msg: FromWorker): void {
    if (msg.token !== this.token || this.state === 'failed' || this.state === 'off') return;
    if (msg.type === 'ready') {
      this.state = 'ready';
      this.readyMs = msg.ms;
      return;
    }
    if (msg.type === 'error') return this.fail(msg.error);
    const tiles = this.world.tiles;
    this.pending.delete(msg.cy * tiles.chunksX + msg.cx);
    this.received++;
    this.workerMs += (msg.ms - this.workerMs) / Math.min(this.received, 50);
    if (!tiles.needsGeneration(msg.cx, msg.cy)) return; // already generated on the main thread
    if (this.toVerify > 0) {
      this.toVerify--;
      const check = new Chunk(msg.cx, msg.cy);
      const objects = this.world.gen.generate(check);
      if (!sameChunk(msg, check, objects)) return this.fail(`chunk ${msg.cx},${msg.cy} differs from the main-thread generator`);
    }
    tiles.offer(msg);
  }
}

