/**
 * Crafting panel: searchable, filterable recipe list (category chips, "craftable now" toggle),
 * live material counts, station requirements with what is nearby, lock reasons (tech / skill /
 * level), and craft ×1 / ×5 / max.
 */
import { Panel, invSig, type UiHost } from './base';
import { h, clear } from '../dom';
import { button } from '../widgets';
import { bindItemTip } from '../tooltip';
import { t, L, hasKey } from '../../i18n';
import { errorText, fmt, itemName, techName, escapeHtml } from '../format';
import { nearbyStations, visibleRecipes, type RecipeStatus } from '../../../sim/actor/crafting';
import { iconUrl } from '../../render/art';
import type { RecipeDef } from '../../../sim/content/types';

export class CraftingPanel extends Panel {
  private search = '';
  private category = 'all';
  private onlyCraftable = false;
  private selected: string | null = null;
  private stationNames = new Map<string, string>();
  private listEl: HTMLElement | null = null;
  private searchEl: HTMLInputElement | null = null;

  constructor(host: UiHost) {
    super('crafting', t('panel.crafting'), host, 'wide');
    for (const o of this.content.list('objects')) {
      for (const f of o.functions ?? []) if (f.type === 'workstation') for (const tag of f.tags) if (!this.stationNames.has(tag)) this.stationNames.set(tag, L(o.name, o.id));
    }
    this.stationNames.set('water', t('craft.water'));
  }

  stationName(tag: string): string {
    return this.stationNames.get(tag) ?? tag;
  }

  private outputCategory(r: RecipeDef): string {
    const out = r.outputs[0];
    const def = out ? this.content.maps.items.get(out.item) : undefined;
    return def?.category ?? 'material';
  }

  protected signature(): string {
    const p = this.player;
    if (!p) return '';
    const st = [...nearbyStations(this.session.sim.ctx, p).tags].sort().join(',');
    return `${invSig(this.session.sim.state.inventories[p.inventoryId]?.slots)}|${st}|${this.search}|${this.category}|${this.onlyCraftable}|${this.selected}|${p.status.mode}|${p.progression.level}|${p.skills.unlocked.length}`;
  }

  protected override onOpen(): void {
    setTimeout(() => this.searchEl?.focus({ preventScroll: true }), 0);
  }

  private statusClass(s: RecipeStatus): string {
    if (s.lock) return 'locked';
    if (!s.stationOk) return 'nostation';
    if (!s.materialsOk) return 'nomats';
    return 'ok';
  }

  protected render(): void {
    const p = this.player;
    if (!p) return;
    const ctx = this.session.sim.ctx;
    const all = visibleRecipes(ctx, p);
    const near = nearbyStations(ctx, p).tags;
    const q = this.search.trim().toLowerCase();
    const cats = new Set<string>();
    for (const s of all) cats.add(this.outputCategory(s.recipe));
    const list = all.filter((s) => {
      if (this.category !== 'all' && this.outputCategory(s.recipe) !== this.category) return false;
      if (this.onlyCraftable && (s.lock || !s.stationOk || !s.materialsOk)) return false;
      if (q) {
        const names = [s.recipe.id, ...s.recipe.outputs.map((o) => itemName(this.content, o.item)), ...s.recipe.outputs.map((o) => o.item)];
        if (!names.some((n) => n.toLowerCase().includes(q))) return false;
      }
      return true;
    });
    const rank = (s: RecipeStatus) => (s.lock ? 3 : !s.stationOk ? 2 : !s.materialsOk ? 1 : 0);
    list.sort((a, b) => rank(a) - rank(b) || itemName(this.content, a.recipe.outputs[0]?.item ?? '').localeCompare(itemName(this.content, b.recipe.outputs[0]?.item ?? '')));
    // Keep the detail pane in step with the list: a selection the filters hide falls back to the first match.
    if (!this.selected || !list.some((s) => s.recipe.id === this.selected)) this.selected = list[0]?.recipe.id ?? null;

    // Rebuild everything except a focused search box (keeps the caret while typing).
    const hadFocus = document.activeElement === this.searchEl;
    const caret = this.searchEl?.selectionStart ?? null;
    clear(this.body);
    this.searchEl = h('input.search', { type: 'search', placeholder: t('craft.search'), value: this.search });
    this.searchEl.addEventListener('input', () => { this.search = this.searchEl!.value; this.invalidate(); this.update(0); });
    const chips = h('div.chips');
    for (const c of ['all', ...[...cats].sort()]) {
      chips.appendChild(h('button', { class: `chip ${c === this.category ? 'on' : ''}`, onclick: () => { this.category = c; this.invalidate(); this.update(0); } }, c === 'all' ? t('cat.all') : hasKey(`cat.${c}`) ? t(`cat.${c}`) : c));
    }
    const toggle = h('label.toggle', null, h('input', { type: 'checkbox', checked: this.onlyCraftable, onchange: (e: Event) => { this.onlyCraftable = (e.target as HTMLInputElement).checked; this.invalidate(); this.update(0); } }), t('craft.available'));
    this.listEl = h('div.recipe-list');
    if (!list.length) this.listEl.appendChild(h('div.empty-note', null, t('craft.none')));
    for (const s of list) {
      const out = s.recipe.outputs[0]!;
      const row = h('div', { class: `recipe ${this.statusClass(s)} ${s.recipe.id === this.selected ? 'sel' : ''}` },
        h('img.icon', { src: iconUrl(out.item), alt: '' }),
        h('span.rname', null, itemName(this.content, out.item)),
        out.count > 1 ? h('span.rcount', null, `×${out.count}`) : null,
        h('span.rins', null, ...s.recipe.inputs.slice(0, 3).map((i) => h('img', { src: iconUrl(i.item), alt: '' }))),
        s.maxCount > 0 && !s.lock && s.stationOk ? h('span.rmax', null, String(Math.min(s.maxCount, 999))) : null,
      );
      row.addEventListener('click', () => { this.selected = s.recipe.id; this.invalidate(); this.update(0); });
      row.addEventListener('dblclick', () => this.craft(s.recipe.id, 1));
      this.listEl.appendChild(row);
    }
    const sel = all.find((s) => s.recipe.id === this.selected);
    const detail = h('div.recipe-detail');
    if (sel) this.renderDetail(detail, sel, near);
    const nearList = [...near].map((tag) => this.stationName(tag));
    this.body.append(
      h('div.craft-top', null, this.searchEl, toggle),
      chips,
      h('div.craft-layout', null, this.listEl, detail),
      h('div.hint', null, nearList.length ? t('craft.nearby', { list: nearList.join(', ') }) : t('craft.noneNearby')),
    );
    if (hadFocus) {
      this.searchEl.focus({ preventScroll: true });
      if (caret !== null) this.searchEl.setSelectionRange(caret, caret);
    }
    this.listEl.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }

