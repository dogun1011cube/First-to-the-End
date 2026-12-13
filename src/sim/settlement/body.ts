/**
 * Settler builds and ages.
 *
 * Build is `appearance.body` (0 average, 1 broad, 2 slim, 3 stout) with `appearance.height`
 * (-1 short, 0 middling, 1 tall). Both are looks first. A build also nudges one or two things:
 * slim settlers walk a little faster, stout ones a little slower but they are hardier, broad ones
 * start handier at hauling and a little hardier.
 *
 * Age comes from `born`, a sim time, so settlers grow older as the world runs: a year is
 * YEAR_DAYS days. Settlers from saves made before ages existed get a birth time derived from their
 * id and arrival, so every copy of a save agrees without writing anything. The life stages:
 * - young (under 25): quicker on their feet and quicker to learn from others, need a bit less sleep;
 * - adult: as they are;
 * - elder (55 and over): slower, need more rest, and teach better. Hair greys with age.
 * Children born in the settlement (they have `parents`) are children until ADULT_AGE, and their
 * childhood passes quickly: all sixteen years take one world year (CHILDHOOD). After that a year
 * is a year. Old age and families are in ./family.
 */
import { Rng } from '../../core/rng';
import type { SimContext } from '../context';
import type { Appearance } from '../state';
import { DAY, YEAR_DAYS } from '../state';
import type { NpcState } from './state';

export const YEAR = YEAR_DAYS * DAY;
export const BUILDS = ['average', 'broad', 'slim', 'stout'] as const;
export type Build = (typeof BUILDS)[number];
export type LifeStage = 'child' | 'young' | 'adult' | 'elder';
export const ADULT_AGE = 16;
/** How long a childhood born in the world lasts (sim seconds): one world year for sixteen years of age. */
export const CHILDHOOD = YEAR_DAYS * DAY;
export const YOUNG_UNTIL = 25;
export const ELDER_FROM = 55;
/** Ages a newcomer can arrive at. */
export const MIN_AGE = 18, MAX_AGE = 72;
/** Hair starts to grey at this age and is mostly grey by AGE_GREY_FULL. */
const AGE_GREY_FROM = 42, AGE_GREY_FULL = 75;

/** Weights for a new settler's build, in BUILDS order. */
const BUILD_WEIGHTS = [0.4, 0.2, 0.25, 0.15];

export function buildOf(a: Pick<Appearance, 'body'>): Build {
  return BUILDS[a.body] ?? 'average';
}

/** A build and height for a new settler, from a stream of their own. */
export function rollBody(rng: Rng): { body: number; height: number } {
  let r = rng.next(), body = 0;
  for (let i = 0; i < BUILD_WEIGHTS.length; i++) {
    if (r < BUILD_WEIGHTS[i]!) { body = i; break; }
    r -= BUILD_WEIGHTS[i]!;
  }
  const h = rng.next();
  return { body, height: h < 0.25 ? -1 : h < 0.75 ? 0 : 1 };
}

/**
 * A newcomer's age in years: a quarter are young (18-25), most are adults (25-55, more of them in
 * their late twenties and thirties than near fifty), some are elders (55-72).
 */
export function rollAge(rng: Rng): number {
  const r = rng.next();
  const age = r < 0.25 ? MIN_AGE + rng.next() * (YOUNG_UNTIL - MIN_AGE)
    : r < 0.85 ? YOUNG_UNTIL + ((rng.next() + rng.next()) / 2) * (ELDER_FROM - YOUNG_UNTIL) * (0.7 + 0.3 * rng.next())
    : ELDER_FROM + rng.next() * (MAX_AGE - ELDER_FROM);
  return Math.round(age * 10) / 10;
}

type Dated = Pick<NpcState, 'id' | 'born' | 'arrivedAt' | 'parents'>;

/** When a settler was born (sim seconds; negative for anyone born before the world began). */
export function bornOf(n: Dated): number {
  if (n.born !== undefined) return n.born;
  return n.arrivedAt - rollAge(new Rng(`age:${n.id}`)) * YEAR;
}

/** Age in years at a sim time (fractional); childhoods in the world run fast (see CHILDHOOD). */
export function ageAt(n: Dated, now: number): number {
  const t = Math.max(0, now - bornOf(n));
  if (!n.parents) return t / YEAR;
  return t < CHILDHOOD ? (ADULT_AGE * t) / CHILDHOOD : ADULT_AGE + (t - CHILDHOOD) / YEAR;
}

/** Age in years (fractional). */
export function ageOf(ctx: SimContext, n: Dated): number {
  return ageAt(n, ctx.now);
}

export function stageOf(age: number): LifeStage {
  return age < ADULT_AGE ? 'child' : age < YOUNG_UNTIL ? 'young' : age >= ELDER_FROM ? 'elder' : 'adult';
}

/** How big a child is drawn (0.6 at birth to 1 when grown). */
export function childScale(age: number): number {
  return age >= ADULT_AGE ? 1 : 0.6 + 0.4 * (age / ADULT_AGE);
}

/** How grey the hair is at an age (0..0.9), in tenths so a settler is repainted only now and then. */
export function ageGrey(age: number): number {
  const f = (age - AGE_GREY_FROM) / (AGE_GREY_FULL - AGE_GREY_FROM);
  return Math.round(Math.max(0, Math.min(0.9, f)) * 10) / 10;
}

/** Walking speed multiplier from build and age. */
export function walkMult(ctx: SimContext, n: NpcState): number {
  const b = buildOf(n.appearance);
  const stage = stageOf(ageOf(ctx, n));
  return (b === 'slim' ? 1.08 : b === 'stout' ? 0.94 : 1) * (stage === 'young' ? 1.05 : stage === 'elder' ? 0.85 : stage === 'child' ? 0.9 : 1);
}

/** How fast the rest need runs down (elders tire sooner, the young later). */
export function restMult(ctx: SimContext, n: NpcState): number {
  const stage = stageOf(ageOf(ctx, n));
  return stage === 'elder' ? 1.2 : stage === 'young' || stage === 'child' ? 0.9 : 1;
}

/** How much a lesson from another settler sticks with this learner. */
export function learnMult(ctx: SimContext, n: NpcState): number {
  const stage = stageOf(ageOf(ctx, n));
  return stage === 'child' ? 1.6 : stage === 'young' ? 1.3 : stage === 'elder' ? 0.8 : 1;
}

/** How well this settler passes on what they know. */
export function teachMult(ctx: SimContext, n: NpcState): number {
  return stageOf(ageOf(ctx, n)) === 'elder' ? 1.3 : 1;
}

/** Health multiplier from build (applied when a settler is made). */
export function hardiness(build: Build): number {
  return build === 'stout' ? 1.2 : build === 'broad' ? 1.1 : 1;
}

/** Whole years a settler has lived, for birthdays. */
export function yearsOf(ctx: SimContext, n: NpcState): number {
  return Math.floor(ageOf(ctx, n));
}
