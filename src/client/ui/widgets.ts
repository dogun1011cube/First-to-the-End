/** Shared UI widgets: item slots, vital bars, buttons. */
import type { ContentDB } from '../../sim/content/loader';
import type { ItemStack } from '../../sim/state';
import { iconUrl, bufToCanvas } from '../render/art';
import { paintUiIcon, UI_ICON_NAMES } from '../art/uiicons';
import { h, clear } from './dom';

const uiIconUrls = new Map<string, string>();

/** A HUD pixel icon (see art/uiicons.ts) as an <img>, its picture cached as a data URL. */
export function uiIcon(name: string, cls = ''): HTMLImageElement {
  let url = uiIconUrls.get(name);
  if (!url) {
    url = bufToCanvas(paintUiIcon(name)).toDataURL();
    uiIconUrls.set(name, url);
  }
  return h('img', { class: `ui-icon ${cls}`.trim(), src: url, alt: '', draggable: false });
}

/** Render (or re-render) a stack into a slot element: icon, count, durability bar. */
export function fillSlot(el: HTMLElement, content: ContentDB, s: ItemStack | null | undefined): void {
  const sig = s ? `${s.item}|${s.count}|${Math.round(s.inst?.durability ?? -1)}|${Math.round((s.fresh ?? 1) * 20)}` : '';
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  // Keep the hotbar's number label across refills.
  const key = el.querySelector(':scope > .key');
  clear(el);
  if (key) el.appendChild(key);
  if (!s) {
    el.classList.add('empty');
    return;
  }
  el.classList.remove('empty');
  el.appendChild(h('img.icon', { src: iconUrl(s.item), alt: '', draggable: false }));
  if (s.count > 1) el.appendChild(h('span.count', null, String(s.count)));
  const def = content.maps.items.get(s.item);
  if (def?.durability && s.inst?.durability !== undefined && s.inst.durability < def.durability) {
    const f = Math.max(0, s.inst.durability / def.durability);
    const bar = h('span.dur');
    bar.appendChild(h('span', { style: `width:${Math.round(f * 100)}%;background:${f > 0.5 ? '#6ad04a' : f > 0.2 ? '#e0c040' : '#e05040'}` }));
    el.appendChild(bar);
  }
  if (s.fresh !== undefined && def?.perishable && s.fresh < 0.5) el.appendChild(h('span.spoil', null, '•'));
}

export function slotEl(cls = ''): HTMLDivElement {
  return h('div.slot', { class: `slot empty ${cls}`.trim() });
}

export interface BarEls {
  root: HTMLElement;
  fill: HTMLElement;
  text: HTMLElement;
}

/** A labelled bar; `icon` is a HUD pixel icon name (heart, bolt…) or a text symbol. */
export function bar(label: string, color: string, icon: string): BarEls {
  const fill = h('div.bar-fill', { style: `background:${color}` });
  const text = h('div.bar-text');
  const pic = UI_ICON_NAMES.includes(icon) ? uiIcon(icon) : icon;
  const root = h('div.bar', null, h('span.bar-icon', { 'data-tip': label }, pic), h('div.bar-track', null, fill, text));
  return { root, fill, text };
}

export function setBar(b: BarEls, value: number, max: number, label?: string): void {
  const f = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  b.fill.style.width = `${(f * 100).toFixed(1)}%`;
  b.text.textContent = label ?? `${Math.ceil(value)} / ${Math.round(max)}`;
  b.root.classList.toggle('low', f < 0.25);
}

export function button(label: string, onclick: () => void, cls = ''): HTMLButtonElement {
  return h('button', { class: `btn ${cls}`.trim(), onclick: (e: Event) => { e.stopPropagation(); onclick(); } }, label);
}
