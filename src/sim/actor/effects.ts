/**
 * SYSTEM 12 — Generalized status effects.
 * Instant / periodic / conditional / permanent / reversible effects with explicit stacking rules.
 * Effects never mutate attributes directly: they contribute modifiers through stats.ts (reversible by
 * construction) and periodic vital changes through a callback supplied by the owning system.
 */
import type { SimContext } from '../context';
import type { EffectInstance } from '../state';

export interface EffectHolder {
  effects: EffectInstance[];
}

export interface ApplyOptions {
  duration?: number;
  source?: string;
  stacks?: number;
  intensity?: number;
}

export function applyEffect(ctx: SimContext, holder: EffectHolder, targetId: string, effectId: string, opts: ApplyOptions = {}): EffectInstance | null {
  const def = ctx.content.effect(effectId);
  if (!def) return null;
  const now = ctx.now;
  const duration = opts.duration ?? def.duration;
  const expiresAt = duration > 0 ? now + duration : -1;
  const max = def.maxStacks ?? 1;
  const existing = holder.effects.filter((e) => e.id === effectId);
  let inst: EffectInstance | null = null;
  const interval = def.periodic?.interval ?? 0;
  switch (def.stacking) {
    case 'refresh':
      if (existing[0]) {
        inst = existing[0];
        inst.expiresAt = expiresAt === -1 || inst.expiresAt === -1 ? -1 : Math.max(inst.expiresAt, expiresAt);
        inst.intensity = Math.max(inst.intensity, opts.intensity ?? 1);
      }
      break;
    case 'stack':
      if (existing[0]) {
        inst = existing[0];
        inst.stacks = Math.min(max, inst.stacks + (opts.stacks ?? 1));
        inst.expiresAt = expiresAt;
      }
      break;
    case 'max':
      if (existing[0]) {
        inst = existing[0];
        if (expiresAt === -1 || (inst.expiresAt !== -1 && expiresAt > inst.expiresAt)) inst.expiresAt = expiresAt;
        inst.intensity = Math.max(inst.intensity, opts.intensity ?? 1);
      }
      break;
    case 'independent':
      if (existing.length >= max) {
        // Replace the instance closest to expiring.
        const oldest = existing.reduce((a, b) => (a.expiresAt !== -1 && (b.expiresAt === -1 || a.expiresAt < b.expiresAt) ? a : b));
        holder.effects.splice(holder.effects.indexOf(oldest), 1);
      }
      break;
  }
  if (!inst) {
    inst = {
      id: effectId,
      stacks: Math.min(max, opts.stacks ?? 1),
      startedAt: now,
      expiresAt,
      nextTickAt: interval > 0 ? now + interval : -1,
      source: opts.source ?? 'unknown',
      intensity: opts.intensity ?? 1,
    };
    holder.effects.push(inst);
  }
  ctx.transient.statVersion++;
  ctx.events.emit('effect.applied', { targetId, effect: effectId, stacks: inst.stacks });
  return inst;
}

export function hasEffect(holder: EffectHolder, effectId: string): boolean {
  return holder.effects.some((e) => e.id === effectId);
}

export function removeEffect(ctx: SimContext, holder: EffectHolder, targetId: string, effectId: string): boolean {
  const before = holder.effects.length;
  holder.effects = holder.effects.filter((e) => e.id !== effectId);
  if (holder.effects.length !== before) {
    ctx.transient.statVersion++;
    ctx.events.emit('effect.expired', { targetId, effect: effectId });
    return true;
  }
  return false;
}

/** Remove every effect whose definition lists `trigger` in removeOn (e.g. "eat", "warm", "heal"). */
export function removeByTrigger(ctx: SimContext, holder: EffectHolder, targetId: string, trigger: string): string[] {
  const removed: string[] = [];
  holder.effects = holder.effects.filter((e) => {
    const def = ctx.content.effect(e.id);
    if (def?.removeOn?.includes(trigger)) {
      removed.push(e.id);
      return false;
    }
    return true;
  });
  if (removed.length) {
    ctx.transient.statVersion++;
    for (const id of removed) ctx.events.emit('effect.expired', { targetId, effect: id });
  }
  return removed;
}

/** Set an environment-driven effect on/off without churning (used for cold, sheltered, encumbered...). */
export function setConditional(ctx: SimContext, holder: EffectHolder, targetId: string, effectId: string, active: boolean, duration?: number): void {
  const has = hasEffect(holder, effectId);
  if (active) {
    const def = ctx.content.effect(effectId);
    if (!def) return;
    if (!has) applyEffect(ctx, holder, targetId, effectId, { duration, source: 'environment' });
    else if (def.duration > 0) {
      const inst = holder.effects.find((e) => e.id === effectId)!;
      inst.expiresAt = ctx.now + (duration ?? def.duration);
    }
  } else if (has) {
    const def = ctx.content.effect(effectId);
    // Timed environmental effects (e.g. "sheltered") are allowed to lapse naturally.
    if (def && def.duration === 0) removeEffect(ctx, holder, targetId, effectId);
  }
}

export interface PeriodicResult {
  vitals: Partial<Record<string, number>>;
  damage: Array<{ type: string; amount: number }>;
}

/** Expire effects and run periodic behaviour. Returns aggregated vital deltas and damage for the caller to apply. */
export function tickEffects(ctx: SimContext, holder: EffectHolder, targetId: string): PeriodicResult {
  const now = ctx.now;
  const out: PeriodicResult = { vitals: {}, damage: [] };
  let changed = false;
  for (const e of holder.effects) {
    const def = ctx.content.effect(e.id);
    if (!def?.periodic || e.nextTickAt < 0) continue;
    let guard = 0;
    while (e.nextTickAt <= now && guard++ < 50) {
      // Do not tick past expiry.
      if (e.expiresAt !== -1 && e.nextTickAt > e.expiresAt) break;
      for (const [k, v] of Object.entries(def.periodic.vitals ?? {})) out.vitals[k] = (out.vitals[k] ?? 0) + (v ?? 0) * e.stacks * e.intensity;
      if (def.periodic.damage) out.damage.push({ type: def.periodic.damage.type, amount: def.periodic.damage.amount * e.stacks * e.intensity });
      e.nextTickAt += def.periodic.interval;
    }
  }
  const before = holder.effects.length;
  const expired = holder.effects.filter((e) => e.expiresAt !== -1 && e.expiresAt <= now);
  if (expired.length) {
    holder.effects = holder.effects.filter((e) => !(e.expiresAt !== -1 && e.expiresAt <= now));
    for (const e of expired) ctx.events.emit('effect.expired', { targetId, effect: e.id });
  }
  if (holder.effects.length !== before) changed = true;
  if (changed) ctx.transient.statVersion++;
  return out;
}
