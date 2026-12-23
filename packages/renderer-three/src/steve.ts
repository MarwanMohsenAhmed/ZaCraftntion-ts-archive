// packages/renderer-three/src/steve.ts
// Steve 6-box rig builder, outer skin layer, slim/classic variants, capes/elytra,
// matrix updater, selection highlighter, and explicit resource disposer.

import * as THREE from "three";
import {
  STEVE_V1_PARTS,
  type EvaluatedPart,
  type RigPartId,
} from "@minecraft-animation-engine/core";
import {
  STEVE_SKIN_FACE_RECTS,
  STEVE_SKIN_OVERLAY_FACE_RECTS,
  STEVE_SKIN_SIZE,
  applySteveSkinUVs,
  createDefaultSteveSkinTexture,
  type SteveSkinLayer,
  type SteveSkinPartId,
} from "./steveSkin.js";
import {
  createCharacterSkinTexture,
  type CharacterSkinPreset,
} from "./characterSkins.js";
import {
  createExpressionOverlayTexture,
  createHeldItemGroup,
  disposeHeldItemGroup,
  type FaceExpression,
  type HeldItemId,
} from "./steveProps.js";

export type SteveMeshPartId = Exclude<RigPartId, "root">;

export const STEVE_MESH_PART_IDS: readonly SteveMeshPartId[] = [
  "torso",
  "head",
  "leftArm",
  "rightArm",
  "leftLeg",
  "rightLeg",
];

export type SteveModelVariant = "classic" | "slim";

export interface SteveGroupOptions {
  variant?: SteveModelVariant;
}

export type CapeMode = "none" | "cape" | "elytra";

export interface SteveCapeSwayOptions {
  speed?: number;
  verticalSpeed?: number;
  timeSeconds?: number;
  dtSeconds?: number;
}

const SELECTION_EMISSIVE_HEX = 0x1e6b82;
const NO_EMISSIVE_HEX = 0x000000;

const ARM_PART_IDS = ["leftArm", "rightArm"] as const;

const CLASSIC_ARM_SIZE: readonly [number, number, number] = [0.25, 0.75, 0.25];
const SLIM_ARM_SIZE: readonly [number, number, number] = [0.1875, 0.75, 0.25];
/** Total per-axis inflation for the outer skin layer (+0.5 px on each side). */
const OVERLAY_INFLATE = 0.0625;

/** Alex is the only built-in slim-armed preset; all others use classic arms. */
export function isSlimSkinPreset(preset: CharacterSkinPreset): boolean {
  return preset === "alex";
}

function isArmPart(partId: SteveMeshPartId): partId is (typeof ARM_PART_IDS)[number] {
  return partId === "leftArm" || partId === "rightArm";
}

function getPartDesignSize(
  partId: SteveMeshPartId,
  variant: SteveModelVariant,
): readonly [number, number, number] {
  if (isArmPart(partId) && variant === "slim") {
    return SLIM_ARM_SIZE;
  }
  if (isArmPart(partId)) {
    return CLASSIC_ARM_SIZE;
  }
  const partDef = STEVE_V1_PARTS.find((p) => p.id === partId);
  const size = partDef?.size ?? [0.25, 0.75, 0.25];
  return [size[0], size[1], size[2]];
}

/**
 * Applies standard skin UVs, slicing the arm faces down to the classic 3px slim
 * arm width (left 3px of each 4px arm face).
 */
