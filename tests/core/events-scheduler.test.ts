import { describe, expect, it } from 'vitest';
import { EventBus } from '../../src/core/events';
import { Scheduler } from '../../src/core/scheduler';

type M = { a: { n: number }; b: { n: number } };

describe('event bus', () => {
  it('dispatches breadth-first in emission order', () => {
    const bus = new EventBus<M>(() => ({ tick: 0, time: 0 }));
    const order: string[] = [];
    bus.on('a', (e) => { order.push(`a${e.n}`); if (e.n === 1) bus.emit('b', { n: 1 }); });
    bus.on('b', (e) => order.push(`b${e.n}`));
    bus.on('a', () => order.push('a-second'));
    bus.emit('a', { n: 1 });
    expect(order).toEqual(['a1', 'a-second', 'b1']);
  });
  it('isolates failing subscribers', () => {
    const bus = new EventBus<M>(() => ({ tick: 0, time: 0 }));
    let ok = 0;
    bus.on('a', () => { throw new Error('boom'); });
    bus.on('a', () => { ok++; });
    bus.emit('a', { n: 1 });
    expect(ok).toBe(1);
    expect(bus.errors.length).toBe(1);
  });
  it('dedupes and validates', () => {
    const bus = new EventBus<M>(() => ({ tick: 0, time: 0 }));
    let n = 0;
    bus.on('a', () => { n++; });
    bus.validate('a', (p) => (p.n < 0 ? 'negative' : null));
    expect(bus.emit('a', { n: 1 }, { dedupeKey: 'x' })).toBe(true);
    expect(bus.emit('a', { n: 1 }, { dedupeKey: 'x' })).toBe(false);
    expect(bus.emit('a', { n: -1 })).toBe(false);
    expect(n).toBe(1);
  });
  it('replays recorded history', () => {
    const bus = new EventBus<M>(() => ({ tick: 0, time: 0 }));
    bus.emit('a', { n: 1 });
    bus.emit('b', { n: 2 });
    const bus2 = new EventBus<M>(() => ({ tick: 0, time: 0 }));
    const seen: number[] = [];
    bus2.onAny((e) => seen.push((e.payload as { n: number }).n));
    bus2.replay(bus.history);
    expect(seen).toEqual([1, 2]);
  });
});

describe('scheduler', () => {
  it('orders by dependencies, respects tiers and isolates errors', () => {
    const s = new Scheduler<{ log: string[] }>();
    const ctx = { log: [] as string[] };
    s.register({ id: 'b', tier: 'frame', dependsOn: ['a'], update: (c) => c.log.push('b') });
    s.register({ id: 'a', tier: 'frame', update: (c) => c.log.push('a') });
    s.register({ id: 'slow', tier: 'medium', update: (c) => c.log.push('m') });
    s.register({ id: 'bad', tier: 'frame', update: () => { throw new Error('x'); } });
    s.build();
    for (let i = 0; i < 20; i++) s.step(ctx, 0.05);
    expect(ctx.log.filter((x) => x === 'm').length).toBe(1);
    expect(ctx.log.indexOf('a')).toBeLessThan(ctx.log.indexOf('b'));
    expect(s.statsList().find((x) => x.id === 'bad')!.errors).toBeGreaterThan(0);
  });
  it('detects dependency cycles', () => {
    const s = new Scheduler<object>();
    s.register({ id: 'a', tier: 'frame', dependsOn: ['b'], update: () => {} });
    s.register({ id: 'b', tier: 'frame', dependsOn: ['a'], update: () => {} });
    expect(() => s.build()).toThrow();
  });
});
