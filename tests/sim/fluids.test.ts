/**
 * Liquid networks: powered pumps draw from the world into pipes and tanks, outlets let it back out,
 * sprinklers water crops, and liquid is moved (never made) — including when a pipe is taken away.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer } from '../helpers';
import type { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { Transaction, countItem, getInventory } from '../../src/sim/actor/inventory';
import { placeObject, removeObject } from '../../src/sim/world/objects';
import { fluidNetworkOf, fluidNetworks, machineLiquid, sprinklerWaters, updateFluids } from '../../src/sim/industry/fluids';
import { oilFields, oilRichness } from '../../src/sim/world/oil';
import { FUEL_JOULES, fuelValue, networkOf } from '../../src/sim/industry/power';
import { LIQ_FULL, LIQ_LAVA, LIQ_OIL, LIQ_WATER, META_PLACED } from '../../src/sim/world/constants';
import { Simulation as Sim } from '../../src/sim/sim';
import { primaryFaction } from '../../src/sim/research/research';

interface Rig {
  sim: Simulation;
  p: PlayerState;
  x: number;
  gy: number;
  put: (def: string, dx: number, dy?: number) => ObjectState;
  stone: (dx: number, dy: number) => void;
  water: (dx: number, dy: number, amount?: number, type?: number) => void;
  /** Liquid of one kind lying in the world around the rig. */
  worldLiquid: (type?: number) => number;
}

/** Flat stone floor with open sky (at column `at`, or beside the player); returns the row objects stand on. */
function setup(at?: (sim: Simulation) => number): Rig {
  const sim = makeSim();
  const p = makePlayer(sim);
  sim.advance(0.5);
  const x = at ? at(sim) : Math.floor(p.location.x) + 6;
  const wd = sim.world;
  let gy = 150;
  while (!wd.solidAt(x, gy + 1)) gy++;
  for (let xx = x - 10; xx <= x + 24; xx++) {
    for (let y = gy - 40; y <= gy; y++) { wd.tiles.setFg(xx, y, 0, 0); wd.tiles.setLiquid(xx, y, 0, 0); }
    wd.tiles.setFg(xx, gy + 1, wd.reg.tid('stone'), META_PLACED);
    // Natural rock under the floor, so the placed row is held up wherever the rig stands.
    for (let y = gy + 2; y <= gy + 4; y++) wd.tiles.setFg(xx, y, wd.reg.tid('stone'), 0);
  }
  p.location.x = x - 8;
  p.location.y = gy + 1;
  const put = (def: string, dx: number, dy = 0) => placeObject(sim.ctx, sim.ctx.content.object(def), x + dx, gy + dy, p.id);
  const stone = (dx: number, dy: number) => wd.tiles.setFg(x + dx, gy + dy, wd.reg.tid('stone'), META_PLACED);
  const water = (dx: number, dy: number, amount = LIQ_FULL, type = LIQ_WATER) => wd.tiles.setLiquid(x + dx, gy + dy, amount, type);
  const worldLiquid = (type = LIQ_WATER) => {
    let n = 0;
    for (let xx = x - 10; xx <= x + 24; xx++) for (let y = gy - 40; y <= gy; y++) if (wd.tiles.liqType(xx, y) === type) n += wd.tiles.liq(xx, y);
    return n;
  };
  return { sim, p, x, gy, put, stone, water, worldLiquid };
}

/** A walled pool (x..x+3, two rows deep), a pump in it, and a pipe up over the wall to a tank. */
function poolRig(r: Rig, powered = true) {
  for (let dy = -3; dy <= 0; dy++) { r.stone(-1, dy); r.stone(4, dy); }
  for (let dx = 0; dx <= 3; dx++) { r.water(dx, 0); r.water(dx, -1); }
  const pump = r.put('electric_pump', 1);
  const pipes = [r.put('pipe', 1, -2), r.put('pipe', 1, -3)];
  for (let dx = 2; dx <= 7; dx++) pipes.push(r.put('pipe', dx, -3));
  pipes.push(r.put('pipe', 7, -2));
  const tank = r.put('fluid_tank', 8);
  let gen: ObjectState | undefined;
  if (powered) {
    gen = r.put('burner_generator', -7);
    r.put('power_pole', -4);
    const tx = new Transaction(r.sim.ctx);
    tx.addItem(gen.inventoryId!, 'coal', 20);
    expect(tx.commit().ok).toBe(true);
  }
  return { pump, pipes, tank, gen };
}

