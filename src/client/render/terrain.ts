/**
 * Terrain streaming: chunk meshes around the camera with three LOD steps, skirts to hide LOD
 * seams, biome vertex colours (sampled at 4 m and interpolated for speed) and a low-resolution
 * horizon mesh. Chunk building is budgeted per frame.
 */
import * as THREE from 'three';
import { clamp, smoothstep } from '../../core/math';
import type { SimContext } from '../../sim/context';
import { CHUNK, type TerrainSampler } from '../../sim/world/terrain';
import { terrainOf } from '../../sim/world/site';
import { hash2 } from '../../core/rng';

interface ChunkMesh {
  key: string;
  cx: number;
  cz: number;
  lod: number;
  mesh: THREE.Mesh;
}

const ROCK = new THREE.Color(0x7d776e);
const SNOW = new THREE.Color(0xf2f6fa);
const SAND = new THREE.Color(0xcdb98a);
const SEABED = new THREE.Color(0x5d6b5a);

export class TerrainRenderer {
  readonly group = new THREE.Group();
  private chunks = new Map<string, ChunkMesh>();
  private material: THREE.MeshLambertMaterial;
  private horizon: THREE.Mesh | null = null;
  private biomeColors = new Map<string, [THREE.Color, THREE.Color]>();
  private sampler: TerrainSampler;
  private siteId: string;
  builtThisFrame = 0;

  constructor(private ctx: SimContext, siteId: string) {
    this.siteId = siteId;
    this.sampler = terrainOf(ctx, siteId);
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    for (const b of ctx.content.list('biomes')) this.biomeColors.set(b.id, [new THREE.Color(b.ground), new THREE.Color(b.ground2)]);
  }

  get count(): number {
    return this.chunks.size;
  }

  setSite(siteId: string): void {
    if (siteId === this.siteId) return;
    this.siteId = siteId;
    this.sampler = terrainOf(this.ctx, siteId);
    for (const c of this.chunks.values()) this.disposeChunk(c);
    this.chunks.clear();
    if (this.horizon) {
      this.group.remove(this.horizon);
      this.horizon.geometry.dispose();
      this.horizon = null;
    }
  }

  private colorAt(x: number, z: number, h: number, slope: number, out: THREE.Color): void {
    const t = this.sampler;
    const biome = t.biome(x, z, h);
    const pair = this.biomeColors.get(biome) ?? [ROCK, ROCK];
    const n = hash2(Math.floor(x / 3), Math.floor(z / 3), 77);
    out.copy(pair[0]).lerp(pair[1], n * 0.6);
    if (h < 0) out.lerp(SEABED, clamp(-h / 4, 0, 1));
    else if (h < 1.2 && biome !== 'swamp') out.lerp(SAND, 1 - h / 1.2);
    out.lerp(ROCK, smoothstep(0.55, 1.1, slope));
    if (h > 85) out.lerp(SNOW, smoothstep(85, 110, h));
  }

