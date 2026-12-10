/**
 * Settlement state (persisted in `state.ext.settlement`, plain JSON): settlers and visiting
 * merchants, the houses players have built (keyed by bed object id), and the arrival/visit clocks.
 * Kept dependency-free so markets, interaction and the renderer can read it without import cycles.
 */
import { ext, type SimContext } from '../context';

export type NpcRole = 'settler' | 'merchant';
export type NpcJob = 'idle' | 'farmer' | 'hauler' | 'guard';
export const JOBS: readonly NpcJob[] = ['idle', 'farmer', 'hauler', 'guard'];
export type NeedId = 'hunger' | 'rest' | 'social';
export type SkillId = 'farming' | 'hauling' | 'combat';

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
  kind: 'wander' | 'go_home' | 'sleep' | 'eat' | 'harvest' | 'pick' | 'deliver' | 'guard' | 'flee' | 'leave' | 'visit' | 'chat';
  x: number;
  y: number;
  /** Object, drop, creature or npc id the task is about. */
  target?: string;
  since: number;
  /** Work done so far (seconds). */
  progress?: number;
  until?: number;
}

export interface NpcState {
  id: string;
  role: NpcRole;
  name: { ko: string; en: string };
  culture: string;
  appearance: { body: number; skin: string; hair: string; outfit: string; hairStyle: number };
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
  skills: Record<SkillId, number>;
  /** Bed object id of the assigned house. */
  home?: string;
  inventoryId: string;
  task: NpcTask;
  arrivedAt: number;
  /** Time the mood fell below the leaving threshold (cleared when it recovers). */
  unhappySince?: number;
  leaving?: boolean;
  /** Merchants: their market, the spot they trade from and when they pack up. */
  marketId?: string;
  post?: { x: number; y: number };
  departAt?: number;
  /** Last player talk per player id (time). */
  talkedAt: Record<string, number>;
  lastChat?: number;
  hurtAt?: number;
  stats: { harvested: number; hauled: number; kills: number; meals: number };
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
  merchant: { nextVisit: number; visits: number };
  /** Settlers who have ever arrived (for names/statistics). */
  arrived: number;
}

export function settlement(ctx: SimContext): SettlementState {
  return ext(ctx, 'settlement', (): SettlementState => ({ npcs: {}, houses: {}, nextArrival: 0, merchant: { nextVisit: 0, visits: 0 }, arrived: 0 }));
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
