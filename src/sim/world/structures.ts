/**
 * SYSTEM: procedural structures (multiscale level 5). Placement is decided per "structure cell"
 * from the seed; each structure's layout is built lazily from its own seeded RNG and cached, so
 * any chunk can stamp the part of a structure it overlaps without generating its neighbours.
 *
 * Types: abandoned cabins, ancient surface ruins (with hidden basements), underground dungeons,
 * mineshafts, crystal geodes, ancient vaults (hidden civilization, guarded), floating sky islands,
 * meteor craters (rare anomaly with exotic crystal), and one trader camp a short walk from spawn
 * (a caravan market, so the first coins have somewhere to go). Worlds made since villages exist
 * also have NPC villages: three houses and a market square on a terrace (see settlement/villages).
 */
import { Rng, deriveSeed, hash2 } from '../../core/rng';
import type { TileRegistry } from '../content/tiles';
import type { Geography } from './geography';
import { NO_WATER } from './geography';
import { ABYSS_TOP, CAVERN_TOP, LIQ_WATER } from './constants';
import type { WorldgenObject } from './chunks';

export type StructureKind = 'cabin' | 'ruin' | 'dungeon' | 'mineshaft' | 'geode' | 'vault' | 'sky_island' | 'meteor' | 'trader_camp' | 'village';

export interface StructurePlacement {
  id: string;
  kind: StructureKind;
  x: number; // left (may exceed width; wraps)
  y: number; // top
  w: number;
  h: number;
  seed: number;
}

export interface StructureLayout {
  w: number;
  h: number;
  /** Tile index per cell; -1 = leave terrain untouched. */
  fg: Int32Array;
  bg: Int32Array;
  liq: Uint8Array;
  objects: WorldgenObject[]; // positions relative to layout (x, y = bottom-left tile)
}

const CELL = 320;
export const CAMP_W = 22;

/** A dry, non-ocean stretch for a camp (or `width` wide) near x (searching ±range in steps), the flattest first. */
function campSite(g: Geography, x0: number, from: number, to: number, dirs: number[], penalty: (d: number, dir: number) => number, width = CAMP_W, accept?: (x: number, lo: number, hi: number) => boolean): { x: number; lo: number; hi: number } | null {
  const W = g.width;
  let best: { x: number; lo: number; hi: number; score: number } | null = null;
  for (const dir of dirs) {
    for (let d = from; d <= to; d += 3) {
      const x = ((Math.round(x0 + dir * d) % W) + W) % W;
      let lo = Infinity, hi = -Infinity, ok = true;
      for (let i = -2; i < width + 2 && ok; i++) {
        const xi = (x + i + W) % W;
        if (g.water[xi] !== NO_WATER || g.biomes[g.biome[xi]!]!.special === 'ocean') ok = false;
        lo = Math.min(lo, g.surface[xi]!);
        hi = Math.max(hi, g.surface[xi]!);
      }
      if (!ok || (accept && !accept(x, lo, hi))) continue;
      const score = (hi - lo) + penalty(d, dir);
      if (!best || score < best.score) best = { x, lo, hi, score };
    }
  }
  return best;
}

/**
 * The trader camp: 70–200 tiles from spawn on a dry, non-ocean stretch, preferring flat ground and
 * the seeded side. The layout terraces whatever slope remains. No dry spot at all → no camp
 * (worlds stay valid without one).
 */
export function planTraderCamp(seed: string, g: Geography): StructurePlacement | null {
  const r = new Rng(deriveSeed(seed, 'trader_camp'));
  const side = r.chance(0.5) ? 1 : -1;
  const best = campSite(g, g.spawnX, 70, 200, [side, -side], (d, dir) => d * 0.03 + (dir === side ? 0 : 2));
  if (!best) return null;
  return { id: 'trader_camp', kind: 'trader_camp', x: best.x, y: best.lo - 12, w: CAMP_W, h: 12 + (best.hi - best.lo) + 4, seed: r.nextU32() };
}

/** Tiles of world per far camp (a small world has one besides the home camp, a huge one eight). */
export const FAR_CAMP_SPACING = 4096;

/**
 * Far trader camps, spread evenly round the world from spawn (each within 240 tiles of its even
 * spot, on dry flat ground) and at least 400 tiles from any other camp. Caravans run between camps
 * once both have been found (see economy/routes).
 */