function applySlimArmUVs(
  geometry: THREE.BoxGeometry,
  partId: SteveMeshPartId,
  layer: SteveSkinLayer,
): void {
  applySteveSkinUVs(geometry, partId, layer);
  if (!isArmPart(partId)) return;
  const rects = layer === "overlay" ? STEVE_SKIN_OVERLAY_FACE_RECTS : STEVE_SKIN_FACE_RECTS;
  const armRects = rects[partId];
  const uvAttr = geometry.getAttribute("uv") as THREE.BufferAttribute;
  const inv = 1 / STEVE_SKIN_SIZE;
  const halfTexel = 0.25 * inv;
  for (let face = 0; face < 6; face++) {
    const rect = armRects[face]!;
    const width = Math.min(3, rect.w);
    const u0 = rect.x * inv + halfTexel;
    const u1 = (rect.x + width) * inv - halfTexel;
    const vTop = (STEVE_SKIN_SIZE - rect.y) * inv - halfTexel;
    const vBottom = (STEVE_SKIN_SIZE - (rect.y + rect.h)) * inv + halfTexel;
    const baseVertex = face * 4;
    uvAttr.setXY(baseVertex + 0, u0, vTop);
    uvAttr.setXY(baseVertex + 1, u1, vTop);
    uvAttr.setXY(baseVertex + 2, u0, vBottom);
    uvAttr.setXY(baseVertex + 3, u1, vBottom);
  }
  uvAttr.needsUpdate = true;
}

function applyPartUVs(
  geometry: THREE.BoxGeometry,
  partId: SteveSkinPartId,
  layer: SteveSkinLayer,
  variant: SteveModelVariant,
): void {
  if (variant === "slim" && isArmPart(partId as SteveMeshPartId)) {
    applySlimArmUVs(geometry, partId as SteveMeshPartId, layer);
  } else {
    applySteveSkinUVs(geometry, partId, layer);
  }
}

export function createSteveGroup(options: SteveGroupOptions = {}): THREE.Group {
  const variant: SteveModelVariant = options.variant ?? "classic";
  const group = new THREE.Group();
  group.name = "steve";
  group.userData["variant"] = variant;

  const skinTexture = createDefaultSteveSkinTexture();
  group.userData["skinTexture"] = skinTexture;

  const overlayMeshes: THREE.Mesh[] = [];

  for (const partId of STEVE_MESH_PART_IDS) {
    const size = getPartDesignSize(partId, variant);
    const geometry = new THREE.BoxGeometry(size[0], size[1], size[2]);
    applyPartUVs(geometry, partId, "base", variant);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: skinTexture,
      roughness: 0.85,
      metalness: 0.0,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = partId;
    mesh.userData = { partId };
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);

    // Inflated second-layer shell inheriting the evaluated part matrix.
    const overlaySize = [
      size[0] + OVERLAY_INFLATE,
      size[1] + OVERLAY_INFLATE,
      size[2] + OVERLAY_INFLATE,
    ] as const;
    const overlayGeometry = new THREE.BoxGeometry(overlaySize[0], overlaySize[1], overlaySize[2]);
    applyPartUVs(overlayGeometry, partId, "overlay", variant);
    const overlayMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: skinTexture,
      alphaTest: 0.5,
      transparent: false,
      side: THREE.FrontSide,
      roughness: 0.85,
      metalness: 0.0,
    });
    const overlayMesh = new THREE.Mesh(overlayGeometry, overlayMaterial);
    overlayMesh.name = `${partId}_overlay`;
    overlayMesh.userData = { partId, isSkinOverlay: true };
    overlayMesh.castShadow = false;
    overlayMesh.receiveShadow = false;
    mesh.add(overlayMesh);
    overlayMeshes.push(overlayMesh);
  }

  group.userData["overlayMeshes"] = overlayMeshes;

  // Face expression overlay plane sitting just in front of Steve's +Z face
  const exprGeo = new THREE.PlaneGeometry(0.502, 0.502);
  const exprMat = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
  });
  const exprMesh = new THREE.Mesh(exprGeo, exprMat);
  exprMesh.name = "expressionOverlay";
  exprMesh.position.set(0, 0, 0.252);
  exprMesh.visible = false;
  const headMesh = group.getObjectByName("head");
  if (headMesh instanceof THREE.Mesh) {
    headMesh.add(exprMesh);
  }
  group.userData["expressionMesh"] = exprMesh;

  group.userData["capeMode"] = "none" satisfies CapeMode;

  return group;
}

