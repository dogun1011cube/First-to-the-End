/**
 * Procedural tile and wall textures. Every tile gets VARIANTS × 16 cells of TS×TS pixels: four
 * visual variants (or growth stages for crops) and one cell per exposure mask (bit 1 = top open,
 * 2 = right, 4 = bottom, 8 = left), so terrain edges get outlines, highlights, rounded corners and
 * grass/snow fringes without any hand-drawn assets. Painters are driven by content `art.style`
 * and `art.colors`, so new tiles from mods get textures automatically.
 */
import type { TileDef, WallDef, ArtDef } from '../../sim/content/types';
import { PixelBuf, palette, hex, mix, shade, withAlpha, rngFor, type RGBA } from './pixel';
import type { Rng } from '../../core/rng';

export const TS = 8;
export const VARIANTS = 4;
export const MASKS = 16;
export const CELLS_PER_TILE = VARIANTS * MASKS;
export const M_TOP = 1, M_RIGHT = 2, M_BOTTOM = 4, M_LEFT = 8;

type Painter = (b: PixelBuf, p: RGBA[], acc: RGBA[], r: Rng, v: number) => void;

const fill = (b: PixelBuf, c: RGBA) => b.rect(0, 0, b.w, b.h, c);
const specks = (b: PixelBuf, r: Rng, c: RGBA, n: number) => { for (let i = 0; i < n; i++) b.set(r.int(0, b.w - 1), r.int(0, b.h - 1), c); };

/** Small grey stone with a highlight, set into soil. */
function pebble(b: PixelBuf, x: number, y: number): void {
  b.rect(x, y, 2, 2, hex('#8c909c'));
  b.set(x, y, hex('#c0c4ce'));
  b.set(x + 1, y + 1, hex('#5e5a5c'));
  b.hline(x, x + 1, y + 2, hex('#4a3026', 160));
}

