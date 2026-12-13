/**
 * Quest log (J): the player's errands with their request, progress, reward, time left and where to
 * go next, with a button to give one up; reputation with each village; the errands finished lately.
 */
import { Panel, type UiHost } from './base';
import { h, clear } from '../dom';
import { button } from '../widgets';
import { getLang, t } from '../../i18n';
import { errorText } from '../format';
import { audio } from '../../audio';
import { clockText } from '../format';
import { MAX_ACTIVE, questsOf, type QuestsState } from '../../../sim/settlement/quests';
import { villageList } from '../../../sim/settlement/villages';
import { questCount, questDesc, questHint, questName, questReward, questTime, standingName } from '../quest-text';

export class QuestPanel extends Panel {
  constructor(host: UiHost) {
    super('quests', t('panel.quests'), host, 'wide');
    this.interval = 0.5;
  }

  private state(): QuestsState | undefined {
    return this.session.sim.state.ext.quests as QuestsState | undefined;
  }

  protected signature(): string {
    const p = this.player;
    if (!p) return '-';
    const ctx = this.session.sim.ctx;
    const qs = questsOf(ctx, p.id).map((q) => `${q.id}:${questCount(ctx, q).have}:${questHint(ctx, q, p.location.x)}:${questTime(ctx, q)}`).join(',');
    const s = this.state();
    return `${qs}|${s?.log.length ?? 0}:${s?.log[0]?.id ?? ''}|${JSON.stringify(s?.rep ?? {})}|${getLang()}`;
  }

  private abandon(id: string): void {
    const r = this.cmd({ type: 'questAbandon', quest: id });
    if (!r.ok) this.host.toast(errorText(r.error ?? 'failed'), 'warn');
    else audio.play('click');
    this.invalidate();
  }

  protected render(): void {
    clear(this.body);
    const p = this.player;
    if (!p) return;
    const ctx = this.session.sim.ctx;
    const lang = getLang();
    const list = questsOf(ctx, p.id);
    const active = h('div.char-col.quest-active', null, h('div.section-title', null, t('quest.active', { n: list.length, m: MAX_ACTIVE })));
    if (!list.length) active.appendChild(h('div.dim', null, t('quest.none')));
    for (const q of list) {
      const c = questCount(ctx, q);
      const v = q.village ? villageList(ctx).find((x) => x.id === q.village) : undefined;
      const from = `${lang === 'ko' ? q.giverName.ko : q.giverName.en}${v ? ` · ${lang === 'ko' ? v.name.ko : v.name.en}` : ''}`;
      const pct = c.need ? Math.min(100, (c.have / c.need) * 100) : 0;
      active.appendChild(h('div.quest-card', { class: `quest-card${c.ready ? ' ready' : ''}` },
        h('div.quest-head', null, h('span.quest-name', null, questName(ctx, q)), h('span.quest-count', null, c.text)),
        h('div.dim', null, t('quest.from', { who: from })),
        h('div.quest-desc', null, `“${questDesc(ctx, q)}”`),
        q.place ? null : h('div.hgoal-track', null, h('div.hgoal-fill', { style: `width:${pct.toFixed(1)}%` })),
        h('div.quest-hint', null, questHint(ctx, q, p.location.x)),
        h('div.dim', null, `${t('quest.reward')}: ${questReward(ctx, q)} · ${questTime(ctx, q)}`),
        h('div.row', null, button(t('quest.abandon'), () => this.abandon(q.id), 'small'))));
    }
    // Reputation with the villages met so far.
    const s = this.state();
    const rep = h('div.char-col', null, h('div.section-title', null, t('quest.reputation')));
    const villages = villageList(ctx);
    if (!villages.length) rep.appendChild(h('div.dim', null, t('quest.noVillages')));
    for (const v of villages) {
      const n = s?.rep[v.id]?.[p.id] ?? 0;
      rep.appendChild(h('div.kv', null, h('span', null, lang === 'ko' ? v.name.ko : v.name.en), h('span.v', null, `${standingName(n)} (${n})`)));
    }
    rep.appendChild(h('div.hint', null, t('quest.repHint')));
    rep.appendChild(h('div.section-title', null, t('quest.history')));
    const mine = (s?.log ?? []).filter((e) => e.player === p.id).slice(0, 10);
    if (!mine.length) rep.appendChild(h('div.dim', null, t('quest.noHistory')));
    for (const e of mine) {
      const name = questName(ctx, { def: e.def, giver: '', count: 0, coin: 0, rep: 0 });
      rep.appendChild(h('div.kv', null, h('span', null, `${t(`quest.outcome.${e.outcome}`)} · ${name}`), h('span.v', null, e.outcome === 'done' ? t('quest.coin', { n: Math.round(e.coin) }) : clockText(e.time))));
    }
    this.body.appendChild(h('div.char-cols', null, active, rep));
  }
}
