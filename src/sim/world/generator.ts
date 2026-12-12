/**
 * SYSTEM: chunk generation (multiscale levels 4–6: local terrain, underground, tile details).
 *
 * Each tile is a pure function of the seed and its coordinates, built from the column geography:
 *   soil layers by biome → rock strata (wobbled depth bands) → caves (cheese caverns, spaghetti
 *   tunnels, surface entrances) → ores by depth/rock → aquifers and lava → back walls.
 * Then details: surface plants and trees (biome data), cave flora (mushrooms, glowcap groves in wet
 * deep regions, moss, vines, cobwebs), ocean kelp, and finally structures stamped on top.
 */
import { SimplexNoise } from '../../core/noise';
import { deriveSeed, hash2, hash3 } from '../../core/rng';
import type { ContentDB } from '../content/loader';
import type { BiomeDef, TreeDef } from '../content/types';
import {
  ABYSS_TOP, BEDROCK_TOP, CAVERN_TOP, CHUNK, CHUNK_SHIFT, LAVA_LEVEL, LIQ_FULL, LIQ_LAVA, LIQ_WATER, WORLD_HEIGHT,
} from './constants';
import type { Chunk, ChunkSource, WorldgenObject } from './chunks';
import { NO_WATER, type Geography } from './geography';
import { buildStructure, planStructures, type StructureLayout, type StructurePlacement } from './structures';
import { homePlanetId, onPlanet } from './planets';

interface OreRule {
  tile: number;
  minY: number;
  maxY: number;
  scale: number;
  threshold: number;
  noise: SimplexNoise;
}

const M = CHUNK + 2; // margin buffer width

export class WorldGenerator implements ChunkSource {
  readonly structures: StructurePlacement[];
  private readonly layouts = new Map<string, StructureLayout>();
  private readonly t: Record<string, number> = {};
  private readonly w: Record<string, number> = {};
  private readonly ores: OreRule[] = [];
  /** Empty space: chunks come out as air (an orbital station's platform is built at arrival). */
  private readonly void: boolean;
  private readonly nCave: SimplexNoise;
  private readonly nWorm: SimplexNoise;
  private readonly nWorm2: SimplexNoise;
  private readonly nStrata: SimplexNoise;
  private readonly nPocket: SimplexNoise;
  private readonly nAqua: SimplexNoise;
  private readonly nGlow: SimplexNoise;
  private readonly seedN: number;
  private readonly biomeTrees: Array<Array<{ tree: TreeDef; density: number }>>;
  private readonly biomePlants: Array<Array<{ tile: number; density: number }>>;
  private readonly bufFg = new Uint16Array(M * M);
  private readonly bufLiq = new Uint8Array(M * M);

  constructor(readonly seed: string, readonly geo: Geography, readonly content: ContentDB) {
    const reg = content.reg;
    for (const [k, v] of reg.tileIndex) this.t[k] = v;
    for (const [k, v] of reg.wallIndex) this.w[k] = v;
    const n = (k: string) => new SimplexNoise(deriveSeed(seed, 'gen', k));
    this.nCave = n('cave');
    this.nWorm = n('worm');
    this.nWorm2 = n('worm2');
    this.nStrata = n('strata');
    this.nPocket = n('pocket');
    this.nAqua = n('aqua');
    this.nGlow = n('glow');
    this.seedN = deriveSeed(seed, 'detail');
    // Ore rules come from content (`ores`), in load order; each rule's noise is keyed by its id.
    const home = homePlanetId(content);
    for (const o of content.list('ores')) {
      if (!onPlanet(o.planets, geo.location, home)) continue;
      this.ores.push({ tile: this.t[o.tile]!, minY: o.minY, maxY: o.maxY, scale: o.scale, threshold: o.threshold, noise: n(`ore:${o.id}`) });
    }
    this.void = !!geo.params.void;
    this.biomeTrees = geo.biomes.map((b) => (b.trees ?? []).map((tr) => ({ tree: content.tree(tr.tree), density: tr.density })));
    this.biomePlants = geo.biomes.map((b) => (b.plants ?? []).map((p) => ({ tile: this.t[p.tile]!, density: p.density })));
    // Only the home world has camps, cabins and vaults; other planets keep the ruins and shafts.
    this.structures = this.void ? [] : geo.location === home ? planStructures(seed, geo) : planStructures(seed, geo).filter((p) => p.kind === 'ruin' || p.kind === 'mineshaft');
  }

