/**
 * Procedural sprites: placeable objects (with animation/state frames), the player character
 * (appearance-driven sprite sheet) and creatures (body-shape painters). All output is RGBA pixel
 * buffers; textures are made from them in the renderer.
 */
import type { ObjectDef, SpeciesArchetypeDef } from '../../sim/content/types';
import type { Appearance } from '../../sim/state';
import { PixelBuf, palette, hex, mix, shade, withAlpha, rngFor, vivid, type RGBA } from './pixel';
import { TS } from './tileart';

// ───────────────────────── objects ─────────────────────────

export interface SpriteFrames {
  w: number;
  h: number;
  frames: PixelBuf[];
  /** Seconds per frame for looping animation (0 = state frames, chosen by object state). */
  fps: number;
}

type ObjPainter = (b: PixelBuf, p: RGBA[], f: number, W: number, H: number) => void;

const flame = (b: PixelBuf, cx: number, by: number, h: number, f: number, p: RGBA[]) => {
  const hh = h + [0, 1, -1][f % 3]!;
  for (let y = 0; y < hh; y++) {
    const w = Math.max(0, Math.round((1 - y / hh) * 2.2 + (y % 2 === f % 2 ? 0.4 : 0)));
    const c = y < hh * 0.4 ? p[1]! : y < hh * 0.75 ? p[2]! : p[3]!;
    b.hline(cx - w, cx + w - 1 + (f === 2 ? 1 : 0), by - y, c);
  }
  b.set(cx - 1 + (f % 2), by - hh, withAlpha(p[3]!, 180));
};

