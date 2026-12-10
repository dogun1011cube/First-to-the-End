/** Client settings persisted in localStorage (per browser, not per world). */
import type { Lang } from '../core/text';

export interface ClientSettings {
  lang: Lang;
  /** Camera zoom (screen pixels per art pixel); 0 = automatic from window height. */
  zoom: number;
  volume: number;
  autosaveMin: number;
  particles: boolean;
  weatherFx: boolean;
  screenShake: boolean;
  lighting: boolean;
  showFps: boolean;
  uiScale: number;
  lastWorld?: string;
}

export const DEFAULT_SETTINGS: ClientSettings = {
  lang: 'ko', zoom: 0, volume: 0.5, autosaveMin: 3, particles: true, weatherFx: true, screenShake: true, lighting: true, showFps: false, uiScale: 1,
};

const KEY = 'ftte2d-settings';

export function loadSettings(): ClientSettings {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    return { ...DEFAULT_SETTINGS, ...(raw ? (JSON.parse(raw) as Partial<ClientSettings>) : {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: ClientSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable (private mode): settings stay in memory */
  }
}

/** Automatic zoom: keep roughly 45–60 tiles of vertical view. */
export function autoZoom(height: number): number {
  return Math.max(2, Math.min(6, Math.round(height / 340)));
}
