/**
 * Factory panel (F): how the power grids and machines are doing.
 *  - figures: generation capacity, demand, share of demand met, stored energy (now);
 *  - line charts over the last five minutes: capacity vs demand (W), and battery charge (kJ);
 *  - bars: what machines made over the last ten minutes, per item;
 *  - every power grid and liquid network with its members and state.
 * A table view shows the same numbers without the charts. The history comes from the transient
 * factory record (sim/industry/stats.ts): it is not saved and restarts after loading.
 */
import { Panel, type UiHost } from './base';
import { h, clear } from '../dom';
import { button } from '../widgets';
import { t } from '../../i18n';
import { fmt, itemName } from '../format';
import { LineChart } from '../chart';
import { iconUrl } from '../../render/art';
import { POWER_HISTORY, PRODUCTION_MINUTES, factoryStats, recentProduction } from '../../../sim/industry/stats';
import { powerFn, powerNetworks } from '../../../sim/industry/power';
import { fluidNetworks, liquidName } from '../../../sim/industry/fluids';

/** Series colours (validated categorical slots 1 and 2, dark-surface steps). */
const BLUE = '#338ced';
const ORANGE = '#e76624';

/** "3분 20초 전" / "now". */
function agoText(secs: number): string {
  if (secs < 1) return t('factory.now');
  const m = Math.floor(secs / 60), s = Math.round(secs % 60);
  const span = m && s ? t('factory.minSec', { m, s }) : m ? t('factory.min', { n: m }) : t('factory.sec', { n: s });
  return t('factory.ago', { t: span });
}

const watts = (v: number) => `${fmt(v)} W`;
const kj = (v: number) => `${fmt(v / 1000, v < 10000 ? 1 : 0)} kJ`;

export class FactoryPanel extends Panel {
  private table = false;
  private readonly powerChart: LineChart;
  private readonly storeChart: LineChart;
  private tiles: HTMLElement | null = null;
  private status: HTMLElement | null = null;
  private charts: HTMLElement | null = null;
  private tableEl: HTMLElement | null = null;
  private prodEl: HTMLElement | null = null;
  private netEl: HTMLElement | null = null;
  private sinceEl: HTMLElement | null = null;
  private prodSig = '';
  private netSig = '';

  constructor(host: UiHost) {
    super('factory', t('panel.factory'), host, 'wide');
    this.interval = 1;
    const common = { timeLabel: (s: number) => agoText(s), span: POWER_HISTORY, tickEvery: 60 };
    this.powerChart = new LineChart({ ...common, title: t('factory.powerChart'), format: (v) => fmt(v) });
    this.storeChart = new LineChart({ ...common, title: t('factory.storeChart'), format: (v) => fmt(v / 1000, v && v < 10000 ? 1 : 0) });
  }

  protected signature(): string {
    return `${this.player ? 1 : 0}|${this.table}`;
  }

  protected render(): void {
    clear(this.body);
    this.prodSig = this.netSig = '';
    this.tiles = h('div.stat-tiles');
    this.status = h('div.factory-status');
    this.charts = h('div.factory-charts', null, this.powerChart.root, this.storeChart.root);
    this.tableEl = h('div.factory-table');
    this.prodEl = h('div.factory-prod');
    this.netEl = h('div.factory-nets');
    this.sinceEl = h('div.hint');
    const toggle = button(this.table ? t('factory.showCharts') : t('factory.showTable'), () => { this.table = !this.table; this.invalidate(); }, 'small');
    this.body.append(
      this.tiles, this.status,
      h('div.row', null, toggle),
      this.table ? this.tableEl : this.charts,
      h('div.section-title', null, t('factory.prodTitle')), this.prodEl,
      h('div.section-title', null, t('factory.netsTitle')), this.netEl,
      this.sinceEl, h('div.hint', null, t('factory.hint')),
    );
  }

