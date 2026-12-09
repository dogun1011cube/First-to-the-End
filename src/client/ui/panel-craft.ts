/** Crafting (recipe browser with station/lock/material status) and build (structure catalog) panels. */
import type { PanelDef, PanelContext } from './panels';
import { h, itemIcon, button, fmt } from './dom';
import { t, L, hasKey } from '../i18n';
import { visibleRecipes, recipeStatus, craftDuration } from '../../sim/actor/crafting';
import { getInventory, countItem } from '../../sim/actor/inventory';
import { buildingLock, hasHammer } from '../../sim/build/placement';
import type { RecipeDef } from '../../sim/content/types';

const CATEGORY_ORDER = ['basic', 'tools', 'wood', 'food', 'medical', 'fuel', 'textiles', 'weapons', 'armor', 'smelting', 'components', 'chemistry', 'electronics', 'recycling', 'ecology', 'space', 'speculative'];

function lockText(lock: string): string {
  const [code, detail] = lock.split(':');
  const base = hasKey(`err.${code}`) ? t(`err.${code}`) : code!;
  return detail ? `${base} (${detail})` : base;
}

function recipeName(pc: PanelContext, r: RecipeDef): string {
  return r.name ? L(r.name) : L(pc.game.ctx.content.maps.items.get(r.outputs[0]!.item)?.name);
}

export const craftingPanel: PanelDef = {
  title: () => t('panel.crafting'),
  wide: true,
  events: ['inventory.changed', 'item.crafted', 'skill.unlocked', 'tech.unlocked', 'structure.built'],
  refreshMs: 1500,
  render(body, pc) {
    const g = pc.game, ctx = g.ctx, p = g.player;
    if (pc.arg !== undefined && pc.state.lastArg !== pc.arg) { pc.state.station = pc.arg; pc.state.lastArg = pc.arg; }
    const station = (pc.state.station as string | undefined) ?? '*';
    const filter = (pc.state.filter as string | undefined) ?? '';
    const onlyCraftable = !!pc.state.onlyCraftable;
    const all = visibleRecipes(ctx, p);
    const stations = ['*', '', ...new Set(all.map((s) => s.recipe.station).filter((s): s is string => !!s))];
    const list = all.filter((s) => (station === '*' || (s.recipe.station ?? '') === station)
      && (!onlyCraftable || (!s.lock && s.stationOk && s.materialsOk))
      && (!filter || recipeName(pc, s.recipe).toLowerCase().includes(filter.toLowerCase())));
    const order = (c: string) => { const i = CATEGORY_ORDER.indexOf(c); return i < 0 ? 99 : i; };
    list.sort((a, b) => Number(!!a.lock) - Number(!!b.lock) || Number(!(a.materialsOk && a.stationOk)) - Number(!(b.materialsOk && b.stationOk)) || Number(!!a.recipe.station) - Number(!!b.recipe.station) || order(a.recipe.category) - order(b.recipe.category));
    const selId = (pc.state.sel as string | undefined) ?? list[0]?.recipe.id;
    const tabs = h('div', { class: 'tabs' }, ...stations.map((s) => button(s === '*' ? t('craft.all') : s === '' ? t('craft.hand') : stationName(s), () => { pc.state.station = s; pc.invalidate(); }, { class: station === s ? 'on' : '' })));
    const tools = h('div', { class: 'toolbar' },
      h('input', { id: 'craft-search', type: 'search', placeholder: t('inv.search'), value: filter, oninput: (e: Event) => { pc.state.filter = (e.target as HTMLInputElement).value; pc.invalidate(); } }),
      h('label', null, h('input', { type: 'checkbox', checked: onlyCraftable, onchange: (e: Event) => { pc.state.onlyCraftable = (e.target as HTMLInputElement).checked; pc.invalidate(); } }), ` ${t('craft.available')}`));
    const ul = h('div', { class: 'recipe-list scroll' });
    for (const s of list) {
      const r = s.recipe;
      const ok = !s.lock && s.stationOk && s.materialsOk;
      ul.appendChild(h('div', { class: `recipe${r.id === selId ? ' sel' : ''}${ok ? ' ok' : ''}${s.lock ? ' locked' : ''}`, onclick: () => { pc.state.sel = r.id; pc.invalidate(); } },
        itemIcon(ctx, { item: r.outputs[0]!.item, count: r.outputs[0]!.count }, { size: 34 }),
        h('div', { class: 'nm' }, recipeName(pc, r), h('div', { class: 'muted small' }, s.lock ? `🔒 ${lockText(s.lock)}` : r.station ? stationName(r.station) : t('craft.hand'))),
        ok ? h('span', { class: 'badge' }, `×${s.maxCount}`) : null));
    }
    if (!list.length) ul.appendChild(h('div', { class: 'muted' }, t('craft.none')));
    const detail = h('div', { class: 'recipe-detail' });
    const sel = all.find((s) => s.recipe.id === selId);
    if (sel) {
      const r = sel.recipe;
      const st = recipeStatus(ctx, p, r);
      const inv = getInventory(ctx, p.inventoryId);
      detail.append(h('div', { class: 'big' }, recipeName(pc, r)));
      detail.appendChild(h('div', { class: 'io' },
        h('div', null, h('h4', null, t('craft.inputs')), ...r.inputs.map((i) => {
          const have = countItem(inv, i.item);
          return h('div', { class: `ing ${have >= i.count ? 'ok' : 'missing'}` }, itemIcon(ctx, { item: i.item, count: 1 }, { size: 28, count: false }), `${L(ctx.content.maps.items.get(i.item)?.name)} ${have}/${i.count}`);
        })),
        h('div', { class: 'arrow' }, '→'),
        h('div', null, h('h4', null, t('craft.outputs')), ...[...r.outputs, ...(r.byproducts ?? [])].map((o) => h('div', { class: 'ing' }, itemIcon(ctx, { item: o.item, count: 1 }, { size: 28, count: false }), `${L(ctx.content.maps.items.get(o.item)?.name)} ×${o.count}`)))));
      detail.appendChild(h('div', { class: 'muted' }, `${t('craft.time', { s: fmt(craftDuration(ctx, p, r, st.station), 1) })}${r.station ? ` · ${t('craft.station', { s: stationName(r.station) })} ${st.stationOk ? '✓' : '✗'}` : ''}${r.xp ? ` · XP ${r.xp}` : ''}`));
      if (st.lock) detail.appendChild(h('div', { class: 'bad' }, `🔒 ${lockText(st.lock)}`));
      const can = !st.lock && st.stationOk && st.materialsOk;
      const craft = (n: number) => { g.send({ type: 'action', kind: 'craft', target: `recipe:${r.id}`, data: { count: n } }); };
      detail.appendChild(h('div', { class: 'actions' },
        button(t('craft.make'), () => craft(1), { disabled: !can, class: 'primary' }),
        st.maxCount >= 5 ? button(t('craft.makeN', { n: 5 }), () => craft(5), { disabled: !can }) : null,
        st.maxCount > 1 ? button(t('craft.makeN', { n: Math.min(st.maxCount, 99) }), () => craft(Math.min(st.maxCount, 99)), { disabled: !can }) : null));
      const a = ctx.transient.actions[p.id];
      if (a?.kind === 'craft') detail.appendChild(h('div', { class: 'muted' }, `${t('act.craft')}… ${Math.floor(a.progress * 100)}% (${a.data.remaining ?? 1})`, button(t('act.cancel'), () => g.send({ type: 'cancel' }), { class: 'mini' })));
    }
    body.append(tabs, tools, h('div', { class: 'craft-layout' }, ul, detail));
  },
};

