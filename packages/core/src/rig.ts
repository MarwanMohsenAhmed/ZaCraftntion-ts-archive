import type { RigPartDef, RigPartId, SceneRig, Vec3 } from "./types.js";

/**
 * Canonical Steve v1 rig definition.
 *
 * Coordinate & Rig Convention:
 * - Right-handed Y-up; 16 Minecraft pixels = 1.0 unit = 1 block = 1 meter.
 * - Rest pose: Steve stands with feet touching y = 0, facing +Z, top of head at y = 2.0.
 * - `root` is a virtual origin located at the pelvis/hips (y = 0.75).
 * - `pivot` is the joint origin in parent space (e.g., shoulder joint for arms, neck for head, hip for legs).
 * - `meshOffset` is the box center offset from `pivot` in local part space, so rotating a part
 *   rotates the box around its joint pivot rather than its geometric center.
 * - Ordered topologically so every parent precedes its children.
 */
function deepFreezePart(part: RigPartDef): Readonly<RigPartDef> {
  Object.freeze(part.size);
  Object.freeze(part.pivot);
  Object.freeze(part.meshOffset);
  return Object.freeze(part);
}

export const STEVE_V1_PARTS: readonly Readonly<RigPartDef>[] = Object.freeze([
  deepFreezePart({
    id: "root",
    parentId: null,
    size: [0, 0, 0],
    pivot: [0, 0.75, 0],
    meshOffset: [0, 0, 0],
  }),
  deepFreezePart({
    id: "torso",
    parentId: "root",
    size: [0.5, 0.75, 0.25],
    pivot: [0, 0, 0],
    meshOffset: [0, 0.375, 0],
  }),
  deepFreezePart({
    id: "head",
    parentId: "torso",
    size: [0.5, 0.5, 0.5],
    pivot: [0, 0.75, 0],
    meshOffset: [0, 0.25, 0],
  }),
  deepFreezePart({
    id: "leftArm",
    parentId: "torso",
    size: [0.25, 0.75, 0.25],
    pivot: [0.375, 0.625, 0],
    meshOffset: [0, -0.25, 0],
  }),
  deepFreezePart({
    id: "rightArm",
    parentId: "torso",
    size: [0.25, 0.75, 0.25],
    pivot: [-0.375, 0.625, 0],
    meshOffset: [0, -0.25, 0],
  }),
  deepFreezePart({
    id: "leftLeg",
    parentId: "root",
    size: [0.25, 0.75, 0.25],
    pivot: [0.125, 0, 0],
    meshOffset: [0, -0.375, 0],
  }),
  deepFreezePart({
    id: "rightLeg",
    parentId: "root",
    size: [0.25, 0.75, 0.25],
    pivot: [-0.125, 0, 0],
    meshOffset: [0, -0.375, 0],
  }),
]);

export const STEVE_V1_RIG: Readonly<{
  type: "steve_v1";
  parts: readonly Readonly<RigPartDef>[];
}> = Object.freeze({
  type: "steve_v1",
  parts: STEVE_V1_PARTS,
});

function cloneVec3(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]];
}

function clonePart(part: Readonly<RigPartDef>): RigPartDef {
  return {
    id: part.id,
    parentId: part.parentId,
    size: cloneVec3(part.size),
    pivot: cloneVec3(part.pivot),
    meshOffset: cloneVec3(part.meshOffset),
  };
}

/**
 * Returns a fresh deep-cloned array of the canonical Steve v1 rig parts.
 */
export function cloneSteveV1Parts(): RigPartDef[] {
  return STEVE_V1_PARTS.map(clonePart);
}

/**
 * Returns a fresh mutable SceneRig object for Steve v1.
 */
export function createSteveV1Rig(): SceneRig {
  return {
    type: "steve_v1",
    parts: cloneSteveV1Parts(),
  };
}

/**
 * Looks up a canonical Steve v1 rig part definition by ID (returns a fresh clone).
 */
export function getSteveV1Part(id: RigPartId): RigPartDef {
  for (const part of STEVE_V1_PARTS) {
    if (part.id === id) {
      return clonePart(part);
    }
  }
  throw new Error(`Unknown Steve v1 rig part id: ${String(id)}`);
}
