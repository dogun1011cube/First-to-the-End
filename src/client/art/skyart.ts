/**
 * Backdrop art for the bright storybook sky: a big pixel sun with rays, a cute moon, puffy outlined
 * clouds, far mountains with snow caps, rolling hills dotted with round trees, and floating islands
 * with waterfalls and a small castle. Mountain and hill layers are painted in grey levels and
 * tinted at runtime by the local biome and daylight; the floating islands are painted in color.
 * Every layer tiles horizontally without a seam. Pure PixelBuf code: runs and tests in Node.
 */
import { PixelBuf, hex, mix, type RGBA } from './pixel';
import type { Rng } from '../../core/rng';
import { clamp } from '../../core/math';

export const SKY_LAYER_W = 640;
export const SKY_LAYER_H = 200;

const grey = (l: number, a = 255): RGBA => [l, l, l, a];

/** Signed horizontal distance from px to x on a ring of width w. */
function ringDx(x: number, px: number, w: number): number {
  let d = x - px;
  if (d > w / 2) d -= w;
  if (d < -w / 2) d += w;
  return d;
}

const wrapX = (x: number, w: number) => ((Math.round(x) % w) + w) % w;

/** Disc that wraps around the buffer's left/right edges. */
function ringDisc(b: PixelBuf, cx: number, cy: number, r: number, c: RGBA): void {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r * r) b.set(wrapX(x, b.w), y, c);
    }
  }
}

/** Big pixel sun: glow, layered disc and eight rays (long and short in turn). */
export function paintSun(): PixelBuf {
  const b = new PixelBuf(40, 40);
  const c = 20;
  b.disc(c, c, 13.5, hex('#fff6c0', 70));
  for (let k = 0; k < 12; k++) {
    const a = (k * Math.PI) / 6, long = k % 2 === 0;
    const d0 = 13.5, d1 = long ? 19 : 16.5;
    for (let d = d0; d <= d1; d += 0.5) {
      const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d;
      b.disc(x, y, d < d0 + 2 ? 1.3 : 1, d < d0 + 1.5 ? hex('#ffe890') : hex('#ffd447'));
    }
  }
  b.disc(c, c, 11, hex('#f5b52c'));
  b.disc(c, c, 10, hex('#ffd23c'));
  b.disc(c - 0.6, c - 0.6, 8.6, hex('#ffe45c'));
  b.disc(c - 2, c - 2, 5.5, hex('#fff1a0'));
  b.disc(c - 4, c - 4, 2, hex('#fffbe4'));
  return b;
}

/** Round moon with soft craters and a pale rim. */
export function paintMoon(): PixelBuf {
  const b = new PixelBuf(22, 22);
  b.disc(11, 11, 10.5, hex('#fff8d8', 60));
  b.disc(11, 11, 9, hex('#c8c4b4'));
  b.disc(10.6, 10.6, 8.2, hex('#f4f0dc'));
  b.disc(9, 9, 4.5, hex('#fffdf0'));
  for (const [x, y, r] of [[13, 8, 1.8], [8, 13, 1.4], [14, 14, 1.2], [7, 7, 0.9]] as const) b.disc(x, y, r, hex('#d8d2bc'));
  return b;
}

/** Puffy cumulus cloud: round puffs on a flat base, blue-grey underside and a soft outline. */
export function paintCloud(rng: Rng, w = 76, h = 32): PixelBuf {
  const b = new PixelBuf(w, h);
  const base = h - 7;
  const n = rng.int(4, 6);
  const white = hex('#ffffff');
  for (let i = 0; i < n; i++) {
    const edge = i === 0 || i === n - 1;
    const r = edge ? rng.range(5, 7.5) : rng.range(8, 12.5);
    const cx = 11 + (i * (w - 22)) / (n - 1) + rng.range(-2, 2);
    b.disc(cx, base - r * 0.55, r, white);
  }
  b.rect(10, base - 6, w - 20, 7, white);
  const under = hex('#d8e8fa'), deep = hex('#bcd4f2');
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!b.alpha(x, y)) continue;
      if (y >= base - 1) b.set(x, y, deep);
      else if (y >= base - 4 || !b.alpha(x + 2, y + 2)) b.set(x, y, under);
    }
  }
  b.outline(hex('#9ebce4'));
  return b;
}

