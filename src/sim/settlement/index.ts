/**
 * Settlement system pack: settlers, houses, the walking merchant. Registered with the simulation
 * as a system module (frame: movement and work; medium: needs and mood; slow: houses, arrivals,
 * families, merchant visits, events, goals, the low-food warning) plus listeners for beds being placed or removed and for slept-through nights.
 */
import type { Simulation } from '../sim';
import type { SimContext } from '../context';
import { refreshHouse, isPlayerBed } from './housing';
import { settlement } from './state';
import { NEED_SPAN, npcTargetProvider, remember, updateNeeds } from './npcs';
import { motionOfNpc, settlerKilled, updateNpcs } from './ai';
import { updateMerchant } from './merchant';
import { breathableWorld, houseGone, recheckHousesNear, updateVillage } from './village';
import { raidKilled, updateDirector } from './director';
import { updateGoals } from './goals';
import { updateFamilies } from './family';
import { checkFood } from './stores';
import './commands';
import './plancommands';

export function settlementModule(sim: Simulation): void {
  const ctx = sim.ctx;
  ctx.transient.targets.push(npcTargetProvider(ctx));
  sim.system({ id: 'npcs', tier: 'frame', dependsOn: ['creatures'], update: (c, dt) => updateNpcs(c, dt) });
  sim.system({ id: 'npc.needs', tier: 'medium', update: (c, dt) => updateNeedsSafe(c, dt) });
  sim.system({
    id: 'settlement', tier: 'slow', update: (c) => {
      if (!c.authority) return;
      updateVillage(c);
      updateFamilies(c);
      if (breathableWorld(c)) {
        updateMerchant(c);
        updateDirector(c);
      }
      updateGoals(c);
      checkFood(c);
    },
  });
  // Beds become houses at once; furniture, lights and doors re-judge the houses around them.
  ctx.events.on('object.placed', (e) => {
    if (!ctx.authority) return;
    const o = ctx.state.objects[e.objectId];
    if (o && isPlayerBed(ctx, o)) refreshHouse(ctx, o.id);
    recheckHousesNear(ctx, e.x, e.y);
  }, { name: 'settlement.objectPlaced' });
  ctx.events.on('object.removed', (e) => {
    if (!ctx.authority) return;
    const s = ctx.state.ext.settlement as ReturnType<typeof settlement> | undefined;
    const h = s?.houses[e.objectId];
    if (h) houseGone(ctx, h);
    recheckHousesNear(ctx, e.x, e.y);
  }, { name: 'settlement.objectRemoved' });
  // A wall or roof block a builder put up may be what finishes a house.
  ctx.events.on('plan.built', (e) => {
    if (ctx.authority && e.layer !== 'obj') recheckHousesNear(ctx, e.x, e.y);
  }, { name: 'settlement.planBuilt' });
  ctx.events.on('entity.died', (e) => {
    if (ctx.authority && e.kind === 'creature' && ctx.state.ext.settlement) {
      raidKilled(ctx, e.entityId);
      settlerKilled(ctx, e.killer);
    }
  }, { name: 'settlement.raidKill' });
  ctx.events.on('time.skipped', (e) => sleptThrough(ctx, e.seconds), { name: 'settlement.sleep' });
}

function updateNeedsSafe(ctx: SimContext, dt: number): void {
  if (ctx.state.ext.settlement) updateNeeds(ctx, dt);
}

/** The players slept through the night: so did the village (needs and memories catch up). */
function sleptThrough(ctx: SimContext, seconds: number): void {
  const s = ctx.state.ext.settlement as ReturnType<typeof settlement> | undefined;
  if (!s || seconds < 60) return;
  for (const n of Object.values(s.npcs)) {
    n.needs.hunger = Math.max(5, n.needs.hunger - (100 / NEED_SPAN.hunger) * seconds * 0.5);
    n.needs.social = Math.max(5, n.needs.social - (100 / NEED_SPAN.social) * seconds * 0.5);
    if (n.role !== 'settler' || n.leaving) continue;
    const home = n.home ? s.houses[n.home] : undefined;
    const bed = n.home ? ctx.state.objects[n.home] : undefined;
    n.needs.rest = home?.ok ? 100 : Math.min(100, n.needs.rest + 50);
    remember(ctx, n, home?.ok ? 'slept_in_bed' : 'slept_outside');
    if (home?.ok && bed) {
      n.x = bed.x + 1.5;
      n.y = bed.y + 1;
      n.vx = n.vy = 0;
      motionOfNpc(ctx, n.id).stuck = 0;
    }
    n.task = { kind: 'wander', x: n.x, y: n.y, since: ctx.now, until: ctx.now + 2 };
  }
}