function stationName(tag: string): string {
  return hasKey(`station.${tag}`) ? t(`station.${tag}`) : tag;
}

export const buildPanel: PanelDef = {
  title: () => t('panel.build'),
  wide: true,
  events: ['inventory.changed', 'skill.unlocked', 'tech.unlocked', 'equipment.changed'],
  render(body, pc) {
    const g = pc.game, ctx = g.ctx, p = g.player;
    const inv = getInventory(ctx, p.inventoryId);
    const creative = p.status.mode === 'creative';
    const cat = (pc.state.cat as string | undefined) ?? 'structure';
    const defs = ctx.content.list('buildings').filter((b) => !b.hidden);
    const cats = [...new Set(defs.map((d) => d.category))];
    body.appendChild(h('div', { class: 'tabs' }, ...cats.map((c) => button(hasKey(`bcat.${c}`) ? t(`bcat.${c}`) : c, () => { pc.state.cat = c; pc.invalidate(); }, { class: cat === c ? 'on' : '' }))));
    if (!creative && !hasHammer(ctx, p)) body.appendChild(h('div', { class: 'warn-box' }, t('err.need_hammer')));
    const grid = h('div', { class: 'build-grid scroll' });
    for (const d of defs.filter((x) => x.category === cat)) {
      const lock = creative ? null : buildingLock(ctx, p, d);
      const afford = creative || d.cost.every((c) => countItem(inv, c.item) >= c.count);
      grid.appendChild(h('div', { class: `build-card${lock ? ' locked' : afford ? ' ok' : ''}`, onclick: () => { if (!lock) g.enterBuild(d.id); } },
        h('div', { class: 'swatch', style: { background: d.color ?? matColor(d.material) } }, h('span', null, `${d.size[0]}×${d.size[2]}`)),
        h('div', { class: 'nm' }, L(d.name)),
        d.desc ? h('div', { class: 'muted small' }, L(d.desc)) : null,
        h('div', { class: 'cost' }, ...d.cost.map((c) => h('span', { class: countItem(inv, c.item) >= c.count || creative ? 'ok' : 'missing' }, `${L(ctx.content.maps.items.get(c.item)?.name)} ${countItem(inv, c.item)}/${c.count}`))),
        h('div', { class: 'muted small' }, `HP ${d.hp} · ${fmt(d.buildTime, 0)}s${(d.functions ?? []).length ? ` · ${(d.functions ?? []).map((f) => (hasKey(`fn.${f.type}`) ? t(`fn.${f.type}`) : f.type)).join(', ')}` : ''}`),
        lock ? h('div', { class: 'bad small' }, `🔒 ${lockText(lock)}`) : null));
    }
    body.append(grid, h('div', { class: 'muted small' }, t('build.select')));
  },
};

function matColor(m: string): string {
  return ({ wood: '#9b7048', stone: '#8d8c86', concrete: '#b8b6ae', brick: '#a5543c', steel: '#9ba5ae', iron: '#6f7075', titanium: '#c9ced8' } as Record<string, string>)[m] ?? '#888';
}
