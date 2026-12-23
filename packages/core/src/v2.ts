import { applyEasing } from "./easing.js";
import {
  cloneEntityRig,
  createEntityRig,
  ENTITY_CAPES,
  ENTITY_KINDS,
  ENTITY_SKIN_PRESETS,
  ENTITY_VARIANTS,
  RIG_TYPES,
  type EntityCape,
  type EntityKind,
  type EntityRig,
  type EntityRigPart,
  type EntityRigType,
  type EntitySkinPreset,
  type EntityVariant,
} from "./entityRigs.js";
import {
  computeCameraMatrices,
  mat4FromEulerYXZ,
  mat4Multiply,
  mat4TransformPoint,
  mat4Translation,
  vec3Clone,
  vec3Lerp,
} from "./math.js";
import { cloneScene, createDefaultScene, getPaletteEntryKey } from "./scene.js";
import {
  CAMERA_MIN_DISTANCE,
  MAX_FOV,
  MIN_FOV,
  isValidNamespacedBlockId,
} from "./validate.js";
import {
  EASING_MODES,
  type CameraDefaults,
  type EasingMode,
  type EvaluatedCamera,
  type EvaluatedPart,
  type RigPartId,
  type Scene,
  type SceneMeta,
  type SceneWorld,
  type SparseBlock,
  type ValidationIssue,
  type ValidationResult,
  type Vec3,
} from "./types.js";

export {
  ENTITY_CAPES,
  ENTITY_KINDS,
  ENTITY_SKIN_PRESETS,
  ENTITY_VARIANTS,
  RIG_TYPES,
  createEntityRig,
  type EntityCape,
  type EntityKind,
  type EntityRig,
  type EntityRigPart,
  type EntityRigType,
  type EntitySkinPreset,
  type EntityVariant,
} from "./entityRigs.js";

const ZERO_VEC3: Vec3 = [0, 0, 0];
const VALID_EASINGS: ReadonlySet<string> = new Set<string>(EASING_MODES);
const VALID_KINDS: ReadonlySet<string> = new Set<string>(ENTITY_KINDS);
const VALID_SKINS: ReadonlySet<string> = new Set<string>(ENTITY_SKIN_PRESETS);
const VALID_VARIANTS: ReadonlySet<string> = new Set<string>(ENTITY_VARIANTS);
const VALID_CAPES: ReadonlySet<string> = new Set<string>(ENTITY_CAPES);
const VALID_RIG_TYPES: ReadonlySet<string> = new Set<string>(RIG_TYPES);
const NAMESPACED_BLOCK_ID_RE = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;
const ENTITY_ID_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

export interface EntityTrackKeyframe {
  frame: number;
  value: Vec3 | number;
  easing: EasingMode;
}

export interface EntityTrack {
  targetPath: string;
  valueType: "vec3" | "number";
  keyframes: EntityTrackKeyframe[];
}

export interface EntityDef {
  id: string;
  kind: EntityKind;
  position: Vec3;
  rotationDeg: Vec3;
  rig: EntityRig;
  tracks: EntityTrack[];
  skin?: EntitySkinPreset;
  heldItem?: string;
  expression?: string;
  cape?: EntityCape;
  variant?: EntityVariant;
}

export interface SceneV2 {
  schemaVersion: 2;
  meta: SceneMeta;
  world: SceneWorld;
  camera: CameraDefaults;
  entities: EntityDef[];
  tracks: EntityTrack[];
}

export interface EvaluatedEntity {
  id: string;
  kind: EntityKind;
  rig: Record<string, EvaluatedPart>;
  rootWorldPosition: Vec3;
  rootRotationDeg: Vec3;
}

export interface EvaluatedSceneV2 {
  schemaVersion: 2;
  frame: number;
  timeSeconds: number;
  camera: EvaluatedCamera;
  entities: Record<string, EvaluatedEntity>;
}

export interface CreateSceneV2Options {
  fps?: number;
  durationFrames?: number;
  entities?: EntityDef[];
}

