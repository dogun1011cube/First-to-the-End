/**
 * Settlement: houses are judged room by room (and every failure has its own reason), a settler
 * arrives for a valid empty house, walks home, sleeps in their bed at night and eats from a chest;
 * farmers harvest, replant and deliver without losing an item; haulers bring loose items in;
 * guards kill monsters and monsters hurt settlers (who fight back when caught); routes over
 * steps, ledges and through doors, and a settler who cannot get home sleeps outside and says so;
 * a miserable settler leaves; players talk to and give gifts to settlers; a merchant visits,
 * trades through a real market and leaves with the ledger balanced; the village survives a save/load round trip and runs deterministically.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give, itemTotals } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { DAY } from '../../src/sim/state';
import { Transaction, countItem, getInventory } from '../../src/sim/actor/inventory';
import { placeObject, removeObject } from '../../src/sim/world/objects';
import { spawnDrop } from '../../src/sim/world/drops';
import { META_PLACED } from '../../src/sim/world/constants';
import { spawnCreature, regionIndex } from '../../src/sim/ecology/creatures';
import { ledger, moneySupply } from '../../src/sim/economy/market';
import { processCommand } from '../../src/sim/commands';
import { checkHouse } from '../../src/sim/settlement/housing';
import { settlement, type NpcState } from '../../src/sim/settlement/state';
import { createNpc, computeMood, LEAVE_AFTER } from '../../src/sim/settlement/npcs';
import { ARRIVAL_DELAY, moveIn } from '../../src/sim/settlement/village';
import { currentMerchant, npcMarketId } from '../../src/sim/settlement/merchant';
import { findRoute } from '../../src/sim/settlement/path';

const unaccounted = (sim: Simulation) => {
  const l = ledger(sim.ctx);
  return Math.round((moneySupply(sim.ctx) - l.minted + l.burned) * 100) / 100;
};

interface Village {
  sim: Simulation;
  p: PlayerState;
  /** Left edge of the house; floor tiles are at gy + 1, feet stand at gy + 1. */
  x: number;
  gy: number;
  bed: ObjectState;
  door: ObjectState;
  torch: ObjectState;
  chair: ObjectState;
  put: (def: string, x: number, y?: number) => ObjectState;
}

/** Flat stone ground with open air above, from x0 for w tiles. */
function flatGround(sim: Simulation, x0: number, w: number): number {
  const wd = sim.world;
  let gy = 150;
  while (!wd.solidAt(x0, gy + 1)) gy++;
  for (let x = x0; x < x0 + w; x++) {
    for (let y = gy - 30; y <= gy; y++) {
      wd.tiles.setFg(x, y, 0, 0);
      wd.tiles.setBg(x, y, 0);
      wd.tiles.setLiquid(x, y, 0, 0);
    }
    // Natural rock (a structural anchor), so caves under the test site cannot bring it down.
    for (let y = gy + 1; y <= gy + 3; y++) wd.tiles.setFg(x, y, wd.reg.tid('stone'), 0);
  }
  return gy;
}

/**
 * A 10×6 room: stone walls and roof, dirt back wall, a door in the right wall, a bed, a torch on
 * the back wall and a chair. The shell is laid as natural rock (no structural support check): this
 * file tests housing, not how far a placed roof can span.
 */
function buildHouse(sim: Simulation, owner: string, x: number, gy: number) {
  const wd = sim.world;
  const stone = wd.reg.tid('stone'), wall = wd.reg.wid('dirt_wall');
  for (let y = gy - 6; y <= gy; y++) {
    wd.tiles.setFg(x, y, stone, 0);
    wd.tiles.setFg(x + 11, y, stone, 0);
  }
  for (let xx = x; xx <= x + 11; xx++) wd.tiles.setFg(xx, gy - 6, stone, 0);
  for (let xx = x + 1; xx <= x + 10; xx++) for (let y = gy - 5; y <= gy; y++) wd.tiles.setBg(xx, y, wall);
  const put = (def: string, px: number, py = gy) => placeObject(sim.ctx, sim.ctx.content.object(def), px, py, owner);
  const door = put('wood_door', x + 11);
  const bed = put('bed', x + 2);
  const torch = put('torch', x + 6, gy - 3);
  const chair = put('chair', x + 8);
  return { bed, door, torch, chair, put };
}

