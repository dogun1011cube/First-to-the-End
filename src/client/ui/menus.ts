/**
 * Out-of-game screens drawn over the live title demo world: title, new world (name, seed, size,
 * difficulty preset, advanced survival/enemy settings), character creation (name, background,
 * attribute allocation, appearance with an animated preview), world list (play, export, delete,
 * import, damaged-save warnings), mods (install from a file, turn on/off, remove), settings,
 * controls and about. Also the in-game pause menu and a confirm dialog.
 */
import type { ContentDB, LoadReport } from '../../sim/content/loader';
import type { ModPack } from '../../sim/content/types';
import { modSize, parseModPack, tryMod } from '../../sim/content/modfile';
import { modsKey } from '../../sim/world/genhost';
import exampleMod from '../../../content/examples/bluebells.json';
import { enabledPacks, loadInstalledMods, saveInstalledMods, type InstalledMod } from '../storage/mods';
import type { ClientSettings } from '../settings';
import type { SaveStore, WorldMeta } from '../storage/saves';
import type { CreateWorldOptions } from '../../sim/world/create';
import { SETTINGS_PRESETS } from '../../sim/world/create';
import type { CreatePlayerInput } from '../../sim/actor/player';
import { CREATION_POINTS, CREATION_MAX } from '../../sim/actor/player';
import { ATTRIBUTES, type AttrId } from '../../sim/content/types';
import { SAVE_VERSION } from '../../sim/state';
import { paintPlayer, PF, PLAYER_FW, PLAYER_FH, type Appearance } from '../art/sprites';
import { bufToCanvas } from '../render/art';
import { iconUrl } from '../render/art';
import { t, L, setLang } from '../i18n';
import { h, clear, append, download, pickFile } from './dom';
import { button } from './widgets';
import { itemName, fmt, escapeHtml, planetName } from './format';
import { audio } from '../audio';
import { knownServer, loadNetPrefs, serverUrl } from '../storage/net';

export interface MenuHost {
  content: ContentDB;
  settings: ClientSettings;
  store: SaveStore | null;
  version: string;
  /** Mods the content was loaded with at start, and the loader's report on them. */
  modPacks: ModPack[];
  modReport: LoadReport;
  show(screen: HTMLElement): void;
  title(): void;
  startNew(world: CreateWorldOptions, char: CreatePlayerInput): Promise<void>;
  play(id: string): Promise<void>;
  /** Join a multiplayer server (null: the character this browser played there before). */
  join(address: string, char: CreatePlayerInput | null): Promise<void>;
  applySettings(): void;
  toast(text: string, kind?: 'info' | 'good' | 'warn' | 'bad'): void;
}

const SKINS = ['#f2d0b0', '#e8b890', '#d09a70', '#b07850', '#8a5a3a', '#5e3c26'];
const HAIRS = ['#2a1e16', '#5a3a22', '#8a5a2a', '#c89a50', '#e8d090', '#b0402a', '#d0d0d8', '#3a4a8a', '#4a8a4a'];
const OUTFITS = ['#3e6ea8', '#a84040', '#4a8a4a', '#8a6a3a', '#6a4a8a', '#c8a040', '#3a3a44', '#d07040', '#40a0a0'];
/** Belt and collar (also the hat's colour). */
const TRIMS = ['#c8a040', '#8a5a2a', '#3a2a1c', '#d0d0d8', '#a84040', '#40a0a0', '#e8d090'];

function screen(cls: string, ...children: Array<HTMLElement | null>): HTMLElement {
  return h('div', { class: `screen ${cls}` }, h('div.screen-card', null, ...children));
}

function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  const parts = [h('span.field-label', null, label), input, hint ? h('span.field-hint', null, hint) : null];
  // A <label> names the one control inside it; a group of buttons gets a named group instead
  // (otherwise every button in it would be announced with the whole label's text).
  const single = input instanceof HTMLInputElement || input instanceof HTMLSelectElement || input instanceof HTMLTextAreaElement;
  return single ? h('label.field', null, ...parts) : h('div.field', { role: 'group', 'aria-label': label }, ...parts);
}

