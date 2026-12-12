/**
 * Secondary interaction ("right click") on a tile: doors, containers (with first-open loot),
 * beds (respawn point + sleep), research terminals, trading posts (open the market), drinking
 * water, harvesting ripe crops, flipping conveyor belts and opening grid machines (inserters,
 * batteries, lamps).
 * Plus container transfers for the open storage object.
 */
import { notify, type SimContext } from '../context';
import type { ObjectState, PlayerState } from '../state';
import { K_CROP } from '../content/tiles';
import { META_VAR_MASK, wrapDx } from '../world/constants';
import { npcAt } from '../settlement/state';
import { checkHouse } from '../settlement/housing';
import { breakUpBrawl } from '../settlement/social';
import { bodiesOverlap, canUseObject, rollLoot } from '../world/objects';
import { breakTile } from '../world/terrain';
import { getInventory, Transaction } from './inventory';
import { drinkAt } from './consume';
import { sleepUntilMorning } from './survival';
import { inReach } from './use';
import { discover, addResearchPoints, primaryFaction } from '../research/research';
import { mint, ensureObjectMarket } from '../economy/market';
import { summonBoss } from '../ecology/creatures';
import { rotateObject } from '../industry/logistics';

export interface InteractResult {
  /** UI the client should open (container, crafting...). */
  open?: 'container' | 'crafting' | 'research' | 'market' | 'machine' | 'settler';
  objectId?: string;
  /** Settler panel subject. */
  npcId?: string;
  /** Market not tied to an object (a visiting merchant). */
  marketId?: string;
}

/** Reach for talking to or trading with a person. */
const PERSON_REACH = 6;

export function interact(ctx: SimContext, p: PlayerState, x: number, y: number): string | InteractResult {
  const w = ctx.world;
  const tx = Math.floor(x), ty = Math.floor(y);
  if (!inReach(ctx, p, tx, ty, 0.5)) return 'too_far';
  const n = npcAt(ctx, x, y);
  if (n && !n.leaving && Math.hypot(wrapDx(p.location.x, n.x, w.width), p.location.y - n.y) <= PERSON_REACH) {
    // A fist fight stops when a player steps in.
    breakUpBrawl(ctx, n);
    // Someone idling or strolling stops and turns to the player while they talk or trade.
    if (n.task.kind === 'wander' || n.task.kind === 'visit' || n.task.kind === 'guard' && !n.task.target) {
      n.task = { kind: 'wander', x: n.x, y: n.y, since: ctx.now, until: ctx.now + 10 };
      n.vx = 0;
      n.facing = wrapDx(n.x, p.location.x, w.width) >= 0 ? 1 : -1;
    }
    if (n.role === 'merchant') return n.marketId && ctx.state.markets[n.marketId] ? { open: 'market', marketId: n.marketId } : 'market_closed';
    return { open: 'settler', npcId: n.id };
  }
  const o = w.objectAt(tx, ty);
  if (o) return interactObject(ctx, p, o);
  const t = w.tiles.fg(tx, ty);
  const def = w.reg.tiles[t];
  if (def && w.reg.kind[t] === K_CROP && def.grow) {
    const ripe = (w.tiles.meta(tx, ty) & META_VAR_MASK) >= def.grow.stages - 1;
    if (!ripe) return 'not_ripe';
    breakTile(ctx, tx, ty, { by: p.id });
    return {};
  }
  if (def?.id === 'bush_berry') {
    breakTile(ctx, tx, ty, { by: p.id });
    return {};
  }
  if (w.tiles.liq(tx, ty) > 0) {
    const err = drinkAt(ctx, p, tx, ty);
    return err ?? {};
  }
  return 'nothing';
}

