/** Market trading, research tree and character (attributes, stats, skills, achievements) panels. */
import type { PanelDef, PanelContext } from './panels';
import { h, itemIcon, button, fmt, money } from './dom';
import { t, L, hasKey } from '../i18n';
import { quoteBuy, quoteSell, marketAccess } from '../../sim/economy/market';
import { getInventory, countItem } from '../../sim/actor/inventory';
import { researchOf, primaryFaction, techLock } from '../../sim/research/research';
import { attribute, stat, explainStat } from '../../sim/actor/stats';
import { xpForLevel, canUnlockSkill, respecCost, skillDepths } from '../../sim/actor/progression';
import { ATTRIBUTES } from '../../sim/content/types';

function errText(code: string): string {
  const [c, d] = code.split(':');
  const base = hasKey(`err.${c}`) ? t(`err.${c}`) : c!;
  return d ? `${base} (${d})` : base;
}

function sparkline(values: number[], w = 70, hgt = 18): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(hgt));
  svg.classList.add('spark');
  if (values.length >= 2) {
    const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
    const pts = values.map((v, i) => `${(i / (values.length - 1)) * (w - 2) + 1},${hgt - 1 - ((v - min) / span) * (hgt - 2)}`).join(' ');
    const pl = document.createElementNS(ns, 'polyline');
    pl.setAttribute('points', pts);
    pl.setAttribute('fill', 'none');
    pl.setAttribute('stroke', values[values.length - 1]! >= values[0]! ? '#6ee7a0' : '#f87171');
    pl.setAttribute('stroke-width', '1.5');
    svg.appendChild(pl);
  }
  return svg;
}

export const marketPanel: PanelDef = {
  title: (pc) => pc.game.ctx.state.markets[pc.arg ?? '']?.name ?? t('panel.market'),
  wide: true,
  events: ['trade.completed', 'inventory.changed', 'price.changed'],
  refreshMs: 2000,
  render(body, pc) {
    const g = pc.game, ctx = g.ctx, p = g.player;
    const m = ctx.state.markets[pc.arg ?? ''];
    if (!m) { pc.close(); return; }
    const access = marketAccess(ctx, p, m);
    const fac = ctx.state.factions[m.ownerFaction];
    body.appendChild(h('div', { class: 'toolbar' },
      h('span', null, `${fac?.name ?? ''}`),
      h('span', { class: 'muted' }, t('market.treasury', { n: money(m.treasury) })),
      h('span', { class: 'muted' }, t('market.tax', { n: Math.round(m.taxRate * 100) })),
      h('span', { class: 'wallet' }, money(p.wallet)),
      access ? h('span', { class: 'bad' }, errText(access)) : null));
    const inv = getInventory(ctx, p.inventoryId);
    const tab = (pc.state.tab as string | undefined) ?? 'buy';
    body.appendChild(h('div', { class: 'tabs' },
      button(t('market.buy'), () => { pc.state.tab = 'buy'; pc.invalidate(); }, { class: tab === 'buy' ? 'on' : '' }),
      button(t('market.sell'), () => { pc.state.tab = 'sell'; pc.invalidate(); }, { class: tab === 'sell' ? 'on' : '' })));
    const table = h('table', { class: 'market' });
    table.appendChild(h('tr', null, h('th', null, ''), h('th', null, ''), h('th', null, t('market.stock')), h('th', null, t('market.price')), h('th', null, t('market.trend')), h('th', null, '')));
    if (tab === 'buy') {
      const goods = Object.entries(m.goods).sort((a, b) => L(ctx.content.maps.items.get(a[0])?.name).localeCompare(L(ctx.content.maps.items.get(b[0])?.name)));
      for (const [item, good] of goods) {
        const q1 = quoteBuy(ctx, m, item, 1, p);
        const can = (n: number) => !access && good.stock >= n && (quoteBuy(ctx, m, item, n, p)?.total ?? Infinity) <= p.wallet;
        table.appendChild(h('tr', { class: good.stock < 1 ? 'dim' : '' },
          h('td', null, itemIcon(ctx, { item, count: 1 }, { size: 28, count: false })),
          h('td', null, L(ctx.content.maps.items.get(item)?.name), h('div', { class: 'muted small' }, `${t('inv.have')} ${countItem(inv, item)}`)),
          h('td', null, fmt(good.stock, 0)),
          h('td', null, q1 ? money(q1.unit) : '—'),
          h('td', null, sparkline([...good.history, good.price])),
          h('td', { class: 'btns' }, ...[1, 5, 20].map((n) => button(`${n}`, () => g.send({ type: 'buy', market: m.id, item, count: n }), { disabled: !can(n), class: 'mini', title: quoteBuy(ctx, m, item, n, p) ? money(quoteBuy(ctx, m, item, n, p)!.total) : '' })))));
      }
    } else {
      const items = new Map<string, number>();
      for (const s of inv.slots) if (s) items.set(s.item, (items.get(s.item) ?? 0) + s.count);
      for (const [item, have] of items) {
        const def = ctx.content.maps.items.get(item);
        if (!def || def.value <= 0 || def.tags?.includes('no_trade')) continue;
        const q1 = quoteSell(ctx, m, item, 1, p);
        const good = m.goods[item];
        table.appendChild(h('tr', null,
          h('td', null, itemIcon(ctx, { item, count: have }, { size: 28 })),
          h('td', null, L(def.name)),
          h('td', null, good ? fmt(good.stock, 0) : '0'),
          h('td', null, q1 ? money(q1.unit) : '—'),
          h('td', null, good ? sparkline([...good.history, good.price]) : ''),
          h('td', { class: 'btns' },
            button('1', () => g.send({ type: 'sell', market: m.id, item, count: 1 }), { disabled: !!access, class: 'mini' }),
            have > 1 ? button(`${t('common.all')} (${have})`, () => g.send({ type: 'sell', market: m.id, item, count: have }), { disabled: !!access, class: 'mini', title: quoteSell(ctx, m, item, have, p) ? money(quoteSell(ctx, m, item, have, p)!.total) : '' }) : null)));
      }
    }
    body.appendChild(h('div', { class: 'scroll market-wrap' }, table));
    body.appendChild(h('div', { class: 'muted small' }, t('market.hint')));
  },
};