const PAINTERS: Record<string, Painter> = {
  soil(b, p, _a, r) {
    fill(b, p[1]!);
    // Warm clumps, dark specks, a short vertical streak (cliff grain) and now and then a pebble.
    for (let i = 0; i < 2; i++) b.ellipse(r.int(0, 7), r.int(0, 7), r.range(1.3, 2.4), r.range(0.9, 1.5), p[2]!);
    specks(b, r, p[0]!, 3); specks(b, r, p[3]!, 1);
    if (r.chance(0.35)) { const x = r.int(0, 7), y = r.int(0, 4); b.vline(x, y, y + r.int(1, 2), p[0]!); }
    if (r.chance(0.18)) pebble(b, r.int(0, 5), r.int(1, 5));
  },
  grass(b, p, a, r, v) {
    PAINTERS.soil!(b, p, a, r, v);
  },
  mud(b, p, _a, r) {
    fill(b, p[1]!);
    for (let i = 0; i < 2; i++) b.ellipse(r.int(0, 7), r.int(0, 7), r.range(1.2, 2.4), r.range(0.8, 1.6), p[0]!);
    specks(b, r, p[2]!, 5); specks(b, r, p[3]!, 1);
  },
  farmland(b, p, _a, r) {
    for (let y = 0; y < TS; y++) b.hline(0, TS - 1, y, y % 3 === 0 ? p[0]! : y % 3 === 1 ? p[2]! : p[1]!);
    specks(b, r, p[3]!, 3);
  },
  sand(b, p, _a, r) {
    fill(b, p[2]!);
    specks(b, r, p[1]!, 8); specks(b, r, p[3]!, 6);
    const y = r.int(1, 6); b.hline(r.int(0, 3), r.int(4, 7), y, p[1]!);
  },
  gravel(b, p, _a, r) {
    fill(b, p[0]!);
    for (let i = 0; i < 6; i++) {
      const x = r.int(0, 7), y = r.int(0, 7), c = p[r.int(1, 3)]!;
      b.rect(x, y, 2, 2, c); b.set(x, y, mix(c, p[3]!, 0.5)); b.set(x + 1, y + 1, shade(c, 0.75));
    }
  },
  snow(b, p, _a, r) {
    fill(b, p[2]!);
    specks(b, r, p[3]!, 8); specks(b, r, p[1]!, 3);
  },
  ice(b, p, _a, r) {
    fill(b, p[1]!);
    for (let i = 0; i < 2; i++) { const x = r.int(-2, 6); b.line(x, 7, x + 4, 3, p[3]!); b.line(x + 1, 7, x + 5, 3, p[2]!); }
    specks(b, r, p[2]!, 4); specks(b, r, p[0]!, 2);
  },
  stone(b, p, _a, r) {
    fill(b, p[1]!);
    for (let i = 0; i < 2; i++) b.ellipse(r.int(0, 7), r.int(0, 7), r.range(1, 2.2), r.range(0.8, 1.6), p[2]!);
    const x = r.int(0, 5), y = r.int(1, 6);
    b.line(x, y, x + r.int(1, 3), y + r.int(-1, 1), p[0]!);
    specks(b, r, p[0]!, 3); specks(b, r, p[3]!, 2);
  },
  speckle(b, p, _a, r) {
    fill(b, p[1]!);
    specks(b, r, p[0]!, 8); specks(b, r, p[2]!, 8); specks(b, r, p[3]!, 4);
  },
  strata(b, p, _a, r, v) {
    const off = v * 2;
    for (let y = 0; y < TS; y++) {
      const band = Math.floor((y + off) / 2) % 3;
      b.hline(0, TS - 1, y, p[band === 0 ? 1 : band === 1 ? 2 : 1]!);
    }
    for (let i = 0; i < 4; i++) { const y = r.int(0, 7); b.hline(r.int(0, 5), r.int(3, 7), y, p[r.chance(0.5) ? 0 : 3]!); }
  },
  crystal(b, p, _a, r) {
    fill(b, p[0]!);
    const pts = [[r.int(0, 3), 7], [r.int(4, 7), 7], [r.int(2, 5), r.int(0, 3)]];
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) if ((x + y + r.int(0, 1)) % 4 === 0) b.set(x, y, p[1]!);
    b.line(pts[0]![0]!, pts[0]![1]!, pts[2]![0]!, pts[2]![1]!, p[2]!);
    b.line(pts[1]![0]!, pts[1]![1]!, pts[2]![0]!, pts[2]![1]!, p[2]!);
    b.set(pts[2]![0]!, pts[2]![1]!, p[3]!);
    specks(b, r, p[3]!, 2);
  },
  ore(b, p, a, r) {
    PAINTERS.stone!(b, p, a, r, 0);
    const acc = a.length ? a : [p[3]!];
    const n = r.int(2, 3);
    for (let i = 0; i < n; i++) {
      const x = r.int(0, 6), y = r.int(0, 6);
      b.set(x, y, acc[0]!); b.set(x + 1, y, acc[Math.min(1, acc.length - 1)]!); b.set(x, y + 1, acc[Math.min(1, acc.length - 1)]!);
      if (r.chance(0.6)) b.set(x + 1, y + 1, acc[0]!);
      b.set(x + (r.chance(0.5) ? 1 : 0), y, acc[acc.length - 1]!);
    }
  },
  brick(b, p, _a, r, v) {
    fill(b, p[0]!);
    const rows = [[0, 3], [4, 7]] as const;
    rows.forEach(([y0, y1], ri) => {
      const split = (ri + v) % 2 === 0 ? -1 : 3;
      const segs = split < 0 ? [[0, 6]] : [[0, split - 1], [split + 1, 7]];
      for (const [x0, x1] of segs) {
        const c = p[r.int(1, 3) === 3 && r.chance(0.3) ? 3 : r.chance(0.5) ? 2 : 1]!;
        b.rect(x0!, y0, x1! - x0! + 1, y1 - y0, c);
        b.hline(x0!, x1!, y0, mix(c, p[3]!, 0.35));
      }
    });
  },
  plank(b, p, _a, r) {
    for (let y = 0; y < TS; y++) b.hline(0, TS - 1, y, y === 3 || y === 7 ? p[0]! : y === 0 || y === 4 ? p[3]! : p[2]!);
    for (let i = 0; i < 3; i++) { const y = [1, 2, 5, 6][r.int(0, 3)]!; b.hline(r.int(0, 4), r.int(3, 7), y, p[1]!); }
    b.set(r.int(0, 1), 1, p[0]!); b.set(r.int(6, 7), 5, p[0]!);
  },
  metal(b, p) {
    fill(b, p[2]!);
    b.hline(0, 7, 0, p[3]!); b.vline(0, 0, 7, p[3]!);
    b.hline(0, 7, 7, p[1]!); b.vline(7, 0, 7, p[1]!);
    b.set(1, 1, p[0]!); b.set(6, 1, p[0]!); b.set(1, 6, p[0]!); b.set(6, 6, p[0]!);
    b.hline(2, 5, 3, mix(p[2]!, p[3]!, 0.4));
  },
  glass(b, p) {
    fill(b, withAlpha(p[1]!, 70));
    b.line(1, 5, 4, 2, withAlpha(p[2]!, 170)); b.line(3, 6, 6, 3, withAlpha(p[2]!, 110));
  },
  window(b, p) {
    fill(b, withAlpha(p[1]!, 120));
    b.hline(0, 7, 0, p[0]!); b.hline(0, 7, 7, p[0]!); b.vline(0, 0, 7, p[0]!); b.vline(7, 0, 7, p[0]!);
    b.hline(1, 6, 3, shade(p[0]!, 1.2)); b.vline(3, 1, 6, shade(p[0]!, 1.2));
    b.set(1, 1, withAlpha(p[2]!, 200)); b.set(2, 1, withAlpha(p[2]!, 140)); b.set(1, 2, withAlpha(p[2]!, 140));
  },
  concrete(b, p, _a, r) {
    fill(b, p[2]!);
    specks(b, r, p[1]!, 5); specks(b, r, p[3]!, 3);
  },
  platform(b, p) {
    b.hline(0, 7, 0, p[3]!); b.hline(0, 7, 1, p[2]!); b.hline(0, 7, 2, p[1]!);
    b.set(1, 3, p[0]!); b.set(6, 3, p[0]!); b.set(1, 4, p[0]!); b.set(6, 4, p[0]!);
    b.set(3, 1, p[1]!);
  },
  ladder(b, p) {
    b.vline(1, 0, 7, p[1]!); b.vline(6, 0, 7, p[1]!);
    b.vline(0, 0, 7, withAlpha(p[0]!, 160)); b.vline(7, 0, 7, withAlpha(p[0]!, 160));
    for (const y of [1, 5]) { b.hline(2, 5, y, p[2]!); b.hline(2, 5, y + 1, p[0]!); }
  },
  rope(b, p) {
    for (let y = 0; y < TS; y++) { b.set(3, y, p[(y % 2) + 1]!); b.set(4, y, p[((y + 1) % 2) + 1]!); }
    b.vline(5, 0, 7, withAlpha(p[0]!, 140));
  },
  bark(b, p, _a, r) {
    for (let x = 0; x < TS; x++) b.vline(x, 0, 7, p[x % 3 === 0 ? 1 : 2]!);
    for (let i = 0; i < 3; i++) { const x = r.int(1, 6); b.vline(x, r.int(0, 3), r.int(4, 7), p[0]!); }
    specks(b, r, p[3]!, 2);
  },
  birch(b, p, _a, r) {
    for (let x = 0; x < TS; x++) b.vline(x, 0, 7, p[x === 0 || x === 7 ? 1 : x < 3 ? 3 : 2]!);
    for (let i = 0; i < 2; i++) { const y = r.int(0, 7), x = r.int(0, 4); b.hline(x, x + r.int(1, 3), y, p[0]!); }
  },
  palm(b, p, _a, _r, v) {
    for (let x = 0; x < TS; x++) b.vline(x, 0, 7, p[x < 2 ? 1 : x > 5 ? 1 : 2]!);
    for (let y = v % 3; y < TS; y += 3) b.hline(0, 7, y, p[0]!);
    b.vline(3, 0, 7, p[3]!);
  },
  cactus(b, p, _a, r) {
    for (let x = 0; x < TS; x++) b.vline(x, 0, 7, p[x === 0 || x === 7 ? 0 : x === 2 || x === 5 ? 1 : x === 3 ? 3 : 2]!);
    for (let i = 0; i < 3; i++) b.set(r.int(0, 7), r.int(0, 7), hex('#f0f0c0'));
  },
  stem(b, p, _a, r) {
    for (let x = 0; x < TS; x++) b.vline(x, 0, 7, p[x === 0 || x === 7 ? 0 : x === 3 ? 3 : 2]!);
    for (let i = 0; i < 2; i++) b.vline(r.int(1, 6), r.int(0, 3), r.int(4, 7), p[1]!);
  },
  leaves(b, p, _a, r) {
    // Dense foliage: round leaf clusters lit from the upper left, no holes.
    fill(b, p[1]!);
    for (let i = 0; i < 3; i++) {
      const x = r.int(0, 6), y = r.int(0, 6);
      b.disc(x + 1, y + 1, 1.6, p[2]!);
      b.set(x, y, p[3]!);
      b.set(x + 2, y + 2, p[0]!);
    }
    specks(b, r, p[0]!, 3);
  },
  needles(b, p, _a, r, v) {
    // Layered boughs: a lit band on top of each tier, a shaded band underneath.
    fill(b, p[1]!);
    for (let y = 0; y < TS; y++) {
      const tier = (y + v) % 4;
      if (tier === 0) for (let x = 0; x < TS; x++) b.set(x, y, (x + y) % 3 === 0 ? p[3]! : p[2]!);
      else if (tier === 3) for (let x = 0; x < TS; x++) if ((x + v) % 3 !== 1) b.set(x, y, p[0]!);
    }
    specks(b, r, p[2]!, 2);
  },
  fronds(b, p, _a, r) {
    for (let i = 0; i < 4; i++) {
      const x0 = r.int(0, 7);
      for (let x = 0; x < 6; x++) b.set(x0 + x - 3, Math.round(1 + (x * x) / 6 + i), p[1 + ((x + i) % 3)]!);
    }
  },
  cap(b, p, _a, r) {
    fill(b, p[2]!);
    specks(b, r, p[1]!, 5);
    for (let i = 0; i < 2; i++) { const x = r.int(1, 5), y = r.int(1, 5); b.rect(x, y, 2, 2, p[3]!); }
  },
  tuft(b, p, _a, r) {
    for (let i = 0; i < 5; i++) {
      const x = r.int(0, 7), h = r.int(2, 6), lean = r.chance(0.5) ? 1 : -1;
      for (let j = 0; j < h; j++) b.set(x + (j > h / 2 ? lean : 0), 7 - j, p[j === h - 1 ? 3 : j > h / 2 ? 2 : 1]!);
    }
  },
  flower(b, p, a, r, v) {
    const x = r.int(2, 5), h = r.int(4, 6);
    b.vline(x, 7 - h + 1, 7, p[1]!);
    b.set(x - 1, 6, p[2]!); b.set(x + 1, 5, p[2]!);
    const c = a.length ? a[v % a.length]! : hex('#e84a5a');
    const cy = 7 - h;
    b.set(x, cy - 1, c); b.set(x - 1, cy, c); b.set(x + 1, cy, c); b.set(x, cy + 1, c); b.set(x, cy, hex('#f8e070'));
  },
  herb(b, p, a, r, v) {
    const h = 3 + Math.min(v, 3);
    for (let i = -1; i <= 1; i++) {
      const x = 3 + i * 2 + r.int(0, 1);
      for (let j = 0; j < h - Math.abs(i); j++) b.set(x + (j % 2 ? i : 0), 7 - j, p[Math.min(2, 1 + (j >> 1))]!);
    }
    if (a.length && v >= 2) { b.set(3, 7 - h, a[0]!); b.set(5, 8 - h, a[a.length - 1]!); }
  },
  bush(b, p, a, r) {
    b.ellipse(4, 5, 3.6, 2.8, p[1]!);
    for (let i = 0; i < 5; i++) b.set(r.int(1, 6), r.int(3, 7), p[2]!);
    b.set(r.int(2, 5), 3, p[3]!);
    if (a.length) for (let i = 0; i < 3; i++) b.set(r.int(1, 6), r.int(4, 6), a[r.int(1, a.length - 1)]!);
  },
  rocks(b, p, _a, r) {
    for (let i = 0; i < 3; i++) { const x = r.int(0, 6), w = r.int(1, 2); b.rect(x, 7 - w + 1, w + 1, w, p[r.int(1, 2)]!); b.set(x, 7 - w + 1, p[3]!); }
  },
  deadbush(b, p, _a, r) {
    for (let i = 0; i < 4; i++) b.line(4, 7, r.int(0, 7), r.int(2, 5), p[r.int(0, 2)]!);
  },
  reeds(b, p, a, r) {
    for (let i = 0; i < 3; i++) {
      const x = 1 + i * 3 + r.int(-1, 0), h = r.int(5, 8);
      b.vline(x, 8 - h, 7, p[i % 3]!);
      if (a.length && r.chance(0.7)) { b.set(x, 8 - h, a[0]!); b.set(x, 9 - h, a[a.length - 1]!); }
    }
  },
  seaweed(b, p, _a, r) {
    const ph = r.int(0, 3);
    for (let y = 0; y < TS; y++) b.set(3 + (((y + ph) >> 1) % 2), y, p[1 + (y % 2)]!);
    b.set(2, r.int(1, 6), p[0]!);
  },
  mushroom(b, p, a) {
    b.vline(3, 5, 7, p[1]!); b.vline(4, 5, 7, p[2]!);
    const c = a.length ? a : [p[0]!];
    b.hline(1, 6, 4, c[0]!); b.hline(2, 5, 3, c[c.length - 1]!); b.set(3, 3, hex('#ffffff', 200));
  },
  vine(b, p, _a, r) {
    const x = r.int(2, 5);
    for (let y = 0; y < TS; y++) b.set(x + ((y >> 1) % 2), y, p[1]!);
    for (let i = 0; i < 3; i++) { const y = r.int(0, 7); b.set(x - 1, y, p[2]!); b.set(x + 2, (y + 3) % 8, p[0]!); }
  },
  cobweb(b, p) {
    const c = withAlpha(p[1]!, 150), d = withAlpha(p[0]!, 110);
    b.line(0, 0, 7, 7, c); b.line(7, 0, 0, 7, d); b.hline(0, 7, 3, d); b.vline(3, 0, 7, d);
    b.set(2, 2, c); b.set(5, 2, c); b.set(2, 5, c); b.set(5, 5, c);
  },
  sapling(b, p) {
    b.vline(4, 3, 7, p[0]!);
    b.set(3, 3, p[1]!); b.set(2, 2, p[2]!); b.set(5, 2, p[1]!); b.set(6, 1, p[2]!); b.set(4, 2, p[2]!);
  },
  crop_wheat(b, p, _a, r, v) {
    const h = [2, 4, 6, 7][v]!;
    for (let i = 0; i < 4; i++) {
      const x = 1 + i * 2;
      b.vline(x, 8 - h, 7, p[v >= 3 ? 2 : i % 2]!);
      if (v >= 2) { b.set(x, 8 - h, p[v >= 3 ? 3 : 1]!); b.set(x + (r.chance(0.5) ? 1 : 0), 9 - h, p[v >= 3 ? 3 : 2]!); }
    }
  },
  crop_potato(b, p, _a, _r, v) {
    const s = [1.4, 2.2, 3, 3.4][v]!;
    b.ellipse(4, 7.5 - s / 2, s, s * 0.8, p[1]!);
    b.set(3, Math.round(7 - s), p[2]!); b.set(5, Math.round(7.5 - s), p[2]!);
    if (v >= 2) { b.set(2, 6, hex('#e8e0f0')); b.set(6, 5, hex('#e8e0f0')); }
    if (v >= 3) { b.set(2, 7, p[3]!); b.set(5, 7, p[3]!); }
  },
};

