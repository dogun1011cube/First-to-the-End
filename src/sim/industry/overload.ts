/**
 * SYSTEM: overload, overheating and fuses (part of the power balance in ./power).
 *
 * A network is overloaded while its consumers want more than generators and batteries can give.
 * Load shedding (priorities) decides who gets the power there is, but the generators are still
 * pushed past their rating: every running generator that is not solar heats up in proportion to
 * the overload (`state.heat`, 0..100) and cools while the load is within its rating. At full heat
 * it trips: it stops (`state.tripped`, status `overheated`) until it has cooled to TRIP_RESUME —
 * a minute of blackout unless other generators or batteries carry the load. The owner is warned
 * when a generator runs hot.
 *
 * A fuse box on the network takes the hit instead: the moment the network is overloaded, an intact
 * fuse blows (`state.blown`) and cuts every consumer of its priority or lower (`state.cut`: 3 low
 * only — the default — or 2 normal and low). Cut consumers ask for nothing, so the generators stay
 * cool. A blown fuse is replaced by hand from the box's panel (a fuse from the box or the player's
 * bag), or by itself after FUSE_RESET seconds from a spare fuse kept in the box. If the load is still
 * too much, the new fuse blows too.
 *
 * Everything lives in object state (heat, tripped, blown, blownAt, cut), so saves need no migration.
 */
import { notify, type SimContext } from '../context';
import type { ObjectFunction } from '../content/types';
import type { ObjectState, PlayerState } from '../state';
import { Transaction, countItem, getInventory } from '../actor/inventory';
import { canUseObject } from '../world/objects';

export type FuseFn = Extract<ObjectFunction, { type: 'fuse' }>;
type PowerFn = Extract<ObjectFunction, { type: 'power' }>;

/**
 * Heat a generator gains per second at 100 % overload (capped at HEAT_RATE_MAX): half again the
 * load it can carry trips it in a little over two minutes, three times the load in half a minute.
 */
export const HEAT_RATE = 1.5;
export const HEAT_RATE_MAX = 5;
/** Heat lost per second within rating, and while tripped (a trip lasts a minute). */
export const COOL_RATE = 2;
export const TRIP_COOL = 1;
/** The owner is warned once when a generator gets this hot (and again after it cools below HOT_CLEAR). */
export const HOT_WARN = 70;
export const HOT_CLEAR = 50;
/** A tripped generator starts again once cooled to this. */
export const TRIP_RESUME = 40;
/** Seconds before a fuse box puts in a spare fuse by itself. */
export const FUSE_RESET = 10;
/** The item a fuse box burns through. */
export const FUSE_ITEM = 'fuse';

export function fuseFn(ctx: SimContext, def: string): FuseFn | undefined {
  return ctx.content.fn(def, 'fuse');
}

/** Generators that heat under overload: every source but solar panels. */
export function heats(f: PowerFn): boolean {
  return f.role === 'source' && f.source !== 'solar';
}

export function isTripped(o: ObjectState): boolean {
  return o.state.tripped === true;
}

/** Lowest priority cut on a network by its blown fuses (consumers at this priority or lower get nothing); 4 when none. */
export function cutFrom(ctx: SimContext, members: readonly string[]): number {
  let cut = 4;
  for (const id of members) {
    const o = ctx.state.objects[id];
    if (!o || !o.state.blown) continue;
    const f = fuseFn(ctx, o.def);
    if (f) cut = Math.min(cut, fuseCut(o, f));
  }
  return cut;
}

export function fuseCut(o: ObjectState, f: FuseFn): number {
  const c = Number(o.state.cut ?? f.cut ?? 3);
  return c === 2 ? 2 : 3;
}

function tellOwner(ctx: SimContext, owner: string, key: string, params: Record<string, string | number>): void {
  if (ctx.state.players[owner]) { notify(ctx, owner, key, params, 'bad'); return; }
  const members = ctx.state.factions[owner]?.members ?? [];
  if (members.length) for (const m of members) notify(ctx, m, key, params, 'bad');
  else notify(ctx, undefined, key, params, 'bad');
}

/**
 * After a network's balance: blow a fuse on overload, else heat the running generators; cool them
 * otherwise; let tripped ones cool down and start again; put spare fuses into blown boxes.
 * `ratio` is what consumers wanted over what they got (1 when not overloaded).
 */
