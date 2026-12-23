export {
  EASING_MODES,
  RIG_PART_IDS,
  TRACK_TARGET_PATHS,
  VEC3_TRACK_TARGET_PATHS,
  type ApplyOpResult,
  type BatchOp,
  type BlockFillOp,
  type BlockRemoveOp,
  type BlockSetOp,
  type CameraDefaults,
  type CameraSetDefaultOp,
  type EasingMode,
  type EvaluatedCamera,
  type EvaluatedPart,
  type EvaluatedScene,
  type KeyframeTrack,
  type KfRemoveOp,
  type KfSetNumberOp,
  type KfSetOp,
  type KfSetVec3Op,
  type Mat4,
  type MetaSetOp,
  type NonBatchOperation,
  type NumberKeyframe,
  type NumberKeyframeTrack,
  type NumberTrackTargetPath,
  type Operation,
  type PaletteEntry,
  type RigPartDef,
  type RigPartId,
  type Scene,
  type SceneMeta,
  type SceneRig,
  type SceneWorld,
  type SparseBlock,
  type TrackTargetPath,
  type ValidationIssue,
  type ValidationResult,
  type Vec3,
  type Vec3Keyframe,
  type Vec3KeyframeTrack,
  type Vec3TrackTargetPath,
  type WorldMeta,
  type WorldStorageSparse,
} from "./types.js";

export {
  STEVE_V1_PARTS,
  STEVE_V1_RIG,
  cloneSteveV1Parts,
  createSteveV1Rig,
  getSteveV1Part,
} from "./rig.js";

export {
  DEFAULT_CAMERA_FOV,
  DEFAULT_CAMERA_POS,
  DEFAULT_CAMERA_TARGET,
  DEFAULT_DURATION_FRAMES,
  DEFAULT_FPS,
  DEFAULT_ORIGIN_OFFSET,
  canonicalizeBlockProps,
  cloneScene,
  createDefaultScene,
  getPaletteEntryKey,
  type CreateDefaultSceneOptions,
} from "./scene.js";

export {
  CAMERA_MIN_DISTANCE,
  MAX_FOV,
  MIN_FOV,
  getExpectedValueType,
  isValidNamespacedBlockId,
  validateScene,
} from "./validate.js";

export { applyEasing } from "./easing.js";

export {
  computeCameraMatrices,
  mat4FromEulerYXZ,
  mat4Identity,
  mat4Multiply,
  mat4TransformPoint,
  mat4Translation,
  vec3Add,
  vec3Clone,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3Lerp,
  vec3Normalize,
  vec3Sub,
  type CameraBasisAndMatrices,
} from "./math.js";

export { MAX_FILL_BLOCKS, applyOp } from "./operations.js";

export { evaluateScene } from "./evaluate.js";
