/**
 * Installed mods, kept per browser in localStorage: each mod's pack and whether it is on.
 * Content loads once at start, so a change takes effect after the page reloads.
 */
import type { ModPack } from '../../sim/content/types';

export interface InstalledMod {
  pack: ModPack;
  enabled: boolean;
}

const KEY = 'ftte2d-mods';

export function loadInstalledMods(): InstalledMod[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    return list.filter((m): m is InstalledMod => !!m && typeof m === 'object' && typeof (m as InstalledMod).pack?.manifest?.id === 'string' && !!(m as InstalledMod).pack.content);
  } catch {
    return [];
  }
}

/** False when the browser refused to store them (full or unavailable). */
export function saveInstalledMods(list: readonly InstalledMod[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** The packs to load after core, in install order. */
export function enabledPacks(list: readonly InstalledMod[]): ModPack[] {
  return list.filter((m) => m.enabled).map((m) => m.pack);
}