function cloneVec3(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]];
}

function cloneEntityTrack(track: EntityTrack): EntityTrack {
  if (track.valueType === "vec3") {
    return {
      targetPath: track.targetPath,
      valueType: "vec3",
      keyframes: track.keyframes.map((kf) => ({
        frame: kf.frame,
        value: cloneVec3(kf.value as Vec3),
        easing: kf.easing,
      })),
    };
  }
  return {
    targetPath: track.targetPath,
    valueType: "number",
    keyframes: track.keyframes.map((kf) => ({
      frame: kf.frame,
      value: kf.value as number,
      easing: kf.easing,
    })),
  };
}

function cloneEntity(entity: EntityDef): EntityDef {
  const copy: EntityDef = {
    id: entity.id,
    kind: entity.kind,
    position: cloneVec3(entity.position),
    rotationDeg: cloneVec3(entity.rotationDeg),
    rig: cloneEntityRig(entity.rig),
    tracks: entity.tracks.map(cloneEntityTrack),
  };
  if (entity.skin !== undefined) copy.skin = entity.skin;
  if (entity.heldItem !== undefined) copy.heldItem = entity.heldItem;
  if (entity.expression !== undefined) copy.expression = entity.expression;
  if (entity.cape !== undefined) copy.cape = entity.cape;
  if (entity.variant !== undefined) copy.variant = entity.variant;
  return copy;
}

/**
 * Creates a valid default v2 scene with a single Steve entity whose rig is the
 * canonical Steve v1 rig, unless `options.entities` is provided.
 */
export function createDefaultSceneV2(options?: CreateSceneV2Options): SceneV2 {
  const base = createDefaultScene({
    ...(options?.fps !== undefined ? { fps: options.fps } : {}),
    ...(options?.durationFrames !== undefined
      ? { durationFrames: options.durationFrames }
      : {}),
  });
  const cloned = cloneScene(base);

  const entities: EntityDef[] = options?.entities !== undefined
    ? options.entities.map(cloneEntity)
    : [
        {
          id: "steve",
          kind: "steve",
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          rig: createEntityRig("steve"),
          tracks: [],
          skin: "steve",
        },
      ];

  return {
    schemaVersion: 2,
    meta: cloned.meta,
    world: cloned.world,
    camera: cloned.camera,
    entities,
    tracks: [],
  };
}

export function cloneSceneV2(scene: SceneV2): SceneV2 {
  const blocks: SparseBlock[] = scene.world.storage.blocks.map((b) => [
    b[0],
    b[1],
    b[2],
    b[3],
  ]);
  return {
    schemaVersion: 2,
    meta: {
      fps: scene.meta.fps,
      durationFrames: scene.meta.durationFrames,
      coordSystem: scene.meta.coordSystem,
      rotationOrder: scene.meta.rotationOrder,
    },
    world: {
      meta: {
        source: scene.world.meta.source,
        originOffset: cloneVec3(scene.world.meta.originOffset),
      },
      palette: scene.world.palette.map((entry) =>
        entry.props !== undefined
          ? { id: entry.id, props: { ...entry.props } }
          : { id: entry.id }
      ),
      storage: { kind: "sparse", blocks },
    },
    camera: {
      pos: cloneVec3(scene.camera.pos),
      target: cloneVec3(scene.camera.target),
      fov: scene.camera.fov,
    },
    entities: scene.entities.map(cloneEntity),
    tracks: scene.tracks.map(cloneEntityTrack),
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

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

function addIssue(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message });
}

function validateMetaV2(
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
  let durationFrames: number | null = null;
  if (!isPositiveInteger(meta["durationFrames"])) {
    addIssue(issues, "meta.durationFrames", "must be a finite positive integer");
  } else {
    durationFrames = meta["durationFrames"];
  }
  if (meta["coordSystem"] !== "right-handed-y-up") {
    addIssue(issues, "meta.coordSystem", 'must be "right-handed-y-up"');
  }
  if (meta["rotationOrder"] !== "YXZ") {
    addIssue(issues, "meta.rotationOrder", 'must be "YXZ"');
  }
  return { durationFrames };
}

