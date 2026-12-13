import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, content as testContent } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { emptyInput } from '../../src/sim/context';
import { Transaction, countItem, getInventory } from '../../src/sim/actor/inventory';
import { placeObject, removeObject } from '../../src/sim/world/objects';
import { primaryFaction } from '../../src/sim/research/research';
import { META_PLACED } from '../../src/sim/world/constants';
import { departTo, STATION_FLOOR } from '../../src/sim/world/travel';
import { LAUNCH_CLEARANCE, launchCheck } from '../../src/sim/world/rocket';
import { cargoCheck, cargoTargets } from '../../src/sim/world/cargo';
import { gravityAt } from '../../src/sim/world/gravity';
import { loadGame, makeBundle } from '../../src/sim/persistence';

/** Swap the game to planet `to` without a rocket (what a host does after a launch). */
function moveTo(sim: Simulation, to: string): Simulation {
  const exp = sim.world.tiles.exportChunks(false);
  const { state, chunks } = departTo(sim.state, testContent(), { palette: exp.palette, chunks: exp.chunks }, to);
  const next = new Simulation(state, testContent(), { chunks });
  next.advance(0.2);
  return next;
}

function atStation(): { sim: Simulation; p: PlayerState } {
  const home = makeSim();
  const p = makePlayer(home);
  home.advance(0.5);
  const sim = moveTo(home, 'station');
  return { sim, p: sim.state.players[p.id]! };
}

function fill(sim: Simulation, o: ObjectState, items: Record<string, number>): void {
  const tx = new Transaction(sim.ctx);
  for (const [k, n] of Object.entries(items)) tx.addItem(o.inventoryId!, k, n);
  expect(tx.commit().ok).toBe(true);
}

function learn(sim: Simulation, p: PlayerState, ...techs: string[]): void {
  sim.state.factions[primaryFaction(p)]!.techs.push(...techs);
}

/** A hull box right of the dock: walls at L and R, floor F, ceiling F-6 (no back walls). */
function hullBox(sim: Simulation, L: number, R: number): { F: number } {
  const w = sim.world, hull = w.reg.tid('hull_block'), F = STATION_FLOOR;
  for (let x = L; x <= R; x++) { w.tiles.setFg(x, F, hull, META_PLACED); w.tiles.setFg(x, F - 6, hull, META_PLACED); }
  for (let y = F - 6; y <= F; y++) { w.tiles.setFg(L, y, hull, META_PLACED); w.tiles.setFg(R, y, hull, META_PLACED); }
  return { F };
}

describe('weightless stations', () => {
  it('a player floats: thrusters push, and they drift to a stop without falling', () => {
    const { sim, p } = atStation();
    expect(sim.state.world.planet.gravity).toBe(0);
    const sx = Math.floor(sim.state.world.spawn.x);
    p.location = { x: sx + 0.5, y: STATION_FLOOR - 8, facing: 1 };
    delete sim.ctx.transient.motion[p.id];
    sim.advance(1);
    expect(sim.ctx.transient.motion[p.id]!.mode).toBe('float');
    expect(p.location.y).toBeCloseTo(STATION_FLOOR - 8, 1);
    // Thrust up for half a second: they rise and keep drifting a little after letting go.
    sim.ctx.transient.inputs[p.id] = { ...emptyInput(), up: true };
    sim.advance(0.5);
    const y1 = p.location.y;
    expect(y1).toBeLessThan(STATION_FLOOR - 8.3);
    sim.ctx.transient.inputs[p.id] = emptyInput();
    sim.advance(0.3);
    expect(p.location.y).toBeLessThan(y1);
    sim.advance(4);
    const m = sim.ctx.transient.motion[p.id]!;
    expect(Math.abs(m.vy)).toBeLessThan(0.1);
    // Sideways too.
    const x0 = p.location.x;
    sim.ctx.transient.inputs[p.id] = { ...emptyInput(), right: true };
    sim.advance(0.5);
    expect(p.location.x).toBeGreaterThan(x0 + 0.3);
  });

  it('a powered gravity generator gives its closed room gravity', () => {
    const { sim, p } = atStation();
    const sx = Math.floor(sim.state.world.spawn.x);
    const L = sx + 14, R = L + 10;
    const { F } = hullBox(sim, L, R);
    const c = sim.ctx.content;
    const gen = placeObject(sim.ctx, c.object('gravity_generator'), L + 1, F - 1, p.id);
    placeObject(sim.ctx, c.object('power_pole'), R - 1, F - 1, p.id);
    const wings = [placeObject(sim.ctx, c.object('solar_wing'), L + 1, F - 7, p.id), placeObject(sim.ctx, c.object('solar_wing'), L + 5, F - 7, p.id)];
    sim.advance(2);
    expect(gen.state.status).toBe('working');
    expect(gen.state.room).toBe(9 * 5);
    expect(gravityAt(sim.ctx, L + 5, F - 3)).toBeCloseTo(0.8);
    expect(gravityAt(sim.ctx, R + 3, F - 3)).toBe(0);
    // Inside, a player falls to the floor and walks.
    p.location = { x: L + 6.5, y: F - 2, facing: 1 };
    delete sim.ctx.transient.motion[p.id];
    sim.advance(1.5);
    expect(p.location.y).toBeCloseTo(F, 1);
    expect(sim.ctx.transient.motion[p.id]!.mode).not.toBe('float');
    // A hole into space: the room has no edge, so no gravity.
    sim.world.tiles.setFg(R, F - 3, 0, 0);
    sim.advance(1.2);
    expect(gen.state.status).toBe('too_big');
    expect(gravityAt(sim.ctx, L + 5, F - 3)).toBe(0);
    sim.world.tiles.setFg(R, F - 3, sim.world.reg.tid('hull_block'), META_PLACED);
    sim.advance(1.2);
    expect(gen.state.status).toBe('working');
    // No power: no gravity.
    for (const w of wings) removeObject(sim.ctx, w, 'test');
    sim.advance(1.2);
    expect(gen.state.status).toBe('no_power');
  });

  it('a gravity generator is useless where there is gravity already', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const gen = placeObject(sim.ctx, sim.ctx.content.object('gravity_generator'), Math.floor(p.location.x) + 2, Math.floor(p.location.y) - 1, p.id);
    sim.advance(1.2);
    expect(gen.state.status).toBe('not_needed');
  });
});

