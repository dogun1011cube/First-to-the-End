/**
 * Factory statistics for the factory panel: a rolling record of total power supply, demand and
 * battery charge (one sample per second, last five minutes) and of what machines made (per item,
 * per minute, last ten minutes).
 *
 * The record is a transient cache, never saved: it only reads the simulation, so it cannot change
 * an outcome, and it starts empty after a load. Samples are taken right after the power update.
 */
import { cache, type SimContext } from '../context';
import { powerNetworks } from './power';

export interface PowerSample {
  /** Game time of the sample (seconds). */
  t: number;
  /** Watts the generators could produce. */
  capacity: number;
  /** Watts the working machines asked for. */
  demand: number;
  /** Watts actually delivered (demand × satisfaction, per network). */
  served: number;
  /** Joules in batteries, and their total size. */
  stored: number;
  storeMax: number;
}

export interface ProductionMinute {
  /** floor(game time / 60). */
  minute: number;
  counts: Record<string, number>;
}

export interface FactoryStats {
  samples: PowerSample[];
  minutes: ProductionMinute[];
  /** Items made by machines since the record began. */
  totals: Record<string, number>;
  /** Game time the record began. */
  since: number;
}

/** Seconds of power history kept. */
export const POWER_HISTORY = 300;
/** Minutes of production history kept. */
export const PRODUCTION_MINUTES = 10;

export function factoryStats(ctx: SimContext): FactoryStats {
  return cache(ctx, 'factoryStats', () => ({ samples: [], minutes: [], totals: {}, since: ctx.state.meta.time }));
}

function minuteBucket(ctx: SimContext, s: FactoryStats): ProductionMinute {
  const m = Math.floor(ctx.state.meta.time / 60);
  let last = s.minutes[s.minutes.length - 1];
  if (!last || last.minute !== m) {
    last = { minute: m, counts: {} };
    s.minutes.push(last);
    while (s.minutes.length && s.minutes[0]!.minute <= m - PRODUCTION_MINUTES) s.minutes.shift();
  }
  return last;
}

/** Takes one power sample (medium tier, after the power update). */
export function sampleFactory(ctx: SimContext): void {
  const s = factoryStats(ctx);
  let capacity = 0, demand = 0, served = 0, stored = 0, storeMax = 0;
  for (const n of powerNetworks(ctx)) {
    capacity += n.capacity;
    demand += n.demand;
    served += n.demand * n.satisfaction;
    stored += n.stored;
    storeMax += n.storeMax;
  }
  s.samples.push({ t: ctx.state.meta.time, capacity, demand, served, stored, storeMax });
  if (s.samples.length > POWER_HISTORY) s.samples.splice(0, s.samples.length - POWER_HISTORY);
  minuteBucket(ctx, s); // keeps empty minutes in the record so the history has no holes
}

/** Items machines made over the kept minutes, most first. */
export function recentProduction(ctx: SimContext): Array<{ item: string; count: number; perMinute: number[] }> {
  const s = factoryStats(ctx);
  const now = Math.floor(ctx.state.meta.time / 60);
  const out = new Map<string, number[]>();
  for (const b of s.minutes) {
    const i = PRODUCTION_MINUTES - 1 - (now - b.minute);
    if (i < 0 || i >= PRODUCTION_MINUTES) continue;
    for (const [item, n] of Object.entries(b.counts)) {
      let row = out.get(item);
      if (!row) out.set(item, (row = new Array<number>(PRODUCTION_MINUTES).fill(0)));
      row[i]! += n;
    }
  }
  return [...out].map(([item, perMinute]) => ({ item, perMinute, count: perMinute.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.count - a.count || (a.item < b.item ? -1 : 1));
}

export function registerFactoryStats(ctx: SimContext): void {
  ctx.events.on('item.crafted', (e) => {
    if (!ctx.state.objects[e.actor]) return; // machines only (players and settlers craft by hand)
    const s = factoryStats(ctx);
    const b = minuteBucket(ctx, s);
    for (const o of e.outputs) {
      b.counts[o.item] = (b.counts[o.item] ?? 0) + o.count;
      s.totals[o.item] = (s.totals[o.item] ?? 0) + o.count;
    }
  }, { name: 'factoryStats' });
}