export function settleOverload(ctx: SimContext, members: readonly string[], ratio: number, running: ReadonlySet<string>, dt: number): void {
  const objs = ctx.state.objects;
  const overloaded = ratio > 1.001;
  let fuseTook = false;
  if (overloaded) {
    // The intact fuse that cuts the least goes first (a low-only fuse before a normal one).
    const fuses = members.map((id) => objs[id]).filter((o): o is ObjectState => !!o && !o.state.blown && !!fuseFn(ctx, o.def))
      .sort((a, b) => fuseCut(b, fuseFn(ctx, b.def)!) - fuseCut(a, fuseFn(ctx, a.def)!) || (a.id < b.id ? -1 : 1));
    const f = fuses[0];
    if (f) {
      f.state.blown = true;
      f.state.blownAt = ctx.now;
      f.state.running = false;
      fuseTook = true;
      ctx.events.emit('fuse.blown', { objectId: f.id, x: f.x, y: f.y });
      tellOwner(ctx, f.owner, 'msg.fuseBlown', { x: Math.round(f.x), y: Math.round(f.y) });
    }
  }
  for (const id of members) {
    const o = objs[id];
    if (!o) continue;
    const pf = ctx.content.fn(o.def, 'power');
    if (pf && heats(pf)) {
      let heat = Number(o.state.heat ?? 0);
      if (isTripped(o)) {
        heat = Math.max(0, heat - TRIP_COOL * dt);
        if (heat <= TRIP_RESUME) { delete o.state.tripped; o.state.status = 'idle'; }
        else o.state.status = 'overheated';
      } else if (overloaded && !fuseTook && running.has(id)) {
        heat += Math.min(HEAT_RATE_MAX, (ratio - 1) * HEAT_RATE) * dt;
        if (heat >= HOT_WARN && !o.state.hot) {
          o.state.hot = true;
          tellOwner(ctx, o.owner, 'msg.generatorHot', { object: o.def });
        }
        if (heat >= 100) {
          heat = 100;
          o.state.tripped = true;
          o.state.status = 'overheated';
          o.state.running = false;
          o.state.output = 0;
          ctx.events.emit('generator.tripped', { objectId: o.id, x: o.x, y: o.y });
          tellOwner(ctx, o.owner, 'msg.generatorTripped', { object: o.def });
        }
      } else heat = Math.max(0, heat - COOL_RATE * dt);
      if (heat < HOT_CLEAR) delete o.state.hot;
      if (heat > 0) o.state.heat = Math.round(heat * 10) / 10;
      else delete o.state.heat;
    }
    const ff = fuseFn(ctx, o.def);
    if (ff && o.state.blown && ctx.now - Number(o.state.blownAt ?? 0) >= FUSE_RESET && o.inventoryId && countItem(getInventory(ctx, o.inventoryId), FUSE_ITEM) > 0) {
      if (new Transaction(ctx).remove(o.inventoryId, FUSE_ITEM, 1).commit().ok) replaced(o);
    }
  }
}

function replaced(o: ObjectState): void {
  delete o.state.blown;
  delete o.state.blownAt;
}

/** Put a new fuse in a blown box by hand: from the box's own slots, else the player's bag. */
export function replaceFuse(ctx: SimContext, p: PlayerState, objectId: string): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  if (!fuseFn(ctx, o.def)) return 'not_a_fuse_box';
  if (!o.state.blown) return 'fuse_intact';
  for (const inv of [o.inventoryId, p.inventoryId]) {
    if (inv && countItem(getInventory(ctx, inv), FUSE_ITEM) > 0 && new Transaction(ctx).remove(inv, FUSE_ITEM, 1).commit().ok) {
      replaced(o);
      return null;
    }
  }
  return 'no_fuse';
}

/** Choose which priorities a fuse box cuts when it blows: 3 low only, 2 normal and low. */
export function setFuseCut(ctx: SimContext, p: PlayerState, objectId: string, cut: number): string | null {
  const o = ctx.state.objects[objectId];
  if (!o) return 'no_object';
  if (!canUseObject(ctx, p, o)) return 'too_far';
  const f = fuseFn(ctx, o.def);
  if (!f) return 'not_a_fuse_box';
  if (cut !== 2 && cut !== 3) return 'bad_mode';
  if (cut === (f.cut ?? 3)) delete o.state.cut;
  else o.state.cut = cut;
  return null;
}