  biomeIndex(x: number): number {
    const W = this.geo.width;
    return this.geo.biome[((x % W) + W) % W]!;
  }

  biome(x: number): BiomeDef {
    return this.geo.biomes[this.biomeIndex(x)]!;
  }

  surface(x: number): number {
    const W = this.geo.width;
    return this.geo.surface[((x % W) + W) % W]!;
  }

  /** Is the cell open (cave/air) before details? */
  private carved(x: number, y: number, surf: number): boolean {
    if (y >= BEDROCK_TOP - 2) return false;
    const depth = y - surf;
    if (depth < 0) return true;
    const W = this.geo.width;
    const xw = ((x % W) + W) % W;
    // Surface crust is protected except at cave entrance columns.
    const entrance = hash2(this.seedN, Math.floor(xw / 24), 77) < 0.12;
    if (depth < 7 && !entrance) return false;
    if (depth < 2) return false;
    // Spaghetti tunnels.
    const region = this.nWorm2.noise2(xw / 400 + 17, y / 300);
    if (region > -0.25 || entrance) {
      const thick = 0.018 + 0.02 * (this.nWorm2.noise2(xw / 48, y / 48) + 1) * 0.5;
      if (Math.abs(this.nWorm.noise2(xw / 105, y / 62)) < thick && y > surf + (entrance ? 2 : 10)) return true;
    }
    // Cheese caverns, more open with depth.
    let thr: number;
    if (y < CAVERN_TOP) thr = 0.5 - Math.min(0.1, depth / 1500);
    else if (y < ABYSS_TOP) thr = 0.34;
    else thr = 0.36;
    if (depth < 22) thr += (22 - depth) * 0.02;
    return this.nCave.fbm2(xw / 74, y / 40, 3) > thr;
  }

  /** Base terrain tile and liquid (no details/structures). */
  private base(x: number, y: number): [number, number] {
    const t = this.t;
    if (y < 0) return [0, 0];
    if (y >= WORLD_HEIGHT) return [t.bedrock!, 0];
    const W = this.geo.width;
    const xw = ((x % W) + W) % W;
    if (y >= BEDROCK_TOP + Math.floor(hash2(this.seedN, xw, 9) * 3)) return [t.bedrock!, 0];
    const surf = this.geo.surface[xw]!;
    const water = this.geo.water[xw]!;
    if (y < surf) return [0, water !== NO_WATER && y >= water ? LIQ_WATER : 0];
    const b = this.geo.biomes[this.geo.biome[xw]!]!;
    const depth = y - surf;
    const soilDepth = b.soilDepth[0] + Math.floor(hash2(this.seedN, xw >> 3, 3) * (b.soilDepth[1] - b.soilDepth[0] + 1));
    if (this.carved(xw, y, surf)) {
      if (y >= LAVA_LEVEL) return [0, LIQ_LAVA];
      if (y > ABYSS_TOP && this.nAqua.noise2(xw / 50 + 99, y / 26) > 0.62) return [0, LIQ_LAVA];
      if (y > surf + 40 && y < ABYSS_TOP && this.nAqua.noise2(xw / 64, y / 30) > 0.58) return [0, LIQ_WATER];
      return [0, 0];
    }
    const underwater = water !== NO_WATER && water < surf;
    if (depth === 0) {
      let top = this.t[b.surface]!;
      if (underwater && (top === t.grass || top === t.jungle_grass)) top = b.soil === 'mud' ? t.mud! : t.dirt!;
      return [top, 0];
    }
    if (depth < soilDepth) {
      const p = this.nPocket.noise2(xw / 10, y / 8);
      if (p > 0.72 && b.soil === 'dirt') return [t.clay!, 0];
      if (p < -0.78) return [t.gravel!, 0];
      return [this.t[b.soil]!, 0];
    }
    // Rock strata with wobbled bands.
    const wob = this.nStrata.noise2(xw / 210, y / 70) * 22;
    const yy = y + wob;
    let rock: number;
    if (b.stone && depth < soilDepth + 26 + wob * 0.5) rock = this.t[b.stone]!;
    else if (yy < CAVERN_TOP) {
      const band = this.nStrata.noise2(xw / 95 + 40, y / 16);
      rock = band > 0.5 ? t.limestone! : band < -0.62 ? t.granite! : t.stone!;
    } else if (yy < ABYSS_TOP - 40) {
      const band = this.nStrata.noise2(xw / 80 + 80, y / 22);
      rock = band > 0.25 ? t.slate! : band < -0.55 ? t.granite! : t.stone!;
    } else rock = this.nStrata.noise2(xw / 40, y / 40) > 0.6 ? t.obsidian! : t.basalt!;
    if (y < 520 && this.nPocket.noise2(xw / 14 + 300, y / 11) > 0.74) rock = t.gravel!;
    // Ores replace common rock.
    if (rock === t.stone || rock === t.slate || rock === t.granite || rock === t.basalt || rock === t.limestone || rock === t.sandstone || rock === t.rust_rock) {
      for (const o of this.ores) {
        if (y < o.minY || y > o.maxY) continue;
        if (o.noise.noise2(xw / (o.scale * 1.6), y / o.scale) > o.threshold) {
          rock = o.tile;
          break;
        }
      }
    }
    return [rock, 0];
  }

