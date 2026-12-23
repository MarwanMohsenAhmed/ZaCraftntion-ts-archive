import { STEVE_V1_PARTS } from "./rig.js";
import { getPaletteEntryKey } from "./scene.js";
import {
  EASING_MODES,
  TRACK_TARGET_PATHS,
  type TrackTargetPath,
  type ValidationIssue,
  type ValidationResult,
  type Vec3,
} from "./types.js";

const NAMESPACED_BLOCK_ID_RE = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;
export const CAMERA_MIN_DISTANCE = 1e-6;
export const MIN_FOV = 1;
export const MAX_FOV = 179;

const VALID_EASINGS: ReadonlySet<string> = new Set<string>(EASING_MODES);
const VALID_TRACK_PATHS: ReadonlySet<string> = new Set<string>(TRACK_TARGET_PATHS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isFiniteInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isPositiveInteger(value: unknown): value is number {
  return isFiniteInteger(value) && value > 0;
}

function isValidFov(value: unknown): value is number {
  return isFiniteNumber(value) && value >= MIN_FOV && value <= MAX_FOV;
}

function isFiniteVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1]) &&
    isFiniteNumber(value[2])
  );
}

function isIntegerVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    isFiniteInteger(value[0]) &&
    isFiniteInteger(value[1]) &&
    isFiniteInteger(value[2])
  );
}

function vec3ExactEqual(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function addIssue(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message });
}

/**
 * Checks whether a block identifier matches the Minecraft namespaced pattern
 * `/^[a-z0-9_.-]+:[a-z0-9_./-]+$/`.
 */
export function isValidNamespacedBlockId(id: string): boolean {
  return typeof id === "string" && NAMESPACED_BLOCK_ID_RE.test(id);
}

/**
 * Returns the expected keyframe value type for a given canonical track target path.
 */
export function getExpectedValueType(path: TrackTargetPath): "vec3" | "number" {
  return path === "camera.fov" ? "number" : "vec3";
}

function validateMeta(
  meta: unknown,
  issues: ValidationIssue[]
): { durationFrames: number | null } {
  if (!isPlainObject(meta)) {
    addIssue(issues, "meta", "must be an object");
    return { durationFrames: null };
  }

  if (!isPositiveInteger(meta["fps"])) {
    addIssue(issues, "meta.fps", "must be a finite positive integer");
  }

  const durationFramesRaw = meta["durationFrames"];
  let durationFrames: number | null = null;
  if (!isPositiveInteger(durationFramesRaw)) {
    addIssue(issues, "meta.durationFrames", "must be a finite positive integer");
  } else {
    durationFrames = durationFramesRaw;
  }

  if (meta["coordSystem"] !== "right-handed-y-up") {
    addIssue(issues, "meta.coordSystem", 'must be "right-handed-y-up"');
  }

  if (meta["rotationOrder"] !== "YXZ") {
    addIssue(issues, "meta.rotationOrder", 'must be "YXZ"');
  }

  return { durationFrames };
}

