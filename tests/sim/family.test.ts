/**
 * Families: fond settlers become couples (never kin, never children) and part after souring; a happy
 * couple with an empty house has a baby who takes after them, does no work, grows up in a world
 * year and then takes a job; the old die in their time and their family grieve; all of it survives
 * a save and load.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { DAY } from '../../src/sim/state';
import { placeObject } from '../../src/sim/world/objects';
import { createNpc, killNpc } from '../../src/sim/settlement/npcs';
import { moveIn } from '../../src/sim/settlement/village';
import { finishChat } from '../../src/sim/settlement/social';
import { settlement, workOrder, type NpcState } from '../../src/sim/settlement/state';
import { ADULT_AGE, CHILDHOOD, ageOf, stageOf, YEAR } from '../../src/sim/settlement/body';
import { babyBlock, childrenOf, couples, haveBaby, kin, maybeBreakUp, maybeCouple, updateFamilies } from '../../src/sim/settlement/family';
import { loadGame, makeBundle } from '../../src/sim/persistence';

interface Town {
  sim: Simulation;
  p: PlayerState;
  beds: ObjectState[];
  gy: number;
  x: number;
}

/** Flat rock with three furnished one-bed houses side by side. */
function town(houses = 3): Town {
  const sim = makeSim();
  sim.state.meta.settings.enemies.enabled = false;
  const p = makePlayer(sim, 'survivor', 'creative');
  sim.advance(0.5);
  for (const id of Object.keys(sim.state.creatures)) delete sim.state.creatures[id];
  const wd = sim.world;
  const x0 = Math.floor(p.location.x) + 6;
  let gy = 150;
  while (!wd.solidAt(x0, gy + 1)) gy++;
  const stone = wd.reg.tid('stone'), wall = wd.reg.wid('dirt_wall');
  for (let x = x0 - 10; x < x0 + houses * 13 + 10; x++) {
    for (let y = gy - 30; y <= gy; y++) { wd.tiles.setFg(x, y, 0, 0); wd.tiles.setBg(x, y, 0); wd.tiles.setLiquid(x, y, 0, 0); }
    for (let y = gy + 1; y <= gy + 3; y++) wd.tiles.setFg(x, y, stone, 0);
  }
  const beds: ObjectState[] = [];
  for (let k = 0; k < houses; k++) {
    const x = x0 + k * 13;
    for (let y = gy - 6; y <= gy; y++) { wd.tiles.setFg(x, y, stone, 0); wd.tiles.setFg(x + 11, y, stone, 0); }
    for (let xx = x; xx <= x + 11; xx++) wd.tiles.setFg(xx, gy - 6, stone, 0);
    for (let xx = x + 1; xx <= x + 10; xx++) for (let y = gy - 5; y <= gy; y++) wd.tiles.setBg(xx, y, wall);
    const put = (def: string, px: number, py = gy) => placeObject(sim.ctx, sim.ctx.content.object(def), px, py, p.id);
    put('wood_door', x + 11);
    beds.push(put('bed', x + 2));
    put('torch', x + 6, gy - 3);
    put('chair', x + 8);
  }
  sim.state.meta.time = DAY * 2 + DAY * 0.4;
  p.location.x = x0 - 4;
  p.location.y = gy + 1;
  sim.advance(0.2);
  return { sim, p, beds, gy, x: x0 };
}

function settler(t: Town, house: number | null, age: number): NpcState {
  const n = createNpc(t.sim.ctx, { role: 'settler', x: t.x + (house ?? 0) * 13 + 5.5, y: t.gy + 1 });
  n.born = t.sim.ctx.now - age * YEAR;
  n.years = age;
  if (house !== null) moveIn(t.sim.ctx, n, settlement(t.sim.ctx).houses[t.beds[house]!.id]!);
  n.mood = 70;
  return n;
}

