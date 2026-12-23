import { applyEasing } from "./easing.js";
import {
  computeCameraMatrices,
  mat4FromEulerYXZ,
  mat4Multiply,
  mat4TransformPoint,
  mat4Translation,
  vec3Clone,
  vec3Lerp,
} from "./math.js";
import type {
  EvaluatedCamera,
  EvaluatedPart,
  EvaluatedScene,
  RigPartDef,
  RigPartId,
  Scene,
  Vec3,
  Vec3TrackTargetPath,
} from "./types.js";
import { validateScene } from "./validate.js";

const ZERO_VEC3: Vec3 = [0, 0, 0];

const RIG_EVAL_ORDER: readonly RigPartId[] = [
  "root",
  "torso",
  "head",
  "leftArm",
  "rightArm",
  "leftLeg",
  "rightLeg",
];

function sampleVec3Track(
  scene: Scene,
  targetPath: Vec3TrackTargetPath,
  frame: number,
  fallback: Vec3
): Vec3 {
  const track = scene.tracks.find(
    (t): t is Extract<typeof t, { valueType: "vec3" }> =>
      t.targetPath === targetPath && t.valueType === "vec3"
  );
  if (track === undefined || track.keyframes.length === 0) {
    return vec3Clone(fallback);
  }

  const first = track.keyframes[0];
  if (first === undefined) {
    return vec3Clone(fallback);
  }
  if (frame <= first.frame || track.keyframes.length === 1) {
    return vec3Clone(first.value);
  }

  const last = track.keyframes[track.keyframes.length - 1];
  if (last === undefined || frame >= last.frame) {
    return vec3Clone((last ?? first).value);
  }

  for (let i = 0; i < track.keyframes.length - 1; i++) {
    const k0 = track.keyframes[i];
    const k1 = track.keyframes[i + 1];
    if (k0 === undefined || k1 === undefined) {
      continue;
    }
    if (frame >= k0.frame && frame <= k1.frame) {
      const span = k1.frame - k0.frame;
      if (span <= 0) {
        return vec3Clone(k0.value);
      }
      const u = (frame - k0.frame) / span;
      const eased = applyEasing(k0.easing, u);
      return vec3Lerp(k0.value, k1.value, eased);
    }
  }

  return vec3Clone(last.value);
}

function sampleNumberTrack(
  scene: Scene,
  frame: number,
  fallback: number
): number {
  const track = scene.tracks.find(
    (t): t is Extract<typeof t, { valueType: "number" }> =>
      t.targetPath === "camera.fov" && t.valueType === "number"
  );
  if (track === undefined || track.keyframes.length === 0) {
    return fallback;
  }

  const first = track.keyframes[0];
  if (first === undefined) {
    return fallback;
  }
  if (frame <= first.frame || track.keyframes.length === 1) {
    return first.value;
  }

  const last = track.keyframes[track.keyframes.length - 1];
  if (last === undefined || frame >= last.frame) {
    return (last ?? first).value;
  }

  for (let i = 0; i < track.keyframes.length - 1; i++) {
    const k0 = track.keyframes[i];
    const k1 = track.keyframes[i + 1];
    if (k0 === undefined || k1 === undefined) {
      continue;
    }
    if (frame >= k0.frame && frame <= k1.frame) {
      const span = k1.frame - k0.frame;
      if (span <= 0) {
        return k0.value;
      }
      const u = (frame - k0.frame) / span;
      const eased = applyEasing(k0.easing, u);
      return k0.value + (k1.value - k0.value) * eased;
    }
  }

  return last.value;
}

function getPartRotTrackPath(partId: RigPartId): Vec3TrackTargetPath {
  return `steve.${partId}.rot`;
}

/**
 * Deterministically evaluates a validated Scene at any finite `frame`
 * (including fractional frames for smooth scrubbing).
 *
 * Throws if `frame` is non-finite, `scene` fails validation, or evaluated
 * camera `pos` and `target` coincide at `frame`.
 */
