// packages/renderer-three/src/picking.ts
// Pure, non-WebGL picking, face-normal snapping, click-vs-drag threshold,
// and Steve part -> TrackTargetPath mapping helpers.

import type { RigPartId, TrackTargetPath, Vec3 } from "@minecraft-animation-engine/core";

export type SteveBodyPartId = Exclude<RigPartId, "root">;

export interface BlockInstanceEntry {
  pos: Vec3;
  blockId: string;
  props?: Readonly<Record<string, string>>;
}

export interface BlockPickHit {
  kind: "block";
  instanceId: number;
  blockPos: Vec3;
  adjacentPos: Vec3;
  faceNormal: Vec3;
  blockId: string;
  props?: Readonly<Record<string, string>>;
}

export interface StevePickHit {
  kind: "steve";
  partId: SteveBodyPartId;
  targetPaths: readonly TrackTargetPath[];
}

export type PickResult = BlockPickHit | StevePickHit | null;

export type EditorSelection =
  | {
      kind: "block";
      pos: Vec3;
      blockId: string;
      props?: Readonly<Record<string, string>>;
    }
  | { kind: "steve"; partId: RigPartId }
  | { kind: "camera" }
  | null;

const STEVE_BODY_PART_IDS: ReadonlySet<string> = new Set<SteveBodyPartId>([
  "torso",
  "head",
  "leftArm",
  "rightArm",
  "leftLeg",
  "rightLeg",
]);

const TARGET_PATHS_BY_PART: Readonly<Record<RigPartId, readonly TrackTargetPath[]>> = {
  root: ["steve.root.pos", "steve.root.rot"],
  torso: ["steve.torso.rot"],
  head: ["steve.head.rot"],
  leftArm: ["steve.leftArm.rot"],
  rightArm: ["steve.rightArm.rot"],
  leftLeg: ["steve.leftLeg.rot"],
  rightLeg: ["steve.rightLeg.rot"],
};

export function isSteveBodyPartId(value: unknown): value is SteveBodyPartId {
  return typeof value === "string" && STEVE_BODY_PART_IDS.has(value);
}

/**
 * Snaps an arbitrary normal vector to the dominant axis-aligned integer unit vector:
 * [±1, 0, 0], [0, ±1, 0], or [0, 0, ±1].
 */
export function snapFaceNormal(nx: number, ny: number, nz: number): Vec3 {
  const ax = Number.isFinite(nx) ? Math.abs(nx) : 0;
  const ay = Number.isFinite(ny) ? Math.abs(ny) : 0;
  const az = Number.isFinite(nz) ? Math.abs(nz) : 0;

  if (ay >= ax && ay >= az) {
    return [0, ny < 0 ? -1 : 1, 0];
  }
  if (ax >= az) {
    return [nx < 0 ? -1 : 1, 0, 0];
  }
  return [0, 0, nz < 0 ? -1 : 1];
}

/**
 * Resolves a raycast hit against a block InstancedMesh into a deterministic BlockPickHit.
 * Returns null if instanceId is out of bounds or not an integer.
 */
export function resolveBlockInstanceHit(
  entries: readonly BlockInstanceEntry[],
  instanceId: number,
  normal: Vec3,
): BlockPickHit | null {
  if (!Number.isInteger(instanceId) || instanceId < 0 || instanceId >= entries.length) {
    return null;
  }
  const entry = entries[instanceId];
  if (entry === undefined) {
    return null;
  }

  const faceNormal = snapFaceNormal(normal[0], normal[1], normal[2]);
  const blockPos: Vec3 = [entry.pos[0], entry.pos[1], entry.pos[2]];
  const adjacentPos: Vec3 = [
    blockPos[0] + faceNormal[0],
    blockPos[1] + faceNormal[1],
    blockPos[2] + faceNormal[2],
  ];

  return {
    kind: "block",
    instanceId,
    blockPos,
    adjacentPos,
    faceNormal,
    blockId: entry.blockId,
    ...(entry.props !== undefined ? { props: entry.props } : {}),
  };
}

/**
 * Returns true iff the Euclidean distance between pointer-down and pointer-up is <= maxDistancePx.
 * Used to distinguish a discrete click from an OrbitControls drag.
 */
export function isClickWithinThreshold(
  downX: number,
  downY: number,
  upX: number,
  upY: number,
  maxDistancePx = 5,
): boolean {
  if (
    !Number.isFinite(downX) ||
    !Number.isFinite(downY) ||
    !Number.isFinite(upX) ||
    !Number.isFinite(upY) ||
    !Number.isFinite(maxDistancePx) ||
    maxDistancePx < 0
  ) {
    return false;
  }
  const dx = upX - downX;
  const dy = upY - downY;
  return dx * dx + dy * dy <= maxDistancePx * maxDistancePx;
}

/**
 * Returns the canonical animation TrackTargetPath entries controlled by the given Steve rig part.
 */
export function getTargetPathsForStevePart(partId: RigPartId): readonly TrackTargetPath[] {
  return TARGET_PATHS_BY_PART[partId];
}
