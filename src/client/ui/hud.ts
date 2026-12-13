/**
 * In-game HUD, laid out like a cozy storybook game: a player card (portrait, level, vital bars,
 * quick panel buttons) top left; a pill with time, biome and temperature top center; a minimap and
 * the next goals (closest unearned achievements) top right; a message box bottom left; the
 * numbered hotbar bottom center and the inventory / crafting / map / menu buttons bottom right.
 * Also the name of whatever is under the cursor, the boss bar, the death screen, autosave
 * indicator, FPS and the F3 diagnostics overlay.
 */
import type { Session } from '../game/session';
import type { WorldScene } from '../game/scene';
import { HOTBAR } from '../../sim/state';
import { stat } from '../../sim/actor/stats';
import { wrapDx, zoneAt } from '../../sim/world/constants';
import type { CreatureState, PlayerState } from '../../sim/state';
import type { SimContext } from '../../sim/context';
import { seasonOf, weatherAt, localTemperature, dayNumber } from '../../sim/world/weather';
import { DAY } from '../../sim/state';
import { META_VAR_MASK } from '../../sim/world/constants';
import { isWatered } from '../../sim/world/growth';
import { t, L, hasKey } from '../i18n';
import { clockText, biomeName, causeName, fmt, itemName, objectName } from './format';
import { h, clear } from './dom';
import { bar, setBar, fillSlot, slotEl, button, uiIcon, type BarEls } from './widgets';
import { paintPlayer } from '../art/sprites';
import { bufToCanvas } from '../render/art';
import { nextGoals } from '../../sim/actor/progression';
import { LIQ_LAVA, LIQ_OIL, CHUNK_SHIFT } from '../../sim/world/constants';
import { bindItemTip } from './tooltip';
import type { ClientSettings } from '../settings';
import { airAt } from '../../sim/world/lifesupport';
import { questsOf } from '../../sim/settlement/quests';
import { questCount, questHint, questName } from './quest-text';

/** What the HUD's buttons do (wired by GameUi). */
export interface HudActions {
  toggle(panel: string): void;
  menu(): void;
}

const MINI_W = 100, MINI_H = 64;

export class Hud {
  readonly root: HTMLElement;
  private bars: Record<string, BarEls>;
  private hotbar: HTMLElement[] = [];
  private heldName: HTMLElement;
  private heldTimer = 0;
  private lastSelected = -1;
  private info: HTMLElement;
  private toasts: HTMLElement;
  private log: HTMLElement;
  private chat: HTMLInputElement;
  private hover: HTMLElement;
  private death: HTMLElement;
  private deathCause: HTMLElement;
  private diag: HTMLElement;
  private fps: HTMLElement;
  private saving: HTMLElement;
  private plan: HTMLElement;
  private planShown = false;
  private slowTimer = 0;
  private lastCause = '';
  // Boss bar: name/title, health with a trailing "recent damage" bar and phase notches.
  private boss: HTMLElement;
  private bossName: HTMLElement;
  private bossTitle: HTMLElement;
  private bossFill: HTMLElement;
  private bossLag: HTMLElement;
  private bossMarks: HTMLElement;
  private bossText: HTMLElement;
  private bossId = '';
  private bossLagF = 1;
  private intro: HTMLElement;
  private introduced = new Set<string>();

  // Player card.
  private portrait: HTMLCanvasElement;
  private portraitSig = '';
  private level: HTMLElement;
  private name: HTMLElement;
  // Info pill.
  private pillTime: HTMLElement;
  private pillBiome: HTMLElement;
  private pillTemp: HTMLElement;
  private sunIcon: HTMLImageElement;
  private moonIcon: HTMLImageElement;
  private infoSub: HTMLElement;
  // Minimap and goals.
  private mini: HTMLCanvasElement;
  private miniImg: ImageData | null = null;
  private miniTimer = 0;
  private goals: HTMLElement;
  private goalsSig = '';
  private quests: HTMLElement;
  private questsSig = '';