/**
 * Rebuilds the arm base + overlay geometries for the requested classic (4px) or slim (3px) model.
 */
export function setSteveVariant(group: THREE.Group, variant: SteveModelVariant): void {
  group.userData["variant"] = variant;

  for (const partId of ARM_PART_IDS) {
    const base = group.getObjectByName(partId);
    if (!(base instanceof THREE.Mesh)) continue;
    const size = variant === "slim" ? SLIM_ARM_SIZE : CLASSIC_ARM_SIZE;

    const nextGeometry = new THREE.BoxGeometry(size[0], size[1], size[2]);
    applyPartUVs(nextGeometry, partId, "base", variant);
    const prevGeometry = base.geometry;
    base.geometry = nextGeometry;
    prevGeometry.dispose();

    const overlay = base.getObjectByName(`${partId}_overlay`);
    if (overlay instanceof THREE.Mesh) {
      const overlayGeometry = new THREE.BoxGeometry(
        size[0] + OVERLAY_INFLATE,
        size[1] + OVERLAY_INFLATE,
        size[2] + OVERLAY_INFLATE,
      );
      applyPartUVs(overlayGeometry, partId, "overlay", variant);
      const prevOverlayGeometry = overlay.geometry;
      overlay.geometry = overlayGeometry;
      prevOverlayGeometry.dispose();
    }
  }
}

export function setSteveSkinTexture(
  group: THREE.Group,
  newTexture: THREE.Texture,
): void {
  const prev = group.userData["skinTexture"];
  if (prev instanceof THREE.Texture && prev !== newTexture) {
    prev.dispose();
  }
  group.userData["skinTexture"] = newTexture;
  for (const partId of STEVE_MESH_PART_IDS) {
    const child = group.getObjectByName(partId);
    if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
      child.material.map = newTexture;
      child.material.needsUpdate = true;
    }
  }
  const overlays = group.userData["overlayMeshes"];
  if (Array.isArray(overlays)) {
    for (const overlay of overlays) {
      if (overlay instanceof THREE.Mesh && overlay.material instanceof THREE.MeshStandardMaterial) {
        overlay.material.map = newTexture;
        overlay.material.needsUpdate = true;
      }
    }
  }
}

export function setSteveSkinPreset(
  group: THREE.Group,
  preset: CharacterSkinPreset,
): void {
  const tex = createCharacterSkinTexture(preset);
  setSteveSkinTexture(group, tex);
  setSteveVariant(group, isSlimSkinPreset(preset) ? "slim" : "classic");
}

export function setSteveExpression(
  group: THREE.Group,
  expression: FaceExpression,
): void {
  const exprMesh = group.userData["expressionMesh"];
  if (!(exprMesh instanceof THREE.Mesh)) return;
  const mat = exprMesh.material as THREE.MeshBasicMaterial;
  const prevTex = mat.map;
  if (prevTex instanceof THREE.Texture) {
    prevTex.dispose();
    mat.map = null;
  }
  const nextTex = createExpressionOverlayTexture(expression);
  if (nextTex === null) {
    exprMesh.visible = false;
  } else {
    mat.map = nextTex;
    mat.needsUpdate = true;
    exprMesh.visible = true;
  }
}

export function setSteveHeldItem(
  group: THREE.Group,
  itemId: HeldItemId,
): void {
  const rightArm = group.getObjectByName("rightArm");
  if (!(rightArm instanceof THREE.Mesh)) return;
  const prev = group.userData["heldItemGroup"] as THREE.Group | undefined;
  if (prev) {
    rightArm.remove(prev);
    disposeHeldItemGroup(prev);
    delete group.userData["heldItemGroup"];
  }
  const next = createHeldItemGroup(itemId);
  if (next) {
    rightArm.add(next);
    group.userData["heldItemGroup"] = next;
  }
}