function randomSeed(): string {
  const words = ['amber', 'basalt', 'cedar', 'dawn', 'ember', 'fjord', 'glacier', 'harbor', 'iris', 'juniper', 'kelp', 'lumen', 'mesa', 'nadir', 'onyx', 'pine', 'quartz', 'river', 'sable', 'tundra', 'umber', 'vale', 'willow', 'zenith'];
  const w = () => words[Math.floor(Math.random() * words.length)]!;
  return `${w()}-${w()}-${Math.floor(Math.random() * 9000 + 1000)}`;
}

export function confirmDialog(text: string, yes: string, onYes: () => void, danger = true): HTMLElement {
  const overlay = h('div.modal');
  const close = () => overlay.remove();
  overlay.appendChild(h('div.modal-card', null,
    h('div.modal-text', null, text),
    h('div.row.end', null, button(t('common.cancel'), close), button(yes, () => { close(); onYes(); }, danger ? 'danger' : 'primary')),
  ));
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  document.body.appendChild(overlay);
  return overlay;
}

// ───────────────────────── title ─────────────────────────

export async function titleScreen(host: MenuHost): Promise<HTMLElement> {
  const metas = host.store ? await host.store.list().catch(() => [] as WorldMeta[]) : [];
  const last = metas.find((m) => m.id === host.settings.lastWorld && !m.damaged) ?? metas.find((m) => !m.damaged);
  const menu = h('div.title-menu');
  if (last) menu.appendChild(button(`${t('title.continue')} — ${last.name}`, () => void host.play(last.id), 'primary big'));
  menu.append(
    button(t('title.new'), () => host.show(newWorldScreen(host)), last ? 'big' : 'primary big'),
    button(t('title.load'), () => void loadScreen(host).then((s) => host.show(s)), 'big'),
    button(t('title.join'), () => host.show(joinScreen(host)), 'big'),
    button(t('title.settings'), () => host.show(settingsScreen(host, () => host.title())), 'big'),
    button(host.modPacks.length ? `${t('title.mods')} (${host.modPacks.length})` : t('title.mods'), () => host.show(modsScreen(host)), 'big'),
    button(t('title.help'), () => host.show(helpScreen(() => host.title())), 'big'),
    button(t('title.credits'), () => host.show(aboutScreen(host)), 'big'),
  );
  const s = h('div.screen.title', null,
    h('div.title-logo', null, h('div.logo-main', null, t('game.title')), h('div.logo-sub', null, t('game.subtitle'))),
    menu,
    h('div.title-foot', null, t('title.version', { v: host.version, s: SAVE_VERSION }), host.store ? null : h('span.warn', null, ` · ${t('title.noStorage')}`)),
  );
  return s;
}

function aboutScreen(host: MenuHost): HTMLElement {
  return screen('about',
    h('h2', null, t('title.credits')),
    h('p', null, t('about.p1')),
    h('p', null, t('about.p2')),
    h('p.dim', null, t('about.p3')),
    h('div.row.end', null, button(t('title.back'), () => host.title())),
  );
}

// ───────────────────────── new world ─────────────────────────

