/**
 * Localization coverage: every literal t('key') used by the client exists in both the Korean and
 * English dictionaries, both dictionaries have the same keys, and every notice / error / cause
 * key the simulation can emit has a translation (or falls back to the generic error).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { I18N_KEYS } from '../../src/client/i18n';
import { ACHIEVEMENTS } from '../../src/sim/actor/progression';
import { loadGameContent } from '../../src/sim/content/coreMod';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

const ko = new Set(I18N_KEYS.ko);
const en = new Set(I18N_KEYS.en);

describe('i18n', () => {
  it('ko and en have the same keys', () => {
    expect([...ko].filter((k) => !en.has(k))).toEqual([]);
    expect([...en].filter((k) => !ko.has(k))).toEqual([]);
  });

  it('every literal key used by the client exists', () => {
    const missing = new Set<string>();
    for (const f of files('src/client')) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) if (!ko.has(m[1]!)) missing.add(`${m[1]} (${f})`);
      // Template keys with a fixed prefix and a known finite set are checked through their prefix.
    }
    expect([...missing].sort()).toEqual([]);
  });

  it('simulation notices and causes are translated', () => {
    const missing = new Set<string>();
    for (const f of files('src/sim')) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/notify\(ctx, [^,]+, '([a-zA-Z_.]+)'/g)) if (!ko.has(m[1]!)) missing.add(m[1]!);
      for (const m of src.matchAll(/killPlayer\(ctx, [^,]+, '([a-z_]+)'/g)) if (!ko.has(`cause.${m[1]}`)) missing.add(`cause.${m[1]}`);
    }
    expect([...missing].sort()).toEqual([]);
  });

  it('prefix families used with dynamic keys are complete', () => {
    const need = [
      ...['clear', 'cloudy', 'rain', 'storm', 'snow', 'blizzard', 'fog', 'heatwave', 'sandstorm'].map((w) => `weather.${w}`),
      ...['sky', 'surface', 'underground', 'cavern', 'abyss'].map((z) => `zone.${z}`),
      ...[0, 1, 2, 3].map((s) => `season.${s}`),
      ...['relaxed', 'standard', 'hardcore', 'peaceful', 'creative'].flatMap((p) => [`preset.${p}`, `preset.${p}.d`]),
      ...['small', 'medium', 'large', 'huge'].map((s) => `world.size.${s}`),
      ...['head', 'body', 'hands', 'legs', 'feet', 'accessory', 'accessory2', 'mainhand', 'offhand', 'back'].map((s) => `slot.${s}`),
      ...['survival', 'creative'].map((m) => `mode.${m}`),
      ...[0, 1, 2, 3, 4].map((i) => `hair.${i}`), 'body.0', 'body.1',
      ...['cabin', 'dungeon', 'geode', 'meteor', 'mineshaft', 'ruin', 'sky_island', 'vault'].map((s) => `structure.${s}`),
      ...['buff', 'debuff', 'injury', 'environment', 'technology'].map((k) => `effkind.${k}`),
    ];
    expect(need.filter((k) => !ko.has(k))).toEqual([]);
  });

  it('achievements, skill categories, research fields and capabilities are named', () => {
    const { db } = loadGameContent();
    const need = [
      ...ACHIEVEMENTS.map((a) => `ach.${a.id}`),
      ...ACHIEVEMENTS.map((a) => `goal.${a.id}`),
      ...[...new Set([...db.maps.skills.values()].map((s) => s.category))].map((c) => `skillcat.${c}`),
      ...[...new Set([...db.maps.techs.values()].map((x) => x.field))].map((f) => `field.${f}`),
      ...[...new Set([...db.maps.techs.values()].flatMap((x) => x.unlocks?.capabilities ?? []))].map((c) => `cap.${c}`),
    ];
    expect(need.filter((k) => !ko.has(k))).toEqual([]);
  });
});

describe('Korean particles', () => {
  it('follow the final consonant of the word before them', async () => {
    const { josa } = await import('../../src/client/i18n');
    expect(josa('태린', '이(가)')).toBe('이');
    expect(josa('세라', '이(가)')).toBe('가');
    expect(josa('곰', '을(를)')).toBe('을');
    expect(josa('늑대', '을(를)')).toBe('를');
    expect(josa('칼', '(으)로')).toBe('로');
    expect(josa('곡괭이', '(으)로')).toBe('로');
    expect(josa('집', '(으)로')).toBe('으로');
    expect(josa('3', '은(는)')).toBe('은');
    expect(josa('2', '은(는)')).toBe('는');
    expect(josa('Wolf', '이(가)')).toBe('이(가)');
  });
});