function village(opts: { settler?: boolean } = {}): Village & { n?: NpcState } {
  const sim = makeSim();
  sim.state.meta.settings.enemies.enabled = false;
  const p = makePlayer(sim, 'survivor', 'creative');
  sim.advance(0.5);
  for (const id of Object.keys(sim.state.creatures)) delete sim.state.creatures[id];
  const x = Math.floor(p.location.x) + 6;
  const gy = flatGround(sim, x - 30, 80);
  // Midday, player standing just outside the door.
  sim.state.meta.time = DAY * 2 + DAY * 0.4;
  p.location.x = x + 16;
  p.location.y = gy + 1;
  const h = buildHouse(sim, p.id, x, gy);
  const v: Village & { n?: NpcState } = { sim, p, x, gy, ...h };
  sim.advance(0.2);
  if (opts.settler) {
    const n = createNpc(sim.ctx, { role: 'settler', x: x + 5.5, y: gy + 1 });
    moveIn(sim.ctx, n, settlement(sim.ctx).houses[h.bed.id]!);
    v.n = n;
  }
  return v;
}

const npcs = (sim: Simulation) => Object.values(settlement(sim.ctx).npcs);

describe('housing', () => {
  it('accepts a closed, furnished, lit room with a door and names every failure', () => {
    const v = village();
    const { sim, x, gy, bed } = v;
    const ok = checkHouse(sim.ctx, bed);
    expect(ok.ok).toBe(true);
    expect(ok.area).toBe(60);
    expect(ok.comfort).toBeGreaterThan(3);
    expect(settlement(sim.ctx).houses[bed.id]?.ok).toBe(true);

    removeObject(sim.ctx, v.torch, 'test', { drop: false });
    expect(checkHouse(sim.ctx, bed).reason).toBe('no_light');
    v.put('torch', x + 6, gy - 3);
    removeObject(sim.ctx, v.chair, 'test', { drop: false });
    expect(checkHouse(sim.ctx, bed).reason).toBe('no_furniture');
    v.put('chair', x + 8);
    expect(checkHouse(sim.ctx, bed).ok).toBe(true);

    sim.world.tiles.setBg(x + 4, gy - 4, 0);
    const leak = checkHouse(sim.ctx, bed);
    expect(leak.reason).toBe('missing_wall');
    expect(leak.at).toEqual({ x: sim.world.wrap(x + 4), y: gy - 4 });
    sim.world.tiles.setBg(x + 4, gy - 4, sim.world.reg.wid('dirt_wall'));

    sim.world.tiles.setFg(x, gy - 3, 0, 0);
    expect(checkHouse(sim.ctx, bed).reason).toBe('not_enclosed');
    sim.world.tiles.setFg(x, gy - 3, sim.world.reg.tid('stone'), 0);

    removeObject(sim.ctx, v.door, 'test', { drop: false });
    for (let y = gy - 2; y <= gy; y++) sim.world.tiles.setFg(x + 11, y, sim.world.reg.tid('stone'), 0);
    expect(checkHouse(sim.ctx, bed).reason).toBe('no_door');
    for (let y = gy - 2; y <= gy; y++) sim.world.tiles.setFg(x + 11, y, 0, 0);
    v.put('wood_door', x + 11);
    expect(checkHouse(sim.ctx, bed).ok).toBe(true);

    const bed2 = v.put('bed', x + 5);
    expect(checkHouse(sim.ctx, bed).reason).toBe('two_beds');
    removeObject(sim.ctx, bed2, 'test', { drop: false });

    // A tiny closet: a 3×3 room.
    const cx = x + 30;
    const stone = sim.world.reg.tid('stone');
    for (let y = gy - 4; y <= gy; y++) { sim.world.tiles.setFg(cx, y, stone, 0); sim.world.tiles.setFg(cx + 4, y, stone, 0); }
    for (let xx = cx; xx <= cx + 4; xx++) sim.world.tiles.setFg(xx, gy - 3, stone, 0);
    const small = v.put('bed', cx + 1);
    expect(checkHouse(sim.ctx, small).reason).toBe('too_small');
  });
});

