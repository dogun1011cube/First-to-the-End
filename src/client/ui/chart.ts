/**
 * A small SVG line chart for the overlay UI (factory panel). One y axis starting at zero, clean
 * ticks, hairline grid, 2px lines with an optional 10% area wash, an end dot per series, a legend
 * for two or more series, and a crosshair tooltip that lists every series at the hovered time. The
 * chart is focusable: ←/→ step through the samples, so the values are reachable without a mouse.
 *
 * The chart keeps its DOM between updates (`set` only rewrites paths), so hovering survives the
 * panel's once-a-second refresh. Labels are inserted with textContent only.
 */
import { h, clear } from './dom';

export interface ChartSeries {
  key: string;
  label: string;
  /** Mark colour (lines, dots, wash). Text never uses it. */
  color: string;
  values: number[];
  area?: boolean;
}

export interface LineChartOptions {
  /** What the chart shows (its heading and accessible name). */
  title: string;
  /** Value formatter for ticks and the tooltip. */
  format: (v: number) => string;
  /** Label for an x position given seconds before now. */
  timeLabel: (secondsAgo: number) => string;
  /** Visible window in seconds (the x axis spans [now - span, now]). */
  span: number;
  /** Seconds between x-axis ticks. */
  tickEvery: number;
}

const SVG = 'http://www.w3.org/2000/svg';
const W = 720;
const H = 150;
const M = { l: 52, r: 14, t: 10, b: 24 };
/** Chart chrome on the dark panel surface. */
export const CHART_INK = { grid: '#262b3a', base: '#4a5266', ring: '#11141d', text: '#9aa4b8' };

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** A round axis maximum: 1, 2, 2.5 or 5 × 10^k at or above `v`, with its tick step (4 steps). */
export function niceScale(v: number): { max: number; step: number } {
  const target = Math.max(v, 1e-9) / 4;
  const pow = 10 ** Math.floor(Math.log10(target));
  for (const m of [1, 2, 2.5, 5, 10]) {
    const step = m * pow;
    if (step * 4 >= v) return { max: step * 4, step };
  }
  return { max: 40 * pow, step: 10 * pow };
}

export class LineChart {
  readonly root: HTMLElement;
  private readonly svgEl: SVGSVGElement;
  private readonly gridG: SVGGElement;
  private readonly dataG: SVGGElement;
  private readonly hoverG: SVGGElement;
  private readonly tip: HTMLElement;
  private readonly legend: HTMLElement;
  private series: ChartSeries[] = [];
  private times: number[] = [];
  private now = 0;
  private yMax = 1;
  /** Hovered x as a share of the plot width (pointer), or a pinned sample index (keyboard). */
  private hoverFrac: number | null = null;
  private hoverIndex: number | null = null;

