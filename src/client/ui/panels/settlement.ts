/**
 * Settlement panels.
 *
 * SettlerPanel (right-click a settler or a traveller): who they are (traits), how they feel (mood
 * with every part that makes it up, needs, a fever), what they do (job buttons, current task,
 * skills, what they carry), their home and opinion of you, relationships, and Talk / Give buttons
 * that run the real commands.
 *
 * VillagePanel (N): every house with its verdict and occupant, every settler with mood and job (a
 * click opens their panel), the merchant's visit, what the event director has under way (raids,
 * festivals, travellers, fevers), the village news from the chronicle, and the work-priority grid
 * (each cell runs the npcWork command: click 1 → 2 → 3 → off, right-click backwards).
 */
import { Panel, invSig, type UiHost } from './base';
import { h } from '../dom';
import { bar, button, setBar, slotEl, fillSlot } from '../widgets';
import { getLang, L, t } from '../../i18n';
import { clockText, errorText, fmt, itemName, resolveParams, tradeName } from '../format';
import { bindItemTip } from '../tooltip';
import { audio } from '../../audio';
import { DAY } from '../../../sim/state';
import { JOBS, MAX_PRIORITY, npcName, relationOf, WORK_TYPES, workPriority, type NpcState, type SettlementState, type WorkType } from '../../../sim/settlement/state';
import { villageList } from '../../../sim/settlement/villages';
import { moodLabel, moodParts } from '../../../sim/settlement/npcs';
import { offerFor, questsOf, reputation } from '../../../sim/settlement/quests';
import { questCount, questDesc, questName, questReward, questTime, standingName } from '../quest-text';
import { goalProgress } from '../../../sim/settlement/goals';
import type { GoalReward } from '../../../sim/content/types';
import { heldTool, toolUsesOf, villageStock, type ToolUse } from '../../../sim/settlement/stores';
import { planList } from '../../../sim/settlement/construction';
import { TALK_RANGE } from '../../../sim/settlement/commands';
import { raidAlarm } from '../../../sim/settlement/director';
import { merchantKind, merchantKinds } from '../../../sim/settlement/merchant';
import { wrapDx } from '../../../sim/world/constants';
import { paintPlayer, PLAYER_FW, type Appearance } from '../../art/sprites';
import { ADULT_AGE, ageGrey, ageOf, buildOf, stageOf } from '../../../sim/settlement/body';
import { childrenOf, kin } from '../../../sim/settlement/family';
import { bufToCanvas } from '../../render/art';

/** A settler's face and shoulders (the idle frame's top 16 rows), as an image URL, kept per look. */
const portraits = new Map<string, string>();
function portraitUrl(a: Appearance, elder = false): string {
  const key = JSON.stringify(a) + (elder ? ':elder' : '');
  let url = portraits.get(key);
  if (!url) {
    const sheet = bufToCanvas(paintPlayer(a, { elder }));
    const c = document.createElement('canvas');
    c.width = PLAYER_FW;
    c.height = 16;
    c.getContext('2d')!.drawImage(sheet, 0, 0, PLAYER_FW, 16, 0, 0, PLAYER_FW, 16);
    url = c.toDataURL();
    portraits.set(key, url);
  }
  return url;
}

const MOOD_COLOR: Record<string, string> = { happy: '#6ad04a', content: '#a0d050', okay: '#e0c040', unhappy: '#e08040', miserable: '#e04040' };

function village(host: UiHost): SettlementState | undefined {
  return host.session.sim.state.ext.settlement as SettlementState | undefined;
}

/** A goal's reward in words: "농사 숙련 +1 · 선물 · 의욕 1일". */
function rewardText(r: GoalReward): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(r.skills ?? {})) parts.push(t('reward.skill', { skill: t(`npcskill.${k}`), n: v }));
  if (r.opinion) parts.push(t('reward.opinion', { n: r.opinion }));
  if (r.gift) parts.push(t('reward.gift'));
  if (r.inspired) parts.push(t('reward.inspired', { n: r.inspired }));
  return parts.join(' · ');
}

export class SettlerPanel extends Panel {
  npcId = '';

  constructor(host: UiHost) {
    super('settler', t('panel.settler'), host, 'wide');
    this.interval = 0.5;
  }

  private npc(): NpcState | undefined {
    return village(this.host)?.npcs[this.npcId];
  }

