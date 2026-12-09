/** Map (terrain + fog of war + markers) and history/settlement chronicle panels. */
import type { PanelDef, PanelContext } from './panels';
import { h, fmt, money, localizeParams } from './dom';
import { t, L, hasKey } from '../i18n';
import { getSite, terrainOf, isExplored, exploredFraction, EXPLORE_CELL } from '../../sim/world/site';
import { SEA_LEVEL } from '../../sim/world/terrain';
import { moneySupply } from '../../sim/economy/market';
import { DAY } from '../../sim/state';
import { stat } from '../../sim/actor/stats';

const RES = 256;
interface MapCache { siteId: string; img: ImageData; row: number; done: boolean }
let mapCache: MapCache | null = null;

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Progressively rasterize the site's terrain (a few rows per frame). */
function advanceMap(pc: PanelContext, rows: number): MapCache {
  const ctx = pc.game.ctx;
  const siteId = pc.game.player.location.siteId;
  if (!mapCache || mapCache.siteId !== siteId) mapCache = { siteId, img: new ImageData(RES, RES), row: 0, done: false };
  if (mapCache.done) return mapCache;
  const site = getSite(ctx, siteId);
  const terr = terrainOf(ctx, siteId);
  const scale = site.size / RES;
  const d = mapCache.img.data;
  const end = Math.min(RES, mapCache.row + rows);
  for (let j = mapCache.row; j < end; j++) {
    for (let i = 0; i < RES; i++) {
      const x = (i + 0.5) * scale, z = (j + 0.5) * scale;
      const hgt = terr.height(x, z);
      let r: number, g: number, b: number;
      if (hgt < SEA_LEVEL) {
        const depth = Math.min(1, (SEA_LEVEL - hgt) / 40);
        const fresh = terr.waterKind(x, z) === 'fresh';
        [r, g, b] = fresh ? [70 - depth * 30, 150 - depth * 50, 190 - depth * 40] : [40 - depth * 25, 100 - depth * 55, 160 - depth * 60];
      } else {
        const biome = ctx.content.maps.biomes.get(terr.biome(x, z, hgt));
        [r, g, b] = hexRgb(biome?.ground ?? '#777777');
        // Hill shading from the height gradient (light from north-west).
        const dx = terr.height(x + scale, z) - hgt, dz = terr.height(x, z + scale) - hgt;
        const shade = Math.max(0.55, Math.min(1.35, 1 + (-dx - dz) * 0.06));
        const alt = Math.min(1, hgt / 120);
        r = r * shade + alt * 30; g = g * shade + alt * 30; b = b * shade + alt * 30;
      }
      const o = (j * RES + i) * 4;
      d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
    }
  }
  mapCache.row = end;
  mapCache.done = end >= RES;
  return mapCache;
}

