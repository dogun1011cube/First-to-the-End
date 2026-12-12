/**
 * Tile lighting: colored light per tile around the camera from sunlight (column scan from the
 * sky, attenuated by tile/wall transparency and water), emissive tiles (lava, glowing plants,
 * crystals, ores), light-emitting objects and the player's held light, spread with directional
 * sweep passes (fast flood approximation). The result is written into a small texture drawn over
 * the world with MULTIPLY blending and linear filtering, giving smooth Terraria-like light.
 * Open-sky tiles stay unshaded so the sky backdrop keeps its own day/night colors; entities sample
 * the light map for their tint.
 */
import Phaser from 'phaser';
import type { WorldRuntime } from '../../sim/world/runtime';
import { CHUNK, CHUNK_MASK, CHUNK_SHIFT, LIQ_LAVA, WORLD_HEIGHT } from '../../sim/world/constants';
import { TS } from '../art/tileart';

export interface LightSource {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
}

export class LightMap {
  x0 = 0;
  y0 = 0;
  w = 0;
  h = 0;
  private R = new Float32Array(0);
  private G = new Float32Array(0);
  private B = new Float32Array(0);
  private decay = new Float32Array(0);
  private sky = new Uint8Array(0);
  private canvas: Phaser.Textures.CanvasTexture | null = null;
  private image: Phaser.GameObjects.Image | null = null;
  private imgData: ImageData | null = null;
  lastMs = 0;
  /** Sunlight color/intensity at the surface (0..1 per channel). */
  sun: [number, number, number] = [1, 1, 1];
  /** Disable to render fully lit (debug / creative "fullbright"). */
  enabled = true;

  constructor(private readonly scene: Phaser.Scene, private readonly layer: Phaser.GameObjects.Layer, private readonly world: WorldRuntime) {}

  private ensure(w: number, h: number): void {
    if (w === this.w && h === this.h && this.canvas) return;
    this.w = w;
    this.h = h;
    const n = w * h;
    this.R = new Float32Array(n);
    this.G = new Float32Array(n);
    this.B = new Float32Array(n);
    this.decay = new Float32Array(n);
    this.sky = new Uint8Array(n);
    if (this.canvas) {
      this.image?.destroy();
      this.scene.textures.remove(this.canvas.key);
    }
    const key = `lightmap${Math.random().toString(36).slice(2, 7)}`;
    this.canvas = this.scene.textures.createCanvas(key, w, h)!;
    this.canvas.setFilter(Phaser.Textures.FilterMode.LINEAR);
    this.imgData = this.canvas.context.createImageData(w, h);
    this.image = this.scene.add.image(0, 0, key).setOrigin(0, 0).setScale(TS).setBlendMode(Phaser.BlendModes.MULTIPLY);
    this.layer.add(this.image);
  }