export function planFarCamps(seed: string, g: Geography, home: StructurePlacement | null): StructurePlacement[] {
  const W = g.width;
  const n = Math.max(1, Math.round(W / FAR_CAMP_SPACING));
  const out: StructurePlacement[] = [];
  const taken = home ? [home.x] : [];
  const far = (x: number) => taken.every((t) => { const d = Math.abs(x - t) % W; return Math.min(d, W - d) >= 400; });
  for (let k = 1; k <= n; k++) {
    const r = new Rng(deriveSeed(seed, `trader_camp:${k}`));
    const at = g.spawnX + (k * W) / (n + 1);
    const best = campSite(g, at, 0, 240, [1, -1], (d) => d * 0.02);
    if (!best || !far(best.x)) continue;
    taken.push(best.x);
    out.push({ id: `trader_camp_${k}`, kind: 'trader_camp', x: best.x, y: best.lo - 12, w: CAMP_W, h: 12 + (best.hi - best.lo) + 4, seed: r.nextU32() });
  }
  return out;
}

export const VILLAGE_W = 52;

/**
 * NPC villages (`params.villages` of them): the first 350–700 tiles from spawn on the side away
 * from the home camp (or up to 1600 if that is all water), the rest spread evenly round the world, each on dry, flat-ish ground at least
 * 260 tiles from spawn and from every camp and other village.
 */
export function planVillages(seed: string, g: Geography, camps: StructurePlacement[]): StructurePlacement[] {
  const n = g.params.villages ?? 0;
  if (!n || g.params.void) return [];
  const W = g.width;
  const out: StructurePlacement[] = [];
  const taken = [g.spawnX, ...camps.map((c) => c.x + c.w / 2)];
  const far = (x: number) => taken.every((t) => { const d = Math.abs(x + VILLAGE_W / 2 - t) % W; return Math.min(d, W - d) >= 260; });
  const home = camps.find((c) => c.id === 'trader_camp');
  const away = home ? -Math.sign(((home.x - g.spawnX + W * 1.5) % W) - W / 2 || 1) : 1;
  for (let k = 0; k < n; k++) {
    const r = new Rng(deriveSeed(seed, `village:${k}`));
    // The first: a fair walk from spawn, else (spawn on an island, say) the nearest dry land further out.
    const fits = (x: number, lo: number, hi: number) => hi - lo <= 18 && far(x);
    const best = k === 0
      ? campSite(g, g.spawnX, 350, 700, [away, -away], (d, dir) => d * 0.02 + (dir === away ? 0 : 3), VILLAGE_W, fits)
        ?? campSite(g, g.spawnX, 700, 1600, [away, -away], (d) => d * 0.02, VILLAGE_W, fits)
      : campSite(g, g.spawnX + (k * W) / n + W / (2 * n), 0, 600, [1, -1], (d) => d * 0.02, VILLAGE_W, fits);
    if (!best) continue;
    taken.push(best.x + VILLAGE_W / 2);
    out.push({ id: `village_${k}`, kind: 'village', x: best.x, y: best.lo - 13, w: VILLAGE_W, h: 13 + (best.hi - best.lo) + 4, seed: r.nextU32() });
  }
  return out;
}

