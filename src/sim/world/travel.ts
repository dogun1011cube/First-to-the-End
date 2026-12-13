/**
 * SYSTEM: travel between planets (one world in play at a time).
 *
 * The game state holds the world everybody is on (`state.world` with its objects, creatures,
 * drops, markets, the inventories of those and its share of `ext`). Every other planet waits in
 * `state.away[id]`, whole and frozen (nothing grows, spoils or moves there), with its modified
 * chunks inside it. A rocket launch (world/rocket) leaves a request in `ctx.transient.travel`;
 * the host then calls `departTo`, which swaps the worlds and returns the chunks of the world
 * arrived at, and starts a new Simulation on them. The first frame there runs the arrival:
 * an orbital station gets its docking platform, the rocket lands on the travellers' pad (or
 * unfolds a new one), and everybody stands on it.
 *
 * Everybody travels together (the whole expedition, offline players too). Respawn beds are
 * remembered per world.
 */
import type { ContentDB } from '../content/loader';
import { ext, notify, type SimContext } from '../context';
import type { AwayWorld, GameState, InventoryState, ItemStack, Vec2, WorldState } from '../state';
import { Transaction } from '../actor/inventory';
import type { SavedChunks } from './chunks';
import { META_PLACED } from './constants';
import { placeObject } from './objects';
import { geographyFor } from './runtime';
import { findStandSpot } from './spawn';
import { ZERO_G } from './gravity';
import { homePlanetId, locationOf, planetDef, planetParamsFor } from './planets';

/** Keys of `ext` that belong to a world rather than to the whole game. */
export const LOCAL_EXT = ['settlement', 'drones', 'trade', 'weather', 'climate', 'villages'] as const;

/** Height (floor row) of a station's docking platform. */
export const STATION_FLOOR = 300;
const STATION_HALF = 12;

export interface Arrival {
  from: string;
  players: string[];
  rocket?: { parts: number; owner?: string };
}

interface TravelLog {
  visited: string[];
  trips: number;
}

export function travelLog(ctx: SimContext): TravelLog {
  return ext(ctx, 'travel', () => ({ visited: [], trips: 0 }) as TravelLog);
}

/** Inventories that travel with the players: their own and any bag inside them (recursively). */
function travellingInventories(state: GameState): Set<string> {
  const keep = new Set<string>();
  const queue: string[] = [];
  const refs = (s: ItemStack | null | undefined) => {
    const id = s?.inst?.meta?.inventoryId;
    if (typeof id === 'string') queue.push(id);
  };
  for (const p of Object.values(state.players)) {
    queue.push(p.inventoryId);
    for (const s of Object.values(p.equipment)) refs(s);
  }
  for (const inv of Object.values(state.inventories)) if (inv.owner && state.players[inv.owner]) queue.push(inv.id);
  while (queue.length) {
    const id = queue.pop()!;
    if (keep.has(id)) continue;
    const inv = state.inventories[id];
    if (!inv) continue;
    keep.add(id);
    for (const s of inv.slots) refs(s);
  }
  return keep;
}

function homeWidth(content: ContentDB, state: GameState): number {
  const home = homePlanetId(content);
  if (locationOf(content, state.world) === home) return state.world.width;
  return state.away?.[home]?.world.width ?? state.world.width;
}

/** A world never visited before: generated from the planet's parameters with its own seed. */
export function newWorld(content: ContentDB, state: GameState, to: string): WorldState {
  const def = planetDef(content, to);
  if (!def) throw new Error(`unknown planet ${to}`);
  const planet = planetParamsFor(def, homeWidth(content, state));
  const seed = `${state.meta.seed}@${to}`;
  const geo = geographyFor(content, { seed, planet, location: to });
  const sx = geo.spawnX;
  const floor = planet.void ? STATION_FLOOR : geo.surface[sx]!;
  return {
    seed, size: state.world.size, width: planet.width, planet, location: to,
    spawn: { x: sx + 0.5, y: floor },
    removedWg: {}, regions: {}, explored: '', plants: {}, discovered: [],
  };
}

