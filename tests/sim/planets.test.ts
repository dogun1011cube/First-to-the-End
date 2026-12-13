import { describe, expect, it } from 'vitest';
import { loadGameContent } from '../../src/sim/content/coreMod';
import type { ModPack } from '../../src/sim/content/types';
import { Chunk } from '../../src/sim/world/chunks';
import { WorldGenerator } from '../../src/sim/world/generator';
import { geographyFor } from '../../src/sim/world/runtime';
import { homePlanetParams } from '../../src/sim/world/geography';
import { biomesFor, planetParamsFor } from '../../src/sim/world/planets';
import { CHUNK } from '../../src/sim/world/constants';

function countTiles(gen: WorldGenerator, tile: number, chunks: Array<[number, number]>): number {
  let n = 0;
  for (const [cx, cy] of chunks) {
    const c = new Chunk(cx, cy);
    gen.generate(c);
    for (let i = 0; i < CHUNK * CHUNK; i++) if (c.fg[i] === tile) n++;
  }
  return n;
}

const deep: Array<[number, number]> = [];
for (let cx = 0; cx < 24; cx++) for (const cy of [12, 16, 20, 24]) deep.push([cx, cy]);

describe('ore rules and planets', () => {
  it('a mod can add an ore rule to the home world', () => {
    const mod: ModPack = {
      manifest: { id: 'bluestone', name: 'Bluestone', version: '1.0.0', gameVersion: '>=0.1.0' },
      content: { ores: [{ id: 'crystal_veins', tile: 'crystal_block', minY: 300, maxY: 900, scale: 4, threshold: 0.7 }] },
    };
    const plain = loadGameContent().db;
    const modded = loadGameContent([mod]);
    expect(modded.report.rejected).toEqual([]);
    const world = { seed: 'ores', planet: homePlanetParams(4096) };
    const before = countTiles(new WorldGenerator('ores', geographyFor(plain, world), plain), plain.reg.tileIndex.get('crystal_block')!, deep);
    const db = modded.db;
    const after = countTiles(new WorldGenerator('ores', geographyFor(db, world), db), db.reg.tileIndex.get('crystal_block')!, deep);
    expect(after).toBeGreaterThan(before + 20);
  });

  it('an ore rule naming an unknown tile or planet rejects the mod', () => {
    const bad: ModPack = {
      manifest: { id: 'badore', name: 'Bad', version: '1.0.0', gameVersion: '>=0.1.0' },
      content: { ores: [{ id: 'x', tile: 'no_such_tile', minY: 300, maxY: 200, scale: 4, threshold: 0.7, planets: ['nowhere'] }] },
    };
    const r = loadGameContent([bad]).report;
    expect(r.rejected[0]?.errors.join('\n')).toMatch(/unknown tile no_such_tile[\s\S]*minY above maxY[\s\S]*unknown planet nowhere/);
  });

  it('Ember grows only its own biomes and ores; the home world keeps its own', () => {
    const { db } = loadGameContent();
    const homeBiomes = biomesFor(db, 'home').map((b) => b.id);
    const emberBiomes = biomesFor(db, 'ember').map((b) => b.id);
    expect(homeBiomes).toContain('grassland');
    expect(homeBiomes).not.toContain('ember_flats');
    expect(emberBiomes).toEqual(expect.arrayContaining(['ember_flats', 'rust_dunes', 'ember_sea']));
    expect(emberBiomes).not.toContain('grassland');
    const def = db.maps.planets.get('ember')!;
    const planet = planetParamsFor(def, 4096);
    expect(planet.width).toBe(2048);
    expect(planet.gravity).toBeCloseTo(0.7);
    const geo = geographyFor(db, { seed: 'e1', planet, location: 'ember' });
    expect(geo.location).toBe('ember');
    for (let x = 0; x < geo.width; x += 37) expect(emberBiomes).toContain(geo.biomes[geo.biome[x]!]!.id);
    expect(['ember_flats', 'rust_dunes']).toContain(geo.biomes[geo.biome[geo.spawnX]!]!.id);
    const gen = new WorldGenerator('e1', geo, db);
    expect(gen.structures.every((s) => s.kind === 'ruin' || s.kind === 'mineshaft')).toBe(true);
    // Titanium lies much shallower on Ember than at home (home titanium starts at depth 760).
    const shallow: Array<[number, number]> = [];
    for (let cx = 0; cx < 32; cx++) for (const cy of [12, 14, 16, 18, 20]) shallow.push([cx, cy]);
    expect(countTiles(gen, db.reg.tileIndex.get('titanium_ore')!, shallow)).toBeGreaterThan(30);
    expect(countTiles(gen, db.reg.tileIndex.get('coal_ore')!, shallow)).toBe(0);
  });

  it('a station is empty space', () => {
    const { db } = loadGameContent();
    const planet = planetParamsFor(db.maps.planets.get('station')!, 4096);
    expect(planet.void).toBe(true);
    expect(planet.atmosphere).toBe(0);
    const geo = geographyFor(db, { seed: 's1', planet, location: 'station' });
    const gen = new WorldGenerator('s1', geo, db);
    const c = new Chunk(2, 10);
    expect(gen.generate(c)).toEqual([]);
    expect(c.fg.every((v) => v === 0)).toBe(true);
    expect(gen.structures).toEqual([]);
  });
});

