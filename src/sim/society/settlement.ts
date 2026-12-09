/**
 * SYSTEMS 23/24/50/51 (foundation) — NPC settlements, enterprises and household economy.
 *
 * A settlement is a physical place (real structures on the site) plus aggregate population.
 * Daily cycle: enterprises hire workers, buy inputs from the local market, produce, sell output
 * to the market and pay wages; households buy food and goods with their wages; satisfaction drives
 * happiness, growth and emigration; the settlement faction collects taxes and builds new houses
 * by buying materials from the market. External caravans are the explicit money boundary.
 */
import { clamp } from '../../core/math';
import { makeName, Rng, deriveSeed } from '../../core/rng';
import { newId, notify, type SimContext } from '../context';
import type { EnterpriseState, MarketState, SettlementState, SiteState, StructureState } from '../state';
import { DAY } from '../state';
import { bumpStructures, clearNode, getSite, inBounds, nodesNear, structureExtents, structuresNear, terrainOf } from '../world/site';
import { SEA_LEVEL } from '../world/terrain';
import { createInventory } from '../actor/inventory';
import { seasonOf } from '../world/weather';
import { burn, closeMarketDay, ensureGood, goodPrice, mint, npcBuy, npcSell, refreshPrice } from '../economy/market';

export interface EnterpriseTemplate {
  kind: string;
  name: { en: string; ko: string };
  inputs: Array<{ item: string; perWorker: number }>;
  outputs: Array<{ item: string; perWorker: number }>;
  workers: number;
  wage: number;
  needs?: string; // building def that boosts output
  seasonal?: boolean;
}

/** Production templates (per worker-day). Kept as data so mods can extend via ext later. */
export const ENTERPRISE_TEMPLATES: EnterpriseTemplate[] = [
  { kind: 'farm', name: { en: 'Farmstead', ko: '농가' }, inputs: [], outputs: [{ item: 'grain', perWorker: 6 }, { item: 'potato', perWorker: 3 }], workers: 4, wage: 6, needs: 'farm_plot', seasonal: true },
  { kind: 'forager', name: { en: 'Foragers', ko: '채집꾼' }, inputs: [], outputs: [{ item: 'berries', perWorker: 4 }, { item: 'fiber', perWorker: 5 }, { item: 'herb', perWorker: 1 }], workers: 2, wage: 5, seasonal: true },
  { kind: 'bakery', name: { en: 'Bakery', ko: '빵집' }, inputs: [{ item: 'grain', perWorker: 6 }], outputs: [{ item: 'bread', perWorker: 4 }], workers: 2, wage: 7, needs: 'campfire' },
  { kind: 'woodcutter', name: { en: 'Woodcutters', ko: '나무꾼' }, inputs: [], outputs: [{ item: 'log', perWorker: 5 }], workers: 2, wage: 6 },
  { kind: 'sawyer', name: { en: 'Sawyer', ko: '목재소' }, inputs: [{ item: 'log', perWorker: 4 }], outputs: [{ item: 'plank', perWorker: 14 }], workers: 1, wage: 7, needs: 'workbench' },
  { kind: 'quarry', name: { en: 'Quarry', ko: '채석장' }, inputs: [], outputs: [{ item: 'stone', perWorker: 8 }, { item: 'flint', perWorker: 1 }], workers: 2, wage: 6 },
  { kind: 'ropewalk', name: { en: 'Ropewalk', ko: '밧줄 공방' }, inputs: [{ item: 'fiber', perWorker: 9 }], outputs: [{ item: 'rope', perWorker: 3 }], workers: 1, wage: 6 },
  { kind: 'hunter', name: { en: 'Hunters', ko: '사냥꾼' }, inputs: [], outputs: [{ item: 'raw_meat', perWorker: 2 }, { item: 'hide', perWorker: 1 }], workers: 1, wage: 7, seasonal: true },
];

