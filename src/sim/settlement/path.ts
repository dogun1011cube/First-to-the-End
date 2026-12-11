/**
 * Walking routes for people (settlers, the merchant).
 *
 * A* over standing cells: a node is a column and the row the feet rest on (the floor tile). Moves
 * mirror what the platformer body can really do:
 *   walk one column, step up one row, walk off an edge and fall (up to FALL_MAX rows), jump up to
 *   three rows (and across up to three columns), jump over a gap, drop through a one-way platform,
 *   and climb ladders/ropes one row at a time.
 * Closed doors count as open (people open them on the way); lava is never a landing. The body is
 * checked as one column wide and three rows tall, so a one-wide shaft can produce a route the body
 * cannot follow: the stuck fallback in the movement code covers that.
 *
 * Searches are bounded (MAX_EXPAND nodes, SPAN columns either side of the start) and pure: the
 * same world gives the same route. Routes live in the per-person motion cache (not saved).
 */
import type { SimContext } from '../context';
import { CHUNK_SHIFT, WORLD_HEIGHT } from '../world/constants';

export type MoveKind = 'walk' | 'jump' | 'fall' | 'climb';

/** A point to reach: feet position (column centre, floor row) and how to get there. */
export interface Waypoint {
  x: number;
  y: number;
  move: MoveKind;
}

export const SPAN = 80;
const MAX_EXPAND = 4000;
const FALL_MAX = 16;
const BODY_ROWS = 3;

/** Per-search tile view: doors pass, platforms hold you up, lava burns. */
class Grid {
  private doorDefs = new Map<string, boolean>();
  private lastChunk = -1;
  private lastLoaded = false;
  constructor(private ctx: SimContext) {}

  /** Never touch an unloaded chunk (that would generate it): treat it as rock. */
  private loaded(x: number, y: number): boolean {
    const cx = x >> CHUNK_SHIFT, cy = y >> CHUNK_SHIFT;
    const k = cx * 4096 + cy;
    if (k !== this.lastChunk) {
      this.lastChunk = k;
      this.lastLoaded = this.ctx.world.tiles.hasChunk(cx, cy);
    }
    return this.lastLoaded;
  }

  private isDoor(x: number, y: number): boolean {
    const o = this.ctx.world.objectAt(x, y);
    if (!o) return false;
    let d = this.doorDefs.get(o.def);
    if (d === undefined) {
      d = !!this.ctx.content.maps.objects.get(o.def)?.functions?.some((f) => f.type === 'door');
      this.doorDefs.set(o.def, d);
    }
    return d;
  }

  /** The body cannot be in this tile. */
  blocked(x: number, y: number): boolean {
    if (y < 1 || y >= WORLD_HEIGHT || !this.loaded(x, y)) return true;
    const w = this.ctx.world;
    if (w.solidAt(x, y)) return !this.isDoor(x, y);
    return w.tiles.liqType(x, y) === 2 && w.tiles.liq(x, y) > 0;
  }

  /** Something to stand on at this row (solid ground, a platform, the top of a table). */
  floor(x: number, y: number): boolean {
    const w = this.ctx.world;
    if (y >= WORLD_HEIGHT) return true;
    if (!this.loaded(x, y)) return false;
    if (w.platformAt(x, y)) return true;
    return w.solidAt(x, y) && !this.isDoor(x, y);
  }

  /** The body fits with its feet on row `y` in column `x`. */
  clear(x: number, y: number): boolean {
    for (let r = 1; r <= BODY_ROWS; r++) if (this.blocked(x, y - r)) return false;
    return true;
  }

  climb(x: number, y: number): boolean {
    const w = this.ctx.world;
    if (y < 2 || !this.loaded(x, y - 1) || !this.loaded(x, y - 2)) return false;
    return w.climbAt(x, y - 1) || w.climbAt(x, y - 2);
  }