function validateWorldV2(world: unknown, issues: ValidationIssue[]): void {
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
          if (propsOk) validProps = parsedProps;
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
      addIssue(issues, blockPath, "must be a 4-element tuple [x, y, z, paletteIndex]");
      continue;
    }
    const [x, y, z, paletteIndex] = block as [unknown, unknown, unknown, unknown];
    if (!isFiniteInteger(x) || !isFiniteInteger(y) || !isFiniteInteger(z)) {
      addIssue(issues, blockPath, "coordinates [x, y, z] must be finite integers");
    } else {
      const coordKey = `${x},${y},${z}`;
      if (seenCoords.has(coordKey)) {
        addIssue(issues, blockPath, `duplicate block coordinate (${x}, ${y}, ${z})`);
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

function validateCameraV2(camera: unknown, issues: ValidationIssue[]): void {
  if (!isPlainObject(camera)) {
    addIssue(issues, "camera", "must be an object");
    return;
  }
  const pos = camera["pos"];
  const target = camera["target"];
  const fov = camera["fov"];
  const posOk = isFiniteVec3(pos);
  const targetOk = isFiniteVec3(target);
  if (!posOk) addIssue(issues, "camera.pos", "must be a finite Vec3");
  if (!targetOk) addIssue(issues, "camera.target", "must be a finite Vec3");
  if (posOk && targetOk) {
    const dist = Math.hypot(target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]);
    if (dist <= CAMERA_MIN_DISTANCE) {
      addIssue(
        issues,
        "camera",
        "camera.pos and camera.target must be distinct (distance > 1e-6)"
      );
    }
  }
  if (!isValidFov(fov)) {
    addIssue(issues, "camera.fov", `must be a finite number in [${MIN_FOV}, ${MAX_FOV}]`);
  }
}

function validateRigV2(rig: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isPlainObject(rig)) {
    addIssue(issues, path, "must be an object");
    return;
  }
  if (typeof rig["type"] !== "string" || !VALID_RIG_TYPES.has(rig["type"])) {
    addIssue(issues, `${path}.type`, `must be one of ${RIG_TYPES.join(", ")}`);
  }
  const parts = rig["parts"];
  if (!Array.isArray(parts)) {
    addIssue(issues, `${path}.parts`, "must be an array");
    return;
  }
  if (parts.length === 0) {
    addIssue(issues, `${path}.parts`, "must be a non-empty array");
    return;
  }

  const seenIds = new Set<string>();
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const pPath = `${path}.parts[${i}]`;
    if (!isPlainObject(p)) {
      addIssue(issues, pPath, "must be an object");
      continue;
    }
    const id = p["id"];
    if (typeof id !== "string" || id.length === 0) {
      addIssue(issues, `${pPath}.id`, "must be a non-empty string");
    } else if (seenIds.has(id)) {
      addIssue(issues, `${pPath}.id`, `duplicate rig part id "${id}"`);
    } else {
      seenIds.add(id);
    }

    const parentId = p["parentId"];
    if (i === 0) {
      if (id !== "root") {
        addIssue(issues, `${pPath}.id`, 'first rig part must be "root"');
      }
      if (parentId !== null) {
        addIssue(issues, `${pPath}.parentId`, "root part must have parentId null");
      }
    } else if (typeof parentId !== "string" || parentId.length === 0) {
      addIssue(issues, `${pPath}.parentId`, "must reference an earlier parent part id");
    } else if (parentId === id || !seenIds.has(parentId)) {
      addIssue(
        issues,
        `${pPath}.parentId`,
        `parent "${parentId}" must exist and precede this part`
      );
    }

    if (!isFiniteVec3(p["size"])) {
      addIssue(issues, `${pPath}.size`, "must be a finite Vec3");
    }
    if (!isFiniteVec3(p["pivot"])) {
      addIssue(issues, `${pPath}.pivot`, "must be a finite Vec3");
    }
    if (!isFiniteVec3(p["meshOffset"])) {
      addIssue(issues, `${pPath}.meshOffset`, "must be a finite Vec3");
    }
  }
}