describe('docking ports', () => {
  it('launch from a sealed hangar on a station, and arriving rockets berth at a free port', () => {
    const { sim, p } = atStation();
    learn(sim, p, 'rocketry', 'orbital_mechanics');
    const sx = Math.floor(sim.state.world.spawn.x);
    const L = sx + 14, R = L + 8;
    const { F } = hullBox(sim, L, R);
    const c = sim.ctx.content;
    const port = placeObject(sim.ctx, c.object('docking_port'), L + 2, F - 1, p.id);
    p.location = { x: L + 4.5, y: F - 1, facing: 1 };
    fill(sim, port, { rocket_part: 4, rocket_fuel: 4 });
    expect(port.state.rocket).toBe(2);
    expect(launchCheck(sim.ctx, p, port.id, 'home').error).toBeNull();
    // A plain launch pad under the same roof could not go.
    const pad = placeObject(sim.ctx, c.object('launch_pad'), sx - 8, STATION_FLOOR - 1, p.id);
    sim.world.tiles.setFg(sx - 6, STATION_FLOOR - LAUNCH_CLEARANCE + 2, sim.world.reg.tid('hull_block'), META_PLACED);
    fill(sim, pad, { rocket_part: 4, rocket_fuel: 4 });
    expect(launchCheck(sim.ctx, p, pad.id, 'home').error).toBe('no_sky');
    expect(sim.command(p.id, { type: 'rocketLaunch', objectId: port.id, to: 'home' }).ok).toBe(true);
    expect(port.state.rocket).toBe(0);
    // Somebody else's rocket arriving here: the free port takes it, not the player's launch pad.
    const empty = placeObject(sim.ctx, c.object('launch_pad'), sx + 2, STATION_FLOOR - 1, p.id);
    sim.ctx.transient.travel = undefined;
    sim.state.ext.arrival = { from: 'home', players: [p.id], rocket: { parts: 4, owner: 'someone' } };
    sim.advance(0.1);
    expect(countItem(getInventory(sim.ctx, port.inventoryId!), 'rocket_part')).toBe(4);
    expect(countItem(getInventory(sim.ctx, empty.inventoryId!), 'rocket_part')).toBe(0);
    expect(p.location.x).toBeGreaterThan(port.x);
    expect(p.location.x).toBeLessThan(port.x + 5);
  });
});