const OBJ: Record<string, ObjPainter> = {
  workbench(b, p, _f, W) {
    b.rect(0, 0, W, 2, p[2]!); b.hline(0, W - 1, 0, p[3]!);
    b.rect(1, 2, 2, 6, p[1]!); b.rect(W - 3, 2, 2, 6, p[1]!);
    b.hline(3, W - 4, 5, p[0]!);
    b.vline(1, 2, 7, p[0]!); b.vline(W - 3, 2, 7, p[0]!);
    // tools on the bench
    b.hline(4, 7, -0 + 1, p[0]!); b.set(10, 1, hex('#9aa0a8')); b.set(11, 1, hex('#9aa0a8'));
  },
  campfire(b, p, f, W, H) {
    b.rect(2, H - 2, W - 4, 2, p[1]!);
    for (let x = 2; x < W - 2; x += 3) b.set(x, H - 2, mix(p[1]!, hex('#ffffff'), 0.25));
    b.line(3, H - 3, W - 4, H - 5, p[0]!); b.line(3, H - 5, W - 4, H - 3, shade(p[0]!, 1.3));
    const fp = [p[0]!, p[2]!, p[3]!, hex('#fff6c0')];
    flame(b, W / 2, H - 4, 4, f, fp);
    flame(b, W / 2 - 3, H - 4, 2, f + 1, fp);
    flame(b, W / 2 + 3, H - 4, 2, f + 2, fp);
  },
  furnace(b, p, f, W, H) {
    b.rect(1, 3, W - 2, H - 3, p[1]!);
    b.rect(W - 8, 0, 4, 3, p[1]!); b.hline(W - 8, W - 5, 0, p[2]!);
    for (let y = 5; y < H; y += 3) b.hline(1, W - 2, y, p[0]!);
    for (let y = 3; y < H; y += 3) for (let x = (y % 2 ? 2 : 5); x < W - 2; x += 6) b.vline(x, y, Math.min(H - 1, y + 2), p[0]!);
    b.hline(1, W - 2, 3, p[2]!);
    const gx = Math.floor(W / 2) - 4;
    b.rect(gx, H - 7, 8, 6, p[0]!);
    const glow = f === 0 ? p[3]! : mix(p[3]!, hex('#ffe080'), 0.5);
    b.rect(gx + 1, H - 5, 6, 4, glow); b.hline(gx + 2, gx + 5, H - 6, mix(glow, p[0]!, 0.5));
    b.hline(gx + 1, gx + 6, H - 2, hex('#fff0a0'));
  },
  anvil(b, p, _f, W, H) {
    b.rect(2, 0, W - 4, 3, p[2]!); b.hline(2, W - 3, 0, p[3]!);
    b.rect(0, 1, 3, 1, p[2]!); b.set(0, 1, p[3]!);
    b.rect(5, 3, W - 10, 2, p[1]!);
    b.rect(3, 5, W - 6, H - 5, p[1]!); b.hline(3, W - 4, H - 1, p[0]!);
  },
  loom(b, p, _f, W, H) {
    b.rect(1, 0, 2, H, p[1]!); b.rect(W - 3, 0, 2, H, p[1]!);
    b.hline(1, W - 2, 1, p[0]!); b.hline(1, W - 2, H - 5, p[0]!);
    for (let x = 4; x < W - 4; x += 2) b.vline(x, 2, H - 6, p[2]!);
    b.rect(4, H - 10, W - 8, 4, p[3]!);
    b.rect(2, H - 3, W - 4, 1, p[0]!);
  },
  rack(b, p, _f, W, H) {
    b.rect(1, 0, 2, H, p[1]!); b.rect(W - 3, 0, 2, H, p[1]!);
    b.hline(1, W - 2, 1, p[0]!);
    b.ellipse(W / 2, H / 2, W / 2 - 3, H / 2 - 3, p[3]!);
    b.ellipse(W / 2, H / 2, W / 2 - 5, H / 2 - 5, p[2]!);
  },
  pot(b, p, f, W, H) {
    b.ellipse(W / 2, H - 6, W / 2 - 2, 5, p[1]!);
    b.hline(3, W - 4, H - 10, p[2]!); b.hline(2, W - 3, H - 11, p[2]!);
    b.ellipse(W / 2 - 2, H - 7, 2, 1.5, p[2]!);
    flame(b, W / 2, H - 1, 2, f, [p[0]!, p[3]!, hex('#ffd060'), hex('#fff6c0')]);
    for (let i = 0; i < 3; i++) b.set(W / 2 - 2 + i * 2 + (f % 2), H - 13 - ((i + f) % 3), withAlpha(hex('#e8e8f0'), 150));
  },
  chest(b, p, f, W, H) {
    const open = f === 1;
    b.rect(1, H - 9, W - 2, 9, p[1]!);
    b.hline(1, W - 2, H - 1, p[0]!);
    if (open) {
      b.rect(2, H - 9, W - 4, 3, shade(p[0]!, 0.6));
      b.set(5, H - 8, p[3]!); b.set(9, H - 8, p[3]!); b.set(7, H - 7, hex('#fff2a0'));
      b.rect(1, H - 15, W - 2, 5, p[2]!); b.hline(1, W - 2, H - 15, p[3]!);
    } else {
      b.rect(1, H - 13, W - 2, 5, p[2]!); b.hline(2, W - 3, H - 13, mix(p[2]!, p[3]!, 0.5));
      b.hline(1, W - 2, H - 9, p[0]!);
      b.rect(W / 2 - 1, H - 10, 2, 3, p[3]!);
    }
    b.vline(3, H - 9, H - 2, p[0]!); b.vline(W - 4, H - 9, H - 2, p[0]!);
  },
  storehouse(b, p, f, W, H) {
    // A plank shed under a pitched roof, double doors that stand open while someone looks inside.
    const roof = Math.round(H * 0.3);
    for (let y = 0; y < roof; y++) {
      const half = Math.round(((y + 1) / roof) * (W / 2));
      b.hline(W / 2 - half, W / 2 + half - 1, y, y === roof - 1 ? p[0]! : p[1]!);
      b.set(W / 2 - half, y, p[0]!); b.set(W / 2 + half - 1, y, p[0]!);
    }
    b.rect(1, roof, W - 2, H - roof, p[2]!);
    for (let y = roof + 2; y < H; y += 3) b.hline(1, W - 2, y, mix(p[2]!, p[1]!, 0.5));
    b.vline(1, roof, H - 1, p[0]!); b.vline(W - 2, roof, H - 1, p[0]!); b.hline(1, W - 2, H - 1, p[0]!);
    const dw = Math.round(W * 0.42), dx = Math.round((W - dw) / 2), dy = roof + 4;
    b.hline(dx + 1, dx + dw - 2, roof + 1, p[3]!); // the sign over the door
    if (f === 1) {
      b.rect(dx, dy, dw, H - 1 - dy, shade(p[0]!, 0.6));
      b.rect(dx + 1, H - 5, 4, 4, p[2]!); b.hline(dx + 1, dx + 4, H - 5, p[3]!);
      b.rect(dx + dw - 5, H - 4, 3, 3, p[1]!); b.set(dx + dw - 4, H - 4, p[3]!);
    } else {
      b.rect(dx, dy, dw, H - 1 - dy, p[1]!);
      b.vline(dx + dw / 2, dy, H - 2, p[0]!);
      b.hline(dx, dx + dw - 1, dy, p[0]!);
      b.set(dx + dw / 2 - 2, dy + 4, p[3]!); b.set(dx + dw / 2 + 1, dy + 4, p[3]!);
    }
  },
  door(b, p, f, W, H) {
    if (f === 1) {
      b.rect(0, 0, 3, H, p[2]!); b.vline(0, 0, H - 1, p[0]!); b.vline(2, 0, H - 1, p[1]!);
      b.set(2, H / 2, p[3]!);
      return;
    }
    b.rect(0, 0, W, H, p[2]!);
    b.vline(0, 0, H - 1, p[0]!); b.vline(W - 1, 0, H - 1, p[0]!); b.hline(0, W - 1, 0, p[0]!);
    for (let y = 4; y < H; y += 7) b.hline(1, W - 2, y, p[1]!);
    b.vline(3, 1, H - 2, mix(p[2]!, p[1]!, 0.5));
    b.set(W - 2, H / 2, p[3]!); b.set(W - 2, H / 2 + 1, shade(p[3]!, 0.7));
  },
  palisade(b, p, _f, W, H) {
    // Two sharpened logs lashed together with rope.
    for (const [x0, top] of [[0, 0], [4, 2]] as const) {
      for (let x = 0; x < 4; x++) {
        const tip = top + Math.round(Math.abs(x - 1.5) * 1.4);
        b.vline(x0 + x, tip, H - 1, x === 0 ? p[0]! : x === 3 ? p[1]! : p[2]!);
      }
      b.set(x0 + 1, top + 2, p[3]!); b.set(x0 + 2, top + 1, p[3]!);
      for (let y = top + 6; y < H - 2; y += 7) b.set(x0 + 1 + (y % 2), y, mix(p[1]!, p[0]!, 0.5));
    }
    for (const y of [11, 23]) { b.hline(0, W - 1, y, p[0]!); b.hline(0, W - 1, y + 1, p[3]!); }
  },
  gate(b, p, f, W, H) {
    // An iron-banded door: open, only its edge shows (like a door's).
    if (f === 1) {
      b.rect(0, 0, 3, H, p[2]!); b.vline(0, 0, H - 1, p[0]!); b.vline(2, 0, H - 1, p[1]!);
      for (const y of [4, 15, 26]) b.hline(0, 2, y, p[3]!);
      return;
    }
    b.rect(0, 0, W, H, p[2]!);
    b.vline(0, 0, H - 1, p[0]!); b.vline(W - 1, 0, H - 1, p[0]!); b.hline(0, W - 1, 0, p[0]!);
    b.vline(3, 1, H - 2, p[1]!); b.vline(5, 1, H - 2, mix(p[2]!, p[1]!, 0.5));
    // A barred spy-hole near the top, where guards strike through.
    b.rect(2, 7, 4, 4, p[0]!); b.vline(3, 7, 10, p[3]!); b.vline(5, 7, 10, p[3]!);
    for (const y of [4, 15, 26]) {
      b.hline(0, W - 1, y, p[3]!); b.hline(0, W - 1, y + 1, shade(p[3]!, 0.6));
      b.set(1, y, mix(p[3]!, hex('#ffffff'), 0.4)); b.set(W - 2, y, mix(p[3]!, hex('#ffffff'), 0.4));
    }
  },
  guardpost(b, p, f, W, H) {
    // A banner pole beside a lookout step with a ladder; the banner flaps.
    b.rect(3, 1, 2, H - 1, p[1]!); b.vline(3, 1, H - 1, p[0]!);
    b.set(3, 0, p[3]!); b.set(4, 0, p[3]!);
    for (let y = 2; y < 12; y++) {
      const len = y < 9 ? 7 : 7 - (y - 8) * 2;
      const wave = (y + f) % 4 < 2 ? 0 : 1;
      b.hline(5, 5 + len + wave, y, y === 2 ? mix(p[2]!, hex('#ffffff'), 0.25) : p[2]!);
    }
    b.rect(8, 5, 2, 3, p[3]!);
    const deck = H - 12;
    b.rect(6, deck, W - 6, 2, mix(p[1]!, p[3]!, 0.25)); b.hline(6, W - 1, deck + 2, p[0]!);
    b.vline(7, deck + 2, H - 1, p[0]!); b.vline(W - 2, deck + 2, H - 1, p[0]!);
    for (let y = deck + 4; y < H - 1; y += 3) b.hline(8, W - 3, y, p[1]!);
  },
  watchtower(b, p, _f, W, H) {
    // A timber lookout: a ladder up the left column, two legs with cross braces, and a plank
    // platform on top behind a railing (the platform is the top tile row, where archers stand).
    const deck = 7; // the platform's top surface sits on the row below the rail
    // Railing over the platform.
    b.hline(0, W - 1, 2, p[2]!); b.hline(0, W - 1, 3, p[0]!);
    for (const x of [0, 8, 15, W - 1]) b.vline(x, 2, deck, p[1]!);
    // Platform planks.
    b.rect(0, deck, W, 2, p[2]!); b.hline(0, W - 1, deck, p[3]!); b.hline(0, W - 1, deck + 2, p[0]!);
    for (let x = 3; x < W; x += 5) b.set(x, deck + 1, shade(p[2]!, 0.7));
    // Legs and braces.
    b.rect(9, deck + 3, 2, H - deck - 3, p[1]!); b.vline(9, deck + 3, H - 1, p[0]!);
    b.rect(W - 3, deck + 3, 2, H - deck - 3, p[1]!); b.vline(W - 1, deck + 3, H - 1, p[0]!);
    for (let y = deck + 6; y + 10 < H; y += 12) {
      for (let i = 0; i <= 10; i++) {
        const xa = 10 + Math.round((i * (W - 13)) / 10);
        b.set(xa, y + i, p[1]!); b.set(W - 2 - (xa - 10), y + i, shade(p[1]!, 0.8));
      }
    }
    // The ladder: two rails and rungs every three pixels.
    b.vline(1, deck + 3, H - 1, p[1]!); b.vline(6, deck + 3, H - 1, p[1]!);
    for (let y = deck + 4; y < H; y += 3) b.hline(2, 5, y, p[3]!);
  },
  fusebox(b, p, f, W, H) {
    // A grey cabinet on a short post: a glass window over the fuse and a lamp (green: intact and
    // powered; red: blown or dead). Frame 0 shows the fuse burnt through.
    const top = 1, bot = H - 5;
    b.rect(0, top, W, bot - top, p[1]!);
    b.hline(0, W - 1, top, mix(p[1]!, hex('#ffffff'), 0.25)); b.hline(0, W - 1, bot - 1, p[0]!);
    b.vline(0, top, bot - 1, p[0]!); b.vline(W - 1, top, bot - 1, p[0]!);
    b.rect(2, top + 2, W - 4, 5, shade(p[1]!, 0.45));
    if (f === 1) b.hline(2, W - 3, top + 4, hex('#d8c070'));
    else { b.set(2, top + 4, hex('#d8c070')); b.set(W - 3, top + 4, hex('#d8c070')); b.set(3, top + 3, hex('#2a2a2a')); }
    b.rect(3, top + 8, 2, 2, f === 1 ? p[3]! : p[2]!);
    b.rect(3, bot, 2, H - bot, p[0]!);
  },
  bed(b, p, _f, W, H) {
    b.rect(0, H - 9, 3, 9, p[1]!); b.hline(0, 2, H - 9, p[2]!);
    b.rect(W - 2, H - 6, 2, 6, p[1]!);
    b.rect(2, H - 6, W - 3, 3, p[3]!);
    b.rect(3, H - 8, 5, 2, hex('#f8f4ec'));
    b.rect(8, H - 7, W - 10, 4, p[2]!); b.hline(8, W - 3, H - 7, mix(p[2]!, hex('#ffffff'), 0.3));
    b.rect(2, H - 3, W - 3, 2, p[0]!);
    b.vline(1, H - 2, H - 1, p[0]!); b.vline(W - 2, H - 2, H - 1, p[0]!);
  },
  torch(b, p, f, W, H) {
    b.rect(3, H - 5, 2, 5, p[0]!);
    b.set(3, H - 5, mix(p[0]!, p[1]!, 0.5));
    flame(b, 4, H - 5, 3, f, [p[0]!, p[1]!, p[2]!, p[3]!]);
    void W;
  },
  lamp(b, p, f, W, H) {
    b.vline(3, 5, H - 2, p[1]!); b.vline(4, 5, H - 2, p[0]!);
    b.rect(1, H - 2, 6, 2, p[0]!);
    b.rect(1, 1, 6, 5, p[1]!);
    b.rect(2, 2, 4, 3, f ? p[3]! : p[2]!); b.set(2, 2, hex('#ffffff'));
    b.hline(2, 5, 0, p[0]!);
    void W;
  },
  table(b, p, _f, W, H) {
    b.rect(0, H - 9, W, 2, p[2]!); b.hline(0, W - 1, H - 9, p[3]!);
    b.rect(2, H - 7, 2, 7, p[1]!); b.rect(W - 4, H - 7, 2, 7, p[1]!);
    b.hline(4, W - 5, H - 5, p[0]!);
  },
  chair(b, p, _f, _W, H) {
    b.rect(1, H - 14, 2, 14, p[1]!); b.hline(1, 2, H - 14, p[3]!);
    b.rect(1, H - 7, 6, 2, p[2]!);
    b.rect(5, H - 5, 2, 5, p[1]!);
    b.hline(1, 2, H - 10, p[0]!);
  },
  desk(b, p, f, W, H) {
    OBJ.table!(b, p, f, W, H);
    b.rect(3, H - 11, 6, 2, p[2]!); b.hline(3, 8, H - 11, hex('#ffffff'));
    b.rect(12, H - 13, 2, 4, p[1]!); b.rect(14, H - 12, 2, 3, hex('#5a3a8a')); b.rect(16, H - 13, 2, 4, hex('#3a6a5a'));
    b.vline(W - 4, H - 15, H - 10, p[0]!); b.rect(W - 6, H - 16, 4, 2, p[3]!);
  },
  bench_tech(b, p, f, W, H) {
    b.rect(0, H - 9, W, 2, p[2]!); b.hline(0, W - 1, H - 9, mix(p[2]!, hex('#ffffff'), 0.3));
    b.rect(1, H - 7, W - 2, 7, p[1]!);
    for (let x = 3; x < W - 3; x += 4) b.rect(x, H - 5, 2, 3, p[0]!);
    b.rect(4, H - 13, 10, 4, hex('#1e5a3a')); b.hline(5, 12, H - 11, p[3]!);
    b.set(6 + (f % 2) * 4, H - 12, hex('#ffe060'));
    b.rect(W - 7, H - 14, 5, 5, p[0]!); b.rect(W - 6, H - 13, 3, 3, f ? p[3]! : shade(p[3]!, 0.5));
  },
  lab(b, p, f, W, H) {
    b.rect(0, H - 9, W, 2, p[1]!); b.rect(1, H - 7, W - 2, 7, p[0]!);
    const flask = (x: number, h: number, c: RGBA) => {
      b.rect(x, H - 9 - h, 3, h, withAlpha(p[2]!, 160)); b.rect(x, H - 9 - Math.ceil(h / 2), 3, Math.ceil(h / 2), c);
      b.rect(x + 1, H - 11 - h, 1, 2, withAlpha(p[2]!, 200));
    };
    flask(3, 5, p[3]!); flask(9, 4, hex('#e05ad0')); flask(15, 6, hex('#5ac0f0'));
    b.set(4, H - 15 - (f % 2), withAlpha(hex('#ffffff'), 160));
  },
  machine(b, p, f, W, H) {
    b.rect(0, 2, W, H - 2, p[1]!);
    b.hline(0, W - 1, 2, p[2]!); b.vline(0, 2, H - 1, p[2]!);
    b.hline(0, W - 1, H - 1, p[0]!); b.vline(W - 1, 2, H - 1, p[0]!);
    b.rect(3, 5, W - 6, 7, p[0]!);
    for (let x = 4; x < W - 4; x += 3) b.vline(x, 6, 10, shade(p[2]!, 0.8));
    b.rect(3, 14, 6, 6, p[2]!); b.rect(4, 15, 4, 4, p[0]!);
    for (let i = 0; i < 3; i++) b.rect(W - 9 + i * 2, 15, 1, 1, (f + i) % 3 === 0 ? p[3]! : shade(p[3]!, 0.4));
    b.rect(W - 9, 18, 6, 2, shade(p[3]!, f ? 1 : 0.6));
    b.rect(4, 0, 3, 2, p[1]!); b.rect(W - 7, 0, 3, 2, p[1]!);
  },
  stall(b, p, _f, W, H) {
    // Striped awning on two posts over a goods counter.
    const wood = p[1]!, dark = p[0]!, cloth = p[2]!, cream = p[3]!;
    b.rect(1, 3, 2, H - 3, wood); b.vline(1, 3, H - 1, dark);
    b.rect(W - 3, 3, 2, H - 3, wood); b.vline(W - 2, 3, H - 1, dark);
    for (let x = 0; x < W; x++) {
      const c = Math.floor(x / 3) % 2 === 0 ? cloth : cream;
      b.vline(x, 0, 4, c);
      if (x % 3 !== 1) b.set(x, 5, c); // scalloped edge
    }
    b.hline(0, W - 1, 0, shade(cloth, 0.7));
    // Wares hanging under the awning: a rope coil, a lantern, a pot.
    b.rect(5, 7, 3, 3, hex('#c8a866')); b.set(6, 8, hex('#8a6a3a'));
    b.vline(W / 2, 6, 7, dark); b.rect(W / 2 - 1, 8, 3, 3, hex('#f0c050')); b.set(W / 2, 9, hex('#fff6c0'));
    b.rect(W - 8, 7, 3, 3, hex('#9a5a3a')); b.hline(W - 9, W - 5, 7, hex('#7a4228'));
    // Counter with goods on top.
    const top = H - 9;
    b.rect(0, top, W, H - top, wood);
    b.hline(0, W - 1, top, mix(wood, cream, 0.35));
    b.hline(0, W - 1, H - 1, dark);
    for (let x = 3; x < W - 3; x += 5) b.vline(x, top + 2, H - 2, shade(wood, 0.8));
    b.rect(3, top - 2, 2, 2, hex('#d84a3a')); b.set(4, top - 2, hex('#ff8a6a'));
    b.rect(7, top - 3, 2, 3, hex('#4a8ad8')); b.set(7, top - 3, hex('#9ad0ff'));
    b.rect(11, top - 1, 3, 1, hex('#e0b040')); b.set(12, top - 2, hex('#f0d070'));
    b.rect(16, top - 2, 3, 2, hex('#7ac850')); b.set(17, top - 2, hex('#b0f080'));
  },
  pole(b, p, _f, W, H) {
    // Wooden pole with a crossarm and two insulators.
    const x = Math.floor(W / 2) - 1;
    b.rect(x, 3, 2, H - 3, p[1]!); b.vline(x, 3, H - 1, p[0]!);
    b.hline(0, W - 1, 4, p[1]!); b.hline(0, W - 1, 5, p[0]!);
    b.rect(0, 2, 1, 2, p[2]!); b.rect(W - 1, 2, 1, 2, p[2]!);
    b.set(0, 1, p[3]!); b.set(W - 1, 1, p[3]!);
    b.hline(x - 1, x + 2, H - 1, p[0]!);
  },
  generator(b, p, f, W, H) {
    // Boiler drum on a base, firebox window, chimney and a flywheel.
    b.rect(0, H - 3, W, 3, p[0]!);
    b.rect(1, 5, W - 6, H - 8, p[1]!); b.hline(1, W - 6, 5, p[2]!); b.vline(1, 5, H - 4, p[2]!);
    b.rect(3, H - 8, 5, 3, f > 0 ? p[3]! : shade(p[3]!, 0.25)); b.hline(3, 7, H - 8, p[0]!);
    if (f > 0) b.set(4 + (f % 3), H - 7, hex('#fff0a0'));
    b.rect(W - 5, 1, 2, 5, p[1]!); b.set(W - 5, 0, p[2]!);
    if (f > 0) b.set(W - 4 - (f % 2), 0, withAlpha(hex('#c0c0c0'), 140));
    const cx = W - 3, cy = H - 7;
    for (let a = 0; a < 8; a++) { const t = (a / 8) * Math.PI * 2 + f * 0.8; b.set(Math.round(cx + Math.cos(t) * 2), Math.round(cy + Math.sin(t) * 2), a % 2 ? p[2]! : p[0]!); }
    b.set(cx, cy, p[3]!);
  },
  solar(b, p, _f, W, H) {
    // Tilted panel of cells on two short legs.
    b.rect(0, 0, W, H - 3, p[1]!);
    for (let x = 0; x < W; x += 4) b.vline(x, 0, H - 4, p[0]!);
    b.hline(0, W - 1, 2, p[0]!);
    for (let x = 1; x < W; x += 4) { b.set(x, 0, p[3]!); b.set(x + 1, 3, p[2]!); }
    b.hline(0, W - 1, H - 3, p[0]!);
    b.rect(2, H - 2, 1, 2, p[0]!); b.rect(W - 3, H - 2, 1, 2, p[0]!);
  },
  elamp(b, p, f, W, H) {
    // Caged bulb: frame 0 dark (unpowered), frame 1 glowing.
    b.rect(2, 0, W - 4, 2, p[1]!);
    b.rect(1, 2, W - 2, H - 3, f > 0 ? p[2]! : shade(p[2]!, 0.45)); b.rect(2, 3, W - 4, H - 5, f > 0 ? p[3]! : shade(p[3]!, 0.3));
    b.vline(1, 2, H - 2, p[0]!); b.vline(W - 2, 2, H - 2, p[0]!); b.vline(Math.floor(W / 2), 2, H - 2, withAlpha(p[0]!, 160));
    b.hline(1, W - 2, H - 1, p[0]!);
  },
  efurnace(b, p, f, W, H) {
    // Brick-lined furnace with a steel jacket, glowing mouth and a cable gland.
    b.rect(0, 1, W, H - 1, p[1]!);
    b.hline(0, W - 1, 1, p[2]!); b.vline(0, 1, H - 1, p[2]!);
    b.hline(0, W - 1, H - 1, p[0]!); b.vline(W - 1, 1, H - 1, p[0]!);
    for (let y = 3; y < H - 2; y += 3) b.hline(1, W - 2, y, shade(p[1]!, 0.8));
    b.rect(4, H - 8, W - 8, 5, p[0]!);
    b.rect(5, H - 7, W - 10, 3, f > 0 ? p[3]! : shade(p[3]!, 0.2));
    if (f > 0) b.hline(5 + (f % 3), 7 + (f % 3), H - 6, hex('#ffe080'));
    b.rect(W - 4, 3, 2, 2, hex('#30343a')); b.set(W - 3, 4, f > 0 ? hex('#5aff8a') : hex('#4a2a2a'));
  },
  autocrafter(b, p, f, W, H) {
    // Frame with a robotic arm over a work plate and a status light.
    b.rect(0, H - 3, W, 3, p[0]!);
    b.rect(0, 0, 2, H - 3, p[1]!); b.rect(W - 2, 0, 2, H - 3, p[1]!); b.hline(0, W - 1, 0, p[2]!);
    b.rect(2, H - 5, W - 4, 2, p[2]!);
    const ax = 4 + [0, 3, 6, 3][f % 4]!;
    b.vline(ax, 1, 6, p[2]!); b.hline(ax - 1, ax + 1, 7, p[3]!); b.set(ax, 8, p[3]!);
    b.hline(2, W - 3, 1, p[1]!);
    b.rect(W - 5, H - 9, 2, 2, f > 0 ? p[3]! : shade(p[3]!, 0.3));
    b.rect(5, H - 7, 3, 2, hex('#8a6038'));
  },
  belt(b, p, f, W, H) {
    // Belt surface with chevrons that scroll one pixel per frame (period 4, so tiles join up),
    // rollers underneath and a low frame. Drawn running right; the renderer mirrors left belts.
    b.hline(0, W - 1, 0, p[0]!);
    b.hline(0, W - 1, 1, p[2]!); b.hline(0, W - 1, 2, p[1]!);
    for (let x = 0; x < W; x++) {
      const k = (((x - f) % 4) + 4) % 4;
      if (k === 0) { b.set(x, 1, p[3]!); b.set(x, 2, shade(p[3]!, 0.7)); }
      else if (k === 1) b.set(x, 1, shade(p[3]!, 0.55));
    }
    for (let x = 0; x < W; x++) b.set(x, 3, ((x + f) >> 1) % 2 ? p[1]! : p[0]!);
    b.vline(1, 4, H - 1, p[1]!); b.vline(W - 2, 4, H - 1, p[1]!);
    b.hline(1, W - 2, 5, p[0]!);
  },
  steamengine(b, p, f, W, H) {
    // Boiler drum with a firebox on the left, a piston and a flywheel on the right, a chimney that
    // puffs while running (frame 0 = cold).
    b.rect(1, 5, 11, H - 7, p[1]!); b.hline(2, 10, 4, p[2]!); b.hline(1, 11, 5, p[2]!);
    for (let x = 3; x < 11; x += 3) b.vline(x, 6, H - 3, shade(p[1]!, 0.8));
    b.rect(2, H - 6, 5, 3, p[0]!);
    if (f > 0) { b.hline(3, 5, H - 4, hex('#ff8a2a')); b.set(4 - (f % 2), H - 5, hex('#ffd060')); }
    b.rect(3, 0, 2, 5, p[0]!);
    if (f > 0) { const k = f - 1; b.set(4 + (k % 2), Math.max(0, 1 - k), withAlpha(p[3]!, 200)); b.set(3 + k, 0, withAlpha(p[3]!, 150)); }
    b.rect(12, 7, 5, 3, p[1]!); b.hline(12, 16, 7, p[2]!);
    const px = 12 + [0, 1, 3, 1][f % 4]!;
    b.rect(px, 8, 2, 1, p[3]!);
    const cx = W - 5, cy = H - 7;
    for (let a = 0; a < 16; a++) { const t = (a / 16) * Math.PI * 2; b.set(cx + Math.round(Math.cos(t) * 3.5), cy + Math.round(Math.sin(t) * 3.5), p[2]!); }
    const t0 = (f / 4) * Math.PI * 2;
    b.line(cx, cy, cx + Math.round(Math.cos(t0) * 3), cy + Math.round(Math.sin(t0) * 3), p[3]!);
    b.line(px + 1, 8, cx + Math.round(Math.cos(t0) * 2), cy + Math.round(Math.sin(t0) * 2), p[0]!);
    b.rect(0, H - 2, W, 2, p[0]!); b.hline(1, W - 2, H - 2, shade(p[1]!, 0.7));
  },
  lavagen(b, p, f, W, H) {
    // Heavy brick housing around a glowing core with turbine vanes; the core pulses while running.
    b.rect(0, 2, W, H - 2, p[1]!); b.hline(0, W - 1, 2, p[2]!); b.vline(W - 1, 2, H - 1, p[0]!);
    for (let y = 4; y < H - 1; y += 3) for (let x = (y % 2) * 2; x < W; x += 4) b.set(x, y, p[0]!);
    b.rect(4, 5, W - 8, H - 8, p[0]!);
    const glow = f > 0 ? p[3]! : shade(p[3]!, 0.25);
    b.rect(5, 6, W - 10, H - 10, glow);
    if (f > 0) { b.set(5 + (f % (W - 10)), 6, hex('#ffe080')); b.set(W - 6 - (f % 3), H - 5, hex('#ffe080')); }
    b.rect(6, 0, 4, 2, p[0]!); b.set(7, 0, f > 0 ? withAlpha(p[3]!, 180) : p[0]!);
  },
  pumpjack(b, p, f, W, H) {
    // A nodding donkey: an A-frame post holding a walking beam that rocks while running, the horse
    // head on the left lifting the rod out of the wellhead, a crank and counterweight on the right.
    b.rect(0, H - 2, W, 2, p[0]!); b.hline(1, W - 2, H - 2, shade(p[1]!, 0.7));
    const px = Math.floor(W / 2);
    b.line(px - 4, H - 3, px, 8, p[1]!); b.line(px + 4, H - 3, px, 8, p[1]!); b.hline(px - 2, px + 2, H - 8, p[1]!);
    const tilt = [0, 1, 0, -1][f % 4]!;
    b.line(3, 7 + tilt, W - 4, 7 - tilt, p[2]!); b.line(3, 8 + tilt, W - 4, 8 - tilt, p[1]!);
    b.rect(1, 5 + tilt, 3, 6, p[2]!); b.vline(1, 5 + tilt, 10 + tilt, p[3]!);
    b.vline(2, 11 + tilt, H - 4, p[3]!);
    b.rect(0, H - 5, 5, 3, p[0]!); b.hline(0, 4, H - 5, p[2]!);
    const cx = W - 5, cy = H - 6, t0 = (f / 4) * Math.PI * 2;
    const kx = cx + Math.round(Math.cos(t0) * 3), ky = cy + Math.round(Math.sin(t0) * 3);
    b.line(W - 4, 8 - tilt, kx, ky, p[0]!);
    b.rect(kx - 1, ky - 1, 3, 3, p[3]!); b.set(cx, cy, p[0]!);
    b.set(px, 8, p[3]!);
  },
  refinery(b, p, f, W, H) {
    // Two distillation columns with bands, a pipe rack between them and a flare stack whose flame
    // flickers while the plant runs.
    b.rect(0, H - 2, W, 2, p[0]!);
    const column = (x: number, top: number, w: number) => {
      b.rect(x, top, w, H - 2 - top, p[1]!); b.vline(x, top, H - 3, p[2]!); b.vline(x + w - 1, top, H - 3, p[0]!);
      b.hline(x + 1, x + w - 2, top, p[2]!);
      for (let y = top + 3; y < H - 3; y += 4) b.hline(x, x + w - 1, y, p[0]!);
    };
    column(2, 3, 6); column(11, 7, 5);
    b.hline(8, 11, 10, p[2]!); b.hline(8, 11, 14, p[2]!); b.hline(16, W - 3, 16, p[2]!);
    b.rect(18, H - 9, W - 20, 7, p[1]!); b.hline(18, W - 3, H - 9, p[2]!);
    for (let x = 19; x < W - 3; x += 3) b.vline(x, H - 8, H - 3, p[0]!);
    b.vline(W - 4, 2, H - 10, p[0]!); b.vline(W - 5, 2, H - 10, p[1]!);
    if (f > 0) flame(b, W - 4, 2, 2, f, [p[0]!, hex('#ff8a2a'), hex('#ffc040'), hex('#fff0a0')]);
    b.set(4, H - 4, f > 0 ? p[3]! : shade(p[3]!, 0.4)); b.set(13, H - 4, f > 0 ? p[3]! : shade(p[3]!, 0.4));
  },
  arcsmelter(b, p, f, W, H) {
    // A squat brick hearth under a steel hood with three graphite electrodes; blue-white arcs dance
    // between them while it runs.
    b.rect(1, H - 10, W - 2, 10, p[1]!);
    for (let y = H - 8; y < H - 1; y += 3) b.hline(1, W - 2, y, shade(p[1]!, 0.75));
    b.hline(1, W - 2, H - 10, p[2]!); b.hline(0, W - 1, H - 1, p[0]!);
    b.rect(3, 4, W - 6, H - 14, p[2]!); b.hline(3, W - 4, 4, mix(p[2]!, hex('#ffffff'), 0.25)); b.vline(W - 4, 4, H - 11, p[0]!);
    for (const x of [7, 12, 17]) {
      b.vline(x, 0, H - 11, hex('#3a3a3e')); b.set(x, 0, hex('#6a6a70'));
      if (f > 0 && (x + f) % 2 === 0) { b.set(x - 1, H - 12, p[3]!); b.set(x + 1, H - 13, mix(p[3]!, hex('#ffffff'), 0.5)); }
    }
    b.rect(5, H - 7, W - 10, 3, f > 0 ? hex('#ff9a3a') : shade(hex('#ff9a3a'), 0.2));
    if (f > 0) b.hline(6 + (f % 4), 9 + (f % 4), H - 6, hex('#fff0b0'));
  },
  circuitfab(b, p, f, W, H) {
    // A clean-room cabinet: a window onto a board under a pick-and-place head that steps across,
    // and a row of status lights.
    b.rect(0, 1, W, H - 1, p[1]!);
    b.hline(0, W - 1, 1, p[2]!); b.vline(0, 1, H - 1, p[2]!); b.hline(0, W - 1, H - 1, p[0]!); b.vline(W - 1, 1, H - 1, p[0]!);
    b.rect(3, 4, W - 6, 11, shade(p[1]!, 0.45));
    b.rect(5, 11, W - 10, 3, hex('#2e7a3a'));
    for (let x = 6; x < W - 6; x += 3) b.set(x, 12, hex('#d8c070'));
    const hx = 6 + ((f * 4) % (W - 13));
    b.hline(4, W - 5, 6, p[2]!); b.rect(hx, 7, 3, 2, p[2]!); b.set(hx + 1, 9, f > 0 ? p[3]! : shade(p[3]!, 0.3));
    for (let i = 0; i < 4; i++) b.set(4 + i * 3, H - 4, f > 0 && (i + f) % 4 !== 0 ? p[3]! : shade(p[3]!, 0.3));
    b.rect(W - 7, H - 6, 4, 3, p[0]!);
  },
  assembly(b, p, f, W, H) {
    // A gantry over a long work bed: two arms swing in turn over a part taking shape; hazard
    // stripes along the base.
    b.rect(0, H - 4, W, 4, p[0]!);
    for (let x = 0; x < W; x += 4) { b.set(x, H - 3, p[3]!); b.set(x + 1, H - 3, p[3]!); }
    b.rect(0, 0, 2, H - 4, p[1]!); b.rect(W - 2, 0, 2, H - 4, p[1]!); b.rect(0, 0, W, 2, p[2]!);
    b.rect(3, H - 7, W - 6, 3, p[2]!); b.hline(3, W - 4, H - 7, mix(p[2]!, hex('#ffffff'), 0.2));
    b.rect(12, H - 11, 8, 4, hex('#a7b2c0')); b.hline(12, 19, H - 11, hex('#d0d8e0'));
    const arm = (x: number, phase: number) => {
      const reach = [0, 2, 4, 2][(f + phase) % 4]!;
      b.vline(x, 2, 6 + reach, p[2]!); b.hline(x - 1, x + 1, 7 + reach, p[3]!);
    };
    arm(9, 0); arm(22, 2);
    b.rect(W - 6, 4, 2, 2, f > 0 ? hex('#5aff8a') : hex('#4a2a2a'));
  },
  droneport(b, p, f, W, H) {
    // A landing pad on a squat housing with a mast light that blinks while drones are out.
    b.rect(1, 6, W - 2, H - 6, p[1]!); b.hline(1, W - 2, 6, p[2]!); b.vline(W - 2, 6, H - 1, p[0]!);
    b.rect(0, 4, W, 2, p[0]!); b.hline(1, W - 2, 4, p[2]!);
    for (let x = 3; x < W - 3; x += 4) b.set(x, 5, p[3]!);
    b.rect(4, 9, W - 8, 4, p[0]!); b.hline(5, W - 6, 10, f > 0 ? p[2]! : shade(p[2]!, 0.5));
    b.vline(W - 4, 0, 3, p[0]!);
    b.set(W - 4, 0, f % 2 ? p[3]! : shade(p[3]!, 0.4));
  },
  ramp(b, p, f, W, H) {
    // A belt climbing from the bottom-left corner to the top-right one over a braced frame, its
    // chevrons scrolling like a flat belt's. Drawn climbing right; mirrored for left.
    for (let x = 0; x < W; x++) {
      const top = H - 1 - Math.round((x * (H - 1)) / (W - 1));
      b.set(x, top, p[0]!);
      if (top + 1 < H) b.set(x, top + 1, (((x - f) % 4) + 4) % 4 === 0 ? p[3]! : p[2]!);
      if (top + 2 < H) b.set(x, top + 2, p[1]!);
      for (let y = top + 3; y < H; y++) if ((x + y) % 3 === 0 || x === W - 1) b.set(x, y, shade(p[1]!, 0.75));
    }
    b.hline(0, W - 1, H - 1, p[0]!);
  },
  merger(b, p, f, W, H) {
    // A flat belt with a hopper mouth on top (where the line above drops in).
    OBJ.belt!(b, p, f, W, H);
    b.set(0, 0, p[3]!); b.set(W - 1, 0, p[3]!);
    b.hline(1, W - 2, 0, shade(p[3]!, 0.6));
    b.set(3, 0, p[0]!); b.set(4, 0, p[0]!);
  },
  sorter(b, p, f, W, H) {
    // A flat belt with a trapdoor in the middle and a coloured gate post over it.
    OBJ.belt!(b, p, f, W, H);
    b.rect(3, 1, 2, 2, p[0]!);
    b.vline(3, 3, H - 1, p[3]!); b.vline(4, 3, H - 1, shade(p[3]!, 0.6));
    b.set(2, 0, p[3]!); b.set(5, 0, p[3]!);
  },
  gatebelt(b, p, f, W, H) {
    // A flat belt with a signal lamp in its frame: frames 0-3 run (green), frame 4 stands (red).
    const held = f >= 4;
    OBJ.belt!(b, p, held ? 0 : f, W, H);
    b.rect(2, 4, 4, 2, p[0]!);
    b.rect(3, 4, 2, 1, held ? hex('#e04040') : hex('#6ad070'));
    b.set(3, 5, held ? hex('#801818') : hex('#2a7030'));
  },
  inserter(b, p, f, W, H) {
    // Base with a direction arrow, a pillar and a swinging arm. Frame 0 = idle (arm back);
    // 1..4 = one swing back → front → back. Drawn facing right; mirrored for left.
    b.rect(0, H - 2, W, 2, p[0]!); b.hline(1, W - 2, H - 2, p[1]!);
    b.set(W - 3, H - 2, p[3]!); b.set(W - 2, H - 2, p[2]!);
    b.rect(3, H - 5, 2, 3, p[1]!);
    const ends: Array<[number, number]> = [[1, 1], [2, 0], [6, 1], [5, 0], [1, 1]];
    const [ex, ey] = ends[f % ends.length]!;
    b.line(4, H - 5, ex, ey, p[2]!);
    b.set(ex, ey, p[3]!); b.set(Math.min(W - 1, ex + 1), ey, p[3]!);
    b.set(4, H - 5, p[3]!);
  },
  battery(b, p, f, W, H) {
    // Cell bank with terminals and a four-step charge gauge (frame = bars lit).
    b.rect(1, 3, W - 2, H - 3, p[1]!);
    b.vline(1, 3, H - 1, p[2]!); b.hline(1, W - 2, 3, p[2]!);
    b.vline(W - 2, 3, H - 1, p[0]!); b.hline(1, W - 2, H - 1, p[0]!);
    b.rect(3, 1, 3, 2, p[2]!); b.rect(W - 6, 1, 3, 2, p[2]!);
    b.set(4, 0, hex('#d04040')); b.set(W - 5, 0, p[0]!);
    const gx = 5, gw = W - 10, gy = 5, gh = H - 8;
    b.rect(gx - 1, gy - 1, gw + 2, gh + 2, p[0]!);
    const bar = Math.floor(gh / 4);
    for (let i = 0; i < 4; i++) {
      const y = gy + gh - (i + 1) * bar;
      b.rect(gx, y + 1, gw, bar - 1, i < f ? p[3]! : shade(p[3]!, 0.18));
    }
  },
  pipe(b, p, f) {
    // Frame = which sides join a neighbour (1 up, 2 right, 4 down, 8 left). A 4-px pipe with a
    // 2-px dark bore (the renderer paints liquid into it), a hub, and flanges at joined edges.
    const run = (x0: number, y0: number, w: number, hgt: number, horiz: boolean) => {
      b.rect(x0, y0, w, hgt, p[1]!);
      if (horiz) { b.hline(x0, x0 + w - 1, y0, p[2]!); b.hline(x0, x0 + w - 1, y0 + hgt - 1, p[0]!); }
      else { b.vline(x0, y0, y0 + hgt - 1, p[2]!); b.vline(x0 + w - 1, y0, y0 + hgt - 1, p[0]!); }
    };
    if (f & 1) run(2, 0, 4, 4, false);
    if (f & 4) run(2, 4, 4, 4, false);
    if (f & 2) run(4, 2, 4, 4, true);
    if (f & 8) run(0, 2, 4, 4, true);
    if (!f) { run(1, 2, 6, 4, true); }
    b.rect(2, 2, 4, 4, p[1]!); b.hline(2, 5, 2, p[2]!); b.vline(5, 2, 5, p[0]!); b.hline(2, 5, 5, p[0]!);
    b.rect(3, 3, 2, 2, p[0]!);
    if (f & 1) { b.rect(3, 0, 2, 3, p[0]!); b.hline(1, 6, 0, p[3]!); }
    if (f & 4) { b.rect(3, 5, 2, 3, p[0]!); b.hline(1, 6, 7, p[3]!); }
    if (f & 2) { b.rect(5, 3, 3, 2, p[0]!); b.vline(7, 1, 6, p[3]!); }
    if (f & 8) { b.rect(0, 3, 3, 2, p[0]!); b.vline(0, 1, 6, p[3]!); }
  },
  pump(b, p, f, W, H) {
    // Motor housing on top, a pipe stub out of each side, intake grille at the foot; the impeller
    // stripe turns while running (frame 0 = off).
    b.rect(1, 1, W - 2, 7, p[1]!); b.hline(1, W - 2, 1, p[2]!); b.vline(W - 2, 1, 7, p[0]!);
    b.rect(2, 3, W - 4, 3, p[0]!);
    if (f > 0) { const k = (f - 1) % 2; b.hline(2 + k, 2 + k + 1, 4, p[3]!); b.set(W - 3 - k, 3 + k * 2, p[3]!); }
    else b.set(3, 4, shade(p[3]!, 0.35));
    b.rect(2, 8, W - 4, H - 10, p[1]!); b.vline(2, 8, H - 3, p[2]!);
    b.rect(0, 9, W, 3, p[1]!); b.hline(0, W - 1, 9, p[2]!); b.rect(0, 10, 1, 1, p[0]!); b.rect(W - 1, 10, 1, 1, p[0]!);
    b.rect(1, H - 3, W - 2, 3, p[0]!);
    for (let x = 1; x < W - 1; x += 2) b.set(x, H - 2, p[2]!);
  },
  tank(b, p, _f, W, H) {
    // Riveted drum on legs with a tall window (the renderer fills it to the network's level).
    b.rect(1, 2, W - 2, H - 4, p[1]!);
    b.hline(2, W - 3, 1, p[2]!); b.hline(1, W - 2, 2, p[2]!);
    b.vline(1, 2, H - 3, p[2]!); b.vline(W - 2, 2, H - 3, p[0]!);
    b.hline(1, W - 2, H - 3, p[0]!);
    for (const y of [4, Math.floor(H / 2), H - 5]) { b.hline(1, W - 2, y, shade(p[1]!, 0.8)); for (let x = 2; x < W - 2; x += 3) b.set(x, y, p[3]!); }
    b.rect(5, 5, W - 10, H - 11, p[0]!);
    b.vline(5, 5, H - 7, shade(p[0]!, 0.7));
    b.rect(2, H - 2, 2, 2, p[0]!); b.rect(W - 4, H - 2, 2, 2, p[0]!);
  },
  outlet(b, p, f, W, H) {
    // A short spout with a red valve wheel; open (frame 1) shows the mouth.
    b.rect(2, 0, 4, 4, p[1]!); b.vline(2, 0, 3, p[2]!); b.vline(5, 0, 3, p[0]!);
    b.rect(1, 4, 6, 2, p[1]!); b.hline(1, 6, 4, p[2]!);
    b.rect(2, 6, 4, 2, p[1]!); b.hline(2, 5, H - 1, f ? hex('#101418') : p[0]!);
    b.hline(1, 6, 2, p[3]!); b.vline(W - 4, 1, 3, p[3]!);
    if (f) { b.set(3, H - 1, withAlpha(hex('#000000'), 255)); b.set(4, H - 1, withAlpha(hex('#000000'), 255)); }
  },
  sprinkler(b, p, f, W, H) {
    // Riser on a small base with a rotating head; frames 1–2 throw spray to alternate sides.
    b.rect(1, H - 2, W - 2, 2, p[0]!); b.hline(2, W - 3, H - 2, p[1]!);
    b.rect(3, 3, 2, H - 5, p[1]!); b.vline(3, 3, H - 3, p[2]!);
    b.rect(2, 2, 4, 2, p[2]!); b.hline(2, 5, 2, p[3]!);
    if (f > 0) {
      const d = f === 1 ? -1 : 1, c = withAlpha(p[3]!, 200), c2 = withAlpha(p[3]!, 120);
      b.set(4 + d * 2, 1, c); b.set(4 + d * 3, 0, c2); b.set(4 - d * 2, 2, c2); b.set(4 + d, 0, c);
    }
  },
  launchpad(b, p, f, W, H) {
    // A steel deck on legs (the bottom tile row) with a service tower; frames 1–2 stand a rocket on
    // it (2: fuelled, its lights green).
    const deck = H - TS;
    b.rect(0, deck, W, 3, p[1]!); b.hline(0, W - 1, deck, p[2]!); b.hline(0, W - 1, deck + 3, p[0]!);
    for (let x = 2; x < W - 2; x += 6) b.set(x, deck + 1, p[3]!);
    for (const x of [1, W - 3]) b.rect(x, deck + 4, 2, H - deck - 4, p[0]!);
    for (let x = 4; x < W - 4; x += 4) b.set(x, deck + 5 + ((x >> 2) % 2), p[0]!);
    // Service tower on the right.
    const tx = W - 6;
    b.vline(tx, 6, deck - 1, p[1]!); b.vline(tx + 4, 6, deck - 1, p[1]!);
    for (let y = 8; y < deck; y += 5) { b.hline(tx, tx + 4, y, p[1]!); b.set(tx + 2, y + 2, p[0]!); }
    b.set(tx + 2, 5, f === 2 ? hex('#6ad070') : p[3]!);
    if (f > 0) paintRocket(b, p, f, W, deck);
  },
  oxygen(b, p, f, W, H) {
    // Upright tank with a glass column; bubbles rise through it while the machine runs.
    b.rect(1, 2, W - 2, H - 4, p[1]!);
    b.vline(1, 2, H - 3, p[0]!); b.vline(W - 2, 2, H - 3, p[0]!);
    b.rect(2, 0, W - 4, 2, p[2]!); b.hline(3, W - 4, 0, p[3]!);
    b.rect(0, H - 2, W, 2, p[0]!);
    const gx = 4, gw = W - 8;
    b.rect(gx, 4, gw, H - 9, f > 0 ? mix(p[3]!, hex('#7ad0f0'), 0.7) : shade(hex('#7ad0f0'), 0.35));
    b.vline(gx - 1, 4, H - 6, p[0]!); b.vline(gx + gw, 4, H - 6, p[0]!);
    if (f > 0) for (let i = 0; i < 4; i++) {
      const y = 4 + ((H - 10) - ((f * 3 + i * 4) % (H - 9)));
      b.set(gx + 1 + ((i * 3) % (gw - 2)), y, hex('#e8f8ff'));
    }
    b.set(W - 3, H - 4, f > 0 ? hex('#6ad070') : hex('#803030'));
  },
  dockport(b, p, f, W, H) {
    // A station berth: a hull deck with hazard stripes and docking clamps on both sides; frames 1–2
    // berth a rocket (2: fuelled).
    const deck = H - TS;
    b.rect(0, deck, W, 3, p[1]!); b.hline(0, W - 1, deck, p[2]!); b.hline(0, W - 1, deck + 3, p[0]!);
    for (let x = 0; x < W; x += 4) { b.set(x, deck + 1, hex('#e0b040')); b.set(x + 1, deck + 1, hex('#e0b040')); }
    b.rect(0, deck + 4, W, TS - 4, shade(p[0]!, 0.9)); b.hline(0, W - 1, H - 1, p[0]!);
    for (let x = 3; x < W - 3; x += 5) b.set(x, deck + 8, p[3]!);
    // Clamps: posts with arms that close in around a berthed rocket.
    for (const side of [0, 1]) {
      const px = side ? W - 4 : 1;
      b.rect(px, deck - 26, 3, 26, p[1]!); b.vline(side ? px + 2 : px, deck - 26, deck - 1, p[2]!);
      b.set(px + 1, deck - 27, f === 2 ? hex('#6ad070') : f === 1 ? hex('#e0b040') : p[3]!);
      const reach = f ? 9 : 4;
      for (const y of [deck - 22, deck - 10]) b.hline(side ? px - reach : px + 3, side ? px - 1 : px + 2 + reach, y, p[2]!);
    }
    if (f > 0) paintRocket(b, palette(['#2a2e36', '#5a626e', '#c8ccd4', '#e05a3a'], 4), f, W, deck);
  },
  cargopad(b, p, f, W, H) {
    // A small deck with stacked crates at one end; frame 1 stands a stubby cargo rocket on it.
    const deck = H - TS;
    b.rect(0, deck, W, 3, p[1]!); b.hline(0, W - 1, deck, p[2]!); b.hline(0, W - 1, deck + 3, p[0]!);
    for (const x of [1, W - 3]) b.rect(x, deck + 4, 2, TS - 4, p[0]!);
    for (let x = 4; x < W - 4; x += 3) b.set(x, deck + 5 + (x % 2), p[0]!);
    // Crates on the left.
    const crate = (x: number, y: number) => { b.rect(x, y, 6, 6, p[2]!); b.hline(x, x + 5, y, p[3]!); b.vline(x + 5, y, y + 5, shade(p[2]!, 0.7)); b.set(x + 2, y + 2, shade(p[2]!, 0.6)); b.set(x + 3, y + 3, shade(p[2]!, 0.6)); };
    crate(2, deck - 6); crate(8, deck - 6); crate(5, deck - 12);
    if (f === 0) return;
    const cx = W - 15, rw = 7, top = deck - 34, bot = deck - 1, x0 = cx - 3;
    for (let y = top; y < top + 6; y++) {
      const half = Math.max(1, Math.round(((y - top + 1) / 6) * (rw / 2)));
      b.hline(cx - half + 1, cx + half - 1, y, y < top + 2 ? p[3]! : hex('#d8dce4'));
    }
    b.rect(x0, top + 6, rw, bot - top - 9, hex('#d8dce4'));
    b.vline(x0, top + 6, bot - 4, hex('#9aa0aa')); b.vline(x0 + rw - 1, top + 6, bot - 4, hex('#8a909a'));
    for (const y of [top + 10, top + 18]) b.hline(x0, x0 + rw - 1, y, p[2]!);
    b.rect(x0 + 2, top + 12, 3, 4, p[2]!);
    b.rect(x0 - 2, bot - 6, 2, 4, p[2]!); b.rect(x0 + rw, bot - 6, 2, 4, p[2]!);
    b.rect(cx - 1, bot - 3, 3, 3, p[0]!);
  },
  gravity(b, p, f, W, H) {
    // A squat drum with a coil and a floating core; the rings pulse outwards while it works.
    b.rect(1, H - 6, W - 2, 6, p[1]!); b.hline(1, W - 2, H - 6, p[2]!); b.hline(0, W - 1, H - 1, p[0]!);
    for (let x = 3; x < W - 3; x += 3) b.set(x, H - 3, p[0]!);
    b.rect(5, H - 9, W - 10, 3, p[0]!);
    const cx = W / 2 - 0.5, cy = 11;
    const core = f > 0 ? p[3]! : shade(p[2]!, 0.6);
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      const d = Math.hypot(x, y);
      if (d <= 3.6) b.set(Math.round(cx + x), cy + y, d < 1.8 ? core : f > 0 ? p[2]! : shade(p[2]!, 0.55));
    }
    // Coil arms holding the core.
    b.vline(4, cy, H - 9, p[1]!); b.vline(W - 5, cy, H - 9, p[1]!);
    b.hline(4, 7, cy, p[1]!); b.hline(W - 8, W - 5, cy, p[1]!);
    if (f > 0) {
      const r = 5 + ((f - 1) % 3) * 3, c = withAlpha(p[3]!, 170 - ((f - 1) % 3) * 50);
      for (let a = 0; a < 40; a++) {
        const t = (a / 40) * Math.PI * 2;
        const x = Math.round(cx + Math.cos(t) * r), y = Math.round(cy + Math.sin(t) * r * 0.55);
        if (y < H - 9 && y >= 0) b.set(x, y, c);
      }
    }
    b.set(W - 3, H - 4, f > 0 ? hex('#6ad070') : hex('#803030'));
  },
  terminal(b, p, f, W, H) {
    b.rect(2, 4, W - 4, H - 4, p[1]!);
    b.rect(0, H - 3, W, 3, p[0]!);
    b.rect(3, 6, W - 6, 8, p[0]!);
    for (let y = 7; y < 13; y += 2) b.hline(4, 4 + ((y * 3 + f * 2) % (W - 9)), y, f ? p[3]! : shade(p[3]!, 0.7));
    b.rect(4, 0, W - 8, 4, p[2]!); b.hline(5, W - 6, 1, p[3]!);
    for (let y = 16; y < H - 4; y += 3) b.hline(4, W - 5, y, p[2]!);
  },
};