  constructor(private readonly session: Session, private readonly scene: WorldScene, private readonly settings: ClientSettings, actions: HudActions = { toggle: () => {}, menu: () => {} }) {
    const content = session.content;
    this.bars = {
      health: bar(t('hud.health'), '#ff4a5a', 'heart'),
      stamina: bar(t('hud.stamina'), '#38b4f4', 'bolt'),
      hunger: bar(t('hud.hunger'), '#5cc84a', 'food'),
      thirst: bar(t('hud.thirst'), '#4a8cf0', 'drop'),
      oxygen: bar(t('hud.oxygen'), '#8ae0ff', 'bubble'),
      temp: bar(t('hud.temp'), '#ff7040', 'flame'),
    };
    // Top left: portrait, level and name, vital bars, quick panel buttons.
    this.portrait = h('canvas.hud-portrait', { width: 64, height: 60 });
    this.level = h('div.hud-level');
    this.name = h('div.hud-name');
    const vitals = h('div.hud-vitals', null, ...Object.values(this.bars).map((b) => b.root));
    const quick = (panel: string, icon: string) => h('button.hud-qbtn', { 'data-tip': t(`hud.tip.${panel}`), onclick: (e: Event) => { e.stopPropagation(); actions.toggle(panel); } }, uiIcon(icon));
    const card = h('div.hud-card', null,
      h('div.hud-card-top', null,
        h('div.hud-portrait-frame', { 'data-tip': t('hud.tip.character'), onclick: () => actions.toggle('character') }, this.portrait),
        h('div.hud-card-main', null, h('div.hud-card-head', null, this.level, this.name), vitals)),
      h('div.hud-quick', null, quick('character', 'character'), quick('research', 'research'), quick('village', 'village'), quick('factory', 'factory')),
    );
    // Hotbar with number keys and a "more" button that opens the bag.
    const hb = h('div.hud-hotbar');
    for (let i = 0; i < HOTBAR; i++) {
      const s = slotEl('hot');
      s.appendChild(h('span.key', null, String((i + 1) % 10)));
      s.addEventListener('click', () => session.command({ type: 'select', slot: i }));
      bindItemTip(s, content, () => this.stackAt(i));
      this.hotbar.push(s);
      hb.appendChild(s);
    }
    hb.appendChild(h('button.slot.hud-more', { 'data-tip': t('hud.tip.more'), onclick: (e: Event) => { e.stopPropagation(); actions.toggle('inventory'); } }, uiIcon('more')));
    this.heldName = h('div.hud-held');
    // Top center: time · biome · temperature, with season, weather and height underneath.
    this.pillTime = h('span.pill-text');
    this.pillBiome = h('span.pill-text');
    this.pillTemp = h('span.pill-text');
    this.sunIcon = uiIcon('sun');
    this.moonIcon = uiIcon('moon');
    this.infoSub = h('div.info-sub');
    this.info = h('div.hud-info', null,
      h('div.hud-pill', null,
        h('span.pill-part', null, this.sunIcon, this.moonIcon, this.pillTime), h('span.pill-sep'),
        h('span.pill-part', null, uiIcon('tree'), this.pillBiome), h('span.pill-sep'),
        h('span.pill-part', null, uiIcon('thermo'), this.pillTemp)),
      this.infoSub);
    // Top right: minimap (click for the full map) and the next goals.
    this.mini = h('canvas.hud-minimap-canvas', { width: MINI_W, height: MINI_H });
    this.goals = h('div.hud-goals');
    this.quests = h('div.hud-goals.hud-quests', { 'data-tip': t('hud.tip.quests'), onclick: () => actions.toggle('quests') });
    this.quests.style.display = 'none';
    const side = h('div.hud-side', null, h('div.hud-minimap', { 'data-tip': t('hud.tip.minimap'), onclick: () => actions.toggle('map') }, this.mini), this.goals, this.quests);
    // Bottom right: the big panel buttons.
    const big = (panel: string, icon: string, run: () => void) => h('button.hud-bigbtn', { 'data-tip': t(`hud.tip.${panel}`), onclick: (e: Event) => { e.stopPropagation(); run(); } }, uiIcon(icon), h('span', null, t(`hud.btn.${panel}`)));
    const buttons = h('div.hud-buttons', null,
      big('inventory', 'backpack', () => actions.toggle('inventory')),
      big('crafting', 'anvil', () => actions.toggle('crafting')),
      big('map', 'map', () => actions.toggle('map')),
      big('menu', 'menu', () => actions.menu()));
    // Bottom left: message box (the latest notices; older ones fade).
    this.toasts = h('div.hud-toasts');
    const log = h('div.hud-log', null, uiIcon('smile', 'log-face'), this.toasts);
    this.log = log;
    // Chat line (Enter): typed text goes to everyone in a multiplayer world.
    this.chat = h('input.hud-chat', { type: 'text', maxLength: 160, placeholder: t('chat.placeholder'), spellcheck: false, 'aria-label': t('chat.placeholder') }) as HTMLInputElement;
    this.hover = h('div.hud-hover');
    this.deathCause = h('div.death-cause');
    this.death = h('div.hud-death', null, h('div.death-title', null, t('hud.dead')), this.deathCause, button(t('hud.respawn'), () => session.command({ type: 'respawn' }), 'primary'));
    this.diag = h('div.hud-diag');
    this.fps = h('div.hud-fps');
    this.saving = h('div.hud-saving');
    this.plan = h('div.hud-plan', { role: 'status' });
    this.bossName = h('div.boss-name');
    this.bossTitle = h('div.boss-title');
    this.bossFill = h('div.boss-fill');
    this.bossLag = h('div.boss-lag');
    this.bossMarks = h('div.boss-marks');
    this.bossText = h('div.boss-text');
    this.boss = h('div.hud-boss', { role: 'status' }, this.bossName, h('div.boss-track', null, this.bossLag, this.bossFill, this.bossMarks, this.bossText), this.bossTitle);
    this.intro = h('div.hud-boss-intro');
    this.root = h('div.hud', null, card, this.info, side, this.boss, this.intro, h('div.hud-bottom', null, this.heldName, hb), buttons, h('div.hud-bl', null, this.hover, log, this.chat), this.death, this.diag, this.fps, this.saving, this.plan);
    const p = session.player;
    if (p) this.toast(t('hud.welcome', { name: p.identity.name }), 'good');
  }

