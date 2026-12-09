/**
 * Creatures and projectiles. Procedural low-poly bodies per body plan (quadruped, bird, fish,
 * serpent, arthropod, amphibian/reptile) sized from the species' mass, coloured from content and
 * animated from observed speed and AI state (windup lean, fleeing gait, flapping). Positions are
 * smoothed toward the 20 Hz simulation. Health bars appear for wounded or targeted animals.
 */
import * as THREE from 'three';
import type { SimContext } from '../../sim/context';
import type { CreatureState } from '../../sim/state';
import type { SpeciesArchetypeDef } from '../../sim/content/types';
import { creatureHeight, creatureRadius, mediumOf } from '../../sim/ecology/fauna';

type Plan = 'quadruped' | 'bird' | 'fish' | 'serpent' | 'arthropod' | 'amphibian';

const PLAN_OVERRIDE: Record<string, Plan> = { snake: 'serpent', scorpion: 'arthropod', crab: 'arthropod', frog: 'amphibian', lizard: 'amphibian' };

export function bodyPlan(sp: SpeciesArchetypeDef): Plan {
  const o = PLAN_OVERRIDE[sp.id];
  if (o) return o;
  const m = mediumOf(sp);
  if (m === 'air') return 'bird';
  if (m === 'water') return 'fish';
  return 'quadruped';
}

interface Body {
  root: THREE.Group;
  body: THREE.Group;
  legs: THREE.Object3D[];
  wings: THREE.Object3D[];
  head?: THREE.Object3D;
  tail?: THREE.Object3D;
  mats: THREE.MeshLambertMaterial[];
  bar: THREE.Group;
  barFill: THREE.Mesh;
  phase: number;
  shown: { x: number; y: number; z: number; yaw: number };
  last: { x: number; z: number };
  flash: number;
  height: number;
}

const matCache = new Map<string, THREE.MeshLambertMaterial>();
function sharedMat(color: string): THREE.MeshLambertMaterial {
  let m = matCache.get(color);
  if (!m) { m = new THREE.MeshLambertMaterial({ color }); matCache.set(color, m); }
  return m;
}

function box(w: number, h: number, d: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.castShadow = true;
  return m;
}

function shade(hex: string, f: number): string {
  const c = new THREE.Color(hex);
  c.multiplyScalar(f);
  return `#${c.getHexString()}`;
}

