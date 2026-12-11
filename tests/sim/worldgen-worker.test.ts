import { describe, expect, it } from 'vitest';
import { content, makeSim } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import { Chunk, isDelta, type PregenChunk } from '../../src/sim/world/chunks';
import { CHUNK, CHUNK_AREA, CHUNK_ROWS } from '../../src/sim/world/constants';
import { WorldGenerator } from '../../src/sim/world/generator';
import { contentCache, genHostHandler, type FromWorker, type ToWorker } from '../../src/sim/world/genhost';
import { geographyFor } from '../../src/sim/world/runtime';
import { createGameState } from '../../src/sim/world/create';
import { loadGameContent } from '../../src/sim/content/coreMod';
import { modSize, parseModPack, tryMod } from '../../src/sim/content/modfile';
import type { ModPack } from '../../src/sim/content/types';
import exampleMod from '../../content/examples/bluebells.json';

type Sim = Simulation;

/** Chunks worth checking: surface, caves, deep layers, and every chunk of three structures. */
function sampleChunks(sim: Sim): Array<[number, number]> {
  const n = sim.world.tiles.chunksX;
  const out = new Map<string, [number, number]>();
  const add = (cx: number, cy: number) => {
    if (cy < 0 || cy >= CHUNK_ROWS) return;
    const w = ((cx % n) + n) % n;
    out.set(`${w},${cy}`, [w, cy]);
  };
  const sx = Math.floor(sim.state.world.spawn.x / CHUNK), sy = Math.floor(sim.state.world.spawn.y / CHUNK);
  for (let dx = -2; dx <= 2; dx++) for (let dy = -1; dy <= 2; dy++) add(sx + dx, sy + dy);
  for (let cy = 0; cy < CHUNK_ROWS; cy += 3) add(sx + 7, cy);
  for (const p of sim.world.gen.structures.slice(0, 3)) {
    for (let x = Math.floor(p.x / CHUNK); x <= Math.floor((p.x + p.w - 1) / CHUNK); x++)
      for (let y = Math.floor(p.y / CHUNK); y <= Math.floor((p.y + p.h - 1) / CHUNK); y++) add(x, y);
  }
  return [...out.values()];
}

function host(sim: Sim) {
  const posted: Array<{ msg: FromWorker; transfer: ArrayBuffer[] }> = [];
  const handle = genHostHandler(() => content(), (msg, transfer) => posted.push({ msg, transfer }));
  const w = sim.state.world;
  const init = (token: number, palette = sim.world.reg.palette()) => handle({ type: 'init', token, seed: w.seed, width: w.width, planet: w.planet, palette });
  const gen = (token: number, cx: number, cy: number) => handle({ type: 'gen', token, cx, cy } satisfies ToWorker);
  return { posted, init, gen };
}

const chunkOf = (m: FromWorker): PregenChunk => {
  if (m.type !== 'chunk') throw new Error(`expected a chunk, got ${m.type}`);
  return m;
};

const placedAt = (sim: Sim) => Object.values(sim.state.objects).map((o) => `${o.def}@${o.x},${o.y}`).sort();

