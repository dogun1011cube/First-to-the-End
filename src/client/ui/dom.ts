/** Tiny DOM helpers (no framework): element builder, item icons and tooltips. */
import type { SimContext } from '../../sim/context';
import type { ItemStack } from '../../sim/state';
import { L, t, hasKey } from '../i18n';

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> & { class?: string; style?: string | Partial<CSSStyleDeclaration> };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'style') {
        if (typeof v === 'string') el.style.cssText = v;
        else Object.assign(el.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, '');
      else if (k in el && k !== 'list') (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, String(v));
    }
  }
  for (const c of children) append(el, c);
  return el;
}

function append(el: HTMLElement, c: Child | Child[]): void {
  if (c === null || c === undefined || c === false) return;
  if (Array.isArray(c)) { for (const x of c) append(el, x); return; }
  el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
}

export function clear(el: HTMLElement): HTMLElement {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function fmt(n: number, digits = 0): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function money(n: number): string {
  return `₵${fmt(n, n < 100 ? 2 : 0)}`;
}

const CATEGORY_MARK: Record<string, string> = {
  material: '', tool: 'T', weapon: 'W', armor: 'A', consumable: 'C', component: '', placeable: 'P',
  blueprint: 'B', quest: 'Q', container: '', fuel: 'F', seed: 'S', ammo: '', artifact: '★', data: 'D',
};

/** An item tile: colored square with an abbreviation, count, durability and freshness bars. */
export function itemIcon(ctx: SimContext, stack: ItemStack | null, opts: { size?: number; count?: boolean } = {}): HTMLElement {
  const size = opts.size ?? 44;
  const el = h('div', { class: 'icon', style: { width: `${size}px`, height: `${size}px` } });
  if (!stack) return el;
  const def = ctx.content.maps.items.get(stack.item);
  if (!def) { el.textContent = '?'; return el; }
  const name = L(def.name);
  const abbr = abbreviation(name);
  el.style.background = `linear-gradient(145deg, ${def.color}, ${shade(def.color, 0.55)})`;
  el.appendChild(h('span', { class: 'abbr', style: { color: luminance(def.color) > 0.55 ? '#1a1a1a' : '#f4f4f4', fontSize: `${Math.round(size * 0.32)}px` } }, abbr));
  const mark = CATEGORY_MARK[def.category];
  if (mark) el.appendChild(h('span', { class: 'mark' }, mark));
  if ((opts.count ?? true) && stack.count > 1) el.appendChild(h('span', { class: 'count' }, stack.count));
  if (def.durability && stack.inst?.durability !== undefined) {
    const f = Math.max(0, stack.inst.durability / def.durability);
    el.appendChild(h('span', { class: 'dura', style: { width: `${f * 100}%`, background: f > 0.5 ? '#6ee7a0' : f > 0.2 ? '#fbbf24' : '#f87171' } }));
  }
  if (def.perishable && stack.fresh !== undefined && stack.fresh < 0.999) {
    el.appendChild(h('span', { class: 'fresh', style: { height: `${stack.fresh * 100}%` } }));
  }
  if (stack.inst?.quality !== undefined && stack.inst.quality > 1.05) el.classList.add(stack.inst.quality > 1.5 ? 'q-high' : 'q-good');
  return el;
}

export function itemTooltip(ctx: SimContext, stack: ItemStack): string {
  const def = ctx.content.maps.items.get(stack.item);
  if (!def) return stack.item;
  const lines = [L(def.name)];
  if (def.desc) lines.push(L(def.desc));
  lines.push(`${t('inv.weight')}: ${fmt(def.weight * stack.count, 1)} kg · ${t('inv.value')}: ${money(def.value)}`);
  if (def.tool) lines.push(`${def.tool.type} T${def.tool.tier} · ×${def.tool.speed}`);
  if (def.weapon) lines.push(`⚔ ${Object.entries(def.weapon.damage).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  if (def.equip?.armor) lines.push(`⛨ ${Object.entries(def.equip.armor).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  if (def.consumable) lines.push(def.consumable.effects.map((e) => (e.type === 'vital' ? `${e.vital} ${e.amount > 0 ? '+' : ''}${e.amount}` : e.type === 'effect' ? `+${e.id}` : `-${e.ids.join(',')}`)).join(' · '));
  if (def.durability && stack.inst?.durability !== undefined) lines.push(`${t('inv.durability')}: ${Math.round(stack.inst.durability)}/${def.durability}`);
  if (stack.inst?.quality !== undefined) lines.push(`${t('inv.quality')}: ${stack.inst.quality.toFixed(2)}`);
  if (stack.fresh !== undefined) lines.push(`${t('inv.fresh')}: ${Math.round(stack.fresh * 100)}%`);
  return lines.join('\n');
}

function abbreviation(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  if (/[가-힣]/.test(name)) return name.replace(/\s+/g, '').slice(0, 2);
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export function shade(hex: string, f: number): string {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  const r = Math.round(((n >> 16) & 255) * f), g = Math.round(((n >> 8) & 255) * f), b = Math.round((n & 255) * f);
  return `rgb(${r},${g},${b})`;
}

function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

export function bar(value: number, max: number, color: string, label?: string): HTMLElement {
  const f = Math.max(0, Math.min(1, value / max));
  return h('div', { class: 'bar' }, h('div', { class: 'fill', style: { width: `${f * 100}%`, background: color } }), label ? h('span', null, label) : null);
}

export function button(label: string, onClick: () => void, opts: { disabled?: boolean; class?: string; title?: string; id?: string } = {}): HTMLButtonElement {
  return h('button', { class: opts.class ?? '', disabled: opts.disabled, title: opts.title, id: opts.id, onclick: (e: Event) => { e.stopPropagation(); onClick(); } }, label);
}

/** Turn content ids in notice parameters into localized names. */
export function localizeParams(ctx: SimContext, params: Record<string, string | number>): Record<string, string | number> {
const c = ctx.content;
  const out: Record<string, string | number> = { ...params };
  for (const [k, v] of Object.entries(params)) {
    if (typeof v !== 'string') continue;
    if ((k === 'item' || k === 'recipe') && c.maps.items.has(v)) out[k] = L(c.maps.items.get(v)!.name);
    else if (k === 'def' && c.maps.buildings.has(v)) out[k] = L(c.maps.buildings.get(v)!.name);
    else if (k === 'tech' && c.tech(v)) out[k] = L(c.tech(v)!.name);
    else if (k === 'skill' && c.skill(v)) out[k] = L(c.skill(v)!.name);
    else if (k === 'attr' && hasKey(`attr.${v}`)) out[k] = t(`attr.${v}`);
    else if (k === 'cause' && hasKey(`cause.${v}`)) out[k] = t(`cause.${v}`);
    else if (k === 'cause' && v.startsWith('creature:') && c.maps.species.has(v.slice(9))) out[k] = L(c.maps.species.get(v.slice(9))!.name);
    else if (k === 'species' && c.maps.species.has(v)) out[k] = L(c.maps.species.get(v)!.name);
    else if (k === 'id' && hasKey(`ach.${v}`)) out[k] = t(`ach.${v}`);
    else if (k === 'key') {
      const [kind, id] = v.split(':');
      if (kind === 'biome' && id && c.maps.biomes.has(id)) out[k] = L(c.maps.biomes.get(id)!.name);
      else if (kind === 'node' && id && c.maps.nodes.has(id)) out[k] = L(c.maps.nodes.get(id)!.name);
      else if (id && c.maps.items.has(id)) out[k] = L(c.maps.items.get(id)!.name);
    }
  }
  return out;
}

