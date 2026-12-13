/**
 * In-game UI controller: HUD, the panels (inventory / container on the left, crafting on the
 * right, character / research / map in the center) and the pause overlay with settings, controls
 * and world info. Routes key actions from the scene, pauses the simulation while the pause menu is
 * open, and forwards session events (toasts, saves, "open this panel") to the right place.
 */
import type { Session } from '../game/session';
import type { WorldScene } from '../game/scene';
import type { Action } from '../game/input';
import type { ClientSettings } from '../settings';
import { Hud } from './hud';
import type { Panel, UiHost } from './panels/base';
import { InventoryPanel, ContainerPanel } from './panels/inventory';
import { CraftingPanel } from './panels/crafting';
import { CharacterPanel } from './panels/character';
import { ResearchPanel } from './panels/research';
import { MapPanel } from './panels/map';
import { TradePanel } from './panels/trade';
import { MachinePanel } from './panels/machine';
import { SettlerPanel, VillagePanel } from './panels/settlement';
import { FactoryPanel } from './panels/factory';
import { OrbitPanel } from './panels/orbit';
import { QuestPanel } from './panels/quests';
import { settingsView, helpView, confirmDialog } from './menus';
import { h, clear } from './dom';
import { button } from './widgets';
import { t } from '../i18n';
import { errorText, fmt } from './format';
import { dayNumber } from '../../sim/world/weather';
import { hideTip } from './tooltip';
import { audio } from '../audio';

const LEFT = ['inventory', 'container', 'machine'];
const RIGHT = ['crafting'];
const CENTER = ['character', 'research', 'map', 'market', 'settler', 'village', 'factory', 'orbit', 'quests'];
const PANEL_KEYS: Partial<Record<Action, string>> = { inventory: 'inventory', crafting: 'crafting', character: 'character', research: 'research', map: 'map', village: 'village', factory: 'factory', quests: 'quests' };

export interface GameUiCallbacks {
  quit(): Promise<void>;
  applySettings(): void;
}

export class GameUi implements UiHost {
  readonly root: HTMLElement;
  readonly hud: Hud;
  private panels: Record<string, Panel>;
  private overlay: HTMLElement | null = null;
  private unsub: () => void;

  constructor(readonly session: Session, readonly scene: WorldScene, readonly settings: ClientSettings, private readonly cb: GameUiCallbacks) {
    this.hud = new Hud(session, scene, settings, { toggle: (id) => this.toggle(id), menu: () => this.openPause() });
    this.panels = {
      inventory: new InventoryPanel(this),
      container: new ContainerPanel(this),
      crafting: new CraftingPanel(this),
      character: new CharacterPanel(this),
      research: new ResearchPanel(this),
      map: new MapPanel(this),
      market: new TradePanel(this),
      machine: new MachinePanel(this),
      settler: new SettlerPanel(this),
      village: new VillagePanel(this),
      factory: new FactoryPanel(this),
      orbit: new OrbitPanel(this),
      quests: new QuestPanel(this),
    };
    const dock = h('div.panel-dock', null,
      h('div.dock-left', null, this.panels.inventory!.root, this.panels.container!.root, this.panels.machine!.root),
      h('div.dock-center', null, this.panels.character!.root, this.panels.research!.root, this.panels.map!.root, this.panels.market!.root, this.panels.settler!.root, this.panels.village!.root, this.panels.factory!.root, this.panels.orbit!.root, this.panels.quests!.root),
      h('div.dock-right', null, this.panels.crafting!.root),
    );
    this.root = h('div.game-ui', null, this.hud.root, dock);
    this.unsub = session.on((e) => {
      if (e.type === 'toast') this.hud.toast(e.text, e.kind);
      else if (e.type === 'saved') {
        this.hud.setSaving(false);
        if (e.ok) this.hud.toast(t('hud.saved'), 'good');
        else this.hud.toast(t('hud.saveFailed', { err: e.error ?? '' }), 'bad');
      } else if (e.type === 'open') this.open(e.panel, { objectId: e.objectId, npcId: e.npcId, marketId: e.marketId });
    });
    scene.uiBlocking = () => this.blocking();
    scene.onAction = (a) => this.action(a);
    let planErrAt = -1e9;
    scene.onPlanError = (code) => {
      if (performance.now() - planErrAt < 1200) return;
      planErrAt = performance.now();
      this.toast(errorText(code), 'warn');
    };
    scene.onFrame = (dt) => this.update(dt);
  }

