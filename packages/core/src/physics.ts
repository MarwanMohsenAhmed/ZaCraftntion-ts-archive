import { getBlockCollisionBoxes, type CollisionBox } from "./collisionShapes.js";
import type { BatchOp, NonBatchOperation, Scene, Vec3, Vec3TrackTargetPath } from "./types.js";

export { getBlockCollisionBoxes };
export type { CollisionBox };

/** Fixed physics simulation rate (ticks per second, matching Minecraft). */
export const PHYSICS_TICK_RATE = 20;
/** Fixed physics timestep in seconds. */
export const PHYSICS_DT = 1 / PHYSICS_TICK_RATE;
/** Vertical acceleration in blocks/second^2 while airborne. */
export const PHYSICS_GRAVITY = -32;
/** Per-tick horizontal velocity retention while airborne (no input). */
export const PHYSICS_AIR_DRAG = 0.98;
/** Per-tick horizontal velocity retention on normal ground (no input). */
export const PHYSICS_GROUND_FRICTION = 0.6;
/** Per-tick horizontal velocity retention on ice (no input). */
export const PHYSICS_ICE_FRICTION = 0.98;
/** Upward velocity applied by a ground jump. */
export const PHYSICS_JUMP_SPEED = 8.4;
/** Player collision box width (X/Z). */
export const PLAYER_WIDTH = 0.6;
/** Player collision box height (Y). */
export const PLAYER_HEIGHT = 1.8;
/** Half of PLAYER_WIDTH. */
export const PLAYER_HALF_WIDTH = 0.3;
/** Maximum auto step-up height in blocks. */
export const PHYSICS_STEP_HEIGHT = 0.6;

export const PHYSICS_WALK_SPEED = 4.317;
export const PHYSICS_SPRINT_SPEED = 5.612;
export const PHYSICS_SNEAK_SPEED = 1.3;

const COLLISION_EPS = 1e-6;
const SWEEP_MAX_STEP = 0.2;
const LAND_BOB_DURATION_SECONDS = 0.25;
const WAYPOINT_REACHED_RADIUS = 0.25;

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function finiteVec3(value: unknown, fallback: Vec3): Vec3 {
  if (!Array.isArray(value)) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  return [
    finiteNumber(value[0], fallback[0]),
    finiteNumber(value[1], fallback[1]),
    finiteNumber(value[2], fallback[2]),
  ];
}

function strippedId(blockId: string | undefined): string {
  if (blockId === undefined) {
    return "";
  }
  const idx = blockId.indexOf(":");
  return (idx === -1 ? blockId : blockId.slice(idx + 1)).toLowerCase();
}

function isWaterBlockId(blockId: string | undefined): boolean {
  const name = strippedId(blockId);
  return name === "water" || name === "flowing_water";
}

function isIceBlockId(blockId: string | undefined): boolean {
  const name = strippedId(blockId);
  return name === "ice" || name === "packed_ice" || name === "blue_ice";
}

/**
 * Read-only block world interface consumed by the physics stepper.
 *
 * `getCollisionBoxes(x, y, z)` returns block-local boxes relative to the
 * integer cell `[x, y, z]` (same convention as `getBlockCollisionBoxes`).
 */
export interface PhysicsWorld {
  getBlockId(x: number, y: number, z: number): string | undefined;
  getBlockProps?(
    x: number,
    y: number,
    z: number
  ): Readonly<Record<string, string>> | undefined;
  isWater(x: number, y: number, z: number): boolean;
  isSolidAt?(x: number, y: number, z: number): boolean;
  getFriction(x: number, y: number, z: number): number;
  getCollisionBoxes(x: number, y: number, z: number): CollisionBox[];
}

/**
 * Creates a `PhysicsWorld` from arbitrary block lookup callbacks. Missing or
 * air blocks return `undefined` from `getBlockId` and have no collision.
 */
export function createPhysicsWorldFromLookup(
  getBlockId: (x: number, y: number, z: number) => string | undefined,
  getBlockProps?: (
    x: number,
    y: number,
    z: number
  ) => Readonly<Record<string, string>> | undefined
): PhysicsWorld {
  const world: PhysicsWorld = {
    getBlockId,
    ...(getBlockProps !== undefined ? { getBlockProps } : {}),
    isWater(x: number, y: number, z: number): boolean {
      return isWaterBlockId(getBlockId(x, y, z));
    },
    isSolidAt(x: number, y: number, z: number): boolean {
      const id = getBlockId(x, y, z);
      if (id === undefined) {
        return false;
      }
      const props = getBlockProps?.(x, y, z);
      return getBlockCollisionBoxes(id, props).length > 0;
    },
    getFriction(x: number, y: number, z: number): number {
      return isIceBlockId(getBlockId(x, y, z))
        ? PHYSICS_ICE_FRICTION
        : PHYSICS_GROUND_FRICTION;
    },
    getCollisionBoxes(x: number, y: number, z: number): CollisionBox[] {
      const id = getBlockId(x, y, z);
      if (id === undefined) {
        return [];
      }
      const props = getBlockProps?.(x, y, z);
      return getBlockCollisionBoxes(id, props);
    },
  };
  return world;
}

