// packages/renderer-three/src/mobRigs.ts
// Builds authentic mob and Steve/Alex entity groups from the shared core
// createEntityRig definitions, with procedural nearest-filtered textures,
// v2 rest-pose evaluation, evaluation-driven matrix updates, and disposal.

import * as THREE from "three";
import {
  ENTITY_KINDS,
  createDefaultSceneV2,
  createEntityRig,
  evaluateSceneV2,
  type EntityKind,
  type EvaluatedPart,
  type RigPartId,
} from "@minecraft-animation-engine/core";
import {
  createSteveGroup,
  disposeSteveGroup,
  setSteveExpression,
  setSteveHeldItem,
  setSteveSkinPreset,
  setSteveVariant,
  updateSteveFromEvaluated,
  type SteveModelVariant,
} from "./steve.js";
import type { CharacterSkinPreset } from "./characterSkins.js";
import type { FaceExpression, HeldItemId } from "./steveProps.js";

export type MobKind =
  | "creeper"
  | "villager"
  | "enderman"
  | "spider"
  | "pig"
  | "cow"
  | "chicken";

export const MOB_KIND_LIST: readonly MobKind[] = [
  "creeper",
  "villager",
  "enderman",
  "spider",
  "pig",
  "cow",
  "chicken",
];

export function isMobKind(value: unknown): value is MobKind {
  return (
    typeof value === "string" &&
    (MOB_KIND_LIST as readonly string[]).includes(value)
  );
}

export function isEntityKind(value: unknown): value is EntityKind {
  return (
    typeof value === "string" &&
    (ENTITY_KINDS as readonly string[]).includes(value)
  );
}

export interface EntityGroupOptions {
  skin?: CharacterSkinPreset;
  heldItem?: HeldItemId;
  expression?: FaceExpression;
  variant?: "classic" | "slim";
}

type Rgb = readonly [number, number, number];

const TEXTURE_SIZE = 16;
const FACES_PER_BOX = 6;
const UVS_PER_FACE = 4;
const FRONT_FACE_INDEX = 4; // BoxGeometry face order: +x, -x, +y, -y, +z, -z

// Texture regions in 16x16 data pixels (flipY = false, so data row 0 maps to v = 0).
const BASE_REGION = { x: 0, y: 0, size: 8 } as const;
const FACE_REGION = { x: 8, y: 0, size: 8 } as const;
const ACCENT_REGION = { x: 0, y: 8, size: 8 } as const;