  destroy(): void {
    this.unsub();
    this.closeOverlay();
    hideTip();
    this.scene.uiBlocking = () => false;
    this.scene.onAction = () => false;
    this.scene.onPlanError = () => {};
    this.scene.onFrame = () => {};
    this.root.remove();
  }

  toast(text: string, kind: 'info' | 'good' | 'warn' | 'bad' = 'info'): void {
    this.hud.toast(text, kind);
  }

  private blocking(): boolean {
    if (this.overlay) return true;
    // Side panels leave the world playable (Terraria-style); center panels and the map block it.
    return CENTER.some((id) => this.panels[id]!.isOpen);
  }

  anyPanelOpen(): boolean {
    return Object.values(this.panels).some((p) => p.isOpen);
  }

  open(id: string, opts: { objectId?: string; npcId?: string; marketId?: string } = {}): void {
    const p = this.panels[id];
    if (!p) return;
    if (id === 'container') {
      (p as ContainerPanel).objectId = opts.objectId ?? '';
      this.panels.inventory!.close();
    }
    if (id === 'market') {
      (p as TradePanel).objectId = opts.objectId ?? '';
      (p as TradePanel).marketId = opts.marketId ?? '';
    }
    if (id === 'settler') (p as SettlerPanel).npcId = opts.npcId ?? '';
    if (id === 'machine') (p as MachinePanel).objectId = opts.objectId ?? '';
    if (id === 'orbit') (p as OrbitPanel).objectId = opts.objectId ?? '';
    if (id === 'inventory' && this.panels.container!.isOpen) this.panels.container!.close();
    const group = LEFT.includes(id) ? LEFT : RIGHT.includes(id) ? RIGHT : CENTER;
    for (const other of group) if (other !== id && this.panels[other]!.isOpen) this.panels[other]!.close();
    if (group === CENTER) for (const other of [...LEFT, ...RIGHT]) this.panels[other]!.isOpen && this.panels[other]!.close();
    else for (const other of CENTER) this.panels[other]!.isOpen && this.panels[other]!.close();
    if (p.isOpen) p.invalidate();
    else p.open();
    audio.play('click');
  }

  close(id?: string): void {
    if (id) this.panels[id]?.isOpen && this.panels[id]!.close();
    else for (const p of Object.values(this.panels)) if (p.isOpen) p.close();
  }

  toggle(id: string): void {
    const p = this.panels[id];
    if (!p) return;
    if (p.isOpen || (id === 'inventory' && this.panels.container!.isOpen)) {
      this.close(id);
      if (id === 'inventory') this.close('container');
    } else this.open(id);
  }

  private action(a: Action): boolean {
    if (a === 'pause') {
      if (this.overlay) this.closeOverlay();
      else if (this.anyPanelOpen()) this.close();
      else this.openPause();
      return true;
    }
    if (this.overlay) {
      // Swallow world/panel keys while a modal is open (except zoom/debug).
      return a !== 'zoomIn' && a !== 'zoomOut' && a !== 'debug';
    }
    if (a === 'help') { this.openOverlay('help'); return true; }
    const panel = PANEL_KEYS[a];
    if (panel && this.session.player?.status.alive !== false) { this.toggle(panel); return true; }
    if (a === 'chat') { this.hud.openChat((text) => this.session.command({ type: 'chat', text })); return true; }
    if (a === 'quicksave') {
      if (this.session.remote) { this.toast(t('net.serverSaves'), 'info'); return true; }
      this.hud.setSaving(true);
      return false;
    }
    return false;
  }

  // ───────────────────────── overlay (pause / settings / help / world) ─────────────────────────

  private openPause(): void {
    this.openOverlay('pause');
  }

