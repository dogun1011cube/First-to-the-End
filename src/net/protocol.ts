/**
 * Multiplayer wire protocol (JSON text over WebSocket). The server runs the one authoritative
 * Simulation; clients send their intent as commands and draw what the server sends back.
 *
 * Client → server: `hello` once, then `cmd` (any processCommand command, numbered) and `input`
 * (the held keys and aim point, sent when they change).
 * Server → client: `welcome` (the whole state and the client's player id), then `frame`s: state
 * patches (see net/diff), tile changes and whole chunks around the player, the transient bits a
 * renderer needs (motion, mining, projectiles, visual effects, feedback events) and notices.
 */
import type { Op } from './diff';
import type { Notice } from '../sim/events';
import type { GameState } from '../sim/state';
import type { PlayerInput, Projectile } from '../sim/context';
import type { Command } from '../sim/commands';

export const PROTOCOL = 1;
export const DEFAULT_PORT = 8787;
/** Seconds between state frames (30 a second). */
export const FRAME_INTERVAL = 1 / 30;
/** Chunks streamed around each player (chunk radius across, down). */
export const VIEW_CHUNKS_X = 4;
export const VIEW_CHUNKS_Y = 3;
/** Whole chunks sent to one client per frame at most (the rest follow). */
export const CHUNKS_PER_FRAME = 6;

/** Simulation events a client turns into sound and particles (forwarded as they happen). */
export const FEEDBACK_EVENTS = [
  'block.placed', 'combat.hit', 'door.toggled', 'entity.died', 'item.crafted', 'item.picked', 'liquid.reacted', 'object.placed',
  'object.removed', 'plan.built', 'player.levelUp', 'player.respawned', 'structure.collapsed', 'tile.broken', 'tile.tilled',
  'tree.felled', 'wall.broken',
] as const;

export interface Hello {
  t: 'hello';
  protocol: number;
  name: string;
  /** Kept by the client: the same token gets the same character back. */
  token: string;
  background?: string;
  allocation?: Record<string, number>;
  appearance?: Record<string, unknown>;
  /** Mods the client has loaded (ids@versions): must match the server's world. */
  mods: string[];
}

export type ClientMsg =
  | Hello
  | { t: 'cmd'; seq: number; cmd: Command }
  | { t: 'input'; input: PlayerInput };

/** A player's motion as renderers need it. */
export type MotionWire = [vx: number, vy: number, grounded: 0 | 1, mode: string, swing: number, iframes: number, inLiquid: number, swingDir: number];
/** A player's mining progress. */
export type MiningWire = [x: number, y: number, layer: string, progress: number];

export interface Frame {
  t: 'frame';
  tick: number;
  ops: Op[];
  /** Changed cells per chunk ("cx,cy" → [index, fg, bg, liq, liqType, meta, ...]). */
  cells?: Record<string, number[]>;
  /** Whole chunks: [cx, cy, packed layers]. */
  chunks?: Array<[number, number, string]>;
  motion: Record<string, MotionWire>;
  mining: Record<string, MiningWire>;
  projectiles: Projectile[];
  fx?: Array<{ kind: string; x: number; y: number; a?: number; b?: string }>;
  events?: Array<[string, unknown]>;
  notices?: Notice[];
}

export type ServerMsg =
  | { t: 'welcome'; protocol: number; playerId: string; state: GameState; serverName: string }
  /** reason: protocol, mods (detail: the server's mods), token, already_here, full, new_character, or an error code. */
  | { t: 'refused'; reason: string; detail?: string }
  | Frame
  | { t: 'result'; seq: number; ok: boolean; error?: string; data?: unknown }
  /** The world was swapped (a rocket flew everyone away): start over from this state. */
  | { t: 'rewelcome'; playerId: string; state: GameState };

export function modsKey(state: GameState): string[] {
  return state.meta.mods.map((m) => `${m.id}@${m.version}`);
}