export const researchPanel: PanelDef = {
  title: () => t('panel.research'),
  wide: true,
  events: ['tech.unlocked', 'discovery.made', 'inventory.changed', 'structure.built'],
  refreshMs: 1000,
  render(body, pc) {
    const g = pc.game, ctx = g.ctx, p = g.player;
    const fid = primaryFaction(p);
    const r = researchOf(ctx, fid);
    const active = r.active ? ctx.content.tech(r.active) : undefined;
    const head = h('div', { class: 'research-head' });
    if (active) {
      const prog = r.progress[active.id] ?? 0;
      head.append(h('div', { class: 'big' }, t('research.active', { tech: L(active.name) })),
        h('div', { class: 'bar wide' }, h('div', { class: 'fill', style: { width: `${(prog / active.cost) * 100}%`, background: '#818cf8' } }), h('span', null, `${fmt(prog, 1)} / ${active.cost}`)));
    } else head.appendChild(h('div', { class: 'big' }, t('research.none', { n: fmt(r.points, 1) })));
    head.appendChild(h('div', { class: 'muted small' }, t('research.hint')));
    body.appendChild(head);
    const f = ctx.state.factions[fid];
    const eras = new Map<number, ReturnType<typeof ctx.content.list<'techs'>>>();
    for (const tech of ctx.content.list('techs')) {
      const l = eras.get(tech.era) ?? [];
      l.push(tech);
      eras.set(tech.era, l);
    }
    const showAll = !!pc.state.all;
    body.appendChild(h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: showAll, onchange: (e: Event) => { pc.state.all = (e.target as HTMLInputElement).checked; pc.invalidate(); } }), ` ${t('research.showAll')}`));
    const wrap = h('div', { class: 'tech-tree scroll' });
    for (const [era, techs] of [...eras.entries()].sort((a, b) => a[0] - b[0])) {
      const visible = techs.filter((tech) => {
        if (showAll) return true;
        const lock = techLock(ctx, fid, tech);
        return lock === null || lock === 'completed' || (lock.startsWith('need_facility') || tech.prerequisites.every((x) => f?.techs.includes(x) || techLock(ctx, fid, ctx.content.tech(x)!) === null));
      });
      if (!visible.length) continue;
      const col = h('div', { class: 'era' }, h('h4', null, t('research.era', { n: era })));
      for (const tech of visible) {
        const lock = techLock(ctx, fid, tech);
        const done = lock === 'completed';
        const isActive = r.active === tech.id;
        const prog = r.progress[tech.id] ?? 0;
        const inv = getInventory(ctx, p.inventoryId);
        const samples = tech.items?.length ? tech.items.map((i) => `${L(ctx.content.maps.items.get(i.item)?.name)} ${countItem(inv, i.item)}/${i.count}`).join(', ') : '';
        const unlocks = [...(tech.unlocks.buildings ?? []).map((b) => L(ctx.content.maps.buildings.get(b)?.name)), ...(tech.unlocks.recipes ?? []).map((rid) => { const rc = ctx.content.maps.recipes.get(rid); return rc ? (rc.name ? L(rc.name) : L(ctx.content.maps.items.get(rc.outputs[0]!.item)?.name)) : rid; })];
        col.appendChild(h('div', { class: `tech${done ? ' done' : ''}${isActive ? ' active' : ''}${lock && !done ? ' locked' : ''}`, title: tech.desc ? L(tech.desc) : '' },
          h('div', { class: 'nm' }, L(tech.name)),
          h('div', { class: 'muted small' }, `${hasKey(`field.${tech.field}`) ? t(`field.${tech.field}`) : tech.field} · ${t('research.cost', { n: tech.cost })}`),
          prog > 0 && !done ? h('div', { class: 'bar' }, h('div', { class: 'fill', style: { width: `${(prog / tech.cost) * 100}%`, background: '#818cf8' } })) : null,
          samples ? h('div', { class: 'small' }, `${t('research.items')}: ${samples}`) : null,
          unlocks.length ? h('div', { class: 'small unlocks' }, `→ ${unlocks.slice(0, 4).join(', ')}${unlocks.length > 4 ? '…' : ''}`) : null,
          done ? h('div', { class: 'ok small' }, `✓ ${t('research.done')}`)
            : lock ? h('div', { class: 'bad small' }, `🔒 ${errText(lock.replace(/need_tech:(.*)/, (_, x: string) => `need_tech:${L(ctx.content.tech(x)?.name)}`))}`)
              : isActive ? h('div', { class: 'small' }, '▶') : button(t('research.start'), () => g.send({ type: 'research', tech: tech.id }), { class: 'mini primary' })));
      }
      wrap.appendChild(col);
    }
    body.appendChild(wrap);
  },
};