  /** The nearest awake boss within a screen or two of the player. */
  private nearestBoss(ctx: SimContext, p: PlayerState): CreatureState | null {
    let best: CreatureState | null = null, bd = Infinity;
    for (const c of Object.values(ctx.state.creatures)) {
      if (!c.boss || c.hp <= 0) continue;
      const dx = Math.abs(wrapDx(p.location.x, c.x, ctx.world.width)), dy = Math.abs(c.y - p.location.y);
      if (dx > 90 || dy > 60) continue;
      const d = dx + dy;
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  private updateBoss(ctx: SimContext, p: PlayerState, dt: number): void {
    const c = this.nearestBoss(ctx, p);
    if (!c) {
      if (this.bossId) { this.boss.classList.remove('on'); this.bossId = ''; }
      return;
    }
    const sp = this.session.content.maps.species.get(c.species);
    const phases = sp?.boss?.phases ?? 1;
    const f = Math.max(0, Math.min(1, c.hp / c.maxHp));
    if (c.id !== this.bossId) {
      this.bossId = c.id;
      const name = sp ? L(sp.name) : c.species, title = sp?.boss?.title ? L(sp.boss.title) : '';
      this.bossName.textContent = name;
      this.bossTitle.textContent = title;
      clear(this.bossMarks);
      for (let k = 1; k < phases; k++) this.bossMarks.appendChild(h('span', { style: `left:${((1 - k / phases) * 100).toFixed(2)}%` }));
      this.bossLagF = f;
      this.boss.classList.add('on');
      if (!this.introduced.has(c.id)) {
        // First sight: a title card across the screen.
        this.introduced.add(c.id);
        clear(this.intro);
        this.intro.append(h('div.intro-title', null, title), h('div.intro-name', null, name));
        this.intro.classList.remove('on');
        void this.intro.offsetWidth;
        this.intro.classList.add('on');
      }
    }
    // The pale bar trails the real one so a big hit reads as a chunk of health draining away.
    this.bossLagF = f >= this.bossLagF ? f : Math.max(f, this.bossLagF - dt * 0.35);
    this.bossFill.style.width = `${(f * 100).toFixed(2)}%`;
    this.bossLag.style.width = `${(this.bossLagF * 100).toFixed(2)}%`;
    const phase = c.ai.phase ?? 0;
    this.bossText.textContent = `${fmt(Math.ceil(c.hp))} / ${fmt(c.maxHp)}${phases > 1 ? ` · ${t('hud.bossPhase', { n: phase + 1, max: phases })}` : ''}`;
    this.boss.classList.toggle('enraged', phase > 0);
  }

  private stackAt(i: number) {
    const p = this.session.player;
    return p ? this.session.sim.state.inventories[p.inventoryId]?.slots[i] ?? null : null;
  }

  toast(text: string, kind: 'info' | 'good' | 'warn' | 'bad' = 'info'): void {
    // Merge with an identical recent message instead of stacking duplicates.
    const last = this.toasts.lastElementChild as HTMLElement | null;
    if (last && last.dataset.text === text) {
      const n = Number(last.dataset.n ?? '1') + 1;
      last.dataset.n = String(n);
      last.textContent = `${text} ×${n}`;
      last.classList.remove('old');
      last.style.animation = 'none';
      void last.offsetWidth;
      last.style.animation = '';
      return;
    }
    const el = h('div', { class: `toast ${kind}` }, text);
    el.dataset.text = text;
    this.toasts.appendChild(el);
    // The last few stay for the chat view; three show otherwise.
    while (this.toasts.children.length > 10) this.toasts.firstElementChild?.remove();
    // Messages dim after a while; the newest one stays readable.
    setTimeout(() => { el.classList.add('old'); if (el !== this.toasts.lastElementChild) el.classList.add('gone'); }, 6000);
  }

  get chatting(): boolean {
    return this.log.classList.contains('chatting');
  }

  /** Open the chat line; Enter sends, Escape or leaving the field closes it. */
  openChat(send: (text: string) => void): void {
    if (this.chatting) return;
    const box = this.chat;
    this.log.classList.add('chatting');
    box.classList.add('open');
    box.value = '';
    const close = () => {
      box.classList.remove('open');
      this.log.classList.remove('chatting');
      box.onkeydown = null;
      box.onblur = null;
      box.blur();
    };
    box.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const text = box.value.trim();
        if (text) send(text);
        close();
      } else if (e.key === 'Escape') close();
    };
    box.onblur = close;
    box.focus({ preventScroll: true });
  }