describe('settlers', () => {
  it('a settler arrives for a valid empty house, moves in and walks home', () => {
    const { sim, bed } = village();
    sim.advance(12);
    expect(settlement(sim.ctx).incoming).toBeGreaterThan(0);
    expect(npcs(sim)).toHaveLength(0);
    sim.advance(ARRIVAL_DELAY + 12);
    const list = npcs(sim).filter((n) => n.role === 'settler');
    expect(list).toHaveLength(1);
    const n = list[0]!;
    expect(n.home).toBe(bed.id);
    expect(settlement(sim.ctx).houses[bed.id]!.owner).toBe(n.id);
    expect(n.memories.some((m) => m.id === 'new_home')).toBe(true);
    expect(sim.state.history.some((h) => h.text === 'hist.settlerArrived')).toBe(true);
    // Nobody else comes while there is no free house.
    sim.advance(30);
    expect(npcs(sim)).toHaveLength(1);
    expect(settlement(sim.ctx).merchant.nextVisit).toBe(DAY * 3);
    // They make their way home (within the work radius of the bed).
    sim.advance(25);
    expect(Math.abs(sim.world.wrap(n.x) - (bed.x + 1.5))).toBeLessThan(32);
  });

  it('sleeps in their bed at night, opening the door on the way, and wakes rested in the morning', () => {
    const v = village({ settler: true });
    const { sim, bed, door, x, gy } = v;
    const n = v.n!;
    // Start outside the house, beyond the closed door.
    n.x = x + 15.5;
    n.y = gy + 1;
    n.needs.rest = 30;
    sim.state.meta.time = DAY * 3 + DAY * 0.86;
    let opened = false;
    for (let i = 0; i < 40 && n.task.kind !== 'sleep'; i++) {
      sim.advance(0.5);
      if (door.state.open) opened = true;
    }
    expect(opened).toBe(true);
    expect(n.task.kind).toBe('sleep');
    expect(n.x).toBeCloseTo(bed.x + 1.5, 1);
    sim.advance(3);
    expect(door.state.open).toBe(false);
    const rest0 = n.needs.rest;
    sim.advance(30);
    expect(n.needs.rest).toBeGreaterThan(rest0 + 5);
    // Morning.
    sim.state.meta.time = DAY * 4 + DAY * 0.3;
    n.needs.rest = 90;
    sim.advance(2);
    expect(n.task.kind).not.toBe('sleep');
    expect(n.memories.some((m) => m.id === 'slept_in_bed')).toBe(true);
  });

  it('eats the best food from a chest near home when hungry', () => {
    const v = village({ settler: true });
    const { sim, x } = v;
    const n = v.n!;
    const chest = v.put('chest', x + 4);
    const tx = new Transaction(sim.ctx);
    tx.addItem(chest.inventoryId!, 'raw_meat', 3).addItem(chest.inventoryId!, 'bread', 2);
    expect(tx.commit().ok).toBe(true);
    n.needs.hunger = 25;
    sim.advance(12);
    const inv = getInventory(sim.ctx, chest.inventoryId!);
    expect(countItem(inv, 'bread')).toBe(1);
    expect(countItem(inv, 'raw_meat')).toBe(3);
    expect(n.needs.hunger).toBeGreaterThan(50);
    expect(n.memories.some((m) => m.id === 'fine_meal')).toBe(true);
    expect(n.stats.meals).toBe(1);
  });

  it('farmers harvest ripe crops, replant them and deliver the harvest without losing items', () => {
    const v = village({ settler: true });
    const { sim, gy, x } = v;
    const n = v.n!;
    n.job = 'farmer';
    const wd = sim.world;
    const crop = wd.reg.tid('wheat_crop');
    const stages = wd.reg.tiles[crop]!.grow!.stages;
    const field: number[] = [];
    for (let i = 0; i < 4; i++) {
      const cx = x - 14 + i * 2;
      wd.tiles.setFg(cx, gy + 1, wd.reg.tid('farmland'), META_PLACED);
      wd.tiles.setFg(cx, gy, crop, META_PLACED | (stages - 1));
      // Planted long ago (growth derives the stage from the planting time).
      sim.state.world.plants[`${wd.wrap(cx)},${gy}`] = sim.ctx.now - DAY * 10;
      field.push(cx);
    }
    const chest = v.put('chest', x - 4);
    // The farmer starts between the house and the field.
    n.x = x - 2.5;
    n.y = gy + 1;
    const before = itemTotals(sim);
    sim.advance(60);
    expect(n.stats.harvested).toBe(4);
    for (const cx of field) {
      expect(wd.tiles.fg(cx, gy)).toBe(crop);
      expect(wd.tiles.meta(cx, gy) & 0x7f).toBe(0);
    }
    sim.advance(20);
    const totals = itemTotals(sim);
    const loose = (item: string) => Object.values(sim.state.drops).filter((d) => d.stack.item === item).reduce((a, d) => a + d.stack.count, 0);
    // 4 harvests: grain 3 each, seeds 2 each, minus 4 seeds replanted.
    expect((totals.grain ?? 0) - (before.grain ?? 0) + loose('grain')).toBe(12);
    expect((totals.grain_seeds ?? 0) - (before.grain_seeds ?? 0) + loose('grain_seeds')).toBe(4);
    expect(countItem(getInventory(sim.ctx, chest.inventoryId!), 'grain')).toBe(12);
  });

  it('haulers carry loose items into a chest', () => {
    const v = village({ settler: true });
    const { sim, gy, x } = v;
    const n = v.n!;
    n.job = 'hauler';
    n.x = x - 3.5;
    n.y = gy + 1;
    const chest = v.put('chest', x - 6);
    for (let i = 0; i < 3; i++) spawnDrop(sim.ctx, { item: 'log', count: 5 }, x - 12 - i * 3, gy, { vx: 0, vy: 0 })!.t -= 60;
    // The player stays well away so their magnet does not take the logs.
    v.p.location.x = x + 30;
    sim.advance(60);
    expect(countItem(getInventory(sim.ctx, chest.inventoryId!), 'log')).toBe(15);
    expect(n.stats.hauled).toBe(15);
  });

  it('guards kill monsters near home, and monsters hurt settlers', () => {
    const v = village({ settler: true });
    const { sim, gy, x } = v;
    const n = v.n!;
    n.job = 'guard';
    n.skills.combat = 6;
    n.x = x - 5.5;
    n.y = gy + 1;
    const sp = sim.ctx.content.maps.species.get('wolf')!;
    const wolf = spawnCreature(sim.ctx, sp, x - 12, gy + 1, regionIndex(sim.ctx, x - 12));
    v.p.location.x = x + 30;
    for (let i = 0; i < 60 && sim.state.creatures[wolf.id]; i++) sim.advance(0.5);
    expect(sim.state.creatures[wolf.id]).toBeUndefined();
    expect(n.stats.kills).toBe(1);
    expect(n.memories.some((m) => m.id === 'defended')).toBe(true);

    // A plain settler is hunted: the wolf bites them.
    const m = createNpc(sim.ctx, { role: 'settler', x: x - 20.5, y: gy + 1, job: 'idle' });
    m.traits = [];
    const wolf2 = spawnCreature(sim.ctx, sp, x - 24, gy + 1, regionIndex(sim.ctx, x - 24));
    n.x = x + 40;
    n.job = 'idle';
    for (let i = 0; i < 40 && m.hp === m.maxHp; i++) sim.advance(0.25);
    expect(m.hp).toBeLessThan(m.maxHp);
    expect(m.memories.some((mm) => mm.id === 'attacked')).toBe(true);
    expect(sim.state.creatures[wolf2.id]?.ai.target).toBe(m.id);
    expect(sim.ctx.transient.notices.some((no) => no.key === 'msg.settlerAttacked')).toBe(true);
    // Caught, they stop running and fight back.
    const wolfHp = sim.state.creatures[wolf2.id]!.hp;
    let fought = false;
    for (let i = 0; i < 16 && sim.state.creatures[wolf2.id] && m.hp > 0; i++) {
      sim.advance(0.25);
      if (m.task.kind === 'guard' && m.task.target === wolf2.id) fought = true;
    }
    expect(fought).toBe(true);
    expect(sim.state.creatures[wolf2.id]?.hp ?? 0).toBeLessThan(wolfHp);
  });

  it('a settler who stays miserable leaves, leaving their things behind', () => {
    const v = village({ settler: true });
    const { sim } = v;
    const n = v.n!;
    new Transaction(sim.ctx).addItem(n.inventoryId, 'log', 4).commit();
    n.memories.push({ id: 'friend_died', t: sim.ctx.now, until: sim.ctx.now + DAY, mood: -60 });
    expect(computeMood(sim.ctx, n)).toBeLessThan(20);
    sim.advance(2);
    expect(n.unhappySince).toBeDefined();
    n.unhappySince = sim.ctx.now - LEAVE_AFTER;
    sim.advance(1.5);
    expect(n.leaving).toBe(true);
    expect(n.home).toBeUndefined();
    expect(Object.values(sim.state.drops).some((d) => d.stack.item === 'log' && d.stack.count === 4)).toBe(true);
    expect(sim.state.history.some((h) => h.text === 'hist.settlerLeft')).toBe(true);
  });

  it('players talk to settlers and give them gifts', () => {
    const v = village({ settler: true });
    const { sim, p } = v;
    const n = v.n!;
    p.location.x = n.x + 2;
    p.location.y = n.y;
    n.needs.social = 20;
    const r = processCommand(sim.ctx, p.id, { type: 'npcTalk', npc: n.id });
    expect(r.ok).toBe(true);
    expect(String((r.data as { line: string }).line)).toMatch(/^talk\./);
    expect(n.needs.social).toBeCloseTo(45, 0);
    expect(n.opinion[p.id]).toBe(4);
    processCommand(sim.ctx, p.id, { type: 'npcTalk', npc: n.id });
    expect(n.opinion[p.id]).toBe(4); // once per quarter day
    // Food is eaten by a hungry settler; anything else is carried.
    n.needs.hunger = 40;
    give(sim, p, { bread: 1, iron_ingot: 1 });
    const inv = getInventory(sim.ctx, p.inventoryId);
    const breadSlot = inv.slots.findIndex((s) => s?.item === 'bread');
    expect(processCommand(sim.ctx, p.id, { type: 'npcGift', npc: n.id, slot: breadSlot }).ok).toBe(true);
    expect(n.needs.hunger).toBeGreaterThan(70);
    const ingotSlot = inv.slots.findIndex((s) => s?.item === 'iron_ingot');
    expect(processCommand(sim.ctx, p.id, { type: 'npcGift', npc: n.id, slot: ingotSlot }).ok).toBe(true);
    expect(countItem(getInventory(sim.ctx, n.inventoryId), 'iron_ingot')).toBe(1);
    expect(n.opinion[p.id]).toBeGreaterThan(10);
    expect(n.memories.some((m) => m.id === 'gift')).toBe(true);
    // Jobs, and range.
    expect(processCommand(sim.ctx, p.id, { type: 'npcJob', npc: n.id, job: 'guard' }).ok).toBe(true);
    expect(n.job).toBe('guard');
    expect(processCommand(sim.ctx, p.id, { type: 'npcJob', npc: n.id, job: 'king' }).error).toBe('bad_job');
    p.location.x = n.x + 20;
    expect(processCommand(sim.ctx, p.id, { type: 'npcTalk', npc: n.id }).error).toBe('too_far');
  });

  it('interacting with a settler opens their panel, and they stop to face the player', () => {
    const v = village({ settler: true });
    const { sim, p } = v;
    const n = v.n!;
    sim.advance(0.5);
    // Strolling away from the player...
    n.task = { kind: 'wander', x: n.x - 6, y: n.y, since: sim.ctx.now, until: sim.ctx.now + 30 };
    p.location.x = n.x + 2;
    p.location.y = n.y;
    const r = processCommand(sim.ctx, p.id, { type: 'interact', x: n.x, y: n.y - 1.5 });
    expect(r.data).toEqual({ open: 'settler', npcId: n.id });
    // ...they stop where they are and turn round.
    expect(n.task).toMatchObject({ kind: 'wander', x: n.x });
    expect(n.facing).toBe(1);
    const x0 = n.x;
    sim.advance(3);
    expect(Math.abs(n.x - x0)).toBeLessThan(0.5);
  });
});

