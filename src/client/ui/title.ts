/**
 * Title screen: continue, new world (world options + character creation), load/delete saves,
 * language. Creates or loads a GameState and hands a LocalAuthority to the caller.
 */
import { h, clear, button } from './dom';
import { t, L, setLang, getLang } from '../i18n';
import type { ContentDB } from '../../sim/content/loader';
import { createWorld } from '../../sim/world/create';
import { Simulation } from '../../sim/sim';
import { loadGame } from '../../sim/persistence';
import { CREATION_POINTS, CREATION_MAX, type CreatePlayerInput } from '../../sim/actor/player';
import { ATTRIBUTES, type AttrId } from '../../sim/content/types';
import { listSaves, readSave, deleteSave, storeSettings, type ClientSettings, type SaveMeta } from '../storage';
import { LocalAuthority, type Authority } from '../authority';
import type { WorldSettings } from '../../sim/state';

const SKINS = ['#f1d3b3', '#e0b48f', '#c68e63', '#9a6440', '#6b4128', '#3f2a1d'];
const HAIRS = ['#1d1a17', '#4a3020', '#8a5a2b', '#d2a65b', '#b8b8b8', '#a33b2b', '#3b5ba5'];
const OUTFITS = ['#3b6e8f', '#5b7f3a', '#8f3b3b', '#6b5b95', '#c08a2d', '#2f4f4f', '#7a7a7a'];

export interface TitleCallbacks {
  start(auth: Authority, slot: string): void;
}

function randomSeed(): string {
  const words = ['amber', 'basalt', 'cedar', 'dawn', 'ember', 'fjord', 'glacier', 'harbor', 'iris', 'juniper', 'kelp', 'lumen', 'meadow', 'nova', 'onyx', 'pine', 'quartz', 'river', 'sage', 'tundra'];
  const r = () => words[Math.floor(Math.random() * words.length)];
  return `${r()}-${r()}-${Math.floor(Math.random() * 1000)}`;
}

export class TitleScreen {
  readonly root: HTMLElement;
  private body: HTMLElement;

  constructor(container: HTMLElement, private content: ContentDB, private settings: ClientSettings, private cb: TitleCallbacks) {
    this.body = h('div', { class: 'title-body' });
    this.root = h('div', { class: 'title-screen' },
      h('div', { class: 'title-bg' }),
      h('div', { class: 'title-card' },
        h('h1', null, 'FIRST TO THE END'),
        h('div', { class: 'subtitle' }, t('title.subtitle')),
        this.body));
    container.appendChild(this.root);
    void this.main();
  }

  dispose(): void {
    this.root.remove();
  }

  private async main(): Promise<void> {
    const saves = await listSaves().catch(() => [] as SaveMeta[]);
    clear(this.body);
    const last = saves.find((s) => s.slot === this.settings.lastSlot) ?? saves[0];
    this.body.append(
      h('div', { class: 'menu-list' },
        last ? button(`${t('title.continue')} — ${last.name} (${t('hud.dayShort', { d: last.day + 1 })})`, () => void this.load(last.slot), { class: 'primary' }) : null,
        button(t('title.new'), () => this.newWorld(), { class: last ? '' : 'primary' }),
        button(`${t('title.load')} (${saves.length})`, () => void this.loadList(), { disabled: !saves.length }),
        h('div', { class: 'row lang' },
          button('한국어', () => { this.setLanguage('ko'); }, { class: `mini${getLang() === 'ko' ? ' on' : ''}` }),
          button('English', () => { this.setLanguage('en'); }, { class: `mini${getLang() === 'en' ? ' on' : ''}` }))),
      h('div', { class: 'muted small footer' }, t('title.footer')));
  }

  private setLanguage(l: 'ko' | 'en'): void {
    setLang(l);
    this.settings.lang = l;
    storeSettings(this.settings);
    (this.root.querySelector('.subtitle') as HTMLElement).textContent = t('title.subtitle');
    void this.main();
  }