describe('families', () => {
  it('fond settlers become a couple after a good chat; kin and children never do; souring parts them', () => {
    const t = town(2);
    const ctx = t.sim.ctx;
    const a = settler(t, 0, 30), b = settler(t, 1, 28);
    expect(maybeCouple(ctx, a, b)).toBe(false); // they hardly know each other
    a.opinion[b.id] = 85;
    b.opinion[a.id] = 85;
    for (let i = 0; i < 60 && !a.partner; i++) finishChat(ctx, a, b);
    expect(a.partner).toBe(b.id);
    expect(b.partner).toBe(a.id);
    expect(couples(ctx)).toHaveLength(1);
    expect(a.memories.some((m) => m.id === 'fell_in_love' && m.about === b.id)).toBe(true);
    expect(t.sim.state.history.some((h) => h.text === 'hist.couple')).toBe(true);
    // A child of theirs and a grown sibling: kin, never a couple; nor a child with anyone.
    const kid = settler(t, null, 20);
    kid.parents = [a.id, b.id];
    const sib = settler(t, null, 22);
    sib.parents = [a.id, b.id];
    expect(kin(kid, sib)).toBe(true);
    expect(kin(kid, a)).toBe(true);
    kid.opinion[sib.id] = sib.opinion[kid.id] = 100;
    for (let i = 0; i < 40; i++) expect(maybeCouple(ctx, kid, sib)).toBe(false);
    const small = settler(t, null, 10);
    small.child = true;
    const other = settler(t, null, 30);
    small.opinion[other.id] = other.opinion[small.id] = 100;
    for (let i = 0; i < 40; i++) expect(maybeCouple(ctx, small, other)).toBe(false);
    // Still fond: no parting. Gone cold: they part.
    expect(maybeBreakUp(ctx, a, b)).toBe(false);
    a.opinion[b.id] = -5;
    expect(maybeBreakUp(ctx, a, b)).toBe(true);
    expect(a.partner).toBeUndefined();
    expect(b.partner).toBeUndefined();
    expect(b.memories.some((m) => m.id === 'broke_up')).toBe(true);
  });

  it('a happy couple with an empty house has a baby who does no work and grows up in a year', () => {
    const t = town(3);
    const ctx = t.sim.ctx;
    const a = settler(t, 0, 30), b = settler(t, 1, 32);
    a.partner = b.id;
    b.partner = a.id;
    expect(babyBlock(ctx, a, b)).toBeNull();
    a.mood = 30;
    expect(babyBlock(ctx, a, b)).toBe('mood');
    a.mood = 70;
    const baby = haveBaby(ctx, a, b)!;
    expect(baby).toBeTruthy();
    expect(baby.parents).toEqual([a.id, b.id]);
    expect(baby.child).toBe(true);
    expect(baby.home).toBe(t.beds[2]!.id);
    expect(settlement(ctx).houses[t.beds[2]!.id]!.owner).toBe(baby.id);
    expect([a.appearance.skin, b.appearance.skin]).toContain(baby.appearance.skin);
    expect([a.appearance.hair, b.appearance.hair]).toContain(baby.appearance.hair);
    expect(ageOf(ctx, baby)).toBeLessThan(0.01);
    expect(stageOf(ageOf(ctx, baby))).toBe('child');
    expect(childrenOf(ctx, a).map((c) => c.id)).toEqual([baby.id]);
    expect(a.memories.some((m) => m.id === 'new_baby')).toBe(true);
    expect(t.sim.state.history.some((h) => h.text === 'hist.baby')).toBe(true);
    // Not again so soon, and no house left anyway.
    expect(babyBlock(ctx, a, b)).toBe('recent');
    a.babyAt = b.babyAt = ctx.now - DAY * 3;
    expect(babyBlock(ctx, a, b)).toBe('no_house');
    // A child does no work and cannot be given any.
    expect(workOrder(baby)).toEqual([]);
    expect(t.sim.command(t.p.id, { type: 'npcJob', npc: baby.id, job: 'farmer' }).error).toBe('too_young');
    expect(t.sim.command(t.p.id, { type: 'npcWork', npc: baby.id, work: 'haul', level: 1 }).error).toBe('too_young');
    const smallHp = baby.maxHp;
    // Half a year on they are eight; a little over a year on they come of age.
    t.sim.state.meta.time += CHILDHOOD / 2;
    expect(Math.round(ageOf(ctx, baby))).toBe(ADULT_AGE / 2);
    t.sim.advance(1.1);
    expect(baby.child).toBe(true);
    t.sim.state.meta.time += CHILDHOOD / 2 + 10;
    t.sim.advance(1.1);
    expect(baby.child).toBeUndefined();
    expect(Math.floor(ageOf(ctx, baby))).toBe(ADULT_AGE);
    expect(baby.maxHp).toBeGreaterThan(smallHp);
    expect(t.sim.state.history.some((h) => h.text === 'hist.grewUp')).toBe(true);
    expect(t.sim.command(t.p.id, { type: 'npcJob', npc: baby.id, job: 'hauler' }).ok).toBe(true);
    // After that, a year is a year.
    t.sim.state.meta.time += YEAR;
    expect(Math.floor(ageOf(ctx, baby))).toBe(ADULT_AGE + 1);
  });

  it('the old die in their time, and their family grieve; the young do not', () => {
    const t = town(3);
    const ctx = t.sim.ctx;
    const old = settler(t, 0, 92), mate = settler(t, 1, 80), young = settler(t, 2, 40);
    old.partner = mate.id;
    mate.partner = old.id;
    const kid = settler(t, null, 50);
    kid.parents = [old.id, mate.id];
    for (let i = 0; i < 3000 && settlement(ctx).npcs[old.id]; i++) updateFamilies(ctx);
    expect(settlement(ctx).npcs[old.id]).toBeUndefined();
    expect(settlement(ctx).npcs[young.id]).toBeTruthy();
    expect(settlement(ctx).npcs[kid.id]).toBeTruthy();
    expect(t.sim.state.history.some((h) => h.text === 'hist.diedOld')).toBe(true);
    if (settlement(ctx).npcs[mate.id]) {
      expect(mate.partner).toBeUndefined();
      expect(mate.memories.some((m) => m.id === 'partner_died')).toBe(true);
    }
    expect(kid.memories.some((m) => m.id === 'parent_died')).toBe(true);
    // Their house is free again.
    expect(settlement(ctx).houses[t.beds[0]!.id]!.owner).toBeUndefined();
  });

  it('a killed child is mourned as a child', () => {
    const t = town(3);
    const ctx = t.sim.ctx;
    const a = settler(t, 0, 30), b = settler(t, 1, 30);
    a.partner = b.id;
    b.partner = a.id;
    const baby = haveBaby(ctx, a, b)!;
    killNpc(ctx, baby);
    expect(a.memories.some((m) => m.id === 'child_died')).toBe(true);
    expect(b.memories.some((m) => m.id === 'child_died')).toBe(true);
  });

  it('couples, parents, children and their ages survive a save and load', () => {
    const t = town(3);
    const ctx = t.sim.ctx;
    const a = settler(t, 0, 30), b = settler(t, 1, 30);
    a.partner = b.id;
    b.partner = a.id;
    const baby = haveBaby(ctx, a, b)!;
    t.sim.state.meta.time += CHILDHOOD / 4;
    const age = ageOf(ctx, baby);
    const exp = t.sim.world.tiles.exportChunks(false);
    const r = loadGame(makeBundle(t.sim.state, { palette: exp.palette, chunks: exp.chunks }, 's').envelope, ctx.content);
    expect(r.ok).toBe(true);
    const s2 = new Simulation(r.state!, ctx.content, { chunks: { palette: exp.palette, chunks: exp.chunks } });
    const n2 = settlement(s2.ctx).npcs;
    expect(n2[a.id]!.partner).toBe(b.id);
    expect(n2[baby.id]!.parents).toEqual([a.id, b.id]);
    expect(n2[baby.id]!.child).toBe(true);
    expect(ageOf(s2.ctx, n2[baby.id]!)).toBeCloseTo(age, 6);
    expect(couples(s2.ctx)).toHaveLength(1);
  });
});