/** A crewed rocket standing on a pad's deck (row `deck`); f 2 lights it green (fuelled). */
function paintRocket(b: PixelBuf, p: RGBA[], f: number, W: number, deck: number): void {
  // Nose cone, body with a window and bands, fins, nozzle.
  const cx = Math.floor(W / 2) - 2, rw = 9, top = 4, bot = deck - 1;
  const x0 = cx - Math.floor(rw / 2);
  for (let y = top; y < top + 8; y++) {
    const half = Math.max(1, Math.round(((y - top + 1) / 8) * (rw / 2)));
    b.hline(cx - half + 1, cx + half - 1, y, y < top + 3 ? p[3]! : p[2]!);
  }
  b.rect(x0, top + 8, rw, bot - top - 12, p[2]!);
  b.vline(x0, top + 8, bot - 5, shade(p[2]!, 0.75)); b.vline(x0 + rw - 1, top + 8, bot - 5, shade(p[2]!, 0.7));
  b.vline(x0 + 2, top + 9, bot - 6, mix(p[2]!, hex('#ffffff'), 0.35));
  b.rect(cx - 1, top + 12, 3, 3, hex('#203048')); b.set(cx - 1, top + 12, hex('#9ac8f0'));
  for (const y of [top + 20, bot - 12]) b.hline(x0, x0 + rw - 1, y, p[3]!);
  b.rect(x0 - 3, bot - 8, 3, 6, p[3]!); b.rect(x0 + rw, bot - 8, 3, 6, p[3]!);
  b.rect(cx - 2, bot - 4, 5, 4, p[0]!); b.hline(cx - 1, cx + 1, bot, shade(p[0]!, 0.6));
  if (f === 2) { b.set(x0 + 1, top + 16, hex('#6ad070')); b.set(x0 + rw - 2, top + 16, hex('#6ad070')); }
}

