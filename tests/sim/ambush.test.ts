/**
 * Caravan ambushes and escorts: an ambush planned for a leg is the same on every copy of the
 * world; unseen, an unguarded caravan is robbed of part of its cargo (never more than it carries,
 * money untouched) while hired guards usually drive the beasts off; guards are paid from the home
 * treasury each leg and burned in the ledger; with a player by, beasts spring at the caravan,
 * which stands still until they are killed, and the defenders are paid from the treasury of the
 * market whose goods it carries; nobody may hire guards for a route that is not theirs, nor for
 * the world's own; ambushes and escorts survive a save.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer } from '../helpers';
import { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { DAY } from '../../src/sim/state';
import { ensureGood, ledger, marketIdFor, moneySupply, refreshPrice } from '../../src/sim/economy/market';
import { caravanAt, routeList, tradeState, type TradeRoute } from '../../src/sim/economy/routes';
import { AMBUSH_CHANCE, cargoCount, ESCORT_FEE, LIVE_TIME, planLeg, updateAmbushes } from '../../src/sim/economy/ambush';
import { placeObject } from '../../src/sim/world/objects';
import { META_PLACED } from '../../src/sim/world/constants';
import { loadGame, makeBundle } from '../../src/sim/persistence';

const unaccounted = (sim: Simulation) => {
  const l = ledger(sim.ctx);
  return Math.round((moneySupply(sim.ctx) - l.minted + l.burned) * 100) / 100;
};

function placePost(sim: Simulation, p: PlayerState): ObjectState {
  const w = sim.world;
  const x = Math.floor(p.location.x) + 2;
  let gy = Math.floor(p.location.y) - 4;
  while (!w.solidAt(x, gy + 1)) gy++;
  for (let dx = 0; dx < 3; dx++) {
    for (let dy = 0; dy < 4; dy++) w.tiles.setFg(x + dx, gy - dy, 0, 0);
    w.tiles.setFg(x + dx, gy + 1, w.reg.tid('stone'), META_PLACED);
  }
  return placeObject(sim.ctx, sim.ctx.content.object('trading_post'), x, gy, p.id);
}

/** A route from a new post by spawn to the trader camp, carrying a glut of ore. */
function route(): { sim: Simulation; p: PlayerState; r: TradeRoute } {
  const sim = makeSim({ seed: 'test-seed' });
  const p = makePlayer(sim);
  sim.advance(0.5);
  const post = placePost(sim, p);
  const home = sim.state.markets[marketIdFor(post.id)]!;
  const camp = sim.world.gen.structures.find((s) => s.kind === 'trader_camp')!;
  for (let x = camp.x; x < camp.x + camp.w; x += 8) for (let y = camp.y; y < camp.y + camp.h; y += 8) sim.world.tiles.fg(x, y);
  const stall = Object.values(sim.state.objects).find((o) => o.def === 'trader_stall')!;
  const far = sim.state.markets[marketIdFor(stall.id)]!;
  ensureGood(sim.ctx, home, 'iron_ore')!.stock = 90;
  refreshPrice(sim.ctx, home, 'iron_ore');
  const res = sim.command(p.id, { type: 'openTradeRoute', post: post.id, to: far.id });
  expect(res.ok).toBe(true);
  const r = tradeState(sim.ctx).routes[(res.data as { routeId: string }).routeId]!;
  expect(cargoCount(r)).toBeGreaterThan(0);
  return { sim, p, r };
}

/** Send the player far from the caravan (so an ambush is settled unseen). */
function away(sim: Simulation, p: PlayerState): void {
  p.location.x = sim.world.wrap(p.location.x + sim.world.width / 2);
}

