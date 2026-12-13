/**
 * 2D platformer physics for players (and the shared AABB-vs-tile solver creatures use).
 *
 * Bodies are axis-aligned boxes anchored at the feet (center-bottom). Movement resolves X then Y
 * against solid tiles and closed doors; one-way platforms block only while falling from above
 * (hold Down to drop through). Supports 1-tile step-up, ladders/ropes/vines, swimming with
 * buoyancy, lava burning, ice friction and fall damage. Units: tiles and seconds.
 */
import { clamp } from '../../core/math';
import type { MotionState, PlayerInput, SimContext } from '../context';
import { emptyInput } from '../context';
import type { PlayerState } from '../state';
import { LIQ_LAVA, TILE_METERS, WORLD_HEIGHT } from '../world/constants';
import type { WorldRuntime } from '../world/runtime';
import { stat } from './stats';
import { beltPush } from '../world/belts';
import { gravityOn, worldGravity, ZERO_G } from '../world/gravity';

export const PLAYER_W = 1.25;
export const PLAYER_H = 2.75;
export const GRAVITY = 64; // tiles/s² at 1 g
export const TERMINAL = 48;
export const SAFE_FALL = 16; // tiles
export const FALL_DAMAGE_PER_TILE = 3;
const EPS = 1e-4;
/** Weightless movement: thruster push (tiles/s²), top speed as a share of walking, drift stop (/s). */
const FLOAT_THRUST = 22;
const FLOAT_SPEED = 0.85;
const FLOAT_DAMP = 1.6;

export interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  grounded: boolean;
}

export function motionOf(ctx: SimContext, p: PlayerState): MotionState {
  let m = ctx.transient.motion[p.id];
  if (!m) {
    m = {
      vx: 0, vy: 0, grounded: false, mode: 'idle', px: p.location.x, py: p.location.y, fallStart: p.location.y,
      jumpHeld: false, jumpCut: false, inLiquid: 0, headInLiquid: false, useCd: 0, swing: 0, swingDir: 1, iframes: 0, knockX: 0,
    };
    ctx.transient.motion[p.id] = m;
  }
  return m;
}

export function inputOf(ctx: SimContext, id: string): PlayerInput {
  return ctx.transient.inputs[id] ?? emptyInput();
}

/** Does a box (left, top, right, bottom) overlap any solid tile? */
export function boxBlocked(w: WorldRuntime, left: number, top: number, right: number, bottom: number): boolean {
  const x0 = Math.floor(left + EPS), x1 = Math.floor(right - EPS);
  const y0 = Math.floor(top + EPS), y1 = Math.floor(bottom - EPS);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (w.solidAt(x, y)) return true;
  return false;
}

export interface MoveResult {
  hitWall: boolean;
  landed: boolean;
  hitHead: boolean;
  stepped: boolean;
}

/**
 * Move a body by its velocity for dt with tile collision. `dropThrough` ignores platforms.
 * `canStep` allows climbing 1-tile ledges while grounded.
 */
export function moveBody(w: WorldRuntime, b: Body, dt: number, opts: { dropThrough?: boolean; canStep?: boolean } = {}): MoveResult {
  const res: MoveResult = { hitWall: false, landed: false, hitHead: false, stepped: false };
  const hw = b.w / 2;
  // ── X axis ──
  let nx = b.x + b.vx * dt;
  if (b.vx !== 0) {
    const top = b.y - b.h, bottom = b.y;
    const edge = b.vx > 0 ? nx + hw : nx - hw;
    const tx = Math.floor(b.vx > 0 ? edge - EPS : edge + EPS);
    const y0 = Math.floor(top + EPS), y1 = Math.floor(bottom - EPS);
    let blocked = false, onlyFeet = true;
    for (let ty = y0; ty <= y1; ty++) {
      if (w.solidAt(tx, ty)) {
        blocked = true;
        if (ty !== y1) onlyFeet = false;
      }
    }
    if (blocked) {
      // Step up a single tile if only the lowest row is blocked and there is headroom.
      if (opts.canStep && b.grounded && onlyFeet && !boxBlocked(w, nx - hw, top - 1, nx + hw, bottom - 1)) {
        b.y -= 1;
        res.stepped = true;
      } else {
        nx = b.vx > 0 ? tx - hw - EPS : tx + 1 + hw + EPS;
        b.vx = 0;
        res.hitWall = true;
      }
    }
  }
  b.x = nx;
  // ── Y axis ──
  const ny = b.y + b.vy * dt;
  const x0 = Math.floor(b.x - hw + EPS), x1 = Math.floor(b.x + hw - EPS);
  if (b.vy > 0) {
    const start = Math.ceil(b.y - EPS), end = Math.floor(ny - EPS);
    let landed = false;
    for (let ty = start; ty <= end && !landed; ty++) {
      if (ty >= WORLD_HEIGHT) {
        landed = true;
        b.y = ty;
        break;
      }
      for (let tx = x0; tx <= x1; tx++) {
        if (w.solidAt(tx, ty) || (!opts.dropThrough && b.y <= ty + EPS && w.platformAt(tx, ty))) {
          landed = true;
          b.y = ty;
          break;
        }
      }
    }
    if (landed) {
      b.vy = 0;
      res.landed = true;
      b.grounded = true;
    } else {
      b.y = ny;
      b.grounded = false;
    }
  } else if (b.vy < 0) {
    const top = b.y - b.h, ntop = ny - b.h;
    const start = Math.floor(top - EPS), end = Math.floor(ntop);
    let hit = false;
    for (let ty = start; ty >= end && !hit; ty--) {
      if (ty < 0) break;
      if (ntop >= ty + 1) continue;
      for (let tx = x0; tx <= x1; tx++) {
        if (w.solidAt(tx, ty)) {
          hit = true;
          b.y = ty + 1 + b.h + EPS;
          break;
        }
      }
    }
    if (hit) {
      b.vy = 0;
      res.hitHead = true;
    } else b.y = ny;
    b.grounded = false;
  } else {
    // At rest vertically: probe the row below to keep `grounded` accurate.
    const ty = Math.round(b.y);
    let g = false;
    if (Math.abs(b.y - ty) < 0.01) {
      for (let tx = x0; tx <= x1; tx++) if (w.solidAt(tx, ty) || (!opts.dropThrough && w.platformAt(tx, ty))) g = true;
    }
    b.grounded = g;
  }
  return res;
}

