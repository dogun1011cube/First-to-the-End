import { loadGameContent } from '../src/sim/content/coreMod';
import { createWorld, type WorldOptions } from '../src/sim/world/create';
import { Simulation } from '../src/sim/sim';
import type { PlayerState } from '../src/sim/state';
import { Transaction, getInventory, countItem } from '../src/sim/actor/inventory';

export const content = () => loadGameContent().db;

export function makeSim(opts: Partial<WorldOptions> = {}): Simulation {
  const db = content();
  return new Simulation(createWorld(db, { seed: 'test-seed', ...opts }), db);
}

export function makePlayer(sim: Simulation, bg = 'survivor'): PlayerState {
  return sim.addPlayer({ name: 'Tester', background: bg });
}

export function give(sim: Simulation, p: PlayerState, items: Record<string, number>): void {
  const inv = getInventory(sim.ctx, p.inventoryId);
  inv.maxWeight = Math.max(inv.maxWeight, 1e5); // test convenience; survival recomputes it each tick
  const tx = new Transaction(sim.ctx);
  for (const [id, n] of Object.entries(items)) tx.addItem(p.inventoryId, id, n);
  const r = tx.commit();
  if (!r.ok) throw new Error(`give failed: ${r.error}`);
}

export function count(sim: Simulation, p: PlayerState, item: string): number {
  return countItem(getInventory(sim.ctx, p.inventoryId), item);
}

export function itemTotals(sim: Simulation): Record<string, number> {
  const out: Record<string, number> = {};
  for (const inv of Object.values(sim.state.inventories)) for (const s of inv.slots) if (s) out[s.item] = (out[s.item] ?? 0) + s.count;
  for (const p of Object.values(sim.state.players)) for (const s of Object.values(p.equipment)) if (s) out[s.item] = (out[s.item] ?? 0) + s.count;
  return out;
}