interface UvRect {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

function regionUv(region: { x: number; y: number; size: number }): UvRect {
  return {
    u0: region.x / TEXTURE_SIZE,
    u1: (region.x + region.size) / TEXTURE_SIZE,
    v0: region.y / TEXTURE_SIZE,
    v1: (region.y + region.size) / TEXTURE_SIZE,
  };
}

const BASE_UV = regionUv(BASE_REGION);
const FACE_UV = regionUv(FACE_REGION);
const ACCENT_UV = regionUv(ACCENT_REGION);

interface MobTextureStyle {
  base: Rgb;
  baseDark: Rgb;
  baseLight: Rgb;
  speckle?: Rgb;
  speckleThreshold?: number;
  patchColor?: Rgb;
  patchThreshold?: number;
  faceBase: Rgb;
  /** 8 rows of 8 characters. '.' samples faceBase; other chars map via facePalette. */
  faceRows: readonly string[];
  facePalette: Record<string, Rgb>;
  accent: Rgb;
  accentDark: Rgb;
}

const MOB_TEXTURE_STYLES: Record<MobKind, MobTextureStyle> = {
  creeper: {
    base: [78, 163, 68],
    baseDark: [52, 120, 44],
    baseLight: [112, 196, 92],
    speckle: [42, 100, 38],
    speckleThreshold: 0.16,
    faceBase: [78, 163, 68],
    faceRows: [
      "........",
      ".kk..kk.",
      ".kk..kk.",
      "...kk...",
      "..kkkk..",
      "..kkkk..",
      "..k..k..",
      "..k..k..",
    ],
    facePalette: { k: [12, 16, 12] },
    accent: [60, 140, 52],
    accentDark: [48, 112, 42],
  },
  villager: {
    base: [122, 82, 48],
    baseDark: [92, 58, 32],
    baseLight: [146, 102, 62],
    faceBase: [200, 152, 112],
    faceRows: [
      "........",
      ".bbbbbb.",
      ".gw..gw.",
      "........",
      "........",
      "..mmmm..",
      "........",
      "........",
    ],
    facePalette: {
      b: [70, 46, 28],
      g: [62, 106, 48],
      w: [236, 232, 222],
      m: [140, 96, 68],
    },
    accent: [190, 140, 100],
    accentDark: [164, 116, 82],
  },
  enderman: {
    base: [18, 14, 24],
    baseDark: [8, 6, 12],
    baseLight: [36, 26, 50],
    speckle: [44, 28, 60],
    speckleThreshold: 0.1,
    faceBase: [12, 10, 16],
    faceRows: [
      "........",
      "........",
      ".PP..PP.",
      ".pp..pp.",
      "........",
      "........",
      "........",
      "........",
    ],
    facePalette: {
      P: [242, 200, 255],
      p: [204, 130, 250],
    },
    accent: [20, 16, 26],
    accentDark: [10, 8, 14],
  },
  spider: {
    base: [58, 44, 36],
    baseDark: [38, 28, 22],
    baseLight: [82, 62, 48],
    speckle: [30, 22, 18],
    speckleThreshold: 0.16,
    faceBase: [34, 24, 18],
    faceRows: [
      "........",
      "........",
      ".rr..rr.",
      "..r..r..",
      "........",
      "..k..k..",
      "........",
      "........",
    ],
    facePalette: {
      r: [214, 46, 38],
      k: [16, 12, 10],
    },
    accent: [44, 32, 26],
    accentDark: [28, 20, 16],
  },
  pig: {
    base: [240, 168, 172],
    baseDark: [220, 140, 148],
    baseLight: [252, 190, 192],
    faceBase: [240, 168, 172],
    faceRows: [
      "........",
      "........",
      "..k..k..",
      "........",
      "........",
      "........",
      "........",
      "........",
    ],
    facePalette: { k: [26, 20, 20] },
    accent: [214, 124, 134],
    accentDark: [176, 88, 98],
  },
  cow: {
    base: [112, 78, 46],
    baseDark: [84, 56, 32],
    baseLight: [138, 100, 62],
    patchColor: [238, 236, 228],
    patchThreshold: 0.36,
    faceBase: [230, 224, 210],
    faceRows: [
      "........",
      "........",
      ".kk..kk.",
      ".kk..kk.",
      "........",
      "..ssss..",
      "..snns..",
      "..ssss..",
    ],
    facePalette: {
      k: [26, 22, 18],
      s: [224, 150, 150],
      n: [150, 86, 90],
    },
    accent: [224, 216, 198],
    accentDark: [190, 180, 160],
  },
  chicken: {
    base: [242, 240, 232],
    baseDark: [222, 220, 210],
    baseLight: [255, 254, 248],
    speckle: [206, 204, 194],
    speckleThreshold: 0.08,
    faceBase: [242, 240, 232],
    faceRows: [
      "........",
      "........",
      "..k..k..",
      "........",
      "........",
      "........",
      "...rr...",
      "........",
    ],
    facePalette: {
      k: [28, 24, 20],
      r: [204, 52, 42],
    },
    accent: [232, 176, 44],
    accentDark: [200, 140, 28],
  },
};

const MOB_PART_REGIONS: Record<
  MobKind,
  { faceParts: readonly string[]; accentParts: readonly string[] }
> = {
  creeper: { faceParts: ["head"], accentParts: [] },
  villager: { faceParts: ["head"], accentParts: ["nose"] },
  enderman: { faceParts: ["head"], accentParts: [] },
  spider: { faceParts: ["head"], accentParts: [] },
  pig: { faceParts: ["head"], accentParts: ["snout"] },
  cow: { faceParts: ["head"], accentParts: ["leftHorn", "rightHorn"] },
  chicken: {
    faceParts: ["head"],
    accentParts: ["beak", "leftLeg", "rightLeg"],
  },
};

function hash2(x: number, y: number, salt: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(salt, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function noise01(x: number, y: number, salt: number): number {
  return hash2(x, y, salt) / 4294967295;
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  return [
    Math.round(a[0] + (b[0] - a[0]) * clamped),
    Math.round(a[1] + (b[1] - a[1]) * clamped),
    Math.round(a[2] + (b[2] - a[2]) * clamped),
  ];
}

function baseTexturePixel(style: MobTextureStyle, x: number, y: number): Rgb {
  const px = x & 7;
  const py = y & 7;
  const n = noise01(px, py, 1);
  let rgb: Rgb =
    n < 0.5
      ? lerpRgb(style.base, style.baseDark, (0.5 - n) * 1.6)
      : lerpRgb(style.base, style.baseLight, (n - 0.5) * 1.6);
  if (
    style.patchColor !== undefined &&
    noise01(px >> 1, py >> 1, 2) < (style.patchThreshold ?? 0.35)
  ) {
    rgb = style.patchColor;
  }
  if (
    style.speckle !== undefined &&
    noise01(px, py, 3) < (style.speckleThreshold ?? 0.12)
  ) {
    rgb = style.speckle;
  }
  return rgb;
}

function faceTexturePixel(style: MobTextureStyle, x: number, y: number): Rgb {
  const row = style.faceRows[y] ?? "";
  const ch = row[x] ?? ".";
  if (ch !== ".") {
    const mapped = style.facePalette[ch];
    if (mapped !== undefined) return mapped;
  }
  return style.faceBase;
}

function accentTexturePixel(style: MobTextureStyle, x: number, y: number): Rgb {
  const n = noise01(x & 7, y & 7, 4);
  return n < 0.5
    ? lerpRgb(style.accent, style.accentDark, (0.5 - n) * 1.5)
    : style.accent;
}

function generateMobTexturePixels(kind: MobKind): Uint8Array<ArrayBuffer> {
  const style = MOB_TEXTURE_STYLES[kind];
  const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4);

  const put = (x: number, y: number, rgb: Rgb): void => {
    const offset = (y * TEXTURE_SIZE + x) * 4;
    data[offset] = rgb[0];
    data[offset + 1] = rgb[1];
    data[offset + 2] = rgb[2];
    data[offset + 3] = 255;
  };

  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      put(x, y, baseTexturePixel(style, x, y));
    }
  }
  for (let y = 0; y < FACE_REGION.size; y++) {
    for (let x = 0; x < FACE_REGION.size; x++) {
      put(
        FACE_REGION.x + x,
        FACE_REGION.y + y,
        faceTexturePixel(style, x, y),
      );
    }
  }
  for (let y = 0; y < ACCENT_REGION.size; y++) {
    for (let x = 0; x < ACCENT_REGION.size; x++) {
      put(
        ACCENT_REGION.x + x,
        ACCENT_REGION.y + y,
        accentTexturePixel(style, x, y),
      );
    }
  }
  return data;
}

