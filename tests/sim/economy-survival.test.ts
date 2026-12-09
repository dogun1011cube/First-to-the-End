import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give, count } from '../helpers';
import { moneySupply, ledger, quoteBuy, quoteSell } from '../../src/sim/economy/market';
import { getSite, groundHeight } from '../../src/sim/world/site';
import { DAY } from '../../src/sim/state';
import { exposure, bodyTempTarget } from '../../src/sim/actor/survival';
import { hasEffect } from '../../src/sim/actor/effects';
import type { Simulation } from '../../src/sim/sim';
import type { PlayerState } from '../../src/sim/state';

function atMarket(sim: Simulation, p: PlayerState) {
  const m = Object.values(sim.state.markets)[0]!;
  const s = getSite(sim.ctx, m.siteId).structures[m.structureId!]!;
  p.location.x = s.x + 2.5;
  p.location.z = s.z;
  p.location.y = groundHeight(sim.ctx, s.siteId, p.location.x, p.location.z);
  return m;
}

const conserved = (sim: Simulation) => moneySupply(sim.ctx) - (ledger(sim.ctx).minted - ledger(sim.ctx).burned);

describe('market economy', () => {
  it('conserves money across trades, enterprises, households and caravans', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    p.wallet += 0; // starting wallet is minted at creation
    expect(Math.abs(conserved(sim))).toBeLessThan(0.01);
    const m = atMarket(sim, p);
    expect(sim.command(p.id, { type: 'buy', market: m.id, item: 'bread', count: 2 }).ok).toBe(true);
    give(sim, p, { log: 10 });
    // `give` creates items from nothing (test helper) but never money.
    expect(sim.command(p.id, { type: 'sell', market: m.id, item: 'log', count: 10 }).ok).toBe(true);
    sim.advanceCoarse(DAY * 4);
    expect(Math.abs(conserved(sim))).toBeLessThan(0.05);
  });
  it('prices respond to supply and large orders move the price', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    const m = atMarket(sim, p);
    const q1 = quoteBuy(sim.ctx, m, 'plank', 1)!;
    const q20 = quoteBuy(sim.ctx, m, 'plank', 20)!;
    expect(q20.unit).toBeGreaterThan(q1.unit);
    const s1 = quoteSell(sim.ctx, m, 'stone', 1)!;
    give(sim, p, { stone: 40 });
    sim.command(p.id, { type: 'sell', market: m.id, item: 'stone', count: 40 });
    const s2 = quoteSell(sim.ctx, m, 'stone', 1)!;
    expect(s2.unit).toBeLessThan(s1.unit);
    // Buy price is always above sell price (no arbitrage loop).
    expect(quoteBuy(sim.ctx, m, 'stone', 1)!.unit).toBeGreaterThan(quoteSell(sim.ctx, m, 'stone', 1)!.unit);
  });
  it('validates funds, stock, distance and market solvency', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    const m = atMarket(sim, p);
    p.wallet = 0;
    expect(sim.command(p.id, { type: 'buy', market: m.id, item: 'bread', count: 1 }).error).toBe('insufficient_funds');
    expect(sim.command(p.id, { type: 'buy', market: m.id, item: 'steel_ingot', count: 1 }).error).toBe('out_of_stock');
    m.treasury = 0;
    give(sim, p, { stone: 5 });
    expect(sim.command(p.id, { type: 'sell', market: m.id, item: 'stone', count: 5 }).error).toBe('market_cannot_afford');
    p.location.x += 200;
    expect(sim.command(p.id, { type: 'sell', market: m.id, item: 'stone', count: 1 }).error).toBe('too_far');
  });
  it('settlement population responds to food supply', () => {
    const sim = makeSim();
    const st = Object.values(sim.state.settlements)[0]!;
    const m = sim.state.markets[st.marketId]!;
    const pop0 = st.population;
    // Remove all food and stop farms: famine.
    for (const id of ['bread', 'berries', 'potato', 'cooked_meat', 'raw_meat', 'grain', 'cooked_fish', 'raw_fish', 'stew']) if (m.goods[id]) m.goods[id]!.stock = 0;
    for (const eid of st.enterprises) { const e = sim.state.enterprises[eid]!; if (['farm', 'forager', 'hunter', 'bakery'].includes(e.kind)) e.status = 'closed'; }
    sim.advanceCoarse(DAY * 3);
    expect(st.needs.food).toBeLessThan(0.5);
    expect(st.population).toBeLessThan(pop0);
  });
});

