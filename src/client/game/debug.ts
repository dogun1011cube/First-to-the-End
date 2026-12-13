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
import { META_PLACED, WORLD_HEIGHT, wrapDx } from '../../sim/world/constants';
import { placeObject } from '../../sim/world/objects';
import { spawnDrop } from '../../sim/world/drops';
import { primaryFaction } from '../../sim/research/research';
import { PLAYER_H, PLAYER_W, motionOf } from '../../sim/actor/physics';
import { settlement } from '../../sim/settlement/state';
import { updateVillage } from '../../sim/settlement/village';
import { currentMerchant, updateMerchant, villageCentre } from '../../sim/settlement/merchant';
import { director, startFestival, startRaid, startSickness, startVisitor } from '../../sim/settlement/director';
import { settlers } from '../../sim/settlement/npcs';
import { dayFraction } from '../../sim/world/weather';
import { offerFor } from '../../sim/settlement/quests';
import { villageList } from '../../sim/settlement/villages';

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
  /** Place an object with its bottom-left tile at (x, y), as built (no levelling, no anchor check). Returns its id, or null if another object is in the way. */
  placeAt(def: string, x: number, y: number): string | null;
  /** Put a resting item down at (x, y) — on a belt top it starts riding. Returns the drop id. */
  dropAt(item: string, count: number, x: number, y: number): string | null;
  /** Put items into an object's inventory. */
  fill(objectId: string, item: string, count: number): boolean;
  /** Grant a technology to the local player's faction. */
  tech(id: string): boolean;
  /**
   * Build a finished house `dx` tiles beside the player: a 10×6 room (natural stone shell, so no
   * structural check applies), back walls, a door on the right, bed, torch, chair and a chest.
   * Returns the bed id, or null if objects are in the way.
   */
  buildHouse(dx: number): { bed: string; door: string; chest: string } | null;
  /**
   * Build a hull room `dx` tiles beside the player: a 14×6 shell (hull blocks), steel back walls, an
   * airlock on the left, an oxygen generator, a gravity generator and a power pole inside and three
   * solar wings on the roof.
   */
  buildStationRoom(dx: number): { airlock: string; generator: string; gravity: string; wing: string } | null;
  /** Bring the next settler now (a valid empty house must exist). Returns their id. */
  settleNow(): string | null;
  /** Bring the walking merchant now (needs a settler). Returns their id. */
  merchantNow(): string | null;
  /** Skip ahead whole days until a villager of the nearest village offers an errand of this kind. */
  questNow(kind: 'deliver' | 'hunt' | 'visit'): { npc: string; def: string; item?: string; count: number } | null;
  /** Remove every creature within `r` tiles of the local player (bosses too). Returns how many went. */
  clearCreatures(r: number): number;
  /** Start a village event now (the director's own functions). Returns the npc id, raider count or true; null without a village. */
  eventNow(kind: 'raid' | 'visitor' | 'festival' | 'sickness'): string | number | boolean | null;
  /** Leave for another planet now, without a rocket (as a launch would). Returns false if already there or unknown. */
  travel(to: string): boolean;
  /** Where the world in play is (planet id) and which worlds wait in the save. */
  where(): { here: string; away: string[] } | null;
}

