// packages/renderer-three/src/characterSkins.ts
// Built-in procedural 64x64 pixel-art skins for Steve, Alex, Zombie, Skeleton, and Creeper.
// All share the exact STEVE_SKIN_FACE_RECTS UV layout so swapping skins is instantaneous.

import * as THREE from "three";
import {
  STEVE_SKIN_FACE_RECTS,
  STEVE_SKIN_OVERLAY_FACE_RECTS,
  STEVE_SKIN_SIZE,
  generateDefaultSteveSkinPixels,
} from "./steveSkin.js";

export type CharacterSkinPreset =
  | "steve"
  | "alex"
  | "zombie"
  | "skeleton"
  | "creeper";

export const CHARACTER_SKIN_LIST: readonly CharacterSkinPreset[] = [
  "steve",
  "alex",
  "zombie",
  "skeleton",
  "creeper",
];

function hexToRgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
}

function paintRect(
  pixels: Uint8Array<ArrayBuffer>,
  rect: { x: number; y: number; w: number; h: number },
  rgb: readonly [number, number, number],
): void {
  for (let dy = 0; dy < rect.h; dy++) {
    const dataY = STEVE_SKIN_SIZE - 1 - (rect.y + dy);
    for (let dx = 0; dx < rect.w; dx++) {
      const offset = (dataY * STEVE_SKIN_SIZE + (rect.x + dx)) * 4;
      pixels[offset] = rgb[0];
      pixels[offset + 1] = rgb[1];
      pixels[offset + 2] = rgb[2];
      pixels[offset + 3] = 255;
    }
  }
}

function paintGrid(
  pixels: Uint8Array<ArrayBuffer>,
  rect: { x: number; y: number; w: number; h: number },
  rows: readonly string[],
  legend: Readonly<Record<string, readonly [number, number, number]>>,
): void {
  for (let dy = 0; dy < rect.h; dy++) {
    const row = rows[dy] ?? "";
    const dataY = STEVE_SKIN_SIZE - 1 - (rect.y + dy);
    for (let dx = 0; dx < rect.w; dx++) {
      const ch = row[dx] ?? ".";
      const rgb = legend[ch];
      if (!rgb) continue;
      const offset = (dataY * STEVE_SKIN_SIZE + (rect.x + dx)) * 4;
      pixels[offset] = rgb[0];
      pixels[offset + 1] = rgb[1];
      pixels[offset + 2] = rgb[2];
      pixels[offset + 3] = 255;
    }
  }
}

function fillPart(
  pixels: Uint8Array<ArrayBuffer>,
  partId: keyof typeof STEVE_SKIN_FACE_RECTS,
  rgb: readonly [number, number, number],
): void {
  for (const r of STEVE_SKIN_FACE_RECTS[partId]) {
    paintRect(pixels, r, rgb);
  }
}

function fillOverlayPart(
  pixels: Uint8Array<ArrayBuffer>,
  partId: keyof typeof STEVE_SKIN_FACE_RECTS,
  rgb: readonly [number, number, number],
): void {
  for (const r of STEVE_SKIN_OVERLAY_FACE_RECTS[partId]) {
    paintRect(pixels, r, rgb);
  }
}

