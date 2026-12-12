/**
 * A multiplayer client's copy of the server's world. It is a real Simulation (so the renderer, the
 * panels and every read-only helper work unchanged) that never ticks: the state only changes when
 * a frame from the server is applied. Its event bus is replaced by a fresh one, so feedback events
 * replayed from the server reach the client's listeners (sound, particles) and never the copy's own
 * systems.
 *
 * Players are drawn a little ahead along their velocity between frames (frames come 30 times a
 * second, the screen draws 60), and put back to the server's position before each patch so the
 * copy never drifts from the server.
 */
import { Simulation } from '../sim/sim';
import { EventBus } from '../core/events';
import type { GameEvents, Notice } from '../sim/events';
import type { ContentDB } from '../sim/content/loader';
import type { GameState } from '../sim/state';
import type { MotionState } from '../sim/context';
import { apply } from './diff';
import { FRAME_INTERVAL, type Frame } from './protocol';

const FX_CAP = 400;
const NOTICE_CAP = 200;

export class Mirror {
  readonly sim: Simulation;
  /** Server positions of the players at the last frame. */
  private serverPos = new Map<string, { x: number; y: number }>();
  private sinceFrame = 0;
  /** Frames applied (diagnostics). */
  frames = 0;

  constructor(state: GameState, content: ContentDB) {
    this.sim = new Simulation(state, content, { authority: false });
    this.sim.paused = true;
    const ctx = this.sim.ctx;
    ctx.events = new EventBus<GameEvents>(() => ({ tick: ctx.state.meta.tick, time: ctx.state.meta.time }), { historySize: 200 });
    this.record();
  }

  get state(): GameState {
    return this.sim.state;
  }

  /** Apply one frame from the server. */
  applyFrame(f: Frame): void {
    const sim = this.sim, ctx = sim.ctx, state = sim.state, world = sim.world;
    this.restore();
    // Objects whose footprint can change leave the tile index before the patch and rejoin after.
    const moved = new Set<string>();
    for (const op of f.ops) {
      const p = op[1];
      if (p[0] === 'objects' && p.length >= 2 && (p.length === 2 || p[2] === 'x' || p[2] === 'y' || p[2] === 'def')) moved.add(String(p[1]));
    }
    const reindex = (add: boolean) => {
      for (const id of moved) {
        const o = state.objects[id];
        const def = o && ctx.content.maps.objects.get(o.def);
        if (o && def) {
          if (add) world.indexObject(o, def);
          else world.unindexObject(o, def);
        }
      }
    };
    reindex(false);
    if (f.ops.length) apply(state as unknown as Record<string, unknown>, f.ops);
    if (world.objects !== state.objects) world.attach(state.objects);
    else reindex(true);

    const tiles = world.tiles;
    for (const [cx, cy, packed] of f.chunks ?? []) tiles.putChunk(cx, cy, packed);
    for (const [key, cells] of Object.entries(f.cells ?? {})) {
      const [cx, cy] = key.split(',').map(Number) as [number, number];
      tiles.putCells(cx, cy, cells);
    }

    const t = ctx.transient;
    for (const id of Object.keys(t.motion)) if (!f.motion[id]) delete t.motion[id];
    for (const [id, w] of Object.entries(f.motion)) {
      const m = t.motion[id] ?? (t.motion[id] = blankMotion(state, id));
      m.vx = w[0];
      m.vy = w[1];
      m.grounded = w[2] === 1;
      m.mode = w[3] as MotionState['mode'];
      m.swing = w[4];
      m.iframes = w[5];
      m.inLiquid = w[6];
      m.swingDir = w[7];
    }
    t.mining = {};
    for (const [id, w] of Object.entries(f.mining)) t.mining[id] = { x: w[0], y: w[1], layer: w[2] as 'fg' | 'bg' | 'obj', progress: w[3], time: 1 };
    t.projectiles = f.projectiles;
    if (f.fx?.length) {
      t.fx.push(...f.fx);
      if (t.fx.length > FX_CAP) t.fx.splice(0, t.fx.length - FX_CAP);
    }
    if (f.notices?.length) this.pushNotices(f.notices);
    this.record();
    this.frames++;
    // Feedback last: listeners see the world as the frame left it.
    for (const [type, payload] of f.events ?? []) ctx.events.emit(type as keyof GameEvents, payload as never);
  }

  pushNotices(list: Notice[]): void {
    const t = this.sim.ctx.transient;
    t.notices.push(...list);
    if (t.notices.length > NOTICE_CAP) t.notices.splice(0, t.notices.length - NOTICE_CAP);
  }

  /** Move players ahead along their velocity for the time since the last frame (drawing only). */
  smooth(dt: number): void {
    this.sinceFrame += dt;
    const lead = Math.min(this.sinceFrame, FRAME_INTERVAL * 1.5);
    const players = this.sim.state.players, motion = this.sim.ctx.transient.motion, world = this.sim.world;
    for (const [id, pos] of this.serverPos) {
      const p = players[id], m = motion[id];
      if (!p || !m) continue;
      p.location.x = world.wrap(pos.x + m.vx * lead);
    }
  }

  private record(): void {
    this.serverPos.clear();
    for (const p of Object.values(this.sim.state.players)) this.serverPos.set(p.id, { x: p.location.x, y: p.location.y });
    this.sinceFrame = 0;
  }

  private restore(): void {
    const players = this.sim.state.players;
    for (const [id, pos] of this.serverPos) {
      const p = players[id];
      if (p) {
        p.location.x = pos.x;
        p.location.y = pos.y;
      }
    }
  }
}

function blankMotion(state: GameState, id: string): MotionState {
  const p = state.players[id];
  const x = p?.location.x ?? 0, y = p?.location.y ?? 0;
  return {
    vx: 0, vy: 0, grounded: true, mode: 'idle', px: x, py: y, fallStart: y, jumpHeld: false, jumpCut: false, inLiquid: 0, headInLiquid: false,
    useCd: 0, swing: 0, swingDir: 1, iframes: 0, knockX: 0,
  };
}
