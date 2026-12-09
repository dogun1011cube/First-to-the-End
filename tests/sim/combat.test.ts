import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give, count } from '../helpers';
import type { Simulation } from '../../src/sim/sim';
import type { CreatureState, PlayerState, SiteState } from '../../src/sim/state';
import { createCreature, baseCapacity, capacity, populationDay, seedPopulations, suitability, PER_PLAYER_CAP, faunaStore } from '../../src/sim/ecology/fauna';
import { applyEffect } from '../../src/sim/actor/effects';
import { creatureHitsPlayer, creatureMitigation, segmentSphere, weaponOf, attackCooldown, FISTS } from '../../src/sim/combat/combat';
import { terrainOf } from '../../src/sim/world/site';
import { SEA_LEVEL } from '../../src/sim/world/terrain';
import { getInventory } from '../../src/sim/actor/inventory';
import { stat } from '../../src/sim/actor/stats';

function setup(opts: { density?: number; difficulty?: 'peaceful' | 'easy' | 'normal' | 'hard'; enemies?: boolean } = {}) {
  const sim = makeSim({ noSettlement: true });
  const s = sim.state.meta.settings;
  s.enemies.density = opts.density ?? 0;
  if (opts.enemies !== undefined) s.enemies.enabled = opts.enemies;
  if (opts.difficulty) s.difficulty = opts.difficulty;
  const p = makePlayer(sim);
  const site = sim.state.sites[p.location.siteId]!;
  return { sim, p, site };
}

/** A land point at distance d from the player in direction yaw (searching yaws if needed). */
function landAhead(sim: Simulation, p: PlayerState, d: number, flat = false): { x: number; z: number; yaw: number } {
  const t = terrainOf(sim.ctx, p.location.siteId);
  for (let k = 0; k < 32; k++) {
    const yaw = (k / 32) * Math.PI * 2;
    let ok = true;
    for (let s = 1; s <= Math.ceil(d); s++) {
      const x = p.location.x + Math.sin(yaw) * s, z = p.location.z + Math.cos(yaw) * s;
      const h = t.height(x, z);
      if (h < SEA_LEVEL + 0.3 || (flat && Math.abs(h - p.location.y) > 0.6)) { ok = false; break; }
    }
    if (ok) return { x: p.location.x + Math.sin(yaw) * d, z: p.location.z + Math.cos(yaw) * d, yaw };
  }
  throw new Error('no land direction');
}

function spawn(sim: Simulation, site: SiteState, species: string, x: number, z: number, frozen = false): CreatureState {
  const c = createCreature(sim.ctx, site, sim.ctx.content.maps.species.get(species)!, x, z);
  if (frozen) applyEffect(sim.ctx, c, c.id, 'stunned', { duration: 1e6 });
  return c;
}

function equip(sim: Simulation, p: PlayerState, item: string) {
  give(sim, p, { [item]: 1 });
  const inv = getInventory(sim.ctx, p.inventoryId);
  const slot = inv.slots.findIndex((s) => s?.item === item);
  expect(sim.command(p.id, { type: 'equip', slot }).ok).toBe(true);
}

function face(sim: Simulation, p: PlayerState, yaw: number, extra: Record<string, unknown> = {}) {
  sim.command(p.id, { type: 'input', dx: 0, dz: 0, run: false, jump: false, crouch: false, yaw, ...extra });
  p.location.yaw = yaw;
}

