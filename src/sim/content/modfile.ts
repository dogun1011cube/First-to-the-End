/**
 * Mod files. A mod is one JSON file holding `{ manifest, content }`, the same shape as the core
 * pack. These helpers read such a file and try a mod against core plus the mods already on, so a
 * broken mod is refused before it is installed instead of being dropped at the next start.
 */
import { loadGameContent } from './coreMod';
import type { ContentPack, ModManifest, ModPack } from './types';
import { CONTENT_KINDS } from './types';

export type ModFileError = 'not_json' | 'not_a_mod' | 'no_manifest' | 'no_content' | 'core_id';

/** Read a mod file; checks only the outer shape (the loader validates the content). */
export function parseModPack(text: string): { pack: ModPack } | { error: ModFileError } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: 'not_json' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'not_a_mod' };
  const r = raw as Record<string, unknown>;
  const m = r.manifest as Record<string, unknown> | undefined;
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || typeof m.name !== 'string' || typeof m.version !== 'string') return { error: 'no_manifest' };
  if (!r.content || typeof r.content !== 'object' || Array.isArray(r.content)) return { error: 'no_content' };
  if (m.id === 'core') return { error: 'core_id' };
  return { pack: { manifest: m as unknown as ModManifest, content: r.content as ContentPack } };
}

/** Errors the mod would have if loaded after core and `others` (an empty list: it loads). */
export function tryMod(pack: ModPack, others: readonly ModPack[]): string[] {
  const rest = others.filter((o) => o.manifest.id !== pack.manifest.id);
  try {
    const { report } = loadGameContent([...rest, pack]);
    return report.rejected.find((r) => r.id === pack.manifest.id)?.errors ?? [];
  } catch (e) {
    return [(e as Error).message];
  }
}

/** Entries the mod adds or replaces (and removes), over every kind of content. */
export function modSize(pack: ModPack): number {
  let n = 0;
  for (const kind of CONTENT_KINDS) {
    const list = pack.content[kind];
    if (Array.isArray(list)) n += list.length;
  }
  for (const ids of Object.values(pack.content.remove ?? {})) if (Array.isArray(ids)) n += ids.length;
  return n;
}