  private naturalWall(xw: number, y: number, surf: number, b: BiomeDef): number {
    const depth = y - surf;
    if (depth < 1) return 0;
    if (depth < 30) return this.w[b.wall]!;
    if (y < CAVERN_TOP) return this.w.stone_wall_natural!;
    return this.w.deep_wall!;
  }

  generate(c: Chunk): WorldgenObject[] {
    if (this.void) return [];
    const x0 = c.cx << CHUNK_SHIFT, y0 = c.cy << CHUNK_SHIFT;
    const t = this.t;
    const reg = this.content.reg;
    // 1) Base with 1-tile margin for neighbour-aware details.
    for (let ly = -1; ly <= CHUNK; ly++)
      for (let lx = -1; lx <= CHUNK; lx++) {
        const [fg, liq] = this.base(x0 + lx, y0 + ly);
        const i = (ly + 1) * M + (lx + 1);
        this.bufFg[i] = fg;
        this.bufLiq[i] = liq;
      }
    const at = (lx: number, ly: number) => this.bufFg[(ly + 1) * M + (lx + 1)]!;
    const liqAt = (lx: number, ly: number) => this.bufLiq[(ly + 1) * M + (lx + 1)]!;
    for (let ly = 0; ly < CHUNK; ly++)
      for (let lx = 0; lx < CHUNK; lx++) {
        const i = (ly << CHUNK_SHIFT) | lx;
        const fg = at(lx, ly);
        c.fg[i] = fg;
        const lt = liqAt(lx, ly);
        if (lt) {
          c.liq[i] = LIQ_FULL;
          c.liqType[i] = lt;
        }
        const xw = this.wrapX(x0 + lx);
        const surf = this.geo.surface[xw]!;
        const b = this.geo.biomes[this.geo.biome[xw]!]!;
        c.bg[i] = this.naturalWall(xw, y0 + ly, surf, b);
      }
    // 2) Cave details.
    for (let ly = 0; ly < CHUNK; ly++)
      for (let lx = 0; lx < CHUNK; lx++) {
        const i = (ly << CHUNK_SHIFT) | lx;
        if (c.fg[i] !== 0 || c.liq[i]) continue;
        const x = x0 + lx, y = y0 + ly;
        const xw = this.wrapX(x);
        const surf = this.geo.surface[xw]!;
        if (y <= surf + 3) continue;
        const below = at(lx, ly + 1), above = at(lx, ly - 1);
        const h = hash3(this.seedN, xw, y, 5);
        const moist = this.geo.moist[xw]!;
        const glowZone = y > CAVERN_TOP - 60 && y < ABYSS_TOP && moist > 0.55 && this.nGlow.noise2(xw / 160, y / 90) > 0.15;
        if (reg.solid[below] && liqAt(lx, ly + 1) === 0) {
          if (glowZone && (below === t.mud || below === t.stone || below === t.slate || below === t.dirt) && ly + 1 < CHUNK) {
            c.fg[((ly + 1) << CHUNK_SHIFT) | lx] = t.glow_grass!;
            if (h < 0.25) c.fg[i] = t.glow_shroom!;
          } else if (h < 0.035 && y < ABYSS_TOP) c.fg[i] = t.mushroom_small!;
          else if (h < 0.06) c.fg[i] = t.pebbles!;
          else if (moist > 0.5 && (below === t.stone) && h < 0.3 && ly + 1 < CHUNK) c.fg[((ly + 1) << CHUNK_SHIFT) | lx] = t.moss_stone!;
        } else if (reg.solid[above] && ly > 0) {
          const biome = this.geo.biomes[this.geo.biome[xw]!]!;
          if (biome.id === 'jungle' && y < CAVERN_TOP && h < 0.12) {
            const len = 2 + Math.floor(h * 60);
            for (let k = 0; k < len && ly + k < CHUNK; k++) {
              const j = ((ly + k) << CHUNK_SHIFT) | lx;
              if (c.fg[j] !== 0 || c.liq[j]) break;
              c.fg[j] = t.vine!;
            }
          } else if (h < 0.02) c.fg[i] = t.cobweb!;
        }
      }
    // Giant glowcaps in glowing caverns (kept inside the chunk).
    for (let lx = 4; lx < CHUNK - 4; lx += 3) {
      const xw = this.wrapX(x0 + lx);
      for (let ly = CHUNK - 2; ly >= 10; ly--) {
        const i = (ly << CHUNK_SHIFT) | lx;
        if (c.fg[i] !== 0 || c.fg[((ly + 1) << CHUNK_SHIFT) | lx] !== t.glow_grass) continue;
        if (hash3(this.seedN, xw, y0 + ly, 11) > 0.22) continue;
        const h = 4 + Math.floor(hash3(this.seedN, xw, y0 + ly, 12) * 5);
        let clear = true;
        for (let k = 1; k <= h + 2 && clear; k++) for (let dx = -2; dx <= 2; dx++) if (c.fg[((ly - k) << CHUNK_SHIFT) | (lx + dx)] !== 0 && c.fg[((ly - k) << CHUNK_SHIFT) | (lx + dx)] !== t.glow_shroom) clear = false;
        if (!clear) continue;
        for (let k = 0; k < h; k++) c.fg[((ly - k) << CHUNK_SHIFT) | lx] = t.mushroom_stem!;
        for (let dx = -2; dx <= 2; dx++) {
          c.fg[((ly - h) << CHUNK_SHIFT) | (lx + dx)] = t.mushroom_cap!;
          if (Math.abs(dx) < 2) c.fg[((ly - h - 1) << CHUNK_SHIFT) | (lx + dx)] = t.mushroom_cap!;
        }
        break;
      }
    }
    // 3) Surface vegetation and trees.
    this.surfaceDetails(c, x0, y0);
    // 4) Structures.
    const objects: WorldgenObject[] = [];
    this.stampStructures(c, x0, y0, objects);
    return objects;
  }

