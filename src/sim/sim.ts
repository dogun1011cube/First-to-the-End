/**
 * Simulation orchestrator: owns the context and world runtime, registers every system with the
 * tiered scheduler, advances game time with a fixed step, and exposes the command entry point.
 * Identical code runs in the browser (single-player authority) and on the Node server.
 */
import { mendDoors } from './world/doors';
import { Scheduler, type SimSystem } from '../core/scheduler';
import { createContext, ext, type SimContext } from './context';
import type { ContentDB } from './content/loader';
import type { GameState, PlayerState } from './state';
import { DAY } from './state';
import { processCommand, type Command, type CommandResult } from './commands';
import { updatePlayerPhysics } from './actor/physics';
import { updateUse } from './actor/use';
import { survivalUpdate } from './actor/survival';
import { updateSpoilage } from './actor/consume';
import { registerProgressionListeners } from './actor/progression';
import { damagePlayer } from './combat/damage';
import { updateProjectiles } from './combat/combat';
import { updateWeather, resetDailyWeather, seasonOf } from './world/weather';
import { updatePassiveResearch, updateDiscoveries, registerResearchListeners } from './research/research';
import { updateExploration } from './world/explore';
import { createPlayer, registerPlayerListeners, type CreatePlayerInput } from './actor/player';
import { WorldRuntime } from './world/runtime';
import type { SavedChunks } from './world/chunks';
import { LiquidSim } from './world/liquids';
import { TerrainDynamics } from './world/terrain';
import { spawnWorldgenObjects } from './world/objects';
import { updateDrops } from './world/drops';
import { randomTicks, updatePlants } from './world/growth';
import { applyEffect } from './actor/effects';
import { disturbHabitat, ecologyDay, updateCreatures, updateSpawning } from './ecology/creatures';
import { marketsDay, registerMarketListeners } from './economy/market';
import { updateRoutes } from './economy/routes';
import { updateVillages } from './settlement/villages';
import { registerPowerListeners, updatePower } from './industry/power';
import { registerFluidListeners, updateFluids } from './industry/fluids';
import { registerLogisticsListeners, updateBelts, updateInserters } from './industry/logistics';
import { registerFactoryStats, sampleFactory } from './industry/stats';
import { registerDroneListeners, updateDrones } from './industry/drones';
import { settlementModule } from './settlement';
import { updateArrival } from './world/travel';
import { registerRocketListeners } from './world/rocket';
import { registerCargoListeners } from './world/cargo';
import { updateLifeSupport } from './world/lifesupport';
import { updateGravity } from './world/gravity';
import { registerCircuitListeners, updateCircuits } from './industry/circuits';
import { registerAmbushListeners, updateAmbushes } from './economy/ambush';
import { registerQuestListeners, updateQuests } from './settlement/quests';

export const FRAME_DT = 1 / 60;
const MAX_STEPS_PER_CALL = 12;

export type SystemModule = (sim: Simulation) => void;

/** Additional system packs (industry, settlements, space...) register through this list. */
const MODULES: SystemModule[] = [];

export function registerSystemModule(m: SystemModule): void {
  if (!MODULES.includes(m)) MODULES.push(m);
}

registerSystemModule(settlementModule);

export interface SimulationOptions {
  authority?: boolean;
  chunks?: SavedChunks;
  /** Reuse an existing world runtime (client + sim sharing one TileWorld). */
  world?: WorldRuntime;
}

export class Simulation {
  readonly ctx: SimContext;
  readonly world: WorldRuntime;
  readonly scheduler = new Scheduler<SimContext>();
  readonly liquids: LiquidSim;
  readonly dynamics: TerrainDynamics;
  private acc = 0;
  paused = false;