/**
 * Leave the world in play for planet `to`: pack the current world (with `current`, its modified
 * chunks) into `state.away`, bring `to` out of it (or create it) and return the chunks to start
 * the new world's runtime with. Mutates and returns `state`.
 */
export function departTo(state: GameState, content: ContentDB, current: SavedChunks, to: string, opts: { rocket?: Arrival['rocket'] } = {}): { state: GameState; chunks: SavedChunks } {
  const from = locationOf(content, state.world);
  if (from === to) throw new Error('already_there');
  if (!planetDef(content, to)) throw new Error(`unknown planet ${to}`);
  // Pack what lives on the world being left.
  const keep = travellingInventories(state);
  const inventories: Record<string, InventoryState> = {};
  for (const [id, inv] of Object.entries(state.inventories)) {
    if (keep.has(id)) continue;
    inventories[id] = inv;
    delete state.inventories[id];
  }
  const localExt: Record<string, unknown> = {};
  for (const k of LOCAL_EXT) {
    if (k in state.ext) {
      localExt[k] = state.ext[k];
      delete state.ext[k];
    }
  }
  const respawn: Record<string, Vec2> = {};
  for (const p of Object.values(state.players)) {
    if (p.status.respawn) respawn[p.id] = p.status.respawn;
    delete p.status.respawn;
    delete p.openObject;
  }
  const away: AwayWorld = {
    world: { ...state.world, location: from },
    objects: state.objects, creatures: state.creatures, drops: state.drops, markets: state.markets,
    inventories, ext: localExt, chunks: { palette: current.palette, chunks: current.chunks }, respawn, left: state.meta.time,
  };
  state.away = state.away ?? {};
  state.away[from] = away;
  // Unpack (or create) the world arrived at.
  const back = state.away[to];
  let chunks: SavedChunks;
  if (back) {
    delete state.away[to];
    state.world = back.world;
    state.objects = back.objects;
    state.creatures = back.creatures;
    state.drops = back.drops;
    state.markets = back.markets;
    Object.assign(state.inventories, back.inventories);
    Object.assign(state.ext, back.ext);
    for (const p of Object.values(state.players)) if (back.respawn[p.id]) p.status.respawn = back.respawn[p.id];
    chunks = back.chunks;
  } else {
    state.world = newWorld(content, state, to);
    state.objects = {};
    state.creatures = {};
    state.drops = {};
    state.markets = {};
    chunks = { palette: content.reg.palette(), chunks: {} };
  }
  if (!Object.keys(state.away).length) delete state.away;
  for (const p of Object.values(state.players)) p.location = { x: state.world.spawn.x, y: state.world.spawn.y, facing: p.location.facing };
  const arrival: Arrival = { from, players: Object.keys(state.players), ...(opts.rocket ? { rocket: opts.rocket } : {}) };
  state.ext.arrival = arrival;
  return { state, chunks };
}

/** Lay the station's docking platform (hull blocks) if it is not there yet. */
function buildDock(ctx: SimContext): void {
  const hull = ctx.content.reg.tileIndex.get('hull_block');
  if (hull === undefined) return;
  const T = ctx.world.tiles, sx = Math.floor(ctx.state.world.spawn.x);
  if (T.fg(sx, STATION_FLOOR) !== 0) return;
  for (let dx = -STATION_HALF; dx <= STATION_HALF; dx++) T.setFg(sx + dx, STATION_FLOOR, hull, META_PLACED);
}

/**
 * The arriving rocket's pad: on a station a free docking port first (anybody's), then one of its
 * owner's empty pads here, else a new one unfolded by the landing site.
 */