  private wrapX(x: number): number {
    const W = this.geo.width;
    return ((x % W) + W) % W;
  }

  /** Deterministic tree at column x (one candidate per 5-column cell). */
  treeAt(x: number): { tree: TreeDef; height: number; base: number } | null {
    const xw = this.wrapX(x);
    const cell = Math.floor(xw / 5);
    const off = Math.floor(hash2(this.seedN, cell, 21) * 3) + 1;
    if (xw !== cell * 5 + off) return null;
    const bi = this.geo.biome[xw]!;
    const options = this.biomeTrees[bi]!;
    if (!options.length) return null;
    const surf = this.geo.surface[xw]!;
    if (this.geo.water[xw] !== NO_WATER) return null;
    if (Math.abs(this.surface(xw - 1) - surf) > 1 || Math.abs(this.surface(xw + 1) - surf) > 1) return null;
    const [top] = this.base(xw, surf);
    if (top === 0 || !this.content.reg.solid[top]) return null;
    const roll = hash2(this.seedN, cell, 22);
    let acc = 0;
    for (const o of options) {
      acc += o.density * 5;
      if (roll < acc) {
        const height = o.tree.height[0] + Math.floor(hash2(this.seedN, cell, 23) * (o.tree.height[1] - o.tree.height[0] + 1));
        return { tree: o.tree, height, base: surf - 1 };
      }
    }
    return null;
  }