/** Painter for unknown styles: generic noise in the palette. */
const FALLBACK: Painter = (b, p, _a, r) => {
  fill(b, p[1]!);
  specks(b, r, p[0]!, 6); specks(b, r, p[2]!, 6);
};

export function paintBase(art: ArtDef, id: string, variant: number): PixelBuf {
  const b = new PixelBuf(TS, TS);
  const p = palette(art.colors, 4);
  const acc = art.accent ? palette(art.accent, art.accent.length) : [];
  (PAINTERS[art.style] ?? FALLBACK)(b, p, acc, rngFor(id, variant), variant);
  return b;
}

const EDGE_STYLES_SOLID = new Set(['soil', 'mud', 'farmland', 'sand', 'gravel', 'snow', 'ice', 'stone', 'speckle', 'strata', 'crystal', 'ore', 'brick', 'plank', 'metal', 'concrete', 'grass']);

/** Apply exposure mask: outlines, top highlight, rounded corners, grass/snow fringes. */
function applyMask(base: PixelBuf, def: TileDef | WallDef, mask: number, kindCode: number, variant: number, isWall: boolean): PixelBuf {
  const b = base.clone();
  if (mask === 0) return b;
  const art = def.art;
  const p = palette(art.colors, 4);
  const style = art.style;
  const r = rngFor(def.id, 'edge', variant, mask);
  if (isWall) {
    const dark = shade(p[0]!, 0.7);
    if (mask & M_TOP) b.hline(0, 7, 0, dark);
    if (mask & M_BOTTOM) b.hline(0, 7, 7, dark);
    if (mask & M_LEFT) b.vline(0, 0, 7, dark);
    if (mask & M_RIGHT) b.vline(7, 0, 7, dark);
    return b;
  }
  if (style === 'glass') {
    const f = p[0]!;
    if (mask & M_TOP) b.hline(0, 7, 0, f);
    if (mask & M_BOTTOM) b.hline(0, 7, 7, f);
    if (mask & M_LEFT) b.vline(0, 0, 7, f);
    if (mask & M_RIGHT) b.vline(7, 0, 7, f);
    return b;
  }
  if (kindCode === 5 /* leaves */) {
    // Puffy canopy: scalloped edges (two bumps per tile side) with a dark outline, a bright rim
    // on top and a shaded rim underneath.
    const ol = shade(p[0]!, 0.62);
    const bump = (i: number) => [1, 0, 0, 1][(i + variant) % 4]!;
    for (let i = 0; i < TS; i++) {
      const d = bump(i);
      if (mask & M_TOP) { for (let y = 0; y < d; y++) b.clearPx(i, y); b.set(i, d, ol); b.set(i, d + 1, p[3]!); }
      if (mask & M_BOTTOM) { for (let y = 0; y < d; y++) b.clearPx(i, 7 - y); b.set(i, 7 - d, ol); b.set(i, 6 - d, p[0]!); }
      if (mask & M_LEFT) { for (let x = 0; x < d; x++) b.clearPx(x, i); if (b.alpha(d, i)) b.set(d, i, ol); }
      if (mask & M_RIGHT) { for (let x = 0; x < d; x++) b.clearPx(7 - x, i); if (b.alpha(7 - d, i)) { b.set(7 - d, i, ol); if (b.alpha(6 - d, i)) b.set(6 - d, i, mix(b.get(6 - d, i), p[0]!, 0.6)); } }
    }
    // Round off outer corners.
    const corner = (cx: number, cy: number, ix: number, iy: number) => { b.clearPx(cx, cy); b.clearPx(cx + ix, cy); b.clearPx(cx, cy + iy); b.set(cx + ix, cy + iy, ol); };
    if ((mask & (M_TOP | M_LEFT)) === (M_TOP | M_LEFT)) corner(0, 0, 1, 1);
    if ((mask & (M_TOP | M_RIGHT)) === (M_TOP | M_RIGHT)) corner(7, 0, -1, 1);
    if ((mask & (M_BOTTOM | M_LEFT)) === (M_BOTTOM | M_LEFT)) corner(0, 7, 1, -1);
    if ((mask & (M_BOTTOM | M_RIGHT)) === (M_BOTTOM | M_RIGHT)) corner(7, 7, -1, -1);
    if (art.accent && mask & M_TOP) {
      // Snow (or blossom) lying on the canopy.
      const a = palette(art.accent, 2);
      for (let i = 0; i < TS; i++) { const d = bump(i) + 1; if (b.alpha(i, d)) b.set(i, d, a[a.length - 1]!); if (r.chance(0.5) && b.alpha(i, d + 1)) b.set(i, d + 1, a[0]!); }
    }
    return b;
  }
  if (kindCode === 4 /* trunk */) {
    const ol = shade(p[0]!, 0.6);
    if (mask & M_LEFT) { b.vline(0, 0, 7, ol); b.vline(1, 0, 7, mix(b.get(1, 3), p[3]!, 0.45)); }
    if (mask & M_RIGHT) { b.vline(7, 0, 7, ol); b.vline(6, 0, 7, mix(b.get(6, 3), p[0]!, 0.5)); }
    if (mask & M_TOP && style !== 'stem') { b.hline(1, 6, 0, p[3]!); b.hline(2, 5, 1, p[2]!); }
    return b;
  }
  if (kindCode === 2 /* platform */) {
    if (mask & M_LEFT) { b.set(0, 0, p[1]!); b.vline(0, 1, 2, p[0]!); }
    if (mask & M_RIGHT) { b.set(7, 0, p[1]!); b.vline(7, 1, 2, p[0]!); }
    return b;
  }
  if (!EDGE_STYLES_SOLID.has(style) && kindCode !== 1) return b;
  // Cartoon edges: a dark outline on the sides and bottom, a bright lip on top.
  const outline = shade(p[0]!, 0.55);
  const hi = mix(p[2]!, p[3]!, 0.7);
  const grassy = style === 'grass' && !!art.accent;
  if (mask & M_TOP && !grassy) { for (let x = 0; x < TS; x++) { b.set(x, 0, hi); b.set(x, 1, mix(b.get(x, 1), p[3]!, 0.3)); } }
  if (mask & M_BOTTOM) for (let x = 0; x < TS; x++) { b.set(x, 7, outline); b.set(x, 6, mix(b.get(x, 6), outline, 0.35)); }
  if (mask & M_LEFT) for (let y = 0; y < TS; y++) { b.set(0, y, outline); b.set(1, y, mix(b.get(1, y), p[3]!, 0.25)); }
  if (mask & M_RIGHT) for (let y = 0; y < TS; y++) { b.set(7, y, outline); b.set(6, y, mix(b.get(6, y), outline, 0.35)); }
  if (grassy) {
    // Thick grass cap: bright tips, a lit band, a darker underside with drips and a shadow on the soil.
    const a = palette(art.accent, 4);
    if (mask & M_TOP) {
      for (let x = 0; x < TS; x++) {
        const d = 4 + (r.chance(0.35) ? 1 : 0) + (r.chance(0.15) ? 1 : 0);
        for (let y = 0; y < d; y++) b.set(x, y, y === 0 ? (r.chance(0.25) ? a[2]! : a[3]!) : y === 1 ? a[2]! : y === d - 1 ? a[0]! : a[1]!);
        b.set(x, d, mix(b.get(x, d), shade(p[0]!, 0.6), 0.6));
      }
      if (r.chance(0.6)) { const x = r.int(1, 6); b.set(x, 1, mix(a[3]!, hex('#ffffff'), 0.35)); }
    }
    for (const side of [M_LEFT, M_RIGHT] as const) {
      if (!(mask & side)) continue;
      const x = side === M_LEFT ? 0 : 7, xi = side === M_LEFT ? 1 : 6;
      const d = mask & M_TOP ? r.int(4, 6) : r.int(1, 3);
      for (let y = 0; y < d; y++) { b.set(x, y, a[0]!); b.set(xi, y, a[y === 0 ? 3 : y < d - 1 ? 1 : 0]!); }
    }
  }
  if (style === 'snow' && mask & M_TOP) { b.hline(0, 7, 0, hex('#ffffff')); b.hline(0, 7, 1, mix(b.get(3, 1), hex('#ffffff'), 0.6)); }
  // Rounded outer corners.
  if ((mask & (M_TOP | M_LEFT)) === (M_TOP | M_LEFT)) b.clearPx(0, 0);
  if ((mask & (M_TOP | M_RIGHT)) === (M_TOP | M_RIGHT)) b.clearPx(7, 0);
  if ((mask & (M_BOTTOM | M_LEFT)) === (M_BOTTOM | M_LEFT)) { b.clearPx(0, 7); b.set(1, 6, outline); }
  if ((mask & (M_BOTTOM | M_RIGHT)) === (M_BOTTOM | M_RIGHT)) { b.clearPx(7, 7); b.set(6, 6, outline); }
  return b;
}