  constructor(private readonly opt: LineChartOptions) {
    this.svgEl = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', role: 'img', 'aria-label': opt.title });
    this.gridG = svg('g');
    this.dataG = svg('g');
    this.hoverG = svg('g', { 'pointer-events': 'none' });
    const hit = svg('rect', { x: M.l, y: M.t, width: W - M.l - M.r, height: H - M.t - M.b, fill: 'transparent' });
    this.svgEl.append(this.gridG, this.dataG, this.hoverG, hit);
    this.tip = h('div.chart-tip');
    this.legend = h('div.chart-legend');
    const plot = h('div.chart-plot', { tabindex: 0 }, this.svgEl as unknown as HTMLElement, this.tip);
    this.root = h('figure.chart', null, h('figcaption.chart-title', null, opt.title), this.legend, plot);

    const fromPointer = (e: PointerEvent) => {
      const r = this.svgEl.getBoundingClientRect();
      const x = ((e.clientX - r.left) / Math.max(1, r.width)) * W;
      this.hoverFrac = Math.min(1, Math.max(0, (x - M.l) / (W - M.l - M.r)));
      this.hoverIndex = null;
      this.drawHover();
    };
    hit.addEventListener('pointermove', fromPointer);
    hit.addEventListener('pointerdown', fromPointer);
    hit.addEventListener('pointerleave', () => { this.hoverFrac = null; this.drawHover(); });
    plot.addEventListener('keydown', (e) => {
      if (!this.times.length || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = this.hoverIndex ?? this.times.length - 1;
      this.hoverIndex = Math.min(this.times.length - 1, Math.max(0, cur + (e.key === 'ArrowLeft' ? -1 : 1)));
      this.hoverFrac = null;
      this.drawHover();
    });
    plot.addEventListener('focus', () => { if (this.hoverFrac === null) { this.hoverIndex = this.times.length - 1; this.drawHover(); } });
    plot.addEventListener('blur', () => { this.hoverIndex = null; this.drawHover(); });
  }

  private x(t: number): number {
    return M.l + (1 - (this.now - t) / this.opt.span) * (W - M.l - M.r);
  }

  private y(v: number): number {
    return H - M.b - (Math.max(0, v) / this.yMax) * (H - M.t - M.b);
  }

  /**
   * Replaces the data: `times` are game seconds (ascending), `now` is the right edge. `floor` is the
   * least y-axis top (e.g. battery size), so a flat or empty record still gets a readable scale.
   */
  set(series: ChartSeries[], times: number[], now: number, floor = 1): void {
    this.series = series;
    this.times = times;
    this.now = now;
    let max = 0;
    for (const s of series) for (const v of s.values) max = Math.max(max, v);
    const { max: yMax, step } = niceScale(Math.max(max, floor));
    this.yMax = yMax;
    this.drawGrid(step);
    this.drawData();
    this.drawLegend();
    if (this.hoverIndex !== null) this.hoverIndex = Math.min(this.hoverIndex, times.length - 1);
    this.drawHover();
  }

  private drawGrid(step: number): void {
    while (this.gridG.firstChild) this.gridG.removeChild(this.gridG.firstChild);
    for (let v = step; v <= this.yMax + 1e-9; v += step) {
      const y = Math.round(this.y(v)) + 0.5;
      this.gridG.append(svg('line', { x1: M.l, x2: W - M.r, y1: y, y2: y, stroke: CHART_INK.grid, 'stroke-width': 1 }));
    }
    for (let v = 0; v <= this.yMax + 1e-9; v += step) {
      const tx = svg('text', { x: M.l - 6, y: this.y(v) + 4, 'text-anchor': 'end', class: 'chart-tick' });
      tx.textContent = this.opt.format(v);
      this.gridG.append(tx);
    }
    for (let ago = this.opt.span; ago >= 0; ago -= this.opt.tickEvery) {
      const x = this.x(this.now - ago);
      const anchor = ago === this.opt.span ? 'start' : ago === 0 ? 'end' : 'middle';
      const tx = svg('text', { x, y: H - 6, 'text-anchor': anchor, class: 'chart-tick' });
      tx.textContent = this.opt.timeLabel(ago);
      this.gridG.append(tx);
    }
    const by = H - M.b + 0.5;
    this.gridG.append(svg('line', { x1: M.l, x2: W - M.r, y1: by, y2: by, stroke: CHART_INK.base, 'stroke-width': 1 }));
  }

  private drawData(): void {
    while (this.dataG.firstChild) this.dataG.removeChild(this.dataG.firstChild);
    const n = this.times.length;
    if (!n) return;
    for (const s of this.series) {
      let d = '';
      for (let i = 0; i < n; i++) d += `${i ? 'L' : 'M'}${this.x(this.times[i]!).toFixed(1)},${this.y(s.values[i] ?? 0).toFixed(1)}`;
      if (s.area) {
        const base = this.y(0).toFixed(1);
        const area = `${d}L${this.x(this.times[n - 1]!).toFixed(1)},${base}L${this.x(this.times[0]!).toFixed(1)},${base}Z`;
        this.dataG.append(svg('path', { d: area, fill: s.color, 'fill-opacity': 0.1, stroke: 'none' }));
      }
      this.dataG.append(svg('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    for (const s of this.series) {
      const cx = this.x(this.times[n - 1]!), cy = this.y(s.values[n - 1] ?? 0);
      this.dataG.append(svg('circle', { cx, cy, r: 4, fill: s.color, stroke: CHART_INK.ring, 'stroke-width': 2 }));
    }
  }

  private drawLegend(): void {
    const sig = this.series.map((s) => `${s.key}:${s.label}:${s.color}`).join('|');
    if (this.legend.dataset.sig === sig) return;
    this.legend.dataset.sig = sig;
    clear(this.legend);
    if (this.series.length < 2) return; // one series: the title names it
    for (const s of this.series) {
      const key = h('span.chart-key', { style: `border-top-color:${s.color}` });
      const label = h('span');
      label.textContent = s.label;
      this.legend.appendChild(h('span.chart-legend-item', null, key, label));
    }
  }

  private drawHover(): void {
    while (this.hoverG.firstChild) this.hoverG.removeChild(this.hoverG.firstChild);
    const n = this.times.length;
    let i: number | null = null;
    if (n && this.hoverIndex !== null) i = this.hoverIndex;
    else if (n && this.hoverFrac !== null) {
      const t = this.now - (1 - this.hoverFrac) * this.opt.span;
      // nearest sample (times ascend)
      let best = 0, bd = Infinity;
      for (let k = 0; k < n; k++) {
        const dd = Math.abs(this.times[k]! - t);
        if (dd < bd) { bd = dd; best = k; }
      }
      i = best;
    }
    if (i === null) {
      this.tip.classList.remove('show');
      return;
    }
    const x = this.x(this.times[i]!);
    this.hoverG.append(svg('line', { x1: x, x2: x, y1: M.t, y2: H - M.b, stroke: CHART_INK.base, 'stroke-width': 1 }));
    for (const s of this.series) {
      this.hoverG.append(svg('circle', { cx: x, cy: this.y(s.values[i] ?? 0), r: 4, fill: s.color, stroke: CHART_INK.ring, 'stroke-width': 2 }));
    }
    clear(this.tip);
    const head = h('div.chart-tip-head');
    head.textContent = this.opt.timeLabel(Math.max(0, Math.round(this.now - this.times[i]!)));
    this.tip.appendChild(head);
    for (const s of this.series) {
      const v = h('strong');
      v.textContent = this.opt.format(s.values[i] ?? 0);
      const label = h('span.dim');
      label.textContent = s.label;
      this.tip.appendChild(h('div.chart-tip-row', null, h('span.chart-key', { style: `border-top-color:${s.color}` }), v, label));
    }
    this.tip.classList.add('show');
    const frac = (x / W) * 100;
    this.tip.style.left = frac > 60 ? '' : `calc(${frac}% + 12px)`;
    this.tip.style.right = frac > 60 ? `calc(${100 - frac}% + 12px)` : '';
  }
}