// ───────────────────────── travel ─────────────────────────
import { makeSim, makePlayer, content as testContent } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { Transaction, countItem, getInventory } from '../../src/sim/actor/inventory';
import { placeObject } from '../../src/sim/world/objects';
import { primaryFaction } from '../../src/sim/research/research';
import { LIQ_FULL, LIQ_WATER, META_PLACED } from '../../src/sim/world/constants';
import { departTo, STATION_FLOOR, travelLog } from '../../src/sim/world/travel';
import { LAUNCH_CLEARANCE, launchCheck } from '../../src/sim/world/rocket';
import { loadGame, makeBundle } from '../../src/sim/persistence';

function padBeside(sim: Simulation, p: PlayerState): ObjectState {
  const wd = sim.world;
  const x = Math.floor(p.location.x) + 3;
  let gy = Math.floor(p.location.y) - 1;
  for (let i = -1; i <= 6; i++) {
    for (let y = gy - LAUNCH_CLEARANCE - 1; y <= gy; y++) { wd.tiles.setFg(x + i, y, 0, 0); wd.tiles.setLiquid(x + i, y, 0, 0); }
    wd.tiles.setFg(x + i, gy + 1, wd.reg.tid('stone'), META_PLACED);
  }
  return placeObject(sim.ctx, sim.ctx.content.object('launch_pad'), x, gy, p.id);
}

function fill(sim: Simulation, o: ObjectState, items: Record<string, number>): void {
  const tx = new Transaction(sim.ctx);
  for (const [k, n] of Object.entries(items)) tx.addItem(o.inventoryId!, k, n);
  expect(tx.commit().ok).toBe(true);
}

/** What a host does after a launch: swap worlds and start a new simulation on the chunks. */
function fly(sim: Simulation): Simulation {
  const req = sim.ctx.transient.travel!;
  expect(req).toBeTruthy();
  const exp = sim.world.tiles.exportChunks(false);
  const { state, chunks } = departTo(sim.state, testContent(), { palette: exp.palette, chunks: exp.chunks }, req.to, { rocket: req.rocket });
  const next = new Simulation(state, testContent(), { chunks });
  next.advance(0.1);
  return next;
}

