/**
 * Turning simulation data into player-facing text: localized content names, notices (with their
 * item / species / tech / attribute / cause parameters resolved), time of day and numbers.
 */
import type { ContentDB } from '../../sim/content/loader';
import type { Notice } from '../../sim/events';
import { DAY } from '../../sim/state';
import { getLang, hasKey, L, t } from '../i18n';

/** A walking merchant's trade, by its merchant kind id (in any culture). */
export function tradeName(content: ContentDB, id: string): string {
  for (const c of content.maps.cultures.values()) {
    const k = c.merchants?.find((m) => m.id === id);
    if (k) return L(k.name, id);
  }
  return id;
}

export function itemName(content: ContentDB, id: string): string {
  const d = content.maps.items.get(id);
  return d ? L(d.name, id) : id;
}

export function objectName(content: ContentDB, id: string): string {
  const d = content.maps.objects.get(id);
  return d ? L(d.name, id) : id;
}

export function speciesName(content: ContentDB, id: string): string {
  const d = content.maps.species.get(id);
  return d ? L(d.name, id) : id;
}

export function techName(content: ContentDB, id: string): string {
  const d = content.maps.techs.get(id);
  return d ? L(d.name, id) : id;
}

export function attrName(content: ContentDB, id: string): string {
  const d = content.maps.attributes.get(id as never);
  return d ? L(d.name, id) : id;
}

export function biomeName(content: ContentDB, id: string): string {
  const d = content.maps.biomes.get(id);
  return d ? L(d.name, id) : id;
}

/** A death or damage cause: `fall`, or `creature:<species>` (named when content is given). */
export function causeName(cause: string, content?: ContentDB): string {
  const k = `cause.${cause}`;
  if (hasKey(k)) return t(k);
  const [kind, id] = cause.split(':', 2) as [string, string | undefined];
  if (kind === 'creature' && id && content?.maps.species.has(id)) return t('cause.creatureBy', { name: speciesName(content, id) });
  return hasKey(`cause.${kind}`) ? t(`cause.${kind}`) : cause;
}

/** A discovery key such as `biome:forest`, `item:copper_ore` or `structure:ruin`. */
export function discoveryName(content: ContentDB, key: string): string {
  const [kind, id] = key.includes(':') ? (key.split(':', 2) as [string, string]) : ['', key];
  switch (kind) {
    case 'biome': return biomeName(content, id);
    case 'item': return itemName(content, id);
    case 'species': case 'creature': return speciesName(content, id);
    case 'tech': return techName(content, id);
    case 'zone': return hasKey(`zone.${id}`) ? t(`zone.${id}`) : id;
    case 'structure': return hasKey(`structure.${id}`) ? t(`structure.${id}`) : id.replace(/_/g, ' ');
    default: {
      if (content.maps.biomes.has(id)) return biomeName(content, id);
      if (content.maps.items.has(id)) return itemName(content, id);
      if (content.maps.species.has(id)) return speciesName(content, id);
      return id.replace(/_/g, ' ');
    }
  }
}

export function resolveParams(content: ContentDB, params: Record<string, string | number> = {}): Record<string, string | number> {
  const out: Record<string, string | number> = { ...params };
  if (typeof params.item === 'string') out.item = itemName(content, params.item);
  if (typeof params.object === 'string') out.object = objectName(content, params.object);
  if (typeof params.side === 'string' && hasKey(`side.${params.side}`)) out.side = t(`side.${params.side}`);
  if (typeof params.recipe === 'string' && content.maps.items.has(params.recipe)) out.recipe = itemName(content, params.recipe);
  if (typeof params.boss === 'string') out.boss = speciesName(content, params.boss);
  if (typeof params.species === 'string') out.species = speciesName(content, params.species);
  if (typeof params.tech === 'string') out.tech = techName(content, params.tech);
  if (typeof params.planet === 'string') out.planet = planetName(content, params.planet);
  if (typeof params.attr === 'string') out.attr = attrName(content, params.attr);
  if (typeof params.cause === 'string') out.cause = causeName(params.cause, content);
  if (typeof params.key === 'string') out.key = discoveryName(content, params.key);
  if (typeof params.trade === 'string') out.trade = tradeName(content, params.trade);
  if (typeof params.skill === 'string' && hasKey(`npcskill.${params.skill}`)) out.skill = t(`npcskill.${params.skill}`);
  if (typeof params.mode === 'string') out.mode = hasKey(`mode.${params.mode}`) ? t(`mode.${params.mode}`) : params.mode;
  // People are named per language; house verdicts and traits are translated.
  if (typeof params.nameKo === 'string' || typeof params.nameEn === 'string') out.name = String(getLang() === 'ko' ? params.nameKo ?? params.nameEn : params.nameEn ?? params.nameKo);
  if (typeof params.otherKo === 'string' || typeof params.otherEn === 'string') out.other = String(getLang() === 'ko' ? params.otherKo ?? params.otherEn : params.otherEn ?? params.otherKo);
  if (typeof params.villageKo === 'string' || typeof params.villageEn === 'string') out.village = String(getLang() === 'ko' ? params.villageKo ?? params.villageEn : params.villageEn ?? params.villageKo);
  if (typeof params.parentKo === 'string' || typeof params.parentEn === 'string') out.parent = String(getLang() === 'ko' ? params.parentKo ?? params.parentEn : params.parentEn ?? params.parentKo);
  if (typeof params.partnerKo === 'string' || typeof params.partnerEn === 'string') out.partner = String(getLang() === 'ko' ? params.partnerKo ?? params.partnerEn : params.partnerEn ?? params.partnerKo);
  if (typeof params.reason === 'string' && hasKey(`house.reason.${params.reason}`)) out.reason = t(`house.reason.${params.reason}`);
  if (typeof params.goal === 'string') {
    const g = content.maps.goals.get(params.goal);
    out.goal = g ? L(g.name, params.goal) : params.goal;
  }
  if (typeof params.trait === 'string') {
    const tr = content.maps.traits.get(params.trait);
    out.trait = tr ? L(tr.name, params.trait) : params.trait;
  }
  return out;
}

export function planetName(content: ContentDB, id: string): string {
  return L(content.maps.planets.get(id)?.name, id);
}

/** Localize an error code returned by a command (`need_tech:forge` → "Research required"). */
export function errorText(code: string): string {
  const base = code.split(':')[0]!;
  const k = `err.${base}`;
  return hasKey(k) ? t(k) : t('err.generic', { code: base });
}

export function noticeText(content: ContentDB, n: Notice): string {
  const params = resolveParams(content, n.params);
  if (n.key === 'msg.achievement' && typeof params.id === 'string' && hasKey(`ach.${params.id}`)) params.id = t(`ach.${params.id}`);
  if (hasKey(n.key)) return t(n.key, params);
  if (n.key.startsWith('err.')) return errorText(n.key.slice(4));
  return n.key;
}

/** "07:45" for a world time in seconds. */
export function clockText(time: number): string {
  const f = (((time % DAY) + DAY) % DAY) / DAY;
  const mins = Math.floor(f * 24 * 60);
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

export function fmt(n: number, digits = 0): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