  protected signature(): string {
    const n = this.npc();
    if (!n || n.role === 'merchant') {
      queueMicrotask(() => this.host.close(this.id));
      return 'gone';
    }
    const p = this.player;
    const inv = this.session.sim.state.inventories[n.inventoryId];
    const house = n.home ? village(this.host)?.houses[n.home] : undefined;
    return [
      n.job, n.task.kind, Math.round(n.mood), Math.round(n.hp), n.memories.map((m) => `${m.id}${m.mood}`).join(','),
      Math.round(n.needs.hunger / 5), Math.round(n.needs.rest / 5), Math.round(n.needs.social / 5), invSig(inv?.slots), n.leaving ? 1 : 0,
      house ? `${house.ok}${house.reason ?? ''}${house.comfort}` : '-', p ? n.opinion[p.id] ?? 0 : 0, JSON.stringify(n.stats), JSON.stringify(n.skills), getLang(),
      Object.values(village(this.host)?.npcs ?? {}).map((o) => `${o.id}:${Math.round(n.opinion[o.id] ?? 0)}`).join(','),
      n.role, n.sickUntil !== undefined ? Math.ceil((n.sickUntil - this.session.sim.ctx.now) / (DAY / 24)) : '-', n.departAt ?? '-',
      n.goal?.id ?? '-', n.inspiredUntil !== undefined ? Math.ceil((n.inspiredUntil - this.session.sim.ctx.now) / (DAY / 24)) : '-',
      n.role === 'villager' && p ? this.errandSig(n, p.id) : '',
    ].join('|');
  }

  private errandSig(n: NpcState, playerId: string): string {
    const ctx = this.session.sim.ctx;
    const mine = questsOf(ctx, playerId).find((q) => q.giver === n.id);
    if (mine) return `q:${mine.id}:${questCount(ctx, mine).text}:${questsOf(ctx, playerId).length}`;
    const o = offerFor(ctx, n.id, playerId);
    return `o:${o ? `${o.def}:${o.count}` : '-'}:${questsOf(ctx, playerId).length}:${n.village ? reputation(ctx, n.village, playerId) : 0}`;
  }

  /** A villager's errand: today's offer with a button to take it, or the player's errand for them. */
  private errand(n: NpcState, playerId: string): HTMLElement {
    const ctx = this.session.sim.ctx;
    const box = h('div.quest-box', null, h('div.section-title', null, `❔ ${t('quest.errand')}`));
    const mine = questsOf(ctx, playerId).find((q) => q.giver === n.id);
    const quest = (type: 'questAccept' | 'questTurnIn', arg: string) => {
      const r = type === 'questAccept' ? this.cmd({ type, npc: arg }) : this.cmd({ type, quest: arg });
      if (!r.ok) this.host.toast(errorText(r.error ?? 'failed'), 'warn');
      else audio.play(type === 'questTurnIn' ? 'pickup' : 'click');
      this.invalidate();
    };
    if (mine) {
      const c = questCount(ctx, mine);
      box.appendChild(h('div.quest-offer', null,
        h('div.quest-head', null, h('span.quest-name', null, questName(ctx, mine)), h('span.quest-count', null, c.text)),
        h('div.quest-desc', null, `“${questDesc(ctx, mine)}”`),
        h('div.dim', null, `${t('quest.reward')}: ${questReward(ctx, mine)} · ${questTime(ctx, mine)}`),
        c.ready ? h('div.row', null, button(t('quest.turnIn'), () => quest('questTurnIn', mine.id), 'small primary')) : h('div.dim', null, t('quest.notYet'))));
    } else {
      const o = offerFor(ctx, n.id, playerId);
      if (!o) box.appendChild(h('div.dim', null, t('quest.noOffer')));
      else {
        box.appendChild(h('div.quest-offer', null,
          h('div.quest-head', null, h('span.quest-name', null, questName(ctx, o))),
          h('div.quest-desc', null, `“${questDesc(ctx, o)}”`),
          h('div.dim', null, `${t('quest.reward')}: ${questReward(ctx, o)} · ${questTime(ctx, o)}`),
          h('div.row', null, button(t('quest.accept'), () => quest('questAccept', n.id), 'small primary'))));
      }
    }
    if (n.village) {
      const rep = reputation(ctx, n.village, playerId);
      box.appendChild(h('div.dim', null, t('quest.repLine', { s: standingName(rep), n: rep })));
    }
    return box;
  }

  private run(type: 'npcTalk' | 'npcGift'): void {
    const r = this.cmd({ type, npc: this.npcId });
    if (!r.ok) this.host.toast(errorText(r.error ?? 'failed'), 'warn');
    else audio.play(type === 'npcGift' ? 'pickup' : 'click');
    this.invalidate();
  }

