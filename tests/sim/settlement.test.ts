/**
 * Settlement: houses are judged room by room (and every failure has its own reason), a settler
 * arrives for a valid empty house, walks home, sleeps in their bed at night and eats from a chest;
 * farmers harvest, replant and deliver without losing an item; haulers bring loose items in;
 * guards kill monsters and monsters hurt settlers (who fight back when caught); routes over
 * steps, ledges and through doors, and a settler who cannot get home sleeps outside and says so;
 * a miserable settler leaves; players talk to and give gifts to settlers; a merchant visits,
 * trades through a real market and leaves with the ledger balanced; settlers make friends and
 * rivals; the event director's raids, travellers, festivals and fevers play out; the village
 * survives a save/load round trip and runs deterministically.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give, itemTotals } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { DAY } from '../../src/sim/state';
import { Transaction, countItem, getInventory, makeStack } from '../../src/sim/actor/inventory';
import { checkFood, FOOD_PER_DAY, heldTool, isStorehouse, repairNeed, repairStationTag, villageStock, wearTool } from '../../src/sim/settlement/stores';
import { repairCost } from '../../src/sim/actor/equipment';
import { toolFactor } from '../../src/sim/settlement/ai';
import { planList } from '../../src/sim/settlement/construction';
import { placeObject, removeObject } from '../../src/sim/world/objects';
import { spawnDrop } from '../../src/sim/world/drops';
import { META_PLACED } from '../../src/sim/world/constants';
import { spawnCreature, regionIndex } from '../../src/sim/ecology/creatures';
import { ledger, moneySupply, quoteBuy, quoteSell, sellToMarket, wantMult } from '../../src/sim/economy/market';
import { processCommand } from '../../src/sim/commands';
import { checkHouse, refreshHouse } from '../../src/sim/settlement/housing';
import { createNpc, computeMood, killNpc, LEAVE_AFTER, moodParts } from '../../src/sim/settlement/npcs';
import { ARRIVAL_DELAY, moveIn } from '../../src/sim/settlement/village';
import { currentMerchant, merchantKind, merchantKinds, npcMarketId, openMarket } from '../../src/sim/settlement/merchant';
import { findRoute } from '../../src/sim/settlement/path';
import { argueChance, finishChat, FRIEND_TEACH, startBrawl, teach, TEACH_GAP, TEACH_RATE } from '../../src/sim/settlement/social';
import { director, eventAllowed, FESTIVAL_LENGTH, RALLY_DOOR_OUT, RALLY_GATE_IN, RALLY_HOUSE_OUT, raidAlarm, raidSize, startFestival, startRaid, startSickness, startVisitor, visitorWouldStay } from '../../src/sim/settlement/director';
import { villageCentre } from '../../src/sim/settlement/merchant';
import { isSick, remember, workSpeed } from '../../src/sim/settlement/npcs';
import { damageCreature } from '../../src/sim/combat/combat';
import { AMMO_KEEP, AMMO_LOW, isArcher, towerUnder } from '../../src/sim/settlement/archery';
import { damageDoor, doorHp, doorMaxHp, MEND_AFTER } from '../../src/sim/world/doors';
import { chooseGoal, FIRST_GOAL_AFTER, goalProgress, measure, NEXT_GOAL_AFTER, updateGoals } from '../../src/sim/settlement/goals';
import { FRIEND_AT, RIVAL_AT, settlement, workOrder, workPriority, type NpcState, type SettlementState } from '../../src/sim/settlement/state';
import { BEARDS, HAIR_STYLES } from '../../src/sim/settlement/looks';
import { YEAR } from '../../src/sim/settlement/body';
import { checksum } from '../../src/core/serialize';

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
    expect(n.stats.gifts).toBe(2);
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

describe('doors under attack', () => {
  it('a monster hunting someone behind a closed door batters it down', () => {
    const v = village({ settler: true });
    const { sim, gy, x } = v;
    const n = v.n!;
    n.job = 'idle';
    n.traits = [];
    n.x = x + 8.5;
    n.y = gy + 1;
    expect(v.door.state.open).toBe(false);
    v.p.location.x = x + 44;
    const sp = sim.ctx.content.maps.species.get('wolf')!;
    const wolf = spawnCreature(sim.ctx, sp, x + 16, gy + 1, regionIndex(sim.ctx, x + 16));
    let hit = false;
    for (let i = 0; i < 80 && sim.state.objects[v.door.id]; i++) {
      sim.advance(0.5);
      hit ||= typeof v.door.state.doorHp === 'number';
      // Keep the hunt going (the settler stays inside; the wolf stays keen).
      n.x = x + 8.5;
      if (sim.state.creatures[wolf.id]) sim.state.creatures[wolf.id]!.ai.alert = 10;
    }
    expect(hit).toBe(true);
    expect(sim.state.objects[v.door.id]).toBeUndefined();
    expect(sim.ctx.transient.notices.some((x) => x.key === 'msg.doorBroken')).toBe(true);
    // No door, no house.
    sim.advance(0.5);
    expect(settlement(sim.ctx).houses[v.bed.id]?.ok).toBe(false);
  });

  it('iron doors hold far longer, and damaged doors mend when left alone', () => {
    const v = village();
    const { sim } = v;
    const iron = v.put('iron_door', v.x - 6);
    expect(doorMaxHp(sim.ctx, v.door)).toBe(60);
    expect(doorMaxHp(sim.ctx, iron)).toBe(240);
    expect(damageDoor(sim.ctx, iron, 100)).toBe(false);
    expect(doorHp(sim.ctx, iron)).toBe(140);
    expect(damageDoor(sim.ctx, v.door, 100)).toBe(true);
    expect(sim.state.objects[v.door.id]).toBeUndefined();
    // Nothing drops from a broken door.
    expect(Object.values(sim.state.drops).some((d) => d.stack.item === 'wood_door')).toBe(false);
    sim.advance(MEND_AFTER - 15);
    expect(doorHp(sim.ctx, iron)).toBe(140);
    sim.advance(60);
    expect(doorHp(sim.ctx, iron)).toBeGreaterThan(140);
    sim.advance(400);
    expect(doorHp(sim.ctx, iron)).toBe(240);
    expect(iron.state.doorHp).toBeUndefined();
  });
  it('a guard holds a shut gate: the wolf batters it but cannot bite through, and is struck through the bars', () => {
    const v = village({ settler: true });
    const { sim, gy, x } = v;
    const n = v.n!;
    n.job = 'guard';
    n.traits = [];
    n.needs = { hunger: 90, rest: 90, social: 80 };
    const gate = v.put('gate', x + 22);
    n.x = x + 19.5;
    n.y = gy + 1;
    v.p.location.x = x - 24;
    const hp0 = n.hp;
    const sp = sim.ctx.content.maps.species.get('wolf')!;
    const wolf = spawnCreature(sim.ctx, sp, x + 27, gy + 1, regionIndex(sim.ctx, x + 27));
    let battered = false, struck = false;
    for (let i = 0; i < 60 && sim.state.creatures[wolf.id]; i++) {
      sim.advance(0.5);
      battered ||= typeof gate.state.doorHp === 'number';
      const c = sim.state.creatures[wolf.id];
      if (!c) break;
      struck ||= c.hp < c.maxHp;
      c.ai.alert = 10;
      // It never gets in, and nobody opens the gate onto it.
      expect(c.x).toBeGreaterThan(gate.x + 0.5);
      if (c.x - gate.x < 5) expect(gate.state.open).toBe(false);
    }
    expect(battered).toBe(true);
    expect(struck || !sim.state.creatures[wolf.id]).toBe(true);
    expect(n.hp).toBe(hp0);
    expect(sim.state.objects[gate.id]).toBeDefined();
  });

  it('a palisade keeps a hunting wolf out: battered, never vaulted, until it breaks', () => {
    const v = village({ settler: true });
    const { sim, gy, x } = v;
    const n = v.n!;
    n.job = 'idle';
    n.traits = [];
    const pal = v.put('palisade', x + 22);
    expect(doorMaxHp(sim.ctx, pal)).toBe(150);
    v.p.location.x = x - 24;
    const sp = sim.ctx.content.maps.species.get('wolf')!;
    const wolf = spawnCreature(sim.ctx, sp, x + 27, gy + 1, regionIndex(sim.ctx, x + 27));
    let battered = false;
    for (let i = 0; i < 80 && sim.state.objects[pal.id]; i++) {
      sim.advance(0.5);
      // The settler stays put behind it (no one strikes back: this is the palisade alone).
      n.x = x + 15.5;
      n.y = gy + 1;
      battered ||= typeof pal.state.doorHp === 'number';
      const c = sim.state.creatures[wolf.id]!;
      c.ai.alert = 10;
      if (sim.state.objects[pal.id]) expect(c.x).toBeGreaterThan(pal.x + 0.5);
    }
    expect(battered).toBe(true);
    // Broken down (it is no wall of stone): the way in is open.
    expect(sim.state.objects[pal.id]).toBeUndefined();
    expect(sim.ctx.transient.notices.some((x) => x.key === 'msg.doorBroken' && x.params?.object === 'palisade')).toBe(true);
  });
});

describe('work priorities', () => {
  /** A ripe crop west of the house and a loose stack east of it, a chest by the door. */
  const chores = () => {
    const v = village({ settler: true });
    const { sim, gy, x } = v;
    const wd = sim.world;
    const crop = wd.reg.tid('wheat_crop');
    const cx = x - 8;
    wd.tiles.setFg(cx, gy + 1, wd.reg.tid('farmland'), META_PLACED);
    wd.tiles.setFg(cx, gy, crop, META_PLACED | (wd.reg.tiles[crop]!.grow!.stages - 1));
    sim.state.world.plants[`${wd.wrap(cx)},${gy}`] = sim.ctx.now - DAY * 10;
    // The player stands well away so they do not pick the stack up themselves.
    v.p.location.x = x + 44;
    const drop = spawnDrop(sim.ctx, { item: 'log', count: 3 }, x + 22, gy, { vx: 0, vy: 0 })!;
    drop.t -= 60;
    v.put('chest', x - 4);
    const n = v.n!;
    n.x = x + 5.5;
    n.y = gy + 1;
    n.task = { kind: 'wander', x: n.x, y: n.y, since: sim.ctx.now };
    return { ...v, n, drop };
  };
  const firstChore = (v: ReturnType<typeof chores>) => {
    for (let i = 0; i < 20; i++) {
      v.sim.advance(0.5);
      const k = v.n.task.kind;
      if (k === 'harvest' || k === 'pick' || k === 'guard') return k;
    }
    return v.n.task.kind;
  };

  it('without custom priorities the job is the only work', () => {
    const v = chores();
    v.n.job = 'hauler';
    expect(workOrder(v.n)).toEqual(['haul']);
    expect(workPriority(v.n, 'farm')).toBe(0);
    expect(firstChore(v)).toBe('pick');
  });

  it('the most urgent work with something to do comes first', () => {
    const v = chores();
    const run = (work: Record<string, number>) => {
      for (const [w, level] of Object.entries(work)) expect(processCommand(v.sim.ctx, v.p.id, { type: 'npcWork', npc: v.n.id, work: w, level }).ok).toBe(true);
    };
    run({ farm: 2, haul: 1, guard: 0 });
    expect(workOrder(v.n)).toEqual(['haul', 'farm']);
    expect(v.n.job).toBe('hauler');
    expect(firstChore(v)).toBe('pick');
    // Nothing left to haul: on to the next priority.
    v.sim.advance(30);
    expect(v.n.stats.hauled + countItem(getInventory(v.sim.ctx, v.n.inventoryId), 'log')).toBe(3);
    expect(v.n.stats.harvested).toBe(1);
    // Farming first now.
    run({ farm: 1, haul: 2 });
    expect(v.n.job).toBe('farmer');
  });

  it('guarding first leaves no time for lower work; picking a job resets the priorities', () => {
    const v = chores();
    for (const [w, level] of [['guard', 1], ['farm', 2], ['haul', 3]] as const) processCommand(v.sim.ctx, v.p.id, { type: 'npcWork', npc: v.n.id, work: w, level });
    expect(v.n.job).toBe('guard');
    expect(firstChore(v)).toBe('guard');
    v.sim.advance(20);
    expect(v.n.stats.harvested).toBe(0);
    expect(processCommand(v.sim.ctx, v.p.id, { type: 'npcWork', npc: v.n.id, work: 'cook', level: 1 }).error).toBe('bad_work');
    expect(processCommand(v.sim.ctx, v.p.id, { type: 'npcWork', npc: v.n.id, work: 'farm', level: 7 }).error).toBe('bad_priority');
    // Everything off: idle.
    for (const w of ['guard', 'farm', 'haul']) processCommand(v.sim.ctx, v.p.id, { type: 'npcWork', npc: v.n.id, work: w, level: 0 });
    expect(v.n.job).toBe('idle');
    expect(processCommand(v.sim.ctx, v.p.id, { type: 'npcJob', npc: v.n.id, job: 'farmer' }).ok).toBe(true);
    expect(v.n.work).toBeUndefined();
    expect(workOrder(v.n)).toEqual(['farm']);
  });
});

