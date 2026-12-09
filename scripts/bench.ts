/**
 * Headless simulation benchmark: runs fixed scenarios for N ticks and prints ms/tick plus the
 * scheduler's per-system averages. Usage: npm run sim:bench [-- --ticks 2400]
 */
import { loadGameContent } from '../src/sim/content/coreMod';
import { createWorld } from '../src/sim/world/create';
import { Simulation } from '../src/sim/sim';
import { Transaction } from '../src/sim/actor/inventory';

const arg = (name: string, def: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const TICKS = arg('ticks', 2400);
const db = loadGameContent().db;

interface Scenario {
  name: string;
  setup(sim: Simulation): void;
}

const scenarios: Scenario[] = [
  { name: 'idle world, 1 player, wildlife off', setup: (sim) => { sim.addPlayer({ name: 'A', background: 'survivor' }); sim.state.meta.settings.enemies.density = 0; } },
  {
    name: '1 running player, wildlife density 2',
    setup: (sim) => {
      const p = sim.addPlayer({ name: 'A', background: 'ranger' });
      sim.state.meta.settings.enemies.density = 2;
      sim.command(p.id, { type: 'input', dx: 1, dz: 0.3, run: true, jump: false, crouch: false, yaw: 1.2 });
    },
  },
  {
    name: '4 players spread out, wildlife density 1',
    setup: (sim) => {
      for (let i = 0; i < 4; i++) {
        const p = sim.addPlayer({ name: `P${i}`, background: 'survivor' });
        p.location.x += (i - 1.5) * 180;
        sim.command(p.id, { type: 'input', dx: Math.cos(i), dz: Math.sin(i), run: false, jump: false, crouch: false, yaw: i });
      }
    },
  },
  {
    name: 'builder: 300 placed structures',
    setup: (sim) => {
      const p = sim.addPlayer({ name: 'B', background: 'engineer' });
      p.status.mode = 'creative';
      sim.state.meta.settings.enemies.density = 0;
      new Transaction(sim.ctx).addItem(p.inventoryId, 'log', 10).commit();
      let placed = 0;
      const ox = p.location.x, oz = p.location.z;
      for (let gx = 0; gx < 24 && placed < 300; gx++) {
        for (let gz = 0; gz < 24 && placed < 300; gz++) {
          const x = ox + 8 + gx * 3, z = oz + 8 + gz * 3;
          p.location.x = x - 2; p.location.z = z - 2; // stand next to each spot (placement range)
          const r = sim.command(p.id, { type: 'place', def: 'wood_foundation', x, z, rot: 0 });
          if (r.ok) placed++;
        }
      }
      p.location.x = ox; p.location.z = oz;
      console.log(`   placed ${placed} foundations`);
    },
  },
];

for (const sc of scenarios) {
  const sim = new Simulation(createWorld(db, { seed: 'bench-seed' }), db);
  sc.setup(sim);
  sim.advance(2); // warm-up (seeding, first chunks)
  const t0 = performance.now();
  for (let i = 0; i < TICKS; i++) sim.tick();
  const ms = performance.now() - t0;
  const creatures = Object.values(sim.state.sites).reduce((a, s) => a + Object.keys(s.creatures).length, 0);
  console.log(`\n▶ ${sc.name}`);
  console.log(`   ${TICKS} ticks (${(TICKS * 0.05).toFixed(0)} s sim) in ${ms.toFixed(0)} ms → ${(ms / TICKS).toFixed(3)} ms/tick (budget 4 ms) · creatures ${creatures}`);
  for (const s of sim.scheduler.statsList().sort((a, b) => b.avgMs * b.runs - a.avgMs * a.runs).slice(0, 8)) {
    console.log(`   ${s.id.padEnd(20)} avg ${s.avgMs.toFixed(3)} ms · max ${s.maxMs.toFixed(2)} ms · runs ${s.runs}${s.errors ? ` · ERR ${s.errors}` : ''}`);
  }
}
