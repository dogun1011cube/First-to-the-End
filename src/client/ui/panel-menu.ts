/** Pause menu, settings and help panels. */
import type { PanelDef } from './panels';
import { h, button } from './dom';
import { t, setLang, getLang } from '../i18n';
import { storeSettings, type ClientSettings } from '../storage';

export const menuPanel: PanelDef = {
  title: () => t('panel.menu'),
  render(body, pc) {
    const g = pc.game, p = g.player;
    const local = g.authority.kind === 'local';
    const list = h('div', { class: 'menu-list' },
      button(t('menu.resume'), () => pc.close(), { class: 'primary' }),
      local ? button(t('menu.save'), () => { void g.save(); }) : null,
      button(t('panel.settings'), () => pc.open('settings')),
      button(t('panel.help'), () => pc.open('help')),
      button(t('panel.history'), () => pc.open('history')),
      g.ctx.state.meta.settings.creativeAllowed ? button(`${t('menu.toggleMode')} — ${t('menu.mode', { mode: t(`mode.${p.status.mode}`) })}`, () => {
        g.send({ type: 'mode', mode: p.status.mode === 'creative' ? 'survival' : 'creative' });
        pc.invalidate();
      }) : null,
      local ? h('div', { class: 'row' }, h('span', null, t('settings.timeScale')), ...[1, 2, 5, 20].map((n) => button(`×${n}`, () => { g.ctx.state.meta.settings.timeScale = n; pc.invalidate(); }, { class: `mini${g.ctx.state.meta.settings.timeScale === n ? ' on' : ''}` }))) : null,
      button(t('menu.quit'), async () => { if (local) await g.save(); g.opts.onExit(); }));
    body.appendChild(list);
    body.appendChild(h('div', { class: 'muted small' }, `${g.ctx.state.meta.name} · seed ${g.ctx.state.meta.seed} · ${t(`diff.${g.ctx.state.meta.settings.difficulty}`)}`));
  },
};

function row(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'set-row' }, h('span', null, label), control);
}

export const settingsPanel: PanelDef = {
  title: () => t('panel.settings'),
  render(body, pc) {
    const g = pc.game;
    const s = g.opts.settings;
    const save = (patch: Partial<ClientSettings>) => {
      Object.assign(s, patch);
      storeSettings(s);
      if (patch.volume !== undefined) g.opts.audio.setVolume(s.volume);
      if (patch.lang) setLang(s.lang);
      if (patch.uiScale !== undefined) document.documentElement.style.setProperty('--ui-scale', String(s.uiScale));
      document.body.classList.toggle('colorblind', s.colorblind);
      pc.invalidate();
    };
    const range = (value: number, min: number, max: number, step: number, on: (v: number) => void) =>
      h('input', { type: 'range', min, max, step, value, onchange: (e: Event) => on(Number((e.target as HTMLInputElement).value)) });
    const check = (value: boolean, on: (v: boolean) => void) => h('input', { type: 'checkbox', checked: value, onchange: (e: Event) => on((e.target as HTMLInputElement).checked) });
    const select = <T extends string>(value: T, opts: Array<[T, string]>, on: (v: T) => void) =>
      h('select', { onchange: (e: Event) => on((e.target as HTMLSelectElement).value as T) }, ...opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
    body.append(
      row(t('settings.language'), select(getLang(), [['ko', '한국어'], ['en', 'English']], (v) => save({ lang: v }))),
      row(`${t('settings.volume')} (${Math.round(s.volume * 100)}%)`, range(s.volume, 0, 1, 0.05, (v) => save({ volume: v }))),
      row(`${t('settings.sensitivity')} (${s.sensitivity.toFixed(2)})`, range(s.sensitivity, 0.2, 3, 0.05, (v) => save({ sensitivity: v }))),
      row(t('settings.invertY'), check(s.invertY, (v) => save({ invertY: v }))),
      row(`${t('settings.renderDistance')} (${s.renderDistance} m)`, range(s.renderDistance, 80, 400, 10, (v) => save({ renderDistance: v }))),
      row(`${t('settings.quality')} ${t('settings.restart')}`, select(s.quality, [['low', t('q.low')], ['medium', t('q.medium')], ['high', t('q.high')]], (v) => save({ quality: v }))),
      row(`${t('settings.shadows')} ${t('settings.restart')}`, check(s.shadows, (v) => save({ shadows: v }))),
      row(`${t('settings.uiScale')} (${s.uiScale.toFixed(2)})`, range(s.uiScale, 0.75, 1.5, 0.05, (v) => save({ uiScale: v }))),
      row(t('settings.colorblind'), check(s.colorblind, (v) => save({ colorblind: v }))),
      row(t('settings.reduceMotion'), check(s.reduceMotion, (v) => save({ reduceMotion: v }))),
      row(`${t('settings.autosave')} (${s.autosaveMin} min)`, range(s.autosaveMin, 1, 15, 1, (v) => save({ autosaveMin: v }))),
    );
  },
};

export const helpPanel: PanelDef = {
  title: () => t('panel.help'),
  wide: true,
  render(body) {
    const keys: Array<[string, string]> = [
      ['W A S D', t('key.move')], ['Shift', t('key.run')], ['Space', t('key.jump')], ['C / Ctrl', t('key.crouch')],
      ['🖱 / E', t('key.interact')], ['F', t('key.secondary')], ['R', t('key.repairRotate')], ['G', t('key.dismantle')], ['Q', t('key.cancel')],
      ['🖱 L', t('key.attack')], ['🖱 R', t('key.block')], ['X', t('key.dodge')],
      ['1–8', t('key.hotbar')], ['I / Tab', t('panel.inventory')], ['J', t('panel.crafting')], ['B', t('panel.build')], ['K', t('panel.character')],
      ['T', t('panel.research')], ['M', t('panel.map')], ['L', t('panel.history')], ['H', t('panel.help')], ['V', t('key.camera')], ['F3', t('panel.diagnostics')], ['F1', t('key.hideHud')], ['Esc', t('panel.menu')],
    ];
    body.append(
      h('div', { class: 'help-layout' },
        h('table', { class: 'keys' }, ...keys.map(([k, v]) => h('tr', null, h('td', null, h('kbd', null, k)), h('td', null, v)))),
        h('div', { class: 'guide' },
          h('h4', null, t('help.startTitle')), h('p', null, t('help.start')),
          h('h4', null, t('help.loopTitle')), h('p', null, t('help.loop')),
          h('h4', null, t('help.combatTitle')), h('p', null, t('help.combat')),
          h('h4', null, t('help.connectTitle')), h('p', null, t('help.connect')))));
  },
};
