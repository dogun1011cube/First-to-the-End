/**
 * Cellular liquid simulation (water, lava and crude oil) with an active-cell set.
 *
 * Each liquid cell holds 0..255. A step lets liquid fall into the cell below, then equalize with
 * its left/right neighbours; cells that did not change go to sleep, and any terrain change wakes
 * the touched cell and its neighbours. Lava flows slowest, oil at half speed. Water meeting lava
 * turns the lava into obsidian (or stone for thin lava), cooling the water to steam; oil meeting
 * lava burns away. Oil floats on water (water above oil trades places with it) and the two do not
 * mix sideways. Thin films evaporate so flows
 * settle instead of creeping forever. Work per step is bounded; leftovers carry to the next step.
 */
import type { SimContext } from '../context';
import { LIQ_FULL, LIQ_LAVA, LIQ_OIL, LIQ_WATER, WORLD_HEIGHT } from './constants';
import type { Chunk } from './chunks';
import { CHUNK, CHUNK_SHIFT } from './constants';

const MIN_FLOW = 2;
const EVAPORATE = 3;

/**
 * What happens when a liquid meets another kind: lava with water or oil reacts; water over oil
 * sinks below it ('sink'); oil over water floats, and side by side they hold each other ('hold').
 */
function mixing(type: number, other: number): 'react' | 'sink' | 'hold' {
  if (type === LIQ_LAVA || other === LIQ_LAVA) return 'react';
  return type === LIQ_WATER && other === LIQ_OIL ? 'sink' : 'hold';
}

export class LiquidSim {
  private active = new Set<number>();
  private step = 0;
  /** Cells processed last step (profiling). */
  lastWork = 0;
  private obsidian: number;
  private stone: number;

  constructor(private readonly ctx: SimContext) {
    this.obsidian = ctx.world.reg.tileIndex.get('obsidian') ?? 0;
    this.stone = ctx.world.reg.tileIndex.get('stone') ?? 0;
  }

  get activeCount(): number {
    return this.active.size;
  }

  wake(x: number, y: number): void {
    if (y < 0 || y >= WORLD_HEIGHT) return;
    const w = this.ctx.world;
    const k = w.key(x, y);
    this.active.add(k);
  }

  /** Wake a cell and its 4 neighbours (terrain change hook). */
  wakeAround(x: number, y: number): void {
    this.wake(x, y);
    this.wake(x - 1, y);
    this.wake(x + 1, y);
    this.wake(x, y - 1);
    this.wake(x, y + 1);
  }