describe('fauna populations', () => {
  it('seeds populations only where species can live', () => {
    const { sim, site } = setup();
    sim.advance(1.1);
    expect(faunaStore(sim.ctx).seeded[site.id]).toBe(true);
    let total = 0;
    site.regions.forEach((r, ri) => {
      for (const [id, n] of Object.entries(r.pop)) {
        total += n;
        const sp = sim.ctx.content.maps.species.get(id)!;
        if (n > 0) expect(suitability(sim.ctx, site, ri, sp), `${id} in region ${ri}`).toBeGreaterThan(0);
      }
    });
    expect(total).toBeGreaterThan(20);
  });

  it('logistic growth toward capacity and predators starve without prey', () => {
    const { sim, site } = setup();
    seedPopulations(sim.ctx, site);
    const sp = sim.ctx.content.maps.species;
    const ri = site.regions.findIndex((_, i) => baseCapacity(sim.ctx, site, i, sp.get('deer')!) > 1 && baseCapacity(sim.ctx, site, i, sp.get('wolf')!) > 0.3);
    expect(ri).toBeGreaterThanOrEqual(0);
    const region = site.regions[ri]!;
    const K = capacity(sim.ctx, site, ri, sp.get('deer')!);
    region.pop.deer = K * 0.3;
    region.pop.wolf = 0;
    const before = region.pop.deer;
    populationDay(sim.ctx, site);
    expect(region.pop.deer).toBeGreaterThan(before);
    // Remove all prey: wolves decline.
    for (const q of ['deer', 'rabbit', 'boar']) region.pop[q] = 0;
    region.pop.wolf = 5;
    populationDay(sim.ctx, site);
    expect(region.pop.wolf!).toBeLessThan(5);
  });

  it('materializes individuals near players within the cap and despawns them when far', () => {
    const { sim, p, site } = setup({ density: 1 });
    sim.advance(8);
    const n = Object.keys(site.creatures).length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(PER_PLAYER_CAP + 6);
    for (const c of Object.values(site.creatures)) expect(Math.hypot(c.x - p.location.x, c.z - p.location.z)).toBeLessThan(150);
    const ids = Object.keys(site.creatures);
    p.location.x = p.location.x > 512 ? p.location.x - 420 : p.location.x + 420;
    sim.ctx.state.meta.settings.enemies.density = 0;
    sim.advance(1.1);
    for (const id of ids) {
      const c = site.creatures[id];
      if (c) expect(Math.hypot(c.x - p.location.x, c.z - p.location.z)).toBeLessThanOrEqual(150);
    }
  });

  it('spawns no hostile species when enemies are disabled', () => {
    const { sim, site } = setup({ density: 2, enemies: false });
    sim.advance(30);
    for (const c of Object.values(site.creatures)) expect(sim.ctx.content.maps.species.get(c.species)!.hostile).toBeFalsy();
  });
});