export const characterPanel: PanelDef = {
  title: (pc) => `${t('panel.character')} — ${pc.game.player.identity.name}`,
  wide: true,
  events: ['skill.unlocked', 'player.levelUp', 'xp.gained', 'equipment.changed', 'effect.applied', 'effect.expired'],
  refreshMs: 2000,
  render(body, pc) {
    const g = pc.game, ctx = g.ctx, p = g.player;
    const tab = (pc.state.tab as string | undefined) ?? 'attributes';
    body.appendChild(h('div', { class: 'tabs' }, ...['attributes', 'skills', 'achievements'].map((x) => button(t(`char.${x}`), () => { pc.state.tab = x; pc.invalidate(); }, { class: tab === x ? 'on' : '' }))));
    const next = xpForLevel(p.progression.level);
    body.appendChild(h('div', { class: 'char-head' },
      h('div', { class: 'big' }, `${t('hud.level', { n: p.progression.level })} · ${L(ctx.content.maps.backgrounds.get(p.identity.background)?.name)}`),
      h('div', { class: 'bar wide' }, h('div', { class: 'fill', style: { width: `${(p.progression.xp / next) * 100}%`, background: '#fbbf24' } }), h('span', null, t('char.xp', { xp: Math.floor(p.progression.xp), next })))));
    if (tab === 'attributes') renderAttributes(body, pc);
    else if (tab === 'skills') renderSkills(body, pc);
    else renderAchievements(body, pc);
  },
};