function validateWorld(world: unknown, issues: ValidationIssue[]): void {
  if (!isPlainObject(world)) {
    addIssue(issues, "world", "must be an object");
    return;
  }

  const worldMeta = world["meta"];
  if (!isPlainObject(worldMeta)) {
    addIssue(issues, "world.meta", "must be an object");
  } else {
    if (worldMeta["source"] !== "manual") {
      addIssue(issues, "world.meta.source", 'must be "manual"');
    }
    if (!isIntegerVec3(worldMeta["originOffset"])) {
      addIssue(
        issues,
        "world.meta.originOffset",
        "must be a 3-element array of finite integers"
      );
    }
  }

  const palette = world["palette"];
  let paletteLength = 0;
  if (!Array.isArray(palette)) {
    addIssue(issues, "world.palette", "must be an array");
  } else if (palette.length === 0) {
    addIssue(issues, "world.palette", "must be a non-empty array");
  } else {
    paletteLength = palette.length;
    const seenEntries = new Set<string>();

    for (let i = 0; i < palette.length; i++) {
      const entry = palette[i];
      const entryPath = `world.palette[${i}]`;

      if (!isPlainObject(entry)) {
        addIssue(issues, entryPath, "must be an object");
        continue;
      }

      const id = entry["id"];
      if (typeof id !== "string") {
        addIssue(issues, `${entryPath}.id`, "must be a string");
        continue;
      }

      if (i === 0 && id !== "minecraft:air") {
        addIssue(issues, `${entryPath}.id`, 'index 0 must be "minecraft:air"');
      } else if (!isValidNamespacedBlockId(id)) {
        addIssue(issues, `${entryPath}.id`, `invalid namespaced block id "${id}"`);
      }

      let validProps: Record<string, string> | undefined;
      const rawProps = entry["props"];
      if (rawProps !== undefined) {
        if (!isPlainObject(rawProps)) {
          addIssue(
            issues,
            `${entryPath}.props`,
            "must be a plain object of string values"
          );
        } else {
          const parsedProps: Record<string, string> = {};
          let propsOk = true;
          for (const key of Object.keys(rawProps)) {
            const val = rawProps[key];
            if (typeof val !== "string") {
              addIssue(
                issues,
                `${entryPath}.props.${key}`,
                "property value must be a string"
              );
              propsOk = false;
            } else {
              parsedProps[key] = val;
            }
          }
          if (propsOk) {
            validProps = parsedProps;
          }
        }
      }

      const entryKey = getPaletteEntryKey(id, validProps);
      if (seenEntries.has(entryKey)) {
        addIssue(
          issues,
          entryPath,
          `duplicate palette entry for "${id}" with equivalent props`
        );
      } else {
        seenEntries.add(entryKey);
      }
    }
  }

  const storage = world["storage"];
  if (!isPlainObject(storage)) {
    addIssue(issues, "world.storage", "must be an object");
    return;
  }

  if (storage["kind"] !== "sparse") {
    addIssue(issues, "world.storage.kind", 'must be "sparse"');
  }

  const blocks = storage["blocks"];
  if (!Array.isArray(blocks)) {
    addIssue(issues, "world.storage.blocks", "must be an array");
    return;
  }

  const seenCoords = new Set<string>();
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const blockPath = `world.storage.blocks[${i}]`;

    if (!Array.isArray(block) || block.length !== 4) {
      addIssue(
        issues,
        blockPath,
        "must be a 4-element tuple [x, y, z, paletteIndex]"
      );
      continue;
    }

    const x = block[0];
    const y = block[1];
    const z = block[2];
    const paletteIndex = block[3];

    if (!isFiniteInteger(x) || !isFiniteInteger(y) || !isFiniteInteger(z)) {
      addIssue(issues, blockPath, "coordinates [x, y, z] must be finite integers");
    } else {
      const coordKey = `${x},${y},${z}`;
      if (seenCoords.has(coordKey)) {
        addIssue(
          issues,
          blockPath,
          `duplicate block coordinate (${x}, ${y}, ${z})`
        );
      } else {
        seenCoords.add(coordKey);
      }
    }

    if (!isFiniteInteger(paletteIndex)) {
      addIssue(issues, `${blockPath}[3]`, "paletteIndex must be a finite integer");
    } else if (paletteIndex === 0) {
      addIssue(
        issues,
        `${blockPath}[3]`,
        "paletteIndex 0 (minecraft:air) is not allowed in sparse blocks"
      );
    } else if (paletteLength > 1 && (paletteIndex < 1 || paletteIndex >= paletteLength)) {
      addIssue(
        issues,
        `${blockPath}[3]`,
        `paletteIndex ${paletteIndex} out of range [1, ${paletteLength - 1}]`
      );
    } else if (paletteLength <= 1) {
      addIssue(
        issues,
        `${blockPath}[3]`,
        `paletteIndex ${paletteIndex} references missing non-air palette entry`
      );
    }
  }
}