describe('player attacks', () => {
  it('melee: facing, cooldown, stamina, kill → loot, xp, population, event', () => {
    const { sim, p, site } = setup();
    equip(sim, p, 'iron_sword');
    const spot = landAhead(sim, p, 1.6);
    face(sim, p, spot.yaw);
    seedPopulations(sim.ctx, site);
    const rabbit = spawn(sim, site, 'rabbit', spot.x, spot.z, true);
    site.regions[rabbit.regionIndex]!.pop.rabbit = 5;
    const deaths: string[] = [];
    sim.ctx.events.on('entity.died', (e) => deaths.push(e.entityId));
    // Facing away: swing misses but still costs a cooldown.
    const miss = sim.command(p.id, { type: 'attack', yaw: spot.yaw + Math.PI });
    expect(miss.ok).toBe(true);
    expect((miss.data as { hit: boolean }).hit).toBe(false);
    expect(sim.command(p.id, { type: 'attack', yaw: spot.yaw }).error).toBe('cooldown');
    sim.advance(1.2);
    const stamina = p.vitals.stamina;
    const hit = sim.command(p.id, { type: 'attack', yaw: spot.yaw });
    expect(hit.ok).toBe(true);
    const data = hit.data as { hit: boolean; killed: boolean; damage: number };
    expect(data.hit).toBe(true);
    expect(data.killed).toBe(true);
    expect(p.vitals.stamina).toBeLessThan(stamina);
    expect(site.creatures[rabbit.id]).toBeUndefined();
    expect(deaths).toContain(rabbit.id);
    expect(site.regions[rabbit.regionIndex]!.pop.rabbit).toBe(4);
    expect(p.stats.kills).toBe(1);
    expect(p.progression.categoryXp.combat).toBeGreaterThan(0);
    const loot = Object.values(site.groundItems).filter((g) => Math.hypot(g.x - spot.x, g.z - spot.z) < 2).map((g) => g.stack.item);
    expect(loot).toContain('raw_meat');
    // Pick the loot up through the normal interaction path.
    const g = Object.values(site.groundItems).find((x) => x.stack.item === 'raw_meat')!;
    expect(sim.command(p.id, { type: 'interact', verb: 'pickup', target: `ground:${g.id}` }).ok).toBe(true);
    expect(count(sim, p, 'raw_meat')).toBeGreaterThan(0);
  });

  it('melee: targets out of reach are not hit; sneak attacks double damage', () => {
    const { sim, p, site } = setup();
    equip(sim, p, 'stone_spear');
    const far = landAhead(sim, p, 7);
    face(sim, p, far.yaw);
    const deer = spawn(sim, site, 'deer', far.x, far.z, true);
    const r = sim.command(p.id, { type: 'attack', yaw: far.yaw });
    expect((r.data as { hit: boolean }).hit).toBe(false);
    expect(deer.hp).toBe(deer.maxHp);
    // Move the deer into reach: unaware → sneak bonus.
    deer.x = p.location.x + Math.sin(far.yaw) * 2;
    deer.z = p.location.z + Math.cos(far.yaw) * 2;
    sim.advance(1.5);
    sim.ctx.state.meta.tick = 1000; // fixed rng tick for the roll
    const r2 = sim.command(p.id, { type: 'attack', yaw: far.yaw });
    const sneakDamage = (r2.data as { damage: number }).damage;
    expect(sneakDamage).toBeGreaterThan(0);
    // Same swing on an aware target deals about half.
    deer.ai.alert = 1;
    deer.ai.state = 'alert';
    sim.advance(1.5);
    sim.ctx.state.meta.tick = 1000;
    const r3 = sim.command(p.id, { type: 'attack', yaw: far.yaw });
    expect((r3.data as { damage: number }).damage).toBeCloseTo(sneakDamage / 2, 3);
  });

  it('ranged: needs ammunition; the projectile flies, hits and consumes the arrow', () => {
    const { sim, p, site } = setup();
    equip(sim, p, 'bow');
    // Find a direction with a clear line of fire 14 m out.
    const t = terrainOf(sim.ctx, p.location.siteId);
    let spot: { x: number; z: number; yaw: number } | null = null;
    for (let k = 0; k < 64 && !spot; k++) {
      const yaw = (k / 64) * Math.PI * 2;
      const tx = p.location.x + Math.sin(yaw) * 14, tz = p.location.z + Math.cos(yaw) * 14;
      const th = t.height(tx, tz);
      if (th < SEA_LEVEL + 0.3) continue;
      const eye = p.location.y + 1.5, aim = th + 0.7;
      let clear = true;
      for (let s = 1; s < 14; s++) {
        const y = eye + (aim - eye) * (s / 14);
        if (t.height(p.location.x + Math.sin(yaw) * s, p.location.z + Math.cos(yaw) * s) > y - 0.4) { clear = false; break; }
      }
      if (clear) spot = { x: tx, z: tz, yaw };
    }
    if (!spot) throw new Error('no clear line of fire');
    face(sim, p, spot.yaw);
    expect(sim.command(p.id, { type: 'attack', yaw: spot.yaw }).error).toBe('no_ammo');
    give(sim, p, { arrow: 5 });
    const deer = spawn(sim, site, 'deer', spot.x, spot.z, true);
    const h = 0.32 * Math.cbrt(85);
    const dy = deer.y + h * 0.5 - (p.location.y + 1.5);
    const pitch = Math.atan2(dy + 0.5 * 4.9 * (14 / 40) ** 2, 14);
    const r = sim.command(p.id, { type: 'attack', yaw: spot.yaw, pitch });
    expect(r.ok).toBe(true);
    expect(sim.ctx.transient.projectiles.length).toBe(1);
    expect(count(sim, p, 'arrow')).toBe(4);
    sim.advance(1.5);
    expect(sim.ctx.transient.projectiles.length).toBe(0);
    expect(deer.hp).toBeLessThan(deer.maxHp);
  });

  it('weapon stats: cooldown scales with attack speed; fists are the fallback', () => {
    const { sim, p } = setup();
    expect(weaponOf(sim.ctx, p).def).toBe(FISTS);
    expect(attackCooldown(sim.ctx, p)).toBeCloseTo(FISTS.cooldown / stat(sim.ctx, p, 'attack_speed'), 6);
  });
});