  private setJob(job: string): void {
    const r = this.cmd({ type: 'npcJob', npc: this.npcId, job });
    if (!r.ok) this.host.toast(errorText(r.error ?? 'failed'), 'warn');
    else audio.play('click');
    this.invalidate();
  }

  protected render(): void {
    const n = this.npc();
    this.body.replaceChildren();
    if (!n) return;
    const ctx = this.session.sim.ctx;
    const p = this.player;
    const lang = getLang();
    const visitor = n.role === 'visitor', villager = n.role === 'villager', outsider = visitor || villager;
    const home = villager && n.village ? villageList(ctx).find((v) => v.id === n.village) : undefined;
    this.titleEl.textContent = `${t(visitor ? 'panel.visitor' : villager ? 'panel.villager' : 'panel.settler')} — ${npcName(n, lang)}`;
    const label = moodLabel(n.mood);
    const sickHours = n.sickUntil !== undefined && n.sickUntil > ctx.now ? Math.max(1, Math.ceil((n.sickUntil - ctx.now) / (DAY / 24))) : 0;
    const inspiredHours = n.inspiredUntil !== undefined && n.inspiredUntil > ctx.now ? Math.max(1, Math.ceil((n.inspiredUntil - ctx.now) / (DAY / 24))) : 0;

    // ── who ──
    const traits = h('div.chips', null, ...n.traits.map((id) => {
      const tr = this.content.maps.traits.get(id);
      return h('span.chip', { 'data-tip': tr?.desc ? L(tr.desc) : '' }, tr ? L(tr.name, id) : id);
    }));
    const moodBar = bar(t('settler.mood', { n: Math.round(n.mood), label: t(`mood.${label}`) }), MOOD_COLOR[label] ?? '#e0c040', '☺');
    setBar(moodBar, n.mood, 100, t('settler.mood', { n: Math.round(n.mood), label: t(`mood.${label}`) }));
    const hpBar = bar(t('settler.hp', { n: Math.ceil(n.hp), m: n.maxHp }), '#e04848', '♥');
    setBar(hpBar, n.hp, n.maxHp, t('settler.hp', { n: Math.ceil(n.hp), m: n.maxHp }));
    const day = Math.floor(n.arrivedAt / DAY) + 1;
    // Age, life stage, build and height; the tooltip says what they change.
    const age = ageOf(ctx, n), stage = stageOf(age), build = buildOf(n.appearance);
    const heightKey = (n.appearance.height ?? 0) < 0 ? 'short' : (n.appearance.height ?? 0) > 0 ? 'tall' : 'mid';
    const bodyLine = h('div.dim', { 'data-tip': [t(`stage.tip.${stage}`), t(`build.tip.${build}`)].filter(Boolean).join('\n') },
      `${t('settler.age', { n: Math.floor(age) })} · ${t(`stage.${stage}`)} · ${t('settler.build', { b: t(`body.${n.appearance.body}`) })} · ${t(`height.${heightKey}`)}`);
    const look = { ...n.appearance, grey: Math.max(n.appearance.grey ?? 0, ageGrey(age)) };
    const head = h('div.char-head', null,
      h('div.char-title', null, h('img.portrait', { src: portraitUrl(look, stage === 'elder'), alt: '' }), h('div.char-name', null, npcName(n, lang))),
      bodyLine,
      h('div.dim', null, `${visitor ? t('settler.visitor', { when: clockText(n.departAt ?? ctx.now) }) : villager ? t('settler.villagerOf', { village: home ? (lang === 'ko' ? home.name.ko : home.name.en) : '?' }) : t('settler.arrived', { d: day })} · ${t('settler.doing', { task: t(`task.${n.task.kind}`) })}`),
      h('div.section-title', null, t('settler.traits')), traits,
      moodBar.root, hpBar.root,
      sickHours ? h('div.warn-note', null, `🤒 ${t('settler.sick', { h: sickHours })}`) : null,
      inspiredHours ? h('div.good-note', null, `✦ ${t('settler.inspired', { h: inspiredHours })}`) : null,
      !outsider && (n.leaving || n.unhappySince !== undefined) ? h('div.warn-note', null, t('settler.leaving')) : null,
    );

    // ── feelings ──
    const feel = h('div.char-col', null, h('div.section-title', null, t('settler.thoughts')));
    const parts = moodParts(ctx, n).sort((a, b) => a.value - b.value);
    for (const part of parts) {
      const text = t(part.key, resolveParams(this.content, part.params ?? {}));
      feel.appendChild(h('div.kv', null, h('span', null, text), h('span.v', { style: `color:${part.value >= 0 ? 'var(--good)' : 'var(--bad)'}` }, `${part.value > 0 ? '+' : ''}${fmt(part.value, 1)}`)));
    }
    feel.appendChild(h('div.section-title', null, t('settler.needs')));
    const needIcon: Record<string, [string, string]> = { hunger: ['🍖', '#d09040'], rest: ['☾', '#7090e0'], social: ['☻', '#c070c0'] };
    for (const k of ['hunger', 'rest', 'social'] as const) {
      const b = bar(t(`need.${k}`), needIcon[k]![1], needIcon[k]![0]);
      setBar(b, n.needs[k], 100, `${t(`need.${k}`)} ${Math.round(n.needs[k])}`);
      feel.appendChild(b.root);
    }

    // ── work ──
    const work = h('div.char-col', null, h('div.section-title', null, t('settler.job')));
    if (outsider) work.appendChild(h('div.dim', null, t(villager ? 'settler.villagerNote' : 'settler.visitorNote')));
    if (villager && p) work.appendChild(this.errand(n, p.id));
    else if (n.child) work.appendChild(h('div.dim', null, t('settler.childNote', { n: Math.max(0, ADULT_AGE - Math.floor(age)) })));
    else {
      work.appendChild(h('div.chips', null, ...JOBS.map((j) => {
        const el = h('button.chip', { class: `chip${n.job === j ? ' on' : ''}`, 'data-tip': t(`job.${j}.d`), onclick: () => this.setJob(j) }, t(`job.${j}`));
        return el;
      })));
      work.appendChild(h('div.dim', null, t(`job.${n.job}.d`)));
    }
    work.appendChild(h('div.section-title', null, t('settler.skills')));
    for (const k of ['farming', 'hauling', 'building', 'combat'] as const) work.appendChild(h('div.kv', null, h('span', null, t(`npcskill.${k}`)), h('span.v', null, fmt(n.skills[k] ?? 0, 1))));
    work.appendChild(h('div.dim', null, t('settler.stats', { h: n.stats.harvested, c: n.stats.hauled, b: n.stats.built ?? 0, k: n.stats.kills, m: n.stats.meals })));
    if (n.stats.taught || n.stats.learned) work.appendChild(h('div.dim', null, t('settler.lessons', { t: n.stats.taught ?? 0, l: n.stats.learned ?? 0 })));
    const uses = toolUsesOf(n);
    if (uses.length) {
      work.appendChild(h('div.section-title', null, t('settler.tools')));
      for (const u of uses) {
        const tool = heldTool(ctx, n, u);
        const st = tool ? ctx.state.inventories[n.inventoryId]?.slots[tool.slot] : undefined;
        const left = tool?.def.durability ? ` (${Math.ceil(st?.inst?.durability ?? tool.def.durability)}/${tool.def.durability})` : '';
        work.appendChild(h('div.kv', { 'data-tip': t(`tool.${u}.d`) }, h('span', null, t(`tool.${u}`)),
          h('span.v', { style: tool ? '' : 'color:var(--warn)' }, tool ? `${L(tool.def.name, tool.def.id)}${left}` : t('settler.noTool'))));
      }
    }
    if (!outsider && !n.child) {
      work.appendChild(h('div.section-title', null, t('settler.goal')));
      const gp = goalProgress(ctx, n);
      if (gp) {
        const name = L(gp.def.name, gp.def.id);
        const b = bar(name, '#e0b040', '★');
        setBar(b, gp.value, gp.target, `${fmt(gp.value, 1)} / ${gp.target}`);
        b.root.classList.remove('low'); // a goal just begun is not a warning
        work.appendChild(h('div.goal', { 'data-tip': gp.def.desc ? L(gp.def.desc) : '' },
          h('div.goal-name', null, name),
          gp.def.desc ? h('div.dim.goal-desc', null, L(gp.def.desc)) : null,
          b.root,
          gp.def.reward ? h('div.goal-reward', null, t('settler.reward', { list: rewardText(gp.def.reward) })) : null));
      } else work.appendChild(h('div.dim', null, t('settler.noGoal')));
      if (n.goalsDone?.length) work.appendChild(h('div.dim', null, t('settler.goalsDone', { n: n.goalsDone.length })));
    }
    work.appendChild(h('div.section-title', null, t('settler.carrying')));
    const inv = this.session.sim.state.inventories[n.inventoryId];
    const slots = h('div.slot-row');
    let any = false;
    for (const s of inv?.slots ?? []) {
      if (!s) continue;
      any = true;
      const el = slotEl();
      fillSlot(el, this.content, s);
      bindItemTip(el, this.content, () => s);
      slots.appendChild(el);
    }
    work.appendChild(any ? slots : h('div.dim', null, t('settler.nothing')));

    // ── home and you ──
    const sv = village(this.host);
    const house = n.home ? sv?.houses[n.home] : undefined;
    const homeText = visitor ? t('settler.visiting') : villager ? t('settler.villageHome') : !house ? t('settler.homeless') : house.ok ? t('settler.homeOk', { n: fmt(house.comfort, 1) }) : t('settler.homeBad', { reason: t(`house.reason.${house.reason ?? 'not_enclosed'}`) });
    const near = p ? Math.hypot(wrapDx(p.location.x, n.x, ctx.world.width), p.location.y - n.y) <= TALK_RANGE : false;
    const talk = button(t('settler.talk'), () => this.run('npcTalk'), 'primary');
    const gift = button(t('settler.gift'), () => this.run('npcGift'));
    gift.dataset.tip = t('settler.giftHint');
    talk.disabled = gift.disabled = !near || !!n.leaving;
    if (!near) talk.dataset.tip = errorText('too_far');
    // Relationships with the other settlers, warmest first.
    const others = Object.values(sv?.npcs ?? {}).filter((o) => o.id !== n.id && !o.leaving && (villager ? o.role === 'villager' && o.village === n.village : o.role === 'settler'))
      .sort((a, b) => (n.opinion[b.id] ?? 0) - (n.opinion[a.id] ?? 0) || (a.id < b.id ? -1 : 1));
    const rel = h('div.rel-list', null, h('div.section-title', null, t('settler.relations')));
    if (!others.length) rel.appendChild(h('div.dim', null, t('settler.noRelations')));
    const REL_COLOR = { friend: 'var(--good)', rival: 'var(--bad)', neutral: 'var(--text-dim, #9aa)' };
    for (const o of others) {
      const r = relationOf(n, o.id);
      const v = Math.round(n.opinion[o.id] ?? 0);
      // Family first: partner, parent, child or sibling says more than friend or rival.
      const fam = n.partner === o.id ? 'partner' : n.parents?.includes(o.id) ? 'parent' : o.parents?.includes(n.id) ? 'child' : kin(n, o) ? 'sibling' : null;
      rel.appendChild(h('div.kv.clickable', { onclick: () => { this.npcId = o.id; this.invalidate(); } },
        h('span', null, `${npcName(o, lang)} · ${fam ? t(`rel.${fam}`) : t(`rel.${r}`)}`),
        h('span.v', { style: `color:${fam ? 'var(--good)' : REL_COLOR[r]}` }, `${v > 0 ? '+' : ''}${v}`)));
    }
    // Family: partner, parents (also those gone), children.
    let family: HTMLElement | null = null;
    if (!outsider) {
      const all = sv?.npcs ?? {};
      const nameOf = (id: string) => (all[id] ? npcName(all[id]!, lang) : t('settler.gone'));
      const kids = childrenOf(ctx, n);
      const lines: HTMLElement[] = [];
      if (n.partner && all[n.partner]) lines.push(h('div.kv', null, h('span', null, t('settler.partner')), h('span.v', { style: 'color:var(--good)' }, `♥ ${nameOf(n.partner)}`)));
      if (n.parents?.length) lines.push(h('div.kv', null, h('span', null, t('settler.parents')), h('span.v', null, n.parents.map(nameOf).join(' · '))));
      if (kids.length) lines.push(h('div.kv', null, h('span', null, t('settler.children')), h('span.v', null, kids.map((k) => `${npcName(k, lang)} (${t('settler.age', { n: Math.floor(ageOf(ctx, k)) })})`).join(' · '))));
      if (lines.length) family = h('div.rel-list', null, h('div.section-title', null, t('settler.family')), ...lines);
    }
    const you = h('div.settler-foot', null,
      h('div.kv', null, h('span', null, t('settler.home')), h('span.v', { style: `color:${house?.ok || outsider ? 'var(--good)' : 'var(--bad)'}` }, homeText)),
      p ? h('div.kv', null, h('span', null, t('settler.opinion', { n: Math.round(n.opinion[p.id] ?? 0) })), h('span.v', null, '')) : null,
      h('div.row', null, talk, gift),
      family,
      rel,
    );
    this.body.append(head, h('div.char-layout', null, feel, work, h('div.char-col', null, you)));
  }
}