function validateRig(rig: unknown, issues: ValidationIssue[]): void {
  if (!isPlainObject(rig)) {
    addIssue(issues, "rig", "must be an object");
    return;
  }

  if (rig["type"] !== "steve_v1") {
    addIssue(issues, "rig.type", 'must be "steve_v1"');
  }

  const parts = rig["parts"];
  if (!Array.isArray(parts)) {
    addIssue(issues, "rig.parts", "must be an array");
    return;
  }

  if (parts.length !== STEVE_V1_PARTS.length) {
    addIssue(
      issues,
      "rig.parts",
      `must contain exactly ${STEVE_V1_PARTS.length} canonical steve_v1 parts`
    );
  }

  const count = Math.min(parts.length, STEVE_V1_PARTS.length);
  for (let i = 0; i < count; i++) {
    const actual = parts[i];
    const expected = STEVE_V1_PARTS[i];
    const partPath = `rig.parts[${i}]`;

    if (expected === undefined) {
      continue;
    }

    if (!isPlainObject(actual)) {
      addIssue(issues, partPath, "must be an object");
      continue;
    }

    if (actual["id"] !== expected.id) {
      addIssue(
        issues,
        `${partPath}.id`,
        `expected "${expected.id}", got ${JSON.stringify(actual["id"])}`
      );
    }

    if (actual["parentId"] !== expected.parentId) {
      addIssue(
        issues,
        `${partPath}.parentId`,
        `expected ${JSON.stringify(expected.parentId)}, got ${JSON.stringify(actual["parentId"])}`
      );
    }

    if (!isFiniteVec3(actual["size"])) {
      addIssue(issues, `${partPath}.size`, "must be a finite Vec3");
    } else if (!vec3ExactEqual(actual["size"], expected.size)) {
      addIssue(
        issues,
        `${partPath}.size`,
        `must match canonical steve_v1 size [${expected.size.join(", ")}]`
      );
    }

    if (!isFiniteVec3(actual["pivot"])) {
      addIssue(issues, `${partPath}.pivot`, "must be a finite Vec3");
    } else if (!vec3ExactEqual(actual["pivot"], expected.pivot)) {
      addIssue(
        issues,
        `${partPath}.pivot`,
        `must match canonical steve_v1 pivot [${expected.pivot.join(", ")}]`
      );
    }

    if (!isFiniteVec3(actual["meshOffset"])) {
      addIssue(issues, `${partPath}.meshOffset`, "must be a finite Vec3");
    } else if (!vec3ExactEqual(actual["meshOffset"], expected.meshOffset)) {
      addIssue(
        issues,
        `${partPath}.meshOffset`,
        `must match canonical steve_v1 meshOffset [${expected.meshOffset.join(", ")}]`
      );
    }
  }
}

function validateCamera(camera: unknown, issues: ValidationIssue[]): void {
  if (!isPlainObject(camera)) {
    addIssue(issues, "camera", "must be an object");
    return;
  }

  const pos = camera["pos"];
  const target = camera["target"];
  const fov = camera["fov"];

  const posOk = isFiniteVec3(pos);
  const targetOk = isFiniteVec3(target);

  if (!posOk) {
    addIssue(issues, "camera.pos", "must be a finite Vec3");
  }
  if (!targetOk) {
    addIssue(issues, "camera.target", "must be a finite Vec3");
  }

  if (posOk && targetOk) {
    const dist = Math.hypot(
      target[0] - pos[0],
      target[1] - pos[1],
      target[2] - pos[2]
    );
    if (dist <= CAMERA_MIN_DISTANCE) {
      addIssue(
        issues,
        "camera",
        "camera.pos and camera.target must be distinct (distance > 1e-6)"
      );
    }
  }

  if (!isValidFov(fov)) {
    addIssue(
      issues,
      "camera.fov",
      `must be a finite number in [${MIN_FOV}, ${MAX_FOV}]`
    );
  }
}

