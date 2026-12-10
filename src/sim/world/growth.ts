/**
 * Vegetation over time: crops and saplings grow through stages (needing light, a tolerable
 * temperature and optionally water), saplings become trees, grass spreads over exposed soil and
 * wild plants regrow on grassland. Growth is computed from planting time so it also catches up
 * for crops in chunks that were not loaded. While loaded, crops on tilled farmland grow 50% faster,
 * and any crop that is watered (rain today, rain now or water within a few tiles) another 35%.
 */
import type { SimContext } from '../context';
import type { TreeDef } from '../content/types';
import { DAY } from '../state';
import { K_AIR } from '../content/tiles';
import { CHUNK, CHUNK_SHIFT, META_PLACED, META_VAR_MASK, WORLD_HEIGHT } from './constants';
import { baseTemperatureAt } from './geography';
import { localTemperature, precipitationAt, weatherAt } from './weather';
import { sprinklerWaters } from '../industry/fluids';

export const FARMLAND_BONUS = 0.5;
export const WATERED_BONUS = 0.35;

/** Medium tier (1 s): advance planted crops and saplings. */
export function updatePlants(ctx: SimContext, dt: number): void {
  const w = ctx.world;
  const reg = w.reg;
  for (const [key, plantedAt] of Object.entries(ctx.state.world.plants)) {
    let planted = plantedAt;
    const [xs, ys] = key.split(',');
    const x = Number(xs), y = Number(ys);
    if (!w.tiles.hasChunk(x >> CHUNK_SHIFT, y >> CHUNK_SHIFT)) continue;
    const t = w.tiles.fg(x, y);
    const def = reg.tiles[t];
    if (!def?.grow) {
      delete ctx.state.world.plants[key];
      continue;
    }
    const g = def.grow;
    // Conditions: light, temperature, water.
    let ok = true;
    if (g.light !== undefined && g.light > 0 && !w.skyExposed(x, y, 48) && !nearLight(ctx, x, y)) ok = false;
    if (ok && g.temp) {
      const temp = localTemperature(ctx, x, y);
      if (temp < g.temp[0] || temp > g.temp[1]) ok = false;
    }
    if (ok && g.needsWater && !nearWater(ctx, x, y)) ok = false;
    if (!ok) {
      ctx.state.world.plants[key] = planted + dt; // paused
      continue;
    }
    const stages = Math.max(1, g.stages);
    if (!g.tree) {
      // Growth bonuses move the planting time back, so the stage maths below stays one formula.
      const bonus = growthBonus(ctx, x, y);
      if (bonus > 0 && (w.tiles.meta(x, y) & META_VAR_MASK) < stages - 1) {
        planted -= dt * bonus;
        ctx.state.world.plants[key] = planted;
      }
    }
    const progress = (ctx.now - planted) / (g.days * DAY);
    const stage = Math.min(stages - 1, Math.floor(progress * (stages - 1) + 1e-9));
    const meta = w.tiles.meta(x, y);
    if (g.tree && progress >= 1) {
      const tree = ctx.content.maps.trees.get(g.tree);
      if (tree && growTree(ctx, x, y, tree, `grow:${key}`)) {
        delete ctx.state.world.plants[key];
        ctx.events.emit('plant.grown', { x, y, plant: def.id, result: tree.id });
      }
      continue;
    }
    if ((meta & META_VAR_MASK) !== stage) {
      w.tiles.setMeta(x, y, (meta & META_PLACED) | stage);
      if (stage === stages - 1) ctx.events.emit('plant.grown', { x, y, plant: def.id, result: 'ripe' });
    }
  }
}

/** Extra growth rate for the crop at (x, y): tilled ground and watering (0 = none). */
export function growthBonus(ctx: SimContext, x: number, y: number): number {
  const w = ctx.world;
  let bonus = 0;
  if (w.reg.tileId(w.tiles.fg(x, y + 1)) === 'farmland') bonus += FARMLAND_BONUS;
  if (isWatered(ctx, x, y)) bonus += WATERED_BONUS;
  return bonus;
}

/** Rain today in this weather zone, rain falling here now, or fresh water close by. */
export function isWatered(ctx: SimContext, x: number, y: number): boolean {
  if (weatherAt(ctx, x).rainToday > 0) return true;
  if (precipitationAt(ctx, x, y) === 'rain' && ctx.world.skyExposed(x, y, 48)) return true;
  return nearWater(ctx, x, y) || sprinklerWaters(ctx, x, y);
}

function nearWater(ctx: SimContext, x: number, y: number): boolean {
  const T = ctx.world.tiles;
  for (let dy = -1; dy <= 2; dy++) for (let dx = -4; dx <= 4; dx++) if (T.liq(x + dx, y + dy) > 0 && T.liqType(x + dx, y + dy) === 1) return true;
  return false;
}

function nearLight(ctx: SimContext, x: number, y: number): boolean {
  const reg = ctx.world.reg;
  for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
    const t = ctx.world.tiles.fg(x + dx, y + dy);
    if (reg.light[t * 3]! + reg.light[t * 3 + 1]! + reg.light[t * 3 + 2]! > 0.6) return true;
    const o = ctx.world.objectAt(x + dx, y + dy);
    if (o && ctx.content.fn(o.def, 'light')) return true;
  }
  return false;
}