export class VillagePanel extends Panel {
  constructor(host: UiHost) {
    super('village', t('panel.village'), host, 'wide');
    this.interval = 1;
  }

  protected signature(): string {
    const s = village(this.host);
    if (!s) return `none|${getLang()}`;
    const npcs = Object.values(s.npcs).map((n) => `${n.id}${n.role}${n.job}${JSON.stringify(n.work ?? {})}${Math.round(n.mood)}${n.home ?? ''}${n.task.kind}`).join(',');
    const houses = Object.values(s.houses).map((hs) => `${hs.bed}${hs.ok}${hs.reason ?? ''}${hs.owner ?? ''}${hs.comfort}`).join(',');
    const now = this.session.sim.ctx.now;
    const d = s.director;
    const ev = d ? [d.pending?.warned ? 'w' : '', d.raid ? d.raid.ids.filter((id) => this.session.sim.state.creatures[id]).length : '-', d.festival ? Math.ceil((d.festival.until - now) / 10) : '-'].join(':') : '';
    const sick = Object.values(s.npcs).filter((n) => (n.sickUntil ?? 0) > now).map((n) => n.id).join(',');
    const plans = planList(this.session.sim.ctx).map((p) => `${p.id}${p.blocked ?? ''}`).join(',');
    const st = villageStock(this.session.sim.ctx);
    const stock = `${plans}|` + `${st.storehouses}:${st.meals}:${Object.values(st.tools).map((x) => `${x.stored}/${x.held}`).join(',')}`;
    return `${npcs}|${houses}|${s.incoming ?? ''}|${s.merchant.nextVisit}|${this.session.sim.state.history.length}|${ev}|${sick}|${stock}|${getLang()}`;
  }