export function generateCharacterSkinPixels(
  preset: CharacterSkinPreset,
): Uint8Array<ArrayBuffer> {
  if (preset === "steve") {
    return generateDefaultSteveSkinPixels();
  }

  const pixels = new Uint8Array(STEVE_SKIN_SIZE * STEVE_SKIN_SIZE * 4);

  if (preset === "alex") {
    const legend = {
      H: hexToRgb(0xd4712a),
      h: hexToRgb(0xb8581c),
      S: hexToRgb(0xf1c29d),
      s: hexToRgb(0xe0ae88),
      E: hexToRgb(0x3b7a3d),
      W: hexToRgb(0xffffff),
      M: hexToRgb(0xbb7d62),
      G: hexToRgb(0x5d8d3b),
      g: hexToRgb(0x47702b),
      B: hexToRgb(0x6b4728),
      b: hexToRgb(0x4d331d),
    };
    fillPart(pixels, "head", legend.H);
    paintGrid(
      pixels,
      STEVE_SKIN_FACE_RECTS.head[4],
      [
        "HHHHhHHH",
        "HhhHHHHh",
        "hHSSSSSH",
        "SSSSSSSs",
        "sWEssEWs",
        "ssssssss",
        "sssMMsss",
        "sSSSSSSs",
      ],
      legend,
    );
    fillPart(pixels, "torso", legend.G);
    paintGrid(
      pixels,
      STEVE_SKIN_FACE_RECTS.torso[4],
      [
        "GGsSSsGG",
        "GGgSSgGG",
        "GgGGGGgG",
        "gGGGGGGg",
        "GGggggGG",
        "GGGGGGGG",
        "GgGGGGgG",
        "gGGGGGGg",
        "BBBBBBBB",
        "bBBBBBBb",
        "bBBbbBBb",
        "bbbbbbbb",
      ],
      legend,
    );
    for (const arm of ["leftArm", "rightArm"] as const) {
      fillPart(pixels, arm, legend.S);
      paintRect(pixels, STEVE_SKIN_FACE_RECTS[arm][2], legend.G);
      for (const f of [0, 1, 4, 5] as const) {
        const r = STEVE_SKIN_FACE_RECTS[arm][f];
        paintRect(pixels, { x: r.x, y: r.y, w: r.w, h: 4 }, legend.G);
      }
    }
    for (const leg of ["leftLeg", "rightLeg"] as const) {
      fillPart(pixels, leg, legend.B);
      for (const f of [0, 1, 4, 5] as const) {
        const r = STEVE_SKIN_FACE_RECTS[leg][f];
        paintRect(pixels, { x: r.x, y: r.y + 10, w: r.w, h: 2 }, hexToRgb(0x4a4a4a));
      }
    }
    // Second layer: hair, tunic jacket, sleeves, trousers.
    fillOverlayPart(pixels, "head", hexToRgb(0xc4631f));
    fillOverlayPart(pixels, "torso", hexToRgb(0x4f7a32));
    fillOverlayPart(pixels, "leftArm", hexToRgb(0x4f7a32));
    fillOverlayPart(pixels, "rightArm", hexToRgb(0x4f7a32));
    fillOverlayPart(pixels, "leftLeg", hexToRgb(0x553720));
    fillOverlayPart(pixels, "rightLeg", hexToRgb(0x553720));
    return pixels;
  }

  if (preset === "zombie") {
    const legend = {
      Z: hexToRgb(0x528246),
      z: hexToRgb(0x3f6935),
      d: hexToRgb(0x2d4f25),
      E: hexToRgb(0x101c0e),
      T: hexToRgb(0x008f99),
      t: hexToRgb(0x00717a),
      P: hexToRgb(0x2d3373),
      p: hexToRgb(0x202454),
    };
    fillPart(pixels, "head", legend.Z);
    paintGrid(
      pixels,
      STEVE_SKIN_FACE_RECTS.head[4],
      [
        "zZZzZZzZ",
        "ZZzZZzZZ",
        "zZZZZZZz",
        "ZzzZZzzZ",
        "zEEzzEEz",
        "ZZzddzZZ",
        "ZzZZZZzZ",
        "zZZzzZZz",
      ],
      legend,
    );
    fillPart(pixels, "torso", legend.T);
    for (const arm of ["leftArm", "rightArm"] as const) {
      fillPart(pixels, arm, legend.Z);
      for (const f of [0, 1, 4, 5] as const) {
        const r = STEVE_SKIN_FACE_RECTS[arm][f];
        paintRect(pixels, { x: r.x, y: r.y, w: r.w, h: 4 }, legend.T);
      }
    }
    for (const leg of ["leftLeg", "rightLeg"] as const) {
      fillPart(pixels, leg, legend.P);
      for (const f of [0, 1, 4, 5] as const) {
        const r = STEVE_SKIN_FACE_RECTS[leg][f];
        paintRect(pixels, { x: r.x, y: r.y + 10, w: r.w, h: 2 }, legend.p);
      }
    }
    // Second layer: ragged hair/hat, shirt jacket, sleeves, trousers.
    fillOverlayPart(pixels, "head", hexToRgb(0x395c30));
    fillOverlayPart(pixels, "torso", hexToRgb(0x006872));
    fillOverlayPart(pixels, "leftArm", hexToRgb(0x4a763f));
    fillOverlayPart(pixels, "rightArm", hexToRgb(0x4a763f));
    fillOverlayPart(pixels, "leftLeg", hexToRgb(0x1b1f49));
    fillOverlayPart(pixels, "rightLeg", hexToRgb(0x1b1f49));
    return pixels;
  }

  if (preset === "skeleton") {
    const legend = {
      B: hexToRgb(0xdcdcdc),
      b: hexToRgb(0xb8b8b8),
      d: hexToRgb(0x888888),
      E: hexToRgb(0x222222),
    };
    fillPart(pixels, "head", legend.B);
    paintGrid(
      pixels,
      STEVE_SKIN_FACE_RECTS.head[4],
      [
        "bBBBBBBb",
        "BBbBBbBB",
        "BBBBBBBB",
        "BBBBBBBB",
        "bEEbbEEb",
        "BBBEEBBB",
        "bEEEEEEb",
        "bbBBBBbb",
      ],
      legend,
    );
    fillPart(pixels, "torso", legend.b);
    paintGrid(
      pixels,
      STEVE_SKIN_FACE_RECTS.torso[4],
      [
        "BBBBBBBB",
        "BBdBBdBB",
        "BBBBBBBB",
        "bBddddBb",
        "BBBBBBBB",
        "bBddddBb",
        "BBBBBBBB",
        "bBddddBb",
        "BBBBBBBB",
        "bddddddB",
        "BBBBBBBB",
        "bbBBBBbb",
      ],
      legend,
    );
    fillPart(pixels, "leftArm", legend.B);
    fillPart(pixels, "rightArm", legend.B);
    fillPart(pixels, "leftLeg", legend.b);
    fillPart(pixels, "rightLeg", legend.b);
    // Second layer: pale skull-cap, ribcage shell, bone sleeves and shin guards.
    fillOverlayPart(pixels, "head", hexToRgb(0xe8e8e8));
    fillOverlayPart(pixels, "torso", hexToRgb(0xcccccc));
    fillOverlayPart(pixels, "leftArm", hexToRgb(0xcccccc));
    fillOverlayPart(pixels, "rightArm", hexToRgb(0xcccccc));
    fillOverlayPart(pixels, "leftLeg", hexToRgb(0x9a9a9a));
    fillOverlayPart(pixels, "rightLeg", hexToRgb(0x9a9a9a));
    return pixels;
  }

  // Creeper
  const legend = {
    C: hexToRgb(0x4cb83c),
    c: hexToRgb(0x3a942c),
    l: hexToRgb(0x6bd45b),
    E: hexToRgb(0x111111),
  };
  fillPart(pixels, "head", legend.C);
  paintGrid(
    pixels,
    STEVE_SKIN_FACE_RECTS.head[4],
    [
      "cClCCcCl",
      "ClCCCCcC",
      "cEEccEEc",
      "CEECcEEC",
      "cCcEEcCc",
      "ClEEEEcC",
      "cCEEEECc",
      "ClEccEcl",
    ],
    legend,
  );
  fillPart(pixels, "torso", legend.C);
  fillPart(pixels, "leftArm", legend.c);
  fillPart(pixels, "rightArm", legend.c);
  fillPart(pixels, "leftLeg", legend.C);
  fillPart(pixels, "rightLeg", legend.C);
  // Second layer: mottled leaf shell across all parts.
  fillOverlayPart(pixels, "head", hexToRgb(0x5fca4d));
  fillOverlayPart(pixels, "torso", hexToRgb(0x46a836));
  fillOverlayPart(pixels, "leftArm", hexToRgb(0x5fca4d));
  fillOverlayPart(pixels, "rightArm", hexToRgb(0x5fca4d));
  fillOverlayPart(pixels, "leftLeg", hexToRgb(0x46a836));
  fillOverlayPart(pixels, "rightLeg", hexToRgb(0x46a836));
  return pixels;
}

export function createCharacterSkinTexture(
  preset: CharacterSkinPreset,
): THREE.DataTexture {
  const data = generateCharacterSkinPixels(preset);
  const texture = new THREE.DataTexture(
    data,
    STEVE_SKIN_SIZE,
    STEVE_SKIN_SIZE,
    THREE.RGBAFormat,
  );
  texture.name = `characterSkin_${preset}`;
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
