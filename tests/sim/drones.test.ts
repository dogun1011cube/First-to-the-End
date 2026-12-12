import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer } from '../helpers';
import type { ObjectState } from '../../src/sim/state';
import { Transaction, countItem, getInventory } from '../../src/sim/actor/inventory';
import { placeObject } from '../../src/sim/world/objects';
import { battery, droneNetworks, dronesOf } from '../../src/sim/industry/drones';
import { DRONE_ENDURANCE, DRONE_MIN_JOB } from '../../src/sim/industry/dronecore';

/** A long flat strip with a player parked at its left end. */
function setup(width = 110) {
  const sim = makeSim();
  const p = makePlayer(sim);
  sim.advance(0.5);
  const x = Math.floor(p.location.x) + 3;
  const wd = sim.world;
  let gy = 150;
  while (!wd.solidAt(x - 2, gy + 1)) gy++;
  for (let xx = x - 3; xx <= x + width; xx++) {
    for (let y = gy - 50; y <= gy; y++) { wd.tiles.setFg(xx, y, 0, 0); wd.tiles.setLiquid(xx, y, 0, 0); }
    // Natural rock (no support rules) a few rows deep, so lower terrain beyond does not cave in.
    for (let y = gy + 1; y <= gy + 4; y++) wd.tiles.setFg(xx, y, wd.reg.tid('stone'), 0);
  }
  p.location.x = x - 12; p.location.y = gy + 1;
  const put = (def: string, dx: number, owner = p.id) => placeObject(sim.ctx, sim.ctx.content.object(def), x + dx, gy, owner);
  const fill = (o: ObjectState, items: Record<string, number>) => {
    const tx = new Transaction(sim.ctx);
    for (const [k, n] of Object.entries(items)) tx.addItem(o.inventoryId!, k, n);
    expect(tx.commit().ok).toBe(true);
  };
  const has = (o: ObjectState, item: string) => countItem(getInventory(sim.ctx, o.inventoryId!), item);
  /** A port with a fuelled generator beside it. */
  const powered = (dx: number, owner = p.id) => {
    const gen = put('burner_generator', dx - 2, owner);
    fill(gen, { coal: 40 });
    return put('drone_port', dx, owner);
  };
  return { sim, p, x, gy, put, fill, has, powered };
}

describe('drone networks and batteries', () => {
  it('overlapping ports of one owner share their reach; a stranger\'s port does not join', () => {
    const { sim, put, fill, has, powered } = setup();
    const a = powered(2);
    const b = powered(62); // 60 tiles apart: ranges of 40 overlap
    const prov = put('chest', 6); // only A reaches it
    const req = put('chest', 96); // only B reaches it
    fill(prov, { log: 12 });
    prov.state.logi = 'provide';
    req.state.logi = 'request'; req.state.req = 'log=12';
    const nets = droneNetworks(sim.ctx);
    expect(nets.netOf.get(a.id)).toBeDefined();
    expect(nets.netOf.get(a.id)).toBe(nets.netOf.get(b.id));
    sim.advance(40);
    expect(has(req, 'log')).toBe(12);
    expect(has(prov, 'log')).toBe(0);
    // Drones end up docked at whichever port is nearest, idle.
    const all = [...dronesOf(sim.ctx, a), ...dronesOf(sim.ctx, b)];
    expect(all.every((d) => d.s === 'idle')).toBe(true);

    // Someone else's port in the gap links nothing.
    const other = setup();
    const oa = other.powered(2);
    const ob = other.powered(62, 'someone-else');
    const on = droneNetworks(other.sim.ctx);
    expect(on.netOf.get(oa.id)).toBeDefined();
    expect(on.netOf.get(ob.id)).toBeDefined();
    expect(on.netOf.get(oa.id)).not.toBe(on.netOf.get(ob.id));
    const op = other.put('chest', 6);
    const or = other.put('chest', 96, 'someone-else');
    other.fill(op, { log: 5 });
    op.state.logi = 'provide';
    or.state.logi = 'request'; or.state.req = 'log=5';
    other.sim.advance(20);
    expect(other.has(or, 'log')).toBe(0);
  });

  it('flying drains a drone; it charges on a port before the next job and crawls home when flat', () => {
    const { sim, put, fill, has, powered } = setup();
    const port = powered(2);
    const prov = put('chest', 30);
    const req = put('chest', 34);
    prov.state.logi = 'provide';
    req.state.logi = 'request'; req.state.req = 'log=1';
    // A drone low on battery waits on the port, charging, and the port asks for power for it.
    const ds = dronesOf(sim.ctx, port);
    for (const d of ds) d.e = 0.1;
    fill(prov, { log: 1 });
    sim.advance(1.2);
    expect(ds.every((d) => d.s === 'idle')).toBe(true);
    expect(port.state.busy).toBe(true);
    expect(battery(ds[0]!)).toBeGreaterThan(0.1);
    sim.advance(3.5);
    expect(ds.some((d) => d.s !== 'idle')).toBe(true);
    sim.advance(15);
    expect(has(req, 'log')).toBe(1);
    // The trip there and back cost battery, then the port filled it up again.
    sim.advance(12);
    expect(ds.every((d) => battery(d) === 1)).toBe(true);
    expect(port.state.busy).toBe(false);

    // A flat drone out in the air still crawls home.
    const d = ds[0]!;
    d.s = 'return'; d.x = port.x + 1 + 20; d.e = 0;
    sim.advance(2);
    const x1 = d.x;
    expect(x1).toBeLessThan(port.x + 21);
    expect(x1).toBeGreaterThan(port.x + 21 - 8 * 2 * 0.5); // slower than full speed
    sim.advance(20);
    expect(d.s).toBe('idle');
    expect(DRONE_MIN_JOB).toBeLessThan(1);
    expect(DRONE_ENDURANCE).toBeGreaterThan(100);
  });

  it('a drone fetches from the provider that makes the shortest trip', () => {
    const { sim, put, fill, has, powered } = setup();
    powered(2);
    const far = put('chest', -30);
    const near = put('chest', 28);
    const req = put('chest', 32);
    fill(far, { log: 10 });
    fill(near, { log: 10 });
    far.state.logi = 'provide';
    near.state.logi = 'provide';
    req.state.logi = 'request'; req.state.req = 'log=6';
    sim.advance(20);
    expect(has(req, 'log')).toBe(6);
    expect(has(near, 'log')).toBe(4);
    expect(has(far, 'log')).toBe(10);
  });
});