export function planStructures(seed: string, g: Geography): StructurePlacement[] {
  const W = g.width;
  const out: StructurePlacement[] = [];
  const camp = planTraderCamp(seed, g);
  if (camp) out.push(camp);
  const traders = [...(camp ? [camp] : []), ...planFarCamps(seed, g, camp)];
  for (const c of traders) if (c !== camp) out.push(c);
  const villages = planVillages(seed, g, traders);
  out.push(...villages);
  const camps = [...traders, ...villages];
  // Other surface structures keep clear of the camps.
  const clearOfCamp = (x: number, w: number) => camps.every((c) => {
    let dx = Math.abs(x + w / 2 - (c.x + c.w / 2)) % W;
    dx = Math.min(dx, W - dx);
    return dx > (w + c.w) / 2 + 10;
  });
  const cells = Math.floor(W / CELL);
  const s = deriveSeed(seed, 'structures');
  const spawnCell = Math.floor(g.spawnX / CELL);
  // Guaranteed vaults: a quarter and three quarters of the way around from spawn.
  const vaultCells = new Set([(spawnCell + Math.floor(cells / 4)) % cells, (spawnCell + Math.floor((cells * 3) / 4)) % cells]);
  for (let c = 0; c < cells; c++) {
    const r = new Rng(deriveSeed(s, c));
    const cx = c * CELL;
    // Surface structure
    const sx = cx + 40 + r.int(0, CELL - 120);
    const biome = g.biomes[g.biome[sx % W]!]!;
    const nearSpawn = Math.abs(sx - g.spawnX) < 60;
    const wet = (x0: number, w: number) => {
      for (let i = 0; i < w; i++) if (g.water[(x0 + i) % W] !== NO_WATER) return true;
      return false;
    };
    const roll = r.next();
    if (!nearSpawn && biome.special !== 'ocean' && clearOfCamp(sx, 56)) {
      if (roll < 0.16 && ['forest', 'taiga', 'grassland', 'swamp', 'savanna', 'jungle'].includes(biome.id)) {
        const w = 11 + r.int(0, 4);
        if (!wet(sx, w)) out.push({ id: `cabin${c}`, kind: 'cabin', x: sx, y: g.surface[sx % W]! - 9, w, h: 18, seed: r.nextU32() });
      } else if (roll < 0.34) {
        const w = 18 + r.int(0, 14);
        if (!wet(sx, w)) out.push({ id: `ruin${c}`, kind: 'ruin', x: sx, y: g.surface[sx % W]! - 10, w, h: 22, seed: r.nextU32() });
      } else if (roll < 0.46) {
        const depth = 60 + r.int(0, 50);
        if (!wet(sx, 8)) out.push({ id: `shaft${c}`, kind: 'mineshaft', x: sx, y: g.surface[sx % W]! - 1, w: 22, h: depth + 12, seed: r.nextU32() });
      } else if (roll < 0.53) {
        const w = 34 + r.int(0, 20);
        out.push({ id: `sky${c}`, kind: 'sky_island', x: sx, y: Math.max(20, g.surface[sx % W]! - 130 - r.int(0, 50)), w, h: 26, seed: r.nextU32() });
      } else if (roll < 0.565) {
        if (!wet(sx, 24)) out.push({ id: `meteor${c}`, kind: 'meteor', x: sx, y: g.surface[sx % W]! - 6, w: 24, h: 16, seed: r.nextU32() });
      }
    }
    // Underground structure
    const ux = cx + 30 + r.int(0, CELL - 110);
    const uroll = r.next();
    if (vaultCells.has(c)) {
      out.push({ id: `vault${c}`, kind: 'vault', x: ux, y: CAVERN_TOP + 120 + r.int(0, 200), w: 46, h: 22, seed: r.nextU32() });
    } else if (uroll < 0.45) {
      const sy = g.surface[ux % W]!;
      out.push({ id: `dungeon${c}`, kind: 'dungeon', x: ux, y: sy + 70 + r.int(0, 90), w: 64 + r.int(0, 24), h: 34, seed: r.nextU32() });
    } else if (uroll < 0.7) {
      const d = 13 + r.int(0, 8);
      out.push({ id: `geode${c}`, kind: 'geode', x: ux, y: CAVERN_TOP + r.int(0, ABYSS_TOP - CAVERN_TOP - 40), w: d * 2 + 1, h: d * 2 + 1, seed: r.nextU32() });
    } else if (uroll < 0.74) {
      out.push({ id: `vault${c}`, kind: 'vault', x: ux, y: CAVERN_TOP + 120 + r.int(0, 200), w: 46, h: 22, seed: r.nextU32() });
    }
  }
  void hash2;
  return out;
}

interface T {
  [k: string]: number;
}

function ids(reg: TileRegistry): { t: T; w: T } {
  const t: T = {}, w: T = {};
  for (const [k, v] of reg.tileIndex) t[k] = v;
  for (const [k, v] of reg.wallIndex) w[k] = v;
  return { t, w };
}