describe('routes', () => {
  /** Flat ground with a 1-high step at sx and a 3-high ledge at sx + 6 (natural rock). */
  function steps(sim: Simulation, sx: number, gy: number): void {
    const stone = sim.world.reg.tid('stone');
    for (let x = sx; x < sx + 30; x++) sim.world.tiles.setFg(x, gy, stone, 0);
    for (let x = sx + 6; x < sx + 30; x++) for (let y = gy - 3; y < gy; y++) sim.world.tiles.setFg(x, y, stone, 0);
  }

  it('plans walks, steps, jumps up a ledge and falls back down', () => {
    const { sim, x, gy } = village();
    // Right of the house (the ground left of it reaches the edge of the loaded chunks).
    const sx = x + 18;
    steps(sim, sx, gy);
    // Feet on the ground (row gy + 1) left of the step, up to the ledge top (feet on row gy - 3).
    const up = findRoute(sim.ctx, sx - 3.5, gy + 1, sx + 10.5, gy - 3, 0)!;
    expect(up).not.toBeNull();
    expect(up.some((w) => w.move === 'jump')).toBe(true);
    expect(up.at(-1)).toMatchObject({ x: sx + 10.5, y: gy - 3 });
    const down = findRoute(sim.ctx, sx + 10.5, gy - 3, sx - 3.5, gy + 1, 0)!;
    expect(down.some((w) => w.move === 'fall')).toBe(true);
    // A settler follows it: from the ground up onto the ledge.
    const n = createNpc(sim.ctx, { role: 'settler', x: sx - 3.5, y: gy + 1, job: 'idle' });
    n.task = { kind: 'wander', x: sx + 10.5, y: gy - 3, since: sim.ctx.now, until: sim.ctx.now + 60 };
    const trail: string[] = [];
    for (let i = 0; i < 40 && !(Math.abs(n.x - (sx + 10.5)) < 0.6 && Math.abs(n.y - (gy - 3)) < 0.3); i++) {
      sim.advance(0.25);
      trail.push(`${(n.x - sx).toFixed(1)},${(n.y - gy).toFixed(1)}`);
    }
    expect(n.x, trail.join(' ')).toBeCloseTo(sx + 10.5, 0);
    expect(n.y).toBeCloseTo(gy - 3, 1);
  });

  it('goes through closed doors and finds no way into a sealed room', () => {
    const { sim, x, gy, door } = village();
    expect(door.state.open).toBe(false);
    // From outside the door to the bed: through the door column.
    const r = findRoute(sim.ctx, x + 15.5, gy + 1, x + 3.5, gy + 1, 0)!;
    expect(r).not.toBeNull();
    expect(r.some((w) => Math.floor(w.x) === door.x)).toBe(true);
    // From behind the back wall there is no way over a seven-high wall.
    expect(findRoute(sim.ctx, x - 4.5, gy + 1, x + 3.5, gy + 1, 0)).toBeNull();
  });

  it('a settler who cannot reach their bed sleeps outside and the player is told why', () => {
    const v = village({ settler: true });
    const { sim, x, gy } = v;
    const n = v.n!;
    n.x = x - 4.5;
    n.y = gy + 1;
    n.needs.rest = 30;
    sim.state.meta.time = DAY * 3 + DAY * 0.86;
    for (let i = 0; i < 20 && n.task.kind !== 'sleep'; i++) sim.advance(0.5);
    expect(n.task.kind).toBe('sleep');
    expect(n.task.target).toBeUndefined();
    expect(n.x).toBeLessThan(x);
    expect(sim.ctx.transient.notices.some((no) => no.key === 'msg.settlerNoPath')).toBe(true);
  });
});

