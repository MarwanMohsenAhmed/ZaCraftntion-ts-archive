// packages/ui/src/editor/inverse.ts
// Pure inverse operation computation and atomic keyframe move builder.

import {
  applyOp,
  type BatchOp,
  type CameraSetDefaultOp,
  type EasingMode,
  type KfSetOp,
  type MetaSetOp,
  type NonBatchOperation,
  type Operation,
  type Scene,
  type TrackTargetPath,
  type Vec3,
  type Vec3TrackTargetPath,
} from "@minecraft-animation-engine/core";

export interface FoundBlock {
  blockId: string;
  props?: Record<string, string>;
}

export interface FoundKeyframe {
  frame: number;
  value: Vec3 | number;
  easing: EasingMode;
}

function cloneVec3(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]];
}

function cloneProps(
  props: Record<string, string> | undefined,
): Record<string, string> | undefined {
  return props !== undefined ? { ...props } : undefined;
}

function buildBlockSetOp(
  pos: Vec3,
  blockId: string,
  props?: Record<string, string>,
): NonBatchOperation {
  const clonedProps = cloneProps(props);
  return {
    type: "block.set",
    pos: cloneVec3(pos),
    blockId,
    ...(clonedProps !== undefined ? { props: clonedProps } : {}),
  };
}

export function buildKfSetOp(
  targetPath: TrackTargetPath,
  frame: number,
  value: Vec3 | number,
  easing?: EasingMode,
): KfSetOp {
  if (targetPath === "camera.fov") {
    return {
      type: "kf.set",
      targetPath: "camera.fov",
      frame,
      value: typeof value === "number" ? value : 50,
      ...(easing !== undefined ? { easing } : {}),
    };
  }

  const vecValue: Vec3 = Array.isArray(value) ? cloneVec3(value) : [0, 0, 0];
  return {
    type: "kf.set",
    targetPath: targetPath as Vec3TrackTargetPath,
    frame,
    value: vecValue,
    ...(easing !== undefined ? { easing } : {}),
  };
}

export function findBlockAt(scene: Scene, pos: Vec3): FoundBlock | null {
  const blocks = scene.world.storage.blocks;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const entry = blocks[i];
    if (entry === undefined) continue;
    const [x, y, z, paletteIndex] = entry;
    if (x === pos[0] && y === pos[1] && z === pos[2]) {
      if (paletteIndex === 0) return null;
      const paletteEntry = scene.world.palette[paletteIndex];
      if (paletteEntry === undefined || paletteEntry.id === "minecraft:air") {
        return null;
      }
      const clonedProps = cloneProps(paletteEntry.props);
      return {
        blockId: paletteEntry.id,
        ...(clonedProps !== undefined ? { props: clonedProps } : {}),
      };
    }
  }
  return null;
}

export function findKeyframeAt(
  scene: Scene,
  targetPath: TrackTargetPath,
  frame: number,
): FoundKeyframe | null {
  for (const track of scene.tracks) {
    if (track.targetPath !== targetPath) continue;
    for (const kf of track.keyframes) {
      if (kf.frame === frame) {
        const value: Vec3 | number = Array.isArray(kf.value)
          ? cloneVec3(kf.value as Vec3)
          : kf.value;
        return {
          frame: kf.frame,
          value,
          easing: kf.easing,
        };
      }
    }
    return null;
  }
  return null;
}

function computeInverseBlockFill(
  sceneBefore: Scene,
  from: Vec3,
  to: Vec3,
): Operation | null {
  const minX = Math.min(from[0], to[0]);
  const maxX = Math.max(from[0], to[0]);
  const minY = Math.min(from[1], to[1]);
  const maxY = Math.max(from[1], to[1]);
  const minZ = Math.min(from[2], to[2]);
  const maxZ = Math.max(from[2], to[2]);

  const inverseOps: NonBatchOperation[] = [];
  for (let x = minX; x <= maxX; x += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let z = minZ; z <= maxZ; z += 1) {
        const pos: Vec3 = [x, y, z];
        const prev = findBlockAt(sceneBefore, pos);
        if (prev !== null) {
          inverseOps.push(buildBlockSetOp(pos, prev.blockId, prev.props));
        } else {
          inverseOps.push({ type: "block.remove", pos });
        }
      }
    }
  }

  if (inverseOps.length === 0) return null;
  if (inverseOps.length === 1) return inverseOps[0] ?? null;
  return { type: "batch", ops: inverseOps };
}

