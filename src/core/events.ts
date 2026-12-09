/**
 * SYSTEM 20 — World event bus.
 *
 * - Typed events via an event map type parameter.
 * - Queued (breadth-first) dispatch: events emitted while handling an event are delivered after it,
 *   so subscribers can never recurse into each other uncontrollably. A per-flush cap stops runaway chains.
 * - Subscriber isolation: one throwing subscriber never prevents delivery to others.
 * - Duplicate prevention through optional dedupe keys (bounded FIFO memory).
 * - Filters and priorities per subscription.
 * - Bounded history ring buffer + per-type counters for debugging, and replay of recorded events.
 * - Events flagged `persist` are forwarded to a sink (the history archive in game state).
 */

export interface BusEvent<K extends string = string, P = unknown> {
  seq: number;
  type: K;
  payload: P;
  tick: number;
  time: number;
  dedupeKey?: string;
  persist?: boolean;
}

export type Handler<M, K extends keyof M> = (payload: M[K], ev: BusEvent<K & string, M[K]>) => void;

interface Subscription {
  id: number;
  type: string;
  handler: (payload: unknown, ev: BusEvent) => void;
  filter?: (payload: unknown, ev: BusEvent) => boolean;
  priority: number;
  name: string;
}

export interface EmitOptions {
  dedupeKey?: string;
  persist?: boolean;
}

export interface SubscriberError {
  subscriber: string;
  type: string;
  seq: number;
  message: string;
}

export class EventBus<M extends { [K in keyof M]: unknown }> {
  private subs = new Map<string, Subscription[]>();
  private wildcard: Subscription[] = [];
  private queue: BusEvent[] = [];
  private dispatching = false;
  private nextSub = 1;
  private seq = 0;
  private dedupeSet = new Set<string>();
  private dedupeOrder: string[] = [];
  private validators = new Map<string, (payload: unknown) => string | null>();
  readonly history: BusEvent[] = [];
  readonly counts: Record<string, number> = {};
  readonly errors: SubscriberError[] = [];
  dropped = 0;
  rejected = 0;

  constructor(
    private clock: () => { tick: number; time: number } = () => ({ tick: 0, time: 0 }),
    private opts: { historySize?: number; dedupeMemory?: number; maxPerFlush?: number } = {},
    private persistSink?: (ev: BusEvent) => void,
  ) {}

  setClock(clock: () => { tick: number; time: number }): void {
    this.clock = clock;
  }

  setPersistSink(sink: ((ev: BusEvent) => void) | undefined): void {
    this.persistSink = sink;
  }

  /** Register a payload validator for an event type. Returns an error message or null. */
  validate<K extends keyof M & string>(type: K, fn: (payload: M[K]) => string | null): void {
    this.validators.set(type, fn as (p: unknown) => string | null);
  }

  on<K extends keyof M & string>(
    type: K,
    handler: Handler<M, K>,
    options: { filter?: (payload: M[K]) => boolean; priority?: number; name?: string } = {},
  ): () => void {
    const sub: Subscription = {
      id: this.nextSub++,
      type,
      handler: handler as (p: unknown, ev: BusEvent) => void,
      filter: options.filter as ((p: unknown) => boolean) | undefined,
      priority: options.priority ?? 0,
      name: options.name ?? `sub#${this.nextSub}`,
    };
    const list = this.subs.get(type) ?? [];
    list.push(sub);
    list.sort((a, b) => b.priority - a.priority || a.id - b.id);
    this.subs.set(type, list);
    return () => {
      const l = this.subs.get(type);
      if (l) this.subs.set(type, l.filter((s) => s.id !== sub.id));
    };
  }

  /** Subscribe to every event (debug tools, history archive, network relay). */
  onAny(handler: (ev: BusEvent) => void, name = 'wildcard'): () => void {
    const sub: Subscription = { id: this.nextSub++, type: '*', handler: (_p, ev) => handler(ev), priority: 0, name };
    this.wildcard.push(sub);
    return () => {
      this.wildcard = this.wildcard.filter((s) => s.id !== sub.id);
    };
  }

