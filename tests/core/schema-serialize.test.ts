import { describe, expect, it } from 'vitest';
import { S, validate } from '../../src/core/schema';
import { MigrationRegistry, makeEnvelope, openEnvelope } from '../../src/core/serialize';
import { satisfies, compareVersions } from '../../src/core/semver';

describe('schema', () => {
  it('validates types, ranges and required fields', () => {
    const sch = S.obj({ id: S.str(), n: S.num({ min: 0 }), tags: S.opt(S.arr(S.str())) });
    expect(validate({ id: 'a', n: 1 }, sch)).toEqual([]);
    expect(validate({ id: 'a', n: -1 }, sch).length).toBe(1);
    expect(validate({ n: 1 }, sch).length).toBe(1);
    expect(validate({ id: 1, n: 1 }, sch).length).toBe(1);
  });
});

describe('save envelopes', () => {
  const migrations = new MigrationRegistry();
  migrations.add(1, (s) => ({ ...s, added: true }));
  it('round-trips, migrates and rejects invalid saves', () => {
    const env = makeEnvelope({ a: 1 }, { version: 1, gameVersion: '0.1.0', slot: 's', mods: [] });
    const ok = openEnvelope<Record<string, unknown>>(JSON.stringify(env), { currentVersion: 2, migrations, availableMods: [] });
    expect(ok.ok).toBe(true);
    expect(ok.state!.added).toBe(true);
    expect(ok.migratedFrom).toBe(1);
    expect(openEnvelope('not json', { currentVersion: 2, migrations, availableMods: [] }).ok).toBe(false);
    expect(openEnvelope({ ...env, version: 9 }, { currentVersion: 2, migrations, availableMods: [] }).ok).toBe(false);
    const modded = makeEnvelope({ a: 1 }, { version: 2, gameVersion: '0.1.0', slot: 's', mods: [{ id: 'm', version: '1.0.0' }] });
    expect(openEnvelope(modded, { currentVersion: 2, migrations, availableMods: [] }).error).toMatch(/missing required mods/);
    const tampered = { ...env, state: { a: 2 } };
    expect(openEnvelope(tampered, { currentVersion: 1, migrations, availableMods: [] }).warnings.join()).toMatch(/checksum/);
  });
});

describe('semver', () => {
  it('compares and satisfies ranges', () => {
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(satisfies('0.1.5', '>=0.1.0')).toBe(true);
    expect(satisfies('1.4.0', '^1.2.0')).toBe(true);
    expect(satisfies('2.0.0', '^1.2.0')).toBe(false);
    expect(satisfies('0.1.9', '0.1.x')).toBe(true);
  });
});
