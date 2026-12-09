/**
 * Built-in system packs installed into every Simulation after the core systems. Packs register
 * systems, commands and event listeners; they import `Simulation` only as a type, so there is no
 * runtime import cycle with sim.ts. Third-party/mod packs use registerSystemModule instead.
 */
import type { Simulation } from './sim';
import { combatPack } from './combat/pack';

export const BUILTIN_PACKS: ReadonlyArray<(sim: Simulation) => void> = [combatPack];

export function installPacks(sim: Simulation): void {
  for (const p of BUILTIN_PACKS) p(sim);
}
