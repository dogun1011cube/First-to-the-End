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
import { META_PLACED, WORLD_HEIGHT } from '../../sim/world/constants';
import { placeObject } from '../../sim/world/objects';
import { primaryFaction } from '../../sim/research/research';
import { PLAYER_H, PLAYER_W, motionOf } from '../../sim/actor/physics';

export interface DebugTools {
  /** Add items to the local player's inventory. */
  give(item: string, count?: number): boolean;
  /** Spawn a creature `dx` tiles beside the local player (on the ground). Returns its id. */
  spawn(species: string, dx?: number): string | null;
  /** Jump to a time of day (0 = midnight, 0.5 = noon) on the current day. */
  timeOfDay(fraction: number): void;
  /** Move the local player to column x, standing on the first open ground from above (or at y). */
  teleport(x: number, y?: number): boolean;
  /** Teleport beside the first structure of a kind (e.g. 'trader_camp'). Returns its id. */
  gotoStructure(kind: string): string | null;
  /** Place an object `dx` tiles beside the player on the ground below (levelling it). Returns its id, or null if another object is in the way. */
  place(def: string, dx: number): string | null;
  /** Put items into an object's inventory. */
  fill(objectId: string, item: string, count: number): boolean;
  /** Grant a technology to the local player's faction. */
  tech(id: string): boolean;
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
    teleport(x, y) {
      const c = ctx();
      const p = scene.session?.player;
      if (!c || !p) return false;
      const wx = c.world.wrap(x);
      let ty = y;
      if (ty === undefined) {
        for (let yy = Math.max(2, c.world.surfaceY(wx) - 40); yy < WORLD_HEIGHT - 2; yy++) {
          if (canStand(c, wx, yy, PLAYER_W, PLAYER_H)) { ty = yy; break; }
        }
      }
      if (ty === undefined) return false;
      p.location.x = wx;
      p.location.y = ty;
      const m = motionOf(c, p);
      m.vx = 0;
      m.vy = 0;
      // A teleport is not a fall: restart fall-damage tracking and interpolation at the destination.
      m.fallStart = ty;
      m.px = wx;
      m.py = ty;
      return true;
    },
    gotoStructure(kind) {
      const c = ctx();
      const st = c?.world.gen.structures.find((s) => s.kind === kind);
      if (!c || !st) return null;
      // Generate the area first so the ground is real, then stand at its left edge.
      for (let x = st.x - 4; x < st.x + st.w + 4; x += 8) for (let y = st.y; y < st.y + st.h; y += 8) c.world.tiles.fg(x, y);
      return this.teleport(st.x + 2) ? st.id : null;
    },
    place(defId, dx) {
      const c = ctx();
      const p = scene.session?.player;
      const def = c?.content.maps.objects.get(defId);
      if (!c || !p || !def) return null;
      const x = Math.floor(p.location.x + dx);
      // Level a floor under the footprint at the player's feet row and clear the space above.
      const gy = Math.floor(p.location.y) - 1;
      for (let i = 0; i < def.size[0]; i++) for (let j = 0; j < def.size[1]; j++) if (c.world.objectAt(x + i, gy - j)) return null;
      const T = c.world.tiles, stone = c.world.reg.tid('stone');
      for (let i = 0; i < def.size[0]; i++) {
        for (let y = gy - def.size[1] + 1; y <= gy; y++) T.setFg(x + i, y, 0, 0);
        if (!c.world.solidAt(x + i, gy + 1)) T.setFg(x + i, gy + 1, stone, META_PLACED);
      }
      return placeObject(c, def, x, gy, p.id).id;
    },
    fill(objectId, item, count) {
      const c = ctx();
      const o = c?.state.objects[objectId];
      if (!c || !o?.inventoryId) return false;
      return new Transaction(c).addItem(o.inventoryId, item, count).commit().ok;
    },
    tech(id) {
      const c = ctx();
      const p = scene.session?.player;
      const f = c && p ? c.state.factions[primaryFaction(p)] : undefined;
      if (!f || !c!.content.maps.techs.has(id)) return false;
      if (!f.techs.includes(id)) f.techs.push(id);
      return true;
    },
  };
}