  /** Activate unstable liquid cells of a freshly generated chunk (aquifers next to open caves). */
  scanChunk(c: Chunk): void {
    const w = this.ctx.world;
    const reg = w.reg;
    const x0 = c.cx << CHUNK_SHIFT, y0 = c.cy << CHUNK_SHIFT;
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const i = (ly << CHUNK_SHIFT) | lx;
        if (!c.liq[i]) continue;
        const x = x0 + lx, y = y0 + ly;
        // Only check neighbours inside this chunk (cheap); edges are woken when neighbours generate.
        const below = ly < CHUNK - 1 ? i + CHUNK : -1;
        if (below >= 0 && reg.liquidOk[c.fg[below]!] && c.liq[below]! < LIQ_FULL) this.active.add(w.key(x, y));
        else if (lx > 0 && reg.liquidOk[c.fg[i - 1]!] && c.liq[i - 1]! + MIN_FLOW < c.liq[i]!) this.active.add(w.key(x, y));
        else if (lx < CHUNK - 1 && reg.liquidOk[c.fg[i + 1]!] && c.liq[i + 1]! + MIN_FLOW < c.liq[i]!) this.active.add(w.key(x, y));
      }
    }
  }

  /** One solver step. */
  update(budget = 3000): void {
    const w = this.ctx.world;
    const T = w.tiles;
    const reg = w.reg;
    this.step++;
    if (!this.active.size) return;
    const cells = [...this.active];
    this.active.clear();
    // Bottom-up so falling columns move in one pass.
    cells.sort((a, b) => b - a);
    let work = 0;
    const W = w.width;
    for (let ci = 0; ci < cells.length; ci++) {
      const k = cells[ci]!;
      if (work >= budget) {
        this.active.add(k);
        continue;
      }
      const x = k % W, y = (k - x) / W;
      const a = T.liq(x, y);
      if (a === 0) continue;
      const type = T.liqType(x, y);
      if ((type === LIQ_LAVA && this.step % 4 !== 0) || (type === LIQ_OIL && this.step % 2 !== 0)) {
        this.active.add(k);
        continue;
      }
      work++;
      let amount = a;
      let changed = false;
      // Fall
      if (y + 1 < WORLD_HEIGHT && reg.liquidOk[T.fg(x, y + 1)]) {
        const bt = T.liqType(x, y + 1), ba = T.liq(x, y + 1);
        const meet = ba > 0 && bt !== type ? mixing(type, bt) : null;
        if (meet === 'react') {
          this.react(x, y, type, x, y + 1, bt);
          continue;
        }
        if (meet === 'sink') {
          // Water above oil: they trade places (the oil rises).
          T.setLiquidRaw(x, y + 1, a, type);
          T.setLiquidRaw(x, y, ba, bt);
          this.wakeAround(x, y);
          this.wakeAround(x, y + 1);
          continue;
        }
        if (!meet && ba < LIQ_FULL) {
          const flow = Math.min(amount, LIQ_FULL - ba);
          T.setLiquidRaw(x, y + 1, ba + flow, type);
          amount -= flow;
          changed = true;
          this.wake(x, y + 1);
        }
      }
      // Spread sideways
      if (amount > 0) {
        const l = reg.liquidOk[T.fg(x - 1, y)] ? 1 : 0;
        const r = reg.liquidOk[T.fg(x + 1, y)] ? 1 : 0;
        let la = l ? T.liq(x - 1, y) : 0, ra = r ? T.liq(x + 1, y) : 0;
        const lt = l ? T.liqType(x - 1, y) : 0, rt = r ? T.liqType(x + 1, y) : 0;
        const ml = l && la > 0 && lt !== type ? mixing(type, lt) : null;
        const mr = r && ra > 0 && rt !== type ? mixing(type, rt) : null;
        if (ml === 'react') {
          this.react(x, y, type, x - 1, y, lt);
          continue;
        }
        if (mr === 'react') {
          this.react(x, y, type, x + 1, y, rt);
          continue;
        }
        // Liquids that do not mix (oil and water) hold each other back sideways.
        const useL = l && !ml && la + MIN_FLOW < amount;
        const useR = r && !mr && ra + MIN_FLOW < amount;
        if (useL || useR) {
          const n = 1 + (useL ? 1 : 0) + (useR ? 1 : 0);
          const total = amount + (useL ? la : 0) + (useR ? ra : 0);
          const each = Math.floor(total / n);
          let rem = total - each * n;
          if (useL) {
            la = each + (rem > 0 ? 1 : 0);
            rem = Math.max(0, rem - 1);
            T.setLiquidRaw(x - 1, y, la, type);
            this.wake(x - 1, y);
          }
          if (useR) {
            ra = each + (rem > 0 ? 1 : 0);
            rem = Math.max(0, rem - 1);
            T.setLiquidRaw(x + 1, y, ra, type);
            this.wake(x + 1, y);
          }
          amount = each + rem;
          changed = true;
        } else if (amount <= EVAPORATE && !(y + 1 < WORLD_HEIGHT && T.liq(x, y + 1) === 0 && reg.liquidOk[T.fg(x, y + 1)])) {
          amount = 0; // thin film evaporates / soaks in
          changed = true;
        }
      }
      if (changed) {
        T.setLiquidRaw(x, y, amount, type);
        this.wake(x, y);
        this.wake(x, y - 1);
        if (amount > 0) {
          this.wake(x - 1, y);
          this.wake(x + 1, y);
        }
      }
    }
    this.lastWork = work;
  }

  /** Lava meets water (the lava sets into stone) or oil (the oil burns away). */
  private react(x: number, y: number, type: number, ox: number, oy: number, otype: number): void {
    const T = this.ctx.world.tiles;
    const [lx, ly, wx, wy] = type === LIQ_LAVA ? [x, y, ox, oy] : [ox, oy, x, y];
    if (type === LIQ_OIL || otype === LIQ_OIL) {
      T.setLiquidRaw(wx, wy, 0, 0);
      this.ctx.events.emit('liquid.reacted', { x: wx, y: wy, result: 'burnt' });
      this.wakeAround(wx, wy);
      return;
    }
    const lava = T.liq(lx, ly);
    const solid = lava >= 96 ? this.obsidian : this.stone;
    T.setLiquidRaw(lx, ly, 0, 0);
    if (solid) T.setFg(lx, ly, solid, 0);
    const water = T.liq(wx, wy);
    T.setLiquidRaw(wx, wy, Math.max(0, water - 64), LIQ_WATER);
    this.ctx.events.emit('liquid.reacted', { x: lx, y: ly, result: solid ? this.ctx.world.reg.tileId(solid) : 'none' });
    this.wakeAround(lx, ly);
    this.wakeAround(wx, wy);
  }

  /** Pour liquid into a cell (buckets, springs). Returns amount accepted. */
  pour(x: number, y: number, amount: number, type: number): number {
    const T = this.ctx.world.tiles;
    if (!this.ctx.world.reg.liquidOk[T.fg(x, y)]) return 0;
    const cur = T.liq(x, y);
    if (cur > 0 && T.liqType(x, y) !== type) return 0;
    const add = Math.min(LIQ_FULL - cur, amount);
    T.setLiquidRaw(x, y, cur + add, type);
    this.wakeAround(x, y);
    return add;
  }

  /** Remove liquid from a cell (drinking, filling flasks). Returns amount removed. */
  drain(x: number, y: number, amount: number): number {
    const T = this.ctx.world.tiles;
    const cur = T.liq(x, y);
    const take = Math.min(cur, amount);
    if (take <= 0) return 0;
    T.setLiquidRaw(x, y, cur - take, T.liqType(x, y));
    this.wakeAround(x, y);
    return take;
  }
}
