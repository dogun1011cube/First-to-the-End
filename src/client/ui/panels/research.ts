/**
 * Research panel: points, the active project with progress, technologies grouped by era —
 * available (start), in progress, completed, and locked (with what they need) — plus what each
 * unlocks (recipes, buildings, capabilities).
 */
import { Panel, type UiHost } from './base';
import { h, clear } from '../dom';
import { button } from '../widgets';
import { t, L, hasKey } from '../../i18n';
import { errorText, fmt, itemName, objectName, techName } from '../format';
import { primaryFaction, researchOf, techLock } from '../../../sim/research/research';
import { iconUrl } from '../../render/art';
import type { TechDef } from '../../../sim/content/types';

export class ResearchPanel extends Panel {
  private showLocked = false;
  private showDone = false;

  constructor(host: UiHost) {
    super('research', t('panel.research'), host, 'wide');
    this.interval = 0.5;
  }

  protected signature(): string {
    const p = this.player;
    if (!p) return '';
    const r = researchOf(this.session.sim.ctx, primaryFaction(p));
    const f = this.session.sim.state.factions[primaryFaction(p)];
    return `${Math.floor(r.points)}|${r.active}|${Math.floor((r.active ? r.progress[r.active] ?? 0 : 0))}|${f?.techs.length}|${this.showLocked}|${this.showDone}`;
  }

  private unlockList(tech: TechDef): string {
    const u = tech.unlocks;
    const names: string[] = [];
    for (const rid of u.recipes ?? []) {
      const r = this.content.maps.recipes.get(rid);
      const out = r?.outputs[0];
      if (out) names.push(itemName(this.content, out.item));
    }
    for (const oid of u.objects ?? []) names.push(objectName(this.content, oid));
    for (const c of u.capabilities ?? []) names.push(hasKey(`cap.${c}`) ? t(`cap.${c}`) : c);
    for (const r of this.content.techUnlocks.get(tech.id)?.recipes ?? []) {
      const out = this.content.maps.recipes.get(r)?.outputs[0];
      if (out) names.push(itemName(this.content, out.item));
    }
    return [...new Set(names)].join(', ');
  }

  protected render(): void {
    const p = this.player;
    clear(this.body);
    if (!p) return;
    const ctx = this.session.sim.ctx;
    const fid = primaryFaction(p);
    const r = researchOf(ctx, fid);
    const top = h('div.research-top', null, h('div.big-num', null, t('research.points', { n: fmt(r.points, 0) })));
    if (r.active) {
      const tech = this.content.tech(r.active);
      const pct = tech ? Math.min(100, ((r.progress[r.active] ?? 0) / tech.cost) * 100) : 0;
      top.appendChild(h('div.progress', null, h('div.progress-fill', { style: `width:${pct.toFixed(1)}%` }), h('span', null, t('research.active', { tech: techName(this.content, r.active), p: Math.floor(pct) }))));
    } else top.appendChild(h('div.dim', null, t('research.none')));
    const toggles = h('div.row', null,
      h('label.toggle', null, h('input', { type: 'checkbox', checked: this.showLocked, onchange: (e: Event) => { this.showLocked = (e.target as HTMLInputElement).checked; this.invalidate(); } }), t('research.showLocked')),
      h('label.toggle', null, h('input', { type: 'checkbox', checked: this.showDone, onchange: (e: Event) => { this.showDone = (e.target as HTMLInputElement).checked; this.invalidate(); } }), t('research.showDone')),
    );
    const byEra = new Map<number, HTMLElement[]>();
    const techs = this.content.list('techs').slice().sort((a, b) => a.era - b.era || a.cost - b.cost);
    for (const tech of techs) {
      const lock = techLock(ctx, fid, tech);
      const done = lock === 'completed';
      const active = r.active === tech.id;
      if (done && !this.showDone) continue;
      if (lock && !done && !this.showLocked) continue;
      const card = h('div', { class: `tech ${done ? 'done' : active ? 'active' : lock ? 'locked' : 'avail'}` });
      card.appendChild(h('div.tech-head', null, h('span.tech-name', null, L(tech.name, tech.id)), h('span.dim', null, `${hasKey(`field.${tech.field}`) ? t(`field.${tech.field}`) : tech.field} · ${t('research.cost', { n: tech.cost })}`)));
      if (tech.desc) card.appendChild(h('div.tech-desc', null, L(tech.desc)));
      const unlocks = this.unlockList(tech);
      if (unlocks) card.appendChild(h('div.tech-unlocks', null, t('research.unlocks', { list: unlocks })));
      if (tech.items?.length) {
        const row = h('div.tech-items');
        for (const it of tech.items) row.appendChild(h('span.chip-item', { 'data-tip': itemName(this.content, it.item) }, h('img.icon', { src: iconUrl(it.item), alt: '' }), `×${it.count}`));
        card.appendChild(row);
      }
      if (done) card.appendChild(h('div.ok', null, `✔ ${t('research.done')}`));
      else if (lock) {
        const [code, arg] = lock.split(':');
        let why = errorText(lock);
        if (code === 'need_tech' && arg) why = t('research.locked', { list: techName(this.content, arg) });
        else if (code === 'need_any' && arg) why = t('research.locked', { list: arg.split('|').map((x) => techName(this.content, x)).join(' / ') });
        else if (code === 'need_facility' && arg) why = t('research.needFacility', { s: objectName(this.content, arg) });
        card.appendChild(h('div.miss', null, why));
      } else if (active) {
        const pct = Math.min(100, ((r.progress[tech.id] ?? 0) / tech.cost) * 100);
        card.appendChild(h('div.progress.small', null, h('div.progress-fill', { style: `width:${pct.toFixed(1)}%` })));
      } else {
        card.appendChild(button(t('research.start'), () => {
          const res = this.cmd({ type: 'research', tech: tech.id });
          if (!res.ok) this.host.toast(errorText(res.error ?? ''), 'warn');
          this.invalidate();
        }, 'primary small'));
      }
      const list = byEra.get(tech.era) ?? [];
      list.push(card);
      byEra.set(tech.era, list);
    }
    const eras = h('div.eras');
    if (!byEra.size) eras.appendChild(h('div.empty-note', null, t('research.nothing')));
    for (const [era, cards] of byEra) eras.append(h('div.section-title', null, t('research.era', { n: era })), h('div.tech-grid', null, ...cards));
    this.body.append(top, toggles, eras, h('div.hint', null, t('research.hint')));
  }
}