function drawMap(pc: PanelContext): void {
  const canvas = pc.state.canvas as HTMLCanvasElement | undefined;
  if (!canvas || !canvas.isConnected) return;
  const g = pc.game, ctx = g.ctx, p = g.player;
  const site = getSite(ctx, p.location.siteId);
  const mc = advanceMap(pc, 24);
  const c2 = canvas.getContext('2d')!;
  const W = canvas.width, H = canvas.height;
  const zoom = (pc.state.zoom as number | undefined) ?? 2;
  const cx = (pc.state.cx as number | undefined) ?? p.location.x;
  const cz = (pc.state.cz as number | undefined) ?? p.location.z;
  const mPerPx = site.size / (W * zoom);
  const toScreen = (x: number, z: number) => [(x - cx) / mPerPx + W / 2, (z - cz) / mPerPx + H / 2] as const;
  c2.fillStyle = '#0b0f14';
  c2.fillRect(0, 0, W, H);
  // Terrain raster.
  const off = (pc.state.off as HTMLCanvasElement | undefined) ?? document.createElement('canvas');
  pc.state.off = off;
  off.width = RES; off.height = RES;
  off.getContext('2d')!.putImageData(mc.img, 0, 0);
  const [x0, y0] = toScreen(0, 0);
  const sz = site.size / mPerPx;
  c2.imageSmoothingEnabled = zoom < 3;
  c2.drawImage(off, x0, y0, sz, sz);
  // Fog of war: an n×n alpha mask of explored 16 m cells, scaled up with smoothing for soft edges.
  const n = Math.ceil(site.size / EXPLORE_CELL);
  const fog = (pc.state.fog as HTMLCanvasElement | undefined) ?? document.createElement('canvas');
  pc.state.fog = fog;
  if (fog.width !== n) { fog.width = n; fog.height = n; }
  const fctx = fog.getContext('2d')!;
  const fd = fctx.createImageData(n, n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = (j * n + i) * 4;
    fd.data[o] = 8; fd.data[o + 1] = 10; fd.data[o + 2] = 14;
    fd.data[o + 3] = isExplored(site, i * EXPLORE_CELL + 1, j * EXPLORE_CELL + 1) ? 0 : 248;
  }
  fctx.putImageData(fd, 0, 0);
  c2.imageSmoothingEnabled = true;
  c2.drawImage(fog, x0, y0, sz, sz);
  // Structures.
  for (const s of Object.values(site.structures)) {
    if (!isExplored(site, s.x, s.z)) continue;
    const [sx, sy] = toScreen(s.x, s.z);
    const def = ctx.content.building(s.def);
    const w = Math.max(2, def.size[0] / mPerPx), d = Math.max(2, def.size[2] / mPerPx);
    c2.fillStyle = s.owner === p.id ? '#4ade80' : '#fb923c';
    c2.fillRect(sx - w / 2, sy - d / 2, w, d);
  }
  // Settlements.
  c2.font = '12px system-ui, sans-serif';
  for (const st of Object.values(ctx.state.settlements)) {
    if (st.siteId !== site.id || !isExplored(site, st.center.x, st.center.z)) continue;
    const [sx, sy] = toScreen(st.center.x, st.center.z);
    c2.strokeStyle = '#fbbf24';
    c2.lineWidth = 1.5;
    c2.beginPath();
    c2.arc(sx, sy, Math.max(6, st.radius / mPerPx), 0, Math.PI * 2);
    c2.stroke();
    c2.fillStyle = '#fde68a';
    c2.fillText(`${st.name} (${st.population})`, sx + 8, sy - 8);
  }
  // Ground items (e.g. death packs) and respawn point.
  for (const gi of Object.values(site.groundItems)) {
    if (gi.stack.item !== 'death_pack') continue;
    const [sx, sy] = toScreen(gi.x, gi.z);
    c2.fillStyle = '#c084fc';
    c2.beginPath(); c2.arc(sx, sy, 4, 0, Math.PI * 2); c2.fill();
  }
  if (p.status.respawn && p.status.respawn.siteId === site.id) {
    const [sx, sy] = toScreen(p.status.respawn.x, p.status.respawn.z);
    c2.fillStyle = '#60a5fa';
    c2.fillRect(sx - 3, sy - 3, 6, 6);
  }
  // Animals the player can currently perceive (no map-hacking: only within perception range).
  const sense = stat(ctx, p, 'perception_range') * 1.5;
  for (const c of Object.values(site.creatures)) {
    if (Math.hypot(c.x - p.location.x, c.z - p.location.z) > sense) continue;
    const sp = ctx.content.maps.species.get(c.species);
    const [sx, sy] = toScreen(c.x, c.z);
    c2.fillStyle = c.boss ? '#ff8c1a' : sp?.hostile ? '#ef4444' : '#d6c08a';
    c2.beginPath(); c2.arc(sx, sy, c.boss ? 4 : 2.5, 0, Math.PI * 2); c2.fill();
  }
  // Other players.
  for (const o of Object.values(ctx.state.players)) {
    if (o.id === p.id || o.location.siteId !== site.id || o.online === false) continue;
    const [sx, sy] = toScreen(o.location.x, o.location.z);
    c2.fillStyle = '#f472b6';
    c2.beginPath(); c2.arc(sx, sy, 4, 0, Math.PI * 2); c2.fill();
  }
  // Player arrow (yaw: forward = (sin, cos)).
  const [px, py] = toScreen(p.location.x, p.location.z);
  const yaw = p.location.yaw;
  c2.save();
  c2.translate(px, py);
  c2.rotate(-yaw + Math.PI);
  c2.fillStyle = '#ffffff';
  c2.strokeStyle = '#111';
  c2.beginPath(); c2.moveTo(0, -9); c2.lineTo(6, 7); c2.lineTo(0, 3); c2.lineTo(-6, 7); c2.closePath();
  c2.fill(); c2.stroke();
  c2.restore();
  // Progress of rasterization.
  if (!mc.done) {
    c2.fillStyle = 'rgba(0,0,0,0.6)';
    c2.fillRect(0, H - 18, W, 18);
    c2.fillStyle = '#fff';
    c2.fillText(`${t('map.rendering')} ${Math.round((mc.row / RES) * 100)}%`, 8, H - 5);
  }
}