const OBJ_FRAMES: Record<string, { n: number; fps: number }> = {
  campfire: { n: 3, fps: 0.12 }, torch: { n: 3, fps: 0.12 }, furnace: { n: 2, fps: 0.25 }, pot: { n: 3, fps: 0.18 },
  machine: { n: 3, fps: 0.35 }, terminal: { n: 2, fps: 0.5 }, lamp: { n: 1, fps: 0 }, bench_tech: { n: 2, fps: 0.5 }, lab: { n: 2, fps: 0.6 },
  chest: { n: 2, fps: 0 }, storehouse: { n: 2, fps: 0 }, door: { n: 2, fps: 0 }, gate: { n: 2, fps: 0 }, guardpost: { n: 2, fps: 0.6 },
  // Machines animate only while running (see the object renderer); frame 0 is "off".
  generator: { n: 4, fps: 0.15 }, elamp: { n: 2, fps: 0 }, belt: { n: 4, fps: 0.1 }, inserter: { n: 5, fps: 0.16 }, battery: { n: 5, fps: 0 }, efurnace: { n: 4, fps: 0.2 }, autocrafter: { n: 4, fps: 0.25 },
  // Pipes: one frame per set of joined sides. Outlets: closed/open. Pumps and sprinklers run like machines.
  ramp: { n: 4, fps: 0.1 }, sorter: { n: 4, fps: 0.1 }, merger: { n: 4, fps: 0.1 }, steamengine: { n: 4, fps: 0.18 }, lavagen: { n: 4, fps: 0.3 }, pumpjack: { n: 4, fps: 0.22 }, droneport: { n: 2, fps: 0.5 }, refinery: { n: 4, fps: 0.2 }, fusebox: { n: 2, fps: 0 }, arcsmelter: { n: 4, fps: 0.12 }, circuitfab: { n: 4, fps: 0.25 }, assembly: { n: 4, fps: 0.3 },
  pipe: { n: 16, fps: 0 }, pump: { n: 3, fps: 0.15 }, outlet: { n: 2, fps: 0 }, sprinkler: { n: 3, fps: 0.2 },
  // Launch pads: empty, rocket standing, rocket fuelled (chosen by the pad's state, not animated).
  launchpad: { n: 3, fps: 0 }, dockport: { n: 3, fps: 0 }, cargopad: { n: 2, fps: 0 },
  oxygen: { n: 4, fps: 0.2 }, gravity: { n: 4, fps: 0.18 },
  // Signal belts: four running frames (as a belt) and one held.
  gatebelt: { n: 5, fps: 0.1 },
};