const GOODS_NEEDS = ['rope', 'plank', 'cloth'];

export function foodItems(ctx: SimContext): Array<{ item: string; nutrition: number }> {
  return ctx.content.list('items').flatMap((i) => {
    const h = i.consumable?.effects.find((e) => e.type === 'vital' && e.vital === 'hunger');
    return h && h.type === 'vital' && h.amount >= 5 && !i.tags?.includes('no_trade') ? [{ item: i.id, nutrition: h.amount }] : [];
  });
}

/** Find a flat land spot near (x,z) suitable for a settlement center. */
export function findSettlementSpot(ctx: SimContext, site: SiteState, x: number, z: number, minD: number, maxD: number): { x: number; z: number } | null {
  const t = terrainOf(ctx, site.id);
  const rng = new Rng(deriveSeed(site.seed, 'settlement-spot'));
  let best: { x: number; z: number; score: number } | null = null;
  for (let i = 0; i < 160; i++) {
    const a = rng.range(0, Math.PI * 2), d = rng.range(minD, maxD);
    const cx = x + Math.cos(a) * d, cz = z + Math.sin(a) * d;
    if (!inBounds(site, cx, cz, 60)) continue;
    let ok = true, slope = 0;
    for (let k = 0; k < 9 && ok; k++) {
      const sx = cx + ((k % 3) - 1) * 18, sz = cz + (Math.floor(k / 3) - 1) * 18;
      const h = t.height(sx, sz);
      if (h < SEA_LEVEL + 0.8 || h > 60) ok = false;
      slope += t.slope(sx, sz);
    }
    if (!ok) continue;
    const score = slope + Math.abs(d - (minD + maxD) / 2) * 0.002 - t.river(cx, cz) * 0.2;
    if (!best || score < best.score) best = { x: cx, z: cz, score };
  }
  return best;
}

/** Place a finished NPC structure, clearing vegetation and fitting it to the terrain. */
export function placeNpcStructure(ctx: SimContext, site: SiteState, def: string, x: number, z: number, rot: number, owner: string): StructureState | null {
  const b = ctx.content.building(def);
  const t = terrainOf(ctx, site.id);
  const [w, , d] = b.size;
  const sw = rot % 2 === 0 ? w : d, sd = rot % 2 === 0 ? d : w;
  const hs = [t.height(x - sw / 2, z - sd / 2), t.height(x + sw / 2, z - sd / 2), t.height(x - sw / 2, z + sd / 2), t.height(x + sw / 2, z + sd / 2), t.height(x, z)];
  if (Math.min(...hs) < SEA_LEVEL + 0.2) return null;
  if (Math.max(...hs) - Math.min(...hs) > 2.5) return null;
  // Overlap check against existing structures.
  for (const o of structuresNear(ctx, site.id, x, z, Math.max(sw, sd))) {
    const e = structureExtents(ctx, o);
    if (x - sw / 2 < e.maxX + 0.5 && x + sw / 2 > e.minX - 0.5 && z - sd / 2 < e.maxZ + 0.5 && z + sd / 2 > e.minZ - 0.5) return null;
  }
  for (const n of nodesNear(ctx, site.id, x, z, Math.hypot(sw, sd) / 2 + 1)) {
    if (Math.abs(n.x - x) < sw / 2 + 1 && Math.abs(n.z - z) < sd / 2 + 1) clearNode(ctx, site, n.id);
  }
  const id = newId(ctx, 's');
  const s: StructureState = { id, def, siteId: site.id, x, y: Math.min(...hs) - 0.05, z, rot, owner, hp: b.hp, built: 1, condition: 1, support: 1, placedAt: ctx.now, state: {} };
  const storage = ctx.content.fn(def, 'storage');
  if (storage) s.inventoryId = createInventory(ctx, { slots: storage.slots, maxWeight: storage.maxWeight, owner, accepts: storage.tags }).id;
  if (ctx.content.fn(def, 'heat')?.fuel) s.state.fuel = 600;
  site.structures[id] = s;
  bumpStructures(ctx, site.id);
  return s;
}

