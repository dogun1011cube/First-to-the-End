/**
 * SYSTEM: the event director (slow tier, authority only). Once a village has settlers, something
 * happens every day or so while a player is near enough to see it: a raid at nightfall, a
 * visitor who may stay, a festival on a good afternoon, a fever going round. Each kind has its
 * own conditions and cool-down; the pick is weighted and deterministic (rng stream 'director').
 * An event is chosen into `pending` with a time of day, announced where that makes sense (raids
 * 90 s ahead), fired at that time if its conditions still hold, then run here until it ends.
 */
import { cache, notify, type SimContext } from '../context';
import { DAY, type ObjectState } from '../state';
import type { SpeciesArchetypeDef } from '../content/types';
import { tr } from '../../core/text';
import { Transaction } from '../actor/inventory';
import { regionIndex, spawnCreature } from '../ecology/creatures';
import { wrapDx } from '../world/constants';
import { rollLootTable } from '../world/objects';
import { findStandSpot, nearestStandSpot } from '../world/spawn';
import { dayFraction } from '../world/weather';
import { settlement, type DirectorState, type EventKind, type NpcState } from './state';
import { bestJob, createNpc, fallSick, isSick, MAX_SETTLERS, NPC_H, NPC_W, remember, settlers, spillInventory, startLeaving } from './npcs';
import { villageCentre } from './merchant';
import { moveIn, vacantHouses } from './village';

/** A player must be this near the village for an event to start. */
const SEEN_R = 100;
export const RAID_WARNING = 90;
export const FESTIVAL_LENGTH = 120;
/** Attending this long counts as having been at the festival. */
export const FESTIVAL_ATTEND = 30;
export const VISIT_STAY = DAY * 0.3;
/** Days between two events of the same kind. */
const COOLDOWN: Record<EventKind, number> = { raid: 2, visitor: 1.5, festival: 4, sickness: 3 };

export function director(ctx: SimContext): DirectorState {
  const s = settlement(ctx);
  return (s.director ??= { next: ctx.now + 1.5 * DAY, last: {} });
}

function seenFrom(ctx: SimContext, x: number, r: number): boolean {
  return Object.values(ctx.state.players).some((p) => p.online !== false && p.status.alive && Math.abs(wrapDx(x, p.location.x, ctx.world.width)) < r);
}

export function averageMood(list: NpcState[]): number {
  return list.length ? list.reduce((m, n) => m + n.mood, 0) / list.length : 0;
}

export function currentVisitor(ctx: SimContext): NpcState | undefined {
  return Object.values(settlement(ctx).npcs).find((n) => n.role === 'visitor' && !n.leaving);
}

function enemiesOn(ctx: SimContext): boolean {
  const st = ctx.state.meta.settings;
  return st.enemies.enabled && st.difficulty !== 'peaceful';
}

/** Can this kind of event happen now? (Cool-downs, village size, mood, settings.) */
export function eventAllowed(ctx: SimContext, d: DirectorState, kind: EventKind, list: NpcState[]): boolean {
  if (ctx.now - (d.last[kind] ?? -1e9) < COOLDOWN[kind] * DAY) return false;
  switch (kind) {
    case 'raid': return enemiesOn(ctx) && list.length >= 2 && ctx.now >= 2 * DAY && !d.raid;
    case 'visitor': return list.length >= 1 && !currentVisitor(ctx);
    case 'festival': return list.length >= 3 && averageMood(list) >= 60 && !d.festival;
    case 'sickness': return list.length >= 2 && list.some((n) => !isSick(ctx, n) && (n.immuneUntil ?? 0) <= ctx.now);
  }
}

function weight(ctx: SimContext, kind: EventKind): number {
  const day = Math.floor(ctx.now / DAY);
  switch (kind) {
    case 'raid': return 1 + Math.min(3, day / 3);
    case 'visitor': return 2;
    case 'festival': return 1.5;
    case 'sickness': return 0.8;
  }
}

/** The next time (at or after now) the day reaches fraction f. */
function nextAt(now: number, f: number): number {
  const start = Math.floor(now / DAY) * DAY + f * DAY;
  return start >= now ? start : start + DAY;
}