  protected override live(): void {
    if (!this.tiles) return;
    const ctx = this.session.sim.ctx;
    const st = factoryStats(ctx);
    const now = ctx.state.meta.time;
    const last = st.samples[st.samples.length - 1];
    const nets = powerNetworks(ctx);

    // Figures (now).
    const met = last && last.demand > 0 ? last.served / last.demand : 1;
    const tile = (label: string, value: string) => h('div.stat-tile', null, h('div.stat-label', null, label), h('div.stat-value', null, value));
    clear(this.tiles).append(
      tile(t('factory.capacity'), watts(last?.capacity ?? 0)),
      tile(t('factory.demand'), watts(last?.demand ?? 0)),
      tile(t('factory.met'), `${Math.round(met * 100)}%`),
      tile(t('factory.stored'), last?.storeMax ? `${kj(last.stored)} / ${kj(last.storeMax)}` : t('factory.noBattery')),
    );
    if (!nets.length) this.status!.textContent = t('factory.noGrid');
    else if (!last || last.demand <= 0) this.status!.textContent = t('factory.idle');
    else if (met < 0.999) this.status!.textContent = t('factory.short', { p: Math.round(met * 100) });
    else this.status!.textContent = t('factory.ok');
    this.status!.className = `factory-status ${nets.length && last && last.demand > 0 ? (met < 0.999 ? 'warn' : 'good') : 'dim'}`;

    // History.
    const times = st.samples.map((s) => s.t);
    if (this.table) this.renderTable(now);
    else {
      this.powerChart.set([
        { key: 'capacity', label: t('factory.capacity'), color: BLUE, values: st.samples.map((s) => s.capacity) },
        { key: 'demand', label: t('factory.demand'), color: ORANGE, values: st.samples.map((s) => s.demand) },
      ], times, now, 10);
      const anyStore = st.samples.some((s) => s.storeMax > 0);
      this.storeChart.root.style.display = anyStore ? '' : 'none';
      if (anyStore) this.storeChart.set([{ key: 'stored', label: t('factory.stored'), color: BLUE, values: st.samples.map((s) => s.stored), area: true }], times, now, Math.max(...st.samples.map((s) => s.storeMax)));
    }

    this.renderProduction();
    this.renderNetworks();
    this.sinceEl!.textContent = t('factory.since', { t: agoText(Math.max(0, now - st.since)) });
  }

  private renderTable(now: number): void {
    const st = factoryStats(this.session.sim.ctx);
    const head = (...c: string[]) => h('tr', null, ...c.map((x) => h('th', null, x)));
    const rows: HTMLElement[] = [];
    // Every 30 seconds back from the newest sample.
    for (let i = st.samples.length - 1, next = Infinity; i >= 0; i--) {
      const s = st.samples[i]!;
      if (s.t > next) continue;
      next = s.t - 30 + 0.01;
      rows.push(h('tr', null, h('td', null, agoText(Math.max(0, Math.round(now - s.t)))), h('td', null, watts(s.capacity)), h('td', null, watts(s.demand)), h('td', null, watts(s.served)), h('td', null, s.storeMax ? kj(s.stored) : '—')));
    }
    const power = h('table.data-table', null,
      h('caption', null, t('factory.powerTable')),
      h('thead', null, head(t('factory.time'), t('factory.capacity'), t('factory.demand'), t('factory.served'), t('factory.stored'))),
      h('tbody', null, ...rows));
    clear(this.tableEl!).append(rows.length ? power : h('div.empty-note', null, t('factory.noSamples')));
  }

