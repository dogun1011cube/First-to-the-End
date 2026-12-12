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
