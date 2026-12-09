/**
 * SYSTEM 02 — Attributes and the unified modifier framework.
 *
 * value = clamp( (base + Σ attr·weight + Σ add) · (1 + Σ mul) )
 * Modifiers come from equipment, equipment sets, skills, status effects (incl. environment, food,
 * injuries) and faction technology. Context-tagged modifiers only apply when the query includes the
 * context (e.g. "mining", "cold", "melee"). No gameplay system computes attributes on its own.
 */
import { clamp } from '../../core/math';
import type { SimContext } from '../context';
import { ATTRIBUTES, type AttrId, type ModifierDef } from '../content/types';
import type { PlayerState } from '../state';

export interface ModifierInstance extends ModifierDef {
  source: string;
}

interface ModCache {
  key: string;
  mods: ModifierInstance[];
}

const modCaches = new WeakMap<SimContext, Map<string, ModCache>>();

/** Gather every modifier currently affecting a player. Cached per tick + stat version. */
export function collectModifiers(ctx: SimContext, p: PlayerState): ModifierInstance[] {
  let perCtx = modCaches.get(ctx);
  if (!perCtx) modCaches.set(ctx, (perCtx = new Map()));
  const key = `${ctx.state.meta.tick}:${ctx.transient.statVersion}`;
  const c = perCtx.get(p.id);
  if (c && c.key === key) return c.mods;
  const mods: ModifierInstance[] = [];
  const setCounts: Record<string, number> = {};
  for (const [slot, stack] of Object.entries(p.equipment)) {
    if (!stack) continue;
    const def = ctx.content.maps.items.get(stack.item);
    if (!def?.equip) continue;
    // Broken items provide nothing.
    if (def.durability && stack.inst && (stack.inst.durability ?? def.durability) <= 0) continue;
    const q = stack.inst?.quality ?? 1;
    for (const m of def.equip.modifiers ?? []) mods.push({ ...m, value: m.value * (m.op === 'mul' ? q : 1), source: `equip:${slot}` });
    if (def.equip.set) setCounts[def.equip.set] = (setCounts[def.equip.set] ?? 0) + 1;
  }
  for (const [setId, count] of Object.entries(setCounts)) {
    const set = ctx.content.maps.sets.get(setId);
    for (const tier of set?.tiers ?? []) if (count >= tier.pieces) for (const m of tier.modifiers) mods.push({ ...m, source: `set:${setId}` });
  }
  for (const sid of p.skills.unlocked) {
    const sk = ctx.content.skill(sid);
    for (const ef of sk?.effects ?? []) if (ef.type === 'modifier' && ef.modifier) mods.push({ ...ef.modifier, source: `skill:${sid}` });
  }
  for (const e of p.effects) {
    const def = ctx.content.effect(e.id);
    for (const m of def?.modifiers ?? []) mods.push({ ...m, value: m.value * e.stacks * e.intensity, source: `effect:${e.id}` });
  }
  for (const fid of p.social.factions) {
    const f = ctx.state.factions[fid];
    for (const tid of f?.techs ?? []) for (const m of ctx.content.tech(tid)?.unlocks.modifiers ?? []) mods.push({ ...m, source: `tech:${tid}` });
  }
  perCtx.set(p.id, { key, mods });
  return mods;
}

function applies(m: ModifierInstance, stat: string, contexts?: readonly string[]): boolean {
  if (m.stat !== stat) return false;
  if (!m.context) return true;
  return !!contexts && contexts.includes(m.context);
}

export function isAttribute(id: string): id is AttrId {
  return (ATTRIBUTES as readonly string[]).includes(id);
}

export function attribute(ctx: SimContext, p: PlayerState, a: AttrId, contexts?: readonly string[]): number {
  const def = ctx.content.maps.attributes.get(a);
  let add = 0, mul = 0;
  for (const m of collectModifiers(ctx, p)) {
    if (!applies(m, a, contexts)) continue;
    if (m.op === 'add') add += m.value;
    else mul += m.value;
  }
  const v = (p.attributes.base[a] + add) * (1 + mul);
  return clamp(v, def?.min ?? 1, def?.max ?? 100);
}

/** Unified stat query used by every gameplay system. */
export function stat(ctx: SimContext, p: PlayerState, id: string, contexts?: readonly string[]): number {
  if (isAttribute(id)) return attribute(ctx, p, id, contexts);
  const def = ctx.content.maps.stats.get(id);
  let base = def?.base ?? 0;
  if (def?.attr) for (const [a, w] of Object.entries(def.attr)) base += attribute(ctx, p, a as AttrId, contexts) * (w ?? 0);
  let add = 0, mul = 0;
  for (const m of collectModifiers(ctx, p)) {
    if (!applies(m, id, contexts)) continue;
    if (m.op === 'add') add += m.value;
    else mul += m.value;
  }
  const v = (base + add) * (1 + mul);
  return clamp(v, def?.min ?? -Infinity, def?.max ?? Infinity);
}

export interface StatBreakdown {
  id: string;
  base: number;
  fromAttributes: Array<{ attr: string; value: number; weight: number }>;
  modifiers: ModifierInstance[];
  total: number;
}

/** Debug/UI explanation of a stat (used by the character sheet and combat debugger). */
export function explainStat(ctx: SimContext, p: PlayerState, id: string, contexts?: readonly string[]): StatBreakdown {
  const def = ctx.content.maps.stats.get(id);
  const fromAttributes = Object.entries(def?.attr ?? {}).map(([a, w]) => ({ attr: a, weight: w ?? 0, value: attribute(ctx, p, a as AttrId, contexts) }));
  return {
    id,
    base: def?.base ?? (isAttribute(id) ? p.attributes.base[id] : 0),
    fromAttributes,
    modifiers: collectModifiers(ctx, p).filter((m) => applies(m, id, contexts)),
    total: stat(ctx, p, id, contexts),
  };
}

/** Sum of armor values per damage type from equipment and sets. */
export function armorValues(ctx: SimContext, p: PlayerState): Record<string, number> {
  const out: Record<string, number> = {};
  const setCounts: Record<string, number> = {};
  for (const stack of Object.values(p.equipment)) {
    if (!stack) continue;
    const def = ctx.content.maps.items.get(stack.item);
    if (!def?.equip) continue;
    if (def.durability && stack.inst && (stack.inst.durability ?? def.durability) <= 0) continue;
    const q = stack.inst?.quality ?? 1;
    for (const [k, v] of Object.entries(def.equip.armor ?? {})) out[k] = (out[k] ?? 0) + (v ?? 0) * q;
    if (def.equip.set) setCounts[def.equip.set] = (setCounts[def.equip.set] ?? 0) + 1;
  }
  for (const [setId, count] of Object.entries(setCounts)) {
    for (const tier of ctx.content.maps.sets.get(setId)?.tiers ?? []) {
      if (count >= tier.pieces) for (const [k, v] of Object.entries(tier.armor ?? {})) out[k] = (out[k] ?? 0) + (v ?? 0);
    }
  }
  out.physical = (out.physical ?? 0) + stat(ctx, p, 'armor');
  return out;
}

/** Total insulation (cold protection, °C) and heat protection from worn equipment. */
export function thermalProtection(ctx: SimContext, p: PlayerState): { insulation: number; heat: number } {
  let insulation = 0, heat = 0;
  for (const stack of Object.values(p.equipment)) {
    if (!stack) continue;
    const def = ctx.content.maps.items.get(stack.item);
    insulation += def?.equip?.insulation ?? 0;
    heat += def?.equip?.heatProtection ?? 0;
  }
  return { insulation, heat };
}
