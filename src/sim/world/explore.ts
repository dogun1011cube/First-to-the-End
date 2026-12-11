/**
 * Exploration memory for the world map: one bit per chunk (row-major, CHUNK_ROWS rows of
 * width/CHUNK columns), shared by everyone in the world and persisted in `state.world.explored`
 * as base64 — run-length packed with a leading '~' when that is shorter (it nearly always is: a big
 * world is mostly unexplored). Chunks around every online player are marked a few times per second; each newly
 * revealed chunk counts toward the player's `explored` stat (the Explorer achievement).
 */
import { base64ToBytes, bytesToBase64, packLayers, unpackLayers } from '../../core/codec';
import type { SimContext } from '../context';
import { CHUNK_ROWS, CHUNK_SHIFT } from './constants';

interface ExploreCache {
  bits: Uint8Array;
  cols: number;
  source: string;
}

const KEY = 'explore';
/** Chunks revealed around a player (horizontal, vertical radius in chunks). */
export const EXPLORE_RADIUS: [number, number] = [2, 2];

function cache(ctx: SimContext): ExploreCache {
  const cols = ctx.world.width >> CHUNK_SHIFT;
  let c = ctx.transient.caches.get(KEY) as ExploreCache | undefined;
  if (c && c.source === ctx.state.world.explored && c.cols === cols) return c;
  const bits = new Uint8Array(Math.ceil((cols * CHUNK_ROWS) / 8));
  const src = ctx.state.world.explored;
  if (src) {
    try {
      if (src.charCodeAt(0) === 126) unpackLayers(src.slice(1), [bits]);
      else bits.set(base64ToBytes(src).subarray(0, bits.length));
    } catch {
      // A damaged bitset only loses map memory; start fresh rather than failing the load.
    }
  }
  c = { bits, cols, source: src };
  ctx.transient.caches.set(KEY, c);
  return c;
}

/** The bitset as saved: plain base64, or '~' and its run-length packing when shorter. */
export function encodeBits(bits: Uint8Array): string {
  const plain = bytesToBase64(bits);
  const packed = '~' + packLayers([bits]);
  return packed.length < plain.length ? packed : plain;
}

export function isExplored(ctx: SimContext, cx: number, cy: number): boolean {
  if (cy < 0 || cy >= CHUNK_ROWS) return false;
  const c = cache(ctx);
  const x = ((cx % c.cols) + c.cols) % c.cols;
  const i = cy * c.cols + x;
  return (c.bits[i >> 3]! & (1 << (i & 7))) !== 0;
}

/** Mark the chunks around a tile position; returns how many were newly revealed. */
export function markExplored(ctx: SimContext, x: number, y: number, rx = EXPLORE_RADIUS[0], ry = EXPLORE_RADIUS[1]): number {
  const c = cache(ctx);
  const ccx = Math.floor(x) >> CHUNK_SHIFT, ccy = Math.floor(y) >> CHUNK_SHIFT;
  let added = 0;
  for (let cy = Math.max(0, ccy - ry); cy <= Math.min(CHUNK_ROWS - 1, ccy + ry); cy++) {
    for (let dx = -rx; dx <= rx; dx++) {
      const cx = (((ccx + dx) % c.cols) + c.cols) % c.cols;
      const i = cy * c.cols + cx;
      const m = 1 << (i & 7);
      if (c.bits[i >> 3]! & m) continue;
      c.bits[i >> 3]! |= m;
      added++;
    }
  }
  if (added) {
    c.source = encodeBits(c.bits);
    ctx.state.world.explored = c.source;
  }
  return added;
}

export function exploredCount(ctx: SimContext): number {
  const c = cache(ctx);
  let n = 0;
  for (const b of c.bits) for (let v = b; v; v &= v - 1) n++;
  return n;
}

/** Fast-tier system. */
export function updateExploration(ctx: SimContext): void {
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false) continue;
    const n = markExplored(ctx, p.location.x, p.location.y - 1);
    if (n) p.stats.explored = (p.stats.explored ?? 0) + n;
  }
}