/** Grow a tree from (x, y) (the sapling tile). Returns false if there is no room. */
export function growTree(ctx: SimContext, x: number, y: number, tree: TreeDef, stream: string): boolean {
  const w = ctx.world;
  const reg = w.reg;
  const rng = ctx.rng(stream);
  const h = rng.int(tree.height[0], tree.height[1]);
  const trunk = reg.tileIndex.get(tree.trunk);
  const leaves = tree.leaves ? reg.tileIndex.get(tree.leaves) : undefined;
  if (trunk === undefined) return false;
  for (let i = 1; i <= h + 2; i++) {
    const t = w.tiles.fg(x, y - i);
    if (t !== 0 && reg.kind[t] !== 5) return false;
    if (y - i < 2) return false;
  }
  for (let i = 0; i < h; i++) w.tiles.setFg(x, y - i, trunk, 0);
  if (leaves !== undefined) {
    const top = y - h + 1;
    const put = (lx: number, ly: number) => {
      if (ly < 1 || ly >= WORLD_HEIGHT) return;
      if (w.tiles.fg(lx, ly) === 0 && !w.objectAt(lx, ly)) w.tiles.setFg(lx, ly, leaves, 0);
    };
    if (tree.shape === 'pine') {
      for (let i = 0; i < Math.min(h - 1, 8); i++) {
        const r = Math.floor(i / 2) + 1;
        for (let dx = -r; dx <= r; dx++) put(x + dx, top + i);
      }
      put(x, top - 1);
    } else if (tree.shape === 'palm') {
      for (let dx = -3; dx <= 3; dx++) put(x + dx, top - (Math.abs(dx) === 3 ? 0 : 1));
      put(x, top - 2);
    } else if (tree.shape !== 'cactus' && tree.shape !== 'dead') {
      const r = tree.shape === 'bush' ? 1 : tree.shape === 'tall' ? 2 : 2;
      for (let dy = -r - 1; dy <= r - 1; dy++) {
        for (let dx = -r - 1; dx <= r + 1; dx++) {
          if (dx * dx + (dy + 0.5) * (dy + 0.5) * 1.4 <= (r + 1) * (r + 1)) put(x + dx, top + dy);
        }
      }
    }
  }
  return true;
}

/**
 * Medium tier: random ticks in chunks around players — grass spreading, grass dying in the dark,
 * and wild plant regrowth on exposed grassland.
 */
export function randomTicks(ctx: SimContext, dt: number): void {
  const w = ctx.world;
  const reg = w.reg;
  const T = w.tiles;
  const rng = ctx.rng('randomtick');
  const perChunk = Math.max(1, Math.round(10 * dt));
  const done = new Set<number>();
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false) continue;
    const pcx = Math.floor(p.location.x) >> CHUNK_SHIFT, pcy = Math.floor(p.location.y) >> CHUNK_SHIFT;
    for (let cy = pcy - 2; cy <= pcy + 2; cy++) {
      if (cy < 0 || cy >= WORLD_HEIGHT / CHUNK) continue;
      for (let cx = pcx - 4; cx <= pcx + 4; cx++) {
        const ck = cy * 100000 + ((cx % w.tiles.chunksX) + w.tiles.chunksX) % w.tiles.chunksX;
        if (done.has(ck)) continue;
        done.add(ck);
        if (!T.hasChunk(cx, cy)) continue; // never generate terrain just to random-tick it
        for (let i = 0; i < perChunk; i++) {
          const x = (cx << CHUNK_SHIFT) + rng.int(0, CHUNK - 1);
          const y = (cy << CHUNK_SHIFT) + rng.int(0, CHUNK - 1);
          const t = T.fg(x, y);
          const def = reg.tiles[t];
          if (!def) continue;
          if (def.spread) {
            const above = T.fg(x, y - 1);
            const exposed = !reg.solid[above];
            if (!exposed) continue;
            // Spread to a random neighbour of the `from` soil that is exposed to air.
            const chance = def.spread.chancePerDay * 8;
            if (rng.chance(Math.min(1, chance * (dt / DAY) * 40))) {
              const nx = x + rng.int(-1, 1), ny = y + rng.int(-1, 1);
              if (reg.tileId(T.fg(nx, ny)) === def.spread.from && !reg.solid[T.fg(nx, ny - 1)]) T.setFg(nx, ny, reg.tid(def.spread.into), 0);
            }
            // Wild plants regrow on exposed natural grass.
            if (reg.kind[above] === K_AIR && T.liq(x, y - 1) === 0 && !w.objectAt(x, y - 1) && rng.chance(0.02)) {
              const biome = w.biomeAt(x);
              const plants = (biome.plants ?? []).filter((pl) => {
                const pd = ctx.content.maps.tiles.get(pl.tile);
                return pd && (!pd.ground || pd.ground.includes(def.id));
              });
              if (plants.length && Math.abs(y - w.surfaceY(x)) < 40) {
                const pick = plants[rng.int(0, plants.length - 1)]!;
                if (rng.chance(Math.min(1, pick.density * 3))) T.setFg(x, y - 1, reg.tid(pick.tile), 0);
              }
            }
          }
        }
      }
    }
  }
  void baseTemperatureAt;
}
