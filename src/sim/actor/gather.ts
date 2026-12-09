/**
 * SYSTEM 17 — Resource gathering.
 *
 * Nodes are deterministic per chunk; only depletion deltas are stored. Tool type and tier gate
 * access (tier-0 nodes can be worked bare-handed at a heavy penalty). Gathering time and yield
 * come from the unified stat query with gathering contexts, tools wear per hit, the region's
 * habitat value drops (ecology link), and rare finds roll against discovery_chance.
 */
import { round } from '../../core/math';
import type { SimContext } from '../context';
import type { ItemStack, PlayerState } from '../state';
import type { NodeDef, ToolDef } from '../content/types';
import { findNode, getSite, nodeAmount, regionIndex, setNodeAmount, type NodeSpawn } from '../world/site';
import { stat } from './stats';
import { equipped, isBroken, wear } from './equipment';
import { Transaction, makeStack } from './inventory';
import { registerAction, parseTarget, reach, INTERACT_RANGE } from './actions';
import { notify } from '../context';

export const NODE_CONTEXT: Record<NodeDef['kind'], string> = {
  tree: 'logging', rock: 'mining', ore: 'mining', crystal: 'mining', deposit: 'mining', bush: 'foraging', plant: 'foraging', carcass: 'hunting', ruin: 'salvage',
};

export interface ToolCheck {
  ok: boolean;
  bare: boolean;
  efficiency: number;
  tool?: ToolDef;
  error?: string;
}

/** Determine whether the player can work this node and with what efficiency. */
export function toolFor(ctx: SimContext, p: PlayerState, def: NodeDef): ToolCheck {
  const main = equipped(ctx, p, 'mainhand');
  const tool = main && !isBroken(main.def, main.stack) ? main.def.tool : undefined;
  if (!def.tool) {
    // Hand-gatherable; tools of matching kind (sickle for plants) still help.
    const bonus = tool && (tool.type === 'sickle' || tool.type === 'knife') && (def.kind === 'plant' || def.kind === 'bush') ? tool.speed : 1;
    return { ok: true, bare: !tool, efficiency: bonus, tool };
  }
  if (tool && (tool.type === def.tool || (tool.type === 'drill' && (def.tool === 'pickaxe' || def.tool === 'shovel')))) {
    if (tool.tier < def.minTier) return { ok: false, bare: false, efficiency: 0, tool, error: `need_tier:${def.tool}:${def.minTier}` };
    const eff = tool.speed * (0.6 + 0.4 * tool.power) * (1 + 0.15 * Math.max(0, tool.tier - def.minTier));
    return { ok: true, bare: false, efficiency: eff, tool };
  }
  if (def.minTier === 0) return { ok: true, bare: true, efficiency: 0.35 };
  return { ok: false, bare: true, efficiency: 0, error: `need_tool:${def.tool}:${def.minTier}` };
}

export function gatherDuration(ctx: SimContext, p: PlayerState, def: NodeDef, eff: number): number {
  const ctxTag = NODE_CONTEXT[def.kind];
  const speed = stat(ctx, p, 'gather_speed', [ctxTag]);
  return (0.6 + def.hardness * 1.1) / Math.max(0.05, speed * eff);
}

function locateNode(ctx: SimContext, p: PlayerState, target: string): { spawn: NodeSpawn; def: NodeDef } | string {
  const t = parseTarget(target);
  if (t.type !== 'node') return 'bad_target';
  const spawn = findNode(ctx, p.location.siteId, t.id);
  if (!spawn) return 'no_node';
  if (reach(p, spawn.x, spawn.z) > INTERACT_RANGE + spawn.scale * 0.5) return 'too_far';
  const def = ctx.content.node(spawn.def);
  return { spawn, def };
}

