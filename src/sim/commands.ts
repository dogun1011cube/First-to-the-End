/**
 * The single entry point for player intent. Local single-player and the multiplayer server both
 * call `processCommand`; clients never mutate authoritative state directly. Every command is
 * schema-validated, permission-checked and executed transactionally by the owning system.
 * Later systems register additional command types through `registerCommand`.
 */
import { validate, S, type Schema } from '../core/schema';
import { notify, type PlayerInput, type SimContext } from './context';
import type { PlayerState } from './state';
import { HOTBAR } from './state';
import { EQUIP_SLOTS, type AttrId, type EquipSlot } from './content/types';
import { equipFromSlot, unequip, repairEquipped } from './actor/equipment';
import { moveSlot, splitStack, sortInventory, Transaction, getInventory, makeStack } from './actor/inventory';
import { buyFromMarket, sellToMarket, burn } from './economy/market';
import { closeRoute, openRoute } from './economy/routes';
import { setEscort } from './economy/ambush';
import { abandonQuest, acceptQuest, turnInQuest } from './settlement/quests';
import { startResearch, analyzeItem } from './research/research';
import { spendAttributePoint, unlockSkill, respecSkills, respecCost } from './actor/progression';
import { respawnPlayer } from './combat/damage';
import { craft } from './actor/crafting';
import { interact, containerTransfer, containerTransferAll } from './actor/interact';
import { spawnDrop } from './world/drops';
import { useConsumable } from './actor/consume';
import { setMachineRecipe, setPriority } from './industry/power';
import { setLogistics } from './industry/drones';
import { replaceFuse, setFuseCut } from './industry/overload';
import { rotateObject, setInserterFilter } from './industry/logistics';
import { toggleFluid } from './industry/fluids';
import { setCondition } from './industry/circuits';

export type Command = { type: string; [k: string]: unknown };

export interface CommandResult {
  ok: boolean;
  error?: string;
  data?: unknown;
}

export interface CommandDef {
  schema: Schema;
  /** Allowed while dead (respawn, chat...). */
  whileDead?: boolean;
  /** Silent: failures produce no player notice (high-frequency commands). */
  quiet?: boolean;
  run(ctx: SimContext, p: PlayerState, cmd: any): string | null | { data: unknown };
}

const COMMANDS = new Map<string, CommandDef>();

export function registerCommand(type: string, def: CommandDef): void {
  COMMANDS.set(type, def);
}

export function commandTypes(): string[] {
  return [...COMMANDS.keys()];
}

export function processCommand(ctx: SimContext, playerId: string, cmd: Command): CommandResult {
  const p = ctx.state.players[playerId];
  if (!p) return { ok: false, error: 'no_player' };
  if (!cmd || typeof cmd.type !== 'string') return { ok: false, error: 'bad_command' };
  const def = COMMANDS.get(cmd.type);
  if (!def) return { ok: false, error: 'unknown_command' };
  const errs = validate(cmd, def.schema);
  if (errs.length) return { ok: false, error: `invalid:${errs[0]!.path}` };
  if (!p.status.alive && !def.whileDead) return { ok: false, error: 'dead' };
  let res: ReturnType<CommandDef['run']>;
  try {
    res = def.run(ctx, p, cmd);
  } catch (e) {
    // Never let a malformed command crash the simulation.
    return { ok: false, error: `exception:${(e as Error).message}` };
  }
  if (typeof res === 'string') {
    if (!def.quiet) notify(ctx, p.id, `err.${res.split(':')[0]}`, { detail: res }, 'warn');
    return { ok: false, error: res };
  }
  return { ok: true, data: res && typeof res === 'object' ? res.data : undefined };
}

const num = S.num();
const int = S.int();
const str = S.str();
const bool = S.bool();

registerCommand('input', {
  quiet: true,
  schema: S.obj({ type: str, left: bool, right: bool, up: bool, down: bool, jump: bool, run: bool, use: bool, aimX: num, aimY: num }),
  run(ctx, p, c) {
    const input: PlayerInput = {
      left: !!c.left, right: !!c.right, up: !!c.up, down: !!c.down, jump: !!c.jump, run: !!c.run, use: !!c.use,
      aimX: Number.isFinite(c.aimX) ? c.aimX : p.location.x, aimY: Number.isFinite(c.aimY) ? c.aimY : p.location.y,
    };
    ctx.transient.inputs[p.id] = input;
    return null;
  },
});

registerCommand('select', {
  quiet: true,
  schema: S.obj({ type: str, slot: int }),
  run(ctx, p, c) {
    if (c.slot < 0 || c.slot >= HOTBAR) return 'bad_slot';
    if (p.selected !== c.slot) delete ctx.transient.mining[p.id];
    p.selected = c.slot;
    return null;
  },
});

registerCommand('craft', {
  schema: S.obj({ type: str, recipe: str, count: S.opt(int) }),
  run: (ctx, p, c) => craft(ctx, p, c.recipe, c.count ?? 1),
});