describe('caravan ambushes and escorts', () => {
  it('plans about AMBUSH_CHANCE of legs the same way every time, part way along', () => {
    const { sim, r } = route();
    let hits = 0;
    const n = 200;
    for (let i = 0; i < n; i++) {
      r.trips = i;
      planLeg(sim.ctx, r);
      const first = r.ambush?.at;
      planLeg(sim.ctx, r);
      expect(r.ambush?.at).toBe(first);
      if (r.ambush) {
        hits++;
        expect(r.ambush.at).toBeGreaterThanOrEqual(sim.ctx.now + r.leg * 0.3);
        expect(r.ambush.at).toBeLessThanOrEqual(sim.ctx.now + r.leg * 0.7);
      }
    }
    expect(hits / n).toBeGreaterThan(AMBUSH_CHANCE - 0.12);
    expect(hits / n).toBeLessThan(AMBUSH_CHANCE + 0.12);
    // An empty caravan is never worth an ambush.
    r.cargo = {};
    for (let i = 0; i < 20; i++) { r.trips = i; planLeg(sim.ctx, r); expect(r.ambush).toBeUndefined(); }
  });

  it('unseen, an unguarded caravan loses part of its cargo; guards usually save it; money stays accounted for', () => {
    const { sim, p, r } = route();
    away(sim, p);
    const base = unaccounted(sim);
    let robbed = 0, escorted = 0;
    for (let i = 0; i < 40; i++) {
      r.cargo = { iron_ore: 40 };
      r.guarded = i % 2 === 1;
      r.trips = i;
      r.ambush = { at: sim.ctx.now - 1 };
      updateAmbushes(sim.ctx);
      expect(r.ambush).toBeUndefined();
      const left = r.cargo.iron_ore ?? 0;
      expect(left).toBeLessThanOrEqual(40);
      expect(left).toBeGreaterThanOrEqual(40 - Math.ceil(40 * 0.6));
      if (r.lastAmbush!.outcome === 'robbed') {
        expect(left).toBeLessThan(40);
        expect(r.lastAmbush!.lost).toBe(40 - left);
        if (!r.guarded) robbed++;
      } else expect(left).toBe(40);
      if (r.guarded && r.lastAmbush!.outcome === 'escorted') escorted++;
    }
    expect(robbed).toBeGreaterThan(8); // of 20 unguarded
    expect(escorted).toBeGreaterThan(12); // of 20 guarded
    expect(r.robbed).toBeGreaterThan(0);
    expect(unaccounted(sim)).toBe(base);
  });

  it('guards are hired by the route owner only, paid each leg from the home till and burned', () => {
    const { sim, p, r } = route();
    const other = sim.addPlayer({ name: 'Other', background: 'survivor', mode: 'survival' });
    expect(sim.command(other.id, { type: 'routeEscort', route: r.id, on: true }).error).toBe('not_owner');
    expect(sim.command(p.id, { type: 'routeEscort', route: 'nope', on: true }).error).toBe('no_route');
    expect(sim.command(p.id, { type: 'routeEscort', route: r.id, on: true }).ok).toBe(true);
    expect(r.escort).toBe(true);
    const home = sim.state.markets[r.a]!;
    const till = home.treasury, burned = ledger(sim.ctx).burned, base = unaccounted(sim);
    planLeg(sim.ctx, r);
    expect(r.guarded).toBe(true);
    expect(home.treasury).toBeCloseTo(till - ESCORT_FEE, 5);
    expect(ledger(sim.ctx).burned).toBeCloseTo(burned + ESCORT_FEE, 5);
    expect(unaccounted(sim)).toBe(base);
    // A till that cannot pay sends the caravan out unguarded.
    home.treasury = ESCORT_FEE - 1;
    planLeg(sim.ctx, r);
    expect(r.guarded).toBeUndefined();
    expect(home.treasury).toBe(ESCORT_FEE - 1);
    expect(sim.command(p.id, { type: 'routeEscort', route: r.id, on: false }).ok).toBe(true);
    expect(r.escort).toBeUndefined();
    // The world's own camp routes are nobody's to guard.
    r.by = 'world';
    expect(sim.command(p.id, { type: 'routeEscort', route: r.id, on: true }).error).toBe('not_owner');
  });

  it('with a player by, beasts spring at the caravan, which stands still until they are killed; the defender is paid', () => {
    const { sim, p, r } = route();
    sim.state.meta.time = Math.ceil(sim.state.meta.time / DAY) * DAY + DAY * 0.3;
    r.next = sim.ctx.now + r.leg / 2;
    const at = caravanAt(sim.ctx, r)!;
    p.location.x = sim.world.wrap(at.x + 3);
    p.location.y = sim.world.surfaceY(Math.floor(p.location.x));
    r.ambush = { at: sim.ctx.now - 1 };
    const cargo = cargoCount(r);
    const owner = sim.state.markets[r.a]!;
    owner.treasury = Math.max(owner.treasury, 200);
    const base = unaccounted(sim);
    updateAmbushes(sim.ctx);
    const foes = r.ambush!.foes!;
    expect(foes.length).toBeGreaterThanOrEqual(2);
    for (const id of foes) expect(sim.state.creatures[id]).toBeTruthy();
    expect(r.halt).toBe(sim.ctx.now);
    expect(sim.ctx.transient.notices.some((n) => n.key === 'msg.caravanAmbush' && n.playerId === p.id)).toBe(true);
    // It stands still while the fight goes on, and its arrival waits for it.
    const next0 = r.next;
    const x0 = caravanAt(sim.ctx, r)!.x;
    sim.state.meta.time += 30;
    expect(caravanAt(sim.ctx, r)!.x).toBeCloseTo(x0, 6);
    updateAmbushes(sim.ctx);
    expect(r.ambush?.started).toBeDefined();
    // The player kills them all.
    for (const id of foes) delete sim.state.creatures[id];
    const wallet = p.wallet, till = owner.treasury;
    updateAmbushes(sim.ctx);
    expect(r.ambush).toBeUndefined();
    expect(r.halt).toBeUndefined();
    expect(r.lastAmbush).toMatchObject({ outcome: 'defended', live: true, lost: 0 });
    expect(cargoCount(r)).toBe(cargo);
    expect(r.next).toBeCloseTo(next0 + 30, 5);
    expect(p.wallet).toBeGreaterThan(wallet);
    expect(owner.treasury).toBeCloseTo(till - (p.wallet - wallet), 5);
    expect(unaccounted(sim)).toBe(base);
  });

  it('a live ambush nobody drives off in time takes its share and lets the caravan go on', () => {
    const { sim, p, r } = route();
    r.next = sim.ctx.now + r.leg / 2;
    const at = caravanAt(sim.ctx, r)!;
    p.location.x = sim.world.wrap(at.x + 3);
    p.location.y = sim.world.surfaceY(Math.floor(p.location.x));
    r.ambush = { at: sim.ctx.now - 1 };
    const cargo = cargoCount(r);
    updateAmbushes(sim.ctx);
    expect(r.ambush?.started).toBeDefined();
    sim.state.meta.time += LIVE_TIME + 1;
    updateAmbushes(sim.ctx);
    expect(r.ambush).toBeUndefined();
    expect(r.lastAmbush!.outcome).toBe('robbed');
    expect(cargoCount(r)).toBeLessThan(cargo);
    expect(sim.state.history.some((h) => h.text === 'hist.caravanRobbed')).toBe(true);
  });

  it('a planned ambush, an ongoing halt and hired guards survive a save', () => {
    const { sim, p, r } = route();
    expect(sim.command(p.id, { type: 'routeEscort', route: r.id, on: true }).ok).toBe(true);
    r.ambush = { at: sim.ctx.now + 100 };
    r.halt = sim.ctx.now - 5;
    const exp = sim.world.tiles.exportChunks(false);
    const res = loadGame(makeBundle(sim.state, { palette: exp.palette, chunks: exp.chunks }, 's').envelope, sim.ctx.content);
    expect(res.ok).toBe(true);
    const back = new Simulation(res.state!, sim.ctx.content, { chunks: { palette: exp.palette, chunks: exp.chunks } });
    const r2 = routeList(back.ctx).find((x) => x.id === r.id)!;
    expect(r2.escort).toBe(true);
    expect(r2.ambush).toEqual(r.ambush);
    expect(r2.halt).toBe(r.halt);
    expect(caravanAt(back.ctx, r2)!.x).toBeCloseTo(caravanAt(sim.ctx, r)!.x, 6);
  });
});
