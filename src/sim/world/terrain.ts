/**
 * Terrain mutation rules shared by players, creatures and world processes:
 * breaking/placing tiles and walls with drops, tree felling, crops, and the terrain dynamics
 * that follow every change — falling sand/gravel, vegetation losing its ground, objects losing
 * their anchor, and structural support of player-built blocks.
 *
 * Structural support: every player-placed solid block needs a load path to natural ground.
 * support(t) = 0 for natural solid tiles, support(below) for a block resting on another, and
 * support(side/above) + 1 for cantilevered/hanging blocks. A block whose support exceeds its
 * material span (TileDef.span) collapses. Placement that would be unsupported is refused.
 */
import type { SimContext } from '../context';
import type { ItemStackDef, TileDef } from '../content/types';
import { K_CLIMB, K_CROP, K_LEAVES, K_PLANT, K_PLATFORM, K_SAPLING, K_SOLID, K_TRUNK, K_DECOR } from '../content/tiles';
import { META_PLACED, META_VAR_MASK, WORLD_HEIGHT } from './constants';
import { rollStacks, spawnStacks } from './drops';
import { checkObjectAnchors } from './objects';

const SUPPORT_LIMIT = 900; // max component size evaluated (bigger structures are assumed sound)
const NEEDS_GROUND = new Set([K_PLANT, K_CROP, K_SAPLING]);

// ───────────── drops ─────────────

/** Items a tile drops when broken (crops yield their harvest when ripe). */
export function tileDropDefs(ctx: SimContext, tileIdx: number, meta: number): ItemStackDef[] {
  const def = ctx.world.reg.tiles[tileIdx];
  if (!def) return [];
  if (def.grow?.yields && (meta & META_VAR_MASK) >= def.grow.stages - 1) return def.grow.yields;
  if (def.drops) return def.drops;
  const item = ctx.content.placedBy.get(`tile:${def.id}`) ?? (ctx.content.maps.items.has(def.id) ? def.id : undefined);
  return item ? [{ item, count: 1 }] : [];
}

export function wallDropDefs(ctx: SimContext, wallIdx: number): ItemStackDef[] {
  const def = ctx.world.reg.walls[wallIdx];
  if (!def) return [];
  if (def.drops) return def.drops;
  if (def.natural) return [];
  const item = ctx.content.placedBy.get(`wall:${def.id}`);
  return item ? [{ item, count: 1 }] : [];
}

// ───────────── breaking ─────────────

export interface BreakOptions {
  by?: string;
  drop?: boolean;
  yieldMult?: number;
}

/** Break the foreground tile (with drops and follow-up dynamics). Returns false if unbreakable. */
export function breakTile(ctx: SimContext, x: number, y: number, opts: BreakOptions = {}): boolean {
  const w = ctx.world;
  const t = w.tiles.fg(x, y);
  if (t === 0) return false;
  const def = w.reg.tiles[t]!;
  if (def.hardness < 0) return false;
  const meta = w.tiles.meta(x, y);
  if (opts.drop !== false) {
    const stacks = rollStacks(ctx, tileDropDefs(ctx, t, meta), `tdrop:${x},${y}`, opts.yieldMult ?? 1);
    spawnStacks(ctx, stacks, x + 0.5, y + 0.5, opts.by);
  }
  w.tiles.setFg(x, y, 0, 0);
  if (def.grow) delete ctx.state.world.plants[`${x & w.wmask},${y}`];
  ctx.events.emit('tile.broken', { x: x & w.wmask, y, tile: def.id, by: opts.by ?? '' });
  if (w.reg.kind[t] === K_TRUNK) fellTree(ctx, x, y, opts);
  return true;
}

export function breakWall(ctx: SimContext, x: number, y: number, opts: BreakOptions = {}): boolean {
  const w = ctx.world;
  const b = w.tiles.bg(x, y);
  if (b === 0) return false;
  const def = w.reg.walls[b]!;
  if (def.hardness < 0) return false;
  if (opts.drop !== false) spawnStacks(ctx, rollStacks(ctx, wallDropDefs(ctx, b), `wdrop:${x},${y}`), x + 0.5, y + 0.5, opts.by);
  w.tiles.setBg(x, y, 0);
  ctx.events.emit('wall.broken', { x: x & w.wmask, y, wall: def.id, by: opts.by ?? '' });
  return true;
}

