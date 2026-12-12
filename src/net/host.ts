/**
 * The multiplayer host: one authoritative Simulation and the players connected to it. It does not
 * know about sockets: a connection is anything with `send(text)`, so the same host runs behind the
 * WebSocket server (scripts/server.ts) and in tests with plain in-memory connections.
 *
 * Every FRAME_INTERVAL the host sends each client a frame: the changes to the JSON state since the
 * last frame (one diff shared by everyone), changed tiles in the chunks that client has, whole
 * chunks newly in view around its player, and the transient things renderers need. A newcomer gets
 * the whole state first (`welcome`).
 */
import { Simulation } from '../sim/sim';
import type { ContentDB } from '../sim/content/loader';
import type { GameState, PlayerState } from '../sim/state';
import type { SavedChunks } from '../sim/world/chunks';
import { CHUNK_AREA, CHUNK_ROWS, CHUNK_SHIFT } from '../sim/world/constants';
import { emptyInput, notify, type PlayerInput } from '../sim/context';
import type { Notice } from '../sim/events';
import { departTo } from '../sim/world/travel';
import { copy, diff, apply, type Op } from './diff';
import {
  CHUNKS_PER_FRAME, FEEDBACK_EVENTS, FRAME_INTERVAL, PROTOCOL, VIEW_CHUNKS_X, VIEW_CHUNKS_Y, modsKey,
  type ClientMsg, type Frame, type Hello, type MiningWire, type MotionWire, type ServerMsg,
} from './protocol';

export interface Connection {
  send(text: string): void;
  close?(): void;
}

interface Client {
  id: number;
  conn: Connection;
  playerId: string | null;
  /** Chunks this client holds ("cx,cy"). */
  chunks: Set<number>;
  /** State changes made while someone else joined, sent ahead of the next frame's. */
  pending: Op[];
}

/** Last sent copy of a chunk's layers, to find changed cells. */
interface ChunkCopy {
  rev: number;
  fg: Uint16Array;
  bg: Uint16Array;
  liq: Uint8Array;
  liqType: Uint8Array;
  meta: Uint8Array;
}

export interface HostOptions {
  name?: string;
  /** Most players at once. */
  maxPlayers?: number;
  log?: (line: string) => void;
}

const FEEDBACK = new Set<string>(FEEDBACK_EVENTS);

export class GameHost {
  sim: Simulation;
  private clients = new Map<number, Client>();
  private nextClient = 1;
  /** What every client has been told the state is (after the last frame). */
  private shadow: GameState;
  private copies = new Map<number, ChunkCopy>();
  private frameAcc = 0;
  private events: Array<[string, unknown]> = [];
  private unsubEvents: () => void = () => {};
  readonly name: string;
  readonly maxPlayers: number;
  private readonly log: (line: string) => void;
  /** Frames sent (diagnostics). */
  frames = 0;
  lastFrameBytes = 0;

  constructor(state: GameState, readonly content: ContentDB, chunks?: SavedChunks, opts: HostOptions = {}) {
    this.name = opts.name ?? state.meta.name;
    this.maxPlayers = opts.maxPlayers ?? 8;
    this.log = opts.log ?? (() => {});
    // Nobody is here until they connect.
    for (const p of Object.values(state.players)) p.online = false;
    this.sim = new Simulation(state, content, { chunks });
    this.shadow = copy(state, true);
    this.hook();
  }

  get state(): GameState {
    return this.sim.state;
  }

  private hook(): void {
    this.unsubEvents();
    this.events = [];
    this.unsubEvents = this.sim.ctx.events.onAny((ev) => {
      if (FEEDBACK.has(ev.type)) this.events.push([ev.type, ev.payload]);
    }, 'net.feedback');
  }

  // ───────────── connections ─────────────

  connect(conn: Connection): number {
    const id = this.nextClient++;
    this.clients.set(id, { id, conn, playerId: null, chunks: new Set(), pending: [] });
    return id;
  }

