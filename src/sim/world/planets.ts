/**
 * Planets: which content belongs to which world.
 *
 * A world's `location` names a planet from the content kind `planets` (absent: the home planet).
 * Biomes and ore rules list the planets they belong to; without a list they belong to the home
 * planet, so content written before planets existed (and mods that add to the home world) keeps
 * generating exactly as before.
 */
import type { ContentDB } from '../content/loader';
import type { BiomeDef, PlanetDef } from '../content/types';
import type { WorldState } from '../state';
import { homePlanetParams, type PlanetParams } from './geography';

export const DEFAULT_HOME = 'home';

/** Id of the planet the game starts on. */
export function homePlanetId(content: ContentDB): string {
  for (const p of content.maps.planets.values()) if (p.home) return p.id;
  return DEFAULT_HOME;
}

/** The planet a world is on (resolving an absent location to home). */
export function locationOf(content: ContentDB, w: Pick<WorldState, 'location'>): string {
  return w.location ?? homePlanetId(content);
}

/** Does a `planets` list (absent = home only) include this planet? */
export function onPlanet(list: string[] | undefined, location: string, homeId: string): boolean {
  return list ? list.includes(location) : location === homeId;
}

export function biomesFor(content: ContentDB, location: string): BiomeDef[] {
  const home = homePlanetId(content);
  return content.list('biomes').filter((b) => onPlanet(b.planets, location, home));
}

export function planetDef(content: ContentDB, location: string): PlanetDef | undefined {
  return content.maps.planets.get(location);
}

/** Generation parameters of a planet, starting from the home world's. */
export function planetParamsFor(def: PlanetDef, homeWidth: number): PlanetParams {
  const width = def.width ?? homeWidth;
  const p: PlanetParams = { ...homePlanetParams(width), ...(def.params ?? {}), width };
  if (def.kind === 'station') p.void = true;
  return p;
}
