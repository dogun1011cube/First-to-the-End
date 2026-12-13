/**
 * SYSTEM: cargo rockets. A cargo pad holds goods, cargo rockets and rocket fuel. Launching one
 * burns a cargo rocket and half the fuel a crewed launch would need here, and moves the goods
 * (everything but rockets and fuel, which stay for the next launch) straight into the cargo pads
 * of another world the expedition has visited. That world is frozen in `state.away`, so delivery
 * is instant: the goods wait in its pads until somebody flies there. What does not fit stays.
 */
import { S } from '../../core/schema';
import { registerCommand } from '../commands';
import { notify, type SimContext } from '../context';
import type { InventoryState, ObjectState, PlayerState } from '../state';
import { Transaction, addStackTo, capacityFor, countItem, getInventory } from '../actor/inventory';
import { playerHasTech } from '../actor/crafting';
import { canUseObject } from './objects';
import { locationOf, planetDef } from './planets';
import { skyClear } from './rocket';

export const CARGO_ROCKET = 'cargo_rocket';
export const CARGO_TECH = 'interplanetary_logistics';
/** Items that stay in the pad as its supplies rather than flying as cargo. */
const SUPPLIES = new Set([CARGO_ROCKET, 'rocket_fuel']);

export interface CargoCheck {
  /** Null when the goods can fly there now; else why not. */
  error: string | null;
  rockets: number;
  fuel: number;
  fuelNeeded: number;
  /** Units of goods in the pad. */
  goods: number;
}

/** Fuel one cargo launch burns from the world in play: half a crewed launch, rounded up. */
export function cargoFuel(ctx: SimContext): number {
  return Math.ceil((planetDef(ctx.content, locationOf(ctx.content, ctx.state.world))?.launchFuel ?? 0) / 2);
}

/** The cargo pads' inventories on the frozen world `to`, in a fixed order. */
function padsAway(ctx: SimContext, to: string): InventoryState[] {
  const away = ctx.state.away?.[to];
  if (!away) return [];
  const out: InventoryState[] = [];
  for (const o of Object.values(away.objects).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!ctx.content.fn(o.def, 'cargopad') || !o.inventoryId) continue;
    const inv = away.inventories[o.inventoryId];
    if (inv) out.push(inv);
  }
  return out;
}

/** Worlds a cargo rocket could fly to from here: every visited planet but this one. */
export function cargoTargets(ctx: SimContext): string[] {
  return Object.keys(ctx.state.away ?? {}).filter((id) => planetDef(ctx.content, id)).sort();
}

/** Can player `p` send this pad's goods to planet `to`? */
export function cargoCheck(ctx: SimContext, p: PlayerState, objectId: string, to: string): CargoCheck {
  const o = ctx.state.objects[objectId];
  const out: CargoCheck = { error: null, rockets: 0, fuel: 0, fuelNeeded: cargoFuel(ctx), goods: 0 };
  if (!o || !ctx.content.fn(o.def, 'cargopad') || !o.inventoryId) return { ...out, error: 'not_a_pad' };
  const inv = getInventory(ctx, o.inventoryId);
  out.rockets = countItem(inv, CARGO_ROCKET);
  out.fuel = countItem(inv, 'rocket_fuel');
  for (const s of inv.slots) if (s && !SUPPLIES.has(s.item)) out.goods += s.count;
  const here = locationOf(ctx.content, ctx.state.world);
  if (!playerHasTech(ctx, p, CARGO_TECH)) out.error = `need_tech:${CARGO_TECH}`;
  else if (!planetDef(ctx.content, to)) out.error = 'unknown_planet';
  else if (to === here) out.error = 'already_here';
  else if (!ctx.state.away?.[to]) out.error = 'not_visited';
  else if (!padsAway(ctx, to).length) out.error = 'no_cargo_pad';
  else if (!out.goods) out.error = 'no_goods';
  else if (!out.rockets) out.error = 'no_cargo_rocket';
  else if (out.fuel < out.fuelNeeded) out.error = 'need_fuel';
  else if (!ctx.world.geo.params.void && !skyClear(ctx, o)) out.error = 'no_sky';
  return out;
}

registerCommand('cargoLaunch', {
  schema: S.obj({ type: S.str(), objectId: S.str(), to: S.str() }),
  run: (ctx, p, c) => {
    const o = ctx.state.objects[c.objectId];
    if (!o) return 'no_object';
    if (!canUseObject(ctx, p, o)) return 'too_far';
    const chk = cargoCheck(ctx, p, o.id, c.to);
    if (chk.error) return chk.error;
    const hold = getInventory(ctx, o.inventoryId!);
    // Pack the far pads on copies, so nothing changes unless the launch goes through.
    const pads = padsAway(ctx, c.to);
    const copies = pads.map((inv) => ({ ...inv, slots: inv.slots.map((s) => (s ? { ...s, inst: s.inst ? { ...s.inst } : undefined } : null)) }));
    const moves: Array<{ slot: number; count: number }> = [];
    let sent = 0;
    hold.slots.forEach((s, i) => {
      if (!s || SUPPLIES.has(s.item)) return;
      let left = s.count;
      for (const d of copies) {
        const n = Math.min(left, capacityFor(ctx, d, s.item));
        if (n > 0 && !addStackTo(ctx, d, { ...s, count: n, inst: s.inst ? { ...s.inst } : undefined })) left -= n;
        if (!left) break;
      }
      if (left < s.count) {
        moves.push({ slot: i, count: s.count - left });
        sent += s.count - left;
      }
    });
    if (!moves.length) return 'dest_full';
    const tx = new Transaction(ctx).remove(hold.id, CARGO_ROCKET, 1);
    if (chk.fuelNeeded) tx.remove(hold.id, 'rocket_fuel', chk.fuelNeeded);
    for (const m of moves) tx.removeSlot(hold.id, m.slot, m.count);
    const r = tx.commit();
    if (!r.ok) return r.error ?? 'failed';
    pads.forEach((inv, i) => { inv.slots = copies[i]!.slots; });
    notify(ctx, undefined, 'msg.cargoSent', { who: p.identity.name, n: sent, planet: c.to }, 'good');
    ctx.events.emit('history.recorded', { kind: 'cargo', text: 'hist.cargo', data: { who: p.identity.name, n: sent, planet: c.to }, importance: 0.3 });
    return { data: { sent, left: chk.goods - sent } };
  },
});

/** A cargo pad's look: a rocket stands on it while it holds one. */
export function refreshCargoPad(ctx: SimContext, o: ObjectState): void {
  const inv = o.inventoryId ? ctx.state.inventories[o.inventoryId] : undefined;
  o.state.rocket = inv && countItem(inv, CARGO_ROCKET) > 0 ? 1 : 0;
}

export function registerCargoListeners(ctx: SimContext): void {
  ctx.events.on('inventory.changed', (e) => {
    const owner = ctx.state.inventories[e.inventoryId]?.owner;
    const o = owner ? ctx.state.objects[owner] : undefined;
    if (o && ctx.content.fn(o.def, 'cargopad')) refreshCargoPad(ctx, o);
  }, { name: 'cargo.pad' });
}
