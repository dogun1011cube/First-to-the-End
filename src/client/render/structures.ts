/**
 * Structure rendering: one Group per structure built from its definition (piece shape or a small
 * composite model per building). Groups are rebuilt only when their visual key changes
 * (construction progress bucket, door state, fire lit, crop growth, damage). A small pool of
 * point lights follows the nearest lit light sources. Also draws the placement ghost.
 */
import * as THREE from 'three';
import type { SimContext } from '../../sim/context';
import type { BuildingDef } from '../../sim/content/types';
import type { StructureState } from '../../sim/state';

const MATERIAL_COLORS: Record<string, string> = {
  wood: '#9b7048', stone: '#8d8c86', concrete: '#b8b6ae', brick: '#a5543c', steel: '#9ba5ae',
  iron: '#6f7075', titanium: '#c9ced8', glass: '#a8d8f0',
};

const matCache = new Map<string, THREE.Material>();
function mat(color: string, opts: { transparent?: boolean; opacity?: number; emissive?: string } = {}): THREE.Material {
  const key = `${color}|${opts.opacity ?? 1}|${opts.emissive ?? ''}`;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({
      color, flatShading: true,
      transparent: opts.transparent ?? (opts.opacity ?? 1) < 1,
      opacity: opts.opacity ?? 1,
      emissive: opts.emissive ? new THREE.Color(opts.emissive) : new THREE.Color(0),
      depthWrite: (opts.opacity ?? 1) >= 1,
    });
    matCache.set(key, m);
  }
  return m;
}

function box(w: number, h: number, d: number, color: string, x = 0, y = 0, z = 0, o: Parameters<typeof mat>[1] = {}): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, o));
  m.position.set(x, y + h / 2, z);
  return m;
}
function cyl(rt: number, rb: number, h: number, color: string, x = 0, y = 0, z = 0, seg = 8, o: Parameters<typeof mat>[1] = {}): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat(color, o));
  m.position.set(x, y + h / 2, z);
  return m;
}
function gable(w: number, h: number, d: number, color: string, y: number): THREE.Mesh {
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2 - 0.3, 0);
  shape.lineTo(w / 2 + 0.3, 0);
  shape.lineTo(0, h);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: d + 0.6, bevelEnabled: false });
  g.translate(0, y, -(d + 0.6) / 2);
  return new THREE.Mesh(g, mat(color));
}

function shade(hex: string, f: number): string {
  const c = new THREE.Color(hex);
  c.multiplyScalar(f);
  return `#${c.getHexString()}`;
}

export interface VisualState {
  built: number;
  open?: boolean;
  lit?: boolean;
  crop?: string;
  growth?: number;
}

/** Build the local-space model (origin at base center, +x = width at rot 0). */
export function buildModel(def: BuildingDef, v: VisualState): THREE.Group {
  const g = new THREE.Group();
  const [w, h, d] = def.size;
  const base = def.color ?? MATERIAL_COLORS[def.material] ?? '#999999';
  const dark = shade(base, 0.7);
  const add = (...m: THREE.Object3D[]) => g.add(...m);
  switch (def.piece) {
    case 'foundation':
      add(box(w, h, d, base), box(w + 0.05, 0.06, d + 0.05, shade(base, 1.12), 0, h - 0.05, 0));
      return g;
    case 'wall':
      add(box(w, h, d, base));
      for (let i = 1; i < 4; i++) add(box(w + 0.01, 0.04, d + 0.02, dark, 0, (h / 4) * i, 0));
      return g;
    case 'window':
      add(box(w, 0.9, d, base), box(w, 0.6, d, base, 0, h - 0.6, 0), box(0.5, h - 1.5, d, base, -w / 2 + 0.25, 0.9, 0), box(0.5, h - 1.5, d, base, w / 2 - 0.25, 0.9, 0));
      add(box(w - 1, h - 1.5, 0.04, '#a8d8f0', 0, 0.9, 0, { opacity: 0.45 }));
      return g;
    case 'door': {
      add(box(0.45, h, d, base, -w / 2 + 0.225, 0, 0), box(0.45, h, d, base, w / 2 - 0.225, 0, 0), box(w - 0.9, 0.35, d, base, 0, h - 0.35, 0));
      const pivot = new THREE.Group();
      pivot.position.set(-w / 2 + 0.45, 0, 0);
      const leaf = box(w - 0.9, h - 0.35, d * 0.6, dark, (w - 0.9) / 2, 0, 0);
      pivot.add(leaf);
      pivot.rotation.y = v.open ? -Math.PI / 2 : 0;
      add(pivot);
      return g;
    }
    case 'floor':
    case 'roof':
      add(box(w, h, d, def.piece === 'roof' ? shade(base, 0.85) : base));
      return g;
    case 'pillar':
      add(box(w, h, d, base), box(w + 0.1, 0.15, d + 0.1, dark, 0, h - 0.15, 0), box(w + 0.1, 0.15, d + 0.1, dark));
      return g;
    case 'stairs': {
      const steps = 8;
      for (let i = 0; i < steps; i++) add(box(w * 0.8, (h / steps) * (i + 1), d / steps, base, 0, 0, -d / 2 + (d / steps) * (i + 0.5)));
      return g;
    }
    case 'beam':
      add(box(w, h, d, base));
      return g;
    case 'object':
      break;
  }
  objectModel(def, v, g, base, dark);
  return g;
}