const INITIAL_STOCK: Record<string, number> = {
  bread: 30, berries: 25, potato: 20, cooked_meat: 8, water_flask: 15, grain: 30, log: 40, plank: 60, stone: 60, rope: 20, fiber: 30, stick: 40, flint: 10,
  stone_axe: 2, stone_pickaxe: 2, hammer: 2, flint_knife: 2, torch_item: 8, bandage: 6, herbal_tea: 6, clay: 20, sand: 20, hide: 6, leather: 4, cloth: 10, raw_meat: 6,
  grain_seeds: 10, potato_seeds: 8, copper_ore: 6, tin_ore: 4, coal: 10,
};

/** Create a settlement with real structures, market, enterprises and population. */
export function createSettlement(ctx: SimContext, siteId: string, center: { x: number; z: number }, opts: { name?: string; population?: number } = {}): SettlementState {
  const site = getSite(ctx, siteId);
  const rng = new Rng(deriveSeed(site.seed, 'settlement', Object.keys(ctx.state.settlements).length));
  const name = opts.name ?? makeName(rng, 2, 3);
  const factionId = newId(ctx, 'f');
  ctx.state.factions[factionId] = { id: factionId, name, kind: 'settlement', members: [], treasury: 400, reputation: {}, techs: ['agriculture', 'masonry'], color: '#c9a227' };
  mint(ctx, 400, `endowment:${name}`);
  const sid = newId(ctx, 'st');
  const stall = placeNpcStructure(ctx, site, 'market_stall', center.x, center.z, 0, factionId);
  const marketId = newId(ctx, 'm');
  const market: MarketState = { id: marketId, name, siteId, ownerFaction: factionId, structureId: stall?.id, treasury: 3000, taxRate: 0.05, goods: {}, volume: {}, lastDay: 0 };
  mint(ctx, 3000, `endowment:market:${name}`);
  for (const [item, n] of Object.entries(INITIAL_STOCK)) {
    if (!ctx.content.maps.items.has(item)) continue;
    const g = ensureGood(ctx, market, item);
    if (g) {
      g.stock = n;
      g.target = Math.max(g.target, Math.round(n * 0.9));
      refreshPrice(ctx, market, item);
    }
  }
  ctx.state.markets[marketId] = market;
  // Layout: ring of houses, farms on one side, workshops near the stall.
  const ring = (def: string, count: number, r0: number, r1: number, phase: number) => {
    const placed: StructureState[] = [];
    for (let i = 0, tries = 0; placed.length < count && tries < count * 12; tries++, i++) {
      const a = phase + (i / count) * Math.PI * 2 + rng.range(-0.15, 0.15);
      const r = rng.range(r0, r1);
      const s = placeNpcStructure(ctx, site, def, center.x + Math.cos(a) * r, center.z + Math.sin(a) * r, rng.int(0, 3), factionId);
      if (s) placed.push(s);
    }
    return placed;
  };
  ring('well', 1, 7, 9, rng.range(0, 6));
  ring('campfire', 1, 5, 7, rng.range(0, 6));
  ring('workbench', 1, 8, 11, rng.range(0, 6));
  const houses = ring('house_small', 4, 16, 26, rng.range(0, 6));
  ring('farm_plot', 4, 30, 40, rng.range(0, 6));
  ring('torch_post', 4, 10, 14, 0.4);
  ring('storage_chest', 1, 6, 9, rng.range(0, 6));
  const housing = houses.reduce((a, h) => a + (ctx.content.fn(h.def, 'housing')?.capacity ?? 0), 0);
  const pop = Math.min(opts.population ?? 14, Math.max(4, housing - 2));
  const st: SettlementState = {
    id: sid, name, siteId, factionId, center: { x: center.x, y: terrainOf(ctx, siteId).height(center.x, center.z), z: center.z }, radius: 55, founded: ctx.now,
    population: pop, householdCash: pop * 25, marketId, enterprises: [], housing, jobs: 0, employed: 0, happiness: 0.7,
    needs: { food: 1, water: 1, goods: 0.8, housing: 1, safety: 0.9 }, taxRate: 0.05, history: [],
  };
  mint(ctx, st.householdCash, `endowment:households:${name}`);
  ctx.state.settlements[sid] = st;
  site.settlements.push(sid);
  for (const tpl of ENTERPRISE_TEMPLATES) {
    const eid = newId(ctx, 'e');
    const inv = createInventory(ctx, { slots: 12, maxWeight: 1e6, owner: factionId });
    const e: EnterpriseState = {
      id: eid, name: `${name} ${tpl.name.en}`, kind: tpl.kind, ownerFaction: factionId, owner: factionId, settlementId: sid, structureIds: [], recipe: tpl.kind,
      employees: 0, wage: tpl.wage, cash: 120, inventoryId: inv.id, efficiency: 1, revenue: 0, expenses: 0, history: [], status: 'active', reputation: 0.5,
    };
    mint(ctx, 120, `endowment:enterprise:${e.name}`);
    ctx.state.enterprises[eid] = e;
    st.enterprises.push(eid);
  }
  st.jobs = ENTERPRISE_TEMPLATES.reduce((a, t) => a + t.workers, 0);
  ctx.events.emit('settlement.founded', { settlementId: sid, founder: factionId });
  ctx.events.emit('history.recorded', { kind: 'settlement', text: 'hist.founded', data: { name }, importance: 0.5 });
  return st;
}

