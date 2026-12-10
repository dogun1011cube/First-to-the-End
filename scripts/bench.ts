/**
 * Headless simulation benchmark: runs fixed scenarios for N ticks and prints ms/tick plus the
 * scheduler's per-system averages. Usage: npm run sim:bench [-- --ticks 1800]
 */
import { loadGameContent } from '../src/sim/content/coreMod';
import { createGameState } from '../src/sim/world/create';
import { Simulation, FRAME_DT } from '../src/sim/sim';
import { Transaction } from '../src/sim/actor/inventory';

const arg = (name: string, def: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const TICKS = arg('ticks', 1800);
const db = loadGameContent().db;

interface Scenario {
  name: string;
  setup(sim: Simulation): void;
}

const input = (o: Partial<Record<'left' | 'right' | 'up' | 'down' | 'jump' | 'run' | 'use', boolean>> & { aimX?: number; aimY?: number }) => ({
  type: 'input', left: false, right: false, up: false, down: false, jump: false, run: false, use: false, aimX: 0, aimY: 0, ...o,
});

const scenarios: Scenario[] = [
  { name: 'idle world, 1 player, enemies off', setup: (sim) => { sim.state.meta.settings.enemies.enabled = false; sim.addPlayer({ name: 'A', background: 'survivor' }); } },
  {
    name: '1 running player (chunk streaming), creatures on',
    setup: (sim) => {
      const p = sim.addPlayer({ name: 'A', background: 'ranger' });
      sim.state.meta.settings.enemies.density = 2;
      sim.command(p.id, input({ right: true, run: true, jump: true }));
    },
  },
  {
    name: '4 players spread out',
    setup: (sim) => {
      for (let i = 0; i < 4; i++) {
        const p = sim.addPlayer({ name: `P${i}`, background: 'survivor' });
        p.location.x += (i - 1.5) * 300;
        sim.command(p.id, input(i % 2 ? { left: true } : { right: true }));
      }
    },
  },
  {
    name: 'digger: mining continuously downward',
    setup: (sim) => {
      const p = sim.addPlayer({ name: 'D', background: 'engineer' });
      new Transaction(sim.ctx).addItem(p.inventoryId, 'iron_pickaxe', 1).commit();
      sim.command(p.id, { type: 'select', slot: 0 });
      p.selected = sim.ctx.state.inventories[p.inventoryId].slots.findIndex((s) => s?.item === 'iron_pickaxe');
      sim.command(p.id, input({ use: true, down: false, aimX: p.location.x, aimY: p.location.y + 1.5 }));
    },
  },
];

for (const sc of scenarios) {
  const db2 = db;
  const sim = new Simulation(createGameState(db2, { name: 'Bench', seed: 'bench-seed', size: 'medium' }), db2);
  sc.setup(sim);
  sim.advance(1); // warm-up (first chunks)
  const t0 = performance.now();
  for (let i = 0; i < TICKS; i++) sim.tick();
  const ms = performance.now() - t0;
  console.log(`\n▶ ${sc.name}`);
  console.log(`   ${TICKS} ticks (${(TICKS * FRAME_DT).toFixed(0)} s sim) in ${ms.toFixed(0)} ms → ${(ms / TICKS).toFixed(3)} ms/tick (budget 4 ms) · creatures ${Object.keys(sim.state.creatures).length} · chunks ${[...sim.world.tiles.loadedChunks()].length} · generated ${sim.world.tiles.generatedCount}`);
  for (const s of sim.scheduler.statsList().sort((a, b) => b.avgMs * b.runs - a.avgMs * a.runs).slice(0, 8)) {
    console.log(`   ${s.id.padEnd(20)} avg ${s.avgMs.toFixed(3)} ms · max ${s.maxMs.toFixed(2)} ms · runs ${s.runs}${s.errors ? ` · ERR ${s.errors}` : ''}`);
  }
}
