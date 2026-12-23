import { vec3Clone } from "./math.js";
import { cloneProps, cloneScene, getPaletteEntryKey } from "./scene.js";
import {
  EASING_MODES,
  TRACK_TARGET_PATHS,
  type ApplyOpResult,
  type EasingMode,
  type NonBatchOperation,
  type Operation,
  type Scene,
  type TrackTargetPath,
  type Vec3,
  type Vec3TrackTargetPath,
} from "./types.js";
import {
  CAMERA_MIN_DISTANCE,
  MAX_FOV,
  MIN_FOV,
  isValidNamespacedBlockId,
  validateScene,
} from "./validate.js";

/** Maximum number of blocks permitted in a single inclusive `block.fill` operation. */
export const MAX_FILL_BLOCKS = 65_536;

const AIR_BLOCK_ID = "minecraft:air";
const VALID_EASINGS: ReadonlySet<string> = new Set<string>(EASING_MODES);
const VALID_TARGET_PATHS: ReadonlySet<string> = new Set<string>(TRACK_TARGET_PATHS);

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isInteger(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v);
}

function isIntegerVec3(v: unknown): v is Vec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    isInteger(v[0]) &&
    isInteger(v[1]) &&
    isInteger(v[2])
  );
}

function isFiniteVec3(v: unknown): v is Vec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    isFiniteNumber(v[0]) &&
    isFiniteNumber(v[1]) &&
    isFiniteNumber(v[2])
  );
}

function validatePropsObject(
  props: unknown
): { ok: true; value: Record<string, string> | undefined } | { ok: false; error: string } {
  if (props === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof props !== "object" || props === null || Array.isArray(props)) {
    return { ok: false, error: "Block props must be a plain object of string values." };
  }
  const record = props as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of Object.keys(record)) {
    const val = record[key];
    if (typeof val !== "string") {
      return { ok: false, error: `Block prop "${key}" must be a string.` };
    }
    out[key] = val;
  }
  return { ok: true, value: cloneProps(out) };
}

function ensurePaletteIndex(
  scene: Scene,
  blockId: string,
  props?: Record<string, string>
): number {
  const key = getPaletteEntryKey(blockId, props);
  for (let i = 0; i < scene.world.palette.length; i++) {
    const entry = scene.world.palette[i];
    if (entry !== undefined && getPaletteEntryKey(entry.id, entry.props) === key) {
      return i;
    }
  }
  const nextEntry = props !== undefined ? { id: blockId, props } : { id: blockId };
  scene.world.palette.push(nextEntry);
  return scene.world.palette.length - 1;
}