  protected render(): void {
    this.body.replaceChildren();
    const ctx = this.session.sim.ctx;
    // Read-only: the UI never creates settlement state.
    const s: SettlementState = village(this.host) ?? { npcs: {}, houses: {}, nextArrival: 0, merchant: { nextVisit: 0, visits: 0 }, arrived: 0 };
    const lang = getLang();
    const settlers = Object.values(s.npcs).filter((n) => n.role === 'settler').sort((a, b) => a.arrivedAt - b.arrivedAt);

    const people = h('div.char-col', null, h('div.section-title', null, t('village.settlers', { n: settlers.length })));
    if (!settlers.length) people.appendChild(h('div.dim', null, t('village.none')));
    for (const n of settlers) {
      const label = moodLabel(n.mood);
      const row = h('div.kv.clickable', { onclick: () => this.host.open('settler', { npcId: n.id }) },
        h('span', null, `${npcName(n, lang)} · ${t('settler.age', { n: Math.floor(ageOf(ctx, n)) })} · ${t(`job.${n.job}`)}`),
        h('span.v', { style: `color:${MOOD_COLOR[label]}` }, `${Math.round(n.mood)} ${t(`mood.${label}`)}`),
      );
      people.appendChild(row);
    }
    if (s.incoming !== undefined) people.appendChild(h('div.good-note', null, t('village.incoming')));
    const m = Object.values(s.npcs).find((n) => n.role === 'merchant');
    people.appendChild(h('div.section-title', null, `⚖ ${t('village.merchant')}`));
    const kind = m ? merchantKind(ctx, m.trade) : undefined;
    if (m && kind) {
      people.appendChild(h('div.dim', null, t('village.merchantHereTrade', { trade: L(kind.name, kind.id), name: npcName(m, lang) })));
      if (kind.desc) people.appendChild(h('div.dim', null, L(kind.desc, '')));
    } else people.appendChild(h('div.dim', null, m ? t('village.merchantHere', { name: npcName(m, lang) }) : t('village.merchantNext', { d: Math.floor(Math.max(s.merchant.nextVisit, ctx.now) / DAY) + 1 })));
    const kinds = merchantKinds(ctx);
    if (kinds.length) {
      const list = kinds.map((k) => {
        const later = (k.after ?? 0) - s.merchant.visits;
        return later > 0 ? t('village.tradeLater', { trade: tradeName(this.content, k.id), n: later }) : tradeName(this.content, k.id);
      }).join(', ');
      people.appendChild(h('div.dim', { 'data-tip': kinds.map((k) => `${L(k.name, k.id)}: ${k.desc ? L(k.desc, '') : ''}`).join('\n') }, t('village.merchantTrades', { list })));
    }
    people.appendChild(this.events(s));

    const homes = h('div.char-col', null, h('div.section-title', null, t('village.houses')));
    const houses = Object.values(s.houses).sort((a, b) => (a.bed < b.bed ? -1 : 1));
    if (!houses.length) homes.appendChild(h('div.dim', null, t('village.noHouses')));
    for (const hs of houses) {
      const bed = ctx.state.objects[hs.bed];
      const owner = hs.owner ? s.npcs[hs.owner] : undefined;
      const status = hs.ok ? (owner ? t('village.owner', { name: npcName(owner, lang) }) : t('village.vacant')) : t(`house.reason.${hs.reason ?? 'not_enclosed'}`);
      homes.appendChild(h('div.kv', { 'data-tip': hs.ok ? t('settler.homeOk', { n: fmt(hs.comfort, 1) }) : '' },
        h('span', null, bed ? t('village.house', { x: bed.x, y: bed.y }) : hs.bed),
        h('span.v', { style: `color:${hs.ok ? 'var(--good)' : 'var(--bad)'}` }, status)));
    }

    if (village(this.host)) homes.append(this.stores(), this.plans(settlers));

    const news = h('div.char-col', null, h('div.section-title', null, t('village.news')));
    const items = this.session.sim.state.history.filter((e) => e.kind === 'settler' || e.kind === 'merchant' || e.kind === 'event').slice(-12).reverse();
    if (!items.length) news.appendChild(h('div.dim', null, t('village.noNews')));
    for (const e of items) news.appendChild(h('div.kv', null, h('span', null, t(e.text, resolveParams(this.content, e.data ?? {}))), h('span.v.dim', null, t('village.day', { d: e.day + 1 }))));

    this.body.append(h('div.char-layout', null, people, homes, news), this.priorities(settlers));
  }

