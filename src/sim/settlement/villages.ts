/**
 * SYSTEM: NPC villages. Worlds made since villages exist have a few (world/structures plans them:
 * three timber houses with two beds each round a market square). A village is founded the first
 * time its ground is generated and its market stall exists: it takes a culture and a name, and
 * people move into its beds as villagers (role `villager`, see settlement/ai `decideVillager`).
 * They live there for good: around the square by day, asleep in their beds at night. The village
 * feeds its own (nobody goes hungry there) and its market trades with players and caravans like a
 * camp's (economy/routes links world markets).
 *
 * Saved in `ext.villages` (a world's own, see world/travel LOCAL_EXT); the villagers are ordinary
 * settlement npcs.
 */
import { ext, type SimContext } from '../context';
import type { ObjectState } from '../state';
import type { StructurePlacement } from '../world/structures';
import { wrapDx } from '../world/constants';
import { createNpc } from './npcs';
import { settlement, type NpcState } from './state';

export interface VillageState {
  id: string;
  name: { ko: string; en: string };
  culture: string;
  /** The market square (stall centre, floor row). */
  x: number;
  y: number;
  founded: number;
  stall?: string;
}

export interface VillagesState {
  list: Record<string, VillageState>;
}

/** Hunger below which a villager eats at home, and what a meal brings it back to. */
const EAT_AT = 45;
const MEAL = 88;
const EN_ENDS = ['ford', 'vale', 'wick', 'stead', 'brook', 'holm'];

export function villagesState(ctx: SimContext): VillagesState {
  return ext(ctx, 'villages', () => ({ list: {} }) as VillagesState);
}

export function villageList(ctx: SimContext): VillageState[] {
  const v = ctx.state.ext.villages as VillagesState | undefined;
  return Object.values(v?.list ?? {}).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** The people of a village. */
export function folkOf(ctx: SimContext, villageId: string): NpcState[] {
  return Object.values(settlement(ctx).npcs).filter((n) => n.role === 'villager' && n.village === villageId);
}

/** The village whose ground column x is on (within its width and a little more), if any. */
export function villageAt(ctx: SimContext, x: number): VillageState | undefined {
  const W = ctx.world.width;
  return villageList(ctx).find((v) => Math.abs(wrapDx(v.x, x, W)) <= 34);
}

function inSpan(ctx: SimContext, st: StructurePlacement, o: ObjectState): boolean {
  const dx = ((o.x - st.x) % ctx.world.width + ctx.world.width) % ctx.world.width;
  return dx < st.w && o.y >= st.y && o.y < st.y + st.h;
}

/**
 * Found a village once its stall stands (its ground generated): culture, name, and two or three
 * households in its beds. Returns the village, or null while its ground is not there yet.
 */
export function foundVillage(ctx: SimContext, st: StructurePlacement): VillageState | null {
  const list = villagesState(ctx).list;
  if (list[st.id]) return list[st.id]!;
  const objs = Object.values(ctx.state.objects).filter((o) => o.owner === 'world' && inSpan(ctx, st, o));
  const stall = objs.find((o) => o.def === 'village_stall');
  if (!stall) return null;
  const beds = objs.filter((o) => ctx.content.fn(o.def, 'bed')).sort((a, b) => a.x - b.x || a.y - b.y);
  const cultures = [...ctx.content.maps.cultures.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const rng = ctx.rng(`village:${st.id}`);
  const culture = cultures.length ? cultures[rng.int(0, cultures.length - 1)]! : undefined;
  const a = culture?.first.length ? culture.first[rng.int(0, culture.first.length - 1)]! : { ko: '새', en: 'New' };
  const b = culture?.second.length ? culture.second[rng.int(0, culture.second.length - 1)]! : { ko: '터', en: 'ton' };
  const v: VillageState = {
    id: st.id,
    name: { ko: `${a.ko}${b.ko} 마을`, en: `${a.en}${b.en.toLowerCase()}${EN_ENDS[rng.int(0, EN_ENDS.length - 1)]}` },
    culture: culture?.id ?? 'frontier',
    x: stall.x + 1.5, y: stall.y + 1, founded: ctx.now, stall: stall.id,
  };
  list[st.id] = v;
  // Households: the beds go two to a house (in order along the street); each house gets one or
  // two people, five or so in all.
  for (let h = 0; h * 2 < beds.length; h++) {
    const count = rng.chance(h === 1 ? 0.35 : 0.8) ? 2 : 1;
    for (let i = 0; i < count && h * 2 + i < beds.length; i++) {
      const bed = beds[h * 2 + i]!;
      const n = createNpc(ctx, { role: 'villager', culture: v.culture, x: bed.x + 1.5, y: bed.y + 1 });
      n.village = v.id;
      n.home = bed.id;
      n.post = { x: v.x, y: v.y };
      // Neighbours know each other; housemates are close.
      for (const o of folkOf(ctx, v.id)) {
        if (o.id === n.id) continue;
        const same = o.home && beds.indexOf(ctx.state.objects[o.home]!) >> 1 === h;
        const op = same ? 60 : 20;
        n.opinion[o.id] = op;
        o.opinion[n.id] = op;
      }
    }
  }
  ctx.events.emit('village.founded', { villageId: v.id });
  return v;
}

/** Slow tier: found villages whose ground has appeared; villagers eat at home. */
export function updateVillages(ctx: SimContext): void {
  if (!ctx.authority) return;
  for (const st of ctx.world.gen.structures) if (st.kind === 'village' && !(ctx.state.ext.villages as VillagesState | undefined)?.list[st.id]) foundVillage(ctx, st);
  if (!ctx.state.ext.villages) return;
  for (const n of Object.values(settlement(ctx).npcs)) {
    if (n.role !== 'villager' || n.hp <= 0) continue;
    if (n.needs.hunger < EAT_AT && n.task.kind !== 'flee') {
      n.needs.hunger = MEAL;
      n.stats.meals++;
    }
  }
}