export function newWorldScreen(host: MenuHost): HTMLElement {
  const name = h('input#nw-name', { type: 'text', maxLength: 32, value: t('world.defaultName') });
  const seed = h('input#nw-seed', { type: 'text', maxLength: 64, value: randomSeed() });
  let size: CreateWorldOptions['size'] = 'medium';
  let preset = 'standard';
  const sizes = h('div.choice-row');
  const sizeBtns: HTMLButtonElement[] = [];
  for (const s of ['small', 'medium', 'large', 'huge'] as const) {
    const b = h('button', { class: `choice ${s === size ? 'on' : ''}`, onclick: () => { size = s; sizeBtns.forEach((x) => x.classList.toggle('on', x === b)); } }, t(`world.size.${s}`));
    sizeBtns.push(b);
    sizes.appendChild(b);
  }
  const presets = h('div.preset-grid');
  const presetBtns: HTMLElement[] = [];
  // Advanced overrides start from the preset and follow it until edited.
  const adv = {
    hunger: h('input', { type: 'range', min: 0, max: 2, step: 0.1 }),
    thirst: h('input', { type: 'range', min: 0, max: 2, step: 0.1 }),
    temperature: h('input', { type: 'range', min: 0, max: 2, step: 0.1 }),
    enemies: h('input', { type: 'checkbox' }),
    density: h('input', { type: 'range', min: 0, max: 2, step: 0.1 }),
    aggression: h('input', { type: 'range', min: 0, max: 2, step: 0.1 }),
    timeScale: h('input', { type: 'range', min: 0.5, max: 3, step: 0.25 }),
  };
  const outs: Record<string, HTMLElement> = {};
  const syncOut = () => { for (const [k, el] of Object.entries(adv)) if (outs[k]) outs[k]!.textContent = el.type === 'checkbox' ? (el.checked ? t('common.on') : t('common.off')) : `×${Number(el.value).toFixed(2).replace(/\.?0+$/, '')}`; };
  const loadPreset = (p: string) => {
    const s = SETTINGS_PRESETS[p] ?? SETTINGS_PRESETS.standard!;
    adv.hunger.value = String(s.survival.hungerRate); adv.thirst.value = String(s.survival.thirstRate); adv.temperature.value = String(s.survival.temperature);
    adv.enemies.checked = s.enemies.enabled; adv.density.value = String(s.enemies.density); adv.aggression.value = String(s.enemies.aggression); adv.timeScale.value = String(s.timeScale);
    syncOut();
  };
  for (const p of ['relaxed', 'standard', 'hardcore', 'peaceful', 'creative']) {
    const card = h('button', { class: `preset ${p === preset ? 'on' : ''}`, onclick: () => { preset = p; presetBtns.forEach((x) => x.classList.toggle('on', x === card)); loadPreset(p); } },
      h('div.preset-name', null, t(`preset.${p}`)), h('div.preset-desc', null, t(`preset.${p}.d`)));
    presetBtns.push(card);
    presets.appendChild(card);
  }
  const advBox = h('details.advanced', null, h('summary', null, t('world.advanced')));
  const advRow = (label: string, key: keyof typeof adv) => {
    outs[key] = h('span.out');
    adv[key].addEventListener('input', syncOut);
    return h('div.adv-row', null, h('span', null, label), adv[key], outs[key]!);
  };
  advBox.append(advRow(t('world.hunger'), 'hunger'), advRow(t('world.thirst'), 'thirst'), advRow(t('world.temperature'), 'temperature'), advRow(t('world.enemies'), 'enemies'), advRow(t('world.enemyDensity'), 'density'), advRow(t('world.aggression'), 'aggression'), advRow(t('world.timeScale'), 'timeScale'));
  loadPreset(preset);
  const next = () => {
    const base = SETTINGS_PRESETS[preset] ?? SETTINGS_PRESETS.standard!;
    const survivalOn = base.survival.enabled || Number(adv.hunger.value) + Number(adv.thirst.value) + Number(adv.temperature.value) > 0;
    const opts: CreateWorldOptions = {
      name: name.value.trim() || t('world.defaultName'),
      seed: seed.value.trim() || randomSeed(),
      size,
      preset,
      settings: {
        survival: { enabled: survivalOn, hungerRate: Number(adv.hunger.value), thirstRate: Number(adv.thirst.value), temperature: Number(adv.temperature.value) },
        enemies: { enabled: adv.enemies.checked, density: Number(adv.density.value), aggression: Number(adv.aggression.value) },
        timeScale: Number(adv.timeScale.value),
      },
    };
    host.show(characterScreen(host, opts));
  };
  return screen('newworld',
    h('h2', null, t('title.new')),
    field(t('world.name'), name),
    field(t('world.seed'), h('div.row', null, seed, button(t('world.random'), () => (seed.value = randomSeed()), 'small')), t('world.seedHint')),
    field(t('world.size'), sizes, t('world.sizeHint')),
    field(t('world.preset'), presets),
    advBox,
    h('div.row.end', null, button(t('title.back'), () => host.title()), button(t('title.next'), next, 'primary')),
  );
}

