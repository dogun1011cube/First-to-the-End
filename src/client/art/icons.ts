/**
 * Procedural 16×16 item icons. The painter is picked from the item's role (placeable tile/wall/
 * object, tool type, weapon kind, armor slot, food, material keywords) and colored from the item's
 * `color`, so every content item — including modded ones — gets a readable pixel icon.
 */
import type { ItemDef, TileDef, WallDef, ObjectDef } from '../../sim/content/types';
import { PixelBuf, hex, mix, shade, withAlpha, type RGBA } from './pixel';
import { paintBase } from './tileart';
import { paintObject } from './sprites';

export const ICON = 16;

export interface IconSources {
  tile(id: string): TileDef | undefined;
  wall(id: string): WallDef | undefined;
  object(id: string): ObjectDef | undefined;
}

const WOOD = hex('#8a5a32'), WOOD_D = hex('#5a3a1e'), OUT = hex('#16121c');

type IconPainter = (b: PixelBuf, c: RGBA, def: ItemDef) => void;

const handle = (b: PixelBuf, x0: number, y0: number, x1: number, y1: number) => {
  b.line(x0, y0, x1, y1, WOOD);
  b.line(x0 + 1, y0, x1 + 1, y1, WOOD_D);
};

const P: Record<string, IconPainter> = {
  pickaxe(b, c) {
    handle(b, 3, 13, 10, 6);
    const l = mix(c, hex('#ffffff'), 0.35);
    b.line(4, 3, 9, 3, c); b.line(9, 3, 13, 7, c); b.line(13, 7, 13, 11, c);
    b.line(5, 2, 9, 2, l); b.line(10, 3, 14, 7, shade(c, 0.7)); b.set(3, 4, c); b.set(14, 12, c);
  },
  axe(b, c) {
    handle(b, 4, 14, 10, 4);
    b.rect(9, 2, 4, 6, c); b.rect(12, 3, 2, 4, c); b.vline(14, 4, 6, mix(c, hex('#ffffff'), 0.4)); b.vline(9, 3, 7, shade(c, 0.7));
  },
  hammer(b, c) {
    handle(b, 4, 14, 9, 6);
    b.rect(6, 2, 8, 5, c); b.hline(6, 13, 2, mix(c, hex('#ffffff'), 0.35)); b.hline(6, 13, 6, shade(c, 0.6));
  },
  shovel(b, c) {
    handle(b, 3, 14, 10, 6);
    b.rect(9, 2, 5, 5, c); b.set(14, 2, withAlpha(c, 0)); b.line(10, 7, 9, 7, shade(c, 0.6)); b.hline(9, 13, 2, mix(c, hex('#ffffff'), 0.35));
  },
  sickle(b, c) {
    handle(b, 4, 14, 7, 9);
    for (let a = 0; a < 18; a++) { const t = (a / 17) * Math.PI * 1.1; b.set(Math.round(9 + Math.cos(t + 3.4) * 5), Math.round(6 + Math.sin(t + 3.4) * 5), c); }
    b.line(7, 9, 9, 6, c);
  },
  hoe(b, c) {
    handle(b, 3, 14, 11, 4);
    b.rect(9, 2, 5, 2, c); b.rect(12, 4, 2, 3, c); b.hline(9, 13, 2, mix(c, hex('#ffffff'), 0.35)); b.vline(13, 4, 6, shade(c, 0.65));
  },
  drill(b, c) {
    b.rect(2, 6, 7, 6, c); b.hline(2, 8, 6, mix(c, hex('#ffffff'), 0.3)); b.rect(3, 12, 3, 3, shade(c, 0.6));
    for (let i = 0; i < 5; i++) b.vline(9 + i, 7 + Math.floor(i / 2), 11 - Math.floor(i / 2), i % 2 ? hex('#c0c8d0') : hex('#8a929c'));
  },
  knife(b, c) {
    b.line(3, 13, 6, 10, WOOD_D); b.line(4, 13, 7, 10, WOOD);
    b.line(7, 9, 13, 3, c); b.line(8, 9, 13, 4, mix(c, hex('#ffffff'), 0.4));
  },
  scanner(b, c) {
    b.rect(3, 3, 10, 11, c); b.rect(5, 5, 6, 4, hex('#1a3a3a')); b.hline(6, 9, 6, hex('#4af0c0')); b.set(6, 8, hex('#4af0c0'));
    b.set(5, 11, hex('#f04040')); b.set(8, 11, hex('#40f040')); b.set(11, 11, hex('#f0d040'));
  },
  sword(b, c) {
    b.line(4, 11, 13, 2, c); b.line(5, 11, 13, 3, mix(c, hex('#ffffff'), 0.45)); b.line(4, 12, 12, 3, shade(c, 0.7));
    b.line(2, 9, 6, 13, hex('#c8a040')); b.line(2, 14, 4, 12, WOOD_D); b.set(1, 15, hex('#c8a040'));
  },
  spear(b, c) {
    handle(b, 2, 14, 10, 6);
    b.line(10, 5, 13, 2, c); b.set(11, 3, c); b.set(12, 4, c); b.set(13, 2, mix(c, hex('#ffffff'), 0.4));
  },
  club(b, c) {
    b.line(3, 13, 9, 7, WOOD_D);
    b.disc(11, 5, 3.4, c); b.set(10, 3, mix(c, hex('#ffffff'), 0.3)); b.set(13, 6, shade(c, 0.6));
  },
  bow(b, c) {
    for (let a = 0; a < 20; a++) { const t = -1.2 + (a / 19) * 2.4; b.set(Math.round(5 + Math.cos(t) * 7), Math.round(8 + Math.sin(t) * 7), c); b.set(Math.round(5 + Math.cos(t) * 6), Math.round(8 + Math.sin(t) * 7), shade(c, 0.7)); }
    b.vline(7, 1, 15, hex('#e8e0d0'));
  },
  crossbow(b, c) {
    b.line(3, 12, 12, 3, WOOD); b.line(4, 12, 12, 4, WOOD_D);
    b.line(5, 3, 13, 11, c); b.line(5, 3, 8, 8, hex('#e8e0d0')); b.line(13, 11, 8, 8, hex('#e8e0d0'));
  },
  gun(b, c) {
    b.rect(3, 6, 10, 3, c); b.rect(3, 9, 3, 5, shade(c, 0.7)); b.hline(3, 12, 6, mix(c, hex('#ffffff'), 0.3));
    b.rect(12, 5, 2, 5, hex('#4af0e0')); b.set(7, 10, shade(c, 0.5));
  },
  arrow(b, c) {
    b.line(2, 13, 12, 3, WOOD); b.set(13, 2, c); b.set(12, 2, c); b.set(13, 3, c);
    b.set(2, 12, hex('#e8e8e8')); b.set(3, 14, hex('#e8e8e8')); b.set(1, 13, hex('#c8c8c8'));
  },
  cell(b, c) {
    b.rect(5, 3, 6, 11, c); b.rect(7, 2, 2, 1, shade(c, 0.6)); b.rect(6, 5, 4, 2, hex('#ffffff')); b.rect(6, 9, 4, 3, shade(c, 0.6));
  },
  helmet(b, c) {
    b.ellipse(8, 8, 6, 5.5, c); b.rect(2, 8, 12, 5, withAlpha(c, 0)); b.rect(2, 8, 12, 2, shade(c, 0.75));
    for (let y = 8; y < 13; y++) b.hline(2, 13, y, y < 10 ? shade(c, 0.75) : withAlpha(c, 0));
    b.clearPx(2, 10); b.hline(4, 11, 4, mix(c, hex('#ffffff'), 0.3));
  },
  hat(b, c) {
    b.ellipse(8, 10, 7, 2, c); b.ellipse(8, 7, 4, 3.5, c); b.hline(4, 11, 9, shade(c, 0.6)); b.hline(6, 10, 4, mix(c, hex('#ffffff'), 0.25));
  },
  chest(b, c) {
    b.rect(3, 3, 10, 10, c); b.rect(1, 3, 3, 5, c); b.rect(12, 3, 3, 5, c);
    b.rect(6, 2, 4, 2, withAlpha(c, 0)); b.clearPx(6, 3); b.clearPx(9, 3);
    b.vline(8, 4, 12, shade(c, 0.7)); b.hline(3, 12, 3, mix(c, hex('#ffffff'), 0.3));
  },
  legs(b, c) {
    b.rect(4, 2, 8, 3, c); b.rect(4, 5, 3, 9, c); b.rect(9, 5, 3, 9, c); b.hline(4, 11, 2, mix(c, hex('#ffffff'), 0.25)); b.hline(4, 11, 4, shade(c, 0.6));
  },
  boots(b, c) {
    b.rect(3, 4, 3, 8, c); b.rect(3, 11, 5, 3, c); b.rect(9, 4, 3, 8, shade(c, 0.85)); b.rect(9, 11, 5, 3, shade(c, 0.85)); b.hline(3, 7, 13, shade(c, 0.5));
  },
  gloves(b, c) {
    b.rect(4, 5, 7, 8, c); for (let i = 0; i < 4; i++) b.vline(4 + i * 2, 2, 5, c); b.rect(11, 7, 2, 3, c); b.hline(4, 10, 12, shade(c, 0.6));
  },
  shield(b, c) {
    b.rect(3, 2, 10, 8, c); b.ellipse(8, 10, 5, 4, c); b.vline(8, 2, 13, shade(c, 0.6)); b.hline(3, 12, 6, shade(c, 0.6)); b.set(8, 6, hex('#c8a040'));
  },
  bag(b, c) {
    b.ellipse(8, 10, 5.5, 4.5, c); b.rect(5, 4, 6, 3, shade(c, 0.85)); b.hline(5, 10, 6, shade(c, 0.5)); b.rect(6, 9, 4, 3, shade(c, 0.75));
  },
  ring(b, c) {
    for (let a = 0; a < 24; a++) { const t = (a / 24) * Math.PI * 2; b.set(Math.round(8 + Math.cos(t) * 4), Math.round(9 + Math.sin(t) * 4), hex('#d8b040')); }
    b.disc(8, 4.5, 2, c); b.set(7, 4, hex('#ffffff'));
  },
  charm(b, c) {
    b.line(4, 2, 8, 7, hex('#c8c0a0')); b.line(12, 2, 8, 7, hex('#c8c0a0'));
    b.disc(8, 10, 3.5, c); b.set(7, 9, hex('#ffffff'));
  },
  suit(b, c) {
    P.chest!(b, c, {} as ItemDef);
    b.rect(6, 5, 4, 3, hex('#4af0e0'));
  },
  ore(b, c) {
    b.ellipse(8, 9, 6, 4.8, hex('#5a5a62')); b.ellipse(7, 8, 4, 3, hex('#6e6e78'));
    for (const [x, y] of [[5, 7], [9, 9], [7, 11], [11, 7]] as const) { b.rect(x, y, 2, 2, c); b.set(x, y, mix(c, hex('#ffffff'), 0.45)); }
  },
  ingot(b, c) {
    for (let y = 0; y < 5; y++) b.hline(3 + (4 - y), 12 - (4 - y) + 1, 6 + y, y === 0 ? mix(c, hex('#ffffff'), 0.4) : c);
    b.rect(3, 11, 11, 2, shade(c, 0.7)); b.line(4, 11, 7, 6, mix(c, hex('#ffffff'), 0.25));
  },
  log(b, c) {
    b.rect(2, 6, 11, 6, c); b.hline(2, 12, 6, mix(c, hex('#ffffff'), 0.2)); b.hline(2, 12, 11, shade(c, 0.6));
    b.ellipse(13, 9, 2, 3, hex('#c8a070')); b.set(13, 9, shade(c, 0.6));
  },
  plank(b, c) {
    b.rect(2, 5, 12, 3, c); b.rect(2, 9, 12, 3, c); b.hline(2, 13, 5, mix(c, hex('#ffffff'), 0.25)); b.hline(2, 13, 9, mix(c, hex('#ffffff'), 0.25));
    b.hline(2, 13, 7, shade(c, 0.65)); b.hline(2, 13, 11, shade(c, 0.65));
  },
  stick(b) { b.line(3, 13, 12, 3, WOOD); b.line(4, 13, 13, 3, WOOD_D); b.set(8, 7, WOOD_D); b.set(9, 6, hex('#5a8a3a')); },
  fiber(b, c) { for (let i = 0; i < 5; i++) b.line(4 + i * 2, 14, 6 + i, 2 + (i % 2) * 2, i % 2 ? c : shade(c, 0.75)); },
  rope(b, c) {
    for (let a = 0; a < 3; a++) b.ellipse(8, 5 + a * 3, 5 - a * 0.5, 2, c);
    for (let a = 0; a < 3; a++) b.ellipse(8, 5 + a * 3, 3.5 - a * 0.5, 1, withAlpha(c, 0));
    b.line(11, 12, 13, 15, c);
  },
  rock(b, c) {
    b.ellipse(8, 9.5, 6, 4.5, c); b.ellipse(7, 8.5, 3.5, 2.5, mix(c, hex('#ffffff'), 0.2)); b.set(10, 11, shade(c, 0.6)); b.set(5, 11, shade(c, 0.7));
  },
  lump(b, c) { b.ellipse(8, 10, 5.5, 4, c); b.ellipse(7, 9, 3, 2, mix(c, hex('#ffffff'), 0.25)); },
  gem(b, c) {
    b.line(4, 6, 8, 2, c); b.line(8, 2, 12, 6, c); b.line(12, 6, 8, 13, c); b.line(8, 13, 4, 6, c);
    for (let y = 3; y < 13; y++) for (let x = 4; x < 13; x++) if (Math.abs(x - 8) <= (y < 6 ? y - 2 : (13 - y) * 0.6)) b.set(x, y, y < 6 ? mix(c, hex('#ffffff'), 0.4) : c);
    b.set(7, 4, hex('#ffffff'));
  },
  sheet(b, c) {
    b.rect(2, 4, 12, 9, c); b.hline(2, 13, 4, mix(c, hex('#ffffff'), 0.25)); b.set(2, 12, withAlpha(c, 0)); b.set(13, 4, withAlpha(c, 0)); b.line(3, 11, 7, 7, shade(c, 0.75));
  },
  bone(b) {
    const w = hex('#ece4d0');
    b.line(4, 12, 12, 4, w); b.line(5, 12, 12, 5, w); b.disc(3.5, 12.5, 1.6, w); b.disc(12.5, 3.5, 1.6, w); b.disc(3.5, 11, 1.2, w); b.disc(12.5, 5, 1.2, w);
  },
  gel(b, c) { b.ellipse(8, 10, 5.5, 4, withAlpha(c, 220)); b.set(6, 8, hex('#ffffff')); b.set(7, 8, withAlpha(hex('#ffffff'), 150)); },
  flask(b, c, def) {
    const empty = def.id === 'empty_flask';
    b.rect(6, 2, 4, 4, withAlpha(hex('#c8e0f0'), 200)); b.rect(6, 1, 4, 1, WOOD);
    b.ellipse(8, 10, 5, 4.5, withAlpha(hex('#c8e0f0'), 160));
    if (!empty) b.ellipse(8, 11, 4, 3, c);
    b.set(6, 8, hex('#ffffff'));
  },
  berries(b, c) { for (const [x, y] of [[6, 9], [10, 9], [8, 6], [8, 11], [11, 6]] as const) { b.disc(x, y, 2, c); b.set(x - 1, y - 1, mix(c, hex('#ffffff'), 0.5)); } b.line(8, 2, 8, 5, hex('#3a7a2a')); },
  meat(b, c) { b.ellipse(9, 8, 5, 4, c); b.ellipse(9, 8, 3, 2, mix(c, hex('#ffffff'), 0.25)); b.line(2, 14, 5, 11, hex('#ece4d0')); b.disc(2.5, 13.5, 1.3, hex('#ece4d0')); },
  fish(b, c) { b.ellipse(8, 8, 5.5, 3, c); b.line(2, 5, 3, 8, c); b.line(2, 11, 3, 8, c); b.set(11, 7, OUT); b.hline(5, 11, 9, mix(c, hex('#ffffff'), 0.4)); },
  bread(b, c) { b.ellipse(8, 9, 6, 4, c); b.hline(4, 12, 7, mix(c, hex('#ffffff'), 0.3)); for (const x of [5, 8, 11]) b.line(x, 7, x + 1, 9, shade(c, 0.7)); },
  bowl(b, c) { b.ellipse(8, 9, 6, 2.5, c); for (let y = 9; y < 13; y++) b.hline(2 + (y - 9), 13 - (y - 9), y, hex('#8a5a32')); b.set(6, 6, withAlpha(hex('#ffffff'), 150)); b.set(9, 5, withAlpha(hex('#ffffff'), 150)); },
  tuber(b, c) { b.ellipse(8, 9, 5, 4, c); b.set(6, 8, shade(c, 0.6)); b.set(10, 10, shade(c, 0.6)); b.set(9, 7, mix(c, hex('#ffffff'), 0.35)); },
  mushroom(b, c) { b.rect(7, 8, 3, 6, hex('#e8dcc8')); b.ellipse(8.5, 7, 6, 3.5, c); b.set(6, 6, hex('#ffffff')); b.set(10, 5, hex('#ffffff')); },
  bandage(b) { b.rect(3, 6, 10, 5, hex('#f0ece4')); b.rect(7, 6, 2, 5, hex('#d84040')); b.rect(6, 7, 4, 3, hex('#d84040')); b.rect(7, 6, 2, 5, hex('#d84040')); },
  medkit(b) { b.rect(2, 4, 12, 10, hex('#f0ece4')); b.rect(6, 2, 4, 2, hex('#8a8a8a')); b.rect(7, 6, 2, 6, hex('#d84040')); b.rect(5, 8, 6, 2, hex('#d84040')); },
  seeds(b, c) { for (const [x, y] of [[5, 8], [9, 6], [11, 10], [7, 11], [8, 9]] as const) { b.set(x, y, c); b.set(x + 1, y, shade(c, 0.7)); } },
  sapling(b, c) { b.vline(8, 6, 13, WOOD); b.ellipse(8, 5, 4, 3, c); b.ellipse(6, 7, 2, 1.5, c); b.rect(5, 13, 6, 2, hex('#5a3a22')); },
  gear(b, c) {
    b.disc(8, 8, 5, c); for (let a = 0; a < 8; a++) { const t = (a / 8) * Math.PI * 2; b.rect(Math.round(8 + Math.cos(t) * 6) - 1, Math.round(8 + Math.sin(t) * 6) - 1, 2, 2, c); }
    b.disc(8, 8, 2, withAlpha(c, 0)); for (let y = 6; y < 11; y++) for (let x = 6; x < 11; x++) if ((x - 8) ** 2 + (y - 8) ** 2 < 3) b.clearPx(x, y);
  },
  wire(b, c) { for (let a = 0; a < 3; a++) b.ellipse(8, 8, 6 - a * 2, 4 - a, c); b.ellipse(8, 8, 1, 1, withAlpha(c, 0)); b.line(13, 9, 15, 13, hex('#c87a3a')); },
  circuit(b, c) { b.rect(2, 3, 12, 10, c); b.rect(6, 6, 4, 4, OUT); for (const y of [4, 7, 10]) b.hline(3, 5, y, hex('#e8c040')); for (const y of [5, 8, 11]) b.hline(11, 13, y, hex('#e8c040')); },
  pipe(b, c) { b.rect(2, 6, 12, 4, c); b.hline(2, 13, 6, mix(c, hex('#ffffff'), 0.3)); b.rect(2, 5, 2, 6, shade(c, 0.7)); b.rect(12, 5, 2, 6, shade(c, 0.7)); },
  plate(b, c) { b.rect(2, 3, 12, 10, c); b.hline(2, 13, 3, mix(c, hex('#ffffff'), 0.3)); for (const [x, y] of [[3, 4], [12, 4], [3, 11], [12, 11]] as const) b.set(x, y, shade(c, 0.5)); },
  core(b, c) { b.disc(8, 8, 5.5, shade(c, 0.6)); b.disc(8, 8, 3.5, c); b.disc(8, 8, 1.5, hex('#ffffff')); },
  relic(b, c) { b.rect(5, 2, 6, 12, shade(c, 0.6)); b.rect(6, 3, 4, 10, c); b.hline(6, 9, 6, hex('#ffffff')); b.set(8, 9, hex('#ffffff')); b.outline(withAlpha(c, 120)); },
  scroll(b, c) { b.rect(3, 4, 10, 8, hex('#e8dcb8')); b.rect(2, 3, 2, 10, c); b.rect(12, 3, 2, 10, c); for (const y of [6, 8, 10]) b.hline(5, 10, y, hex('#8a7a5a')); },
  disk(b, c) { b.rect(3, 3, 10, 10, c); b.rect(5, 3, 6, 4, hex('#c8c8d0')); b.rect(5, 9, 6, 4, hex('#f0f0f0')); },
  coal(b, c) { P.rock!(b, c, {} as ItemDef); b.set(6, 8, hex('#3a3a44')); b.set(9, 10, hex('#3a3a44')); },
  chips(b, c) { for (const [x, y] of [[4, 6], [8, 9], [11, 5], [6, 11], [10, 12]] as const) { b.rect(x, y, 2, 1, c); b.set(x, y + 1, shade(c, 0.7)); } },
  pack(b, c) { P.bag!(b, c, {} as ItemDef); b.set(8, 10, hex('#e8e8e8')); },
  generic(b, c) { b.disc(8, 8, 5, c); b.disc(7, 7, 2, mix(c, hex('#ffffff'), 0.4)); },
};