function applyNonBatchOp(draft: Scene, op: NonBatchOperation): string | null {
  switch (op.type) {
    case "meta.set": {
      if (op.fps !== undefined) {
        if (!isInteger(op.fps) || op.fps <= 0) {
          return `Invalid meta.fps: expected a finite positive integer, got ${String(op.fps)}.`;
        }
        draft.meta.fps = op.fps;
      }
      if (op.durationFrames !== undefined) {
        if (!isInteger(op.durationFrames) || op.durationFrames <= 0) {
          return `Invalid meta.durationFrames: expected a finite positive integer, got ${String(op.durationFrames)}.`;
        }
        for (const track of draft.tracks) {
          for (const kf of track.keyframes) {
            if (kf.frame > op.durationFrames) {
              return (
                `Cannot reduce durationFrames to ${op.durationFrames}: ` +
                `track "${track.targetPath}" has keyframe at frame ${kf.frame}.`
              );
            }
          }
        }
        draft.meta.durationFrames = op.durationFrames;
      }
      return null;
    }

    case "block.set": {
      if (!isIntegerVec3(op.pos)) {
        return "Invalid block.set pos: expected integer Vec3.";
      }
      if (typeof op.blockId !== "string" || !isValidNamespacedBlockId(op.blockId)) {
        return `Invalid block.set blockId: expected namespaced ID, got "${String(op.blockId)}".`;
      }
      const propsCheck = validatePropsObject(op.props);
      if (!propsCheck.ok) {
        return propsCheck.error;
      }

      const [x, y, z] = op.pos;
      const blocks = draft.world.storage.blocks;
      const idx = blocks.findIndex((b) => b[0] === x && b[1] === y && b[2] === z);

      if (op.blockId === AIR_BLOCK_ID) {
        if (idx !== -1) {
          blocks.splice(idx, 1);
        }
        return null;
      }

      const paletteIndex = ensurePaletteIndex(draft, op.blockId, propsCheck.value);
      if (idx !== -1) {
        blocks[idx] = [x, y, z, paletteIndex];
      } else {
        blocks.push([x, y, z, paletteIndex]);
      }
      return null;
    }

    case "block.remove": {
      if (!isIntegerVec3(op.pos)) {
        return "Invalid block.remove pos: expected integer Vec3.";
      }
      const [x, y, z] = op.pos;
      const blocks = draft.world.storage.blocks;
      const idx = blocks.findIndex((b) => b[0] === x && b[1] === y && b[2] === z);
      if (idx !== -1) {
        blocks.splice(idx, 1);
      }
      return null;
    }

    case "block.fill": {
      if (!isIntegerVec3(op.from) || !isIntegerVec3(op.to)) {
        return 'Invalid block.fill bounds: "from" and "to" must be integer Vec3 values.';
      }
      if (typeof op.blockId !== "string" || !isValidNamespacedBlockId(op.blockId)) {
        return `Invalid block.fill blockId: expected namespaced ID, got "${String(op.blockId)}".`;
      }
      const propsCheck = validatePropsObject(op.props);
      if (!propsCheck.ok) {
        return propsCheck.error;
      }

      const minX = Math.min(op.from[0], op.to[0]);
      const maxX = Math.max(op.from[0], op.to[0]);
      const minY = Math.min(op.from[1], op.to[1]);
      const maxY = Math.max(op.from[1], op.to[1]);
      const minZ = Math.min(op.from[2], op.to[2]);
      const maxZ = Math.max(op.from[2], op.to[2]);

      const dx = maxX - minX + 1;
      const dy = maxY - minY + 1;
      const dz = maxZ - minZ + 1;
      const volume = dx * dy * dz;
      if (!Number.isSafeInteger(volume) || volume > MAX_FILL_BLOCKS) {
        return `block.fill volume (${volume}) exceeds MAX_FILL_BLOCKS (${MAX_FILL_BLOCKS}).`;
      }

      if (op.blockId === AIR_BLOCK_ID) {
        draft.world.storage.blocks = draft.world.storage.blocks.filter(
          (b) =>
            b[0] < minX ||
            b[0] > maxX ||
            b[1] < minY ||
            b[1] > maxY ||
            b[2] < minZ ||
            b[2] > maxZ
        );
        return null;
      }

      const paletteIndex = ensurePaletteIndex(draft, op.blockId, propsCheck.value);
      const blocks = draft.world.storage.blocks;
      const indexByKey = new Map<string, number>();
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (b !== undefined) {
          indexByKey.set(`${b[0]},${b[1]},${b[2]}`, i);
        }
      }

      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          for (let z = minZ; z <= maxZ; z++) {
            const key = `${x},${y},${z}`;
            const existingIdx = indexByKey.get(key);
            if (existingIdx !== undefined) {
              blocks[existingIdx] = [x, y, z, paletteIndex];
            } else {
              indexByKey.set(key, blocks.length);
              blocks.push([x, y, z, paletteIndex]);
            }
          }
        }
      }
      return null;
    }

    case "kf.set": {
      if (typeof op.targetPath !== "string" || !VALID_TARGET_PATHS.has(op.targetPath)) {
        return `Invalid kf.set targetPath: "${String(op.targetPath)}".`;
      }
      if (!isInteger(op.frame) || op.frame < 0 || op.frame > draft.meta.durationFrames) {
        return `Invalid kf.set frame ${String(op.frame)}: must be an integer in [0, ${draft.meta.durationFrames}].`;
      }

      const easing: EasingMode = op.easing ?? "linear";
      if (!VALID_EASINGS.has(easing)) {
        return `Invalid kf.set easing: "${String(op.easing)}".`;
      }

      if (op.targetPath === "camera.fov") {
        if (!isFiniteNumber(op.value) || op.value < MIN_FOV || op.value > MAX_FOV) {
          return `Invalid kf.set value for "camera.fov": expected finite number in [${MIN_FOV}, ${MAX_FOV}].`;
        }
        let track = draft.tracks.find(
          (t): t is Extract<typeof t, { valueType: "number" }> =>
            t.targetPath === "camera.fov" && t.valueType === "number"
        );
        if (track === undefined) {
          track = { targetPath: "camera.fov", valueType: "number", keyframes: [] };
          draft.tracks.push(track);
        }
        const newKf = { frame: op.frame, value: op.value, easing };
        const existingIdx = track.keyframes.findIndex((kf) => kf.frame === op.frame);
        if (existingIdx !== -1) {
          track.keyframes[existingIdx] = newKf;
        } else {
          track.keyframes.push(newKf);
          track.keyframes.sort((a, b) => a.frame - b.frame);
        }
        return null;
      }

      if (!isFiniteVec3(op.value)) {
        return `Invalid kf.set value for "${op.targetPath}": expected finite Vec3.`;
      }
      const vecPath: Vec3TrackTargetPath = op.targetPath;
      let track = draft.tracks.find(
        (t): t is Extract<typeof t, { valueType: "vec3" }> =>
          t.targetPath === vecPath && t.valueType === "vec3"
      );
      if (track === undefined) {
        track = { targetPath: vecPath, valueType: "vec3", keyframes: [] };
        draft.tracks.push(track);
      }
      const newKf = { frame: op.frame, value: vec3Clone(op.value), easing };
      const existingIdx = track.keyframes.findIndex((kf) => kf.frame === op.frame);
      if (existingIdx !== -1) {
        track.keyframes[existingIdx] = newKf;
      } else {
        track.keyframes.push(newKf);
        track.keyframes.sort((a, b) => a.frame - b.frame);
      }
      return null;
    }

    case "kf.remove": {
      if (typeof op.targetPath !== "string" || !VALID_TARGET_PATHS.has(op.targetPath)) {
        return `Invalid kf.remove targetPath: "${String(op.targetPath)}".`;
      }
      if (!isInteger(op.frame)) {
        return `Invalid kf.remove frame: expected integer, got ${String(op.frame)}.`;
      }
      const targetPath: TrackTargetPath = op.targetPath;
      const trackIdx = draft.tracks.findIndex((t) => t.targetPath === targetPath);
      if (trackIdx === -1) {
        return null;
      }
      const track = draft.tracks[trackIdx];
      if (track === undefined) {
        return null;
      }
      const kfIdx = track.keyframes.findIndex((kf) => kf.frame === op.frame);
      if (kfIdx !== -1) {
        track.keyframes.splice(kfIdx, 1);
      }
      if (track.keyframes.length === 0) {
        draft.tracks.splice(trackIdx, 1);
      }
      return null;
    }

    case "camera.setDefault": {
      const nextPos = op.pos !== undefined ? op.pos : draft.camera.pos;
      const nextTarget = op.target !== undefined ? op.target : draft.camera.target;
      const nextFov = op.fov !== undefined ? op.fov : draft.camera.fov;

      if (!isFiniteVec3(nextPos)) {
        return "Invalid camera.setDefault pos: expected finite Vec3.";
      }
      if (!isFiniteVec3(nextTarget)) {
        return "Invalid camera.setDefault target: expected finite Vec3.";
      }
      if (!isFiniteNumber(nextFov) || nextFov < MIN_FOV || nextFov > MAX_FOV) {
        return `Invalid camera.setDefault fov: expected finite number in [${MIN_FOV}, ${MAX_FOV}].`;
      }
      const dist = Math.hypot(
        nextTarget[0] - nextPos[0],
        nextTarget[1] - nextPos[1],
        nextTarget[2] - nextPos[2]
      );
      if (dist <= CAMERA_MIN_DISTANCE) {
        return "Invalid camera.setDefault: pos and target must be distinct (distance > 1e-6).";
      }

      draft.camera.pos = vec3Clone(nextPos);
      draft.camera.target = vec3Clone(nextTarget);
      draft.camera.fov = nextFov;
      return null;
    }

    default: {
      const unknownType = (op as { type?: unknown }).type;
      return `Unknown operation type: ${String(unknownType)}.`;
    }
  }
}

