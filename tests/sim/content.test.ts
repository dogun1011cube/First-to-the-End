import { describe, expect, it } from 'vitest';
import { coreModPack } from '../../src/sim/content/coreMod';
import { loadContent } from '../../src/sim/content/loader';
import type { ModPack } from '../../src/sim/content/types';

const mod = (id: string, content: ModPack['content'], extra: Partial<ModPack['manifest']> = {}): ModPack => ({ manifest: { id, name: id, version: '1.0.0', gameVersion: '>=0.1.0', dependencies: { core: '>=1.0.0' }, ...extra }, content });

describe('content pipeline', () => {
  it('loads the core mod with zero rejections', () => {
    const { db, report } = loadContent([coreModPack()]);
    expect(report.rejected).toEqual([]);
    expect(db.list('items').length).toBeGreaterThan(100);
    expect(db.list('techs').length).toBeGreaterThan(40);
  });
  it('accepts a valid mod that adds content', () => {
    const good = mod('extra', { items: [{ id: 'mod_gem', name: { en: 'Gem', ko: '보석' }, category: 'material', stackSize: 10, weight: 0.1, volume: 0.1, value: 50, color: '#ff00ff' }] });
    const { db, report } = loadContent([coreModPack(), good]);
    expect(report.rejected).toEqual([]);
    expect(db.maps.items.has('mod_gem')).toBe(true);
  });
  it('rejects broken mods without corrupting core content', () => {
    const badRef = mod('badref', { recipes: [{ id: 'x', category: 'c', inputs: [{ item: 'does_not_exist', count: 1 }], outputs: [{ item: 'log', count: 1 }], time: 1 }] });
    const badSchema = mod('badschema', { items: [{ id: 'y', name: 'not-localized' } as never] });
    const cycle = mod('cycle', { techs: [
      { id: 't1', name: { en: 'a', ko: 'a' }, field: 'physics', era: 1, cost: 1, prerequisites: ['t2'], unlocks: {} },
      { id: 't2', name: { en: 'b', ko: 'b' }, field: 'physics', era: 1, cost: 1, prerequisites: ['t1'], unlocks: {} },
    ] });
    const missingDep = mod('needs', {}, { dependencies: { nothere: '1.0.0' } });
    const tooNew = mod('future', {}, { gameVersion: '>=9.0.0' });
    const { db, report } = loadContent([coreModPack(), badRef, badSchema, cycle, missingDep, tooNew]);
    const rejected = report.rejected.map((r) => r.id).sort();
    expect(rejected).toEqual(['badref', 'badschema', 'cycle', 'future', 'needs']);
    expect(db.maps.recipes.has('x')).toBe(false);
    expect(db.maps.techs.has('t1')).toBe(false);
    expect(db.maps.items.has('log')).toBe(true);
  });
});