// ───────────────────────── character creation ─────────────────────────

/** How the character screen ends: a new world (default) or joining a server. */
export interface CharacterFlow {
  start(char: CreatePlayerInput): Promise<void>;
  back(): void;
}

export function characterScreen(host: MenuHost, world: CreateWorldOptions | null, flow?: CharacterFlow): HTMLElement {
  const content = host.content;
  const name = h('input#cc-name', { type: 'text', maxLength: 24, value: t('char.defaultName') });
  const backgrounds = content.list('backgrounds');
  let bgId = backgrounds.find((b) => b.id === 'survivor')?.id ?? backgrounds[0]?.id ?? '';
  const ap: Appearance = { body: 0, skin: SKINS[1]!, hair: HAIRS[1]!, outfit: OUTFITS[0]!, hairStyle: 0, beard: 0, hat: 0, trim: TRIMS[0]!, hatColor: TRIMS[0]! };
  const alloc: Partial<Record<AttrId, number>> = {};
  // Preview canvas (animated walk cycle).
  const preview = h('canvas.char-preview', { width: PLAYER_FW * 6, height: PLAYER_FH * 6 });
  let sheet = bufToCanvas(paintPlayer(ap));
  let frame = 0;
  const drawPreview = () => {
    const g = preview.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, preview.width, preview.height);
    const f = PF.walk0 + (frame % PF.walkN);
    g.drawImage(sheet, f * PLAYER_FW, 0, PLAYER_FW, PLAYER_FH, 0, 0, preview.width, preview.height);
  };
  const timer = window.setInterval(() => {
    if (!preview.isConnected) { window.clearInterval(timer); return; }
    frame++;
    drawPreview();
  }, 120);
  const repaint = () => { sheet = bufToCanvas(paintPlayer(ap)); drawPreview(); };
  const swatches = (list: string[], key: 'skin' | 'hair' | 'outfit' | 'trim') => {
    const row = h('div.swatches');
    for (const c of list) {
      const b = h('button', { class: `swatch ${ap[key] === c ? 'on' : ''}`, style: `background:${c}`, onclick: () => { ap[key] = c; if (key === 'trim') ap.hatColor = c; row.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x === b)); repaint(); } });
      row.appendChild(b);
    }
    return row;
  };
  const select = (key: 'hairStyle' | 'body' | 'beard' | 'hat', count: number, label: string) => h('select', { onchange: (e: Event) => { ap[key] = Number((e.target as HTMLSelectElement).value); repaint(); } },
    ...Array.from({ length: count }, (_, i) => h('option', { value: i }, t(`${label}.${i}`))));
  const styleSel = select('hairStyle', 7, 'hair');
  const bodySel = select('body', 4, 'body');
  const heightSel = h('select', { onchange: (e: Event) => { const v = Number((e.target as HTMLSelectElement).value); if (v) ap.height = v; else delete ap.height; repaint(); } },
    ...[[-1, 'short'], [0, 'mid'], [1, 'tall']].map(([v, k]) => h('option', { value: v, ...(v === 0 ? { selected: true } : {}) }, t(`height.${k}`))));
  const beardSel = select('beard', 4, 'beard');
  const hatSel = select('hat', 5, 'hat');
  const appearanceBox = h('div.appearance', null,
    field(t('char.skin'), swatches(SKINS, 'skin')), field(t('char.hair'), swatches(HAIRS, 'hair')), field(t('char.outfit'), swatches(OUTFITS, 'outfit')),
    field(t('char.trim'), swatches(TRIMS, 'trim')),
    h('div.row', null, field(t('char.hairStyle'), styleSel), field(t('char.beard'), beardSel)),
    h('div.row', null, field(t('char.body'), bodySel), field(t('char.height'), heightSel)),
    h('div.row', null, field(t('char.hat'), hatSel)),
  );
  // Background list + details.
  const bgList = h('div.bg-list');
  const bgInfo = h('div.bg-info');
  const attrBox = h('div.attr-alloc');
  const spent = () => Object.values(alloc).reduce((a, b) => a + (b ?? 0), 0);
  const renderAttrs = () => {
    clear(attrBox);
    const bg = content.maps.backgrounds.get(bgId);
    attrBox.appendChild(h('div.section-title', null, t('char.allocate', { n: CREATION_POINTS - spent() })));
    for (const a of ATTRIBUTES) {
      const def = content.maps.attributes.get(a);
      const base = (def?.base ?? 5) + (bg?.attributes[a] ?? 0);
      const extra = alloc[a] ?? 0;
      const minus = button('−', () => { alloc[a] = Math.max(0, extra - 1); renderAttrs(); }, 'small');
      const plus = button('+', () => { alloc[a] = extra + 1; renderAttrs(); }, 'small');
      minus.disabled = extra <= 0;
      plus.disabled = spent() >= CREATION_POINTS || (def?.base ?? 5) + extra >= CREATION_MAX;
      attrBox.appendChild(h('div.kv', { 'data-tip': def?.desc ? L(def.desc) : '' }, h('span', null, def ? L(def.name, a) : a), minus, h('span.v', null, String(base + extra), extra ? h('span.good', null, ` +${extra}`) : null), plus));
    }
  };
  const renderBg = () => {
    clear(bgList);
    for (const b of backgrounds) {
      bgList.appendChild(h('button', { class: `bg ${b.id === bgId ? 'on' : ''}`, onclick: () => { bgId = b.id; renderBg(); renderAttrs(); } }, L(b.name, b.id)));
    }
    const bg = content.maps.backgrounds.get(bgId);
    clear(bgInfo);
    if (!bg) return;
    const bonuses = Object.entries(bg.attributes).filter(([, v]) => v).map(([a, v]) => `${L(content.maps.attributes.get(a as AttrId)?.name, a)} ${v! > 0 ? '+' : ''}${v}`).join(', ');
    const items = h('div.start-items');
    for (const it of bg.items) items.appendChild(h('span.chip-item', { 'data-tip': itemName(content, it.item) }, h('img.icon', { src: iconUrl(it.item), alt: '' }), it.count > 1 ? `×${it.count}` : ''));
    append(bgInfo,
      h('div.bg-name', null, L(bg.name, bg.id)),
      bg.desc ? h('div.dim', null, L(bg.desc)) : null,
      bonuses ? h('div', null, `${t('char.attrs')}: ${bonuses}`) : null,
      h('div.section-title', null, t('char.startItems')), items,
      bg.wallet ? h('div.dim', null, t('inv.wallet', { n: fmt(bg.wallet) })) : null,
    );
  };
  renderBg();
  renderAttrs();
  const startBtn = button(t('title.start'), () => {
    const nm = name.value.trim();
    if (!nm || nm.length > 24 || /[<>{}]/.test(nm)) { host.toast(t('err.invalid_name'), 'warn'); name.focus(); return; }
    startBtn.disabled = true;
    startBtn.textContent = t('title.generating');
    audio.unlock();
    const char: CreatePlayerInput = { name: nm, background: bgId, allocation: alloc, appearance: { ...ap }, mode: world?.preset === 'creative' ? 'creative' : 'survival' };
    void (flow ? flow.start(char) : world ? host.startNew(world, char) : Promise.resolve())
      .catch((e: Error) => { host.toast(t('load.failed', { err: e.message }), 'bad'); startBtn.disabled = false; startBtn.textContent = t('title.start'); });
  }, 'primary');
  repaint();
  return screen('character',
    h('h2', null, t('char.title')),
    h('div.char-create', null,
      h('div.char-left', null, preview, button(t('char.randomize'), randomizeInPlace, 'small'), field(t('char.name'), name), appearanceBox),
      h('div.char-mid', null, h('div.section-title', null, t('char.background')), bgList, bgInfo),
      h('div.char-right', null, attrBox),
    ),
    h('div.row.end', null, button(t('title.back'), () => (flow ? flow.back() : host.show(newWorldScreen(host)))), startBtn),
  );

  function randomizeInPlace(): void {
    const pick = <T,>(l: T[]) => l[Math.floor(Math.random() * l.length)]!;
    ap.skin = pick(SKINS); ap.hair = pick(HAIRS); ap.outfit = pick(OUTFITS); ap.hairStyle = Math.floor(Math.random() * 7); ap.body = Math.floor(Math.random() * 4);
    const hr = Math.random(); if (hr < 0.25) ap.height = -1; else if (hr > 0.75) ap.height = 1; else delete ap.height;
    ap.beard = Math.random() < 0.3 ? 1 + Math.floor(Math.random() * 3) : 0;
    ap.hat = Math.random() < 0.4 ? 1 + Math.floor(Math.random() * 4) : 0;
    ap.trim = ap.hatColor = pick(TRIMS);
    styleSel.value = String(ap.hairStyle);
    bodySel.value = String(ap.body);
    (heightSel as HTMLSelectElement).value = String(ap.height ?? 0);
    beardSel.value = String(ap.beard);
    hatSel.value = String(ap.hat);
    const rows = [['skin', SKINS], ['hair', HAIRS], ['outfit', OUTFITS], ['trim', TRIMS]] as const;
    for (const [i, [key, list]] of rows.entries()) {
      const row = appearanceBox.querySelectorAll('.swatches')[i];
      row?.querySelectorAll('.swatch').forEach((x, i) => x.classList.toggle('on', list[i] === ap[key]));
    }
    repaint();
  }
}

