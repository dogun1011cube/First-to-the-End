/**
 * Tile-world dimensions and vertical layering.
 *
 * Coordinates: x grows east and wraps around the planet circumference; y grows DOWN
 * (0 = top of the sky, WORLD_HEIGHT-1 = bedrock). One tile is TILE_METERS physical meters.
 */
export const CHUNK = 32;
export const CHUNK_SHIFT = 5;
export const CHUNK_MASK = CHUNK - 1;
export const CHUNK_AREA = CHUNK * CHUNK;

export const WORLD_HEIGHT = 1024;
export const CHUNK_ROWS = WORLD_HEIGHT / CHUNK;
export const TILE_METERS = 0.5;

/** Planet circumference presets (tiles). */
export const SIZE_PRESETS = { small: 4096, medium: 8192, large: 16384, huge: 32768 } as const;
export type WorldSize = keyof typeof SIZE_PRESETS;

export const SEA_LEVEL = 300;
/** Absolute depth bands (y). The "surface" band is relative to the local ground height. */
export const CAVERN_TOP = 440;
export const ABYSS_TOP = 860;
export const LAVA_LEVEL = 952;
export const BEDROCK_TOP = WORLD_HEIGHT - 10;

/** Liquids: amount is 0..255 per tile (255 = full). */
export const LIQ_FULL = 255;
export const LIQ_NONE = 0, LIQ_WATER = 1, LIQ_LAVA = 2, LIQ_OIL = 3;

/** Per-tile meta bits. */
export const META_PLACED = 0x80; // placed by a player (subject to structural support)
export const META_VAR_MASK = 0x7f; // variant / growth stage

export type Zone = 'sky' | 'surface' | 'underground' | 'cavern' | 'abyss';

export function zoneAt(y: number, surfaceY: number): Zone {
  if (y < surfaceY - 70) return 'sky';
  if (y < surfaceY + 28) return 'surface';
  if (y < CAVERN_TOP) return 'underground';
  if (y < ABYSS_TOP) return 'cavern';
  return 'abyss';
}

export function wrapX(x: number, width: number): number {
  const r = x % width;
  return r < 0 ? r + width : r;
}

/** Shortest signed horizontal distance from a to b on a wrapping world. */
export function wrapDx(a: number, b: number, width: number): number {
  let d = (b - a) % width;
  if (d > width / 2) d -= width;
  else if (d < -width / 2) d += width;
  return d;
}

export function chunkKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}