  setSaving(on: boolean): void {
    this.saving.textContent = on ? t('hud.saving') : '';
    this.saving.classList.toggle('on', on);
  }

  update(dt: number): void {
    if (this.scene.planMode !== this.planShown) {
      this.planShown = this.scene.planMode;
      this.plan.textContent = this.planShown ? t('hud.planMode') : '';
      this.plan.classList.toggle('on', this.planShown);
    }
    const s = this.session, p = s.player;
    if (!p) return;
    const ctx = s.sim.ctx, content = s.content;
    // Hotbar every frame (cheap: slots skip unchanged stacks).
    const inv = ctx.state.inventories[p.inventoryId];
    for (let i = 0; i < HOTBAR; i++) {
      fillSlot(this.hotbar[i]!, content, inv?.slots[i]);
      this.hotbar[i]!.classList.toggle('selected', i === p.selected);
    }
    const held = inv?.slots[p.selected];
    if (p.selected !== this.lastSelected || (held?.item ?? '') !== this.heldName.dataset.item) {
      this.lastSelected = p.selected;
      this.heldName.dataset.item = held?.item ?? '';
      this.heldName.textContent = held ? itemName(content, held.item) : '';
      this.heldTimer = 2.2;
    }
    this.heldTimer -= dt;
    this.heldName.style.opacity = String(Math.max(0, Math.min(1, this.heldTimer)));
    this.updateBoss(ctx, p, dt);
    // Death screen.
    const dead = !p.status.alive;
    this.death.classList.toggle('on', dead);
    if (dead) {
      const cause = this.scene.lastDeathCause;
      if (cause !== this.lastCause) {
        this.lastCause = cause;
        this.deathCause.textContent = cause ? causeName(cause, this.session.content) : '';
      }
    }
    // Slower text refresh.
    this.slowTimer -= dt;
    if (this.slowTimer > 0) return;
    this.slowTimer = 0.2;
    const v = p.vitals;
    setBar(this.bars.health!, v.health, stat(ctx, p, 'max_health'));
    setBar(this.bars.stamina!, v.stamina, stat(ctx, p, 'max_stamina'));
    const survival = ctx.state.meta.settings.survival.enabled && p.status.mode === 'survival';
    this.bars.hunger!.root.style.display = survival ? '' : 'none';
    this.bars.thirst!.root.style.display = survival ? '' : 'none';
    setBar(this.bars.hunger!, v.hunger, 100, `${Math.round(v.hunger)}%`);
    setBar(this.bars.thirst!, v.thirst, 100, `${Math.round(v.thirst)}%`);
    this.bars.oxygen!.root.style.display = v.oxygen < 99.5 ? '' : 'none';
    setBar(this.bars.oxygen!, v.oxygen, 100, `${Math.round(v.oxygen)}%`);
    const tempOff = Math.abs(v.bodyTemp) > 0.6 && survival;
    this.bars.temp!.root.style.display = tempOff ? '' : 'none';
    this.bars.temp!.fill.style.background = v.bodyTemp < 0 ? '#60a8ff' : '#ff7040';
    setBar(this.bars.temp!, Math.min(10, Math.abs(v.bodyTemp)), 10, `${v.bodyTemp > 0 ? '+' : ''}${fmt(v.bodyTemp, 1)}°`);
    // World info.
    const W = ctx.world;
    const x = p.location.x, y = p.location.y;
    const surface = W.groundLine(x);
    const zone = zoneAt(y, surface);
    const time = ctx.state.meta.time;
    const season = seasonOf(time).season;
    const weather = weatherAt(ctx, x).kind;
    const room = airAt(ctx, x, y - 1);
    const temp = room === undefined ? localTemperature(ctx, x, y - 1) : Math.max(room, localTemperature(ctx, x, y - 1));
    const depthM = Math.round(y - surface);
    const zoneText = hasKey(`zone.${zone}`) ? t(`zone.${zone}`) : zone;
    const night = time % DAY > DAY * 0.75 || time % DAY < DAY * 0.25;
    this.sunIcon.style.display = night ? 'none' : '';
    this.moonIcon.style.display = night ? '' : 'none';
    this.pillTime.textContent = t('hud.day', { d: dayNumber(time) + 1, time: clockText(time) });
    this.pillBiome.textContent = biomeName(content, W.biomeAt(x).id);
    this.pillTemp.textContent = `${fmt(temp, 0)}°C`;
    clear(this.infoSub);
    this.infoSub.append(
      h('span', null, `${t(`season.${season}`)} · ${t(`weather.${weather}`)} · `),
      h('span', null, W.geo.params.void ? t(room === undefined ? 'hud.space' : 'hud.spaceRoom') : depthM > 0 ? t('hud.depth', { zone: zoneText, d: depthM }) : t('hud.surfaceAlt', { zone: zoneText, d: -depthM })),
    );
    if (p.status.mode === 'creative') this.infoSub.append(h('span.badge', null, t('hud.creative')));
    this.updateCard(p);
    this.updateGoals(p);
    this.updateQuests(p);
    this.miniTimer -= 0.2;
    if (this.miniTimer <= 0) { this.miniTimer = 0.6; this.drawMinimap(p); }
    // Thing under the cursor.
    const aim = this.scene.aimTile;
    let hover = '';
    if (aim) {
      const o = W.objectAt(aim.x, aim.y);
      if (o) hover = objectName(content, o.def);
      else {
        const fg = W.tiles.fg(aim.x, aim.y);
        const def = W.reg.tiles[fg];
        if (fg && def?.grow) hover = this.cropText(L(def.name, def.id), aim.x, aim.y);
        else if (fg && def) hover = L(def.name, def.id);
        else if (W.tiles.liq(aim.x, aim.y)) hover = t(W.tiles.liqType(aim.x, aim.y) === 2 ? 'hud.lava' : 'hud.water');
        else {
          const bg = W.tiles.bg(aim.x, aim.y);
          const wd = W.reg.walls[bg];
          if (bg && wd) hover = L(wd.name, wd.id);
        }
      }
    }
    this.hover.textContent = hover;
    this.hover.style.display = hover ? '' : 'none';
    // FPS and diagnostics.
    this.fps.style.display = this.settings.showFps ? '' : 'none';
    if (this.settings.showFps) this.fps.textContent = t('diag.fps', { n: Math.round(this.scene.game.loop.actualFps) });
    this.diag.style.display = this.scene.debug ? '' : 'none';
    if (this.scene.debug) {
      const d = this.scene.diag;
      this.diag.innerHTML = [
        t('diag.fps', { n: Math.round(d.fps) }),
        t('diag.sim', { ms: fmt(d.simMs, 2) }),
        t('diag.chunks', { n: d.loadedChunks, g: d.generated }),
        t(`diag.worldgen.${d.genState}`, { w: d.genWorker, m: d.generated - d.genWorker, q: d.genQueue, p: d.genWaiting, ms: fmt(d.genMs, 2) }),
        `${t('diag.render', { n: d.chunkViews, r: d.redraws, ms: fmt(d.chunkMs, 2) })}`,
        t('diag.light', { ms: fmt(d.lightMs, 2) }),
        t('diag.entities', { c: d.creatures, d: d.drops, o: d.objects }),
        t('diag.pos', { x: fmt(d.x, 1), y: fmt(d.y, 1), biome: d.biome }),
        t('diag.tick', { n: ctx.state.meta.tick }),
      ].map((l) => `<div>${l}</div>`).join('');
    }
  }