function landingPad(ctx: SimContext, a: Arrival) {
  const owner = a.rocket?.owner ?? a.players[0] ?? '';
  const station = !!ctx.world.geo.params.void;
  const empty = Object.values(ctx.state.objects).filter((o) => ctx.content.fn(o.def, 'launchpad') && Number(o.state.rocket ?? 0) === 0);
  const dock = station ? empty.find((o) => ctx.content.fn(o.def, 'launchpad')!.dock) : undefined;
  const own = dock ?? empty.find((o) => !owner || o.owner === owner);
  if (own) return own;
  const pads = [...ctx.content.maps.objects.values()].filter((d) => d.functions?.some((f) => f.type === 'launchpad'));
  const def = pads.find((d) => !!d.functions!.some((f) => f.type === 'launchpad' && !!f.dock) === station) ?? pads[0];
  if (!def) return null;
  const spot = ctx.state.world.spawn;
  const stand = findStandSpot(ctx, spot.x, spot.y - 2);
  const w = def.size[0];
  const x0 = Math.floor(stand.x) - Math.floor(w / 2), gy = Math.floor(stand.y) - 1;
  for (let i = 0; i < w; i++) if (ctx.world.objectAt(x0 + i, gy)) return null;
  const T = ctx.world.tiles;
  const fill = ctx.content.reg.tileIndex.get(ctx.world.geo.params.void ? 'hull_block' : 'stone') ?? 0;
  for (let i = 0; i < w; i++) {
    for (let y = gy - 3; y <= gy; y++) if (T.fg(x0 + i, y)) T.setFg(x0 + i, y, 0, 0);
    if (!ctx.world.solidAt(x0 + i, gy + 1)) T.setFg(x0 + i, gy + 1, fill, META_PLACED);
  }
  return placeObject(ctx, def, x0, gy, owner);
}

/** Frame-tier: finish an arrival (once, on the first frame of a new world). */
export function updateArrival(ctx: SimContext): void {
  const a = ctx.state.ext.arrival as Arrival | undefined;
  if (!a || !ctx.authority) return;
  delete ctx.state.ext.arrival;
  const here = locationOf(ctx.content, ctx.state.world);
  if (ctx.world.geo.params.void) buildDock(ctx);
  const pad = a.rocket ? landingPad(ctx, a) : null;
  if (pad && a.rocket && pad.inventoryId) {
    new Transaction(ctx).addItem(pad.inventoryId, 'rocket_part', a.rocket.parts).commit();
    refreshPad(ctx, pad.id);
  }
  // Everybody steps out onto the pad (or the landing site).
  let i = 0;
  for (const id of a.players) {
    const p = ctx.state.players[id];
    if (!p) continue;
    const spot = pad ? { x: pad.x + 1 + (i % 3) * 1.2, y: pad.y } : findStandSpot(ctx, ctx.state.world.spawn.x + i, ctx.state.world.spawn.y - 2);
    p.location = { x: ctx.world.wrap(spot.x), y: spot.y, facing: p.location.facing };
    delete ctx.transient.motion[id];
    i++;
  }
  const log = travelLog(ctx);
  log.trips++;
  const first = !log.visited.includes(here);
  if (first) log.visited.push(here);
  notify(ctx, undefined, first ? 'msg.landedFirst' : 'msg.landed', { planet: here }, 'good');
  if ((ctx.state.world.planet.gravity ?? 1) < ZERO_G) notify(ctx, undefined, 'msg.weightless', {}, 'info');
  if (first) ctx.events.emit('history.recorded', { kind: 'landing', text: 'hist.landing', data: { planet: here }, importance: 0.85 });
}

/** A pad's rocket look: 0 none, 1 standing, 2 standing and fuelled enough to leave this world. */
export function refreshPad(ctx: SimContext, objectId: string): void {
  const o = ctx.state.objects[objectId];
  const fn = o && ctx.content.fn(o.def, 'launchpad');
  if (!o || !fn || !o.inventoryId) return;
  const inv = ctx.state.inventories[o.inventoryId];
  let parts = 0, fuel = 0;
  for (const s of inv?.slots ?? []) {
    if (s?.item === 'rocket_part') parts += s.count;
    else if (s?.item === 'rocket_fuel') fuel += s.count;
  }
  const need = planetDef(ctx.content, locationOf(ctx.content, ctx.state.world))?.launchFuel ?? 0;
  o.state.rocket = parts < fn.parts ? 0 : fuel >= need ? 2 : 1;
}
