/**
 * Resource nodes (trees, rocks, ores, plants...) drawn with one InstancedMesh per model part.
 * Instances are rebuilt when the player moves far enough or node state changes (gathering,
 * regrowth). Raycasts on instances map back to node ids for interaction.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SimContext } from '../../sim/context';
import type { NodeDef } from '../../sim/content/types';
import { nodesNear, nodeAmount, getSite, terrainOf, type NodeSpawn } from '../../sim/world/site';

type Shape = NodeDef['model']['shape'];
interface Part { geom: THREE.BufferGeometry; color: 'main' | 'second' | string }

function tree(trunkH: number, canopy: THREE.BufferGeometry, trunkR = 0.18): Part[] {
  const trunk = new THREE.CylinderGeometry(trunkR * 0.7, trunkR, trunkH, 6);
  trunk.translate(0, trunkH / 2, 0);
  return [{ geom: trunk, color: 'second' }, { geom: canopy, color: 'main' }];
}

function shapeParts(shape: Shape): Part[] {
  switch (shape) {
    case 'conifer': {
      const a = new THREE.ConeGeometry(1.5, 3.2, 7); a.translate(0, 3.2, 0);
      const b = new THREE.ConeGeometry(1.1, 2.6, 7); b.translate(0, 4.8, 0);
      return tree(2.2, mergeGeometries([a, b])!);
    }
    case 'broadleaf': {
      const c = new THREE.IcosahedronGeometry(1.9, 1); c.scale(1, 0.85, 1); c.translate(0, 4.0, 0);
      return tree(2.8, c, 0.22);
    }
    case 'palm': {
      const fronds: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 6; i++) { const f = new THREE.BoxGeometry(2.4, 0.08, 0.5); f.translate(1.1, 0, 0); f.rotateZ(-0.35); f.rotateY((i / 6) * Math.PI * 2); f.translate(0, 4.6, 0); fronds.push(f); }
      return tree(4.6, mergeGeometries(fronds)!, 0.16);
    }
    case 'cactus': {
      const body = new THREE.CylinderGeometry(0.3, 0.35, 2.4, 8); body.translate(0, 1.2, 0);
      const arm = new THREE.CylinderGeometry(0.18, 0.2, 1, 6); arm.translate(0.45, 1.5, 0);
      return [{ geom: mergeGeometries([body, arm])!, color: 'main' }];
    }
    case 'bush': {
      const b = new THREE.IcosahedronGeometry(0.75, 0); b.scale(1, 0.75, 1); b.translate(0, 0.5, 0);
      const berries = new THREE.IcosahedronGeometry(0.85, 0); berries.scale(0.9, 0.55, 0.9); berries.translate(0, 0.62, 0);
      return [{ geom: b, color: 'main' }, { geom: berries, color: 'second' }];
    }
    case 'grass': {
      const blades: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 5; i++) { const c = new THREE.ConeGeometry(0.08, 0.7, 3); c.translate(Math.cos(i * 1.3) * 0.2, 0.35, Math.sin(i * 1.3) * 0.2); blades.push(c); }
      return [{ geom: mergeGeometries(blades)!, color: 'main' }];
    }
    case 'rock': {
      const r = new THREE.DodecahedronGeometry(0.9, 0); r.scale(1.2, 0.7, 1); r.translate(0, 0.35, 0);
      return [{ geom: r, color: 'main' }];
    }
    case 'ore': {
      const r = new THREE.DodecahedronGeometry(0.85, 0); r.scale(1.2, 0.75, 1); r.translate(0, 0.35, 0);
      const veins: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 4; i++) { const o = new THREE.OctahedronGeometry(0.22, 0); o.translate(Math.cos(i * 1.7) * 0.6, 0.55 + (i % 2) * 0.15, Math.sin(i * 1.7) * 0.5); veins.push(o); }
      return [{ geom: r, color: 'main' }, { geom: mergeGeometries(veins)!, color: 'second' }];
    }
    case 'crystal': {
      const parts: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 4; i++) { const c = new THREE.OctahedronGeometry(0.35, 0); c.scale(0.6, 1.8, 0.6); c.rotateZ((i - 1.5) * 0.25); c.translate((i - 1.5) * 0.3, 0.6, (i % 2) * 0.2); parts.push(c); }
      return [{ geom: mergeGeometries(parts)!, color: 'main' }];
    }
    case 'deadtree': {
      const t = new THREE.CylinderGeometry(0.12, 0.2, 3.2, 5); t.translate(0, 1.6, 0);
      const b = new THREE.CylinderGeometry(0.05, 0.08, 1.4, 4); b.rotateZ(0.9); b.translate(0.5, 2.4, 0);
      return [{ geom: mergeGeometries([t, b])!, color: 'main' }];
    }
    case 'ruin': {
      const w1 = new THREE.BoxGeometry(2.6, 1.6, 0.4); w1.translate(0, 0.8, 0);
      const w2 = new THREE.BoxGeometry(0.4, 2.4, 2); w2.translate(1.2, 1.2, 0.9);
      const col = new THREE.CylinderGeometry(0.25, 0.3, 2.8, 6); col.translate(-1.2, 1.4, 1.2);
      return [{ geom: mergeGeometries([w1, w2, col])!, color: 'main' }];
    }
    case 'mushroom': {
      const parts: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 4; i++) { const cap = new THREE.SphereGeometry(0.18, 6, 4, 0, Math.PI * 2, 0, Math.PI / 2); cap.translate(Math.cos(i * 1.6) * 0.35, 0.18, Math.sin(i * 1.6) * 0.35); parts.push(cap); }
      return [{ geom: mergeGeometries(parts)!, color: 'main' }];
    }
  }
}

interface ShapeMesh { parts: Array<{ mesh: THREE.InstancedMesh; color: Part['color'] }>; ids: string[]; count: number }

const CAPACITY = 6000;
const SHAPES: Shape[] = ['conifer', 'broadleaf', 'palm', 'cactus', 'bush', 'grass', 'rock', 'ore', 'crystal', 'deadtree', 'ruin', 'mushroom'];

export class NodeRenderer {
  readonly group = new THREE.Group();
  private shapes = new Map<Shape, ShapeMesh>();
  private last = { x: -1e9, z: -1e9, version: -1 };
  version = 0;
  private dummy = new THREE.Object3D();
  private color = new THREE.Color();

  constructor(private ctx: SimContext, quality: 'low' | 'medium' | 'high') {
    for (const shape of SHAPES) {
      const parts = shapeParts(shape).map((p) => {
        const mesh = new THREE.InstancedMesh(p.geom, new THREE.MeshLambertMaterial({ flatShading: true }), CAPACITY);
        mesh.castShadow = quality !== 'low' && shape !== 'grass' && shape !== 'mushroom';
        mesh.receiveShadow = true;
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.userData.nodeShape = shape;
        this.group.add(mesh);
        return { mesh, color: p.color };
      });
      this.shapes.set(shape, { parts, ids: [], count: 0 });
    }
  }

  /** Request a rebuild (call when node state changed). */
  invalidate(): void {
    this.version++;
  }

  update(siteId: string, x: number, z: number, radius: number): void {
    if (Math.hypot(x - this.last.x, z - this.last.z) < 8 && this.version === this.last.version) return;
    this.last = { x, z, version: this.version };
    const site = getSite(this.ctx, siteId);
    const t = terrainOf(this.ctx, siteId);
    for (const s of this.shapes.values()) { s.count = 0; s.ids = []; }
    const list = nodesNear(this.ctx, siteId, x, z, radius);
    list.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
    for (const n of list) {
      const def = this.ctx.content.node(n.def);
      const shape = def.model.shape;
      const s = this.shapes.get(shape);
      if (!s || s.count >= CAPACITY) continue;
      if ((shape === 'grass' || shape === 'mushroom') && Math.hypot(n.x - x, n.z - z) > radius * 0.55) continue;
      const amt = nodeAmount(this.ctx, site, n, def);
      if (amt < 1) continue; // depleted: gone until it regrows
      const frac = Math.min(1, amt / def.amount);
      const sc = def.model.scale * n.scale * (def.kind === 'bush' || def.kind === 'plant' ? 0.55 + 0.45 * frac : 1);
      this.dummy.position.set(n.x, t.height(n.x, n.z) - 0.05, n.z);
      this.dummy.rotation.set(0, n.rot, 0);
      this.dummy.scale.setScalar(sc);
      this.dummy.updateMatrix();
      for (const p of s.parts) {
        p.mesh.setMatrixAt(s.count, this.dummy.matrix);
        const hex = p.color === 'main' ? def.model.color : p.color === 'second' ? def.model.color2 ?? '#6b4a2f' : p.color;
        this.color.set(hex);
        p.mesh.setColorAt(s.count, this.color);
      }
      s.ids.push(n.id);
      s.count++;
    }
    for (const s of this.shapes.values()) {
      for (const p of s.parts) {
        p.mesh.count = s.count;
        p.mesh.instanceMatrix.needsUpdate = true;
        if (p.mesh.instanceColor) p.mesh.instanceColor.needsUpdate = true;
        p.mesh.computeBoundingSphere();
      }
    }
  }

  /** Resolve a raycast hit on an instanced mesh to a node id. */
  nodeIdFromHit(obj: THREE.Object3D, instanceId: number | undefined): string | null {
    const shape = obj.userData.nodeShape as Shape | undefined;
    if (!shape || instanceId === undefined) return null;
    return this.shapes.get(shape)?.ids[instanceId] ?? null;
  }

  pickables(): THREE.Object3D[] {
    return [...this.shapes.values()].flatMap((s) => s.parts.map((p) => p.mesh));
  }

  /** For tests/diagnostics. */
  visibleCount(): number {
    let n = 0;
    for (const s of this.shapes.values()) n += s.count;
    return n;
  }
}

export type { NodeSpawn };