/** Fell the tree above a removed trunk tile: connected trunk tiles and nearby leaves come down. */
export function fellTree(ctx: SimContext, x: number, y: number, opts: BreakOptions): number {
  const w = ctx.world;
  const reg = w.reg;
  const stack: Array<[number, number]> = [[x, y - 1], [x - 1, y], [x + 1, y]];
  const seen = new Set<number>();
  let n = 0;
  const leaves: Array<[number, number]> = [];
  while (stack.length && n < 260) {
    const [cx, cy] = stack.pop()!;
    if (cy < 0 || cy > y) continue;
    const k = w.key(cx, cy);
    if (seen.has(k)) continue;
    seen.add(k);
    const t = w.tiles.fg(cx, cy);
    const kind = reg.kind[t];
    if (kind === K_TRUNK && !(w.tiles.meta(cx, cy) & META_PLACED)) {
      if (cy === y && cx !== x) {
        // Neighbouring trunk at the cut level belongs to another tree only if it has ground below.
        if (w.solidAt(cx, cy + 1)) continue;
      }
      spawnStacks(ctx, rollStacks(ctx, tileDropDefs(ctx, t, 0), `fell:${cx},${cy}`, opts.yieldMult ?? 1), cx + 0.5, cy + 0.5, opts.by);
      w.tiles.setFg(cx, cy, 0, 0);
      n++;
      stack.push([cx, cy - 1], [cx - 1, cy], [cx + 1, cy], [cx - 1, cy - 1], [cx + 1, cy - 1]);
    } else if (kind === K_LEAVES) {
      leaves.push([cx, cy]);
      stack.push([cx, cy - 1], [cx - 1, cy], [cx + 1, cy]);
    }
  }
  for (const [lx, ly] of leaves) {
    const t = w.tiles.fg(lx, ly);
    if (reg.kind[t] !== K_LEAVES) continue;
    spawnStacks(ctx, rollStacks(ctx, tileDropDefs(ctx, t, 0), `leaf:${lx},${ly}`), lx + 0.5, ly + 0.5, opts.by);
    w.tiles.setFg(lx, ly, 0, 0);
  }
  if (n > 0) ctx.events.emit('tree.felled', { x: x & w.wmask, y, logs: n, by: opts.by ?? '' });
  return n;
}

// ───────────── placing ─────────────

/** Is (x, y) adjacent to something a block can attach to (tile, wall or object)? */
export function hasAttachment(ctx: SimContext, x: number, y: number): boolean {
  const w = ctx.world;
  if (w.tiles.bg(x, y) !== 0) return true;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const t = w.tiles.fg(x + dx, y + dy);
    if (t !== 0 && w.reg.kind[t] !== K_PLANT) return true;
    if (w.tiles.bg(x + dx, y + dy) !== 0) return true;
  }
  return false;
}

export function canPlaceTileAt(ctx: SimContext, tileIdx: number, x: number, y: number): string | null {
  const w = ctx.world;
  if (y < 1 || y >= WORLD_HEIGHT - 1) return 'out_of_bounds';
  const def = w.reg.tiles[tileIdx];
  if (!def) return 'unknown_tile';
  const cur = w.tiles.fg(x, y);
  const ck = w.reg.kind[cur]!;
  if (cur !== 0 && ck !== K_PLANT && ck !== K_DECOR) return 'occupied';
  if (w.objectAt(x, y)) return 'occupied';
  const kind = w.reg.kind[tileIdx]!;
  if (NEEDS_GROUND.has(kind)) {
    const ground = w.reg.tileId(w.tiles.fg(x, y + 1));
    if (def.ground && !def.ground.includes(ground)) return 'bad_ground';
    if (!def.ground && !w.solidAt(x, y + 1)) return 'bad_ground';
    return null;
  }
  if (!hasAttachment(ctx, x, y)) return 'no_attachment';
  return null;
}

/** Place a tile as a player block. Solid blocks are checked for structural support. */
export function placeTile(ctx: SimContext, tileIdx: number, x: number, y: number): string | null {
  const w = ctx.world;
  const err = canPlaceTileAt(ctx, tileIdx, x, y);
  if (err) return err;
  const prev = w.tiles.fg(x, y);
  const prevMeta = w.tiles.meta(x, y);
  const def = w.reg.tiles[tileIdx]!;
  w.tiles.setFg(x, y, tileIdx, META_PLACED);
  if ((def.span ?? 0) > 0 && !def.falls) {
    const failing = evaluateSupport(ctx, x, y, true);
    if (failing.has(w.key(x, y))) {
      w.tiles.setFg(x, y, prev, prevMeta);
      return 'unsupported';
    }
  }
  if (prev !== 0) spawnStacks(ctx, rollStacks(ctx, tileDropDefs(ctx, prev, prevMeta), `repl:${x},${y}`), x + 0.5, y + 0.5);
  if (def.grow) ctx.state.world.plants[`${x & w.wmask},${y}`] = ctx.now;
  return null;
}

