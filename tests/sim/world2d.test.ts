import { describe, expect, it } from 'vitest';
import { content, makeSim, makePlayer, give, count, hold } from '../helpers';
import { createGameState } from '../../src/sim/world/create';
import { Simulation } from '../../src/sim/sim';
import { SEA_LEVEL, WORLD_HEIGHT, CHUNK } from '../../src/sim/world/constants';
import { K_AIR } from '../../src/sim/content/tiles';
import { isDelta } from '../../src/sim/world/chunks';
import { isExplored } from '../../src/sim/world/explore';
import { bytesToBase64 } from '../../src/core/codec';

const inputCmd = (o: Record<string, unknown>) => ({ type: 'input', left: false, right: false, up: false, down: false, jump: false, run: false, use: false, aimX: 0, aimY: 0, ...o });

describe('world generation', () => {
  it('is deterministic for a seed and differs between seeds', () => {
    const db = content();
    const a = new Simulation(createGameState(db, { name: 'A', seed: 'det-1', size: 'small' }), db);
    const b = new Simulation(createGameState(db, { name: 'B', seed: 'det-1', size: 'small' }), db);
    const c = new Simulation(createGameState(db, { name: 'C', seed: 'det-2', size: 'small' }), db);
    let same = 0, diff = 0;
    for (let x = 0; x < 4096; x += 37) {
      for (let y = 200; y < 1000; y += 53) {
        const ta = a.world.tiles.fg(x, y), tb = b.world.tiles.fg(x, y), tc = c.world.tiles.fg(x, y);
        expect(ta).toBe(tb);
        if (ta === tc) same++; else diff++;
      }
    }
    expect(diff).toBeGreaterThan(same * 0.05);
    expect(a.state.world.spawn).toEqual(b.state.world.spawn);
  });

  it('has a habitable spawn: standing room on solid ground above sea level, bedrock at the bottom', () => {
    const sim = makeSim();
    const { x, y } = sim.state.world.spawn;
    const w = sim.world;
    expect(y).toBeLessThan(SEA_LEVEL + 40);
    expect(w.solidAt(Math.floor(x), Math.floor(y))).toBe(true); // ground under feet
    expect(w.solidAt(Math.floor(x), Math.floor(y) - 1)).toBe(false);
    expect(w.solidAt(Math.floor(x), Math.floor(y) - 2)).toBe(false);
    expect(w.reg.tileId(w.tiles.fg(Math.floor(x), WORLD_HEIGHT - 1))).toBe('bedrock');
  });

  it('wraps horizontally', () => {
    const sim = makeSim();
    const T = sim.world.tiles;
    for (let y = 250; y < 600; y += 13) expect(T.fg(-5, y)).toBe(T.fg(sim.world.width - 5, y));
  });

  it('places caves and ores underground', () => {
    const sim = makeSim();
    const T = sim.world.tiles, reg = sim.world.reg;
    let air = 0, ore = 0, total = 0;
    for (let x = 0; x < 4096; x += 7) {
      for (let y = 500; y < 850; y += 5) {
        const t = T.fg(x, y);
        total++;
        if (reg.kind[t] === K_AIR) air++;
        if (reg.tiles[t]?.id.endsWith('_ore')) ore++;
      }
    }
    expect(air / total).toBeGreaterThan(0.04);
    expect(ore / total).toBeGreaterThan(0.002);
  });
});

describe('player physics', () => {
  it('stands on the ground, walks, and jumps', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(1);
    const y0 = p.location.y;
    expect(sim.world.solidAt(Math.floor(p.location.x), Math.floor(p.location.y + 0.01))).toBe(true);
    const x0 = p.location.x;
    sim.command(p.id, inputCmd({ right: true }));
    sim.advance(1);
    expect(p.location.x - x0).toBeGreaterThan(3);
    sim.command(p.id, inputCmd({}));
    sim.advance(0.5);
    const yStart = p.location.y;
    sim.command(p.id, inputCmd({ jump: true }));
    let minY = p.location.y;
    for (let i = 0; i < 40; i++) { sim.tick(); minY = Math.min(minY, p.location.y); }
    expect(minY).toBeLessThan(yStart - 3); // a full jump clears 3 tiles
    expect(y0).toBeGreaterThan(0);
    sim.command(p.id, inputCmd({}));
    sim.advance(2);
    expect(sim.world.solidAt(Math.floor(p.location.x), Math.floor(p.location.y + 0.01))).toBe(true);
  });

  it('takes fall damage from high falls only', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const hp0 = p.vitals.health;
    p.location.y -= 6; // short drop
    sim.advance(2);
    expect(p.vitals.health).toBe(hp0);
    // dig a deep shaft under the player and drop them in
    const x = Math.floor(p.location.x), top = Math.floor(p.location.y);
    for (let y = top; y < top + 40; y++) for (let dx = -1; dx <= 1; dx++) sim.world.tiles.setFg(x + dx, y, 0, 0);
    sim.advance(3);
    expect(p.vitals.health).toBeLessThan(hp0);
  });
});