  /** Recompute for the tile rect starting at (x0,y0) (unwrapped x), size w×h. */
  compute(x0: number, y0: number, w: number, h: number, sources: LightSource[]): void {
    const t0 = performance.now();
    this.ensure(w, h);
    this.x0 = x0;
    this.y0 = y0;
    const W = this.world, T = W.tiles, reg = W.reg;
    const R = this.R, G = this.G, B = this.B, D = this.decay, S = this.sky;
    const [sr, sg, sb] = this.enabled ? this.sun : [1, 1, 1];
    R.fill(0); G.fill(0); B.fill(0); S.fill(0);
    const light = reg.light, trans = reg.trans, wallTrans = reg.wallTrans;
    for (let i = 0; i < w; i++) {
      const x = T.wrap(x0 + i);
      const cx = x >> CHUNK_SHIFT, lx = x & CHUNK_MASK;
      let s = 1;
      let open = true; // no wall, no tile seen yet from the sky down
      // Air without a back wall at or above the surface line shows the sky backdrop: keep it unshaded.
      const skyLine = W.surfaceY(x) + 1;
      const yEnd = Math.min(WORLD_HEIGHT - 1, y0 + h - 1);
      for (let cy = 0; cy <= yEnd >> CHUNK_SHIFT; cy++) {
        const c = T.chunk(cx, cy);
        const yStart = cy << CHUNK_SHIFT;
        for (let ly = 0; ly < CHUNK; ly++) {
          const y = yStart + ly;
          if (y > yEnd) break;
          const k = (ly << CHUNK_SHIFT) | lx;
          const t = c.fg[k]!, wl = c.bg[k]!, lq = c.liq[k]!;
          if (y >= y0) {
            const j = (y - y0) * w + i;
            let r = s * sr, g = s * sg, b = s * sb;
            const li = t * 3;
            if (light[li]! + light[li + 1]! + light[li + 2]! > 0) { r += light[li]!; g += light[li + 1]!; b += light[li + 2]!; }
            if (lq && c.liqType[k] === LIQ_LAVA) { const f = 0.35 + 0.65 * (lq / 255); r += 1.0 * f; g += 0.5 * f; b += 0.16 * f; }
            R[j] = r; G[j] = g; B[j] = b;
            // Light soaks a few tiles into solid ground, so cliff faces and shallow dirt read warm and bright.
            D[j] = (0.7 + 0.18 * trans[t]!) * (lq ? 1 - 0.1 * (lq / 255) : 1);
            if (t === 0 && wl === 0 && lq === 0 && ((open && s > 0.9) || y <= skyLine)) S[j] = 1;
          }
          if (t !== 0 || wl !== 0 || lq !== 0) open = false;
          if (s > 0.004) {
            s *= trans[t]! * wallTrans[wl]!;
            if (lq) s *= 1 - 0.3 * (lq / 255);
          } else if (y >= y0) s = 0;
          else if (s === 0 && y < y0) { /* keep scanning for the region rows */ }
        }
      }
    }
    // Point sources.
    for (const src of sources) {
      const i = Math.floor(src.x) - x0, j = Math.floor(src.y) - y0;
      if (i < 0 || j < 0 || i >= w || j >= h) continue;
      const k = j * w + i;
      R[k] = Math.max(R[k]!, src.r); G[k] = Math.max(G[k]!, src.g); B[k] = Math.max(B[k]!, src.b);
    }
    // Sweeps: 2 rounds of right, left, down, up.
    for (let round = 0; round < 2; round++) {
      for (let y = 0; y < h; y++) {
        let row = y * w;
        for (let x = 1; x < w; x++) spread(R, G, B, D, row + x - 1, row + x);
        row = y * w;
        for (let x = w - 2; x >= 0; x--) spread(R, G, B, D, row + x + 1, row + x);
      }
      for (let x = 0; x < w; x++) {
        for (let y = 1; y < h; y++) spread(R, G, B, D, (y - 1) * w + x, y * w + x);
        for (let y = h - 2; y >= 0; y--) spread(R, G, B, D, (y + 1) * w + x, y * w + x);
      }
    }
    // Write the overlay.
    const data = this.imgData!.data;
    for (let k = 0, p = 0; k < w * h; k++, p += 4) {
      if (S[k] || !this.enabled) { data[p] = 255; data[p + 1] = 255; data[p + 2] = 255; data[p + 3] = 255; continue; }
      data[p] = toByte(R[k]!); data[p + 1] = toByte(G[k]!); data[p + 2] = toByte(B[k]!); data[p + 3] = 255;
    }
    this.canvas!.context.putImageData(this.imgData!, 0, 0);
    this.canvas!.refresh();
    // refresh() re-uploads with the game's default (nearest) filter; light must stay smooth.
    this.canvas!.setFilter(Phaser.Textures.FilterMode.LINEAR);
    this.image!.setPosition(x0 * TS, y0 * TS);
    this.lastMs = performance.now() - t0;
  }

  /** Light at a tile (unwrapped x); returns [r,g,b] 0..1, or full light outside the map. */
  sample(x: number, y: number): [number, number, number] {
    if (!this.enabled) return [1, 1, 1];
    const i = Math.floor(x) - this.x0, j = Math.floor(y) - this.y0;
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) return [1, 1, 1];
    const k = j * this.w + i;
    return [Math.min(1, this.R[k]!), Math.min(1, this.G[k]!), Math.min(1, this.B[k]!)];
  }

  destroy(): void {
    this.image?.destroy();
    if (this.canvas && this.scene.textures.exists(this.canvas.key)) this.scene.textures.remove(this.canvas.key);
    this.image = null;
    this.canvas = null;
  }

  setVisible(v: boolean): void {
    this.image?.setVisible(v);
  }
}

function spread(R: Float32Array, G: Float32Array, B: Float32Array, D: Float32Array, from: number, to: number): void {
  const d = D[to]!;
  const r = R[from]! * d, g = G[from]! * d, b = B[from]! * d;
  if (r > R[to]!) R[to] = r;
  if (g > G[to]!) G[to] = g;
  if (b > B[to]!) B[to] = b;
}

function toByte(v: number): number {
  // Mild gamma lift so dim light is still readable.
  const c = v >= 1 ? 1 : v <= 0 ? 0 : Math.pow(v, 0.72);
  return Math.round(c * 255);
}
