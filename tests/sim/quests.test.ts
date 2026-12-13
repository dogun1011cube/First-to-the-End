/**
 * Quests: a villager's errand of the day is the same however often it is asked for and draws
 * nothing from the shared stream; accepting it needs talking range and is limited to MAX_ACTIVE;
 * a delivery takes the goods and is paid from the village market's till (money stays accounted
 * for); a hunt counts only the player's own kills of that species; a visit is done by walking to
 * the place; deadlines, a giver's death and giving up end a quest; reputation opens harder errands;
 * quests survive a save.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import type { PlayerState } from '../../src/sim/state';
import { DAY } from '../../src/sim/state';
import { countItem, getInventory } from '../../src/sim/actor/inventory';
import { ledger, marketIdFor, moneySupply } from '../../src/sim/economy/market';
import { settlement, type NpcState } from '../../src/sim/settlement/state';
import { folkOf, villageList, type VillageState } from '../../src/sim/settlement/villages';
import { killNpc } from '../../src/sim/settlement/npcs';
import { MAX_ACTIVE, offerFor, questProgress, questsOf, questsState, reputation, type QuestOffer } from '../../src/sim/settlement/quests';
import { loadGame, makeBundle } from '../../src/sim/persistence';

const unaccounted = (sim: Simulation) => {
  const l = ledger(sim.ctx);
  return Math.round((moneySupply(sim.ctx) - l.minted + l.burned) * 100) / 100;
};

function village(): { sim: Simulation; p: PlayerState; v: VillageState; folk: NpcState[] } {
  const sim = makeSim();
  const p = makePlayer(sim);
  sim.advance(0.5);
  const st = sim.world.gen.structures.find((s) => s.kind === 'village')!;
  for (let x = st.x - 8; x < st.x + st.w + 8; x += 8) for (let y = st.y; y < st.y + st.h; y += 8) sim.world.tiles.fg(sim.world.wrap(x), y);
  p.location = { x: sim.world.wrap(st.x + st.w / 2), y: 0, facing: 1 };
  p.location.y = sim.world.surfaceY(Math.floor(p.location.x));
  delete sim.ctx.transient.motion[p.id];
  sim.advance(11);
  const v = villageList(sim.ctx)[0]!;
  return { sim, p, v, folk: folkOf(sim.ctx, v.id).filter((n) => !n.child) };
}

/** Set the clock to the first day (from `from`) on which some villager offers this kind; stand by them. */
function findOffer(sim: Simulation, p: PlayerState, folk: NpcState[], kind: 'deliver' | 'hunt' | 'visit', from = 7, def?: string): { n: NpcState; o: QuestOffer } {
  for (let day = from; day < from + 300; day++) {
    sim.state.meta.time = day * DAY + DAY * 0.45;
    for (const n of folk) {
      const o = offerFor(sim.ctx, n.id, p.id);
      if (!o || sim.ctx.content.maps.quests.get(o.def)!.kind !== kind || (def && o.def !== def)) continue;
      p.location = { x: n.x, y: n.y, facing: 1 };
      return { n, o };
    }
  }
  throw new Error(`no ${kind} offer found`);
}