  disconnect(clientId: number): void {
    const c = this.clients.get(clientId);
    if (!c) return;
    this.clients.delete(clientId);
    const p = c.playerId ? this.state.players[c.playerId] : undefined;
    if (p && ![...this.clients.values()].some((o) => o.playerId === p.id)) {
      p.online = false;
      this.sim.ctx.transient.inputs[p.id] = emptyInput();
      delete this.sim.ctx.transient.mining[p.id];
      notify(this.sim.ctx, undefined, 'msg.playerLeft', { name: p.identity.name }, 'info');
      this.log(`${p.identity.name} left`);
    }
  }

  receive(clientId: number, text: string): void {
    const c = this.clients.get(clientId);
    if (!c) return;
    let msg: ClientMsg;
    try {
      msg = JSON.parse(text) as ClientMsg;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'hello') this.hello(c, msg);
    else if (!c.playerId) return;
    else if (msg.t === 'cmd' && msg.cmd && typeof msg.cmd === 'object') {
      const r = this.sim.command(c.playerId, msg.cmd);
      if (typeof msg.seq === 'number') this.send(c, { t: 'result', seq: msg.seq, ok: r.ok, ...(r.error ? { error: r.error } : {}), ...(r.data !== undefined ? { data: r.data } : {}) });
    } else if (msg.t === 'input' && msg.input && typeof msg.input === 'object') {
      const i = msg.input as Partial<PlayerInput>;
      this.sim.command(c.playerId, {
        type: 'input', left: !!i.left, right: !!i.right, up: !!i.up, down: !!i.down, jump: !!i.jump, run: !!i.run, use: !!i.use,
        aimX: Number(i.aimX) || 0, aimY: Number(i.aimY) || 0,
      });
    }
  }

  private hello(c: Client, m: Hello): void {
    if (c.playerId) return;
    if (m.protocol !== PROTOCOL) return this.refuse(c, 'protocol');
    const mods = modsKey(this.state);
    if (!Array.isArray(m.mods) || mods.join('|') !== [...m.mods].join('|')) return this.refuse(c, 'mods', mods.join(', '));
    const token = typeof m.token === 'string' ? m.token.slice(0, 64) : '';
    if (!token) return this.refuse(c, 'token');
    let p: PlayerState | undefined = Object.values(this.state.players).find((q) => q.identity.accountId === token);
    if (p && [...this.clients.values()].some((o) => o.playerId === p!.id)) return this.refuse(c, 'already_here');
    const online = Object.values(this.state.players).filter((q) => q.online !== false).length;
    if (online >= this.maxPlayers) return this.refuse(c, 'full');
    if (!p) {
      // A token the world does not know needs a character made first.
      if (!String(m.name ?? '').trim()) return this.refuse(c, 'new_character');
      try {
        p = this.sim.addPlayer({
          name: String(m.name ?? '').slice(0, 24), accountId: token,
          background: typeof m.background === 'string' ? m.background : undefined,
          allocation: m.allocation as PlayerState['attributes']['base'] | undefined,
          appearance: m.appearance as Partial<PlayerState['identity']['appearance']> | undefined,
        });
      } catch (e) {
        return this.refuse(c, (e as Error).message || 'invalid');
      }
      this.log(`${p.identity.name} joined (new)`);
    } else this.log(`${p.identity.name} joined`);
    p.online = true;
    c.playerId = p.id;
    notify(this.sim.ctx, undefined, 'msg.playerJoined', { name: p.identity.name }, 'good');
    // Bring the shadow up to date first so the welcome and the next frame agree; players already
    // here get those changes with their next frame (the newcomer has them in the welcome).
    const ops = this.syncShadow();
    if (ops.length) for (const o of this.clients.values()) if (o !== c && o.playerId) o.pending.push(...ops);
    this.send(c, { t: 'welcome', protocol: PROTOCOL, playerId: p.id, state: this.shadow, serverName: this.name });
  }

  private refuse(c: Client, reason: string, detail?: string): void {
    this.send(c, { t: 'refused', reason, ...(detail ? { detail } : {}) });
    this.log(`refused a client: ${reason}`);
  }

