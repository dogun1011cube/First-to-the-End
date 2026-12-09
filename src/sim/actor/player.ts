/**
 * SYSTEM 01 — Player entity architecture.
 * A player is a set of separate components (identity, attributes, progression, skills, inventory ref,
 * equipment, vitals, effects, location, social, knowledge). Every other system references players only
 * by their stable id.
 */
import { clamp } from '../../core/math';
import { newId, notify, type SimContext } from '../context';
import { ATTRIBUTES, type AttrId } from '../content/types';
import type { PlayerState, Vitals } from '../state';
import { addItems, createInventory, makeStack } from './inventory';
import { mint } from '../economy/market';
import { stat } from './stats';

export const CREATION_POINTS = 8;
export const CREATION_MAX = 12;
export const HOTBAR_SIZE = 8;
export const PLAYER_SLOTS = 30;

export interface CreatePlayerInput {
  name: string;
  accountId?: string;
  background?: string;
  /** Extra points spent at character creation (sum <= CREATION_POINTS). */
  allocation?: Partial<Record<AttrId, number>>;
  appearance?: Partial<PlayerState['identity']['appearance']>;
  siteId?: string;
}

export function validateCreation(ctx: SimContext, input: CreatePlayerInput): string | null {
  const name = (input.name ?? '').trim();
  if (name.length < 1 || name.length > 24) return 'invalid_name';
  if (/[<>{}\u0000-\u001f]/.test(name)) return 'invalid_name';
  if (input.background && !ctx.content.maps.backgrounds.has(input.background)) return 'unknown_background';
  let spent = 0;
  for (const [a, v] of Object.entries(input.allocation ?? {})) {
    if (!(ATTRIBUTES as readonly string[]).includes(a)) return 'invalid_attribute';
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return 'invalid_attribute';
    spent += v;
  }
  if (spent > CREATION_POINTS) return 'too_many_points';
  return null;
}

export function freshVitals(): Vitals {
  return { health: 1, stamina: 1, hunger: 85, thirst: 85, fatigue: 0, bodyTemp: 0, oxygen: 100 };
}

export function createPlayer(ctx: SimContext, input: CreatePlayerInput): PlayerState {
  const err = validateCreation(ctx, input);
  if (err) throw new Error(err);
  const bg = ctx.content.maps.backgrounds.get(input.background ?? 'survivor') ?? ctx.content.list('backgrounds')[0];
  const base = {} as Record<AttrId, number>;
  for (const a of ATTRIBUTES) {
    const def = ctx.content.maps.attributes.get(a);
    base[a] = clamp((def?.base ?? 5) + (bg?.attributes[a] ?? 0) + (input.allocation?.[a] ?? 0), def?.min ?? 1, CREATION_MAX + (bg?.attributes[a] ?? 0));
  }
  const id = newId(ctx, 'p');
  const siteId = input.siteId ?? ctx.state.universe.homePlanet + ':home';
  const site = ctx.state.sites[siteId] ?? Object.values(ctx.state.sites)[0];
  if (!site) throw new Error('no site to spawn in');
  const inv = createInventory(ctx, { slots: PLAYER_SLOTS, maxWeight: 100, owner: id });
  const faction = newId(ctx, 'f');
  ctx.state.factions[faction] = { id: faction, name: `${input.name.trim()}`, kind: 'player', members: [id], treasury: 0, reputation: {}, techs: [], color: '#4fc3f7' };
  ctx.state.research[faction] = { factionId: faction, points: 0, active: null, progress: {}, completed: [], log: [] };
  const p: PlayerState = {
    id,
    identity: {
      name: input.name.trim(),
      accountId: input.accountId,
      appearance: { body: 0, skin: '#e0b48a', hair: '#3b2a1e', outfit: '#3f6e8c', ...input.appearance },
      createdAt: ctx.now,
      background: bg?.id ?? 'survivor',
    },
    attributes: { base, unspent: 0 },
    progression: { level: 1, xp: 0, totalXp: 0, categoryXp: {}, recent: {}, achievements: [] },
    skills: { unlocked: [...(bg?.skills ?? [])], points: 1, respecs: 0 },
    inventoryId: inv.id,
    equipment: {},
    hotbar: new Array(HOTBAR_SIZE).fill(null),
    vitals: freshVitals(),
    effects: [],
    location: { siteId: site.id, x: site.spawn.x, y: site.spawn.y + 1, z: site.spawn.z, yaw: 0 },
    social: { reputation: {}, factions: [faction] },
    knowledge: { recipes: [], discoveries: [], sites: [site.id], surveyed: [] },
    wallet: bg?.wallet ?? 0,
    status: { alive: true, mode: 'survival', deaths: 0 },
    stats: {},
  };
  ctx.state.players[id] = p;
  // Convert normalized vitals placeholders to absolute values now that stats can be computed.
  p.vitals.health = stat(ctx, p, 'max_health');
  p.vitals.stamina = stat(ctx, p, 'max_stamina');
  inv.maxWeight = stat(ctx, p, 'carry_weight') * 1.5;
  if (bg) {
    addItems(ctx, inv.id, bg.items.map((s) => makeStack(ctx, s.item, s.count)));
    for (const s of bg.items) autoHotbar(ctx, p, s.item);
  }
  // Starting money enters the economy through the ledger so conservation checks stay exact.
  if (p.wallet > 0) mint(ctx, p.wallet, `start:${id}`);
  ctx.events.emit('player.created', { playerId: id });
  notify(ctx, id, 'msg.welcome', { name: p.identity.name }, 'good');
  return p;
}