const netAmount = (sim: Simulation, o: ObjectState) => fluidNetworkOf(sim.ctx, o.id)?.amount ?? 0;
const allInNetworks = (sim: Simulation) => fluidNetworks(sim.ctx).reduce((s, n) => {
  let a = 0;
  for (const id of n.members) a += Number(sim.state.objects[id]?.state.liq ?? 0);
  return s + a;
}, 0);

describe('liquid networks', () => {
  it('a powered pump draws a pool up into pipes and a tank, moving liquid without making any', () => {
    const r = setup();
    const { pump, pipes, tank, gen } = poolRig(r);
    // Everything touching joins one network.
    const net = fluidNetworkOf(r.sim.ctx, tank.id)!;
    expect(net.members).toHaveLength(pipes.length + 2);
    expect(fluidNetworkOf(r.sim.ctx, pump.id)).toBe(net);
    const pool = r.worldLiquid();
    expect(pool).toBe(8 * LIQ_FULL);

    r.sim.advance(1.2);
    expect(pump.state.status).toBe('working');
    expect(netAmount(r.sim, tank)).toBeGreaterThan(0);
    expect(fluidNetworkOf(r.sim.ctx, tank.id)!.type).toBe(LIQ_WATER);

    // One fluid step on its own: what leaves the world is exactly what the network gains.
    const before = r.worldLiquid() + allInNetworks(r.sim);
    updateFluids(r.sim.ctx, 0.25);
    expect(r.worldLiquid() + allInNetworks(r.sim)).toBe(before);

    // Over time the pool ends up in the tank (thin films left in the pool may soak away).
    r.sim.advance(14);
    const held = netAmount(r.sim, tank);
    expect(held).toBeGreaterThan(pool * 0.75);
    expect(held + r.worldLiquid()).toBeLessThanOrEqual(pool);
    // Contents are spread by capacity: the tank and a pipe are about as full as each other.
    const tankFill = Number(tank.state.liq) / 10200, pipeFill = Number(pipes[3]!.state.liq ?? 0) / 50;
    expect(Math.abs(tankFill - pipeFill)).toBeLessThan(0.05);
    // Nothing left to pump: the pump idles and stops asking the grid for power.
    r.sim.advance(3);
    expect(['no_liquid', 'full']).toContain(pump.state.status);
    expect(networkOf(r.sim.ctx, gen!.id)!.demand).toBe(0);
  });

  it('needs power, and keeps to one liquid per network', () => {
    const r = setup();
    const { pump, tank } = poolRig(r, false);
    r.sim.advance(2);
    expect(pump.state.status).toBe('no_power');
    expect(netAmount(r.sim, tank)).toBe(0);
    expect(r.worldLiquid()).toBe(8 * LIQ_FULL);

    // A network already holding water will not take lava.
    tank.state.liq = 500;
    tank.state.liqType = LIQ_WATER;
    for (let dx = 0; dx <= 3; dx++) { r.water(dx, 0, 0, 0); r.water(dx, -1, 0, 0); }
    r.water(0, 0, LIQ_FULL, LIQ_LAVA);
    r.water(2, 0, LIQ_FULL, LIQ_LAVA);
    const gen = r.put('burner_generator', -7);
    r.put('power_pole', -4);
    const tx = new Transaction(r.sim.ctx);
    tx.addItem(gen.inventoryId!, 'coal', 5);
    expect(tx.commit().ok).toBe(true);
    r.sim.advance(1.5);
    expect(pump.state.status).toBe('no_liquid');
    expect(fluidNetworkOf(r.sim.ctx, tank.id)!.type).toBe(LIQ_WATER);
    expect(netAmount(r.sim, tank)).toBe(500);
    // With nothing to do the pump draws no power.
    expect(networkOf(r.sim.ctx, gen.id)!.demand).toBe(0);
  });

  it('outlets let liquid out until closed', () => {
    const r = setup();
    const tank = r.put('fluid_tank', 0);
    r.put('pipe', 2, -1);
    r.put('pipe', 3, -1);
    const outlet = r.put('outlet', 4, -1);
    tank.state.liq = 3000;
    tank.state.liqType = LIQ_WATER;
    r.p.location.x = r.x + 1.5;
    // Wrong commands are refused; closing works for the owner.
    expect(r.sim.command(r.p.id, { type: 'fluidToggle', objectId: tank.id }).error).toBe('not_a_machine');

    const total = () => netAmount(r.sim, tank) + r.worldLiquid();
    r.sim.advance(2);
    expect(outlet.state.running).toBe(true);
    const out = 3000 - netAmount(r.sim, tank);
    expect(out).toBeGreaterThan(200);
    expect(total()).toBeLessThanOrEqual(3000);
    expect(r.worldLiquid()).toBeGreaterThan(0);

    expect(r.sim.command(r.p.id, { type: 'fluidToggle', objectId: outlet.id }).ok).toBe(true);
    expect(outlet.state.closed).toBe(true);
    r.sim.advance(0.5);
    const held = netAmount(r.sim, tank);
    r.sim.advance(2);
    expect(netAmount(r.sim, tank)).toBe(held);
    expect(outlet.state.running).toBe(false);
  });

  it('sprinklers water crops around them only while they have water', () => {
    const r = setup();
    const tank = r.put('fluid_tank', 0);
    r.put('pipe', 2, 0);
    const spr = r.put('sprinkler', 3);
    expect(sprinklerWaters(r.sim.ctx, r.x + 6, r.gy)).toBe(false);
    tank.state.liq = 30;
    tank.state.liqType = LIQ_WATER;
    r.sim.advance(1);
    expect(spr.state.watering).toBe(true);
    r.sim.advance(2.5);
    expect(sprinklerWaters(r.sim.ctx, r.x + 6, r.gy)).toBe(true);
    expect(sprinklerWaters(r.sim.ctx, r.x + 3 + 7, r.gy)).toBe(false);
    // It uses its water up, then stops.
    r.sim.advance(10);
    expect(netAmount(r.sim, tank)).toBe(0);
    expect(spr.state.watering).toBe(false);
    r.sim.advance(2.5);
    expect(sprinklerWaters(r.sim.ctx, r.x + 6, r.gy)).toBe(false);
  });

  it('a steam engine boils piped water with fuel; a geothermal generator runs on piped lava', () => {
    const r = setup();
    const tank = r.put('fluid_tank', -3);
    r.put('pipe', -1);
    const engine = r.put('steam_engine', 0);
    r.put('power_pole', 4);
    const lamps = [r.put('electric_lamp', 6), r.put('electric_lamp', 7), r.put('electric_lamp', 8)];
    expect(networkOf(r.sim.ctx, engine.id)).toBe(networkOf(r.sim.ctx, lamps[0]!.id));
    expect(fluidNetworkOf(r.sim.ctx, engine.id)).toBe(fluidNetworkOf(r.sim.ctx, tank.id));
    const fill = (o: ObjectState, item: string, n: number) => {
      const tx = new Transaction(r.sim.ctx);
      tx.addItem(o.inventoryId!, item, n);
      expect(tx.commit().ok).toBe(true);
    };
    fill(engine, 'coal', 3);
    // No water yet: cold, lamps dark, fuel untouched.
    r.sim.advance(2.5);
    expect(engine.state.status).toBe('no_water');
    expect(lamps.every((l) => !l.state.lit)).toBe(true);
    expect(countItem(getInventory(r.sim.ctx, engine.inventoryId!), 'coal')).toBe(3);

    tank.state.liq = 2000;
    tank.state.liqType = LIQ_WATER;
    r.sim.advance(1.5);
    const before = netAmount(r.sim, tank);
    r.sim.advance(20);
    expect(engine.state.status).toBe('working');
    expect(lamps.every((l) => l.state.lit)).toBe(true);
    expect(Number(engine.state.output)).toBe(24);
    // 24 W for 20 s at 100 J per unit ≈ 4.8 units of water.
    const used = before - netAmount(r.sim, tank);
    expect(used).toBeGreaterThanOrEqual(4);
    expect(used).toBeLessThanOrEqual(6);
    // A fuel unit gives half again a burner's joules.
    expect(Number(engine.state.burn)).toBeLessThanOrEqual(fuelValue(r.sim.ctx, 'coal') * FUEL_JOULES * 1.5);
    expect(countItem(getInventory(r.sim.ctx, engine.inventoryId!), 'coal')).toBe(2);

    // Geothermal: lava in, power out, no fuel.
    const r2 = setup();
    const t2 = r2.put('fluid_tank', -3);
    r2.put('pipe', -1);
    const gen = r2.put('lava_generator', 0);
    r2.put('power_pole', 3);
    const lamp = r2.put('electric_lamp', 5);
    r2.sim.advance(2.5);
    expect(gen.state.status).toBe('no_lava');
    expect(lamp.state.lit).toBeFalsy();
    t2.state.liq = 600;
    t2.state.liqType = LIQ_LAVA;
    r2.sim.advance(1.5);
    const lava0 = netAmount(r2.sim, t2);
    r2.sim.advance(50);
    expect(gen.state.status).toBe('working');
    expect(lamp.state.lit).toBe(true);
    // 8 W for 50 s at 200 J per unit = 2 units.
    expect(lava0 - netAmount(r2.sim, t2)).toBeGreaterThanOrEqual(1);
    expect(lava0 - netAmount(r2.sim, t2)).toBeLessThanOrEqual(3);
    expect(fluidNetworkOf(r2.sim.ctx, t2.id)!.type).toBe(LIQ_LAVA);
  });

  it('oil fields come from the seed; a pump jack over one fills its pipes with oil, elsewhere it rests', () => {
    const probe = makeSim();
    const fields = oilFields(probe.ctx);
    expect(fields.length).toBeGreaterThan(2);
    // Same seed, same fields; another seed, other fields.
    expect(oilFields(makeSim().ctx)).toEqual(fields);
    expect(oilFields(makeSim({ seed: 'other-seed' }).ctx)).not.toEqual(fields);
    const f = fields[0]!;
    expect(oilRichness(probe.ctx, f.x)).toBeCloseTo(Math.round(f.peak * 100) / 100, 2);
    expect(oilRichness(probe.ctx, f.x + f.half + 1)).toBe(0);
    expect(oilRichness(probe.ctx, f.x + probe.world.width)).toBe(oilRichness(probe.ctx, f.x));

    const r = setup((sim) => oilFields(sim.ctx)[0]!.x - 1);
    const jack = r.put('pump_jack', 0);
    r.put('pipe', 3);
    const tank = r.put('fluid_tank', 4);
    const gen = r.put('burner_generator', -6);
    r.put('power_pole', -3);
    const tx = new Transaction(r.sim.ctx);
    tx.addItem(gen.inventoryId!, 'coal', 20);
    expect(tx.commit().ok).toBe(true);
    expect(fluidNetworkOf(r.sim.ctx, jack.id)).toBe(fluidNetworkOf(r.sim.ctx, tank.id));
    r.sim.advance(30);
    expect(jack.state.status).toBe('working');
    const net = fluidNetworkOf(r.sim.ctx, tank.id)!;
    expect(net.type).toBe(LIQ_OIL);
    // Up to 8 units a second at full richness, scaled by the field: roughly 28 s of pumping.
    const rich = oilRichness(r.sim.ctx, jack.x + 1);
    expect(net.amount).toBeGreaterThan(8 * rich * 20);
    expect(net.amount).toBeLessThanOrEqual(Math.ceil(8 * rich * 30) + 1);
    expect(Number(tank.state.liqType)).toBe(LIQ_OIL);

    // Off the field: nothing to do, and no power asked for.
    const r2 = setup((sim) => {
      const W = sim.world.width;
      let x = oilFields(sim.ctx)[0]!.x + 40;
      while ([0, 1, 2].some((d) => oilRichness(sim.ctx, x + d) > 0)) x = (x + 7) % W;
      return x;
    });
    const dry = r2.put('pump_jack', 0);
    r2.put('pipe', 3);
    const g2 = r2.put('burner_generator', -6);
    r2.put('power_pole', -3);
    const t2 = new Transaction(r2.sim.ctx);
    t2.addItem(g2.inventoryId!, 'coal', 5);
    expect(t2.commit().ok).toBe(true);
    r2.sim.advance(10);
    expect(dry.state.status).toBe('no_oil');
    expect(fluidNetworkOf(r2.sim.ctx, dry.id)!.amount).toBe(0);
    expect(networkOf(r2.sim.ctx, dry.id)!.demand).toBe(0);
    expect(countItem(getInventory(r2.sim.ctx, g2.inventoryId!), 'coal')).toBe(5);
  });

  it('an oil refinery draws piped oil and cooling water from two separate lines into plastic', () => {
    const r = setup();
    r.sim.state.factions[primaryFaction(r.p)]!.techs.push('petrochemistry');
    const oilTank = r.put('fluid_tank', -3);
    r.put('pipe', -1);
    const plant = r.put('oil_refinery', 0);
    r.put('pipe', 4);
    const waterTank = r.put('fluid_tank', 5);
    const gen = r.put('burner_generator', 10);
    r.put('power_pole', 8);
    const tx = new Transaction(r.sim.ctx);
    tx.addItem(gen.inventoryId!, 'coal', 30);
    expect(tx.commit().ok).toBe(true);
    // The two lines stay two networks; the plant is in neither.
    expect(fluidNetworkOf(r.sim.ctx, oilTank.id)).not.toBe(fluidNetworkOf(r.sim.ctx, waterTank.id));
    expect(fluidNetworkOf(r.sim.ctx, plant.id)).toBeUndefined();
    r.p.location.x = r.x - 1;
    expect(r.sim.command(r.p.id, { type: 'setRecipe', objectId: plant.id, recipe: 'refine_plastic' }).ok).toBe(true);
    oilTank.state.liq = 500; oilTank.state.liqType = LIQ_OIL;
    // No water yet: it waits and makes nothing.
    r.sim.advance(12);
    expect(plant.state.status).toBe('no_fluid');
    expect(countItem(getInventory(r.sim.ctx, plant.inventoryId!), 'plastic')).toBe(0);
    expect(machineLiquid(r.sim.ctx, plant, 'oil')).toBe(500);
    expect(networkOf(r.sim.ctx, plant.id)).toBe(networkOf(r.sim.ctx, gen.id));

    waterTank.state.liq = 130; waterTank.state.liqType = LIQ_WATER;
    // A 120 W generator under a 150 W plant: batches take 8 s / 0.8.
    r.sim.advance(26);
    // Two batches: 2×120 oil and 2×60 water; then the water runs short.
    expect(countItem(getInventory(r.sim.ctx, plant.inventoryId!), 'plastic')).toBe(8);
    expect(machineLiquid(r.sim.ctx, plant, 'oil')).toBe(500 - 240);
    expect(machineLiquid(r.sim.ctx, plant, 'water')).toBe(10);
    expect(plant.state.status).toBe('no_fluid');
    // Players cannot run liquid recipes by hand.
    expect(r.sim.ctx.content.maps.recipes.get('refine_plastic')!.industrial).toBe(true);
  });

  it('oil floats on water, keeps apart from it sideways, and burns away on lava', () => {
    const r = setup();
    // A one-wide shaft two deep: water poured over oil trades places with it.
    for (let dy = -3; dy <= 0; dy++) { r.stone(-1, dy); r.stone(1, dy); }
    r.water(0, 0, LIQ_FULL, LIQ_OIL);
    r.water(0, -1, LIQ_FULL, LIQ_WATER);
    r.sim.advance(2);
    const T = r.sim.world.tiles;
    expect(T.liqType(r.x, r.gy)).toBe(LIQ_WATER);
    expect(T.liqType(r.x, r.gy - 1)).toBe(LIQ_OIL);
    expect(T.liq(r.x, r.gy) + T.liq(r.x, r.gy - 1)).toBe(2 * LIQ_FULL);
    // Side by side in a trough they hold each other back.
    for (let dy = -2; dy <= 0; dy++) { r.stone(4, dy); r.stone(7, dy); }
    r.water(5, 0, LIQ_FULL, LIQ_OIL);
    r.water(6, 0, LIQ_FULL, LIQ_WATER);
    r.sim.advance(2);
    expect(T.liqType(r.x + 5, r.gy)).toBe(LIQ_OIL);
    expect(T.liqType(r.x + 6, r.gy)).toBe(LIQ_WATER);
    // Oil next to lava burns.
    for (let dy = -2; dy <= 0; dy++) { r.stone(10, dy); r.stone(13, dy); }
    r.water(11, 0, 200, LIQ_OIL);
    r.water(12, 0, LIQ_FULL, LIQ_LAVA);
    r.sim.advance(2);
    // The oil is gone and the lava spreads into its place (no more lava than there was).
    expect([11, 12].map((d) => T.liqType(r.x + d, r.gy))).toEqual([LIQ_LAVA, LIQ_LAVA]);
    expect(T.liq(r.x + 11, r.gy) + T.liq(r.x + 12, r.gy)).toBe(LIQ_FULL);
  });

  it('taking a pipe away splits the network and spills what it held; contents survive a save', async () => {
    const r = setup();
    const a = r.put('fluid_tank', 0);
    const mid = [r.put('pipe', 2, 0), r.put('pipe', 3, 0), r.put('pipe', 4, 0)];
    const b = r.put('fluid_tank', 5);
    a.state.liq = 4000;
    a.state.liqType = LIQ_WATER;
    r.sim.advance(0.5);
    expect(fluidNetworkOf(r.sim.ctx, a.id)).toBe(fluidNetworkOf(r.sim.ctx, b.id));
    expect(Number(b.state.liq)).toBeGreaterThan(1900);

    const before = allInNetworks(r.sim) + r.worldLiquid();
    const inPipe = Number(mid[1]!.state.liq);
    expect(inPipe).toBeGreaterThan(0);
    removeObject(r.sim.ctx, mid[1]!, 'test', { drop: false });
    expect(r.sim.world.tiles.liq(r.x + 3, r.gy)).toBe(inPipe);
    expect(allInNetworks(r.sim) + r.worldLiquid()).toBe(before);
    expect(fluidNetworkOf(r.sim.ctx, a.id)).not.toBe(fluidNetworkOf(r.sim.ctx, b.id));

    const { makeBundle, loadGame, validateChunks } = await import('../../src/sim/persistence');
    const exported = r.sim.world.tiles.exportChunks();
    const bundle = JSON.parse(JSON.stringify(makeBundle(r.sim.state, { palette: exported.palette, chunks: exported.chunks }, 'test')));
    const loaded = loadGame(bundle.envelope, r.sim.ctx.content);
    const chunks = validateChunks(bundle.chunks);
    expect(loaded.ok && chunks).toBeTruthy();
    if (!loaded.ok || !loaded.state || !chunks) return;
    const sim2 = new Sim(loaded.state, r.sim.ctx.content, { chunks });
    expect(fluidNetworkOf(sim2.ctx, a.id)!.amount).toBe(netAmount(r.sim, a));
    expect(fluidNetworkOf(sim2.ctx, b.id)!.amount).toBe(netAmount(r.sim, b));
    expect(fluidNetworkOf(sim2.ctx, b.id)!.type).toBe(LIQ_WATER);
  });
});