  /** Portrait (the head of the player's own sprite), level and name. */
  private updateCard(p: PlayerState): void {
    const a = p.identity.appearance;
    const sig = JSON.stringify(a);
    if (sig !== this.portraitSig) {
      this.portraitSig = sig;
      const head = bufToCanvas(paintPlayer(a));
      const g = this.portrait.getContext('2d');
      if (g) {
        g.imageSmoothingEnabled = false;
        g.clearRect(0, 0, this.portrait.width, this.portrait.height);
        // Frame 0 (idle), top 15 rows: hair, face and scarf.
        g.drawImage(head, 0, 0, 16, 15, 0, 0, 64, 60);
      }
    }
    this.level.textContent = t('hud.level', { n: p.progression.level });
    this.name.textContent = p.identity.name;
  }

  /** The two unearned achievements closest to done, with progress. */
  private updateGoals(p: PlayerState): void {
    const goals = nextGoals(p, 2);
    const sig = goals.map((g) => `${g.id}:${g.have}`).join('|');
    if (sig === this.goalsSig) return;
    this.goalsSig = sig;
    clear(this.goals);
    if (!goals.length) { this.goals.style.display = 'none'; return; }
    this.goals.style.display = '';
    this.goals.append(h('div.goals-head', null, h('span.goals-mark', null, '!'), t('hud.goals')));
    for (const g of goals) {
      const have = g.have;
      this.goals.append(h('div.hgoal', null,
        h('span.hgoal-name', null, t(`goal.${g.id}`)),
        h('span.hgoal-count', null, `${fmt(have)}/${fmt(g.target)}`),
        h('div.hgoal-track', null, h('div.hgoal-fill', { style: `width:${((have / g.target) * 100).toFixed(1)}%` }))));
    }
  }

