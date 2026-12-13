/**
 * Words for quests, shared by the villager panel, the HUD tracker and the quest log: name and
 * request in the player's language, how far along, what it pays, time left, where to go next.
 */
import type { SimContext } from '../../sim/context';
import { DAY } from '../../sim/state';
import { wrapDx } from '../../sim/world/constants';
import { questProgress, questTarget, questText, standing, type QuestOffer, type QuestState } from '../../sim/settlement/quests';
import { getLang, t } from '../i18n';
import { itemName } from './format';

export function questName(ctx: SimContext, q: QuestOffer): string {
  return questText(ctx, q, getLang() === 'ko' ? 'ko' : 'en').name;
}

export function questDesc(ctx: SimContext, q: QuestOffer): string {
  return questText(ctx, q, getLang() === 'ko' ? 'ko' : 'en').desc;
}

/** "금화 30 · 붕대 2 · 평판 +1". */
export function questReward(ctx: SimContext, q: QuestOffer): string {
  const parts = [t('quest.coin', { n: q.coin })];
  if (q.rewardItem) parts.push(`${itemName(ctx.content, q.rewardItem.item)} ${q.rewardItem.count}`);
  parts.push(t('quest.rep', { n: q.rep }));
  return parts.join(' · ');
}

/** The deadline in words, from the time the offer would be taken (or the quest's due time). */
export function questTime(ctx: SimContext, q: QuestOffer | QuestState): string {
  const left = 'due' in q && q.due !== undefined ? q.due - ctx.now : q.time;
  if (left === undefined) return t('quest.noLimit');
  const h = Math.max(0, Math.ceil(left / (DAY / 24)));
  return h >= 48 ? t('quest.daysLeft', { n: Math.floor(h / 24) }) : t('quest.hoursLeft', { n: h });
}

/** "통나무 12/20", "늑대 2/5", "도착 전" / "다녀옴". */
export function questCount(ctx: SimContext, q: QuestState): { text: string; have: number; need: number; ready: boolean } {
  const pr = questProgress(ctx, q);
  if (q.place) return { text: t(pr.ready ? 'quest.visited' : 'quest.notVisited'), ...pr };
  return { text: `${pr.have}/${pr.need}`, ...pr };
}

/** What to do next, with a direction and distance when there is a place to walk to. */
export function questHint(ctx: SimContext, q: QuestState, px: number): string {
  const pr = questProgress(ctx, q);
  const giver = getLang() === 'ko' ? q.giverName.ko : q.giverName.en;
  const target = questTarget(ctx, q);
  const way = target ? (() => {
    const dx = wrapDx(px, target.x, ctx.world.width);
    const n = Math.round(Math.abs(dx));
    return n <= 6 ? t('quest.here') : t(dx < 0 ? 'quest.west' : 'quest.east', { n });
  })() : '';
  if (pr.ready) return `${t('quest.backTo', { name: giver })}${way ? ` · ${way}` : ''}`;
  if (target?.kind === 'place') return `${t('quest.goTo')} · ${way}`;
  return t(q.item ? 'quest.gather' : 'quest.hunt');
}

export function standingName(rep: number): string {
  return t(`rep.${standing(rep)}`);
}
