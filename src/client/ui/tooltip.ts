/**
 * Item tooltips: name (quality colored), category, description, tool/weapon/armor numbers,
 * food effects, durability, freshness, weight and value, placement hint. One floating element
 * follows the mouse; anything with a `data-tip` attribute (plain text) or registered item
 * stack shows it.
 */
import type { ContentDB } from '../../sim/content/loader';
import type { ItemStack } from '../../sim/state';
import { L, t, hasKey } from '../i18n';
import { escapeHtml, fmt, itemName } from './format';
import { h } from './dom';

let el: HTMLDivElement | null = null;
let current: (() => string) | null = null;
// Last pointer position, so a tip that appears under a still mouse (a panel opening beneath it)
// is placed beside the pointer instead of the corner.
let mouseX = 0, mouseY = 0;

function place(): void {
  if (!el || el.style.display === 'none') return;
  const pad = 16;
  const r = el.getBoundingClientRect();
  let x = mouseX + pad, y = mouseY + pad;
  if (x + r.width > innerWidth - 4) x = mouseX - r.width - pad;
  if (y + r.height > innerHeight - 4) y = innerHeight - r.height - 4;
  el.style.left = `${Math.max(4, x)}px`;
  el.style.top = `${Math.max(4, y)}px`;
}

function ensure(): HTMLDivElement {
  if (!el) {
    el = h('div.tooltip');
    document.body.appendChild(el);
    window.addEventListener('mousemove', (e) => {
      mouseX = e.clientX;
      mouseY = e.clientY;
      place();
    });
    window.addEventListener('mousedown', (e) => { mouseX = e.clientX; mouseY = e.clientY; }, true);
    // Plain-text tips through data-tip.
    document.addEventListener('mouseover', (e) => {
      const tgt = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
      if (tgt) showTip(() => escapeHtml(tgt.dataset.tip ?? ''));
    });
    document.addEventListener('mouseout', (e) => {
      const tgt = (e.target as HTMLElement | null)?.closest?.('[data-tip]');
      if (tgt) hideTip();
    });
  }
  return el;
}

export function initTooltips(): void {
  ensure();
}

export function showTip(html: () => string): void {
  const t0 = ensure();
  current = html;
  const s = html();
  if (!s) return hideTip();
  t0.innerHTML = s;
  t0.style.display = 'block';
  place();
}

export function refreshTip(): void {
  if (current && el && el.style.display !== 'none') el.innerHTML = current();
}

export function hideTip(): void {
  current = null;
  if (el) el.style.display = 'none';
}

/** Attach an item tooltip to an element. */
export function bindItemTip(target: HTMLElement, content: ContentDB, stack: () => ItemStack | null | undefined, extra?: () => string): void {
  target.addEventListener('mouseenter', () => showTip(() => {
    const s = stack();
    return s ? itemTipHtml(content, s) + (extra ? extra() : '') : '';
  }));
  target.addEventListener('mouseleave', hideTip);
}

const QUALITY_COLORS: Array<[number, string]> = [[1.35, '#ffb040'], [1.2, '#c080ff'], [1.08, '#60b0ff'], [0.95, '#ffffff'], [0, '#a0a0a0']];

