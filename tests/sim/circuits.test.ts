/**
 * Circuit conditions: an inserter, a signal belt and a pump run only while their condition on a
 * chest's contents (or the pipes' fill) holds, and wait — asking for no power — otherwise.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer } from '../helpers';
import type { ObjectState } from '../../src/sim/state';
import { Transaction, countItem, getInventory } from '../../src/sim/actor/inventory';
import { placeObject } from '../../src/sim/world/objects';
import { spawnDrop } from '../../src/sim/world/drops';
import { LIQ_FULL, LIQ_WATER, META_PLACED } from '../../src/sim/world/constants';
import { circuitReading, conditionHolds, watchedChest } from '../../src/sim/industry/circuits';
import { fluidNetworkOf } from '../../src/sim/industry/fluids';
import { networkOf } from '../../src/sim/industry/power';

function setup() {
  const sim = makeSim();
  const p = makePlayer(sim);
  sim.advance(0.5);
  const x = Math.floor(p.location.x) + 6;
  const wd = sim.world;
  let gy = 150;
  while (!wd.solidAt(x, gy + 1)) gy++;
  for (let xx = x - 12; xx <= x + 26; xx++) {
    for (let y = gy - 30; y <= gy; y++) { wd.tiles.setFg(xx, y, 0, 0); wd.tiles.setLiquid(xx, y, 0, 0); }
    for (let y = gy + 1; y <= gy + 4; y++) wd.tiles.setFg(xx, y, wd.reg.tid('stone'), 0);
  }
  p.location.x = x - 10; p.location.y = gy + 1; p.location.facing = 1;
  const put = (def: string, dx: number, dy = 0) => placeObject(sim.ctx, sim.ctx.content.object(def), x + dx, gy + dy, p.id);
  const fill = (o: ObjectState, items: Record<string, number>) => {
    const tx = new Transaction(sim.ctx);
    for (const [k, n] of Object.entries(items)) tx.addItem(o.inventoryId!, k, n);
    expect(tx.commit().ok).toBe(true);
  };
  const has = (o: ObjectState, item: string) => countItem(getInventory(sim.ctx, o.inventoryId!), item);
  const near = (o: ObjectState) => { p.location.x = o.x + 0.5; };
  return { sim, p, x, gy, put, fill, has, near };
}

describe('circuit conditions', () => {
  it('an inserter tops a chest up to its condition and waits, asking for no power', () => {
    const { sim, p, put, fill, has, near } = setup();
    const a = put('chest', 0);
    const ins = put('inserter', 2);
    const b = put('chest', 3);
    put('power_pole', 6);
    const gen = put('burner_generator', 9);
    fill(gen, { coal: 6 });
    fill(a, { stone: 20 });
    near(ins);
    // Bad conditions are refused.
    expect(sim.command(p.id, { type: 'setCondition', objectId: ins.id, item: 'no_such', op: '<', count: 5 }).error).toBe('unknown_item');
    expect(sim.command(p.id, { type: 'setCondition', objectId: ins.id, item: '@fill', op: '<', count: 5 }).error).toBe('unknown_item');
    expect(sim.command(p.id, { type: 'setCondition', objectId: a.id, item: 'stone', op: '<', count: 5 }).error).toBe('no_circuit');
    expect(sim.command(p.id, { type: 'setCondition', objectId: ins.id, item: 'stone', op: '<', count: 5 }).ok).toBe(true);
    expect(watchedChest(sim.ctx, ins)?.id).toBe(b.id);
    sim.advance(10);
    expect(has(b, 'stone')).toBe(5);
    expect(ins.state.status).toBe('waiting');
    expect(conditionHolds(sim.ctx, ins)).toBe(false);
    expect(circuitReading(sim.ctx, ins)).toMatchObject({ ok: false, value: 5, chest: b.id });
    expect(networkOf(sim.ctx, gen.id)!.demand).toBe(0);
    // Take some out: it tops up again.
    new Transaction(sim.ctx).remove(b.inventoryId!, 'stone', 3).commit();
    sim.advance(4);
    expect(has(b, 'stone')).toBe(5);
    // A higher mark; then no condition at all moves the rest.
    expect(sim.command(p.id, { type: 'setCondition', objectId: ins.id, item: 'stone', op: '<', count: 9 }).ok).toBe(true);
    sim.advance(5);
    expect(has(b, 'stone')).toBe(9);
    expect(sim.command(p.id, { type: 'setCondition', objectId: ins.id }).ok).toBe(true);
    expect(ins.state.cond).toBeUndefined();
    sim.advance(10);
    expect(has(a, 'stone')).toBe(0);
  });

  it('a signal belt holds items while its chest has enough, and runs again when it empties', () => {
    const { sim, p, x, gy, put, has, near } = setup();
    put('conveyor_belt', 0);
    put('conveyor_belt', 1);
    const gate = put('signal_belt', 2);
    const chest = put('chest', 3);
    near(gate);
    expect(sim.command(p.id, { type: 'setCondition', objectId: gate.id, item: 'log', op: '<', count: 2 }).ok).toBe(true);
    for (let i = 0; i < 4; i++) spawnDrop(sim.ctx, { item: 'log', count: 1 }, x + 0.3 + i * 0.6, gy, { vx: 0, vy: 0 });
    p.location.x = x - 10;
    sim.advance(6);
    expect(has(chest, 'log')).toBe(2);
    const lying = () => Object.values(sim.state.drops).filter((d) => d.stack.item === 'log').reduce((n, d) => n + d.stack.count, 0);
    expect(lying()).toBe(2);
    expect(conditionHolds(sim.ctx, gate)).toBe(false);
    // Empty the chest: the belt runs and delivers the rest (up to the mark again).
    new Transaction(sim.ctx).remove(chest.inventoryId!, 'log', 2).commit();
    sim.advance(4);
    expect(has(chest, 'log')).toBe(2);
    expect(lying()).toBe(0);
    // Right-click opens its panel instead of flipping it.
    near(gate);
    const r = sim.command(p.id, { type: 'interact', x: gate.x, y: gate.y });
    expect(r.ok).toBe(true);
    expect(gate.state.dir ?? 1).toBe(1);
  });

  it('a signal belt stops on the very item that fills its chest, even with items close together', () => {
    const { sim, p, x, gy, put, has, near } = setup();
    put('conveyor_belt', 0);
    put('conveyor_belt', 1);
    const gate = put('signal_belt', 2);
    const chest = put('chest', 3);
    near(gate);
    expect(sim.command(p.id, { type: 'setCondition', objectId: gate.id, item: 'log', op: '<', count: 3 }).ok).toBe(true);
    for (let i = 0; i < 6; i++) spawnDrop(sim.ctx, { item: 'log', count: 1 }, x + 0.2 + i * 0.35, gy, { vx: 0, vy: 0 });
    p.location.x = x - 10;
    sim.advance(8);
    expect(has(chest, 'log')).toBe(3);
  });

  it('a pump stops at a pipe fill level', () => {
    const { sim, p, x, gy, put, fill, near } = setup();
    const wd = sim.world;
    const stone = (dx: number, dy: number) => wd.tiles.setFg(x + dx, gy + dy, wd.reg.tid('stone'), META_PLACED);
    for (let dy = -3; dy <= 0; dy++) { stone(-1, dy); stone(4, dy); }
    for (let dx = 0; dx <= 3; dx++) for (const dy of [0, -1]) wd.tiles.setLiquid(x + dx, gy + dy, LIQ_FULL, LIQ_WATER);
    const pump = put('electric_pump', 1);
    put('pipe', 1, -2); put('pipe', 1, -3);
    for (let dx = 2; dx <= 7; dx++) put('pipe', dx, -3);
    put('pipe', 7, -2);
    put('fluid_tank', 8);
    const gen = put('burner_generator', -7);
    put('power_pole', -4);
    fill(gen, { coal: 20 });
    near(pump);
    expect(sim.command(p.id, { type: 'setCondition', objectId: pump.id, item: 'log', op: '<', count: 5 }).error).toBe('unknown_item');
    expect(sim.command(p.id, { type: 'setCondition', objectId: pump.id, item: '@fill', op: '<', count: 101 }).error).toBe('bad_count');
    expect(sim.command(p.id, { type: 'setCondition', objectId: pump.id, item: '@fill', op: '<', count: 4 }).ok).toBe(true);
    p.location.x = x - 10;
    sim.advance(30);
    const n = fluidNetworkOf(sim.ctx, pump.id)!;
    const pct = (n.amount / n.capacity) * 100;
    expect(pct).toBeGreaterThanOrEqual(4);
    expect(pct).toBeLessThan(12);
    expect(pump.state.status).toBe('waiting');
    expect(networkOf(sim.ctx, gen.id)!.demand).toBe(0);
    // Lift the mark: it pumps on.
    near(pump);
    expect(sim.command(p.id, { type: 'setCondition', objectId: pump.id, item: '@fill', op: '<', count: 90 }).ok).toBe(true);
    sim.advance(6);
    expect(fluidNetworkOf(sim.ctx, pump.id)!.amount).toBeGreaterThan(n.capacity * 0.12);
  });
});