function createMobTexture(kind: MobKind): THREE.DataTexture {
  const data = generateMobTexturePixels(kind);
  const texture = new THREE.DataTexture(
    data,
    TEXTURE_SIZE,
    TEXTURE_SIZE,
    THREE.RGBAFormat,
  );
  texture.name = `mobTexture_${kind}`;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function remapBoxUVs(
  geometry: THREE.BoxGeometry,
  baseUv: UvRect,
  frontUv: UvRect,
): void {
  const uv = geometry.getAttribute("uv") as THREE.BufferAttribute | undefined;
  if (uv === undefined) return;
  for (let face = 0; face < FACES_PER_BOX; face++) {
    const rect = face === FRONT_FACE_INDEX ? frontUv : baseUv;
    for (let i = 0; i < UVS_PER_FACE; i++) {
      const index = face * UVS_PER_FACE + i;
      const u = uv.getX(index);
      const v = uv.getY(index);
      uv.setXY(
        index,
        rect.u0 + u * (rect.u1 - rect.u0),
        rect.v1 - v * (rect.v1 - rect.v0),
      );
    }
  }
  uv.needsUpdate = true;
}

function createMobGroup(kind: MobKind): THREE.Group {
  const group = new THREE.Group();
  group.name = `entity_${kind}`;
  group.userData["entityKind"] = kind;
  group.userData["isEntityGroup"] = true;

  const rig = createEntityRig(kind);
  const texture = createMobTexture(kind);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: texture,
    roughness: 0.9,
    metalness: 0.0,
  });
  material.name = `mobMaterial_${kind}`;
  group.userData["texture"] = texture;
  group.userData["material"] = material;

  const regions = MOB_PART_REGIONS[kind];
  const faceParts = new Set(regions.faceParts);
  const accentParts = new Set(regions.accentParts);

  for (const part of rig.parts) {
    if (part.parentId === null) continue; // root part is virtual
    const [width, height, depth] = part.size;
    const geometry = new THREE.BoxGeometry(width, height, depth);
    if (accentParts.has(part.id)) {
      remapBoxUVs(geometry, ACCENT_UV, ACCENT_UV);
    } else if (faceParts.has(part.id)) {
      remapBoxUVs(geometry, BASE_UV, FACE_UV);
    } else {
      remapBoxUVs(geometry, BASE_UV, BASE_UV);
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = part.id;
    mesh.userData = { partId: part.id };
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
  }

  // Evaluate the canonical v2 rest pose so every part has a valid matrix
  // immediately (no identity or zero matrices before the first frame).
  const restScene = createDefaultSceneV2({
    entities: [
      {
        id: "entity",
        kind,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        rig,
        tracks: [],
      },
    ],
  });
  const evaluated = evaluateSceneV2(restScene, 0);
  const evaluatedEntity = evaluated.entities["entity"];
  if (evaluatedEntity !== undefined) {
    updateEntityGroupFromEvaluated(group, evaluatedEntity.rig);
  }

  return group;
}

