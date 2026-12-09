import { describe, expect, it } from 'vitest';
import { Rng, deriveSeed, hash2, hashString } from '../../src/core/rng';
import { SimplexNoise } from '../../src/core/noise';

describe('rng', () => {
  it('is deterministic for a seed and restorable from state', () => {
    const a = new Rng(42), b = new Rng(42);
    const sa = Array.from({ length: 50 }, () => a.next());
    const sb = Array.from({ length: 50 }, () => b.next());
    expect(sa).toEqual(sb);
    const st = a.getState();
    const x = a.next();
    a.setState(st);
    expect(a.next()).toBe(x);
  });
  it('produces values in range with sane distribution', () => {
    const r = new Rng(7);
    let sum = 0;
    for (let i = 0; i < 10000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      sum += v;
    }
    expect(sum / 10000).toBeGreaterThan(0.48);
    expect(sum / 10000).toBeLessThan(0.52);
  });
  it('derives distinct seeds and stable hashes', () => {
    expect(deriveSeed(1, 'a')).not.toBe(deriveSeed(1, 'b'));
    expect(hashString('abc')).toBe(hashString('abc'));
    expect(hash2(1, 2, 3)).toBe(hash2(1, 2, 3));
  });
});

describe('noise', () => {
  it('is deterministic, bounded and continuous', () => {
    const n1 = new SimplexNoise(5), n2 = new SimplexNoise(5);
    for (let i = 0; i < 200; i++) {
      const x = i * 0.37, y = i * 0.11;
      const v = n1.noise2(x, y);
      expect(v).toBe(n2.noise2(x, y));
      expect(Math.abs(v)).toBeLessThanOrEqual(1.0001);
      expect(Math.abs(n1.noise2(x + 0.001, y) - v)).toBeLessThan(0.05);
    }
  });
});
