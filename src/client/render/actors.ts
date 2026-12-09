/**
 * Players (local + remote) as simple articulated humanoids with walk/run/swim animation driven by
 * the simulated motion state, plus dropped ground items.
 */
import * as THREE from 'three';
import type { SimContext } from '../../sim/context';
import type { PlayerState, GroundItem } from '../../sim/state';
import { PLAYER_HEIGHT } from '../../sim/actor/movement';

interface Humanoid {
  root: THREE.Group;
  body: THREE.Group;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  tool: THREE.Mesh;
  phase: number;
  appearanceKey: string;
  last: { x: number; y: number; z: number };
}

function limb(w: number, h: number, color: string): { pivot: THREE.Group; mesh: THREE.Mesh } {
  const pivot = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), new THREE.MeshLambertMaterial({ color }));
  mesh.position.y = -h / 2;
  mesh.castShadow = true;
  pivot.add(mesh);
  return { pivot, mesh };
}

function buildHumanoid(p: PlayerState): Humanoid {
  const a = p.identity.appearance;
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const scale = 0.92 + a.body * 0.08;
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.65, 0.28), new THREE.MeshLambertMaterial({ color: a.outfit }));
  torso.position.y = 1.15;
  torso.castShadow = true;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.32, 0.3), new THREE.MeshLambertMaterial({ color: a.skin }));
  head.position.y = 1.66;
  head.castShadow = true;
  const hair = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.1, 0.32), new THREE.MeshLambertMaterial({ color: a.hair }));
  hair.position.y = 1.85;
  const face = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.05, 0.02), new THREE.MeshBasicMaterial({ color: '#222' }));
  face.position.set(0, 1.7, 0.16);
  body.add(torso, head, hair, face);
  const armL = limb(0.14, 0.62, a.outfit);
  armL.pivot.position.set(-0.33, 1.45, 0);
  const armR = limb(0.14, 0.62, a.outfit);
  armR.pivot.position.set(0.33, 1.45, 0);
  const legL = limb(0.18, 0.82, '#3a3f4a');
  legL.pivot.position.set(-0.13, 0.82, 0);
  const legR = limb(0.18, 0.82, '#3a3f4a');
  legR.pivot.position.set(0.13, 0.82, 0);
  const tool = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.6), new THREE.MeshLambertMaterial({ color: '#7a5a3a' }));
  tool.position.set(0, -0.6, 0.25);
  tool.visible = false;
  armR.pivot.add(tool);
  body.add(armL.pivot, armR.pivot, legL.pivot, legR.pivot);
  root.scale.setScalar(scale * (PLAYER_HEIGHT / 1.9));
  return { root, body, armL: armL.pivot, armR: armR.pivot, legL: legL.pivot, legR: legR.pivot, tool, phase: 0, appearanceKey: JSON.stringify(a), last: { ...p.location } };
}

export class ActorRenderer {
  readonly group = new THREE.Group();
  private humans = new Map<string, Humanoid>();
  private items = new Map<string, THREE.Mesh>();
  private itemGeom = new THREE.BoxGeometry(0.35, 0.25, 0.35);
  private t = 0;

  constructor(private ctx: SimContext) {}

