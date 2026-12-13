/**
 * Machine UI for objects on the power grid and in liquid networks: the network's supply, demand and stored energy, a
 * generator's output and fuel, a battery's charge, an inserter's direction and filter, and for
 * automatic crafters the recipe picker (only recipes this player can run on this machine), the
 * batch progress and why it is stopped; for pumps, pipes, tanks, outlets and sprinklers the liquid
 * network's contents, a pump's state and an outlet's or sprinkler's switch. The section sits in the container panel for machines with
 * storage, and in its own `MachinePanel` for the rest (inserters, batteries, lamps, poles, solar).
 * Structural changes rebuild it (see `machineSignature`); progress and wattage update in place.
 */
import { h, clear } from '../dom';
import { Panel, type UiHost } from './base';
import { button } from '../widgets';
import { t, hasKey } from '../../i18n';
import { fmt, itemName, objectName } from '../format';
import { iconUrl } from '../../render/art';
import type { Session } from '../../game/session';
import type { ObjectState } from '../../../sim/state';
import { FUEL_JOULES, PRIORITIES, crafterFn, crafterRecipes, networkOf, powerFn, sinkPriority } from '../../../sim/industry/power';
import { recipeLock } from '../../../sim/actor/crafting';
import { inserterFn, inserterSource, dirOf, sorterFn } from '../../../sim/industry/logistics';
import { canUseObject } from '../../../sim/world/objects';
import { fluidFn, fluidNetworkOf, liquidName, machineLiquid, wellRichness } from '../../../sim/industry/fluids';
import { battery, droneNetworks, dronesOf, portFn, portsInRange, requestStatus } from '../../../sim/industry/drones';
import { plansInReach } from '../../../sim/industry/dronebuild';
import { LIQ_FULL, wrapDx } from '../../../sim/world/constants';
import { FUSE_ITEM, FUSE_RESET, fuseCut, fuseFn } from '../../../sim/industry/overload';
import { countItem } from '../../../sim/actor/inventory';
import { lifeFn } from '../../../sim/world/lifesupport';
import { gravFn } from '../../../sim/world/gravity';
import { FILL, MAX_COUNT, circuitKind, circuitReading, conditionOf, watchedChest, type CircuitKind } from '../../../sim/industry/circuits';

export function isMachine(session: Session, o: ObjectState | undefined): boolean {
  return !!o && (!!powerFn(session.sim.ctx, o.def) || !!fluidFn(session.sim.ctx, o.def) || !!sorterFn(session.sim.ctx, o.def) || !!circuitKind(session.sim.ctx, o.def));
}

export function machineSignature(session: Session, o: ObjectState): string {
  const st = o.state;
  const fl = fluidFn(session.sim.ctx, o.def) ? fluidNetworkOf(session.sim.ctx, o.id) : undefined;
  return `${st.cond ?? ''}|${st.recipe ?? ''}|${st.status ?? ''}|${st.prio ?? ''}|${st.powered ?? ''}|${st.blown ?? ''}|${st.cut ?? ''}|${st.tripped ?? ''}|${st.running ?? ''}|${st.dir ?? ''}|${st.filter ?? ''}|${networkOf(session.sim.ctx, o.id)?.members.length ?? 0}|${st.closed ?? ''}|${fl?.members.length ?? ''}`;
}

export interface MachineActions {
  setRecipe(id: string | null): void;
  rotate(): void;
  setFilter(item: string | null): void;
  /** Open/close an outlet, switch a sprinkler. */
  toggle(): void;
  /** Set a consumer's power priority (1 high, 2 normal, 3 low). */
  setPriority(prio: number): void;
  /** Fuse box: put in a new fuse, or choose which priorities it cuts (3 low, 2 normal and low). */
  fuse(action: { replace: true } | { cut: number }): void;
  /** Set or clear (null) a circuit condition. */
  setCondition(c: { item: string; op: '<' | '>'; count: number } | null): void;
}