  private renderProduction(): void {
    const ctx = this.session.sim.ctx;
    const list = recentProduction(ctx);
    const sig = `${this.table}|${list.map((r) => `${r.item}:${r.perMinute.join(',')}`).join('|')}`;
    if (sig === this.prodSig) return;
    this.prodSig = sig;
    const el = clear(this.prodEl!);
    if (!list.length) {
      el.appendChild(h('div.empty-note', null, t('factory.noProd')));
      return;
    }
    if (this.table) {
      const mins = Array.from({ length: PRODUCTION_MINUTES }, (_, i) => (i === PRODUCTION_MINUTES - 1 ? t('factory.thisMin') : t('factory.minAgo', { n: PRODUCTION_MINUTES - 1 - i })));
      el.appendChild(h('table.data-table', null,
        h('caption', null, t('factory.prodTable')),
        h('thead', null, h('tr', null, h('th', null, t('factory.item')), ...mins.map((m) => h('th', null, m)), h('th', null, t('factory.total')))),
        h('tbody', null, ...list.map((r) => h('tr', null, h('td', null, itemName(this.content, r.item)), ...r.perMinute.map((n) => h('td', null, fmt(n))), h('td', null, h('strong', null, fmt(r.count))))))));
      return;
    }
    const max = Math.max(1, ...list.map((r) => r.count));
    el.appendChild(h('div.chart-title', null, t('factory.prodChart')));
    for (const r of list.slice(0, 12)) {
      const name = itemName(this.content, r.item);
      const lastMin = r.perMinute[PRODUCTION_MINUTES - 1] ?? 0;
      el.appendChild(h('div.bar-row', { 'data-tip': t('factory.prodTip', { item: name, n: fmt(r.count), m: fmt(lastMin) }) },
        h('img.icon.small', { src: iconUrl(r.item), alt: '' }),
        h('span.bar-label', null, name),
        h('span.bar-track', null, h('span.bar-fill', { style: `width:${((r.count / max) * 100).toFixed(1)}%;background:${BLUE}` }), h('span.bar-value', null, fmt(r.count)))));
    }
    if (list.length > 12) el.appendChild(h('div.dim', null, t('factory.prodMore', { n: list.length - 12 })));
  }

  private renderNetworks(): void {
    const ctx = this.session.sim.ctx;
    const nets = powerNetworks(ctx);
    const fluids = fluidNetworks(ctx).filter((n) => n.capacity > 0);
    const sig = nets.map((n) => `${n.members.length}:${Math.round(n.capacity)}:${Math.round(n.demand)}:${Math.round(n.satisfaction * 100)}:${n.shed ?? 0}:${Math.round(n.stored / 100)}:${Math.round((n.overload ?? 1) * 20)}:${n.cut ?? 0}`).join('|')
      + '#' + fluids.map((n) => `${n.members.length}:${n.amount}:${n.type}`).join('|');
    if (sig === this.netSig) return;
    this.netSig = sig;
    const el = clear(this.netEl!);
    if (!nets.length && !fluids.length) {
      el.appendChild(h('div.empty-note', null, t('factory.noNets')));
      return;
    }
    nets.forEach((n, i) => {
      let gen = 0, use = 0, bat = 0;
      for (const id of n.members) {
        const o = ctx.state.objects[id];
        const f = o ? powerFn(ctx, o.def) : undefined;
        if (f?.role === 'source') gen++;
        else if (f?.role === 'sink') use++;
        else if (f?.role === 'battery') bat++;
      }
      const short = n.demand > 0 && n.satisfaction < 0.999;
      el.appendChild(h('div.net-row', null,
        h('span.net-name', null, t('factory.grid', { n: i + 1 })),
        h('span.dim', null, t('factory.gridMembers', { g: gen, m: use, b: bat })),
        h('span.net-val', null, `${watts(n.demand)} / ${watts(n.capacity)}`),
        h('span', { class: short ? 'warn' : n.demand > 0 ? 'good' : 'dim' }, (short ? t('factory.gridShort', { p: Math.round(n.satisfaction * 100) }) : n.demand > 0 ? t('factory.gridOk') : t('factory.gridIdle'))
          + (n.shed ? ` · ${t('factory.shed', { n: n.shed })}` : '')
          + ((n.overload ?? 1) > 1 ? t('machine.overload', { p: Math.round(((n.overload ?? 1) - 1) * 100) }) : '')
          + (n.cut ? t(n.cut === 2 ? 'machine.cutNormal' : 'machine.cutLow') : ''))));
    });
    fluids.forEach((n) => {
      const liquid = liquidName(n.type);
      el.appendChild(h('div.net-row', null,
        h('span.net-name', null, liquid === 'none' ? t('factory.pipesEmpty') : t(`factory.pipes.${liquid}`)),
        h('span.dim', null, t('factory.pipeMembers', { n: n.members.length })),
        h('span.net-val', null, `${fmt(n.amount)} / ${fmt(n.capacity)}`),
        h('span.dim', null, `${Math.round((n.amount / Math.max(1, n.capacity)) * 100)}%`)));
    });
  }
}
