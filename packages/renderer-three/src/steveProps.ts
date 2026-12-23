// packages/renderer-three/src/steveProps.ts
// Pixel-art face expression overlays (8x8) and voxel held items/tools attached to character hands.
// Pure TypeScript with zero DOM/canvas dependencies — works identically in WebGL and Node.js Vitest.

import * as THREE from "three";

export type FaceExpression = "normal" | "blink" | "happy" | "surprised" | "angry";

export const FACE_EXPRESSION_LIST: readonly FaceExpression[] = [
  "normal",
  "blink",
  "happy",
  "surprised",
  "angry",
];

export type HeldItemId =
  | "none"
  | "diamond_sword"
  | "iron_pickaxe"
  | "torch"
  | "grass_block";

export const HELD_ITEM_LIST: readonly HeldItemId[] = [
  "none",
  "diamond_sword",
  "iron_pickaxe",
  "torch",
  "grass_block",
];

function hexToRgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
}

const EXPR_LEGEND: Readonly<Record<string, readonly [number, number, number]>> = {
  E: hexToRgb(0x1f140d), // closed eyes / brows
  W: hexToRgb(0xffffff), // eye whites
  P: hexToRgb(0x3b33a6), // pupils
  S: hexToRgb(0xc9936d), // skin patch
  M: hexToRgb(0x2a1410), // mouth dark interior
  R: hexToRgb(0xe89ea0), // tongue / smile accent
};

const EXPR_GRIDS: Readonly<Record<Exclude<FaceExpression, "normal">, readonly string[]>> = {
  blink: [
    "........",
    "........",
    "........",
    "SSSSSSSS",
    "SEESSEES",
    "........",
    "........",
    "........",
  ],
  happy: [
    "........",
    "........",
    "........",
    "SEESSEES",
    "E..EE..E",
    "........",
    "..RRRR..",
    "...MM...",
  ],
  surprised: [
    "........",
    "........",
    ".EE..EE.",
    ".WW..WW.",
    ".WP..PW.",
    "........",
    "...MM...",
    "...MM...",
  ],
  angry: [
    "........",
    "........",
    "E......E",
    ".EE..EE.",
    ".WP..PW.",
    "........",
    "..MMMM..",
    "........",
  ],
};

/**
 * Generates an 8x8 RGBA DataTexture for the given face expression overlay.
 * Returns `null` for `"normal"` (uses the character's base skin face unmodified).
 */
export function createExpressionOverlayTexture(
  expression: FaceExpression,
): THREE.DataTexture | null {
  if (expression === "normal") return null;

  const size = 8;
  const pixels = new Uint8Array(size * size * 4);
  const rows = EXPR_GRIDS[expression];
  for (let y = 0; y < size; y++) {
    const row = rows[y] ?? "";
    const dataY = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const ch = row[x] ?? ".";
      const rgb = EXPR_LEGEND[ch];
      if (!rgb) continue;
      const offset = (dataY * size + x) * 4;
      pixels[offset] = rgb[0];
      pixels[offset + 1] = rgb[1];
      pixels[offset + 2] = rgb[2];
      pixels[offset + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  tex.name = `expression_${expression}`;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a lightweight voxel prop mesh for the character's right hand bone.
 * Positioned relative to the arm mesh center (hand bottom is at y = -0.375).
 */
export function createHeldItemGroup(itemId: HeldItemId): THREE.Group | null {
  if (itemId === "none") return null;

  const group = new THREE.Group();
  group.name = `heldItem_${itemId}`;

  const addBox = (
    w: number,
    h: number,
    d: number,
    colorHex: number,
    x: number,
    y: number,
    z: number,
    emissiveHex?: number,
  ): void => {
    const geo = new THREE.BoxGeometry(w, h, d);
    const mat = new THREE.MeshStandardMaterial({
      color: colorHex,
      roughness: 0.7,
      metalness: emissiveHex !== undefined ? 0.0 : 0.1,
      ...(emissiveHex !== undefined
        ? { emissive: emissiveHex, emissiveIntensity: 0.9 }
        : {}),
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    group.add(m);
  };

  switch (itemId) {
    case "diamond_sword":
      // Handle
      addBox(0.07, 0.22, 0.07, 0x5c3c24, 0, 0.02, 0.06);
      // Crossguard
      addBox(0.24, 0.07, 0.08, 0x1d8a86, 0, 0.14, 0.06);
      // Blade
      addBox(0.11, 0.54, 0.05, 0x4ee6dc, 0, 0.43, 0.06);
      // Tip highlight
      addBox(0.07, 0.08, 0.05, 0xb8fffb, 0, 0.72, 0.06);
      group.position.set(0, -0.32, 0.1);
      group.rotation.x = Math.PI * 0.36;
      break;

    case "iron_pickaxe":
      // Handle
      addBox(0.065, 0.62, 0.065, 0x6b4728, 0, 0.2, 0.06);
      // Curved pick head
      addBox(0.42, 0.09, 0.08, 0xd4d8dc, 0, 0.48, 0.06);
      addBox(0.1, 0.12, 0.08, 0xa8aeb5, -0.22, 0.42, 0.06);
      addBox(0.1, 0.12, 0.08, 0xa8aeb5, 0.22, 0.42, 0.06);
      group.position.set(0, -0.32, 0.1);
      group.rotation.x = Math.PI * 0.38;
      break;

    case "torch":
      // Wooden stick
      addBox(0.09, 0.44, 0.09, 0x6e4b2a, 0, 0.12, 0.05);
      // Glowing flame head
      addBox(0.11, 0.14, 0.11, 0xffd24a, 0, 0.38, 0.05, 0xff9f1a);
      addBox(0.07, 0.08, 0.07, 0xfff8b8, 0, 0.47, 0.05, 0xffdd55);
      group.position.set(0, -0.32, 0.1);
      group.rotation.x = Math.PI * 0.3;
      break;

    case "grass_block":
      // Mini held grass block
      addBox(0.28, 0.2, 0.28, 0x866043, 0, 0, 0);
      addBox(0.28, 0.09, 0.28, 0x62ab34, 0, 0.145, 0);
      group.position.set(0, -0.34, 0.18);
      break;
  }

  return group;
}

export function disposeHeldItemGroup(group: THREE.Group | null): void {
  if (!group) return;
  for (const child of [...group.children]) {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      if (Array.isArray(child.material)) {
        for (const m of child.material) m.dispose();
      } else {
        child.material.dispose();
      }
    }
    group.remove(child);
  }
}