function validateKeyframes(
  keyframes: unknown,
  trackPath: string,
  durationFrames: number | null,
  expectedType: "vec3" | "number" | null,
  targetPath: string,
  issues: ValidationIssue[]
): void {
  if (!Array.isArray(keyframes)) {
    addIssue(issues, `${trackPath}.keyframes`, "must be an array");
    return;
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
      if (frame < 0) addIssue(issues, `${kfPath}.frame`, "must be >= 0");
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
    if (expectedType === "vec3") {
      if (!isFiniteVec3(value)) {
        addIssue(issues, `${kfPath}.value`, "must be a finite Vec3");
      }
    } else if (expectedType === "number") {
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
      addIssue(issues, `${kfPath}.easing`, `invalid easing ${JSON.stringify(easing)}`);
    }
  }
}

function validateTrackCommon(
  track: unknown,
  trackPath: string,
  durationFrames: number | null,
  targetPath: string | null,
  expectedType: "vec3" | "number" | null,
  issues: ValidationIssue[]
): void {
  if (!isPlainObject(track)) {
    addIssue(issues, trackPath, "must be an object");
    return;
  }
  const valueType = track["valueType"];
  if (valueType !== "vec3" && valueType !== "number") {
    addIssue(issues, `${trackPath}.valueType`, 'must be "vec3" or "number"');
  } else if (expectedType !== null && valueType !== expectedType) {
    addIssue(
      issues,
      `${trackPath}.valueType`,
      `expected "${expectedType}" for targetPath "${targetPath ?? ""}"`
    );
  }
  validateKeyframes(
    track["keyframes"],
    trackPath,
    durationFrames,
    expectedType,
    targetPath ?? "",
    issues
  );
}

function resolveTopLevelTrackType(targetPath: unknown): "vec3" | "number" | null {
  if (targetPath === "camera.pos" || targetPath === "camera.target") return "vec3";
  if (targetPath === "camera.fov") return "number";
  return null;
}

function validateTopLevelTracksV2(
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
    let expectedType: "vec3" | "number" | null = null;
    if (typeof targetPath !== "string" || resolveTopLevelTrackType(targetPath) === null) {
      addIssue(
        issues,
        `${trackPath}.targetPath`,
        `invalid targetPath ${JSON.stringify(targetPath)} (top-level tracks support camera.pos, camera.target, camera.fov)`
      );
      if (typeof targetPath === "string" && seenPaths.has(targetPath)) {
        addIssue(
          issues,
          `${trackPath}.targetPath`,
          `duplicate track targetPath "${targetPath}"`
        );
      }
    } else {
      expectedType = resolveTopLevelTrackType(targetPath);
      if (seenPaths.has(targetPath)) {
        addIssue(
          issues,
          `${trackPath}.targetPath`,
          `duplicate track targetPath "${targetPath}"`
        );
      } else {
        seenPaths.add(targetPath);
      }
    }
    validateTrackCommon(
      track,
      trackPath,
      durationFrames,
      typeof targetPath === "string" ? targetPath : null,
      expectedType,
      issues
    );
  }
}

function resolveEntityTrackType(
  targetPath: unknown,
  entityId: string,
  partIds: ReadonlySet<string>
): "vec3" | "number" | null {
  if (typeof targetPath !== "string") return null;
  const prefix = `entities.${entityId}.`;
  if (!targetPath.startsWith(prefix)) return null;
  const rest = targetPath.slice(prefix.length);
  if (rest === "root.pos") return "vec3";
  if (rest.endsWith(".rot")) {
    const partId = rest.slice(0, -".rot".length);
    if (partIds.has(partId)) return "vec3";
  }
  return null;
}