  private buildGeometry(cx: number, cz: number, step: number): THREE.BufferGeometry {
    const t = this.sampler;
    const n = CHUNK / step;
    const ox = cx * CHUNK, oz = cz * CHUNK;
    const vcount = (n + 1) * (n + 1);
    const skirt = 4 * (n + 1);
    const pos = new Float32Array((vcount + skirt) * 3);
    const col = new Float32Array((vcount + skirt) * 3);
    const heights = t.chunkHeights(cx, cz, step);
    // Colours on a coarse 4 m grid, bilinear interpolation.
    const cs = Math.max(4, step);
    const cn = CHUNK / cs;
    const coarse: THREE.Color[] = [];
    const tmp = new THREE.Color();
    for (let j = 0; j <= cn; j++) {
      for (let i = 0; i <= cn; i++) {
        const x = ox + i * cs, z = oz + j * cs;
        const h = t.height(x, z);
        this.colorAt(x, z, h, t.slope(x, z), tmp);
        coarse.push(tmp.clone());
      }
    }
    const c00 = new THREE.Color();
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const k = j * (n + 1) + i;
        const h = heights[k]!;
        pos[k * 3] = ox + i * step; pos[k * 3 + 1] = h; pos[k * 3 + 2] = oz + j * step;
        const fx = (i * step) / cs, fz = (j * step) / cs;
        const ix = Math.min(cn - 1, Math.floor(fx)), iz = Math.min(cn - 1, Math.floor(fz));
        const tx = fx - ix, tz = fz - iz;
        const a = coarse[iz * (cn + 1) + ix]!, b = coarse[iz * (cn + 1) + ix + 1]!, c = coarse[(iz + 1) * (cn + 1) + ix]!, d = coarse[(iz + 1) * (cn + 1) + ix + 1]!;
        c00.copy(a).lerp(b, tx);
        tmp.copy(c).lerp(d, tx);
        c00.lerp(tmp, tz);
        col[k * 3] = c00.r; col[k * 3 + 1] = c00.g; col[k * 3 + 2] = c00.b;
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    // Skirts: duplicate edge vertices 3 m lower and stitch.
    let sv = vcount;
    const edge = (list: number[], flip: boolean) => {
      const start = sv;
      for (const k of list) {
        pos[sv * 3] = pos[k * 3]!; pos[sv * 3 + 1] = pos[k * 3 + 1]! - 3; pos[sv * 3 + 2] = pos[k * 3 + 2]!;
        col[sv * 3] = col[k * 3]!; col[sv * 3 + 1] = col[k * 3 + 1]!; col[sv * 3 + 2] = col[k * 3 + 2]!;
        sv++;
      }
      for (let i = 0; i < list.length - 1; i++) {
        const a = list[i]!, b = list[i + 1]!, c = start + i, d = start + i + 1;
        if (flip) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    };
    const top: number[] = [], bottom: number[] = [], left: number[] = [], right: number[] = [];
    for (let i = 0; i <= n; i++) {
      top.push(i);
      bottom.push(n * (n + 1) + i);
      left.push(i * (n + 1));
      right.push(i * (n + 1) + n);
    }
    edge(top, true);
    edge(bottom, false);
    edge(left, false);
    edge(right, true);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  private buildHorizon(): void {
    const t = this.sampler;
    const step = 32, n = 64, o = -512;
    const pos = new Float32Array((n + 1) * (n + 1) * 3);
    const col = new Float32Array((n + 1) * (n + 1) * 3);
    const c = new THREE.Color();
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const k = j * (n + 1) + i;
        const x = o + i * step, z = o + j * step;
        const h = t.height(x, z);
        pos[k * 3] = x; pos[k * 3 + 1] = h - 1.5; pos[k * 3 + 2] = z;
        this.colorAt(x, z, h, t.slope(x, z), c);
        col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    this.horizon = new THREE.Mesh(g, this.material);
    this.horizon.receiveShadow = false;
    this.group.add(this.horizon);
  }

  private disposeChunk(c: ChunkMesh): void {
    this.group.remove(c.mesh);
    c.mesh.geometry.dispose();
  }

  /** Stream chunks around (x, z) within `radius`; at most `budgetMs` of building per call. */
  update(x: number, z: number, radius: number, budgetMs = 6): void {
    if (!this.horizon) this.buildHorizon();
    const want = new Map<string, { cx: number; cz: number; lod: number; d: number }>();
    const r = Math.ceil(radius / CHUNK);
    const pcx = Math.floor(x / CHUNK), pcz = Math.floor(z / CHUNK);
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = pcx + dx, cz = pcz + dz;
        const ccx = (cx + 0.5) * CHUNK, ccz = (cz + 0.5) * CHUNK;
        const d = Math.hypot(ccx - x, ccz - z);
        if (d > radius + CHUNK * 0.7) continue;
        const lod = d < 56 ? 1 : d < 120 ? 2 : 4;
        want.set(`${cx},${cz}`, { cx, cz, lod, d });
      }
    }
    for (const [k, c] of this.chunks) {
      const w = want.get(k);
      if (!w) {
        this.disposeChunk(c);
        this.chunks.delete(k);
      }
    }
    const todo = [...want.entries()].filter(([k, w]) => this.chunks.get(k)?.lod !== w.lod).sort((a, b) => a[1].d - b[1].d);
    const start = performance.now();
    this.builtThisFrame = 0;
    for (const [k, w] of todo) {
      if (performance.now() - start > budgetMs && this.builtThisFrame > 0) break;
      const old = this.chunks.get(k);
      const mesh = new THREE.Mesh(this.buildGeometry(w.cx, w.cz, w.lod), this.material);
      mesh.receiveShadow = true;
      mesh.userData.terrain = true;
      this.group.add(mesh);
      if (old) this.disposeChunk(old);
      this.chunks.set(k, { key: k, cx: w.cx, cz: w.cz, lod: w.lod, mesh });
      this.builtThisFrame++;
    }
  }

  meshes(): THREE.Object3D[] {
    return [...this.chunks.values()].map((c) => c.mesh);
  }
}
