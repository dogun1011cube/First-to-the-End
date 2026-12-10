/**
 * Developer tools exposed as `window.__ftte.debug` when the page is opened with `?debug=1`
 * (used by the browser smoke test and handy in the console). They act on the local session's
 * simulation directly, so they are deliberately not reachable from normal play.
 */
import type { WorldScene } from './scene';
import { Transaction } from '../../sim/actor/inventory';
import { regionIndex, spawnCreature } from '../../sim/ecology/creatures';
import { DAY } from '../../sim/state';
import { canStand } from '../../sim/world/spawn';

export interface DebugTools {
  /** Add items to the local player's inventory. */
  give(item: string, count?: number): boolean;
  /** Spawn a creature `dx` tiles beside the local player (on the ground). Returns its id. */
  spawn(species: string, dx?: number): string | null;
  /** Jump to a time of day (0 = midnight, 0.5 = noon) on the current day. */
  timeOfDay(fraction: number): void;
}

export function debugTools(scene: WorldScene): DebugTools {
  const ctx = () => scene.session?.sim.ctx ?? null;
  return {
    give(item, count = 1) {
      const s = scene.session;
      const p = s?.player;
      if (!s || !p || !s.content.maps.items.has(item)) return false;
      return new Transaction(s.sim.ctx).addItem(p.inventoryId, item, count).commit().ok;
    },
    spawn(species, dx = 4) {
      const c = ctx();
      const p = scene.session?.player;
      const sp = c?.content.maps.species.get(species);
      if (!c || !p || !sp) return null;
      // Nearest spot (sideways first, then up/down) where the whole body fits on solid ground.
      for (const ox of [0, 0.5, -0.5, 1, -1, 1.5, -1.5]) {
        const x = c.world.wrap(p.location.x + dx + ox);
        for (let i = 0; i <= 24; i++) {
          const y = Math.round(p.location.y) + (i % 2 ? -(i + 1) / 2 : i / 2);
          if (canStand(c, x, y, sp.body.w, sp.body.h)) return spawnCreature(c, sp, x, y, regionIndex(c, x)).id;
        }
      }
      return null;
    },
    timeOfDay(fraction) {
      const s = scene.session;
      if (!s) return;
      const meta = s.sim.state.meta;
      meta.time = Math.floor(meta.time / DAY) * DAY + DAY * (((fraction % 1) + 1) % 1);
    },
  };
}