  private openOverlay(kind: 'pause' | 'settings' | 'help' | 'world'): void {
    this.close();
    if (!this.overlay) {
      this.overlay = h('div.modal.pause');
      this.overlay.addEventListener('mousedown', (e) => { if (e.target === this.overlay) this.closeOverlay(); });
      document.body.appendChild(this.overlay);
    }
    this.session.sim.paused = true;
    const card = h('div.modal-card.wide');
    const back = () => this.openOverlay('pause');
    if (kind === 'pause') {
      const s = this.session;
      const p = s.player;
      const creative = s.sim.state.meta.settings.creativeAllowed;
      card.append(
        h('h2', null, t('panel.pause')),
        h('div.pause-menu', null,
          button(t('pause.resume'), () => this.closeOverlay(), 'primary big'),
          s.remote
            ? h('div.pause-players', null, t('pause.players', { list: Object.values(s.sim.state.players).filter((q) => q.online !== false).map((q) => q.identity.name).join(', ') }))
            : button(t('pause.save'), () => { this.hud.setSaving(true); void s.save({ full: false }); }, 'big'),
          button(t('pause.settings'), () => this.openOverlay('settings'), 'big'),
          button(t('pause.help'), () => this.openOverlay('help'), 'big'),
          button(t('pause.world'), () => this.openOverlay('world'), 'big'),
          creative && p ? button(`${t('pause.mode')} — ${t(`mode.${p.status.mode}`)}`, () => {
            const next = p.status.mode === 'creative' ? 'survival' : 'creative';
            const r = s.command({ type: 'mode', mode: next });
            if (r.ok) this.toast(t('msg.modeChanged', { mode: t(`mode.${next}`) }), 'good');
            this.openOverlay('pause');
          }, 'big') : null,
          button(s.remote ? t('pause.leave') : t('pause.quit'), () => void this.cb.quit(), 'big danger'),
        ),
      );
    } else if (kind === 'settings') {
      card.append(h('h2', null, t('panel.settings')), settingsView({ settings: this.settings, applySettings: () => this.cb.applySettings() }, back));
    } else if (kind === 'help') {
      card.append(h('h2', null, t('panel.help')), helpView(), h('div.row.end', null, button(t('title.back'), back, 'primary')));
    } else {
      const st = this.session.sim.state;
      const rows: Array<[string, string]> = [
        [t('world.name'), st.meta.name], [t('world.seed'), st.meta.seed], [t('world.size'), `${t(`world.size.${st.world.size}`)}`],
        [t('world.preset'), t(`preset.${st.meta.settings.preset}`)], [t('worldinfo.day'), String(dayNumber(st.meta.time) + 1)],
        [t('worldinfo.created'), new Date(st.meta.createdAt).toLocaleString()], [t('worldinfo.version'), st.meta.gameVersion],
        [t('worldinfo.creatures'), fmt(Object.keys(st.creatures).length)], [t('worldinfo.objects'), fmt(Object.keys(st.objects).length)],
        [t('worldinfo.structures'), fmt(st.world.discovered.length)],
      ];
      card.append(h('h2', null, t('pause.world')), h('div.kv-table', null, ...rows.map(([k, v]) => h('div.kv', null, h('span', null, k), h('span.v', null, v)))), h('div.row.end', null, button(t('title.back'), back, 'primary')));
    }
    clear(this.overlay).appendChild(card);
  }

  closeOverlay(): void {
    if (!this.overlay) return;
    this.overlay.remove();
    this.overlay = null;
    this.session.sim.paused = false;
  }

  confirmQuit(): void {
    confirmDialog(t('pause.quit'), t('common.yes'), () => void this.cb.quit(), false);
  }

  private update(dt: number): void {
    this.hud.update(dt);
    // Docked panels take the screen edges: hide the minimap column under the right dock, and the
    // whole corner furniture while a center panel is up.
    const open = (ids: string[]) => ids.some((id) => this.panels[id]?.isOpen);
    this.root.classList.toggle('right-open', open(['crafting']));
    this.root.classList.toggle('left-open', open(['inventory', 'container', 'machine']));
    this.root.classList.toggle('center-open', open(CENTER));
    for (const p of Object.values(this.panels)) p.update(dt);
  }
}