describe('cargo rockets', () => {
  it('send goods to a visited world’s cargo pad; it waits there frozen', () => {
    let sim = makeSim();
    let p = makePlayer(sim);
    sim.advance(0.5);
    const pid = p.id;
    // Visit the station and leave a cargo pad there, then come home.
    sim = moveTo(sim, 'station');
    const ssx = Math.floor(sim.state.world.spawn.x);
    const far = placeObject(sim.ctx, sim.ctx.content.object('cargo_pad'), ssx + 4, STATION_FLOOR - 1, pid);
    const farInv = far.inventoryId!;
    sim = moveTo(sim, 'home');
    p = sim.state.players[pid]!;
    expect(cargoTargets(sim.ctx)).toEqual(['station']);

    // A pad by the player, under open sky.
    const wd = sim.world;
    const x = Math.floor(p.location.x) + 2, gy = Math.floor(p.location.y) - 1;
    for (let i = -1; i <= 4; i++) {
      for (let y = gy - LAUNCH_CLEARANCE - 1; y <= gy; y++) { wd.tiles.setFg(x + i, y, 0, 0); wd.tiles.setLiquid(x + i, y, 0, 0); }
      wd.tiles.setFg(x + i, gy + 1, wd.reg.tid('stone'), META_PLACED);
    }
    const pad = placeObject(sim.ctx, sim.ctx.content.object('cargo_pad'), x, gy, pid);
    p.location.x = x + 1.5;
    const send = () => sim.command(pid, { type: 'cargoLaunch', objectId: pad.id, to: 'station' });
    expect(send().error).toBe('need_tech:interplanetary_logistics');
    learn(sim, p, 'interplanetary_logistics');
    expect(send().error).toBe('no_goods');
    expect(sim.command(pid, { type: 'cargoLaunch', objectId: pad.id, to: 'ember' }).error).toBe('not_visited');
    fill(sim, pad, { stone: 40, iron_ingot: 12 });
    expect(send().error).toBe('no_cargo_rocket');
    fill(sim, pad, { cargo_rocket: 2, rocket_fuel: 4 });
    expect(pad.state.rocket).toBe(1);
    expect(cargoCheck(sim.ctx, p, pad.id, 'station')).toMatchObject({ error: 'need_fuel', fuel: 4, fuelNeeded: 10, goods: 52, rockets: 2 });
    fill(sim, pad, { rocket_fuel: 8 });
    wd.tiles.setFg(x + 1, gy - 5, wd.reg.tid('stone'), META_PLACED);
    expect(send().error).toBe('no_sky');
    wd.tiles.setFg(x + 1, gy - 5, 0, 0);

    // The far pad is full: nothing burns.
    const away = sim.state.away!.station!;
    away.inventories[farInv]!.maxWeight = 0;
    expect(send().error).toBe('dest_full');
    expect(countItem(getInventory(sim.ctx, pad.inventoryId!), 'cargo_rocket')).toBe(2);
    // Room for some of it: what fits flies, the rest stays.
    const stoneW = sim.ctx.content.item('stone').weight;
    away.inventories[farInv]!.maxWeight = stoneW * 40 + 1e-6;
    const r = send();
    expect(r.ok).toBe(true);
    expect(r.data).toEqual({ sent: 40, left: 12 });
    const hold = getInventory(sim.ctx, pad.inventoryId!);
    expect(countItem(hold, 'cargo_rocket')).toBe(1);
    expect(countItem(hold, 'rocket_fuel')).toBe(2);
    expect(countItem(hold, 'stone')).toBe(0);
    expect(countItem(hold, 'iron_ingot')).toBe(12);
    expect(countItem(away.inventories[farInv]!, 'stone')).toBe(40);

    // The goods are still there when the expedition arrives.
    away.inventories[farInv]!.maxWeight = 1500;
    sim = moveTo(sim, 'station');
    expect(countItem(getInventory(sim.ctx, farInv), 'stone')).toBe(40);
    // And the home pad is frozen with what stayed in it.
    expect(sim.state.away!.home!.inventories[pad.inventoryId!]!.slots.some((s) => s?.item === 'iron_ingot')).toBe(true);
  });

  it('a world without a cargo pad cannot receive', () => {
    let sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    sim = moveTo(sim, 'station');
    sim = moveTo(sim, 'home');
    const me = sim.state.players[p.id]!;
    learn(sim, me, 'interplanetary_logistics');
    const pad = placeObject(sim.ctx, sim.ctx.content.object('cargo_pad'), Math.floor(me.location.x) + 2, Math.floor(me.location.y) - 1, p.id);
    fill(sim, pad, { stone: 5, cargo_rocket: 1, rocket_fuel: 10 });
    expect(cargoCheck(sim.ctx, me, pad.id, 'station').error).toBe('no_cargo_pad');
  });
});

describe('save version 4', () => {
  it('old saves make stations weightless', () => {
    let sim = makeSim();
    makePlayer(sim);
    sim.advance(0.5);
    sim = moveTo(sim, 'station');
    sim = moveTo(sim, 'home');
    const exp = sim.world.tiles.exportChunks(false);
    const bundle = makeBundle(sim.state, { palette: exp.palette, chunks: exp.chunks }, 'slot');
    const env = JSON.parse(JSON.stringify(bundle.envelope));
    env.version = 3;
    env.state.away.station.world.planet.gravity = 0.45;
    const r = loadGame(env, sim.ctx.content);
    expect(r.ok).toBe(true);
    expect(r.state!.away!.station!.world.planet.gravity).toBe(0);
    expect(r.state!.world.planet.gravity).toBe(1);
  });
});
