/**
 * Trading: trading posts open a market (endowment in the ledger), players buy and sell through
 * commands at the sim's quoted prices, money stays conserved (every coin that appears or leaves
 * is in the ledger), caravans restock goods and refill the till each day, a destroyed post takes
 * its till with it, and every world has a caravan stall at a trader camp a short walk from spawn.
 */
import { describe, expect, it } from 'vitest';
import { makeSim, makePlayer, give, count } from '../helpers';
import type { Simulation } from '../../src/sim/sim';
import type { ObjectState, PlayerState } from '../../src/sim/state';
import { BID_CAP, burn, ensureGood, refreshPrice, ledger, marketIdFor, marketsDay, mint, moneySupply, quoteBuy, quoteSell, RESTOCK_RATE, TREASURY_REFILL } from '../../src/sim/economy/market';
import { LEG_MIN, WORLD_ROUTE, caravanAt, caravanGround, routeList, routeTargets, tradeState } from '../../src/sim/economy/routes';
import { DAY } from '../../src/sim/state';
import { placeObject, removeObject } from '../../src/sim/world/objects';
import { FAR_CAMP_SPACING, planTraderCamp } from '../../src/sim/world/structures';
import { LIQ_FULL, LIQ_WATER, META_PLACED, zoneAt } from '../../src/sim/world/constants';

/** Money that exists beyond what the ledger accounts for: must never change. */
const unaccounted = (sim: Simulation) => {
  const l = ledger(sim.ctx);
  return Math.round((moneySupply(sim.ctx) - l.minted + l.burned) * 100) / 100;
};

/** Clear a flat spot next to the player and put a trading post on it. */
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

