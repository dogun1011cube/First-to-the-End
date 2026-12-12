/**
 * Pixel-art icons for the HUD (16×16, dark outline): panel buttons (backpack, anvil, map, menu,
 * character, research, village, factory), the info pill (sun, moon, tree, thermometer) and the
 * vital bars (heart, bolt, drumstick, drop, bubble, flame). Pure PixelBuf code.
 */
import { PixelBuf, hex, mix, shade, type RGBA } from './pixel';

export const UI_ICON = 16;
const OUT = hex('#1a1428');

type IconPainter = (b: PixelBuf) => void;

const box = (b: PixelBuf, x: number, y: number, w: number, h: number, c: RGBA) => {
  b.rect(x, y, w, h, c);
  b.hline(x, x + w - 1, y, mix(c, hex('#ffffff'), 0.3));
  b.hline(x, x + w - 1, y + h - 1, shade(c, 0.7));
};

const ICONS: Record<string, IconPainter> = {
  backpack(b) {
    const c = hex('#c07a3a'), d = hex('#8a5226');
    b.rect(5, 2, 6, 3, d); for (let x = 6; x <= 9; x++) b.clearPx(x, 3);
    box(b, 3, 4, 10, 10, c);
    b.rect(3, 4, 10, 3, mix(c, hex('#ffffff'), 0.2));
    box(b, 5, 8, 6, 4, d);
    b.set(8, 9, hex('#f0c040'));
    b.vline(2, 6, 12, d); b.vline(13, 6, 12, d);
  },
  anvil(b) {
    const c = hex('#8a92a6'), d = hex('#5a6072');
    b.rect(2, 4, 12, 3, c); b.hline(2, 13, 4, hex('#c8d0e0'));
    b.rect(0, 4, 2, 2, c);
    b.rect(5, 7, 6, 3, d);
    b.rect(3, 10, 10, 3, c); b.hline(3, 12, 12, d);
    b.set(12, 2, hex('#ffb040')); b.set(13, 1, hex('#ffe080')); b.set(10, 1, hex('#ffb040'));
  },
  map(b) {
    const c = hex('#f0dca8'), d = hex('#c8a868');
    b.rect(2, 3, 12, 10, c);
    b.vline(6, 3, 12, d); b.vline(10, 3, 12, d);
    b.rect(3, 6, 2, 2, hex('#6ab04a')); b.rect(7, 8, 3, 2, hex('#4a90d8')); b.rect(11, 5, 2, 3, hex('#6ab04a'));
    b.set(12, 10, hex('#e04040')); b.set(11, 9, hex('#e04040')); b.set(13, 9, hex('#e04040'));
    b.hline(2, 13, 3, mix(c, hex('#ffffff'), 0.4));
  },
  menu(b) {
    const c = hex('#e8ecf8');
    for (const y of [3, 7, 11]) { b.rect(2, y, 12, 2, c); b.hline(2, 13, y + 1, hex('#a8b4d0')); }
  },
  character(b) {
    const skin = hex('#f2c8a0'), hair = hex('#3a2a4a'), cloth = hex('#4a70c0');
    b.disc(8, 6, 4.2, skin); b.rect(4, 2, 8, 3, hair); b.set(4, 5, hair); b.set(11, 5, hair);
    b.set(6, 6, OUT); b.set(10, 6, OUT);
    b.rect(3, 11, 10, 4, cloth); b.hline(3, 12, 11, hex('#d83a3a'));
  },
  research(b) {
    const glass = hex('#e8f4ff'), liq = hex('#a060e0');
    b.rect(6, 1, 4, 5, glass); b.hline(5, 10, 1, hex('#c0c8d8'));
    b.disc(8, 10.5, 4.6, glass); b.disc(8, 11, 3.6, liq);
    b.set(6, 9, hex('#e0c0ff')); b.set(9, 12, hex('#e0c0ff')); b.set(7, 12, hex('#ffffff'));
  },
  village(b) {
    const wall = hex('#f0e0c0'), roof = hex('#d8483a');
    for (let k = 0; k < 6; k++) b.hline(7 - k, 8 + k, 2 + k, roof);
    b.hline(2, 13, 7, shade(roof, 0.7));
    b.rect(3, 8, 10, 6, wall); b.rect(7, 10, 2, 4, hex('#8a5a32')); b.rect(4, 9, 2, 2, hex('#ffd060')); b.rect(10, 9, 2, 2, hex('#ffd060'));
  },
  factory(b) {
    const c = hex('#a8b0c4');
    b.disc(8, 8, 6, c); b.disc(8, 8, 3, hex('#5a6072')); b.disc(8, 8, 1.6, hex('#2a2a3a'));
    for (const [x, y] of [[7, 0], [7, 14], [0, 7], [14, 7], [2, 2], [12, 2], [2, 12], [12, 12]] as const) b.rect(x, y, 2, 2, c);
  },
  sun(b) {
    b.disc(8, 8, 4.4, hex('#ffd23c')); b.disc(7.4, 7.4, 2.6, hex('#fff1a0'));
    for (const [x, y] of [[7, 0], [7, 14], [0, 7], [14, 7], [2, 2], [12, 2], [2, 12], [12, 12]] as const) b.rect(x, y, 2, 2, hex('#ffd447'));
  },
  moon(b) {
    b.disc(8, 8, 5.5, hex('#f4f0dc'));
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const dx = x + 0.5 - 10.5, dy = y + 0.5 - 6; if (dx * dx + dy * dy < 4.4 * 4.4) b.clearPx(x, y); }
    b.set(5, 9, hex('#d8d2bc'));
  },
  tree(b) {
    b.rect(7, 10, 2, 5, hex('#8a5a32'));
    for (let k = 0; k < 4; k++) b.hline(7 - k, 8 + k, 1 + k * 2, hex('#3a9a3a'));
    for (let k = 0; k < 4; k++) b.hline(6 - k, 9 + k, 2 + k * 2, hex('#3a9a3a'));
    b.hline(3, 12, 9, hex('#2a7a2a')); b.set(6, 4, hex('#8adc62')); b.set(5, 6, hex('#8adc62'));
  },
  thermo(b) {
    b.rect(6, 1, 4, 10, hex('#f0f0f8')); b.disc(8, 12, 3.2, hex('#f0f0f8'));
    b.vline(7, 5, 11, hex('#e04040')); b.vline(8, 5, 11, hex('#e04040')); b.disc(8, 12, 2.2, hex('#e04040'));
    b.set(7, 12, hex('#ff9090'));
  },
  heart(b) {
    const c = hex('#ff4a5a');
    b.disc(5, 6, 3.4, c); b.disc(11, 6, 3.4, c);
    for (let k = 0; k < 7; k++) b.hline(2 + k, 13 - k, 7 + k, c);
    b.set(4, 4, hex('#ffd0d4')); b.set(5, 4, hex('#ffb0b8')); b.set(4, 5, hex('#ffb0b8'));
  },
  bolt(b) {
    const c = hex('#4ac0ff');
    for (let k = 0; k < 7; k++) b.hline(9 - k, 10 - k + 2, 1 + k, c);
    b.hline(4, 11, 8, c);
    for (let k = 0; k < 6; k++) b.hline(8 - k + 2, 10 - k + 2, 9 + k, c);
    b.set(9, 2, hex('#d0f0ff'));
  },
  food(b) {
    b.disc(6, 6, 4.5, hex('#c8763a')); b.disc(5, 5, 2, hex('#e8a060'));
    b.line(9, 9, 13, 13, hex('#f0e8d8')); b.set(14, 12, hex('#f0e8d8')); b.set(12, 14, hex('#f0e8d8'));
  },
  drop(b) {
    const c = hex('#4a9cf0');
    for (let k = 0; k < 6; k++) b.hline(8 - Math.floor(k / 2), 8 + Math.floor(k / 2), 1 + k, c);
    b.disc(8, 10, 4.2, c); b.set(6, 9, hex('#d0ecff')); b.set(6, 10, hex('#a0d4ff'));
  },
  bubble(b) {
    b.disc(8, 8, 5.4, hex('#a0e8ff', 220)); b.disc(8, 8, 4.2, hex('#d8f6ff', 160)); b.set(6, 5, hex('#ffffff'));
  },
  flame(b) {
    b.disc(8, 10, 4.4, hex('#ff7030'));
    for (let k = 0; k < 6; k++) b.hline(8 - Math.floor(k / 2), 8 + Math.floor(k / 2), 2 + k, hex('#ff7030'));
    b.disc(8, 11, 2.4, hex('#ffd060'));
  },
  smile(b) {
    b.disc(8, 8, 6, hex('#ffd23c')); b.disc(7, 7, 4, hex('#ffe070'));
    b.vline(6, 5, 7, OUT); b.vline(10, 5, 7, OUT);
    b.hline(6, 10, 11, OUT); b.set(5, 10, OUT); b.set(11, 10, OUT);
  },
  more(b) {
    for (const x of [2, 7, 12]) b.rect(x, 7, 3, 3, hex('#e8ecf8'));
  },
};

export const UI_ICON_NAMES = Object.keys(ICONS);

/** Paint a HUD icon; unknown names give an empty (outlined) square. */
export function paintUiIcon(name: string): PixelBuf {
  const b = new PixelBuf(UI_ICON, UI_ICON);
  const p = ICONS[name];
  if (p) p(b);
  else { b.rect(3, 3, 10, 10, hex('#808080')); }
  b.outline(OUT);
  return b;
}
