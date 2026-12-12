/**
 * Procedural art checks: sky backdrop layers tile without a seam, every player and creature frame
 * has pixels with nothing cut off at the top of the frame, and every HUD icon paints.
 */
import { describe, expect, it } from 'vitest';
import { paintHills, paintIslands, paintPeaks, paintCloud, paintSun, SKY_LAYER_W } from '../../src/client/art/skyart';
import { paintPlayer, paintCreature, PLAYER_FW, PLAYER_FH, PF } from '../../src/client/art/sprites';
import { paintUiIcon, UI_ICON_NAMES, UI_ICON } from '../../src/client/art/uiicons';
import { PixelBuf, rngFor } from '../../src/client/art/pixel';
import { loadGameContent } from '../../src/sim/content/coreMod';
import type { Appearance } from '../../src/sim/state';

/** First opaque row from the top in column x (h if none). */
function crest(b: PixelBuf, x: number): number {
  for (let y = 0; y < b.h; y++) if (b.alpha(x, y) > 0) return y;
  return b.h;
}

function opaqueIn(b: PixelBuf, x0: number, y0: number, w: number, h: number): number {
  let n = 0;
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (b.alpha(x, y) > 0) n++;
  return n;
}

describe('sky art', () => {
  it('mountain and hill layers wrap around without a step at the seam', () => {
    const layers = [
      paintPeaks(rngFor('test', 'peaks')),
      paintHills(rngFor('test', 'hills'), { base: 56, amp: 30, trees: 44, bumps: 7, ledge: true }),
      paintHills(rngFor('test', 'hills2'), { base: 44, amp: 24, trees: 0, bumps: 8, ledge: false }),
    ];
    for (const b of layers) {
      expect(b.w).toBe(SKY_LAYER_W);
      // Neighbouring columns across the seam differ no more than neighbouring columns inside.
      let worst = 0;
      for (let x = 1; x < b.w; x++) worst = Math.max(worst, Math.abs(crest(b, x) - crest(b, x - 1)));
      expect(Math.abs(crest(b, 0) - crest(b, b.w - 1))).toBeLessThanOrEqual(Math.max(2, worst));
      // The bottom row is solid so the layer joins the fill below it.
      expect(opaqueIn(b, 0, b.h - 1, b.w, 1)).toBe(b.w);
    }
  });

  it('sun, clouds and islands have pixels', () => {
    expect(paintSun().opaqueCount()).toBeGreaterThan(400);
    expect(paintCloud(rngFor('test', 'cloud')).opaqueCount()).toBeGreaterThan(300);
    expect(paintIslands(rngFor('test', 'islands')).opaqueCount()).toBeGreaterThan(1000);
  });
});

describe('characters', () => {
  const looks: Appearance[] = [];
  for (let hat = 0; hat <= 4; hat++) for (let hairStyle = 0; hairStyle <= 6; hairStyle++) {
    looks.push({ body: hat % 4, skin: '#e8b890', hair: '#4a2e1c', outfit: '#3a6ab0', hairStyle, hat, beard: hairStyle % 4, hatColor: '#c04040', trim: '#d8a838' });
  }

  it('every frame of every look has pixels and nothing is cut off at the top', () => {
    looks.push({ ...looks[looks.length - 1]!, height: 1 }, { ...looks[0]!, height: -1 }, { ...looks[8]!, height: 1 });
    for (const a of looks) {
      for (const elder of [false, true]) {
        const sheet = paintPlayer(a, { elder });
        expect(sheet.w).toBe(PLAYER_FW * PF.total);
        expect(sheet.h).toBe(PLAYER_FH);
        for (let f = 0; f < PF.total; f++) {
          expect(opaqueIn(sheet, f * PLAYER_FW, 0, PLAYER_FW, PLAYER_FH)).toBeGreaterThan(40);
          // Only the outline may reach the top row: anything painted there would have lost its own.
          for (let x = 0; x < PLAYER_FW; x++) {
            if (sheet.alpha(f * PLAYER_FW + x, 0) === 0) continue;
            expect(sheet.get(f * PLAYER_FW + x, 0).slice(0, 3), `hat ${a.hat} hair ${a.hairStyle} frame ${f}`).toEqual([0x1e, 0x14, 0x26]);
          }
        }
      }
    }
  });

  it('every creature frame has pixels and nothing is cut off at the top', () => {
    const { db } = loadGameContent();
    for (const sp of db.maps.species.values()) {
      const s = paintCreature(sp);
      for (const b of s.frames) {
        expect(b.opaqueCount(), sp.id).toBeGreaterThan(4);
        // Only the outline (alpha 235) may reach the top row.
        for (let x = 0; x < b.w; x++) if (b.alpha(x, 0) > 0) expect(b.alpha(x, 0), sp.id).toBe(235);
      }
    }
  });
});

describe('HUD icons', () => {
  it('every icon paints a square with pixels', () => {
    for (const name of UI_ICON_NAMES) {
      const b = paintUiIcon(name);
      expect(b.w, name).toBe(UI_ICON);
      expect(b.h, name).toBe(UI_ICON);
      expect(b.opaqueCount(), name).toBeGreaterThan(20);
    }
  });
});