function validateEntitiesV2(
  entities: unknown,
  durationFrames: number | null,
  issues: ValidationIssue[]
): void {
  if (!Array.isArray(entities)) {
    addIssue(issues, "entities", "must be an array");
    return;
  }
  if (entities.length === 0) {
    addIssue(issues, "entities", "must be a non-empty array");
    return;
  }
  const seenEntityIds = new Set<string>();

  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    const ePath = `entities[${i}]`;
    if (!isPlainObject(entity)) {
      addIssue(issues, ePath, "must be an object");
      continue;
    }

    const id = entity["id"];
    if (typeof id !== "string" || !ENTITY_ID_RE.test(id)) {
      addIssue(
        issues,
        `${ePath}.id`,
        "must be a non-empty identifier matching /^[A-Za-z][A-Za-z0-9_-]*$/"
      );
    } else if (seenEntityIds.has(id)) {
      addIssue(issues, `${ePath}.id`, `duplicate entity id "${id}"`);
    } else {
      seenEntityIds.add(id);
    }

    const kind = entity["kind"];
    if (typeof kind !== "string" || !VALID_KINDS.has(kind)) {
      addIssue(
        issues,
        `${ePath}.kind`,
        `must be one of ${ENTITY_KINDS.join(", ")}`
      );
    }

    if (!isFiniteVec3(entity["position"])) {
      addIssue(issues, `${ePath}.position`, "must be a finite Vec3");
    }
    if (!isFiniteVec3(entity["rotationDeg"])) {
      addIssue(issues, `${ePath}.rotationDeg`, "must be a finite Vec3");
    }

    const skin = entity["skin"];
    if (skin !== undefined && (typeof skin !== "string" || !VALID_SKINS.has(skin))) {
      addIssue(issues, `${ePath}.skin`, `must be one of ${ENTITY_SKIN_PRESETS.join(", ")}`);
    }
    const heldItem = entity["heldItem"];
    if (heldItem !== undefined && (typeof heldItem !== "string" || heldItem.length === 0)) {
      addIssue(issues, `${ePath}.heldItem`, "must be a non-empty string");
    }
    const expression = entity["expression"];
    if (expression !== undefined && (typeof expression !== "string" || expression.length === 0)) {
      addIssue(issues, `${ePath}.expression`, "must be a non-empty string");
    }
    const cape = entity["cape"];
    if (cape !== undefined && (typeof cape !== "string" || !VALID_CAPES.has(cape))) {
      addIssue(issues, `${ePath}.cape`, `must be one of ${ENTITY_CAPES.join(", ")}`);
    }
    const variant = entity["variant"];
    if (variant !== undefined && (typeof variant !== "string" || !VALID_VARIANTS.has(variant))) {
      addIssue(issues, `${ePath}.variant`, `must be one of ${ENTITY_VARIANTS.join(", ")}`);
    }

    validateRigV2(entity["rig"], `${ePath}.rig`, issues);

    const partIds = new Set<string>();
    const rigParts = (entity["rig"] as { parts?: unknown } | undefined)?.parts;
    if (Array.isArray(rigParts)) {
      for (const p of rigParts) {
        if (isPlainObject(p) && typeof p["id"] === "string") {
          partIds.add(p["id"]);
        }
      }
    }

    const tracks = entity["tracks"];
    if (!Array.isArray(tracks)) {
      addIssue(issues, `${ePath}.tracks`, "must be an array");
      continue;
    }
    const entityIdForPaths = typeof id === "string" ? id : "";
    const seenPaths = new Set<string>();
    for (let t = 0; t < tracks.length; t++) {
      const track = tracks[t];
      const tPath = `${ePath}.tracks[${t}]`;
      if (!isPlainObject(track)) {
        addIssue(issues, tPath, "must be an object");
        continue;
      }
      const targetPath = track["targetPath"];
      const expectedType = resolveEntityTrackType(
        targetPath,
        entityIdForPaths,
        partIds
      );
      if (expectedType === null) {
        addIssue(
          issues,
          `${tPath}.targetPath`,
          `invalid targetPath ${JSON.stringify(targetPath)} for entity "${entityIdForPaths}"`
        );
      } else {
        const pathStr = targetPath as string;
        if (seenPaths.has(pathStr)) {
          addIssue(
            issues,
            `${tPath}.targetPath`,
            `duplicate track targetPath "${pathStr}"`
          );
        } else {
          seenPaths.add(pathStr);
        }
      }
      validateTrackCommon(
        track,
        tPath,
        durationFrames,
        typeof targetPath === "string" ? targetPath : null,
        expectedType,
        issues
      );
    }
  }
}