/** Keyword → painter rules (checked in order on the item id). */
const KEYWORDS: Array<[RegExp, string]> = [
  [/flask|tea/, 'flask'], [/berr/, 'berries'], [/cooked_meat|raw_meat/, 'meat'], [/fish/, 'fish'], [/bread/, 'bread'], [/stew/, 'bowl'],
  [/potato|coconut/, 'tuber'], [/mushroom/, 'mushroom'], [/medkit/, 'medkit'], [/bandage/, 'bandage'], [/cactus_flesh|kelp/, 'fiber'],
  [/_ore$|uranium_ore/, 'ore'], [/ingot/, 'ingot'], [/log$/, 'log'], [/^plank$/, 'plank'], [/stick/, 'stick'], [/fiber|grain$|herb/, 'fiber'],
  [/^rope$/, 'rope'], [/flint|^stone$|granite|limestone|sandstone|slate|basalt/, 'rock'], [/clay|mud|dirt|sand$|gravel|ash|snowball/, 'lump'],
  [/quartz|crystal|obsidian/, 'gem'], [/hide|leather|cloth/, 'sheet'], [/bone/, 'bone'], [/gel/, 'gel'], [/coal|charcoal/, 'coal'], [/wood_chips/, 'chips'],
  [/sulfur/, 'lump'], [/scrap_metal|nails/, 'chips'], [/gear|motor/, 'gear'], [/wire/, 'wire'], [/circuit|processor|solar_cell/, 'circuit'],
  [/pipe/, 'pipe'], [/hull_plate|steel_frame/, 'plate'], [/thruster_core|exotic_matrix|warden_core|life_support/, 'core'], [/fuel_cell|uranium_rod|battery|energy_cell/, 'cell'],
  [/relic/, 'relic'], [/charter/, 'scroll'], [/data_sample/, 'disk'], [/silicon|plastic/, 'sheet'], [/crude_oil/, 'gel'], [/spoiled/, 'lump'],
  [/death_pack|backpack/, 'pack'], [/seeds/, 'seeds'], [/sapling/, 'sapling'], [/glass$/, 'gem'], [/^brick$|concrete/, 'ingot'],
];