  /**
   * @param positions interpolated render positions per player id (falls back to state location).
   * @param hideId player whose body is hidden (first-person camera).
   */
  update(siteId: string, dt: number, positions: Map<string, { x: number; y: number; z: number; yaw: number }>, hideId: string | null): void {
    this.t += dt;
    const seen = new Set<string>();
    for (const p of Object.values(this.ctx.state.players)) {
      if (p.location.siteId !== siteId || !p.status.alive || p.online === false) continue;
      seen.add(p.id);
      let h = this.humans.get(p.id);
      const key = JSON.stringify(p.identity.appearance);
      if (!h || h.appearanceKey !== key) {
        if (h) this.group.remove(h.root);
        h = buildHumanoid(p);
        h.root.traverse((o) => { o.userData.playerId = p.id; });
        this.humans.set(p.id, h);
        this.group.add(h.root);
      }
      const pos = positions.get(p.id) ?? p.location;
      const speed = dt > 0 ? Math.hypot(pos.x - h.last.x, pos.z - h.last.z) / dt : 0;
      h.last = { x: pos.x, y: pos.y, z: pos.z };
      h.root.position.set(pos.x, pos.y, pos.z);
      h.root.rotation.y = pos.yaw;
      h.root.visible = p.id !== hideId;
      const motion = this.ctx.transient.motion[p.id];
      const mode = motion?.mode ?? 'walk';
      const action = this.ctx.transient.actions[p.id];
      h.phase += dt * Math.min(12, speed * 2.4);
      const swing = Math.min(1, speed / 4) * 0.9;
      const s = Math.sin(h.phase);
      h.legL.rotation.x = s * swing;
      h.legR.rotation.x = -s * swing;
      h.armL.rotation.x = -s * swing * 0.8;
      h.armR.rotation.x = s * swing * 0.8;
      h.body.position.y = mode === 'crouch' ? -0.25 : 0;
      h.body.rotation.x = mode === 'swim' ? 1.2 : mode === 'crouch' ? 0.25 : 0;
      if (action && (action.kind === 'gather' || action.kind === 'build' || action.kind === 'repair' || action.kind === 'dismantle')) {
        h.armR.rotation.x = -1.6 + Math.abs(Math.sin(this.t * 6)) * 1.4;
        h.tool.visible = true;
      } else if (action && (action.kind === 'craft' || action.kind === 'study')) {
        h.armR.rotation.x = -0.9 + Math.sin(this.t * 4) * 0.2;
        h.armL.rotation.x = -0.9 - Math.sin(this.t * 4) * 0.2;
        h.tool.visible = false;
      } else {
        h.tool.visible = Boolean(p.equipment.mainhand);
      }
      // Combat poses: attack swing (from the server's swing timer) and held guard.
      const swingAge = this.ctx.now - (this.ctx.transient.timers[`swing:${p.id}`] ?? -99);
      if (swingAge >= 0 && swingAge < 0.35) {
        const k = swingAge / 0.35;
        h.armR.rotation.x = -2.4 + k * 2.6;
        h.body.rotation.y = Math.sin(k * Math.PI) * 0.35;
      } else h.body.rotation.y = 0;
      if (this.ctx.transient.inputs[p.id]?.block) {
        h.armL.rotation.x = -1.3;
        h.armR.rotation.x = -1.1;
      }
      if (mode === 'fly') { h.legL.rotation.x = 0.2; h.legR.rotation.x = 0.1; }
    }
    for (const [id, h] of this.humans) if (!seen.has(id)) { this.group.remove(h.root); this.humans.delete(id); }

    const site = this.ctx.state.sites[siteId];
    const seenItems = new Set<string>();
    if (site) {
      for (const gi of Object.values(site.groundItems) as GroundItem[]) {
        seenItems.add(gi.id);
        let m = this.items.get(gi.id);
        if (!m) {
          const def = this.ctx.content.maps.items.get(gi.stack.item);
          const color = gi.stack.item === 'death_pack' ? '#c084fc' : def?.color ?? '#c8a060';
          m = new THREE.Mesh(this.itemGeom, new THREE.MeshLambertMaterial({ color, emissive: new THREE.Color(color).multiplyScalar(0.25) }));
          m.castShadow = true;
          m.userData.groundItemId = gi.id;
          this.items.set(gi.id, m);
          this.group.add(m);
        }
        m.position.set(gi.x, gi.y + 0.2 + Math.sin(this.t * 2 + gi.x) * 0.05, gi.z);
        m.rotation.y += dt * 0.8;
      }
    }
    for (const [id, m] of this.items) if (!seenItems.has(id)) { this.group.remove(m); (m.material as THREE.Material).dispose(); this.items.delete(id); }
  }

  pickables(): THREE.Object3D[] {
    return [...this.items.values()];
  }
}