/**
 * Strictly validates an untrusted value against the schemaVersion 2 scene
 * schema. Never throws; returns all collected issues.
 */
export function validateSceneV2(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(input)) {
    addIssue(issues, "", "scene must be a plain object");
    return { valid: false, issues };
  }
  if (input["schemaVersion"] !== 2) {
    addIssue(issues, "schemaVersion", "must be 2");
  }
  const { durationFrames } = validateMetaV2(input["meta"], issues);
  validateWorldV2(input["world"], issues);
  validateCameraV2(input["camera"], issues);
  validateEntitiesV2(input["entities"], durationFrames, issues);
  validateTopLevelTracksV2(input["tracks"], durationFrames, issues);

  if (issues.length === 0) {
    return { valid: true, issues: [] };
  }
  return { valid: false, issues };
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

function sampleVec3Track(
  tracks: readonly EntityTrack[],
  targetPath: string,
  frame: number,
  fallback: Vec3
): Vec3 {
  const track = tracks.find(
    (t) => t.targetPath === targetPath && t.valueType === "vec3"
  );
  if (track === undefined || track.keyframes.length === 0) {
    return vec3Clone(fallback);
  }
  const first = track.keyframes[0];
  if (first === undefined) return vec3Clone(fallback);
  if (frame <= first.frame || track.keyframes.length === 1) {
    return vec3Clone(first.value as Vec3);
  }
  const last = track.keyframes[track.keyframes.length - 1];
  if (last === undefined || frame >= last.frame) {
    return vec3Clone((last ?? first).value as Vec3);
  }
  for (let i = 0; i < track.keyframes.length - 1; i++) {
    const k0 = track.keyframes[i];
    const k1 = track.keyframes[i + 1];
    if (k0 === undefined || k1 === undefined) continue;
    if (frame >= k0.frame && frame <= k1.frame) {
      const span = k1.frame - k0.frame;
      if (span <= 0) return vec3Clone(k0.value as Vec3);
      const u = (frame - k0.frame) / span;
      const eased = applyEasing(k0.easing, u);
      return vec3Lerp(k0.value as Vec3, k1.value as Vec3, eased);
    }
  }
  return vec3Clone(last.value as Vec3);
}

function sampleNumberTrack(
  tracks: readonly EntityTrack[],
  frame: number,
  fallback: number
): number {
  const track = tracks.find(
    (t) => t.targetPath === "camera.fov" && t.valueType === "number"
  );
  if (track === undefined || track.keyframes.length === 0) return fallback;
  const first = track.keyframes[0];
  if (first === undefined) return fallback;
  if (frame <= first.frame || track.keyframes.length === 1) {
    return first.value as number;
  }
  const last = track.keyframes[track.keyframes.length - 1];
  if (last === undefined || frame >= last.frame) {
    return (last ?? first).value as number;
  }
  for (let i = 0; i < track.keyframes.length - 1; i++) {
    const k0 = track.keyframes[i];
    const k1 = track.keyframes[i + 1];
    if (k0 === undefined || k1 === undefined) continue;
    if (frame >= k0.frame && frame <= k1.frame) {
      const span = k1.frame - k0.frame;
      if (span <= 0) return k0.value as number;
      const u = (frame - k0.frame) / span;
      const eased = applyEasing(k0.easing, u);
      const v0 = k0.value as number;
      const v1 = k1.value as number;
      return v0 + (v1 - v0) * eased;
    }
  }
  return last.value as number;
}