// ───────────────────────── join a server ─────────────────────────

export function joinScreen(host: MenuHost): HTMLElement {
  const prefs = loadNetPrefs();
  const addr = h('input#join-addr', { type: 'text', maxLength: 120, value: prefs.last || 'localhost:8787', placeholder: 'localhost:8787', spellcheck: false }) as HTMLInputElement;
  const known = h('div.dim.join-known');
  const refresh = () => { known.textContent = knownServer(serverUrl(addr.value)) ? t('join.known') : t('join.new'); };
  addr.addEventListener('input', refresh);
  refresh();
  const go = () => {
    const address = addr.value.trim();
    if (!address) { addr.focus(); return; }
    if (knownServer(serverUrl(address))) { void host.join(address, null); return; }
    host.show(characterScreen(host, null, { start: (c) => host.join(address, c), back: () => host.show(joinScreen(host)) }));
  };
  addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return screen('join',
    h('h2', null, t('join.title')),
    h('p.dim', null, t('join.help')),
    field(t('join.address'), addr),
    known,
    h('pre.join-cmd', null, 'npm run server -- --world my-world.json'),
    h('p.dim', null, t('join.host')),
    h('div.row.end', null, button(t('title.back'), () => host.title()), button(t('join.connect'), go, 'primary')),
  );
}

