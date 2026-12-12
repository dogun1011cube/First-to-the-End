/**
 * Chunk rasterizer: each visible 32×32 chunk is drawn into its own 256×256 canvas texture
 * (walls, terrain with exposure-masked edge cells, liquids) by copying 32-bit pixels from the
 * procedural atlases. Chunks redraw only when their revision (or a neighbour's) changes, nearest
 * first, under a per-frame time budget. Views are keyed by unwrapped chunk x so the horizontally
 * wrapping world renders seamlessly across the seam.
 */
import Phaser from 'phaser';
import type { WorldRuntime } from '../../sim/world/runtime';
import type { Chunk } from '../../sim/world/chunks';
import { CHUNK, CHUNK_ROWS, CHUNK_SHIFT, LIQ_LAVA, LIQ_OIL, META_VAR_MASK } from '../../sim/world/constants';
import { K_SOLID, K_PLATFORM, K_TRUNK, K_LEAVES, K_CROP, K_SAPLING, K_CLIMB } from '../../sim/content/tiles';
import { TS, MASKS, VARIANTS, M_TOP, M_RIGHT, M_BOTTOM, M_LEFT } from '../art/tileart';
import type { ArtLibrary, RawAtlas } from './art';

const CPX = CHUNK * TS; // chunk size in pixels

interface View {
  key: string;
  vcx: number;
  cy: number;
  tex: Phaser.Textures.CanvasTexture;
  img: Phaser.GameObjects.Image;
  chunk: Chunk | null;
  rev: number;
  dirty: boolean;
  img32: ImageData;
  px: Uint32Array;
  lastSeen: number;
}

const hashXY = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return (h ^ (h >>> 16)) >>> 0;
};

export class ChunkRenderer {
  private views = new Map<string, View>();
  private pool: View[] = [];
  private frame = 0;
  private texSeq = 0;
  /** Diagnostics. */
  redrawsLastFrame = 0;
  msLastFrame = 0;
  private glass: number;

  constructor(private readonly scene: Phaser.Scene, private readonly layer: Phaser.GameObjects.Layer, private readonly world: WorldRuntime, private readonly art: ArtLibrary) {
    this.glass = world.reg.tileIndex.get('glass_block') ?? -1;
  }

  get count(): number {
    return this.views.size;
  }

