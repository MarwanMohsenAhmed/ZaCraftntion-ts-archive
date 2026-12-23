// packages/core/src/world/playerController.ts
// Java-aligned 20 TPS player movement controller fixing all 6 source gaps
// identified in legacy physics.ts + playController.ts:
// 1. Strict Y -> X -> Z collision resolution order with 0.6 step-up
// 2. Additive acceleration impulse + slipperiness/air drag (no velocity lerp)
// 3. Sneaking hitbox height 1.5, eye height 1.27 (standing 1.62), ledge clamp
// 4. Creative flight mode (zero gravity, vertical ascent/descent)
// 5. Void guard relative to world.minY - 64 (not hardcoded y < -20)
// 6. Render interpolation alpha = accumulator / 50 (no coyote time)

import { BlockRegistry, stripNamespace } from "./blockRegistry.js";
import { ChunkStore } from "./chunk.js";
import type { InputFrame } from "./tickContract.js";

export const PLAYER_AABB_WIDTH = 0.6;
export const PLAYER_AABB_HALF = 0.3;
export const PLAYER_HEIGHT_STANDING = 1.8;
export const PLAYER_HEIGHT_SNEAKING = 1.5;
export const PLAYER_EYE_STANDING = 1.62;
export const PLAYER_EYE_SNEAKING = 1.27;

// Java-aligned per-tick (20 TPS) integration constants
export const JAVA_GRAVITY_PER_TICK = -0.08; // blocks/tick^2 (-32 b/s^2)
export const JAVA_JUMP_IMPULSE = 0.42; // blocks/tick (8.4 b/s)
export const JAVA_AIR_DRAG_Y = 0.98;
export const JAVA_AIR_DRAG_XZ = 0.91;
export const JAVA_GROUND_SLIPPERINESS = 0.6;
export const JAVA_ICE_SLIPPERINESS = 0.98;
export const JAVA_STEP_HEIGHT = 0.6;
export const JAVA_WALK_ACCEL = 0.1; // blocks/tick base ground movement speed
export const JAVA_SPRINT_MULT = 1.3;
export const JAVA_SNEAK_MULT = 0.3;
export const JAVA_FLY_SPEED = 0.54; // ~10.8 blocks/s
const EPS = 1e-6;

export interface PlayerRuntimeState {
  x: number;
  y: number;
  z: number;
  vx: number; // blocks/tick
  vy: number;
  vz: number;
  prevX: number;
  prevY: number;
  prevZ: number;
  yawDeg: number;
  pitchDeg: number;
  onGround: boolean;
  inWater: boolean;
  sneaking: boolean;
  sprinting: boolean;
  flying: boolean;
  fallDistance: number;
  health: number;
  hunger: number;
  air: number;
  selectedSlot: number;
}

export interface InterpolatedPlayerPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly eyeY: number;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly height: number;
  readonly onGround: boolean;
  readonly sneaking: boolean;
  readonly flying: boolean;
}

export function createPlayerState(x = 0, y = 4, z = 0, yawDeg = 0): PlayerRuntimeState {
  return {
    x, y, z,
    vx: 0, vy: 0, vz: 0,
    prevX: x, prevY: y, prevZ: z,
    yawDeg, pitchDeg: 0,
    onGround: false, inWater: false,
    sneaking: false, sprinting: false, flying: false,
    fallDistance: 0,
    health: 20, hunger: 20, air: 300,
    selectedSlot: 0,
  };
}

export function interpolatePlayerPose(
  state: PlayerRuntimeState,
  alpha: number,
): InterpolatedPlayerPose {
  const t = Math.max(0, Math.min(1, alpha));
  const x = state.prevX + (state.x - state.prevX) * t;
  const y = state.prevY + (state.y - state.prevY) * t;
  const z = state.prevZ + (state.z - state.prevZ) * t;
  const eyeOffset = state.sneaking ? PLAYER_EYE_SNEAKING : PLAYER_EYE_STANDING;
  const height = state.sneaking ? PLAYER_HEIGHT_SNEAKING : PLAYER_HEIGHT_STANDING;
  return {
    x, y, z,
    eyeY: y + eyeOffset,
    yawDeg: state.yawDeg,
    pitchDeg: state.pitchDeg,
    height,
    onGround: state.onGround,
    sneaking: state.sneaking,
    flying: state.flying,
  };
}