  private send(c: Client, msg: ServerMsg): void {
    const text = JSON.stringify(msg);
    try {
      c.conn.send(text);
    } catch {
      // A broken connection is dropped on its close event.
    }
  }

  // ───────────── running ─────────────

  /** Advance the world by real seconds and send frames when due. */
  update(realDt: number): void {
    this.sim.step(realDt);
    if (this.sim.ctx.transient.travel) this.travel();
    this.frameAcc += realDt;
    if (this.frameAcc >= FRAME_INTERVAL) {
      this.frameAcc = Math.min(this.frameAcc - FRAME_INTERVAL, FRAME_INTERVAL);
      this.broadcast();
    }
  }

  /** Ops that bring the shadow to the live state, applied to the shadow. */
  private syncShadow(): Op[] {
    const ops = diff(this.shadow, this.state, [], [], true);
    if (ops.length) apply(this.shadow as unknown as Record<string, unknown>, ops);
    return ops;
  }

  /** Build and send one frame to every joined client. */
  broadcast(): void {
    const ops = this.syncShadow();
    const t = this.sim.ctx.transient;
    const motion: Record<string, MotionWire> = {};
    for (const [id, m] of Object.entries(t.motion)) {
      motion[id] = [round(m.vx), round(m.vy), m.grounded ? 1 : 0, m.mode, round(m.swing), round(m.iframes), m.inLiquid, m.swingDir];
    }
    const mining: Record<string, MiningWire> = {};
    for (const [id, m] of Object.entries(t.mining)) mining[id] = [m.x, m.y, m.layer, round(m.progress)];
    const fx = t.fx;
    t.fx = [];
    const notices = t.notices;
    t.notices = [];
    const events = this.events;
    this.events = [];
    const cells = this.changedCells();
    const tick = this.state.meta.tick;
    let bytes = 0;
    for (const c of this.clients.values()) {
      if (!c.playerId) continue;
      const mine: Notice[] = notices.filter((n) => !n.playerId || n.playerId === c.playerId);
      const frame: Frame = { t: 'frame', tick, ops: c.pending.length ? [...c.pending, ...ops] : ops, motion, mining, projectiles: t.projectiles };
      c.pending = [];
      const myCells: Record<string, number[]> = {};
      let any = false;
      for (const [k, list] of cells) {
        if (c.chunks.has(k)) { myCells[keyText(k, this.sim.world.tiles.chunksX)] = list; any = true; }
      }
      if (any) frame.cells = myCells;
      const fresh = this.freshChunks(c);
      if (fresh.length) frame.chunks = fresh;
      if (fx.length) frame.fx = fx;
      if (events.length) frame.events = events;
      if (mine.length) frame.notices = mine;
      const text = JSON.stringify(frame);
      bytes += text.length;
      try { c.conn.send(text); } catch { /* dropped on close */ }
    }
    this.frames++;
    this.lastFrameBytes = bytes;
  }

  /** Cells changed since the last frame in chunks some client holds, keyed by chunk. */
  private changedCells(): Map<number, number[]> {
    const out = new Map<number, number[]>();
    const tiles = this.sim.world.tiles;
    const held = new Set<number>();
    for (const c of this.clients.values()) for (const k of c.chunks) held.add(k);
    for (const k of held) {
      const cp = this.copies.get(k);
      const cx = k % tiles.chunksX, cy = Math.floor(k / tiles.chunksX);
      const ch = tiles.peekChunk(cx, cy);
      if (!cp || !ch || ch.rev === cp.rev) continue;
      const list: number[] = [];
      for (let i = 0; i < CHUNK_AREA; i++) {
        if (ch.fg[i] !== cp.fg[i] || ch.bg[i] !== cp.bg[i] || ch.liq[i] !== cp.liq[i] || ch.liqType[i] !== cp.liqType[i] || ch.meta[i] !== cp.meta[i]) {
          list.push(i, ch.fg[i]!, ch.bg[i]!, ch.liq[i]!, ch.liqType[i]!, ch.meta[i]!);
        }
      }
      cp.rev = ch.rev;
      cp.fg.set(ch.fg); cp.bg.set(ch.bg); cp.liq.set(ch.liq); cp.liqType.set(ch.liqType); cp.meta.set(ch.meta);
      if (list.length) out.set(k, list);
    }
    return out;
  }