export function paintObject(def: ObjectDef): SpriteFrames {
  // Tall sprites (a rocket on its pad) reach above the footprint; the sprite's origin is its bottom.
  const W = def.size[0] * TS, H = Math.max(def.size[1], def.art.tall ?? 0) * TS;
  const p = palette(def.art.colors, 4);
  const info = OBJ_FRAMES[def.art.sprite] ?? { n: 1, fps: 0 };
  const painter = OBJ[def.art.sprite];
  const frames: PixelBuf[] = [];
  for (let f = 0; f < info.n; f++) {
    const b = new PixelBuf(W, H);
    if (painter) painter(b, p, f, W, H);
    else { b.rect(0, 0, W, H, p[1]!); b.hline(0, W - 1, 0, p[3]!); b.hline(0, W - 1, H - 1, p[0]!); }
    frames.push(b.grade(1.15, 1.04));
  }
  return { w: W, h: H, frames, fps: info.fps };
}

// ───────────────────────── caravans ─────────────────────────

/**
 * A trade caravan walking east: a pack mule with two loads and its driver leading it with a lantern
 * on a pole. Four walking frames (legs and a little bob); the renderer mirrors it for west.
 */
export function paintCaravan(): SpriteFrames {
  const W = 28, H = 18;
  const fur = hex('#7a5a3a'), furD = hex('#4e3822'), furL = hex('#9a7650'), hoof = hex('#2a2018');
  const canvas = hex('#c8b080'), canvasD = hex('#8e7a52'), rope = hex('#5a4630'), red = hex('#9a3a2a');
  const skin = hex('#e0b088'), cloak = hex('#3a5a8a'), cloakD = hex('#263c5e'), boot = hex('#2a2420');
  const pole = hex('#6a4e30'), lamp = hex('#ffd860');
  const log = hex('#6e4e2c'), logD = hex('#4a321c'), foam = hex('#cfe6f4'), wave = hex('#4a8ad0');
  const frames: PixelBuf[] = [];
  // Frames 0..3 walk; frames 4..7 stand on a log raft for crossing water (no stride, a slow sway).
  for (let i = 0; i < 8; i++) {
    const raft = i >= 4, f = i % 4;
    const b = new PixelBuf(W, H);
    const bob = raft ? (f < 2 ? 0 : 1) : f % 2;
    // Mule legs (front and back pairs swing opposite ways).
    const swing = raft ? 0 : [0, 1, 0, -1][f]!;
    for (const [lx, s] of [[3, swing], [5, -swing], [10, -swing], [12, swing]] as const) {
      b.vline(lx + (s > 0 ? 1 : 0), 12, 15, s ? furD : fur);
      b.set(lx + (s > 0 ? 1 : 0), 16, hoof);
    }
    // Body, belly shade, tail.
    b.rect(2, 7 + bob, 12, 5, fur);
    b.hline(3, 12, 11 + bob, furD);
    b.hline(3, 12, 7 + bob, furL);
    b.vline(1, 7 + bob, 10 + bob, furD);
    // Neck and head.
    b.rect(13, 5 + bob, 2, 4, fur);
    b.rect(14, 4 + bob, 4, 3, fur);
    b.set(17, 6 + bob, furD); b.set(15, 3 + bob, furD); b.set(16, 5 + bob, hoof);
    // Two loads lashed over the back.
    b.rect(3, 3 + bob, 4, 5, canvas); b.vline(3, 3 + bob, 7 + bob, canvasD);
    b.rect(8, 4 + bob, 4, 4, red); b.hline(8, 11, 4 + bob, shade(red, 1.25));
    b.hline(2, 12, 6 + bob, rope);
    // Driver: boots, cloak, head with hood.
    const step = raft ? 0 : [0, 1, 0, -1][(f + 1) % 4]!;
    b.vline(21 + (step > 0 ? 1 : 0), 13, 16, boot); b.vline(23 - (step > 0 ? 1 : 0), 13, 16, boot);
    b.rect(20, 7, 5, 6, cloak); b.vline(20, 7, 12, cloakD); b.hline(20, 24, 12, cloakD);
    b.rect(21, 3, 3, 3, skin); b.hline(20, 24, 2, cloakD); b.set(20, 3, cloakD); b.set(20, 4, cloakD);
    b.set(23, 4, hoof);
    // Lead rope back to the mule, and a lantern on a pole ahead.
    b.line(20, 9, 17, 7 + bob, rope);
    b.vline(26, 1, 15, pole); b.hline(25, 26, 8, skin);
    b.set(27, 2, lamp); b.set(27, 3, shade(lamp, 0.7)); b.set(26, 1, pole);
    if (raft) {
      // Lashed logs under everyone, with foam lapping at the ends and a ripple running along.
      b.rect(0, 15, W, 2, log);
      for (let x = 4; x < W; x += 5) b.vline(x, 15, 16, logD);
      b.hline(0, W - 1, 17, wave);
      b.set(0, 16, foam); b.set(W - 1, 16, foam);
      for (let x = (f * 3) % 7; x < W; x += 7) b.set(x, 17, foam);
    }
    frames.push(b);
  }
  return { w: W, h: H, frames, fps: 0.16 };
}