describe('relationships', () => {
  const pair = (v: Village, traits: string[]) => {
    const a = createNpc(v.sim.ctx, { role: 'settler', x: v.x + 4.5, y: v.gy + 1, job: 'idle' });
    const b = createNpc(v.sim.ctx, { role: 'settler', x: v.x + 6.5, y: v.gy + 1, job: 'idle' });
    a.traits = [...traits];
    b.traits = [...traits];
    return [a, b] as const;
  };

  it("chats make friends (kind people quarrel least), and friends lift each other's mood", () => {
    const v = village();
    const [a, b] = pair(v, ['kind']);
    const [c, d] = pair(v, ['abrasive']);
    expect(argueChance(v.sim.ctx, a, b)).toBeLessThan(argueChance(v.sim.ctx, c, d));
    a.mood = b.mood = 70;
    for (let i = 0; i < 30 && (a.opinion[b.id] ?? 0) < FRIEND_AT; i++) finishChat(v.sim.ctx, a, b);
    expect(a.opinion[b.id]).toBeGreaterThanOrEqual(FRIEND_AT);
    expect(b.opinion[a.id]).toBeGreaterThanOrEqual(FRIEND_AT);
    expect(v.sim.ctx.transient.notices.some((n) => n.key === 'msg.becameFriends')).toBe(true);
    expect(v.sim.state.history.some((h) => h.text === 'hist.friends')).toBe(true);
    expect(moodParts(v.sim.ctx, a).some((p) => p.key === 'mood.friends' && p.value > 0)).toBe(true);
    // Friends argue less than strangers; rivals more.
    const before = argueChance(v.sim.ctx, c, d);
    c.opinion[d.id] = d.opinion[c.id] = RIVAL_AT - 5;
    expect(argueChance(v.sim.ctx, c, d)).toBeGreaterThan(before);
    expect(moodParts(v.sim.ctx, c).some((p) => p.key === 'mood.rivals' && p.value < 0)).toBe(true);
  });

  it('a good chat passes on know-how: the one far ahead teaches, more to a friend, never past a level short', () => {
    const v = village();
    const [a, b] = pair(v, ['kind']);
    a.skills = { farming: 6, hauling: 1, building: 3, combat: 1 };
    b.skills = { farming: 1, hauling: 2, building: 2, combat: 1 };
    // Too close in every trade but farming; farming is the widest gap, so that is what is taught.
    const l = teach(v.sim.ctx, a, b)!;
    expect(l).toMatchObject({ teacher: a, learner: b, skill: 'farming' });
    expect(l.gain).toBeCloseTo(TEACH_RATE * 5, 3);
    expect(b.skills.farming).toBeCloseTo(1 + TEACH_RATE * 5, 3);
    expect(a.skills.farming).toBe(6);
    expect(b.memories.some((m) => m.id === 'learned_from' && m.about === a.id)).toBe(true);
    expect(a.memories.some((m) => m.id === 'taught' && m.about === b.id)).toBe(true);
    expect(moodParts(v.sim.ctx, b).find((p) => p.key === 'thought.learned_from')?.params).toMatchObject({ nameKo: a.name.ko });
    expect(a.stats.taught).toBe(1);
    expect(b.stats.learned).toBe(1);
    // A friend's lesson goes further.
    b.opinion[a.id] = FRIEND_AT;
    const f = teach(v.sim.ctx, a, b)!;
    expect(f.gain).toBeCloseTo(TEACH_RATE * (6 - (1 + TEACH_RATE * 5)) * FRIEND_TEACH, 3);
    // Lesson after lesson closes the gap below TEACH_GAP, then stops (still more than a level
    // short of the teacher); crossing a level is announced.
    for (let i = 0; i < 200 && teach(v.sim.ctx, a, b); i++);
    const gap = 6 - b.skills.farming;
    expect(gap).toBeLessThan(TEACH_GAP);
    expect(gap).toBeGreaterThan(1);
    expect(v.sim.ctx.transient.notices.some((n) => n.key === 'msg.settlerLearned' && n.params?.skill === 'farming')).toBe(true);
    // Equals teach nothing; a good chat between a master and a novice teaches; an argument does not.
    const [c, d] = pair(v, []);
    c.skills = d.skills = { farming: 2, hauling: 2, building: 2, combat: 2 };
    expect(teach(v.sim.ctx, c, d)).toBeNull();
    c.skills = { ...c.skills, combat: 7 };
    let taught = 0, argued = 0;
    for (let i = 0; i < 30; i++) {
      const before = d.skills.combat;
      const r = finishChat(v.sim.ctx, c, d);
      if (r === 'argument') {
        argued++;
        expect(d.skills.combat).toBe(before);
      } else if (d.skills.combat > before) taught++;
    }
    expect(taught).toBeGreaterThan(0);
    expect(argued + taught).toBeGreaterThan(0);
  });

  it('settlers chat with friends first and never seek out a rival', () => {
    const v = village();
    const [a, b] = pair(v, []);
    const c = createNpc(v.sim.ctx, { role: 'settler', x: v.x + 5.5, y: v.gy + 1, job: 'idle' });
    a.opinion[c.id] = RIVAL_AT - 10;
    a.opinion[b.id] = 30;
    for (const n of [a, b, c]) n.task = { kind: 'wander', x: n.x, y: n.y, since: v.sim.ctx.now, until: v.sim.ctx.now + 60 };
    a.needs.social = 10;
    for (let i = 0; i < 6 && a.task.kind !== 'chat'; i++) v.sim.advance(0.5);
    expect(a.task).toMatchObject({ kind: 'chat', target: b.id });
  });

  it('rivals in a foul mood come to blows; the fight is not lethal, and a player can break it up', () => {
    const v = village();
    const [a, b] = pair(v, ['abrasive']);
    a.opinion[b.id] = b.opinion[a.id] = -80;
    for (const n of [a, b]) {
      n.needs.hunger = 5; n.needs.rest = 30; n.needs.social = 10;
      n.task = { kind: 'wander', x: n.x, y: n.y, since: v.sim.ctx.now, until: v.sim.ctx.now + 600 };
    }
    let fought = false;
    for (let i = 0; i < 160 && !fought; i++) {
      v.sim.advance(0.5);
      fought = a.task.kind === 'brawl' || b.task.kind === 'brawl';
    }
    expect(fought).toBe(true);
    expect(v.sim.ctx.transient.notices.some((n) => n.key === 'msg.brawl')).toBe(true);
    v.sim.advance(12);
    expect(a.task.kind).not.toBe('brawl');
    expect(Math.min(a.hp, b.hp)).toBeGreaterThan(0);
    expect(a.hp).toBeGreaterThanOrEqual(a.maxHp * 0.35 - 1e-6);
    expect(b.hp).toBeGreaterThanOrEqual(b.maxHp * 0.35 - 1e-6);
    expect(a.memories.some((m) => m.id === 'brawled' && m.about === b.id)).toBe(true);
    expect(v.sim.state.history.some((h) => h.text === 'hist.brawl')).toBe(true);
    // Another fight, stopped by a word from the player.
    a.hp = a.maxHp; b.hp = b.maxHp;
    startBrawl(v.sim.ctx, a, b);
    v.p.location.x = a.x + 2;
    v.p.location.y = a.y;
    const r = processCommand(v.sim.ctx, v.p.id, { type: 'interact', x: a.x, y: a.y - 1.5 });
    expect(r.ok).toBe(true);
    expect(a.task.kind).not.toBe('brawl');
    expect(b.task.kind).not.toBe('brawl');
    expect(v.sim.ctx.transient.notices.some((n) => n.key === 'msg.brawlStopped')).toBe(true);
  });

  it('a death grieves friends most, neighbours a little, rivals not at all', () => {
    const v = village();
    const [dead, friend] = pair(v, []);
    const rival = createNpc(v.sim.ctx, { role: 'settler', x: v.x + 8.5, y: v.gy + 1, job: 'idle' });
    const neighbour = createNpc(v.sim.ctx, { role: 'settler', x: v.x + 9.5, y: v.gy + 1, job: 'idle' });
    friend.opinion[dead.id] = 70;
    rival.opinion[dead.id] = -60;
    killNpc(v.sim.ctx, dead);
    expect(friend.memories.find((m) => m.id === 'friend_died')?.mood).toBeLessThan(-14);
    expect(neighbour.memories.some((m) => m.id === 'settler_died')).toBe(true);
    expect(rival.memories.some((m) => m.id === 'friend_died' || m.id === 'settler_died')).toBe(false);
  });
});