function computeInverseNonBatch(
  sceneBefore: Scene,
  op: NonBatchOperation,
): Operation | null {
  switch (op.type) {
    case "block.set": {
      const prev = findBlockAt(sceneBefore, op.pos);
      if (prev !== null) {
        return buildBlockSetOp(op.pos, prev.blockId, prev.props);
      }
      return { type: "block.remove", pos: cloneVec3(op.pos) };
    }

    case "block.remove": {
      const prev = findBlockAt(sceneBefore, op.pos);
      if (prev !== null) {
        return buildBlockSetOp(op.pos, prev.blockId, prev.props);
      }
      return null;
    }

    case "block.fill": {
      return computeInverseBlockFill(sceneBefore, op.from, op.to);
    }

    case "kf.set": {
      const prev = findKeyframeAt(sceneBefore, op.targetPath, op.frame);
      if (prev !== null) {
        return buildKfSetOp(op.targetPath, op.frame, prev.value, prev.easing);
      }
      return { type: "kf.remove", targetPath: op.targetPath, frame: op.frame };
    }

    case "kf.remove": {
      const prev = findKeyframeAt(sceneBefore, op.targetPath, op.frame);
      if (prev !== null) {
        return buildKfSetOp(op.targetPath, op.frame, prev.value, prev.easing);
      }
      return null;
    }

    case "camera.setDefault": {
      const inverse: CameraSetDefaultOp = { type: "camera.setDefault" };
      let hasField = false;

      if (op.pos !== undefined) {
        inverse.pos = cloneVec3(sceneBefore.camera.pos);
        hasField = true;
      }
      if (op.target !== undefined) {
        inverse.target = cloneVec3(sceneBefore.camera.target);
        hasField = true;
      }
      if (op.fov !== undefined) {
        inverse.fov = sceneBefore.camera.fov;
        hasField = true;
      }

      return hasField ? inverse : null;
    }

    case "meta.set": {
      const inverse: MetaSetOp = { type: "meta.set" };
      let hasField = false;

      if (op.fps !== undefined) {
        inverse.fps = sceneBefore.meta.fps;
        hasField = true;
      }
      if (op.durationFrames !== undefined) {
        inverse.durationFrames = sceneBefore.meta.durationFrames;
        hasField = true;
      }

      return hasField ? inverse : null;
    }
  }
}

/**
 * Computes the pure inverse operation that undoes `op` relative to `sceneBefore`.
 * Returns `null` when `op` is a no-op or cannot be simulated against `sceneBefore`.
 */
export function computeInverseOp(
  sceneBefore: Scene,
  op: Operation,
): Operation | null {
  if (op.type !== "batch") {
    return computeInverseNonBatch(sceneBefore, op);
  }

  let runningScene = sceneBefore;
  const collected: NonBatchOperation[] = [];

  for (const subOp of op.ops) {
    const subInverse = computeInverseNonBatch(runningScene, subOp);
    const applied = applyOp(runningScene, subOp);
    if (!applied.ok) {
      return null;
    }
    runningScene = applied.scene;

    if (subInverse !== null) {
      if (subInverse.type === "batch") {
        collected.push(...subInverse.ops);
      } else {
        collected.push(subInverse);
      }
    }
  }

  if (collected.length === 0) return null;
  collected.reverse();

  if (collected.length === 1) return collected[0] ?? null;
  return { type: "batch", ops: collected };
}

/**
 * Builds an atomic batch operation moving a keyframe from `fromFrame` to `toFrame`
 * on `targetPath` without overwriting an existing keyframe.
 */
export function buildMoveKeyframeOp(
  scene: Scene,
  targetPath: TrackTargetPath,
  fromFrame: number,
  toFrame: number,
): { ok: true; op: BatchOp } | { ok: false; error: string } {
  if (
    !Number.isInteger(toFrame) ||
    toFrame < 0 ||
    toFrame > scene.meta.durationFrames
  ) {
    return {
      ok: false,
      error: `Target frame must be an integer between 0 and ${scene.meta.durationFrames}.`,
    };
  }

  if (fromFrame === toFrame) {
    return {
      ok: false,
      error: "Target frame must be different from the source frame.",
    };
  }

  const src = findKeyframeAt(scene, targetPath, fromFrame);
  if (src === null) {
    return {
      ok: false,
      error: `No keyframe found at frame ${fromFrame} on ${targetPath}.`,
    };
  }

  const existing = findKeyframeAt(scene, targetPath, toFrame);
  if (existing !== null) {
    return {
      ok: false,
      error: `Frame ${toFrame} already has a keyframe on ${targetPath}.`,
    };
  }

  return {
    ok: true,
    op: {
      type: "batch",
      ops: [
        { type: "kf.remove", targetPath, frame: fromFrame },
        buildKfSetOp(targetPath, toFrame, src.value, src.easing),
      ],
    },
  };
}
