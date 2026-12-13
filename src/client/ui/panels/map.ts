/**
 * World map: explored chunks only (from the simulation's exploration bitset), drawn 1 pixel per
 * tile from tile/wall/liquid colors, with the player, the world spawn, the respawn point, the
 * trader camps, the structures the player has found and caravans on the road.
 * Drag to pan, wheel to zoom; the map wraps horizontally like the world. Chunk images are cached
 * per world and refreshed when a loaded chunk changes; explored chunks that are not in memory
 * (after loading a save) are regenerated a few per frame.
 */
import { Panel, type UiHost } from './base';
import { h, clear } from '../dom';
import { button } from '../widgets';
import { getLang, t } from '../../i18n';
import { CHUNK, CHUNK_ROWS, WORLD_HEIGHT, LIQ_LAVA, LIQ_OIL } from '../../../sim/world/constants';
import { oilFields } from '../../../sim/world/oil';
import { isExplored } from '../../../sim/world/explore';
import type { Chunk } from '../../../sim/world/chunks';
import { caravanAt, caravanGround, routeList } from '../../../sim/economy/routes';
import { villageList } from '../../../sim/settlement/villages';
import { questsOf, questTarget } from '../../../sim/settlement/quests';
import { questName } from '../quest-text';

interface CachedChunk {
  canvas: HTMLCanvasElement;
  rev: number;
  chunk: Chunk | null;
}

const SCALES = [0.25, 0.5, 1, 2, 4];

export class MapPanel extends Panel {
  private canvas: HTMLCanvasElement;
  private cache = new Map<string, CachedChunk>();
  private cacheWorld = '';
  private scaleIdx = 3;
  private cx = 0;
  private cy = 0;
  private dragging: { x: number; y: number; cx: number; cy: number } | null = null;
  private redraw = 0;
  private info: HTMLElement;