  private surfaceDetails(c: Chunk, x0: number, y0: number): void {
    const t = this.t;
    const reg = this.content.reg;
    const yTop = y0, yBot = y0 + CHUNK - 1;
    // Plants on surface (and kelp on sea floor).
    for (let lx = 0; lx < CHUNK; lx++) {
      const xw = this.wrapX(x0 + lx);
      const surf = this.geo.surface[xw]!;
      const py = surf - 1;
      if (py < yTop || py > yBot) continue;
      const i = ((py - y0) << CHUNK_SHIFT) | lx;
      if (c.fg[i] !== 0) continue;
      const ground = surf - y0 <= CHUNK - 1 ? c.fg[((surf - y0) << CHUNK_SHIFT) | lx]! : this.base(xw, surf)[0];
      const plants = this.biomePlants[this.geo.biome[xw]!]!;
      const h = hash2(this.seedN, xw, 31);
      let acc = 0;
      for (const p of plants) {
        acc += p.density;
        if (h < acc) {
          const def = reg.tiles[p.tile]!;
          if (def.ground && !def.ground.some((g) => t[g] === ground)) break;
          const submerged = c.liq[i] > 0;
          if (submerged !== (def.id === 'seaweed')) break;
          c.fg[i] = p.tile;
          break;
        }
      }
    }
    // Trees (canopies may reach in from neighbouring columns).
    for (let x = x0 - 6; x < x0 + CHUNK + 6; x++) {
      const tr = this.treeAt(x);
      if (!tr) continue;
      this.stampTree(c, x0, y0, x, tr.base, tr.tree, tr.height, hash2(this.seedN, this.wrapX(x), 24));
    }
  }

  private put(c: Chunk, x0: number, y0: number, x: number, y: number, id: number, onlyAir = true): void {
    const lx = x - x0, ly = y - y0;
    if (lx < 0 || ly < 0 || lx >= CHUNK || ly >= CHUNK) return;
    const i = (ly << CHUNK_SHIFT) | lx;
    if (onlyAir && c.fg[i] !== 0 && this.content.reg.kind[c.fg[i]!] !== 6 /* plant */) return;
    c.fg[i] = id;
  }

