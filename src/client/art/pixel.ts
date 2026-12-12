/**
 * Pixel buffers and color helpers for the procedural art pipeline. Painters write into plain RGBA
 * buffers (no DOM), so generation is deterministic and unit-testable in Node; the browser copies
 * finished buffers into canvases/textures.
 */
import { Rng, hashString } from '../../core/rng';

export type RGBA = [number, number, number, number];

const hexCache = new Map<string, RGBA>();

export function hex(c: string, alpha = 255): RGBA {
  const key = c + alpha;
  let v = hexCache.get(key);
  if (!v) {
    let s = c.replace('#', '');
    if (s.length === 3) s = s.split('').map((ch) => ch + ch).join('');
    const n = parseInt(s.slice(0, 6), 16);
    v = [(n >> 16) & 255, (n >> 8) & 255, n & 255, s.length === 8 ? parseInt(s.slice(6, 8), 16) : alpha];
    hexCache.set(key, v);
  }
  return [v[0], v[1], v[2], v[3]];
}

export function toHex(c: RGBA): string {
  return `#${[c[0], c[1], c[2]].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
}

export function mix(a: RGBA, b: RGBA, t: number): RGBA {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
}

export function shade(c: RGBA, f: number): RGBA {
  return [c[0] * f, c[1] * f, c[2] * f, c[3]];
}

export function withAlpha(c: RGBA, a: number): RGBA {
  return [c[0], c[1], c[2], a];
}

/** RGB (0..255) → HSL (each 0..1). */
export function toHsl(c: RGBA): [number, number, number] {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

/** HSL (each 0..1) → RGBA. */
export function fromHsl(h: number, s: number, l: number, a = 255): RGBA {
  if (s <= 0) return [l * 255, l * 255, l * 255, a];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const hue = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255, a];
}

/**
 * Push a color toward the bright storybook look: scale saturation and lightness in HSL space
 * (values over 1 make it more vivid / lighter). Alpha is kept.
 */
export function vivid(c: RGBA, sat = 1.25, light = 1): RGBA {
  const [h, s, l] = toHsl(c);
  return fromHsl(h, Math.min(1, s * sat), Math.min(1, l * light), c[3]);
}

/**
 * Same hue, with saturation and lightness raised to at least the given floors (greys only get a
 * little color, so snow stays pale).
 */
export function tone(c: RGBA, sMin: number, lMin: number): RGBA {
  const [h, s, l] = toHsl(c);
  const s2 = Math.min(1, Math.max(s * 1.4, s < 0.1 ? s * 3 : sMin));
  return fromHsl(h, s2, Math.max(l, lMin), c[3]);
}

export function luminance(c: RGBA): number {
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
}

/** Palette from content colors (darkest → lightest), padded to `n` entries by interpolation. */
export function palette(colors: string[] | undefined, n = 4, fallback = '#808080'): RGBA[] {
  const src = (colors && colors.length ? colors : [fallback]).map((c) => hex(c));
  if (src.length >= n) return src.slice(0, Math.max(n, src.length));
  if (src.length === 1) return Array.from({ length: n }, (_, i) => shade(src[0]!, 0.55 + (0.6 * i) / Math.max(1, n - 1)));
  const out: RGBA[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * (src.length - 1);
    const j = Math.min(src.length - 2, Math.floor(t));
    out.push(mix(src[j]!, src[j + 1]!, t - j));
  }
  return out;
}

export function rngFor(...parts: Array<string | number>): Rng {
  return new Rng(hashString(parts.join('|')));
}

export class PixelBuf {
  readonly data: Uint8ClampedArray;
  constructor(readonly w: number, readonly h: number) {
    this.data = new Uint8ClampedArray(w * h * 4);
  }

  inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.w && y < this.h;
  }

  set(x: number, y: number, c: RGBA): void {
    x |= 0; y |= 0;
    if (!this.inside(x, y)) return;
    const i = (y * this.w + x) * 4;
    const a = c[3] / 255;
    if (a >= 0.999 || this.data[i + 3] === 0) {
      this.data[i] = c[0]; this.data[i + 1] = c[1]; this.data[i + 2] = c[2]; this.data[i + 3] = c[3];
      return;
    }
    // Alpha-over onto an existing pixel.
    const d = this.data;
    const da = d[i + 3]! / 255;
    const oa = a + da * (1 - a);
    d[i] = (c[0] * a + d[i]! * da * (1 - a)) / oa;
    d[i + 1] = (c[1] * a + d[i + 1]! * da * (1 - a)) / oa;
    d[i + 2] = (c[2] * a + d[i + 2]! * da * (1 - a)) / oa;
    d[i + 3] = oa * 255;
  }

  get(x: number, y: number): RGBA {
    if (!this.inside(x, y)) return [0, 0, 0, 0];
    const i = (y * this.w + x) * 4;
    return [this.data[i]!, this.data[i + 1]!, this.data[i + 2]!, this.data[i + 3]!];
  }

  alpha(x: number, y: number): number {
    if (!this.inside(x, y)) return 0;
    return this.data[(y * this.w + x) * 4 + 3]!;
  }

  clearPx(x: number, y: number): void {
    if (!this.inside(x, y)) return;
    this.data.fill(0, (y * this.w + x) * 4, (y * this.w + x) * 4 + 4);
  }

  rect(x: number, y: number, w: number, h: number, c: RGBA): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }

  hline(x0: number, x1: number, y: number, c: RGBA): void {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) this.set(x, y, c);
  }

  vline(x: number, y0: number, y1: number, c: RGBA): void {
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) this.set(x, y, c);
  }

  line(x0: number, y0: number, x1: number, y1: number, c: RGBA): void {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.set(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  disc(cx: number, cy: number, r: number, c: RGBA): void {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= r * r) this.set(x, y, c);
      }
    }
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, c: RGBA): void {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1) this.set(x, y, c);
      }
    }
  }

  /** 1px outline around opaque pixels (drawn into transparent neighbours). */
  outline(c: RGBA, diagonal = false): void {
    const mark: number[] = [];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        if (this.alpha(x, y) > 0) continue;
        const n = this.alpha(x - 1, y) > 0 || this.alpha(x + 1, y) > 0 || this.alpha(x, y - 1) > 0 || this.alpha(x, y + 1) > 0 ||
          (diagonal && (this.alpha(x - 1, y - 1) > 0 || this.alpha(x + 1, y - 1) > 0 || this.alpha(x - 1, y + 1) > 0 || this.alpha(x + 1, y + 1) > 0));
        if (n) mark.push(x, y);
      }
    }
    for (let i = 0; i < mark.length; i += 2) this.set(mark[i]!, mark[i + 1]!, c);
  }

  /** Copy another buffer in (alpha-over), optionally flipped horizontally. */
  blit(src: PixelBuf, dx: number, dy: number, flip = false, sx = 0, sy = 0, sw = src.w, sh = src.h): void {
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const c = src.get(sx + x, sy + y);
        if (c[3] === 0) continue;
        this.set(dx + (flip ? sw - 1 - x : x), dy + y, c);
      }
    }
  }

  /** Multiply every pixel's color (keeps alpha). */
  tint(f: number | RGBA): void {
    const d = this.data;
    for (let i = 0; i < d.length; i += 4) {
      if (typeof f === 'number') { d[i]! *= f; d[i + 1]! *= f; d[i + 2]! *= f; }
      else { d[i] = (d[i]! * f[0]) / 255; d[i + 1] = (d[i + 1]! * f[1]) / 255; d[i + 2] = (d[i + 2]! * f[2]) / 255; }
    }
  }

  /** Color-grade every pixel toward the bright storybook look (see vivid). */
  grade(sat = 1.18, light = 1.04): this {
    const d = this.data;
    for (let i = 0; i < d.length; i += 4) {
      if (!d[i + 3]) continue;
      const c = vivid([d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!], sat, light);
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2];
    }
    return this;
  }

  clone(): PixelBuf {
    const b = new PixelBuf(this.w, this.h);
    b.data.set(this.data);
    return b;
  }

  opaqueCount(): number {
    let n = 0;
    for (let i = 3; i < this.data.length; i += 4) if (this.data[i]! > 0) n++;
    return n;
  }
}