  /** Ensure views for the visible tile rect (unwrapped x) and redraw changed chunks. */
  update(x0: number, y0: number, x1: number, y1: number, budgetMs = 5): void {
    this.frame++;
    const t0 = performance.now();
    const cx0 = Math.floor(x0 / CHUNK) - 1, cx1 = Math.floor(x1 / CHUNK) + 1;
    const cy0 = Math.max(0, Math.floor(y0 / CHUNK) - 1), cy1 = Math.min(CHUNK_ROWS - 1, Math.floor(y1 / CHUNK) + 1);
    const want: View[] = [];
    const tiles = this.world.tiles;
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let vcx = cx0; vcx <= cx1; vcx++) {
        const key = `${vcx},${cy}`;
        let v = this.views.get(key);
        if (!v) {
          v = this.acquire(vcx, cy);
          this.views.set(key, v);
        }
        v.lastSeen = this.frame;
        const chunk = tiles.chunk(vcx, cy);
        if (chunk !== v.chunk || chunk.rev !== v.rev) {
          if (v.chunk && chunk === v.chunk) this.markNeighbours(vcx, cy);
          v.dirty = true;
        }
        if (v.dirty) want.push(v);
      }
    }
    // Nearest dirty chunks first.
    const mx = (x0 + x1) / 2 / CHUNK, my = (y0 + y1) / 2 / CHUNK;
    want.sort((a, b) => (a.vcx + 0.5 - mx) ** 2 + (a.cy + 0.5 - my) ** 2 - ((b.vcx + 0.5 - mx) ** 2 + (b.cy + 0.5 - my) ** 2));
    let n = 0;
    for (const v of want) {
      if (n > 0 && performance.now() - t0 > budgetMs) break;
      this.draw(v);
      n++;
    }
    // Release views far outside the screen.
    for (const [k, v] of this.views) {
      if (this.frame - v.lastSeen > 30) {
        this.views.delete(k);
        v.img.setVisible(false);
        v.chunk = null;
        this.pool.push(v);
      }
    }
    this.redrawsLastFrame = n;
    this.msLastFrame = performance.now() - t0;
  }

  destroy(): void {
    for (const v of [...this.views.values(), ...this.pool]) {
      v.img.destroy();
      if (this.scene.textures.exists(v.tex.key)) this.scene.textures.remove(v.tex.key);
    }
    this.views.clear();
    this.pool = [];
  }

  /** Force a redraw of everything (e.g. after loading). */
  invalidateAll(): void {
    for (const v of this.views.values()) v.dirty = true;
  }

  private markNeighbours(vcx: number, cy: number): void {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const n = this.views.get(`${vcx + dx},${cy + dy}`);
      if (n) n.dirty = true;
    }
  }

  private acquire(vcx: number, cy: number): View {
    let v = this.pool.pop();
    if (!v) {
      const key = `chunk${this.texSeq++}`;
      const tex = this.scene.textures.createCanvas(key, CPX, CPX)!;
      const img = this.scene.add.image(0, 0, key).setOrigin(0, 0);
      this.layer.add(img);
      const img32 = tex.context.createImageData(CPX, CPX);
      v = { key, vcx, cy, tex, img, chunk: null, rev: -1, dirty: true, img32, px: new Uint32Array(img32.data.buffer), lastSeen: 0 };
    }
    v.vcx = vcx;
    v.cy = cy;
    v.key = `${vcx},${cy}`;
    v.dirty = true;
    v.rev = -1;
    v.chunk = null;
    v.img.setPosition(vcx * CPX, cy * CPX).setVisible(false);
    return v;
  }

  private draw(v: View): void {
    const tiles = this.world.tiles;
    const reg = this.world.reg;
    const chunk = tiles.chunk(v.vcx, v.cy);
    const px = v.px;
    px.fill(0);
    const ox = (((v.vcx % tiles.chunksX) + tiles.chunksX) % tiles.chunksX) << CHUNK_SHIFT;
    const oy = v.cy << CHUNK_SHIFT;
    const kind = reg.kind, solid = reg.solid;
    const fgAt = (x: number, y: number) => tiles.fg(x, y);
    const bgAt = (x: number, y: number) => tiles.bg(x, y);
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const i = (ly << CHUNK_SHIFT) | lx;
        const x = ox + lx, y = oy + ly;
        const t = chunk.fg[i]!, w = chunk.bg[i]!;
        const tk = kind[t]!;
        const opaque = tk === K_SOLID && t !== this.glass;
        const h = hashXY(x, y);
        // Back wall.
        if (w && !opaque) {
          let m = 0;
          if (!bgAt(x, y - 1) && !solid[fgAt(x, y - 1)]) m |= M_TOP;
          if (!bgAt(x + 1, y) && !solid[fgAt(x + 1, y)]) m |= M_RIGHT;
          if (!bgAt(x, y + 1) && !solid[fgAt(x, y + 1)]) m |= M_BOTTOM;
          if (!bgAt(x - 1, y) && !solid[fgAt(x - 1, y)]) m |= M_LEFT;
          blitCell(px, this.art.walls, w, (h & 3) * MASKS + m, lx * TS, ly * TS);
        }
        // Foreground tile.
        if (t) {
          let m = 0;
          let variant = h & 3;
          if (tk === K_SOLID) {
            if (!solid[fgAt(x, y - 1)]) m |= M_TOP;
            if (!solid[fgAt(x + 1, y)]) m |= M_RIGHT;
            if (!solid[fgAt(x, y + 1)]) m |= M_BOTTOM;
            if (!solid[fgAt(x - 1, y)]) m |= M_LEFT;
          } else if (tk === K_TRUNK || tk === K_LEAVES || tk === K_PLATFORM || tk === K_CLIMB) {
            const same = (n: number) => kind[n] === tk || (tk === K_LEAVES && kind[n] === K_TRUNK) || (tk === K_TRUNK && kind[n] === K_LEAVES && false);
            if (!same(fgAt(x, y - 1))) m |= M_TOP;
            if (!same(fgAt(x + 1, y))) m |= M_RIGHT;
            if (!same(fgAt(x, y + 1))) m |= M_BOTTOM;
            if (!same(fgAt(x - 1, y))) m |= M_LEFT;
          } else if (tk === K_CROP || tk === K_SAPLING) {
            const stages = reg.tiles[t]!.grow?.stages ?? 4;
            const st = chunk.meta[i]! & META_VAR_MASK;
            variant = Math.min(VARIANTS - 1, Math.floor((st / Math.max(1, stages - 1)) * (VARIANTS - 1) + 0.001));
          }
          blitCell(px, this.art.tiles, t, variant * MASKS + m, lx * TS, ly * TS);
        }
        // Liquid.
        const a = chunk.liq[i]!;
        if (a) {
          const type = chunk.liqType[i]!;
          const aboveSame = tiles.liq(x, y - 1) > 0 && tiles.liqType(x, y - 1) === type;
          const hgt = aboveSame ? TS : Math.max(1, Math.round((a / 255) * TS));
          drawLiquid(px, lx * TS, ly * TS, hgt, type, !aboveSame, h);
        }
      }
    }
    v.tex.context.putImageData(v.img32, 0, 0);
    v.tex.refresh();
    v.img.setVisible(true);
    v.chunk = chunk;
    v.rev = chunk.rev;
    v.dirty = false;
  }
}