  /** A node: standing on a floor, or holding a ladder. */
  valid(x: number, y: number): boolean {
    return this.clear(x, y) && (this.floor(x, y) || this.climb(x, y));
  }

  /** Row the body lands on falling from feet row `y` in column `x`, or -1. */
  landing(x: number, y: number, through = false): number {
    for (let k = through ? 1 : 0; k <= FALL_MAX; k++) {
      const yy = y + k;
      if (this.blocked(x, yy - 1)) return -1;
      if (this.floor(x, yy) && this.clear(x, yy)) return yy;
    }
    return -1;
  }
}

/** Binary min-heap of node keys by priority. */
class Heap {
  private keys: number[] = [];
  private pri: number[] = [];
  get size(): number { return this.keys.length; }
  push(k: number, p: number): void {
    const a = this.keys, b = this.pri;
    let i = a.length;
    a.push(k);
    b.push(p);
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (b[j]! <= p) break;
      a[i] = a[j]!; b[i] = b[j]!;
      i = j;
    }
    a[i] = k; b[i] = p;
  }
  pop(): number {
    const a = this.keys, b = this.pri;
    const top = a[0]!;
    const k = a.pop()!, p = b.pop()!;
    const n = a.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && b[c + 1]! < b[c]!) c++;
        if (b[c]! >= p) break;
        a[i] = a[c]!; b[i] = b[c]!;
        i = c;
      }
      a[i] = k; b[i] = p;
    }
    return top;
  }
}

const key = (rx: number, y: number): number => (rx + SPAN) * WORLD_HEIGHT + y;

/** Nearest node at or below a body position (people mid-jump or mid-fall). */
function startNode(g: Grid, x: number, y: number): number {
  for (let k = 0; k <= 6; k++) if (g.valid(x, y + k)) return y + k;
  for (let k = 1; k <= 2; k++) if (g.valid(x, y - k)) return y - k;
  return -1;
}

/**
 * Route from a body at (fromX, fromY) to feet position (toX, toY). Returns the waypoints after the
 * start (the last one is the goal cell), [] if already there, or null when there is no route in
 * range. `reach` widens the goal to nearby columns (standing beside a chest is enough), `rows` to
 * nearby rows (0 for a spot up on a platform, which a row below does not reach).
 */
