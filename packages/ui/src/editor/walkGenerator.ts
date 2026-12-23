// packages/ui/src/editor/walkGenerator.ts
// Pure, deterministic auto-keyframe generator for Steve walking from point A to point B
// with an optional layered default or custom upper-body animation.
// Emits a single atomic `batch` operation compatible with frozen schemaVersion 1, Undo/Redo,
// and POST /api/ops concurrency safety.

import type {
  NonBatchOperation,
  Operation,
  Scene,
  TrackTargetPath,
  Vec3,
  Vec3TrackTargetPath,
} from "@minecraft-animation-engine/core";

export type WalkActionMode =
  | "none"
  | "wave"
  | "lookAround"
  | "carry"
  | "cheer"
  | "custom";

export interface CustomWalkActionPose {
  rightArmX: number;
  rightArmZ: number;
  leftArmX: number;
  headYaw: number;
  headPitch: number;
}

export interface WalkAnimationParams {
  from: Vec3;
  to: Vec3;
  /** Walking speed in blocks per second (e.g. 1.2 stroll, 2.2 walk, 4.5 sprint). */
  speed: number;
  /** Starting integer frame (>= 0). */
  startFrame: number;
  /** Active action layered on arms/head while walking. */
  action: WalkActionMode;
  /** Optional custom upper-body pose angles (degrees) when `action === "custom"`. */
  customPose?: CustomWalkActionPose;
  /** Distance (blocks) covered by one full left+right stride pair. Defaults to 1.2. */
  strideLength?: number;
  /** Peak leg swing angle (degrees). Defaults to 32. */
  legSwingDeg?: number;
  /** Clear existing keyframes inside [startFrame, endFrame] on affected tracks first. Defaults to true. */
  clearExistingInRange?: boolean;
}

export interface WalkAnimationSummary {
  startFrame: number;
  endFrame: number;
  distance: number;
  durationSeconds: number;
  stepCount: number;
  yawDeg: number;
  opCount: number;
  clamped: boolean;
}