registerCommand('interact', {
  schema: S.obj({ type: str, x: num, y: num }),
  run(ctx, p, c) {
    const r = interact(ctx, p, c.x, c.y);
    return typeof r === 'string' ? (r === 'nothing' ? { data: {} } : r) : { data: r };
  },
});

registerCommand('container', {
  schema: S.obj({ type: str, dir: S.str({ enum: ['put', 'take'] }), slot: int, count: int }),
  run: (ctx, p, c) => containerTransfer(ctx, p, c.dir, c.slot, c.count),
});
registerCommand('containerAll', {
  schema: S.obj({ type: str, dir: S.str({ enum: ['put', 'take'] }) }),
  run: (ctx, p, c) => containerTransferAll(ctx, p, c.dir),
});
registerCommand('closeContainer', {
  quiet: true,
  schema: S.obj({ type: str }),
  run(_ctx, p) {
    delete p.openObject;
    return null;
  },
});

registerCommand('use', { schema: S.obj({ type: str, slot: int }), run: (ctx, p, c) => useConsumable(ctx, p, c.slot) });

registerCommand('drop', {
  schema: S.obj({ type: str, slot: int, count: int }),
  run(ctx, p, c) {
    const inv = getInventory(ctx, p.inventoryId);
    const st = inv.slots[c.slot];
    if (!st) return 'empty_slot';
    const r = new Transaction(ctx).removeSlot(inv.id, c.slot, Math.max(1, Math.min(c.count, st.count))).commit();
    if (!r.ok) return r.error ?? 'failed';
    const f = p.location.facing;
    spawnDrop(ctx, r.removed[0]!, p.location.x + f * 0.9, p.location.y - 1.6, { vx: f * 7, vy: -4, by: p.id });
    return null;
  },
});

registerCommand('equip', {
  schema: S.obj({ type: str, slot: int, to: S.opt(str) }),
  run: (ctx, p, c) => (c.to && !EQUIP_SLOTS.includes(c.to as EquipSlot) ? 'bad_slot' : equipFromSlot(ctx, p, c.slot, c.to as EquipSlot | undefined)),
});
registerCommand('unequip', {
  schema: S.obj({ type: str, slot: str }),
  run: (ctx, p, c) => (EQUIP_SLOTS.includes(c.slot as EquipSlot) ? unequip(ctx, p, c.slot as EquipSlot) : 'bad_slot'),
});
registerCommand('repairItem', {
  schema: S.obj({ type: str, slot: str }),
  run: (ctx, p, c) => (EQUIP_SLOTS.includes(c.slot as EquipSlot) ? repairEquipped(ctx, p, c.slot as EquipSlot) : 'bad_slot'),
});

registerCommand('invMove', {
  quiet: true,
  schema: S.obj({ type: str, from: int, to: int }),
  run(ctx, p, c) {
    const r = moveSlot(ctx, p.inventoryId, c.from, c.to);
    return r.ok ? null : r.error ?? 'failed';
  },
});
registerCommand('invSplit', {
  schema: S.obj({ type: str, slot: int, count: int }),
  run(ctx, p, c) {
    const r = splitStack(ctx, p.inventoryId, c.slot, c.count);
    return r.ok ? null : r.error ?? 'failed';
  },
});
registerCommand('invSort', { schema: S.obj({ type: str }), run: (ctx, p) => (sortInventory(ctx, p.inventoryId), null) });

