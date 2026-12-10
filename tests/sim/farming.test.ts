/**
 * Farming: a hoe tills soil into farmland, crops on farmland grow faster, watering (rain or water
 * close by) adds a further bonus, and ripe crops yield more than they cost to plant.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, hold, count } from '../helpers';
import type { Simulation } from '../../src/sim/sim';
import { tillError } from '../../src/sim/actor/use';
import { FARMLAND_BONUS, WATERED_BONUS, growthBonus, isWatered, updatePlants } from '../../src/sim/world/growth';
import { weatherAt } from '../../src/sim/world/weather';
import { META_PLACED, META_VAR_MASK } from '../../src/sim/world/constants';
import { DAY } from '../../src/sim/state';

const inputCmd = (o: Record<string, unknown>) => ({ type: 'input', left: false, right: false, up: false, down: false, jump: false, run: false, use: false, aimX: 0, aimY: 0, ...o });

/** Make a flat, dry 9-tile patch of `soil` with open air above, centred on x; returns the ground row. */
function prepareGround(sim: Simulation, x: number, soil: string): number {
  const w = sim.world;
  let gy = 200;
  while (!w.solidAt(x, gy + 1)) gy++;
  const soilId = w.reg.tid(soil);
  for (let dx = -5; dx <= 5; dx++) {
    for (let dy = -8; dy <= 0; dy++) w.tiles.setFg(x + dx, gy - dy - 8, 0, 0);
    for (let dy = -2; dy <= 3; dy++) w.tiles.setLiquid(x + dx, gy + dy - 1, 0, 0);
    w.tiles.setFg(x + dx, gy + 1, soilId, META_PLACED);
    w.tiles.setFg(x + dx, gy + 2, w.reg.tid('dirt'), META_PLACED);
  }
  return gy;
}

describe('farming', () => {
  it('tills grass into farmland with a hoe, but not under a block', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const x = Math.floor(p.location.x) + 2;
    const gy = prepareGround(sim, x, 'grass');
    p.location.y = gy + 1;
    hold(sim, p, 'stone_hoe');
    expect(tillError(sim.ctx, x, gy + 1)).toBeNull();
    sim.command(p.id, inputCmd({ use: true, aimX: x + 0.5, aimY: gy + 1.5 }));
    sim.advance(0.3);
    sim.command(p.id, inputCmd({}));
    sim.tick();
    expect(sim.world.reg.tileId(sim.world.tiles.fg(x, gy + 1))).toBe('farmland');
    expect(tillError(sim.ctx, x, gy + 1)).toBe('not_tillable');

    // A block on top prevents tilling; the hoe then falls back to mining what it can.
    sim.world.tiles.setFg(x + 1, gy, sim.world.reg.tid('stone'), META_PLACED);
    expect(tillError(sim.ctx, x + 1, gy + 1)).toBe('blocked');
  });

  it('grows crops faster on farmland and faster still when watered', () => {
    const sim = makeSim();
    const ctx = sim.ctx;
    const w = sim.world;
    const x = Math.floor(sim.state.world.spawn.x);
    const gy = prepareGround(sim, x, 'farmland');
    // Same patch, one crop on farmland, one on plain dirt next to it.
    w.tiles.setFg(x + 3, gy + 1, w.reg.tid('dirt'), META_PLACED);
    weatherAt(ctx, x).rainToday = 0;
    expect(isWatered(ctx, x, gy)).toBe(false);
    expect(growthBonus(ctx, x, gy)).toBeCloseTo(FARMLAND_BONUS);
    expect(growthBonus(ctx, x + 3, gy)).toBe(0);

    // Water two tiles away counts as watering.
    w.tiles.setLiquid(x - 2, gy, 255, 1);
    expect(isWatered(ctx, x, gy)).toBe(true);
    expect(growthBonus(ctx, x, gy)).toBeCloseTo(FARMLAND_BONUS + WATERED_BONUS);
    w.tiles.setLiquid(x - 2, gy, 0, 0);
    // Rain earlier today waters every crop in the weather zone.
    weatherAt(ctx, x).rainToday = 3;
    expect(isWatered(ctx, x + 3, gy)).toBe(true);
    weatherAt(ctx, x).rainToday = 0;
  });

  it('a farmland crop ripens sooner than the same crop on dirt, then yields its harvest', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    const ctx = sim.ctx;
    const w = sim.world;
    sim.advance(0.5);
    const x = Math.floor(p.location.x) + 1;
    const gy = prepareGround(sim, x, 'farmland');
    w.tiles.setFg(x + 3, gy + 1, w.reg.tid('dirt'), META_PLACED);
    weatherAt(ctx, x).rainToday = 0;
    // Midday so the crops have light, and a mild temperature so neither pauses.
    sim.state.meta.time = Math.floor(sim.state.meta.time / DAY) * DAY + DAY * 0.5;
    const wheat = w.reg.tid('wheat_crop');
    const def = w.reg.tiles[wheat]!;
    const g = def.grow!;
    for (const cx of [x, x + 3]) {
      w.tiles.setFg(cx, gy, wheat, META_PLACED);
      sim.state.world.plants[`${cx},${gy}`] = ctx.now;
    }
    const stage = (cx: number) => w.tiles.meta(cx, gy) & META_VAR_MASK;
    // Advance growth directly (the medium-tier system) through 70% of the crop's growing time.
    const total = g.days * DAY;
    const steps = 70;
    let paused = false;
    for (let i = 0; i < steps; i++) {
      sim.state.meta.time += (total * 0.7) / steps;
      const before = sim.state.world.plants[`${x + 3},${gy}`]!;
      updatePlants(ctx, (total * 0.7) / steps);
      if (sim.state.world.plants[`${x + 3},${gy}`]! > before) paused = true;
    }
    expect(paused).toBe(false); // conditions held for the plain crop
    expect(stage(x)).toBe(g.stages - 1); // 0.7 × 1.5 ≥ 1: ripe on farmland
    expect(stage(x + 3)).toBeLessThan(g.stages - 1);

    // Harvest the ripe crop with a hoe (it mines crops like a sickle).
    hold(sim, p, 'stone_hoe');
    p.location.x = x + 0.5;
    p.location.y = gy + 1;
    const grainBefore = count(sim, p, 'grain');
    sim.command(p.id, inputCmd({ use: true, aimX: x + 0.5, aimY: gy + 0.5 }));
    sim.advance(1.5);
    sim.command(p.id, inputCmd({}));
    sim.advance(1);
    expect(w.tiles.fg(x, gy)).not.toBe(wheat);
    expect(count(sim, p, 'grain')).toBeGreaterThan(grainBefore);
  });
});