function scheduleFor(ctx: SimContext, kind: EventKind): number {
  const rng = ctx.rng('director.when');
  switch (kind) {
    // Raiders come as night falls, villagers still about.
    case 'raid': return nextAt(ctx.now + RAID_WARNING, rng.range(0.8, 0.84));
    case 'visitor': return nextAt(ctx.now, rng.range(0.3, 0.5));
    case 'festival': return nextAt(ctx.now, rng.range(0.6, 0.64));
    case 'sickness': return ctx.now + rng.range(0, 0.2) * DAY;
  }
}

/** Slow tier: choose, announce, fire and run events. */
export function updateDirector(ctx: SimContext): void {
  const s = settlement(ctx);
  const list = settlers(ctx);
  if (!list.length && !s.director) return;
  const d = director(ctx);
  // Events under way run whether or not anyone watches.
  if (d.raid) updateRaid(ctx, d);
  if (d.festival && ctx.now >= d.festival.until) endFestival(ctx, d);
  updateVisitors(ctx);
  const centre = villageCentre(ctx);
  if (!centre || !list.length) return;
  if (d.pending) return firePending(ctx, d, list, centre);
  if (ctx.now < d.next || !seenFrom(ctx, centre.x, SEEN_R)) return;
  const rng = ctx.rng('director');
  d.next = ctx.now + rng.range(0.9, 1.7) * DAY;
  const options = (['raid', 'visitor', 'festival', 'sickness'] as EventKind[]).filter((k) => eventAllowed(ctx, d, k, list));
  if (!options.length) return;
  const total = options.reduce((m, k) => m + weight(ctx, k), 0);
  let r = rng.next() * total;
  let kind = options[options.length - 1];
  for (const k of options) {
    r -= weight(ctx, k);
    if (r <= 0) { kind = k; break; }
  }
  d.pending = { kind, at: scheduleFor(ctx, kind) };
}

function firePending(ctx: SimContext, d: DirectorState, list: NpcState[], centre: { x: number; y: number }): void {
  const p = d.pending!;
  if (p.kind === 'raid' && !p.warned && ctx.now >= p.at - RAID_WARNING) {
    p.warned = true;
    // Which way they will come from is known as soon as the howls are heard.
    p.side = ctx.rng('raid.side').chance(0.5) ? 1 : -1;
    notify(ctx, undefined, 'msg.raidWarning', { side: p.side > 0 ? 'east' : 'west' }, 'warn');
  }
  if (ctx.now < p.at) return;
  delete d.pending;
  // Conditions may have changed since it was chosen (cool-downs not: they held at the pick).
  const still = eventAllowed(ctx, { ...d, last: {} }, p.kind, list);
  if (!still) return;
  if (!seenFrom(ctx, centre.x, SEEN_R)) {
    // Nobody there to see it: try again soon (a raid next nightfall).
    if (ctx.now - p.at < DAY) d.pending = { kind: p.kind, at: p.kind === 'sickness' ? ctx.now + 0.1 * DAY : p.at + DAY, ...(p.side ? { side: p.side } : {}) };
    return;
  }
  d.last[p.kind] = ctx.now;
  switch (p.kind) {
    case 'raid': startRaid(ctx, d, centre, list, p.side); break;
    case 'visitor': startVisitor(ctx, centre); break;
    case 'festival': startFestival(ctx, d, centre); break;
    case 'sickness': startSickness(ctx, list); break;
  }
}

// ───────────── raid ─────────────

