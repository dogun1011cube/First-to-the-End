/**
 * Application shell: boots content, settings, the save store and the Phaser game; runs the title
 * screen over a live demo world; creates and loads worlds; enters and leaves gameplay (saving on
 * quit, when the tab is hidden and on unload).
 */
import Phaser from 'phaser';
import { WorldScene } from '../game/scene';
import { debugTools } from '../game/debug';
import { Session } from '../game/session';
import { RemoteSession, type Socket } from '../game/remote';
import { Mirror } from '../../net/mirror';
import { PROTOCOL, type ServerMsg } from '../../net/protocol';
import { serverUrl, tokenFor } from '../storage/net';
import { input } from '../game/input';
import { audio } from '../audio';
import { SaveStore } from '../storage/saves';
import { enabledPacks, loadInstalledMods } from '../storage/mods';
import { loadSettings, saveSettings, type ClientSettings } from '../settings';
import { setLang, t } from '../i18n';
import { loadGameContent } from '../../sim/content/coreMod';
import { GAME_VERSION, type ContentDB, type LoadReport } from '../../sim/content/loader';
import type { ModPack } from '../../sim/content/types';
import { Simulation } from '../../sim/sim';
import { createGameState, type CreateWorldOptions } from '../../sim/world/create';
import type { CreatePlayerInput } from '../../sim/actor/player';
import { DAY } from '../../sim/state';
import { departTo } from '../../sim/world/travel';
import { planetName } from './format';
import { GameUi } from './game-ui';
import { titleScreen, characterScreen, joinScreen, type MenuHost } from './menus';
import { h, clear } from './dom';
import { initTooltips, hideTip } from './tooltip';

export class App implements MenuHost {
  content!: ContentDB;
  settings: ClientSettings;
  store: SaveStore | null = null;
  readonly version = GAME_VERSION;
  /** Mods turned on at start (after core, in order) and what the loader made of them. */
  modPacks: ModPack[] = [];
  modReport!: LoadReport;
  private game!: Phaser.Game;
  private scene!: WorldScene;
  private ui: HTMLElement;
  private screenEl: HTMLElement;
  private toasts: HTMLElement;
  private session: Session | null = null;
  private gameUi: GameUi | null = null;
  private demo: Session | null = null;
  private busy = false;

  constructor(private readonly mount: HTMLElement) {
    this.settings = loadSettings();
    setLang(this.settings.lang);
    this.screenEl = h('div.screens');
    this.toasts = h('div.app-toasts');
    this.ui = h('div#ui', null, this.screenEl, this.toasts);
  }

