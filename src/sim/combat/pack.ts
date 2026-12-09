/**
 * Combat & fauna system pack (M4): registers the spawner, creature AI, projectiles, creature status
 * effects, daily population dynamics and the attack/dodge commands.
 */
import type { Simulation } from '../sim';
import { registerCommand } from '../commands';
import { S } from '../../core/schema';
import { faunaDay, updateSpawner } from '../ecology/fauna';
import { updateCreatures, updateCreatureStatus } from './creatures';
import { playerAttack, playerDodge, updateProjectiles } from './combat';

registerCommand('attack', {
  schema: S.obj({ type: S.str(), yaw: S.num(), pitch: S.opt(S.num()), target: S.opt(S.str()) }),
  run: (ctx, p, c) => playerAttack(ctx, p, { yaw: c.yaw, pitch: c.pitch, target: c.target }),
});

registerCommand('dodge', {
  schema: S.obj({ type: S.str(), dx: S.num(), dz: S.num() }),
  run: (ctx, p, c) => playerDodge(ctx, p, c.dx, c.dz),
});

export function combatPack(sim: Simulation): void {
  sim.system({ id: 'fauna.spawner', tier: 'medium', update: (c) => updateSpawner(c) });
  sim.system({ id: 'creatures', tier: 'frame', dependsOn: ['movement'], update: (c, dt) => updateCreatures(c, dt) });
  sim.system({ id: 'projectiles', tier: 'frame', dependsOn: ['creatures'], update: (c, dt) => updateProjectiles(c, dt) });
  sim.system({ id: 'creature.effects', tier: 'fast', update: (c) => updateCreatureStatus(c) });
  sim.ctx.events.on('day.started', () => faunaDay(sim.ctx), { name: 'fauna.daily' });
}