export function iconKind(def: ItemDef): string {
  const id = def.id;
  if (def.tool) return def.tool.type in P ? def.tool.type : 'pickaxe';
  if (def.weapon) {
    if (def.place?.object) return 'object';
    if (def.weapon.kind === 'ranged') return /crossbow/.test(id) ? 'crossbow' : /bow/.test(id) ? 'bow' : 'gun';
    if (def.weapon.kind !== 'melee') return 'gun';
    if (/spear/.test(id)) return 'spear';
    if (/club|mace/.test(id)) return 'club';
    if (/knife|dagger/.test(id)) return 'knife';
    return 'sword';
  }
  if (def.equip) {
    const s = def.equip.slot;
    if (s === 'head') return /hat|hood/.test(id) ? 'hat' : 'helmet';
    if (s === 'body') return /suit/.test(id) ? 'suit' : 'chest';
    if (s === 'legs') return 'legs';
    if (s === 'feet') return 'boots';
    if (s === 'hands') return 'gloves';
    if (s === 'offhand') return 'shield';
    if (s === 'back') return 'bag';
    if (/ring/.test(id)) return 'ring';
    return 'charm';
  }
  if (def.category === 'ammo') return /arrow|bolt/.test(id) ? 'arrow' : 'cell';
  for (const [re, k] of KEYWORDS) if (re.test(id)) return k;
  if (def.place?.object) return 'object';
  if (def.place?.wall) return 'wall';
  if (def.place?.tile) return 'block';
  return 'generic';
}