export interface AtlasData {
  /** Width/height in pixels; rows = registry entries (index 0 = air/none, left empty). */
  w: number;
  h: number;
  buf: PixelBuf;
}

/** Build the tile atlas: row i = tile registry index i, columns = variant * 16 + mask. */
export function buildTileAtlas(tiles: Array<TileDef | null>, kindOf: (i: number) => number): AtlasData {
  const w = CELLS_PER_TILE * TS, h = Math.max(1, tiles.length) * TS;
  const buf = new PixelBuf(w, h);
  tiles.forEach((def, i) => {
    if (!def) return;
    const k = kindOf(i);
    for (let v = 0; v < VARIANTS; v++) {
      const base = paintBase(def.art, def.id, v);
      for (let m = 0; m < MASKS; m++) buf.blit(applyMask(base, def, m, k, v, false), (v * MASKS + m) * TS, i * TS);
    }
  });
  return { w, h, buf };
}

export function buildWallAtlas(walls: Array<WallDef | null>): AtlasData {
  const w = CELLS_PER_TILE * TS, h = Math.max(1, walls.length) * TS;
  const buf = new PixelBuf(w, h);
  walls.forEach((def, i) => {
    if (!def) return;
    for (let v = 0; v < VARIANTS; v++) {
      const base = paintBase(def.art, def.id, v);
      for (let m = 0; m < MASKS; m++) buf.blit(applyMask(base, def, m, 0, v, true), (v * MASKS + m) * TS, i * TS);
    }
  });
  return { w, h, buf };
}

/** Representative color of a tile (minimap, particles). */
export function tileColor(def: TileDef | WallDef): RGBA {
  const p = palette(def.art.colors, 4);
  if (def.art.style === 'grass' && def.art.accent) return palette(def.art.accent, 4)[2]!;
  return p[2]!;
}