// ───────────────────────── load ─────────────────────────

export async function loadScreen(host: MenuHost): Promise<HTMLElement> {
  const list = h('div.world-list');
  const render = async () => {
    clear(list);
    const metas = host.store ? await host.store.list() : [];
    metas.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    if (!metas.length) list.appendChild(h('div.empty-note', null, t('title.noSaves')));
    for (const m of metas) {
      const saved = new Date(m.savedAt);
      const row = h('div', { class: `world ${m.damaged ? 'damaged' : ''}` },
        h('div.world-main', null,
          h('div.world-name', null, m.name),
          h('div.dim', null, [m.playerName, t('load.day', { d: m.day }), t(`preset.${m.preset}`), m.location ? t('load.away', { planet: planetName(host.content, m.location) }) : '', `${m.size}`, t('load.saved', { t: saved.toLocaleString() }), t('load.size', { kb: fmt(m.bytes / 1024, 0) })].filter(Boolean).join(' · ')),
          m.damaged ? h('div.warn', { html: escapeHtml(t('load.damaged', { err: m.damaged })) }) : null,
        ),
        h('div.world-actions', null,
          (() => { const b = button(t('load.play'), () => void host.play(m.id), 'primary'); b.disabled = !!m.damaged; return b; })(),
          button(t('load.export'), () => void host.store!.export(m.id).then((txt) => download(`${m.name.replace(/[^\w가-힣-]+/g, '_')}.ftte.json`, txt))),
          button(t('load.delete'), () => confirmDialog(t('load.confirmDelete', { name: m.name }), t('load.delete'), () => void host.store!.delete(m.id).then(render)), 'danger'),
        ),
      );
      list.appendChild(row);
    }
  };
  await render();
  const importBtn = button(t('load.import'), async () => {
    const text = await pickFile();
    if (!text || !host.store) return;
    const r = await host.store.import(text, host.content);
    if (r.ok) { host.toast(t('load.imported'), 'good'); await render(); }
    else host.toast(t('load.importFailed', { err: r.error }), 'bad');
  });
  importBtn.disabled = !host.store;
  return screen('load',
    h('h2', null, t('load.title')),
    list,
    h('div.row.end', null, importBtn, button(t('title.back'), () => host.title())),
  );
}