/** The beasts that raid the ground at column x (picked with `pick`, by default the shared raid stream). */
export function raidSpecies(ctx: SimContext, x: number, pick: () => number = () => ctx.rng('raid.species').next()): SpeciesArchetypeDef | undefined {
  const biome = ctx.world.biomeAt(x).id;
  const day = Math.floor(ctx.now / DAY);
  const all = [...ctx.content.maps.species.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const fits = all.filter((sp) => sp.hostile && !sp.boss && sp.zone?.includes('surface') && sp.body.move !== 'fly' && sp.body.move !== 'swim'
    && (sp.biomes.includes(biome) || sp.biomes.includes('*')) && sp.hp <= 50 + 8 * day);
  if (!fits.length) return ctx.content.maps.species.get('wolf') ?? ctx.content.maps.species.get('gel_blob');
  return fits[Math.floor(pick() * fits.length)];
}

export function raidSize(ctx: SimContext, settlerCount: number): number {
  const day = Math.floor(ctx.now / DAY);
  const diff = ({ easy: -1, normal: 0, hard: 2 } as Record<string, number>)[ctx.state.meta.settings.difficulty] ?? 0;
  return Math.max(2, Math.min(8, 2 + Math.floor(settlerCount / 2) + Math.floor(day / 8) + diff));
}

export function startRaid(ctx: SimContext, d: DirectorState, centre: { x: number; y: number }, list: NpcState[], fromSide?: number): void {
  const sp = raidSpecies(ctx, centre.x);
  if (!sp) return;
  const size = raidSize(ctx, list.length);
  const rng = ctx.rng('raid');
  const side = fromSide ?? (rng.chance(0.5) ? 1 : -1);
  const ids: string[] = [];
  const w = ctx.world;
  for (let i = 0; i < size; i++) {
    const x = w.wrap(centre.x + side * rng.range(40, 50));
    const spot = findStandSpot(ctx, x, w.surfaceY(Math.floor(x)) - 4, sp.body.w, sp.body.h);
    const c = spawnCreature(ctx, sp, spot.x, spot.y, regionIndex(ctx, spot.x));
    aimAt(ctx, c.id, centre.x);
    ids.push(c.id);
  }
  d.raid = { ids, species: sp.id, size, started: ctx.now, kills: 0, side };
  notify(ctx, undefined, 'msg.raidStarted', { nameKo: tr(sp.name, 'ko', sp.id), nameEn: tr(sp.name, 'en', sp.id), count: size }, 'bad');
}

/** Point a raider at the village: wander around its centre, alert, heading there now. */
function aimAt(ctx: SimContext, id: string, x: number): void {
  const c = ctx.state.creatures[id];
  if (!c) return;
  c.ai.homeX = x;
  c.ai.alert = Math.max(c.ai.alert, 10);
  if (c.ai.state === 'wander') {
    c.ai.gx = ctx.world.wrap(x + ctx.rng(`raid.aim:${id}`).range(-6, 6));
    c.ai.until = ctx.now + 20;
  }
}

/** How far out on the raid side guards gather when the village has no houses to go by. */
export const RALLY_OUT = 12;
/** Guards stand this far outside the outermost door, or the outermost house, on the raid side. */
export const RALLY_DOOR_OUT = 2.5;
export const RALLY_HOUSE_OUT = 5;
/** Guards stand this far inside a gate (on the village side), close enough to strike through it. */
export const RALLY_GATE_IN = 1.6;
/** Houses further than this from the village centre are not part of its edge. */
export const VILLAGE_EDGE_R = 64;
/** Gates (doors of no house) and guard posts this far from the centre still belong to the village. */
export const VILLAGE_WALL_R = 96;

export interface RaidAlarm {
  x: number;
  y: number;
  side: number;
  /**
   * What the guards hold: a guard post on that side, the outermost gate there (from inside), the
   * outermost house door, the outermost house, or a spot out from the centre.
   */
  at: 'post' | 'gate' | 'door' | 'house' | 'centre';
  door?: string;
  /** The guard post or gate held. */
  object?: string;
  /** The outermost watchtower on that side: archers climb it whatever the others hold. */
  tower?: string;
}

/**
 * The village is on alert (a raid announced or under way): where guards should gather — at the
 * outermost guard post on the side the raiders come from; else just inside the outermost gate
 * there (a door that belongs to no house, set in a palisade or wall); else just outside the
 * outermost house door on that side (the village's entrance there); else beyond the outermost
 * house; else a fixed way out from the centre — or null when all is calm. Archers climb the
 * outermost watchtower on that side instead, when there is one (`tower`).
 */
export function raidAlarm(ctx: SimContext): RaidAlarm | null {
  const d = settlement(ctx).director;
  const side = d?.raid?.side ?? (d?.pending?.kind === 'raid' && d.pending.warned ? d.pending.side : undefined);
  if (!side) return null;
  const centre = villageCentre(ctx);
  if (!centre) return null;
  const c = cache(ctx, 'raid.rally', () => ({ t: -1e9, side: 0, cx: NaN, alarm: null as RaidAlarm | null }));
  if (ctx.now - c.t < 2 && c.side === side && c.cx === centre.x && c.alarm) return c.alarm;
  c.alarm = rallyPoint(ctx, centre, side);
  c.t = ctx.now;
  c.side = side;
  c.cx = centre.x;
  return c.alarm;
}

function rallyPoint(ctx: SimContext, centre: { x: number; y: number }, side: number): RaidAlarm {
  const alarm = holdPoint(ctx, centre, side);
  const tower = towerOnSide(ctx, centre, side);
  if (tower) alarm.tower = tower;
  return alarm;
}

/** The outermost watchtower on the raid side, within the village's walls. */
function towerOnSide(ctx: SimContext, centre: { x: number; y: number }, side: number): string | undefined {
  const W = ctx.world.width;
  let best: { id: string; out: number } | null = null;
  for (const id of Object.keys(ctx.state.objects).sort()) {
    const o = ctx.state.objects[id]!;
    if (!ctx.content.fn(o.def, 'watchtower')) continue;
    const dx = wrapDx(centre.x, o.x + 1.5, W);
    const out = side * dx;
    if (Math.abs(dx) <= VILLAGE_WALL_R && Math.abs(o.y - centre.y) <= 40 && out >= 0 && (!best || out > best.out)) best = { id, out };
  }
  return best?.id;
}

function holdPoint(ctx: SimContext, centre: { x: number; y: number }, side: number): RaidAlarm {
  const W = ctx.world.width;
  let door: { o: ObjectState; out: number } | null = null;
  let house: { x: number; y: number; out: number } | null = null;
  const houses = settlement(ctx).houses;
  // Guard posts and gates: placed by hand to say where the village is held.
  const houseDoors = new Set<string>();
  for (const h of Object.values(houses)) for (const d of h.doors ?? []) houseDoors.add(d);
  let post: { o: ObjectState; out: number } | null = null;
  let gate: { o: ObjectState; out: number } | null = null;
  for (const id of Object.keys(ctx.state.objects).sort()) {
    const o = ctx.state.objects[id]!;
    const fns = ctx.content.maps.objects.get(o.def)?.functions;
    if (!fns) continue;
    const isPost = fns.some((f) => f.type === 'guardpost');
    const isGate = !isPost && !houseDoors.has(o.id) && fns.some((f) => f.type === 'door');
    if (!isPost && !isGate) continue;
    const dx = wrapDx(centre.x, o.x + (isPost ? 1 : 0.5), W);
    if (Math.abs(dx) > VILLAGE_WALL_R || Math.abs(o.y - centre.y) > 40) continue;
    const out = side * dx;
    if (out < 0) continue;
    if (isPost && (!post || out > post.out)) post = { o, out };
    if (isGate && (!gate || out > gate.out)) gate = { o, out };
  }
  if (post) return { x: ctx.world.wrap(post.o.x + 1), y: post.o.y + 1, side, at: 'post', object: post.o.id };
  if (gate) return { x: ctx.world.wrap(gate.o.x + 0.5 - side * RALLY_GATE_IN), y: gate.o.y + 1, side, at: 'gate', object: gate.o.id, door: gate.o.id };
  for (const id of Object.keys(houses).sort()) {
    const h = houses[id]!;
    const bed = ctx.state.objects[h.bed];
    if (!bed) continue;
    const bx = bed.x + 1.5;
    if (Math.abs(wrapDx(centre.x, bx, W)) > VILLAGE_EDGE_R) continue;
    const bout = side * wrapDx(centre.x, bx, W);
    if (!house || bout > house.out) house = { x: bx, y: bed.y + 1, out: bout };
    for (const did of h.doors ?? []) {
      const o = ctx.state.objects[did];
      if (!o) continue;
      // A door on the raid side of its own house is a way out toward the raiders.
      if (side * wrapDx(bx, o.x + 0.5, W) <= 0) continue;
      const out = side * wrapDx(centre.x, o.x + 0.5, W);
      if (!door || out > door.out) door = { o, out };
    }
  }
  if (door && (!house || door.out >= house.out - 1)) {
    return { x: ctx.world.wrap(door.o.x + 0.5 + side * RALLY_DOOR_OUT), y: door.o.y + 1, side, at: 'door', door: door.o.id };
  }
  if (house && house.out > -RALLY_OUT) return { x: ctx.world.wrap(house.x + side * RALLY_HOUSE_OUT), y: house.y, side, at: 'house' };
  return { x: ctx.world.wrap(centre.x + side * RALLY_OUT), y: centre.y, side, at: 'centre' };
}

export function raidKilled(ctx: SimContext, creatureId: string): void {
  const r = settlement(ctx).director?.raid;
  if (r && r.ids.includes(creatureId)) r.kills++;
}

function updateRaid(ctx: SimContext, d: DirectorState): void {
  const r = d.raid!;
  const alive = r.ids.filter((id) => ctx.state.creatures[id]);
  const centre = villageCentre(ctx);
  const f = dayFraction(ctx.now);
  const dawn = f >= 0.25 && f < 0.75 && ctx.now - r.started > 60;
  if (!alive.length || dawn || ctx.now - r.started > 0.45 * DAY || !centre) {
    const sp = ctx.content.maps.species.get(r.species);
    const data = { nameKo: tr(sp?.name, 'ko', r.species), nameEn: tr(sp?.name, 'en', r.species), count: r.size, kills: r.kills };
    // Survivors slink off the way they came.
    for (const id of alive) {
      const c = ctx.state.creatures[id];
      if (!c) continue;
      c.ai.homeX = ctx.world.wrap((centre?.x ?? c.x) + r.side * 90);
      c.ai.alert = 0;
      c.ai.until = 0;
    }
    const repelled = r.kills > 0 && r.kills >= Math.ceil(r.size / 2);
    if (repelled) {
      for (const n of settlers(ctx)) remember(ctx, n, 'raid_repelled');
      notify(ctx, undefined, 'msg.raidRepelled', data, 'good');
    } else if (r.kills > 0 || alive.length) {
      // They came, did as they pleased and left: the village feels unsafe.
      if (alive.length) for (const n of settlers(ctx)) remember(ctx, n, 'raid_lost');
      notify(ctx, undefined, 'msg.raidOver', data, 'info');
    }
    ctx.events.emit('history.recorded', { kind: 'event', text: repelled ? 'hist.raidRepelled' : 'hist.raid', data, importance: repelled ? 0.6 : 0.5 });
    delete d.raid;
    return;
  }
  if (centre) for (const id of alive) aimAt(ctx, id, centre.x);
}

// ───────────── visitor ─────────────

export function startVisitor(ctx: SimContext, centre: { x: number; y: number }): NpcState {
  const rng = ctx.rng('visitor');
  const w = ctx.world;
  const side = rng.chance(0.5) ? 1 : -1;
  const fx = w.wrap(centre.x + side * 40);
  const from = findStandSpot(ctx, fx, w.surfaceY(Math.floor(fx)) - 4, NPC_W, NPC_H);
  const post = nearestStandSpot(ctx, w.wrap(centre.x + side * rng.range(4, 8)), centre.y, NPC_W, NPC_H);
  const n = createNpc(ctx, { role: 'visitor', x: from.x, y: from.y });
  n.post = post;
  n.task = { kind: 'visit', x: post.x, y: post.y, since: ctx.now };
  const evening = Math.floor(ctx.now / DAY) * DAY + 0.8 * DAY;
  n.departAt = Math.min(ctx.now + VISIT_STAY, evening > ctx.now ? evening : ctx.now + VISIT_STAY);
  n.stayRoll = Math.round(rng.next() * 1000) / 1000;
  // What they bring along, left behind as a thank-you when they go.
  for (const pk of rollLootTable(ctx, 'visitor_gift', `gift:${n.id}`).picks) new Transaction(ctx).addItem(n.inventoryId, pk.item, pk.count).commit();
  notify(ctx, undefined, 'msg.visitorArrived', { nameKo: n.name.ko, nameEn: n.name.en }, 'good');
  ctx.events.emit('history.recorded', { kind: 'event', text: 'hist.visitor', data: { nameKo: n.name.ko, nameEn: n.name.en }, importance: 0.25 });
  return n;
}

/** Would a visitor like it here enough to stay? A free house, a cheerful village, a coin toss. */
export function visitorWouldStay(ctx: SimContext, n: NpcState): boolean {
  const list = settlers(ctx);
  if (list.length >= MAX_SETTLERS || !vacantHouses(ctx).length || averageMood(list) < 55) return false;
  // Friends made during the visit tip the balance.
  const friends = Object.values(n.opinion).filter((v) => v >= 20).length;
  return (n.stayRoll ?? 1) < Math.min(0.9, 0.5 + friends * 0.15);
}

function updateVisitors(ctx: SimContext): void {
  const f = dayFraction(ctx.now);
  for (const n of Object.values(settlement(ctx).npcs)) {
    if (n.role !== 'visitor' || n.leaving) continue;
    if (ctx.now < (n.departAt ?? 0) && f < 0.8) continue;
    const data = { nameKo: n.name.ko, nameEn: n.name.en };
    const house = visitorWouldStay(ctx, n) ? vacantHouses(ctx)[0] : undefined;
    if (house) {
      n.role = 'settler';
      n.job = bestJob(n);
      n.arrivedAt = ctx.now;
      delete n.post;
      delete n.departAt;
      delete n.stayRoll;
      moveIn(ctx, n, house);
      const bed = ctx.state.objects[house.bed];
      if (bed) n.task = { kind: 'go_home', x: bed.x + 1.5, y: bed.y + 1, target: house.bed, since: ctx.now };
      notify(ctx, undefined, 'msg.visitorStays', data, 'good');
      ctx.events.emit('history.recorded', { kind: 'settler', text: 'hist.visitorStays', data, importance: 0.5 });
      continue;
    }
    const inv = ctx.state.inventories[n.inventoryId];
    const gift = !!inv?.slots.some((st) => !!st);
    spillInventory(ctx, n);
    notify(ctx, undefined, gift ? 'msg.visitorGift' : 'msg.visitorLeft', data, 'info');
    startLeaving(ctx, n, 'visitor');
  }
}

// ───────────── festival ─────────────

export function startFestival(ctx: SimContext, d: DirectorState, centre: { x: number; y: number }): void {
  const spot = nearestStandSpot(ctx, centre.x, centre.y, NPC_W, NPC_H);
  d.festival = { until: ctx.now + FESTIVAL_LENGTH, x: spot.x, y: spot.y, started: ctx.now, attended: {} };
  notify(ctx, undefined, 'msg.festivalStarted', {}, 'good');
}

export function festivalOn(ctx: SimContext): { x: number; y: number } | null {
  const fe = settlement(ctx).director?.festival;
  return fe && ctx.now < fe.until ? fe : null;
}

/** Time spent at the party (called from the frame tier while a person parties). */
export function attend(ctx: SimContext, n: NpcState, dt: number): void {
  const fe = settlement(ctx).director?.festival;
  if (!fe) return;
  fe.attended[n.id] = (fe.attended[n.id] ?? 0) + dt;
  n.needs.social = Math.min(100, n.needs.social + 1.5 * dt);
}

export function endFestival(ctx: SimContext, d: DirectorState): void {
  const fe = d.festival!;
  delete d.festival;
  const s = settlement(ctx);
  const came = Object.keys(fe.attended).filter((id) => fe.attended[id] >= FESTIVAL_ATTEND && s.npcs[id]).sort().map((id) => s.npcs[id]);
  for (const n of came) {
    remember(ctx, n, 'festival');
    n.stats.festivals = (n.stats.festivals ?? 0) + 1;
    for (const o of came) if (o.id !== n.id) n.opinion[o.id] = Math.min(100, (n.opinion[o.id] ?? 0) + 3);
  }
  for (const n of Object.values(s.npcs)) if (n.task.kind === 'party') n.task = { kind: 'wander', x: n.x, y: n.y, since: ctx.now, until: ctx.now + 2 };
  notify(ctx, undefined, 'msg.festivalEnded', { count: came.length }, 'good');
  ctx.events.emit('history.recorded', { kind: 'event', text: 'hist.festival', data: { count: came.length }, importance: 0.4 });
}

// ───────────── sickness ─────────────

export function startSickness(ctx: SimContext, list: NpcState[]): NpcState | undefined {
  const can = list.filter((n) => !isSick(ctx, n) && (n.immuneUntil ?? 0) <= ctx.now).sort((a, b) => (a.id < b.id ? -1 : 1));
  if (!can.length) return undefined;
  const n = can[Math.floor(ctx.rng('sickness').next() * can.length)];
  if (!fallSick(ctx, n)) return undefined;
  remember(ctx, n, 'fell_sick');
  notify(ctx, undefined, 'msg.settlerSick', { nameKo: n.name.ko, nameEn: n.name.en }, 'warn');
  ctx.events.emit('history.recorded', { kind: 'event', text: 'hist.sickness', data: { nameKo: n.name.ko, nameEn: n.name.en }, importance: 0.3 });
  return n;
}
