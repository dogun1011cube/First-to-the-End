/**
 * Orbit map: the planets (and the station) around their sun as content places them, where the
 * expedition is now and where it has been; pick a destination to read about it (gravity, air,
 * warmth, what a launch from here costs, the fuel needed to come back) and launch the rocket
 * standing on the pad this panel was opened from.
 */
import { Panel, type UiHost } from './base';
import { h, clear } from '../dom';
import { button } from '../widgets';
import { t, L } from '../../i18n';
import { errorText, planetName, techName } from '../format';
import type { PlanetDef } from '../../../sim/content/types';
import { launchCheck } from '../../../sim/world/rocket';
import { locationOf, planetParamsFor } from '../../../sim/world/planets';
import { travelLog } from '../../../sim/world/travel';
import { countItem, getInventory } from '../../../sim/actor/inventory';

const SIZE = 300;

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export class OrbitPanel extends Panel {
  objectId = '';
  private selected = '';
  private canvas: HTMLCanvasElement;

  constructor(host: UiHost) {
    super('orbit', t('panel.orbit'), host, 'wide');
    this.interval = 0.5;
    this.canvas = h('canvas.orbit-canvas', { width: String(SIZE), height: String(SIZE), role: 'img' }) as HTMLCanvasElement;
    this.canvas.addEventListener('click', (e) => {
      const r = this.canvas.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * SIZE, y = ((e.clientY - r.top) / r.height) * SIZE;
      let best = '', bd = 18 * 18;
      for (const p of this.content.maps.planets.values()) {
        const [px, py] = this.pos(p);
        const d = (px - x) ** 2 + (py - y) ** 2;
        if (d < bd) { bd = d; best = p.id; }
      }
      if (best) { this.selected = best; this.invalidate(); }
    });
  }

  private pos(p: PlanetDef): [number, number] {
    const a = (p.orbit.angle * Math.PI) / 180, r = p.orbit.radius * (SIZE / 2 - 16);
    return [SIZE / 2 + Math.cos(a) * r, SIZE / 2 + Math.sin(a) * r];
  }

  private here(): string {
    return locationOf(this.content, this.session.sim.state.world);
  }

  protected signature(): string {
    const p = this.player;
    const o = this.session.sim.state.objects[this.objectId];
    if (!p || !o) {
      queueMicrotask(() => this.host.close(this.id));
      return 'closed';
    }
    const inv = o.inventoryId ? this.session.sim.state.inventories[o.inventoryId] : undefined;
    const fuel = countItem(getInventory(this.session.sim.ctx, p.inventoryId), 'rocket_fuel');
    return `${this.selected}|${JSON.stringify(inv?.slots ?? [])}|${fuel}|${Math.round(p.location.x)}|${this.session.sim.state.factions[p.social.factions[0] ?? '']?.techs.length}`;
  }

  private draw(): void {
    const g = this.canvas.getContext('2d');
    if (!g) return;
    const here = this.here();
    const visited = new Set(travelLog(this.session.sim.ctx).visited);
    g.fillStyle = '#05070d';
    g.fillRect(0, 0, SIZE, SIZE);
    for (let i = 0; i < 90; i++) {
      g.fillStyle = `rgba(220,230,255,${0.25 + hash(i + 7) * 0.6})`;
      g.fillRect(Math.floor(hash(i) * SIZE), Math.floor(hash(i + 0.5) * SIZE), 1, 1);
    }
    // The sun.
    const grd = g.createRadialGradient(SIZE / 2, SIZE / 2, 2, SIZE / 2, SIZE / 2, 22);
    grd.addColorStop(0, '#fff6c0');
    grd.addColorStop(0.5, '#f0b040');
    grd.addColorStop(1, 'rgba(240,160,40,0)');
    g.fillStyle = grd;
    g.beginPath(); g.arc(SIZE / 2, SIZE / 2, 22, 0, Math.PI * 2); g.fill();
    const planets = [...this.content.maps.planets.values()];
    // Orbits (one ring per distinct radius).
    g.strokeStyle = 'rgba(160,180,220,0.22)';
    g.lineWidth = 1;
    for (const r of new Set(planets.map((p) => p.orbit.radius))) {
      g.beginPath(); g.arc(SIZE / 2, SIZE / 2, r * (SIZE / 2 - 16), 0, Math.PI * 2); g.stroke();
    }
    for (const p of planets) {
      const [x, y] = this.pos(p);
      g.fillStyle = p.orbit.color;
      if (p.kind === 'station') g.fillRect(x - p.orbit.size / 2, y - p.orbit.size / 2, p.orbit.size, p.orbit.size);
      else { g.beginPath(); g.arc(x, y, p.orbit.size / 2, 0, Math.PI * 2); g.fill(); }
      if (p.id === here || p.id === this.selected) {
        g.strokeStyle = p.id === here ? '#6ad070' : '#ffd040';
        g.lineWidth = 2;
        g.beginPath(); g.arc(x, y, p.orbit.size / 2 + 5, 0, Math.PI * 2); g.stroke();
      }
      g.fillStyle = visited.has(p.id) || p.home ? '#e8ecf4' : '#8a92a4';
      g.font = '11px sans-serif';
      g.textAlign = 'center';
      // A station circles close to its planet: its name goes above it, clear of the planet's own label.
      const ly = p.kind === 'station' ? y - p.orbit.size / 2 - 7 : y + p.orbit.size / 2 + 15;
      g.fillText(planetName(this.content, p.id), x, ly);
    }
    this.canvas.setAttribute('aria-label', t('orbit.aria', { here: planetName(this.content, here) }));
  }

  private facts(def: PlanetDef): HTMLElement {
    const params = planetParamsFor(def, this.session.sim.state.world.width);
    const air = params.atmosphere >= 0.5 ? 'breathable' : params.atmosphere > 0.05 ? 'thin' : 'none';
    return h('div.orbit-facts', null,
      h('span.chip', null, t('orbit.gravity', { g: params.gravity.toFixed(2) })),
      h('span', { class: `chip ${air === 'breathable' ? 'good' : 'bad'}` }, t(`orbit.air.${air}`)),
      h('span.chip', null, t('orbit.temp', { t: Math.round(params.baseTemp) })),
      h('span.chip', null, def.kind === 'station' ? t('orbit.kind.station') : t('orbit.kind.planet')),
    );
  }

  protected render(): void {
    const p = this.player;
    clear(this.body);
    if (!p) return;
    const ctx = this.session.sim.ctx;
    const here = this.here();
    const others = [...this.content.maps.planets.values()].filter((d) => d.id !== here);
    if (!this.selected || this.selected === here || !this.content.maps.planets.has(this.selected)) this.selected = others[0]?.id ?? '';
    this.draw();
    const left = h('div.orbit-map', null, this.canvas, h('div.hint', null, t('orbit.hereIs', { planet: planetName(this.content, here) })));
    const right = h('div.orbit-side');
    const list = h('div.orbit-list', { role: 'listbox', 'aria-label': t('orbit.destinations') });
    for (const d of others) {
      const chk = launchCheck(ctx, p, this.objectId, d.id);
      const b = h('button', {
        class: `orbit-dest ${d.id === this.selected ? 'active' : ''}`, role: 'option', 'aria-selected': String(d.id === this.selected),
        onclick: () => { this.selected = d.id; this.invalidate(); },
      }, h('span.orbit-dot', { style: `background:${d.orbit.color}` }), h('span', null, planetName(this.content, d.id)),
      h('span', { class: `dim ${chk.error ? '' : 'ok'}` }, chk.error ? this.why(chk.error) : t('orbit.ready')));
      list.appendChild(b);
    }
    right.appendChild(list);
    const d = this.content.maps.planets.get(this.selected);
    if (d) {
      const chk = launchCheck(ctx, p, this.objectId, d.id);
      const carried = countItem(getInventory(ctx, p.inventoryId), 'rocket_fuel');
      right.append(
        h('div.section-title', null, planetName(this.content, d.id)),
        h('div.orbit-desc', null, L(d.desc, '')),
        this.facts(d),
        h('div.orbit-cost', null,
          t('orbit.parts', { n: chk.parts, need: chk.partsNeeded }), ' · ',
          t('orbit.fuel', { n: chk.fuel, need: chk.fuelNeeded, planet: planetName(this.content, here) })),
        h('div', { class: `orbit-return ${carried >= d.launchFuel ? 'dim' : 'warn'}` }, t('orbit.returnFuel', { planet: planetName(this.content, d.id), n: d.launchFuel, have: carried })),
      );
      const launch = button(t('orbit.launch', { planet: planetName(this.content, d.id) }), () => {
        const r = this.cmd({ type: 'rocketLaunch', objectId: this.objectId, to: d.id }, false);
        if (r.ok) this.host.close(this.id);
      }, 'primary orbit-launch');
      if (chk.error) {
        launch.setAttribute('disabled', '');
        launch.title = this.why(chk.error);
      }
      right.append(launch, h('div.hint', null, t('orbit.together')));
    }
    this.body.append(h('div.orbit', null, left, right));
  }

  private why(code: string): string {
    if (code.startsWith('need_tech:')) return t('orbit.needTech', { tech: techName(this.content, code.slice(10)) });
    return errorText(code);
  }
}