describe('off-thread world generation', () => {
  it('generates the same chunk whatever order chunks are generated in', () => {
    const sim = makeSim({ seed: 'order-check' });
    const list = sampleChunks(sim);
    const db = content();
    const geo = geographyFor(db, sim.state.world);
    const a = new WorldGenerator(sim.state.world.seed, geo, db);
    const b = new WorldGenerator(sim.state.world.seed, geo, db);
    const shuffled = [...list].sort((p, q) => ((p[0] * 7919 + p[1] * 104729) % 97) - ((q[0] * 7919 + q[1] * 104729) % 97));
    const fromA = new Map<string, { c: Chunk; o: string }>();
    for (const [cx, cy] of list) {
      const c = new Chunk(cx, cy);
      fromA.set(`${cx},${cy}`, { c, o: JSON.stringify(a.generate(c)) });
    }
    let objects = 0;
    for (const [cx, cy] of shuffled) {
      const c = new Chunk(cx, cy);
      const o = b.generate(c);
      const ref = fromA.get(`${cx},${cy}`)!;
      objects += o.length;
      expect(JSON.stringify(o)).toBe(ref.o);
      expect(c.fg).toEqual(ref.c.fg);
      expect(c.bg).toEqual(ref.c.bg);
      expect(c.liq).toEqual(ref.c.liq);
      expect(c.liqType).toEqual(ref.c.liqType);
    }
    expect(objects).toBeGreaterThan(0); // the structure chunks really carry worldgen objects
  });

  it('the worker host returns byte-identical chunks as transferable buffers', () => {
    const sim = makeSim({ seed: 'host-check' });
    const h = host(sim);
    h.init(1);
    expect(h.posted[0]!.msg.type).toBe('ready');
    const list = sampleChunks(sim);
    for (const [cx, cy] of list) h.gen(1, cx, cy);
    const chunks = h.posted.slice(1);
    expect(chunks).toHaveLength(list.length);
    for (const { msg, transfer } of chunks) {
      const got = chunkOf(msg);
      expect(transfer).toHaveLength(5);
      expect(transfer).toContain(got.fg.buffer);
      const ref = new Chunk(got.cx, got.cy);
      const objects = sim.world.gen.generate(ref);
      expect(got.fg).toEqual(ref.fg);
      expect(got.bg).toEqual(ref.bg);
      expect(got.liq).toEqual(ref.liq);
      expect(got.liqType).toEqual(ref.liqType);
      expect(got.meta).toEqual(ref.meta);
      expect(got.objects).toEqual(objects);
    }
    // Wrapped requests come back with the canonical chunk column.
    h.gen(1, -1, 10);
    expect(chunkOf(h.posted.at(-1)!.msg).cx).toBe(sim.world.tiles.chunksX - 1);
  });

  it('a world fed by offered chunks is identical to one that generated them itself', () => {
    const a = makeSim({ seed: 'offer-check' });
    const b = makeSim({ seed: 'offer-check' });
    const h = host(b);
    h.init(7);
    const list = sampleChunks(b).filter(([cx, cy]) => b.world.tiles.needsGeneration(cx, cy));
    expect(list.length).toBeGreaterThan(10);
    for (const [cx, cy] of list) h.gen(7, cx, cy);
    let offered = 0;
    for (const { msg } of h.posted.slice(1)) if (b.world.tiles.offer(chunkOf(msg))) offered++;
    expect(offered).toBe(list.length);
    expect(b.world.tiles.pregenCount).toBe(list.length);
    for (const [cx, cy] of list) expect(b.world.tiles.needsGeneration(cx, cy)).toBe(false);

    const used0 = b.world.tiles.pregenUsed;
    for (const [cx, cy] of list) {
      const ca = a.world.tiles.chunk(cx, cy), cb = b.world.tiles.chunk(cx, cy);
      expect(cb.fg).toEqual(ca.fg);
      expect(cb.bg).toEqual(ca.bg);
      expect(cb.liq).toEqual(ca.liq);
      expect(cb.liqType).toEqual(ca.liqType);
    }
    expect(b.world.tiles.pregenUsed - used0).toBe(list.length);
    expect(b.world.tiles.pregenCount).toBe(0);
    expect(b.world.tiles.generatedCount).toBe(a.world.tiles.generatedCount);
    // Worldgen objects (structure chests, furniture, trader stalls) spawned the same way.
    expect(placedAt(a).length).toBeGreaterThan(0);
    expect(placedAt(b)).toEqual(placedAt(a));
    // And the simulation keeps running identically on top.
    a.advance(2);
    b.advance(2);
    expect(placedAt(b)).toEqual(placedAt(a));
  });

  it('refuses offers that would be wrong or wasted, and caps what it holds', async () => {
    const sim = makeSim({ seed: 'offer-refuse' });
    const tiles = sim.world.tiles;
    const h = host(sim);
    h.init(1);
    const sx = Math.floor(sim.state.world.spawn.x / CHUNK), sy = Math.floor(sim.state.world.spawn.y / CHUNK);
    // Already loaded: refused.
    tiles.chunk(sx, sy);
    h.gen(1, sx, sy);
    expect(tiles.offer(chunkOf(h.posted.at(-1)!.msg))).toBe(false);
    // Malformed data or coordinates: refused.
    const far = sx + 20;
    h.gen(1, far, 20);
    const good = chunkOf(h.posted.at(-1)!.msg);
    expect(tiles.offer({ ...good, fg: new Uint16Array(CHUNK_AREA - 1) })).toBe(false);
    expect(tiles.offer({ ...good, cy: CHUNK_ROWS })).toBe(false);
    expect(tiles.offer({ ...good, cx: -1 })).toBe(false);
    expect(tiles.offer(good)).toBe(true);
    // Cap: the oldest offers are dropped and simply generate on access again.
    tiles.maxPregen = 3;
    for (let i = 1; i <= 4; i++) {
      h.gen(1, far + i, 20);
      expect(tiles.offer(chunkOf(h.posted.at(-1)!.msg))).toBe(true);
    }
    expect(tiles.pregenCount).toBe(3);
    expect(tiles.needsGeneration(far, 20)).toBe(true);
    expect(tiles.needsGeneration(far + 1, 20)).toBe(true);
    expect(tiles.needsGeneration(far + 4, 20)).toBe(false);

    // A chunk saved as changes against generation takes an offer (the delta applies to it); one
    // saved whole always loads from the save.
    const x = Math.floor(sim.state.world.spawn.x), y = Math.floor(sim.state.world.spawn.y);
    tiles.setFg(x, y + 3, 0);
    const { makeBundle, loadGame, validateChunks } = await import('../../src/sim/persistence');
    const exported = tiles.exportChunks();
    const scx = Math.floor(x / CHUNK), scy = Math.floor((y + 3) / CHUNK);
    expect(isDelta(exported.chunks[`${scx},${scy}`])).toBe(true);
    const reload = (chunkData: Record<string, string>) => {
      const bundle = JSON.parse(JSON.stringify(makeBundle(sim.state, { palette: exported.palette, chunks: chunkData }, 'test')));
      const r = loadGame(bundle.envelope, sim.ctx.content);
      const chunks = validateChunks(bundle.chunks);
      if (!r.ok || !r.state || !chunks) throw new Error('reload failed');
      return new Simulation(r.state, sim.ctx.content, { chunks });
    };
    const sim2 = reload(exported.chunks);
    if (!sim2.world.tiles.hasChunk(scx, scy)) {
      expect(sim2.world.tiles.needsGeneration(scx, scy)).toBe(true);
      h.gen(1, scx, scy);
      expect(sim2.world.tiles.offer(chunkOf(h.posted.at(-1)!.msg))).toBe(true);
      const used = sim2.world.tiles.pregenUsed;
      expect(sim2.world.tiles.fg(x, y + 3)).toBe(0);
      expect(sim2.world.tiles.pregenUsed).toBe(used + 1);
    }
    expect(sim2.world.tiles.fg(x, y + 3)).toBe(0);
    // Saved whole (as older saves were): no offer.
    const whole = { ...exported.chunks, [`${scx},${scy}`]: tiles.encodeFull(tiles.chunk(scx, scy)) };
    const sim3 = reload(whole);
    if (!sim3.world.tiles.hasChunk(scx, scy)) {
      expect(sim3.world.tiles.needsGeneration(scx, scy)).toBe(false);
      h.gen(1, scx, scy);
      expect(sim3.world.tiles.offer(chunkOf(h.posted.at(-1)!.msg))).toBe(false);
    }
    expect(sim3.world.tiles.fg(x, y + 3)).toBe(0);
  });

  it('refuses a world its content cannot reproduce and ignores stale requests', () => {
    const sim = makeSim({ seed: 'host-guard' });
    const h = host(sim);
    const pal = sim.world.reg.palette();
    h.init(1, { tiles: [...pal.tiles.slice(0, -1), 'not_a_tile'], walls: pal.walls });
    expect(h.posted.at(-1)!.msg).toMatchObject({ type: 'error', token: 1, error: 'content_mismatch' });
    h.gen(1, 3, 3);
    expect(h.posted).toHaveLength(1); // no generator for a refused world
    h.init(2);
    expect(h.posted.at(-1)!.msg).toMatchObject({ type: 'ready', token: 2 });
    h.gen(1, 3, 3); // request from the previous world
    expect(h.posted).toHaveLength(2);
    h.gen(2, 3, 3);
    expect(h.posted.at(-1)!.msg).toMatchObject({ type: 'chunk', token: 2, cx: 3, cy: 3 });
  });
});