export const mapPanel: PanelDef = {
  title: () => t('panel.map'),
  wide: true,
  render(body, pc) {
    const g = pc.game, ctx = g.ctx;
    const site = getSite(ctx, g.player.location.siteId);
    const canvas = h('canvas', { class: 'map-canvas', width: 640, height: 640 });
    pc.state.canvas = canvas;
    let dragFrom: { x: number; y: number; cx: number; cz: number } | null = null;
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      pc.state.zoom = Math.max(1, Math.min(12, ((pc.state.zoom as number | undefined) ?? 2) * (e.deltaY < 0 ? 1.25 : 0.8)));
    }, { passive: false });
    canvas.addEventListener('mousedown', (e) => {
      dragFrom = { x: e.clientX, y: e.clientY, cx: (pc.state.cx as number | undefined) ?? g.player.location.x, cz: (pc.state.cz as number | undefined) ?? g.player.location.z };
    });
    window.addEventListener('mouseup', () => { dragFrom = null; }, { once: true });
    canvas.addEventListener('mousemove', (e) => {
      if (!dragFrom) return;
      const mPerPx = site.size / (canvas.width * ((pc.state.zoom as number | undefined) ?? 2));
      const scaleCss = canvas.width / canvas.clientWidth;
      pc.state.cx = dragFrom.cx - (e.clientX - dragFrom.x) * mPerPx * scaleCss;
      pc.state.cz = dragFrom.cz - (e.clientY - dragFrom.y) * mPerPx * scaleCss;
    });
    const legend = h('div', { class: 'map-side' },
      h('div', null, `${site.name}`),
      h('div', { class: 'muted' }, `${t('map.explored')} ${fmt(exploredFraction(site) * 100, 1)}%`),
      h('div', null, h('span', { class: 'dot', style: { background: '#fff' } }), ` ${t('map.you')}`),
      h('div', null, h('span', { class: 'dot', style: { background: '#fbbf24' } }), ` ${t('map.settlement')}`),
      h('div', null, h('span', { class: 'dot', style: { background: '#4ade80' } }), ` ${t('map.yours')}`),
      h('div', null, h('span', { class: 'dot', style: { background: '#fb923c' } }), ` ${t('map.others')}`),
      h('div', null, h('span', { class: 'dot', style: { background: '#60a5fa' } }), ` ${t('map.respawn')}`),
      h('div', null, h('span', { class: 'dot', style: { background: '#c084fc' } }), ` ${t('map.deathPack')}`),
      h('div', null, h('span', { class: 'dot', style: { background: '#ef4444' } }), ` ${t('map.hostile')}`),
      h('div', null, h('span', { class: 'dot', style: { background: '#d6c08a' } }), ` ${t('map.animal')}`),
      h('button', { class: 'mini', onclick: () => { delete pc.state.cx; delete pc.state.cz; } }, t('map.center')),
      h('div', { class: 'muted small' }, t('map.legend')));
    body.appendChild(h('div', { class: 'map-layout' }, canvas, legend));
    drawMap(pc);
  },
  tick(pc) {
    drawMap(pc);
  },
};