/** Star field (tiles). */
export function paintStars(rng: Rng): PixelBuf {
  const b = new PixelBuf(256, 256);
  for (let i = 0; i < 140; i++) { const c = rng.chance(0.15) ? hex('#ffe8c0') : rng.chance(0.2) ? hex('#c0d8ff') : hex('#ffffff'); b.set(rng.int(0, 255), rng.int(0, 255), c); }
  for (let i = 0; i < 10; i++) {
    const x = rng.int(2, 253), y = rng.int(2, 253);
    b.set(x, y, hex('#ffffff'));
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) b.set(x + dx, y + dy, hex('#a8b8e0'));
  }
  return b;
}

/** Warm dark cave backdrop (tiles). */
export function paintCave(rng: Rng): PixelBuf {
  const b = new PixelBuf(128, 128);
  b.rect(0, 0, 128, 128, hex('#1c1618'));
  for (let i = 0; i < 70; i++) b.ellipse(rng.range(0, 128), rng.range(0, 128), rng.range(3, 12), rng.range(2, 8), rng.chance(0.5) ? hex('#241c1e') : hex('#151012'));
  for (let i = 0; i < 40; i++) b.set(rng.int(0, 127), rng.int(0, 127), hex('#30262a'));
  return b;
}

/**
 * Far mountain range in grey levels: sharp peaks with a lit left face and a shaded right face,
 * snow caps on the tall ones and haze toward the foot. The bottom row is the layer's foot color.
 */
export function paintPeaks(rng: Rng, w = SKY_LAYER_W, h = SKY_LAYER_H): PixelBuf {
  const b = new PixelBuf(w, h);
  interface Peak { x: number; top: number; sl: number; sr: number; snow: number }
  const peaks: Peak[] = [];
  const n = 6;
  for (let i = 0; i < n; i++) peaks.push({ x: ((i + rng.range(0.15, 0.85)) * w) / n, top: rng.range(16, 62), sl: rng.range(0.75, 1.15), sr: rng.range(0.6, 0.95), snow: rng.range(9, 16) });
  for (let i = 0; i < 6; i++) peaks.push({ x: rng.range(0, w), top: rng.range(66, 100), sl: rng.range(0.8, 1.2), sr: rng.range(0.7, 1.1), snow: 0 });
  for (let x = 0; x < w; x++) {
    let best = Infinity, who = peaks[0]!;
    for (const p of peaks) {
      const d = ringDx(x, p.x, w);
      const y = p.top + (d < 0 ? -d * p.sl : d * p.sr);
      if (y < best) { best = y; who = p; }
    }
    const top = Math.max(0, Math.round(best));
    for (let y = top; y < h; y++) {
      const fromPeak = y - who.top;
      const crease = who.x + Math.sin(fromPeak * 0.22 + who.x) * 2.2 + fromPeak * 0.1;
      const lit = ringDx(x, crease, w) < 0;
      let l = lit ? 236 : 196;
      if (who.snow && fromPeak < who.snow + Math.sin(x * 1.3) * 2.2 + (x % 3)) l = lit ? 255 : 226;
      if (y === top) l = Math.min(255, l + 14);
      const mist = clamp((y - (h - 80)) / 80, 0, 1);
      l += (244 - l) * mist;
      b.set(x, y, grey(Math.round(l)));
    }
  }
  return b;
}

export interface HillOpts {
  /** Rows from the bottom to the lowest ridge point, and ridge height range. */
  base: number;
  amp: number;
  /** Number of round tree clumps. */
  trees: number;
  /** Rounded bumps on the ridge. */
  bumps: number;
  /** Draw a ledge line below the crest. */
  ledge: boolean;
}

export const HILL_BODY = 214;

/**
 * Rolling hills in grey levels with a bright rim, an optional ledge and clumps of round,
 * outlined trees with a highlight on their upper left. The body below the crest is HILL_BODY.
 */