function objectModel(def: BuildingDef, v: VisualState, g: THREE.Group, base: string, dark: string): void {
  const [w, h, d] = def.size;
  const add = (...m: THREE.Object3D[]) => g.add(...m);
  const flame = (y: number, s: number) => {
    if (!v.lit) return;
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.22 * s, 0.6 * s, 6), new THREE.MeshBasicMaterial({ color: '#ffaa33' }));
    f.position.y = y + 0.3 * s;
    f.userData.flame = true;
    add(f);
  };
  switch (def.id) {
    case 'campfire':
      for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; add(box(0.25, 0.18, 0.25, '#77736c', Math.cos(a) * 0.45, 0, Math.sin(a) * 0.45)); }
      for (let i = 0; i < 3; i++) { const l = cyl(0.06, 0.06, 0.8, '#5b3a22', 0, 0.05, 0, 5); l.rotation.set(Math.PI / 2, (i / 3) * Math.PI, 0); l.position.y = 0.12; add(l); }
      flame(0.1, 1);
      return;
    case 'torch_post':
      add(cyl(0.05, 0.07, h - 0.2, '#5b3a22'), box(0.18, 0.2, 0.18, '#3b2a1a', 0, h - 0.3, 0));
      flame(h - 0.15, 0.5);
      return;
    case 'bed':
      add(box(w, 0.35, d, '#7a5534'), box(w * 0.92, 0.15, d * 0.92, '#d9d2c3', 0, 0.35, 0), box(w * 0.7, 0.12, 0.35, '#f1ece2', 0, 0.5, -d / 2 + 0.3));
      return;
    case 'storage_chest':
      add(box(w, h * 0.7, d, base), box(w + 0.04, h * 0.3, d + 0.04, dark, 0, h * 0.7, 0), box(0.15, 0.15, 0.04, '#d4b056', 0, h * 0.62, d / 2 + 0.02));
      return;
    case 'workbench':
    case 'research_desk':
    case 'electronics_bench':
      add(box(w, 0.12, d, base, 0, h - 0.12, 0));
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) add(box(0.1, h - 0.12, 0.1, dark, sx * (w / 2 - 0.1), 0, sz * (d / 2 - 0.1)));
      if (def.id === 'research_desk') add(box(0.4, 0.05, 0.3, '#efe6cf', 0.2, h, 0), cyl(0.05, 0.05, 0.25, '#4466aa', -0.4, h, 0, 6));
      else add(box(0.5, 0.1, 0.2, '#666', -0.3, h, 0));
      return;
    case 'farm_plot': {
      add(box(w, 0.18, d, '#5a3b22'));
      for (let i = 0; i < 4; i++) add(box(w * 0.9, 0.05, 0.25, '#3e2816', 0, 0.18, -d / 2 + (d / 4) * (i + 0.5)));
      if (v.crop) {
        const gh = 0.15 + 0.9 * (v.growth ?? 0);
        const color = (v.growth ?? 0) >= 1 ? (v.crop === 'grain' ? '#e3c25a' : '#7aa64a') : '#5f9a3c';
        for (let i = 0; i < 4; i++) for (let j = 0; j < 6; j++) add(box(0.2, gh, 0.2, color, -w / 2 + (w / 6) * (j + 0.5), 0.2, -d / 2 + (d / 4) * (i + 0.5)));
      }
      return;
    }
    case 'well':
      add(cyl(w / 2, w / 2, 0.8, base, 0, 0, 0, 10), cyl(w / 2 - 0.25, w / 2 - 0.25, 0.02, '#27506b', 0, 0.79, 0, 10));
      add(box(0.12, h, 0.12, '#5b3a22', -w / 2 + 0.2, 0, 0), box(0.12, h, 0.12, '#5b3a22', w / 2 - 0.2, 0, 0), box(w, 0.1, 0.12, '#5b3a22', 0, h - 0.1, 0));
      return;
    case 'market_stall':
      add(box(w, 0.9, d * 0.5, base, 0, 0, d * 0.2));
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(box(0.1, h, 0.1, dark, sx * (w / 2 - 0.1), 0, sz * (d / 2 - 0.1)));
      { const awning = box(w + 0.3, 0.08, d + 0.3, '#c0443a', 0, h, 0); awning.rotation.x = 0.12; add(awning); }
      add(box(0.4, 0.3, 0.4, '#d9a441', -0.8, 0.9, d * 0.2), box(0.4, 0.3, 0.4, '#7fb04a', 0, 0.9, d * 0.2), box(0.4, 0.3, 0.4, '#9a6a3a', 0.8, 0.9, d * 0.2));
      return;
    case 'furnace':
    case 'auto_smelter':
    case 'arc_furnace':
      add(box(w, h * 0.75, d, base), cyl(w * 0.2, w * 0.25, h * 0.4, dark, 0, h * 0.6, 0, 6), box(w * 0.4, h * 0.25, 0.05, v.lit ? '#ff7a2a' : '#222', 0, h * 0.1, d / 2 + 0.01, v.lit ? { emissive: '#ff5a10' } : {}));
      return;
    case 'anvil':
      add(box(w * 0.5, h * 0.6, d * 0.6, '#3a3a3e'), box(w, h * 0.3, d * 0.7, '#55565b', 0, h * 0.6, 0), box(w * 0.3, h * 0.15, d * 0.3, '#55565b', w * 0.55, h * 0.72, 0));
      return;
    case 'kitchen':
      add(box(w, h * 0.55, d, base), box(w * 0.4, h * 0.45, d * 0.4, dark, w * 0.25, h * 0.55, -d * 0.2), box(w * 0.3, 0.05, 0.3, '#333', -w * 0.25, h * 0.55, 0));
      return;
    case 'loom':
    case 'tanning_rack':
      add(box(0.1, h, 0.1, dark, -w / 2 + 0.05, 0, 0), box(0.1, h, 0.1, dark, w / 2 - 0.05, 0, 0), box(w, 0.1, 0.1, dark, 0, h - 0.1, 0), box(w, 0.1, 0.1, dark, 0, 0.3, 0));
      add(box(w - 0.2, h - 0.5, 0.03, def.id === 'loom' ? '#d8cfb5' : '#8a5f3f', 0, 0.4, 0));
      return;
    case 'house_small':
    case 'house_brick':
    case 'clinic':
    case 'school':
    case 'town_hall':
    case 'research_lab': {
      const wallH = h * 0.62;
      add(box(w, wallH, d, base));
      add(gable(w, h - wallH, d, def.id === 'house_small' ? '#6b4128' : '#7d3b2c', wallH));
      add(box(1.1, 2.1, 0.06, '#4a3020', 0, 0, d / 2 + 0.01));
      for (const sx of [-1, 1]) add(box(1, 0.9, 0.06, '#9fc8de', sx * w * 0.3, wallH * 0.45, d / 2 + 0.01, { emissive: '#1a2a33' }));
      if (def.id === 'clinic') add(box(0.9, 0.25, 0.07, '#d33', 0, wallH * 0.82, d / 2 + 0.02), box(0.25, 0.9, 0.07, '#d33', 0, wallH * 0.82 - 0.32, d / 2 + 0.02));
      return;
    }
    case 'warehouse':
    case 'granary':
      add(box(w, h * 0.75, d, base), gable(w, h * 0.25, d, dark, h * 0.75), box(w * 0.4, h * 0.5, 0.06, dark, 0, 0, d / 2 + 0.01));
      return;
    case 'watchtower':
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(box(0.2, h - 1.5, 0.2, dark, sx * (w / 2 - 0.2), 0, sz * (d / 2 - 0.2)));
      add(box(w, 0.2, d, base, 0, h - 1.5, 0), box(w, 0.9, 0.1, base, 0, h - 1.3, d / 2), box(w, 0.9, 0.1, base, 0, h - 1.3, -d / 2), gable(w, 1, d, '#6b4128', h - 0.6));
      return;
    case 'wind_turbine': {
      add(cyl(0.18, 0.4, h, base, 0, 0, 0, 10), box(0.5, 0.5, 1, base, 0, h - 0.25, 0));
      const rotor = new THREE.Group();
      rotor.position.set(0, h, 0.55);
      for (let i = 0; i < 3; i++) { const b = box(0.25, 4.5, 0.05, '#eeeeee'); b.position.y = 2.25; const arm = new THREE.Group(); arm.rotation.z = (i / 3) * Math.PI * 2; arm.add(b); rotor.add(arm); }
      rotor.userData.spin = 2;
      add(rotor);
      return;
    }
    case 'water_wheel': {
      add(box(0.2, h * 0.6, 0.2, dark, -w / 2 + 0.1, 0, 0), box(0.2, h * 0.6, 0.2, dark, w / 2 - 0.1, 0, 0));
      const wheel = new THREE.Group();
      wheel.position.set(0, h * 0.55, 0);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(h * 0.42, 0.1, 6, 16), mat(base));
      ring.rotation.y = Math.PI / 2;
      wheel.add(ring);
      for (let i = 0; i < 8; i++) { const p = box(0.12, h * 0.84, 0.9, base); p.position.y = 0; p.rotation.x = (i / 8) * Math.PI; wheel.add(p); }
      wheel.userData.spinX = 0.8;
      add(wheel);
      return;
    }
    case 'solar_panel': {
      add(box(0.15, h * 0.6, 0.15, '#777'));
      const panel = box(w, 0.06, d, '#1d3557', 0, h * 0.6, 0);
      panel.rotation.x = -0.45;
      add(panel);
      return;
    }
    case 'power_pole':
      add(cyl(0.1, 0.13, h, '#6b4a2f', 0, 0, 0, 6), box(1.2, 0.1, 0.1, '#6b4a2f', 0, h - 0.4, 0));
      return;
    case 'conveyor':
      add(box(w, 0.2, d, '#2a2a2a', 0, 0.1, 0), box(w, 0.1, 0.08, base, 0, 0.15, d / 2), box(w, 0.1, 0.08, base, 0, 0.15, -d / 2));
      return;
    case 'mining_drill':
    case 'oil_pump':
      add(box(w, h * 0.3, d, base), cyl(0.3, 0.3, h * 0.7, dark, 0, h * 0.3, 0, 8), box(w * 0.8, 0.3, 0.3, '#d4a017', 0, h - 0.3, 0));
      return;
    case 'nature_reserve_marker':
      add(cyl(0.05, 0.05, h, '#6b4a2f', 0, 0, 0, 5), box(0.5, 0.35, 0.04, '#3f8f3f', 0, h - 0.4, 0));
      return;
    case 'launch_pad':
      add(box(w, h, d, base), box(w * 0.7, 0.02, 0.4, '#e9c46a', 0, h, 0), box(0.4, 0.02, d * 0.7, '#e9c46a', 0, h, 0));
      return;
    case 'rift_gate': {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(h * 0.42, 0.6, 8, 24), mat(base));
      ring.position.y = h * 0.5;
      add(ring);
      const disc = new THREE.Mesh(new THREE.CircleGeometry(h * 0.38, 24), new THREE.MeshBasicMaterial({ color: '#7b2ff7', transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
      disc.position.y = h * 0.5;
      add(disc);
      return;
    }
  }
  // Generic: body + darker top band; shelters get a roof, workstations a small detail.
  const fn = new Set((def.functions ?? []).map((f) => f.type));
  if (fn.has('shelter')) {
    add(box(w, h * 0.7, d, base), gable(w, h * 0.3, d, dark, h * 0.7));
  } else if (fn.has('generator') || fn.has('producer') || fn.has('extractor')) {
    add(box(w, h * 0.8, d, base), box(w * 0.9, h * 0.2, d * 0.9, dark, 0, h * 0.8, 0), cyl(w * 0.08, w * 0.08, h * 0.5, '#555', w * 0.3, h * 0.8, d * 0.25, 6));
  } else if (fn.has('telescope')) {
    add(cyl(w / 2, w / 2, h * 0.6, base, 0, 0, 0, 12));
    const dome = new THREE.Mesh(new THREE.SphereGeometry(w / 2, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat('#d9d9d9'));
    dome.position.y = h * 0.6;
    add(dome);
  } else {
    add(box(w, h * 0.85, d, base), box(w, h * 0.15, d, dark, 0, h * 0.85, 0));
  }
}

function hasFunction(def: BuildingDef, type: string): boolean {
  return (def.functions ?? []).some((f) => f.type === type);
}

function visualOf(ctx: SimContext, s: StructureState): VisualState {
  const def = ctx.content.building(s.def);
  const lightFn = hasFunction(def, 'light') || hasFunction(def, 'heat');
  const fuelled = (def.functions ?? []).some((f) => (f.type === 'heat' || f.type === 'generator') && 'fuel' in f && f.fuel);
  const lit = s.built >= 1 && lightFn && (!fuelled || Number(s.state.fuel ?? 0) > 0);
  return {
    built: s.built,
    open: Boolean(s.state.open),
    lit,
    crop: s.state.crop ? String(s.state.crop) : undefined,
    growth: Number(s.state.growth ?? 0),
  };
}

function visualKey(s: StructureState, v: VisualState): string {
  return `${s.def}|${s.rot}|${v.built >= 1 ? 1 : Math.floor(v.built * 5) / 5}|${v.open ? 1 : 0}|${v.lit ? 1 : 0}|${v.crop ?? ''}|${Math.floor((v.growth ?? 0) * 6)}|${s.x},${s.y},${s.z}`;
}

function applyScaffold(g: THREE.Group, built: number): void {
  const opacity = 0.25 + 0.45 * built;
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const src = m.material as THREE.MeshLambertMaterial;
    m.material = mat(`#${src.color?.getHexString?.() ?? '999999'}`, { opacity });
    m.castShadow = false;
  });
  // Scaffold frame lines.
  const bb = new THREE.Box3().setFromObject(g);
  const size = bb.getSize(new THREE.Vector3());
  const center = bb.getCenter(new THREE.Vector3());
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z)), new THREE.LineBasicMaterial({ color: '#e8c070' }));
  edges.position.copy(center);
  g.add(edges);
}

