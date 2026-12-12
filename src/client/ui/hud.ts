/**
 * In-game HUD: vitals, hotbar (click to select), world info (day, time, season, weather,
 * temperature, zone/depth, biome), toasts, the name of whatever is under the cursor, the death
 * screen, autosave indicator, FPS and the F3 diagnostics overlay.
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
import { bar, setBar, fillSlot, slotEl, button, type BarEls } from './widgets';
import { bindItemTip } from './tooltip';
import type { ClientSettings } from '../settings';
import { airAt } from '../../sim/world/lifesupport';

export class Hud {
  readonly root: HTMLElement;
  private bars: Record<string, BarEls>;
  private hotbar: HTMLElement[] = [];
  private heldName: HTMLElement;
  private heldTimer = 0;
  private lastSelected = -1;
  private info: HTMLElement;
  private toasts: HTMLElement;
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

  constructor(private readonly session: Session, private readonly scene: WorldScene, private readonly settings: ClientSettings) {
    const content = session.content;
    this.bars = {
      health: bar(t('hud.health'), '#d84848', '♥'),
      stamina: bar(t('hud.stamina'), '#e0b840', '⚡'),
      hunger: bar(t('hud.hunger'), '#c88a48', '🍖'),
      thirst: bar(t('hud.thirst'), '#4aa0e0', '💧'),
      oxygen: bar(t('hud.oxygen'), '#a0e8ff', '○'),
      temp: bar(t('hud.temp'), '#e07040', '🌡'),
    };
    const vitals = h('div.hud-vitals', null, ...Object.values(this.bars).map((b) => b.root));
    const hb = h('div.hud-hotbar');
    for (let i = 0; i < HOTBAR; i++) {
      const s = slotEl('hot');
      s.appendChild(h('span.key', null, String((i + 1) % 10)));
      s.addEventListener('click', () => session.command({ type: 'select', slot: i }));
      bindItemTip(s, content, () => this.stackAt(i));
      this.hotbar.push(s);
      hb.appendChild(s);
    }
    this.heldName = h('div.hud-held');
    this.info = h('div.hud-info');
    this.toasts = h('div.hud-toasts');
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
    this.root = h('div.hud', null, vitals, this.info, this.boss, this.intro, h('div.hud-bottom', null, this.heldName, hb), this.toasts, this.hover, this.death, this.diag, this.fps, this.saving, this.plan);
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
    // Merge with an identical recent toast instead of stacking duplicates.
    const last = this.toasts.lastElementChild as HTMLElement | null;
    if (last && last.dataset.text === text) {
      const n = Number(last.dataset.n ?? '1') + 1;
      last.dataset.n = String(n);
      last.textContent = `${text} ×${n}`;
      last.style.animation = 'none';
      void last.offsetWidth;
      last.style.animation = '';
      return;
    }
    const el = h('div', { class: `toast ${kind}` }, text);
    el.dataset.text = text;
    this.toasts.appendChild(el);
    while (this.toasts.children.length > 6) this.toasts.firstElementChild?.remove();
    setTimeout(() => el.remove(), 4800);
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
    clear(this.info);
    this.info.append(
      h('div.info-time', null, t('hud.day', { d: dayNumber(time) + 1, time: clockText(time) })),
      h('div', null, `${t(`season.${season}`)} · ${t(`weather.${weather}`)} · ${fmt(temp, 0)}°C`),
      h('div', null, W.geo.params.void ? t(room === undefined ? 'hud.space' : 'hud.spaceRoom') : depthM > 0 ? t('hud.depth', { zone: zoneText, d: depthM }) : t('hud.surfaceAlt', { zone: zoneText, d: -depthM })),
      h('div.info-biome', null, biomeName(content, W.biomeAt(x).id)),
    );
    if (p.status.mode === 'creative') this.info.append(h('div.badge', null, t('hud.creative')));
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
