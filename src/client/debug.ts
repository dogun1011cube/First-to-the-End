/**
 * Developer hooks (loaded only with `?debug` in the URL, single-player): used by the browser smoke
 * test and for manual testing. They act on the local authoritative simulation exactly like a
 * server-side admin console would; they are never available to remote clients.
 */
import type { Game } from './game';
import { createCreature } from '../sim/ecology/fauna';
import { Transaction } from '../sim/actor/inventory';
import { terrainOf } from '../sim/world/site';
import { SEA_LEVEL } from '../sim/world/terrain';

export function installDebug(getGame: () => Game | null): void {
  const api = {
    give(item: string, count = 1): boolean {
      const g = getGame();
      if (!g || g.authority.kind !== 'local') return false;
      return new Transaction(g.ctx).addItem(g.player.inventoryId, item, count).commit().ok;
    },
    /** Spawn an individual `dist` metres along the camera's heading (first land point found). */
    spawn(species: string, dist = 6, opts: { boss?: boolean; frozen?: boolean } = {}): string | null {
      const g = getGame();
      if (!g || g.authority.kind !== 'local') return null;
      const sp = g.ctx.content.maps.species.get(species);
      if (!sp) return null;
      const l = g.player.location;
      const site = g.ctx.state.sites[l.siteId]!;
      const t = terrainOf(g.ctx, l.siteId);
      for (let k = 0; k < 16; k++) {
        const yaw = g.camYaw + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.4;
        const x = l.x + Math.sin(yaw) * dist, z = l.z + Math.cos(yaw) * dist;
        if (t.height(x, z) < SEA_LEVEL + 0.3) continue;
        const c = createCreature(g.ctx, site, sp, x, z, { boss: opts.boss });
        if (opts.frozen) c.effects.push({ id: 'stunned', stacks: 1, startedAt: g.ctx.now, expiresAt: g.ctx.now + 1e6, nextTickAt: -1, source: 'debug', intensity: 1 });
        return c.id;
      }
      return null;
    },
  };
  (window as unknown as { __debug: typeof api }).__debug = api;
}