class Builder {
  fg: Int32Array;
  bg: Int32Array;
  liq: Uint8Array;
  objects: WorldgenObject[] = [];
  constructor(readonly w: number, readonly h: number) {
    this.fg = new Int32Array(w * h).fill(-1);
    this.bg = new Int32Array(w * h).fill(-1);
    this.liq = new Uint8Array(w * h);
  }
  in(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.w && y < this.h;
  }
  set(x: number, y: number, fg: number, bg?: number): void {
    if (!this.in(x, y)) return;
    this.fg[y * this.w + x] = fg;
    if (bg !== undefined) this.bg[y * this.w + x] = bg;
  }
  wall(x: number, y: number, bg: number): void {
    if (this.in(x, y)) this.bg[y * this.w + x] = bg;
  }
  rect(x0: number, y0: number, w: number, h: number, fg: number, bg?: number): void {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) this.set(x, y, fg, bg);
  }
  box(x0: number, y0: number, w: number, h: number, shell: number, inside: number, bg: number): void {
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) {
        const edge = x === x0 || y === y0 || x === x0 + w - 1 || y === y0 + h - 1;
        this.set(x, y, edge ? shell : inside, bg);
      }
  }
  obj(def: string, x: number, y: number, loot?: string): void {
    this.objects.push({ def, x, y, ...(loot ? { loot } : {}) });
  }
  done(): StructureLayout {
    return { w: this.w, h: this.h, fg: this.fg, bg: this.bg, liq: this.liq, objects: this.objects };
  }
}

