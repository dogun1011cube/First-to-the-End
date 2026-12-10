/**
 * Combat: a melee swing damages a creature in front of the player, a kill removes it, drops its
 * loot and lowers its region's population; creature attacks hurt the player; death on normal
 * difficulty leaves the inventory in a death pack and respawn restores the player at the spawn.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, hold } from '../helpers';
import { regionIndex, spawnCreature, getRegion } from '../../src/sim/ecology/creatures';
import { creatureAttack, damageCreature } from '../../src/sim/combat/combat';
import { killPlayer } from '../../src/sim/combat/damage';
import type { Simulation } from '../../src/sim/sim';
import type { PlayerState } from '../../src/sim/state';

const inputCmd = (o: Record<string, unknown>) => ({ type: 'input', left: false, right: false, up: false, down: false, jump: false, run: false, use: false, aimX: 0, aimY: 0, ...o });

/** Spawn a creature standing `dx` tiles beside the player and freeze its AI for the test. */
function spawnBeside(sim: Simulation, p: PlayerState, species: string, dx: number) {
  const ctx = sim.ctx;
  const sp = ctx.content.maps.species.get(species)!;
  const x = p.location.x + dx;
  const c = spawnCreature(ctx, sp, x, p.location.y, regionIndex(ctx, x));
  return c;
}

describe('combat', () => {
  it('a melee swing damages a creature in front of the player and a kill drops loot', () => {
    const sim = makeSim({ settings: { difficulty: 'normal' } });
    const p = makePlayer(sim);
    sim.advance(0.5);
    hold(sim, p, 'flint_knife');
    const c = spawnBeside(sim, p, 'rabbit', 1.2);
    const ridx = c.region;
    getRegion(sim.ctx, ridx).pop.rabbit = Math.max(getRegion(sim.ctx, ridx).pop.rabbit ?? 0, 5);
    const pop0 = getRegion(sim.ctx, ridx).pop.rabbit!;
    const hp0 = c.hp;
    sim.command(p.id, inputCmd({ use: true, aimX: c.x, aimY: c.y - 0.4 }));
    sim.tick();
    sim.command(p.id, inputCmd({}));
    const after = sim.state.creatures[c.id];
    expect(after ? after.hp : 0).toBeLessThan(hp0);

    // Finish it off: it leaves the world, drops its loot and the region loses one rabbit.
    const drops0 = Object.keys(sim.state.drops).length;
    if (sim.state.creatures[c.id]) damageCreature(sim.ctx, sim.state.creatures[c.id]!, { physical: 999 }, p.id, undefined, false);
    expect(sim.state.creatures[c.id]).toBeUndefined();
    expect(getRegion(sim.ctx, ridx).pop.rabbit).toBe(pop0 - 1);
    const sp = sim.ctx.content.maps.species.get('rabbit')!;
    if (sp.drops?.length) expect(Object.keys(sim.state.drops).length).toBeGreaterThan(drops0);
  });

  it('swinging away from a creature misses it', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    hold(sim, p, 'flint_knife');
    const c = spawnBeside(sim, p, 'rabbit', 2.2);
    const hp0 = c.hp;
    sim.command(p.id, inputCmd({ use: true, aimX: p.location.x - 4, aimY: p.location.y - 1 }));
    sim.tick();
    sim.command(p.id, inputCmd({}));
    expect(sim.state.creatures[c.id]?.hp).toBe(hp0);
  });

  it('creature attacks hurt the player; death leaves a death pack and respawn restores the player', () => {
    const sim = makeSim({ settings: { difficulty: 'normal' } });
    const p = makePlayer(sim);
    sim.advance(0.5);
    const wolf = spawnBeside(sim, p, 'wolf', 0.8);
    const hp0 = p.vitals.health;
    creatureAttack(sim.ctx, wolf, p);
    expect(p.vitals.health).toBeLessThan(hp0);

    const items0 = sim.state.inventories[p.inventoryId]!.slots.filter(Boolean).length;
    expect(items0).toBeGreaterThan(0);
    killPlayer(sim.ctx, p, 'creature:wolf', wolf.id);
    expect(p.status.alive).toBe(false);
    expect(sim.state.inventories[p.inventoryId]!.slots.filter(Boolean).length).toBe(0);
    const pack = Object.values(sim.state.drops).find((d) => d.stack.item === 'death_pack');
    expect(pack).toBeDefined();

    const r = sim.command(p.id, { type: 'respawn' });
    expect(r.ok).toBe(true);
    expect(p.status.alive).toBe(true);
    expect(p.vitals.health).toBeGreaterThan(0);
    expect(Math.abs(p.location.x - sim.state.world.spawn.x)).toBeLessThan(8);
  });
});