function countBuildings(ctx: SimContext, st: SettlementState, def: string): number {
  const site = getSite(ctx, st.siteId);
  let n = 0;
  for (const s of Object.values(site.structures)) if (s.def === def && s.built >= 1 && Math.hypot(s.x - st.center.x, s.z - st.center.z) < st.radius) n++;
  return n;
}

/** Run one economic day for a settlement. Returns a summary for analytics/tests. */
export function settlementDay(ctx: SimContext, st: SettlementState): Record<string, number> {
  const m = ctx.state.markets[st.marketId];
  const faction = ctx.state.factions[st.factionId];
  if (!m || !faction) return {};
  const day = Math.floor(ctx.now / DAY);
  const { season } = seasonOf(ctx.now);
  const seasonF = [1, 1.2, 0.85, 0.35][season]!;
  const households = { cash: st.householdCash };
  // Labor allocation: up to 70% of population works, assigned in template order.
  let labor = Math.floor(st.population * 0.7);
  let employed = 0, produced = 0, wagesPaid = 0;
  for (const eid of st.enterprises) {
    const e = ctx.state.enterprises[eid];
    const tpl = ENTERPRISE_TEMPLATES.find((t) => t.kind === e?.kind);
    if (!e || !tpl || e.status === 'closed') continue;
    // Hire only if the product is wanted (stock below 2.5× target) and the business can pay.
    const wanted = tpl.outputs.some((o) => { const g = m.goods[o.item]; return !g || g.stock < g.target * 2.5; });
    const affordable = Math.floor(e.cash / Math.max(1, e.wage));
    const workers = wanted ? Math.min(tpl.workers, labor, Math.max(0, affordable)) : 0;
    labor -= workers;
    e.employees = workers;
    employed += workers;
    e.revenue = 0;
    e.expenses = 0;
    if (workers <= 0) {
      e.status = affordable <= 0 ? 'insolvent' : 'idle';
      e.history.push({ day, revenue: 0, expenses: 0, output: 0 });
      continue;
    }
    let eff = 1;
    if (tpl.needs) eff *= clamp(countBuildings(ctx, st, tpl.needs) / (tpl.needs === 'farm_plot' ? 3 : 1), 0, 1.5);
    if (tpl.seasonal) eff *= seasonF;
    eff *= 0.6 + 0.4 * st.happiness;
    // Buy inputs.
    const acct = { cash: e.cash };
    for (const inp of tpl.inputs) {
      const need = Math.ceil(inp.perWorker * workers * eff);
      const before = acct.cash;
      const got = npcBuy(ctx, m, inp.item, need, acct);
      e.expenses += before - acct.cash;
      if (need > 0) eff *= got / need;
    }
    let output = 0;
    for (const out of tpl.outputs) {
      const n = Math.floor(out.perWorker * workers * eff + ctx.rng(`ent:${eid}`).next());
      if (n <= 0) continue;
      const before = acct.cash;
      const sold = npcSell(ctx, m, out.item, n, acct);
      e.revenue += acct.cash - before;
      output += sold;
    }
    // Wages.
    const wages = Math.min(acct.cash, workers * e.wage);
    acct.cash -= wages;
    households.cash += wages;
    wagesPaid += wages;
    e.expenses += wages;
    e.cash = Math.round(acct.cash * 100) / 100;
    e.efficiency = eff;
    e.status = 'active';
    produced += output;
    e.history.push({ day, revenue: Math.round(e.revenue), expenses: Math.round(e.expenses), output });
    if (e.history.length > 30) e.history.splice(0, e.history.length - 30);
  }
  st.employed = employed;
  // Income tax on wages to the settlement treasury.
  const incomeTax = Math.min(households.cash, wagesPaid * st.taxRate);
  households.cash -= incomeTax;
  faction.treasury += incomeTax;
  // Households: food first (cheapest nutrition), then goods.
  const foodNeed = st.population * 30; // hunger points per person-day
  let nutrition = 0;
  const foods = foodItems(ctx).filter((f) => (m.goods[f.item]?.stock ?? 0) > 0).sort((a, b) => goodPrice(m.goods[a.item]!) / a.nutrition - goodPrice(m.goods[b.item]!) / b.nutrition);
  for (const f of foods) {
    if (nutrition >= foodNeed) break;
    const units = Math.ceil((foodNeed - nutrition) / f.nutrition);
    nutrition += npcBuy(ctx, m, f.item, units, households) * f.nutrition;
  }
  const foodSat = clamp(nutrition / foodNeed, 0, 1);
  let goodsGot = 0;
  for (const item of GOODS_NEEDS) goodsGot += npcBuy(ctx, m, item, Math.max(1, Math.floor(st.population / 8)), households);
  const goodsSat = clamp(goodsGot / (GOODS_NEEDS.length * Math.max(1, Math.floor(st.population / 8))), 0, 1);
  st.housing = Object.values(getSite(ctx, st.siteId).structures).filter((s) => s.owner === st.factionId && s.built >= 1).reduce((a, s) => a + (ctx.content.fn(s.def, 'housing')?.capacity ?? 0), 0);
  const housingSat = clamp(st.housing / Math.max(1, st.population), 0, 1);
  const waterSat = countBuildings(ctx, st, 'well') > 0 ? 1 : 0.6;
  st.needs = { food: foodSat, water: waterSat, goods: goodsSat, housing: housingSat, safety: st.needs.safety ?? 0.9 };
  const target = 0.45 * foodSat + 0.15 * waterSat + 0.15 * goodsSat + 0.15 * housingSat + 0.1 * (st.needs.safety ?? 0.9);
  st.happiness = clamp(st.happiness * 0.6 + target * 0.4, 0, 1);
  // Population dynamics.
  let delta = 0;
  if (foodSat < 0.5) delta = -Math.max(1, Math.round(st.population * 0.06));
  else if (foodSat >= 0.9 && st.happiness > 0.6 && st.population < st.housing) delta = Math.max(1, Math.round(st.population * 0.04));
  if (delta !== 0) {
    const before = st.population;
    st.population = Math.max(2, st.population + delta);
    if (st.population !== before) ctx.events.emit('population.changed', { settlementId: st.id, delta: st.population - before, population: st.population, reason: delta > 0 ? 'growth' : 'famine' });
  }
  st.householdCash = Math.round(households.cash * 100) / 100;
  // Civic growth: build a house when near capacity and affordable.
  growSettlement(ctx, st, m);
  // Caravans every 3 days: explicit external trade (money boundary).
  if (day % 3 === 0) caravanVisit(ctx, st, m);
  closeMarketDay(ctx, m);
  st.history.push({ day, pop: st.population, happiness: Math.round(st.happiness * 100) / 100, cash: Math.round(st.householdCash) });
  if (st.history.length > 60) st.history.splice(0, st.history.length - 60);
  return { employed, produced, foodSat, goodsSat, wagesPaid, population: st.population };
}

