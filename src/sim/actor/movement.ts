/**
 * SYSTEM 07 — Movement and traversal.
 *
 * Authoritative model: the owning process (local sim or server) integrates each player's latest
 * MoveInput at the frame tier. Clients run the same pure `stepMovement` for prediction and
 * reconcile toward server snapshots, so movement can't be teleported by a client.
 *
 * Modes: walk, run, crouch, swim (water surface = sea level), climb (steep slopes next to the
 * player when the `climb` action is unlocked or slope is moderate), fly (creative mode / jetpack
 * effect), fall. Gravity scales with planet gravity; stamina is drained by running, swimming,
 * climbing and jumping. Collisions: structure AABBs (closed doors/walls) and tree/rock trunks.
 */
import { clamp } from '../../core/math';
import type { MotionState, MoveInput, SimContext } from '../context';
import type { PlayerState } from '../state';
import { SEA_LEVEL } from '../world/terrain';
import { getSite, groundHeight, inBounds, nodesNear, isNodeAlive, structureExtents, structuresNear, terrainOf, markExplored } from '../world/site';
import { gravityAt } from '../physics/physics';
import { stat } from './stats';
import { hasEffect } from './effects';
import { hasAction } from './progression';

export const PLAYER_RADIUS = 0.35;
export const PLAYER_HEIGHT = 1.8;
export const STEP_HEIGHT = 0.55;
const RUN_MULT = 1.65;
const CROUCH_MULT = 0.45;
const RUN_STAMINA = 7; // per second
const SWIM_STAMINA = 3;
const CLIMB_STAMINA = 9;
const JUMP_STAMINA = 8;
const WALKABLE_SLOPE = 1.15; // rise/run (~49°)
const CLIMBABLE_SLOPE = 3.5;

export const IDLE_INPUT: MoveInput = { dx: 0, dz: 0, run: false, jump: false, crouch: false, dy: 0, yaw: 0 };

export function motionOf(ctx: SimContext, p: PlayerState): MotionState {
  let m = ctx.transient.motion[p.id];
  if (!m) {
    m = { vx: 0, vy: 0, vz: 0, grounded: true, mode: 'walk', px: p.location.x, py: p.location.y, pz: p.location.z, airTime: 0 };
    ctx.transient.motion[p.id] = m;
  }
  return m;
}

export function canFly(ctx: SimContext, p: PlayerState): boolean {
  return p.status.mode === 'creative' || hasEffect(p, 'jetpack');
}

/** Effective horizontal ground speed for the current input (m/s). */
export function groundSpeed(ctx: SimContext, p: PlayerState, input: MoveInput, surface = 1): number {
  let s = stat(ctx, p, 'move_speed') * surface;
  if (input.block) s *= 0.5;
  else if (input.crouch) s *= CROUCH_MULT;
  else if (input.run && p.vitals.stamina > 1) s *= RUN_MULT;
  return s;
}

/** Push a cylinder at (x,z) with feet at y out of blocking structures and trunks. */
export function resolveCollisions(ctx: SimContext, siteId: string, x: number, y: number, z: number): { x: number; z: number; blocked: boolean } {
  let blocked = false;
  for (const s of structuresNear(ctx, siteId, x, z, PLAYER_RADIUS + 0.1)) {
    const def = ctx.content.building(s.def);
    if (s.built < 1 && def.piece !== 'foundation') continue; // scaffolds are passable
    if (def.piece === 'door' && s.state.open) continue;
    const e = structureExtents(ctx, s);
    // Walkable tops below step height are handled by groundHeight, not as walls.
    if (e.maxY <= y + STEP_HEIGHT || e.minY >= y + PLAYER_HEIGHT) continue;
    const cx = clamp(x, e.minX, e.maxX), cz = clamp(z, e.minZ, e.maxZ);
    const dx = x - cx, dz = z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= PLAYER_RADIUS * PLAYER_RADIUS) continue;
    blocked = true;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      x = cx + (dx / d) * PLAYER_RADIUS;
      z = cz + (dz / d) * PLAYER_RADIUS;
    } else {
      // Center inside the box: push out along the shallowest axis.
      const pen = [x - e.minX, e.maxX - x, z - e.minZ, e.maxZ - z];
      const i = pen.indexOf(Math.min(...pen));
      if (i === 0) x = e.minX - PLAYER_RADIUS;
      else if (i === 1) x = e.maxX + PLAYER_RADIUS;
      else if (i === 2) z = e.minZ - PLAYER_RADIUS;
      else z = e.maxZ + PLAYER_RADIUS;
    }
  }
  const site = getSite(ctx, siteId);
  for (const n of nodesNear(ctx, siteId, x, z, 1.2)) {
    const def = ctx.content.node(n.def);
    if (def.kind !== 'tree' && def.kind !== 'rock' && def.kind !== 'ore' && def.kind !== 'crystal') continue;
    if (!isNodeAlive(ctx, site, n)) continue;
    const r = (def.kind === 'tree' ? 0.3 : 0.55) * n.scale + PLAYER_RADIUS;
    const dx = x - n.x, dz = z - n.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < r * r && d2 > 1e-8) {
      const d = Math.sqrt(d2);
      x = n.x + (dx / d) * r;
      z = n.z + (dz / d) * r;
      blocked = true;
    }
  }
  return { x, z, blocked };
}