  private renderDetail(el: HTMLElement, s: RecipeStatus, near: Set<string>): void {
    const r = s.recipe;
    const p = this.player!;
    const inv = this.session.sim.state.inventories[p.inventoryId];
    const have = (item: string) => (inv?.slots ?? []).reduce((a, x) => a + (x?.item === item ? x.count : 0), 0);
    const out = r.outputs[0]!;
    const outDef = this.content.maps.items.get(out.item);
    const big = h('div.slot.big', null, h('img.icon', { src: iconUrl(out.item), alt: '' }), out.count > 1 ? h('span.count', null, String(out.count)) : null);
    bindItemTip(big, this.content, () => ({ item: out.item, count: out.count }));
    el.append(h('div.detail-head', null, big, h('div', null, h('div.detail-name', null, itemName(this.content, out.item)), outDef?.desc ? h('div.dim', null, L(outDef.desc)) : null)));
    el.appendChild(h('div.section-title', null, t('craft.inputs')));
    for (const i of r.inputs) {
      const n = have(i.item);
      const row = h('div', { class: `ingredient ${n >= i.count || p.status.mode === 'creative' ? 'ok' : 'miss'}` },
        h('img.icon', { src: iconUrl(i.item), alt: '' }), h('span', null, itemName(this.content, i.item)), h('span.need', null, `${Math.min(n, 9999)} / ${i.count}`));
      bindItemTip(row, this.content, () => ({ item: i.item, count: i.count }));
      el.appendChild(row);
    }
    if (r.outputs.length > 1 || r.byproducts?.length) {
      el.appendChild(h('div.section-title', null, t('craft.outputs')));
      for (const o of [...r.outputs.slice(1), ...(r.byproducts ?? [])]) {
        el.appendChild(h('div.ingredient.ok', null, h('img.icon', { src: iconUrl(o.item), alt: '' }), h('span', null, itemName(this.content, o.item)), h('span.need', null, `×${o.count}${o.chance && o.chance < 1 ? ` (${Math.round(o.chance * 100)}%)` : ''}`)));
      }
    }
    const info = h('div.detail-info');
    if (r.station) info.appendChild(h('div', { class: near.has(r.station) ? 'ok' : 'miss' }, near.has(r.station) ? t('craft.station', { s: this.stationName(r.station) }) : t('craft.needStation', { s: this.stationName(r.station) })));
    else info.appendChild(h('div.dim', null, t('craft.station', { s: t('craft.hand') })));
    info.appendChild(h('div.dim', null, t('craft.time', { s: fmt(r.time, 1) })));
    if (s.lock) {
      const [code, arg] = s.lock.split(':');
      let why = errorText(s.lock);
      if (code === 'need_tech' && arg) why = `${why} — ${techName(this.content, arg)}`;
      else if (code === 'need_skill' && arg) why = `${why} — ${L(this.content.maps.skills.get(arg)?.name, arg)}`;
      else if (code === 'need_level' && arg) why = `${why} — ${t('char.level', { n: arg })}`;
      info.appendChild(h('div.miss', { html: escapeHtml(t('craft.locked', { why })) }));
    }
    el.appendChild(info);
    const can = !s.lock && s.stationOk && s.materialsOk;
    const btns = h('div.row');
    const b1 = button(t('craft.make'), () => this.craft(r.id, 1), 'primary');
    const b5 = button(t('craft.makeN', { n: 5 }), () => this.craft(r.id, 5));
    const bm = button(`${t('craft.max')} (${Math.min(s.maxCount, 99)})`, () => this.craft(r.id, Math.min(s.maxCount, 99)));
    for (const b of [b1, b5, bm]) b.disabled = !can;
    b5.disabled = !can || s.maxCount < 5;
    btns.append(b1, b5, bm);
    el.appendChild(btns);
  }

  private craft(id: string, n: number): void {
    const r = this.cmd({ type: 'craft', recipe: id, count: Math.max(1, n) });
    if (!r.ok) this.host.toast(errorText(r.error ?? 'failed'), 'warn');
    this.invalidate();
  }
}
