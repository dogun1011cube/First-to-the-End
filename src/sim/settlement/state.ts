/**
 * Settlement state (persisted in `state.ext.settlement`, plain JSON): settlers and visiting
 * merchants, the houses players have built (keyed by bed object id), and the arrival/visit clocks.
 * Kept dependency-free so markets, interaction and the renderer can read it without import cycles.
 */
import { ext, type SimContext } from '../context';
import type { Appearance } from '../state';

export type NpcRole = 'settler' | 'merchant' | 'visitor' | 'villager';
export type NpcJob = 'idle' | 'farmer' | 'hauler' | 'builder' | 'guard';
export const JOBS: readonly NpcJob[] = ['idle', 'farmer', 'hauler', 'builder', 'guard'];
/** Kinds of work a settler can be given, each with a priority (1 = first, 3 = last, 0 = never). */
export type WorkType = 'farm' | 'haul' | 'build' | 'guard';
export const WORK_TYPES: readonly WorkType[] = ['farm', 'haul', 'build', 'guard'];
export const MAX_PRIORITY = 3;
const JOB_WORK: Record<NpcJob, WorkType | null> = { idle: null, farmer: 'farm', hauler: 'haul', builder: 'build', guard: 'guard' };
const WORK_JOB: Record<WorkType, NpcJob> = { farm: 'farmer', haul: 'hauler', build: 'builder', guard: 'guard' };
export type NeedId = 'hunger' | 'rest' | 'social';
export type SkillId = 'farming' | 'hauling' | 'building' | 'combat';

export interface Memory {
  /** Memory kind (i18n `thought.<id>`). */
  id: string;
  t: number;
  until: number;
  mood: number;
  /** Who or what it is about (player id, npc id, item id). */
  about?: string;
}

export interface NpcTask {
  kind: 'wander' | 'go_home' | 'sleep' | 'eat' | 'harvest' | 'pick' | 'deliver' | 'guard' | 'flee' | 'leave' | 'visit' | 'chat' | 'brawl' | 'party' | 'shelter' | 'fetch' | 'build' | 'repair';
  x: number;
  y: number;
  /** Object, drop, creature or npc id the task is about. */
  target?: string;
  since: number;
  /** Work done so far (seconds). */
  progress?: number;
  until?: number;
  /** What the task is for, where the target does not say: the tool use being fetched, the plan being built. */
  item?: string;
}

export interface NpcState {
  id: string;
  role: NpcRole;
  name: { ko: string; en: string };
  culture: string;
  appearance: Appearance & { hairStyle: number };
  traits: string[];
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  hp: number;
  maxHp: number;
  /** 0 = desperate, 100 = fully satisfied. */
  needs: Record<NeedId, number>;
  /** 0..100, recomputed every second from needs, home, traits and memories. */
  mood: number;
  memories: Memory[];
  /** Opinion of players and other settlers (-100..100). */
  opinion: Record<string, number>;
  job: NpcJob;
  /** Work priorities, when set by a player; absent = just the job (priority 1). */
  work?: Partial<Record<WorkType, number>>;
  skills: Record<SkillId, number>;
  /** Bed object id of the assigned house. */
  home?: string;
  inventoryId: string;
  task: NpcTask;
  arrivedAt: number;
  /** Sim time of birth (absent in older saves: derived from id and arrival, see body.ts). */
  born?: number;
  /** Whole years at the last birthday noticed. */
  years?: number;
  /** Time the mood fell below the leaving threshold (cleared when it recovers). */
  unhappySince?: number;
  leaving?: boolean;
  /** Merchants: their market, the spot they trade from and when they pack up. */
  marketId?: string;
  post?: { x: number; y: number };
  departAt?: number;
  /** A merchant's trade (a culture's merchant kind id); absent for merchants from before trades. */
  trade?: string;
  /** Villagers: the NPC village (structure id) they belong to. */
  village?: string;
  /** Last player talk per player id (time). */
  talkedAt: Record<string, number>;
  lastChat?: number;
  /** Last fist fight (they cool off for half a day). */
  lastBrawl?: number;
  /** Sick (fever) until this time; immune to catching it again until `immuneUntil`. */
  sickUntil?: number;
  /** A traveller's mind about staying (0..1, rolled on arrival; lower = keener). */
  stayRoll?: number;
  immuneUntil?: number;
  hurtAt?: number;
  stats: { harvested: number; hauled: number; kills: number; meals: number; festivals?: number; gifts?: number; built?: number; removed?: number; taught?: number; learned?: number };
  /** The personal goal being pursued (content/core/goals.json id), its counter at the start, and when it was taken up. */
  goal?: { id: string; base: number; since: number };
  /** Goals reached (latest last) and when the next may be taken up. */
  goalsDone?: string[];
  nextGoalAt?: number;
  /** Works 20 % faster until this time (a goal reward). */
  inspiredUntil?: number;
  /** Their partner (npc id), once two settlers have fallen for each other. */
  partner?: string;
  /** Born in the settlement: the two parents' ids (kept after they are gone). */
  parents?: string[];
  /** Still a child (no work, no fights); cleared when they come of age. */
  child?: boolean;
  /** When this couple last had a baby. */
  babyAt?: number;
}

export interface HouseState {
  /** Bed object id (one house per bed). */
  bed: string;
  ok: boolean;
  reason?: string;
  /** First tile that failed (missing wall, leak), for the UI. */
  at?: { x: number; y: number };
  area: number;
  comfort: number;
  /** The doors on the house's edge (its ways in and out). */
  doors?: string[];
  owner?: string;
  checkedAt: number;
}