describe('worlds with mods', () => {
  const pack = (): ModPack => JSON.parse(JSON.stringify(exampleMod)) as ModPack;

  it('the worker loads the same mods and makes the same chunks for a modded world', () => {
    const db = loadGameContent([pack()]).db;
    expect(db.mods.map((m) => m.id)).toEqual(['core', 'bluebells']);
    const state = createGameState(db, { name: 'Modded', seed: 'mod-check', size: 'small' });
    const sim = new Simulation(state, db);
    expect(state.meta.mods.map((m) => m.id)).toEqual(['core', 'bluebells']);
    const palette = sim.world.reg.palette();
    expect(palette.tiles).toContain('bluebell');

    let loads = 0;
    const posted: FromWorker[] = [];
    const handle = genHostHandler(contentCache((mods) => { loads++; return loadGameContent(mods).db; }), (msg) => posted.push(msg));
    const w = state.world;
    const init = (token: number, mods?: ModPack[]) => handle({ type: 'init', token, seed: w.seed, width: w.width, planet: w.planet, palette, mods });
    // Core alone cannot reproduce this world's tiles...
    init(1);
    expect(posted.at(-1)).toMatchObject({ type: 'error', token: 1, error: 'content_mismatch' });
    // ...the same mods sent along can.
    init(2, [pack()]);
    expect(posted.at(-1)).toMatchObject({ type: 'ready', token: 2 });

    const gen = new WorldGenerator(w.seed, geographyFor(db, w), db);
    const geo = geographyFor(db, w);
    const bell = db.reg.tileIndex.get('bluebell')!;
    const surfaceChunks = new Map<string, [number, number]>();
    for (let cx = 0; cx < sim.world.tiles.chunksX; cx++) {
      for (const x of [cx * CHUNK, cx * CHUNK + CHUNK - 1]) surfaceChunks.set(`${cx},${(geo.surface[x]! - 1) >> 5}`, [cx, (geo.surface[x]! - 1) >> 5]);
    }
    let bells = 0;
    for (const [cx, cy] of [...surfaceChunks.values(), ...sampleChunks(sim)]) {
      handle({ type: 'gen', token: 2, cx, cy });
      const got = chunkOf(posted.at(-1)!);
      const c = new Chunk(cx, cy);
      const objects = gen.generate(c);
      expect([cx, cy, Buffer.from(got.fg.buffer).equals(Buffer.from(c.fg.buffer)), Buffer.from(got.bg.buffer).equals(Buffer.from(c.bg.buffer)), Buffer.from(got.liq.buffer).equals(Buffer.from(c.liq.buffer)), Buffer.from(got.meta.buffer).equals(Buffer.from(c.meta.buffer))]).toEqual([cx, cy, true, true, true, true]);
      expect(JSON.stringify(got.objects)).toBe(JSON.stringify(objects));
      for (const id of got.fg) if (id === bell) bells++;
    }
    expect(bells).toBeGreaterThan(0); // the mod's flowers grow in this world

    // The next world with the same mods reuses the loaded content.
    init(3, [pack()]);
    expect(posted.at(-1)).toMatchObject({ type: 'ready', token: 3 });
    expect(loads).toBe(2);
  });

  it('reads mod files and refuses broken mods before they are installed', () => {
    expect(parseModPack('not json')).toEqual({ error: 'not_json' });
    expect(parseModPack('[1,2]')).toEqual({ error: 'not_a_mod' });
    expect(parseModPack('{"content":{}}')).toEqual({ error: 'no_manifest' });
    expect(parseModPack('{"manifest":{"id":"x","name":"X","version":"1.0.0"}}')).toEqual({ error: 'no_content' });
    expect(parseModPack('{"manifest":{"id":"core","name":"X","version":"1.0.0"},"content":{}}')).toEqual({ error: 'core_id' });
    const ok = parseModPack(JSON.stringify(exampleMod));
    if ('error' in ok) throw new Error(ok.error);
    expect(ok.pack.manifest.id).toBe('bluebells');
    expect(modSize(ok.pack)).toBe(3);
    expect(tryMod(ok.pack, [])).toEqual([]);
    // A biome that grows a tile nobody defined is refused, and so is a mod needing a missing mod.
    const broken = pack();
    broken.content.tiles = [];
    expect(tryMod(broken, []).join(' ')).toMatch(/bluebell/);
    const needy = pack();
    needy.manifest.dependencies = { core: '>=1.0.0', meadows_base: '>=1.0.0' };
    expect(tryMod(needy, []).length).toBeGreaterThan(0);
  });
});