describe('trading', () => {
  it('opens a market at a placed trading post and trades through commands, conserving money', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const base = unaccounted(sim);
    const post = placePost(sim, p);
    const mid = marketIdFor(post.id);
    const m = sim.state.markets[mid]!;
    expect(m).toBeTruthy();
    expect(m.treasury).toBe(300);
    expect(m.goods.iron_ingot!.stock).toBe(Math.round(6 * 0.8));
    expect(unaccounted(sim)).toBe(base);
    // Scarcity raises asks (up to 4×) but a merchant never bids more than BID_CAP× base value.
    expect(quoteSell(sim.ctx, m, 'log', 1)!.unit).toBeLessThanOrEqual(sim.ctx.content.item('log').value * BID_CAP);
    expect(quoteBuy(sim.ctx, m, 'nails', 1)!.unit).toBeGreaterThan(quoteSell(sim.ctx, m, 'nails', 1)!.unit);

    // Right-clicking the post tells the client to open the trade panel.
    const r = sim.command(p.id, { type: 'interact', x: post.x + 1.5, y: post.y - 0.5 });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ open: 'market', objectId: post.id });

    // Sell logs: the wallet grows, the logs go into the market's stock.
    give(sim, p, { log: 20 });
    const wallet0 = p.wallet, logs0 = count(sim, p, 'log');
    expect(sim.command(p.id, { type: 'sell', market: mid, item: 'log', count: 10 }).ok).toBe(true);
    expect(count(sim, p, 'log')).toBe(logs0 - 10);
    expect(p.wallet).toBeGreaterThan(wallet0);
    expect(m.goods.log!.stock).toBe(10);
    expect(unaccounted(sim)).toBe(base);

    // Buy torches at the quoted price.
    const q = quoteBuy(sim.ctx, m, 'torch_item', 2, p)!;
    const wallet1 = p.wallet, torches0 = count(sim, p, 'torch_item');
    expect(sim.command(p.id, { type: 'buy', market: mid, item: 'torch_item', count: 2 }).ok).toBe(true);
    expect(count(sim, p, 'torch_item')).toBe(torches0 + 2);
    expect(p.wallet).toBeCloseTo(wallet1 - q.total, 2);
    expect(unaccounted(sim)).toBe(base);

    // Selling drives the price down, buying drives it up.
    const sellBefore = sim.state.markets[mid]!.goods.log!.price;
    sim.command(p.id, { type: 'sell', market: mid, item: 'log', count: 10 });
    expect(m.goods.log!.price).toBeLessThan(sellBefore);

    // Refusals: more than the stock, no money, too far away.
    expect(sim.command(p.id, { type: 'buy', market: mid, item: 'iron_ingot', count: 999 }).error).toBe('out_of_stock');
    const keep = p.wallet;
    p.wallet = 0;
    expect(sim.command(p.id, { type: 'buy', market: mid, item: 'iron_ingot', count: 1 }).error).toBe('insufficient_funds');
    p.wallet = keep;
    p.location.x += 40;
    expect(sim.command(p.id, { type: 'buy', market: mid, item: 'iron_ingot', count: 1 }).error).toBe('too_far');
    expect(unaccounted(sim)).toBe(base);
  });

  it('restocks and refills the till with daily caravans; a destroyed post takes its till', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const base = unaccounted(sim);
    const post = placePost(sim, p);
    const mid = marketIdFor(post.id);
    const m = sim.state.markets[mid]!;
    p.wallet += 2000;
    mint(sim.ctx, 2000, 'test');

    // Buy out the torches; sell ore the post does not list.
    const torches = m.goods.torch_item!.stock;
    expect(sim.command(p.id, { type: 'buy', market: mid, item: 'torch_item', count: torches }).ok).toBe(true);
    expect(m.goods.torch_item!.stock).toBe(0);
    give(sim, p, { iron_ore: 60 });
    expect(sim.command(p.id, { type: 'sell', market: mid, item: 'iron_ore', count: 60 }).ok).toBe(true);
    const ore = m.goods.iron_ore!.stock;
    // Take the till below its endowment (ledgered, like any boundary flow) for the refill check.
    burn(sim.ctx, m.treasury - 100, 'test');
    m.treasury = 100;

    // The day rolls over through the real calendar event.
    sim.ctx.events.emit('day.started', { day: 1 });
    expect(m.goods.torch_item!.stock).toBe(Math.ceil(m.goods.torch_item!.target * RESTOCK_RATE));
    expect(m.goods.iron_ore!.stock).toBeLessThan(ore); // unlisted goods are hauled away
    expect(m.treasury).toBeCloseTo(100 + (300 - 100) * TREASURY_REFILL, 2);
    expect(m.goods.torch_item!.history.length).toBe(1);

    // Several days: stock climbs toward its target.
    for (let d = 2; d < 12; d++) marketsDay(sim.ctx);
    expect(m.goods.torch_item!.stock).toBeGreaterThan(m.goods.torch_item!.target * 0.9);

    // Breaking the post closes the market; its till leaves with the caravan (burned in the ledger).
    const burnedBefore = ledger(sim.ctx).burned;
    const till = m.treasury;
    removeObject(sim.ctx, sim.state.objects[post.id]!, 'test');
    expect(sim.state.markets[mid]).toBeUndefined();
    expect(ledger(sim.ctx).burned).toBeCloseTo(burnedBefore + till, 2);
    expect(unaccounted(sim)).toBe(base);
  });

  it('conserves money across a session of trading and daily caravans', () => {
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const base = unaccounted(sim);
    const post = placePost(sim, p);
    const mid = marketIdFor(post.id);
    give(sim, p, { log: 40, stone: 60, hide: 6 });
    for (let day = 1; day <= 6; day++) {
      sim.command(p.id, { type: 'sell', market: mid, item: 'log', count: 6 });
      sim.command(p.id, { type: 'sell', market: mid, item: 'stone', count: 10 });
      sim.command(p.id, { type: 'buy', market: mid, item: 'bread', count: 1 });
      sim.command(p.id, { type: 'buy', market: mid, item: 'rope', count: 2 });
      sim.ctx.events.emit('day.started', { day });
      expect(unaccounted(sim)).toBe(base);
    }
  });

  it('puts a caravan stall at a trader camp a short walk from spawn in every world', () => {
    for (const seed of ['test-seed', 'alpha', 'b3']) {
      const sim = makeSim({ seed });
      const g = sim.world.gen;
      const camp = g.structures.find((s) => s.kind === 'trader_camp');
      expect(camp, seed).toBeTruthy();
      expect(planTraderCamp(seed, g.geo)).toEqual(camp); // deterministic
      const W = sim.world.width;
      let dx = Math.abs(camp!.x + camp!.w / 2 - sim.state.world.spawn.x) % W;
      dx = Math.min(dx, W - dx);
      expect(dx, seed).toBeGreaterThan(60);
      expect(dx, seed).toBeLessThan(230);
      // Generate the camp's chunks: the stall appears as a world object with an open market.
      for (let x = camp!.x; x < camp!.x + camp!.w; x += 8) for (let y = camp!.y; y < camp!.y + camp!.h; y += 8) sim.world.tiles.fg(x, y);
      const stall = Object.values(sim.state.objects).find((o) => o.def === 'trader_stall');
      expect(stall, seed).toBeTruthy();
      expect(stall!.owner).toBe('world');
      const m = sim.state.markets[marketIdFor(stall!.id)]!;
      expect(m.goods.bread!.stock).toBeGreaterThan(0);
      // It stands on solid ground with open air in front.
      expect(sim.world.solidAt(stall!.x + 1, stall!.y + 1), seed).toBe(true);
      expect(sim.world.solidAt(stall!.x + 1, stall!.y - 1), seed).toBe(false);
    }
  });

  it('far trader camps send caravans to each other once both are found; caravans walk between them', () => {
    const sim = makeSim({ seed: 'test-seed' });
    const p = makePlayer(sim);
    sim.advance(0.5);
    const { ctx } = sim;
    const W = sim.world.width;
    const camps = sim.world.gen.structures.filter((s) => s.kind === 'trader_camp');
    expect(camps.length).toBe(1 + Math.max(1, Math.round(W / FAR_CAMP_SPACING)));
    expect(camps[0]!.id).toBe('trader_camp');
    for (let i = 0; i < camps.length; i++) for (let j = i + 1; j < camps.length; j++) {
      const d = Math.abs(camps[i]!.x - camps[j]!.x) % W;
      expect(Math.min(d, W - d)).toBeGreaterThanOrEqual(400);
    }
    const base = unaccounted(sim);
    // Only the home camp found: no camp route yet.
    const gen = (c: typeof camps[number]) => { for (let x = c.x; x < c.x + c.w; x += 8) for (let y = c.y; y < c.y + c.h; y += 8) sim.world.tiles.fg(x, y); };
    gen(camps[0]!);
    sim.advance(65);
    expect(routeList(ctx)).toHaveLength(0);
    // The far camp found too: within a minute they link up.
    gen(camps[1]!);
    sim.advance(65);
    const routes = routeList(ctx);
    expect(routes).toHaveLength(1);
    const r = routes[0]!;
    expect(r.by).toBe(WORLD_ROUTE);
    const stalls = Object.values(sim.state.objects).filter((o) => o.def === 'trader_stall').map((o) => marketIdFor(o.id)).sort();
    expect([r.a, r.b].sort()).toEqual(stalls);
    // The caravan walks from one end toward the other.
    const a = sim.state.markets[r.a]!, b = sim.state.markets[r.b]!;
    const at0 = caravanAt(ctx, r)!;
    expect(at0.progress).toBeLessThan(0.05);
    const half = caravanAt(ctx, r, r.next - r.leg / 2)!;
    expect(half.progress).toBeCloseTo(0.5, 5);
    let dx = Math.abs(half.x - (a.x ?? 0)) % W;
    dx = Math.min(dx, W - dx);
    let span = Math.abs((b.x ?? 0) - (a.x ?? 0)) % W;
    span = Math.min(span, W - span);
    expect(dx).toBeCloseTo(span / 2, 0);
    // It arrives and turns round; money stays conserved; nobody is told.
    const notes: string[] = [];
    ctx.events.on('notice', (e) => { notes.push(e.key); });
    sim.state.meta.time = r.next + 1;
    sim.advance(12);
    expect(r.trips).toBe(1);
    expect(r.to).toBe('a');
    expect(notes).not.toContain('msg.caravanHome');
    expect(unaccounted(sim)).toBe(base);
    void p;
  });

  it('a caravan stands on the ground, and on open water it rides at the top of the water', () => {
    const sim = makeSim({ seed: 'test-seed' });
    sim.advance(0.5);
    const { ctx } = sim;
    const w = sim.world;
    const x = sim.state.world.spawn.x + 30;
    const dry = caravanGround(ctx, x)!;
    expect(dry.wet).toBe(false);
    expect(w.solidAt(x, dry.y)).toBe(true);
    expect(w.solidAt(x, dry.y - 1)).toBe(false);
    // A sea: the ground line is its floor, and the water stands 60 rows deep above it.
    const floor = w.surfaceY(x);
    for (let y = floor - 60; y < floor; y++) { w.tiles.setFg(x, y, 0, 0); w.tiles.setLiquid(x, y, LIQ_FULL, LIQ_WATER); }
    for (let y = floor - 90; y < floor - 60; y++) { w.tiles.setFg(x, y, 0, 0); w.tiles.setLiquid(x, y, 0, 0); }
    const sea = caravanGround(ctx, x)!;
    expect(sea).toEqual({ y: floor - 60, wet: true });
    // Depth zones are measured from the water's top too: floating there is the surface, not the sky.
    expect(w.groundLine(x)).toBe(floor - 60);
    expect(zoneAt(floor - 61, w.groundLine(x))).toBe('surface');
  });

  it('a trade route carries a glut from the post to the camp, which pays for it; coin and goods are conserved', () => {
    const sim = makeSim({ seed: 'test-seed' });
    const p = makePlayer(sim);
    sim.advance(0.5);
    const { ctx } = sim;
    const base = unaccounted(sim);
    const post = placePost(sim, p);
    const home = sim.state.markets[marketIdFor(post.id)]!;
    // Generate the trader camp so its stall and market exist.
    const camp = sim.world.gen.structures.find((s) => s.kind === 'trader_camp')!;
    for (let x = camp.x; x < camp.x + camp.w; x += 8) for (let y = camp.y; y < camp.y + camp.h; y += 8) sim.world.tiles.fg(x, y);
    const stall = Object.values(sim.state.objects).find((o) => o.def === 'trader_stall')!;
    const far = sim.state.markets[marketIdFor(stall.id)]!;
    expect(routeTargets(ctx, home).map((t) => t.market.id)).toContain(far.id);
    // Start just after a day began (no daily caravans in the middle), with a glut of ore at the post.
    sim.state.meta.time = Math.ceil(sim.state.meta.time / DAY) * DAY + DAY * 0.02;
    sim.advance(2);
    ensureGood(ctx, home, 'iron_ore')!.stock = 90;
    refreshPrice(ctx, home, 'iron_ore');
    const oreTotal = () => {
      const r = routeList(ctx)[0];
      return (home.goods.iron_ore?.stock ?? 0) + (far.goods.iron_ore?.stock ?? 0) + (r?.cargo.iron_ore ?? 0) + (r?.back.iron_ore ?? 0);
    };
    const ore0 = oreTotal();
    const gluttedPrice = home.goods.iron_ore!.price;
    const res = sim.command(p.id, { type: 'openTradeRoute', post: post.id, to: far.id });
    expect(res.ok).toBe(true);
    const route = tradeState(ctx).routes[(res.data as { routeId: string }).routeId]!;
    expect(route.cargo.iron_ore).toBeGreaterThan(0);
    expect(route.leg).toBeGreaterThanOrEqual(LEG_MIN * DAY);
    expect(oreTotal()).toBe(ore0);
    // Ore left the post's shelves: its price climbs back.
    expect(home.goods.iron_ore!.price).toBeGreaterThan(gluttedPrice);
    expect(sim.command(p.id, { type: 'openTradeRoute', post: post.id, to: far.id }).error).toBe('route_exists');
    const other = sim.addPlayer({ name: 'Other', background: 'survivor', mode: 'survival' });
    expect(sim.command(other.id, { type: 'openTradeRoute', post: post.id, to: far.id }).error).toBe('not_owner');
    // The caravan reaches the camp: the camp pays the post for what it takes.
    const homeTill = home.treasury, farTill = far.treasury;
    const farOrePrice = far.goods.iron_ore ? far.goods.iron_ore.price : Infinity;
    for (let i = 0; i < 400 && route.trips === 0; i++) sim.advance(11);
    expect(route.trips).toBe(1);
    expect(route.last!.at).toBe(far.id);
    expect(route.last!.sold).toBeGreaterThan(0);
    expect(route.last!.coin).toBeGreaterThan(0);
    expect(home.treasury).toBeCloseTo(homeTill + route.last!.coin, 2);
    expect(far.treasury).toBeCloseTo(farTill - route.last!.coin, 2);
    expect(far.goods.iron_ore!.price).toBeLessThan(farOrePrice);
    expect(oreTotal()).toBe(ore0);
    expect(route.to).toBe('a');
    expect(unaccounted(sim)).toBe(base);
    // Closed, whatever it carries goes back on the shelves it came from.
    expect(sim.command(p.id, { type: 'closeTradeRoute', route: route.id }).ok).toBe(true);
    expect(routeList(ctx)).toHaveLength(0);
    expect(oreTotal()).toBe(ore0);
    expect(unaccounted(sim)).toBe(base);
  });
});
