/**
 * Logistics: conveyor belts carry real dropped items into the chest at their end, queue them when
 * blocked and drop them off an open end; inserters feed a machine from a chest and take only its
 * products back out; accumulators store spare power for the night (and fuel generators fill them);
 * items in transit survive a save/load round trip; players ride belts and flip them by hand.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer } from '../helpers';
import type { Simulation } from '../../src/sim/sim';
import type { DropState, ObjectState, PlayerState } from '../../src/sim/state';
import { DAY } from '../../src/sim/state';
import { Transaction, countItem, getInventory } from '../../src/sim/actor/inventory';
import { placeObject, removeObject } from '../../src/sim/world/objects';
import { spawnDrop } from '../../src/sim/world/drops';
import { networkOf } from '../../src/sim/industry/power';
import { BELT_GAP } from '../../src/sim/industry/logistics';
import { dronesOf, requestShort, requestsOf } from '../../src/sim/industry/drones';
import { planList } from '../../src/sim/settlement/construction';
import { processCommand } from '../../src/sim/commands';
import { META_PLACED } from '../../src/sim/world/constants';
import { primaryFaction } from '../../src/sim/research/research';
import { Simulation as Sim } from '../../src/sim/sim';

function flatGround(sim: Simulation, x0: number, w: number): number {
  const wd = sim.world;
  let gy = 150;
  while (!wd.solidAt(x0, gy + 1)) gy++;
  for (let x = x0 - 1; x <= x0 + w; x++) {
    for (let y = gy - 40; y <= gy; y++) { wd.tiles.setFg(x, y, 0, 0); wd.tiles.setLiquid(x, y, 0, 0); }
    wd.tiles.setFg(x, gy + 1, wd.reg.tid('stone'), META_PLACED);
  }
  return gy;
}

interface Rig {
  sim: Simulation;
  p: PlayerState;
  x: number;
  gy: number;
  put: (def: string, dx: number, dy?: number) => ObjectState;
  fill: (o: ObjectState, items: Record<string, number>) => void;
  has: (o: ObjectState, item: string) => number;
  away: () => void;
}

function setup(): Rig {
  const sim = makeSim();
  const p = makePlayer(sim);
  sim.advance(0.5);
  const x = Math.floor(p.location.x) + 3;
  const gy = flatGround(sim, x - 2, 40);
  p.location.y = gy + 1;
  const put = (def: string, dx: number, dy = 0) => placeObject(sim.ctx, sim.ctx.content.object(def), x + dx, gy + dy, p.id);
  const fill = (o: ObjectState, items: Record<string, number>) => {
    const tx = new Transaction(sim.ctx);
    for (const [k, n] of Object.entries(items)) tx.addItem(o.inventoryId!, k, n);
    expect(tx.commit().ok).toBe(true);
  };
  const has = (o: ObjectState, item: string) => countItem(getInventory(sim.ctx, o.inventoryId!), item);
  // Park the player out of touching range of everything on the line.
  const away = () => { p.location.x = x - 12; p.location.y = gy + 1; };
  return { sim, p, x, gy, put, fill, has, away };
}

const onBelt = (sim: Simulation, item: string, x: number, y: number): DropState =>
  spawnDrop(sim.ctx, { item, count: 1 }, x, y, { vx: 0, vy: 0 })!;

describe('logistics', () => {
  it('belts carry items into the chest at the end, queue them at a wall and drop them off an open end', () => {
    const { sim, p, x, gy, put, has, away } = setup();
    p.location.facing = 1;
    for (let i = 0; i < 5; i++) put('conveyor_belt', i);
    const chest = put('chest', 5);
    away();
    spawnDrop(sim.ctx, { item: 'log', count: 3 }, x + 0.5, gy, { vx: 0, vy: 0 });
    sim.advance(3);
    expect(has(chest, 'log')).toBe(3);
    expect(Object.values(sim.state.drops).filter((d) => d.stack.item === 'log')).toHaveLength(0);

    // A second line ending at a wall: items queue with spacing and stay separate.
    const { sim: s2, x: x2, gy: g2, put: put2, away: away2, p: p2 } = setup();
    p2.location.facing = 1;
    for (let i = 0; i < 5; i++) put2('conveyor_belt', i);
    // A natural rock wall (placed blocks would need support).
    s2.world.tiles.setFg(x2 + 5, g2 - 1, s2.world.reg.tid('stone'), 0);
    s2.world.tiles.setFg(x2 + 5, g2, s2.world.reg.tid('stone'), 0);
    away2();
    const items = ['log', 'stone', 'coal', 'plank'];
    items.forEach((it, i) => onBelt(s2, it, x2 + 0.5 + i * 0.7, g2));
    s2.advance(4);
    const queue = Object.values(s2.state.drops).filter((d) => items.includes(d.stack.item) && Math.abs(d.y - g2) < 0.05 && d.x > x2 - 1 && d.x < x2 + 6).sort((a, b) => a.x - b.x);
    expect(queue).toHaveLength(4);
    expect(queue[3]!.x).toBeLessThanOrEqual(x2 + 5 - 0.27);
    for (let i = 1; i < queue.length; i++) expect(queue[i]!.x - queue[i - 1]!.x).toBeGreaterThanOrEqual(BELT_GAP - 1e-6);
    expect(queue.every((d) => d.y === g2)).toBe(true);

    // An open end: the item falls off onto the floor beyond the belt.
    const { sim: s3, x: x3, gy: g3, put: put3, away: away3, p: p3 } = setup();
    p3.location.facing = 1;
    for (let i = 0; i < 3; i++) put3('conveyor_belt', i);
    away3();
    const d = onBelt(s3, 'stone', x3 + 0.5, g3);
    s3.advance(3);
    expect(s3.state.drops[d.id]!.x).toBeGreaterThan(x3 + 3);
    expect(s3.state.drops[d.id]!.y).toBeCloseTo(g3 + 1, 3);
  });

  it('ramp belts lift items one row onto the belt beyond, and only climb the way they face', () => {
    const { sim, p, x, gy, put, has, away } = setup();
    p.location.facing = 1;
    for (let i = 0; i < 3; i++) put('conveyor_belt', i);
    const ramp = put('ramp_belt', 3, -1);
    for (const dx of [4, 5, 6]) sim.world.tiles.setFg(x + dx, gy, sim.world.reg.tid('stone'), 0);
    put('conveyor_belt', 4, -1);
    const chest = put('chest', 5, -1);
    away();
    const ids = ['log', 'log', 'log'].map((it, i) => onBelt(sim, it, x + 0.5 + i * 0.7, gy).id);
    let climbed = false;
    for (let t = 0; t < 60; t++) {
      sim.advance(0.1);
      for (const id of ids) {
        const d = sim.state.drops[id];
        if (d && d.y === gy - 1 && d.x > x + 3 && d.x < x + 4) climbed = true;
      }
    }
    expect(climbed).toBe(true);
    expect(has(chest, 'log')).toBe(3);

    // Turned around, the ramp's low end no longer meets the belt: items wait at the belt's end.
    p.location.x = x + 2;
    expect(sim.command(p.id, { type: 'rotate', objectId: ramp.id }).ok).toBe(true);
    away();
    const d = onBelt(sim, 'stone', x + 0.5, gy);
    sim.advance(3);
    expect(sim.state.drops[d.id]!.y).toBe(gy);
    expect(sim.state.drops[d.id]!.x).toBeLessThanOrEqual(x + 3 - 0.27);
  });

  it('sorter belts drop the chosen item into the chest or onto the belt below; the rest ride on', () => {
    const { sim, p, x, gy, put, has, away } = setup();
    p.location.facing = 1;
    const row = -2;
    // The line runs on blocks two rows up; the sorter (which needs no floor) sits over a chest.
    for (const [dx, dy] of [[0, -1], [1, -1], [4, -1], [4, 0], [5, 0], [6, 0]]) sim.world.tiles.setFg(x + dx!, gy + dy!, sim.world.reg.tid('stone'), 0);
    const below = put('chest', 2);
    put('conveyor_belt', 0, row);
    put('conveyor_belt', 1, row);
    const sorter = put('sorter_belt', 2, row);
    put('conveyor_belt', 3, row);
    put('conveyor_belt', 4, row);
    const end = put('chest', 5, -1);
    p.location.x = x + 2;
    expect(sim.command(p.id, { type: 'setFilter', objectId: sorter.id, item: 'stone' }).ok).toBe(true);
    expect(sim.command(p.id, { type: 'setFilter', objectId: end.id, item: 'stone' }).error).toBe('not_a_machine');
    away();
    ['log', 'stone', 'log', 'stone', 'coal'].forEach((it, i) => onBelt(sim, it, x + 0.4 + i * 0.6, gy + row));
    sim.advance(5);
    expect(has(below, 'stone')).toBe(2);
    expect(has(below, 'log') + has(below, 'coal')).toBe(0);
    expect(has(end, 'log')).toBe(2);
    expect(has(end, 'coal')).toBe(1);
    expect(has(end, 'stone')).toBe(0);

    // Nothing below to take it: the chosen item waits in the middle and holds the line.
    removeObject(sim.ctx, below, 'test', { drop: false });
    const st = onBelt(sim, 'stone', x + 1.2, gy + row);
    const lg = onBelt(sim, 'log', x + 0.5, gy + row);
    sim.advance(3);
    expect(sim.state.drops[st.id]!.x).toBeCloseTo(x + 2.5, 3);
    expect(sorter.state.status).toBe('blocked');
    expect(sim.state.drops[lg.id]!.x).toBeLessThan(x + 2.5);
    // A belt below takes it instead.
    put('conveyor_belt', 2, row + 1);
    sim.advance(0.3);
    expect(sim.state.drops[st.id]!.y).toBe(gy + row + 1);
    sim.advance(3);
    expect(has(end, 'log')).toBe(3);
  });

  it('a merger belt takes a side line in only where the main line has a gap', () => {
    const { sim, x, gy, put, has, away, p } = setup();
    p.location.facing = 1;
    // Main line on the floor: x … x+6 into a chest; a side line one row up (resting on the main
    // belts) ends just before the merger at x+3.
    for (let i = 0; i < 7; i++) if (i !== 3) put('conveyor_belt', i);
    put('merger_belt', 3);
    const chest = put('chest', 7);
    for (const dx of [0, 1, 2]) put('conveyor_belt', dx, -1);
    away();
    // A dense main line and a side line of coal.
    const main = ['log', 'log', 'log', 'log', 'log', 'log'].map((it, i) => onBelt(sim, it, x + 0.3 + i * BELT_GAP, gy));
    const side = ['coal', 'coal', 'coal'].map((it, i) => onBelt(sim, it, x + 0.4 + i * 0.6, gy - 1));
    let minGap = Infinity;
    for (let t = 0; t < 80; t++) {
      sim.advance(0.1);
      const onMain = Object.values(sim.state.drops).filter((d) => d.y === gy && d.x > x && d.x < x + 7).sort((a, b) => a.x - b.x);
      for (let i = 1; i < onMain.length; i++) minGap = Math.min(minGap, onMain[i]!.x - onMain[i - 1]!.x);
    }
    expect(main.every((d) => !sim.state.drops[d.id])).toBe(true);
    expect(side.every((d) => !sim.state.drops[d.id])).toBe(true);
    expect(has(chest, 'log')).toBe(6);
    expect(has(chest, 'coal')).toBe(3);
    // Items joined without crowding (the merge waits for room).
    expect(minGap).toBeGreaterThanOrEqual(BELT_GAP - 0.05);
  });

  it('belt items are not pulled toward a nearby player, only picked up by touch', () => {
    const { sim, p, x, gy, put } = setup();
    p.location.facing = 1;
    for (let i = 0; i < 6; i++) put('conveyor_belt', i);
    sim.world.tiles.setFg(x + 6, gy - 1, sim.world.reg.tid('stone'), 0); // hold items at the end
    sim.world.tiles.setFg(x + 6, gy, sim.world.reg.tid('stone'), 0);
    // Two tiles behind the start of the belt: well inside the magnet range of a loose drop.
    p.location.x = x - 1.5;
    p.location.y = gy + 1;
    const d = onBelt(sim, 'coal', x + 0.5, gy);
    sim.advance(0.5);
    expect(sim.state.drops[d.id]).toBeDefined();
    expect(sim.state.drops[d.id]!.x).toBeGreaterThan(x + 1);
    sim.advance(3);
    expect(sim.state.drops[d.id]).toBeDefined();
    expect(countItem(getInventory(sim.ctx, p.inventoryId), 'coal')).toBe(0);
    // Walk up to the waiting item: touching it picks it up.
    p.location.x = sim.state.drops[d.id]!.x;
    sim.advance(0.5);
    expect(sim.state.drops[d.id]).toBeUndefined();
    expect(countItem(getInventory(sim.ctx, p.inventoryId), 'coal')).toBe(1);
  });

  it('inserters feed an auto crafter from a chest over a belt and carry only its products away', () => {
    const { sim, p, x, gy, put, fill, has, away } = setup();
    p.location.facing = 1;
    const chestA = put('chest', 0);
    const ins1 = put('inserter', 2);
    for (let i = 3; i <= 5; i++) put('conveyor_belt', i);
    const crafter = put('auto_crafter', 6);
    const ins2 = put('inserter', 8);
    put('conveyor_belt', 9);
    const chestC = put('chest', 10);
    put('power_pole', 9, -1);
    const gen = put('burner_generator', 15);
    fill(chestA, { log: 10 });
    fill(gen, { coal: 6 });
    const recipe = sim.ctx.content.list('recipes').find((r) => r.outputs[0]?.item === 'plank' && r.inputs.length === 1 && r.inputs[0]!.item === 'log')!;
    p.location.x = x + 7.5;
    expect(sim.command(p.id, { type: 'setRecipe', objectId: crafter.id, recipe: recipe.id }).ok).toBe(true);
    away();
    expect(networkOf(sim.ctx, ins1.id)?.id).toBe(networkOf(sim.ctx, gen.id)?.id);
    expect(networkOf(sim.ctx, ins2.id)?.id).toBe(networkOf(sim.ctx, crafter.id)?.id);
    sim.advance(70);
    const planks = has(chestC, 'plank');
    expect(has(chestA, 'log')).toBe(0);
    expect(planks).toBeGreaterThanOrEqual(30);
    // Nothing is lost: planks anywhere + 4 per log still around = 40.
    const dropped = Object.values(sim.state.drops).reduce((n, d) => n + (d.stack.item === 'plank' ? d.stack.count : 0), 0);
    const logsLeft = has(crafter, 'log') + Object.values(sim.state.drops).reduce((n, d) => n + (d.stack.item === 'log' ? d.stack.count : 0), 0);
    expect(planks + has(crafter, 'plank') + dropped + logsLeft * 4).toBe(40);
    // The output inserter never pulls logs back out of the crafter.
    expect(has(chestC, 'log')).toBe(0);
    expect(['empty', 'working', 'blocked']).toContain(String(ins1.state.status));
  });

  it('an inserter respects its filter, needs power and can be reversed', () => {
    const { sim, p, put, fill, has } = setup();
    p.location.facing = 1;
    const a = put('chest', 0);
    const ins = put('inserter', 2);
    const b = put('chest', 3);
    fill(a, { log: 3, stone: 3 });
    p.location.x = ins.x + 0.5;
    expect(sim.command(p.id, { type: 'setFilter', objectId: ins.id, item: 'stone' }).ok).toBe(true);
    sim.advance(4);
    expect(has(b, 'stone')).toBe(0); // no power yet
    expect(ins.state.powered).toBe(false);
    // Power over a pole from a generator that touches neither chest (it would burn the logs).
    put('power_pole', 2, -1);
    const gen = put('burner_generator', 9);
    fill(gen, { coal: 2 });
    sim.advance(5);
    expect(has(b, 'stone')).toBe(3);
    expect(has(b, 'log')).toBe(0);
    expect(ins.state.status).toBe('empty');
    // Clear the filter and reverse it: it now moves everything back from b to a.
    expect(sim.command(p.id, { type: 'setFilter', objectId: ins.id }).ok).toBe(true);
    expect(sim.command(p.id, { type: 'rotate', objectId: ins.id }).ok).toBe(true);
    sim.advance(5);
    expect(has(a, 'stone')).toBe(3);
    expect(has(a, 'log')).toBe(3);
  });

  it('accumulators bank solar power for the night, and fuel generators fill them', () => {
    const { sim, put } = setup();
    const panel = put('solar_panel', 0);
    const bat = put('accumulator', 2);
    const lamp = put('electric_lamp', 4);
    const setTime = (f: number) => { sim.state.meta.time = Math.floor(sim.state.meta.time / DAY) * DAY + DAY * f + DAY; };
    setTime(0.5);
    sim.advance(20);
    const charged = Number(bat.state.charge);
    expect(charged).toBeGreaterThan(0);
    expect(networkOf(sim.ctx, panel.id)!.storeMax).toBe(30000);
    setTime(0.0);
    sim.advance(5);
    expect(lamp.state.lit).toBe(true);
    expect(Number(bat.state.flow)).toBeLessThan(0);
    expect(Number(bat.state.charge)).toBeLessThan(charged);
    expect(charged - Number(bat.state.charge)).toBeCloseTo(8 * 5, -1);
    // Run it flat: the lamp goes out.
    bat.state.charge = 10;
    sim.advance(3);
    expect(lamp.state.lit).toBe(false);

    // A fuel generator with nothing else to power spins up to charge a battery.
    const r = setup();
    const gen = r.put('burner_generator', 0);
    const b2 = r.put('accumulator', 2);
    r.fill(gen, { coal: 3 });
    r.sim.advance(6);
    expect(Number(b2.state.charge)).toBeGreaterThan(400);
    expect(gen.state.running).toBe(true);
  });

  it('items in transit keep moving after a save/load round trip, and belts keep their direction', async () => {
    const { sim, p, x, gy, put, away } = setup();
    p.location.facing = -1;
    const belts = [0, 1, 2, 3, 4, 5].map((i) => put('conveyor_belt', i));
    expect(belts.every((b) => b.state.dir === -1)).toBe(true);
    const chest = put('chest', -2);
    away();
    p.location.x = x + 20;
    onBelt(sim, 'log', x + 5.5, gy);
    sim.advance(0.8);
    const { makeBundle, loadGame, validateChunks } = await import('../../src/sim/persistence');
    const exported = sim.world.tiles.exportChunks();
    const bundle = JSON.parse(JSON.stringify(makeBundle(sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
    const r = loadGame(bundle.envelope, sim.ctx.content);
    const chunks = validateChunks(bundle.chunks);
    expect(r.ok && chunks).toBeTruthy();
    if (!r.ok || !r.state || !chunks) return;
    const sim2 = new Sim(r.state, sim.ctx.content, { chunks });
    expect(sim2.state.objects[belts[0]!.id]!.state.dir).toBe(-1);
    sim2.advance(4);
    const c2 = sim2.state.objects[chest.id]!;
    expect(countItem(getInventory(sim2.ctx, c2.inventoryId!), 'log')).toBe(1);
  });

  it('drones fly items from provider chests to a requester within range, and keep every item', async () => {
    const r = setup();
    const { sim, p, x, put, fill, has } = r;
    const gen = put('burner_generator', 0);
    const port = put('drone_port', 2);
    const prov = put('chest', 5);
    const req = put('chest', 9);
    const far = put('chest', -1, -30); // a chest in the sky, out of reach for commands but in range
    fill(gen, { coal: 30 });
    fill(prov, { iron_ore: 30, log: 4 });
    expect(dronesOf(sim.ctx, port)).toHaveLength(4);
    p.location.x = x + 6;
    // Commands: only plain chests, sensible requests.
    expect(sim.command(p.id, { type: 'setLogistics', objectId: prov.id, mode: 'provide' }).ok).toBe(true);
    expect(sim.command(p.id, { type: 'setLogistics', objectId: req.id, mode: 'request', item: 'iron_ore', count: 25 }).ok).toBe(true);
    expect(sim.command(p.id, { type: 'setLogistics', objectId: req.id, mode: 'request', item: 'no_such_item', count: 5 }).ok).toBe(false);
    expect(sim.command(p.id, { type: 'setLogistics', objectId: gen.id, mode: 'provide' }).error).toBe('not_a_chest');
    expect(requestShort(sim.ctx, req, 'iron_ore')).toBe(25);
    sim.advance(1.2);
    // Jobs are out: the request counts what is on its way, so no more drones go than needed.
    expect(requestShort(sim.ctx, req, 'iron_ore')).toBe(0);
    expect(port.state.busy).toBe(true);
    sim.advance(20);
    expect(has(req, 'iron_ore')).toBe(25);
    expect(has(prov, 'iron_ore')).toBe(5);
    expect(has(prov, 'log')).toBe(4);
    const home = { x: port.x + 1, y: port.y - 0.5 };
    expect(dronesOf(sim.ctx, port).every((d) => d.s === 'idle' && Math.abs(d.x - home.x) < 0.01 && Math.abs(d.y - home.y) < 0.01)).toBe(true);
    expect(dronesOf(sim.ctx, port).every((d) => !getInventory(sim.ctx, d.inv).slots[0])).toBe(true);
    expect(port.state.busy).toBe(false);
    // More wanted than there is: the rest comes; then nothing to do and no power asked for.
    expect(sim.command(p.id, { type: 'setLogistics', objectId: req.id, mode: 'request', item: 'iron_ore', count: 40 }).ok).toBe(true);
    sim.advance(15);
    expect(has(req, 'iron_ore')).toBe(30);
    expect(has(prov, 'iron_ore')).toBe(0);
    expect(networkOf(sim.ctx, port.id)!.demand).toBe(0);
    // A provider in the sky is still within range: drones fetch from it too.
    fill(far, { iron_ore: 6 });
    far.state.logi = 'provide';
    sim.advance(15);
    expect(has(req, 'iron_ore')).toBe(36);
    expect(has(far, 'iron_ore')).toBe(0);

    // Mid-flight save: the drones carry on after loading, holding what they held.
    fill(prov, { iron_ore: 4 });
    sim.advance(1.5);
    const carrying = () => dronesOf(sim.ctx, port).reduce((n, d) => n + countItem(getInventory(sim.ctx, d.inv), 'iron_ore'), 0);
    const { makeBundle, loadGame, validateChunks } = await import('../../src/sim/persistence');
    const exported = sim.world.tiles.exportChunks();
    const bundle = JSON.parse(JSON.stringify(makeBundle(sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
    const lr = loadGame(bundle.envelope, sim.ctx.content);
    const chunks = validateChunks(bundle.chunks);
    expect(lr.ok && chunks).toBeTruthy();
    if (!lr.ok || !lr.state || !chunks) return;
    const sim2 = new Sim(lr.state, sim.ctx.content, { chunks });
    expect(dronesOf(sim2.ctx, sim2.state.objects[port.id]!).length).toBe(4);
    void carrying;
    sim2.advance(15);
    expect(countItem(getInventory(sim2.ctx, sim2.state.objects[req.id]!.inventoryId!), 'iron_ore')).toBe(40);

    // Taking the port away mid-flight drops what the drones hold.
    fill(prov, { iron_ore: 10 });
    expect(sim.command(p.id, { type: 'setLogistics', objectId: req.id, mode: 'request', item: 'iron_ore', count: 50 }).ok).toBe(true);
    sim.advance(3);
    const held = carrying();
    const dropsBefore = Object.values(sim.state.drops).filter((d) => d.stack.item === 'iron_ore').reduce((n, d) => n + d.stack.count, 0);
    removeObject(sim.ctx, port, 'test', { drop: false });
    const dropsAfter = Object.values(sim.state.drops).filter((d) => d.stack.item === 'iron_ore').reduce((n, d) => n + d.stack.count, 0);
    expect(dropsAfter - dropsBefore).toBe(held);
    expect(has(prov, 'iron_ore') + has(req, 'iron_ore') + held).toBe(14 + 36);
  });

  it('drones hover without power and do not take jobs from out of range', () => {
    const { sim, p, x, put, fill, has } = setup();
    const port = put('drone_port', 2);
    const prov = put('chest', 5);
    const req = put('chest', 9);
    fill(prov, { log: 10 });
    p.location.x = x + 6;
    sim.command(p.id, { type: 'setLogistics', objectId: prov.id, mode: 'provide' });
    sim.command(p.id, { type: 'setLogistics', objectId: req.id, mode: 'request', item: 'log', count: 5 });
    sim.advance(5);
    // No power: a drone has the job but has not moved.
    const d = dronesOf(sim.ctx, port).find((dr) => dr.s !== 'idle')!;
    expect(d.s).toBe('pickup');
    expect(d.x).toBeCloseTo(port.x + 1, 5);
    expect(has(req, 'log')).toBe(0);
    // A requester beyond the port's 40 tiles is never served.
    const r2 = setup();
    const port2 = r2.put('drone_port', 2);
    const gen2 = r2.put('burner_generator', 0);
    r2.fill(gen2, { coal: 10 });
    const near = r2.put('chest', 5);
    const farReq = r2.put('chest', 5, -45);
    r2.fill(near, { log: 10 });
    near.state.logi = 'provide';
    farReq.state.logi = 'request'; farReq.state.reqItem = 'log'; farReq.state.reqCount = 5;
    r2.sim.advance(10);
    expect(r2.has(farReq, 'log')).toBe(0);
    expect(dronesOf(r2.sim.ctx, port2).every((dr) => dr.s === 'idle')).toBe(true);
  });

  it('a requester asks for several items; old single requests still load', () => {
    const { sim, p, x, put, fill, has } = setup();
    const gen = put('burner_generator', 0);
    put('drone_port', 2);
    const prov = put('chest', 5);
    const req = put('chest', 9);
    fill(gen, { coal: 30 });
    fill(prov, { iron_ore: 20, log: 10, stone: 10, coal: 5, plank: 5 });
    p.location.x = x + 6;
    const set = (o: ObjectState, mode: string, item?: string, count?: number) => sim.command(p.id, { type: 'setLogistics', objectId: o.id, mode, ...(item ? { item, count } : {}) });
    expect(set(prov, 'provide').ok).toBe(true);
    expect(set(req, 'request', 'iron_ore', 6).ok).toBe(true);
    expect(set(req, 'request', 'log', 3).ok).toBe(true);
    expect(set(req, 'request', 'iron_ore', 8).ok).toBe(true); // changes the count, adds nothing
    expect(requestsOf(req)).toEqual([{ item: 'iron_ore', count: 8 }, { item: 'log', count: 3 }]);
    expect(set(req, 'request', 'stone', 2).ok).toBe(true);
    expect(set(req, 'request', 'coal', 1).ok).toBe(true);
    expect(set(req, 'request', 'plank', 1).error).toBe('too_many_requests');
    expect(set(req, 'unrequest', 'coal').ok).toBe(true);
    expect(requestsOf(req).map((q) => q.item)).toEqual(['iron_ore', 'log', 'stone']);
    sim.advance(25);
    expect([has(req, 'iron_ore'), has(req, 'log'), has(req, 'stone'), has(req, 'coal')]).toEqual([8, 3, 2, 0]);
    // Switching to provider and back starts clean; asking with no item keeps the chest a requester.
    expect(set(req, 'provide').ok).toBe(true);
    expect(requestsOf(req)).toEqual([]);
    expect(set(req, 'request').ok).toBe(true);
    expect(req.state.logi).toBe('request');
    // A chest saved with the old single request reads as a one-item list and is rewritten on change.
    const old = put('chest', 12);
    old.state.logi = 'request'; old.state.reqItem = 'log'; old.state.reqCount = 4;
    expect(requestsOf(old)).toEqual([{ item: 'log', count: 4 }]);
    sim.advance(10);
    expect(has(old, 'log')).toBe(4);
    p.location.x = x + 10;
    expect(set(old, 'request', 'plank', 2).ok).toBe(true);
    expect(old.state.reqItem).toBeUndefined();
    expect(old.state.req).toBe('log=4;plank=2');
  });

  it('drones build and take down construction plans, fetching materials from providers', () => {
    const { sim, p, x, gy, put, fill, has } = setup();
    const ctx = sim.ctx;
    const w = sim.world;
    const gen = put('burner_generator', 0);
    const port = put('drone_port', 2);
    const prov = put('chest', 5);
    fill(gen, { coal: 40 });
    fill(prov, { stone: 2, chair: 1 });
    p.location.x = x + 6;
    expect(sim.command(p.id, { type: 'setLogistics', objectId: prov.id, mode: 'provide' }).ok).toBe(true);
    // A rock pillar to take down, two stone blocks and a chair to build.
    const stone = w.reg.tid('stone');
    w.tiles.setFg(x + 14, gy, stone, 0);
    w.tiles.setFg(x + 14, gy - 1, stone, 0);
    const plan = (item: string, tx: number, ty: number) => processCommand(ctx, p.id, { type: 'planPlace', item, x: tx + 0.5, y: ty + 0.5 });
    const mark = (tx: number, ty: number) => processCommand(ctx, p.id, { type: 'planRemove', x: tx + 0.5, y: ty + 0.5 });
    expect(mark(x + 14, gy).ok).toBe(true);
    expect(mark(x + 14, gy - 1).ok).toBe(true);
    expect(plan('stone', x + 17, gy).ok).toBe(true);
    expect(plan('stone', x + 17, gy - 1).ok).toBe(true); // sits on the first: built bottom-up
    expect(plan('chair', x + 19, gy).ok).toBe(true);
    expect(plan('stone', x + 21, gy).ok).toBe(true);
    // Only one chair in the provider: the second chair plan waits for material.
    expect(plan('chair', x + 23, gy).ok).toBe(true);
    const broken: number[] = [];
    ctx.events.on('tile.broken', (e) => { if (e.x === w.wrap(x + 14)) broken.push(e.y); }, { name: 'test.broken' });
    for (let i = 0; i < 120 && planList(ctx).length > 1; i++) sim.advance(0.5);
    expect(broken).toEqual([gy - 1, gy]); // from the top down
    expect(w.tiles.fg(x + 14, gy)).toBe(0);
    // What came down went into the provider, so there was stone for all three blocks.
    for (const [tx, ty] of [[17, gy], [17, gy - 1], [21, gy]] as const) expect(w.reg.tiles[w.tiles.fg(x + tx, ty)]!.id).toBe('stone');
    expect(Object.values(ctx.state.objects).some((o) => o.def === 'chair' && o.x === w.wrap(x + 19))).toBe(true);
    expect(planList(ctx).map((pl) => pl.x)).toEqual([w.wrap(x + 23)]);
    expect(Number(port.state.built)).toBe(6);
    sim.advance(10);
    expect(has(prov, 'stone')).toBe(1);
    expect(has(prov, 'chair')).toBe(0);
    // A chair turns up in the provider: the waiting plan gets built.
    fill(prov, { chair: 1 });
    for (let i = 0; i < 60 && planList(ctx).length; i++) sim.advance(0.5);
    expect(planList(ctx)).toHaveLength(0);
    sim.advance(10);
    expect(dronesOf(ctx, port).every((d) => d.s === 'idle' && !getInventory(ctx, d.inv).slots[0])).toBe(true);
  });

  it('players ride belts and flip them with a right click', () => {
    const { sim, p, x, gy, put } = setup();
    p.location.facing = 1;
    for (let i = 0; i < 8; i++) put('conveyor_belt', i);
    p.location.x = x + 1.5;
    p.location.y = gy;
    sim.advance(1);
    expect(p.location.x).toBeGreaterThan(x + 1.5 + 1.8);
    const before = p.location.x;
    const tx = Math.floor(before);
    expect(sim.command(p.id, { type: 'interact', x: tx + 0.5, y: gy + 0.5 }).ok).toBe(true);
    expect(sim.state.objects[Object.values(sim.state.objects).find((o) => o.def === 'conveyor_belt' && o.x === tx)!.id]!.state.dir).toBe(-1);
    // Research gates the recipes (not the objects): belts need mechanics.
    const f = sim.state.factions[primaryFaction(p)]!;
    expect(f.techs.includes('mechanics')).toBe(false);
  });
});
