/**
 * SYSTEM: the village as a whole (slow tier, every 10 s): re-check houses, tell owners when their
 * home breaks, move homeless settlers into free houses, and let a new settler come when a valid
 * house stands empty (one every half day at most, and only while a player is near to see it).
 */
import { notify, type SimContext } from '../context';
import { DAY } from '../state';
import { CHUNK_SHIFT, wrapDx } from '../world/constants';
import { findStandSpot } from '../world/spawn';
import { findRoute } from './path';
import { refreshHouse } from './housing';
import { settlement, type HouseState, type NpcState } from './state';
import { createNpc, MAX_SETTLERS, NPC_H, NPC_W, remember, settlers } from './npcs';

/** Delay between a house becoming available and the settler walking in. */
export const ARRIVAL_DELAY = 45;
export const ARRIVAL_GAP = DAY * 0.5;
const SEEN_R = 120;

function bedPos(ctx: SimContext, h: HouseState): { x: number; y: number } | null {
  const b = ctx.state.objects[h.bed];
  return b ? { x: b.x + 1.5, y: b.y + 1 } : null;
}

/** Valid houses nobody lives in, in a stable order. */
export function vacantHouses(ctx: SimContext): HouseState[] {
  return Object.values(settlement(ctx).houses).filter((h) => h.ok && !h.owner).sort((a, b) => (a.bed < b.bed ? -1 : 1));
}

export function moveIn(ctx: SimContext, n: NpcState, h: HouseState): void {
  h.owner = n.id;
  n.home = h.bed;
  remember(ctx, n, 'new_home');
  n.memories = n.memories.filter((m) => m.id !== 'house_lost');
}

function playerNear(ctx: SimContext, x: number, r: number): boolean {
  return Object.values(ctx.state.players).some((p) => p.online !== false && p.status.alive && Math.abs(wrapDx(x, p.location.x, ctx.world.width)) < r);
}

/** Re-check one house and tell its owner if it just stopped being a home. */
export function recheckHouse(ctx: SimContext, id: string): void {
  const s = settlement(ctx);
  const prev = s.houses[id];
  if (!prev) return;
  const bed = ctx.state.objects[id];
  if (!bed) {
    houseGone(ctx, prev);
    return;
  }
  if (!ctx.world.tiles.hasChunk(bed.x >> CHUNK_SHIFT, bed.y >> CHUNK_SHIFT)) return;
  const wasOk = prev.ok;
  const h = refreshHouse(ctx, id);
  if (!h) { houseGone(ctx, prev); return; }
  const owner = h.owner ? s.npcs[h.owner] : undefined;
  if (owner && wasOk && !h.ok) {
    remember(ctx, owner, 'house_lost');
    notify(ctx, undefined, 'msg.houseBroken', { nameKo: owner.name.ko, nameEn: owner.name.en, reason: h.reason ?? 'not_enclosed' }, 'warn');
  }
}

/** Re-check houses whose bed is within `r` tiles of (x, y) (furniture or a door changed there). */
export function recheckHousesNear(ctx: SimContext, x: number, y: number, r = 24): void {
  const s = ctx.state.ext.settlement as ReturnType<typeof settlement> | undefined;
  if (!s) return;
  for (const id of Object.keys(s.houses)) {
    const bed = ctx.state.objects[id];
    if (!bed || Math.abs(wrapDx(x, bed.x, ctx.world.width)) <= r && Math.abs(bed.y - y) <= r) recheckHouse(ctx, id);
  }
}

/** Re-check every house in loaded chunks and report changes to the people living there. */
export function checkHouses(ctx: SimContext): void {
  for (const id of Object.keys(settlement(ctx).houses)) recheckHouse(ctx, id);
}

/** A bed was removed: its owner is homeless again. */
export function houseGone(ctx: SimContext, h: HouseState): void {
  const s = settlement(ctx);
  delete s.houses[h.bed];
  const owner = h.owner ? s.npcs[h.owner] : undefined;
  if (!owner) return;
  delete owner.home;
  remember(ctx, owner, 'house_lost');
  notify(ctx, undefined, 'msg.houseLost', { nameKo: owner.name.ko, nameEn: owner.name.en }, 'warn');
}