  /** What the village has in its stores: storehouses, days of food, tools in store and in hand. */
  private stores(): HTMLElement {
    const st = villageStock(this.session.sim.ctx);
    const box = h('div.village-stores', null, h('div.section-title', null, `▤ ${t('village.stores')}`));
    box.appendChild(h('div.dim', null, st.storehouses ? t('village.storehouses', { n: st.storehouses }) : t('village.noStorehouse')));
    const low = st.days < 1;
    box.appendChild(h('div.kv', null, h('span', null, t('village.food')),
      h('span.v', { style: `color:${low ? 'var(--bad)' : 'var(--good)'}` }, st.meals ? t('village.foodDays', { n: st.meals, d: Number.isFinite(st.days) ? fmt(st.days, 1) : '∞' }) : t('village.foodNone'))));
    for (const u of ['farm', 'guard', 'shoot', 'build'] as ToolUse[]) {
      box.appendChild(h('div.kv', { 'data-tip': t(`tool.${u}.d`) }, h('span', null, t(`tool.${u}`)), h('span.v', null, t('village.toolCount', { s: st.tools[u].stored, h: st.tools[u].held }))));
    }
    return box;
  }

  /** Construction plans: how many, who builds them, and what they wait for. */
  private plans(settlers: NpcState[]): HTMLElement {
    const ctx = this.session.sim.ctx;
    const list = planList(ctx);
    const box = h('div.village-plans', null, h('div.section-title', null, `⌂ ${t('village.plans')}`));
    const builders = settlers.filter((n) => !n.leaving && workPriority(n, 'build') > 0).length;
    const removals = list.filter((p) => p.remove).length;
    box.appendChild(h('div.kv', null, h('span', null, removals ? t('village.planCountRemove', { n: list.length - removals, r: removals }) : t('village.planCount', { n: list.length })), h('span.v', null, t('village.builders', { n: builders }))));
    if (list.length && !builders) box.appendChild(h('div.warn-note', null, t('village.noBuilder')));
    const missing = new Map<string, number>();
    let waiting = 0;
    for (const p of list) {
      if (p.blocked === 'no_material') missing.set(p.item, (missing.get(p.item) ?? 0) + 1);
      else if (p.blocked) waiting++;
    }
    if (missing.size) {
      const names = [...missing].map(([item, k]) => `${itemName(this.content, item)} ${k}`).join(', ');
      box.appendChild(h('div.warn-note', null, t('village.planMissing', { list: names })));
    }
    if (waiting) box.appendChild(h('div.dim', null, t('village.planWaiting', { n: waiting })));
    box.appendChild(h('div.dim', null, t('village.planHint')));
    if (list.some((p) => p.by === this.player?.id)) {
      box.appendChild(button(t('village.planClear'), () => {
        const r = this.cmd({ type: 'planClear' });
        if (r.ok) audio.play('click');
        this.invalidate();
      }));
    }
    return box;
  }