// ───────────────────────── mods ─────────────────────────

function examplePack(): ModPack {
  return JSON.parse(JSON.stringify(exampleMod)) as ModPack;
}

export function modsScreen(host: MenuHost): HTMLElement {
  let list: InstalledMod[] = loadInstalledMods();
  const body = h('div.mod-list');
  const note = h('div.mod-note');
  const applyBtn = button(t('mods.apply'), () => location.reload(), 'primary');
  const render = () => {
    clear(body);
    if (!list.length) body.appendChild(h('div.empty-note', null, t('mods.none')));
    for (const m of list) {
      const man = m.pack.manifest;
      const rejected = host.modReport.rejected.find((r) => r.id === man.id);
      const running = host.modPacks.some((p) => p.manifest.id === man.id);
      const loaded = running && host.modReport.loaded.some((l) => l.id === man.id);
      let status: HTMLElement;
      if (m.enabled && running && rejected) status = h('span.chip.bad', { title: rejected.errors.slice(0, 5).join('\n') }, t('mods.rejected'));
      else if (m.enabled && loaded) status = h('span.chip.good', null, t('mods.loaded'));
      else if (m.enabled !== running) status = h('span.chip.warn', null, t('mods.pending'));
      else status = h('span.chip', null, t('common.off'));
      const toggle = button(m.enabled ? t('mods.disable') : t('mods.enable'), () => {
        if (!m.enabled) {
          const errs = tryMod(m.pack, enabledPacks(list));
          if (errs.length) return host.toast(t('mods.invalid', { name: man.name, err: errs.slice(0, 2).join('; ') }), 'bad');
        }
        m.enabled = !m.enabled;
        persist();
      });
      body.appendChild(h('div.mod-row', null,
        h('div.mod-info', null,
          h('div.mod-name', null, man.name, h('span.dim', null, ` ${man.id} · v${man.version}`)),
          man.description ? h('div.mod-desc', null, man.description) : null,
          h('div.dim', null, [t('mods.size', { n: modSize(m.pack) }), man.author ? t('mods.author', { name: man.author }) : ''].filter(Boolean).join(' · ')),
        ),
        status,
        h('div.mod-actions', null,
          toggle,
          button(t('mods.remove'), () => confirmDialog(t('mods.removeConfirm', { name: man.name }), t('mods.remove'), () => { list = list.filter((x) => x !== m); persist(); }), 'danger'),
        ),
      ));
    }
    const pending = modsKey(enabledPacks(list)) !== modsKey(host.modPacks);
    applyBtn.hidden = !pending;
    note.textContent = pending ? t('mods.pendingNote') : '';
  };
  const persist = () => {
    if (!saveInstalledMods(list)) host.toast(t('mods.storageFull'), 'bad');
    render();
  };
  const install = (pack: ModPack) => {
    const errs = tryMod(pack, enabledPacks(list));
    if (errs.length) return host.toast(t('mods.invalid', { name: pack.manifest.name, err: errs.slice(0, 2).join('; ') }), 'bad');
    const old = list.find((x) => x.pack.manifest.id === pack.manifest.id);
    if (old) {
      old.pack = pack;
      old.enabled = true;
    } else list.push({ pack, enabled: true });
    host.toast(t(old ? 'mods.replaced' : 'mods.installed', { name: pack.manifest.name }), 'good');
    persist();
  };
  const importBtn = button(t('mods.import'), () => void pickFile('.json,application/json').then((text) => {
    if (text == null) return;
    const r = parseModPack(text);
    if ('error' in r) return host.toast(t('mods.badFile', { err: t(`mods.err.${r.error}`) }), 'bad');
    install(r.pack);
  }));
  const exampleBtn = button(t('mods.example'), () => install(examplePack()));
  render();
  return screen('mods-screen',
    h('h2', null, t('title.mods')),
    h('p.dim', null, t('mods.intro')),
    body,
    note,
    h('div.row.end', null, exampleBtn, importBtn, applyBtn, button(t('title.back'), () => host.title())),
  );
}