function growSettlement(ctx: SimContext, st: SettlementState, m: MarketState): void {
  if (st.population < st.housing - 1) return;
  const faction = ctx.state.factions[st.factionId]!;
  const def = ctx.content.building('house_small');
  // Price the materials at current market prices; the faction buys them (money → market).
  let cost = 0;
  for (const c of def.cost) {
    const g = m.goods[c.item];
    if (!g || g.stock < c.count) return; // materials not available locally
    cost += goodPrice(g) * c.count;
  }
  if (faction.treasury < cost) return;
  const acct = { cash: faction.treasury };
  for (const c of def.cost) npcBuy(ctx, m, c.item, c.count, acct);
  faction.treasury = Math.round(acct.cash * 100) / 100;
  const site = getSite(ctx, st.siteId);
  const rng = ctx.rng(`grow:${st.id}`);
  for (let i = 0; i < 20; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(16, st.radius - 6);
    const s = placeNpcStructure(ctx, site, 'house_small', st.center.x + Math.cos(a) * r, st.center.z + Math.sin(a) * r, rng.int(0, 3), st.factionId);
    if (s) {
      st.housing += ctx.content.fn('house_small', 'housing')?.capacity ?? 0;
      ctx.events.emit('structure.built', { structureId: s.id, def: s.def, siteId: s.siteId, owner: st.factionId });
      ctx.events.emit('history.recorded', { kind: 'settlement', text: 'hist.house', data: { name: st.name, pop: st.population }, importance: 0.15 });
      return;
    }
  }
}

