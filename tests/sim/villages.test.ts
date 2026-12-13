import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give, content as testContent } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import type { PlayerState } from '../../src/sim/state';
import { DAY } from '../../src/sim/state';
import { geographyFor } from '../../src/sim/world/runtime';
import { homePlanetParams } from '../../src/sim/world/geography';
import { planStructures, VILLAGE_W, type StructurePlacement } from '../../src/sim/world/structures';
import { wrapDx } from '../../src/sim/world/constants';
import { settlement } from '../../src/sim/settlement/state';
import { folkOf, villageList, villagesState } from '../../src/sim/settlement/villages';
import { ensureObjectMarket } from '../../src/sim/economy/market';
import { loadGame, makeBundle } from '../../src/sim/persistence';

/** Generate a village's ground (as walking there would) and let the slow tier found it. */
function visit(sim: Simulation, p: PlayerState, st: StructurePlacement): void {
  for (let x = st.x - 8; x < st.x + st.w + 8; x += 8) for (let y = st.y; y < st.y + st.h; y += 8) sim.world.tiles.fg(sim.world.wrap(x), y);
  p.location = { x: sim.world.wrap(st.x + st.w / 2), y: st.y + st.h - 5, facing: 1 };
  p.location.y = sim.world.surfaceY(Math.floor(p.location.x));
  delete sim.ctx.transient.motion[p.id];
  sim.advance(11);
}

