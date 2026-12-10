/**
 * Character panel: level and XP, attributes (spend points), derived stats, skills by category
 * (learn with skill points), active status effects, deaths and achievements.
 */
import { Panel, type UiHost } from './base';
import { h, clear } from '../dom';
import { button, bar, setBar } from '../widgets';
import { t, L, hasKey } from '../../i18n';
import { errorText, fmt } from '../format';
import { attribute, stat } from '../../../sim/actor/stats';
import { canUnlockSkill, xpForLevel } from '../../../sim/actor/progression';
import { ATTRIBUTES, type AttrId } from '../../../sim/content/types';

const SHOWN_STATS = ['max_health', 'max_stamina', 'carry_weight', 'move_speed', 'jump_power', 'melee_damage', 'ranged_damage', 'armor', 'crit_chance', 'gather_speed', 'craft_speed', 'craft_quality', 'research_speed', 'cold_resist', 'heat_resist', 'xp_gain'];

export class CharacterPanel extends Panel {
  constructor(host: UiHost) {
    super('character', t('panel.character'), host, 'wide');
    this.interval = 0.5;
  }

  protected signature(): string {
    const p = this.player;
    if (!p) return '';
    const ctx = this.session.sim.ctx;
    return [p.progression.level, Math.floor(p.progression.xp), p.attributes.unspent, JSON.stringify(p.attributes.base), p.skills.unlocked.join(','), p.skills.points,
      p.effects.map((e) => `${e.id}:${e.stacks}:${Math.ceil((e.expiresAt - ctx.now) / 5)}`).join(','), ctx.transient.statVersion, p.status.deaths, p.progression.achievements.length].join('|');
  }

  protected render(): void {
    const p = this.player;
    clear(this.body);
    if (!p) return;
    const ctx = this.session.sim.ctx;
    const content = this.content;
    const bg = content.maps.backgrounds.get(p.identity.background);
    const need = xpForLevel(p.progression.level);
    const xpBar = bar(t('char.xp', { xp: Math.floor(p.progression.xp), next: need }), '#a070e0', '★');
    setBar(xpBar, p.progression.xp, need, t('char.xp', { xp: Math.floor(p.progression.xp), next: need }));
    const head = h('div.char-head', null,
      h('div.char-name', null, p.identity.name),
      h('div.dim', null, `${bg ? L(bg.name) : ''} · ${t('char.level', { n: p.progression.level })} · ${t(`mode.${p.status.mode}`)} · ${t('char.deaths', { n: p.status.deaths })}`),
      xpBar.root,
    );
    // Attributes.
    const attrs = h('div.char-col', null, h('div.section-title', null, `${t('char.attributes')} · ${t('char.unspent', { n: p.attributes.unspent })}`));
    for (const a of ATTRIBUTES) {
      const def = content.maps.attributes.get(a);
      const val = attribute(ctx, p, a as AttrId);
      const base = p.attributes.base[a as AttrId];
      const plus = button('+', () => { const r = this.cmd({ type: 'attr', attr: a }); if (!r.ok) this.host.toast(errorText(r.error ?? ''), 'warn'); this.invalidate(); }, 'small');
      plus.disabled = p.attributes.unspent <= 0 || (def ? base >= def.max : false);
      attrs.appendChild(h('div.kv', { 'data-tip': def?.desc ? L(def.desc) : '' }, h('span', null, def ? L(def.name, a) : a), h('span.v', null, fmt(val, 1), val !== base ? h('span.dim', null, ` (${base})`) : null), plus));
    }
    // Stats.
    const stats = h('div.char-col', null, h('div.section-title', null, t('char.stats')));
    for (const id of SHOWN_STATS) {
      const def = content.maps.stats.get(id);
      if (!def) continue;
      const v = stat(ctx, p, id);
      const unit = def.unit ?? '';
      const shown = id === 'crit_chance' ? `${fmt(v * 100, 1)}%` : id.endsWith('_speed') && !unit || id === 'xp_gain' || id === 'craft_quality' ? `×${fmt(v, 2)}` : `${fmt(v, 1)}${unit ? ` ${unit}` : ''}`;
      stats.appendChild(h('div.kv', null, h('span', null, L(def.name, id)), h('span.v', null, shown)));
    }
    // Effects.
    const eff = h('div.char-col', null, h('div.section-title', null, t('char.effects')));
    if (!p.effects.length) eff.appendChild(h('div.dim', null, t('common.none')));
    for (const e of p.effects) {
      const def = content.effect(e.id);
      const left = e.expiresAt < 0 ? '∞' : `${Math.max(0, Math.ceil(e.expiresAt - ctx.now))}s`;
      eff.appendChild(h('div', { class: `kv effect ${def?.kind ?? ''}`, 'data-tip': def ? t(`effkind.${def.kind}`) : '' }, h('span', null, `${def ? L(def.name, e.id) : e.id}${e.stacks > 1 ? ` ×${e.stacks}` : ''}`), h('span.v', null, left)));
    }
    if (p.progression.achievements.length) {
      eff.appendChild(h('div.section-title', null, t('char.achievements')));
      for (const a of p.progression.achievements) eff.appendChild(h('div.dim', null, `🏆 ${hasKey(`ach.${a}`) ? t(`ach.${a}`) : a}`));
    }
    // Skills.
    const skills = h('div.skills', null, h('div.section-title', null, `${t('char.skills')} · ${t('char.skillPoints', { n: p.skills.points })}`));
    const byCat = new Map<string, typeof content.maps.skills extends Map<string, infer S> ? S[] : never>();
    for (const s of content.list('skills')) {
      const list = byCat.get(s.category) ?? [];
      list.push(s);
      byCat.set(s.category, list);
    }
    for (const [cat, list] of byCat) {
      const group = h('div.skill-group', null, h('div.skill-cat', null, hasKey(`skillcat.${cat}`) ? t(`skillcat.${cat}`) : cat));
      list.sort((a, b) => a.tier - b.tier || a.id.localeCompare(b.id));
      for (const s of list) {
        const owned = p.skills.unlocked.includes(s.id);
        const err = owned ? null : canUnlockSkill(ctx, p, s.id);
        const prereq = s.prerequisites.map((x) => L(content.maps.skills.get(x)?.name, x)).join(', ');
        const tip = [s.desc ? L(s.desc) : '', prereq ? t('research.locked', { list: prereq }) : '', s.requiresLevel ? t('char.level', { n: s.requiresLevel }) : ''].filter(Boolean).join('\n');
        const learn = owned ? null : button(t('char.learn'), () => { const r = this.cmd({ type: 'skill', skill: s.id }); if (!r.ok) this.host.toast(errorText(r.error ?? ''), 'warn'); this.invalidate(); }, 'small');
        if (learn) learn.disabled = !!err;
        group.appendChild(h('div', { class: `skill ${owned ? 'owned' : err ? 'locked' : 'avail'}`, 'data-tip': tip },
          h('span.sname', null, `${owned ? '✔ ' : ''}${L(s.name, s.id)}`), h('span.dim', null, `T${s.tier} · ${s.cost}`), learn));
      }
      skills.appendChild(group);
    }
    this.body.append(head, h('div.char-layout', null, attrs, stats, eff), skills);
  }
}
