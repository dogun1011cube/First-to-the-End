/** Inventory, equipment and container panels with drag-and-drop. All changes go through commands. */
import type { PanelDef, PanelContext } from './panels';
import { h, itemIcon, itemTooltip, fmt, button, money } from './dom';
import { t, L } from '../i18n';
import { getInventory, inventoryWeight } from '../../sim/actor/inventory';
import { stat, armorValues, thermalProtection } from '../../sim/actor/stats';
import { EQUIP_SLOTS, type EquipSlot } from '../../sim/content/types';
import { slotFor, repairCost } from '../../sim/actor/equipment';
import { SAMPLE_POINTS } from '../../sim/research/research';
import { getSite } from '../../sim/world/site';
import type { ItemStack } from '../../sim/state';

type DragSrc = { kind: 'inv'; ref: string; slot: number } | { kind: 'eq'; slot: EquipSlot };
let drag: DragSrc | null = null;

function startDrag(pc: PanelContext, src: DragSrc, e: DragEvent): void {
  drag = src;
  pc.game.panels.dragging = true;
  e.dataTransfer?.setData('text/plain', JSON.stringify(src));
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
}

function endDrag(pc: PanelContext): void {
  drag = null;
  pc.game.panels.dragging = false;
  pc.invalidate();
}

function dropOnInv(pc: PanelContext, ref: string, slot: number): void {
  const g = pc.game;
  const src = drag;
  if (!src) return;
  if (src.kind === 'eq') g.send({ type: 'unequip', slot: src.slot });
  else if (src.ref === ref) { if (ref === 'player' && src.slot !== slot) g.send({ type: 'invMove', from: src.slot, to: slot }); }
  else {
    const inv = invOf(pc, src.ref);
    const st = inv?.slots[src.slot];
    if (st) g.send({ type: 'transfer', from: src.ref, to: ref, slot: src.slot, count: st.count });
  }
  endDrag(pc);
}

function invOf(pc: PanelContext, ref: string) {
  const g = pc.game;
  if (ref === 'player') return getInventory(g.ctx, g.player.inventoryId);
  const s = getSite(g.ctx, g.player.location.siteId).structures[ref.replace('structure:', '')];
  return s?.inventoryId ? getInventory(g.ctx, s.inventoryId) : null;
}

/** A grid of inventory slots. `onClick(slot, stack, event)` handles selection or quick transfer. */
export function invGrid(pc: PanelContext, ref: string, opts: { selected?: number; onClick: (slot: number, stack: ItemStack | null, e: MouseEvent) => void; filter?: string; columns?: number }): HTMLElement {
  const g = pc.game, ctx = g.ctx;
  const inv = invOf(pc, ref);
  const grid = h('div', { class: 'inv-grid', style: { gridTemplateColumns: `repeat(${opts.columns ?? 6}, 52px)` } });
  if (!inv) return grid;
  const filter = (opts.filter ?? '').trim().toLowerCase();
  inv.slots.forEach((st, i) => {
    const match = !filter || (st && L(ctx.content.maps.items.get(st.item)?.name).toLowerCase().includes(filter));
    const cell = h('div', {
      class: `slot${opts.selected === i ? ' sel' : ''}${match ? '' : ' dim'}`,
      draggable: !!st,
      title: st ? itemTooltip(ctx, st) : '',
      ondragstart: (e: DragEvent) => startDrag(pc, { kind: 'inv', ref, slot: i }, e),
      ondragend: () => endDrag(pc),
      ondragover: (e: DragEvent) => { e.preventDefault(); },
      ondrop: (e: DragEvent) => { e.preventDefault(); dropOnInv(pc, ref, i); },
      onclick: (e: MouseEvent) => opts.onClick(i, st, e),
      oncontextmenu: (e: MouseEvent) => { e.preventDefault(); opts.onClick(i, st, e); },
    }, itemIcon(ctx, st, { size: 46 }));
    grid.appendChild(cell);
  });
  return grid;
}