describe('events', () => {
  /** A village of `count` settlers (the first in the house), all cheerful and idle, of average build and in their prime. */
  const town = (count: number) => {
    const v = village({ settler: true });
    const list = [v.n!];
    for (let i = 1; i < count; i++) list.push(createNpc(v.sim.ctx, { role: 'settler', x: v.x + 3.5 + i, y: v.gy + 1, job: 'idle' }));
    for (const n of list) {
      n.traits = [];
      n.needs = { hunger: 90, rest: 90, social: 80 };
      n.appearance.body = 0;
      n.born = v.sim.ctx.now - 35 * YEAR;
      n.years = 35;
    }
    return { ...v, list };
  };
  const noticed = (v: Village, key: string) => v.sim.ctx.transient.notices.some((n) => n.key === key);

  it('each kind of event has its own conditions and cool-down', () => {
    const v = town(3);
    const { ctx } = v.sim;
    const d = director(ctx);
    expect(eventAllowed(ctx, d, 'raid', v.list)).toBe(false); // enemies off
    v.sim.state.meta.settings.enemies.enabled = true;
    expect(eventAllowed(ctx, d, 'raid', v.list)).toBe(true);
    expect(eventAllowed(ctx, d, 'raid', v.list.slice(0, 1))).toBe(false);
    d.last.raid = ctx.now - DAY;
    expect(eventAllowed(ctx, d, 'raid', v.list)).toBe(false);
    for (const n of v.list) n.mood = 50;
    expect(eventAllowed(ctx, d, 'festival', v.list)).toBe(false);
    for (const n of v.list) n.mood = 70;
    expect(eventAllowed(ctx, d, 'festival', v.list)).toBe(true);
    expect(eventAllowed(ctx, d, 'visitor', v.list)).toBe(true);
    expect(raidSize(ctx, 8)).toBeGreaterThan(raidSize(ctx, 2));
    // The director picks one when due, while a player watches.
    d.last = { raid: ctx.now };
    d.next = ctx.now;
    v.sim.advance(11);
    expect(d.pending).toBeDefined();
    expect(['visitor', 'festival', 'sickness']).toContain(d.pending!.kind);
    expect(d.next).toBeGreaterThan(ctx.now + 0.8 * DAY);
  });

  it('when a raid is announced guards gather on its side and everyone else goes indoors', () => {
    const v = town(2);
    const { sim, x, gy } = v;
    sim.state.meta.settings.enemies.enabled = true;
    const [home, guard] = v.list;
    home.job = 'farmer';
    guard.job = 'guard';
    // The farmer is out in the fields when the howls are heard.
    home.x = x + 24.5;
    home.y = gy + 1;
    home.task = { kind: 'wander', x: home.x, y: home.y, since: sim.ctx.now, until: sim.ctx.now + 60 };
    const d = director(sim.ctx);
    d.next = sim.ctx.now + DAY;
    d.pending = { kind: 'raid', at: sim.ctx.now + 80 };
    expect(raidAlarm(sim.ctx)).toBeNull();
    sim.advance(11);
    const first = raidAlarm(sim.ctx)!;
    expect(first).not.toBeNull();
    // East is where the house door is: guards hold the spot just outside it. West has no door: they go round the house.
    if (first.side > 0) expect(first).toMatchObject({ at: 'door', door: v.door.id, x: v.door.x + 0.5 + RALLY_DOOR_OUT });
    else expect(first).toMatchObject({ at: 'house', x: v.bed.x + 1.5 - RALLY_HOUSE_OUT });
    const warn = sim.ctx.transient.notices.find((n) => n.key === 'msg.raidWarning');
    expect(warn?.params?.side).toBe(first.side > 0 ? 'east' : 'west');
    // The test house's only door faces east: have them come from there, so the guard can get out to meet them.
    d.pending!.side = 1;
    const alarm = raidAlarm(sim.ctx)!;
    expect(alarm.at).toBe('door');
    // The raiders are still on their way: keep stray monsters (natural spawns) from muddling the test.
    for (let i = 0; i < 30; i++) {
      sim.advance(1);
      for (const [id, c] of Object.entries(sim.state.creatures)) if (sim.ctx.content.maps.species.get(c.species)?.hostile) delete sim.state.creatures[id];
    }
    expect(home.task.kind).toBe('shelter');
    expect(Math.abs(home.x - (v.bed.x + 1.5))).toBeLessThan(1.2);
    expect(v.door.state.open).toBe(false);
    expect(guard.task.kind).toBe('guard');
    expect(Math.abs(guard.x - alarm.x)).toBeLessThan(7);
    // Called off: back to normal life.
    delete d.pending;
    sim.advance(3);
    expect(home.task.kind).not.toBe('shelter');
  });

  it('guards hold the outermost door on the raid side; a house with no door that way is gone round', () => {
    const v = town(2);
    const { sim, x, gy } = v;
    const d = director(sim.ctx);
    d.next = sim.ctx.now + DAY;
    d.pending = { kind: 'raid', at: sim.ctx.now + 80, side: 1, warned: true };
    const inner = raidAlarm(sim.ctx)!;
    expect(inner).toMatchObject({ at: 'door', door: v.door.id });
    // A second house further east: its door is now the village's east entrance.
    const far = buildHouse(sim, v.p.id, x + 16, gy);
    // It has a door on each side, so the way east runs through it.
    for (let y = gy - 2; y <= gy; y++) sim.world.tiles.setFg(x + 16, y, 0, 0);
    const west = far.put('wood_door', x + 16);
    refreshHouse(sim.ctx, far.bed.id);
    expect(settlement(sim.ctx).houses[far.bed.id]?.doors).toEqual([far.door.id, west.id].sort());
    sim.advance(2.5); // past the cached answer
    const outer = raidAlarm(sim.ctx)!;
    expect(outer).toMatchObject({ at: 'door', door: far.door.id, x: far.door.x + 0.5 + RALLY_DOOR_OUT, y: far.door.y + 1 });
    // From the west neither door leads out: they hold the ground beyond the westmost house.
    d.pending.side = -1;
    sim.advance(2.5);
    expect(raidAlarm(sim.ctx)).toMatchObject({ at: 'house', x: v.bed.x + 1.5 - RALLY_HOUSE_OUT, side: -1 });
    // The guard goes and stands there.
    const guard = v.list[1]!;
    guard.job = 'guard';
    d.pending.side = 1;
    sim.advance(2.5);
    for (let i = 0; i < 60 && Math.abs(guard.x - outer.x) > 5; i++) sim.advance(0.5);
    expect(guard.task.kind).toBe('guard');
    expect(Math.abs(guard.x - outer.x)).toBeLessThan(5);
  });

  it('guards hold a guard post on the raid side first, else the outermost gate from inside', () => {
    const v = town(2);
    const { sim, x } = v;
    const d = director(sim.ctx);
    d.next = sim.ctx.now + DAY;
    d.pending = { kind: 'raid', at: sim.ctx.now + 80, side: 1, warned: true };
    expect(raidAlarm(sim.ctx)).toMatchObject({ at: 'door', door: v.door.id });
    // A palisade with a gate in it east of the house: the gate is the village's way in now.
    const gate = v.put('gate', x + 30);
    for (const px of [x + 29, x + 31]) v.put('palisade', px);
    sim.advance(2.5);
    const atGate = raidAlarm(sim.ctx)!;
    expect(atGate).toMatchObject({ at: 'gate', object: gate.id, x: gate.x + 0.5 - RALLY_GATE_IN, y: gate.y + 1 });
    // From the west there is no gate: round the house as before.
    d.pending.side = -1;
    sim.advance(2.5);
    expect(raidAlarm(sim.ctx)!.at).toBe('house');
    // A guard post on the east side outranks the gate.
    d.pending.side = 1;
    const post = v.put('guard_post', x + 20);
    sim.advance(2.5);
    expect(raidAlarm(sim.ctx)).toMatchObject({ at: 'post', object: post.id, x: post.x + 1 });
    // Without it, the guard walks to the gate and keeps to its village side.
    removeObject(sim.ctx, post, 'test', { drop: false });
    const guard = v.list[1]!;
    guard.job = 'guard';
    sim.advance(2.5);
    for (let i = 0; i < 60 && Math.abs(guard.x - atGate.x) > 4; i++) sim.advance(0.5);
    expect(guard.task.kind).toBe('guard');
    expect(Math.abs(guard.x - atGate.x)).toBeLessThan(4);
    for (let i = 0; i < 20; i++) {
      sim.advance(0.5);
      expect(guard.x).toBeLessThan(gate.x + 0.5);
    }
  });

  it('archers climb the watchtower on the raid side and shoot from its platform without coming down', () => {
    const v = town(2);
    const { sim, x, gy } = v;
    const { ctx } = sim;
    const d = director(ctx);
    d.next = ctx.now + DAY;
    d.pending = { kind: 'raid', at: ctx.now + 80, side: 1, warned: true };
    const tower = v.put('watchtower', x + 20);
    // The ladder runs up its first column to the platform on top.
    expect(ctx.world.climbAt(tower.x, gy)).toBe(true);
    expect(ctx.world.climbAt(tower.x, gy - 6)).toBe(true);
    expect(ctx.world.climbAt(tower.x + 1, gy - 3)).toBe(false);
    sim.advance(2.5);
    expect(raidAlarm(ctx)?.tower).toBe(tower.id);
    const [archer, swordsman] = v.list as [NpcState, NpcState];
    for (const g of [archer, swordsman]) g.job = 'guard';
    expect(new Transaction(ctx).add(archer.inventoryId, makeStack(ctx, 'bow', 1)).addItem(archer.inventoryId, 'arrow', 20)
      .add(swordsman.inventoryId, makeStack(ctx, 'iron_sword', 1)).commit().ok).toBe(true);
    for (let i = 0; i < 120 && !towerUnder(ctx, archer); i++) sim.advance(0.5);
    expect(towerUnder(ctx, archer)?.id).toBe(tower.id);
    expect(archer.y).toBeCloseTo(gy - 6, 1);
    expect(archer.x).toBeGreaterThan(tower.x + 1);
    expect(towerUnder(ctx, swordsman)).toBeUndefined();
    // A wolf comes from the east: the archer shoots down at it and stays up there.
    const wx = tower.x + 14;
    const wolf = spawnCreature(ctx, ctx.content.maps.species.get('wolf')!, wx, gy + 1, regionIndex(ctx, wx));
    for (let t = 0; t < 60 && ctx.state.creatures[wolf.id]; t += 0.25) {
      sim.advance(0.25);
      expect(towerUnder(ctx, archer)?.id).toBe(tower.id);
    }
    expect(ctx.state.creatures[wolf.id]).toBeUndefined();
    expect(countItem(getInventory(ctx, archer.inventoryId), 'arrow')).toBeLessThan(20);
  });

  it('a raid is announced, attacks at nightfall and is fought off', () => {
    const v = town(2);
    const { sim } = v;
    sim.state.meta.settings.enemies.enabled = true;
    const d = director(sim.ctx);
    d.next = sim.ctx.now + DAY;
    d.pending = { kind: 'raid', at: sim.ctx.now + 30 };
    sim.advance(11);
    expect(noticed(v, 'msg.raidWarning')).toBe(true);
    sim.advance(30);
    expect(d.raid).toBeDefined();
    expect(noticed(v, 'msg.raidStarted')).toBe(true);
    const r = d.raid!;
    expect(r.ids.length).toBe(r.size);
    const centre = villageCentre(sim.ctx)!;
    for (const id of r.ids) {
      const c = sim.state.creatures[id]!;
      expect(sim.ctx.content.maps.species.get(c.species)?.hostile).toBe(true);
      expect(c.ai.homeX).toBeCloseTo(centre.x, 0);
    }
    for (const id of r.ids) {
      const c = sim.state.creatures[id];
      if (c) damageCreature(sim.ctx, c, { physical: 1e4 }, v.p.id, undefined, false);
    }
    sim.advance(11);
    expect(d.raid).toBeUndefined();
    expect(noticed(v, 'msg.raidRepelled')).toBe(true);
    expect(sim.state.history.some((h) => h.text === 'hist.raidRepelled')).toBe(true);
    for (const n of v.list) expect(n.memories.some((m) => m.id === 'raid_repelled')).toBe(true);
  });

  it('raiders still standing at dawn slink off, and the village feels it', () => {
    const v = town(2);
    const { sim } = v;
    sim.state.meta.settings.enemies.enabled = true;
    const d = director(sim.ctx);
    d.next = sim.ctx.now + DAY;
    startRaid(sim.ctx, d, villageCentre(sim.ctx)!, v.list);
    const ids = [...d.raid!.ids];
    // Keep the settlers out of it: the test is about the director, not the fight.
    for (const n of v.list) n.maxHp = n.hp = 1e6;
    d.raid!.started = sim.ctx.now - 120;
    sim.advance(11);
    expect(d.raid).toBeUndefined();
    expect(noticed(v, 'msg.raidOver')).toBe(true);
    expect(v.list[0].memories.some((m) => m.id === 'raid_lost')).toBe(true);
    const centre = villageCentre(sim.ctx)!;
    for (const id of ids) {
      const c = sim.state.creatures[id];
      if (c) expect(Math.abs(c.ai.homeX - centre.x)).toBeGreaterThan(60);
    }
  });

  it('a traveller visits, chats, can be talked to but not put to work, and leaves a gift', () => {
    const v = town(1);
    const { sim, p } = v;
    const t = startVisitor(sim.ctx, villageCentre(sim.ctx)!);
    expect(t.role).toBe('visitor');
    expect(noticed(v, 'msg.visitorArrived')).toBe(true);
    const gift = getInventory(sim.ctx, t.inventoryId).slots.filter((st) => !!st).length;
    expect(gift).toBeGreaterThan(0);
    expect(visitorWouldStay(sim.ctx, t)).toBe(false); // no free house
    p.location.x = t.x + 2;
    p.location.y = t.y;
    expect(processCommand(sim.ctx, p.id, { type: 'npcTalk', npc: t.id }).data).toEqual({ line: 'talk.visitor' });
    expect(processCommand(sim.ctx, p.id, { type: 'npcJob', npc: t.id, job: 'farmer' }).error).toBe('not_settler');
    const drops = Object.keys(sim.state.drops).length;
    t.departAt = sim.ctx.now;
    sim.advance(11);
    expect(t.leaving).toBe(true);
    expect(noticed(v, 'msg.visitorGift')).toBe(true);
    expect(Object.keys(sim.state.drops).length).toBeGreaterThan(drops);
  });

  it('a traveller who likes the village moves into a free house', () => {
    const v = town(1);
    const { sim } = v;
    // A second, empty house next door.
    const h2 = buildHouse(sim, v.p.id, v.x - 22, v.gy);
    sim.advance(0.2);
    remember(sim.ctx, v.n!, 'festival');
    sim.advance(1.2);
    expect(v.n!.mood).toBeGreaterThanOrEqual(55);
    let stays: NpcState | undefined;
    for (let i = 0; i < 12 && !stays; i++) {
      const t = startVisitor(sim.ctx, villageCentre(sim.ctx)!);
      if (visitorWouldStay(sim.ctx, t)) stays = t;
      else delete settlement(sim.ctx).npcs[t.id];
    }
    expect(stays).toBeDefined();
    stays!.departAt = sim.ctx.now;
    sim.advance(11);
    expect(stays!.role).toBe('settler');
    expect(stays!.home).toBe(h2.bed.id);
    expect(settlement(sim.ctx).houses[h2.bed.id]?.owner).toBe(stays!.id);
    expect(noticed(v, 'msg.visitorStays')).toBe(true);
  });

  it('a festival gathers the village, and those who came remember it fondly', () => {
    const v = town(3);
    const { sim } = v;
    const d = director(sim.ctx);
    d.next = sim.ctx.now + DAY;
    startFestival(sim.ctx, d, villageCentre(sim.ctx)!);
    expect(noticed(v, 'msg.festivalStarted')).toBe(true);
    sim.advance(5);
    for (const n of v.list) expect(n.task.kind).toBe('party');
    sim.advance(FESTIVAL_LENGTH + 10);
    expect(d.festival).toBeUndefined();
    expect(noticed(v, 'msg.festivalEnded')).toBe(true);
    expect(sim.state.history.some((h) => h.text === 'hist.festival')).toBe(true);
    for (const n of v.list) {
      expect(n.memories.some((m) => m.id === 'festival')).toBe(true);
      expect(n.stats.festivals).toBe(1);
      for (const o of v.list) if (o.id !== n.id) expect(n.opinion[o.id] ?? 0).toBeGreaterThanOrEqual(3);
      expect(n.task.kind).not.toBe('party');
    }
  });

  it('a fever slows work, spreads in conversation, and medicine cures it', () => {
    const v = town(2);
    const { sim, p } = v;
    const [a, b] = v.list;
    const fast = workSpeed(sim.ctx, a, 'farming');
    const sick = startSickness(sim.ctx, [a])!;
    expect(sick.id).toBe(a.id);
    expect(isSick(sim.ctx, a)).toBe(true);
    expect(noticed(v, 'msg.settlerSick')).toBe(true);
    expect(workSpeed(sim.ctx, a, 'farming')).toBeCloseTo(fast / 2, 5);
    expect(moodParts(sim.ctx, a).some((m) => m.key === 'mood.sick')).toBe(true);
    for (let i = 0; i < 40 && !isSick(sim.ctx, b); i++) finishChat(sim.ctx, a, b);
    expect(isSick(sim.ctx, b)).toBe(true);
    expect(noticed(v, 'msg.sickSpread')).toBe(true);
    // Herbal tea cures; the cured are immune for a while.
    give(sim, p, { herbal_tea: 1 });
    const slot = getInventory(sim.ctx, p.inventoryId).slots.findIndex((st) => st?.item === 'herbal_tea');
    p.location.x = a.x + 1;
    p.location.y = a.y;
    expect(processCommand(sim.ctx, p.id, { type: 'npcGift', npc: a.id, slot }).ok).toBe(true);
    expect(isSick(sim.ctx, a)).toBe(false);
    expect(a.immuneUntil).toBeGreaterThan(sim.ctx.now + DAY);
    expect(noticed(v, 'msg.cured')).toBe(true);
    expect(startSickness(sim.ctx, [a])).toBeUndefined();
    // Without medicine it runs its course.
    b.sickUntil = sim.ctx.now + 1;
    sim.advance(2.5);
    expect(isSick(sim.ctx, b)).toBe(false);
    expect(noticed(v, 'msg.recovered')).toBe(true);
  });

  it('the director runs the same way twice', () => {
    const run = () => {
      const v = town(3);
      v.sim.state.meta.settings.enemies.enabled = true;
      const d = director(v.sim.ctx);
      d.next = v.sim.ctx.now;
      v.sim.advance(11);
      if (d.pending) d.pending.at = v.sim.ctx.now + 5;
      v.sim.advance(40);
      return JSON.stringify({ s: v.sim.state.ext.settlement, c: Object.keys(v.sim.state.creatures).sort() });
    };
    expect(run()).toBe(run());
  });
});

