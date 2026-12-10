import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { SaveStore } from '../../src/client/storage/saves';
import { makeSim, makePlayer, content } from '../helpers';
import { Simulation } from '../../src/sim/sim';

function fresh(): SaveStore {
  return new SaveStore(new IDBFactory(), 'test-db');
}

describe('IndexedDB world saves', () => {
  it('round-trips state and modified chunks, incrementally', async () => {
    const store = fresh();
    const sim = makeSim();
    const p = makePlayer(sim);
    sim.advance(0.5);
    const T = sim.world.tiles;
    const stone = sim.world.reg.tid('stone');
    T.setFg(100, 150, stone, 0x80);
    const first = await store.save(sim.state, T);
    expect(first.full).toBe(true);
    expect(first.chunks).toBeGreaterThan(0);
    // Nothing changed: an incremental save writes no chunks.
    const second = await store.save(sim.state, T);
    expect(second.full).toBe(false);
    expect(second.chunks).toBe(0);
    // One more edit: exactly one chunk rewritten.
    T.setFg(2000, 150, stone, 0x80);
    const third = await store.save(sim.state, T);
    expect(third.chunks).toBe(1);

    const list = await store.list();
    expect(list.map((m) => m.id)).toEqual([sim.state.meta.id]);
    expect(list[0]!.playerName).toBe('Tester');

    const r = await store.load(sim.state.meta.id, content());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const sim2 = new Simulation(r.world.state, content(), { chunks: r.world.chunks });
    expect(sim2.world.tiles.fg(100, 150)).toBe(stone);
    expect(sim2.world.tiles.fg(2000, 150)).toBe(stone);
    expect(sim2.state.players[p.id]!.identity.name).toBe('Tester');
  });

  it('recovers from a damaged save using the backup, and never deletes a save that cannot be read', async () => {
    const idb = new IDBFactory();
    const store = new SaveStore(idb, 'dmg-db');
    const sim = makeSim();
    makePlayer(sim);
    await store.save(sim.state, sim.world.tiles);
    sim.advance(1);
    await store.save(sim.state, sim.world.tiles);
    const id = sim.state.meta.id;
    // Corrupt the primary envelope directly in the database.
    const db: IDBDatabase = await new Promise((res) => { const r = idb.open('dmg-db', 1); r.onsuccess = () => res(r.result); });
    const corrupt = (mutate: (rec: { env: string; prev?: string }) => void) => new Promise<void>((res) => {
      const tx = db.transaction('states', 'readwrite');
      const st = tx.objectStore('states');
      const g = st.get(id);
      g.onsuccess = () => { const rec = g.result; mutate(rec); st.put(rec); };
      tx.oncomplete = () => res();
    });
    await corrupt((rec) => { rec.env = rec.env.replace('"inventories":', '"inventorie5":'); });
    const r1 = await store.load(id, content());
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.world.recoveredFromBackup).toBe(true);
      expect(r1.world.warnings.some((w) => w.includes('previous save'))).toBe(true);
    }
    await corrupt((rec) => { rec.prev = '{broken'; });
    const r2 = await store.load(id, content());
    expect(r2.ok).toBe(false);
    const meta = await store.meta(id);
    expect(meta?.damaged).toBeTruthy();
    // Still exportable, still listed.
    expect((await store.export(id)).length).toBeGreaterThan(100);
    expect((await store.list()).length).toBe(1);
  });

  it('exports, imports under a new id when one exists, and deletes', async () => {
    const store = fresh();
    const sim = makeSim();
    makePlayer(sim);
    sim.world.tiles.setFg(10, 120, sim.world.reg.tid('dirt'), 0x80);
    await store.save(sim.state, sim.world.tiles);
    const text = await store.export(sim.state.meta.id);
    const imp = await store.import(text, content());
    expect(imp.ok).toBe(true);
    if (!imp.ok) return;
    expect(imp.id).not.toBe(sim.state.meta.id);
    const r = await store.load(imp.id, content());
    expect(r.ok).toBe(true);
    if (r.ok) {
      const sim2 = new Simulation(r.world.state, content(), { chunks: r.world.chunks });
      expect(sim2.world.tiles.fg(10, 120)).toBe(sim.world.reg.tid('dirt'));
    }
    expect((await store.import('{"format":"nope"}', content())).ok).toBe(false);
    await store.delete(imp.id);
    expect((await store.list()).length).toBe(1);
  });
});