describe('mining and building', () => {
  it('mines a tile with a pickaxe into an item drop that is picked up', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const tx = Math.floor(p.location.x), ty = Math.floor(p.location.y); // tile under the feet
    const tileId = sim.world.reg.tileId(sim.world.tiles.fg(tx, ty));
    hold(sim, p, 'stone_pickaxe');
    sim.command(p.id, inputCmd({ use: true, aimX: tx + 0.5, aimY: ty + 0.5 }));
    sim.advance(4);
    sim.command(p.id, inputCmd({}));
    sim.advance(1);
    expect(sim.world.tiles.fg(tx, ty)).not.toBe(sim.world.reg.tid(tileId));
    const def = sim.ctx.content.maps.tiles.get(tileId)!;
    const expectItem = def.drops?.[0]?.item ?? tileId;
    expect(count(sim, p, expectItem)).toBeGreaterThan(0);
  });

  it('places blocks only with support, and they persist through a save round trip', async () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    give(sim, p, { dirt: 50 });
    hold(sim, p, 'dirt', 50);
    const x = Math.floor(p.location.x) + 2;
    // find the air tile just above ground at x
    let gy = Math.floor(p.location.y) - 6;
    while (!sim.world.solidAt(x, gy + 1)) gy++;
    // floating placement far above ground is refused
    sim.command(p.id, inputCmd({ use: true, aimX: x + 0.5, aimY: gy - 3.5 }));
    sim.advance(0.5);
    expect(sim.world.tiles.fg(x, gy - 4)).toBe(0);
    // placement on the ground works
    sim.command(p.id, inputCmd({ use: true, aimX: x + 0.5, aimY: gy + 0.5 }));
    sim.advance(0.5);
    sim.command(p.id, inputCmd({}));
    sim.tick();
    const dirt = sim.world.reg.tid('dirt');
    expect(sim.world.tiles.fg(x, gy)).toBe(dirt);
    expect(count(sim, p, 'dirt')).toBeLessThan(50);

    const { makeBundle, loadGame, validateChunks } = await import('../../src/sim/persistence');
    const exported = sim.world.tiles.exportChunks();
    const bundle = JSON.parse(JSON.stringify(makeBundle(sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
    const r = loadGame(bundle.envelope, sim.ctx.content);
    expect(r.ok).toBe(true);
    const chunks = validateChunks(bundle.chunks);
    expect(chunks).not.toBeNull();
    if (!r.ok || !r.state || !chunks) return;
    const sim2 = new Simulation(r.state, sim.ctx.content, { chunks });
    expect(sim2.world.tiles.fg(x, gy)).toBe(dirt);
    expect(Object.keys(sim2.state.players)).toEqual(Object.keys(sim.state.players));
  });

  it('saves a changed chunk as its changes against generation, far smaller, and loads it back exactly', async () => {
    const sim = makeSim({ seed: 'delta-save' });
    makePlayer(sim);
    sim.advance(0.5);
    const tiles = sim.world.tiles;
    const x0 = Math.floor(sim.state.world.spawn.x) - 40, y = Math.floor(sim.state.world.spawn.y) + 120;
    // A tunnel through three chunks of natural rock, with a lit back wall here and there.
    const torch = sim.world.reg.tid('dirt');
    for (let x = x0; x < x0 + 3 * CHUNK; x++) for (let dy = 0; dy < 3; dy++) tiles.setFg(x, y - dy, 0);
    for (let x = x0; x < x0 + 3 * CHUNK; x += 8) tiles.setFg(x, y + 1, torch);
    const exported = tiles.exportChunks();
    const keys = Object.keys(exported.chunks);
    expect(keys.length).toBeGreaterThanOrEqual(3);
    let delta = 0, full = 0;
    for (const k of keys) {
      const [cx, cy] = k.split(',').map(Number) as [number, number];
      delta += exported.chunks[k]!.length;
      full += tiles.encodeFull(tiles.chunk(cx, cy)).length;
    }
    expect(keys.filter((k) => isDelta(exported.chunks[k])).length).toBeGreaterThanOrEqual(3);
    expect(delta).toBeLessThan(full * 0.5);
    // Back exactly as it was.
    const { makeBundle, loadGame, validateChunks } = await import('../../src/sim/persistence');
    const bundle = JSON.parse(JSON.stringify(makeBundle(sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
    const r = loadGame(bundle.envelope, sim.ctx.content);
    const chunks = validateChunks(bundle.chunks);
    if (!r.ok || !r.state || !chunks) throw new Error('reload failed');
    const sim2 = new Simulation(r.state, sim.ctx.content, { chunks });
    const t2 = sim2.world.tiles;
    // Written again untouched, each saved chunk passes through as it was.
    expect(t2.exportChunks().chunks).toEqual(exported.chunks);
    for (const k of keys) {
      const [cx, cy] = k.split(',').map(Number) as [number, number];
      const a = tiles.chunk(cx, cy), b = t2.chunk(cx, cy);
      expect(Array.from(b.fg)).toEqual(Array.from(a.fg));
      expect(Array.from(b.bg)).toEqual(Array.from(a.bg));
      expect(Array.from(b.liq)).toEqual(Array.from(a.liq));
      expect(Array.from(b.meta)).toEqual(Array.from(a.meta));
    }
    // Changed again after loading, it saves as a delta once more (against the generation it was decoded from).
    t2.setFg(x0 + 5, y - 1, torch);
    const again = t2.exportChunks(true);
    const k5 = `${Math.floor((x0 + 5) / CHUNK)},${Math.floor((y - 1) / CHUNK)}`;
    expect(isDelta(again.chunks[k5])).toBe(true);
    // A chunk saved whole (an older save) still loads, and saves as a delta next time.
    const whole = Object.fromEntries(keys.map((k) => {
      const [cx, cy] = k.split(',').map(Number) as [number, number];
      return [k, tiles.encodeFull(tiles.chunk(cx, cy))];
    }));
    const sim3 = new Simulation(JSON.parse(JSON.stringify(r.state)), sim.ctx.content, { chunks: { palette: exported.palette, chunks: whole } });
    expect(sim3.world.tiles.fg(x0 + 1, y)).toBe(0);
    expect(sim3.world.tiles.fg(x0, y + 1)).toBe(torch);
    sim3.world.tiles.setFg(x0 + 2, y, torch);
    expect(isDelta(sim3.world.tiles.exportChunks(true).chunks[`${Math.floor((x0 + 2) / CHUNK)},${Math.floor(y / CHUNK)}`])).toBe(true);
  });

  it('keeps the explored map run-length packed, and reads the plain form older saves have', () => {
    const sim = makeSim({ seed: 'explore-pack', size: 'large' });
    const p = makePlayer(sim);
    sim.advance(1);
    const ex = sim.state.world.explored;
    expect(ex.startsWith('~')).toBe(true);
    const cols = sim.world.width / CHUNK;
    const cx = Math.floor(p.location.x / CHUNK), cy = Math.floor((p.location.y - 1) / CHUNK);
    expect(isExplored(sim.ctx, cx, cy)).toBe(true);
    expect(isExplored(sim.ctx, cx + Math.floor(cols / 2), cy)).toBe(false);
    // Far shorter than the plain bitset (2 KB of base64 for a large world).
    const plain = Math.ceil((cols * (WORLD_HEIGHT / CHUNK)) / 8) * 4 / 3;
    expect(ex.length).toBeLessThan(plain / 10);
    // The plain form still reads.
    const sim2 = new Simulation(JSON.parse(JSON.stringify(sim.state)), sim.ctx.content);
    const bits = new Uint8Array(Math.ceil((cols * (WORLD_HEIGHT / CHUNK)) / 8));
    const i = cy * cols + cx;
    bits[i >> 3] = 1 << (i & 7);
    sim2.state.world.explored = bytesToBase64(bits);
    expect(isExplored(sim2.ctx, cx, cy)).toBe(true);
    expect(isExplored(sim2.ctx, cx + 1, cy)).toBe(false);
  });

  it('collapses unsupported placed blocks when their support is removed', () => {
    const sim = makeSim();
    const p = makePlayer(sim, 'survivor', 'creative');
    sim.advance(0.5);
    const T = sim.world.tiles, reg = sim.world.reg;
    const x = Math.floor(p.location.x) + 3;
    let gy = Math.floor(p.location.y) - 6;
    while (!sim.world.solidAt(x, gy + 1)) gy++;
    // build a pillar of dirt 3 high plus a 2-tile overhang
    const dirt = reg.tid('dirt');
    for (let tx = x - 1; tx <= x + 3; tx++) for (let ty = gy - 6; ty <= gy; ty++) { T.setFg(tx, ty, 0, 0); T.setLiquid(tx, ty, 0, 0); }
    for (const o of Object.values(sim.state.objects)) if (Math.abs(o.x - x) < 6) { sim.world.unindexObject(o, sim.ctx.content.maps.objects.get(o.def)!); delete sim.state.objects[o.id]; }
    for (let tx = x - 1; tx <= x + 3; tx++) T.setFg(tx, gy + 1, reg.tid('stone'), 0);
    const place = (tx: number, ty: number) => {
      sim.command(p.id, inputCmd({ use: true, aimX: tx + 0.5, aimY: ty + 0.5 }));
      sim.tick(); sim.tick();
      sim.command(p.id, inputCmd({}));
      for (let i = 0; i < 20; i++) sim.tick();
    };
    hold(sim, p, 'dirt', 20);
    place(x, gy); place(x, gy - 1); place(x, gy - 2); place(x + 1, gy - 2);
    expect(T.fg(x + 1, gy - 2)).toBe(dirt);
    // remove the pillar base directly: overhang loses support and falls/drops
    for (let y = gy; y >= gy - 2; y--) T.setFg(x, y, 0, 0);
    sim.advance(2);
    expect(T.fg(x + 1, gy - 2)).toBe(0);
  });
});

describe('liquids', () => {
  it('water flows down and spreads, conserving roughly its volume', () => {
    const sim = makeSim();
    const T = sim.world.tiles;
    const x0 = 1000, y0 = 120; // high in the sky: carve a closed basin
    for (let x = x0 - 6; x <= x0 + 6; x++) for (let y = y0 - 10; y <= y0 + 2; y++) T.setFg(x, y, 0, 0);
    const stone = sim.world.reg.tid('stone');
    for (let x = x0 - 6; x <= x0 + 6; x++) T.setFg(x, y0 + 2, stone, 0x80);
    for (let y = y0 - 10; y <= y0 + 2; y++) { T.setFg(x0 - 6, y, stone, 0x80); T.setFg(x0 + 6, y, stone, 0x80); }
    T.setLiquid(x0, y0 - 8, 255, 1);
    T.setLiquid(x0, y0 - 7, 255, 1);
    sim.advance(6);
    let total = 0, wetBottom = 0;
    for (let x = x0 - 5; x <= x0 + 5; x++) for (let y = y0 - 10; y <= y0 + 1; y++) total += T.liq(x, y);
    for (let x = x0 - 5; x <= x0 + 5; x++) if (T.liq(x, y0 + 1) > 0) wetBottom++;
    expect(total).toBeGreaterThan(400);
    expect(total).toBeLessThanOrEqual(510);
    expect(wetBottom).toBeGreaterThanOrEqual(5);
    expect(T.liq(x0, y0 - 8)).toBe(0);
  });
});

describe('crafting', () => {
  it('crafts a workbench by hand and planks only near a workbench', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.2);
    give(sim, p, { log: 10 });
    expect(sim.command(p.id, { type: 'craft', recipe: 'planks', count: 1 }).ok).toBe(false);
    expect(sim.command(p.id, { type: 'craft', recipe: 'workbench_logs', count: 1 }).ok).toBe(true);
    expect(count(sim, p, 'workbench')).toBe(1);
    hold(sim, p, 'workbench');
    const x = Math.floor(p.location.x) + 2;
    sim.command(p.id, inputCmd({ use: true, aimX: x + 0.5, aimY: p.location.y - 0.5 }));
    sim.advance(0.5);
    sim.command(p.id, inputCmd({}));
    sim.tick();
    expect(Object.values(sim.state.objects).some((o) => o.def === 'workbench')).toBe(true);
    const r = sim.command(p.id, { type: 'craft', recipe: 'planks', count: 2 });
    expect(r.ok).toBe(true);
    expect(count(sim, p, 'plank')).toBe(8);
  });
});

describe('survival and ecology', () => {
  it('drains hunger and hydration over time in survival mode', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    const h0 = p.vitals.hunger, w0 = p.vitals.thirst;
    sim.advance(120);
    expect(p.vitals.hunger).toBeLessThan(h0);
    expect(p.vitals.thirst).toBeLessThan(w0);
    expect(p.status.alive).toBe(true);
  });

  it('spawns creatures near players and keeps them simulated', () => {
    const sim = makeSim();
    makePlayer(sim);
    sim.advance(20);
    expect(Object.keys(sim.state.creatures).length).toBeGreaterThan(0);
    for (const c of Object.values(sim.state.creatures)) {
      expect(Number.isFinite(c.x) && Number.isFinite(c.y)).toBe(true);
      expect(c.y).toBeGreaterThan(0);
      expect(c.y).toBeLessThan(WORLD_HEIGHT);
    }
  });

  it('runs a simulated day without scheduler errors', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.command(p.id, inputCmd({ right: true, run: true }));
    for (let i = 0; i < 60 * 90; i++) sim.tick();
    const errs = sim.scheduler.statsList().filter((s) => s.errors > 0);
    expect(errs.map((e) => e.id)).toEqual([]);
    expect(CHUNK).toBe(32);
  });
});