describe('merchant', () => {
  it('visits a settled village, trades through a real market and leaves with the ledger balanced', () => {
    const v = village({ settler: true });
    const { sim, p } = v;
    const money0 = unaccounted(sim);
    p.wallet = 200;
    const money1 = unaccounted(sim);
    sim.state.meta.time = DAY * 5 + DAY * 0.32;
    sim.advance(11);
    const m = currentMerchant(sim.ctx)!;
    expect(m).toBeDefined();
    expect(m.culture).toBe('wanderer');
    const mid = npcMarketId(m.id);
    expect(sim.state.markets[mid]?.npcId).toBe(m.id);
    expect(unaccounted(sim)).toBe(money1);
    // Too far to trade until the player walks over.
    p.location.x = m.x + 30;
    expect(processCommand(sim.ctx, p.id, { type: 'buy', market: mid, item: 'bread', count: 1 }).error).toBe('too_far');
    p.location.x = m.x + 2;
    p.location.y = m.y;
    expect(processCommand(sim.ctx, p.id, { type: 'buy', market: mid, item: 'bread', count: 2 }).ok).toBe(true);
    expect(countItem(getInventory(sim.ctx, p.inventoryId), 'bread')).toBeGreaterThanOrEqual(2);
    const r = processCommand(sim.ctx, p.id, { type: 'interact', x: m.x, y: m.y - 1.5 });
    expect(r.data).toEqual({ open: 'market', marketId: mid });
    expect(unaccounted(sim)).toBe(money1);
    // Evening: they pack up and walk off; the market is gone and its till burned.
    sim.state.meta.time = DAY * 5 + DAY * 0.8;
    sim.advance(11);
    expect(sim.state.markets[mid]).toBeUndefined();
    expect(m.leaving).toBe(true);
    expect(unaccounted(sim)).toBe(money1);
    expect(settlement(sim.ctx).merchant.visits).toBe(1);
    expect(settlement(sim.ctx).merchant.nextVisit).toBe(DAY * 8);
    expect(money0).toBeDefined();
  });
});