/** Build the layout of a placed structure. Pure function of placement + geography. */
export function buildStructure(p: StructurePlacement, g: Geography, reg: TileRegistry): StructureLayout {
  const { t, w: wl } = ids(reg);
  const r = new Rng(p.seed);
  const b = new Builder(p.w, p.h);
  const W = g.width;
  const surfAt = (lx: number) => g.surface[((p.x + lx) % W + W) % W]! - p.y; // local y of ground
  switch (p.kind) {
    case 'cabin': {
      const floor = Math.round((surfAt(1) + surfAt(p.w - 2)) / 2); // local row of floor tiles
      const top = floor - 6;
      // Foundations down to the ground under every column.
      for (let x = 0; x < p.w; x++) for (let y = floor; y < Math.min(p.h, surfAt(x) + 2); y++) b.set(x, y, t.stone_brick!);
      for (let x = 0; x < p.w; x++) {
        for (let y = top; y < floor; y++) {
          const edge = x === 0 || x === p.w - 1;
          b.set(x, y, edge ? t.plank_block! : 0, edge ? undefined : wl.plank_wall);
        }
        b.set(x, floor, t.plank_block!);
        b.set(x, top, t.plank_block!);
      }
      // Pitched roof.
      for (let i = 1; i < Math.ceil(p.w / 2); i++) for (let x = i; x < p.w - i; x++) b.set(x, top - i, x === i || x === p.w - i - 1 ? t.plank_block! : 0, x === i || x === p.w - i - 1 ? undefined : wl.plank_wall);
      // Door openings (doors are objects 1x3).
      for (let y = floor - 3; y < floor; y++) b.set(0, y, 0, wl.plank_wall);
      b.obj('wood_door', 0, floor - 1);
      // Some decay: holes in the walls.
      for (let k = 0; k < 3; k++) { const x = r.int(2, p.w - 3); b.wall(x, r.int(top + 1, floor - 1), 0); }
      b.obj('dungeon_chest', p.w - 4, floor - 1, 'cabin');
      b.obj('table', 3, floor - 1);
      b.obj('torch', Math.floor(p.w / 2), floor - 4);
      for (let k = 0; k < 2; k++) b.set(r.int(2, p.w - 3), top + 1, t.cobweb!);
      break;
    }
    case 'ruin': {
      const floor = Math.round((surfAt(0) + surfAt(p.w - 1)) / 2);
      for (let x = 0; x < p.w; x++) for (let y = floor; y < Math.min(p.h, surfAt(x) + 3); y++) b.set(x, y, t.ruin_brick!);
      // Broken pillars and walls with ruin wall backing.
      for (let x = 0; x < p.w; x++) {
        const pillar = x % 6 === 0;
        const height = pillar ? r.int(4, 9) : r.int(0, 3);
        for (let y = floor - height; y < floor; y++) b.set(x, y, pillar ? t.ruin_brick! : -1, wl.ruin_wall);
        if (r.chance(0.4)) for (let y = floor - r.int(2, 7); y < floor; y++) b.wall(x, y, wl.ruin_wall!);
      }
      // Hidden basement with an ancient coffer.
      const bx = 3 + r.int(0, Math.max(1, p.w - 14)), bw = 10;
      b.box(bx, floor + 1, bw, 6, t.ruin_brick!, 0, wl.ruin_wall!);
      for (let y = floor; y <= floor + 1; y++) b.set(bx + 4, y, t.ladder!, wl.ruin_wall);
      b.obj('ancient_chest', bx + 2, floor + 5, 'ancient');
      b.obj('torch', bx + 7, floor + 3);
      break;
    }
    case 'dungeon': {
      const rooms: Array<[number, number, number, number]> = [];
      const n = 4 + r.int(0, 3);
      for (let i = 0; i < n; i++) {
        const rw = r.int(10, 18), rh = r.int(7, 10);
        const rx = Math.floor(((p.w - rw - 2) * i) / Math.max(1, n - 1)) + 1;
        const ry = r.int(1, p.h - rh - 1);
        rooms.push([rx, ry, rw, rh]);
      }
      for (const [rx, ry, rw, rh] of rooms) b.box(rx, ry, rw, rh, t.stone_brick!, 0, wl.stone_brick_wall!);
      // Corridors linking consecutive rooms.
      for (let i = 0; i + 1 < rooms.length; i++) {
        const a = rooms[i]!, c = rooms[i + 1]!;
        const ay = a[1] + a[3] - 2, cy = c[1] + c[3] - 2;
        const x0 = a[0] + Math.floor(a[2] / 2), x1 = c[0] + Math.floor(c[2] / 2);
        for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
          for (let y = ay - 3; y <= ay + 1; y++) if (b.fg[y * p.w + x] !== 0) b.set(x, y, y === ay - 3 || y === ay + 1 ? t.stone_brick! : 0, wl.stone_brick_wall);
        }
        for (let y = Math.min(ay, cy) - 3; y <= Math.max(ay, cy) + 1; y++) {
          for (let x = x1 - 2; x <= x1 + 2; x++) {
            if (!b.in(x, y)) continue;
            const edge = x === x1 - 2 || x === x1 + 2;
            if (b.fg[y * p.w + x] !== 0 || edge) b.set(x, y, edge && b.fg[y * p.w + x] !== 0 ? t.stone_brick! : 0, wl.stone_brick_wall);
          }
          if (b.in(x1, y)) b.set(x1, y, t.ladder!, wl.stone_brick_wall);
        }
      }
      for (const [rx, ry, rw, rh] of rooms) {
        b.obj('torch', rx + 2, ry + 2);
        if (r.chance(0.55)) b.obj('dungeon_chest', rx + rw - 4, ry + rh - 2, 'dungeon');
        for (let k = 0; k < 3; k++) b.set(r.int(rx + 1, rx + rw - 2), ry + 1, t.cobweb!);
        if (rw > 12) for (let x = rx + 3; x < rx + rw - 3; x++) b.set(x, ry + 3, t.wood_platform!);
      }
      break;
    }
    case 'mineshaft': {
      const depth = p.h - 12;
      const sx = 2;
      for (let y = 0; y < depth; y++) {
        for (let x = sx; x < sx + 5; x++) {
          const edge = x === sx || x === sx + 4;
          b.set(x, y, edge ? (y % 6 === 0 ? t.plank_block! : -1) : x === sx + 2 ? t.rope_tile! : 0, y > 3 ? wl.plank_wall : undefined);
        }
        if (y > 0 && y % 14 === 0) for (let x = sx + 1; x < sx + 4; x++) if (x !== sx + 2) b.set(x, y, t.wood_platform!);
        if (y % 12 === 6) b.obj('torch', sx + 1, y);
      }
      // Side gallery at the bottom.
      const gy = depth;
      b.box(sx, gy - 4, p.w - sx, 7, t.plank_block!, 0, wl.plank_wall!);
      for (let x = sx + 1; x < p.w - 1; x += 4) for (let y = gy - 3; y < gy + 2; y++) b.set(x, y, t.trunk_oak!);
      b.obj('dungeon_chest', p.w - 4, gy + 1, 'mine');
      b.obj('torch', p.w - 6, gy - 2);
      break;
    }
    case 'geode': {
      const R = (p.w - 1) / 2;
      const deep = p.y > ABYSS_TOP - 200;
      for (let y = 0; y < p.h; y++)
        for (let x = 0; x < p.w; x++) {
          const d = Math.hypot(x - R, y - R) + (r.next() - 0.5) * 0.8;
          if (d > R) continue;
          if (d > R - 1.6) b.set(x, y, t.obsidian!);
          else if (d > R - 3.2) b.set(x, y, deep && r.chance(0.15) ? t.exotic_crystal_ore! : t.crystal_block!, wl.stone_wall_natural);
          else b.set(x, y, 0, wl.stone_wall_natural);
        }
      if (r.chance(0.5)) b.obj('dungeon_chest', Math.floor(R) - 1, Math.floor(R + R * 0.5), 'geode');
      break;
    }
    case 'vault': {
      b.box(0, 0, p.w, p.h, t.vault_block!, 0, wl.vault_wall!);
      // Inner floor and glowing crystal pylons.
      for (let x = 1; x < p.w - 1; x++) b.set(x, p.h - 2, t.vault_block!);
      for (let x = 6; x < p.w - 6; x += 8) for (let y = p.h - 5; y < p.h - 2; y++) b.set(x, y, t.crystal_block!);
      // Entrance passage on one side.
      const side = r.chance(0.5) ? 0 : p.w - 1;
      for (let y = p.h - 6; y < p.h - 2; y++) b.set(side, y, 0, wl.vault_wall);
      b.obj('ancient_terminal', Math.floor(p.w / 2) - 1, p.h - 3, 'vault');
      b.obj('ancient_chest', 3, p.h - 3, 'ancient');
      b.obj('ancient_chest', p.w - 5, p.h - 3, 'ancient');
      break;
    }
    case 'sky_island': {
      const cx = p.w / 2;
      const top = 8;
      for (let x = 0; x < p.w; x++) {
        const t01 = Math.abs(x - cx) / cx;
        const depth = Math.round((1 - t01 * t01) * 16) + r.int(0, 1);
        if (depth <= 0) continue;
        for (let y = top; y < top + depth; y++) {
          const dd = y - top;
          b.set(x, y, dd === 0 ? t.grass! : dd < 4 ? t.dirt! : t.stone!, dd > 1 ? wl.dirt_wall : undefined);
        }
      }
      // A small shrine of ancient brick and a tree.
      const sx = Math.floor(cx) - 4;
      for (let x = sx; x < sx + 8; x++) for (let y = top - 6; y < top; y++) {
        const edge = x === sx || x === sx + 7 || y === top - 6;
        b.set(x, y, edge && !(y > top - 4 && (x === sx)) ? t.ruin_brick! : 0, wl.ruin_wall);
      }
      b.obj('dungeon_chest', sx + 3, top - 1, 'sky');
      const tx = Math.floor(cx) + 8;
      for (let y = top - 7; y < top; y++) b.set(tx, y, t.trunk_oak!);
      for (let y = top - 11; y < top - 5; y++) for (let x = tx - 3; x <= tx + 3; x++) if (Math.hypot(x - tx, y - (top - 8)) < 3.4 && b.fg[y * p.w + x] !== t.trunk_oak) b.set(x, y, t.leaves_oak!);
      break;
    }
    case 'trader_camp': {
      // Terrace at the average ground height: dig out what is above, fill dips with dirt, and
      // ramp the three outer columns on each side back down/up to the natural ground.
      let sum = 0;
      for (let x = 0; x < p.w; x++) sum += surfAt(x);
      const floor = Math.max(10, Math.round(sum / p.w));
      for (let x = 0; x < p.w; x++) {
        const s0 = surfAt(x);
        const k = x < 3 ? (x + 1) / 4 : x >= p.w - 3 ? (p.w - x) / 4 : 1;
        const fx = Math.round(s0 + (floor - s0) * k);
        for (let y = 0; y < fx; y++) b.set(x, y, 0);
        for (let y = fx; y < Math.min(p.h, Math.max(s0, fx) + 2); y++) b.set(x, y, t.dirt!);
        b.set(x, fx, k === 1 && x >= 4 && x < p.w - 4 ? t.plank_block! : t.grass!);
      }
      // Market tent: two posts, a pitched awning and a canvas (plank) back wall.
      const L = 5, R = 15, top = floor - 6;
      for (let y = top; y < floor; y++) { b.set(L, y, t.trunk_oak!); b.set(R, y, t.trunk_oak!); }
      for (let x = L; x <= R; x++) for (let y = top + 1; y < floor; y++) b.wall(x, y, wl.plank_wall!);
      for (let i = 0; i <= 3; i++) for (let x = L - 1 + i; x <= R + 1 - i; x++) b.set(x, top - i, i === 3 || x === L - 1 + i || x === R + 1 - i ? t.plank_block! : 0, i < 3 && x !== L - 1 + i && x !== R + 1 - i ? wl.plank_wall : undefined);
      b.obj('trader_stall', 8, floor - 1);
      b.obj('table', 11, floor - 1);
      b.obj('torch', L + 1, top + 2);
      b.obj('torch', R - 1, top + 2);
      b.obj('campfire', 17, floor - 1);
      break;
    }
    case 'village': {
      // Terrace like a camp's, with three timber houses (two beds each) round a market square.
      let sum = 0;
      for (let x = 0; x < p.w; x++) sum += surfAt(x);
      const floor = Math.max(12, Math.round(sum / p.w));
      for (let x = 0; x < p.w; x++) {
        const s0 = surfAt(x);
        const k = x < 3 ? (x + 1) / 4 : x >= p.w - 3 ? (p.w - x) / 4 : 1;
        const fx = Math.round(s0 + (floor - s0) * k);
        for (let y = 0; y < fx; y++) b.set(x, y, 0);
        for (let y = fx; y < Math.min(p.h, Math.max(s0, fx) + 2); y++) b.set(x, y, t.dirt!);
        b.set(x, fx, t.grass!);
      }
      const house = (x0: number, doorRight: boolean) => {
        const w = 12, top = floor - 6, x1 = x0 + w - 1;
        for (let x = x0; x <= x1; x++) {
          b.set(x, floor, t.plank_block!);
          b.set(x, top, t.plank_block!);
          for (let y = top + 1; y < floor; y++) b.set(x, y, x === x0 || x === x1 ? t.plank_block! : 0, x === x0 || x === x1 ? undefined : wl.plank_wall);
        }
        // Pitched roof.
        for (let i = 1; i < w / 2; i++) for (let x = x0 + i; x <= x1 - i; x++) b.set(x, top - i, x === x0 + i || x === x1 - i ? t.plank_block! : 0, x === x0 + i || x === x1 - i ? undefined : wl.plank_wall);
        const dx = doorRight ? x1 : x0;
        for (let y = floor - 3; y < floor; y++) b.set(dx, y, 0, wl.plank_wall);
        b.obj('wood_door', dx, floor - 1);
        const inner = doorRight ? x0 + 1 : x0 + 3;
        b.obj('bed', inner, floor - 1);
        b.obj('bed', inner + 3, floor - 1);
        b.obj('chest', inner + 6, floor - 1);
        b.obj('torch', x0 + 6, floor - 4);
        b.obj('chair', doorRight ? x1 - 2 : x0 + 1, floor - 1);
      };
      house(1, true);
      house(14, true);
      house(39, false);
      // The square: the market stall, a campfire and a table.
      b.obj('village_stall', 28, floor - 1);
      b.obj('campfire', 32, floor - 1);
      b.obj('table', 34, floor - 1);
      void r;
      break;
    }
    case 'meteor': {
      const cx = p.w / 2, floor = surfAt(Math.floor(cx));
      for (let x = 0; x < p.w; x++) {
        const dx = (x - cx) / cx;
        const bowl = Math.round((1 - dx * dx) * 5);
        for (let y = 0; y < floor + bowl && y < p.h; y++) if (y < surfAt(x) + bowl) b.set(x, y, 0);
        for (let y = floor + bowl; y < floor + bowl + 2 && y < p.h; y++) b.set(x, y, t.basalt!);
      }
      const R = 3.5;
      for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
        const d = Math.hypot(x - cx, y - (floor + 3));
        if (d < R) b.set(x, y, d < 2 ? t.exotic_crystal_ore! : t.obsidian!);
      }
      break;
    }
  }
  void LIQ_WATER;
  return b.done();
}