  /** Emit an event. Returns false if rejected by validation or dedupe. */
  emit<K extends keyof M & string>(type: K, payload: M[K], options: EmitOptions = {}): boolean {
    const v = this.validators.get(type);
    if (v) {
      const err = v(payload);
      if (err) {
        this.rejected++;
        this.errors.push({ subscriber: '(validator)', type, seq: -1, message: err });
        this.trimErrors();
        return false;
      }
    }
    if (options.dedupeKey) {
      if (this.dedupeSet.has(options.dedupeKey)) return false;
      this.dedupeSet.add(options.dedupeKey);
      this.dedupeOrder.push(options.dedupeKey);
      const mem = this.opts.dedupeMemory ?? 4096;
      while (this.dedupeOrder.length > mem) this.dedupeSet.delete(this.dedupeOrder.shift()!);
    }
    const { tick, time } = this.clock();
    const ev: BusEvent = { seq: ++this.seq, type, payload, tick, time, dedupeKey: options.dedupeKey, persist: options.persist };
    this.queue.push(ev);
    if (!this.dispatching) this.flush();
    return true;
  }

  private flush(): void {
    this.dispatching = true;
    const max = this.opts.maxPerFlush ?? 20000;
    let n = 0;
    try {
      while (this.queue.length) {
        const ev = this.queue.shift()!;
        if (++n > max) {
          this.dropped += this.queue.length + 1;
          this.queue.length = 0;
          this.errors.push({ subscriber: '(bus)', type: ev.type, seq: ev.seq, message: 'event chain exceeded maxPerFlush; dropped' });
          break;
        }
        this.deliver(ev);
      }
    } finally {
      this.dispatching = false;
    }
  }

  private deliver(ev: BusEvent): void {
    this.counts[ev.type] = (this.counts[ev.type] ?? 0) + 1;
    this.history.push(ev);
    const hs = this.opts.historySize ?? 2000;
    if (this.history.length > hs) this.history.splice(0, this.history.length - hs);
    if (ev.persist && this.persistSink) this.safeCall('(persist)', ev, () => this.persistSink!(ev));
    const list = this.subs.get(ev.type);
    if (list) {
      for (const s of list.slice()) {
        if (s.filter && !this.safeFilter(s, ev)) continue;
        this.safeCall(s.name, ev, () => s.handler(ev.payload, ev));
      }
    }
    for (const s of this.wildcard.slice()) this.safeCall(s.name, ev, () => s.handler(ev.payload, ev));
  }

  private safeFilter(s: Subscription, ev: BusEvent): boolean {
    try {
      return s.filter!(ev.payload, ev);
    } catch (e) {
      this.errors.push({ subscriber: s.name, type: ev.type, seq: ev.seq, message: `filter: ${String(e)}` });
      this.trimErrors();
      return false;
    }
  }

  private safeCall(name: string, ev: BusEvent, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.errors.push({ subscriber: name, type: ev.type, seq: ev.seq, message: e instanceof Error ? e.message : String(e) });
      this.trimErrors();
    }
  }

  private trimErrors(): void {
    if (this.errors.length > 200) this.errors.splice(0, this.errors.length - 200);
  }

  /** Re-deliver recorded events (in original order) to current subscribers. Dedupe keys are honored per replay. */
  replay(events: readonly BusEvent[]): void {
    const seen = new Set<string>();
    for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
      if (e.dedupeKey) {
        if (seen.has(e.dedupeKey)) continue;
        seen.add(e.dedupeKey);
      }
      this.queue.push({ ...e });
    }
    if (!this.dispatching) this.flush();
  }

  subscriberCount(type?: string): number {
    if (type) return this.subs.get(type)?.length ?? 0;
    let n = this.wildcard.length;
    for (const l of this.subs.values()) n += l.length;
    return n;
  }

  get lastSeq(): number {
    return this.seq;
  }
}