/** "3 right, 2 up" from the machine to where its air leaks. */
function leakWhere(width: number, o: ObjectState): string {
  if (typeof o.state.leakX !== 'number' || typeof o.state.leakY !== 'number') return '';
  const dx = wrapDx(o.x, o.state.leakX, width), dy = o.state.leakY - o.y;
  const parts: string[] = [];
  if (dx) parts.push(t(dx > 0 ? 'air.right' : 'air.left', { n: Math.abs(dx) }));
  if (dy) parts.push(t(dy < 0 ? 'air.up' : 'air.down', { n: Math.abs(dy) }));
  return parts.length ? parts.join(', ') : t('air.here');
}

const kj = (j: number) => fmt(Math.round(j / 100) / 10);

/**
 * Items offered for a filter: an inserter's source chest; for a sorter, the player's bag and the
 * items lying on belts within a few tiles of it.
 */
export function filterChoices(session: Session, o: ObjectState): string[] {
  const ctx = session.sim.ctx;
  const items = new Set<string>();
  if (sorterFn(ctx, o.def)) {
    const p = session.player;
    if (p) for (const st of ctx.state.inventories[p.inventoryId]?.slots ?? []) if (st) items.add(st.item);
    const W = ctx.world.width;
    for (const d of Object.values(ctx.state.drops)) {
      const dx = Math.abs(((d.x - o.x) % W + W + W / 2) % W - W / 2);
      if (dx < 12 && Math.abs(d.y - o.y) < 6) items.add(d.stack.item);
    }
  } else {
    const src = inserterSource(ctx, o);
    if (src?.inventoryId) for (const st of ctx.state.inventories[src.inventoryId]?.slots ?? []) if (st) items.add(st.item);
  }
  items.delete('death_pack');
  return [...items].sort();
}

export interface MachineSection {
  el: HTMLElement;
  /** Refresh the live numbers (call a few times a second). */
  refresh(): void;
}