// ───────────────────────── settings / help ─────────────────────────

export function settingsView(host: Pick<MenuHost, 'settings' | 'applySettings'>, onBack: () => void): HTMLElement {
  const s = host.settings;
  const root = h('div.settings');
  const apply = () => host.applySettings();
  const toggle = (label: string, key: 'particles' | 'weatherFx' | 'screenShake' | 'lighting' | 'showFps') =>
    h('label.toggle', null, h('input', { type: 'checkbox', checked: s[key], onchange: (e: Event) => { s[key] = (e.target as HTMLInputElement).checked; apply(); } }), label);
  const lang = h('select', { onchange: (e: Event) => { s.lang = (e.target as HTMLSelectElement).value as 'ko' | 'en'; setLang(s.lang); apply(); } },
    h('option', { value: 'ko', selected: s.lang === 'ko' }, '한국어'), h('option', { value: 'en', selected: s.lang === 'en' }, 'English'));
  const zoom = h('select', { onchange: (e: Event) => { s.zoom = Number((e.target as HTMLSelectElement).value); apply(); } },
    h('option', { value: 0, selected: s.zoom === 0 }, t('settings.auto')), ...[1, 2, 3, 4, 5, 6, 7, 8].map((z) => h('option', { value: z, selected: s.zoom === z }, `×${z}`)));
  const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: s.volume, oninput: (e: Event) => { s.volume = Number((e.target as HTMLInputElement).value); apply(); } });
  const autosave = h('select', { onchange: (e: Event) => { s.autosaveMin = Number((e.target as HTMLSelectElement).value); apply(); } },
    ...[0, 1, 3, 5, 10].map((m) => h('option', { value: m, selected: s.autosaveMin === m }, m === 0 ? t('settings.autosaveOff') : t('settings.minutes', { n: m }))));
  const ui = h('select', { onchange: (e: Event) => { s.uiScale = Number((e.target as HTMLSelectElement).value); apply(); } },
    ...[0.8, 0.9, 1, 1.1, 1.25, 1.5].map((u) => h('option', { value: u, selected: s.uiScale === u }, `${Math.round(u * 100)}%`)));
  root.append(
    field(t('settings.language'), lang), field(t('settings.zoom'), zoom), field(t('settings.volume'), vol), field(t('settings.autosave'), autosave), field(t('settings.uiScale'), ui),
    h('div.toggles', null, toggle(t('settings.lighting'), 'lighting'), toggle(t('settings.particles'), 'particles'), toggle(t('settings.weatherFx'), 'weatherFx'), toggle(t('settings.screenShake'), 'screenShake'), toggle(t('settings.showFps'), 'showFps')),
    h('div.row.end', null, button(t('title.back'), onBack, 'primary')),
  );
  return root;
}

export function settingsScreen(host: MenuHost, onBack: () => void): HTMLElement {
  return screen('settings-screen', h('h2', null, t('title.settings')), settingsView(host, onBack));
}

export function helpView(): HTMLElement {
  return h('div.help', null, ...['help.move', 'help.use', 'help.items', 'help.system', 'help.build', 'help.plan', 'help.tips'].map((k) => h('p', null, t(k))));
}

export function helpScreen(onBack: () => void): HTMLElement {
  return screen('help-screen', h('h2', null, t('panel.help')), helpView(), h('div.row.end', null, button(t('title.back'), onBack, 'primary')));
}
