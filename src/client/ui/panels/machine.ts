/**
 * Machine section of the container panel, for objects on the power grid: the network's supply and
 * demand, a generator's output and fuel, and for automatic crafters the recipe picker (only
 * recipes this player can run on this machine), the batch progress and why it is stopped.
 * Structural changes rebuild it (see `machineSignature`); progress and wattage update in place.
 */
import { h } from '../dom';
import { t, hasKey } from '../../i18n';
import { fmt, itemName } from '../format';
import { iconUrl } from '../../render/art';
import type { Session } from '../../game/session';
import type { ObjectState } from '../../../sim/state';
import { FUEL_JOULES, crafterFn, crafterRecipes, networkOf, powerFn } from '../../../sim/industry/power';
import { recipeLock } from '../../../sim/actor/crafting';

export function isMachine(session: Session, o: ObjectState | undefined): boolean {
  return !!o && !!powerFn(session.sim.ctx, o.def);
}

export function machineSignature(session: Session, o: ObjectState): string {
  const st = o.state;
  return `${st.recipe ?? ''}|${st.status ?? ''}|${st.powered ?? ''}|${st.running ?? ''}|${networkOf(session.sim.ctx, o.id)?.members.length ?? 0}`;
}

export interface MachineSection {
  el: HTMLElement;
  /** Refresh the live numbers (call a few times a second). */
  refresh(): void;
}

export function machineSection(session: Session, o: ObjectState, setRecipe: (id: string | null) => void): MachineSection {
  const ctx = session.sim.ctx;
  const f = powerFn(ctx, o.def)!;
  const cr = crafterFn(ctx, o.def);
  const p = session.player;
  const el = h('div.machine');
  const live: Array<() => void> = [];

  // Network line.
  const net = h('div.machine-net');
  live.push(() => {
    const n = networkOf(ctx, o.id);
    const linked = (n?.members.length ?? 1) > 1;
    if (!n || (!linked && f.role === 'sink')) net.textContent = t('machine.noGrid');
    else if (n.demand > 0) net.textContent = t('machine.grid', { supply: fmt(n.capacity), demand: fmt(n.demand), p: Math.round(n.satisfaction * 100) });
    else net.textContent = t('machine.gridIdle', { n: n.members.length });
    net.classList.toggle('bad', !!n && n.demand > 0 && n.satisfaction < 1);
  });
  el.appendChild(net);

  if (f.role === 'source') {
    const out = h('div');
    const fuel = h('div.dim');
    live.push(() => {
      out.textContent = t('machine.output', { n: fmt(Number(o.state.output ?? 0)), max: fmt(f.watts ?? 0) });
      if (f.source === 'solar') fuel.textContent = Number(o.state.output ?? 0) > 0 || o.state.running ? t('machine.sunny') : t('machine.noSun');
      else {
        const burn = Number(o.state.burn ?? 0);
        const secs = burn / Math.max(1, f.watts ?? 1);
        fuel.textContent = burn > 0
          ? t('machine.fuel', { item: o.state.fuelItem ? itemName(session.content, String(o.state.fuelItem)) : '', s: fmt(secs) })
          : t('machine.noFuel');
      }
    });
    el.append(out, fuel);
    if (f.source !== 'solar') el.appendChild(h('div.hint', null, t('machine.fuelHint', { kj: fmt(FUEL_JOULES / 1000) })));
  } else if (f.role === 'sink') {
    el.appendChild(h('div', null, t('machine.draw', { n: fmt(f.watts ?? 0) })));
  }

  if (cr && p) {
    const options = crafterRecipes(ctx, o.def).filter((r) => !recipeLock(ctx, p, r) || recipeLock(ctx, p, r) === 'industrial_only');
    const label = (id: string) => {
      const r = ctx.content.maps.recipes.get(id)!;
      const out = r.outputs[0]!;
      const ins = r.inputs.map((i) => `${itemName(session.content, i.item)} ${i.count}`).join(' + ');
      return `${itemName(session.content, out.item)}${out.count > 1 ? ` ×${out.count}` : ''} ← ${ins}`;
    };
    const sel = h('select.machine-recipe', { 'aria-label': t('machine.recipe') }) as HTMLSelectElement;
    sel.appendChild(h('option', { value: '' }, t('machine.pick')));
    for (const r of options.sort((a, b) => label(a.id).localeCompare(label(b.id)))) sel.appendChild(h('option', { value: r.id }, label(r.id)));
    sel.value = typeof o.state.recipe === 'string' ? o.state.recipe : '';
    sel.addEventListener('change', () => setRecipe(sel.value || null));
    el.appendChild(h('label.machine-pick', null, h('span', null, t('machine.recipe')), sel));
    const r = typeof o.state.recipe === 'string' ? ctx.content.maps.recipes.get(o.state.recipe) : undefined;
    if (r) {
      el.appendChild(h('div.machine-io', null,
        ...r.inputs.map((i) => h('span.chip-item', null, h('img.icon', { src: iconUrl(i.item), alt: '' }), `${i.count}`)),
        h('span.dim', null, '→'),
        ...r.outputs.map((i) => h('span.chip-item', null, h('img.icon', { src: iconUrl(i.item), alt: '' }), `${i.count}`)),
      ));
      const fill = h('div.progress-fill');
      const txt = h('span');
      el.appendChild(h('div.progress', null, fill, txt));
      live.push(() => {
        const prog = Math.min(1, Number(o.state.progress ?? 0) / r.time);
        fill.style.width = `${(prog * 100).toFixed(1)}%`;
        const status = String(o.state.status ?? 'idle');
        txt.textContent = hasKey(`machine.status.${status}`) ? t(`machine.status.${status}`) : status;
      });
    }
    el.appendChild(h('div.hint', null, t('machine.crafterHint')));
  }
  const refresh = () => { for (const fn of live) fn(); };
  refresh();
  return { el, refresh };
}