export function updateVillage(ctx: SimContext): void {
  const s = settlement(ctx);
  checkHouses(ctx);
  // Homeless settlers take free houses (nearest first).
  for (const n of settlers(ctx)) {
    if (n.home && s.houses[n.home]) continue;
    delete n.home;
    const free = vacantHouses(ctx);
    if (!free.length) break;
    let best = free[0]!, bd = Infinity;
    for (const h of free) {
      const p = bedPos(ctx, h);
      if (!p) continue;
      const d = Math.abs(wrapDx(n.x, p.x, ctx.world.width)) + Math.abs(p.y - n.y);
      if (d < bd) { bd = d; best = h; }
    }
    moveIn(ctx, n, best);
    notify(ctx, undefined, 'msg.settlerMovedIn', { nameKo: n.name.ko, nameEn: n.name.en }, 'good');
  }
  // Settlers only come to worlds with air they can breathe.
  if (breathableWorld(ctx)) arrivals(ctx);
}

/** Is the open air of this world breathable (settlers, merchants and raiders come only there)? */
export function breathableWorld(ctx: SimContext): boolean {
  return (ctx.world.geo.params.atmosphere ?? 1) >= 0.5;
}

function arrivals(ctx: SimContext): void {
  const s = settlement(ctx);
  const free = vacantHouses(ctx);
  const homeless = settlers(ctx).some((n) => !n.home);
  if (!free.length || homeless || settlers(ctx).length >= MAX_SETTLERS || ctx.now < s.nextArrival) {
    if (!free.length) delete s.incoming;
    return;
  }
  const h = free[0]!;
  const at = bedPos(ctx, h);
  if (!at || !playerNear(ctx, at.x, SEEN_R)) return;
  if (s.incoming === undefined) {
    s.incoming = ctx.now + ARRIVAL_DELAY;
    return;
  }
  if (ctx.now < s.incoming) return;
  delete s.incoming;
  const rng = ctx.rng('settler.arrival');
  // Come from a side with a way in (a door on one side only is common); else from either.
  const first = rng.chance(0.5) ? 1 : -1;
  const dist = rng.range(36, 48);
  let spot: { x: number; y: number } | null = null;
  let wild = 0;
  for (const side of [first, -first]) {
    const sx = ctx.world.wrap(at.x + side * dist);
    const p = findStandSpot(ctx, sx, ctx.world.surfaceY(sx) - 4, NPC_W, NPC_H);
    // Not straight into the jaws of something hungry.
    if (predatorNear(ctx, p.x, p.y, 24)) { wild++; continue; }
    if (findRoute(ctx, p.x, p.y, at.x, at.y, 1)) { spot = p; break; }
    spot ??= p;
  }
  if (wild === 2) {
    // Both ways in are prowled: they wait it out.
    s.incoming = ctx.now + 30;
    return;
  }
  spot ??= at;
  const n = createNpc(ctx, { role: 'settler', x: spot.x, y: spot.y });
  moveIn(ctx, n, h);
  n.task = { kind: 'go_home', x: at.x, y: at.y, target: h.bed, since: ctx.now };
  s.arrived++;
  s.nextArrival = ctx.now + ARRIVAL_GAP;
  // The first merchant comes a day after the first settler.
  if (s.merchant.visits === 0) s.merchant.nextVisit = Math.max(s.merchant.nextVisit, Math.floor(ctx.now / DAY) * DAY + DAY);
  notify(ctx, undefined, 'msg.settlerArrived', { nameKo: n.name.ko, nameEn: n.name.en }, 'good');
  ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.settlerArrived', data: { nameKo: n.name.ko, nameEn: n.name.en }, importance: 0.6 });
}

function predatorNear(ctx: SimContext, x: number, y: number, r: number): boolean {
  for (const c of Object.values(ctx.state.creatures)) {
    if (!ctx.content.maps.species.get(c.species)?.hostile) continue;
    if (Math.abs(wrapDx(x, c.x, ctx.world.width)) <= r && Math.abs(c.y - y) <= r) return true;
  }
  return false;
}
