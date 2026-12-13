/**
 * Player commands for settlers: set a job, talk (once a quarter day per player: company and a
 * line about how they are doing), and give the selected item (medicine cures a fever, food is
 * eaten if they are hungry, anything else is carried; better gifts raise opinion more). Visitors
 * can be talked to and given things too, not given jobs.
 */
import { S } from '../../core/schema';
import { registerCommand } from '../commands';
import { notify, type SimContext } from '../context';
import type { PlayerState } from '../state';
import { DAY, HOTBAR } from '../state';
import { capacityFor, getInventory, Transaction } from '../actor/inventory';
import { wrapDx } from '../world/constants';
import { jobOfWork, MAX_PRIORITY, settlement, WORK_TYPES, workPriority, type NpcState, type WorkType } from './state';
import { feed, foodValue, isJob, isMedicine, isSick, moodLabel, recover, remember } from './npcs';
import { isNight } from './ai';
import { villagesState } from './villages';
import { offerFor, questProgress, questsOf } from './quests';

export const TALK_RANGE = 6;
export const TALK_COOLDOWN = DAY / 4;

const str = S.str();
const int = S.int();

function near(ctx: SimContext, p: PlayerState, n: NpcState, r: number): boolean {
  return Math.hypot(wrapDx(p.location.x, n.x, ctx.world.width), p.location.y - n.y) <= r;
}

function settlerFor(ctx: SimContext, id: string, visitorsToo = false): NpcState | string {
  const n = settlement(ctx).npcs[id];
  if (!n || n.hp <= 0) return 'no_npc';
  if (n.role !== 'settler' && !(visitorsToo && (n.role === 'visitor' || n.role === 'villager'))) return 'not_settler';
  if (n.leaving) return 'npc_leaving';
  return n;
}

/** What a settler says when talked to (i18n key under `talk.`). */
export function talkLine(ctx: SimContext, n: NpcState): string {
  const homeOk = !!(n.home && settlement(ctx).houses[n.home]?.ok);
  if (n.hurtAt !== undefined && ctx.now - n.hurtAt < 60) return 'talk.hurt';
  if (isSick(ctx, n)) return 'talk.sick';
  if (n.role === 'visitor') return 'talk.visitor';
  if (n.role === 'villager') {
    if (isNight(ctx.now)) return 'talk.villager.night';
    const lines = ['talk.villager.hello', 'talk.villager.market', 'talk.villager.life', n.mood >= 60 ? 'talk.villager.happy' : 'talk.villager.content'];
    return lines[ctx.rng(`talk:${n.id}`).int(0, lines.length - 1)]!;
  }
  if (n.needs.hunger < 30) return 'talk.hungry';
  if (n.child) {
    const lines = ['talk.child.play', 'talk.child.grow', 'talk.child.parents'];
    return lines[ctx.rng(`talk:${n.id}`).int(0, lines.length - 1)]!;
  }
  if (!homeOk) return 'talk.homeless';
  if (n.needs.rest < 25) return 'talk.tired';
  const label = moodLabel(n.mood);
  if (label === 'miserable' || label === 'unhappy') return 'talk.unhappy';
  const r = ctx.rng(`talk:${n.id}`);
  if (n.partner && settlement(ctx).npcs[n.partner] && r.chance(0.35)) return 'talk.partner';
  if (n.job !== 'idle' && r.chance(0.5)) return `talk.job.${n.job}`;
  return label === 'happy' ? 'talk.happy' : 'talk.content';
}

export function talkTo(ctx: SimContext, p: PlayerState, npcId: string): string | { data: unknown } {
  const n = settlerFor(ctx, npcId, true);
  if (typeof n === 'string') return n;
  if (!near(ctx, p, n, TALK_RANGE)) return 'too_far';
  let line = talkLine(ctx, n);
  // A villager with an errand for the player says so (or that it is done, when it is).
  if (n.role === 'villager' && !isNight(ctx.now) && !isSick(ctx, n)) {
    const mine = questsOf(ctx, p.id).find((q) => q.giver === n.id);
    if (mine && questProgress(ctx, mine).ready) line = 'talk.villager.questReady';
    else if (mine) line = 'talk.villager.questWaiting';
    else if (offerFor(ctx, n.id, p.id)) line = 'talk.villager.quest';
  }
  const last = n.talkedAt[p.id] ?? -1e9;
  if (ctx.now - last >= TALK_COOLDOWN) {
    n.talkedAt[p.id] = ctx.now;
    n.needs.social = Math.min(100, n.needs.social + 25);
    n.opinion[p.id] = Math.min(100, (n.opinion[p.id] ?? 0) + 4);
    remember(ctx, n, 'talked', p.id);
  }
  const v = n.village ? villagesState(ctx).list[n.village] : undefined;
  const mate = n.partner ? settlement(ctx).npcs[n.partner] : undefined;
  notify(ctx, p.id, line, { nameKo: n.name.ko, nameEn: n.name.en, ...(v ? { villageKo: v.name.ko, villageEn: v.name.en } : {}), ...(mate ? { partnerKo: mate.name.ko, partnerEn: mate.name.en } : {}) }, 'info');
  return { data: { line } };
}

