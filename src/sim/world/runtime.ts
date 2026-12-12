/**
 * WorldRuntime — the non-persistent, derived half of the world: geography (regenerated from the
 * seed), the chunk generator, the chunked TileWorld (with persisted deltas installed) and the
 * object occupancy index used by collision and placement.
 *
 * Shared by the simulation (authority) and the renderer. Physics never reads Maps of strings in
 * hot loops except the object overlay, which is consulted only when a tile is not solid itself.
 */
import type { ContentDB } from '../content/loader';
import type { BiomeDef, ObjectDef } from '../content/types';
import { K_CLIMB, K_PLATFORM, type TileRegistry } from '../content/tiles';
import type { ObjectState, WorldState } from '../state';
import { TileWorld, type Chunk, type SavedChunks, type WorldgenObject } from './chunks';
import { WORLD_HEIGHT, wrapX } from './constants';
import { generateGeography, type Geography } from './geography';
import { WorldGenerator } from './generator';
import { biomesFor, locationOf, planetDef } from './planets';

const geoCache = new Map<string, Geography>();

/** Geography generation takes ~100ms for large worlds; cache by seed+params (pure function). */
export function geographyFor(content: ContentDB, w: Pick<WorldState, 'seed' | 'planet' | 'location'>): Geography {
  const location = locationOf(content, w);
  const biomes = biomesFor(content, location);
  const key = `${w.seed}|${location}|${JSON.stringify(w.planet)}|${biomes.map((b) => b.id).join(',')}`;
  let g = geoCache.get(key);
  if (!g) {
    g = generateGeography(w.seed, w.planet, biomes, { location, landing: planetDef(content, location)?.landing });
    if (geoCache.size > 4) geoCache.clear();
    geoCache.set(key, g);
  }
  return g;
}

export class WorldRuntime {
  readonly geo: Geography;
  readonly gen: WorldGenerator;
  readonly tiles: TileWorld;
  readonly reg: TileRegistry;
  readonly width: number;
  readonly wmask: number;
  /** Tile key (y * width + x) -> object id for every tile covered by an object. */
  readonly objAt = new Map<number, string>();
  /** Live reference to state.objects (set by attach). */
  objects: Record<string, ObjectState> = {};
  /** Called when a chunk is generated for the first time in this session. */
  onWorldgen: ((chunk: Chunk, objects: WorldgenObject[]) => void) | null = null;
  /** Ids lost when remapping the saved palette (content removed by a mod change). */
  lostIds: string[] = [];

  constructor(readonly content: ContentDB, world: Pick<WorldState, 'seed' | 'width' | 'planet' | 'location'>, saved?: SavedChunks) {
    this.reg = content.reg;
    this.geo = geographyFor(content, world);
    this.gen = new WorldGenerator(world.seed, this.geo, content);
    this.tiles = new TileWorld(world.width, this.reg, this.gen);
    this.width = world.width;
    this.wmask = world.width - 1;
    if (saved) this.lostIds = this.tiles.loadSaved(saved);
    this.tiles.onGenerated = (c, objs) => this.onWorldgen?.(c, objs);
  }

  attach(objects: Record<string, ObjectState>): void {
    this.objects = objects;
    this.objAt.clear();
    for (const o of Object.values(objects)) {
      const def = this.content.maps.objects.get(o.def);
      if (def) this.indexObject(o, def);
    }
  }

  key(x: number, y: number): number {
    return y * this.width + (x & this.wmask);
  }

  wrap(x: number): number {
    return wrapX(x, this.width);
  }

  // ───────────── objects overlay ─────────────