function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

/**
 * Builds a physics world from a v1 Scene's sparse block storage. Missing
 * blocks and palette entries resolving to `minecraft:air` are empty.
 */
export function createPhysicsWorld(scene: Scene): PhysicsWorld {
  const blocks = new Map<string, { id: string; props?: Readonly<Record<string, string>> }>();
  for (const [bx, by, bz, paletteIndex] of scene.world.storage.blocks) {
    const entry = scene.world.palette[paletteIndex];
    if (entry === undefined) {
      continue;
    }
    if (entry.id === "minecraft:air" || strippedId(entry.id) === "air") {
      continue;
    }
    blocks.set(cellKey(bx, by, bz), {
      id: entry.id,
      ...(entry.props !== undefined ? { props: entry.props } : {}),
    });
  }
  return createPhysicsWorldFromLookup(
    (x, y, z) => blocks.get(cellKey(x, y, z))?.id,
    (x, y, z) => blocks.get(cellKey(x, y, z))?.props
  );
}

/**
 * Player state. `pos` is the feet center (bottom center of the
 * PLAYER_WIDTH x PLAYER_HEIGHT x PLAYER_WIDTH AABB). With the Steve v1 rig,
 * `steve.root.pos` equals `pos` so the model's feet rest at `pos.y`.
 */
export interface PlayerState {
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  inWater: boolean;
  yawDeg: number;
}

export function clonePlayerState(state: PlayerState): PlayerState {
  return {
    pos: [state.pos[0], state.pos[1], state.pos[2]],
    vel: [state.vel[0], state.vel[1], state.vel[2]],
    onGround: state.onGround,
    inWater: state.inWater,
    yawDeg: state.yawDeg,
  };
}

function sanitizePlayerState(state: PlayerState): PlayerState {
  return {
    pos: finiteVec3(state.pos, [0, 0, 0]),
    vel: finiteVec3(state.vel, [0, 0, 0]),
    onGround: state.onGround === true,
    inWater: state.inWater === true,
    yawDeg: finiteNumber(state.yawDeg, 0),
  };
}

export type PhysicsEventType =
  | "land"
  | "jump"
  | "splash"
  | "enterWater"
  | "exitWater"
  | "collision";

export interface PhysicsEvent {
  type: PhysicsEventType;
  tick: number;
  timeSeconds: number;
  pos: Vec3;
  velocity: Vec3;
  details?: string;
}

/**
 * Per-tick input. `moveX`/`moveZ` are a world-space horizontal direction
 * (normalized and clamped to magnitude <= 1 by the stepper). `jump` is the
 * jump/swim-up button: it triggers a jump only when grounded in air, and
 * swims upward while held in water. `walkSpeed`/`sprintSpeed` are optional
 * overrides used by `bakePhysicsToKeyframes`.
 */
export interface PhysicsInput {
  moveX: number;
  moveZ: number;
  jump?: boolean;
  sneak?: boolean;
  sprint?: boolean;
  walkSpeed?: number;
  sprintSpeed?: number;
}

export interface StepPhysicsResult {
  state: PlayerState;
  events: PhysicsEvent[];
}

/** Clones the state, adds `impulse` to velocity, and clears onGround for upward impulses. */
export function applyKnockback(state: PlayerState, impulse: Vec3): PlayerState {
  const next = clonePlayerState(state);
  const ix = finiteNumber(impulse?.[0], 0);
  const iy = finiteNumber(impulse?.[1], 0);
  const iz = finiteNumber(impulse?.[2], 0);
  next.vel[0] += ix;
  next.vel[1] += iy;
  next.vel[2] += iz;
  if (iy > 0) {
    next.onGround = false;
  }
  return next;
}

