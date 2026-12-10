import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give, count, itemTotals } from '../helpers';
import { Transaction, getInventory, createInventory, splitStack, moveSlot, sortInventory, inventoryWeight } from '../../src/sim/actor/inventory';

describe('inventory transactions', () => {
  it('are all-or-nothing', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    give(sim, p, { log: 5 });
    const before = itemTotals(sim);
    const r = new Transaction(sim.ctx).remove(p.inventoryId, 'log', 2).remove(p.inventoryId, 'stone', 1).commit();
    expect(r.ok).toBe(false);
    expect(itemTotals(sim)).toEqual(before);
  });
  it('never duplicates items across transfers, splits, moves and sorting', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    give(sim, p, { log: 37, stone: 12, stone_axe: 1 });
    const box = createInventory(sim.ctx, { slots: 5, maxWeight: 1000 });
    const before = itemTotals(sim);
    const inv = getInventory(sim.ctx, p.inventoryId);
    const logSlot = inv.slots.findIndex((s) => s?.item === 'log');
    splitStack(sim.ctx, p.inventoryId, logSlot, 7);
    moveSlot(sim.ctx, p.inventoryId, 0, 5);
    sortInventory(sim.ctx, p.inventoryId);
    const s2 = getInventory(sim.ctx, p.inventoryId).slots.findIndex((s) => s?.item === 'stone');
    expect(new Transaction(sim.ctx).transferSlot(p.inventoryId, s2, 12, box.id).commit().ok).toBe(true);
    const axe = getInventory(sim.ctx, p.inventoryId).slots.find((s) => s?.item === 'stone_axe')!;
    expect(new Transaction(sim.ctx).transferUid(p.inventoryId, axe.inst!.uid, box.id).commit().ok).toBe(true);
    expect(itemTotals(sim)).toEqual(before);
    expect(count(sim, p, 'stone')).toBe(0);
  });
  it('enforces weight limits when adding but allows removing while overweight', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    const inv = getInventory(sim.ctx, p.inventoryId);
    inv.maxWeight = inventoryWeight(sim.ctx, inv) + 1; // room for 25 stone (0.04 each)
    const r = new Transaction(sim.ctx).addItem(p.inventoryId, 'stone', 500).commit();
    expect(r.ok).toBe(false);
    expect(r.error).toBe('too_heavy');
    inv.maxWeight = 1e6;
    give(sim, p, { stone: 50 });
    inv.maxWeight = 1;
    expect(new Transaction(sim.ctx).remove(p.inventoryId, 'stone', 5).commit().ok).toBe(true);
  });
});