  constructor(state: GameState, content: ContentDB, opts: SimulationOptions = {}) {
    this.world = opts.world ?? new WorldRuntime(content, state.world, opts.chunks);
    this.world.attach(state.objects);
    this.ctx = createContext(state, content, this.world, { authority: opts.authority ?? true });
    this.liquids = new LiquidSim(this.ctx);
    this.dynamics = new TerrainDynamics(this.ctx);
    const ctx = this.ctx;
    this.world.tiles.hooks.push((x, y, layer) => {
      this.liquids.wakeAround(x, y);
      if (layer === 'fg') this.dynamics.onChange(x, y);
    });
    this.world.onWorldgen = (chunk, objs) => {
      this.liquids.scanChunk(chunk);
      if (ctx.authority && objs.length) spawnWorldgenObjects(ctx, objs);
    };
    registerProgressionListeners(ctx);
    registerResearchListeners(ctx);
    registerMarketListeners(ctx);
    registerPowerListeners(ctx);
    registerLogisticsListeners(ctx);
    registerFluidListeners(ctx);
    registerFactoryStats(ctx);
    registerDroneListeners(ctx);
    registerPlayerListeners(ctx);
    registerRocketListeners(ctx);
    registerCargoListeners(ctx);
    registerCircuitListeners(ctx);
    registerAmbushListeners(ctx);
    registerQuestListeners(ctx);
    this.registerCore();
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
    const hooks = {
      fallDamage: (p: PlayerState, amount: number) => damagePlayer(ctx, p, amount, 'physical', 'fall', { ignoreArmor: true }),
      lava: (p: PlayerState) => {
        damagePlayer(ctx, p, 25, 'thermal', 'lava', { dot: false });
        applyEffect(ctx, p, p.id, 'burning', { source: 'lava' });
      },
      hurtTile: (p: PlayerState, dps: number) => damagePlayer(ctx, p, dps * 0.5, 'physical', 'thorns'),
    };
    this.system({ id: 'travel.arrival', tier: 'frame', update: (c) => updateArrival(c) });
    this.system({ id: 'physics', tier: 'frame', dependsOn: ['travel.arrival'], update: (c, dt) => updatePlayerPhysics(c, dt, hooks) });
    this.system({ id: 'use', tier: 'frame', dependsOn: ['physics'], update: (c, dt) => updateUse(c, dt) });
    this.system({ id: 'creatures', tier: 'frame', update: (c, dt) => updateCreatures(c, dt) });
    this.system({ id: 'projectiles', tier: 'frame', update: (c, dt) => updateProjectiles(c, dt) });
    this.system({ id: 'belts', tier: 'frame', update: (c, dt) => updateBelts(c, dt) });
    this.system({ id: 'drops', tier: 'frame', dependsOn: ['belts'], update: (c, dt) => updateDrops(c, dt) });
    this.system({ id: 'dynamics', tier: 'frame', interval: 1 / 20, update: () => this.dynamics.process() });
    this.system({ id: 'liquids', tier: 'frame', interval: 1 / 20, update: () => this.liquids.update() });
    this.system({ id: 'survival', tier: 'fast', update: (c, dt) => survivalUpdate(c, dt) });
    this.system({ id: 'spawning', tier: 'fast', update: (c) => updateSpawning(c) });
    this.system({ id: 'exploration', tier: 'fast', update: (c) => updateExploration(c) });
    this.system({ id: 'circuits', tier: 'fast', update: (c) => updateCircuits(c) });
    this.system({ id: 'inserters', tier: 'fast', dependsOn: ['circuits'], update: (c, dt) => updateInserters(c, dt) });
    this.system({ id: 'fluids', tier: 'fast', dependsOn: ['circuits'], update: (c, dt) => updateFluids(c, dt) });
    this.system({ id: 'drones', tier: 'fast', update: (c, dt) => updateDrones(c, dt) });
    this.system({ id: 'calendar', tier: 'medium', update: (c) => this.calendar(c) });
    this.system({ id: 'weather', tier: 'medium', dependsOn: ['calendar'], update: (c) => updateWeather(c) });
    this.system({ id: 'plants', tier: 'medium', update: (c, dt) => updatePlants(c, dt) });
    this.system({ id: 'randomTicks', tier: 'medium', update: (c, dt) => randomTicks(c, dt) });
    this.system({ id: 'research.passive', tier: 'medium', update: (c, dt) => updatePassiveResearch(c, dt) });
    this.system({ id: 'discovery', tier: 'medium', update: (c) => updateDiscoveries(c) });
    this.system({ id: 'power', tier: 'medium', update: (c, dt) => updatePower(c, dt) });
    this.system({ id: 'factoryStats', tier: 'medium', dependsOn: ['power'], update: (c) => sampleFactory(c) });
    this.system({ id: 'lifesupport', tier: 'medium', dependsOn: ['power'], update: (c) => updateLifeSupport(c) });
    this.system({ id: 'gravity', tier: 'medium', dependsOn: ['power'], update: (c) => updateGravity(c) });
    this.system({ id: 'spoilage', tier: 'slow', update: (c, dt) => updateSpoilage(c, dt) });
    this.system({ id: 'doors.mend', tier: 'slow', update: (c) => { if (c.authority) mendDoors(c); } });
    this.system({ id: 'villages', tier: 'slow', update: (c) => updateVillages(c) });
    this.system({ id: 'ambush', tier: 'slow', update: (c) => updateAmbushes(c) });
    this.system({ id: 'quests', tier: 'slow', update: (c) => updateQuests(c) });
    this.system({ id: 'routes', tier: 'slow', update: (c) => updateRoutes(c) });
    this.system({ id: 'chunks.unload', tier: 'slow', update: () => this.unloadChunks() });
    ctx.events.on('day.started', () => {
      resetDailyWeather(ctx);
      ecologyDay(ctx);
      marketsDay(ctx);
    }, { name: 'daily' });
    ctx.events.on('tree.felled', (e) => disturbHabitat(ctx, e.x, 0.002 * e.logs), { name: 'habitat.felling' });
    ctx.events.on('history.recorded', (h) => {
      ctx.state.history.push({ t: ctx.now, day: Math.floor(ctx.now / DAY), kind: h.kind, text: h.text, importance: h.importance, ...(h.data ? { data: h.data } : {}) });
      if (ctx.state.history.length > 500) ctx.state.history = ctx.state.history.filter((e, i, a) => e.importance >= 0.5 || i >= a.length - 400);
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
  }

  /** Free memory: drop unmodified chunks far from every player (they regenerate from the seed). */
  private unloadChunks(): void {
    const tiles = this.world.tiles;
    tiles.clock++;
    // Touch chunks near players so they stay resident.
    for (const p of Object.values(this.ctx.state.players)) {
      if (p.online === false) continue;
      const cx = Math.floor(p.location.x) >> 5, cy = Math.floor(p.location.y) >> 5;
      for (let dy = -3; dy <= 3; dy++) for (let dx = -5; dx <= 5; dx++) if (cy + dy >= 0 && cy + dy < 32 && tiles.hasChunk(cx + dx, cy + dy)) tiles.chunk(cx + dx, cy + dy);
    }
    tiles.unloadStale(tiles.clock - 6);
  }

  /** Advance one fixed step. */
  tick(dt = FRAME_DT): void {
    this.ctx.state.meta.time += dt;
    this.ctx.state.meta.tick++;
    this.scheduler.step(this.ctx, dt);
  }

  /** Advance by real elapsed seconds (scaled by world time scale), in fixed steps. Returns steps run. */
  step(realDt: number): number {
    if (this.paused) return 0;
    this.acc += Math.min(realDt, 0.25) * this.ctx.state.meta.settings.timeScale;
    let n = 0;
    while (this.acc >= FRAME_DT && n < MAX_STEPS_PER_CALL) {
      this.tick(FRAME_DT);
      this.acc -= FRAME_DT;
      n++;
    }
    if (n === MAX_STEPS_PER_CALL) this.acc = 0; // drop backlog rather than spiral
    return n;
  }

  /** Fraction of a step accumulated (render interpolation alpha). */
  get alpha(): number {
    return this.acc / FRAME_DT;
  }

  /** Fast-forward simulated seconds (tests, server catch-up). */
  advance(seconds: number, dt = FRAME_DT): void {
    const steps = Math.round(seconds / dt);
    for (let i = 0; i < steps; i++) this.tick(dt);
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

  /** Drain visual effect events (client only). */
  takeFx() {
    const f = this.ctx.transient.fx;
    this.ctx.transient.fx = [];
    return f;
  }
}
