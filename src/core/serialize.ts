/**
 * Versioned save envelopes, checksums and migrations (SYSTEM 33/92 foundation).
 */

export const SAVE_FORMAT = 'FTTE-SAVE';

export interface ModRef {
  id: string;
  version: string;
}

export interface SaveEnvelope<S = unknown> {
  format: typeof SAVE_FORMAT;
  version: number;
  gameVersion: string;
  savedAt: string;
  slot: string;
  mods: ModRef[];
  checksum: string;
  state: S;
}

/** FNV-1a over a string, hex. Fast, stable, adequate for corruption detection (not security). */
export function checksum(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export type Migration = (state: Record<string, unknown>) => Record<string, unknown>;

export class MigrationRegistry {
  private steps = new Map<number, Migration>();

  /** Register a migration that upgrades a state from `fromVersion` to `fromVersion + 1`. */
  add(fromVersion: number, fn: Migration): this {
    if (this.steps.has(fromVersion)) throw new Error(`Migration from v${fromVersion} already registered`);
    this.steps.set(fromVersion, fn);
    return this;
  }

  migrate(state: Record<string, unknown>, from: number, to: number): Record<string, unknown> {
    let s = state;
    for (let v = from; v < to; v++) {
      const step = this.steps.get(v);
      if (!step) throw new Error(`No migration path from save v${v} to v${v + 1}`);
      s = step(s);
      s.version = v + 1;
    }
    return s;
  }
}

export interface LoadResult<S> {
  ok: boolean;
  state?: S;
  error?: string;
  warnings: string[];
  migratedFrom?: number;
}

export function makeEnvelope<S>(state: S, opts: { version: number; gameVersion: string; slot: string; mods: ModRef[] }): SaveEnvelope<S> {
  const json = JSON.stringify(state);
  return {
    format: SAVE_FORMAT,
    version: opts.version,
    gameVersion: opts.gameVersion,
    savedAt: new Date().toISOString(),
    slot: opts.slot,
    mods: opts.mods,
    checksum: checksum(json),
    state: JSON.parse(json) as S,
  };
}

export function openEnvelope<S>(
  raw: unknown,
  opts: {
    currentVersion: number;
    migrations: MigrationRegistry;
    availableMods: ModRef[];
    validateState?: (s: S) => string[];
  },
): LoadResult<S> {
  const warnings: string[] = [];
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'save file is not valid JSON', warnings };
    }
  }
  const env = raw as Partial<SaveEnvelope>;
  if (!env || env.format !== SAVE_FORMAT) return { ok: false, error: 'unknown save format', warnings };
  if (typeof env.version !== 'number') return { ok: false, error: 'save has no version', warnings };
  if (env.version > opts.currentVersion) return { ok: false, error: `save version ${env.version} is newer than supported ${opts.currentVersion}`, warnings };
  if (!env.state || typeof env.state !== 'object') return { ok: false, error: 'save has no state', warnings };
  const sum = checksum(JSON.stringify(env.state));
  if (env.checksum && sum !== env.checksum) warnings.push('checksum mismatch: save may be corrupted or edited');
  const missing = (env.mods ?? []).filter((m) => !opts.availableMods.some((a) => a.id === m.id));
  if (missing.length) return { ok: false, error: `missing required mods: ${missing.map((m) => m.id).join(', ')}`, warnings };
  let state = JSON.parse(JSON.stringify(env.state)) as Record<string, unknown>;
  let migratedFrom: number | undefined;
  if (env.version < opts.currentVersion) {
    try {
      state = opts.migrations.migrate(state, env.version, opts.currentVersion);
      migratedFrom = env.version;
    } catch (e) {
      return { ok: false, error: String(e instanceof Error ? e.message : e), warnings };
    }
  }
  const errs = opts.validateState ? opts.validateState(state as S) : [];
  if (errs.length) return { ok: false, error: `invalid state: ${errs.slice(0, 5).join('; ')}`, warnings };
  return { ok: true, state: state as S, warnings, migratedFrom };
}
