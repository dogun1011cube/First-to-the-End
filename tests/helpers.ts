import { loadGameContent } from '../src/sim/content/coreMod';
import { createGameState, type CreateWorldOptions } from '../src/sim/world/create';
import { Simulation } from '../src/sim/sim';
import type { PlayerState } from '../src/sim/state';
import { Transaction, getInventory, countItem } from '../src/sim/actor/inventory';
import type { ContentDB } from '../src/sim/content/loader';

let cached: ContentDB | null = null;
/** Content is immutable after load, so tests share one parsed copy. */
export const content = (): ContentDB => (cached ??= loadGameContent().db);

export function makeSim(opts: Partial<CreateWorldOptions> = {}): Simulation {
  const db = content();
  const state = createGameState(db, { name: 'Test', seed: 'test-seed', size: 'small', ...opts });
  return new Simulation(state, db);
}

export function makePlayer(sim: Simulation, bg = 'survivor', mode: 'survival' | 'creative' = 'survival'): PlayerState {
  return sim.addPlayer({ name: 'Tester', background: bg, mode });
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

/** Put the player's selected hotbar slot on the given item (adds it if missing). */
export function hold(sim: Simulation, p: PlayerState, item: string, n = 1): void {
  if (count(sim, p, item) < n) give(sim, p, { [item]: n });
  const inv = getInventory(sim.ctx, p.inventoryId);
  const idx = inv.slots.findIndex((s) => s?.item === item);
  if (idx < 0) throw new Error(`no ${item}`);
  if (idx >= 10) {
    const tmp = inv.slots[0];
    inv.slots[0] = inv.slots[idx];
    inv.slots[idx] = tmp;
    p.selected = 0;
  } else p.selected = idx;
}