describe('survival', () => {
  it('hunger and thirst decline, starvation applies effects and damage', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    p.vitals.hunger = 1;
    p.vitals.thirst = 50;
    sim.advanceCoarse(120);
    expect(p.vitals.hunger).toBe(0);
    expect(hasEffect(p, 'starving')).toBe(true);
    const h = p.vitals.health;
    sim.advanceCoarse(60);
    expect(p.vitals.health).toBeLessThan(h);
    // Eating removes starvation.
    give(sim, p, { bread: 1 });
    const slot = sim.state.inventories[p.inventoryId]!.slots.findIndex((s) => s?.item === 'bread');
    expect(sim.command(p.id, { type: 'use', slot }).ok).toBe(true);
    expect(hasEffect(p, 'starving')).toBe(false);
    expect(p.vitals.hunger).toBeGreaterThan(20);
  });
  it('cold exposure is reduced by insulation and heat sources', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    const e = exposure(sim.ctx, p);
    const coldEnv = { ...e, effective: -15 };
    const bare = bodyTempTarget(coldEnv);
    give(sim, p, { fur_coat: 1 });
    const slot = sim.state.inventories[p.inventoryId]!.slots.findIndex((s) => s?.item === 'fur_coat');
    sim.command(p.id, { type: 'equip', slot });
    const dressed = bodyTempTarget({ ...exposure(sim.ctx, p), effective: -15 });
    expect(dressed).toBeGreaterThan(bare);
  });
  it('dies and respawns, dropping belongings into a recoverable pack', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    give(sim, p, { stone: 5 });
    p.vitals.health = 1;
    p.vitals.thirst = 0;
    sim.advanceCoarse(30);
    expect(p.status.alive).toBe(false);
    const site = getSite(sim.ctx, p.location.siteId);
    const pack = Object.values(site.groundItems).find((g) => g.stack.item === 'death_pack')!;
    expect(pack).toBeTruthy();
    expect(sim.command(p.id, { type: 'respawn' }).ok).toBe(true);
    expect(p.status.alive).toBe(true);
    p.location.x = pack.x; p.location.z = pack.z;
    expect(sim.command(p.id, { type: 'interact', verb: 'pickup', target: `ground:${pack.id}` }).ok).toBe(true);
    expect(count(sim, p, 'stone')).toBe(5);
  });
});

describe('research', () => {
  it('studying at a desk unlocks technology that gates recipes', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    const fid = p.social.factions[0]!;
    give(sim, p, { grain_seeds: 2, plank: 12, rope: 2, stone: 4, hammer: 1 });
    const hs = sim.state.inventories[p.inventoryId]!.slots.findIndex((s) => s?.item === 'hammer');
    sim.command(p.id, { type: 'equip', slot: hs });
    expect(sim.command(p.id, { type: 'research', tech: 'iron_working' }).error).toMatch(/need_tech/);
    expect(sim.command(p.id, { type: 'research', tech: 'agriculture' }).ok).toBe(true);
    const site = getSite(sim.ctx, p.location.siteId);
    let placed: string | null = null;
    for (let a = 0; a < 16 && !placed; a++) {
      const r = sim.command(p.id, { type: 'place', def: 'research_desk', x: p.location.x + Math.cos(a) * 3, z: p.location.z + Math.sin(a) * 3, rot: 0 });
      if (r.ok) placed = (r.data as { id: string }).id;
    }
    expect(placed).toBeTruthy();
    sim.command(p.id, { type: 'action', kind: 'build', target: `structure:${placed}` });
    sim.advance(30);
    expect(site.structures[placed!]!.built).toBe(1);
    p.vitals.hunger = 100; p.vitals.thirst = 100;
    expect(sim.command(p.id, { type: 'action', kind: 'study', target: `structure:${placed}` }).ok).toBe(true);
    sim.advance(400, 0.1);
    expect(sim.state.factions[fid]!.techs).toContain('agriculture');
  });
});
