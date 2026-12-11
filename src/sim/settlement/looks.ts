/**
 * Settler looks beyond skin, hair and outfit colour: hair style, beard, hat, the colour of belt
 * and collar, and grey hair with age. Rolled once when a settler is made, from their culture's
 * lists where it has them; settlers from saves made before these existed get theirs on load (the
 * v2 → v3 migration), rolled from their id so every copy of a save gets the same faces.
 */
import { Rng } from '../../core/rng';
import type { CultureDef } from '../content/types';
import type { Appearance } from '../state';

export const HAIR_STYLES = 7;
export const BEARDS = 4;
export const HATS = 5;

/** Used when a culture names none of its own. */
const TRIMS = ['#c8a040', '#8a5a2a', '#d0d0d8', '#3a2a1c', '#a84040', '#40a0a0'];
const HAT_CHOICES = [0, 0, 0, 0, 1, 2, 3, 4];
const BEARD_CHANCE = 0.3;
const GREY_CHANCE = 0.15;

function pick<T>(rng: Rng, list: readonly T[]): T {
  return list[Math.floor(rng.next() * list.length) % list.length]!;
}

/** The later additions to a look (everything but body, skin, hair, outfit and hair style). */
export function extraLooks(rng: Rng, culture?: Pick<CultureDef, 'trims' | 'hats' | 'beards' | 'outfits'>): Required<Pick<Appearance, 'beard' | 'hat' | 'hatColor' | 'trim' | 'grey'>> {
  const beard = rng.chance(culture?.beards ?? BEARD_CHANCE) ? rng.int(1, BEARDS - 1) : 0;
  const hat = pick(rng, culture?.hats?.length ? culture.hats : HAT_CHOICES);
  const trims = culture?.trims?.length ? culture.trims : TRIMS;
  const trim = pick(rng, trims);
  const hatColor = pick(rng, [...trims, ...(culture?.outfits ?? [])]);
  const grey = rng.chance(GREY_CHANCE) ? Math.round(rng.range(0.4, 0.9) * 100) / 100 : 0;
  return { beard, hat, hatColor, trim, grey };
}

/** A full set of looks for a new settler (hair style included: all of them, not just the first three). */
export function rollLooks(rng: Rng, culture?: CultureDef): Required<Pick<Appearance, 'hairStyle' | 'beard' | 'hat' | 'hatColor' | 'trim' | 'grey'>> {
  const hairStyle = rng.int(0, HAIR_STYLES - 1);
  return { hairStyle, ...extraLooks(rng, culture) };
}

/** Give a settler from an older save the later looks, from their id (their hair style is kept). */
export function fillLooks(a: Appearance, id: string): void {
  if (a.trim !== undefined) return;
  Object.assign(a, extraLooks(new Rng(`look:${id}`)));
}