const HOTBAR_CATEGORIES = new Set(['tool', 'weapon', 'consumable', 'placeable']);

/** Put a newly obtained usable item on the first free hotbar slot (if not already there). */
export function autoHotbar(ctx: SimContext, p: PlayerState, itemId: string): void {
  const def = ctx.content.maps.items.get(itemId);
  if (!def || !HOTBAR_CATEGORIES.has(def.category) || p.hotbar.includes(itemId)) return;
  const free = p.hotbar.indexOf(null);
  if (free >= 0) p.hotbar[free] = itemId;
}

/** Player-owned reactions to cross-system events. */
export function registerPlayerListeners(ctx: SimContext): void {
  ctx.events.on('item.crafted', (e) => {
    const p = ctx.state.players[e.actor];
    if (p) for (const o of e.outputs) autoHotbar(ctx, p, o.item);
  }, { name: 'player.autoHotbar.craft' });
  ctx.events.on('trade.completed', (e) => {
    const p = ctx.state.players[e.buyer];
    if (p) autoHotbar(ctx, p, e.item);
  }, { name: 'player.autoHotbar.trade' });
}

export function getPlayer(ctx: SimContext, id: string): PlayerState {
  const p = ctx.state.players[id];
  if (!p) throw new Error(`Unknown player ${id}`);
  return p;
}

/** Validate a player record (used after load and on server join). Returns problems found. */
export function validatePlayer(ctx: SimContext, p: PlayerState): string[] {
  const errs: string[] = [];
  for (const a of ATTRIBUTES) {
    const v = p.attributes.base[a];
    const def = ctx.content.maps.attributes.get(a);
    if (typeof v !== 'number' || !Number.isFinite(v)) errs.push(`attribute ${a} invalid`);
    else if (def && (v < def.min || v > def.max)) errs.push(`attribute ${a} out of bounds`);
  }
  if (!ctx.state.inventories[p.inventoryId]) errs.push('missing inventory');
  if (!ctx.state.sites[p.location.siteId]) errs.push('unknown site');
  for (const [k, v] of Object.entries(p.vitals)) if (!Number.isFinite(v)) errs.push(`vital ${k} invalid`);
  for (const s of p.skills.unlocked) if (!ctx.content.skill(s)) errs.push(`unknown skill ${s}`);
  if (p.wallet < 0 || !Number.isFinite(p.wallet)) errs.push('wallet invalid');
  return errs;
}

/** Repair invalid values in place (clamping) so a slightly corrupted save stays playable. */
export function sanitizePlayer(ctx: SimContext, p: PlayerState): void {
  for (const a of ATTRIBUTES) {
    const def = ctx.content.maps.attributes.get(a);
    const v = p.attributes.base[a];
    p.attributes.base[a] = Number.isFinite(v) ? clamp(v, def?.min ?? 1, def?.max ?? 50) : (def?.base ?? 5);
  }
  p.skills.unlocked = p.skills.unlocked.filter((s) => ctx.content.skill(s));
  if (!Number.isFinite(p.wallet) || p.wallet < 0) p.wallet = 0;
  const fv = freshVitals();
  for (const k of Object.keys(fv) as Array<keyof Vitals>) if (!Number.isFinite(p.vitals[k])) p.vitals[k] = fv[k];
}

export function playerInventory(ctx: SimContext, p: PlayerState) {
  return ctx.state.inventories[p.inventoryId]!;
}

/** Debug inspection snapshot (developer diagnostics panel). */
export function inspectPlayer(ctx: SimContext, p: PlayerState): Record<string, unknown> {
  const derived: Record<string, number> = {};
  for (const s of ctx.content.maps.stats.keys()) derived[s] = Math.round(stat(ctx, p, s) * 100) / 100;
  return { id: p.id, level: p.progression.level, location: p.location, vitals: p.vitals, effects: p.effects.map((e) => `${e.id}x${e.stacks}`), derived };
}