export function evaluateScene(scene: Scene, frame: number): EvaluatedScene {
  if (typeof frame !== "number" || !Number.isFinite(frame)) {
    throw new Error(`Invalid evaluation frame: expected finite number, got ${String(frame)}.`);
  }

  const validation = validateScene(scene);
  if (!validation.valid) {
    const summary = validation.issues
      .map((i) => `${i.path || "<root>"}: ${i.message}`)
      .join("; ");
    throw new Error(`Cannot evaluate invalid scene: ${summary}`);
  }

  return evaluateSceneBody(scene, frame);
}

/**
 * Fast path for scenes already known to satisfy `validateScene` (e.g. loaded
 * scenes, output of `applyOp`, or a renderer scene validated once in `setScene`).
 *
 * Skips schema validation, which otherwise dominates per-frame rendering cost.
 * Still throws if `frame` is non-finite or camera `pos`/`target` coincide.
 * Callers with untrusted input must use `evaluateScene` instead.
 */
export function evaluateValidatedScene(scene: Scene, frame: number): EvaluatedScene {
  if (typeof frame !== "number" || !Number.isFinite(frame)) {
    throw new Error(`Invalid evaluation frame: expected finite number, got ${String(frame)}.`);
  }
  return evaluateSceneBody(scene, frame);
}

function evaluateSceneBody(scene: Scene, frame: number): EvaluatedScene {
  const partDefById = new Map<RigPartId, RigPartDef>();
  for (const part of scene.rig.parts) {
    partDefById.set(part.id, part);
  }

  const rootOffset = sampleVec3Track(scene, "steve.root.pos", frame, ZERO_VEC3);
  const evaluatedParts = {} as Record<RigPartId, EvaluatedPart>;

  for (const partId of RIG_EVAL_ORDER) {
    const def = partDefById.get(partId);
    if (def === undefined) {
      throw new Error(`Missing rig part definition for "${partId}".`);
    }

    const localRotationDeg = sampleVec3Track(
      scene,
      getPartRotTrackPath(partId),
      frame,
      ZERO_VEC3
    );

    const localPosition: Vec3 =
      partId === "root"
        ? [
            def.pivot[0] + rootOffset[0],
            def.pivot[1] + rootOffset[1],
            def.pivot[2] + rootOffset[2],
          ]
        : vec3Clone(def.pivot);

    const localMatrix = mat4Multiply(
      mat4Translation(localPosition),
      mat4FromEulerYXZ(localRotationDeg)
    );

    const pivotWorldMatrix =
      def.parentId === null
        ? localMatrix
        : mat4Multiply(evaluatedParts[def.parentId].pivotWorldMatrix, localMatrix);

    const meshWorldMatrix = mat4Multiply(
      pivotWorldMatrix,
      mat4Translation(def.meshOffset)
    );

    const pivotWorldPosition = mat4TransformPoint(pivotWorldMatrix, ZERO_VEC3);
    const meshWorldPosition = mat4TransformPoint(meshWorldMatrix, ZERO_VEC3);

    evaluatedParts[partId] = {
      id: def.id,
      parentId: def.parentId,
      localPosition,
      localRotationDeg,
      pivotWorldMatrix,
      meshWorldMatrix,
      pivotWorldPosition,
      meshWorldPosition,
      size: vec3Clone(def.size),
      pivot: vec3Clone(def.pivot),
      meshOffset: vec3Clone(def.meshOffset),
    };
  }

  const camPos = sampleVec3Track(scene, "camera.pos", frame, scene.camera.pos);
  const camTarget = sampleVec3Track(
    scene,
    "camera.target",
    frame,
    scene.camera.target
  );
  const camFov = sampleNumberTrack(scene, frame, scene.camera.fov);
  const camMatrices = computeCameraMatrices(camPos, camTarget);

  const camera: EvaluatedCamera = {
    pos: camPos,
    target: camTarget,
    fov: camFov,
    forward: camMatrices.forward,
    right: camMatrices.right,
    up: camMatrices.up,
    usedVerticalFallback: camMatrices.usedVerticalFallback,
    viewMatrix: camMatrices.viewMatrix,
    worldMatrix: camMatrices.worldMatrix,
  };

  return {
    frame,
    timeSeconds: frame / scene.meta.fps,
    rig: evaluatedParts,
    camera,
  };
}