  /** Tiles covered by an object: x..x+w-1, y-h+1..y (y = bottom row). */
  forObjectTiles(o: { x: number; y: number }, def: ObjectDef, fn: (x: number, y: number) => void): void {
    const [w, h] = def.size;
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) fn((o.x + dx) & this.wmask, o.y - dy);
  }

  indexObject(o: ObjectState, def: ObjectDef): void {
    this.forObjectTiles(o, def, (x, y) => this.objAt.set(this.key(x, y), o.id));
  }

  unindexObject(o: ObjectState, def: ObjectDef): void {
    this.forObjectTiles(o, def, (x, y) => {
      const k = this.key(x, y);
      if (this.objAt.get(k) === o.id) this.objAt.delete(k);
    });
  }

  objectAt(x: number, y: number): ObjectState | undefined {
    const id = this.objAt.get(this.key(Math.floor(x), Math.floor(y)));
    return id ? this.objects[id] : undefined;
  }

  private objSolidity(x: number, y: number): 0 | 1 | 2 {
    if (this.objAt.size === 0) return 0;
    const id = this.objAt.get(this.key(x, y));
    if (!id) return 0;
    const o = this.objects[id];
    if (!o) return 0;
    const def = this.content.maps.objects.get(o.def);
    if (!def) return 0;
    if (def.solid === 'full') return o.state.open ? 0 : 1;
    if (def.solid === 'top' && y === o.y - def.size[1] + 1) return 2;
    return 0;
  }

  // ───────────── collision queries ─────────────

  solidAt(x: number, y: number): boolean {
    if (y >= WORLD_HEIGHT) return true;
    if (y < 0) return false;
    if (this.reg.solid[this.tiles.fg(x, y)] === 1) return true;
    return this.objSolidity(x & this.wmask, y) === 1;
  }

  /** One-way platform (tile platforms and the top row of tables/benches). */
  platformAt(x: number, y: number): boolean {
    if (y < 0 || y >= WORLD_HEIGHT) return false;
    if (this.reg.kind[this.tiles.fg(x, y)] === K_PLATFORM) return true;
    return this.objSolidity(x & this.wmask, y) === 2;
  }

  climbAt(x: number, y: number): boolean {
    if (y < 0 || y >= WORLD_HEIGHT) return false;
    if (this.reg.kind[this.tiles.fg(x, y)] === K_CLIMB) return true;
    return this.objLadder(x & this.wmask, y);
  }

  /** The ladder column of an object (a watchtower's), top row included. */
  private objLadder(x: number, y: number): boolean {
    if (this.objAt.size === 0) return false;
    const id = this.objAt.get(this.key(x, y));
    const o = id ? this.objects[id] : undefined;
    const ladder = o ? this.content.maps.objects.get(o.def)?.ladder : undefined;
    return ladder !== undefined && ((x - o!.x + this.width) & this.wmask) === ladder;
  }

  // ───────────── geography helpers ─────────────

  surfaceY(x: number): number {
    return this.geo.surface[Math.floor(x) & this.wmask]!;
  }

  /**
   * The line you stand or float on: the ground line, or on open water (seas and lakes, whose ground
   * line is their floor) the water's top row. Depth zones are measured from this.
   */
  groundLine(x: number): number {
    const xi = Math.floor(x);
    let y = this.surfaceY(xi);
    while (y > 1 && this.tiles.liq(xi, y - 1) > 0 && !this.solidAt(xi, y - 1)) y--;
    return y;
  }

  biomeAt(x: number): BiomeDef {
    return this.geo.biomes[this.geo.biome[Math.floor(x) & this.wmask]!]!;
  }

  /** True if nothing opaque lies between (x, y) and open sky (scans upward at most `maxScan`). */
  skyExposed(x: number, y: number, maxScan = 64): boolean {
    const xi = Math.floor(x), top = Math.max(0, Math.floor(y) - maxScan);
    for (let yy = Math.floor(y) - 1; yy >= top; yy--) {
      const t = this.tiles.fg(xi, yy);
      if (t && this.reg.trans[t]! < 0.5) return false;
    }
    return Math.floor(y) - maxScan <= this.surfaceY(xi) + 2 || top === 0;
  }
}
