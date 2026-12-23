import { createSteveV1Rig } from "./rig.js";
import type {
  CameraDefaults,
  KeyframeTrack,
  PaletteEntry,
  RigPartDef,
  Scene,
  SparseBlock,
  Vec3,
} from "./types.js";

export const DEFAULT_FPS = 30;
export const DEFAULT_DURATION_FRAMES = 300;
/** Reserved v1 metadata; no runtime transform semantics (see WorldMeta.originOffset). */
export const DEFAULT_ORIGIN_OFFSET: Vec3 = [0, 0, 0];
export const DEFAULT_CAMERA_POS: Vec3 = [3, 2.5, 4];
export const DEFAULT_CAMERA_TARGET: Vec3 = [0, 1, 0];
export const DEFAULT_CAMERA_FOV = 50;

export interface CreateDefaultSceneOptions {
  fps?: number;
  durationFrames?: number;
  originOffset?: Vec3;
  camera?: {
    pos?: Vec3;
    target?: Vec3;
    fov?: number;
  };
}

function cloneVec3(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]];
}

export function cloneProps(
  props: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (props === undefined) {
    return undefined;
  }
  const keys = Object.keys(props);
  if (keys.length === 0) {
    return undefined;
  }
  const copy: Record<string, string> = {};
  for (const key of keys) {
    const value = props[key];
    if (value !== undefined) {
      copy[key] = value;
    }
  }
  return copy;
}

function clonePaletteEntry(entry: PaletteEntry): PaletteEntry {
  const props = cloneProps(entry.props);
  return props !== undefined ? { id: entry.id, props } : { id: entry.id };
}

function cloneRigPart(part: RigPartDef): RigPartDef {
  return {
    id: part.id,
    parentId: part.parentId,
    size: cloneVec3(part.size),
    pivot: cloneVec3(part.pivot),
    meshOffset: cloneVec3(part.meshOffset),
  };
}

function cloneTrack(track: KeyframeTrack): KeyframeTrack {
  if (track.valueType === "vec3") {
    return {
      targetPath: track.targetPath,
      valueType: "vec3",
      keyframes: track.keyframes.map((kf) => ({
        frame: kf.frame,
        value: cloneVec3(kf.value),
        easing: kf.easing,
      })),
    };
  }
  return {
    targetPath: "camera.fov",
    valueType: "number",
    keyframes: track.keyframes.map((kf) => ({
      frame: kf.frame,
      value: kf.value,
      easing: kf.easing,
    })),
  };
}

/**
 * Deterministic canonical serialization key for optional block state properties.
 * Omitted props and empty props objects ({}) serialize identically.
 */
export function canonicalizeBlockProps(
  props: Record<string, string> | undefined
): string {
  if (props === undefined) {
    return "";
  }
  const keys = Object.keys(props).sort();
  if (keys.length === 0) {
    return "";
  }
  const parts: string[] = [];
  for (const key of keys) {
    const value = props[key];
    parts.push(`${JSON.stringify(key)}=${JSON.stringify(value ?? "")}`);
  }
  return parts.join(",");
}

/**
 * Canonical deduplication key for a palette entry by namespaced id + sorted props.
 */
export function getPaletteEntryKey(
  id: string,
  props?: Record<string, string>
): string {
  const serializedProps = canonicalizeBlockProps(props);
  return serializedProps.length > 0 ? `${id}[${serializedProps}]` : id;
}

/**
 * Creates a valid default Scene initialized with Steve v1 rig,
 * palette[0] = "minecraft:air", and default camera.
 */
export function createDefaultScene(options?: CreateDefaultSceneOptions): Scene {
  const camera: CameraDefaults = {
    pos: cloneVec3(options?.camera?.pos ?? DEFAULT_CAMERA_POS),
    target: cloneVec3(options?.camera?.target ?? DEFAULT_CAMERA_TARGET),
    fov: options?.camera?.fov ?? DEFAULT_CAMERA_FOV,
  };

  return {
    schemaVersion: 1,
    meta: {
      fps: options?.fps ?? DEFAULT_FPS,
      durationFrames: options?.durationFrames ?? DEFAULT_DURATION_FRAMES,
      coordSystem: "right-handed-y-up",
      rotationOrder: "YXZ",
    },
    world: {
      meta: {
        source: "manual",
        originOffset: cloneVec3(options?.originOffset ?? DEFAULT_ORIGIN_OFFSET),
      },
      palette: [{ id: "minecraft:air" }],
      storage: {
        kind: "sparse",
        blocks: [],
      },
    },
    rig: createSteveV1Rig(),
    camera,
    tracks: [],
  };
}

/**
 * Deep-clones a Scene without mutating the source or relying on host globals.
 */
export function cloneScene(scene: Scene): Scene {
  const blocks: SparseBlock[] = scene.world.storage.blocks.map((b) => [
    b[0],
    b[1],
    b[2],
    b[3],
  ]);

  return {
    schemaVersion: 1,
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
      palette: scene.world.palette.map(clonePaletteEntry),
      storage: {
        kind: "sparse",
        blocks,
      },
    },
    rig: {
      type: scene.rig.type,
      parts: scene.rig.parts.map(cloneRigPart),
    },
    camera: {
      pos: cloneVec3(scene.camera.pos),
      target: cloneVec3(scene.camera.target),
      fov: scene.camera.fov,
    },
    tracks: scene.tracks.map(cloneTrack),
  };
}