/** Build a body whose overall height is ~1 unit (scaled per individual later). */
function buildBody(sp: SpeciesArchetypeDef, boss: boolean): Omit<Body, 'bar' | 'barFill' | 'phase' | 'shown' | 'last' | 'flash' | 'height'> {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  // Per-instance materials so hit flashes do not tint every animal of the species.
  const main = new THREE.MeshLambertMaterial({ color: sp.color });
  const dark = new THREE.MeshLambertMaterial({ color: shade(sp.color, 0.65) });
  const mats = [main, dark];
  const legs: THREE.Object3D[] = [];
  const wings: THREE.Object3D[] = [];
  let head: THREE.Object3D | undefined, tail: THREE.Object3D | undefined;
  const plan = bodyPlan(sp);
  const eyeMat = boss ? new THREE.MeshBasicMaterial({ color: '#ff3030' }) : sharedMat('#111111');
  const leg = (x: number, z: number, len: number, w: number) => {
    const pivot = new THREE.Group();
    const m = box(w, len, w, dark);
    m.position.y = -len / 2;
    pivot.add(m);
    pivot.position.set(x, len, z);
    body.add(pivot);
    legs.push(pivot);
  };
  if (plan === 'quadruped') {
    const legLen = sp.speed > 7.5 ? 0.5 : 0.4;
    const torso = box(0.55, 1 - legLen - 0.15, 1.3, main);
    torso.position.set(0, legLen + (1 - legLen - 0.15) / 2, 0);
    body.add(torso);
    const h = new THREE.Group();
    const skull = box(0.36, 0.34, 0.45, main);
    skull.position.set(0, 0, 0.18);
    const snout = box(0.22, 0.18, 0.22, dark);
    snout.position.set(0, -0.06, 0.48);
    const e1 = box(0.05, 0.05, 0.02, eyeMat); e1.position.set(0.12, 0.06, 0.41);
    const e2 = box(0.05, 0.05, 0.02, eyeMat); e2.position.set(-0.12, 0.06, 0.41);
    h.add(skull, snout, e1, e2);
    if (sp.id === 'deer' || sp.id === 'elk' || sp.id === 'antelope' || sp.id === 'goat') {
      const a1 = box(0.04, 0.35, 0.04, sharedMat('#d8c8a0')); a1.position.set(0.12, 0.3, 0.1); a1.rotation.z = -0.3;
      const a2 = box(0.04, 0.35, 0.04, sharedMat('#d8c8a0')); a2.position.set(-0.12, 0.3, 0.1); a2.rotation.z = 0.3;
      h.add(a1, a2);
    } else {
      const ear1 = box(0.08, 0.14, 0.05, dark); ear1.position.set(0.12, 0.22, 0.05);
      const ear2 = box(0.08, 0.14, 0.05, dark); ear2.position.set(-0.12, 0.22, 0.05);
      h.add(ear1, ear2);
    }
    h.position.set(0, 0.85, 0.65);
    body.add(h);
    head = h;
    const tl = new THREE.Group();
    const tm = box(0.08, 0.08, 0.35, dark);
    tm.position.z = -0.17;
    tl.add(tm);
    tl.position.set(0, 0.75, -0.65);
    tl.rotation.x = 0.5;
    body.add(tl);
    tail = tl;
    for (const [x, z] of [[0.18, 0.45], [-0.18, 0.45], [0.18, -0.45], [-0.18, -0.45]] as const) leg(x, z, legLen, 0.13);
  } else if (plan === 'bird') {
    const torso = box(0.35, 0.35, 0.7, main);
    torso.position.y = 0.5;
    const h = box(0.25, 0.25, 0.25, main);
    h.position.set(0, 0.7, 0.42);
    const beak = box(0.08, 0.08, 0.18, sharedMat('#e0b030'));
    beak.position.set(0, 0.66, 0.6);
    body.add(torso, h, beak);
    head = h;
    for (const side of [1, -1]) {
      const pivot = new THREE.Group();
      const wing = box(0.9, 0.04, 0.4, dark);
      wing.position.x = side * 0.45;
      pivot.add(wing);
      pivot.position.set(side * 0.17, 0.58, 0);
      body.add(pivot);
      wings.push(pivot);
    }
    leg(0.08, 0, 0.32, 0.05);
    leg(-0.08, 0, 0.32, 0.05);
  } else if (plan === 'fish') {
    const torso = box(0.3, 0.45, 1.1, main);
    torso.position.y = 0.5;
    body.add(torso);
    const tl = new THREE.Group();
    const fin = box(0.05, 0.45, 0.35, dark);
    fin.position.z = -0.17;
    tl.add(fin);
    tl.position.set(0, 0.5, -0.55);
    body.add(tl);
    tail = tl;
  } else if (plan === 'serpent') {
    for (let i = 0; i < 6; i++) {
      const seg = box(0.32, 0.28, 0.42, i % 2 ? dark : main);
      seg.position.set(0, 0.16, 0.9 - i * 0.38);
      body.add(seg);
      legs.push(seg); // segments wiggle like legs swing
    }
    const h = box(0.38, 0.3, 0.36, main);
    h.position.set(0, 0.2, 1.25);
    body.add(h);
    head = h;
  } else if (plan === 'arthropod') {
    const torso = box(0.9, 0.35, 0.9, main);
    torso.position.y = 0.4;
    body.add(torso);
    for (const side of [1, -1]) {
      const claw = box(0.25, 0.2, 0.45, dark);
      claw.position.set(side * 0.4, 0.4, 0.65);
      body.add(claw);
    }
    if (sp.id === 'scorpion') {
      const tl = new THREE.Group();
      const s1 = box(0.16, 0.16, 0.5, dark); s1.position.set(0, 0.2, -0.2);
      const s2 = box(0.14, 0.45, 0.14, dark); s2.position.set(0, 0.55, -0.45);
      tl.add(s1, s2);
      tl.position.set(0, 0.4, -0.45);
      body.add(tl);
      tail = tl;
    }
    for (let i = 0; i < 3; i++) for (const side of [1, -1]) leg(side * 0.5, 0.3 - i * 0.3, 0.3, 0.07);
  } else {
    // amphibian / reptile: low wide body, splayed legs.
    const torso = box(0.6, 0.35, 0.95, main);
    torso.position.y = 0.38;
    const h = box(0.5, 0.28, 0.35, main);
    h.position.set(0, 0.45, 0.6);
    body.add(torso, h);
    head = h;
    for (const [x, z] of [[0.36, 0.3], [-0.36, 0.3], [0.36, -0.3], [-0.36, -0.3]] as const) leg(x, z, 0.25, 0.12);
    if (sp.id === 'lizard') {
      const tl = new THREE.Group();
      const t1 = box(0.12, 0.1, 0.6, dark); t1.position.z = -0.3;
      tl.add(t1);
      tl.position.set(0, 0.35, -0.45);
      body.add(tl);
      tail = tl;
    }
  }
  return { root, body, legs, wings, head, tail, mats };
}