function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function evaluateSceneV2Body(scene: SceneV2, frame: number): EvaluatedSceneV2 {
  const evaluatedEntities: Record<string, EvaluatedEntity> = {};

  for (const entity of scene.entities) {
    const evaluatedParts: Record<string, EvaluatedPart> = {};
    const rootPosOffset = sampleVec3Track(
      entity.tracks,
      `entities.${entity.id}.root.pos`,
      frame,
      ZERO_VEC3
    );
    const rootRotOffset = sampleVec3Track(
      entity.tracks,
      `entities.${entity.id}.root.rot`,
      frame,
      ZERO_VEC3
    );
    let rootWorldPosition: Vec3 = ZERO_VEC3;
    let rootRotationDeg: Vec3 = ZERO_VEC3;

    for (const def of entity.rig.parts) {
      const isRoot = def.parentId === null;
      const partTrack = sampleVec3Track(
        entity.tracks,
        `entities.${entity.id}.${def.id}.rot`,
        frame,
        ZERO_VEC3
      );

      const localRotationDeg: Vec3 = isRoot
        ? addVec3(entity.rotationDeg, rootRotOffset)
        : partTrack;

      const localPosition: Vec3 = isRoot
        ? addVec3(addVec3(entity.position, def.pivot), rootPosOffset)
        : vec3Clone(def.pivot);

      const localMatrix = mat4Multiply(
        mat4Translation(localPosition),
        mat4FromEulerYXZ(localRotationDeg)
      );

      const parentId = def.parentId;
      const parentPart = parentId === null ? undefined : evaluatedParts[parentId];
      const pivotWorldMatrix =
        parentId === null
          ? localMatrix
          : mat4Multiply(
              (parentPart as EvaluatedPart).pivotWorldMatrix,
              localMatrix
            );

      const meshWorldMatrix = mat4Multiply(
        pivotWorldMatrix,
        mat4Translation(def.meshOffset)
      );

      const pivotWorldPosition = mat4TransformPoint(pivotWorldMatrix, ZERO_VEC3);
      const meshWorldPosition = mat4TransformPoint(meshWorldMatrix, ZERO_VEC3);

      evaluatedParts[def.id] = {
        id: def.id as RigPartId,
        parentId: def.parentId as RigPartId | null,
        localPosition,
        localRotationDeg: vec3Clone(localRotationDeg),
        pivotWorldMatrix,
        meshWorldMatrix,
        pivotWorldPosition,
        meshWorldPosition,
        size: vec3Clone(def.size),
        pivot: vec3Clone(def.pivot),
        meshOffset: vec3Clone(def.meshOffset),
      };

      if (isRoot) {
        rootWorldPosition = pivotWorldPosition;
        rootRotationDeg = vec3Clone(localRotationDeg);
      }
    }

    evaluatedEntities[entity.id] = {
      id: entity.id,
      kind: entity.kind,
      rig: evaluatedParts,
      rootWorldPosition,
      rootRotationDeg,
    };
  }

  const camPos = sampleVec3Track(scene.tracks, "camera.pos", frame, scene.camera.pos);
  const camTarget = sampleVec3Track(
    scene.tracks,
    "camera.target",
    frame,
    scene.camera.target
  );
  const camFov = sampleNumberTrack(scene.tracks, frame, scene.camera.fov);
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
    schemaVersion: 2,
    frame,
    timeSeconds: frame / scene.meta.fps,
    camera,
    entities: evaluatedEntities,
  };
}

/**
 * Validates and evaluates a schemaVersion 2 scene at a finite frame.
 */