export function machineSection(session: Session, o: ObjectState, act: MachineActions): MachineSection {
  const ctx = session.sim.ctx;
  const f = powerFn(ctx, o.def);
  const cr = crafterFn(ctx, o.def);
  const p = session.player;
  const el = h('div.machine');
  const live: Array<() => void> = [];

  // Network line.
  const net = h('div.machine-net');
  if (f) live.push(() => {
    const n = networkOf(ctx, o.id);
    const linked = (n?.members.length ?? 1) > 1;
    if (!n || (!linked && f.role === 'sink')) net.textContent = t('machine.noGrid');
    else {
      net.textContent = n.demand > 0
        ? t('machine.grid', { supply: fmt(n.capacity), demand: fmt(n.demand), p: Math.round(n.satisfaction * 100) })
        : t('machine.gridIdle', { n: n.members.length });
      if (n.storeMax > 0) net.textContent += t('machine.store', { kj: kj(n.stored), max: kj(n.storeMax) });
      if ((n.overload ?? 1) > 1) net.textContent += t('machine.overload', { p: Math.round(((n.overload ?? 1) - 1) * 100) });
      if (n.cut) net.textContent += t(n.cut === 2 ? 'machine.cutNormal' : 'machine.cutLow');
    }
    net.classList.toggle('bad', !!n && (n.demand > 0 && n.satisfaction < 1 || (n.overload ?? 1) > 1 || !!n.cut));
  });
  if (f) el.appendChild(net);

  // Oxygen generator: whether the room holds air, and where it leaks.
  const life = lifeFn(ctx, o.def);
  if (life) {
    const air = h('div.machine-status');
    live.push(() => {
      const s = String(o.state.status ?? 'no_power');
      air.textContent = t(`air.status.${s}`, { n: Number(o.state.room ?? 0), max: life.area, warm: life.warm ?? 18, where: leakWhere(ctx.world.width, o) });
      air.classList.toggle('bad', s !== 'working');
    });
    el.appendChild(air);
    el.appendChild(h('div.hint', null, t('air.hint', { max: life.area })));
  }

  // Gravity generator: whether its room has gravity.
  const grav = gravFn(ctx, o.def);
  if (grav) {
    const gs = h('div.machine-status');
    live.push(() => {
      const s = String(o.state.status ?? 'no_power');
      gs.textContent = t(`grav.status.${s}`, { n: Number(o.state.room ?? 0), max: grav.area, g: grav.strength });
      gs.classList.toggle('bad', s !== 'working');
    });
    el.appendChild(gs);
    el.appendChild(h('div.hint', null, t('grav.hint', { max: grav.area })));
  }

  if (f?.role === 'source') {
    const out = h('div');
    const fuel = h('div.dim');
    live.push(() => {
      out.textContent = t('machine.output', { n: fmt(Number(o.state.output ?? 0)), max: fmt(f.watts ?? 0) });
      if (f.source === 'solar') fuel.textContent = Number(o.state.output ?? 0) > 0 || o.state.running ? t('machine.sunny') : t('machine.noSun');
      else if (f.source === 'lava') fuel.textContent = o.state.status === 'no_lava' ? t('machine.noLava') : t('machine.lavaOk');
      else if (f.source === 'steam' && o.state.status === 'no_water') fuel.textContent = t('machine.noWater');
      else {
        const burn = Number(o.state.burn ?? 0);
        const secs = burn / Math.max(1, f.watts ?? 1);
        fuel.textContent = burn > 0
          ? t('machine.fuel', { item: o.state.fuelItem ? itemName(session.content, String(o.state.fuelItem)) : '', s: fmt(secs) })
          : t('machine.noFuel');
      }
    });
    const heat = h('div.dim');
    live.push(() => {
      const hv = Number(o.state.heat ?? 0);
      heat.textContent = o.state.tripped ? t('machine.tripped', { p: Math.round(hv) }) : hv > 0 ? t('machine.heat', { p: Math.round(hv) }) : '';
      heat.classList.toggle('bad', !!o.state.tripped || hv >= 70);
    });
    el.append(out, fuel, heat);
    if (f.source === 'steam') el.appendChild(h('div.hint', null, t('machine.steamHint', { kj: fmt((FUEL_JOULES * (f.efficiency ?? 1)) / 1000) })));
    else if (f.source === 'lava') el.appendChild(h('div.hint', null, t('machine.lavaHint')));
    else if (f.source !== 'solar') el.appendChild(h('div.hint', null, t('machine.fuelHint', { kj: fmt(FUEL_JOULES / 1000) })));
  } else if (f?.role === 'sink') {
    el.appendChild(h('div', null, t('machine.draw', { n: fmt(f.watts ?? 0) })));
    // Power priority: who is served first when the grid runs short.
    const cur = sinkPriority(o);
    const row = h('div.machine-pick.prio-pick', { role: 'group', 'aria-label': t('machine.prio') }, h('span', null, t('machine.prio')));
    for (const pr of PRIORITIES) {
      const b = button(t(`machine.prio${pr}`), () => act.setPriority(pr), 'small');
      b.setAttribute('aria-pressed', String(pr === cur));
      b.classList.toggle('active', pr === cur);
      row.appendChild(b);
    }
    const share = h('div.dim');
    live.push(() => {
      const s = typeof o.state.supply === 'number' ? o.state.supply : null;
      share.textContent = o.state.cutOff ? t('machine.cutOff') : s === null ? '' : s >= 1 ? t('machine.shareFull') : s <= 0 ? t('machine.shareShed') : t('machine.share', { p: Math.round(s * 100) });
      share.classList.toggle('bad', !!o.state.cutOff || s !== null && s < 1);
    });
    el.append(row, share, h('div.hint', null, t('machine.prioHint')));
  } else if (f?.role === 'battery') {
    const max = f.store ?? 1;
    const fill = h('div.progress-fill.battery');
    const txt = h('span');
    const flow = h('div.dim');
    el.append(h('div.progress', null, fill, txt), flow, h('div.hint', null, t('machine.batteryHint', { n: fmt(f.watts ?? 0) })));
    live.push(() => {
      const c = Number(o.state.charge ?? 0), w = Number(o.state.flow ?? 0);
      fill.style.width = `${Math.min(100, (c / max) * 100).toFixed(1)}%`;
      txt.textContent = t('machine.battery', { p: Math.round((c / max) * 100), kj: kj(c), max: kj(max) });
      flow.textContent = w > 0 ? t('machine.charging', { n: fmt(w) }) : w < 0 ? t('machine.discharging', { n: fmt(-w) }) : t('machine.batteryIdle');
    });
  }

  const fz = fuseFn(ctx, o.def);
  if (fz) {
    const state = h('div.machine-status');
    const spare = h('div.dim');
    const cur = fuseCut(o, fz);
    const row = h('div.machine-pick.prio-pick', { role: 'group', 'aria-label': t('fuse.cut') }, h('span', null, t('fuse.cut')));
    for (const c of [3, 2]) {
      const b = button(t(`fuse.cut${c}`), () => act.fuse({ cut: c }), 'small');
      b.setAttribute('aria-pressed', String(c === cur));
      b.classList.toggle('active', c === cur);
      row.appendChild(b);
    }
    const fix = button(t('fuse.replace'), () => act.fuse({ replace: true }), 'small');
    live.push(() => {
      const blown = !!o.state.blown;
      state.textContent = blown ? t('fuse.blown', { level: t(`fuse.cut${fuseCut(o, fz)}`) }) : t('fuse.ok');
      state.classList.toggle('bad', blown);
      fix.disabled = !blown;
      const n = o.inventoryId ? countItem(ctx.state.inventories[o.inventoryId]!, FUSE_ITEM) : 0;
      const mine = p ? countItem(ctx.state.inventories[p.inventoryId]!, FUSE_ITEM) : 0;
      spare.textContent = t('fuse.spares', { n, mine });
    });
    el.append(state, row, h('div.row', null, fix), spare, h('div.hint', null, t('fuse.hint', { s: FUSE_RESET })));
  }

  const port = portFn(ctx, o.def);
  if (port) {
    const fleet = h('div');
    const links = h('div.dim');
    const wants = h('div.dim');
    const builds = h('div.dim');
    const power = h('div.dim');
    const net = h('div.dim');
    el.append(fleet, power, net, links, wants, builds);
    live.push(() => {
      const ds = dronesOf(ctx, o);
      const out = ds.filter((d) => d.s !== 'idle').length;
      const building = ds.filter((d) => d.s === 'fetch' || d.s === 'build').length;
      fleet.textContent = t('drone.fleet', { n: ds.length, out, idle: ds.length - out }) + (building ? t('drone.building', { n: building }) : '');
      const avg = ds.length ? ds.reduce((n, d) => n + battery(d), 0) / ds.length : 1;
      const charging = ds.filter((d) => d.s === 'idle' && battery(d) < 1).length;
      power.textContent = t('drone.battery', { p: Math.round(avg * 100) }) + (charging ? t('drone.charging', { n: charging }) : '');
      const linked = droneNetworks(ctx).netOf.get(o.id)?.ports.length ?? 1;
      net.textContent = linked > 1 ? t('drone.net', { n: linked }) : '';
      const chests = Object.values(ctx.state.objects).filter((c) => c.state.logi && portsInRange(ctx, c).includes(o));
      const reqs = chests.filter((c) => c.state.logi === 'request');
      links.textContent = t('drone.links', { r: port.range, p: chests.length - reqs.length, q: reqs.length });
      const short = reqs.flatMap((c) => requestStatus(ctx, c)).filter((q) => q.short > 0);
      wants.textContent = short.length
        ? t('drone.short', { list: short.slice(0, 4).map((q) => `${itemName(session.content, q.item)} ${q.short}`).join(' · ') })
        : reqs.length ? t('drone.allMet') : '';
      const pl = plansInReach(ctx, o, port);
      builds.textContent = pl.total || o.state.built ? t('drone.plans', { n: pl.total, rm: pl.removal, built: Number(o.state.built ?? 0) }) : '';
    });
    el.appendChild(h('div.hint', null, t('drone.hint', { r: port.range, c: port.carry })));
  }

  const fl = fluidFn(ctx, o.def);
  if (fl) {
    const tiles = (u: number) => fmt(Math.round((u / LIQ_FULL) * 10) / 10);
    const fill = h('div.progress-fill.fluid');
    const txt = h('span');
    const info = h('div.dim');
    el.append(h('div.machine-net', null, t('fluid.network')), h('div.progress', null, fill, txt), info);
    live.push(() => {
      const n = fluidNetworkOf(ctx, o.id);
      const amount = n?.amount ?? 0, cap = Math.max(1, n?.capacity ?? fl.capacity);
      const kind = liquidName(n?.type ?? 0);
      fill.style.width = `${Math.min(100, (amount / cap) * 100).toFixed(1)}%`;
      fill.classList.toggle('lava', kind === 'lava');
      fill.classList.toggle('oil', kind === 'oil');
      txt.textContent = amount > 0
        ? t('fluid.contents', { liquid: t(`fluid.${kind}`), n: tiles(amount), max: tiles(cap) })
        : t('fluid.empty', { max: tiles(cap) });
      info.textContent = t('fluid.members', { n: n?.members.length ?? 1 });
    });
    const status = h('div.machine-status');
    if (fl.role === 'pump') {
      live.push(() => {
        const s = String(o.state.status ?? 'idle');
        status.textContent = hasKey(`fluid.status.${s}`) ? t(`fluid.status.${s}`) : s;
        status.classList.toggle('bad', s !== 'working');
      });
      el.append(status, h('div.hint', null, t('fluid.pumpHint', { n: tiles(fl.rate ?? LIQ_FULL) })));
    } else if (fl.role === 'well') {
      const rich = wellRichness(ctx, o);
      const field = h('div', null, rich > 0
        ? t('fluid.field', { p: Math.round(rich * 100), n: fmt(Math.round((fl.rate ?? 8) * rich * 10) / 10) })
        : t('fluid.noField'));
      field.classList.toggle('bad', rich <= 0);
      live.push(() => {
        const s = String(o.state.status ?? 'idle');
        status.textContent = hasKey(`fluid.status.${s}`) ? t(`fluid.status.${s}`) : s;
        status.classList.toggle('bad', s !== 'working');
      });
      el.append(field, status, h('div.hint', null, t('fluid.wellHint')));
    } else if (fl.role === 'outlet' || fl.role === 'sprinkler') {
      const open = !o.state.closed;
      el.appendChild(h('div.machine-pick', null,
        h('span', null, fl.role === 'outlet' ? t(open ? 'fluid.open' : 'fluid.closed') : t(open ? 'fluid.on' : 'fluid.off')),
        button(fl.role === 'outlet' ? t(open ? 'fluid.close' : 'fluid.openIt') : t(open ? 'fluid.turnOff' : 'fluid.turnOn'), () => act.toggle(), 'small')));
      if (fl.role === 'sprinkler') {
        live.push(() => {
          status.textContent = o.state.watering ? t('fluid.watering') : o.state.closed ? '' : t('fluid.noWater');
          status.classList.toggle('bad', !o.state.watering && !o.state.closed);
        });
        el.append(status, h('div.hint', null, t('fluid.sprinklerHint', { r: fl.radius ?? 6 })));
      } else el.appendChild(h('div.hint', null, t('fluid.outletHint')));
    } else el.appendChild(h('div.hint', null, t(fl.role === 'tank' ? 'fluid.tankHint' : 'fluid.pipeHint')));
  }

  const sorter = !!sorterFn(ctx, o.def);
  if (inserterFn(ctx, o.def) || sorter) {
    const dir = h('span', null, dirOf(o) === 1 ? t('machine.dirRight') : t('machine.dirLeft'));
    el.appendChild(h('div.machine-pick', null, h('span', null, t('machine.dir')), dir,
      button(t('machine.flip'), () => act.rotate(), 'small')));
    // Filter: anything in the source chest (a sorter: the player's bag and what its belts carry),
    // plus the current choice.
    const items = new Set<string>();
    for (const it of filterChoices(session, o)) items.add(it);
    if (typeof o.state.filter === 'string') items.add(o.state.filter);
    const sel = h('select.machine-filter', { 'aria-label': t('machine.filter') }) as HTMLSelectElement;
    sel.appendChild(h('option', { value: '' }, t('machine.filterAny')));
    for (const it of [...items].sort((a, b) => itemName(session.content, a).localeCompare(itemName(session.content, b)))) sel.appendChild(h('option', { value: it }, itemName(session.content, it)));
    sel.value = typeof o.state.filter === 'string' ? o.state.filter : '';
    sel.addEventListener('change', () => act.setFilter(sel.value || null));
    el.appendChild(h('label.machine-pick', null, h('span', null, t('machine.filter')), sel));
    const status = h('div.machine-status');
    live.push(() => {
      const s = String(o.state.status ?? 'idle');
      status.textContent = sorter
        ? (typeof o.state.filter !== 'string' ? t('machine.sorterOff') : s === 'blocked' ? t('machine.sorterBlocked') : t('machine.sorterOn'))
        : hasKey(`machine.status.${s}`) ? t(`machine.status.${s}`) : s;
      status.classList.toggle('bad', s !== 'working' && s !== 'idle' && (!sorter || s === 'blocked'));
    });
    el.append(status, h('div.hint', null, t(sorter ? 'machine.sorterHint' : 'machine.inserterHint')));
  }

  if (cr && p) {
    const options = crafterRecipes(ctx, o.def).filter((r) => !recipeLock(ctx, p, r) || recipeLock(ctx, p, r) === 'industrial_only');
    const tiles = (u: number) => fmt(Math.round((u / LIQ_FULL) * 100) / 100);
    const label = (id: string) => {
      const r = ctx.content.maps.recipes.get(id)!;
      const out = r.outputs[0]!;
      const ins = [
        ...r.inputs.map((i) => `${itemName(session.content, i.item)} ${i.count}`),
        ...(r.fluids ?? []).map((f) => t('fluid.amount', { liquid: t(`fluid.${f.liquid}`), n: tiles(f.amount) })),
      ].join(' + ');
      return `${itemName(session.content, out.item)}${out.count > 1 ? ` ×${out.count}` : ''} ← ${ins}`;
    };
    const sel = h('select.machine-recipe', { 'aria-label': t('machine.recipe') }) as HTMLSelectElement;
    sel.appendChild(h('option', { value: '' }, t('machine.pick')));
    for (const r of options.sort((a, b) => label(a.id).localeCompare(label(b.id)))) sel.appendChild(h('option', { value: r.id }, label(r.id)));
    sel.value = typeof o.state.recipe === 'string' ? o.state.recipe : '';
    sel.addEventListener('change', () => act.setRecipe(sel.value || null));
    el.appendChild(h('label.machine-pick', null, h('span', null, t('machine.recipe')), sel));
    const r = typeof o.state.recipe === 'string' ? ctx.content.maps.recipes.get(o.state.recipe) : undefined;
    if (r) {
      el.appendChild(h('div.machine-io', null,
        ...r.inputs.map((i) => h('span.chip-item', null, h('img.icon', { src: iconUrl(i.item), alt: '' }), `${i.count}`)),
        ...(r.fluids ?? []).map((f) => h(`span.chip-item.chip-liquid.${f.liquid}`, null, h('span.liquid-dot'), t('fluid.amount', { liquid: t(`fluid.${f.liquid}`), n: tiles(f.amount) }))),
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
    // Machines that run liquid recipes: what the pipes they touch hold.
    if (crafterRecipes(ctx, o.def).some((x) => x.fluids?.length)) {
      const reach = h('div.dim');
      el.appendChild(reach);
      live.push(() => {
        const have = (['oil', 'water', 'lava'] as const).map((k) => [k, machineLiquid(ctx, o, k)] as const).filter(([, n]) => n > 0);
        reach.textContent = have.length
          ? t('fluid.reach', { list: have.map(([k, n]) => t('fluid.amount', { liquid: t(`fluid.${k}`), n: tiles(n) })).join(' · ') })
          : t('fluid.reachNone');
      });
      el.appendChild(h('div.hint', null, t('fluid.refineryHint')));
    } else el.appendChild(h('div.hint', null, t('machine.crafterHint')));
  }
  const kind = circuitKind(ctx, o.def);
  if (kind) circuitSection(session, o, kind, act, el, live);
  const refresh = () => { for (const fn of live) fn(); };
  refresh();
  return { el, refresh };
}

/** Panel for machines without storage: inserters, batteries, lamps, poles, solar panels, liquid networks. */
export class MachinePanel extends Panel {
  objectId = '';
  private section: MachineSection | null = null;
  private lastSig = '';

  constructor(host: UiHost) {
    super('machine', t('panel.machine'), host);
  }

  private obj(): ObjectState | undefined {
    return this.session.sim.state.objects[this.objectId];
  }

  protected signature(): string {
    const o = this.obj(), p = this.player;
    // Walked away or the machine is gone: close.
    if (!o || !p || !canUseObject(this.session.sim.ctx, p, o, 7)) {
      queueMicrotask(() => this.host.close(this.id));
      return 'closed';
    }
    // Don't rebuild under an open dropdown (it would close it).
    if (document.activeElement?.classList.contains('machine-filter')) return this.lastSig;
    const srcItems = inserterFn(this.session.sim.ctx, o.def) || sorterFn(this.session.sim.ctx, o.def) ? filterChoices(this.session, o).join(',') : '';
    this.lastSig = `${o.id}|${machineSignature(this.session, o)}|${srcItems}`;
    return this.lastSig;
  }

  protected override live(): void {
    this.section?.refresh();
  }

  protected render(): void {
    clear(this.body);
    const o = this.obj();
    if (!o) return;
    this.titleEl.textContent = objectName(this.content, o.def);
    this.section = machineSection(this.session, o, {
      setRecipe: (recipe) => { this.cmd({ type: 'setRecipe', objectId: o.id, ...(recipe ? { recipe } : {}) }, false); this.invalidate(); },
      rotate: () => { this.cmd({ type: 'rotate', objectId: o.id }, false); this.invalidate(); },
      setFilter: (item) => { this.cmd({ type: 'setFilter', objectId: o.id, ...(item ? { item } : {}) }, false); this.invalidate(); },
      toggle: () => { this.cmd({ type: 'fluidToggle', objectId: o.id }, false); this.invalidate(); },
      setPriority: (prio) => { this.cmd({ type: 'setPriority', objectId: o.id, prio }, false); this.invalidate(); },
      fuse: (a) => { this.cmd('replace' in a ? { type: 'replaceFuse', objectId: o.id } : { type: 'setFuseCut', objectId: o.id, cut: a.cut }, false); this.invalidate(); },
      setCondition: (c) => { this.cmd({ type: 'setCondition', objectId: o.id, ...(c ? c : {}) }, false); this.invalidate(); },
    });
    this.body.appendChild(this.section.el);
  }
}

/**
 * The circuit condition of an inserter, signal belt or pump: what to count, `<` or `>`, how many,
 * and the live reading. A signal belt also gets its direction switch here (right-click opens this).
 */
function circuitSection(session: Session, o: ObjectState, kind: CircuitKind, act: MachineActions, el: HTMLElement, live: Array<() => void>): void {
  const ctx = session.sim.ctx;
  const gate = !!ctx.content.fn(o.def, 'gate');
  if (gate) {
    el.appendChild(h('div.machine-pick', null, h('span', null, t('machine.dir')), h('span', null, dirOf(o) === 1 ? t('machine.dirRight') : t('machine.dirLeft')),
      button(t('machine.flip'), () => act.rotate(), 'small')));
  }
  const cur = conditionOf(o);
  el.appendChild(h('div.machine-head', null, t('circuit.title')));
  let item = cur?.item ?? (kind === 'fill' ? FILL : '');
  const row = h('div.machine-pick.circuit-row');
  if (kind === 'items') {
    const items = new Set<string>();
    const chest = watchedChest(ctx, o);
    if (chest?.inventoryId) for (const st of ctx.state.inventories[chest.inventoryId]?.slots ?? []) if (st) items.add(st.item);
    const p = session.player;
    if (p) for (const st of ctx.state.inventories[p.inventoryId]?.slots ?? []) if (st) items.add(st.item);
    if (cur) items.add(cur.item);
    items.delete('death_pack');
    const sel = h('select.machine-filter.circuit-item', { 'aria-label': t('circuit.item') }) as HTMLSelectElement;
    sel.appendChild(h('option', { value: '' }, t('circuit.none')));
    for (const it of [...items].sort((a, b) => itemName(session.content, a).localeCompare(itemName(session.content, b)))) sel.appendChild(h('option', { value: it }, itemName(session.content, it)));
    sel.value = item;
    sel.addEventListener('change', () => { item = sel.value; if (!item) act.setCondition(null); });
    row.appendChild(sel);
  } else row.appendChild(h('span', null, t('circuit.fill')));
  const op = h('select.circuit-op', { 'aria-label': t('circuit.op') }) as HTMLSelectElement;
  for (const v of ['<', '>'] as const) op.appendChild(h('option', { value: v }, v));
  op.value = cur?.op ?? '<';
  const count = h('input.circuit-count', { type: 'number', min: '0', max: String(kind === 'fill' ? 100 : MAX_COUNT), value: String(cur?.count ?? (kind === 'fill' ? 50 : 100)), 'aria-label': t('circuit.count') }) as HTMLInputElement;
  const apply = button(t('circuit.apply'), () => {
    if (!item) return act.setCondition(null);
    act.setCondition({ item, op: op.value as '<' | '>', count: Math.max(0, Math.floor(Number(count.value) || 0)) });
  }, 'small');
  row.append(op, count, apply);
  if (cur) row.appendChild(button(t('circuit.clear'), () => act.setCondition(null), 'small'));
  el.appendChild(row);
  const status = h('div.machine-status');
  live.push(() => {
    const c = conditionOf(o);
    const r = circuitReading(ctx, o);
    if (!c || !r) { status.textContent = t('circuit.off'); status.classList.remove('bad'); return; }
    const what = c.item === FILL ? t('circuit.fillNow', { n: r.value ?? 0 }) : r.value === null ? '' : t('circuit.countNow', { item: itemName(session.content, c.item), n: r.value, chest: r.chest ? objectName(session.content, ctx.state.objects[r.chest]?.def ?? '') : '' });
    status.textContent = r.value === null ? t(c.item === FILL ? 'circuit.noPipe' : 'circuit.noChest') : `${what} ${c.op} ${c.count} → ${t(r.ok ? 'circuit.run' : 'circuit.hold')}`;
    status.classList.toggle('bad', !r.ok);
  });
  el.append(status, h('div.hint', null, t(kind === 'fill' ? 'circuit.hintFill' : ctx.content.fn(o.def, 'inserter') ? 'circuit.hintInserter' : 'circuit.hintBelt')));
}
