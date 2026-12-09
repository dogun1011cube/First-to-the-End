/**
 * SYSTEM 19 — Layered, configurable world physics (gameplay approximations).
 *
 * - Gravity from the planet record (scaled by universe constants).
 * - Point/sphere bodies integrated against the terrain heightfield and structure AABBs with
 *   friction, restitution, atmospheric drag (pressure-dependent), buoyancy and wind.
 * - Fidelity tiers: low = 1 step, no structure collision; medium = 2 sub-steps; high = 4 sub-steps.
 * A mature rigid-body library can replace `integrateBody` behind the same interface if needed.
 */
import { clamp } from '../../core/math';
import type { SimContext } from '../context';
import { SEA_LEVEL } from '../world/terrain';
import { getSite, structuresNear, structureExtents, terrainOf } from '../world/site';

export const EARTH_G = 9.81;

export interface Body {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  mass: number; // kg
  radius: number; // m
  restitution: number; // 0..1
  friction: number; // 0..1
  resting?: boolean;
}

export function gravityAt(ctx: SimContext, siteId: string): number {
  const site = getSite(ctx, siteId);
  const g = Number(ctx.state.planets[site.planetId]?.physical.gravity ?? 1);
  return EARTH_G * g;
}

export function airDensity(ctx: SimContext, siteId: string): number {
  const site = getSite(ctx, siteId);
  const pressure = Number(ctx.state.planets[site.planetId]?.physical.pressure ?? 1);
  return 1.225 * pressure;
}

export interface PhysicsEnv {
  g: number;
  rho: number;
  wind: { x: number; z: number };
  fidelity: 'low' | 'medium' | 'high';
}

export function physicsEnv(ctx: SimContext, siteId: string, wind = { x: 0, z: 0 }): PhysicsEnv {
  return { g: gravityAt(ctx, siteId), rho: airDensity(ctx, siteId), wind, fidelity: ctx.state.meta.settings.physicsFidelity };
}

/** Integrate a body for dt seconds. Returns the largest impact speed this step (for damage/sfx). */
export function integrateBody(ctx: SimContext, siteId: string, b: Body, dt: number, env: PhysicsEnv): number {
  if (b.resting) return 0;
  const steps = env.fidelity === 'high' ? 4 : env.fidelity === 'medium' ? 2 : 1;
  const h = dt / steps;
  const terrain = terrainOf(ctx, siteId);
  let impact = 0;
  for (let i = 0; i < steps; i++) {
    const area = Math.PI * b.radius * b.radius;
    const vol = (4 / 3) * Math.PI * b.radius ** 3;
    const rvx = b.vx - env.wind.x, rvy = b.vy, rvz = b.vz - env.wind.z;
    const speed = Math.hypot(rvx, rvy, rvz);
    const drag = (0.5 * env.rho * 0.47 * area * speed) / Math.max(0.01, b.mass);
    let ax = -drag * rvx, ay = -env.g - drag * rvy, az = -drag * rvz;
    if (b.y < SEA_LEVEL && terrain.height(b.x, b.z) < SEA_LEVEL) {
      const sub = clamp((SEA_LEVEL - b.y) / (2 * b.radius), 0, 1);
      ay += (1000 * vol * env.g * sub) / Math.max(0.01, b.mass);
      ax -= b.vx * 2 * sub;
      ay -= b.vy * 2 * sub;
      az -= b.vz * 2 * sub;
    }
    b.vx += ax * h; b.vy += ay * h; b.vz += az * h;
    b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
    const ground = terrain.height(b.x, b.z);
    if (b.y - b.radius < ground) {
      impact = Math.max(impact, -b.vy);
      b.y = ground + b.radius;
      const n = terrain.normal(b.x, b.z);
      const vn = b.vx * n[0] + b.vy * n[1] + b.vz * n[2];
      if (vn < 0) {
        b.vx -= (1 + b.restitution) * vn * n[0];
        b.vy -= (1 + b.restitution) * vn * n[1];
        b.vz -= (1 + b.restitution) * vn * n[2];
      }
      const f = 1 - clamp(b.friction * 6 * h, 0, 1);
      b.vx *= f;
      b.vz *= f;
      if (Math.hypot(b.vx, b.vy, b.vz) < 0.15) {
        b.vx = b.vy = b.vz = 0;
        b.resting = true;
      }
    }
    if (env.fidelity !== 'low') impact = Math.max(impact, collideStructures(ctx, siteId, b));
  }
  return impact;
}

/** Push a sphere out of structure boxes; reflect velocity. */
export function collideStructures(ctx: SimContext, siteId: string, b: Body): number {
  let impact = 0;
  for (const s of structuresNear(ctx, siteId, b.x, b.z, b.radius + 0.5)) {
    if (s.state.open) continue;
    const e = structureExtents(ctx, s);
    const cx = clamp(b.x, e.minX, e.maxX), cy = clamp(b.y, e.minY, e.maxY), cz = clamp(b.z, e.minZ, e.maxZ);
    const dx = b.x - cx, dy = b.y - cy, dz = b.z - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= b.radius * b.radius) continue;
    const d = Math.sqrt(d2);
    const nx = d > 1e-6 ? dx / d : 0, ny = d > 1e-6 ? dy / d : 1, nz = d > 1e-6 ? dz / d : 0;
    const pen = b.radius - d;
    b.x += nx * pen; b.y += ny * pen; b.z += nz * pen;
    const vn = b.vx * nx + b.vy * ny + b.vz * nz;
    if (vn < 0) {
      impact = Math.max(impact, -vn);
      b.vx -= (1 + b.restitution) * vn * nx;
      b.vy -= (1 + b.restitution) * vn * ny;
      b.vz -= (1 + b.restitution) * vn * nz;
    }
  }
  return impact;
}

/** Ballistic launch velocity toward a target point (low arc). */
export function aimVelocity(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, speed: number, g: number): { vx: number; vy: number; vz: number } {
  const dx = to.x - from.x, dz = to.z - from.z, dy = to.y - from.y;
  const dh = Math.hypot(dx, dz) || 1e-3;
  const v2 = speed * speed;
  const disc = v2 * v2 - g * (g * dh * dh + 2 * dy * v2);
  const angle = disc >= 0 ? Math.atan((v2 - Math.sqrt(disc)) / (g * dh)) : Math.PI / 4;
  const vh = speed * Math.cos(angle);
  return { vx: (dx / dh) * vh, vy: speed * Math.sin(angle), vz: (dz / dh) * vh };
}