  /** The player's errands (up to three) with progress and where to go next; a click opens the log. */
  private updateQuests(p: PlayerState): void {
    const ctx = this.session.sim.ctx;
    const list = questsOf(ctx, p.id).slice(0, 3);
    const rows = list.map((q) => ({ q, c: questCount(ctx, q), hint: questHint(ctx, q, p.location.x) }));
    const sig = rows.map((r) => `${r.q.id}:${r.c.text}:${r.hint}`).join('|');
    if (sig === this.questsSig) return;
    this.questsSig = sig;
    clear(this.quests);
    if (!rows.length) { this.quests.style.display = 'none'; return; }
    this.quests.style.display = '';
    this.quests.append(h('div.goals-head', null, h('span.goals-mark.quest-mark', null, '?'), t('hud.quests')));
    for (const { q, c, hint } of rows) {
      this.quests.append(h('div.hgoal', { class: `hgoal${c.ready ? ' ready' : ''}` },
        h('span.hgoal-name', null, questName(ctx, q)),
        h('span.hgoal-count', null, c.text),
        q.place ? null : h('div.hgoal-track', null, h('div.hgoal-fill', { style: `width:${c.need ? Math.min(100, (c.have / c.need) * 100).toFixed(1) : 0}%` })),
        h('div.hquest-hint', null, hint)));
    }
  }

