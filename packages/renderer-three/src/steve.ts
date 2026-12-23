// packages/renderer-three/src/steve.ts
// Steve 6-box rig builder, matrix updater, selection highlighter, and explicit resource disposer.

import * as THREE from "three";
import {
  STEVE_V1_PARTS,
  type EvaluatedPart,
  type RigPartId,
} from "@minecraft-animation-engine/core";
import {
  applySteveSkinUVs,
  createDefaultSteveSkinTexture,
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

const SELECTION_EMISSIVE_HEX = 0x1e6b82;
const NO_EMISSIVE_HEX = 0x000000;

export function createSteveGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = "steve";

  const skinTexture = createDefaultSteveSkinTexture();
  group.userData["skinTexture"] = skinTexture;

  for (const partId of STEVE_MESH_PART_IDS) {
    const partDef = STEVE_V1_PARTS.find((p) => p.id === partId);
    const size = partDef?.size ?? [0.25, 0.75, 0.25];
    const geometry = new THREE.BoxGeometry(size[0], size[1], size[2]);
    applySteveSkinUVs(geometry, partId);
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
  }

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

  return group;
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
}

export function setSteveSkinPreset(
  group: THREE.Group,
  preset: CharacterSkinPreset,
): void {
  const tex = createCharacterSkinTexture(preset);
  setSteveSkinTexture(group, tex);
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
  const skinTexture = group.userData["skinTexture"];
  if (skinTexture instanceof THREE.Texture) {
    skinTexture.dispose();
    delete group.userData["skinTexture"];
  }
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
