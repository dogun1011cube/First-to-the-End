/**
 * Power and machines: generators, poles and consumers form networks; a burner generator burns fuel
 * only under load and powers an electric furnace that smelts from a touching chest into it; supply
 * below demand slows machines proportionally; poles link distant machines; solar panels follow the
 * sun and need open sky; an auto crafter keeps working across a save/load round trip.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer } from '../helpers';
import type { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { DAY } from '../../src/sim/state';
import { Transaction, countItem, getInventory } from '../../src/sim/actor/inventory';
import { placeObject, removeObject } from '../../src/sim/world/objects';
import { networkOf, powerLinks } from '../../src/sim/industry/power';
import { FUSE_RESET } from '../../src/sim/industry/overload';
import { POWER_HISTORY, factoryStats, recentProduction } from '../../src/sim/industry/stats';
import { primaryFaction } from '../../src/sim/research/research';
import { META_PLACED } from '../../src/sim/world/constants';
import { Simulation as Sim } from '../../src/sim/sim';

/** Flat stone floor with open sky over [x0, x0 + w); returns the row objects stand on. */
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

function setup(): { sim: Simulation; p: PlayerState; x: number; gy: number; put: (def: string, dx: number) => ObjectState; fill: (o: ObjectState, items: Record<string, number>) => void; has: (o: ObjectState, item: string) => number } {
  const sim = makeSim();
  const p = makePlayer(sim);
  sim.advance(0.5);
  const x = Math.floor(p.location.x) + 3;
  const gy = flatGround(sim, x - 2, 30);
  p.location.y = gy + 1;
  const put = (def: string, dx: number) => placeObject(sim.ctx, sim.ctx.content.object(def), x + dx, gy, p.id);
  const fill = (o: ObjectState, items: Record<string, number>) => {
    const tx = new Transaction(sim.ctx);
    for (const [k, n] of Object.entries(items)) tx.addItem(o.inventoryId!, k, n);
    expect(tx.commit().ok).toBe(true);
  };
  const has = (o: ObjectState, item: string) => countItem(getInventory(sim.ctx, o.inventoryId!), item);
  return { sim, p, x, gy, put, fill, has };
}

const grant = (sim: Simulation, p: PlayerState, ...techs: string[]) => sim.state.factions[primaryFaction(p)]!.techs.push(...techs);