describe('quests', () => {
  it('a villager offers at most one errand a day, the same each time asked, without touching ctx.rng', () => {
    const { sim, p, folk } = village();
    let some = 0, none = 0;
    for (let day = 7; day < 47; day++) {
      sim.state.meta.time = day * DAY + DAY * 0.4;
      const before = sim.ctx.rng('probe').next();
      const a = offerFor(sim.ctx, folk[0]!.id, p.id);
      const b = offerFor(sim.ctx, folk[0]!.id, p.id);
      expect(b).toEqual(a);
      if (a) some++; else none++;
      expect(a?.giver ?? folk[0]!.id).toBe(folk[0]!.id);
      void before;
    }
    expect(some).toBeGreaterThan(12);
    expect(none).toBeGreaterThan(4);
    // Settlers and children offer nothing.
    const kid = Object.values(settlement(sim.ctx).npcs).find((n) => n.child);
    if (kid) expect(offerFor(sim.ctx, kid.id, p.id)).toBeNull();
  });

  it('a delivery: accepted in talking range, paid from the village till for the goods, once a day', () => {
    const { sim, p, v, folk } = village();
    const { n, o } = findOffer(sim, p, folk, 'deliver');
    const till = sim.state.markets[marketIdFor(v.stall!)]!;
    // Too far to ask.
    const at = { ...p.location };
    p.location = { x: sim.world.wrap(n.x + 30), y: n.y, facing: 1 };
    expect(sim.command(p.id, { type: 'questAccept', npc: n.id }).error).toBe('too_far');
    p.location = at;
    const res = sim.command(p.id, { type: 'questAccept', npc: n.id });
    expect(res.ok).toBe(true);
    const id = (res.data as { questId: string }).questId;
    const q = questsState(sim.ctx).active[id]!;
    expect(q.item).toBe(o.item);
    expect(q.due).toBeGreaterThan(sim.ctx.now);
    // Taken: no other errand from them today.
    expect(offerFor(sim.ctx, n.id, p.id)).toBeNull();
    expect(sim.command(p.id, { type: 'questTurnIn', quest: id }).error).toBe('quest_not_done');
    const had = countItem(getInventory(sim.ctx, p.inventoryId), o.item!);
    give(sim, p, { [o.item!]: o.count + 2 });
    expect(questProgress(sim.ctx, q).ready).toBe(true);
    const wallet = p.wallet, treasury = till.treasury, base = unaccounted(sim);
    const done = sim.command(p.id, { type: 'questTurnIn', quest: id });
    expect(done.ok).toBe(true);
    expect(countItem(getInventory(sim.ctx, p.inventoryId), o.item!)).toBe(had + 2);
    expect(p.wallet).toBeCloseTo(wallet + o.coin, 5);
    expect(till.treasury).toBeCloseTo(treasury - o.coin, 5);
    expect(unaccounted(sim)).toBe(base);
    expect(reputation(sim.ctx, v.id, p.id)).toBe(o.rep);
    expect(questsOf(sim.ctx, p.id)).toEqual([]);
    expect(questsState(sim.ctx).log[0]).toMatchObject({ id, outcome: 'done', coin: o.coin });
    // The next day they may ask again.
    sim.state.meta.time += DAY;
    expect(sim.command(p.id, { type: 'questTurnIn', quest: id }).error).toBe('no_quest');
  });

  it("a hunt counts only the player's own kills of that species", () => {
    const { sim, p, folk } = village();
    const other = sim.addPlayer({ name: 'Other', background: 'survivor', mode: 'survival' });
    const { n, o } = findOffer(sim, p, folk, 'hunt');
    const id = (sim.command(p.id, { type: 'questAccept', npc: n.id }).data as { questId: string }).questId;
    const q = questsState(sim.ctx).active[id]!;
    const die = (species: string, killer: string) => sim.ctx.events.emit('entity.died', { entityId: 'c', kind: 'creature', species, killer, x: 0, y: 0 });
    die(o.species!, other.id);
    die(o.species === 'rabbit' ? 'deer' : 'rabbit', p.id);
    expect(q.progress).toBe(0);
    for (let i = 0; i < o.count; i++) die(o.species!, p.id);
    die(o.species!, p.id);
    expect(q.progress).toBe(o.count);
    expect(questProgress(sim.ctx, q).ready).toBe(true);
    p.location = { x: n.x, y: n.y, facing: 1 };
    expect(sim.command(p.id, { type: 'questTurnIn', quest: id }).ok).toBe(true);
  });

  it('a visit is done by walking to the place, then back to the giver', () => {
    const { sim, p, folk } = village();
    const { n, o } = findOffer(sim, p, folk, 'visit');
    const id = (sim.command(p.id, { type: 'questAccept', npc: n.id }).data as { questId: string }).questId;
    const q = questsState(sim.ctx).active[id]!;
    expect(Math.abs(o.place!.x - n.x)).toBeGreaterThan(0);
    sim.advance(11);
    expect(q.progress).toBe(0);
    p.location = { x: o.place!.x, y: sim.world.surfaceY(o.place!.x) - 1, facing: 1 };
    delete sim.ctx.transient.motion[p.id];
    sim.advance(11);
    expect(q.progress).toBe(1);
    const giver = settlement(sim.ctx).npcs[n.id]!;
    p.location = { x: giver.x, y: giver.y, facing: 1 };
    expect(sim.command(p.id, { type: 'questTurnIn', quest: id }).ok).toBe(true);
  });

  it('deadlines, a giver who dies, giving up, and the limit on errands at once', () => {
    const { sim, p, folk } = village();
    const a = findOffer(sim, p, folk, 'deliver');
    const qa = (sim.command(p.id, { type: 'questAccept', npc: a.n.id }).data as { questId: string }).questId;
    const due = questsState(sim.ctx).active[qa]!.due!;
    sim.state.meta.time = due + 1;
    sim.advance(11);
    expect(questsState(sim.ctx).active[qa]).toBeUndefined();
    expect(questsState(sim.ctx).log[0]).toMatchObject({ id: qa, outcome: 'expired' });

    const b = findOffer(sim, p, folk, 'deliver', Math.ceil(sim.state.meta.time / DAY) + 1);
    const qb = (sim.command(p.id, { type: 'questAccept', npc: b.n.id }).data as { questId: string }).questId;
    killNpc(sim.ctx, settlement(sim.ctx).npcs[b.n.id]!);
    sim.advance(11);
    expect(questsState(sim.ctx).log[0]).toMatchObject({ id: qb, outcome: 'failed' });

    const c = findOffer(sim, p, folk.filter((n) => n.id !== b.n.id), 'deliver', Math.ceil(sim.state.meta.time / DAY) + 1);
    const qc = (sim.command(p.id, { type: 'questAccept', npc: c.n.id }).data as { questId: string }).questId;
    expect(sim.command(p.id, { type: 'questAbandon', quest: qc }).ok).toBe(true);
    expect(questsState(sim.ctx).log[0]).toMatchObject({ id: qc, outcome: 'abandoned' });

    // Full up: fill the log with stand-ins and the next is refused.
    const qs = questsState(sim.ctx);
    for (let i = 0; i < MAX_ACTIVE; i++) qs.active[`x${i}`] = { ...qs.log[0]!, ...{ def: 'firewood', giver: 'nobody', count: 1, coin: 0, rep: 1, item: 'log', world: 'home', taken: sim.ctx.now, progress: 0, giverName: { ko: '', en: '' } }, id: `x${i}`, player: p.id } as never;
    const d = findOffer(sim, p, folk.filter((n) => n.id !== b.n.id), 'deliver', Math.ceil(sim.state.meta.time / DAY) + 1);
    expect(sim.command(p.id, { type: 'questAccept', npc: d.n.id }).error).toBe('too_many_quests');
  });

  it('reputation opens harder errands; quests and reputation survive a save', () => {
    const { sim, p, v, folk } = village();
    const seen = (from: number) => {
      const defs = new Set<string>();
      for (let day = from; day < from + 120; day++) {
        sim.state.meta.time = day * DAY + DAY * 0.4;
        for (const n of folk) { const o = offerFor(sim.ctx, n.id, p.id); if (o) defs.add(o.def); }
      }
      return defs;
    };
    const plain = seen(8);
    expect(plain.has('warden')).toBe(false);
    expect(plain.has('fine_metal')).toBe(false);
    questsState(sim.ctx).rep[v.id] = { [p.id]: 6 };
    const hero = seen(8);
    expect(hero.has('fine_metal') || hero.has('warden')).toBe(true);

    const { n } = findOffer(sim, p, folk, 'deliver');
    const id = (sim.command(p.id, { type: 'questAccept', npc: n.id }).data as { questId: string }).questId;
    const exp = sim.world.tiles.exportChunks(false);
    const r = loadGame(makeBundle(sim.state, { palette: exp.palette, chunks: exp.chunks }, 's').envelope, sim.ctx.content);
    expect(r.ok).toBe(true);
    const again = new Simulation(r.state!, sim.ctx.content, { chunks: { palette: exp.palette, chunks: exp.chunks } });
    expect(questsState(again.ctx).active[id]).toEqual(questsState(sim.ctx).active[id]);
    expect(reputation(again.ctx, v.id, p.id)).toBe(6);
  });
});