function createSteveEntityGroup(
  kind: "steve" | "alex",
  options?: EntityGroupOptions,
): THREE.Group {
  const variant: SteveModelVariant =
    options?.variant ?? (kind === "alex" ? "slim" : "classic");
  const group = createSteveGroup({ variant });
  const skin: CharacterSkinPreset =
    options?.skin ?? (kind === "alex" ? "alex" : "steve");
  setSteveSkinPreset(group, skin);
  if (options?.variant !== undefined) {
    setSteveVariant(group, options.variant);
  }
  if (options?.expression !== undefined) {
    setSteveExpression(group, options.expression);
  }
  if (options?.heldItem !== undefined) {
    setSteveHeldItem(group, options.heldItem);
  }
  group.userData["entityKind"] = kind;
  return group;
}

/**
 * Builds a renderable entity group for any core entity kind. Steve/Alex reuse
 * the existing layered character builder; mobs use the shared core rig with a
 * single procedural texture/material shared across all part meshes.
 */
export function createEntityGroup(
  kind: EntityKind,
  options?: EntityGroupOptions,
): THREE.Group {
  if (kind === "steve" || kind === "alex") {
    return createSteveEntityGroup(kind, options);
  }
  return createMobGroup(kind);
}

/**
 * Applies evaluated v2 part matrices to an entity group. Steve/Alex delegate
 * to the layered character updater; mobs copy each mesh's part matrix.
 */
export function updateEntityGroupFromEvaluated(
  group: THREE.Group,
  rig: Record<string, EvaluatedPart>,
): void {
  const entityKind = group.userData["entityKind"];
  if (
    entityKind === "steve" ||
    entityKind === "alex" ||
    group.userData["isEntityGroup"] !== true
  ) {
    updateSteveFromEvaluated(
      group,
      rig as Record<RigPartId, EvaluatedPart>,
    );
    return;
  }
  for (const child of group.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    const partId = child.userData["partId"];
    if (typeof partId !== "string") continue;
    const part = rig[partId];
    if (part === undefined) continue;
    child.matrix.fromArray(part.meshWorldMatrix);
    child.matrixWorldNeedsUpdate = true;
  }
}

/** Disposes all GPU resources owned by an entity group and detaches its children. */
export function disposeEntityGroup(group: THREE.Group): void {
  const entityKind = group.userData["entityKind"];
  if (
    entityKind === "steve" ||
    entityKind === "alex" ||
    group.userData["isEntityGroup"] !== true
  ) {
    disposeSteveGroup(group);
    return;
  }

  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  for (const child of [...group.children]) {
    if (child instanceof THREE.Mesh) {
      geometries.add(child.geometry);
      if (Array.isArray(child.material)) {
        for (const mat of child.material) materials.add(mat);
      } else {
        materials.add(child.material);
      }
    }
    group.remove(child);
  }
  for (const geometry of geometries) {
    geometry.dispose();
  }
  for (const material of materials) {
    material.dispose();
  }
  const texture = group.userData["texture"];
  if (texture instanceof THREE.Texture) {
    texture.dispose();
    delete group.userData["texture"];
  }
  delete group.userData["material"];
  delete group.userData["isEntityGroup"];
  delete group.userData["entityKind"];
}