export function findRoute(ctx: SimContext, fromX: number, fromY: number, toX: number, toY: number, reach = 1, rows = 2): Waypoint[] | null {
  const w = ctx.world;
  const g = new Grid(ctx);
  const sx = Math.floor(fromX);
  const sy = startNode(g, sx, Math.round(fromY));
  if (sy < 0) return null;
  let gdx = Math.round(toX - 0.5 - sx);
  const W = w.width;
  gdx = ((gdx % W) + W + W / 2) % W - W / 2;
  if (Math.abs(gdx) > SPAN - 4) return null;
  const gy = Math.round(toY);
  const atGoal = (rx: number, y: number): boolean => Math.abs(rx - gdx) <= reach && Math.abs(y - gy) <= rows;
  if (atGoal(0, sy)) return [];

  const open = new Heap();
  const cost = new Map<number, number>();
  const from = new Map<number, number>();
  const how = new Map<number, MoveKind>();
  const h = (rx: number, y: number): number => Math.max(0, Math.abs(rx - gdx) - reach) + Math.abs(y - gy) * 0.3;
  const k0 = key(0, sy);
  cost.set(k0, 0);
  open.push(k0, h(0, sy));
  let expanded = 0;
  let found = -1;

  const visit = (fromKey: number, base: number, rx: number, y: number, step: number, move: MoveKind): void => {
    if (rx < -SPAN || rx > SPAN || y < 1 || y >= WORLD_HEIGHT) return;
    const k = key(rx, y);
    const c = base + step;
    const old = cost.get(k);
    if (old !== undefined && old <= c) return;
    cost.set(k, c);
    from.set(k, fromKey);
    how.set(k, move);
    open.push(k, c + h(rx, y));
  };

  while (open.size && expanded < MAX_EXPAND) {
    const k = open.pop();
    const rx = Math.floor(k / WORLD_HEIGHT) - SPAN;
    const y = k % WORLD_HEIGHT;
    const base = cost.get(k)!;
    if (atGoal(rx, y)) { found = k; break; }
    expanded++;
    const x = sx + rx;
    const onFloor = g.floor(x, y);
    const onLadder = g.climb(x, y);
    // Walk, step up, or walk off the edge.
    for (const d of [-1, 1]) {
      const nx = x + d;
      if (g.valid(nx, y)) visit(k, base, rx + d, y, 1, 'walk');
      else if (g.clear(nx, y - 1) && g.floor(nx, y - 1) && !g.blocked(x, y - BODY_ROWS - 1)) visit(k, base, rx + d, y - 1, 1.5, 'walk');
      else if (g.clear(nx, y)) {
        const land = g.landing(nx, y);
        if (land > y) visit(k, base, rx + d, land, 1 + (land - y) * 0.3, 'fall');
      }
    }
    // Climb ladders up and down.
    if (onLadder || g.climb(x, y + 1)) {
      // Up a rung, or out through the floor the ladder runs up into (a watchtower's platform).
      if (g.valid(x, y - 1) && (g.climb(x, y - 1) || onLadder && w.climbAt(x, y - 1) && g.floor(x, y - 1))) visit(k, base, rx, y - 1, 1.2, 'climb');
      if (g.valid(x, y + 1) && (g.climb(x, y + 1) || onLadder)) visit(k, base, rx, y + 1, 1.2, 'climb');
    }
    // Drop through a platform.
    if (onFloor && w.platformAt(x, y) && !w.solidAt(x, y)) {
      const land = g.landing(x, y, true);
      if (land > y) visit(k, base, rx, land, 1.5 + (land - y) * 0.3, 'fall');
    }
    if (!onFloor) continue;
    // Jump up (onto a ledge, or through a platform overhead).
    for (let dy = 2; dy <= 3; dy++) {
      let head = true;
      for (let r = 1; r <= dy; r++) if (g.blocked(x, y - BODY_ROWS - r)) { head = false; break; }
      if (!head) break;
      const across = dy === 3 ? 2 : 3;
      for (let adx = 0; adx <= across; adx++) {
        for (const d of adx === 0 ? [0] : [-1, 1]) {
          const tx = x + d * adx, ty = y - dy;
          if (!g.clear(tx, ty) || !g.floor(tx, ty)) continue;
          let path = true;
          for (let c = 1; c < adx && path; c++) if (!g.clear(x + d * c, ty)) path = false;
          if (path) visit(k, base, rx + d * adx, ty, 2 + dy + adx * 0.5, 'jump');
        }
      }
    }
    // Jump over a gap (level, or one row up/down).
    for (const d of [-1, 1]) {
      if (g.floor(x + d, y)) continue;
      for (let adx = 2; adx <= 4; adx++) {
        for (const dy of [0, -1, 1]) {
          const tx = x + d * adx, ty = y + dy;
          if (!g.clear(tx, ty) || !g.floor(tx, ty)) continue;
          let path = true;
          const top = Math.min(y, ty) - 1;
          for (let c = 1; c < adx && path; c++) if (!g.clear(x + d * c, top)) path = false;
          if (path) visit(k, base, rx + d * adx, ty, 2 + adx, 'jump');
        }
      }
    }
  }
  if (found < 0) return null;
  const out: Waypoint[] = [];
  for (let k = found; k !== k0; k = from.get(k)!) {
    const rx = Math.floor(k / WORLD_HEIGHT) - SPAN;
    out.push({ x: w.wrap(sx + rx) + 0.5, y: k % WORLD_HEIGHT, move: how.get(k)! });
  }
  return out.reverse();
}