/** Copy one atlas cell (row = registry index, col = cell) into the chunk buffer with alpha. */
function blitCell(dst: Uint32Array, atlas: RawAtlas, row: number, cell: number, dx: number, dy: number): void {
  const src = atlas.px;
  const sw = atlas.w;
  const sx = cell * TS, sy = row * TS;
  for (let y = 0; y < TS; y++) {
    let si = (sy + y) * sw + sx;
    let di = (dy + y) * CPX + dx;
    for (let x = 0; x < TS; x++, si++, di++) {
      const c = src[si]!;
      const a = c >>> 24;
      if (a === 0) continue;
      if (a === 255 || dst[di] === 0) { dst[di] = c; continue; }
      dst[di] = blend(dst[di]!, c, a);
    }
  }
}

function blend(d: number, s: number, a: number): number {
  const ia = 255 - a;
  const r = (((s & 255) * a + (d & 255) * ia) / 255) | 0;
  const g = ((((s >>> 8) & 255) * a + ((d >>> 8) & 255) * ia) / 255) | 0;
  const b = ((((s >>> 16) & 255) * a + ((d >>> 16) & 255) * ia) / 255) | 0;
  const da = d >>> 24;
  const oa = Math.max(da, a);
  return ((oa << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

// Little-endian ABGR packed colors.
const pack = (r: number, g: number, b: number, a: number) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
const WATER = pack(58, 150, 236, 150), WATER_TOP = pack(225, 245, 255, 235), WATER_DEEP = pack(40, 118, 214, 165), WATER_LIT = pack(150, 214, 255, 175);
const LAVA = pack(236, 92, 18, 245), LAVA_TOP = pack(255, 210, 90, 255), LAVA_HOT = pack(255, 150, 40, 250);
const OIL = pack(30, 24, 20, 235), OIL_TOP = pack(120, 96, 70, 245), OIL_SHEEN = pack(70, 58, 84, 235);

function drawLiquid(dst: Uint32Array, dx: number, dy: number, h: number, type: number, surface: boolean, hash: number): void {
  const lava = type === LIQ_LAVA, oil = type === LIQ_OIL;
  for (let y = TS - h; y < TS; y++) {
    for (let x = 0; x < TS; x++) {
      let c: number;
      if (surface && y === TS - h) c = lava ? LAVA_TOP : oil ? OIL_TOP : WATER_TOP;
      else if (surface && y === TS - h + 1 && !lava && !oil) c = ((x + hash) & 3) === 0 ? WATER_TOP : WATER_LIT;
      else if (lava) c = ((x + y + hash) & 7) === 0 ? LAVA_HOT : LAVA;
      else if (oil) c = ((x * 5 + y * 3 + hash) & 15) === 0 ? OIL_SHEEN : OIL;
      else c = ((x * 3 + y * 5 + hash) & 15) === 0 ? WATER_DEEP : WATER;
      const di = (dy + y) * CPX + dx + x;
      const a = c >>> 24;
      dst[di] = dst[di] === 0 ? c : blend(dst[di]!, c, a);
    }
  }
}