function validateTracks(
  tracks: unknown,
  durationFrames: number | null,
  issues: ValidationIssue[]
): void {
  if (!Array.isArray(tracks)) {
    addIssue(issues, "tracks", "must be an array");
    return;
  }

  const seenPaths = new Set<string>();
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    const trackPath = `tracks[${i}]`;

    if (!isPlainObject(track)) {
      addIssue(issues, trackPath, "must be an object");
      continue;
    }

    const targetPath = track["targetPath"];
    let expectedValueType: "vec3" | "number" | null = null;
    if (typeof targetPath !== "string" || !VALID_TRACK_PATHS.has(targetPath)) {
      addIssue(
        issues,
        `${trackPath}.targetPath`,
        `invalid targetPath ${JSON.stringify(targetPath)}`
      );
    } else {
      if (seenPaths.has(targetPath)) {
        addIssue(
          issues,
          `${trackPath}.targetPath`,
          `duplicate track targetPath "${targetPath}"`
        );
      } else {
        seenPaths.add(targetPath);
      }
      expectedValueType = getExpectedValueType(targetPath as TrackTargetPath);
    }

    const valueType = track["valueType"];
    if (valueType !== "vec3" && valueType !== "number") {
      addIssue(issues, `${trackPath}.valueType`, 'must be "vec3" or "number"');
    } else if (expectedValueType !== null && valueType !== expectedValueType) {
      addIssue(
        issues,
        `${trackPath}.valueType`,
        `expected "${expectedValueType}" for targetPath "${String(targetPath)}"`
      );
    }

    const keyframes = track["keyframes"];
    if (!Array.isArray(keyframes)) {
      addIssue(issues, `${trackPath}.keyframes`, "must be an array");
      continue;
    }

    let prevFrame: number | null = null;
    for (let j = 0; j < keyframes.length; j++) {
      const kf = keyframes[j];
      const kfPath = `${trackPath}.keyframes[${j}]`;

      if (!isPlainObject(kf)) {
        addIssue(issues, kfPath, "must be an object");
        continue;
      }

      const frame = kf["frame"];
      if (!isFiniteInteger(frame)) {
        addIssue(issues, `${kfPath}.frame`, "must be a finite integer");
      } else {
        if (frame < 0) {
          addIssue(issues, `${kfPath}.frame`, "must be >= 0");
        }
        if (durationFrames !== null && frame > durationFrames) {
          addIssue(
            issues,
            `${kfPath}.frame`,
            `frame ${frame} exceeds meta.durationFrames (${durationFrames})`
          );
        }
        if (prevFrame !== null && frame <= prevFrame) {
          addIssue(
            issues,
            `${kfPath}.frame`,
            `keyframes must be strictly sorted ascending with unique frames (got ${frame} after ${prevFrame})`
          );
        }
        prevFrame = frame;
      }

      const value = kf["value"];
      const activeType = expectedValueType ?? (valueType === "vec3" || valueType === "number" ? valueType : null);
      if (activeType === "vec3") {
        if (!isFiniteVec3(value)) {
          addIssue(issues, `${kfPath}.value`, "must be a finite Vec3");
        }
      } else if (activeType === "number") {
        if (targetPath === "camera.fov") {
          if (!isValidFov(value)) {
            addIssue(
              issues,
              `${kfPath}.value`,
              `camera.fov keyframe must be a finite number in [${MIN_FOV}, ${MAX_FOV}]`
            );
          }
        } else if (!isFiniteNumber(value)) {
          addIssue(issues, `${kfPath}.value`, "must be a finite number");
        }
      }

      const easing = kf["easing"];
      if (typeof easing !== "string" || !VALID_EASINGS.has(easing)) {
        addIssue(
          issues,
          `${kfPath}.easing`,
          `invalid easing ${JSON.stringify(easing)}`
        );
      }
    }
  }
}

/**
 * Strictly validates an untrusted `unknown` value against the v1 Scene schema.
 * Never throws; returns all collected validation issues.
 */
export function validateScene(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (!isPlainObject(input)) {
    addIssue(issues, "", "scene must be a plain object");
    return { valid: false, issues };
  }

  if (input["schemaVersion"] !== 1) {
    addIssue(issues, "schemaVersion", "must be 1");
  }

  const { durationFrames } = validateMeta(input["meta"], issues);
  validateWorld(input["world"], issues);
  validateRig(input["rig"], issues);
  validateCamera(input["camera"], issues);
  validateTracks(input["tracks"], durationFrames, issues);

  if (issues.length === 0) {
    return { valid: true, issues: [] };
  }
  return { valid: false, issues };
}