describe('creature behaviour', () => {
  it('a hostile wolf notices, chases and wounds a standing player', () => {
    const { sim, p, site } = setup({ difficulty: 'normal' });
    const spot = landAhead(sim, p, 7);
    face(sim, p, spot.yaw);
    const wolf = spawn(sim, site, 'wolf', spot.x, spot.z);
    const hp = p.vitals.health;
    const states = new Set<string>();
    for (let i = 0; i < 300 && p.vitals.health >= hp; i++) { sim.advance(0.05); states.add(wolf.ai.state); }
    expect(states.has('chase')).toBe(true);
    expect(p.vitals.health).toBeLessThan(hp);
  });

  it('guarding reduces frontal damage; dodging avoids it', () => {
    const run = (block: boolean) => {
      const { sim, p, site } = setup({ difficulty: 'normal' });
      const spot = landAhead(sim, p, 1.5);
      face(sim, p, spot.yaw, { block });
      const wolf = spawn(sim, site, 'wolf', spot.x, spot.z);
      p.vitals.stamina = 60;
      const hits: Array<{ damage: number; blocked: number }> = [];
      sim.ctx.events.on('combat.hit', (e) => { if (e.target === p.id) hits.push(e); });
      creatureHitsPlayer(sim.ctx, wolf, p);
      return { hit: hits[0]!, sim, p, wolf };
    };
    const open = run(false);
    const guarded = run(true);
    expect(guarded.hit.blocked).toBeGreaterThan(0);
    expect(guarded.hit.damage).toBeLessThan(open.hit.damage);
    // Dodge grants invulnerability frames.
    const d = run(false);
    expect(d.sim.command(d.p.id, { type: 'dodge', dx: 1, dz: 0 }).ok).toBe(true);
    expect(creatureHitsPlayer(d.sim.ctx, d.wolf, d.p)).toBe(-1);
    expect(d.sim.command(d.p.id, { type: 'dodge', dx: 1, dz: 0 }).error).toBe('cooldown');
  });

  it('peaceful difficulty: hostile species never attack', () => {
    const { sim, p, site } = setup({ difficulty: 'peaceful' });
    const spot = landAhead(sim, p, 5);
    spawn(sim, site, 'wolf', spot.x, spot.z);
    let hits = 0;
    sim.ctx.events.on('combat.hit', (e) => { if (e.target === p.id) hits++; });
    sim.advance(20);
    expect(hits).toBe(0);
  });

  it('hurt prey flees while a hurt boar retaliates', () => {
    const { sim, p, site } = setup({ difficulty: 'normal' });
    equip(sim, p, 'flint_knife');
    const spot = landAhead(sim, p, 1.4);
    face(sim, p, spot.yaw);
    const deer = spawn(sim, site, 'deer', spot.x, spot.z);
    deer.hp = deer.maxHp = 500;
    sim.command(p.id, { type: 'attack', yaw: spot.yaw });
    sim.advance(0.1);
    expect(deer.ai.state).toBe('flee');
    delete site.creatures[deer.id];
    const boar = spawn(sim, site, 'boar', spot.x, spot.z);
    boar.hp = boar.maxHp = 500;
    sim.advance(1);
    sim.command(p.id, { type: 'attack', yaw: spot.yaw });
    sim.advance(0.1);
    expect(['chase', 'windup', 'recover']).toContain(boar.ai.state);
  });

  it('status effects damage creatures over time and credit the source', () => {
    const { sim, p, site } = setup();
    const spot = landAhead(sim, p, 40);
    const deer = spawn(sim, site, 'deer', spot.x, spot.z);
    applyEffect(sim.ctx, deer, deer.id, 'bleeding', { stacks: 5, source: p.id });
    sim.advance(8);
    expect(deer.hp).toBeLessThan(deer.maxHp);
  });

  it('leashed chasers give up and return home', () => {
    const { sim, p, site } = setup({ difficulty: 'normal' });
    const spot = landAhead(sim, p, 4);
    const wolf = spawn(sim, site, 'wolf', spot.x, spot.z);
    wolf.ai.state = 'chase'; wolf.ai.target = p.id; wolf.ai.until = sim.ctx.now + 30;
    wolf.ai.homeX = wolf.x + 80;
    sim.advance(0.1);
    expect(wolf.ai.state).toBe('return');
  });

  it('hungry predators hunt nearby prey individuals', () => {
    const { sim, p, site } = setup({ difficulty: 'normal' });
    const a = landAhead(sim, p, 70);
    const wolf = spawn(sim, site, 'wolf', a.x, a.z);
    wolf.traits!.hunger = 1;
    const rabbit = spawn(sim, site, 'rabbit', a.x + 3, a.z);
    let killer: string | undefined;
    sim.ctx.events.on('entity.died', (e) => { if (e.entityId === rabbit.id) killer = e.killer; });
    for (let i = 0; i < 600 && !killer; i++) sim.advance(0.05);
    expect(killer).toBe(wolf.id);
    expect(wolf.traits!.hunger).toBeLessThan(0.1);
  });
});