interface Entry { group: THREE.Group; key: string; animated: THREE.Object3D[]; flames: THREE.Object3D[] }

export class StructureRenderer {
  readonly group = new THREE.Group();
  private entries = new Map<string, Entry>();
  private lights: THREE.PointLight[] = [];
  private ghost: THREE.Group | null = null;
  private ghostKey = '';
  private t = 0;

  constructor(private ctx: SimContext, private quality: 'low' | 'medium' | 'high') {
    const n = quality === 'low' ? 2 : quality === 'medium' ? 5 : 8;
    for (let i = 0; i < n; i++) {
      const l = new THREE.PointLight('#ffb060', 0, 14, 1.6);
      l.castShadow = false;
      this.lights.push(l);
      this.group.add(l);
    }
  }

  update(siteId: string, focusX: number, focusZ: number, radius: number, dt: number): void {
    this.t += dt;
    const site = this.ctx.state.sites[siteId];
    if (!site) return;
    const seen = new Set<string>();
    const litList: Array<{ s: StructureState; dist: number; radius: number }> = [];
    for (const s of Object.values(site.structures)) {
      const dist = Math.hypot(s.x - focusX, s.z - focusZ);
      if (dist > radius + 20) continue;
      seen.add(s.id);
      const def = this.ctx.content.building(s.def);
      const v = visualOf(this.ctx, s);
      const key = visualKey(s, v);
      let e = this.entries.get(s.id);
      if (!e || e.key !== key) {
        if (e) this.dispose(e);
        const g = buildModel(def, v);
        if (v.built < 1) applyScaffold(g, v.built);
        g.position.set(s.x, s.y, s.z);
        g.rotation.y = -(s.rot * Math.PI) / 2;
        const animated: THREE.Object3D[] = [];
        const flames: THREE.Object3D[] = [];
        g.traverse((o) => {
          o.userData.structureId = s.id;
          if ((o as THREE.Mesh).isMesh && v.built >= 1) { o.castShadow = this.quality !== 'low'; o.receiveShadow = true; }
          if (o.userData.spin || o.userData.spinX) animated.push(o);
          if (o.userData.flame) flames.push(o);
        });
        this.group.add(g);
        e = { group: g, key, animated, flames };
        this.entries.set(s.id, e);
      }
      for (const a of e.animated) {
        if (a.userData.spin) a.rotation.z += dt * a.userData.spin;
        if (a.userData.spinX) a.rotation.x += dt * a.userData.spinX;
      }
      for (const f of e.flames) f.scale.y = 0.85 + 0.25 * Math.sin(this.t * 13 + s.x) + 0.1 * Math.sin(this.t * 31 + s.z);
      if (v.lit) {
        const lf = (def.functions ?? []).find((f) => f.type === 'light') as { radius: number } | undefined;
        litList.push({ s, dist, radius: lf?.radius ?? 6 });
      }
    }
    for (const [id, e] of this.entries) if (!seen.has(id)) { this.dispose(e); this.entries.delete(id); }
    litList.sort((a, b) => a.dist - b.dist);
    this.lights.forEach((l, i) => {
      const src = litList[i];
      if (!src) { l.intensity = 0; return; }
      const def = this.ctx.content.building(src.s.def);
      l.position.set(src.s.x, src.s.y + def.size[1] + 0.3, src.s.z);
      l.distance = src.radius * 2.2;
      l.intensity = (6 + 1.5 * Math.sin(this.t * 9 + i)) * (src.radius / 6);
    });
  }