export function giftTo(ctx: SimContext, p: PlayerState, npcId: string, slot: number): string | null {
  const n = settlerFor(ctx, npcId, true);
  if (typeof n === 'string') return n;
  if (!near(ctx, p, n, TALK_RANGE)) return 'too_far';
  const inv = getInventory(ctx, p.inventoryId);
  if (!Number.isInteger(slot) || slot < 0 || slot >= inv.slots.length) return 'bad_slot';
  const st = inv.slots[slot];
  if (!st) return 'empty_slot';
  const def = ctx.content.maps.items.get(st.item);
  if (!def) return 'bad_item';
  const food = foodValue(def);
  const item = st.item;
  if (isMedicine(def) && isSick(ctx, n)) {
    if (!new Transaction(ctx).removeSlot(inv.id, slot, 1).commit().ok) return 'bad_slot';
    recover(ctx, n, true);
    remember(ctx, n, 'cured', p.id);
    n.stats.gifts = (n.stats.gifts ?? 0) + 1;
    n.opinion[p.id] = Math.min(100, (n.opinion[p.id] ?? 0) + 10);
    return null;
  }
  if (food > 0 && n.needs.hunger < 90) {
    if (!new Transaction(ctx).removeSlot(inv.id, slot, 1).commit().ok) return 'bad_slot';
    feed(ctx, n, item, food);
  } else {
    const own = getInventory(ctx, n.inventoryId);
    if (capacityFor(ctx, own, item) < 1) return 'npc_full';
    if (!new Transaction(ctx).transferSlot(inv.id, slot, 1, own.id).commit().ok) return 'npc_full';
  }
  const value = def.value ?? 1;
  n.stats.gifts = (n.stats.gifts ?? 0) + 1;
  n.opinion[p.id] = Math.min(100, (n.opinion[p.id] ?? 0) + Math.min(15, 3 + value / 5));
  remember(ctx, n, 'gift', p.id, Math.min(2, 0.5 + value / 20));
  notify(ctx, p.id, 'msg.giftThanks', { nameKo: n.name.ko, nameEn: n.name.en, item }, 'good');
  return null;
}

export function setJob(ctx: SimContext, npcId: string, job: string): string | null {
  const n = settlerFor(ctx, npcId);
  if (typeof n === 'string') return n;
  if (n.child) return 'too_young';
  if (!isJob(job)) return 'bad_job';
  n.job = job;
  // Picking a job is the simple mode: it replaces any custom priorities.
  delete n.work;
  n.task = { kind: 'wander', x: n.x, y: n.y, since: ctx.now };
  return null;
}

/** Set one work priority (1 = first, MAX_PRIORITY = last, 0 = never); the job follows the first work. */
export function setWork(ctx: SimContext, npcId: string, work: string, level: number): string | null {
  const n = settlerFor(ctx, npcId);
  if (typeof n === 'string') return n;
  if (n.child) return 'too_young';
  if (!(WORK_TYPES as readonly string[]).includes(work)) return 'bad_work';
  if (!Number.isInteger(level) || level < 0 || level > MAX_PRIORITY) return 'bad_priority';
  const w: Partial<Record<WorkType, number>> = {};
  for (const k of WORK_TYPES) w[k] = workPriority(n, k);
  w[work as WorkType] = level;
  n.work = w;
  const job = jobOfWork(n);
  if (job !== n.job) {
    n.job = job;
    if (n.task.kind === 'harvest' || n.task.kind === 'pick' || n.task.kind === 'guard' && !n.task.target) n.task = { kind: 'wander', x: n.x, y: n.y, since: ctx.now };
  }
  return null;
}

registerCommand('npcJob', { schema: S.obj({ type: str, npc: str, job: str }), run: (ctx, _p, c) => setJob(ctx, c.npc, c.job) });
registerCommand('npcWork', { schema: S.obj({ type: str, npc: str, work: str, level: int }), run: (ctx, _p, c) => setWork(ctx, c.npc, c.work, c.level) });
registerCommand('npcTalk', { schema: S.obj({ type: str, npc: str }), run: (ctx, p, c) => talkTo(ctx, p, c.npc) });
registerCommand('npcGift', {
  schema: S.obj({ type: str, npc: str, slot: S.opt(int) }),
  run: (ctx, p, c) => giftTo(ctx, p, c.npc, c.slot ?? Math.min(HOTBAR - 1, Math.max(0, p.selected ?? 0))),
});