// ───────────────────────── player ─────────────────────────

export const PLAYER_FW = 16, PLAYER_FH = 24;
/** Frame indices in the player sheet. */
export const PF = { idle: 0, walk0: 1, walkN: 6, jump: 7, fall: 8, climb0: 9, climb1: 10, swing0: 11, swingN: 4, dead: 15, total: 16 } as const;

export type { Appearance } from '../../sim/state';

/**
 * Paint the full player sheet (PF.total frames side by side), facing right, in a chibi style: a
 * big round head with large shiny eyes and rosy cheeks on a small body, a dark outline around
 * everything, and a scarf in the trim color fluttering behind. Builds: 0 average, 1 broad,
 * 2 slim, 3 stout (broad with a belly); height -1/0/1 moves the body down or up a pixel (the legs
 * get shorter or longer). `elder` adds lines under the eyes.
 */
export function paintPlayer(a: Appearance, opts: { elder?: boolean } = {}): PixelBuf {
  const sheet = new PixelBuf(PLAYER_FW * PF.total, PLAYER_FH);
  const skin = hex(a.skin), outfit = hex(a.outfit);
  // Grey creeps into the hair with age.
  const hair = a.grey ? mix(hex(a.hair), hex('#d8d8dc'), Math.min(1, a.grey)) : hex(a.hair);
  const hairL = mix(hair, hex('#ffffff'), 0.28), hairD = shade(hair, 0.72);
  const trim = a.trim ? hex(a.trim) : null;
  const hatC = hex(a.hatColor ?? a.trim ?? '#8a6a3a');
  const pants = shade(mix(outfit, hex('#2a2a4a'), 0.6), 0.95), shoe = hex('#5a3420'), shoeL = hex('#7a4a2c'), outline = hex('#1e1426');
  const skinD = shade(skin, 0.8), skinL = mix(skin, hex('#ffffff'), 0.22), outfitD = shade(outfit, 0.72), outfitL = mix(outfit, hex('#ffffff'), 0.22);
  const eyeD = hex('#1c1a3a'), eyeC = hex('#3e64c0'), white = hex('#ffffff'), blush = hex('#f2868a', 150);
  const wide = a.body === 1 || a.body === 3 ? 1 : 0, slim = a.body === 2 ? 1 : 0, stout = a.body === 3;
  const lift = Math.max(-1, Math.min(1, a.height ?? 0));
  for (let f = 0; f < PF.total; f++) {
    const b = new PixelBuf(PLAYER_FW, PLAYER_FH);
    if (f === PF.dead) {
      // Lying down, eyes shut.
      b.rect(1, 20, 4, 2, pants); b.rect(4, 19, 6, 3, outfit); b.hline(4, 9, 19, outfitL);
      b.rect(9, 15, 7, 7, skin); b.rect(9, 15, 7, 2, hair); b.vline(9, 15, 21, hair);
      b.hline(12, 13, 19, eyeD); b.set(14, 20, blush);
      b.outline(outline);
      sheet.blit(b, f * PLAYER_FW, 0);
      continue;
    }
    let legA = 0, legB = 0, armSwing = 0, bob = 0;
    if (f >= PF.walk0 && f <= PF.walkN) {
      const ph = ((f - PF.walk0) / 6) * Math.PI * 2;
      legA = Math.round(Math.sin(ph) * 1.6); legB = -legA; armSwing = Math.round(Math.sin(ph) * 1.5); bob = Math.abs(Math.sin(ph)) > 0.8 ? 1 : 0;
    } else if (f === PF.jump) { legA = 1; legB = -1; armSwing = -2; }
    else if (f === PF.fall) { legA = -1; legB = 1; armSwing = 2; }
    // Rows: hat/hair above `top`, head top..top+8, scarf top+9, torso top+10..14, legs to 21, shoes 22-23.
    // The body dips a row at the long stride. Whatever sits above the head (hair, hat, bun, spikes)
    // keeps a free row for its outline, so tall characters with hats stand as tall as the rest.
    const above = headroomOf(a);
    const top = Math.max(1 + above, Math.min(4, 3 + bob - lift));
    const climb = f === PF.climb0 || f === PF.climb1;
    const climbUp = f === PF.climb0 ? 1 : f === PF.climb1 ? -1 : 0;
    const swinging = f >= PF.swing0 && f < PF.swing0 + PF.swingN;
    // Legs: short and sturdy, with rounded shoes.
    const leg = (x: number, off: number, c: RGBA) => {
      for (let y = 15 + top; y < 22; y++) { const o = y > 19 ? off : 0; b.set(x + o, y, c); b.set(x + 1 + o, y, c); }
      b.rect(x + off, 22, 3, 2, shoe); b.set(x + off, 22, shoeL);
    };
    if (climb) { leg(5, climbUp, shade(pants, 0.82)); leg(8 + wide - slim, -climbUp, pants); }
    else { leg(5, legB, shade(pants, 0.82)); leg(8 + wide - slim, legA, pants); }
    // Back arm.
    if (!swinging) {
      const ay = (climbUp ? 9 : 11) + top;
      b.rect(3 - (armSwing > 0 ? 1 : 0), ay, 2, 3, outfitD);
      b.rect(3 - (armSwing > 0 ? 1 : 0), ay + 3, 2, 1, skinD);
    }
    // Torso: a short tunic with a lit front, a belt and a buckle.
    const tw = 6 + wide - slim;
    b.rect(5, 10 + top, tw, 5, outfit);
    if (stout) { b.vline(5 + tw, 11 + top, 14 + top, outfit); b.set(5 + tw, 12 + top, outfitL); }
    b.vline(5, 10 + top, 14 + top, outfitD);
    b.vline(4 + tw, 11 + top, 13 + top, outfitL);
    b.hline(5, 4 + tw + (stout ? 1 : 0), 13 + top, shade(outfit, 0.5));
    b.set(8, 13 + top, hex('#f0c040'));
    // Head: big and round.
    const hx = 3, hy = top, hw = 10, hh = 9;
    b.rect(hx + 1, hy, hw - 2, hh, skin);
    b.rect(hx, hy + 1, hw, hh - 2, skin);
    b.vline(hx, hy + 2, hy + hh - 3, skinD);
    b.hline(hx + 2, hx + hw - 3, hy + hh - 1, skinD);
    b.set(hx + hw - 2, hy + 3, skinL);
    // Eyes: two tall shiny eyes on the facing side, cheeks below.
    for (const ex of [7, 10]) {
      b.rect(ex, hy + 3, 2, 3, eyeD);
      b.set(ex, hy + 3, white);
      b.set(ex + 1, hy + 5, eyeC);
    }
    b.set(6, hy + 6, blush); b.set(12, hy + 6, blush);
    b.set(10, hy + 7, shade(skin, 0.62));
    if (opts.elder) { b.hline(7, 8, hy + 6, skinD); b.hline(10, 11, hy + 6, skinD); }
    // Hair: a full cap with a spiky fringe, a shine band and the back of the head covered.
    const hs = a.hairStyle ?? 0;
    if (hs === 6) {
      // Bald: a fringe round the back and sides only, the crown catches the light.
      b.rect(hx, hy + 2, 2, 4, hair); b.set(hx + 1, hy + 1, hair);
      b.hline(hx + 3, hx + 7, hy, skinL);
    } else {
      b.rect(hx + 1, hy - 1, hw - 2, 3, hair);
      b.rect(hx, hy, 3, 5, hair);
      b.rect(hx - 1, hy + 1, 1, 3, hair);
      for (const fx of [6, 8, 11]) b.set(fx, hy + 2, hair);
      b.set(12, hy + 1, hair);
      b.hline(hx + 3, hx + 7, hy - 1, hairL); b.set(hx + 2, hy, hairL);
      b.set(hx + 1, hy + 3, hairD); b.set(hx, hy + 4, hairD);
      if (hs === 1) { b.rect(hx - 1, hy + 2, 3, 9, hair); b.vline(hx - 1, hy + 4, hy + 10, hairD); } // long
      if (hs === 2) { b.set(5, hy - 2, hair); b.set(8, hy - 2, hair); b.set(11, hy - 2, hair); b.set(2, hy, hair); } // spiky
      if (hs === 3) { b.hline(hx + 1, hx + hw - 2, hy - 1, hairD); b.rect(hx - 1, hy + 1, 1, 3, hairD); } // neat crop
      if (hs === 4) { b.rect(0, hy + 2, 2, 6, hair); b.vline(0, hy + 4, hy + 7, hairD); b.set(2, hy + 2, trim ?? hairD); } // ponytail
      if (hs === 5) { b.disc(2, hy, 2.2, hair); b.set(1, hy - 1, hairL); } // bun
    }
    // Beard (in the hair's color, below the mouth and along the jaw).
    const beard = a.beard ?? 0;
    if (beard === 1) { b.hline(8, 11, hy + 8, mix(hair, skin, 0.5)); b.set(12, hy + 7, mix(hair, skin, 0.5)); }
    if (beard >= 2) { b.hline(6, 12, hy + 8, hair); b.rect(11, hy + 6, 2, 2, hair); b.set(10, hy + 7, hairD); }
    if (beard === 3) { b.rect(8, hy + 9, 4, 2, hair); b.set(9, hy + 10, hairD); }
    // Hats.
    const hat = a.hat ?? 0;
    const hatD = shade(hatC, 0.72), hatL = mix(hatC, hex('#ffffff'), 0.25);
    if (hat === 1) { b.rect(hx + 1, hy - 2, hw - 2, 3, hatC); b.hline(hx + 2, hx + 6, hy - 2, hatL); b.hline(11, 14, hy + 1, hatD); } // cap with a peak
    if (hat === 2) { b.rect(hx, hy - 2, hw, 3, hatC); b.hline(hx + 1, hx + 7, hy - 2, hatL); b.rect(1, hy + 1, 2, 4, hatC); b.set(0, hy + 4, hatD); } // headscarf
    if (hat === 3) { b.hline(0, 15, hy, hatC); b.hline(1, 14, hy + 1, hatD); b.rect(4, hy - 2, 8, 2, hatC); b.hline(4, 11, hy - 2, hatL); b.hline(4, 11, hy - 1, hex('#c84a3a')); } // straw hat
    if (hat === 4) { b.rect(hx, hy - 2, hw, 3, hatC); b.rect(hx - 1, hy - 1, 3, 10, hatC); b.vline(hx - 1, hy, hy + 8, hatD); b.hline(hx + 1, hx + 7, hy - 2, hatL); } // hood
    // Scarf (trim color): a band round the neck and a tail fluttering behind.
    if (trim) {
      const flap = f >= PF.walk0 && f <= PF.walkN ? (f % 2) : f === PF.jump || f === PF.fall ? 1 : 0;
      b.hline(4, 4 + tw, 9 + top, trim); b.hline(5, 3 + tw, 10 + top, shade(trim, 0.75));
      b.rect(2, 10 + top, 2, 2 + flap, trim); b.set(1, 11 + top + flap, trim); b.set(2, 11 + top + flap, shade(trim, 0.75));
      b.set(7, 9 + top, mix(trim, hex('#ffffff'), 0.3));
    } else b.hline(6, 3 + tw, 10 + top, outfitL);
    // Front arm.
    if (swinging) {
      const i = f - PF.swing0; // 0 = raised behind, 3 = forward/down
      const ang = -2.2 + i * 1.05;
      const sx = 9, sy = 11 + top;
      for (let t = 0; t < 5; t++) { const x = sx + Math.cos(ang) * t, y = sy + Math.sin(ang) * t; b.set(x, y, t < 3 ? outfit : skin); b.set(x + 0.5, y + 0.5, t < 3 ? outfitD : skin); }
    } else {
      const ay = (climbUp ? 9 - climbUp : 11) + top;
      const ax = 3 + tw + (stout ? 1 : 0) + (armSwing < 0 ? 1 : 0);
      b.rect(ax, ay, 2, 3, outfit); b.set(ax + 1, ay, outfitL);
      b.rect(ax, ay + 3, 2, 1, skin);
    }
    b.outline(outline);
    sheet.blit(b, f * PLAYER_FW, 0);
  }
  return sheet;
}