function scale2(src: PixelBuf, dst: PixelBuf, sx: number, sy: number, n: number, dx: number, dy: number): void {
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const c = src.get(sx + x, sy + y);
    if (c[3] === 0) continue;
    dst.rect(dx + x * 2, dy + y * 2, 2, 2, c);
  }
}

export function paintIcon(def: ItemDef, src: IconSources): PixelBuf {
  const b = new PixelBuf(ICON, ICON);
  const c = hex(def.art?.colors?.[0] ?? def.color ?? '#9a9a9a');
  const kind = iconKind(def);
  if (kind === 'block' && def.place?.tile) {
    const t = src.tile(def.place.tile);
    if (t) {
      const base = paintBase(t.art, t.id, 0);
      const k = t.kind;
      if (k === 'solid' || k === 'leaves' || k === 'trunk') {
        scale2(base, b, 1, 1, 6, 2, 2);
        b.hline(2, 13, 2, mix(b.get(4, 4), hex('#ffffff'), 0.35));
      } else scale2(base, b, 0, 0, 8, 0, 0);
    } else P.generic!(b, c, def);
  } else if (kind === 'wall' && def.place?.wall) {
    const w = src.wall(def.place.wall);
    if (w) {
      const base = paintBase(w.art, w.id, 0);
      scale2(base, b, 1, 1, 6, 2, 2);
      b.hline(2, 13, 2, shade(b.get(4, 4), 0.6)); b.vline(2, 2, 13, shade(b.get(4, 4), 0.6));
    }
  } else if (kind === 'object' && def.place?.object) {
    const o = src.object(def.place.object);
    if (o) {
      const spr = paintObject(o).frames[0]!;
      const s = Math.min(1, 14 / Math.max(spr.w, spr.h));
      const w = Math.max(1, Math.round(spr.w * s)), h = Math.max(1, Math.round(spr.h * s));
      const ox = Math.floor((ICON - w) / 2), oy = Math.floor((ICON - h) / 2) + (h < 10 ? 2 : 0);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const px = spr.get(Math.min(spr.w - 1, Math.floor(x / s)), Math.min(spr.h - 1, Math.floor(y / s)));
        if (px[3]) b.set(ox + x, oy + y, px);
      }
      if (spr.w <= 8 && spr.h <= 8) { b.data.fill(0); b.blit(spr, 4, 4); if (s >= 1) { const big = new PixelBuf(ICON, ICON); scale2(spr, big, 0, 0, 8, 0, 0); b.data.set(big.data); } }
    }
  } else (P[kind] ?? P.generic!)(b, c, def);
  b.grade(1.15, 1.04);
  b.outline(withAlpha(OUT, 230));
  return b;
}
