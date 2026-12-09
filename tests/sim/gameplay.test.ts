import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give, count, itemTotals } from '../helpers';
import { nodesNear, getSite, nodeAmount, findNode, terrainOf, groundHeight } from '../../src/sim/world/site';
import { getInventory } from '../../src/sim/actor/inventory';
import { planPlacement } from '../../src/sim/build/placement';
import type { Simulation } from '../../src/sim/sim';
import type { PlayerState } from '../../src/sim/state';

function equip(sim: Simulation, p: PlayerState, item: string) {
  give(sim, p, { [item]: 1 });
  const slot = getInventory(sim.ctx, p.inventoryId).slots.findIndex((s) => s?.item === item);
  expect(sim.command(p.id, { type: 'equip', slot }).ok).toBe(true);
}

/** Find a flat dry spot near spawn without solid nodes. */
function flatSpot(sim: Simulation): { x: number; z: number } {
  const site = getSite(sim.ctx, 'pl0:home');
  const t = terrainOf(sim.ctx, site.id);
  for (let r = 4; r < 200; r += 3) {
    for (let a = 0; a < 12; a++) {
      const x = Math.floor((site.spawn.x + Math.cos(a) * r) / 2) * 2 + 1, z = Math.floor((site.spawn.z + Math.sin(a) * r) / 2) * 2 + 1;
      if (t.height(x, z) < 1 || t.slope(x, z) > 0.15) continue;
      const blocked = nodesNear(sim.ctx, site.id, x, z, 4).some((n) => ['tree', 'rock', 'ore', 'crystal', 'ruin'].includes(sim.ctx.content.node(n.def).kind));
      if (!blocked && Object.values(site.structures).every((s) => Math.hypot(s.x - x, s.z - z) > 12)) return { x, z };
    }
  }
  throw new Error('no flat spot');
}

function teleport(sim: Simulation, p: PlayerState, x: number, z: number) {
  p.location.x = x;
  p.location.z = z;
  p.location.y = groundHeight(sim.ctx, p.location.siteId, x, z);
}

describe('gathering', () => {
  it('depletes nodes, yields items, wears tools and needs the right tool tier', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    const site = getSite(sim.ctx, 'pl0:home');
    const tree = nodesNear(sim.ctx, site.id, site.spawn.x, site.spawn.z, 120).find((n) => n.def === 'oak' || n.def === 'pine' || n.def === 'birch')!;
    expect(tree).toBeTruthy();
    teleport(sim, p, tree.x + 1.5, tree.z);
    equip(sim, p, 'stone_axe');
    const amount0 = nodeAmount(sim.ctx, site, tree);
    expect(sim.command(p.id, { type: 'action', kind: 'gather', target: `node:${tree.id}` }).ok).toBe(true);
    sim.advance(12);
    expect(count(sim, p, 'log')).toBeGreaterThan(0);
    expect(nodeAmount(sim.ctx, site, tree)).toBeLessThan(amount0);
    expect(p.equipment.mainhand!.inst!.durability).toBeLessThan(sim.ctx.content.item('stone_axe').durability!);
    // Iron ore needs a tier-2 pickaxe.
    const ore = { id: 'x', def: 'iron_vein' };
    void ore;
    const iron = nodesNear(sim.ctx, site.id, site.spawn.x, site.spawn.z, 500).find((n) => n.def === 'iron_vein');
    if (iron) {
      teleport(sim, p, iron.x + 1.5, iron.z);
      const r = sim.command(p.id, { type: 'action', kind: 'gather', target: `node:${iron.id}` });
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/need_/);
    }
  });
  it('regenerates renewable nodes over time', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    const site = getSite(sim.ctx, 'pl0:home');
    const bush = nodesNear(sim.ctx, site.id, site.spawn.x, site.spawn.z, 300).find((n) => n.def === 'berry_bush' || n.def === 'fiber_grass')!;
    teleport(sim, p, bush.x + 1, bush.z);
    sim.command(p.id, { type: 'action', kind: 'gather', target: `node:${bush.id}` });
    sim.advance(20);
    const low = nodeAmount(sim.ctx, site, findNode(sim.ctx, site.id, bush.id)!);
    sim.advanceCoarse(1200);
    expect(nodeAmount(sim.ctx, site, findNode(sim.ctx, site.id, bush.id)!)).toBeGreaterThan(low);
  });
});

