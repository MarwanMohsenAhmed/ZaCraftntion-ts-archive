/**
 * Core types for minecraft-animation-engine (schemaVersion 1).
 *
 * Conventions:
 * - Coordinate system: right-handed Y-up, 1 unit = 1 block = 1 meter (16px).
 * - Rotation order: intrinsic YXZ (`Ry * Rx * Rz`), Euler angles in degrees.
 * - Matrices: 4x4 column-major (`number[16]`), translation at indices 12, 13, 14.
 * - Timing: integer keyframe indices (`frame`) with fixed `fps` in `meta`.
 */

export type Vec3 = [number, number, number];

export type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export const EASING_MODES = [
  "step",
  "linear",
  "easeIn",
  "easeOut",
  "easeInOut",
] as const;

export type EasingMode = (typeof EASING_MODES)[number];

export const RIG_PART_IDS = [
  "root",
  "torso",
  "head",
  "leftArm",
  "rightArm",
  "leftLeg",
  "rightLeg",
] as const;

export type RigPartId = (typeof RIG_PART_IDS)[number];

export const VEC3_TRACK_TARGET_PATHS = [
  "steve.root.pos",
  "steve.root.rot",
  "steve.torso.rot",
  "steve.head.rot",
  "steve.leftArm.rot",
  "steve.rightArm.rot",
  "steve.leftLeg.rot",
  "steve.rightLeg.rot",
  "camera.pos",
  "camera.target",
] as const;

export type Vec3TrackTargetPath = (typeof VEC3_TRACK_TARGET_PATHS)[number];

export type NumberTrackTargetPath = "camera.fov";

export const TRACK_TARGET_PATHS = [
  ...VEC3_TRACK_TARGET_PATHS,
  "camera.fov",
] as const;

export type TrackTargetPath = Vec3TrackTargetPath | NumberTrackTargetPath;

export interface RigPartDef {
  id: RigPartId;
  parentId: RigPartId | null;
  size: Vec3;
  pivot: Vec3;
  meshOffset: Vec3;
}

export interface PaletteEntry {
  id: string;
  props?: Record<string, string>;
}

/**
 * Sparse block tuple: [x, y, z, paletteIndex].
 * paletteIndex references a non-air entry in world.palette (1..palette.length - 1).
 */
export type SparseBlock = [number, number, number, number];

export interface SceneMeta {
  fps: number;
  durationFrames: number;
  coordSystem: "right-handed-y-up";
  rotationOrder: "YXZ";
}

export interface WorldMeta {
  source: "manual";
  /**
   * Reserved/frozen schema v1 metadata (persisted for round-trip compatibility).
   * In v1 it has no runtime transform semantics: evaluators and operations must
   * not apply it as a coordinate offset. Values are still validated as a safe
   * integer Vec3.
   */
  originOffset: Vec3;
}

export interface WorldStorageSparse {
  kind: "sparse";
  blocks: SparseBlock[];
}

export interface SceneWorld {
  meta: WorldMeta;
  palette: PaletteEntry[];
  storage: WorldStorageSparse;
}

export interface SceneRig {
  type: "steve_v1";
  parts: RigPartDef[];
}

export interface CameraDefaults {
  pos: Vec3;
  target: Vec3;
  fov: number;
}

export interface Vec3Keyframe {
  frame: number;
  value: Vec3;
  easing: EasingMode;
}

export interface NumberKeyframe {
  frame: number;
  value: number;
  easing: EasingMode;
}

export interface Vec3KeyframeTrack {
  targetPath: Vec3TrackTargetPath;
  valueType: "vec3";
  keyframes: Vec3Keyframe[];
}

export interface NumberKeyframeTrack {
  targetPath: "camera.fov";
  valueType: "number";
  keyframes: NumberKeyframe[];
}

export type KeyframeTrack = Vec3KeyframeTrack | NumberKeyframeTrack;

export interface Scene {
  schemaVersion: 1;
  meta: SceneMeta;
  world: SceneWorld;
  rig: SceneRig;
  camera: CameraDefaults;
  tracks: KeyframeTrack[];
}

export interface MetaSetOp {
  type: "meta.set";
  fps?: number;
  durationFrames?: number;
}

export interface BlockSetOp {
  type: "block.set";
  pos: Vec3;
  blockId: string;
  props?: Record<string, string>;
}

export interface BlockRemoveOp {
  type: "block.remove";
  pos: Vec3;
}

export interface BlockFillOp {
  type: "block.fill";
  from: Vec3;
  to: Vec3;
  blockId: string;
  props?: Record<string, string>;
}

export interface KfSetVec3Op {
  type: "kf.set";
  targetPath: Vec3TrackTargetPath;
  frame: number;
  value: Vec3;
  easing?: EasingMode;
}

export interface KfSetNumberOp {
  type: "kf.set";
  targetPath: "camera.fov";
  frame: number;
  value: number;
  easing?: EasingMode;
}

export type KfSetOp = KfSetVec3Op | KfSetNumberOp;

export interface KfRemoveOp {
  type: "kf.remove";
  targetPath: TrackTargetPath;
  frame: number;
}

export interface CameraSetDefaultOp {
  type: "camera.setDefault";
  pos?: Vec3;
  target?: Vec3;
  fov?: number;
}

export type NonBatchOperation =
  | MetaSetOp
  | BlockSetOp
  | BlockRemoveOp
  | BlockFillOp
  | KfSetOp
  | KfRemoveOp
  | CameraSetDefaultOp;

export interface BatchOp {
  type: "batch";
  ops: NonBatchOperation[];
}

export type Operation = NonBatchOperation | BatchOp;

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult =
  | { valid: true; issues: [] }
  | { valid: false; issues: ValidationIssue[] };

export type ApplyOpResult =
  | { ok: true; scene: Scene }
  | { ok: false; error: string; issues?: ValidationIssue[] };

export interface EvaluatedPart {
  id: RigPartId;
  parentId: RigPartId | null;
  localPosition: Vec3;
  localRotationDeg: Vec3;
  pivotWorldMatrix: Mat4;
  meshWorldMatrix: Mat4;
  pivotWorldPosition: Vec3;
  meshWorldPosition: Vec3;
  size: Vec3;
  pivot: Vec3;
  meshOffset: Vec3;
}

export interface EvaluatedCamera {
  pos: Vec3;
  target: Vec3;
  fov: number;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  usedVerticalFallback: boolean;
  viewMatrix: Mat4;
  worldMatrix: Mat4;
}

export interface EvaluatedScene {
  frame: number;
  timeSeconds: number;
  rig: Record<RigPartId, EvaluatedPart>;
  camera: EvaluatedCamera;
}