  stampTree(c: Chunk, x0: number, y0: number, x: number, base: number, tree: TreeDef, height: number, h: number): void {
    const trunk = this.t[tree.trunk]!;
    const leaves = tree.leaves ? this.t[tree.leaves]! : 0;
    const top = base - height + 1;
    if (base - height - 8 > y0 + CHUNK || base < y0 - 1) return;
    switch (tree.shape) {
      case 'cactus': {
        for (let y = top; y <= base; y++) this.put(c, x0, y0, x, y, trunk, false);
        const armY = base - Math.max(1, Math.floor(height / 2));
        if (height > 3) {
          this.put(c, x0, y0, x - 1, armY, trunk); this.put(c, x0, y0, x - 1, armY - 1, trunk);
          if (h > 0.5) { this.put(c, x0, y0, x + 1, armY + 1, trunk); this.put(c, x0, y0, x + 1, armY, trunk); }
        }
        return;
      }
      case 'dead': {
        for (let y = top; y <= base; y++) this.put(c, x0, y0, x, y, trunk, false);
        this.put(c, x0, y0, x - 1, top + 2, trunk);
        this.put(c, x0, y0, x + 1, top + 1 + Math.floor(h * 3), trunk);
        return;
      }
      default:
        break;
    }
    for (let y = top; y <= base; y++) this.put(c, x0, y0, x, y, trunk, false);
    if (!leaves) return;
    if (tree.shape === 'pine') {
      for (let i = 0; i < height - 2; i++) {
        const y = top + i - 1;
        const r = Math.min(3, Math.floor(i / 2.4) + (i % 3 === 0 ? 0 : 1));
        for (let dx = -r; dx <= r; dx++) if (dx !== 0 || i < 1) this.put(c, x0, y0, x + dx, y, leaves);
      }
      this.put(c, x0, y0, x, top - 2, leaves);
    } else if (tree.shape === 'palm') {
      const y = top;
      for (let dx = -4; dx <= 4; dx++) this.put(c, x0, y0, x + dx, y + (Math.abs(dx) >= 3 ? 1 : 0), leaves);
      this.put(c, x0, y0, x, y - 1, leaves);
      this.put(c, x0, y0, x - 1, y - 1, leaves); this.put(c, x0, y0, x + 1, y - 1, leaves);
      this.put(c, x0, y0, x - 5, y + 2, leaves); this.put(c, x0, y0, x + 5, y + 2, leaves);
    } else {
      const r = tree.shape === 'tall' ? (height > 16 ? 4 : 2.6) : 3;
      const cy = top - (tree.shape === 'tall' ? 0 : 1);
      const ry = tree.shape === 'tall' ? r * 0.9 : r * 0.8;
      for (let dy = -Math.ceil(ry) - 1; dy <= Math.ceil(ry); dy++)
        for (let dx = -Math.ceil(r) - 1; dx <= Math.ceil(r) + 1; dx++) {
          const d = (dx * dx) / (r * r) + (dy * dy) / (ry * ry);
          const jitter = hash3(this.seedN, this.wrapX(x + dx), cy + dy, 25) * 0.35;
          if (d <= 1 + jitter - 0.15) this.put(c, x0, y0, x + dx, cy + dy, leaves);
        }
      if (tree.shape === 'tall' && height > 12) {
        // Side branches with leaf puffs.
        const by = top + Math.floor(height * 0.45);
        for (const s of [-1, 1]) {
          this.put(c, x0, y0, x + s, by, leaves);
          this.put(c, x0, y0, x + 2 * s, by, leaves);
          this.put(c, x0, y0, x + 2 * s, by - 1, leaves);
        }
      }
    }
  }

  layout(p: StructurePlacement): StructureLayout {
    let l = this.layouts.get(p.id);
    if (!l) {
      l = buildStructure(p, this.geo, this.content.reg);
      this.layouts.set(p.id, l);
    }
    return l;
  }

  private stampStructures(c: Chunk, x0: number, y0: number, objects: WorldgenObject[]): void {
    const W = this.geo.width;
    for (const p of this.structures) {
      if (p.y > y0 + CHUNK || p.y + p.h < y0) continue;
      // Horizontal overlap with wrap.
      let dx = ((x0 - p.x) % W + W) % W; // chunk left relative to structure left
      if (dx > W / 2) dx -= W;
      if (dx >= p.w || dx + CHUNK <= 0) continue;
      const l = this.layout(p);
      for (let ly = 0; ly < CHUNK; ly++) {
        const sy = y0 + ly - p.y;
        if (sy < 0 || sy >= l.h) continue;
        for (let lx = 0; lx < CHUNK; lx++) {
          const sx = dx + lx;
          if (sx < 0 || sx >= l.w) continue;
          const si = sy * l.w + sx;
          const i = (ly << CHUNK_SHIFT) | lx;
          const f = l.fg[si]!;
          if (f >= 0) {
            c.fg[i] = f;
            if (this.content.reg.liquidOk[f] === 0 || f === 0) {
              c.liq[i] = 0;
              c.liqType[i] = 0;
            }
          }
          const b = l.bg[si]!;
          if (b >= 0) c.bg[i] = b;
        }
      }
      for (const o of l.objects) {
        const ox = p.x + o.x, oy = p.y + o.y;
        const lxw = (((ox - x0) % W) + W) % W;
        if (lxw >= CHUNK || oy < y0 || oy >= y0 + CHUNK) continue;
        objects.push({ def: o.def, x: this.wrapX(ox), y: oy, ...(o.loot ? { loot: o.loot } : {}) });
      }
    }
  }
}
