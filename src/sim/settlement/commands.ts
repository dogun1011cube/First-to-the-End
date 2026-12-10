/**
 * Player commands for settlers: set a job, talk (once a quarter day per player: company and a
 * line about how they are doing), and give the selected item (food is eaten if they are hungry,
 * anything else is carried; better gifts raise opinion more).
 */
import { S } from '../../core/schema';
import { registerCommand } from '../commands';
import { notify, type SimContext } from '../context';
import type { PlayerState } from '../state';
import { DAY, HOTBAR } from '../state';
import { capacityFor, getInventory, Transaction } from '../actor/inventory';
import { wrapDx } from '../world/constants';
import { settlement, type NpcState } from './state';
import { feed, foodValue, isJob, moodLabel, remember } from './npcs';

export const TALK_RANGE = 6;
export const TALK_COOLDOWN = DAY / 4;

const str = S.str();
const int = S.int();

function near(ctx: SimContext, p: PlayerState, n: NpcState, r: number): boolean {
  return Math.hypot(wrapDx(p.location.x, n.x, ctx.world.width), p.location.y - n.y) <= r;
}

function settlerFor(ctx: SimContext, id: string): NpcState | string {
  const n = settlement(ctx).npcs[id];
  if (!n || n.hp <= 0) return 'no_npc';
  if (n.role !== 'settler') return 'not_settler';
  if (n.leaving) return 'npc_leaving';
  return n;
}

/** What a settler says when talked to (i18n key under `talk.`). */
export function talkLine(ctx: SimContext, n: NpcState): string {
  const homeOk = !!(n.home && settlement(ctx).houses[n.home]?.ok);
  if (n.hurtAt !== undefined && ctx.now - n.hurtAt < 60) return 'talk.hurt';
  if (n.needs.hunger < 30) return 'talk.hungry';
  if (!homeOk) return 'talk.homeless';
  if (n.needs.rest < 25) return 'talk.tired';
  const label = moodLabel(n.mood);
  if (label === 'miserable' || label === 'unhappy') return 'talk.unhappy';
  if (n.job !== 'idle' && ctx.rng(`talk:${n.id}`).chance(0.5)) return `talk.job.${n.job}`;
  return label === 'happy' ? 'talk.happy' : 'talk.content';
}

export function talkTo(ctx: SimContext, p: PlayerState, npcId: string): string | { data: unknown } {
  const n = settlerFor(ctx, npcId);
  if (typeof n === 'string') return n;
  if (!near(ctx, p, n, TALK_RANGE)) return 'too_far';
  const line = talkLine(ctx, n);
  const last = n.talkedAt[p.id] ?? -1e9;
  if (ctx.now - last >= TALK_COOLDOWN) {
    n.talkedAt[p.id] = ctx.now;
    n.needs.social = Math.min(100, n.needs.social + 25);
    n.opinion[p.id] = Math.min(100, (n.opinion[p.id] ?? 0) + 4);
    remember(ctx, n, 'talked', p.id);
  }
  notify(ctx, p.id, line, { nameKo: n.name.ko, nameEn: n.name.en }, 'info');
  return { data: { line } };
}

export function giftTo(ctx: SimContext, p: PlayerState, npcId: string, slot: number): string | null {
  const n = settlerFor(ctx, npcId);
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
  if (food > 0 && n.needs.hunger < 90) {
    if (!new Transaction(ctx).removeSlot(inv.id, slot, 1).commit().ok) return 'bad_slot';
    feed(ctx, n, item, food);
  } else {
    const own = getInventory(ctx, n.inventoryId);
    if (capacityFor(ctx, own, item) < 1) return 'npc_full';
    if (!new Transaction(ctx).transferSlot(inv.id, slot, 1, own.id).commit().ok) return 'npc_full';
  }
  const value = def.value ?? 1;
  n.opinion[p.id] = Math.min(100, (n.opinion[p.id] ?? 0) + Math.min(15, 3 + value / 5));
  remember(ctx, n, 'gift', p.id, Math.min(2, 0.5 + value / 20));
  notify(ctx, p.id, 'msg.giftThanks', { nameKo: n.name.ko, nameEn: n.name.en, item }, 'good');
  return null;
}

export function setJob(ctx: SimContext, npcId: string, job: string): string | null {
  const n = settlerFor(ctx, npcId);
  if (typeof n === 'string') return n;
  if (!isJob(job)) return 'bad_job';
  n.job = job;
  n.task = { kind: 'wander', x: n.x, y: n.y, since: ctx.now };
  return null;
}

registerCommand('npcJob', { schema: S.obj({ type: str, npc: str, job: str }), run: (ctx, _p, c) => setJob(ctx, c.npc, c.job) });
registerCommand('npcTalk', { schema: S.obj({ type: str, npc: str }), run: (ctx, p, c) => talkTo(ctx, p, c.npc) });
registerCommand('npcGift', {
  schema: S.obj({ type: str, npc: str, slot: S.opt(int) }),
  run: (ctx, p, c) => giftTo(ctx, p, c.npc, c.slot ?? Math.min(HOTBAR - 1, Math.max(0, p.selected ?? 0))),
});
