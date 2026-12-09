/**
 * Simulation orchestrator: owns the context, registers every system with the tiered scheduler,
 * advances game time with a fixed step, and exposes the command entry point.
 * Identical code runs in the browser (single-player authority) and on the Node server.
 */
import { Scheduler, type SimSystem } from '../core/scheduler';
import { createContext, ext, type SimContext } from './context';
import type { ContentDB } from './content/loader';
import type { GameState, PlayerState } from './state';
import { DAY, SEASON_DAYS } from './state';
import { processCommand, type Command, type CommandResult } from './commands';
import { movementSystemUpdate } from './actor/movement';
import { updateActions } from './actor/actions';
import { survivalUpdate } from './actor/survival';
import { updateSpoilage } from './actor/consume';
import { registerProgressionListeners } from './actor/progression';
import { damagePlayer } from './combat/damage';
import { updateBuildings, updateFuel } from './build/buildings';
import { updateWeather, resetDailyWeather, seasonOf } from './world/weather';
import { updatePassiveResearch, updateDiscoveries, registerResearchListeners } from './research/research';
import { settlementDay } from './society/settlement';
import { createPlayer, registerPlayerListeners, type CreatePlayerInput } from './actor/player';
import { installPacks } from './packs';

export const FRAME_DT = 0.05;
const MAX_STEPS_PER_CALL = 40;

export type SystemModule = (sim: Simulation) => void;

/** Additional system packs (combat, industry, ecology, space...) register through this list. */
const MODULES: SystemModule[] = [];

export function registerSystemModule(m: SystemModule): void {
  if (!MODULES.includes(m)) MODULES.push(m);
}

export class Simulation {
  readonly ctx: SimContext;
  readonly scheduler = new Scheduler<SimContext>();
  private acc = 0;
  paused = false;

  constructor(state: GameState, content: ContentDB, opts: { authority?: boolean } = {}) {
    this.ctx = createContext(state, content, { authority: opts.authority ?? true });
    registerProgressionListeners(this.ctx);
    registerResearchListeners(this.ctx);
    registerPlayerListeners(this.ctx);
    this.registerCore();
    installPacks(this);
    for (const m of MODULES) m(this);
    this.scheduler.build();
  }

  get state(): GameState {
    return this.ctx.state;
  }

  system(sys: SimSystem<SimContext>): this {
    this.scheduler.register(sys);
    return this;
  }

  private registerCore(): void {
    const ctx = this.ctx;
    this.system({ id: 'movement', tier: 'frame', update: (c, dt) => movementSystemUpdate(c, dt, (p, amount, type, source) => damagePlayer(c, p, amount, type, source)) });
    this.system({ id: 'actions', tier: 'frame', dependsOn: ['movement'], update: (c, dt) => updateActions(c, dt) });
    this.system({ id: 'survival', tier: 'fast', update: (c, dt) => survivalUpdate(c, dt) });
    this.system({ id: 'fuel', tier: 'fast', update: (c, dt) => updateFuel(c, dt) });
    this.system({ id: 'calendar', tier: 'medium', update: (c) => this.calendar(c) });
    this.system({ id: 'weather', tier: 'medium', dependsOn: ['calendar'], update: (c) => updateWeather(c) });
    this.system({ id: 'buildings', tier: 'medium', update: (c, dt) => updateBuildings(c, dt) });
    this.system({ id: 'research.passive', tier: 'medium', update: (c, dt) => updatePassiveResearch(c, dt) });
    this.system({ id: 'discovery', tier: 'medium', update: (c) => updateDiscoveries(c) });
    this.system({ id: 'spoilage', tier: 'slow', update: (c, dt) => updateSpoilage(c, dt) });
    ctx.events.on('day.started', () => {
      resetDailyWeather(ctx);
      for (const st of Object.values(ctx.state.settlements)) settlementDay(ctx, st);
    }, { name: 'settlements.daily' });
    ctx.events.on('history.recorded', (h) => {
      ctx.state.history.push({ t: ctx.now, day: Math.floor(ctx.now / DAY), kind: h.kind, text: h.text, importance: h.importance, ...(h.data ? { data: h.data } : {}) });
      if (ctx.state.history.length > 500) {
        // Keep important history forever; trim trivia.
        ctx.state.history = ctx.state.history.filter((e, i, a) => e.importance >= 0.5 || i >= a.length - 400);
      }
    }, { name: 'history.store' });
  }

  private calendar(c: SimContext): void {
    const cal = ext(c, 'calendar', () => ({ day: 0, season: 0, year: 0 }));
    const day = Math.floor(c.now / DAY);
    if (day !== cal.day) {
      cal.day = day;
      c.events.emit('day.started', { day });
      const s = seasonOf(c.now);
      if (s.season !== cal.season || s.year !== cal.year) {
        cal.season = s.season;
        cal.year = s.year;
        c.events.emit('season.changed', { season: s.season, year: s.year });
      }
    }
    void SEASON_DAYS;
  }

  /** Advance one fixed step. */
  tick(dt = FRAME_DT): void {
    this.ctx.state.meta.time += dt;
    this.ctx.state.meta.tick++;
    this.scheduler.step(this.ctx, dt);
  }

  /** Advance by real elapsed seconds (scaled by world time scale), in fixed steps. */
  step(realDt: number): number {
    if (this.paused) return 0;
    this.acc += Math.min(realDt, 0.5) * this.ctx.state.meta.settings.timeScale;
    let n = 0;
    while (this.acc >= FRAME_DT && n < MAX_STEPS_PER_CALL) {
      this.tick(FRAME_DT);
      this.acc -= FRAME_DT;
      n++;
    }
    if (n === MAX_STEPS_PER_CALL) this.acc = 0; // drop backlog rather than spiral
    return n;
  }

  /** Fast-forward simulated seconds (tests, sleeping, server catch-up). */
  advance(seconds: number, dt = FRAME_DT): void {
    const steps = Math.round(seconds / dt);
    for (let i = 0; i < steps; i++) this.tick(dt);
  }

  /** Coarse fast-forward: larger steps for long horizons (frame-tier systems still integrate). */
  advanceCoarse(seconds: number, dt = 0.25): void {
    this.advance(seconds, dt);
  }

  command(playerId: string, cmd: Command): CommandResult {
    return processCommand(this.ctx, playerId, cmd);
  }

  addPlayer(input: CreatePlayerInput): PlayerState {
    return createPlayer(this.ctx, input);
  }

  /** Drain UI notices for a player (and broadcasts). */
  takeNotices(playerId: string) {
    const mine = this.ctx.transient.notices.filter((n) => !n.playerId || n.playerId === playerId);
    this.ctx.transient.notices = this.ctx.transient.notices.filter((n) => n.playerId && n.playerId !== playerId);
    return mine;
  }
}