describe('travel between planets', () => {
  it('a rocket flies everybody to Ember and back; each world keeps its own things', () => {
    let sim = makeSim();
    const p0 = makePlayer(sim);
    sim.advance(0.5);
    const pid = p0.id;
    const pad = padBeside(sim, p0);
    const homeChest = placeObject(sim.ctx, sim.ctx.content.object('chest'), pad.x + 7, pad.y, pid);
    fill(sim, homeChest, { stone: 7 });
    p0.location.x = pad.x + 2.5;
    // Not yet: no rocket, then no research, then too little fuel.
    expect(sim.command(pid, { type: 'rocketLaunch', objectId: pad.id, to: 'ember' }).error).toBe('need_tech:rocketry');
    sim.state.factions[primaryFaction(p0)]!.techs.push('rocketry');
    expect(sim.command(pid, { type: 'rocketLaunch', objectId: pad.id, to: 'ember' }).error).toBe('no_rocket');
    fill(sim, pad, { rocket_part: 4, rocket_fuel: 5 });
    expect(pad.state.rocket).toBe(1);
    expect(launchCheck(sim.ctx, p0, pad.id, 'ember')).toMatchObject({ error: 'need_fuel', fuel: 5, fuelNeeded: 20 });
    expect(sim.command(pid, { type: 'rocketLaunch', objectId: pad.id, to: 'station' }).error).toBe('need_tech:orbital_mechanics');
    fill(sim, pad, { rocket_fuel: 17 });
    expect(pad.state.rocket).toBe(2);
    // A rocket needs an open climb: a block or water anywhere in the rows above the pad stops it.
    const wd = sim.world, above = pad.y - 1 - (LAUNCH_CLEARANCE - 1);
    wd.tiles.setFg(pad.x + 4, above, wd.reg.tid('stone'), META_PLACED);
    expect(sim.command(pid, { type: 'rocketLaunch', objectId: pad.id, to: 'ember' }).error).toBe('no_sky');
    wd.tiles.setFg(pad.x + 4, above, 0, 0);
    wd.tiles.setLiquid(pad.x, pad.y - 1, LIQ_FULL, LIQ_WATER);
    expect(launchCheck(sim.ctx, p0, pad.id, 'ember').error).toBe('no_sky');
    wd.tiles.setLiquid(pad.x, pad.y - 1, 0, 0);
    expect(launchCheck(sim.ctx, p0, pad.id, 'ember').error).toBeNull();
    expect(sim.command(pid, { type: 'rocketLaunch', objectId: pad.id, to: 'home' }).error).toBe('already_here');
    expect(sim.command(pid, { type: 'rocketLaunch', objectId: pad.id, to: 'ember' }).ok).toBe(true);
    expect(countItem(getInventory(sim.ctx, pad.inventoryId!), 'rocket_fuel')).toBe(2);
    expect(countItem(getInventory(sim.ctx, pad.inventoryId!), 'rocket_part')).toBe(0);

    sim = fly(sim);
    const st = sim.state;
    expect(st.world.location).toBe('ember');
    expect(st.world.planet.gravity).toBeCloseTo(0.7);
    expect(st.world.width).toBe(2048);
    expect(st.away?.home?.objects[pad.id]).toBeTruthy();
    expect(st.objects[pad.id]).toBeUndefined();
    expect(st.inventories[homeChest.inventoryId!]).toBeUndefined();
    expect(st.away!.home!.inventories[homeChest.inventoryId!]).toBeTruthy();
    expect(st.inventories[st.players[pid]!.inventoryId]).toBeTruthy();
    // The rocket came down on a pad of its own with the travellers on it.
    const emberPad = Object.values(st.objects).find((o) => o.def === 'launch_pad')!;
    expect(emberPad).toBeTruthy();
    expect(countItem(getInventory(sim.ctx, emberPad.inventoryId!), 'rocket_part')).toBe(4);
    expect(emberPad.state.rocket).toBe(1);
    const p1 = st.players[pid]!;
    expect(Math.abs(p1.location.y - emberPad.y)).toBeLessThan(0.01);
    expect(travelLog(sim.ctx)).toEqual({ visited: ['ember'], trips: 1 });
    expect(sim.takeNotices(pid).some((n) => n.key === 'msg.landedFirst')).toBe(true);
    // Thin air: the open air of Ember cannot be breathed without a suit.
    sim.advance(3);
    expect(p1.vitals.oxygen).toBeLessThan(95);
    p1.vitals.oxygen = 100;

    // Leave a mark on Ember and fly home (12 fuel to leave Ember).
    const markX = emberPad.x - 4, markY = emberPad.y - 3;
    sim.world.tiles.setFg(markX, markY, sim.world.reg.tid('glass_block'), META_PLACED);
    fill(sim, emberPad, { rocket_fuel: 12 });
    expect(sim.command(pid, { type: 'rocketLaunch', objectId: emberPad.id, to: 'home' }).ok).toBe(true);
    sim = fly(sim);
    expect(sim.state.world.location).toBe('home');
    expect(sim.state.objects[pad.id]).toBeTruthy();
    expect(sim.state.objects[homeChest.id]).toBeTruthy();
    expect(countItem(getInventory(sim.ctx, homeChest.inventoryId!), 'stone')).toBe(7);
    // The rocket landed back on the home pad (the owner's empty pad), not on a new one.
    expect(Object.values(sim.state.objects).filter((o) => o.def === 'launch_pad')).toHaveLength(1);
    expect(countItem(getInventory(sim.ctx, pad.inventoryId!), 'rocket_part')).toBe(4);
    expect(sim.state.away?.ember?.chunks.chunks).toBeTruthy();

    // A save round trip keeps the away world, and a second trip finds the mark again.
    const bundle = makeBundle(sim.state, { palette: sim.world.reg.palette(), chunks: sim.world.tiles.exportChunks(false).chunks }, 'slot');
    const loaded = loadGame(JSON.parse(JSON.stringify(bundle.envelope)), testContent());
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    sim = new Simulation(loaded.state!, testContent(), { chunks: bundle.chunks });
    const pad2 = sim.state.objects[pad.id]!;
    fill(sim, pad2, { rocket_fuel: 20 });
    sim.state.players[pid]!.location.x = pad2.x + 2;
    expect(sim.command(pid, { type: 'rocketLaunch', objectId: pad.id, to: 'ember' }).ok).toBe(true);
    sim = fly(sim);
    expect(sim.state.world.location).toBe('ember');
    expect(sim.world.tiles.fg(markX, markY)).toBe(sim.world.reg.tid('glass_block'));
    expect(sim.state.objects[emberPad.id]).toBeTruthy();
    expect(countItem(getInventory(sim.ctx, emberPad.inventoryId!), 'rocket_part')).toBe(4);
    expect(travelLog(sim.ctx).trips).toBe(3);
  });

  it('the station gets a docking platform and has no air', () => {
    let sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    sim.state.factions[primaryFaction(p)]!.techs.push('rocketry', 'orbital_mechanics');
    const pad = padBeside(sim, p);
    p.location.x = pad.x + 2.5;
    fill(sim, pad, { rocket_part: 4, rocket_fuel: 20 });
    expect(sim.command(p.id, { type: 'rocketLaunch', objectId: pad.id, to: 'station' }).ok).toBe(true);
    sim = fly(sim);
    expect(sim.state.world.location).toBe('station');
    expect(sim.state.world.width).toBe(256);
    const hull = sim.world.reg.tid('hull_block');
    const sx = Math.floor(sim.state.world.spawn.x);
    for (let dx = -12; dx <= 12; dx++) expect(sim.world.tiles.fg(sx + dx, STATION_FLOOR)).toBe(hull);
    const dock = Object.values(sim.state.objects).find((o) => o.def === 'docking_port')!;
    expect(dock.y).toBe(STATION_FLOOR - 1);
    const me = sim.state.players[p.id]!;
    sim.advance(2);
    expect(me.location.y).toBeCloseTo(STATION_FLOOR - 1, 1);
    expect(me.vitals.oxygen).toBeLessThan(95);
    expect(Object.keys(sim.state.creatures)).toHaveLength(0);
  });
});