function createCapeTexture(mode: Exclude<CapeMode, "none">): THREE.DataTexture {
  const width = 16;
  const height = 20;
  const data = new Uint8Array(width * height * 4);
  const put = (x: number, y: number, r: number, g: number, b: number): void => {
    const offset = (y * width + x) * 4;
    data[offset] = r;
    data[offset + 1] = g;
    data[offset + 2] = b;
    data[offset + 3] = 255;
  };

  if (mode === "cape") {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const border = x === 0 || x === width - 1 || y === height - 1;
        const stripe = y === 0 || y === 1;
        const emblem = x >= 6 && x <= 9 && y >= 5 && y <= 12;
        if (border || stripe) {
          put(x, y, 28, 22, 24);
        } else if (emblem && (x === 6 || x === 9 || y === 5 || y === 12 || (y >= 7 && y <= 10 && x >= 7 && x <= 8))) {
          put(x, y, 40, 32, 34);
        } else {
          const shade = ((x + y) % 5 === 0) ? 150 : 176;
          put(x, y, shade, 24, 28);
        }
      }
    }
  } else {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const seam = x === width / 2 - 1 || x === width / 2;
        const segment = y % 5 === 0;
        if (seam) {
          put(x, y, 72, 78, 86);
        } else if (segment) {
          put(x, y, 96, 102, 110);
        } else {
          const ridge = (x + y) % 3 === 0;
          const v = ridge ? 148 : 132;
          put(x, y, v, v + 4, v + 10);
        }
      }
    }
  }

  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.name = mode === "cape" ? "steveCapeTexture" : "steveElytraTexture";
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

function disposeCape(group: THREE.Group): void {
  const cape = group.userData["capeMesh"];
  if (cape instanceof THREE.Mesh) {
    const material = cape.material;
    if (Array.isArray(material)) {
      for (const mat of material) {
        if (mat instanceof THREE.MeshStandardMaterial && mat.map instanceof THREE.Texture) {
          mat.map.dispose();
          mat.map = null;
        }
        mat.dispose();
      }
    } else if (material instanceof THREE.MeshStandardMaterial) {
      if (material.map instanceof THREE.Texture) {
        material.map.dispose();
        material.map = null;
      }
      material.dispose();
    }
    cape.geometry.dispose();
    cape.parent?.remove(cape);
  }
  delete group.userData["capeMesh"];
  delete group.userData["capeTexture"];
}

export function setSteveCapeMode(group: THREE.Group, mode: CapeMode): void {
  disposeCape(group);
  group.userData["capeMode"] = mode;
  if (mode === "none") return;

  const torso = group.getObjectByName("torso");
  if (!(torso instanceof THREE.Mesh)) return;

  const isCape = mode === "cape";
  const width = isCape ? 0.45 : 0.56;
  const height = isCape ? 0.65 : 0.55;
  const depth = isCape ? 0.025 : 0.05;
  const geometry = new THREE.BoxGeometry(width, height, depth);
  // Shift so the mesh origin sits at the top edge (shoulder attachment pivot).
  geometry.translate(0, -height / 2, 0);

  const texture = createCapeTexture(mode);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: texture,
    roughness: 0.85,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = mode;
  mesh.userData = { isCape: true, capeMode: mode };
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  // Torso local space: top at shoulder (y = 0.375), just behind the back face (z = -0.125).
  mesh.position.set(0, 0.375, -0.14);
  torso.add(mesh);

  group.userData["capeMesh"] = mesh;
  group.userData["capeTexture"] = texture;
}

/**
 * Deterministic, frame-rate-independent damped sway for the attached cape/elytra.
 * Speed drives the trailing angle targets; with zero speed the attachment relaxes
 * back toward its rest pose (angle 0).
 */