describe('personal goals', () => {
  it('a settler takes up a goal once settled in, leaning toward their job and traits', () => {
    const v = village({ settler: true });
    const { ctx } = v.sim;
    const n = v.n!;
    n.traits = [];
    n.arrivedAt = ctx.now;
    updateGoals(ctx);
    expect(n.goal).toBeUndefined(); // still settling in
    n.arrivedAt = ctx.now - FIRST_GOAL_AFTER;
    updateGoals(ctx);
    expect(ctx.content.maps.goals.has(n.goal!.id)).toBe(true);
    expect(n.goal!.since).toBe(ctx.now);
    // Over many picks, a farmer hopes for farming goals far more often than a guard does.
    const share = (job: NpcState['job']) => {
      n.job = job;
      let hits = 0;
      for (let i = 0; i < 300; i++) if (['good_harvest', 'learn_farming'].includes(chooseGoal(ctx, n)!.id)) hits++;
      return hits / 300;
    };
    const farmer = share('farmer'), guard = share('guard');
    expect(farmer).toBeGreaterThan(0.35);
    expect(guard).toBeLessThan(0.2);
    // A goal already met is never chosen.
    n.skills.farming = n.skills.combat = 9;
    n.job = 'farmer';
    for (let i = 0; i < 100; i++) expect(chooseGoal(ctx, n)!.measure).not.toBe('skill');
  });

  it('progress counts from when the goal was taken up; levels are read as they stand', () => {
    const v = village({ settler: true });
    const { ctx } = v.sim;
    const n = v.n!;
    n.stats.meals = 30;
    n.goal = { id: 'eat_well', base: 30, since: ctx.now };
    expect(goalProgress(ctx, n)).toMatchObject({ value: 0, target: 12 });
    n.stats.meals = 35;
    expect(goalProgress(ctx, n)!.value).toBe(5);
    // Friends must be mutual; home comfort counts only while the house holds up.
    const o = createNpc(ctx, { role: 'settler', x: v.x + 3.5, y: v.gy + 1, job: 'idle' });
    const friends = ctx.content.maps.goals.get('make_friends')!;
    n.opinion[o.id] = FRIEND_AT + 5;
    expect(measure(ctx, n, friends)).toBe(0);
    o.opinion[n.id] = FRIEND_AT + 5;
    expect(measure(ctx, n, friends)).toBe(1);
    const cozy = ctx.content.maps.goals.get('cozy_home')!;
    const house = settlement(ctx).houses[n.home!]!;
    expect(measure(ctx, n, cozy)).toBe(house.comfort);
    house.ok = false;
    expect(measure(ctx, n, cozy)).toBe(0);
  });

  it('reaching a goal is remembered, announced and chronicled; a new one follows later', () => {
    const v = village({ settler: true });
    const { ctx } = v.sim;
    const n = v.n!;
    n.goal = { id: 'protector', base: n.stats.kills, since: ctx.now };
    n.stats.kills += 3;
    const before = computeMood(ctx, n);
    updateGoals(ctx);
    expect(n.goal).toBeUndefined();
    expect(n.goalsDone).toEqual(['protector']);
    expect(n.nextGoalAt).toBe(ctx.now + NEXT_GOAL_AFTER);
    expect(moodParts(ctx, n).find((p) => p.key === 'thought.goal_done')).toMatchObject({ value: 12, params: { goal: 'protector' } });
    expect(computeMood(ctx, n)).toBeGreaterThan(before);
    expect(ctx.transient.notices.some((x) => x.key === 'msg.goalDone' && x.params?.goal === 'protector')).toBe(true);
    expect(v.sim.state.history.some((h) => h.text === 'hist.goal')).toBe(true);
    updateGoals(ctx);
    expect(n.goal).toBeUndefined(); // a pause before the next
    n.nextGoalAt = ctx.now;
    updateGoals(ctx);
    expect(n.goal!.id).not.toBe('protector');
  });

  it('reaching a goal brings its reward: skills, opinion, inspiration and a gift in the stores', () => {
    const v = village({ settler: true });
    const { ctx } = v.sim;
    const n = v.n!;
    // Protector: combat +1 and a guard's gift. With a chest by the house the gift goes into it.
    const chest = v.put('chest', v.x + 8);
    const combat = n.skills.combat;
    n.goal = { id: 'protector', base: n.stats.kills, since: ctx.now };
    n.stats.kills += 3;
    updateGoals(ctx);
    expect(n.skills.combat).toBeCloseTo(Math.min(10, combat + 1), 5);
    const inv = getInventory(ctx, chest.inventoryId!);
    expect(countItem(inv, 'bandage')).toBeGreaterThanOrEqual(2); // the table's guaranteed part
    const gift = ctx.transient.notices.find((x) => x.key.startsWith('msg.goalGift.stores'));
    expect(gift?.params).toMatchObject({ item: 'bandage' });
    // Feel appreciated: players are liked more; no chest room left → the gift is left by the bed.
    removeObject(ctx, chest, 'test', { drop: false });
    const before = n.opinion[v.p.id] ?? 0;
    n.goal = { id: 'be_appreciated', base: n.stats.gifts ?? 0, since: ctx.now };
    n.stats.gifts = (n.stats.gifts ?? 0) + 3;
    const drops = Object.keys(v.sim.state.drops).length;
    updateGoals(ctx);
    expect(n.opinion[v.p.id]).toBe(Math.min(100, before + 15));
    expect(Object.keys(v.sim.state.drops).length).toBeGreaterThan(drops);
    expect(ctx.transient.notices.some((x) => x.key.startsWith('msg.goalGift.home'))).toBe(true);
    // Tidy village: inspired for a day — works 20 % faster until it wears off.
    const pace = workSpeed(ctx, n, 'hauling');
    n.goal = { id: 'tidy_village', base: n.stats.hauled, since: ctx.now };
    n.stats.hauled += 60;
    updateGoals(ctx);
    expect(workSpeed(ctx, n, 'hauling') / pace).toBeCloseTo(1.2 * (1 + n.skills.hauling * 0.05) / (1 + (n.skills.hauling - 1) * 0.05), 5);
    expect(n.inspiredUntil).toBe(ctx.now + DAY);
    n.inspiredUntil = ctx.now - 1;
    expect(workSpeed(ctx, n, 'hauling')).toBeCloseTo(pace * (1 + n.skills.hauling * 0.05) / (1 + (n.skills.hauling - 1) * 0.05), 5);
  });

  it('goals play out in a running village and survive a save', async () => {
    const v = village({ settler: true });
    const n = v.n!;
    n.arrivedAt = v.sim.ctx.now - FIRST_GOAL_AFTER;
    v.sim.advance(11);
    expect(n.goal).toBeDefined();
    const { makeBundle, loadGame } = await import('../../src/sim/persistence');
    const exported = v.sim.world.tiles.exportChunks();
    const bundle = JSON.parse(JSON.stringify(makeBundle(v.sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
    const r = loadGame(bundle.envelope, v.sim.ctx.content);
    expect(r.ok).toBe(true);
    expect(settlement(new Simulation(r.state!, v.sim.ctx.content).ctx).npcs[n.id]!.goal).toEqual(n.goal);
  });
});

describe('village stores', () => {
  it('a storehouse is where settlers eat from and hand things in first', () => {
    const v = village({ settler: true });
    const { sim, x } = v;
    const n = v.n!;
    n.job = 'hauler';
    const chest = v.put('chest', x + 4);
    const store = v.put('storehouse', x + 20);
    expect(isStorehouse(sim.ctx, store)).toBe(true);
    expect(isStorehouse(sim.ctx, chest)).toBe(false);
    expect(new Transaction(sim.ctx).addItem(chest.inventoryId!, 'bread', 2).addItem(store.inventoryId!, 'bread', 2).commit().ok).toBe(true);
    n.needs.hunger = 25;
    sim.advance(1);
    expect(n.task).toMatchObject({ kind: 'eat', target: store.id });
    for (let i = 0; i < 40 && n.needs.hunger < 50; i++) sim.advance(0.5);
    expect(countItem(getInventory(sim.ctx, store.inventoryId!), 'bread')).toBe(1);
    expect(countItem(getInventory(sim.ctx, chest.inventoryId!), 'bread')).toBe(2);
    // What they gather goes there too.
    expect(new Transaction(sim.ctx).addItem(n.inventoryId, 'log', 10).commit().ok).toBe(true);
    let target: string | undefined;
    for (let i = 0; i < 60 && countItem(getInventory(sim.ctx, store.inventoryId!), 'log') < 10; i++) {
      sim.advance(0.5);
      if (n.task.kind === 'deliver') target = n.task.target;
    }
    expect(target).toBe(store.id);
    expect(countItem(getInventory(sim.ctx, store.inventoryId!), 'log')).toBe(10);
    expect(countItem(getInventory(sim.ctx, chest.inventoryId!), 'log')).toBe(0);
  });

  it('settlers fetch the best tool for their work, keep it, wear it out and fetch another', () => {
    const v = village({ settler: true });
    const { sim, x } = v;
    const { ctx } = sim;
    const n = v.n!;
    n.job = 'farmer';
    n.traits = [];
    const store = v.put('storehouse', x + 20);
    const storeInv = () => getInventory(ctx, store.inventoryId!);
    expect(new Transaction(ctx).add(store.inventoryId!, makeStack(ctx, 'stone_hoe', 1)).add(store.inventoryId!, makeStack(ctx, 'bronze_hoe', 1))
      .add(store.inventoryId!, makeStack(ctx, 'iron_sword', 1)).commit().ok).toBe(true);
    expect(toolFactor(ctx, n, 'farm')).toBe(1);
    for (let i = 0; i < 60 && !heldTool(ctx, n, 'farm'); i++) sim.advance(0.5);
    expect(heldTool(ctx, n, 'farm')?.def.id).toBe('bronze_hoe');
    expect(toolFactor(ctx, n, 'farm')).toBeCloseTo(1.8);
    expect(countItem(getInventory(ctx, n.inventoryId), 'iron_sword')).toBe(0); // a farmer has no use for it
    // The tool is never handed in with the rest.
    expect(new Transaction(ctx).addItem(n.inventoryId, 'log', 10).commit().ok).toBe(true);
    for (let i = 0; i < 60 && countItem(storeInv(), 'log') < 10; i++) sim.advance(0.5);
    expect(countItem(storeInv(), 'log')).toBe(10);
    expect(heldTool(ctx, n, 'farm')?.def.id).toBe('bronze_hoe');
    // Worn out, it breaks; they go back for the stone one.
    wearTool(ctx, n, 'farm', 10_000);
    expect(heldTool(ctx, n, 'farm')).toBeNull();
    expect(countItem(getInventory(ctx, n.inventoryId), 'bronze_hoe')).toBe(0);
    expect(ctx.transient.notices.some((no) => no.key === 'msg.settlerToolBroke' && no.params?.item === 'bronze_hoe')).toBe(true);
    for (let i = 0; i < 80 && !heldTool(ctx, n, 'farm'); i++) sim.advance(0.5);
    expect(heldTool(ctx, n, 'farm')?.def.id).toBe('stone_hoe');
    // A new job: the sword is taken and the hoe goes back.
    n.job = 'guard';
    for (let i = 0; i < 80 && (!heldTool(ctx, n, 'guard') || countItem(storeInv(), 'stone_hoe') === 0); i++) sim.advance(0.5);
    expect(heldTool(ctx, n, 'guard')?.def.id).toBe('iron_sword');
    expect(countItem(storeInv(), 'stone_hoe')).toBe(1);
    expect(countItem(getInventory(ctx, n.inventoryId), 'stone_hoe')).toBe(0);
  });

  it('a worn tool is mended at the station it is made at, with material from the stores', () => {
    const v = village({ settler: true });
    const { sim, x } = v;
    const { ctx } = sim;
    const n = v.n!;
    n.job = 'farmer';
    n.traits = [];
    const store = v.put('storehouse', x + 20);
    expect(new Transaction(ctx).add(n.inventoryId, makeStack(ctx, 'stone_hoe', 1)).commit().ok).toBe(true);
    const hoe = () => getInventory(ctx, n.inventoryId).slots.find((s) => s?.item === 'stone_hoe')!;
    hoe().inst!.durability = 30; // 20 % of 150
    // The repair rule is the player's: its material (stone), more the more worn.
    const job = repairNeed(ctx, n)!;
    expect(job.cost.item).toBe('stone'); // what the hoe is made of, not the rarest stone-like material
    expect(job).toMatchObject({ use: 'farm', station: repairStationTag(ctx, 'stone_hoe'), cost: repairCost(ctx, ctx.content.maps.items.get('stone_hoe')!, hoe())! });
    // No station near home and no material: nothing happens.
    sim.advance(25);
    expect(hoe().inst!.durability).toBe(30);
    expect(new Transaction(ctx).addItem(store.inventoryId!, job.cost.item, 10).commit().ok).toBe(true);
    sim.advance(25);
    expect(hoe().inst!.durability).toBe(30); // still no station
    const stationDef = [...ctx.content.maps.objects.values()].find((o) => (o.functions ?? []).some((f) => f.type === 'workstation' && f.tags.includes(job.station)))!;
    v.put(stationDef.id, x + 24);
    for (let i = 0; i < 200 && hoe().inst!.durability! < 150; i++) sim.advance(0.5);
    expect(hoe().inst!.durability).toBe(150);
    expect(hoe().inst!.quality).toBeCloseTo(0.98, 5);
    // The material came from the stores and was spent: none of it lost or duplicated.
    expect(countItem(getInventory(ctx, store.inventoryId!), job.cost.item) + countItem(getInventory(ctx, n.inventoryId), job.cost.item)).toBe(10 - job.cost.count);
    expect(ctx.transient.notices.some((no) => no.key === 'msg.settlerRepaired' && no.params?.item === 'stone_hoe')).toBe(true);
    expect(repairNeed(ctx, n)).toBeNull();
  });

  it('a guard with a weapon hits harder and the weapon wears', () => {
    const fight = (armed: boolean) => {
      const v = village({ settler: true });
      const { sim, gy, x } = v;
      const n = v.n!;
      n.job = 'guard';
      n.traits = [];
      n.skills.combat = 2;
      n.x = x - 5.5;
      n.y = gy + 1;
      if (armed) expect(new Transaction(sim.ctx).add(n.inventoryId, makeStack(sim.ctx, 'iron_sword', 1)).commit().ok).toBe(true);
      v.p.location.x = x + 30;
      const wolf = spawnCreature(sim.ctx, sim.ctx.content.maps.species.get('wolf')!, x - 12, gy + 1, regionIndex(sim.ctx, x - 12));
      let t = 0;
      for (; t < 60 && sim.state.creatures[wolf.id]; t += 0.25) sim.advance(0.25);
      expect(sim.state.creatures[wolf.id]).toBeUndefined();
      const sword = getInventory(sim.ctx, n.inventoryId).slots.find((s) => s?.item === 'iron_sword');
      return { t, wear: sword ? 500 - (sword.inst?.durability ?? 500) : 0 };
    };
    const bare = fight(false), armed = fight(true);
    expect(armed.t).toBeLessThan(bare.t);
    expect(armed.wear).toBeGreaterThan(0);
  });

  it('a guard with a bow shoots from range, wears the bow and fetches arrows from the stores', () => {
    const v = village({ settler: true });
    const { sim, gy, x } = v;
    const { ctx } = sim;
    const n = v.n!;
    n.job = 'guard';
    n.traits = [];
    n.skills.combat = 2;
    n.x = x - 5.5;
    n.y = gy + 1;
    const inv = () => getInventory(ctx, n.inventoryId);
    expect(new Transaction(ctx).add(n.inventoryId, makeStack(ctx, 'bow', 1)).addItem(n.inventoryId, 'arrow', 12).commit().ok).toBe(true);
    expect(isArcher(ctx, n)).toBe(true);
    v.p.location.x = x + 30;
    const wolf = spawnCreature(ctx, ctx.content.maps.species.get('wolf')!, x - 18, gy + 1, regionIndex(ctx, x - 18));
    let firstShot = Infinity;
    for (let t = 0; t < 60 && ctx.state.creatures[wolf.id]; t += 0.25) {
      sim.advance(0.25);
      const c = ctx.state.creatures[wolf.id];
      if (c && firstShot === Infinity && countItem(inv(), 'arrow') < 12) firstShot = Math.abs(c.x - n.x);
    }
    expect(ctx.state.creatures[wolf.id]).toBeUndefined();
    // The first arrow flew while the wolf was still well away.
    expect(firstShot).toBeGreaterThan(4);
    expect(countItem(inv(), 'arrow')).toBeLessThan(12);
    expect(n.stats.kills).toBe(1);
    expect(inv().slots.find((s) => s?.item === 'bow')?.inst?.durability).toBeLessThan(250);
    // Short of arrows, they top up from the storehouse (on their side of the house) and keep them.
    const store = v.put('storehouse', x - 14);
    expect(new Transaction(ctx).addItem(store.inventoryId!, 'arrow', 50).commit().ok).toBe(true);
    const had = countItem(inv(), 'arrow');
    if (had >= AMMO_LOW) expect(new Transaction(ctx).remove(n.inventoryId, 'arrow', had - 5).commit().ok).toBe(true);
    const before = countItem(inv(), 'arrow');
    for (let i = 0; i < 80 && countItem(inv(), 'arrow') < AMMO_KEEP; i++) sim.advance(0.5);
    expect(countItem(inv(), 'arrow')).toBe(AMMO_KEEP);
    expect(countItem(getInventory(ctx, store.inventoryId!), 'arrow')).toBe(50 - (AMMO_KEEP - before));
    sim.advance(30);
    expect(countItem(inv(), 'arrow')).toBe(AMMO_KEEP);
  });

  it('the village counts its food and tools, and warns once a day before the food runs out', () => {
    const v = village({ settler: true });
    const { sim, x } = v;
    const { ctx } = sim;
    const store = v.put('storehouse', x + 20);
    const warnings = () => ctx.transient.notices.filter((no) => no.key === 'msg.foodLow').length;
    checkFood(ctx);
    expect(warnings()).toBe(1);
    checkFood(ctx);
    expect(warnings()).toBe(1);
    expect(new Transaction(ctx).addItem(store.inventoryId!, 'bread', 20).add(store.inventoryId!, makeStack(ctx, 'stone_hoe', 1)).commit().ok).toBe(true);
    const st = villageStock(ctx);
    expect(st.storehouses).toBe(1);
    expect(st.meals).toBe(20);
    expect(st.days).toBeCloseTo((20 * 30) / FOOD_PER_DAY, 3);
    expect(st.tools.farm).toEqual({ stored: 1, held: 0 });
    // A day later, with food for days, no new warning.
    sim.state.meta.time += DAY;
    checkFood(ctx);
    expect(warnings()).toBe(1);
  });
});

describe('construction plans', () => {
  const plan = (v: Village, item: string, x: number, y: number) => processCommand(v.sim.ctx, v.p.id, { type: 'planPlace', item, x: x + 0.5, y: y + 0.5 });

  it('plans are checked like placement, cost nothing, and can be cancelled', () => {
    const v = village();
    const { sim, x, gy } = v;
    const before = JSON.stringify(getInventory(sim.ctx, v.p.inventoryId).slots);
    expect(plan(v, 'stone', x + 26, gy).ok).toBe(true);
    expect(plan(v, 'stone', x + 26, gy).error).toBe('occupied'); // already planned
    expect(plan(v, 'stone', x + 26, gy + 1).error).toBe('occupied'); // the ground is there
    expect(plan(v, 'plank_wall', x + 26, gy).ok).toBe(true); // a back wall behind the block
    expect(plan(v, 'conveyor_belt', x + 28, gy).error).toBe('plan_unsupported');
    expect(plan(v, 'stone', x + 120, gy).error).toBe('too_far');
    expect(plan(v, 'chair', x + 29, gy).ok).toBe(true);
    expect(plan(v, 'stone', x + 29, gy - 1).error).toBe('occupied'); // the chair is two tall
    expect(planList(sim.ctx)).toHaveLength(3);
    expect(JSON.stringify(getInventory(sim.ctx, v.p.inventoryId).slots)).toBe(before);
    expect(processCommand(sim.ctx, v.p.id, { type: 'planCancel', x: x + 26.5, y: gy + 0.5 }).ok).toBe(true);
    expect(planList(sim.ctx).map((p) => p.item).sort()).toEqual(['chair', 'plank_wall']);
    expect(processCommand(sim.ctx, v.p.id, { type: 'planCancel', x: x + 40.5, y: gy + 0.5 }).error).toBe('no_plan');
    expect(processCommand(sim.ctx, v.p.id, { type: 'planClear' }).ok).toBe(true);
    expect(planList(sim.ctx)).toHaveLength(0);
  });

  it('a builder fetches materials from the storehouse and builds bottom-up with a hammer', () => {
    const v = village({ settler: true });
    const { sim, x, gy } = v;
    const { ctx } = sim;
    const n = v.n!;
    n.job = 'builder';
    n.traits = [];
    const store = v.put('storehouse', x + 20);
    expect(new Transaction(ctx).addItem(store.inventoryId!, 'stone', 10).addItem(store.inventoryId!, 'chair', 1)
      .add(store.inventoryId!, makeStack(ctx, 'hammer', 1)).commit().ok).toBe(true);
    // Planned top-down on purpose: the top block has nothing to hold on to until the ones below stand.
    for (const y of [gy - 2, gy - 1, gy]) expect(plan(v, 'stone', x + 26, y).ok).toBe(true);
    expect(plan(v, 'chair', x + 29, gy).ok).toBe(true);
    for (let i = 0; i < 400 && planList(ctx).length; i++) sim.advance(0.5);
    expect(planList(ctx)).toHaveLength(0);
    const stone = sim.world.reg.tid('stone');
    for (const y of [gy - 2, gy - 1, gy]) expect(sim.world.tiles.fg(x + 26, y)).toBe(stone);
    const chair = sim.world.objectAt(x + 29, gy);
    expect(chair?.def).toBe('chair');
    expect(chair?.owner).toBe(v.p.social.factions[0] ?? v.p.id);
    const inv = getInventory(ctx, store.inventoryId!);
    expect(countItem(inv, 'stone') + countItem(getInventory(ctx, n.inventoryId), 'stone')).toBe(7); // nothing lost
    expect(countItem(inv, 'chair')).toBe(0);
    expect(n.stats.built).toBe(4);
    expect(n.skills.building).toBeGreaterThan(0);
    const hammer = getInventory(ctx, n.inventoryId).slots.find((s) => s?.item === 'hammer');
    expect(hammer?.inst?.durability).toBeLessThan(400);
  });

  it('a plan says why it waits, goes up once it can, and is dropped if built by hand', () => {
    const v = village({ settler: true });
    const { sim, x, gy } = v;
    const { ctx } = sim;
    const n = v.n!;
    n.job = 'builder';
    n.traits = [];
    const store = v.put('storehouse', x + 20);
    expect(plan(v, 'plank', x + 26, gy).ok).toBe(true);
    expect(plan(v, 'stone', x + 30, gy - 4).ok).toBe(true); // floating: nothing to attach to
    sim.advance(2);
    const [planks, floating] = [...planList(ctx)].sort((a, b) => a.x - b.x);
    expect(planks!.blocked).toBe('no_material');
    expect(floating!.blocked).toBe('no_attachment');
    expect(new Transaction(ctx).addItem(store.inventoryId!, 'plank', 1).commit().ok).toBe(true);
    for (let i = 0; i < 200 && planList(ctx).some((p) => p.item === 'plank'); i++) sim.advance(0.5);
    expect(sim.world.reg.tiles[sim.world.tiles.fg(x + 26, gy)]?.id).toBe('plank_block');
    // The player puts the floating block up themselves: the plan has nothing left to do.
    sim.world.tiles.setFg(x + 30, gy - 4, sim.world.reg.tid('stone'), META_PLACED);
    sim.advance(2);
    expect(planList(ctx)).toHaveLength(0);
  });

  it('removal plans: builders take things down from the top and bring what comes down to the stores', () => {
    const v = village({ settler: true });
    const { sim, x, gy } = v;
    const { ctx } = sim;
    const n = v.n!;
    n.job = 'builder';
    n.traits = [];
    const store = v.put('storehouse', x + 20);
    expect(new Transaction(ctx).add(store.inventoryId!, makeStack(ctx, 'hammer', 1)).commit().ok).toBe(true);
    const w = sim.world;
    const stone = w.reg.tid('stone');
    for (const y of [gy - 2, gy - 1, gy]) w.tiles.setFg(x + 26, y, stone, META_PLACED);
    w.tiles.setBg(x + 27, gy, w.reg.wallIndex.get('plank_wall')!);
    const chair = v.put('chair', x + 29);
    const other = placeObject(ctx, ctx.content.object('chair'), x + 32, gy, 'someone_else');
    const mark = (tx: number, ty: number, back = false) => processCommand(ctx, v.p.id, { type: 'planRemove', x: tx + 0.5, y: ty + 0.5, back });
    for (const y of [gy, gy - 1, gy - 2]) expect(mark(x + 26, y).ok).toBe(true); // marked bottom-up on purpose
    expect(mark(x + 26, gy).error).toBe('occupied');
    expect(mark(x + 27, gy, true).ok).toBe(true);
    expect(mark(x + 29, gy - 1).ok).toBe(true); // anywhere on the chair marks the whole chair
    expect(mark(x + 32, gy).error).toBe('not_yours');
    expect(mark(x + 34, gy - 3).error).toBe('nothing_there');
    expect(mark(x + 90, gy).error).toBe('too_far');
    expect(planList(ctx).filter((p) => p.remove)).toHaveLength(5);
    // A build plan waits behind the removals: builders clear first.
    const order: number[] = [];
    ctx.events.on('tile.broken', (e) => { if (e.x === w.wrap(x + 26)) order.push(e.y); }, { name: 'test.order' });
    for (let i = 0; i < 600 && planList(ctx).length; i++) sim.advance(0.5);
    expect(planList(ctx)).toHaveLength(0);
    expect(order).toEqual([gy - 2, gy - 1, gy]); // from the top down
    for (const y of [gy - 2, gy - 1, gy]) expect(w.tiles.fg(x + 26, y)).toBe(0);
    expect(w.tiles.bg(x + 27, gy)).toBe(0);
    expect(ctx.state.objects[chair.id]).toBeUndefined();
    expect(ctx.state.objects[other.id]).toBeDefined();
    expect(n.stats.removed).toBe(5);
    // What came down is handed in at the storehouse (or still carried on the way there): nothing is lost.
    for (let i = 0; i < 120 && countItem(getInventory(ctx, n.inventoryId), 'stone') > 0; i++) sim.advance(0.5);
    const inStore = getInventory(ctx, store.inventoryId!);
    expect(countItem(inStore, 'stone')).toBe(3);
    expect(countItem(inStore, 'chair')).toBe(1);
    expect(countItem(inStore, 'plank_wall')).toBe(1);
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
  it('each merchant follows a trade and brings its wares; trades take turns, and the tinker comes later', () => {
    const v = village({ settler: true });
    const { sim } = v;
    const kinds = merchantKinds(sim.ctx);
    expect(kinds.map((k) => k.id).sort()).toEqual(['herbalist', 'peddler', 'smith', 'tinker']);
    const seen: string[] = [];
    for (let visit = 0; visit < 12; visit++) {
      const day = 5 + visit * 3;
      sim.state.meta.time = DAY * day + DAY * 0.32;
      sim.advance(11);
      const m = currentMerchant(sim.ctx)!;
      expect(m).toBeDefined();
      const kind = merchantKind(sim.ctx, m.trade)!;
      expect(kind).toBeDefined();
      // The stall holds exactly that trade's wares.
      const market = sim.state.markets[npcMarketId(m.id)]!;
      expect(Object.keys(market.goods).sort()).toEqual(kind.stock.map((st) => st.item).sort());
      for (const st of kind.stock) expect(market.goods[st.item]!.stock).toBe(st.target);
      // Never the same trade twice running; the tinker only once the village has had three visits.
      if (seen.length) expect(kind.id).not.toBe(seen[seen.length - 1]);
      if (kind.id === 'tinker') expect(seen.length).toBeGreaterThanOrEqual(3);
      expect(sim.ctx.transient.notices.some((n) => n.key === 'msg.merchantArrivedTrade' && n.params?.trade === kind.id)).toBe(true);
      seen.push(kind.id);
      sim.state.meta.time = DAY * day + DAY * 0.8;
      sim.advance(11);
      expect(currentMerchant(sim.ctx)?.leaving ?? true).toBe(true);
      // Gone from the world before the next visit is due.
      for (const n of Object.values(settlement(sim.ctx).npcs)) if (n.role === 'merchant') delete settlement(sim.ctx).npcs[n.id];
    }
    expect(settlement(sim.ctx).merchant.visits).toBe(12);
    expect(settlement(sim.ctx).merchant.lastKind).toBe(seen[seen.length - 1]);
    // Over a dozen visits more than two trades come.
    expect(new Set(seen).size).toBeGreaterThanOrEqual(3);
  });
});

describe('merchant leanings', () => {
  it('each trade sells dear or cheap, pays more for what it looks for and turns some things down', () => {
    const v = village({ settler: true });
    const { sim, p } = v;
    const { ctx } = sim;
    const stall = (id: string) => {
      const n = createNpc(ctx, { role: 'merchant', culture: 'wanderer', x: p.location.x + 1, y: p.location.y });
      n.trade = id;
      return openMarket(ctx, n, merchantKind(ctx, id))!;
    };
    const peddler = stall('peddler'), smith = stall('smith'), herbalist = stall('herbalist'), tinker = stall('tinker');
    expect(smith.markup).toBe(1.15);
    // Both bring nails, at a full stall: the peddler's are the cheaper.
    expect(quoteBuy(ctx, peddler, 'nails', 1)!.unit).toBeLessThan(quoteBuy(ctx, smith, 'nails', 1)!.unit);
    // The smith pays well for ore and takes no bread; the herbalist wants herbs, and pays less for stone.
    expect(quoteSell(ctx, smith, 'iron_ore', 1)!.unit).toBeGreaterThan(quoteSell(ctx, peddler, 'iron_ore', 1)!.unit);
    expect(quoteSell(ctx, smith, 'bread', 1)).toBeNull();
    expect(wantMult(ctx, herbalist, 'herb')).toBe(1.5);
    expect(wantMult(ctx, herbalist, 'stone')).toBe(0.7);
    expect(wantMult(ctx, tinker, 'gear')).toBe(1.3); // by category
    expect(wantMult(ctx, tinker, 'bread')).toBe(0);
    // A market without leanings buys anything at market price.
    expect(wantMult(ctx, { ...peddler, wants: undefined, others: undefined }, 'stone')).toBe(1);
    // Selling the smith bread is refused and nothing moves; herbs go to the herbalist at a good price.
    give(sim, p, { bread: 2, herb: 4 });
    const wallet = p.wallet;
    expect(sellToMarket(ctx, p, smith.id, 'bread', 1)).toBe('not_wanted');
    expect(countItem(getInventory(ctx, p.inventoryId), 'bread')).toBe(2);
    expect(p.wallet).toBe(wallet);
    const herbQuote = quoteSell(ctx, herbalist, 'herb', 1, p)!.unit;
    expect(herbQuote).toBeGreaterThan(quoteSell(ctx, peddler, 'herb', 1, p)!.unit);
    expect(sellToMarket(ctx, p, herbalist.id, 'herb', 1)).toBeNull();
    expect(p.wallet).toBeCloseTo(wallet + herbQuote, 2);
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

  it('settlers look different: hair styles, beards, hats, trims and grey hair from their culture', () => {
    const v = village();
    const { ctx } = v.sim;
    const people = Array.from({ length: 40 }, (_, i) => createNpc(ctx, { role: 'settler', x: v.x + 3.5, y: v.gy + 1, culture: i % 2 ? 'wanderer' : 'frontier' }));
    for (const n of people) {
      const a = n.appearance;
      const culture = ctx.content.maps.cultures.get(n.culture)!;
      expect(a.hairStyle).toBeGreaterThanOrEqual(0);
      expect(a.hairStyle).toBeLessThan(HAIR_STYLES);
      expect(a.beard).toBeGreaterThanOrEqual(0);
      expect(a.beard).toBeLessThan(BEARDS);
      expect(culture.hats).toContain(a.hat);
      expect(culture.trims).toContain(a.trim);
      expect(a.grey).toBeGreaterThanOrEqual(0);
      expect(a.grey).toBeLessThanOrEqual(1);
    }
    // Enough variety that faces in a crowd differ.
    const looks = new Set(people.map((n) => JSON.stringify(n.appearance)));
    expect(looks.size).toBeGreaterThan(35);
    for (const key of ['hairStyle', 'beard', 'hat', 'trim'] as const) expect(new Set(people.map((n) => n.appearance[key])).size).toBeGreaterThan(2);
    expect(people.some((n) => (n.appearance.grey ?? 0) > 0)).toBe(true);
  });

  it('settlers from a v2 save get their later looks on load, the same each time', async () => {
    const v = village({ settler: true });
    const { sim } = v;
    const n = v.n!;
    const { makeBundle, loadGame } = await import('../../src/sim/persistence');
    const exported = sim.world.tiles.exportChunks();
    const old = () => {
      const b = JSON.parse(JSON.stringify(makeBundle(sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
      const a = b.envelope.state.ext.settlement.npcs[n.id].appearance;
      for (const k of ['beard', 'hat', 'hatColor', 'trim', 'grey']) delete a[k];
      a.hairStyle = 1;
      b.envelope.version = 2;
      b.envelope.checksum = checksum(JSON.stringify(b.envelope.state));
      return b;
    };
    const load = () => {
      const r = loadGame(old().envelope, sim.ctx.content);
      expect(r.ok).toBe(true);
      return (r.state!.ext.settlement as SettlementState).npcs[n.id]!.appearance;
    };
    const a = load();
    expect(a.hairStyle).toBe(1); // kept
    expect(a.trim).toMatch(/^#[0-9a-f]{6}$/);
    expect(a.beard).toBeGreaterThanOrEqual(0);
    expect(a.hat).toBeGreaterThanOrEqual(0);
    expect(load()).toEqual(a);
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