  private newWorld(): void {
    clear(this.body);
    const form = {
      worldName: t('title.defaultWorld'),
      seed: randomSeed(),
      difficulty: 'normal' as WorldSettings['difficulty'],
      survival: true,
      creative: true,
      name: '',
      background: this.content.list('backgrounds')[0]?.id ?? 'survivor',
      allocation: Object.fromEntries(ATTRIBUTES.map((a) => [a, 0])) as Record<AttrId, number>,
      appearance: { body: 0.5, skin: SKINS[1]!, hair: HAIRS[1]!, outfit: OUTFITS[0]! },
    };
    const render = () => {
      clear(this.body);
      const spent = Object.values(form.allocation).reduce((a, b) => a + b, 0);
      const bg = this.content.maps.backgrounds.get(form.background);
      const input = (id: string, value: string, on: (v: string) => void, attrs: Record<string, unknown> = {}) =>
        h('input', { id, value, oninput: (e: Event) => on((e.target as HTMLInputElement).value), ...attrs });
      const world = h('div', { class: 'form-col' },
        h('h3', null, t('title.world')),
        h('label', null, t('title.worldName'), input('f-world', form.worldName, (v) => { form.worldName = v; }, { maxLength: 40 })),
        h('label', null, t('title.seed'), h('div', { class: 'row' }, input('f-seed', form.seed, (v) => { form.seed = v; }, { maxLength: 60 }), button('🎲', () => { form.seed = randomSeed(); render(); }, { class: 'mini' }))),
        h('label', null, t('title.difficulty'), h('div', { class: 'row' }, ...(['peaceful', 'easy', 'normal', 'hard'] as const).map((d) => button(t(`diff.${d}`), () => { form.difficulty = d; render(); }, { class: `mini${form.difficulty === d ? ' on' : ''}` })))),
        h('div', { class: 'muted small' }, t(`diffdesc.${form.difficulty}`)),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: form.survival, onchange: (e: Event) => { form.survival = (e.target as HTMLInputElement).checked; } }), ` ${t('title.survivalNeeds')}`),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: form.creative, onchange: (e: Event) => { form.creative = (e.target as HTMLInputElement).checked; } }), ` ${t('title.allowCreative')}`));
      const bgs = h('div', { class: 'bg-list' }, ...this.content.list('backgrounds').map((b) => h('div', { class: `bg-card${b.id === form.background ? ' sel' : ''}`, onclick: () => { form.background = b.id; render(); } },
        h('div', { class: 'nm' }, L(b.name)), h('div', { class: 'muted small' }, b.desc ? L(b.desc) : ''))));
      const attrs = h('div', { class: 'alloc' }, h('div', { class: 'muted' }, t('title.points', { n: CREATION_POINTS - spent })),
        ...ATTRIBUTES.map((a) => {
          const base = this.content.maps.attributes.get(a)?.base ?? 5;
          const bonus = (bg?.attributes as Partial<Record<AttrId, number>> | undefined)?.[a] ?? 0;
          const total = base + bonus + form.allocation[a];
          return h('div', { class: 'attr' },
            h('span', { class: 'nm' }, t(`attr.${a}`)),
            button('−', () => { if (form.allocation[a] > 0) { form.allocation[a]--; render(); } }, { class: 'mini', disabled: form.allocation[a] <= 0 }),
            h('span', { class: 'val' }, `${total}${bonus ? ` (+${bonus})` : ''}`),
            button('+', () => { if (spent < CREATION_POINTS && total < CREATION_MAX) { form.allocation[a]++; render(); } }, { class: 'mini', disabled: spent >= CREATION_POINTS || total >= CREATION_MAX }));
        }));
      const swatches = (list: string[], key: 'skin' | 'hair' | 'outfit') => h('div', { class: 'swatches' }, ...list.map((c) => h('span', { class: `sw${form.appearance[key] === c ? ' sel' : ''}`, style: { background: c }, onclick: () => { form.appearance[key] = c; render(); } })));
      const looks = h('div', null,
        h('div', { class: 'preview' }, h('div', { class: 'pv-head', style: { background: form.appearance.skin, borderTop: `8px solid ${form.appearance.hair}` } }), h('div', { class: 'pv-body', style: { background: form.appearance.outfit, transform: `scaleX(${0.85 + form.appearance.body * 0.3})` } })),
        h('label', null, t('title.skin'), swatches(SKINS, 'skin')),
        h('label', null, t('title.hair'), swatches(HAIRS, 'hair')),
        h('label', null, t('title.outfit'), swatches(OUTFITS, 'outfit')),
        h('label', null, t('title.build'), h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: form.appearance.body, onchange: (e: Event) => { form.appearance.body = Number((e.target as HTMLInputElement).value); render(); } })));
      const character = h('div', { class: 'form-col wide' },
        h('h3', null, t('title.character')),
        h('label', null, t('title.charName'), input('f-name', form.name, (v) => { form.name = v; }, { maxLength: 24, placeholder: t('title.namePlaceholder') })),
        h('label', null, t('title.background')), bgs,
        h('div', { class: 'two' }, attrs, looks));
      const err = h('div', { class: 'bad', id: 'f-error' });
      this.body.append(h('div', { class: 'new-world' }, world, character), err,
        h('div', { class: 'row end' }, button(t('title.back'), () => void this.main()), button(t('title.create'), () => {
          if (!form.name.trim()) { err.textContent = t('err.invalid_name'); return; }
          this.create(form);
        }, { class: 'primary', id: 'f-create' })));
    };
    render();
  }

  private create(form: { worldName: string; seed: string; difficulty: WorldSettings['difficulty']; survival: boolean; creative: boolean; name: string; background: string; allocation: Record<AttrId, number>; appearance: { body: number; skin: string; hair: string; outfit: string } }): void {
    clear(this.body);
    this.body.appendChild(h('div', { class: 'generating' }, t('title.generating')));
    // Yield a frame so the message paints before the synchronous generation.
    setTimeout(() => {
      const t0 = performance.now();
      const state = createWorld(this.content, {
        seed: form.seed.trim() || randomSeed(),
        name: form.worldName.trim() || t('title.defaultWorld'),
        settings: { difficulty: form.difficulty, creativeAllowed: form.creative, survival: { enabled: form.survival, hungerRate: 1, thirstRate: 1, temperature: 1 } },
      });
      const sim = new Simulation(state, this.content);
      const input: CreatePlayerInput = { name: form.name.trim(), background: form.background, allocation: form.allocation, appearance: form.appearance };
      const p = sim.addPlayer(input);
      console.info(`[world] generated "${state.meta.name}" seed=${state.meta.seed} in ${(performance.now() - t0).toFixed(0)} ms`);
      const slot = `world-${Date.now().toString(36)}`;
      this.settings.lastSlot = slot;
      storeSettings(this.settings);
      this.cb.start(new LocalAuthority(sim, p.id), slot);
    }, 30);
  }

  private async loadList(): Promise<void> {
    const saves = await listSaves();
    clear(this.body);
    const list = h('div', { class: 'save-list scroll' });
    for (const s of saves) {
      list.appendChild(h('div', { class: 'save' },
        h('div', null, h('div', { class: 'nm' }, s.name), h('div', { class: 'muted small' }, `${s.player ?? ''} · ${t('hud.dayShort', { d: s.day + 1 })} · ${new Date(s.savedAt).toLocaleString()} · ${(s.bytes / 1024).toFixed(0)} KB`)),
        h('div', { class: 'row' },
          button(t('title.load'), () => void this.load(s.slot), { class: 'mini primary' }),
          button('🗑', async () => { if (confirm(t('title.confirmDelete', { name: s.name }))) { await deleteSave(s.slot); void this.loadList(); } }, { class: 'mini' }))));
    }
    if (!saves.length) list.appendChild(h('div', { class: 'muted' }, t('title.noSaves')));
    this.body.append(list, h('div', { class: 'row end' }, button(t('title.back'), () => void this.main())));
  }

  private async load(slot: string): Promise<void> {
    clear(this.body);
    this.body.appendChild(h('div', { class: 'generating' }, t('title.loading')));
    const raw = await readSave(slot);
    const res = raw ? loadGame(raw, this.content) : { ok: false, error: 'missing', warnings: [] as string[] };
    if (!res.ok || !res.state) {
      clear(this.body);
      this.body.append(h('div', { class: 'bad' }, `${t('title.loadFailed')}: ${res.error}`), button(t('title.back'), () => void this.main()));
      return;
    }
    for (const w of res.warnings) console.warn('[load]', w);
    const sim = new Simulation(res.state, this.content);
    const pid = Object.keys(res.state.players)[0];
    if (!pid) {
      clear(this.body);
      this.body.append(h('div', { class: 'bad' }, t('title.loadFailed')), button(t('title.back'), () => void this.main()));
      return;
    }
    this.settings.lastSlot = slot;
    storeSettings(this.settings);
    this.cb.start(new LocalAuthority(sim, pid), slot);
  }
}