  /** Whole chunks around the client's player it does not hold yet (a few per frame). */
  private freshChunks(c: Client): Array<[number, number, string]> {
    const p = c.playerId ? this.state.players[c.playerId] : undefined;
    if (!p) return [];
    const tiles = this.sim.world.tiles;
    const pcx = Math.floor(p.location.x) >> CHUNK_SHIFT, pcy = Math.floor(p.location.y) >> CHUNK_SHIFT;
    const want: Array<[number, number, number]> = [];
    for (let dy = -VIEW_CHUNKS_Y; dy <= VIEW_CHUNKS_Y; dy++) {
      const cy = pcy + dy;
      if (cy < 0 || cy >= CHUNK_ROWS) continue;
      for (let dx = -VIEW_CHUNKS_X; dx <= VIEW_CHUNKS_X; dx++) {
        const cx = (((pcx + dx) % tiles.chunksX) + tiles.chunksX) % tiles.chunksX;
        const k = cy * tiles.chunksX + cx;
        if (!c.chunks.has(k)) want.push([cx, cy, dx * dx + dy * dy]);
      }
    }
    want.sort((a, b) => a[2] - b[2]);
    const out: Array<[number, number, string]> = [];
    for (const [cx, cy] of want.slice(0, CHUNKS_PER_FRAME)) {
      const ch = tiles.chunk(cx, cy);
      const k = cy * tiles.chunksX + cx;
      // Everyone's copy of this chunk is diffed from here on.
      let cp = this.copies.get(k);
      if (!cp) {
        cp = { rev: ch.rev, fg: ch.fg.slice(), bg: ch.bg.slice(), liq: ch.liq.slice(), liqType: ch.liqType.slice(), meta: ch.meta.slice() };
        this.copies.set(k, cp);
      } else if (cp.rev !== ch.rev) {
        // Other clients get the cells on the next frame; this one gets the chunk as it is now.
      }
      c.chunks.add(k);
      out.push([cx, cy, tiles.packChunk(ch)]);
    }
    return out;
  }

  // ───────────── travel ─────────────

  /** A rocket lifted off: the whole server moves to the other world (one world runs at a time). */
  private travel(): void {
    const trip = this.sim.ctx.transient.travel!;
    try {
      const exp = this.sim.world.tiles.exportChunks(false);
      const { state, chunks } = departTo(this.sim.state, this.content, { palette: exp.palette, chunks: exp.chunks }, trip.to, { rocket: trip.rocket });
      const online = new Set(Object.values(this.sim.state.players).filter((p) => p.online !== false).map((p) => p.id));
      this.sim = new Simulation(state, this.content, { chunks });
      for (const p of Object.values(state.players)) p.online = online.has(p.id);
      this.shadow = copy(state, true);
      this.copies.clear();
      this.hook();
      for (const c of this.clients.values()) {
        c.chunks.clear();
        if (c.playerId) this.send(c, { t: 'rewelcome', playerId: c.playerId, state: this.shadow });
      }
      this.log(`the world moved to ${trip.to}`);
    } catch (e) {
      this.log(`travel failed: ${(e as Error).message}`);
      this.sim.ctx.transient.travel = undefined;
    }
  }

  /** The world as a save stores it (state and modified chunks). */
  exportSave(): { state: GameState; chunks: SavedChunks } {
    const exp = this.sim.world.tiles.exportChunks(false);
    return { state: this.sim.state, chunks: { palette: exp.palette, chunks: exp.chunks } };
  }

  get playersOnline(): number {
    return Object.values(this.state.players).filter((p) => p.online !== false).length;
  }
}

const round = (v: number): number => Math.round(v * 1000) / 1000;
const keyText = (k: number, chunksX: number): string => `${k % chunksX},${Math.floor(k / chunksX)}`;
