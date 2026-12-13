/**
 * SYSTEM: rockets. A launch pad holding enough rocket parts has a rocket standing on it; rocket
 * fuel in the pad pays for leaving this world (each planet's `launchFuel`). Launching to a planet
 * whose techs the player's faction knows burns the fuel, takes the rocket's parts aboard and asks
 * the host to travel (world/travel); the rocket lands with the travellers. A docking port is a pad
 * that needs no open sky on a station (it can stand in a sealed hangar).
 */
import { S } from '../../core/schema';
import { registerCommand } from '../commands';
import type { SimContext } from '../context';
import type { ObjectState, PlayerState } from '../state';
import { countItem, getInventory, removeItems } from '../actor/inventory';
import { playerHasTech } from '../actor/crafting';
import { canUseObject } from './objects';
import { locationOf, planetDef } from './planets';
import { refreshPad } from './travel';

export interface LaunchCheck {
  /** Null when the rocket can fly there now; else why not. */
  error: string | null;
  parts: number;
  partsNeeded: number;
  fuel: number;
  fuelNeeded: number;
}

/** Rows above a launch pad that must be open (no block, no liquid) for a rocket to lift off. */
export const LAUNCH_CLEARANCE = 24;

/**
 * Is the climb above this pad open: every tile over its width, up to LAUNCH_CLEARANCE rows (or
 * the top of the world), free of blocks and liquid? A pad under a roof, in a cave or at the bottom
 * of the sea cannot launch.
 */
export function skyClear(ctx: SimContext, o: ObjectState): boolean {
  const def = ctx.content.maps.objects.get(o.def);
  const [w, h] = def?.size ?? [1, 1];
  const top = o.y - h;
  const world = ctx.world;
  for (let i = 0; i < w; i++) {
    const x = world.wrap(o.x + i);
    for (let y = top; y >= Math.max(0, top - LAUNCH_CLEARANCE + 1); y--) {
      if (world.solidAt(x, y) || world.tiles.liq(x, y) > 0) return false;
    }
  }
  return true;
}

/** Can the rocket on this pad fly player `p` to planet `to`? */
export function launchCheck(ctx: SimContext, p: PlayerState, objectId: string, to: string): LaunchCheck {
  const o = ctx.state.objects[objectId];
  const fn = o && ctx.content.fn(o.def, 'launchpad');
  const here = locationOf(ctx.content, ctx.state.world);
  const fuelNeeded = planetDef(ctx.content, here)?.launchFuel ?? 0;
  const out: LaunchCheck = { error: null, parts: 0, partsNeeded: fn?.parts ?? 0, fuel: 0, fuelNeeded };
  if (!o || !fn || !o.inventoryId) return { ...out, error: 'not_a_pad' };
  const inv = getInventory(ctx, o.inventoryId);
  out.parts = countItem(inv, 'rocket_part');
  out.fuel = countItem(inv, 'rocket_fuel');
  const dest = planetDef(ctx.content, to);
  if (!dest) out.error = 'unknown_planet';
  else if (to === here) out.error = 'already_here';
  else if (dest.requires?.some((t) => !playerHasTech(ctx, p, t))) out.error = `need_tech:${dest.requires.find((t) => !playerHasTech(ctx, p, t))}`;
  else if (out.parts < out.partsNeeded) out.error = 'no_rocket';
  else if (out.fuel < fuelNeeded) out.error = 'need_fuel';
  else if (!(fn.dock && ctx.world.geo.params.void) && !skyClear(ctx, o)) out.error = 'no_sky';
  else if (ctx.transient.travel) out.error = 'busy';
  return out;
}

registerCommand('rocketLaunch', {
  schema: S.obj({ type: S.str(), objectId: S.str(), to: S.str() }),
  run: (ctx, p, c) => {
    const o = ctx.state.objects[c.objectId];
    if (!o) return 'no_object';
    if (!canUseObject(ctx, p, o)) return 'too_far';
    const chk = launchCheck(ctx, p, o.id, c.to);
    if (chk.error) return chk.error;
    const r = removeItems(ctx, o.inventoryId!, [{ item: 'rocket_part', count: chk.partsNeeded }, ...(chk.fuelNeeded ? [{ item: 'rocket_fuel', count: chk.fuelNeeded }] : [])]);
    if (!r.ok) return 'no_rocket';
    refreshPad(ctx, o.id);
    ctx.transient.travel = { to: c.to, rocket: { parts: chk.partsNeeded, owner: p.id } };
    ctx.events.emit('history.recorded', { kind: 'launch', text: 'hist.launch', data: { who: p.identity.name, planet: c.to }, importance: 0.7 });
    return { data: { to: c.to } };
  },
});

/** Keep pads' rocket looks in step with what they hold. */
export function registerRocketListeners(ctx: SimContext): void {
  ctx.events.on('inventory.changed', (e) => {
    const owner = ctx.state.inventories[e.inventoryId]?.owner;
    if (owner && ctx.state.objects[owner] && ctx.content.fn(ctx.state.objects[owner]!.def, 'launchpad')) refreshPad(ctx, owner);
  }, { name: 'rocket.pad' });
  ctx.events.on('object.placed', (e) => {
    if (ctx.content.fn(e.def, 'launchpad')) refreshPad(ctx, e.objectId);
  }, { name: 'rocket.padPlaced' });
}