  private setWork(npc: string, work: WorkType, level: number): void {
    const r = this.cmd({ type: 'npcWork', npc, work, level });
    if (!r.ok) this.host.toast(errorText(r.error ?? 'failed'), 'warn');
    else audio.play('click');
    this.invalidate();
  }

  /** Who does what first: one row per settler, one cycling button per kind of work. */
  private priorities(settlers: NpcState[]): HTMLElement {
    const lang = getLang();
    const box = h('div.prio-box', null, h('div.section-title', null, t('village.priorities')), h('div.dim', null, t('village.prioHint')));
    const list = settlers.filter((n) => !n.leaving);
    if (!list.length) return box;
    const head = h('tr', null, h('th', null, ''), ...WORK_TYPES.map((w) => h('th', { 'data-tip': t(`work.${w}.d`) }, t(`work.${w}`))), h('th', null, t('village.prioJob')));
    const rows = list.map((n) => h('tr', null,
      h('td.clickable', { onclick: () => this.host.open('settler', { npcId: n.id }) }, npcName(n, lang)),
      ...WORK_TYPES.map((w) => {
        const p = workPriority(n, w);
        const next = p === 0 ? 1 : p >= MAX_PRIORITY ? 0 : p + 1;
        const prev = p === 0 ? MAX_PRIORITY : p - 1;
        return h('td', null, h('button.prio', {
          class: `prio p${p}`, 'data-work': w, 'data-npc': n.id,
          'data-tip': t('village.prioCell', { name: npcName(n, lang), work: t(`work.${w}`), skill: fmt(n.skills[w === 'farm' ? 'farming' : w === 'haul' ? 'hauling' : w === 'build' ? 'building' : 'combat'] ?? 0, 1) }),
          onclick: () => this.setWork(n.id, w, next),
          oncontextmenu: ((e: Event) => { e.preventDefault(); this.setWork(n.id, w, prev); }) as EventListener,
        }, p ? String(p) : '–'));
      }),
      h('td.dim', null, t(`job.${n.job}`)),
    ));
    box.appendChild(h('table.prio-grid', null, h('thead', null, head), h('tbody', null, ...rows)));
    return box;
  }

