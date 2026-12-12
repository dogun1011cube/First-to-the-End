/**
 * A running world on the client: the authoritative single-player Simulation, the local player,
 * autosave (interval, page hide, quit) through the IndexedDB store, and a small UI event hub.
 * A session without a player is the title-screen "demo world" (camera tour, no saving).
 */
import { Simulation } from '../../sim/sim';
import type { ContentDB } from '../../sim/content/loader';
import type { PlayerState } from '../../sim/state';
import type { Command, CommandResult } from '../../sim/commands';
import type { SaveStore } from '../storage/saves';
import type { ClientSettings } from '../settings';

export type UiEvent =
  | { type: 'toast'; text: string; kind: 'info' | 'good' | 'warn' | 'bad' }
  | { type: 'saved'; ok: boolean; error?: string }
  | { type: 'open'; panel: string; objectId?: string; npcId?: string; marketId?: string }
  | { type: 'quit' }
  /** A rocket lifted off: the app swaps worlds (see App.travel). */
  | { type: 'travel'; to: string };

export class Session {
  readonly sim: Simulation;
  private listeners: Array<(e: UiEvent) => void> = [];
  private lastSave = performance.now();
  saving = false;
  /** Last measured simulation cost per frame (ms). */
  simMs = 0;
  /** Saves stay whole (every chunk rewritten, stale ones removed) until one succeeds: set after travelling to another world. */
  fullPending = false;

  constructor(sim: Simulation, readonly content: ContentDB, readonly playerId: string | null, readonly store: SaveStore | null, private readonly settings: ClientSettings) {
    this.sim = sim;
  }

  get player(): PlayerState | null {
    return this.playerId ? this.sim.state.players[this.playerId] ?? null : null;
  }

  get demo(): boolean {
    return this.playerId === null;
  }

  /** Played on a multiplayer server (see RemoteSession). */
  get remote(): boolean {
    return false;
  }

  /** The app is leaving this session (a remote one hangs up). */
  close(_hangUp = true): void {}

  on(fn: (e: UiEvent) => void): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((f) => f !== fn);
    };
  }

  emit(e: UiEvent): void {
    for (const f of this.listeners) f(e);
  }

  command(cmd: Command): CommandResult {
    if (!this.playerId) return { ok: false, error: 'no_player' };
    return this.sim.command(this.playerId, cmd);
  }

  update(realDt: number): void {
    const t0 = performance.now();
    this.sim.step(realDt);
    this.simMs = performance.now() - t0;
    const trip = this.sim.ctx.transient.travel;
    if (trip && !this.sim.paused) {
      this.sim.paused = true;
      this.emit({ type: 'travel', to: trip.to });
      return;
    }
    if (!this.demo && this.store && this.settings.autosaveMin > 0 && !this.saving && performance.now() - this.lastSave > this.settings.autosaveMin * 60000) {
      void this.save();
    }
  }

  async save(opts: { full?: boolean; quiet?: boolean } = {}): Promise<boolean> {
    if (this.demo || !this.store || this.saving) return false;
    this.saving = true;
    try {
      await this.store.save(this.sim.state, this.sim.world.tiles, { full: opts.full || this.fullPending });
      this.fullPending = false;
      this.lastSave = performance.now();
      if (!opts.quiet) this.emit({ type: 'saved', ok: true });
      return true;
    } catch (e) {
      this.emit({ type: 'saved', ok: false, error: (e as Error).message });
      return false;
    } finally {
      this.saving = false;
    }
  }
}