export function updateSteveCapeSway(group: THREE.Group, opts: SteveCapeSwayOptions = {}): void {
  const cape = group.userData["capeMesh"];
  if (!(cape instanceof THREE.Mesh)) return;

  const speed = opts.speed ?? 0;
  const verticalSpeed = opts.verticalSpeed ?? 0;
  const time = opts.timeSeconds ?? 0;
  const dt = opts.dtSeconds ?? 1 / 60;
  if (!(dt > 0)) return;
  const clampedDt = Math.min(dt, 0.25);

  const horizontal = Math.abs(speed);
  const activity = Math.min(1, horizontal / 4 + Math.abs(verticalSpeed) / 4);
  const flutter = Math.sin(time * 9) * 0.06 * activity;

  const targetX = THREE.MathUtils.clamp(
    0.14 * horizontal + 0.05 * verticalSpeed + flutter,
    -1.1,
    1.1,
  );
  const targetZ = THREE.MathUtils.clamp(
    -0.06 * speed + Math.cos(time * 7) * 0.04 * activity,
    -0.7,
    0.7,
  );

  // Exponential smoothing: deterministic for a given dt, stable for long frames.
  const blend = 1 - Math.exp(-8 * clampedDt);
  cape.rotation.x += (targetX - cape.rotation.x) * blend;
  cape.rotation.z += (targetZ - cape.rotation.z) * blend;
}

export function updateSteveFromEvaluated(
  group: THREE.Group,
  rig: Record<RigPartId, EvaluatedPart>,
): void {
  for (const partId of STEVE_MESH_PART_IDS) {
    const child = group.getObjectByName(partId);
    const part = rig[partId];
    if (child instanceof THREE.Mesh && part !== undefined) {
      child.matrix.fromArray(part.meshWorldMatrix);
      child.matrixWorldNeedsUpdate = true;
    }
  }
}

/**
 * Applies a subtle emissive highlight to the selected Steve part (or all parts when "root" is selected).
 */
export function setSteveSelectionHighlight(
  group: THREE.Group,
  selectedPartId: RigPartId | null,
): void {
  for (const partId of STEVE_MESH_PART_IDS) {
    const child = group.getObjectByName(partId);
    if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
      const highlighted =
        selectedPartId !== null &&
        (selectedPartId === "root" || selectedPartId === partId);
      child.material.emissive.setHex(highlighted ? SELECTION_EMISSIVE_HEX : NO_EMISSIVE_HEX);
    }
  }
}

export function disposeSteveGroup(group: THREE.Group): void {
  disposeCape(group);
  delete group.userData["capeMode"];

  const heldItem = group.userData["heldItemGroup"] as THREE.Group | undefined;
  if (heldItem) {
    heldItem.parent?.remove(heldItem);
    disposeHeldItemGroup(heldItem);
    delete group.userData["heldItemGroup"];
  }
  const exprMesh = group.userData["expressionMesh"];
  if (exprMesh instanceof THREE.Mesh) {
    const mat = exprMesh.material as THREE.MeshBasicMaterial;
    if (mat.map instanceof THREE.Texture) {
      mat.map.dispose();
      mat.map = null;
    }
    mat.dispose();
    exprMesh.geometry.dispose();
    exprMesh.parent?.remove(exprMesh);
    delete group.userData["expressionMesh"];
  }
  const overlays = group.userData["overlayMeshes"];
  if (Array.isArray(overlays)) {
    for (const overlay of overlays) {
      if (overlay instanceof THREE.Mesh) {
        overlay.geometry.dispose();
        if (Array.isArray(overlay.material)) {
          for (const mat of overlay.material) {
            mat.dispose();
          }
        } else {
          overlay.material.dispose();
        }
        overlay.parent?.remove(overlay);
      }
    }
    delete group.userData["overlayMeshes"];
  }
  const skinTexture = group.userData["skinTexture"];
  if (skinTexture instanceof THREE.Texture) {
    skinTexture.dispose();
    delete group.userData["skinTexture"];
  }
  delete group.userData["variant"];
  for (const child of [...group.children]) {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      if (Array.isArray(child.material)) {
        for (const mat of child.material) {
          mat.dispose();
        }
      } else {
        child.material.dispose();
      }
    }
    group.remove(child);
  }
}
