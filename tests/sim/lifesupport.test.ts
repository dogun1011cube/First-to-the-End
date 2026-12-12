import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, content as testContent } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import { DAY, type ObjectState } from '../../src/sim/state';
import { placeObject, removeObject } from '../../src/sim/world/objects';
import { META_PLACED } from '../../src/sim/world/constants';
import { departTo, STATION_FLOOR } from '../../src/sim/world/travel';
import { exposure } from '../../src/sim/actor/survival';
import { sunlight } from '../../src/sim/world/weather';

/** A fresh game moved straight to the station (no rocket), with one player. */
function atStation(): { sim: Simulation; pid: string } {
  const home = makeSim();
  const p = makePlayer(home);
  home.advance(0.5);
  const exp = home.world.tiles.exportChunks(false);
  const { state, chunks } = departTo(home.state, testContent(), { palette: exp.palette, chunks: exp.chunks }, 'station');
  const sim = new Simulation(state, testContent(), { chunks });
  sim.advance(0.2);
  return { sim, pid: p.id };
}

interface Room { L: number; R: number; F: number; airlock: ObjectState; gen: ObjectState; wing: ObjectState }

/**
 * A hull room to the right of the dock: walls at columns L and R, floor at row F, ceiling at F-5,
 * an airlock in the left wall, an oxygen generator inside, a solar wing on the roof and a pole.
 */
function buildRoom(sim: Simulation, owner: string): Room {
  const w = sim.world;
  const hull = w.reg.tid('hull_block');
  const steel = w.reg.wid('steel_wall');
  const sx = Math.floor(sim.state.world.spawn.x);
  const L = sx + 6, R = sx + 13, F = STATION_FLOOR;
  for (let x = L; x <= R; x++) { w.tiles.setFg(x, F, hull, META_PLACED); w.tiles.setFg(x, F - 5, hull, META_PLACED); }
  for (let y = F - 5; y <= F; y++) w.tiles.setFg(R, y, hull, META_PLACED);
  for (let y = F - 5; y <= F - 4; y++) w.tiles.setFg(L, y, hull, META_PLACED);
  for (let x = L + 1; x < R; x++) for (let y = F - 4; y <= F - 1; y++) w.tiles.setBg(x, y, steel);
  const c = sim.ctx.content;
  const airlock = placeObject(sim.ctx, c.object('airlock'), L, F - 1, owner);
  const gen = placeObject(sim.ctx, c.object('oxygen_generator'), L + 1, F - 1, owner);
  placeObject(sim.ctx, c.object('power_pole'), R - 1, F - 1, owner);
  const wing = placeObject(sim.ctx, c.object('solar_wing'), L + 1, F - 6, owner);
  return { L, R, F, airlock, gen, wing };
}

describe('station life support', () => {
  it('a powered oxygen generator fills a sealed room with warm air; leaks empty it', () => {
    const { sim, pid } = atStation();
    const room = buildRoom(sim, pid);
    const me = sim.state.players[pid]!;
    // Orbit: the sun never sets.
    for (const f of [0, 0.25, 0.5, 0.75]) expect(sunlight(sim.ctx, room.L, f * DAY)).toBe(1);
    sim.advance(2);
    expect(Number(room.wing.state.output)).toBeGreaterThanOrEqual(150);
    expect(room.gen.state.status).toBe('working');
    expect(room.gen.state.room).toBe(24);

    // Inside: air to breathe and warmth, without a suit.
    me.location = { x: room.R - 1.5, y: room.F, facing: 1 };
    me.vitals.oxygen = 40;
    sim.advance(2);
    const e = exposure(sim.ctx, me);
    expect(e.breathable).toBe(true);
    expect(e.ambient).toBeGreaterThanOrEqual(18);
    expect(me.vitals.oxygen).toBeGreaterThan(60);

    // An open airlock lets the air out until it shuts itself behind you.
    room.airlock.state.open = true;
    sim.advance(1.2);
    expect(room.gen.state.status).toBe('door_leak');
    expect(exposure(sim.ctx, me).breathable).toBe(false);
    sim.advance(4);
    expect(room.airlock.state.open).toBe(false);
    expect(room.gen.state.status).toBe('working');

    // A missing back wall: the machine says where.
    sim.world.tiles.setBg(room.R - 2, room.F - 3, 0);
    sim.advance(1.2);
    expect(room.gen.state.status).toBe('no_wall');
    expect([room.gen.state.leakX, room.gen.state.leakY]).toEqual([room.R - 2, room.F - 3]);
    sim.world.tiles.setBg(room.R - 2, room.F - 3, sim.world.reg.wid('steel_wall'));

    // A hole in the hull: the fill runs out into space.
    sim.world.tiles.setFg(room.R, room.F - 2, 0, 0);
    sim.advance(1.2);
    expect(room.gen.state.status).toBe('leak');
    expect(exposure(sim.ctx, me).breathable).toBe(false);

    // An ordinary door in the hole is not airtight, shut or not.
    sim.world.tiles.setFg(room.R, room.F - 1, 0, 0);
    sim.world.tiles.setFg(room.R, room.F - 3, 0, 0);
    const door = placeObject(sim.ctx, sim.ctx.content.object('wood_door'), room.R, room.F - 1, pid);
    sim.advance(1.2);
    expect(door.state.open).toBeFalsy();
    expect(room.gen.state.status).toBe('door_leak');
    removeObject(sim.ctx, door, 'test');
    placeObject(sim.ctx, sim.ctx.content.object('airlock'), room.R, room.F - 1, pid);
    sim.advance(1.2);
    expect(room.gen.state.status).toBe('working');

    // No power: no air.
    removeObject(sim.ctx, room.wing, 'test');
    sim.advance(1.2);
    expect(room.gen.state.status).toBe('no_power');
    expect(exposure(sim.ctx, me).breathable).toBe(false);
  });
});
