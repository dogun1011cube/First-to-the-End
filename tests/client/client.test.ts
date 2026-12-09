import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dictionaryKeys } from '../../src/client/i18n';
import { buildModel } from '../../src/client/render/structures';
import { content } from '../helpers';

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('client i18n', () => {
  it('Korean and English dictionaries have the same keys', () => {
    const { ko, en } = dictionaryKeys();
    expect(ko.filter((k) => !en.includes(k))).toEqual([]);
    expect(en.filter((k) => !ko.includes(k))).toEqual([]);
  });

  it('every literal UI key and every simulation notice key is translated', () => {
    const { ko } = dictionaryKeys();
    const used = new Set<string>();
    for (const f of [...sources('src/client'), ...sources('src/sim')]) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/\bt\('([a-zA-Z_]+\.[a-zA-Z_.0-9]+)'/g)) used.add(m[1]!);
      for (const m of s.matchAll(/notify\([^,]+,[^,]+,\s*'([a-zA-Z_]+\.[a-zA-Z_.0-9]+)'/g)) used.add(m[1]!);
      for (const m of s.matchAll(/text: '(hist\.[a-zA-Z_]+)'/g)) used.add(m[1]!);
    }
    expect([...used].filter((k) => !ko.includes(k)).sort()).toEqual([]);
  });

  it('every simulation error code returned to players has a translation', () => {
    const { ko } = dictionaryKeys();
    const codes = new Set<string>();
    for (const f of sources('src/sim')) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/return '([a-z_]+)'/g)) codes.add(m[1]!);
    }
    // Internal-only results that never reach the UI as errors.
    const internal = new Set(['done', 'repeat', 'none', 'completed', 'ocean', 'fresh', 'desert', 'forest', 'grassland', 'jungle', 'savanna', 'snow', 'swamp', 'taiga', 'tundra', 'volcanic', 'hidden', 'bad_command', 'unknown_command', 'no_player', 'no_faction', 'unknown_background', 'invalid_attribute', 'unknown_action', 'unknown_building', 'unknown_skill', 'unknown_tech', 'unknown_verb', 'bad_position', 'bad_count', 'bad_slot', 'no_node', 'not_a_door',
      // spawn-rule reasons and movement media (fauna)
      'air', 'biome', 'bounds', 'land', 'light', 'medium', 'player', 'settlement', 'structure', 'water']);
    const missing = [...codes].filter((c) => !internal.has(c) && !ko.includes(`err.${c}`));
    expect(missing.sort()).toEqual([]);
  });
});

describe('structure models', () => {
  it('builds a non-empty model for every building in every visual state', () => {
    const db = content();
    for (const def of db.list('buildings')) {
      for (const v of [{ built: 0.3 }, { built: 1, lit: true, open: true, crop: 'grain', growth: 1 }]) {
        const g = buildModel(def, v);
        let meshes = 0;
        g.traverse((o) => { if ((o as { isMesh?: boolean }).isMesh) meshes++; });
        expect(meshes, def.id).toBeGreaterThan(0);
      }
    }
  });
});