export function placeWall(ctx: SimContext, wallIdx: number, x: number, y: number): string | null {
  const w = ctx.world;
  if (y < 1 || y >= WORLD_HEIGHT - 1) return 'out_of_bounds';
  if (w.tiles.bg(x, y) !== 0) return 'occupied';
  if (!hasAttachment(ctx, x, y)) return 'no_attachment';
  w.tiles.setBg(x, y, wallIdx);
  return null;
}

// ───────────── structural support ─────────────

function isSupportCandidate(ctx: SimContext, x: number, y: number): boolean {
  const w = ctx.world;
  const t = w.tiles.fg(x, y);
  if (t === 0) return false;
  const k = w.reg.kind[t];
  if (k !== K_SOLID && k !== K_PLATFORM) return false;
  return (w.tiles.meta(x, y) & META_PLACED) !== 0 && (w.reg.tiles[t]!.span ?? 0) > 0;
}

function isAnchor(ctx: SimContext, x: number, y: number): boolean {
  if (y >= WORLD_HEIGHT - 1) return true;
  const w = ctx.world;
  const t = w.tiles.fg(x, y);
  if (t === 0) return false;
  const k = w.reg.kind[t];
  if (k !== K_SOLID) return k === K_TRUNK; // trees hold platforms built on them
  if (w.reg.falls[t]) return false;
  if (!(w.tiles.meta(x, y) & META_PLACED)) return true;
  return (w.reg.tiles[t]!.span ?? 0) === 0; // span-less placed blocks (stone, dirt) act like ground
}

/**
 * Evaluate the connected component of placed blocks around (x, y). Returns the keys of blocks
 * whose support exceeds their span. With `dryRun` nothing is changed.
 */
export function evaluateSupport(ctx: SimContext, x: number, y: number, dryRun = false): Set<number> {
  const w = ctx.world;
  const comp = new Map<number, [number, number]>();
  const queue: Array<[number, number]> = [];
  for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (isSupportCandidate(ctx, x + dx, y + dy)) queue.push([x + dx, y + dy]);
  while (queue.length) {
    const [cx, cy] = queue.pop()!;
    const k = w.key(cx, cy);
    if (comp.has(k)) continue;
    comp.set(k, [cx, cy]);
    if (comp.size > SUPPORT_LIMIT) return new Set();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (isSupportCandidate(ctx, cx + dx, cy + dy)) queue.push([cx + dx, cy + dy]);
  }
  if (!comp.size) return new Set();
  // 0-1 BFS from anchored blocks.
  const dist = new Map<number, number>();
  const dq: number[] = [];
  for (const [k, [cx, cy]] of comp) {
    let d = Infinity;
    if (isAnchor(ctx, cx, cy + 1)) d = 0;
    else if (isAnchor(ctx, cx - 1, cy) || isAnchor(ctx, cx + 1, cy) || isAnchor(ctx, cx, cy - 1)) d = 1;
    if (d < Infinity) {
      dist.set(k, d);
      if (d === 0) dq.unshift(k);
      else dq.push(k);
    }
  }
  while (dq.length) {
    const k = dq.shift()!;
    const d = dist.get(k)!;
    const [cx, cy] = comp.get(k)!;
    const nb: Array<[number, number, number]> = [[cx, cy - 1, 0], [cx - 1, cy, 1], [cx + 1, cy, 1], [cx, cy + 1, 1]];
    for (const [nx, ny, cost] of nb) {
      const nk = w.key(nx, ny);
      if (!comp.has(nk)) continue;
      const nd = d + cost;
      if (nd < (dist.get(nk) ?? Infinity)) {
        dist.set(nk, nd);
        if (cost === 0) dq.unshift(nk);
        else dq.push(nk);
      }
    }
  }
  const failing = new Set<number>();
  for (const [k, [cx, cy]] of comp) {
    const span = w.reg.tiles[w.tiles.fg(cx, cy)]!.span ?? 0;
    if ((dist.get(k) ?? Infinity) > span) failing.add(k);
  }
  if (!dryRun) {
    for (const k of failing) {
      const [cx, cy] = comp.get(k)!;
      breakTile(ctx, cx, cy, {});
      ctx.events.emit('structure.collapsed', { x: cx, y: cy });
    }
  }
  return failing;
}

