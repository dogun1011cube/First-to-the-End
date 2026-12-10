/**
 * Oil fields: crude oil lies deep under some stretches of the world. Where, is a pure function of
 * the world seed and the column, so nothing is stored and old saves have the same fields as new
 * ones. The world is cut into cells of about OIL_CELL columns; each cell may hold one field with a
 * centre, a half-width and a peak richness. Richness falls off from the centre to the field's edge.
 * Pump jacks standing over a field draw oil from it (see industry/fluids); fields do not run dry.
 */
import { deriveSeed, hash2 } from '../../core/rng';
import { cache, type SimContext } from '../context';

export const OIL_CELL = 192;
/** Chance that a cell holds a field. */
export const OIL_CHANCE = 0.42;

export interface OilField {
  /** Centre column (wrapped into the world). */
  x: number;
  half: number;
  peak: number;
}

/** Every field in the world (computed once per world and kept in the transient cache). */
export function oilFields(ctx: SimContext): OilField[] {
  return cache(ctx, 'oil.fields', () => {
    const W = ctx.world.width;
    const cells = Math.max(1, Math.floor(W / OIL_CELL));
    const cellW = W / cells;
    const seed = deriveSeed(ctx.state.world.seed, 'oil');
    const out: OilField[] = [];
    for (let i = 0; i < cells; i++) {
      if (hash2(seed, i, 0) >= OIL_CHANCE) continue;
      const half = 8 + Math.floor(hash2(seed, i, 2) * 14);
      // Keep the whole field inside its cell so neighbouring fields never overlap.
      const room = Math.max(0, cellW - 2 * half - 4);
      out.push({ x: Math.floor(i * cellW + 2 + half + hash2(seed, i, 1) * room) % W, half, peak: 0.5 + hash2(seed, i, 3) * 0.5 });
    }
    return out;
  });
}

/** How rich the oil under a column is: 0 (none) to 1. */
export function oilRichness(ctx: SimContext, x: number): number {
  const W = ctx.world.width;
  const cx = ((Math.floor(x) % W) + W) % W;
  let best = 0;
  for (const f of oilFields(ctx)) {
    const d = Math.abs(((cx - f.x) % W + W + W / 2) % W - W / 2);
    if (d > f.half) continue;
    const r = f.peak * (1 - (d / (f.half + 1)) ** 2);
    if (r > best) best = r;
  }
  return Math.round(best * 100) / 100;
}

/** Richness under an object (the best column of its footprint). */
export function oilUnder(ctx: SimContext, x: number, width: number): number {
  let best = 0;
  for (let dx = 0; dx < width; dx++) best = Math.max(best, oilRichness(ctx, x + dx));
  return best;
}
