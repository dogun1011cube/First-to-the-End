/**
 * Player commands for construction plans (./construction): paint build plans, mark things for
 * removal, cancel one, or clear all of a player's own.
 */
import { S } from '../../core/schema';
import { registerCommand } from '../commands';
import { addPlan, addRemovalPlan, cancelPlanAt, planList, plans } from './construction';

const str = S.str();
const num = S.num();

// Plans are painted by dragging: failures (an occupied tile under the brush) are not announced.
registerCommand('planPlace', {
  schema: S.obj({ type: str, item: str, x: num, y: num }),
  quiet: true,
  run: (ctx, p, c) => {
    const r = addPlan(ctx, p, c.item, c.x, c.y);
    return typeof r === 'string' ? r : { data: { planId: r.id } };
  },
});
registerCommand('planRemove', {
  schema: S.obj({ type: str, x: num, y: num, back: S.opt(S.bool()) }),
  quiet: true,
  run: (ctx, p, c) => {
    const r = addRemovalPlan(ctx, p, c.x, c.y, !!c.back);
    return typeof r === 'string' ? r : { data: { planId: r.id } };
  },
});
registerCommand('planCancel', {
  schema: S.obj({ type: str, x: num, y: num }),
  quiet: true,
  run: (ctx, _p, c) => (cancelPlanAt(ctx, Math.floor(c.x), Math.floor(c.y)) ? null : 'no_plan'),
});
registerCommand('planClear', {
  schema: S.obj({ type: str }),
  run: (ctx, p) => {
    let n = 0;
    for (const pl of planList(ctx)) if (pl.by === p.id) { delete plans(ctx)[pl.id]; n++; }
    return { data: { removed: n } };
  },
});
