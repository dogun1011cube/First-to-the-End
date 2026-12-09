/**
 * Simulation scheduler: fixed-step ticks, per-system update tiers, dependency ordering,
 * error isolation and lightweight profiling.
 *
 * Systems never all run every frame: each tier has its own interval, and slow tiers receive the
 * accumulated dt so they can integrate analytically (important under time acceleration).
 */

export type Tier = 'frame' | 'fast' | 'medium' | 'slow' | 'strategic';

export const TIER_INTERVAL: Record<Tier, number> = {
  frame: 0.05,
  fast: 0.25,
  medium: 1,
  slow: 10,
  strategic: 60,
};

export interface SimSystem<C> {
  id: string;
  tier: Tier;
  /** Override the tier interval (sim seconds). */
  interval?: number;
  /** Systems that must run before this one when due in the same tick. */
  dependsOn?: string[];
  update(ctx: C, dt: number): void;
}

export interface SystemStats {
  id: string;
  tier: Tier;
  runs: number;
  avgMs: number;
  maxMs: number;
  errors: number;
  lastError?: string;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class Scheduler<C> {
  private systems: SimSystem<C>[] = [];
  private order: SimSystem<C>[] = [];
  private acc = new Map<string, number>();
  readonly stats = new Map<string, SystemStats>();
  private built = false;

  register(sys: SimSystem<C>): this {
    if (this.systems.some((s) => s.id === sys.id)) throw new Error(`Duplicate system id: ${sys.id}`);
    this.systems.push(sys);
    this.built = false;
    return this;
  }

  has(id: string): boolean {
    return this.systems.some((s) => s.id === id);
  }

  /** Topologically sort systems; throws on missing dependency or cycle. */
  build(): void {
    const byId = new Map(this.systems.map((s) => [s.id, s] as const));
    const state = new Map<string, 0 | 1 | 2>();
    const out: SimSystem<C>[] = [];
    const visit = (s: SimSystem<C>, path: string[]): void => {
      const st = state.get(s.id) ?? 0;
      if (st === 2) return;
      if (st === 1) throw new Error(`Cyclic system dependency: ${[...path, s.id].join(' -> ')}`);
      state.set(s.id, 1);
      for (const d of s.dependsOn ?? []) {
        const dep = byId.get(d);
        if (!dep) throw new Error(`System ${s.id} depends on unknown system ${d}`);
        visit(dep, [...path, s.id]);
      }
      state.set(s.id, 2);
      out.push(s);
    };
    for (const s of this.systems) visit(s, []);
    this.order = out;
    for (const s of out) {
      if (!this.acc.has(s.id)) this.acc.set(s.id, 0);
      if (!this.stats.has(s.id)) this.stats.set(s.id, { id: s.id, tier: s.tier, runs: 0, avgMs: 0, maxMs: 0, errors: 0 });
    }
    this.built = true;
  }

  get executionOrder(): string[] {
    if (!this.built) this.build();
    return this.order.map((s) => s.id);
  }

  /** Advance one simulation tick of `dt` sim-seconds. */
  step(ctx: C, dt: number): void {
    if (!this.built) this.build();
    for (const s of this.order) {
      const interval = s.interval ?? TIER_INTERVAL[s.tier];
      const a = (this.acc.get(s.id) ?? 0) + dt;
      if (a + 1e-9 < interval) {
        this.acc.set(s.id, a);
        continue;
      }
      this.acc.set(s.id, 0);
      const st = this.stats.get(s.id)!;
      const t0 = now();
      try {
        s.update(ctx, a);
      } catch (e) {
        st.errors++;
        st.lastError = e instanceof Error ? `${e.message}` : String(e);
        if (typeof console !== 'undefined' && st.errors <= 3) console.error(`[sim] system ${s.id} failed:`, e);
      }
      const ms = now() - t0;
      st.runs++;
      st.avgMs = st.avgMs * 0.9 + ms * 0.1;
      if (ms > st.maxMs) st.maxMs = ms;
    }
  }

  /** Force every system to run on the next step (used after load / large time skips). */
  primeAll(): void {
    for (const s of this.systems) this.acc.set(s.id, s.interval ?? TIER_INTERVAL[s.tier]);
  }

  statsList(): SystemStats[] {
    return [...this.stats.values()].sort((a, b) => b.avgMs - a.avgMs);
  }
}
