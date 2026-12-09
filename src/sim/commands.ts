/**
 * The single entry point for player intent. Local single-player and the multiplayer server both
 * call `processCommand`; clients never mutate authoritative state directly. Every command is
 * schema-validated, permission-checked and executed transactionally by the owning system.
 * Later systems register additional command types through `registerCommand`.
 */
import { validate, S, type Schema } from '../core/schema';
import { clamp } from '../core/math';
import { notify, type MoveInput, type SimContext } from './context';
import type { PlayerState } from './state';
import { EQUIP_SLOTS, type AttrId, type EquipSlot } from './content/types';
import { startAction, cancelAction } from './actor/actions';
import { placeStructure } from './build/placement';
import { addFuel, getStructure, harvestCrop, plantCrop, setRespawn, toggleDoor } from './build/buildings';
import { canModify } from './build/placement';
import { useItem, dropItem, pickupItem } from './actor/consume';
import { equipFromSlot, unequip, repairEquipped } from './actor/equipment';
import { moveSlot, splitStack, sortInventory, Transaction, getInventory } from './actor/inventory';
import { buyFromMarket, sellToMarket, burn } from './economy/market';
import { startResearch, analyzeItem } from './research/research';
import { spendAttributePoint, unlockSkill, respecSkills, respecCost } from './actor/progression';
import { respawnPlayer } from './combat/damage';
import { distanceToStructure } from './world/site';
import { maxDisplacement } from './actor/movement';

// Side-effect imports register action handlers.
import './actor/gather';
import './actor/crafting';
import './research/research';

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
    if (cmd.type !== 'input') notify(ctx, p.id, `err.${res.split(':')[0]}`, { detail: res }, 'warn');
    return { ok: false, error: res };
  }
  return { ok: true, data: res && typeof res === 'object' ? res.data : undefined };
}

const num = S.num();
const int = S.int();
const str = S.str();

registerCommand('input', {
  schema: S.obj({ type: str, dx: num, dz: num, dy: S.opt(num), run: S.bool(), jump: S.bool(), crouch: S.bool(), block: S.opt(S.bool()), yaw: num, pos: S.opt(S.obj({ x: num, y: num, z: num })), dt: S.opt(num) }),
  run(ctx, p, c) {
    const len = Math.hypot(c.dx, c.dz);
    const input: MoveInput = { dx: len > 1 ? c.dx / len : c.dx, dz: len > 1 ? c.dz / len : c.dz, dy: clamp(c.dy ?? 0, -1, 1), run: c.run, jump: c.jump, crouch: c.crouch, block: !!c.block, yaw: Number.isFinite(c.yaw) ? c.yaw : 0 };
    ctx.transient.inputs[p.id] = input;
    // Optional client-predicted position: accepted only within the physically possible envelope.
    if (c.pos && c.dt) {
      const d = Math.hypot(c.pos.x - p.location.x, c.pos.z - p.location.z);
      if (d <= maxDisplacement(ctx, p, clamp(c.dt, 0, 0.5)) && Math.abs(c.pos.y - p.location.y) < 3) return null;
      return 'position_rejected';
    }
    return null;
  },
});

registerCommand('action', {
  schema: S.obj({ type: str, kind: str, target: str, data: S.opt(S.rec(S.union(S.str(), S.num()))) }),
  run: (ctx, p, c) => startAction(ctx, p, c.kind, c.target, c.data ?? {}),
});

registerCommand('cancel', {
  schema: S.obj({ type: str }),
  run: (ctx, p) => (cancelAction(ctx, p.id, 'cancelled') ? null : 'no_action'),
});

registerCommand('place', {
  schema: S.obj({ type: str, def: str, x: num, y: S.opt(num), z: num, rot: int }),
  run(ctx, p, c) {
    const r = placeStructure(ctx, p, { def: c.def, x: c.x, y: c.y, z: c.z, rot: c.rot });
    return r.ok ? { data: { id: r.structure.id } } : r.error;
  },
});

registerCommand('interact', {
  schema: S.obj({ type: str, verb: str, target: str, arg: S.opt(str) }),
  run(ctx, p, c) {
    if (c.verb === 'pickup') return pickupItem(ctx, p, String(c.target).replace(/^ground:/, ''));
    const sid = String(c.target).replace(/^structure:/, '');
    const s = getStructure(ctx, p.location.siteId, sid);
    if (!s) return 'no_structure';
    switch (c.verb) {
      case 'fuel': return addFuel(ctx, p, s, 1);
      case 'door': return toggleDoor(ctx, p, s);
      case 'respawn': return setRespawn(ctx, p, s);
      case 'plant': return plantCrop(ctx, p, s, c.arg ?? 'grain');
      case 'harvest': return harvestCrop(ctx, p, s);
      default: return 'unknown_verb';
    }
  },
});

registerCommand('use', { schema: S.obj({ type: str, slot: int }), run: (ctx, p, c) => useItem(ctx, p, c.slot) });
registerCommand('drop', { schema: S.obj({ type: str, slot: int, count: int }), run: (ctx, p, c) => dropItem(ctx, p, c.slot, c.count) });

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

/** Resolve "player" or "structure:<id>" to an inventory id the player may access. */
export function accessibleInventory(ctx: SimContext, p: PlayerState, ref: string): string | null {
  if (ref === 'player') return p.inventoryId;
  const sid = ref.replace(/^structure:/, '');
  const s = getStructure(ctx, p.location.siteId, sid);
  if (!s?.inventoryId || s.built < 1) return null;
  if (distanceToStructure(ctx, s, p.location.x, p.location.z) > 4) return null;
  if (!canModify(ctx, p, s) && !s.state.public) return null;
  return s.inventoryId;
}

registerCommand('transfer', {
  schema: S.obj({ type: str, from: str, to: str, slot: int, count: int }),
  run(ctx, p, c) {
    const from = accessibleInventory(ctx, p, c.from);
    const to = accessibleInventory(ctx, p, c.to);
    if (!from || !to) return 'not_permitted';
    if (from === to) return 'same_inventory';
    const st = getInventory(ctx, from).slots[c.slot];
    if (!st) return 'empty_slot';
    const r = new Transaction(ctx).transferSlot(from, c.slot, Math.min(c.count, st.count), to).commit();
    return r.ok ? null : r.error ?? 'failed';
  },
});

registerCommand('buy', { schema: S.obj({ type: str, market: str, item: str, count: int }), run: (ctx, p, c) => buyFromMarket(ctx, p, c.market, c.item, c.count) });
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
registerCommand('mode', {
  schema: S.obj({ type: str, mode: str }),
  run(ctx, p, c) {
    if (c.mode !== 'survival' && c.mode !== 'creative') return 'bad_mode';
    if (c.mode === 'creative' && !ctx.state.meta.settings.creativeAllowed) return 'not_permitted';
    p.status.mode = c.mode;
    return null;
  },
});
registerCommand('hotbar', {
  schema: S.obj({ type: str, index: int, item: S.any() }),
  run(ctx, p, c) {
    if (c.index < 0 || c.index >= p.hotbar.length) return 'bad_slot';
    if (c.item !== null && (typeof c.item !== 'string' || !ctx.content.maps.items.has(c.item))) return 'unknown_item';
    p.hotbar[c.index] = c.item;
    return null;
  },
});
