/**
 * Safe standing spots for spawning players, respawning at beds and placing creatures.
 */
import type { SimContext } from '../context';
import { WORLD_HEIGHT } from './constants';

/** Is a w×h body standing on (x, footY) free of solid tiles and deep liquid? */
export function canStand(ctx: SimContext, x: number, footY: number, w = 1.25, h = 2.75, allowLiquid = false): boolean {
  const W = ctx.world;
  const x0 = Math.floor(x - w / 2 + 1e-3), x1 = Math.floor(x + w / 2 - 1e-3);
  const y0 = Math.floor(footY - h + 1e-3), y1 = footY - 1;
  if (y0 < 1) return false;
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (W.solidAt(tx, ty)) return false;
      if (!allowLiquid && W.tiles.liq(tx, ty) > 100) return false;
    }
  }
  let support = false;
  for (let tx = x0; tx <= x1; tx++) if (W.solidAt(tx, footY) || W.platformAt(tx, footY)) support = true;
  return support;
}

/**
 * The standing spot closest to (x, y) in height: for each column outward, the nearest level above
 * or below (so a spot beside a house is the ground, not its roof). Falls back to findStandSpot.
 */
export function nearestStandSpot(ctx: SimContext, x: number, y: number, w = 1.25, h = 2.75, maxDy = 12): { x: number; y: number } {
  const W = ctx.world;
  const bx = Math.floor(x), by = Math.floor(y);
  for (let off = 0; off <= 24; off++) {
    for (const sgn of off === 0 ? [1] : [1, -1]) {
      const fx = bx + off * sgn + 0.5;
      for (let d = 0; d <= maxDy; d++) {
        for (const fy of d === 0 ? [by] : [by + d, by - d]) {
          if (fy < 4 || fy >= WORLD_HEIGHT - 1) continue;
          if (canStand(ctx, fx, fy, w, h)) return { x: W.wrap(fx), y: fy };
        }
      }
    }
  }
  return findStandSpot(ctx, x, y, w, h);
}

/** Find the nearest standing spot around (x, y), searching sideways then vertically. */
export function findStandSpot(ctx: SimContext, x: number, y: number, w = 1.25, h = 2.75): { x: number; y: number } {
  const W = ctx.world;
  const bx = Math.floor(x);
  for (let off = 0; off <= 40; off++) {
    for (const sgn of off === 0 ? [1] : [1, -1]) {
      const cx = bx + off * sgn;
      const fx = cx + 0.5;
      for (let dy = -8; dy <= 48; dy++) {
        const fy = Math.floor(y) + dy;
        if (fy < 4 || fy >= WORLD_HEIGHT - 1) continue;
        if (canStand(ctx, fx, fy, w, h)) return { x: W.wrap(fx), y: fy };
      }
    }
  }
  const sx = W.wrap(bx + 0.5);
  return { x: sx, y: W.surfaceY(sx) };
}