export function itemTipHtml(content: ContentDB, s: ItemStack): string {
  const def = content.maps.items.get(s.item);
  if (!def) return escapeHtml(s.item);
  const q = s.inst?.quality ?? 1;
  const qc = QUALITY_COLORS.find(([v]) => q >= v)![1];
  const lines: string[] = [];
  lines.push(`<div class="tt-name" style="color:${qc}">${escapeHtml(itemName(content, s.item))}${s.count > 1 ? ` <span class="tt-dim">×${s.count}</span>` : ''}</div>`);
  const cat = hasKey(`cat.${def.category}`) ? t(`cat.${def.category}`) : def.category;
  lines.push(`<div class="tt-dim">${escapeHtml(cat)}</div>`);
  if (def.desc) lines.push(`<div class="tt-desc">${escapeHtml(L(def.desc))}</div>`);
  if (def.tool) {
    const tool = hasKey(`tool.${def.tool.type}`) ? t(`tool.${def.tool.type}`) : def.tool.type;
    lines.push(`<div>${escapeHtml(t('item.tool', { tool, tier: def.tool.tier, power: fmt(def.tool.power * q, 1) }))}</div>`);
  }
  if (def.weapon) {
    const dmg = (Object.values(def.weapon.damage) as Array<number | undefined>).reduce<number>((a, b) => a + (b ?? 0), 0) * q;
    lines.push(`<div>${escapeHtml(t('item.damage', { n: fmt(dmg, 1) }))}${def.weapon.ammo ? ` · ${escapeHtml(itemName(content, def.weapon.ammo))}` : ''}</div>`);
  }
  if (def.equip) {
    const slot = hasKey(`slot.${def.equip.slot}`) ? t(`slot.${def.equip.slot}`) : def.equip.slot;
    const armor = (Object.values(def.equip.armor ?? {}) as Array<number | undefined>).reduce<number>((a, b) => a + (b ?? 0), 0);
    lines.push(`<div>${escapeHtml(slot)}${armor ? ` · ${escapeHtml(t('item.armor', { n: fmt(armor * q, 1) }))}` : ''}${def.equip.insulation ? ` · ❄ ${def.equip.insulation}°` : ''}</div>`);
    for (const m of def.equip.modifiers ?? []) {
      const st = content.maps.stats.get(m.stat) ?? content.maps.attributes.get(m.stat as never);
      const name = st ? L(st.name) : m.stat;
      const v = m.op === 'mul' ? `${m.value > 0 ? '+' : ''}${fmt(m.value * 100)}%` : `${m.value > 0 ? '+' : ''}${fmt(m.value, 1)}`;
      lines.push(`<div class="tt-mod">${escapeHtml(name)} ${v}</div>`);
    }
  }
  if (def.consumable) {
    const parts = def.consumable.effects.map((e) => {
      if (e.type === 'vital') return `${hasKey(`hud.${e.vital}`) ? t(`hud.${e.vital}`) : e.vital} ${e.amount > 0 ? '+' : ''}${fmt(e.amount)}`;
      if (e.type === 'effect') { const ef = content.effect(e.id); return ef ? L(ef.name) : e.id; }
      if (e.type === 'summon') return '';
      return t('item.cure');
    }).filter(Boolean);
    if (parts.length) lines.push(`<div class="tt-food">${escapeHtml(t('item.food', { effects: parts.join(', ') }))}</div>`);
    for (const e of def.consumable.effects) {
      if (e.type !== 'summon') continue;
      const sp = content.maps.species.get(e.species);
      lines.push(`<div class="tt-food">${escapeHtml(t('item.summons', { boss: sp ? L(sp.name) : e.species }))}</div>`);
      if (e.zones?.length) lines.push(`<div class="tt-dim">${escapeHtml(t('item.summonWhere', { zones: e.zones.map((z) => (hasKey(`zone.${z}`) ? t(`zone.${z}`) : z)).join(', ') }))}</div>`);
    }
  }
  if (def.place) lines.push(`<div class="tt-dim">${escapeHtml(t('item.places'))}</div>`);
  const maxDur = def.durability ?? def.tool?.power;
  if (s.inst?.durability !== undefined && def.durability) lines.push(`<div>${escapeHtml(t('item.durability', { n: Math.ceil(s.inst.durability), max: def.durability }))}</div>`);
  void maxDur;
  if (q !== 1) lines.push(`<div class="tt-dim">${escapeHtml(t('item.quality', { n: fmt(q, 2) }))}</div>`);
  if (s.fresh !== undefined && def.perishable) lines.push(`<div class="tt-dim">${escapeHtml(t('item.fresh', { n: Math.round(s.fresh * 100) }))}</div>`);
  if (def.fuel) lines.push(`<div class="tt-dim">${escapeHtml(t('item.fuel', { n: def.fuel.energy }))}</div>`);
  lines.push(`<div class="tt-foot">${escapeHtml(t('item.weight', { n: fmt(def.weight * s.count, 2) }))} · ${escapeHtml(t('item.value', { n: fmt(def.value) }))}${def.stackSize > 1 ? ` · ${escapeHtml(t('item.stack', { n: def.stackSize }))}` : ''}</div>`);
  return lines.join('');
}
