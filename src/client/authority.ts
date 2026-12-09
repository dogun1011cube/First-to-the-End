/**
 * Authority abstraction: the client UI and renderer read a SimContext and send commands. In
 * single-player the LocalAuthority owns a full Simulation; in multiplayer the RemoteAuthority
 * (net/remote.ts) keeps a replica updated by the authoritative server.
 */
import type { SimContext } from '../sim/context';
import type { Command, CommandResult } from '../sim/commands';
import type { Notice } from '../sim/events';
import { Simulation, FRAME_DT } from '../sim/sim';
import type { PlayerState } from '../sim/state';

export interface Authority {
  readonly kind: 'local' | 'remote';
  readonly ctx: SimContext;
  readonly playerId: string;
  /** Advance by real seconds (local: simulate; remote: apply network updates, predict). */
  update(realDt: number): void;
  send(cmd: Command): CommandResult;
  takeNotices(): Notice[];
  /** Interpolation factor between the last two simulation steps (0..1). */
  alpha(): number;
  player(): PlayerState;
  dispose(): void;
  /** Scheduler timings for the diagnostics panel. */
  stats(): Array<{ id: string; avgMs: number; maxMs: number; runs: number; errors: number }>;
}

export class LocalAuthority implements Authority {
  readonly kind = 'local' as const;
  private acc = 0;
  constructor(readonly sim: Simulation, readonly playerId: string) {}
  get ctx(): SimContext {
    return this.sim.ctx;
  }
  update(realDt: number): void {
    const before = this.sim.state.meta.tick;
    this.sim.step(realDt);
    const steps = this.sim.state.meta.tick - before;
    this.acc = steps > 0 ? 0 : this.acc + realDt * this.sim.state.meta.settings.timeScale;
  }
  alpha(): number {
    return Math.min(1, this.acc / FRAME_DT);
  }
  send(cmd: Command): CommandResult {
    return this.sim.command(this.playerId, cmd);
  }
  takeNotices(): Notice[] {
    return this.sim.takeNotices(this.playerId);
  }
  player(): PlayerState {
    return this.sim.state.players[this.playerId]!;
  }
  dispose(): void {}
  stats() {
    return this.sim.scheduler.statsList();
  }
}