export type WalkGenerationResult =
  | {
      ok: true;
      op: Operation;
      summary: WalkAnimationSummary;
    }
  | {
      ok: false;
      error: string;
    };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function isFiniteVec3(v: Vec3): boolean {
  return (
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

const AFFECTED_TRACKS: readonly Vec3TrackTargetPath[] = [
  "steve.root.pos",
  "steve.root.rot",
  "steve.head.rot",
  "steve.leftArm.rot",
  "steve.rightArm.rot",
  "steve.leftLeg.rot",
  "steve.rightLeg.rot",
];

function collectRemoveOpsInRange(
  scene: Scene,
  tracks: readonly TrackTargetPath[],
  startFrame: number,
  endFrame: number,
): NonBatchOperation[] {
  const ops: NonBatchOperation[] = [];
  const trackSet = new Set<string>(tracks);
  for (const track of scene.tracks) {
    if (!trackSet.has(track.targetPath)) continue;
    for (const kf of track.keyframes) {
      if (kf.frame >= startFrame && kf.frame <= endFrame) {
        ops.push({
          type: "kf.remove",
          targetPath: track.targetPath,
          frame: kf.frame,
        });
      }
    }
  }
  return ops;
}

function dedupeFrames(rawFrames: number[]): number[] {
  const out: number[] = [];
  for (const f of rawFrames) {
    if (out.length === 0 || out[out.length - 1] !== f) {
      out.push(f);
    }
  }
  return out;
}

/**
 * Computes all keyframes needed for Steve to walk from `params.from` to `params.to`
 * at `params.speed` blocks/second with the selected layered upper-body action.
 */
export function buildWalkAnimationOp(
  scene: Scene,
  params: WalkAnimationParams,
): WalkGenerationResult {
  const { from, to, speed, startFrame, action } = params;
  const fps = scene.meta.fps;
  const maxFrame = scene.meta.durationFrames;

  if (!isFiniteVec3(from) || !isFiniteVec3(to)) {
    return { ok: false, error: "Start and end coordinates must be finite numbers." };
  }
  if (!Number.isFinite(speed) || speed < 0.1 || speed > 50) {
    return { ok: false, error: "Speed must be between 0.1 and 50 blocks/sec." };
  }
  if (!Number.isInteger(startFrame) || startFrame < 0 || startFrame >= maxFrame) {
    return {
      ok: false,
      error: `Start frame must be an integer between 0 and ${maxFrame - 1}.`,
    };
  }

  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const distance = Math.hypot(dx, dy, dz);
  if (distance < 0.05) {
    return {
      ok: false,
      error: "Start and end points are too close — move X/Y/Z by at least 0.05 blocks.",
    };
  }

  const rawDurationSec = distance / speed;
  const rawFramesNeeded = Math.max(1, Math.round(rawDurationSec * fps));
  const clamped = startFrame + rawFramesNeeded > maxFrame;
  const endFrame = Math.min(maxFrame, startFrame + rawFramesNeeded);
  const span = endFrame - startFrame;
  if (span < 1) {
    return { ok: false, error: "Not enough frames remaining on the timeline." };
  }

  const durationSeconds = span / fps;
  const horizDist = Math.hypot(dx, dz);
  // Rig convention: Steve faces +Z at yaw 0 deg
  const yawDeg = horizDist > 1e-4 ? round1((Math.atan2(dx, dz) * 180) / Math.PI) : 0;

  const strideLength = Math.max(0.4, params.strideLength ?? 1.2);
  const legSwingDeg = Math.max(5, Math.min(75, params.legSwingDeg ?? 32));
  const armSwingDeg = round1(legSwingDeg * 0.78);
  const halfSteps = Math.max(2, Math.round(distance / (strideLength / 2)));

  const rawFrames: number[] = [];
  for (let i = 0; i <= halfSteps; i++) {
    rawFrames.push(Math.round(startFrame + (i / halfSteps) * span));
  }
  const frames = dedupeFrames(rawFrames);

  const ops: NonBatchOperation[] = [];
  if (params.clearExistingInRange !== false) {
    ops.push(...collectRemoveOpsInRange(scene, AFFECTED_TRACKS, startFrame, endFrame));
  }

  // Root travel (linear for constant walking speed without foot sliding)
  ops.push({
    type: "kf.set",
    targetPath: "steve.root.pos",
    frame: startFrame,
    value: [round3(from[0]), round3(from[1]), round3(from[2])],
    easing: "linear",
  });
  ops.push({
    type: "kf.set",
    targetPath: "steve.root.pos",
    frame: endFrame,
    value: [round3(to[0]), round3(to[1]), round3(to[2])],
    easing: "linear",
  });

  // Auto-face walking direction
  ops.push({
    type: "kf.set",
    targetPath: "steve.root.rot",
    frame: startFrame,
    value: [0, yawDeg, 0],
    easing: "linear",
  });
  ops.push({
    type: "kf.set",
    targetPath: "steve.root.rot",
    frame: endFrame,
    value: [0, yawDeg, 0],
    easing: "linear",
  });

  const custom = params.customPose ?? {
    rightArmX: -75,
    rightArmZ: 10,
    leftArmX: 0,
    headYaw: 15,
    headPitch: 0,
  };

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]!;
    const isEndpoint = i === 0 || i === frames.length - 1;
    const dir = i % 2 === 0 ? 1 : -1;

    // Legs settle cleanly to neutral [0, 0, 0] at start and stop
    const legAngle = isEndpoint ? 0 : round1(legSwingDeg * dir);
    ops.push({
      type: "kf.set",
      targetPath: "steve.leftLeg.rot",
      frame,
      value: [legAngle, 0, 0],
      easing: "easeInOut",
    });
    ops.push({
      type: "kf.set",
      targetPath: "steve.rightLeg.rot",
      frame,
      value: [-legAngle, 0, 0],
      easing: "easeInOut",
    });

    // Layered upper-body action
    switch (action) {
      case "none": {
        const armAngle = isEndpoint ? 0 : round1(armSwingDeg * dir);
        ops.push({
          type: "kf.set",
          targetPath: "steve.leftArm.rot",
          frame,
          value: [-armAngle, 0, 0],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.rightArm.rot",
          frame,
          value: [armAngle, 0, 0],
          easing: "easeInOut",
        });
        break;
      }

      case "wave": {
        const leftAngle = isEndpoint ? 0 : round1(armSwingDeg * dir);
        ops.push({
          type: "kf.set",
          targetPath: "steve.leftArm.rot",
          frame,
          value: [-leftAngle, 0, 0],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.rightArm.rot",
          frame,
          value: isEndpoint ? [0, 0, 0] : [dir > 0 ? -145 : -125, 0, dir > 0 ? 18 : -12],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.head.rot",
          frame,
          value: isEndpoint ? [0, 0, 0] : [-4, dir * 14, 0],
          easing: "easeInOut",
        });
        break;
      }

      case "lookAround": {
        const armAngle = isEndpoint ? 0 : round1(armSwingDeg * dir);
        ops.push({
          type: "kf.set",
          targetPath: "steve.leftArm.rot",
          frame,
          value: [-armAngle, 0, 0],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.rightArm.rot",
          frame,
          value: [armAngle, 0, 0],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.head.rot",
          frame,
          value: isEndpoint ? [0, 0, 0] : [-4, dir * 32, 0],
          easing: "easeInOut",
        });
        break;
      }

      case "carry": {
        const bob = isEndpoint ? 0 : dir * 4;
        ops.push({
          type: "kf.set",
          targetPath: "steve.leftArm.rot",
          frame,
          value: [-65 + bob, 0, -6],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.rightArm.rot",
          frame,
          value: [-65 - bob, 0, 6],
          easing: "easeInOut",
        });
        break;
      }

      case "cheer": {
        const bounce = isEndpoint ? 0 : dir * 12;
        ops.push({
          type: "kf.set",
          targetPath: "steve.leftArm.rot",
          frame,
          value: [-155 + bounce, 0, -16],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.rightArm.rot",
          frame,
          value: [-155 - bounce, 0, 16],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.head.rot",
          frame,
          value: isEndpoint ? [0, 0, 0] : [-10, dir * 8, 0],
          easing: "easeInOut",
        });
        break;
      }

      case "custom": {
        const swingOffset = isEndpoint ? 0 : round1(dir * 8);
        ops.push({
          type: "kf.set",
          targetPath: "steve.rightArm.rot",
          frame,
          value: isEndpoint
            ? [0, 0, 0]
            : [round1(custom.rightArmX + swingOffset), 0, round1(custom.rightArmZ)],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.leftArm.rot",
          frame,
          value: isEndpoint
            ? [0, 0, 0]
            : [round1(custom.leftArmX - swingOffset), 0, 0],
          easing: "easeInOut",
        });
        ops.push({
          type: "kf.set",
          targetPath: "steve.head.rot",
          frame,
          value: isEndpoint
            ? [0, 0, 0]
            : [round1(custom.headPitch), round1(custom.headYaw * dir), 0],
          easing: "easeInOut",
        });
        break;
      }
    }
  }

  return {
    ok: true,
    op: { type: "batch", ops },
    summary: {
      startFrame,
      endFrame,
      distance: round3(distance),
      durationSeconds: round3(durationSeconds),
      stepCount: Math.max(1, frames.length - 1),
      yawDeg,
      opCount: ops.length,
      clamped,
    },
  };
}