describe('settlement persistence', () => {
  it('a village survives a save/load round trip and keeps living', async () => {
    const v = village({ settler: true });
    const { sim } = v;
    const n = v.n!;
    sim.advance(5);
    const { makeBundle, loadGame, validateChunks } = await import('../../src/sim/persistence');
    const exported = sim.world.tiles.exportChunks();
    const bundle = JSON.parse(JSON.stringify(makeBundle(sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
    const r = loadGame(bundle.envelope, sim.ctx.content);
    expect(r.ok).toBe(true);
    const chunks = validateChunks(bundle.chunks)!;
    const sim2 = new Simulation(r.state!, sim.ctx.content, { chunks });
    const n2 = settlement(sim2.ctx).npcs[n.id]!;
    expect(n2).toEqual(JSON.parse(JSON.stringify(n)));
    expect(settlement(sim2.ctx).houses[v.bed.id]?.owner).toBe(n.id);
    sim2.advance(10);
    expect(settlement(sim2.ctx).npcs[n.id]).toBeDefined();
  });

  it('runs the same way twice', () => {
    const run = () => {
      const v = village({ settler: true });
      v.n!.job = 'hauler';
      for (let i = 0; i < 3; i++) spawnDrop(v.sim.ctx, { item: 'stone_block', count: 2 }, v.x - 10 - i * 2, v.gy, { vx: 0, vy: 0 })!.t -= 60;
      v.sim.advance(40);
      return JSON.stringify(v.sim.state.ext.settlement);
    };
    expect(run()).toBe(run());
  });
});