function equipmentColumn(pc: PanelContext): HTMLElement {
  const g = pc.game, ctx = g.ctx, p = g.player;
  const col = h('div', { class: 'equip-col' });
  for (const slot of EQUIP_SLOTS) {
    const st = p.equipment[slot] ?? null;
    col.appendChild(h('div', {
      class: 'equip-slot', title: st ? itemTooltip(ctx, st) : '',
      draggable: !!st,
      ondragstart: (e: DragEvent) => startDrag(pc, { kind: 'eq', slot }, e),
      ondragend: () => endDrag(pc),
      ondragover: (e: DragEvent) => e.preventDefault(),
      ondrop: (e: DragEvent) => {
        e.preventDefault();
        if (drag?.kind === 'inv' && drag.ref === 'player') g.send({ type: 'equip', slot: drag.slot, to: slot });
        endDrag(pc);
      },
      ondblclick: () => st && g.send({ type: 'unequip', slot }),
    }, itemIcon(ctx, st, { size: 40 }), h('div', { class: 'meta' }, h('div', { class: 'lbl' }, t(`slot.${slot}`)), h('div', { class: 'nm' }, st ? L(ctx.content.maps.items.get(st.item)?.name) : '—')),
    st && ctx.content.maps.items.get(st.item)?.durability ? button('🔧', () => g.send({ type: 'repairItem', slot }), { class: 'mini', title: repairLabel(pc, slot) }) : null));
  }
  const armor = armorValues(ctx, p);
  const th = thermalProtection(ctx, p);
  col.appendChild(h('div', { class: 'equip-summary' },
    h('div', null, `⛨ ${Object.entries(armor).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${Math.round(v)}`).join(' · ') || t('common.none')}`),
    h('div', null, `${t('inv.insulation')} ${fmt(th.insulation, 0)}°C · ${t('inv.heatProt')} ${fmt(th.heat, 0)}°C`)));
  return col;
}

function repairLabel(pc: PanelContext, slot: EquipSlot): string {
  const st = pc.game.player.equipment[slot];
  if (!st) return '';
  const def = pc.game.ctx.content.item(st.item);
  const c = repairCost(pc.game.ctx, def, st);
  return c ? `${t('inv.repair')}: ${L(pc.game.ctx.content.maps.items.get(c.item)?.name)} ×${c.count}` : t('err.not_damaged');
}

function details(pc: PanelContext, slot: number): HTMLElement {
  const g = pc.game, ctx = g.ctx, p = g.player;
  const inv = getInventory(ctx, p.inventoryId);
  const st = inv.slots[slot];
  const box = h('div', { class: 'details' });
  if (!st) { box.appendChild(h('div', { class: 'muted' }, t('inv.selectHint'))); return box; }
  const def = ctx.content.item(st.item);
  box.append(
    h('div', { class: 'row' }, itemIcon(ctx, st, { size: 56 }), h('div', null, h('div', { class: 'big' }, L(def.name)), h('div', { class: 'muted' }, `${t(`cat.${def.category}`)} · ${money(def.value)}`))),
    h('pre', { class: 'desc' }, itemTooltip(ctx, st).split('\n').slice(1).join('\n')),
  );
  const actions = h('div', { class: 'actions' });
  if (def.consumable) actions.appendChild(button(t('inv.use'), () => g.send({ type: 'use', slot })));
  if (slotFor(def, p)) actions.appendChild(button(t('inv.equip'), () => g.send({ type: 'equip', slot })));
  if (def.placeable) actions.appendChild(button(t('act.build'), () => g.enterBuild(def.placeable!)));
  if (SAMPLE_POINTS[def.id] !== undefined) actions.appendChild(button(`${t('inv.analyze')} (+${SAMPLE_POINTS[def.id]})`, () => g.send({ type: 'analyze', slot })));
  if (st.count > 1) actions.appendChild(button(t('inv.split'), () => g.send({ type: 'invSplit', slot, count: Math.floor(st.count / 2) })));
  actions.appendChild(button(t('inv.drop'), () => g.send({ type: 'drop', slot, count: 1 })));
  if (st.count > 1) actions.appendChild(button(`${t('inv.drop')} ×${st.count}`, () => g.send({ type: 'drop', slot, count: st.count })));
  box.appendChild(actions);
  const hb = h('div', { class: 'hotbar-assign' }, h('span', { class: 'muted' }, t('inv.hotbar')));
  for (let i = 0; i < p.hotbar.length; i++) hb.appendChild(button(String(i + 1), () => g.send({ type: 'hotbar', index: i, item: p.hotbar[i] === st.item ? null : st.item }), { class: `mini${p.hotbar[i] === st.item ? ' on' : ''}` }));
  box.appendChild(hb);
  return box;
}

export const inventoryPanel: PanelDef = {
  title: () => t('panel.inventory'),
  wide: true,
  events: ['inventory.changed', 'equipment.changed', 'item.consumed'],
  refreshMs: 2000,
  render(body, pc) {
    const g = pc.game, ctx = g.ctx, p = g.player;
    const inv = getInventory(ctx, p.inventoryId);
    const sel = (pc.state.sel as number | undefined) ?? -1;
    const filter = (pc.state.filter as string | undefined) ?? '';
    const w = inventoryWeight(ctx, inv), carry = stat(ctx, p, 'carry_weight');
    const search = h('input', { id: 'inv-search', type: 'search', placeholder: t('inv.search'), value: filter, oninput: (e: Event) => { pc.state.filter = (e.target as HTMLInputElement).value; pc.invalidate(); } });
    const grid = invGrid(pc, 'player', {
      selected: sel, filter,
      onClick: (i, st, e) => {
        if (e.type === 'contextmenu' && st) {
          const def = ctx.content.item(st.item);
          if (def.consumable) g.send({ type: 'use', slot: i });
          else if (slotFor(def, p)) g.send({ type: 'equip', slot: i });
          return;
        }
        pc.state.sel = i;
        pc.invalidate();
      },
    });
    body.appendChild(h('div', { class: 'inv-layout' },
      equipmentColumn(pc),
      h('div', { class: 'inv-main' },
        h('div', { class: 'toolbar' }, search, button(t('inv.sort'), () => g.send({ type: 'invSort' })), h('span', { class: `muted${w > carry ? ' bad' : ''}` }, t('hud.weight', { w: fmt(w, 1), max: fmt(carry, 0) })), h('span', { class: 'muted' }, money(p.wallet))),
        grid,
        h('div', { class: 'muted small' }, t('inv.hint'))),
      details(pc, sel)));
  },
};

export const containerPanel: PanelDef = {
  title: (pc) => {
    const s = getSite(pc.game.ctx, pc.game.player.location.siteId).structures[pc.arg ?? ''];
    return s ? L(pc.game.ctx.content.building(s.def).name) : t('panel.container');
  },
  wide: true,
  events: ['inventory.changed'],
  refreshMs: 1000,
  render(body, pc) {
    const g = pc.game;
    const s = getSite(g.ctx, g.player.location.siteId).structures[pc.arg ?? ''];
    if (!s) { pc.close(); return; }
    const ref = `structure:${s.id}`;
    const move = (from: string, to: string) => (i: number, st: ItemStack | null, e: MouseEvent) => {
      if (!st) return;
      const count = e.type === 'contextmenu' ? 1 : e.shiftKey ? Math.ceil(st.count / 2) : st.count;
      g.send({ type: 'transfer', from, to, slot: i, count });
    };
    body.append(h('div', { class: 'container-layout' },
      h('div', null, h('h3', null, L(g.ctx.content.building(s.def).name)), invGrid(pc, ref, { onClick: move(ref, 'player'), columns: 6 })),
      h('div', { class: 'arrows' }, '⇄'),
      h('div', null, h('h3', null, t('panel.inventory')), invGrid(pc, 'player', { onClick: move('player', ref), columns: 6 }))),
    h('div', { class: 'muted small' }, t('container.hint')));
    if (g.reachTo({ kind: 'structure', id: s.id, s, def: g.ctx.content.building(s.def), x: s.x, y: s.y, z: s.z, dist: 0 }) > 4.5) pc.close();
  },
};