/**
 * Generates a single atomic `batch` operation that walks Steve across 2 or more waypoints
 * (A -> B -> C -> ...) continuously at `speed`, automatically turning at every corner.
 */
export function buildMultiSegmentWalkOp(
  scene: Scene,
  waypoints: readonly Vec3[],
  options: Omit<WalkAnimationParams, "from" | "to">,
): WalkGenerationResult {
  if (waypoints.length < 2) {
    return {
      ok: false,
      error: "Pick at least 2 waypoints (start and destination) to generate a walk path.",
    };
  }
  if (waypoints.length === 2) {
    return buildWalkAnimationOp(scene, {
      ...options,
      from: waypoints[0]!,
      to: waypoints[1]!,
    });
  }

  const maxFrame = scene.meta.durationFrames;
  const allOps: NonBatchOperation[] = [];
  const segments: Array<{
    startFrame: number;
    endFrame: number;
    yawDeg: number;
    unwrappedYawDeg: number;
  }> = [];
  let cursorFrame = options.startFrame;
  let totalDist = 0;
  let totalSteps = 0;
  let lastYaw = 0;
  let prevUnwrappedYaw = 0;
  let clamped = false;

  for (let i = 0; i < waypoints.length - 1; i++) {
    if (cursorFrame >= maxFrame) {
      clamped = true;
      break;
    }
    const seg = buildWalkAnimationOp(scene, {
      ...options,
      from: waypoints[i]!,
      to: waypoints[i + 1]!,
      startFrame: cursorFrame,
      clearExistingInRange: i === 0 ? options.clearExistingInRange : false,
    });
    if (!seg.ok) {
      return seg;
    }
    if (seg.op.type === "batch") {
      for (const op of seg.op.ops) {
        // Root yaw is merged across segments below so corners hold the current heading.
        if (op.type === "kf.set" && op.targetPath === "steve.root.rot") continue;
        allOps.push(op);
      }
    }
    const rawYaw = seg.summary.yawDeg;
    let unwrappedYawDeg = rawYaw;
    if (segments.length > 0) {
      let delta = ((rawYaw - prevUnwrappedYaw + 540) % 360 + 360) % 360 - 180;
      if (delta === -180) delta = 180;
      unwrappedYawDeg = prevUnwrappedYaw + delta;
    }
    prevUnwrappedYaw = unwrappedYawDeg;
    segments.push({
      startFrame: seg.summary.startFrame,
      endFrame: seg.summary.endFrame,
      yawDeg: rawYaw,
      unwrappedYawDeg,
    });
    totalDist += seg.summary.distance;
    totalSteps += seg.summary.stepCount;
    lastYaw = seg.summary.yawDeg;
    clamped = clamped || seg.summary.clamped;
    cursorFrame = seg.summary.endFrame;
  }

  if (allOps.length === 0 || segments.length === 0) {
    return { ok: false, error: "Not enough frames remaining on the timeline." };
  }

  // Hold each segment's heading until its corner, then turn to the next segment's
  // heading over the first frame after the corner (no early diagonal drift).
  const rotationByFrame = new Map<number, number>();
  const firstSegment = segments[0]!;
  rotationByFrame.set(firstSegment.startFrame, firstSegment.unwrappedYawDeg);
  for (let i = 0; i < segments.length - 1; i++) {
    const current = segments[i]!;
    const next = segments[i + 1]!;
    rotationByFrame.set(current.endFrame, current.unwrappedYawDeg);
    const turnFrame = Math.min(current.endFrame + 1, maxFrame);
    if (turnFrame > current.endFrame) {
      rotationByFrame.set(turnFrame, next.unwrappedYawDeg);
    }
  }
  const lastSegment = segments[segments.length - 1]!;
  rotationByFrame.set(lastSegment.endFrame, lastSegment.unwrappedYawDeg);
  for (const [frame, yawDeg] of [...rotationByFrame.entries()].sort((a, b) => a[0] - b[0])) {
    allOps.push({
      type: "kf.set",
      targetPath: "steve.root.rot",
      frame,
      value: [0, yawDeg, 0],
      easing: "linear",
    });
  }

  return {
    ok: true,
    op: { type: "batch", ops: allOps },
    summary: {
      startFrame: options.startFrame,
      endFrame: cursorFrame,
      distance: round3(totalDist),
      durationSeconds: round3((cursorFrame - options.startFrame) / scene.meta.fps),
      stepCount: totalSteps,
      yawDeg: lastYaw,
      opCount: allOps.length,
      clamped,
    },
  };
}