export function evaluateSceneV2(scene: SceneV2, frame: number): EvaluatedSceneV2 {
  if (typeof frame !== "number" || !Number.isFinite(frame)) {
    throw new Error(`Invalid evaluation frame: expected finite number, got ${String(frame)}.`);
  }
  const validation = validateSceneV2(scene);
  if (!validation.valid) {
    const summary = validation.issues
      .map((i) => `${i.path || "<root>"}: ${i.message}`)
      .join("; ");
    throw new Error(`Cannot evaluate invalid scene: ${summary}`);
  }
  return evaluateSceneV2Body(scene, frame);
}

/**
 * Fast path for scenes already known to satisfy `validateSceneV2`.
 */
export function evaluateValidatedSceneV2(
  scene: SceneV2,
  frame: number
): EvaluatedSceneV2 {
  if (typeof frame !== "number" || !Number.isFinite(frame)) {
    throw new Error(`Invalid evaluation frame: expected finite number, got ${String(frame)}.`);
  }
  return evaluateSceneV2Body(scene, frame);
}

// ---------------------------------------------------------------------------
// v1 -> v2 upgrade
// ---------------------------------------------------------------------------

/**
 * Upgrades a valid schemaVersion 1 scene to schemaVersion 2. The v1 Steve rig
 * becomes a single `steve` entity, `steve.*` tracks are remapped to
 * `entities.steve.*`, camera tracks remain top-level, and world data is
 * preserved. Throws if the resulting scene is invalid.
 */
export function upgradeSceneV1ToV2(scene: Scene): SceneV2 {
  const cloned = cloneScene(scene);

  const entity: EntityDef = {
    id: "steve",
    kind: "steve",
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    rig: {
      type: "steve_v1",
      parts: cloned.rig.parts.map((p) => ({
        id: p.id,
        parentId: p.parentId,
        size: cloneVec3(p.size),
        pivot: cloneVec3(p.pivot),
        meshOffset: cloneVec3(p.meshOffset),
      })),
    },
    tracks: [],
    skin: "steve",
  };

  const topLevelTracks: EntityTrack[] = [];
  for (const track of cloned.tracks) {
    const clonedTrack: EntityTrack =
      track.valueType === "vec3"
        ? {
            targetPath: track.targetPath,
            valueType: "vec3",
            keyframes: track.keyframes.map((kf) => ({
              frame: kf.frame,
              value: cloneVec3(kf.value),
              easing: kf.easing,
            })),
          }
        : {
            targetPath: track.targetPath,
            valueType: "number",
            keyframes: track.keyframes.map((kf) => ({
              frame: kf.frame,
              value: kf.value,
              easing: kf.easing,
            })),
          };

    if (clonedTrack.targetPath.startsWith("camera.")) {
      topLevelTracks.push(clonedTrack);
    } else if (clonedTrack.targetPath.startsWith("steve.")) {
      clonedTrack.targetPath = `entities.steve.${clonedTrack.targetPath.slice("steve.".length)}`;
      entity.tracks.push(clonedTrack);
    }
  }

  const result: SceneV2 = {
    schemaVersion: 2,
    meta: cloned.meta,
    world: cloned.world,
    camera: cloned.camera,
    entities: [entity],
    tracks: topLevelTracks,
  };

  const validation = validateSceneV2(result);
  if (!validation.valid) {
    const summary = validation.issues
      .map((i) => `${i.path || "<root>"}: ${i.message}`)
      .join("; ");
    throw new Error(`Upgraded scene failed v2 validation: ${summary}`);
  }
  return result;
}

/**
 * Lists all canonical track target paths supported for an entity, beginning
 * with `root.pos` and followed by each part's rotation path.
 */
export function getEntityTargetPaths(entity: EntityDef): string[] {
  const paths = [`entities.${entity.id}.root.pos`];
  for (const part of entity.rig.parts) {
    paths.push(`entities.${entity.id}.${part.id}.rot`);
  }
  return paths;
}