/** Hand position (px from frame top-left, facing right) for held items, per frame. */
/** Rows a look draws above the top of the head: hats, spikes and buns 2, hair 1, bald 0. */
function headroomOf(a: Appearance): number {
  const hs = a.hairStyle ?? 0;
  return (a.hat ?? 0) > 0 || hs === 2 || hs === 5 ? 2 : hs === 6 ? 0 : 1;
}

/** Where the held tool sits in a player frame (for the default height). */
export function handOffset(frame: number): [number, number] {
  if (frame >= PF.swing0 && frame < PF.swing0 + PF.swingN) {
    const ang = -2.2 + (frame - PF.swing0) * 1.05;
    return [9 + Math.cos(ang) * 4.5, 14 + Math.sin(ang) * 4.5];
  }
  return [11, 17];
}

// ───────────────────────── creatures ─────────────────────────

export interface CreatureSheet { w: number; h: number; frames: PixelBuf[] }

type CreaturePainter = (b: PixelBuf, c: RGBA, c2: RGBA, f: number, W: number, H: number, id: string) => void;

const eye = (b: PixelBuf, x: number, y: number, glow?: RGBA) => b.set(x, y, glow ?? hex('#141018'));

function quadruped(opts: { neck?: number; legLen?: number; headR?: number; tail?: number; antlers?: number; horns?: boolean; ears?: number; tusks?: boolean; mane?: boolean; spots?: boolean; bulky?: boolean }): CreaturePainter {
  return (b, c, c2, f, W, H) => {
    const legLen = Math.max(2, Math.round((opts.legLen ?? 0.4) * H));
    const bodyH = Math.max(3, Math.round(H * (opts.bulky ? 0.5 : 0.36)));
    const bodyY = H - legLen - bodyH;
    const headR = Math.max(1.5, (opts.headR ?? 0.16) * H + 1);
    const bx0 = 1, bx1 = W - Math.round(headR * 1.6) - 1;
    const dark = shade(c, 0.7);
    // legs (walk cycle: 4 frames)
    const ph = (f / 4) * Math.PI * 2;
    const legs = [bx0 + 1, bx0 + 3, bx1 - 3, bx1 - 1];
    legs.forEach((x, i) => {
      const off = Math.round(Math.sin(ph + (i % 2 ? Math.PI : 0)) * (legLen > 3 ? 1 : 0.6));
      const col = i % 2 ? c : dark;
      b.vline(x + off, bodyY + bodyH - 1, H - 2, col);
      b.set(x + off, H - 1, shade(col, 0.6));
    });
    // body
    b.ellipse((bx0 + bx1) / 2 + 0.5, bodyY + bodyH / 2, (bx1 - bx0) / 2 + 1, bodyH / 2 + 0.5, c);
    b.hline(bx0 + 2, bx1 - 2, bodyY + bodyH - 1, c2);
    if (opts.spots) for (let i = 0; i < 5; i++) b.set(bx0 + 2 + ((i * 5) % Math.max(1, bx1 - bx0 - 3)), bodyY + 1 + (i % 2), c2);
    // tail
    if (opts.tail) b.line(bx0, bodyY + 1, bx0 - 1, bodyY + 1 + opts.tail, dark);
    // neck + head
    const hx = W - headR - 1, hy = bodyY - (opts.neck ?? 0.15) * H + headR * 0.6;
    b.line(bx1 - 1, bodyY + 1, hx - 1, hy + 1, c);
    b.line(bx1, bodyY + 1, hx, hy + 1, c);
    if (opts.mane) b.disc(hx - 1, hy + 1, headR + 1.2, c2);
    b.disc(hx, hy, headR, c);
    b.set(W - 1, Math.round(hy + 0.5), dark);
    eye(b, Math.round(hx + headR * 0.3), Math.round(hy - 0.5));
    if (opts.ears) { b.vline(Math.round(hx - 1), Math.round(hy - headR - opts.ears), Math.round(hy - headR + 1), c); b.set(Math.round(hx), Math.round(hy - headR - opts.ears + 1), c2); }
    if (opts.antlers) {
      const ax = Math.round(hx - 1), ay = Math.round(hy - headR);
      b.line(ax, ay, ax - 2, ay - opts.antlers, c2); b.line(ax - 1, ay - 2, ax + 1, ay - opts.antlers + 1, c2); b.line(ax - 2, ay - opts.antlers, ax - 3, ay - opts.antlers + 1, c2);
    }
    if (opts.horns) { const ax = Math.round(hx - 1), ay = Math.round(hy - headR); b.line(ax, ay, ax - 2, ay - 2, c2); b.set(ax - 3, ay - 1, c2); }
    if (opts.tusks) b.set(W - 2, Math.round(hy + headR * 0.6), hex('#f0ece0'));
  };
}