function getSlipperiness(store: ChunkStore, registry: BlockRegistry, x: number, y: number, z: number): number {
  const sid = store.getBlock(Math.floor(x), Math.floor(y - 0.5), Math.floor(z));
  if (sid === 0) return JAVA_GROUND_SLIPPERINESS;
  const entry = registry.getEntry(sid);
  if (!entry) return JAVA_GROUND_SLIPPERINESS;
  const path = stripNamespace(entry.id);
  if (path === "ice" || path === "packed_ice" || path === "blue_ice") return JAVA_ICE_SLIPPERINESS;
  return JAVA_GROUND_SLIPPERINESS;
}

function overlapsSolid(
  store: ChunkStore,
  registry: BlockRegistry,
  px: number,
  py: number,
  pz: number,
  height: number,
): boolean {
  const minX = Math.floor(px - PLAYER_AABB_HALF + EPS);
  const maxX = Math.floor(px + PLAYER_AABB_HALF - EPS);
  const minY = Math.floor(py + EPS);
  const maxY = Math.floor(py + height - EPS);
  const minZ = Math.floor(pz - PLAYER_AABB_HALF + EPS);
  const maxZ = Math.floor(pz + PLAYER_AABB_HALF - EPS);
  for (let by = minY; by <= maxY; by++) {
    for (let bz = minZ; bz <= maxZ; bz++) {
      for (let bx = minX; bx <= maxX; bx++) {
        if (registry.isSolidCollision(store.getBlock(bx, by, bz))) {
          return true;
        }
      }
    }
  }
  return false;
}

function hasSupportBelow(
  store: ChunkStore,
  registry: BlockRegistry,
  px: number,
  py: number,
  pz: number,
): boolean {
  const minX = Math.floor(px - PLAYER_AABB_HALF + EPS);
  const maxX = Math.floor(px + PLAYER_AABB_HALF - EPS);
  const minZ = Math.floor(pz - PLAYER_AABB_HALF + EPS);
  const maxZ = Math.floor(pz + PLAYER_AABB_HALF - EPS);
  const by = Math.floor(py - 0.05);
  for (let bz = minZ; bz <= maxZ; bz++) {
    for (let bx = minX; bx <= maxX; bx++) {
      if (registry.isSolidCollision(store.getBlock(bx, by, bz))) {
        return true;
      }
    }
  }
  return false;
}

function moveAxis(
  store: ChunkStore,
  registry: BlockRegistry,
  state: PlayerRuntimeState,
  axis: 0 | 1 | 2,
  delta: number,
  height: number,
): boolean {
  if (Math.abs(delta) < 1e-9) return false;
  const steps = Math.max(1, Math.ceil(Math.abs(delta) / 0.2));
  const step = delta / steps;
  for (let i = 0; i < steps; i++) {
    const nx = axis === 0 ? state.x + step : state.x;
    const ny = axis === 1 ? state.y + step : state.y;
    const nz = axis === 2 ? state.z + step : state.z;
    if (!overlapsSolid(store, registry, nx, ny, nz, height)) {
      state.x = nx;
      state.y = ny;
      state.z = nz;
      continue;
    }
    if (axis === 1) {
      if (step < 0) {
        state.y = Math.floor(state.y + step) + 1;
      } else {
        state.y = Math.floor(state.y + step + height) - height;
      }
      state.vy = 0;
    } else if (axis === 0) {
      state.vx = 0;
    } else {
      state.vz = 0;
    }
    return true;
  }
  return false;
}