describe('combat math', () => {
  it('armor mitigation and vulnerabilities', () => {
    const sim = makeSim({ noSettlement: true });
    const sp = sim.ctx.content.maps.species;
    expect(creatureMitigation(sp.get('bear'), 'physical')).toBeCloseTo(50 / 60, 6);
    expect(creatureMitigation(sp.get('ice_wolf'), 'thermal')).toBeCloseTo(50 / 40, 6);
    expect(creatureMitigation(sp.get('deer'), 'physical', true)).toBeCloseTo(0.8, 6);
  });
  it('segment-sphere intersection', () => {
    expect(segmentSphere(0, 0, 0, 10, 0, 0, 5, 0, 0, 1)).toBeCloseTo(0.4, 6);
    expect(segmentSphere(0, 0, 0, 10, 0, 0, 5, 3, 0, 1)).toBe(-1);
    expect(segmentSphere(0, 0, 0, 1, 0, 0, 5, 0, 0, 1)).toBe(-1);
  });
});

describe('determinism and persistence', () => {
  it('identical worlds and inputs produce identical wildlife', () => {
    const run = () => {
      const { sim } = setup({ density: 1 });
      sim.advance(40);
      return JSON.stringify(Object.values(sim.state.sites)[0]!.creatures);
    };
    expect(run()).toBe(run());
  });
  it('creatures survive a save/load round-trip', async () => {
    const { serializeGame, loadGame } = await import('../../src/sim/persistence');
    const { sim, site } = setup({ density: 1 });
    sim.advance(6);
    expect(Object.keys(site.creatures).length).toBeGreaterThan(0);
    const r = loadGame(JSON.stringify(serializeGame(sim.state, 's')), sim.ctx.content);
    expect(r.ok).toBe(true);
    expect(Object.keys(r.state!.sites[site.id]!.creatures)).toEqual(Object.keys(site.creatures));
  });
});