  /** A small map of the area around the player, from loaded chunks only (never generates terrain). */
  private drawMinimap(p: PlayerState): void {
    const art = this.scene.art;
    const g = this.mini.getContext('2d');
    if (!art || !g) return;
    const W = this.session.sim.world, T = W.tiles;
    if (!this.miniImg) this.miniImg = g.createImageData(MINI_W, MINI_H);
    const d = this.miniImg.data;
    const x0 = Math.floor(p.location.x) - (MINI_W >> 1), y0 = Math.floor(p.location.y) - (MINI_H >> 1);
    for (let i = 0; i < MINI_W; i++) {
      const x = W.wrap(x0 + i);
      const surf = W.surfaceY(x);
      for (let j = 0; j < MINI_H; j++) {
        const y = y0 + j, o = (j * MINI_W + i) * 4;
        let r: number, gg: number, b: number;
        if (y < 0) { r = 120; gg = 190; b = 250; }
        else if (y >= T.height || !T.hasChunk(x >> CHUNK_SHIFT, y >> CHUNK_SHIFT)) { r = 22; gg = 26; b = 44; }
        else {
          const fg = T.fg(x, y);
          if (fg) { const c = art.tileRGB[fg]!; r = c[0]; gg = c[1]; b = c[2]; }
          else if (T.liq(x, y)) { const lt = T.liqType(x, y); if (lt === LIQ_LAVA) { r = 255; gg = 110; b = 30; } else if (lt === LIQ_OIL) { r = 40; gg = 32; b = 26; } else { r = 60; gg = 150; b = 236; } }
          else { const bg = T.bg(x, y); if (bg) { const c = art.wallRGB[bg]!; r = c[0] * 0.55; gg = c[1] * 0.55; b = c[2] * 0.55; } else if (y < surf + 2) { r = 120; gg = 190; b = 250; } else { r = 26; gg = 22; b = 34; } }
        }
        d[o] = r; d[o + 1] = gg; d[o + 2] = b; d[o + 3] = 255;
      }
    }
    g.putImageData(this.miniImg, 0, 0);
    // The player: a white dot with a dark ring.
    const cx = MINI_W >> 1, cy = MINI_H >> 1;
    g.fillStyle = '#1a1428';
    g.fillRect(cx - 2, cy - 3, 5, 6);
    g.fillStyle = '#ffffff';
    g.fillRect(cx - 1, cy - 2, 3, 4);
  }

  /** "Wheat · 45% · farmland · watered" or "Wheat · ready to harvest". */
  private cropText(name: string, x: number, y: number): string {
    const sim = this.session.sim;
    const W = sim.world;
    const def = W.reg.tiles[W.tiles.fg(x, y)];
    const g = def?.grow;
    if (!g) return name;
    const stages = Math.max(1, g.stages);
    if (!g.tree && (W.tiles.meta(x, y) & META_VAR_MASK) >= stages - 1) return t('hud.ripe', { name });
    const planted = sim.state.world.plants[`${W.wrap(x)},${y}`];
    const pct = planted === undefined ? 0 : Math.max(0, Math.min(99, Math.floor(((sim.ctx.now - planted) / (g.days * DAY)) * 100)));
    const parts = [t('hud.growth', { name, pct })];
    if (W.reg.tileId(W.tiles.fg(x, y + 1)) === 'farmland') parts.push(t('hud.farmland'));
    parts.push(isWatered(sim.ctx, W.wrap(x), y) ? t('hud.watered') : t('hud.dry'));
    return parts.join(' · ');
  }
}