  private dispose(e: Entry): void {
    this.group.remove(e.group);
    e.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh || (o as THREE.LineSegments).isLineSegments) m.geometry.dispose();
    });
  }

  /** Placement ghost: valid (green) / invalid (red) translucent model. */
  setGhost(def: BuildingDef | null, pos?: { x: number; y: number; z: number; rot: number }, valid = true): void {
    if (!def || !pos) {
      if (this.ghost) { this.group.remove(this.ghost); this.ghost = null; this.ghostKey = ''; }
      return;
    }
    const key = `${def.id}|${valid}`;
    if (!this.ghost || this.ghostKey !== key) {
      if (this.ghost) this.group.remove(this.ghost);
      const g = buildModel(def, { built: 1, lit: false });
      const color = valid ? '#4ade80' : '#f87171';
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.material = mat(color, { opacity: 0.45, emissive: valid ? '#0b3d1c' : '#4a0d0d' }); m.castShadow = false; m.raycast = () => {}; }
      });
      this.ghost = g;
      this.ghostKey = key;
      this.group.add(g);
    }
    this.ghost.position.set(pos.x, pos.y, pos.z);
    this.ghost.rotation.y = -(pos.rot * Math.PI) / 2;
  }

  pickables(): THREE.Object3D[] {
    return [...this.entries.values()].map((e) => e.group);
  }

  count(): number {
    return this.entries.size;
  }
}