// ───────────── dynamics queue (driven by tile change hooks) ─────────────

export class TerrainDynamics {
  private queue: number[] = [];
  private queued = new Set<number>();
  private falling = new Set<number>();

  constructor(private readonly ctx: SimContext) {}

  /** Change hook: remember positions whose neighbourhood must be re-evaluated. */
  onChange(x: number, y: number): void {
    const k = this.ctx.world.key(x, y);
    if (this.queued.has(k)) return;
    this.queued.add(k);
    this.queue.push(k);
  }

  wakeFalling(x: number, y: number): void {
    this.falling.add(this.ctx.world.key(x, y));
  }

  /** Process queued changes (bounded per tick). */
  process(budget = 400): void {
    const ctx = this.ctx;
    const w = ctx.world;
    let n = 0;
    while (this.queue.length && n < budget) {
      const k = this.queue.shift()!;
      this.queued.delete(k);
      n++;
      const x = k % w.width, y = Math.floor(k / w.width);
      const reg = w.reg;
      const here = w.tiles.fg(x, y);
      // Falling blocks: this tile or the one above may now be unsupported.
      if (reg.falls[here]) this.falling.add(k);
      const above = w.tiles.fg(x, y - 1);
      if (reg.falls[above]) this.falling.add(w.key(x, y - 1));
      // Vegetation above loses its ground.
      const ka = reg.kind[above]!;
      if (NEEDS_GROUND.has(ka) && !w.solidAt(x, y)) breakTile(ctx, x, y - 1, {});
      else if (ka === K_TRUNK && !w.solidAt(x, y) && reg.kind[here] !== K_TRUNK && !(w.tiles.meta(x, y - 1) & META_PLACED)) {
        // A tree whose root block was dug out falls.
        breakTile(ctx, x, y - 1, {});
      }
      // Grass under a solid block dies back to soil.
      if (reg.solid[here] && reg.tiles[w.tiles.fg(x, y + 1)]?.spread) {
        const soil = reg.tiles[w.tiles.fg(x, y + 1)]!.spread!.from;
        w.tiles.setFg(x, y + 1, reg.tid(soil), 0);
      }
      // Hanging vines lose their anchor.
      const below = w.tiles.fg(x, y + 1);
      if (reg.kind[below] === K_CLIMB && reg.tiles[below]!.natural && here === 0) breakTile(ctx, x, y + 1, {});
      checkObjectAnchors(ctx, x, y);
      if (here === 0 || !reg.solid[here]) {
        // Something was removed: neighbouring placed blocks may have lost support.
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, -1], [0, 1]] as const) {
          if (isSupportCandidate(ctx, x + dx, y + dy)) {
            evaluateSupport(ctx, x + dx, y + dy);
            break;
          }
        }
      }
    }
    if (this.falling.size) this.stepFalling();
  }

  /** Move falling tiles down one row per call. */
  private stepFalling(): void {
    const ctx = this.ctx;
    const w = ctx.world;
    const keys = [...this.falling].sort((a, b) => b - a); // bottom rows first
    this.falling.clear();
    for (const k of keys) {
      const x = k % w.width, y = Math.floor(k / w.width);
      const t = w.tiles.fg(x, y);
      if (!w.reg.falls[t] || y >= WORLD_HEIGHT - 2) continue;
      const below = w.tiles.fg(x, y + 1);
      const bk = w.reg.kind[below]!;
      if (w.reg.solid[below] || bk === K_PLATFORM || bk === K_TRUNK || w.objectAt(x, y + 1)) continue;
      if (below !== 0) breakTile(ctx, x, y + 1, {}); // crush plants
      const meta = w.tiles.meta(x, y);
      w.tiles.setFg(x, y, 0, 0);
      w.tiles.setFg(x, y + 1, t, meta);
      this.falling.add(w.key(x, y + 1));
      // Crush players standing in the way? Sand just lands on top; players are pushed by physics.
    }
  }

  get pending(): number {
    return this.queue.length + this.falling.size;
  }
}

/** Debug: tile definition at a position. */
export function tileDefAt(ctx: SimContext, x: number, y: number): TileDef | null {
  return ctx.world.reg.tiles[ctx.world.tiles.fg(x, y)] ?? null;
}
