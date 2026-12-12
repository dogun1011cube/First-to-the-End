/**
 * Settler builds and ages: what a newcomer is rolled, how the years pass, and what build and age
 * change (walking, rest, lessons, health).
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer } from '../helpers';
import { createNpc, NPC_HP, traitsOf } from '../../src/sim/settlement/npcs';
import { teach } from '../../src/sim/settlement/social';
import {
  ageGrey, ageOf, bornOf, buildOf, hardiness, learnMult, MAX_AGE, MIN_AGE, restMult, stageOf, teachMult, walkMult, YEAR,
} from '../../src/sim/settlement/body';
import type { NpcState } from '../../src/sim/settlement/state';

function world() {
  const sim = makeSim();
  sim.state.meta.settings.enemies.enabled = false;
  const p = makePlayer(sim, 'survivor', 'creative');
  sim.advance(0.5);
  const at = (i: number) => ({ x: p.location.x + 4 + (i % 10), y: p.location.y });
  const make = (i: number, extra: Partial<Parameters<typeof createNpc>[1]> = {}) => createNpc(sim.ctx, { role: 'settler', ...at(i), job: 'idle', ...extra });
  return { sim, p, make };
}

/** Pin a settler's age (and the birthday count, so the next update does not throw a party). */
function setAge(sim: ReturnType<typeof makeSim>, n: NpcState, years: number): void {
  n.born = sim.ctx.now - years * YEAR;
  n.years = Math.floor(years);
}

describe('settler builds and ages', () => {
  it('newcomers get a build, a height and an age; young, adults and elders all turn up, and hair greys with age', () => {
    const { sim, make } = world();
    const people = Array.from({ length: 80 }, (_, i) => make(i));
    const stages = new Set<string>(), builds = new Set<string>(), heights = new Set<number>();
    for (const n of people) {
      const age = ageOf(sim.ctx, n);
      expect(n.born).toBeDefined();
      expect(age).toBeGreaterThanOrEqual(MIN_AGE - 0.01);
      expect(age).toBeLessThanOrEqual(MAX_AGE + 0.01);
      expect(n.years).toBe(Math.floor(age + 1e-9));
      expect(n.appearance.body).toBeGreaterThanOrEqual(0);
      expect(n.appearance.body).toBeLessThanOrEqual(3);
      expect([undefined, -1, 1]).toContain(n.appearance.height);
      stages.add(stageOf(age));
      builds.add(buildOf(n.appearance));
      heights.add(n.appearance.height ?? 0);
      // Grey at least as much as the years give; the young are not grey at all.
      expect(n.appearance.grey ?? 0).toBeGreaterThanOrEqual(ageGrey(age));
      if (stageOf(age) === 'young') expect(n.appearance.grey ?? 0).toBe(0);
      // Hardier builds have more health (traits aside).
      const traitHp = traitsOf(sim.ctx, n).reduce((m, t) => m * (t.health ?? 1), 1);
      expect(n.maxHp).toBe(Math.round(Math.round(NPC_HP * traitHp) * hardiness(buildOf(n.appearance))));
    }
    expect([...stages].sort()).toEqual(['adult', 'elder', 'young']);
    expect([...builds].sort()).toEqual(['average', 'broad', 'slim', 'stout']);
    expect([...heights].sort()).toEqual([-1, 0, 1]);
    const elders = people.filter((n) => stageOf(ageOf(sim.ctx, n)) === 'elder');
    expect(elders.every((n) => (n.appearance.grey ?? 0) > 0)).toBe(true);
  });

  it('settlers grow older: a birthday is a good day and the village hears of it', () => {
    const { sim, make } = world();
    const n = make(0);
    setAge(sim, n, 30.999); // the 31st birthday is about 40 seconds away
    const before = n.years!;
    sim.advance(5);
    expect(n.years).toBe(before);
    expect(n.memories.some((m) => m.id === 'birthday')).toBe(false);
    sim.advance(60);
    expect(n.years).toBe(31);
    expect(Math.floor(ageOf(sim.ctx, n))).toBe(31);
    expect(n.memories.some((m) => m.id === 'birthday' && m.mood > 0)).toBe(true);
    const note = sim.ctx.transient.notices.find((x) => x.key === 'msg.birthday');
    expect(note?.params).toMatchObject({ nameKo: n.name.ko, age: 31 });
  });

  it('settlers from saves before ages get a steady age from their id, and no party for it', () => {
    const { sim, make } = world();
    const n = make(0);
    delete n.born;
    delete n.years;
    const a = ageOf(sim.ctx, n);
    expect(ageOf(sim.ctx, n)).toBe(a);
    expect(bornOf({ id: n.id, arrivedAt: n.arrivedAt })).toBe(bornOf(n));
    expect(a).toBeGreaterThanOrEqual(MIN_AGE);
    expect(a).toBeLessThanOrEqual(MAX_AGE + 1);
    sim.advance(3);
    expect(n.years).toBe(Math.floor(ageOf(sim.ctx, n)));
    expect(n.memories.some((m) => m.id === 'birthday')).toBe(false);
  });

  it('build and age change how settlers walk, rest and learn', () => {
    const { sim, make } = world();
    const [quick, plain, slow] = [make(0), make(1), make(2)];
    quick.appearance.body = 2; setAge(sim, quick, 20);
    plain.appearance.body = 0; setAge(sim, plain, 40);
    slow.appearance.body = 3; setAge(sim, slow, 66);
    const ctx = sim.ctx;
    expect(walkMult(ctx, quick)).toBeGreaterThan(walkMult(ctx, plain));
    expect(walkMult(ctx, plain)).toBe(1);
    expect(walkMult(ctx, slow)).toBeLessThan(walkMult(ctx, plain));
    expect(restMult(ctx, slow)).toBeGreaterThan(restMult(ctx, plain));
    expect(restMult(ctx, quick)).toBeLessThan(restMult(ctx, plain));
    expect(learnMult(ctx, quick)).toBeGreaterThan(learnMult(ctx, slow));
    expect(teachMult(ctx, slow)).toBeGreaterThan(teachMult(ctx, plain));

    // A lesson: an elder teaching a youngster passes on more than one adult teaching another.
    const lesson = (teacherAge: number, learnerAge: number) => {
      const [t, l] = [make(3), make(4)];
      for (const n of [t, l]) { n.traits = []; n.opinion = {}; n.skills = { farming: 0, hauling: 0, building: 0, combat: 0 }; }
      t.skills.farming = 6;
      setAge(sim, t, teacherAge);
      setAge(sim, l, learnerAge);
      return teach(ctx, t, l)!.gain;
    };
    expect(lesson(62, 19)).toBeGreaterThan(lesson(40, 40) * 1.5);

    // Elders tire sooner over the same stretch of the day.
    for (const n of [quick, plain, slow]) { n.traits = []; n.needs.rest = 90; n.task = { kind: 'wander', x: n.x, y: n.y, since: ctx.now }; }
    sim.advance(30);
    expect(slow.needs.rest).toBeLessThan(plain.needs.rest);
    expect(quick.needs.rest).toBeGreaterThan(plain.needs.rest);
  });
});