  /** What the event director has going on: only what the village could know (an announced raid, not a surprise). */
  private events(s: SettlementState): HTMLElement {
    const ctx = this.session.sim.ctx;
    const lang = getLang();
    const box = h('div.village-events', null, h('div.section-title', null, `📅 ${t('village.events')}`));
    const d = s.director;
    const lines: HTMLElement[] = [];
    if (d?.pending?.kind === 'raid' && d.pending.warned) lines.push(h('div.warn-note', null, `⚔ ${t('village.raidSoon')}`));
    if (d?.raid) {
      const left = d.raid.ids.filter((id) => ctx.state.creatures[id]).length;
      const sp = this.content.maps.species.get(d.raid.species);
      lines.push(h('div.warn-note', null, `⚔ ${t('village.raidOn', { name: sp ? L(sp.name, sp.id) : d.raid.species, n: left, m: d.raid.size })}`));
    }
    if (d?.raid || d?.pending?.kind === 'raid' && d.pending.warned) {
      const people = Object.values(s.npcs).filter((n) => n.role === 'settler' && !n.leaving);
      const guards = people.filter((n) => n.task.kind === 'guard').length;
      const hiding = people.filter((n) => n.task.kind === 'shelter' || n.task.kind === 'go_home' || n.task.kind === 'sleep' && !!n.task.target).length;
      const alarm = raidAlarm(ctx);
      const side = alarm?.side ?? d.raid?.side ?? d.pending?.side ?? 1;
      const where = t(`village.rally.${alarm?.at ?? 'centre'}`, { side: t(side > 0 ? 'side.east' : 'side.west') });
      lines.push(h('div.dim', null, t('village.raidDefenseAt', { where, g: guards, s: hiding })));
    }
    if (d?.festival && d.festival.until > ctx.now) lines.push(h('div.good-note', null, `♪ ${t('village.festivalOn', { s: Math.ceil(d.festival.until - ctx.now) })}`));
    const v = Object.values(s.npcs).find((n) => n.role === 'visitor' && !n.leaving);
    if (v) lines.push(h('div.kv.clickable', { onclick: () => this.host.open('settler', { npcId: v.id }) }, h('span', null, `🎒 ${t('village.visitorHere', { name: npcName(v, lang) })}`), h('span.v', null, clockText(v.departAt ?? ctx.now))));
    const sick = Object.values(s.npcs).filter((n) => n.role === 'settler' && (n.sickUntil ?? 0) > ctx.now);
    if (sick.length) lines.push(h('div.dim', null, `🤒 ${t('village.sick', { names: sick.map((n) => npcName(n, lang)).join(', ') })}`));
    if (!lines.length) lines.push(h('div.dim', null, t('village.quiet')));
    box.append(...lines);
    return box;
  }
}
