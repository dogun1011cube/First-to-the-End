import { describe, expect, it } from 'vitest';
import { content, makeSim } from '../helpers';
import { createWorld } from '../../src/sim/world/create';
import { chunkNodes, terrainOf, getSite, nodesNear } from '../../src/sim/world/site';
import { createContext } from '../../src/sim/context';

describe('world generation', () => {
  it('is deterministic for the same seed and differs for others', () => {
    const db = content();
    const a = createWorld(db, { seed: 'same' }), b = createWorld(db, { seed: 'same' }), c = createWorld(db, { seed: 'other' });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a.sites['pl0:home']!.spawn)).not.toBe(JSON.stringify(c.sites['pl0:home']!.spawn));
    const ca = createContext(a, db), cb = createContext(b, db);
    expect(chunkNodes(ca, 'pl0:home', 10, 12)).toEqual(chunkNodes(cb, 'pl0:home', 10, 12));
  });
  it('places spawn on dry land with resources and a settlement nearby', () => {
    const sim = makeSim();
    const site = getSite(sim.ctx, 'pl0:home');
    const t = terrainOf(sim.ctx, site.id);
    expect(t.height(site.spawn.x, site.spawn.z)).toBeGreaterThan(0.5);
    expect(nodesNear(sim.ctx, site.id, site.spawn.x, site.spawn.z, 40).length).toBeGreaterThan(5);
    const st = Object.values(sim.state.settlements)[0]!;
    expect(st).toBeTruthy();
    expect(Object.values(site.structures).filter((s) => s.owner === st.factionId).length).toBeGreaterThan(5);
    expect(sim.state.markets[st.marketId]).toBeTruthy();
  });
  it('produces varied biomes and some water across the site', () => {
    const sim = makeSim();
    const t = terrainOf(sim.ctx, 'pl0:home');
    const biomes = new Set<string>();
    let water = 0, n = 0;
    for (let z = 8; z < 1024; z += 32) for (let x = 8; x < 1024; x += 32) { biomes.add(t.biome(x, z)); if (t.isWater(x, z)) water++; n++; }
    expect(biomes.size).toBeGreaterThanOrEqual(3);
    expect(water / n).toBeGreaterThan(0.01);
    expect(water / n).toBeLessThan(0.6);
  });
});