/** Liquid type at a point (0 if amount is negligible). */
export function liquidAt(w: WorldRuntime, x: number, y: number, min = 40): number {
  const tx = Math.floor(x), ty = Math.floor(y);
  return w.tiles.liq(tx, ty) >= min ? w.tiles.liqType(tx, ty) : 0;
}

export interface PhysicsHooks {
  fallDamage(p: PlayerState, amount: number): void;
  lava(p: PlayerState): void;
  hurtTile(p: PlayerState, dps: number, dt: number): void;
}

/** Frame-tier movement for every living, online player. */
export function updatePlayerPhysics(ctx: SimContext, dt: number, hooks: PhysicsHooks): void {
  const w = ctx.world;
  const weightlessWorld = worldGravity(ctx) < ZERO_G;
  for (const p of Object.values(ctx.state.players)) {
    if (!p.status.alive || p.online === false) continue;
    const g = weightlessWorld ? gravityOn(ctx, p.location.x, p.location.y, PLAYER_H) : worldGravity(ctx);
    const G = GRAVITY * g;
    const m = motionOf(ctx, p);
    const inp = inputOf(ctx, p.id);
    const loc = p.location;
    m.px = loc.x;
    m.py = loc.y;
    m.iframes = Math.max(0, m.iframes - dt);
    const creative = p.status.mode === 'creative';
    const v = p.vitals;
    const speed = stat(ctx, p, 'move_speed') / TILE_METERS;
    const tired = v.stamina <= 0.5;
    const running = inp.run && !tired && (inp.left || inp.right);
    const dir = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    if (dir !== 0) loc.facing = dir > 0 ? 1 : -1;

    const cx = loc.x, midY = loc.y - PLAYER_H * 0.5;
    m.inLiquid = liquidAt(w, cx, midY);
    m.headInLiquid = liquidAt(w, cx, loc.y - PLAYER_H + 0.3, 128) !== 0;
    const onClimb = w.climbAt(Math.floor(cx), Math.floor(midY)) || w.climbAt(Math.floor(cx), Math.floor(loc.y - 0.2));
    const body: Body = { x: loc.x, y: loc.y, vx: m.vx, vy: m.vy, w: PLAYER_W, h: PLAYER_H, grounded: m.grounded };

    // Friction from the tile underfoot (ice is slippery).
    const under = w.tiles.fg(Math.floor(cx), Math.floor(loc.y + 0.05));
    const friction = m.grounded ? w.reg.friction[under] ?? 1 : 0.55;
    const target = dir * speed * (running ? 1.45 : 1) * (m.inLiquid ? 0.55 : 1) * (tired ? 0.7 : 1);
    const accel = (m.grounded ? 70 : 38) * friction;
    if (m.knockX !== 0) {
      body.vx = m.knockX;
      m.knockX *= 0.82;
      if (Math.abs(m.knockX) < 0.5) m.knockX = 0;
    } else if (body.vx < target) body.vx = Math.min(target, body.vx + accel * dt);
    else if (body.vx > target) body.vx = Math.max(target, body.vx - accel * dt);

    let mode: MotionState['mode'] = dir !== 0 ? (running ? 'run' : 'walk') : 'idle';
    if (g < ZERO_G && !m.inLiquid && !(onClimb && (inp.up || inp.down || m.mode === 'climb'))) {
      // Weightless: the suit's thrusters push toward the held direction (up or jump: up), and
      // stabilisers bring the drift to a stop when nothing is held.
      mode = 'float';
      const ay = (inp.down ? 1 : 0) - (inp.up || inp.jump ? 1 : 0);
      const top = speed * (running ? 1.45 : 1) * (tired ? 0.7 : 1) * FLOAT_SPEED;
      if (m.knockX === 0) body.vx = m.vx + dir * FLOAT_THRUST * dt;
      body.vy = m.vy + ay * FLOAT_THRUST * dt;
      const damp = 1 - Math.min(1, FLOAT_DAMP * dt);
      if (dir === 0 && m.knockX === 0) body.vx *= damp;
      if (ay === 0) body.vy *= damp;
      const v2 = Math.hypot(body.vx, body.vy);
      if (v2 > top) { body.vx *= top / v2; body.vy *= top / v2; }
      if (Math.abs(body.vx) < 0.02) body.vx = 0;
      if (Math.abs(body.vy) < 0.02) body.vy = 0;
      m.fallStart = loc.y;
      if (running && (dir !== 0 || ay !== 0) && !creative) v.stamina = Math.max(0, v.stamina - 4 * dt);
    } else if (onClimb && (inp.up || inp.down || m.mode === 'climb') && !inp.jump) {
      mode = 'climb';
      const cs = 7 * stat(ctx, p, 'climb_speed');
      body.vy = inp.up ? -cs : inp.down ? cs : 0;
      body.vx *= 0.6;
      m.fallStart = loc.y;
    } else if (m.inLiquid) {
      mode = 'swim';
      const swim = stat(ctx, p, 'swim_speed') / TILE_METERS;
      body.vy += G * 0.25 * dt;
      if (inp.jump || inp.up) body.vy = Math.max(body.vy - 40 * dt, -swim * 1.6);
      body.vy *= 1 - Math.min(1, 3 * dt);
      body.vy = clamp(body.vy, -swim * 2, 7);
      m.fallStart = loc.y;
      // Jump out of the water at the surface.
      if (inp.jump && !m.headInLiquid && body.grounded) body.vy = -Math.sqrt(2 * G * 3.2);
    } else {
      body.vy = Math.min(TERMINAL, body.vy + G * dt);
      if (body.vy > 0 && !body.grounded) mode = 'fall';
      const jumpH = clamp(stat(ctx, p, 'jump_power') * 0.82, 2.5, 12);
      if (inp.jump && !m.jumpHeld && (m.grounded || m.mode === 'climb')) {
        body.vy = -Math.sqrt(2 * G * jumpH);
        m.jumpCut = false;
        body.grounded = false;
        if (!creative) v.stamina = Math.max(0, v.stamina - 1.5);
      }
      if (!inp.jump && body.vy < 0 && !m.jumpCut) {
        body.vy *= 0.45; // variable jump height
        m.jumpCut = true;
      }
    }
    m.jumpHeld = inp.jump;
    if (running && !creative && mode !== 'float') v.stamina = Math.max(0, v.stamina - 7 * dt);
    if (mode === 'swim' && (dir !== 0 || inp.up) && !creative) v.stamina = Math.max(0, v.stamina - 3 * dt);

    const r = moveBody(w, body, dt, { dropThrough: inp.down && mode !== 'climb' && mode !== 'float', canStep: mode !== 'float' });
    // Standing on a conveyor belt carries the player along (walls still stop them).
    const push = body.grounded && mode !== 'climb' ? beltPush(ctx, body.x, body.y) : 0;
    if (push !== 0) {
      const ride: Body = { x: body.x, y: body.y, vx: push, vy: 0, w: body.w, h: body.h, grounded: true };
      moveBody(w, ride, dt);
      body.x = ride.x;
    }
    if (body.grounded || mode === 'climb' || mode === 'float' || m.inLiquid) {
      if (r.landed && !m.inLiquid && mode !== 'climb') {
        const dist = body.y - m.fallStart;
        if (dist > SAFE_FALL && !creative) hooks.fallDamage(p, (dist - SAFE_FALL) * FALL_DAMAGE_PER_TILE);
      }
      m.fallStart = body.y;
    } else m.fallStart = Math.min(m.fallStart, body.y); // track the apex while airborne

    loc.x = w.wrap(body.x);
    loc.y = clamp(body.y, PLAYER_H + 0.01, WORLD_HEIGHT - 0.01);
    m.vx = body.vx;
    m.vy = body.vy;
    m.grounded = body.grounded;
    m.mode = mode;
    if (r.stepped) m.py -= 1; // keep interpolation smooth when stepping

    if (m.inLiquid === LIQ_LAVA) hooks.lava(p);
    // Damaging tiles (cactus).
    const hx = Math.floor(loc.x), hy = Math.floor(loc.y - 0.5);
    const tdef = w.reg.tiles[w.tiles.fg(hx, hy)];
    if (tdef?.hurts) hooks.hurtTile(p, tdef.hurts, dt);
  }
}

/** Approximate maximum distance a player can legitimately move per second (server validation). */
export function maxSpeed(ctx: SimContext, p: PlayerState): number {
  return (stat(ctx, p, 'move_speed') / TILE_METERS) * 1.6 + TERMINAL;
}