describe('NPC villages', () => {
  it('new worlds plan villages away from spawn and the camps; older worlds have none', () => {
    const db = testContent();
    const old = geographyFor(db, { seed: 'v1', planet: homePlanetParams(8192) });
    expect(planStructures('v1', old).some((s) => s.kind === 'village')).toBe(false);
    const geo = geographyFor(db, { seed: 'v1', planet: { ...homePlanetParams(8192), villages: 2 } });
    const all = planStructures('v1', geo);
    const villages = all.filter((s) => s.kind === 'village');
    expect(villages.length).toBeGreaterThanOrEqual(1);
    const W = geo.width;
    const camps = all.filter((s) => s.kind === 'trader_camp');
    for (const v of villages) {
      expect(v.w).toBe(VILLAGE_W);
      const c = v.x + v.w / 2;
      expect(Math.abs(wrapDx(c, geo.spawnX, W))).toBeGreaterThanOrEqual(260);
      for (const k of camps) expect(Math.abs(wrapDx(c, k.x + k.w / 2, W))).toBeGreaterThanOrEqual(260);
    }
    // The first is within a fair walk of spawn (further only when the near land is all water).
    const first = villages.find((v) => v.id === 'village_0');
    if (first) expect(Math.abs(wrapDx(first.x, geo.spawnX, W))).toBeLessThanOrEqual(1650);
  });

  it('a village is founded when its ground appears; its people sleep at home and eat', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    expect(sim.state.world.planet.villages).toBe(1);
    const st = sim.world.gen.structures.find((s) => s.kind === 'village')!;
    expect(st).toBeTruthy();
    expect(villageList(sim.ctx)).toEqual([]);
    visit(sim, p, st);
    const [v] = villageList(sim.ctx);
    expect(v).toBeTruthy();
    expect(v!.name.ko).toMatch(/마을$/);
    expect(sim.state.objects[v!.stall!]!.def).toBe('village_stall');
    const folk = folkOf(sim.ctx, v!.id);
    expect(folk.length).toBeGreaterThanOrEqual(3);
    expect(folk.length).toBeLessThanOrEqual(6);
    const beds = new Set(folk.map((n) => n.home));
    expect(beds.size).toBe(folk.length);
    for (const n of folk) {
      expect(n.role).toBe('villager');
      expect(sim.ctx.content.fn(sim.state.objects[n.home!]!.def, 'bed')).toBeTruthy();
      expect(n.culture).toBe(v!.culture);
    }
    // Founding twice changes nothing; they are not the player's settlers.
    sim.advance(11);
    expect(folkOf(sim.ctx, v!.id).length).toBe(folk.length);
    expect(Object.values(settlement(sim.ctx).npcs).filter((n) => n.role === 'settler')).toHaveLength(0);

    // By day they stay about the square.
    const t0 = Math.floor(sim.state.meta.time / DAY) * DAY + DAY;
    sim.state.meta.time = t0 + DAY * 0.45;
    sim.advance(20);
    for (const n of folk) expect(Math.abs(wrapDx(n.x, v!.x, sim.world.width))).toBeLessThan(30);
    // At night they go to bed.
    sim.state.meta.time = t0 + DAY * 0.92;
    sim.advance(40);
    const asleep = folk.filter((n) => n.task.kind === 'sleep');
    expect(asleep.length).toBeGreaterThanOrEqual(folk.length - 1);
    for (const n of asleep) {
      const bed = sim.state.objects[n.home!]!;
      expect(Math.abs(wrapDx(n.x, bed.x + 1.5, sim.world.width))).toBeLessThan(1.5);
    }
    // The village feeds its own (once nothing is chasing them).
    sim.state.meta.time = t0 + DAY * 1.45;
    for (const id of Object.keys(sim.state.creatures)) delete sim.state.creatures[id];
    folk[0]!.task = { kind: 'wander', x: folk[0]!.x, since: sim.state.meta.time } as typeof folk[0]['task'];
    folk[0]!.needs.hunger = 10;
    sim.advance(11);
    expect(folk[0]!.needs.hunger).toBeGreaterThan(80);
  });

  it('talk to villagers, give them gifts, and trade at their market', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const st = sim.world.gen.structures.find((s) => s.kind === 'village')!;
    visit(sim, p, st);
    const [v] = villageList(sim.ctx);
    sim.state.meta.time = Math.floor(sim.state.meta.time / DAY) * DAY + DAY * 1.4;
    const n = folkOf(sim.ctx, v!.id)[0]!;
    p.location = { x: n.x, y: n.y, facing: 1 };
    const r = sim.command(p.id, { type: 'npcTalk', npc: n.id });
    expect(r.ok).toBe(true);
    expect(String((r.data as { line: string }).line)).toMatch(/^talk\.villager\./);
    expect(n.opinion[p.id]).toBeGreaterThan(0);
    give(sim, p, { bread: 1 });
    n.needs.hunger = 50;
    const slot = sim.state.inventories[p.inventoryId]!.slots.findIndex((s) => s?.item === 'bread');
    expect(sim.command(p.id, { type: 'npcGift', npc: n.id, slot }).ok).toBe(true);
    // Villagers take no jobs.
    expect(sim.command(p.id, { type: 'npcJob', npc: n.id, job: 'farmer' }).error).toBe('not_settler');
    // The market stall stocks village goods.
    const m = ensureObjectMarket(sim.ctx, sim.state.objects[v!.stall!]!)!;
    expect(m).toBeTruthy();
    expect(Object.keys(m.goods)).toEqual(expect.arrayContaining(['bread', 'grain_seeds', 'cloth']));
  });

  it('villages and their people survive a save, and stay behind on another planet', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    visit(sim, p, sim.world.gen.structures.find((s) => s.kind === 'village')!);
    const before = folkOf(sim.ctx, villageList(sim.ctx)[0]!.id).map((n) => n.id).sort();
    const exp = sim.world.tiles.exportChunks(false);
    const r = loadGame(makeBundle(sim.state, { palette: exp.palette, chunks: exp.chunks }, 's').envelope, sim.ctx.content);
    expect(r.ok).toBe(true);
    const back = new Simulation(r.state!, testContent(), { chunks: { palette: exp.palette, chunks: exp.chunks } });
    expect(folkOf(back.ctx, villagesState(back.ctx).list[villageList(back.ctx)[0]!.id]!.id).map((n) => n.id).sort()).toEqual(before);
  });
});
