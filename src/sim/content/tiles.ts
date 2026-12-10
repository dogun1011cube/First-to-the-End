/**
 * Numeric tile/wall registry. The chunked world stores tiles as Uint16 indices; this registry maps
 * indices to definitions and keeps flat typed arrays of the properties the hot loops need
 * (collision, light, liquids, mining) so physics and lighting never touch Maps or strings.
 *
 * Index 0 is always "air" (tiles) / "no wall" (walls). Saves persist the id palette so content
 * changes between versions are remapped instead of corrupting worlds.
 */
import type { TileDef, TileKind, WallDef } from './types';

export const KIND_CODE: Record<TileKind | 'air', number> = {
  air: 0, solid: 1, platform: 2, climb: 3, trunk: 4, leaves: 5, plant: 6, crop: 7, sapling: 8, decor: 9,
};

export const K_AIR = 0, K_SOLID = 1, K_PLATFORM = 2, K_CLIMB = 3, K_TRUNK = 4, K_LEAVES = 5, K_PLANT = 6, K_CROP = 7, K_SAPLING = 8, K_DECOR = 9;

export const TOOL_CODE: Record<string, number> = { none: 0, pickaxe: 1, axe: 2, hammer: 3, shovel: 4, sickle: 5, drill: 6, knife: 7, scanner: 8 };

interface DefSource {
  maps: { tiles: Map<string, TileDef>; walls: Map<string, WallDef> };
}

export class TileRegistry {
  readonly tiles: Array<TileDef | null> = [null];
  readonly walls: Array<WallDef | null> = [null];
  readonly tileIndex = new Map<string, number>([['air', 0]]);
  readonly wallIndex = new Map<string, number>([['none', 0]]);
  kind = new Uint8Array(1);
  /** 1 = blocks movement fully. */
  solid = new Uint8Array(1);
  hardness = new Float32Array(1);
  minTier = new Uint8Array(1);
  tool = new Uint8Array(1);
  falls = new Uint8Array(1);
  friction = new Float32Array([1]);
  /** Light emission, 3 floats per tile. */
  light = new Float32Array(3);
  /** Light transmission 0..1. */
  trans = new Float32Array([1]);
  /** Liquids can occupy this cell (air and non-solid vegetation). */
  liquidOk = new Uint8Array([1]);
  wallTrans = new Float32Array([1]);
  wallHardness = new Float32Array(1);

  constructor(src?: DefSource) {
    if (!src) return;
    for (const t of src.maps.tiles.values()) {
      this.tileIndex.set(t.id, this.tiles.length);
      this.tiles.push(t);
    }
    for (const w of src.maps.walls.values()) {
      this.wallIndex.set(w.id, this.walls.length);
      this.walls.push(w);
    }
    const n = this.tiles.length;
    this.kind = new Uint8Array(n);
    this.solid = new Uint8Array(n);
    this.hardness = new Float32Array(n);
    this.minTier = new Uint8Array(n);
    this.tool = new Uint8Array(n);
    this.falls = new Uint8Array(n);
    this.friction = new Float32Array(n).fill(1);
    this.light = new Float32Array(n * 3);
    this.trans = new Float32Array(n).fill(1);
    this.liquidOk = new Uint8Array(n).fill(1);
    for (let i = 1; i < n; i++) {
      const t = this.tiles[i]!;
      const k = KIND_CODE[t.kind];
      this.kind[i] = k;
      this.solid[i] = k === K_SOLID ? 1 : 0;
      this.hardness[i] = t.hardness;
      this.minTier[i] = t.minTier;
      this.tool[i] = TOOL_CODE[t.tool ?? 'none'] ?? 0;
      this.falls[i] = t.falls ? 1 : 0;
      this.friction[i] = t.friction ?? 1;
      if (t.light) {
        this.light[i * 3] = t.light[0];
        this.light[i * 3 + 1] = t.light[1];
        this.light[i * 3 + 2] = t.light[2];
      }
      this.trans[i] = t.transparency ?? (k === K_SOLID ? 0.12 : k === K_LEAVES ? 0.75 : 0.95);
      this.liquidOk[i] = k === K_SOLID || k === K_PLATFORM ? 0 : 1;
    }
    const m = this.walls.length;
    this.wallTrans = new Float32Array(m).fill(1);
    this.wallHardness = new Float32Array(m);
    for (let i = 1; i < m; i++) {
      const w = this.walls[i]!;
      this.wallTrans[i] = w.transparency ?? 0.92;
      this.wallHardness[i] = w.hardness;
    }
  }

  tid(id: string): number {
    const i = this.tileIndex.get(id);
    if (i === undefined) throw new Error(`Unknown tile ${id}`);
    return i;
  }

  wid(id: string): number {
    const i = this.wallIndex.get(id);
    if (i === undefined) throw new Error(`Unknown wall ${id}`);
    return i;
  }

  tileId(i: number): string {
    return i === 0 ? 'air' : this.tiles[i]?.id ?? 'air';
  }

  wallId(i: number): string {
    return i === 0 ? 'none' : this.walls[i]?.id ?? 'none';
  }

  /** Id palettes for persistence. */
  palette(): { tiles: string[]; walls: string[] } {
    return { tiles: this.tiles.map((t) => (t ? t.id : 'air')), walls: this.walls.map((w) => (w ? w.id : 'none')) };
  }

  /** Build index remap tables from a saved palette to the current registry (unknown ids -> 0). */
  remapFrom(p: { tiles: string[]; walls: string[] }): { tiles: Uint16Array; walls: Uint16Array; lost: string[] } {
    const lost: string[] = [];
    const tiles = new Uint16Array(p.tiles.length);
    p.tiles.forEach((id, i) => {
      const j = this.tileIndex.get(id);
      if (j === undefined) lost.push(`tile:${id}`);
      tiles[i] = j ?? 0;
    });
    const walls = new Uint16Array(p.walls.length);
    p.walls.forEach((id, i) => {
      const j = this.wallIndex.get(id);
      if (j === undefined) lost.push(`wall:${id}`);
      walls[i] = j ?? 0;
    });
    return { tiles, walls, lost };
  }
}