export function paintHills(rng: Rng, o: HillOpts, w = SKY_LAYER_W, h = SKY_LAYER_H): PixelBuf {
  const b = new PixelBuf(w, h);
  const ph = [rng.range(0, 6.28), rng.range(0, 6.28), rng.range(0, 6.28)];
  const bumps = Array.from({ length: o.bumps }, () => ({ x: rng.range(0, w), r: rng.range(18, 52), up: rng.range(5, 18) }));
  const top: number[] = [];
  for (let x = 0; x < w; x++) {
    const t = (x / w) * Math.PI * 2;
    const v = Math.sin(t * 2 + ph[0]!) * 0.5 + Math.sin(t * 3 + ph[1]!) * 0.3 + Math.sin(t * 7 + ph[2]!) * 0.2;
    let y = h - o.base - o.amp * (v * 0.5 + 0.5);
    for (const bp of bumps) {
      const d = ringDx(x, bp.x, w);
      if (Math.abs(d) < bp.r) y -= bp.up * Math.sqrt(1 - (d / bp.r) ** 2);
    }
    top.push(Math.max(2, Math.round(y)));
  }
  for (let x = 0; x < w; x++) {
    const t0 = top[x]!;
    const ledge = t0 + 12 + Math.round(Math.sin(x * 0.045 + ph[1]!) * 3);
    for (let y = t0; y < h; y++) {
      let l = HILL_BODY;
      if (y === t0) l = 246;
      else if (y === t0 + 1) l = 232;
      else if (o.ledge && y === ledge) l = 192;
      else if (o.ledge && y === ledge + 1) l = 228;
      b.set(x, y, grey(l));
    }
  }
  // Round tree clumps sitting on the crest.
  for (let i = 0; i < o.trees; i++) {
    const x0 = rng.range(0, w);
    const k = rng.int(1, 4);
    const discs: Array<[number, number, number]> = [];
    let x = x0;
    for (let j = 0; j < k; j++) {
      const r = rng.range(3.2, 6.8);
      const cy = top[wrapX(x, w)]! - r * rng.range(0.25, 0.7);
      discs.push([x, cy, r]);
      x += r * rng.range(0.9, 1.4);
    }
    for (const [cx, cy, r] of discs) ringDisc(b, cx, cy, r + 1, grey(146));
    for (const [cx, cy, r] of discs) ringDisc(b, cx, cy, r, grey(176));
    for (const [cx, cy, r] of discs) {
      ringDisc(b, cx - r * 0.28, cy - r * 0.32, r * 0.55, grey(204));
      ringDisc(b, cx - r * 0.42, cy - r * 0.48, Math.max(0.8, r * 0.2), grey(228));
    }
  }
  return b;
}

/**
 * Floating islands in color, already hazed toward the sky: grassy caps, rocky undersides that
 * taper to a point, round trees, a waterfall pouring off one and a tiny castle on another.
 */