  constructor(host: UiHost) {
    super('map', t('panel.map'), host, 'full');
    this.canvas = h('canvas.map-canvas');
    this.info = h('div.map-info');
    this.canvas.addEventListener('mousedown', (e) => {
      this.dragging = { x: e.clientX, y: e.clientY, cx: this.cx, cy: this.cy };
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.dragging) return;
      const s = SCALES[this.scaleIdx]!;
      this.cx = this.dragging.cx - (e.clientX - this.dragging.x) / s;
      this.cy = this.dragging.cy - (e.clientY - this.dragging.y) / s;
      this.draw();
    });
    window.addEventListener('mouseup', () => (this.dragging = null));
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.scaleIdx = Math.max(0, Math.min(SCALES.length - 1, this.scaleIdx + (e.deltaY < 0 ? 1 : -1)));
      this.draw();
    }, { passive: false });
  }

  protected signature(): string {
    return 'static';
  }

  protected override onOpen(): void {
    const p = this.player;
    const W = this.session.sim.world;
    if (this.cacheWorld !== this.session.sim.state.meta.id) {
      this.cache.clear();
      this.cacheWorld = this.session.sim.state.meta.id;
    }
    const at = p ? p.location : this.session.sim.state.world.spawn;
    this.cx = at.x;
    this.cy = at.y;
    void W;
  }

  protected render(): void {
    clear(this.body);
    this.body.append(
      h('div.map-wrap', null, this.canvas),
      h('div.row', null,
        button('−', () => { this.scaleIdx = Math.max(0, this.scaleIdx - 1); this.draw(); }, 'small'),
        button('+', () => { this.scaleIdx = Math.min(SCALES.length - 1, this.scaleIdx + 1); this.draw(); }, 'small'),
        button(t('map.center'), () => { const p = this.player; if (p) { this.cx = p.location.x; this.cy = p.location.y; } this.draw(); }, 'small'),
        this.info,
      ),
      h('div.hint', null, t('map.legend')),
    );
    this.draw();
  }

  override update(dt: number): void {
    super.update(dt);
    if (!this.isOpen) return;
    this.redraw -= dt;
    if (this.redraw <= 0) {
      this.redraw = 0.25;
      this.draw();
    }
  }

  private chunkImage(cx: number, cy: number, budget: { n: number }): HTMLCanvasElement | null {
    const sim = this.session.sim;
    const tiles = sim.world.tiles;
    const key = `${cx},${cy}`;
    let c = this.cache.get(key);
    const loaded = tiles.hasChunk(cx, cy);
    if (c && (!loaded || (c.chunk === tiles.chunk(cx, cy) && c.rev === c.chunk.rev))) return c.canvas;
    if (!loaded && budget.n <= 0) return c?.canvas ?? null;
    if (!loaded) budget.n--;
    const chunk = tiles.chunk(cx, cy);
    if (!c) {
      const canvas = document.createElement('canvas');
      canvas.width = CHUNK;
      canvas.height = CHUNK;
      c = { canvas, rev: -1, chunk: null };
      this.cache.set(key, c);
    }
    const art = this.host.scene.art;
    const g = c.canvas.getContext('2d')!;
    const img = g.createImageData(CHUNK, CHUNK);
    const d = img.data;
    const W = sim.world;
    for (let lx = 0; lx < CHUNK; lx++) {
      const x = cx * CHUNK + lx;
      const surf = W.surfaceY(W.wrap(x));
      for (let ly = 0; ly < CHUNK; ly++) {
        const y = cy * CHUNK + ly;
        const k = (ly << 5) | lx;
        const fg = chunk.fg[k]!, bg = chunk.bg[k]!, lq = chunk.liq[k]!;
        let r = 0, gg = 0, b = 0;
        if (fg && art) { const col = art.tileRGB[fg]!; r = col[0]; gg = col[1]; b = col[2]; }
        else if (lq) { const lt = chunk.liqType[k]; if (lt === LIQ_LAVA) { r = 255; gg = 110; b = 30; } else if (lt === LIQ_OIL) { r = 40; gg = 32; b = 26; } else { r = 50; gg = 100; b = 210; } }
        else if (bg && art) { const col = art.wallRGB[bg]!; r = col[0] * 0.5; gg = col[1] * 0.5; b = col[2] * 0.5; }
        else if (y < surf + 2) { const f = Math.max(0, Math.min(1, y / Math.max(1, surf))); r = 90 + 60 * f; gg = 140 + 50 * f; b = 210 + 20 * f; }
        else { r = 20; gg = 17; b = 26; }
        const p = k * 4;
        d[p] = r; d[p + 1] = gg; d[p + 2] = b; d[p + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    c.chunk = chunk;
    c.rev = chunk.rev;
    return c.canvas;
  }

  private draw(): void {
    if (!this.isOpen) return;
    const sim = this.session.sim, ctx = sim.ctx, W = sim.world.width;
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const cw = Math.max(200, Math.floor(rect?.width ?? 800)), ch = Math.max(150, Math.floor(rect?.height ?? 480));
    if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; }
    const s = SCALES[this.scaleIdx]!;
    this.cy = Math.max(0, Math.min(WORLD_HEIGHT, this.cy));
    const g = this.canvas.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    g.fillStyle = '#07060a';
    g.fillRect(0, 0, cw, ch);
    const x0 = this.cx - cw / 2 / s, y0 = this.cy - ch / 2 / s;
    const ccx0 = Math.floor(x0 / CHUNK), ccx1 = Math.floor((x0 + cw / s) / CHUNK);
    const ccy0 = Math.max(0, Math.floor(y0 / CHUNK)), ccy1 = Math.min(CHUNK_ROWS - 1, Math.floor((y0 + ch / s) / CHUNK));
    const budget = { n: 6 };
    let pending = 0;
    // Nearest chunks first so regeneration fills in from the center.
    const order: Array<[number, number]> = [];
    for (let cy = ccy0; cy <= ccy1; cy++) for (let cx = ccx0; cx <= ccx1; cx++) order.push([cx, cy]);
    const mx = this.cx / CHUNK, my = this.cy / CHUNK;
    order.sort((a, b) => (a[0] - mx) ** 2 + (a[1] - my) ** 2 - ((b[0] - mx) ** 2 + (b[1] - my) ** 2));
    for (const [cx, cy] of order) {
      if (!isExplored(ctx, cx, cy)) continue;
      const wcx = ((cx % (W / CHUNK)) + W / CHUNK) % (W / CHUNK);
      const img = this.chunkImage(wcx, cy, budget);
      const px = (cx * CHUNK - x0) * s, py = (cy * CHUNK - y0) * s;
      if (img) g.drawImage(img, Math.floor(px), Math.floor(py), Math.ceil(CHUNK * s), Math.ceil(CHUNK * s));
      else pending++;
    }
    const near = (x: number) => x + W * Math.round((this.cx - x) / W);
    const mark = (x: number, y: number, color: string, label: string, r = 4) => {
      const px = (near(x) - x0) * s, py = (y - y0) * s;
      g.fillStyle = '#000';
      g.beginPath(); g.arc(px, py, r + 1.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = color;
      g.beginPath(); g.arc(px, py, r, 0, Math.PI * 2); g.fill();
      g.font = 'bold 12px system-ui, sans-serif';
      g.fillStyle = '#000'; g.fillText(label, px + r + 4, py + 5);
      g.fillStyle = '#fff'; g.fillText(label, px + r + 3, py + 4);
    };
    // Oil fields under explored ground: a dark band along the surface and a label at the middle.
    for (const f of oilFields(ctx)) {
      const sy = sim.world.surfaceY(f.x);
      if (!isExplored(ctx, Math.floor(f.x / CHUNK), Math.floor(sy / CHUNK))) continue;
      const px = (near(f.x - f.half) - x0) * s, py = (sy - y0) * s;
      g.fillStyle = 'rgba(20, 14, 10, 0.85)';
      g.fillRect(Math.floor(px), Math.floor(py) + 2, Math.max(2, Math.ceil((f.half * 2 + 1) * s)), Math.max(3, Math.ceil(2 * s)));
      // Well below the surface (at least 18 px at any zoom), clear of the surface marks (you, your bed).
      mark(f.x, sy + Math.max(3, 18 / s), '#8a6a3a', t('map.oil', { p: Math.round(f.peak * 100) }), 2.5);
    }
    const spawn = sim.state.world.spawn;
    mark(spawn.x, spawn.y - 1, '#ffd060', t('map.spawn'), 3.5);
    const p = this.player;
    // Structures you have found, plus the trader camps and villages everyone has heard of.
    const named = new Map(villageList(ctx).map((v) => [v.id, getLang() === 'ko' ? v.name.ko : v.name.en]));
    for (const st of sim.world.gen.structures) {
      const known = st.kind === 'trader_camp' || st.kind === 'village';
      if (!known && !p?.knowledge.structures.includes(st.id)) continue;
      mark(st.x + st.w / 2, st.y + st.h / 2, st.kind === 'trader_camp' ? '#7ae07a' : st.kind === 'village' ? '#f0c060' : '#c0a0ff', named.get(st.id) ?? t(`structure.${st.kind}`), 3);
    }
    // Caravans on the road, where you have seen that stretch of ground.
    for (const r of routeList(ctx)) {
      const c = caravanAt(ctx, r);
      if (!c) continue;
      const cy = caravanGround(ctx, c.x)?.y ?? sim.world.surfaceY(Math.floor(c.x));
      if (!isExplored(ctx, Math.floor(c.x / CHUNK), Math.floor(cy / CHUNK))) continue;
      mark(c.x, cy - 2, '#e0b060', t('map.caravan'), 2.5);
    }
    // Where your errands send you: their place until reached, then back to the giver.
    if (p) for (const q of questsOf(ctx, p.id)) {
      const tg = questTarget(ctx, q);
      if (tg) mark(tg.x, tg.y - 3, '#8ad0ff', `? ${questName(ctx, q)}`, 3.5);
    }
    if (p?.status.respawn) mark(p.status.respawn.x, p.status.respawn.y - 1, '#ff80c0', t('map.bed'), 3.5);
    for (const other of Object.values(sim.state.players)) {
      if (other.id === p?.id || other.online === false) continue;
      mark(other.location.x, other.location.y - 1, '#80c0ff', other.identity.name, 3.5);
    }
    if (p && Math.floor(performance.now() / 400) % 2 === 0) mark(p.location.x, p.location.y - 1, '#ffffff', t('map.you'), 5);
    this.info.textContent = `${Math.round(((this.cx % W) + W) % W)}, ${Math.round(this.cy)} · ×${s}${pending ? ` · ${t('map.loading', { n: pending })}` : ''}`;
  }
}