const CREATURES: Record<string, CreaturePainter> = {
  deer: quadruped({ neck: 0.28, legLen: 0.45, headR: 0.1, tail: 1, antlers: 4 }),
  goat: quadruped({ neck: 0.15, legLen: 0.38, headR: 0.13, tail: 1, horns: true }),
  wolf: quadruped({ neck: 0.08, legLen: 0.36, headR: 0.17, tail: 3, ears: 2 }),
  cat: quadruped({ neck: 0.06, legLen: 0.34, headR: 0.17, tail: 4, ears: 1, spots: true }),
  boar: quadruped({ neck: 0, legLen: 0.25, headR: 0.22, tail: 1, tusks: true, bulky: true }),
  bear: quadruped({ neck: 0.05, legLen: 0.3, headR: 0.18, tail: 0, ears: 1, bulky: true }),
  rabbit(b, c, c2, f, W, H) {
    // Round bunny with tall ears (drawn in the extra headroom), a puff tail and a pink nose.
    const hop = f % 2 ? -1 : 0;
    const inner = hex('#f4a8b8');
    b.ellipse(W / 2 - 1, H - 3 + hop, W / 2 - 1.2, 2.6, c);
    b.disc(W - 3.5, H - 5 + hop, 2.4, c);
    for (const [ex, lean] of [[W - 5, 0], [W - 3, 1]] as const) {
      b.vline(ex, H - 10 + hop + lean, H - 6 + hop, c); b.vline(ex + 1, H - 10 + hop + lean, H - 6 + hop, c);
      b.vline(ex + (lean ? 1 : 0), H - 9 + hop + lean, H - 7 + hop, inner);
    }
    b.disc(1.5, H - 4 + hop, 1.3, c2);
    b.set(W - 3, H - 6 + hop, hex('#141018')); b.set(W - 4, H - 6 + hop, hex('#ffffff'));
    b.set(W - 1, H - 5 + hop, inner); b.set(W - 3, H - 4 + hop, hex('#f2868a', 150));
    b.hline(2, 3, H - 1, shade(c, 0.75)); b.hline(W - 5, W - 4, H - 1, shade(c, 0.75));
  },
  bird(b, c, c2, f, W, H) {
    const up = f % 2 === 0;
    b.ellipse(W / 2, H / 2 + 0.5, W / 2 - 1.5, H / 3, c);
    b.disc(W - 3, H / 2 - 1, 1.8, c);
    b.set(W - 1, Math.round(H / 2 - 1), c2); b.set(W - 3, Math.round(H / 2 - 2), hex('#141018'));
    b.line(1, H / 2, 0, H / 2 + 2, shade(c, 0.7));
    if (up) b.line(W / 2 - 1, H / 2, W / 2 - 3, 0, c2); else b.line(W / 2 - 1, H / 2, W / 2 - 3, H - 1, c2);
    b.line(W / 2, H / 2, up ? W / 2 - 2 : W / 2 - 2, up ? 1 : H - 2, shade(c2, 0.85));
  },
  bat(b, c, c2, f, W, H) {
    const up = f % 2 === 0;
    b.ellipse(W / 2, H / 2, 2, 2, c);
    b.set(W / 2 - 1, H / 2 - 2, c); b.set(W / 2 + 1, H / 2 - 2, c);
    for (let s = -1; s <= 1; s += 2) {
      const x1 = W / 2 + s * (W / 2 - 0.5);
      b.line(W / 2, H / 2, x1, up ? 0 : H - 1, c2);
      b.line(W / 2, H / 2 + 1, x1, up ? 1 : H - 2, c);
    }
    b.set(W / 2 + 1, H / 2 - 1, hex('#ff4040'));
  },
  fish(b, c, c2, f, W, H) {
    b.ellipse(W / 2 + 1, H / 2, W / 2 - 1.5, H / 2 - 0.5, c);
    b.hline(3, W - 3, Math.round(H / 2 + 1), c2);
    const t = f % 2 ? 1 : 0;
    b.line(1, H / 2, 0, t ? 0 : 1, c); b.line(1, H / 2, 0, t ? H - 2 : H - 1, c);
    b.set(W - 3, Math.round(H / 2 - 1), hex('#141018'));
  },
  frog(b, c, c2, f, W, H) {
    const hop = f % 2 ? -1 : 0;
    b.ellipse(W / 2, H - 2.5 + hop, W / 2 - 0.5, 2.2, c);
    b.hline(1, W - 2, H - 1 + hop, c2);
    b.set(W - 3, H - 5 + hop, c2); b.set(W - 2, H - 5 + hop, hex('#141018'));
  },
  crab(b, c, c2, f, W, H) {
    b.ellipse(W / 2, H - 3, W / 2 - 1.5, 2, c);
    for (let i = 0; i < 3; i++) { const o = (f + i) % 2; b.set(2 + i * 2, H - 1 + 0 * o, shade(c, 0.7)); b.set(W - 3 - i * 2, H - 1, shade(c, 0.7)); }
    b.set(0, H - 5, c2); b.set(1, H - 5, c); b.set(W - 1, H - 5, c2); b.set(W - 2, H - 5, c);
    b.set(W / 2 - 1, H - 5, hex('#141018')); b.set(W / 2 + 1, H - 5, hex('#141018'));
  },
  snake(b, c, c2, f, W, H) {
    for (let x = 0; x < W - 2; x++) {
      const y = H - 2 - Math.round((Math.sin(x * 0.9 + f * 1.6) + 1) * 0.8);
      b.set(x, y, c); b.set(x, y + 1, x % 3 === 0 ? c2 : shade(c, 0.8));
    }
    b.rect(W - 3, H - 4, 3, 2, c); b.set(W - 1, H - 4, hex('#141018')); b.set(W, H - 3, hex('#d03030'));
  },
  lizard(b, c, c2, f, W, H) {
    b.ellipse(W / 2, H - 2.5, W / 3, 1.6, c);
    b.line(0, H - 2, W / 4, H - 3, c);
    b.disc(W - 2.5, H - 3, 1.5, c);
    const o = f % 2;
    b.set(W / 3 - o, H - 1, shade(c, 0.7)); b.set((2 * W) / 3 + o, H - 1, shade(c, 0.7));
    b.hline(W / 3, (2 * W) / 3, H - 4, c2); b.set(W - 2, H - 4, hex('#141018'));
  },
  scorpion(b, c, c2, f, W, H) {
    b.ellipse(W / 2 - 1, H - 2.5, W / 3, 1.8, c);
    b.line(2, H - 3, 1, H - 6, c); b.line(1, H - 6, 3, H - 8 + (f % 2), c); b.set(4, H - 8 + (f % 2), c2);
    b.set(W - 2, H - 3, c); b.set(W - 1, H - 4, c); b.set(W - 1, H - 2, c);
    for (let i = 0; i < 3; i++) b.set(4 + i * 2 + (f % 2), H - 1, shade(c, 0.7));
  },
  blob(b, c, c2, f, W, H) {
    // A cute slime: a squishy dome with a shine, big glinting eyes, a smile and rosy cheeks.
    const sq = f % 2 ? 1 : 0;
    const col = withAlpha(c, 225), dark = withAlpha(shade(c, 0.72), 235);
    const ry = (H - 1 - sq) / 2;
    b.ellipse(W / 2, H - 1 - ry, W / 2 - 0.5 + sq * 0.5, ry + 0.5, col);
    b.hline(1 - sq, W - 2 + sq, H - 1, dark);
    b.hline(2, W - 3, H - 2, withAlpha(shade(c, 0.86), 230));
    const top = Math.ceil(H - 1 - ry * 2);
    b.set(2, top + 2, withAlpha(c2, 240)); b.set(3, top + 1, hex('#ffffff', 230)); b.set(2, top + 3, withAlpha(c2, 200));
    const ey = Math.round(H / 2) - 1 + sq, cx = Math.floor(W / 2);
    for (const ex of [cx - 2, cx + 1]) { b.vline(ex, ey, ey + 1, hex('#1a1630')); b.set(ex, ey, hex('#ffffff')); }
    b.set(cx - 1, ey + 2, hex('#1a1630')); b.set(cx, ey + 2, hex('#1a1630'));
    b.set(cx - 3, ey + 2, hex('#ff8aa0', 170)); b.set(cx + 2, ey + 2, hex('#ff8aa0', 170));
  },
  crawler(b, c, c2, f, W, H) {
    b.ellipse(W / 2 - 1, H - 4, W / 2 - 2, 2.5, c);
    b.disc(W - 3, H - 4, 2, shade(c, 0.85));
    for (let i = 0; i < 4; i++) { const x = 3 + i * Math.max(2, Math.floor((W - 6) / 4)); const o = (f + i) % 2; b.line(x, H - 3, x - 1 + o * 2, H - 1, c2); }
    b.set(W - 2, H - 5, hex('#ff5030')); b.set(W - 1, H - 3, c2);
  },
  imp(b, c, c2, f, W, H) {
    const up = f % 2 === 0;
    b.rect(W / 2 - 1, H / 2, 3, H / 2 - 2, c);
    b.disc(W / 2 + 0.5, H / 2 - 1, 2, c);
    b.set(W / 2 - 1, H / 2 - 4, c2); b.set(W / 2 + 2, H / 2 - 4, c2);
    b.line(W / 2 - 1, H / 2 + 1, 0, up ? 1 : H / 2 + 3, c2); b.line(W / 2 + 1, H / 2 + 1, W - 1, up ? 1 : H / 2 + 3, c2);
    b.set(W / 2 + 1, H / 2 - 1, hex('#ffe060'));
    b.vline(W / 2 - 1, H - 2, H - 1, shade(c, 0.6)); b.vline(W / 2 + 1, H - 2, H - 1, shade(c, 0.6));
  },
  golem(b, c, c2, f, W, H) {
    const dark = shade(c, 0.7), light = mix(c, hex('#ffffff'), 0.2);
    const o = f % 2;
    b.rect(W * 0.3, H * 0.62, W * 0.14, H * 0.38, dark); b.rect(W * 0.56, H * 0.62, W * 0.14, H * 0.38 - o, dark);
    b.rect(W * 0.2, H * 0.25, W * 0.6, H * 0.4, c);
    b.hline(W * 0.2, W * 0.8, H * 0.25, light);
    b.rect(W * 0.32, H * 0.06, W * 0.36, H * 0.2, c); b.hline(W * 0.32, W * 0.68, H * 0.06, light);
    b.rect(W * 0.05, H * 0.28 + o, W * 0.14, H * 0.42, dark); b.rect(W * 0.81, H * 0.28 - o, W * 0.14, H * 0.42, dark);
    b.rect(W * 0.42, H * 0.36, W * 0.16, H * 0.12, c2); b.rect(W * 0.46, H * 0.39, W * 0.08, H * 0.06, hex('#ffffff'));
    b.rect(W * 0.52, H * 0.12, W * 0.08, H * 0.05, c2);
    for (let i = 0; i < 6; i++) { const x = Math.floor(W * 0.22 + ((i * 7) % (W * 0.56))), y = Math.floor(H * 0.3 + ((i * 5) % (H * 0.3))); b.set(x, y, dark); }
  },
};

export const CREATURE_FRAMES = 4;
const HEADROOM: Record<string, number> = { rabbit: 5 };

export function paintCreature(sp: SpeciesArchetypeDef): CreatureSheet {
  const body = sp.body ?? { w: 1, h: 1, move: 'walk', shape: 'blob' };
  const W = Math.max(5, Math.round(body.w * TS) + 2), H = Math.max(4, Math.round(body.h * TS) + 1);
  const c = vivid(hex(sp.color ?? '#808080'), 1.2, 1.06), c2 = vivid(hex(body.color2 ?? '#c0c0c0'), 1.2, 1.04);
  const painter = CREATURES[body.shape ?? ''] ?? CREATURES.blob!;
  const frames: PixelBuf[] = [];
  // Some shapes draw above their body box (a rabbit's ears); the sprite is bottom-anchored.
  const extra = HEADROOM[body.shape ?? ''] ?? 0;
  for (let f = 0; f < CREATURE_FRAMES; f++) {
    const b = new PixelBuf(W + 1, H + 1 + extra);
    painter(b, c, c2, f, W, H + extra, sp.id);
    // One free row on top so heads and ears keep their outline.
    const framed = new PixelBuf(W + 1, H + 2 + extra);
    framed.blit(b, 0, 1);
    framed.outline(withAlpha(shade(c, 0.22), 235));
    frames.push(framed);
  }
  void rngFor;
  return { w: W + 1, h: H + 2 + extra, frames };
}