export const historyPanel: PanelDef = {
  title: () => t('panel.history'),
  wide: true,
  events: ['history.recorded', 'day.started', 'population.changed'],
  refreshMs: 3000,
  render(body, pc) {
    const ctx = pc.game.ctx;
    const setts = h('div', { class: 'settlements' });
    for (const st of Object.values(ctx.state.settlements)) {
      const fac = ctx.state.factions[st.factionId];
      const m = ctx.state.markets[st.marketId];
      const ents = st.enterprises.map((id) => ctx.state.enterprises[id]).filter(Boolean);
      setts.appendChild(h('div', { class: 'settlement-card' },
        h('div', { class: 'big' }, st.name),
        h('div', null, `${t('sett.population')} ${st.population} · ${t('sett.housing')} ${st.housing} · ${t('sett.jobs')} ${st.employed}/${st.jobs}`),
        h('div', null, `${t('sett.happiness')} ${Math.round(st.happiness * 100)}% · ${t('sett.households')} ${money(st.householdCash)} · ${t('sett.treasury')} ${money(fac?.treasury ?? 0)}`),
        h('div', { class: 'needs' }, ...Object.entries(st.needs).map(([k, v]) => h('span', { class: v < 0.5 ? 'bad' : 'ok' }, `${hasKey(`need.${k}`) ? t(`need.${k}`) : k} ${Math.round(v * 100)}%`))),
        h('table', { class: 'ent' }, ...ents.map((e) => h('tr', null,
          h('td', null, e!.name), h('td', null, hasKey(`ent.${e!.status}`) ? t(`ent.${e!.status}`) : e!.status),
          h('td', null, `${t('sett.staff')} ${e!.employees}`), h('td', null, money(e!.cash)),
          h('td', { class: 'muted' }, e!.history.length ? `${t('sett.output')} ${fmt(e!.history[e!.history.length - 1]!.output, 0)}` : '')))),
        m ? h('div', { class: 'muted small' }, `${t('market.treasury', { n: money(m.treasury) })} · ${Object.keys(m.goods).length} ${t('sett.goods')}`) : null,
        st.history.length > 1 ? popChart(st.history.map((x) => x.pop)) : null));
    }
    const econ = h('div', { class: 'muted small' }, `${t('econ.moneySupply')} ${money(moneySupply(ctx))}`);
    // Wildlife: site-wide population per species (the statistical layer hunting draws from).
    const site = ctx.state.sites[pc.game.player.location.siteId];
    const totals = new Map<string, number>();
    for (const r of site?.regions ?? []) for (const [id, n] of Object.entries(r.pop)) totals.set(id, (totals.get(id) ?? 0) + n);
    const fauna = h('div', { class: 'fauna' }, h('h4', null, t('history.fauna')), h('div', { class: 'muted small' }, t('history.faunaHint')),
      h('table', { class: 'ent' }, ...[...totals.entries()].filter(([, n]) => n >= 0.5).sort((a, b) => b[1] - a[1]).map(([id, n]) => {
        const sp = ctx.content.maps.species.get(id);
        return h('tr', null, h('td', null, sp ? L(sp.name) : id), h('td', { class: sp?.hostile ? 'bad' : '' }, sp?.hostile ? t('combat.hostile') : ''), h('td', null, fmt(n, 0)));
      })));
    const hist = h('div', { class: 'chronicle scroll' });
    for (const e of [...ctx.state.history].reverse().slice(0, 200)) {
      hist.appendChild(h('div', { class: `entry imp${Math.round(e.importance * 3)}` }, h('span', { class: 'day' }, `${t('hud.dayShort', { d: Math.floor(e.t / DAY) + 1 })}`), ` ${hasKey(e.text) ? t(e.text, localizeParams(ctx, (e.data ?? {}) as Record<string, string | number>)) : e.text}`));
    }
    if (!ctx.state.history.length) hist.appendChild(h('div', { class: 'muted' }, t('common.none')));
    body.appendChild(h('div', { class: 'history-layout' }, h('div', null, setts, econ, fauna), hist));
  },
};

function popChart(values: number[]): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const w = 260, hgt = 40;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(hgt));
  const vs = values.slice(-30);
  const min = Math.min(...vs), max = Math.max(...vs), span = max - min || 1;
  const pl = document.createElementNS(ns, 'polyline');
  pl.setAttribute('points', vs.map((v, i) => `${(i / Math.max(1, vs.length - 1)) * (w - 4) + 2},${hgt - 3 - ((v - min) / span) * (hgt - 6)}`).join(' '));
  pl.setAttribute('fill', 'none');
  pl.setAttribute('stroke', '#fbbf24');
  pl.setAttribute('stroke-width', '1.5');
  svg.appendChild(pl);
  return svg;
}

void L;