interface Aabb {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

interface WorldBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

function playerBounds(pos: Vec3): Aabb {
  return {
    minX: pos[0] - PLAYER_HALF_WIDTH,
    minY: pos[1],
    minZ: pos[2] - PLAYER_HALF_WIDTH,
    maxX: pos[0] + PLAYER_HALF_WIDTH,
    maxY: pos[1] + PLAYER_HEIGHT,
    maxZ: pos[2] + PLAYER_HALF_WIDTH,
  };
}

function collectOverlappingBoxes(world: PhysicsWorld, bounds: Aabb): WorldBox[] {
  const out: WorldBox[] = [];
  const x0 = Math.floor(bounds.minX - COLLISION_EPS);
  const x1 = Math.floor(bounds.maxX + COLLISION_EPS);
  const y0 = Math.floor(bounds.minY - COLLISION_EPS);
  const y1 = Math.floor(bounds.maxY + COLLISION_EPS);
  const z0 = Math.floor(bounds.minZ - COLLISION_EPS);
  const z1 = Math.floor(bounds.maxZ + COLLISION_EPS);

  for (let bx = x0; bx <= x1; bx++) {
    for (let by = y0; by <= y1; by++) {
      for (let bz = z0; bz <= z1; bz++) {
        const boxes = world.getCollisionBoxes(bx, by, bz);
        if (boxes.length === 0) {
          continue;
        }
        for (const box of boxes) {
          const bMinX = bx + box.min[0];
          const bMinY = by + box.min[1];
          const bMinZ = bz + box.min[2];
          const bMaxX = bx + box.max[0];
          const bMaxY = by + box.max[1];
          const bMaxZ = bz + box.max[2];
          if (
            bounds.maxX > bMinX + COLLISION_EPS &&
            bounds.minX < bMaxX - COLLISION_EPS &&
            bounds.maxY > bMinY + COLLISION_EPS &&
            bounds.minY < bMaxY - COLLISION_EPS &&
            bounds.maxZ > bMinZ + COLLISION_EPS &&
            bounds.minZ < bMaxZ - COLLISION_EPS
          ) {
            out.push({
              minX: bMinX,
              minY: bMinY,
              minZ: bMinZ,
              maxX: bMaxX,
              maxY: bMaxY,
              maxZ: bMaxZ,
            });
          }
        }
      }
    }
  }
  return out;
}

function overlapsSolid(world: PhysicsWorld, pos: Vec3): boolean {
  return collectOverlappingBoxes(world, playerBounds(pos)).length > 0;
}

interface AxisSweepResult {
  blocked: boolean;
  blockedNegative: boolean;
  blockedPositive: boolean;
}

/**
 * Moves `pos` along one axis by `delta` against world collision boxes,
 * sub-stepping so fast motion cannot tunnel through blocks. On collision the
 * offending axis is resolved to the contact surface, that velocity component
 * is zeroed, and movement on the axis stops for this tick.
 */
function sweepAxis(
  world: PhysicsWorld,
  pos: Vec3,
  vel: Vec3,
  axis: 0 | 1 | 2,
  delta: number
): AxisSweepResult {
  const result: AxisSweepResult = {
    blocked: false,
    blockedNegative: false,
    blockedPositive: false,
  };
  if (!Number.isFinite(delta)) {
    vel[axis] = 0;
    return result;
  }
  if (Math.abs(delta) < 1e-12) {
    return result;
  }
  const sign = delta > 0 ? 1 : -1;
  const steps = Math.max(1, Math.ceil(Math.abs(delta) / SWEEP_MAX_STEP));
  const step = delta / steps;

  for (let i = 0; i < steps; i++) {
    pos[axis] += step;
    const boxes = collectOverlappingBoxes(world, playerBounds(pos));
    if (boxes.length === 0) {
      continue;
    }

    let resolved = pos[axis];
    if (axis === 0) {
      if (sign > 0) {
        for (const b of boxes) {
          resolved = Math.min(resolved, b.minX - PLAYER_HALF_WIDTH);
        }
      } else {
        for (const b of boxes) {
          resolved = Math.max(resolved, b.maxX + PLAYER_HALF_WIDTH);
        }
      }
    } else if (axis === 1) {
      if (sign > 0) {
        for (const b of boxes) {
          resolved = Math.min(resolved, b.minY - PLAYER_HEIGHT);
        }
      } else {
        for (const b of boxes) {
          resolved = Math.max(resolved, b.maxY);
        }
      }
    } else {
      if (sign > 0) {
        for (const b of boxes) {
          resolved = Math.min(resolved, b.minZ - PLAYER_HALF_WIDTH);
        }
      } else {
        for (const b of boxes) {
          resolved = Math.max(resolved, b.maxZ + PLAYER_HALF_WIDTH);
        }
      }
    }
    pos[axis] = resolved;
    vel[axis] = 0;
    result.blocked = true;
    if (sign > 0) {
      result.blockedPositive = true;
    } else {
      result.blockedNegative = true;
    }
    break;
  }
  return result;
}

interface HorizontalResult {
  blockedX: boolean;
  blockedZ: boolean;
  collided: boolean;
}

function attemptHorizontal(
  world: PhysicsWorld,
  pos: Vec3,
  vel: Vec3,
  dx: number,
  dz: number
): HorizontalResult {
  const rx = sweepAxis(world, pos, vel, 0, dx);
  const rz = sweepAxis(world, pos, vel, 2, dz);
  return {
    blockedX: rx.blocked,
    blockedZ: rz.blocked,
    collided: rx.blocked || rz.blocked,
  };
}

/** Highest supporting surface top within `maxDrop` below `pos` overlapping the player footprint. */
function findSupportBelow(world: PhysicsWorld, pos: Vec3, maxDrop: number): number | null {
  const minX = pos[0] - PLAYER_HALF_WIDTH;
  const maxX = pos[0] + PLAYER_HALF_WIDTH;
  const minZ = pos[2] - PLAYER_HALF_WIDTH;
  const maxZ = pos[2] + PLAYER_HALF_WIDTH;
  const x0 = Math.floor(minX - COLLISION_EPS);
  const x1 = Math.floor(maxX + COLLISION_EPS);
  const z0 = Math.floor(minZ - COLLISION_EPS);
  const z1 = Math.floor(maxZ + COLLISION_EPS);
  const yTop = Math.floor(pos[1] + COLLISION_EPS);
  const yBot = Math.floor(pos[1] - maxDrop - COLLISION_EPS);

  let best: number | null = null;
  for (let by = yBot; by <= yTop; by++) {
    for (let bx = x0; bx <= x1; bx++) {
      for (let bz = z0; bz <= z1; bz++) {
        const boxes = world.getCollisionBoxes(bx, by, bz);
        for (const box of boxes) {
          const top = by + box.max[1];
          if (top > pos[1] + COLLISION_EPS || top < pos[1] - maxDrop - COLLISION_EPS) {
            continue;
          }
          const bMinX = bx + box.min[0];
          const bMaxX = bx + box.max[0];
          const bMinZ = bz + box.min[2];
          const bMaxZ = bz + box.max[2];
          if (
            maxX > bMinX + COLLISION_EPS &&
            minX < bMaxX - COLLISION_EPS &&
            maxZ > bMinZ + COLLISION_EPS &&
            minZ < bMaxZ - COLLISION_EPS
          ) {
            if (best === null || top > best) {
              best = top;
            }
          }
        }
      }
    }
  }
  return best;
}

/**
 * Attempts to step up an obstacle while moving horizontally. Tries raising the
 * player by 0.1 .. PHYSICS_STEP_HEIGHT (0.6) blocks, moving horizontally at the
 * raised height, and snapping down onto a support surface. Writes into
 * `pos`/`vel` and returns true when a step-up is accepted.
 */
function tryStepUp(
  world: PhysicsWorld,
  pos: Vec3,
  vel: Vec3,
  startPos: Vec3,
  startVel: Vec3,
  dx: number,
  dz: number
): boolean {
  for (let i = 1; i * 0.1 <= PHYSICS_STEP_HEIGHT + COLLISION_EPS; i++) {
    const raisedY = startPos[1] + i * 0.1;
    const raisedPos: Vec3 = [startPos[0], raisedY, startPos[2]];
    if (overlapsSolid(world, raisedPos)) {
      continue;
    }
    const movedPos: Vec3 = [startPos[0], raisedY, startPos[2]];
    const movedVel: Vec3 = [startVel[0], 0, startVel[2]];
    const moved = attemptHorizontal(world, movedPos, movedVel, dx, dz);
    if (moved.collided) {
      continue;
    }
    const support = findSupportBelow(world, movedPos, PHYSICS_STEP_HEIGHT + COLLISION_EPS);
    if (support === null || support <= startPos[1] + COLLISION_EPS) {
      continue;
    }
    const finalPos: Vec3 = [movedPos[0], support, movedPos[2]];
    if (overlapsSolid(world, finalPos)) {
      continue;
    }
    pos[0] = finalPos[0];
    pos[1] = finalPos[1];
    pos[2] = finalPos[2];
    vel[0] = startVel[0];
    vel[2] = startVel[2];
    return true;
  }
  return false;
}

function isPlayerInWater(world: PhysicsWorld, pos: Vec3): boolean {
  const bx = Math.floor(pos[0]);
  const bz = Math.floor(pos[2]);
  return (
    world.isWater(bx, Math.floor(pos[1] + 0.1), bz) ||
    world.isWater(bx, Math.floor(pos[1] + 0.9), bz)
  );
}

function pushEvent(
  events: PhysicsEvent[],
  type: PhysicsEventType,
  tick: number,
  pos: Vec3,
  vel: Vec3,
  details?: string
): void {
  const event: PhysicsEvent = {
    type,
    tick,
    timeSeconds: tick * PHYSICS_DT,
    pos: [pos[0], pos[1], pos[2]],
    velocity: [vel[0], vel[1], vel[2]],
  };
  if (details !== undefined) {
    event.details = details;
  }
  events.push(event);
}

/**
 * Deterministic fixed-timestep (1/20 s) player physics step with swept,
 * axis-separated AABB voxel collision, auto step-up, water, friction, and knockback.
 * Does not mutate `state`.
 */
export function stepPhysics(
  world: PhysicsWorld,
  state: PlayerState,
  input: PhysicsInput,
  tick = 0
): StepPhysicsResult {
  const events: PhysicsEvent[] = [];
  const initial = sanitizePlayerState(state);
  const pos: Vec3 = [initial.pos[0], initial.pos[1], initial.pos[2]];
  const vel: Vec3 = [initial.vel[0], initial.vel[1], initial.vel[2]];

  const wasOnGround = initial.onGround;
  const wasInWater = initial.inWater;
  const startInWater = isPlayerInWater(world, pos);
  const physicsInWater = startInWater;

  const moveX = finiteNumber(input?.moveX, 0);
  const moveZ = finiteNumber(input?.moveZ, 0);
  const jumpHeld = input?.jump === true;
  const sneak = input?.sneak === true;
  const sprint = input?.sprint === true;
  const walkSpeed = Math.max(
    0,
    finiteNumber(input?.walkSpeed, PHYSICS_WALK_SPEED)
  );
  const sprintSpeed = Math.max(
    0,
    finiteNumber(input?.sprintSpeed, PHYSICS_SPRINT_SPEED)
  );
  const maxSpeed = sneak ? PHYSICS_SNEAK_SPEED : sprint ? sprintSpeed : walkSpeed;

  // --- Horizontal velocity ---
  const moveMag = Math.hypot(moveX, moveZ);
  let dirX = 0;
  let dirZ = 0;
  if (moveMag > 1e-9 && Number.isFinite(moveMag)) {
    const scale = moveMag > 1 ? 1 / moveMag : 1;
    dirX = moveX * scale;
    dirZ = moveZ * scale;
  }
  const hasInput = dirX !== 0 || dirZ !== 0;
  const groundFriction = wasOnGround
    ? world.getFriction(
        Math.floor(pos[0]),
        Math.floor(pos[1] - 0.001),
        Math.floor(pos[2])
      )
    : PHYSICS_AIR_DRAG;

  if (hasInput) {
    const targetX = dirX * maxSpeed;
    const targetZ = dirZ * maxSpeed;
    if (physicsInWater) {
      vel[0] += (targetX * 0.5 - vel[0]) * 0.2;
      vel[2] += (targetZ * 0.5 - vel[2]) * 0.2;
    } else {
      const alpha = wasOnGround ? 1 - groundFriction : 1 - PHYSICS_AIR_DRAG;
      vel[0] += (targetX - vel[0]) * alpha;
      vel[2] += (targetZ - vel[2]) * alpha;
    }
  } else if (physicsInWater) {
    vel[0] *= 0.8;
    vel[2] *= 0.8;
  } else if (wasOnGround) {
    vel[0] *= groundFriction;
    vel[2] *= groundFriction;
  } else {
    vel[0] *= PHYSICS_AIR_DRAG;
    vel[2] *= PHYSICS_AIR_DRAG;
  }

  // --- Vertical velocity ---
  let jumped = false;
  if (physicsInWater) {
    vel[1] *= 0.8;
    vel[1] += -8 * PHYSICS_DT;
    if (jumpHeld) {
      vel[1] = Math.min(3, vel[1] + 0.8);
    }
    vel[1] = Math.max(-3, Math.min(3, vel[1]));
  } else if (jumpHeld && wasOnGround) {
    vel[1] = PHYSICS_JUMP_SPEED;
    jumped = true;
  } else {
    vel[1] += PHYSICS_GRAVITY * PHYSICS_DT;
    if (vel[1] < -78) {
      vel[1] = -78;
    }
  }
  // Downward speed used for splash detection: grounded walkers have no fall speed.
  const entryDownwardSpeed = wasOnGround && !jumped ? 0 : vel[1];

  // --- Horizontal movement with collision + auto step-up ---
  const dx = vel[0] * PHYSICS_DT;
  const dz = vel[2] * PHYSICS_DT;
  const startPos: Vec3 = [pos[0], pos[1], pos[2]];
  const startVel: Vec3 = [vel[0], vel[1], vel[2]];
  let horizontal = attemptHorizontal(world, pos, vel, dx, dz);
  let steppedUp = false;
  if (
    horizontal.collided &&
    wasOnGround &&
    !physicsInWater &&
    !jumped &&
    (dx !== 0 || dz !== 0)
  ) {
    if (tryStepUp(world, pos, vel, startPos, startVel, dx, dz)) {
      steppedUp = true;
      horizontal = { blockedX: false, blockedZ: false, collided: false };
    }
  }
  const horizontalBlocked = !steppedUp && horizontal.collided;

  // --- Vertical movement ---
  const dy = vel[1] * PHYSICS_DT;
  let onGround = wasOnGround;
  let yResult: AxisSweepResult = {
    blocked: false,
    blockedNegative: false,
    blockedPositive: false,
  };
  if (dy !== 0) {
    yResult = sweepAxis(world, pos, vel, 1, dy);
  }
  if (yResult.blockedNegative) {
    onGround = true;
  } else if (yResult.blockedPositive || dy > 0) {
    onGround = false;
  } else if (dy < 0) {
    onGround = false;
  }
  const landed = !wasOnGround && onGround;

  const finalInWater = isPlayerInWater(world, pos);

  // --- Finite guard ---
  if (
    !Number.isFinite(pos[0]) ||
    !Number.isFinite(pos[1]) ||
    !Number.isFinite(pos[2]) ||
    !Number.isFinite(vel[0]) ||
    !Number.isFinite(vel[1]) ||
    !Number.isFinite(vel[2])
  ) {
    pos[0] = initial.pos[0];
    pos[1] = initial.pos[1];
    pos[2] = initial.pos[2];
    vel[0] = 0;
    vel[1] = 0;
    vel[2] = 0;
    onGround = false;
  }

  // --- Events ---
  if (jumped) {
    pushEvent(events, "jump", tick, pos, vel);
  }
  if (horizontalBlocked) {
    const details =
      horizontal.blockedX && horizontal.blockedZ
        ? "x,z"
        : horizontal.blockedX
          ? "x"
          : "z";
    pushEvent(events, "collision", tick, pos, vel, details);
  }
  if (yResult.blockedPositive) {
    pushEvent(events, "collision", tick, pos, vel, "y");
  }
  if (!wasInWater && (startInWater || finalInWater)) {
    pushEvent(events, "enterWater", tick, pos, vel);
    if (entryDownwardSpeed < -1) {
      pushEvent(events, "splash", tick, pos, vel);
    }
  } else if (wasInWater && !finalInWater) {
    pushEvent(events, "exitWater", tick, pos, vel);
  }
  if (landed) {
    pushEvent(events, "land", tick, pos, vel);
  }

  const nextState: PlayerState = {
    pos: [pos[0], pos[1], pos[2]],
    vel: [vel[0], vel[1], vel[2]],
    onGround,
    inWater: finalInWater,
    yawDeg: initial.yawDeg,
  };
  return { state: nextState, events };
}

// ---------------------------------------------------------------------------
// Bake to keyframes
// ---------------------------------------------------------------------------

/**
 * Movement/input span for `bakePhysicsToKeyframes`. Applies on ticks where
 * `fromTick <= tick <= toTick` (inclusive); an omitted `toTick` runs through
 * the final simulated tick. Later spans override earlier spans per field.
 */
export interface PhysicsInputSpan {
  fromTick: number;
  toTick?: number;
  moveX?: number;
  moveZ?: number;
  jump?: boolean;
  sprint?: boolean;
  sneak?: boolean;
  yawDeg?: number;
}

export interface PhysicsKnockback {
  tick: number;
  impulse: Vec3;
}

export interface PhysicsBakeInput {
  scene: Scene;
  startPos: Vec3;
  startVelocity?: Vec3;
  startYawDeg?: number;
  /** First scene frame to key; defaults to 0. */
  startFrame?: number;
  /**
   * Simulation length in 20 TPS ticks. Defaults to the number of ticks
   * remaining in the scene from `startFrame`.
   */
  durationTicks?: number;
  inputs?: PhysicsInputSpan[];
  /** When non-empty, world-space walk targets (x/z used); movement is derived per tick. */
  waypoints?: Vec3[];
  /** Ticks on which `jump` is true (jump edge / one-tick press). */
  jumpTicks?: number[];
  /** Impulses applied at the start of the matching tick, once each. */
  knockback?: PhysicsKnockback[];
  /** Movement speed used for waypoint steering and walking; default 4.317. */
  walkSpeed?: number;
  /** Movement speed used when sprinting; default 5.612. */
  sprintSpeed?: number;
  /** Optional override world; defaults to `createPhysicsWorld(scene)`. */
  world?: PhysicsWorld;
}

export interface PhysicsSample {
  frame: number;
  state: PlayerState;
}

export interface PhysicsBakeResult {
  batchOp: BatchOp;
  ops: NonBatchOperation[];
  samples: PhysicsSample[];
  events: PhysicsEvent[];
  durationTicks: number;
}

interface SimRecord {
  state: PlayerState;
  walkPhase: number;
}

interface PoseValues {
  torso: Vec3;
  head: Vec3;
  leftArm: Vec3;
  rightArm: Vec3;
  leftLeg: Vec3;
  rightLeg: Vec3;
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function computeAnimationPose(
  state: PlayerState,
  walkPhase: number,
  sampleTimeSeconds: number,
  events: readonly PhysicsEvent[]
): PoseValues {
  const horizontalSpeed = Math.hypot(state.vel[0], state.vel[2]);
  const moveAmount = Math.min(1.25, horizontalSpeed / PHYSICS_WALK_SPEED);
  const legAmp = 34 * moveAmount;
  const armAmp = legAmp * 0.7;
  const swing = Math.sin(walkPhase);

  let leftArmX = -armAmp * swing;
  let rightArmX = armAmp * swing;
  let leftLegX = legAmp * swing;
  let rightLegX = -legAmp * swing;
  let torsoX = moveAmount * 3;
  let headX = 0;

  if (!state.onGround && !state.inWater) {
    // Jump / airborne pose: limbs tucked, subtle residual swing.
    leftLegX = -26 + legAmp * 0.2 * swing;
    rightLegX = 20 - legAmp * 0.2 * swing;
    leftArmX = -110 + armAmp * 0.2 * swing;
    rightArmX = -110 - armAmp * 0.2 * swing;
    torsoX = 6;
    headX = -4;
  }

  // Landing squash/bob: brief decaying bend after the most recent land event.
  // A land event at tick k is reached by the state at time (k + 1) * dt.
  let latestLandTime = -Infinity;
  for (const event of events) {
    if (event.type !== "land") {
      continue;
    }
    const effectStart = event.timeSeconds + PHYSICS_DT;
    if (effectStart <= sampleTimeSeconds + COLLISION_EPS && effectStart > latestLandTime) {
      latestLandTime = effectStart;
    }
  }
  if (latestLandTime > -Infinity) {
    const since = sampleTimeSeconds - latestLandTime;
    if (since >= 0 && since <= LAND_BOB_DURATION_SECONDS) {
      const intensity = 1 - since / LAND_BOB_DURATION_SECONDS;
      leftLegX -= 16 * intensity;
      rightLegX -= 16 * intensity;
      torsoX += 10 * intensity;
      headX += 6 * intensity;
    }
  }

  return {
    torso: [torsoX, 0, 0],
    head: [headX, 0, 0],
    leftArm: [leftArmX, 0, 0],
    rightArm: [rightArmX, 0, 0],
    leftLeg: [leftLegX, 0, 0],
    rightLeg: [rightLegX, 0, 0],
  };
}

function makeVecKf(
  frame: number,
  targetPath: Vec3TrackTargetPath,
  value: Vec3
): NonBatchOperation {
  return {
    type: "kf.set",
    targetPath,
    frame,
    value: [value[0], value[1], value[2]],
    easing: "linear",
  };
}

/**
 * Simulates the player at fixed 20 TPS deterministically and bakes the motion
 * into `steve.root.pos`, `steve.root.rot`, and limb/torso/head rotation
 * keyframes at the scene's FPS.
 *
 * - Root position is the simulated feet position (`steve.root.pos`).
 * - Root rotation yaw is `[0, yawDeg, 0]`.
 * - Walking swing scales with horizontal speed; airborne frames use a tucked
 *   jump pose; frames shortly after a `land` event add a decaying squash/bob.
 * - Sampling uses linear interpolation between tick states, so tick-aligned
 *   frames reproduce the simulated state exactly.
 */
export function bakePhysicsToKeyframes(input: PhysicsBakeInput): PhysicsBakeResult {
  const scene = input.scene;
  const fps = Math.max(1, scene.meta.fps);
  const durationFrames = scene.meta.durationFrames;
  const startFrame = Math.min(
    durationFrames,
    Math.max(0, Math.round(finiteNumber(input.startFrame, 0)))
  );
  const defaultTicks = Math.max(
    1,
    Math.round(((durationFrames - startFrame) / fps) * PHYSICS_TICK_RATE)
  );
  const durationTicks = Math.max(
    0,
    Math.floor(finiteNumber(input.durationTicks, defaultTicks))
  );
  const world = input.world ?? createPhysicsWorld(scene);
  const walkSpeed = Math.max(0, finiteNumber(input.walkSpeed, PHYSICS_WALK_SPEED));
  const sprintSpeed = Math.max(
    0,
    finiteNumber(input.sprintSpeed, PHYSICS_SPRINT_SPEED)
  );
  const startPos = finiteVec3(input.startPos, [0, 0, 0]);
  const startVel = finiteVec3(input.startVelocity, [0, 0, 0]);
  const startYawDeg = finiteNumber(input.startYawDeg, 0);

  const initialSupport = findSupportBelow(world, startPos, 0.05);
  const initialState: PlayerState = {
    pos: [startPos[0], startPos[1], startPos[2]],
    vel: [startVel[0], startVel[1], startVel[2]],
    onGround: initialSupport !== null && Math.abs(initialSupport - startPos[1]) <= 0.02,
    inWater: isPlayerInWater(world, startPos),
    yawDeg: startYawDeg,
  };

  const spans = input.inputs ?? [];
  const jumpSet = new Set<number>();
  for (const jt of input.jumpTicks ?? []) {
    if (Number.isFinite(jt)) {
      jumpSet.add(Math.round(jt));
    }
  }
  const knockbacks = input.knockback ?? [];
  const waypoints = input.waypoints ?? [];
  let waypointIndex = 0;

  const records: SimRecord[] = [{ state: clonePlayerState(initialState), walkPhase: 0 }];
  const allEvents: PhysicsEvent[] = [];
  let current = clonePlayerState(initialState);
  let walkPhase = 0;

  for (let tick = 0; tick < durationTicks; tick++) {
    const tickState = clonePlayerState(current);
    const tickInput: PhysicsInput = {
      moveX: 0,
      moveZ: 0,
      walkSpeed,
      sprintSpeed,
    };
    let spanJump = false;
    let spanSprint = false;
    let spanSneak = false;
    let tickYaw = tickState.yawDeg;

    for (const span of spans) {
      if (tick < span.fromTick) {
        continue;
      }
      if (span.toTick !== undefined && tick > span.toTick) {
        continue;
      }
      if (span.moveX !== undefined) {
        tickInput.moveX = finiteNumber(span.moveX, 0);
      }
      if (span.moveZ !== undefined) {
        tickInput.moveZ = finiteNumber(span.moveZ, 0);
      }
      if (span.jump !== undefined) {
        spanJump = span.jump;
      }
      if (span.sprint !== undefined) {
        spanSprint = span.sprint;
      }
      if (span.sneak !== undefined) {
        spanSneak = span.sneak;
      }
      if (span.yawDeg !== undefined) {
        tickYaw = finiteNumber(span.yawDeg, tickState.yawDeg);
      }
    }

    if (waypoints.length > 0) {
      while (waypointIndex < waypoints.length) {
        const wp = waypoints[waypointIndex];
        if (wp === undefined) {
          waypointIndex++;
          continue;
        }
        const dx = wp[0] - tickState.pos[0];
        const dz = wp[2] - tickState.pos[2];
        const dist = Math.hypot(dx, dz);
        if (dist <= WAYPOINT_REACHED_RADIUS) {
          waypointIndex++;
          continue;
        }
        tickInput.moveX = dx / dist;
        tickInput.moveZ = dz / dist;
        break;
      }
      if (waypointIndex >= waypoints.length) {
        tickInput.moveX = 0;
        tickInput.moveZ = 0;
      }
    }

    tickInput.sprint = spanSprint;
    tickInput.sneak = spanSneak;
    tickInput.jump = spanJump || jumpSet.has(tick);
    tickState.yawDeg = tickYaw;

    let stepped = tickState;
    for (const kb of knockbacks) {
      if (Math.round(kb.tick) === tick) {
        stepped = applyKnockback(stepped, kb.impulse);
      }
    }

    const { state: nextState, events } = stepPhysics(world, stepped, tickInput, tick);
    current = nextState;
    walkPhase += Math.hypot(nextState.vel[0], nextState.vel[2]) * PHYSICS_DT * 2.4;
    for (const event of events) {
      allEvents.push(event);
    }
    records.push({ state: clonePlayerState(nextState), walkPhase });
  }

  // --- Sample frames at scene FPS ---
  const endFrame = Math.min(
    durationFrames,
    startFrame + Math.round((durationTicks / PHYSICS_TICK_RATE) * fps)
  );
  const samples: PhysicsSample[] = [];
  const ops: NonBatchOperation[] = [];

  for (let frame = startFrame; frame <= endFrame; frame++) {
    const timeSeconds = (frame - startFrame) / fps;
    const tickPos = ((frame - startFrame) * PHYSICS_TICK_RATE) / fps;
    const withinTicks = tickPos <= 0 ? 0 : tickPos >= durationTicks ? durationTicks : tickPos;
    const rounded = Math.round(withinTicks);
    let sampledState: PlayerState;
    let sampledPhase: number;

    if (Math.abs(withinTicks - rounded) < 1e-9) {
      const rec = records[rounded];
      if (rec === undefined) {
        continue;
      }
      sampledState = clonePlayerState(rec.state);
      sampledPhase = rec.walkPhase;
    } else {
      const i0 = Math.floor(withinTicks);
      const i1 = Math.min(i0 + 1, durationTicks);
      const alpha = withinTicks - i0;
      const r0 = records[i0];
      const r1 = records[i1];
      if (r0 === undefined || r1 === undefined) {
        continue;
      }
      const s0 = r0.state;
      const s1 = r1.state;
      sampledState = {
        pos: lerpVec3(s0.pos, s1.pos, alpha),
        vel: lerpVec3(s0.vel, s1.vel, alpha),
        onGround: s0.onGround,
        inWater: s0.inWater,
        yawDeg: s0.yawDeg + (s1.yawDeg - s0.yawDeg) * alpha,
      };
      sampledPhase = r0.walkPhase + (r1.walkPhase - r0.walkPhase) * alpha;
    }

    samples.push({ frame, state: clonePlayerState(sampledState) });

    const pose = computeAnimationPose(sampledState, sampledPhase, timeSeconds, allEvents);
    ops.push(
      makeVecKf(frame, "steve.root.pos", [
        sampledState.pos[0],
        sampledState.pos[1],
        sampledState.pos[2],
      ])
    );
    ops.push(makeVecKf(frame, "steve.root.rot", [0, sampledState.yawDeg, 0]));
    ops.push(makeVecKf(frame, "steve.torso.rot", pose.torso));
    ops.push(makeVecKf(frame, "steve.head.rot", pose.head));
    ops.push(makeVecKf(frame, "steve.leftArm.rot", pose.leftArm));
    ops.push(makeVecKf(frame, "steve.rightArm.rot", pose.rightArm));
    ops.push(makeVecKf(frame, "steve.leftLeg.rot", pose.leftLeg));
    ops.push(makeVecKf(frame, "steve.rightLeg.rot", pose.rightLeg));
  }

  const batchOp: BatchOp = { type: "batch", ops };
  return {
    batchOp,
    ops,
    samples,
    events: allEvents,
    durationTicks,
  };
}