describe('power and machines', () => {
  it('a burner generator powers an electric furnace that smelts from a touching chest', () => {
    const { sim, p, put, fill, has } = setup();
    const gen = put('burner_generator', 0);
    const furnace = put('electric_furnace', 2);
    const chest = put('chest', 4);
    expect(networkOf(sim.ctx, gen.id)).toBe(networkOf(sim.ctx, furnace.id));
    fill(gen, { coal: 2 });
    fill(chest, { iron_ore: 6, coal: 3 });

    // Recipe choice is validated: the machine's station, then the player's research.
    expect(sim.command(p.id, { type: 'setRecipe', objectId: furnace.id, recipe: 'nails' }).error).toBe('wrong_machine');
    expect(sim.command(p.id, { type: 'setRecipe', objectId: furnace.id, recipe: 'iron_ingot' }).error).toBe('need_tech:iron_working');
    grant(sim, p, 'iron_working');
    expect(sim.command(p.id, { type: 'setRecipe', objectId: furnace.id, recipe: 'iron_ingot' }).ok).toBe(true);

    // Idle (no recipe yet) the generator did not burn anything.
    expect(has(gen, 'coal')).toBe(2);
    sim.advance(7);
    expect(has(chest, 'iron_ingot')).toBe(1);
    expect(has(chest, 'iron_ore')).toBe(4);
    expect(gen.state.running).toBe(true);
    expect(furnace.state.status).toBe('working');
    expect(networkOf(sim.ctx, furnace.id)!.satisfaction).toBe(1);
    expect(has(gen, 'coal')).toBe(1); // one coal in the burner, one left

    // Out of ore: the furnace stops and so does the generator's fuel use.
    sim.advance(20);
    expect(has(chest, 'iron_ingot')).toBe(3);
    expect(furnace.state.status).toBe('no_inputs');
    const burn = Number(gen.state.burn);
    sim.advance(5);
    expect(Number(gen.state.burn)).toBe(burn);
    expect(gen.state.running).toBe(false);
  });

  it('shares short supply proportionally and stops when the fuel runs out', () => {
    const { sim, p, put, fill, has } = setup();
    grant(sim, p, 'iron_working');
    // [generator][furnace a][chest][furnace b] [pole]: the pole joins b to the others.
    const gen = put('burner_generator', 0);
    const a = put('electric_furnace', 2);
    const chest = put('chest', 4);
    const b = put('electric_furnace', 6);
    expect(networkOf(sim.ctx, b.id)).not.toBe(networkOf(sim.ctx, a.id));
    put('power_pole', 8);
    expect(networkOf(sim.ctx, b.id)).toBe(networkOf(sim.ctx, a.id));
    fill(gen, { log: 1 }); // 12 kJ: 100 s at 120 W
    fill(chest, { iron_ore: 80, coal: 40 });
    for (const f of [a, b]) {
      p.location.x = f.x; // within reach of each machine
      expect(sim.command(p.id, { type: 'setRecipe', objectId: f.id, recipe: 'iron_ingot' }).ok).toBe(true);
    }
    sim.advance(2);
    const net = networkOf(sim.ctx, a.id)!;
    expect(net.demand).toBe(180);
    expect(net.satisfaction).toBeCloseTo(120 / 180, 5);
    // At 2/3 speed a batch (8 s at speed 1.5) takes 8 s per furnace: two ingots in a little over 8 s.
    const before = has(chest, 'iron_ingot');
    sim.advance(8.5);
    expect(has(chest, 'iron_ingot') - before).toBe(2);

    // The single log burns out after ~100 s at full load: then everything stops.
    sim.advance(100);
    const made = has(chest, 'iron_ingot');
    sim.advance(20);
    expect(has(chest, 'iron_ingot')).toBe(made);
    expect(networkOf(sim.ctx, a.id)!.capacity).toBe(0);
    expect(a.state.status).toBe('no_power');
    expect(gen.state.running).toBe(false);
    expect(made).toBeGreaterThan(18);
  });

  it('poles link distant machines; lamps light only while powered', () => {
    const { sim, put, fill } = setup();
    const gen = put('burner_generator', 0);
    const lamp = put('electric_lamp', 14);
    expect(networkOf(sim.ctx, lamp.id)).not.toBe(networkOf(sim.ctx, gen.id));
    expect(lamp.state.lit).toBe(false);
    const pole = put('power_pole', 7);
    expect(networkOf(sim.ctx, lamp.id)).toBe(networkOf(sim.ctx, gen.id));
    expect(powerLinks(sim.ctx).some(([a, b]) => [a, b].includes(pole.id) && [a, b].includes(lamp.id))).toBe(true);
    sim.advance(2);
    expect(lamp.state.lit).toBe(false); // no fuel yet
    fill(gen, { log: 1 });
    sim.advance(2);
    expect(lamp.state.lit).toBe(true);
    expect(gen.state.output).toBe(8); // the generator only makes what the lamp draws
    // Breaking the pole splits the network again.
    removeObject(sim.ctx, pole, 'test', { drop: false });
    sim.advance(2);
    expect(lamp.state.lit).toBe(false);
  });

  it('solar panels follow the sun and need open sky', () => {
    const { sim, x, gy, put } = setup();
    const panel = put('solar_panel', 0);
    const lamp = put('electric_lamp', 2);
    const setTime = (f: number) => { sim.state.meta.time = Math.floor(sim.state.meta.time / DAY) * DAY + DAY * f + DAY; };
    setTime(0.5);
    sim.advance(2);
    const net = networkOf(sim.ctx, panel.id)!;
    expect(net.capacity).toBeGreaterThan(0);
    expect(lamp.state.lit).toBe(true);
    setTime(0.0);
    sim.advance(2);
    expect(networkOf(sim.ctx, panel.id)!.capacity).toBe(0);
    expect(lamp.state.lit).toBe(false);
    // Noon again but roofed over.
    setTime(0.5);
    for (let dx = -1; dx <= 3; dx++) sim.world.tiles.setFg(x + dx, gy - 6, sim.world.reg.tid('stone'), META_PLACED);
    sim.advance(2);
    expect(networkOf(sim.ctx, panel.id)!.capacity).toBe(0);
  });

  it('an auto crafter turns logs into planks and resumes after a save/load round trip', async () => {
    const { sim, p, put, fill, has } = setup();
    const gen = put('burner_generator', 0);
    const crafter = put('auto_crafter', 2);
    const chest = put('chest', 4);
    fill(gen, { coal: 5 });
    fill(chest, { log: 6 });
    const recipe = sim.ctx.content.list('recipes').find((r) => r.outputs[0]?.item === 'plank' && r.inputs.length === 1 && r.inputs[0]!.item === 'log')!;
    expect(recipe).toBeTruthy();
    expect(sim.command(p.id, { type: 'setRecipe', objectId: crafter.id, recipe: recipe.id }).ok).toBe(true);
    sim.advance(recipe.time + 1.2);
    const planks = has(chest, 'plank');
    expect(planks).toBeGreaterThan(0);

    // Save mid-run, load into a fresh simulation, keep going.
    const { makeBundle, loadGame, validateChunks } = await import('../../src/sim/persistence');
    const exported = sim.world.tiles.exportChunks();
    const bundle = JSON.parse(JSON.stringify(makeBundle(sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
    const r = loadGame(bundle.envelope, sim.ctx.content);
    const chunks = validateChunks(bundle.chunks);
    expect(r.ok && chunks).toBeTruthy();
    if (!r.ok || !r.state || !chunks) return;
    const sim2 = new Sim(r.state, sim.ctx.content, { chunks });
    const c2 = sim2.state.objects[crafter.id]!;
    expect(c2.state.recipe).toBe(recipe.id);
    sim2.advance(recipe.time * 2 + 2);
    const chest2 = sim2.state.objects[chest.id]!;
    expect(countItem(getInventory(sim2.ctx, chest2.inventoryId!), 'plank')).toBeGreaterThan(planks);
  });
  it('priorities: short supply fills high first, shares within a priority and cuts low off', () => {
    const { sim, p, x, put, fill } = setup();
    grant(sim, p, 'iron_working');
    p.location.x = x + 6;
    // [generator][furnace a][chest][furnace b][chest][furnace c] with a pole joining them all.
    const gen = put('burner_generator', 0);
    const a = put('electric_furnace', 2);
    const c1 = put('chest', 4);
    const b = put('electric_furnace', 6);
    const c2 = put('chest', 8);
    const c = put('electric_furnace', 10);
    put('power_pole', 12);
    fill(gen, { coal: 30 });
    fill(c1, { iron_ore: 40, coal: 20 });
    fill(c2, { iron_ore: 40, coal: 20 });
    for (const f of [a, b, c]) expect(sim.command(p.id, { type: 'setRecipe', objectId: f.id, recipe: 'iron_ingot' }).ok).toBe(true);
    // All normal: 120 W over 270 W of demand, shared equally.
    sim.advance(3);
    const n = networkOf(sim.ctx, a.id)!;
    expect(networkOf(sim.ctx, c.id)).toBe(n);
    for (const f of [a, b, c]) expect(Number(f.state.supply)).toBeCloseTo(120 / 270, 2);
    // a high, c low: a gets its 90 W, b the 30 W left, c nothing.
    expect(sim.command(p.id, { type: 'setPriority', objectId: a.id, prio: 1 }).ok).toBe(true);
    expect(sim.command(p.id, { type: 'setPriority', objectId: c.id, prio: 3 }).ok).toBe(true);
    expect(sim.command(p.id, { type: 'setPriority', objectId: c.id, prio: 4 }).ok).toBe(false);
    expect(sim.command(p.id, { type: 'setPriority', objectId: gen.id, prio: 1 }).error).toBe('not_a_machine');
    const cProgress = () => Number(c.state.progress ?? 0);
    sim.advance(2);
    const c0 = cProgress();
    sim.advance(4);
    expect(Number(a.state.supply)).toBe(1);
    expect(Number(b.state.supply)).toBeCloseTo(30 / 90, 2);
    expect(Number(c.state.supply)).toBe(0);
    expect(c.state.status).toBe('no_power');
    expect(cProgress()).toBe(c0);
    expect(networkOf(sim.ctx, a.id)!.shed).toBe(1);
    expect(networkOf(sim.ctx, a.id)!.tiers![1]).toBe(1);
    // Back to normal: the priority leaves the object's state.
    expect(sim.command(p.id, { type: 'setPriority', objectId: a.id, prio: 2 }).ok).toBe(true);
    expect(a.state.prio).toBeUndefined();
    expect(c.state.prio).toBe(3);
  });

  it('the factory record samples supply and demand each second and counts what machines make', () => {
    const { sim, p, put, fill, has } = setup();
    grant(sim, p, 'iron_working');
    const gen = put('burner_generator', 0);
    const furnace = put('electric_furnace', 2);
    const chest = put('chest', 4);
    fill(gen, { coal: 3 });
    fill(chest, { iron_ore: 6, coal: 3 });
    expect(sim.command(p.id, { type: 'setRecipe', objectId: furnace.id, recipe: 'iron_ingot' }).ok).toBe(true);
    const start = factoryStats(sim.ctx).samples.length;
    sim.advance(20);
    const st = factoryStats(sim.ctx);
    // One sample per second (medium tier), newest last.
    expect(st.samples.length - start).toBeGreaterThanOrEqual(19);
    expect(st.samples.length - start).toBeLessThanOrEqual(21);
    const last = st.samples[st.samples.length - 1]!;
    const net = networkOf(sim.ctx, furnace.id)!;
    expect(last.demand).toBe(net.demand);
    expect(last.capacity).toBe(net.capacity);
    expect(last.served).toBeCloseTo(net.demand * net.satisfaction, 5);
    // Ingots made by the machine are counted; hand crafting is not.
    const made = has(chest, 'iron_ingot');
    expect(made).toBeGreaterThan(0);
    expect(st.totals.iron_ingot).toBe(made);
    const prod = recentProduction(sim.ctx);
    expect(prod[0]!.item).toBe('iron_ingot');
    expect(prod[0]!.count).toBe(made);
    // The record keeps five minutes and drops older samples.
    sim.advance(POWER_HISTORY + 30);
    expect(factoryStats(sim.ctx).samples.length).toBe(POWER_HISTORY);
    // It is a transient cache: not part of the save.
    expect(JSON.stringify(sim.state)).not.toContain('factoryStats');
  });
  it('overload heats generators until they trip; a fuse box cuts low priorities first', () => {
    const rig = () => {
      const r = setup();
      grant(r.sim, r.p, 'iron_working');
      r.p.location.x = r.x + 6;
      const gen = r.put('burner_generator', 0);
      const a = r.put('electric_furnace', 2);
      const c1 = r.put('chest', 4);
      const b = r.put('electric_furnace', 6);
      const c2 = r.put('chest', 8);
      const c = r.put('electric_furnace', 10);
      r.put('power_pole', 12);
      r.fill(gen, { coal: 60 });
      r.fill(c1, { iron_ore: 60, coal: 30 });
      r.fill(c2, { iron_ore: 60, coal: 30 });
      for (const f of [a, b, c]) expect(r.sim.command(r.p.id, { type: 'setRecipe', objectId: f.id, recipe: 'iron_ingot' }).ok).toBe(true);
      const notes: string[] = [];
      r.sim.ctx.events.on('notice', (e) => { notes.push(e.key); }, { name: 'test.notes' });
      return { ...r, gen, a, b, c, notes };
    };
    // 270 W wanted from a 120 W generator: it heats, warns, then trips and gives nothing.
    const { sim, gen, a, notes } = rig();
    sim.advance(20);
    expect(networkOf(sim.ctx, a.id)!.overload).toBeCloseTo(270 / 120, 2);
    expect(Number(gen.state.heat)).toBeGreaterThan(20);
    for (let i = 0; i < 80 && !gen.state.tripped; i++) sim.advance(1);
    expect(notes).toContain('msg.generatorHot');
    expect(notes).toContain('msg.generatorTripped');
    expect(gen.state.tripped).toBe(true);
    sim.advance(3);
    expect(gen.state.status).toBe('overheated');
    expect(networkOf(sim.ctx, a.id)!.capacity).toBe(0);
    expect(a.state.status).toBe('no_power');
    // It cools for about a minute (100 → 40 at 1 a second), then runs again.
    sim.advance(50);
    expect(gen.state.tripped).toBe(true);
    sim.advance(15);
    expect(gen.state.tripped).toBeUndefined();
    expect(gen.state.running).toBe(true);

    // With a fuse box set to cut normal and low, the fuse blows at once and only the high furnace runs.
    const r = rig();
    const box = r.put('fuse_box', 14);
    expect(networkOf(r.sim.ctx, box.id)).toBe(networkOf(r.sim.ctx, r.a.id));
    r.p.location.x = r.x + 3;
    expect(r.sim.command(r.p.id, { type: 'setPriority', objectId: r.a.id, prio: 1 }).ok).toBe(true);
    r.p.location.x = r.x + 12;
    expect(r.sim.command(r.p.id, { type: 'setPriority', objectId: r.c.id, prio: 3 }).ok).toBe(true);
    expect(r.sim.command(r.p.id, { type: 'setFuseCut', objectId: box.id, cut: 2 }).ok).toBe(true);
    expect(r.sim.command(r.p.id, { type: 'replaceFuse', objectId: box.id }).error).toBe('fuse_intact');
    r.sim.advance(3);
    expect(box.state.blown).toBe(true);
    expect(r.notes).toContain('msg.fuseBlown');
    expect(r.b.state.cutOff).toBe(true);
    expect(r.c.state.cutOff).toBe(true);
    expect(r.a.state.cutOff).toBeUndefined();
    const n = networkOf(r.sim.ctx, r.a.id)!;
    expect(n.demand).toBe(90);
    expect(n.cut).toBe(2);
    expect(n.overload).toBe(1);
    r.sim.advance(60);
    expect(r.gen.state.heat).toBeUndefined(); // never pushed past its rating
    expect(Number(r.a.state.supply)).toBe(1);
    // No fuse anywhere: it stays blown. A spare in the box goes in by itself — and blows again.
    expect(r.sim.command(r.p.id, { type: 'replaceFuse', objectId: box.id }).error).toBe('no_fuse');
    r.fill(box, { fuse: 2 });
    r.sim.advance(1);
    expect(box.state.blown).toBeUndefined(); // the spare went in
    r.sim.advance(1);
    expect(box.state.blown).toBe(true); // and blew again: the load is still too much
    expect(r.has(box, 'fuse')).toBe(1);
    // Low-only: the fuse cuts the low furnace, but high and normal (180 W) still overload the generator.
    expect(r.sim.command(r.p.id, { type: 'setFuseCut', objectId: box.id, cut: 3 }).ok).toBe(true);
    r.sim.advance(FUSE_RESET + 4);
    expect(r.has(box, 'fuse')).toBe(0);
    expect(r.c.state.cutOff).toBe(true);
    expect(r.b.state.cutOff).toBeUndefined();
    expect(networkOf(r.sim.ctx, r.a.id)!.overload).toBeCloseTo(180 / 120, 2);
    r.sim.advance(10);
    expect(Number(r.gen.state.heat)).toBeGreaterThan(0);
  });
  it('arc smelter, circuit factory and assembly plant run the late chain; rocket parts are machine-only', () => {
    const line = (machine: string, items: Record<string, number>) => {
      const r = setup();
      grant(r.sim, r.p, 'electronics', 'rocketry', 'automation_tech', 'industrialization', 'petrochemistry');
      r.p.location.x = r.x + 6;
      const gens = [0, 2, 4].map((dx) => r.put('burner_generator', dx));
      for (const g of gens) r.fill(g, { coal: 20 });
      const m = r.put(machine, 6);
      const w = r.sim.ctx.content.object(machine).size[0];
      const chest = r.put('chest', 6 + w);
      r.put('power_pole', 7 + w); // a wide machine's centre is too far to touch the last generator
      r.fill(chest, items);
      expect(networkOf(r.sim.ctx, m.id)).toBe(networkOf(r.sim.ctx, gens[0]!.id));
      return { ...r, m, chest };
    };
    const arc = line('arc_smelter', { quartz: 4, coal: 4 });
    expect(arc.sim.command(arc.p.id, { type: 'setRecipe', objectId: arc.m.id, recipe: 'silicon' }).ok).toBe(true);
    arc.sim.advance(36);
    expect(arc.has(arc.chest, 'silicon')).toBe(2);

    const fab = line('circuit_factory', { wire: 9, silicon: 3, plastic: 3 });
    expect(fab.sim.command(fab.p.id, { type: 'setRecipe', objectId: fab.m.id, recipe: 'iron_ingot' }).error).toBe('wrong_machine');
    expect(fab.sim.command(fab.p.id, { type: 'setRecipe', objectId: fab.m.id, recipe: 'circuit' }).ok).toBe(true);
    fab.sim.advance(16);
    expect(fab.has(fab.chest, 'circuit')).toBe(1); // 18 s at speed 1.25
    expect(networkOf(fab.sim.ctx, fab.m.id)!.overload).toBe(1);

    const plant = line('assembly_plant', { hull_plate: 2, processor: 1, rocket_fuel: 2, steel_frame: 1 });
    expect(plant.sim.command(plant.p.id, { type: 'setRecipe', objectId: plant.m.id, recipe: 'rocket_part' }).ok).toBe(true);
    plant.sim.advance(32);
    expect(plant.has(plant.chest, 'rocket_part')).toBe(1);
    // By hand, at an assembler, a rocket part cannot be made.
    const rp = plant.sim.ctx.content.maps.recipes.get('rocket_part')!;
    expect(rp.industrial).toBe(true);
  });
});