function renderAttributes(body: HTMLElement, pc: PanelContext): void {
  const g = pc.game, ctx = g.ctx, p = g.player;
  const attrs = h('div', { class: 'attr-list' }, h('h4', null, `${t('char.attributes')} · ${t('char.unspent', { n: p.attributes.unspent })}`));
  for (const a of ATTRIBUTES) {
    const def = ctx.content.maps.attributes.get(a);
    const eff = attribute(ctx, p, a);
    attrs.appendChild(h('div', { class: 'attr', title: def?.desc ? L(def.desc) : '' },
      h('span', { class: 'nm' }, t(`attr.${a}`)),
      h('span', { class: 'val' }, `${p.attributes.base[a]}${Math.abs(eff - p.attributes.base[a]) > 0.01 ? ` (${fmt(eff, 1)})` : ''}`),
      button('+', () => g.send({ type: 'attr', attr: a }), { disabled: p.attributes.unspent <= 0, class: 'mini' })));
  }
  const stats = h('div', { class: 'stat-list scroll' }, h('h4', null, t('char.stats')));
  for (const s of ctx.content.list('stats')) {
    const v = stat(ctx, p, s.id);
    const ex = explainStat(ctx, p, s.id);
    const tip = [`base ${fmt(ex.base, 2)}`, ...ex.fromAttributes.filter((a) => a.weight).map((a) => `${t(`attr.${a.attr}`)} ${fmt(a.value, 1)} × ${a.weight}`), ...ex.modifiers.map((m) => `${m.source}: ${m.op === 'mul' ? '×' : '+'}${fmt(m.value, 2)}`)].join('\n');
    stats.appendChild(h('div', { class: 'stat', title: tip }, h('span', null, L(s.name)), h('span', { class: 'val' }, `${fmt(v, Math.abs(v) < 10 ? 2 : 0)}${s.unit ?? ''}`)));
  }
  const effects = h('div', { class: 'effect-list' }, h('h4', null, t('char.effects')));
  for (const e of p.effects) {
    const def = ctx.content.effect(e.id);
    const left = e.expiresAt < 0 ? '∞' : `${Math.max(0, Math.round(e.expiresAt - ctx.now))}s`;
    effects.appendChild(h('div', { class: `effect ${def?.kind ?? ''}` }, `${def ? L(def.name) : e.id}${e.stacks > 1 ? ` ×${e.stacks}` : ''} · ${left}`));
  }
  if (!p.effects.length) effects.appendChild(h('div', { class: 'muted' }, t('common.none')));
  const counts = h('div', { class: 'stat-list' }, h('h4', null, t('char.record')),
    ...Object.entries(p.stats).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => h('div', { class: 'stat' }, h('span', null, hasKey(`rec.${k}`) ? t(`rec.${k}`) : k), h('span', { class: 'val' }, fmt(v, v % 1 ? 1 : 0)))));
  body.appendChild(h('div', { class: 'char-layout' }, h('div', null, attrs, effects), stats, counts));
}

function renderSkills(body: HTMLElement, pc: PanelContext): void {
  const g = pc.game, ctx = g.ctx, p = g.player;
  body.appendChild(h('div', { class: 'toolbar' },
    h('span', null, t('char.skillPoints', { n: p.skills.points })),
    button(t('char.respec', { n: respecCost(p) }), () => g.send({ type: 'respec' }), { disabled: p.wallet < respecCost(p), class: 'mini' })));
  const depths = skillDepths(ctx);
  const byCat = new Map<string, ReturnType<typeof ctx.content.list<'skills'>>>();
  for (const s of ctx.content.list('skills')) {
    const l = byCat.get(s.category) ?? [];
    l.push(s);
    byCat.set(s.category, l);
  }
  const wrap = h('div', { class: 'skill-tree scroll' });
  for (const [cat, skills] of byCat) {
    skills.sort((a, b) => (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0) || a.tier - b.tier);
    const col = h('div', { class: 'skill-cat' }, h('h4', null, hasKey(`skillcat.${cat}`) ? t(`skillcat.${cat}`) : cat));
    for (const s of skills) {
      const owned = p.skills.unlocked.includes(s.id);
      const err = owned ? null : canUnlockSkill(ctx, p, s.id);
      const desc = s.desc ? L(s.desc) : '';
      col.appendChild(h('div', { class: `skill${owned ? ' owned' : err ? ' locked' : ' avail'}`, style: { marginLeft: `${(depths.get(s.id) ?? 0) * 10}px` }, title: `${desc}${s.prerequisites.length ? `\n← ${s.prerequisites.map((x) => L(ctx.content.skill(x)?.name)).join(', ')}` : ''}` },
        h('div', { class: 'nm' }, L(s.name)),
        h('div', { class: 'muted small' }, `T${s.tier} · ${s.cost}pt${s.requiresLevel ? ` · Lv${s.requiresLevel}` : ''}`),
        desc ? h('div', { class: 'small' }, desc) : null,
        owned ? h('div', { class: 'ok small' }, '✓') : err ? h('div', { class: 'bad small' }, errText(err)) : button(t('char.unlock'), () => g.send({ type: 'skill', skill: s.id }), { class: 'mini primary' })));
    }
    wrap.appendChild(col);
  }
  body.appendChild(wrap);
}

function renderAchievements(body: HTMLElement, pc: PanelContext): void {
  const p = pc.game.player;
  const list = h('div', { class: 'ach-list' });
  for (const a of p.progression.achievements) list.appendChild(h('div', { class: 'ach' }, `★ ${hasKey(`ach.${a}`) ? t(`ach.${a}`) : a}`));
  if (!p.progression.achievements.length) list.appendChild(h('div', { class: 'muted' }, t('common.none')));
  const cats = h('div', { class: 'stat-list' }, h('h4', null, t('char.categoryXp')), ...Object.entries(p.progression.categoryXp).sort((a, b) => b[1] - a[1]).map(([k, v]) => h('div', { class: 'stat' }, h('span', null, k), h('span', { class: 'val' }, fmt(v, 0)))));
  body.appendChild(h('div', { class: 'char-layout' }, list, cats));
}