export interface StepResult {
  moved: number;
  fallDamage: number;
  staminaUsed: number;
  mode: MotionState['mode'];
}

/**
 * Integrate one player for dt seconds using `input`. Pure with respect to everything except the
 * player's location, vitals.stamina and transient motion. Used by server and client prediction.
 */
export function stepMovement(ctx: SimContext, p: PlayerState, input: MoveInput, dt: number): StepResult {
  const m = motionOf(ctx, p);
  const loc = p.location;
  m.px = loc.x; m.py = loc.y; m.pz = loc.z;
  const res: StepResult = { moved: 0, fallDamage: 0, staminaUsed: 0, mode: m.mode };
  if (!p.status.alive || dt <= 0) return res;
  const site = getSite(ctx, loc.siteId);
  const terrain = terrainOf(ctx, loc.siteId);
  const g = gravityAt(ctx, loc.siteId);
  const ground = groundHeight(ctx, loc.siteId, loc.x, loc.z, loc.y);
  const biome = ctx.content.biome(terrain.biome(loc.x, loc.z));
  const surface = biome?.surface ?? { friction: 1, speed: 1 };
  const waterDepth = SEA_LEVEL - ground;
  const submerged = waterDepth > 1.1 && loc.y < SEA_LEVEL - 0.4;
  const flying = canFly(ctx, p) && (m.mode === 'fly' || (input.jump && !m.grounded));
  let dirx = input.dx, dirz = input.dz;
  const len = Math.hypot(dirx, dirz);
  if (len > 1) { dirx /= len; dirz /= len; }
  loc.yaw = input.yaw;

  const drain = (amt: number) => {
    const used = Math.min(p.vitals.stamina, amt);
    p.vitals.stamina -= used;
    res.staminaUsed += used;
  };

  if (flying) {
    m.mode = 'fly';
    const sp = stat(ctx, p, 'move_speed') * (input.run ? 3 : 1.6);
    m.vx = dirx * sp; m.vz = dirz * sp; m.vy = input.dy * sp;
    if (input.crouch && m.grounded) m.mode = 'walk';
  } else if (submerged) {
    m.mode = 'swim';
    const sp = stat(ctx, p, 'swim_speed') * (input.run && p.vitals.stamina > 1 ? 1.4 : 1);
    m.vx += (dirx * sp - m.vx) * Math.min(1, dt * 4);
    m.vz += (dirz * sp - m.vz) * Math.min(1, dt * 4);
    // Buoyancy toward floating at the surface; dy dives/surfaces.
    const target = input.dy !== 0 ? input.dy * sp : (SEA_LEVEL - 0.6 - loc.y) * 2;
    m.vy += (target - m.vy) * Math.min(1, dt * 3);
    if (len > 0.01) drain(SWIM_STAMINA * (input.run ? 2 : 1) * dt);
  } else {
    const sp = groundSpeed(ctx, p, input, surface.speed);
    const accel = (m.grounded ? 14 : 2.5) * surface.friction;
    m.vx += (dirx * sp - m.vx) * Math.min(1, dt * accel);
    m.vz += (dirz * sp - m.vz) * Math.min(1, dt * accel);
    if (m.dash) {
      if (m.dash.until > ctx.now) { m.vx = m.dash.vx; m.vz = m.dash.vz; }
      else delete m.dash;
    }
    m.mode = m.grounded ? (input.crouch ? 'crouch' : input.run && !input.block && len > 0.01 && p.vitals.stamina > 1 ? 'run' : 'walk') : 'fall';
    if (m.mode === 'run') drain(RUN_STAMINA * dt);
    if (input.jump && m.grounded && p.vitals.stamina >= JUMP_STAMINA * 0.5) {
      m.vy = stat(ctx, p, 'jump_power') * Math.sqrt(9.81 / Math.max(0.5, g));
      m.grounded = false;
      m.mode = 'fall';
      drain(JUMP_STAMINA);
    }
    m.vy -= g * dt;
  }

  // Horizontal move with slope + climb handling.
  let nx = loc.x + m.vx * dt, nz = loc.z + m.vz * dt;
  if (!inBounds(site, nx, nz, 1)) {
    nx = clamp(nx, 1, site.size - 1);
    nz = clamp(nz, 1, site.size - 1);
  }
  const col = resolveCollisions(ctx, loc.siteId, nx, loc.y, nz);
  nx = col.x; nz = col.z;
  let nGround = groundHeight(ctx, loc.siteId, nx, nz, loc.y);
  const horiz = Math.hypot(nx - loc.x, nz - loc.z);
  const rise = nGround - Math.max(ground, loc.y);
  if (m.mode !== 'fly' && m.mode !== 'swim' && horiz > 1e-4 && rise > STEP_HEIGHT) {
    const slope = rise / horiz;
    const climbOk = slope < CLIMBABLE_SLOPE && (hasAction(ctx, p, 'climb') || slope < WALKABLE_SLOPE * 1.6) && p.vitals.stamina > 1;
    if (slope > WALKABLE_SLOPE && !climbOk) {
      // Blocked by terrain: slide along.
      nx = loc.x; nz = loc.z; nGround = ground;
      m.vx *= 0.2; m.vz *= 0.2;
    } else if (slope > WALKABLE_SLOPE) {
      m.mode = 'climb';
      const cs = stat(ctx, p, 'climb_speed');
      const f = Math.min(1, (cs * dt) / Math.max(horiz, 1e-4));
      nx = loc.x + (nx - loc.x) * f;
      nz = loc.z + (nz - loc.z) * f;
      nGround = groundHeight(ctx, loc.siteId, nx, nz, loc.y + STEP_HEIGHT + 2);
      drain(CLIMB_STAMINA * dt);
    }
  }
  let ny = loc.y + m.vy * dt;
  if (m.mode === 'climb') { ny = nGround; m.vy = 0; }
  if (ny <= nGround) {
    if (!m.grounded && m.mode !== 'swim' && m.mode !== 'fly') {
      const impact = -m.vy;
      const safe = 9 * Math.sqrt(Math.max(0.3, g) / 9.81);
      if (impact > safe) res.fallDamage = (impact - safe) * 6;
    }
    ny = nGround;
    m.vy = Math.max(0, m.vy);
    m.grounded = true;
    m.airTime = 0;
    if (m.mode === 'fall') m.mode = 'walk';
  } else if (ny - nGround > 0.08 && m.mode !== 'swim') {
    // Stick to downhill slopes when walking instead of launching off every bump.
    if (m.grounded && ny - nGround < STEP_HEIGHT && m.vy <= 0) {
      ny = nGround;
    } else {
      m.grounded = false;
      m.airTime += dt;
    }
  }
  if (m.mode === 'swim') m.grounded = ny <= nGround + 0.05;
  if (m.mode === 'fly' && ny <= nGround) m.grounded = true;
  res.moved = Math.hypot(nx - loc.x, nz - loc.z, ny - loc.y);
  loc.x = nx; loc.y = ny; loc.z = nz;
  if (m.grounded && m.mode !== 'swim') m.lastSafe = { x: nx, y: ny, z: nz };
  res.mode = m.mode;
  return res;
}