function interactObject(ctx: SimContext, p: PlayerState, o: ObjectState): string | InteractResult {
  if (!canUseObject(ctx, p, o)) return 'too_far';
  const def = ctx.content.object(o.def);
  const fns = def.functions ?? [];
  if (fns.some((f) => f.type === 'door')) {
    if (o.state.open) {
      const [ow, oh] = def.size;
      if (bodiesOverlap(ctx, o.x, o.y - oh + 1, o.x + ow, o.y + 1)) return 'blocked_body';
    }
    o.state.open = !o.state.open;
    ctx.events.emit('door.toggled', { objectId: o.id, open: !!o.state.open });
    return {};
  }
  if (fns.some((f) => f.type === 'bed')) {
    p.status.respawn = { x: o.x + def.size[0] / 2, y: o.y };
    notify(ctx, p.id, 'msg.spawnSet', {}, 'good');
    if (o.owner !== 'world') {
      const house = checkHouse(ctx, o);
      if (house.ok) notify(ctx, p.id, 'msg.houseOk', { comfort: house.comfort }, 'good');
      else notify(ctx, p.id, 'msg.houseBad', { reason: house.reason ?? 'not_enclosed' }, 'info');
    }
    const err = sleepUntilMorning(ctx, p);
    if (err && err !== 'not_tired') return err;
    return {};
  }
  if (fns.some((f) => f.type === 'market')) {
    const m = ensureObjectMarket(ctx, o);
    if (m) return { open: 'market', objectId: o.id };
  }
  const research = fns.find((f) => f.type === 'research');
  if (research && o.owner === 'world') {
    // Ancient terminals: one-time data download, lore discovery, and they wake the vault guardian.
    if (!o.state.activated) {
      o.state.activated = true;
      addResearchPoints(ctx, primaryFaction(p), 120, `terminal:${o.id}`);
      discover(ctx, p, `terminal:${o.wg ?? o.id}`, 'artifact', 40);
      notify(ctx, p.id, 'msg.terminal', {}, 'good');
      if (o.state.loot === 'vault') summonBoss(ctx, 'deep_warden', o.x + 1, o.y, p.id);
    }
  }
  if (o.inventoryId) {
    if (o.owner !== 'world' && o.owner !== p.id && !p.social.factions.includes(o.owner) && ctx.state.meta.settings.pvp === false) return 'not_owner';
    if (o.state.loot && !o.state.looted) {
      rollLoot(ctx, o);
      ctx.events.emit('container.looted', { objectId: o.id, playerId: p.id, table: String(o.state.loot) });
    }
    if (Number(o.state.coins ?? 0) > 0) {
      const coins = Number(o.state.coins);
      o.state.coins = 0;
      p.wallet += coins;
      mint(ctx, coins, `loot:${o.id}`);
      notify(ctx, p.id, 'msg.coins', { amount: coins }, 'good');
    }
    p.openObject = o.id;
    return { open: 'container', objectId: o.id };
  }
  if (research) return { open: 'research', objectId: o.id };
  if (fns.some((f) => f.type === 'workstation')) return { open: 'crafting', objectId: o.id };
  // Sorters show their filter; belts flip direction; other grid machines without storage (inserters, batteries, lamps…) show their panel.
  if (fns.some((f) => f.type === 'sorter' || f.type === 'gate')) return { open: 'machine', objectId: o.id };
  if (fns.some((f) => f.type === 'conveyor')) return rotateObject(ctx, p, o.id) ?? {};
  if (fns.some((f) => f.type === 'power' || f.type === 'fluid')) return { open: 'machine', objectId: o.id };
  return 'nothing';
}

/** Move items between the player and their open container. */
export function containerTransfer(ctx: SimContext, p: PlayerState, dir: 'put' | 'take', slot: number, count: number): string | null {
  const o = p.openObject ? ctx.state.objects[p.openObject] : undefined;
  if (!o?.inventoryId) return 'no_container';
  if (!canUseObject(ctx, p, o, 7)) {
    delete p.openObject;
    return 'too_far';
  }
  const from = dir === 'put' ? p.inventoryId : o.inventoryId;
  const to = dir === 'put' ? o.inventoryId : p.inventoryId;
  const inv = getInventory(ctx, from);
  const s = inv.slots[slot];
  if (!s) return 'empty_slot';
  const n = Math.max(1, Math.min(count, s.count));
  const r = new Transaction(ctx).transferSlot(from, slot, n, to).commit();
  if (!r.ok) return r.error ?? 'failed';
  return null;
}

/** Move everything that fits (quick stack / loot all). */
export function containerTransferAll(ctx: SimContext, p: PlayerState, dir: 'put' | 'take'): string | null {
  const o = p.openObject ? ctx.state.objects[p.openObject] : undefined;
  if (!o?.inventoryId) return 'no_container';
  if (!canUseObject(ctx, p, o, 7)) return 'too_far';
  const from = dir === 'put' ? p.inventoryId : o.inventoryId;
  const to = dir === 'put' ? o.inventoryId : p.inventoryId;
  const inv = getInventory(ctx, from);
  let moved = 0;
  for (let i = dir === 'put' ? 10 : 0; i < inv.slots.length; i++) {
    const s = inv.slots[i];
    if (!s) continue;
    if (new Transaction(ctx).transferSlot(from, i, s.count, to).commit().ok) moved++;
  }
  return moved ? null : 'inventory_full';
}