registerCommand('setRecipe', { schema: S.obj({ type: str, objectId: str, recipe: S.opt(S.str()) }), run: (ctx, p, c) => setMachineRecipe(ctx, p, c.objectId, c.recipe ?? null) });
registerCommand('replaceFuse', { schema: S.obj({ type: str, objectId: str }), run: (ctx, p, c) => replaceFuse(ctx, p, c.objectId) });
registerCommand('setFuseCut', { schema: S.obj({ type: str, objectId: str, cut: S.int({ min: 2, max: 3 }) }), run: (ctx, p, c) => setFuseCut(ctx, p, c.objectId, c.cut) });
registerCommand('setLogistics', { schema: S.obj({ type: str, objectId: str, mode: S.str({ enum: ['none', 'provide', 'request', 'unrequest'] }), item: S.opt(S.str()), count: S.opt(S.int({ min: 1, max: 9999 })) }), run: (ctx, p, c) => setLogistics(ctx, p, c.objectId, c.mode, c.item, c.count) });
registerCommand('setPriority', { schema: S.obj({ type: str, objectId: str, prio: S.int({ min: 1, max: 3 }) }), run: (ctx, p, c) => setPriority(ctx, p, c.objectId, c.prio) });
registerCommand('rotate', { schema: S.obj({ type: str, objectId: str }), run: (ctx, p, c) => rotateObject(ctx, p, c.objectId) });
registerCommand('fluidToggle', { schema: S.obj({ type: str, objectId: str }), run: (ctx, p, c) => toggleFluid(ctx, p, c.objectId) });
registerCommand('setCondition', {
  schema: S.obj({ type: str, objectId: str, item: S.opt(S.str({ maxLength: 64 })), op: S.opt(S.str({ enum: ['<', '>'] })), count: S.opt(S.num({ min: 0, max: 99999 })) }),
  run: (ctx, p, c) => setCondition(ctx, p, c.objectId, c.item, c.op, c.count),
});
registerCommand('setFilter', { schema: S.obj({ type: str, objectId: str, item: S.opt(S.str()) }), run: (ctx, p, c) => setInserterFilter(ctx, p, c.objectId, c.item ?? null) });
registerCommand('buy', { schema: S.obj({ type: str, market: str, item: str, count: int }), run: (ctx, p, c) => buyFromMarket(ctx, p, c.market, c.item, c.count) });
registerCommand('openTradeRoute', {
  schema: S.obj({ type: str, post: str, to: str }),
  run: (ctx, p, c) => {
    const r = openRoute(ctx, p, c.post, c.to);
    return typeof r === 'string' ? r : { data: { routeId: r.id } };
  },
});
registerCommand('questAccept', { schema: S.obj({ type: str, npc: str }), run: (ctx, p, c) => acceptQuest(ctx, p, c.npc) });
registerCommand('questTurnIn', { schema: S.obj({ type: str, quest: str }), run: (ctx, p, c) => turnInQuest(ctx, p, c.quest) });
registerCommand('questAbandon', { schema: S.obj({ type: str, quest: str }), run: (ctx, p, c) => abandonQuest(ctx, p, c.quest) });
registerCommand('routeEscort', { schema: S.obj({ type: str, route: str, on: bool }), run: (ctx, p, c) => setEscort(ctx, p.id, c.route, c.on) });
registerCommand('closeTradeRoute', { schema: S.obj({ type: str, route: str }), run: (ctx, p, c) => closeRoute(ctx, p, c.route) });
registerCommand('sell', { schema: S.obj({ type: str, market: str, item: str, count: int }), run: (ctx, p, c) => sellToMarket(ctx, p, c.market, c.item, c.count) });
registerCommand('research', { schema: S.obj({ type: str, tech: str }), run: (ctx, p, c) => startResearch(ctx, p, c.tech) });
registerCommand('analyze', { schema: S.obj({ type: str, slot: int }), run: (ctx, p, c) => analyzeItem(ctx, p, c.slot) });
registerCommand('attr', { schema: S.obj({ type: str, attr: str }), run: (ctx, p, c) => spendAttributePoint(ctx, p, c.attr as AttrId) });
registerCommand('skill', { schema: S.obj({ type: str, skill: str }), run: (ctx, p, c) => unlockSkill(ctx, p, c.skill) });
registerCommand('respec', {
  schema: S.obj({ type: str }),
  run(ctx, p) {
    const cost = respecCost(p);
    const err = respecSkills(ctx, p);
    if (!err) burn(ctx, cost, `respec:${p.id}`);
    return err;
  },
});
registerCommand('respawn', { schema: S.obj({ type: str }), whileDead: true, run: (ctx, p) => respawnPlayer(ctx, p) });
/** A line of chat, shown to everyone in the world (multiplayer; alone you only see your own). */
registerCommand('chat', {
  schema: S.obj({ type: str, text: str }),
  whileDead: true,
  run(ctx, p, c) {
    const text = String(c.text).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
    if (!text) return 'empty';
    const last = ctx.transient.timers[`chat:${p.id}`] ?? -1;
    if (ctx.now - last < 0.4) return 'too_fast';
    ctx.transient.timers[`chat:${p.id}`] = ctx.now;
    ctx.events.emit('notice', { key: 'msg.chat', params: { name: p.identity.name, text }, kind: 'info' });
    return null;
  },
});
registerCommand('mode', {
  schema: S.obj({ type: str, mode: str }),
  run(ctx, p, c) {
    if (c.mode !== 'survival' && c.mode !== 'creative') return 'bad_mode';
    if (c.mode === 'creative' && !ctx.state.meta.settings.creativeAllowed) return 'not_permitted';
    p.status.mode = c.mode;
    return null;
  },
});
/** Creative mode: take any item. */
registerCommand('creativeGive', {
  schema: S.obj({ type: str, item: str, count: int }),
  run(ctx, p, c) {
    if (p.status.mode !== 'creative') return 'not_permitted';
    if (!ctx.content.maps.items.has(c.item)) return 'unknown_item';
    const def = ctx.content.item(c.item);
    const n = Math.max(1, Math.min(c.count, def.stackSize));
    const r = new Transaction(ctx).add(p.inventoryId, makeStack(ctx, c.item, n)).commit();
    return r.ok ? null : r.error ?? 'failed';
  },
});