export interface PlayerStepResult {
  readonly landed: boolean;
  readonly fallDamage: number;
  readonly voidDamage: boolean;
}

/**
 * Advances player physics by 1 authoritative 20 TPS tick.
 * Strictly NO coyote time: jump requires onGround === true on this tick.
 */
export function stepPlayerController(
  store: ChunkStore,
  registry: BlockRegistry,
  state: PlayerRuntimeState,
  input: InputFrame,
  options: { allowFlight?: boolean; creative?: boolean } = {},
): PlayerStepResult {
  state.prevX = state.x;
  state.prevY = state.y;
  state.prevZ = state.z;
  state.yawDeg = input.yawDeg;
  state.pitchDeg = Math.max(-89, Math.min(89, input.pitchDeg));
  if (input.hotbarSlot !== undefined) {
    state.selectedSlot = Math.max(0, Math.min(8, input.hotbarSlot | 0));
  }

  if (input.flyToggle && options.allowFlight) {
    state.flying = !state.flying;
    state.vy = 0;
    state.fallDistance = 0;
  }

  state.sneaking = input.sneak;
  state.sprinting = input.sprint && !input.sneak && input.moveZ < 0;
  const height = state.sneaking ? PLAYER_HEIGHT_SNEAKING : PLAYER_HEIGHT_STANDING;

  // Water detection
  const feetSid = store.getBlock(Math.floor(state.x), Math.floor(state.y + 0.1), Math.floor(state.z));
  const waistSid = store.getBlock(Math.floor(state.x), Math.floor(state.y + 0.9), Math.floor(state.z));
  state.inWater = registry.isFluid(feetSid) || registry.isFluid(waistSid);

  // Convert local movement input (forward = -Z at yaw=0 or +Z matching yaw)
  const yawRad = (state.yawDeg * Math.PI) / 180;
  const sinY = Math.sin(yawRad);
  const cosY = Math.cos(yawRad);
  let mx = input.moveX;
  let mz = input.moveZ;
  const mag = Math.hypot(mx, mz);
  if (mag > 1) {
    mx /= mag;
    mz /= mag;
  }
  const worldDirX = mx * cosY + mz * sinY;
  const worldDirZ = -mx * sinY + mz * cosY;

  if (state.flying) {
    state.vx = worldDirX * JAVA_FLY_SPEED * (state.sprinting ? 1.5 : 1);
    state.vz = worldDirZ * JAVA_FLY_SPEED * (state.sprinting ? 1.5 : 1);
    state.vy = (input.jump ? JAVA_FLY_SPEED : 0) - (input.sneak ? JAVA_FLY_SPEED : 0);
    state.onGround = false;
  } else if (state.inWater) {
    // Water swim physics
    state.vx += worldDirX * 0.04;
    state.vz += worldDirZ * 0.04;
    state.vx *= 0.8;
    state.vz *= 0.8;
    state.vy *= 0.8;
    state.vy -= 0.02;
    if (input.jump) state.vy = Math.min(0.18, state.vy + 0.06);
    state.fallDistance = 0;
  } else {
    // Additive Java acceleration + slipperiness/drag
    const slip = state.onGround ? getSlipperiness(store, registry, state.x, state.y, state.z) : 1.0;
    const drag = state.onGround ? slip * JAVA_AIR_DRAG_XZ : JAVA_AIR_DRAG_XZ;
    const speedMult = state.sneaking ? JAVA_SNEAK_MULT : state.sprinting ? JAVA_SPRINT_MULT : 1.0;
    const accel = state.onGround
      ? JAVA_WALK_ACCEL * speedMult * (0.16277136 / (slip * slip * slip))
      : 0.02 * speedMult;

    state.vx += worldDirX * accel;
    state.vz += worldDirZ * accel;

    // Strictly NO coyote time
    if (input.jump && state.onGround) {
      state.vy = JAVA_JUMP_IMPULSE;
      state.onGround = false;
    }

    // Gravity and vertical air drag are applied AFTER Y movement (Java order).
    void drag;
  }

  const wasOnGround = state.onGround;
  const startY = state.y;

  // --- Strict Y -> X -> Z collision resolution ---
  const hitY = moveAxis(store, registry, state, 1, state.vy, height);
  const fallingDown = state.vy <= 0;
  const groundedAtZero =
    Math.abs(state.vy) < 1e-9 && hasSupportBelow(store, registry, state.x, state.y, state.z);
  state.onGround = !state.flying && ((hitY && fallingDown) || groundedAtZero);

  // Sneak-edge ledge clamping on ground
  const preX = state.x;
  const preZ = state.z;
  const savedVx = state.vx;
  const savedVz = state.vz;

  let dx = state.vx;
  let dz = state.vz;
  if (state.sneaking && wasOnGround && !state.flying && !state.inWater) {
    if (!hasSupportBelow(store, registry, state.x + dx, state.y, state.z)) {
      dx = 0;
      state.vx = 0;
    }
    if (!hasSupportBelow(store, registry, state.x + dx, state.y, state.z + dz)) {
      dz = 0;
      state.vz = 0;
    }
  }

  const hitX = moveAxis(store, registry, state, 0, dx, height);
  const hitZ = moveAxis(store, registry, state, 2, dz, height);

  // Auto step-up on horizontal collision when grounded
  if ((hitX || hitZ) && wasOnGround && !state.flying && !state.inWater) {
    const raisedY = state.y + JAVA_STEP_HEIGHT;
    if (!overlapsSolid(store, registry, preX, raisedY, preZ, height)) {
      const test: PlayerRuntimeState = { ...state, x: preX, y: raisedY, z: preZ, vx: savedVx, vz: savedVz };
      const hx2 = moveAxis(store, registry, test, 0, savedVx, height);
      const hz2 = moveAxis(store, registry, test, 2, savedVz, height);
      if (!hx2 && !hz2) {
        moveAxis(store, registry, test, 1, -JAVA_STEP_HEIGHT, height);
        state.x = test.x;
        state.y = test.y;
        state.z = test.z;
        state.vx = savedVx;
        state.vz = savedVz;
      }
    }
  }

  // Post-move gravity + drag (Java order: exact ~1.2522 block jump height)
  if (!state.flying && !state.inWater) {
    if (hitY && state.vy === 0) {
      state.vy = 0;
    } else {
      state.vy = (state.vy + JAVA_GRAVITY_PER_TICK) * JAVA_AIR_DRAG_Y;
    }
  }
  if (!state.flying && !state.inWater) {
    const slip = wasOnGround ? getSlipperiness(store, registry, state.x, state.y, state.z) : 1.0;
    const drag = wasOnGround ? slip * JAVA_AIR_DRAG_XZ : JAVA_AIR_DRAG_XZ;
    state.vx *= drag;
    state.vz *= drag;
    if (Math.abs(state.vx) < 0.003) state.vx = 0;
    if (Math.abs(state.vz) < 0.003) state.vz = 0;
  }

  // Fall distance & damage
  let fallDamage = 0;
  const landed = !wasOnGround && state.onGround;
  if (state.y < startY && !state.flying && !state.inWater) {
    state.fallDistance += startY - state.y;
  }
  if (landed) {
    if (!options.creative && state.fallDistance > 3) {
      fallDamage = Math.floor(state.fallDistance - 3);
      state.health = Math.max(0, state.health - fallDamage);
    }
    state.fallDistance = 0;
  }

  // Void guard relative to world minY (fixes hardcoded y < -20 bug)
  const voidDamage = state.y < store.minY - 64;
  if (voidDamage) {
    state.x = 0;
    state.y = 8;
    state.z = 0;
    state.vx = 0;
    state.vy = 0;
    state.vz = 0;
    state.fallDistance = 0;
  }

  return { landed, fallDamage, voidDamage };
}