/** Server-side validation of a client-reported position (used for prediction reconciliation). */
export function maxDisplacement(ctx: SimContext, p: PlayerState, dt: number): number {
  const fly = canFly(ctx, p) ? 3 : 1;
  return (stat(ctx, p, 'move_speed') * RUN_MULT * fly + 12) * dt + 1.0;
}

/** Frame-tier system: integrate inputs for all online/local players, apply falls and exploration. */
export function movementSystemUpdate(ctx: SimContext, dt: number, applyDamage: (p: PlayerState, amount: number, type: string, source: string) => void): void {
  for (const p of Object.values(ctx.state.players)) {
    if (p.online === false) continue;
    const input = ctx.transient.inputs[p.id] ?? IDLE_INPUT;
    const r = stepMovement(ctx, p, input, dt);
    if (r.fallDamage > 0) applyDamage(p, r.fallDamage, 'physical', 'fall');
    if (r.moved > 0) {
      p.stats.distance = (p.stats.distance ?? 0) + r.moved;
      const site = ctx.state.sites[p.location.siteId];
      if (site && ((p.stats.distance ?? 0) % 4 < r.moved + 0.01)) {
        const newly = markExplored(site, p.location.x, p.location.z, Math.min(64, stat(ctx, p, 'perception_range') * 1.6));
        if (newly > 0) p.stats.explored = (p.stats.explored ?? 0) + newly;
      }
    }
  }
}