function makeBar(): { bar: THREE.Group; fill: THREE.Mesh } {
  const bar = new THREE.Group();
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.12), new THREE.MeshBasicMaterial({ color: '#111', transparent: true, opacity: 0.7, depthTest: false }));
  const fill = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.08), new THREE.MeshBasicMaterial({ color: '#e04848', depthTest: false }));
  fill.position.z = 0.001;
  bg.renderOrder = 10;
  fill.renderOrder = 11;
  bar.add(bg, fill);
  bar.visible = false;
  return { bar, fill };
}

export class CreatureRenderer {
  readonly group = new THREE.Group();
  private bodies = new Map<string, Body>();
  private shots = new Map<string, THREE.Mesh>();
  private arrowGeom = new THREE.BoxGeometry(0.04, 0.04, 0.7);
  private boltGeom = new THREE.SphereGeometry(0.12, 8, 6);
  private t = 0;
  highlight: string | null = null;

  constructor(private ctx: SimContext) {}

  /** Flash a creature red (hit feedback). */
  flash(id: string): void {
    const b = this.bodies.get(id);
    if (b) b.flash = 0.18;
  }

  update(siteId: string, dt: number, camera: THREE.Camera, viewR: number, focus: { x: number; z: number }): void {
    this.t += dt;
    const site = this.ctx.state.sites[siteId];
    const seen = new Set<string>();
    if (site) {
      for (const c of Object.values(site.creatures) as CreatureState[]) {
        if (Math.hypot(c.x - focus.x, c.z - focus.z) > viewR) continue;
        const sp = this.ctx.content.maps.species.get(c.species);
        if (!sp) continue;
        seen.add(c.id);
        let b = this.bodies.get(c.id);
        if (!b) {
          const parts = buildBody(sp, !!c.boss);
          const { bar, fill } = makeBar();
          b = { ...parts, bar, barFill: fill, phase: 0, shown: { x: c.x, y: c.y, z: c.z, yaw: c.yaw }, last: { x: c.x, z: c.z }, flash: 0, height: creatureHeight(this.ctx, c) };
          b.root.traverse((o) => { o.userData.creatureId = c.id; });
          const h = b.height;
          // Body plans are authored ~1 m tall and ~1.3 m long; scale to the individual.
          const plan = bodyPlan(sp);
          const len = plan === 'serpent' ? creatureRadius(this.ctx, c) * 3.2 : h;
          b.body.scale.set(h, h, plan === 'serpent' ? len : h);
          this.group.add(b.root, b.bar);
          this.bodies.set(c.id, b);
        }
        // Smooth toward the authoritative position (20 Hz sim → display rate).
        const k = Math.min(1, dt * 14);
        const jump = Math.hypot(c.x - b.shown.x, c.z - b.shown.z) > 6;
        b.shown.x = jump ? c.x : b.shown.x + (c.x - b.shown.x) * k;
        b.shown.y = jump ? c.y : b.shown.y + (c.y - b.shown.y) * k;
        b.shown.z = jump ? c.z : b.shown.z + (c.z - b.shown.z) * k;
        const dyaw = Math.atan2(Math.sin(c.yaw - b.shown.yaw), Math.cos(c.yaw - b.shown.yaw));
        b.shown.yaw += dyaw * k;
        const speed = dt > 0 ? Math.hypot(b.shown.x - b.last.x, b.shown.z - b.last.z) / dt : 0;
        b.last = { x: b.shown.x, z: b.shown.z };
        b.root.position.set(b.shown.x, b.shown.y, b.shown.z);
        b.root.rotation.y = b.shown.yaw;
        // Gait.
        b.phase += dt * Math.min(16, 3 + speed * 2.2);
        const swing = Math.min(1, speed / Math.max(1, sp.speed * 0.5)) * 0.8;
        b.legs.forEach((l, i) => {
          const s = Math.sin(b!.phase + (i % 2 ? Math.PI : 0) + (i >= 2 ? Math.PI : 0));
          if (bodyPlan(sp) === 'serpent') l.position.x = Math.sin(b!.phase + i * 0.9) * 0.15 * (0.3 + swing);
          else l.rotation.x = s * swing;
        });
        const flap = mediumOf(sp) === 'air' ? Math.sin(this.t * (c.ai.state === 'flee' ? 18 : 9) + c.x) * 0.7 : 0;
        b.wings.forEach((w, i) => { w.rotation.z = (i === 0 ? 1 : -1) * flap; });
        if (b.tail) b.tail.rotation.y = Math.sin(this.t * (bodyPlan(sp) === 'fish' ? 8 : 3) + c.z) * 0.35;
        // State poses.
        const state = c.ai.state;
        b.body.rotation.x = state === 'windup' ? -0.25 : state === 'recover' ? 0.15 : 0;
        b.body.position.y = 0;
        if (b.head) {
          b.head.rotation.x = state === 'graze' || state === 'eat' ? 0.9 + Math.sin(this.t * 3) * 0.1 : state === 'alert' ? -0.25 : 0;
        }
        // Hit flash.
        b.flash = Math.max(0, b.flash - dt);
        const e = b.flash > 0 ? 0.8 : 0;
        for (const m of b.mats) m.emissive.setRGB(e, e * 0.1, e * 0.1);
        // Health bar.
        const hurt = c.hp < c.maxHp - 0.01;
        b.bar.visible = hurt || this.highlight === c.id;
        if (b.bar.visible) {
          const frac = Math.max(0, Math.min(1, c.hp / c.maxHp));
          const w = Math.max(0.6, b.height * 0.9) * (c.boss ? 1.4 : 1);
          b.bar.scale.set(w, 1.2, 1);
          b.barFill.scale.x = frac;
          b.barFill.position.x = -(1 - frac) / 2;
          (b.barFill.material as THREE.MeshBasicMaterial).color.set(c.boss ? '#ff8c1a' : sp.hostile ? '#e04848' : '#7ad06a');
          b.bar.position.set(b.shown.x, b.shown.y + b.height * 1.25 + 0.3, b.shown.z);
          b.bar.quaternion.copy(camera.quaternion);
        }
      }
    }
    for (const [id, b] of this.bodies) {
      if (seen.has(id)) continue;
      this.group.remove(b.root, b.bar);
      b.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
      for (const m of b.mats) m.dispose();
      this.bodies.delete(id);
    }
    // Projectiles.
    const live = new Set<string>();
    for (const pr of this.ctx.transient.projectiles) {
      if (pr.siteId !== siteId) continue;
      live.add(pr.id);
      let m = this.shots.get(pr.id);
      if (!m) {
        const energy = pr.gravity === 0;
        m = new THREE.Mesh(energy ? this.boltGeom : this.arrowGeom, energy ? new THREE.MeshBasicMaterial({ color: '#7fe7ff' }) : sharedMat('#b08850'));
        this.shots.set(pr.id, m);
        this.group.add(m);
      }
      m.position.set(pr.x, pr.y, pr.z);
      m.lookAt(pr.x + pr.vx, pr.y + pr.vy, pr.z + pr.vz);
    }
    for (const [id, m] of this.shots) if (!live.has(id)) { this.group.remove(m); this.shots.delete(id); }
  }

  pickables(): THREE.Object3D[] {
    return [...this.bodies.values()].map((b) => b.root);
  }

  count(): number {
    return this.bodies.size;
  }
}