  async boot(): Promise<void> {
    const canvasHost = h('div#game');
    this.mount.append(canvasHost, this.ui);
    this.applyUiScale();
    initTooltips();
    this.showLoading(t('title.loading'));
    await new Promise((r) => setTimeout(r, 0));
    this.loadContent();
    try {
      if (typeof indexedDB !== 'undefined') this.store = new SaveStore(indexedDB);
    } catch {
      this.store = null;
    }
    this.scene = new WorldScene();
    this.scene.settings = this.settings;
    this.scene.modPacks = this.modPacks;
    const created = new Promise<void>((resolve) => (this.scene.onCreated = resolve));
    this.game = new Phaser.Game({
      type: Phaser.AUTO,
      parent: canvasHost,
      backgroundColor: '#000000',
      pixelArt: true,
      antialias: false,
      roundPixels: true,
      scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
      scene: [this.scene],
      audio: { noAudio: true },
      banner: false,
      input: { mouse: { preventDefaultWheel: false } },
    });
    await created;
    input.attach();
    window.addEventListener('pointerdown', () => audio.unlock(), { once: true });
    window.addEventListener('keydown', () => audio.unlock(), { once: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.session && !this.session.demo) void this.session.save({ quiet: true });
    });
    window.addEventListener('beforeunload', () => {
      if (this.session && !this.session.demo) void this.session.save({ quiet: true });
    });
    window.addEventListener('error', (e) => this.toast(t('err.crash', { msg: String(e.message ?? e) }), 'bad'));
    window.addEventListener('unhandledrejection', (e) => this.toast(t('err.crash', { msg: String((e.reason as Error)?.message ?? e.reason) }), 'bad'));
    // Expose a tiny debug handle for automated smoke tests and the console.
    const handle: Record<string, unknown> = { app: this, scene: this.scene };
    if (new URLSearchParams(location.search).has('debug')) handle.debug = debugTools(this.scene);
    (window as unknown as Record<string, unknown>).__ftte = handle;
    this.title();
    const rejected = this.modReport.rejected.map((r) => r.id);
    if (rejected.length) this.toast(t('mods.rejectedBoot', { ids: rejected.join(', ') }), 'warn');
  }

  /** Core plus the mods turned on in this browser; a mod that breaks loading is skipped whole. */
  private loadContent(): void {
    let packs = enabledPacks(loadInstalledMods());
    let res: ReturnType<typeof loadGameContent>;
    try {
      res = loadGameContent(packs);
    } catch (e) {
      console.error('[mods] content failed to load with mods; starting without them', e);
      packs = [];
      res = loadGameContent();
      res.report.rejected.push(...enabledPacks(loadInstalledMods()).map((p) => ({ id: p.manifest.id, errors: [(e as Error).message] })));
    }
    this.content = res.db;
    this.modPacks = packs;
    this.modReport = res.report;
    if (res.report.rejected.length) console.warn('Rejected mods', res.report.rejected);
  }

  // ───────────────────────── screens ─────────────────────────

  show(screen: HTMLElement): void {
    hideTip();
    clear(this.screenEl).appendChild(screen);
    screen.querySelector<HTMLInputElement>('input[type=text]')?.focus({ preventScroll: true });
  }

  private showLoading(text: string): void {
    clear(this.screenEl).appendChild(h('div.screen.loading', null, h('div.spinner'), h('div', null, text)));
  }

  toast(text: string, kind: 'info' | 'good' | 'warn' | 'bad' = 'info'): void {
    if (this.gameUi) return this.gameUi.toast(text, kind);
    const el = h('div', { class: `toast ${kind}` }, text);
    this.toasts.appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  private startDemo(): void {
    if (this.demo) return;
    const state = createGameState(this.content, { name: 'demo', seed: 'first-to-the-end', size: 'small', preset: 'peaceful' });
    state.meta.time = DAY * 0.27;
    const sim = new Simulation(state, this.content);
    this.demo = new Session(sim, this.content, null, null, this.settings);
    this.scene.attach(this.demo);
    input.enabled = false;
  }

  title(): void {
    this.startDemo();
    void titleScreen(this).then((s) => {
      if (!this.session) this.show(s);
    });
  }

  applySettings(): void {
    saveSettings(this.settings);
    setLang(this.settings.lang);
    this.applyUiScale();
    this.scene.applySettings();
    // Rebuild text-bearing UI in the new language.
    if (this.gameUi && this.session) {
      this.gameUi.destroy();
      this.mountGameUi(this.session);
    }
  }

  private applyUiScale(): void {
    document.documentElement.style.setProperty('--ui-scale', String(this.settings.uiScale || 1));
  }

  // ───────────────────────── worlds ─────────────────────────

  async startNew(world: CreateWorldOptions, char: CreatePlayerInput): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.showLoading(t('title.generating'));
      await new Promise((r) => setTimeout(r, 30));
      const state = createGameState(this.content, world);
      const sim = new Simulation(state, this.content);
      const p = sim.addPlayer(char);
      const session = new Session(sim, this.content, p.id, this.store, this.settings);
      if (this.store) await this.store.save(state, sim.world.tiles, { full: true, playerName: p.identity.name });
      this.enter(session, true);
    } finally {
      this.busy = false;
    }
  }

  async play(id: string): Promise<void> {
    if (this.busy || !this.store) return;
    this.busy = true;
    try {
      this.showLoading(t('title.loading'));
      await new Promise((r) => setTimeout(r, 30));
      const res = await this.store.load(id, this.content);
      if (!res.ok) {
        this.toast(t('load.failed', { err: res.error }), 'bad');
        this.title();
        return;
      }
      const { state, chunks, warnings, recoveredFromBackup } = res.world;
      const sim = new Simulation(state, this.content, { chunks });
      let pid = Object.keys(state.players)[0];
      if (!pid) pid = sim.addPlayer({ name: t('char.defaultName') }).id;
      const session = new Session(sim, this.content, pid, this.store, this.settings);
      this.enter(session);
      if (recoveredFromBackup) this.toast(t('load.recovered'), 'warn');
      for (const w of warnings.slice(0, 3)) console.warn('[load]', w);
    } catch (e) {
      this.toast(t('load.failed', { err: (e as Error).message }), 'bad');
      this.title();
    } finally {
      this.busy = false;
    }
  }

  // ───────────────────────── multiplayer ─────────────────────────

  /**
   * Join a multiplayer server. `char` is the character to make there; null asks for the one this
   * browser played before (a server that does not know it asks for a new one).
   */
  async join(address: string, char: CreatePlayerInput | null): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const url = serverUrl(address);
    try {
      this.showLoading(t('net.connecting', { url }));
      const token = tokenFor(url, address);
      const ws = new WebSocket(url);
      const welcome = await new Promise<Extract<ServerMsg, { t: 'welcome' }>>((resolve, reject) => {
        let settled = false;
        const fail = (err: Error) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } };
        const timer = setTimeout(() => { fail(new Error(t('net.timeout', { url }))); ws.close(); }, 15000);
        ws.onopen = () => ws.send(JSON.stringify({
          t: 'hello', protocol: PROTOCOL, token, name: char?.name ?? '', background: char?.background, allocation: char?.allocation, appearance: char?.appearance,
          mods: this.content.mods.map((m) => `${m.id}@${m.version}`),
        }));
        ws.onmessage = (e) => {
          let m: ServerMsg;
          try { m = JSON.parse(String(e.data)) as ServerMsg; } catch { return; }
          if (m.t === 'welcome') { settled = true; clearTimeout(timer); resolve(m); }
          else if (m.t === 'refused') { fail(Object.assign(new Error(m.reason), { refused: m.reason, detail: m.detail })); ws.close(); }
        };
        ws.onclose = () => fail(new Error(t('net.cannotConnect', { url })));
      });
      ws.onopen = null;
      const session = this.remoteSession(new Mirror(welcome.state, this.content), welcome.playerId, ws as unknown as Socket, welcome.serverName);
      this.enter(session, true);
      this.toast(t('net.joined', { server: welcome.serverName }), 'good');
    } catch (e) {
      const err = e as Error & { refused?: string; detail?: string };
      if (err.refused === 'new_character') {
        // This server does not know us (yet): make a character for it.
        this.show(characterScreen(this, null, { start: (c) => this.join(address, c), back: () => this.show(joinScreen(this)) }));
      } else {
        const text = err.refused ? t(`net.refused.${['protocol', 'mods', 'already_here', 'full'].includes(err.refused) ? err.refused : 'other'}`, { reason: err.refused, mods: err.detail ?? '' }) : err.message;
        this.toast(text, 'bad');
        this.show(joinScreen(this));
      }
    } finally {
      this.busy = false;
    }
  }

  private remoteSession(mirror: Mirror, playerId: string, ws: Socket, serverName: string): RemoteSession {
    const session = new RemoteSession(mirror, this.content, playerId, this.settings, ws, serverName);
    session.onRewelcome = (m) => {
      // The server's world moved (a rocket flew everyone): start over from its new state.
      if (this.session !== session) return;
      this.gameUi?.destroy();
      this.gameUi = null;
      this.session = null;
      this.scene.detach();
      this.enter(this.remoteSession(new Mirror(m.state, this.content), m.playerId, ws, serverName), true);
    };
    return session;
  }

  private mountGameUi(session: Session): void {
    this.gameUi = new GameUi(session, this.scene, this.settings, { quit: () => this.quitToTitle(), applySettings: () => this.applySettings() });
    this.ui.insertBefore(this.gameUi.root, this.screenEl);
  }

  private enter(session: Session, isNew = false): void {
    clear(this.screenEl);
    this.demo = null;
    this.session = session;
    session.on((e) => {
      if (e.type === 'travel') void this.travel(session);
      // A remote session quits when its connection drops.
      else if (e.type === 'quit' && this.session === session) void this.quitToTitle().then(() => this.toast(t('net.lost'), 'bad'));
    });
    this.scene.attach(session);
    this.mountGameUi(session);
    input.enabled = true;
    if (!session.remote) {
      this.settings.lastWorld = session.sim.state.meta.id;
      saveSettings(this.settings);
    }
    const p = session.player;
    if (p && !isNew) this.toast(t('msg.welcome', { name: p.identity.name }), 'good');
  }

  /**
   * A rocket lifted off: pack the world being left (with all its modified chunks) into the save,
   * bring out the world arrived at, start a new simulation there and save at once (the chunk store
   * is rewritten for the new world; the old one's chunks travel inside the save).
   */
  async travel(session: Session): Promise<void> {
    const trip = session.sim.ctx.transient.travel;
    if (!trip || this.session !== session) return;
    this.busy = true;
    try {
      for (let i = 0; i < 50 && session.saving; i++) await new Promise((r) => setTimeout(r, 50));
      this.showLoading(t('travel.flying', { planet: planetName(this.content, trip.to) }));
      await new Promise((r) => setTimeout(r, 60));
      const exp = session.sim.world.tiles.exportChunks(false);
      const { state, chunks } = departTo(session.sim.state, this.content, { palette: exp.palette, chunks: exp.chunks }, trip.to, { rocket: trip.rocket });
      this.gameUi?.destroy();
      this.gameUi = null;
      this.session = null;
      this.scene.detach();
      const sim = new Simulation(state, this.content, { chunks });
      const next = new Session(sim, this.content, session.playerId, this.store, this.settings);
      next.fullPending = true;
      this.enter(next, true);
      // The world in the chunk store is now the new one; a failed save here is retried by autosave.
      if (this.store) await next.save({ full: true, quiet: true });
    } catch (e) {
      // Nothing was swapped (departTo throws before changing anything): stay where we are.
      clear(this.screenEl);
      this.toast(t('travel.failed', { err: (e as Error).message }), 'bad');
      session.sim.ctx.transient.travel = undefined;
      session.sim.paused = false;
    } finally {
      this.busy = false;
    }
  }

  async quitToTitle(): Promise<void> {
    const s = this.session;
    if (!s) return;
    s.sim.paused = true;
    this.showLoading(s.remote ? t('net.leaving') : t('hud.saving'));
    let ok = true;
    if (!s.demo && this.store) {
      // Wait for an autosave in flight, then write a final save.
      for (let i = 0; i < 50 && s.saving; i++) await new Promise((r) => setTimeout(r, 50));
      ok = await s.save({ quiet: true });
    }
    s.close();
    this.gameUi?.destroy();
    this.gameUi = null;
    this.session = null;
    this.scene.detach();
    input.releaseAll();
    if (!ok) this.toast(t('hud.saveFailed', { err: '' }), 'bad');
    this.title();
  }
}