/**
 * Pure, immutable scene operation applier.
 * Never mutates the input scene or any nested structures.
 * `batch` operations are strictly atomic and forbid nested batches at runtime.
 */
export function applyOp(scene: Scene, op: Operation): ApplyOpResult {
  const inputValidation = validateScene(scene);
  if (!inputValidation.valid) {
    return {
      ok: false,
      error: "Input scene failed validation.",
      issues: inputValidation.issues,
    };
  }

  if (typeof op !== "object" || op === null) {
    return { ok: false, error: "Operation must be a non-null object." };
  }

  const draft = cloneScene(scene);

  if (op.type === "batch") {
    if (!Array.isArray(op.ops)) {
      return { ok: false, error: "Invalid batch operation: ops must be an array." };
    }
    for (let i = 0; i < op.ops.length; i++) {
      const subOp = op.ops[i];
      if (subOp === undefined || typeof subOp !== "object" || subOp === null) {
        return {
          ok: false,
          error: `Batch op at index ${i} is not a valid operation object.`,
        };
      }
      if ((subOp as { type?: unknown }).type === "batch") {
        return {
          ok: false,
          error: `Nested batch operations are not allowed (index ${i}).`,
        };
      }
      const err = applyNonBatchOp(draft, subOp);
      if (err !== null) {
        return { ok: false, error: `Batch op at index ${i} failed: ${err}` };
      }
    }
  } else {
    const err = applyNonBatchOp(draft, op);
    if (err !== null) {
      return { ok: false, error: err };
    }
  }

  const outputValidation = validateScene(draft);
  if (!outputValidation.valid) {
    return {
      ok: false,
      error: "Resulting scene failed validation.",
      issues: outputValidation.issues,
    };
  }

  return { ok: true, scene: draft };
}