export function debugTools(scene: WorldScene): DebugTools {
  const ctx = () => scene.session?.sim.ctx ?? null;
  return {
    travel(to) {
      const c = ctx();
      if (!c || !c.content.maps.planets.has(to) || (c.state.world.location ?? 'home') === to) return false;
      c.transient.travel = { to };
      return true;
    },
    where() {
      const c = ctx();
      return c ? { here: c.state.world.location ?? 'home', away: Object.keys(c.state.away ?? {}) } : null;
    },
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
    placeAt(defId, x, y) {
      const c = ctx();
      const p = scene.session?.player;
      const def = c?.content.maps.objects.get(defId);
      if (!c || !p || !def) return null;
      for (let i = 0; i < def.size[0]; i++) for (let j = 0; j < def.size[1]; j++) if (c.world.objectAt(x + i, y - j)) return null;
      return placeObject(c, def, c.world.wrap(x), y, p.id).id;
    },
    dropAt(item, count, x, y) {
      const c = ctx();
      if (!c || !c.content.maps.items.has(item)) return null;
      return spawnDrop(c, { item, count }, c.world.wrap(x), y, { vx: 0, vy: 0 })?.id ?? null;
    },
    fill(objectId, item, count) {
      const c = ctx();
      const o = c?.state.objects[objectId];
      if (!c || !o?.inventoryId) return false;
      return new Transaction(c).addItem(o.inventoryId, item, count).commit().ok;
    },
    buildHouse(dx) {
      const c = ctx();
      const p = scene.session?.player;
      if (!c || !p) return null;
      const x0 = Math.floor(p.location.x + dx), gy = Math.floor(p.location.y) - 1;
      for (let x = x0 - 1; x <= x0 + 18; x++) for (let y = gy - 8; y <= gy; y++) if (c.world.objectAt(x, y)) return null;
      const T = c.world.tiles, stone = c.world.reg.tid('stone'), wall = c.world.reg.wid('dirt_wall');
      for (let x = x0 - 1; x <= x0 + 18; x++) {
        for (let y = gy - 8; y <= gy; y++) { T.setFg(x, y, 0, 0); T.setBg(x, y, 0); T.setLiquid(x, y, 0, 0); }
        T.setFg(x, gy + 1, stone, 0);
        T.setFg(x, gy + 2, stone, 0);
      }
      for (let y = gy - 6; y <= gy; y++) { T.setFg(x0, y, stone, 0); T.setFg(x0 + 11, y, stone, 0); }
      for (let x = x0; x <= x0 + 11; x++) T.setFg(x, gy - 6, stone, 0);
      for (let x = x0 + 1; x <= x0 + 10; x++) for (let y = gy - 5; y <= gy; y++) T.setBg(x, y, wall);
      const put = (id: string, x: number, y = gy) => placeObject(c, c.content.object(id), x, y, p.id);
      const door = put('wood_door', x0 + 11);
      const bed = put('bed', x0 + 2);
      put('torch', x0 + 6, gy - 3);
      put('chair', x0 + 9);
      const chest = put('chest', x0 + 6);
      return { bed: bed.id, door: door.id, chest: chest.id };
    },
    buildStationRoom(dx) {
      const c = ctx();
      const p = scene.session?.player;
      if (!c || !p) return null;
      const L = Math.floor(p.location.x + dx), R = L + 13, F = Math.floor(p.location.y);
      for (let x = L; x <= R; x++) for (let y = F - 7; y < F; y++) if (c.world.objectAt(x, y)) return null;
      const T = c.world.tiles, hull = c.world.reg.tid('hull_block'), steel = c.world.reg.wid('steel_wall');
      for (let x = L; x <= R; x++) {
        for (let y = F - 7; y < F; y++) { T.setFg(x, y, 0, 0); T.setBg(x, y, 0); }
        T.setFg(x, F, hull, META_PLACED);
        T.setFg(x, F - 5, hull, META_PLACED);
      }
      for (let y = F - 5; y < F; y++) T.setFg(R, y, hull, META_PLACED);
      for (let y = F - 5; y <= F - 4; y++) T.setFg(L, y, hull, META_PLACED);
      for (let x = L + 1; x < R; x++) for (let y = F - 4; y < F; y++) T.setBg(x, y, steel);
      const put = (id: string, x: number, y: number) => placeObject(c, c.content.object(id), c.world.wrap(x), y, p.id);
      const airlock = put('airlock', L, F - 1);
      const generator = put('oxygen_generator', L + 1, F - 1);
      put('power_pole', L + 8, F - 1);
      const gravity = put('gravity_generator', L + 5, F - 1);
      const wing = put('solar_wing', L + 1, F - 6);
      put('solar_wing', L + 5, F - 6);
      put('solar_wing', L + 9, F - 6);
      return { airlock: airlock.id, generator: generator.id, gravity: gravity.id, wing: wing.id };
    },
    settleNow() {
      const c = ctx();
      if (!c) return null;
      const s = settlement(c);
      const before = new Set(Object.keys(s.npcs));
      s.nextArrival = 0;
      s.incoming = c.now - 1;
      updateVillage(c);
      return Object.keys(s.npcs).find((id) => !before.has(id)) ?? null;
    },
    merchantNow() {
      const c = ctx();
      if (!c) return null;
      const s = settlement(c);
      s.merchant.nextVisit = 0;
      const f = dayFraction(c.now);
      if (f < 0.3 || f > 0.6) c.state.meta.time = Math.floor(c.state.meta.time / DAY) * DAY + DAY * 0.35;
      updateMerchant(c);
      return currentMerchant(c)?.id ?? null;
    },
    questNow(kind) {
      const c = ctx();
      const pid = scene.session?.playerId;
      const p = pid ? c?.state.players[pid] : undefined;
      if (!c || !p) return null;
      const W = c.world.width;
      const v = villageList(c).sort((a, b) => Math.abs(wrapDx(p.location.x, a.x, W)) - Math.abs(wrapDx(p.location.x, b.x, W)))[0];
      if (!v) return null;
      const folk = Object.values(settlement(c).npcs).filter((n) => n.role === 'villager' && n.village === v.id && !n.child).sort((a, b) => (a.id < b.id ? -1 : 1));
      const start = c.state.meta.time;
      for (let d = 0; d < 60; d++) {
        c.state.meta.time = start + d * DAY;
        for (const n of folk) {
          const o = offerFor(c, n.id, p.id);
          if (o && c.content.maps.quests.get(o.def)?.kind === kind) return { npc: n.id, def: o.def, item: o.item, count: o.count };
        }
      }
      c.state.meta.time = start;
      return null;
    },
    eventNow(kind) {
      const c = ctx();
      const centre = c ? villageCentre(c) : null;
      if (!c || !centre) return null;
      const d = director(c);
      d.last[kind] = c.now;
      switch (kind) {
        case 'visitor': return startVisitor(c, centre).id;
        case 'festival': startFestival(c, d, centre); return true;
        case 'sickness': return startSickness(c, settlers(c))?.id ?? null;
        case 'raid': startRaid(c, d, centre, settlers(c)); return d.raid?.ids.length ?? null;
      }
      return null;
    },
    clearCreatures(r) {
      const c = ctx();
      const p = scene.session?.player;
      if (!c || !p) return 0;
      let gone = 0;
      for (const cr of Object.values(c.state.creatures)) {
        if (Math.abs(wrapDx(p.location.x, cr.x, c.world.width)) > r || Math.abs(cr.y - p.location.y) > r) continue;
        delete c.state.creatures[cr.id];
        gone++;
      }
      return gone;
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