export interface SettlementState {
  npcs: Record<string, NpcState>;
  houses: Record<string, HouseState>;
  /** Earliest time the next settler may arrive. */
  nextArrival: number;
  /** A settler is on the way (arrives at this time). */
  incoming?: number;
  /** Walking merchants: when the next is due, how many have come, and the trade of the last. */
  merchant: { nextVisit: number; visits: number; lastKind?: string };
  /** Settlers who have ever arrived (for names/statistics). */
  arrived: number;
  /** The storyteller (absent until the first settler arrives). */
  director?: DirectorState;
  /** When the village was last warned that its food is running out. */
  foodWarnAt?: number;
  /** Construction plans waiting for a builder (absent until the first is placed). */
  plans?: Record<string, PlanState>;
}

/** Which layer a plan builds in: a block, a back wall, or an object. */
export type PlanLayer = 'fg' | 'bg' | 'obj';

/**
 * Something a player wants built: the item that builds it, where (tile, or an object's origin as
 * `placementOrigin` gives it), for whom (the owner placed objects get) and why it waits, if it does.
 */
export interface PlanState {
  id: string;
  /** The item that builds it; for a removal plan, what comes down (object def, tile or wall id). */
  item: string;
  /** A removal (deconstruction) plan: builders take down what stands there and leave the drops. */
  remove?: boolean;
  layer: PlanLayer;
  x: number;
  y: number;
  owner: string;
  by: string;
  at: number;
  /** Why it cannot be built just now (`no_material`, `no_attachment`, `occupied`...); cleared when it can. */
  blocked?: string;
}

export type EventKind = 'raid' | 'visitor' | 'festival' | 'sickness';
export const EVENT_KINDS: readonly EventKind[] = ['raid', 'visitor', 'festival', 'sickness'];

export interface DirectorState {
  /** When the storyteller next looks for something to happen. */
  next: number;
  /** Last time each kind of event happened. */
  last: Partial<Record<EventKind, number>>;
  /** Chosen and waiting for its moment (raids come at dusk, festivals in the evening). */
  pending?: { kind: EventKind; at: number; warned?: boolean; side?: number };
  raid?: { ids: string[]; species: string; size: number; started: number; kills: number; side: number };
  festival?: { until: number; x: number; y: number; started: number; attended: Record<string, number> };
}

/** Where a settler's life is centred: their post (merchants, travellers), their bed, else where they stand. */
export function anchorOf(ctx: SimContext, n: NpcState): { x: number; y: number } {
  if (n.post) return n.post;
  const bed = n.home ? ctx.state.objects[n.home] : undefined;
  if (bed) return { x: bed.x + 1.5, y: bed.y + 1 };
  return { x: n.x, y: n.y };
}

export function settlement(ctx: SimContext): SettlementState {
  return ext(ctx, 'settlement', (): SettlementState => ({ npcs: {}, houses: {}, nextArrival: 0, merchant: { nextVisit: 0, visits: 0 }, arrived: 0 }));
}

/** Opinion at which a settler counts another as a friend, a rival, and itches for a fight. */
export const FRIEND_AT = 40;
export const RIVAL_AT = -30;
export const BRAWL_AT = -55;

export type Relation = 'friend' | 'rival' | 'neutral';

/** How `n` regards someone (a settler or a player id). */
export function relationOf(n: NpcState, otherId: string): Relation {
  const o = n.opinion[otherId] ?? 0;
  return o >= FRIEND_AT ? 'friend' : o <= RIVAL_AT ? 'rival' : 'neutral';
}

/** The NPC with this id, if any (without creating settlement state). */
export function npcById(ctx: SimContext, id: string): NpcState | undefined {
  const s = ctx.state.ext.settlement as SettlementState | undefined;
  return s?.npcs[id];
}

export function npcName(n: Pick<NpcState, 'name'>, lang: string): string {
  return lang === 'ko' ? n.name.ko : n.name.en;
}

/** The person whose body covers the point (x, y), if any (for clicks and interaction). */
export function npcAt(ctx: SimContext, x: number, y: number): NpcState | undefined {
  const s = ctx.state.ext.settlement as SettlementState | undefined;
  if (!s) return undefined;
  const W = ctx.world.width;
  let best: NpcState | undefined, bestD = Infinity;
  for (const n of Object.values(s.npcs)) {
    let dx = x - n.x;
    dx -= Math.round(dx / W) * W;
    if (Math.abs(dx) > 0.9 || y < n.y - 3 || y > n.y + 0.2) continue;
    if (Math.abs(dx) < bestD) { best = n; bestD = Math.abs(dx); }
  }
  return best;
}

/** A settler's priority for a kind of work (0 = never). Without explicit priorities, their job's work is 1. */
export function workPriority(n: NpcState, w: WorkType): number {
  if (n.child) return 0;
  if (n.work) return n.work[w] ?? 0;
  return JOB_WORK[n.job] === w ? 1 : 0;
}

/** The kinds of work a settler does, most urgent first (ties in WORK_TYPES order). */
export function workOrder(n: NpcState): WorkType[] {
  return WORK_TYPES.filter((w) => workPriority(n, w) > 0).sort((a, b) => workPriority(n, a) - workPriority(n, b) || WORK_TYPES.indexOf(a) - WORK_TYPES.indexOf(b));
}

/** The job a set of priorities amounts to (the first work, else idle): what the panel and the tool in hand show. */
export function jobOfWork(n: NpcState): NpcJob {
  const first = workOrder(n)[0];
  return first ? WORK_JOB[first] : 'idle';
}

export const does = (n: NpcState, w: WorkType): boolean => workPriority(n, w) > 0;