export function paintIslands(rng: Rng, w = SKY_LAYER_W, h = 150): PixelBuf {
  const b = new PixelBuf(w, h);
  const haze = hex('#c6def8');
  const H = (c: string, k = 0.3): RGBA => mix(hex(c), haze, k);
  const grass = H('#78c858'), grassHi = H('#b4e66e'), grassDk = H('#4a9640');
  const rock = H('#b88058'), rockLt = H('#d8a676'), rockDk = H('#8a5a3c'), line = H('#5c3a28', 0.22);
  const islands = [
    { x: w * 0.16, y: 40, r: 30, castle: false, fall: true },
    { x: w * 0.47, y: 92, r: 13, castle: false, fall: false },
    { x: w * 0.8, y: 30, r: 24, castle: true, fall: true },
  ];
  const falls: Array<{ cx: number; cy: number; r: number; depth: number }> = [];
  for (const isl of islands) {
    const cx = isl.x + rng.range(-10, 10), cy = isl.y, r = isl.r;
    const depth = Math.round(r * 1.25);
    // Rocky underside: an uneven cone.
    for (let dy = 0; dy <= depth; dy++) {
      const f = dy / depth;
      const half = Math.max(0.5, r * Math.pow(1 - f, 0.85) + Math.sin(dy * 0.9 + cx) * 1.2);
      for (let x = Math.round(cx - half); x <= Math.round(cx + half); x++) {
        const u = (x - (cx - half)) / (2 * half);
        b.set(x, cy + dy, u < 0.3 ? rockLt : u > 0.72 ? rockDk : rock);
      }
      if (dy % 5 === 2) b.hline(Math.round(cx - half * 0.6), Math.round(cx - half * 0.2), cy + dy, rockDk);
    }
    // Grass cap with a highlighted top and drips over the rock.
    b.ellipse(cx, cy, r + 2, 5, grass);
    b.ellipse(cx - 2, cy - 2, r - 2, 2.4, grassHi);
    for (let x = Math.round(cx - r); x <= Math.round(cx + r); x++) if (rng.chance(0.4)) b.vline(x, cy + 3, cy + 3 + rng.int(1, 3), grassDk);
    b.outline(line);
    if (isl.fall) falls.push({ cx, cy, r, depth });
    // Round trees on the cap.
    const trees = isl.castle ? 1 : rng.int(1, 3);
    for (let i = 0; i < trees; i++) {
      const tx = cx + rng.range(-r * 0.7, r * 0.1), tr = rng.range(3.5, 5.5);
      b.vline(Math.round(tx), cy - 5, cy - 1, H('#7a5232'));
      b.disc(tx, cy - 5 - tr * 0.6, tr + 1, H('#3e7a36', 0.25));
      b.disc(tx, cy - 5 - tr * 0.6, tr, H('#5aaa48'));
      b.disc(tx - tr * 0.3, cy - 5 - tr * 0.9, tr * 0.5, H('#8ed060'));
    }
    if (isl.castle) {
      const wall = H('#eef0f6', 0.2), wallDk = H('#c4c8d8', 0.2), roof = H('#4c72d4', 0.25), roofLt = H('#7a9cf0', 0.25);
      const bx = Math.round(cx - 6), by = cy - 2;
      b.rect(bx, by - 10, 16, 10, wall);
      for (let x = bx; x < bx + 16; x += 2) b.set(x, by - 11, wall);
      b.rect(bx + 6, by - 5, 3, 5, H('#6a4a3a', 0.2));
      for (const [tx, th] of [[bx - 2, 16], [bx + 6, 22], [bx + 15, 14]] as const) {
        b.rect(tx, by - th, 4, th, wall);
        b.vline(tx + 3, by - th, by - 1, wallDk);
        // Cone roof, widening by a pixel every two rows.
        for (let k = 0; k < 6; k++) { const half = Math.floor(k / 2); b.hline(tx + 1 - half, tx + 2 + half, by - th - 6 + k, k < 2 ? roofLt : roof); }
        b.set(tx + 2, by - th - 7, H('#e85a4a', 0.2));
        b.set(tx + 1, by - th + 4, H('#3a4a7a', 0.2));
      }
    }
  }
  // Waterfalls last, so no island outline runs along the water.
  for (const { cx, cy, r, depth } of falls) {
    // Falls off the cap's right lip, beside the tapering rock, and fades into spray.
    const fx = Math.round(cx + r * 0.78);
    const len = depth + 30;
    const cols = ['#d4eafc', '#ffffff', '#eef8ff', '#c4e2f8'];
    for (let dy = 0; dy < len; dy++) {
      const a = Math.round(235 * clamp(1.35 - (1.35 * dy) / len, 0, 1));
      cols.forEach((c, k) => b.set(fx + k, cy + 1 + dy, hex((dy + k * 3) % 7 < 2 ? '#ffffff' : c, a)));
      if (dy > len * 0.55 && (dy + fx) % 3 === 0) { b.set(fx - 1, cy + 1 + dy, hex('#ffffff', a >> 1)); b.set(fx + 4, cy + 1 + dy, hex('#ffffff', a >> 1)); }
    }
  }
  return b;
}