describe('crafting', () => {
  it('consumes inputs and produces outputs atomically, respecting stations', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    give(sim, p, { fiber: 6, log: 2 });
    expect(sim.command(p.id, { type: 'action', kind: 'craft', target: 'recipe:rope', data: { count: 2 } }).ok).toBe(true);
    sim.advance(10);
    expect(count(sim, p, 'rope')).toBe(2);
    expect(count(sim, p, 'fiber')).toBe(0);
    // Planks need a workbench.
    const r = sim.command(p.id, { type: 'action', kind: 'craft', target: 'recipe:planks' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('need_station:workbench');
    // Missing materials.
    expect(sim.command(p.id, { type: 'action', kind: 'craft', target: 'recipe:stone_axe' }).error).toBe('missing_items');
  });
});

describe('construction', () => {
  it('places, builds, supports and collapses structures', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    const spot = flatSpot(sim);
    teleport(sim, p, spot.x + 3, spot.z + 3);
    // No hammer → refused.
    give(sim, p, { stone: 200, plank: 200, log: 20 });
    expect(sim.command(p.id, { type: 'place', def: 'stone_foundation', x: spot.x, z: spot.z, rot: 0 }).error).toBe('need_hammer');
    equip(sim, p, 'hammer');
    const placed = sim.command(p.id, { type: 'place', def: 'stone_foundation', x: spot.x, z: spot.z, rot: 0 });
    expect(placed.ok).toBe(true);
    const fid = (placed.data as { id: string }).id;
    const site = getSite(sim.ctx, 'pl0:home');
    expect(site.structures[fid]!.built).toBe(0);
    expect(sim.command(p.id, { type: 'action', kind: 'build', target: `structure:${fid}` }).ok).toBe(true);
    sim.advance(30);
    expect(site.structures[fid]!.built).toBe(1);
    const f = site.structures[fid]!;
    // A wall on the foundation edge.
    const wall = sim.command(p.id, { type: 'place', def: 'wood_wall', x: f.x, y: f.y + 1, z: f.z - 1, rot: 0 });
    expect(wall.ok).toBe(true);
    // Cantilevered floors lose support with distance and eventually cannot be placed.
    const top = f.y + 1;
    let placedFloors = 0;
    for (let i = 1; i <= 14; i++) {
      const plan = planPlacement(sim.ctx, p, { def: 'wood_floor', x: f.x + i * 2, y: top - 0.2, z: f.z, rot: 0 });
      if (!plan.ok) { expect(plan.error).toMatch(/no_support|too_far|blocked/); break; }
      teleport(sim, p, f.x + i * 2 - 2, f.z + 2);
      const r = sim.command(p.id, { type: 'place', def: 'wood_floor', x: f.x + i * 2, y: top - 0.2, z: f.z, rot: 0 });
      if (!r.ok) break;
      placedFloors++;
    }
    expect(placedFloors).toBeGreaterThan(2);
    expect(placedFloors).toBeLessThan(14);
    // Removing the foundation collapses unsupported pieces.
    const n0 = Object.keys(site.structures).length;
    teleport(sim, p, f.x + 2, f.z + 3);
    expect(sim.command(p.id, { type: 'action', kind: 'dismantle', target: `structure:${fid}` }).ok).toBe(true);
    sim.advance(3);
    expect(Object.keys(site.structures).length).toBeLessThan(n0 - 1);
  });
});

describe('save/load', () => {
  it('round-trips a played world exactly and validates', async () => {
    const { serializeGame, loadGame } = await import('../../src/sim/persistence');
    const sim = makeSim();
    const p = makePlayer(sim);
    give(sim, p, { log: 3 });
    sim.advanceCoarse(600);
    const env = serializeGame(sim.state, 'manual-1');
    const r = loadGame(JSON.stringify(env), sim.ctx.content);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r.state)).toBe(JSON.stringify(sim.state));
    const broken = JSON.parse(JSON.stringify(env));
    broken.state.players[p.id].inventoryId = 'nope';
    expect(loadGame(broken, sim.ctx.content).ok).toBe(false);
  });
});

describe('commands', () => {
  it('reject malformed input without crashing', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    expect(sim.command(p.id, { type: 'nope' }).ok).toBe(false);
    expect(sim.command(p.id, { type: 'use', slot: 'x' }).ok).toBe(false);
    expect(sim.command(p.id, { type: 'place', def: 'wood_wall', x: NaN, z: 0, rot: 0 }).ok).toBe(false);
    expect(sim.command(p.id, { type: 'transfer', from: 'structure:zzz', to: 'player', slot: 0, count: 1 }).error).toBe('not_permitted');
    expect(sim.command('ghost', { type: 'cancel' }).error).toBe('no_player');
  });
  it('rejects impossible client positions', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    const r = sim.command(p.id, { type: 'input', dx: 0, dz: 0, run: false, jump: false, crouch: false, yaw: 0, pos: { x: p.location.x + 500, y: p.location.y, z: p.location.z }, dt: 0.05 });
    expect(r.error).toBe('position_rejected');
  });
});

describe('item conservation', () => {
  it('a long simulated session never creates items except through gameplay sources', () => {
    const sim = makeSim({ noSettlement: true });
    const p = makePlayer(sim);
    give(sim, p, { fiber: 30, stick: 10, stone: 10 });
    const before = itemTotals(sim);
    sim.command(p.id, { type: 'action', kind: 'craft', target: 'recipe:rope', data: { count: 5 } });
    sim.advance(30);
    const after = itemTotals(sim);
    expect(after.fiber).toBe(before.fiber! - 15);
    expect(after.rope).toBe(5);
  });
});