/** Roll the yields of one gathering hit. */
export function rollYields(ctx: SimContext, p: PlayerState, def: NodeDef, bare: boolean): ItemStack[] {
  const rng = ctx.rng(`gather:${p.id}`);
  const mult = stat(ctx, p, 'gather_yield', [NODE_CONTEXT[def.kind]]) * (bare ? 0.6 : 1);
  const out: ItemStack[] = [];
  for (const y of def.yields) {
    if (y.chance !== undefined && !rng.chance(Math.min(1, y.chance * (y.chance < 1 ? Math.sqrt(mult) : 1)))) continue;
    // Stochastic rounding keeps the expected value equal to count × mult.
    const exp = y.count * mult;
    const n = Math.floor(exp) + (rng.chance(exp - Math.floor(exp)) ? 1 : 0);
    if (n > 0) out.push(makeStack(ctx, y.item, n));
  }
  if (rng.chance(stat(ctx, p, 'discovery_chance') * 0.25)) {
    const rare = def.kind === 'ore' || def.kind === 'crystal' || def.kind === 'rock' ? 'data_sample' : def.kind === 'ruin' ? 'ancient_relic' : null;
    if (rare && ctx.content.maps.items.has(rare)) out.push(makeStack(ctx, rare, 1));
  }
  return out;
}

registerAction({
  kind: 'gather',
  begin(ctx, p, target) {
    const loc = locateNode(ctx, p, target);
    if (typeof loc === 'string') return loc;
    const site = getSite(ctx, p.location.siteId);
    if (nodeAmount(ctx, site, loc.spawn, loc.def) < 1) return 'depleted';
    const tc = toolFor(ctx, p, loc.def);
    if (!tc.ok) return tc.error ?? 'need_tool';
    return { duration: gatherDuration(ctx, p, loc.def, tc.efficiency), data: { bare: tc.bare ? 1 : 0 } };
  },
  complete(ctx, p, a) {
    const loc = locateNode(ctx, p, a.target);
    if (typeof loc === 'string') return loc;
    const { spawn, def } = loc;
    const site = getSite(ctx, p.location.siteId);
    const amount = nodeAmount(ctx, site, spawn, def);
    if (amount < 1) return 'depleted';
    const tc = toolFor(ctx, p, def);
    if (!tc.ok) return tc.error ?? 'need_tool';
    const items = rollYields(ctx, p, def, tc.bare);
    if (items.length) {
      const tx = new Transaction(ctx);
      for (const s of items) tx.add(p.inventoryId, s);
      const r = tx.commit();
      if (!r.ok) {
        notify(ctx, p.id, `err.${r.error}`, {}, 'warn');
        return r.error ?? 'inventory_full';
      }
    }
    const left = amount - 1;
    setNodeAmount(ctx, site, spawn, left);
    if (!tc.bare && def.tool) wear(ctx, p, 'mainhand', round(def.hardness * 0.6 * stat(ctx, p, 'tool_wear'), 2));
    if (def.habitat) {
      const ri = regionIndex(site, spawn.x, spawn.z);
      const reg = site.regions[ri];
      if (reg) {
        const d = def.habitat * 0.0025;
        reg.habitat = Math.max(0, reg.habitat - d);
        if (def.kind === 'tree' || def.kind === 'bush' || def.kind === 'plant') reg.biomass = Math.max(0, reg.biomass - d * 0.8);
        ctx.events.emit('environment.changed', { siteId: site.id, region: ri, kind: 'harvest', delta: -d });
      }
    }
    // Stamina cost of physical labor.
    p.vitals.stamina = Math.max(0, p.vitals.stamina - (tc.bare ? 3 : 1.5) * (def.hardness * 0.5 + 0.5));
    ctx.events.emit('resource.gathered', { playerId: p.id, siteId: site.id, nodeId: spawn.id, node: def.id, items, x: spawn.x, z: spawn.z, depleted: left < 1 });
    if (left < 1) return 'done';
    return p.vitals.stamina < 2 ? 'exhausted' : 'repeat';
  },
});
