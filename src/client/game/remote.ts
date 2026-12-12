/**
 * A world played on a multiplayer server. It looks like any Session to the scene and the panels,
 * but its Simulation is a Mirror of the server's world: nothing here ticks. Commands go to the
 * server (the scene's per-frame input only when it changes) and the world changes when frames
 * come back. Results come later: a command is answered `ok` at once and the server's notices tell
 * the player about failures, as they do alone; an interaction that opens a panel opens it when its
 * result arrives.
 *
 * The connection is anything WebSocket-shaped, so the join flow can be driven from tests.
 */
import { Session } from './session';
import type { ContentDB } from '../../sim/content/loader';
import type { Command, CommandResult } from '../../sim/commands';
import type { ClientSettings } from '../settings';
import { Mirror } from '../../net/mirror';
import type { Frame, ServerMsg } from '../../net/protocol';

/** The part of a browser WebSocket this uses. */
export interface Socket {
  readonly readyState: number;
  send(text: string): void;
  close(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null;
}

const OPEN = 1;
/** Least time between two inputs that differ only in where the cursor aims (ms). */
const AIM_GAP = 50;

export class RemoteSession extends Session {
  private seq = 1;
  private lastKeys = '';
  private lastSig = '';
  private lastSentAt = 0;
  private queued: Command | null = null;
  private closed = false;
  /** The server swapped worlds (a rocket flew): the app builds a new session on the same socket. */
  onRewelcome: (msg: Extract<ServerMsg, { t: 'rewelcome' }>) => void = () => {};

  constructor(readonly mirror: Mirror, content: ContentDB, playerId: string, settings: ClientSettings, readonly socket: Socket, readonly serverName: string) {
    super(mirror.sim, content, playerId, null, settings);
    socket.onmessage = (e) => this.receive(String(e.data));
    socket.onclose = () => {
      if (this.closed) return;
      this.closed = true;
      this.emit({ type: 'quit' });
    };
  }

  override get remote(): boolean {
    return true;
  }

  /** Stop listening (the app is leaving this session); `hangUp` also closes the connection. */
  override close(hangUp = true): void {
    if (this.closed) return;
    this.closed = true;
    this.socket.onmessage = null;
    this.socket.onclose = null;
    if (hangUp) this.socket.close();
  }

  private receive(text: string): void {
    let m: ServerMsg;
    try {
      m = JSON.parse(text) as ServerMsg;
    } catch {
      return;
    }
    if (m.t === 'frame') this.mirror.applyFrame(m as Frame);
    else if (m.t === 'result') {
      const d = m.data as { open?: string; objectId?: string; npcId?: string; marketId?: string } | undefined;
      if (m.ok && d?.open) this.emit({ type: 'open', panel: d.open, objectId: d.objectId, npcId: d.npcId, marketId: d.marketId });
    } else if (m.t === 'rewelcome') {
      this.close(false);
      this.onRewelcome(m);
    }
  }

  private send(msg: unknown): void {
    if (this.closed || this.socket.readyState !== OPEN) return;
    try {
      this.socket.send(JSON.stringify(msg));
    } catch {
      // The close event follows.
    }
  }

  override command(cmd: Command): CommandResult {
    if (cmd.type === 'input') {
      this.input(cmd);
      return { ok: true };
    }
    this.send({ t: 'cmd', seq: this.seq++, cmd });
    return { ok: true };
  }

  /** Send held keys at once when they change; aim-only changes at most every AIM_GAP ms. */
  private input(c: Command): void {
    const keys = ['left', 'right', 'up', 'down', 'jump', 'run', 'use'].map((k) => (c[k] ? 1 : 0)).join('');
    const ax = Math.round(Number(c.aimX) * 4) / 4, ay = Math.round(Number(c.aimY) * 4) / 4;
    const sig = `${keys}|${ax}|${ay}`;
    if (sig === this.lastSig) {
      this.queued = null;
      return;
    }
    const now = performance.now();
    if (keys === this.lastKeys && now - this.lastSentAt < AIM_GAP) {
      this.queued = { ...c, aimX: ax, aimY: ay };
      return;
    }
    this.flushInput({ ...c, aimX: ax, aimY: ay }, keys, sig, now);
  }

  private flushInput(c: Command, keys: string, sig: string, now: number): void {
    const { type: _type, ...input } = c;
    this.send({ t: 'input', input });
    this.lastKeys = keys;
    this.lastSig = sig;
    this.lastSentAt = now;
    this.queued = null;
  }

  override update(realDt: number): void {
    const t0 = performance.now();
    if (this.queued && t0 - this.lastSentAt >= AIM_GAP) {
      const c = this.queued;
      const keys = ['left', 'right', 'up', 'down', 'jump', 'run', 'use'].map((k) => (c[k] ? 1 : 0)).join('');
      this.flushInput(c, keys, `${keys}|${c.aimX}|${c.aimY}`, t0);
    }
    this.mirror.smooth(realDt);
    this.simMs = performance.now() - t0;
  }

  /** The server keeps the world; there is nothing to save here. */
  override async save(): Promise<boolean> {
    return false;
  }
}