export function caravanVisit(ctx: SimContext, st: SettlementState, m: MarketState): { bought: number; sold: number } {
  let bought = 0, sold = 0;
  const rng = ctx.rng(`caravan:${st.id}`);
  for (const [item, g] of Object.entries(m.goods)) {
    if (g.stock > g.target * 2) {
      const n = Math.floor((g.stock - g.target * 1.5) * 0.6);
      if (n <= 0) continue;
      const pay = Math.round(n * goodPrice(g) * 0.8 * 100) / 100;
      g.stock -= n;
      m.treasury += pay;
      mint(ctx, pay, `caravan:buys:${item}`);
      bought += n;
      refreshPrice(ctx, m, item);
    } else if (g.stock < g.target * 0.3) {
      const n = Math.ceil((g.target * 0.6 - g.stock) * rng.range(0.4, 0.8));
      const cost = Math.round(n * g.basePrice * 1.25 * 100) / 100;
      if (n <= 0 || m.treasury < cost * 2) continue;
      g.stock += n;
      m.treasury -= cost;
      burn(ctx, cost, `caravan:sells:${item}`);
      sold += n;
      refreshPrice(ctx, m, item);
    }
  }
  for (const p of Object.values(ctx.state.players)) if (p.location.siteId === st.siteId && Math.hypot(p.location.x - st.center.x, p.location.z - st.center.z) < 120) notify(ctx, p.id, 'msg.caravan', { name: st.name }, 'info');
  return { bought, sold };
}
