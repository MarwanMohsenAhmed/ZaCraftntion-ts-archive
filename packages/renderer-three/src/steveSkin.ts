// packages/renderer-three/src/steveSkin.ts
// Classic default Steve 64x64 pixel-art skin texture and exact BoxGeometry UV mapper.
// Pure TypeScript with zero DOM/canvas dependencies — works identically in WebGL and Node.js Vitest.

import * as THREE from "three";
import type { RigPartId } from "@minecraft-animation-engine/core";

export type SteveSkinPartId = Exclude<RigPartId, "root">;

export const STEVE_SKIN_SIZE = 64;

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Standard Minecraft 64x64 player skin UV regions (image-space coordinates, y=0 at top)
 * ordered to match `THREE.BoxGeometry` face indices: [+X, -X, +Y, -Y, +Z, -Z].
 *
 * Rig convention: Steve faces `+Z`, so:
 * - `+X` is Steve's LEFT side
 * - `-X` is Steve's RIGHT side
 * - `+Y` is TOP
 * - `-Y` is BOTTOM
 * - `+Z` is FRONT (face)
 * - `-Z` is BACK
 */
export const STEVE_SKIN_FACE_RECTS: Readonly<Record<SteveSkinPartId, readonly [Rect, Rect, Rect, Rect, Rect, Rect]>> = {
  // Head (8x8x8)
  head: [
    { x: 16, y: 8, w: 8, h: 8 }, // +X (left side)
    { x: 0, y: 8, w: 8, h: 8 },  // -X (right side)
    { x: 8, y: 0, w: 8, h: 8 },  // +Y (top hair)
    { x: 16, y: 0, w: 8, h: 8 }, // -Y (bottom chin)
    { x: 8, y: 8, w: 8, h: 8 },  // +Z (face)
    { x: 24, y: 8, w: 8, h: 8 }, // -Z (back hair)
  ],
  // Torso (8x12x4)
  torso: [
    { x: 28, y: 20, w: 4, h: 12 }, // +X (left side)
    { x: 16, y: 20, w: 4, h: 12 }, // -X (right side)
    { x: 20, y: 16, w: 8, h: 4 },  // +Y (shoulders)
    { x: 28, y: 16, w: 8, h: 4 },  // -Y (bottom hem)
    { x: 20, y: 20, w: 8, h: 12 }, // +Z (front shirt)
    { x: 32, y: 20, w: 8, h: 12 }, // -Z (back shirt)
  ],
  // Right Arm (4x12x4) at x = -0.375
  rightArm: [
    { x: 48, y: 20, w: 4, h: 12 }, // +X (inner)
    { x: 40, y: 20, w: 4, h: 12 }, // -X (outer)
    { x: 44, y: 16, w: 4, h: 4 },  // +Y (shoulder top)
    { x: 48, y: 16, w: 4, h: 4 },  // -Y (hand bottom)
    { x: 44, y: 20, w: 4, h: 12 }, // +Z (front)
    { x: 52, y: 20, w: 4, h: 12 }, // -Z (back)
  ],
  // Left Arm (4x12x4) at x = +0.375
  leftArm: [
    { x: 32, y: 52, w: 4, h: 12 }, // +X (outer)
    { x: 40, y: 52, w: 4, h: 12 }, // -X (inner)
    { x: 36, y: 48, w: 4, h: 4 },  // +Y (shoulder top)
    { x: 40, y: 48, w: 4, h: 4 },  // -Y (hand bottom)
    { x: 36, y: 52, w: 4, h: 12 }, // +Z (front)
    { x: 44, y: 52, w: 4, h: 12 }, // -Z (back)
  ],
  // Right Leg (4x12x4) at x = -0.125
  rightLeg: [
    { x: 8, y: 20, w: 4, h: 12 },  // +X (inner)
    { x: 0, y: 20, w: 4, h: 12 },  // -X (outer)
    { x: 4, y: 16, w: 4, h: 4 },   // +Y (hip top)
    { x: 8, y: 16, w: 4, h: 4 },   // -Y (shoe sole)
    { x: 4, y: 20, w: 4, h: 12 },  // +Z (front)
    { x: 12, y: 20, w: 4, h: 12 }, // -Z (back)
  ],
  // Left Leg (4x12x4) at x = +0.125
  leftLeg: [
    { x: 16, y: 52, w: 4, h: 12 }, // +X (outer)
    { x: 24, y: 52, w: 4, h: 12 }, // -X (inner)
    { x: 20, y: 48, w: 4, h: 4 },  // +Y (hip top)
    { x: 24, y: 48, w: 4, h: 4 },  // -Y (shoe sole)
    { x: 20, y: 52, w: 4, h: 12 }, // +Z (front)
    { x: 28, y: 52, w: 4, h: 12 }, // -Z (back)
  ],
};

export type SteveSkinLayer = "base" | "overlay";

/**
 * Standard Minecraft 64x64 second-layer ("overlay") UV regions, in the same face
 * order as `STEVE_SKIN_FACE_RECTS`: [+X, -X, +Y, -Y, +Z, -Z].
 */
export const STEVE_SKIN_OVERLAY_FACE_RECTS: Readonly<Record<SteveSkinPartId, readonly [Rect, Rect, Rect, Rect, Rect, Rect]>> = {
  // Head hat / hair (8x8x8)
  head: [
    { x: 48, y: 8, w: 8, h: 8 },  // +X (left side)
    { x: 32, y: 8, w: 8, h: 8 },  // -X (right side)
    { x: 40, y: 0, w: 8, h: 8 },  // +Y (top)
    { x: 48, y: 0, w: 8, h: 8 },  // -Y (bottom)
    { x: 40, y: 8, w: 8, h: 8 },  // +Z (front)
    { x: 56, y: 8, w: 8, h: 8 },  // -Z (back)
  ],
  // Torso jacket (8x12x4)
  torso: [
    { x: 28, y: 36, w: 4, h: 12 }, // +X (left side)
    { x: 16, y: 36, w: 4, h: 12 }, // -X (right side)
    { x: 20, y: 32, w: 8, h: 4 },  // +Y (top)
    { x: 28, y: 32, w: 8, h: 4 },  // -Y (bottom)
    { x: 20, y: 36, w: 8, h: 12 }, // +Z (front)
    { x: 32, y: 36, w: 8, h: 12 }, // -Z (back)
  ],
  // Right arm sleeve (4x12x4) at x = -0.375
  rightArm: [
    { x: 48, y: 36, w: 4, h: 12 }, // +X (inner)
    { x: 40, y: 36, w: 4, h: 12 }, // -X (outer)
    { x: 44, y: 32, w: 4, h: 4 },  // +Y (shoulder top)
    { x: 48, y: 32, w: 4, h: 4 },  // -Y (hand bottom)
    { x: 44, y: 36, w: 4, h: 12 }, // +Z (front)
    { x: 52, y: 36, w: 4, h: 12 }, // -Z (back)
  ],
  // Left arm sleeve (4x12x4) at x = +0.375
  leftArm: [
    { x: 48, y: 52, w: 4, h: 12 }, // +X (outer)
    { x: 56, y: 52, w: 4, h: 12 }, // -X (inner)
    { x: 52, y: 48, w: 4, h: 4 },  // +Y (shoulder top)
    { x: 56, y: 48, w: 4, h: 4 },  // -Y (hand bottom)
    { x: 52, y: 52, w: 4, h: 12 }, // +Z (front)
    { x: 60, y: 52, w: 4, h: 12 }, // -Z (back)
  ],
  // Right leg pant (4x12x4) at x = -0.125
  rightLeg: [
    { x: 8, y: 36, w: 4, h: 12 },  // +X (inner)
    { x: 0, y: 36, w: 4, h: 12 },  // -X (outer)
    { x: 4, y: 32, w: 4, h: 4 },   // +Y (hip top)
    { x: 8, y: 32, w: 4, h: 4 },   // -Y (shoe sole)
    { x: 4, y: 36, w: 4, h: 12 },  // +Z (front)
    { x: 12, y: 36, w: 4, h: 12 }, // -Z (back)
  ],
  // Left leg pant (4x12x4) at x = +0.125
  leftLeg: [
    { x: 0, y: 52, w: 4, h: 12 },  // +X (outer)
    { x: 8, y: 52, w: 4, h: 12 },  // -X (inner)
    { x: 4, y: 48, w: 4, h: 4 },   // +Y (hip top)
    { x: 8, y: 48, w: 4, h: 4 },   // -Y (shoe sole)
    { x: 4, y: 52, w: 4, h: 12 },  // +Z (front)
    { x: 12, y: 52, w: 4, h: 12 }, // -Z (back)
  ],
};

function hexToRgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
}

// Classic Steve palette
const C = {
  hairDark: hexToRgb(0x2d1d12),
  hairMid: hexToRgb(0x3b2618),
  hairLight: hexToRgb(0x4b311f),
  skinLight: hexToRgb(0xc9936d),
  skinMid: hexToRgb(0xb9825d),
  skinDark: hexToRgb(0xa66f4b),
  skinShadow: hexToRgb(0x915d3d),
  eyeWhite: hexToRgb(0xf4f4f4),
  eyePupil: hexToRgb(0x3b33a6),
  nose: hexToRgb(0x8d5539),
  beard: hexToRgb(0x4f3220),
  mouth: hexToRgb(0x6d3f2a),
  shirtLight: hexToRgb(0x00b4c0),
  shirtMid: hexToRgb(0x009ea9),
  shirtDark: hexToRgb(0x00858f),
  pantsLight: hexToRgb(0x444ba3),
  pantsMid: hexToRgb(0x363b89),
  pantsDark: hexToRgb(0x282c6d),
  shoeMid: hexToRgb(0x525252),
  shoeDark: hexToRgb(0x3a3a3a),
  sole: hexToRgb(0x262626),
} as const;

class SkinCanvas {
  public readonly pixels: Uint8Array<ArrayBuffer> = new Uint8Array(STEVE_SKIN_SIZE * STEVE_SKIN_SIZE * 4);

  public set(x: number, y: number, rgb: readonly [number, number, number], a = 255): void {
    if (x < 0 || x >= STEVE_SKIN_SIZE || y < 0 || y >= STEVE_SKIN_SIZE) return;
    // Image-space y=0 is visual top; convert for WebGL `flipY = false`
    const dataY = STEVE_SKIN_SIZE - 1 - y;
    const offset = (dataY * STEVE_SKIN_SIZE + x) * 4;
    this.pixels[offset] = rgb[0];
    this.pixels[offset + 1] = rgb[1];
    this.pixels[offset + 2] = rgb[2];
    this.pixels[offset + 3] = a;
  }

  public fillRect(rect: Rect, rgb: readonly [number, number, number]): void {
    for (let dy = 0; dy < rect.h; dy++) {
      for (let dx = 0; dx < rect.w; dx++) {
        this.set(rect.x + dx, rect.y + dy, rgb);
      }
    }
  }

  public paintRows(rect: Rect, rows: readonly string[], legend: Readonly<Record<string, readonly [number, number, number]>>): void {
    for (let dy = 0; dy < rect.h; dy++) {
      const row = rows[dy] ?? "";
      for (let dx = 0; dx < rect.w; dx++) {
        const ch = row[dx] ?? ".";
        const color = legend[ch];
        if (color !== undefined) {
          this.set(rect.x + dx, rect.y + dy, color);
        }
      }
    }
  }
}

const SKIN_LEGEND: Readonly<Record<string, readonly [number, number, number]>> = {
  H: C.hairDark,
  h: C.hairMid,
  l: C.hairLight,
  S: C.skinLight,
  s: C.skinMid,
  d: C.skinDark,
  k: C.skinShadow,
  W: C.eyeWhite,
  P: C.eyePupil,
  N: C.nose,
  B: C.beard,
  M: C.mouth,
  T: C.shirtLight,
  t: C.shirtMid,
  q: C.shirtDark,
  J: C.pantsLight,
  j: C.pantsMid,
  p: C.pantsDark,
  G: C.shoeMid,
  g: C.shoeDark,
  z: C.sole,
};

function paintArm(canvas: SkinCanvas, rects: readonly [Rect, Rect, Rect, Rect, Rect, Rect]): void {
  const [px, nx, py, ny, pz, nz] = rects;
  const sideRows = [
    "TTTT",
    "TttT",
    "ttqt",
    "qqtq",
    "SSsS",
    "SsSs",
    "ssds",
    "sSss",
    "sdds",
    "SSss",
    "ssds",
    "dkkd",
  ];
  canvas.paintRows(px, sideRows, SKIN_LEGEND);
  canvas.paintRows(nx, sideRows, SKIN_LEGEND);
  canvas.paintRows(pz, sideRows, SKIN_LEGEND);
  canvas.paintRows(nz, sideRows, SKIN_LEGEND);
  canvas.fillRect(py, C.shirtLight);
  canvas.fillRect(ny, C.skinDark);
}

function paintLeg(canvas: SkinCanvas, rects: readonly [Rect, Rect, Rect, Rect, Rect, Rect]): void {
  const [px, nx, py, ny, pz, nz] = rects;
  const legRows = [
    "pppp",
    "JjjJ",
    "jjJj",
    "jpjj",
    "jjjj",
    "jJjj",
    "pjjj",
    "jjjp",
    "jjpj",
    "pppp",
    "GGgG",
    "gzzg",
  ];
  canvas.paintRows(px, legRows, SKIN_LEGEND);
  canvas.paintRows(nx, legRows, SKIN_LEGEND);
  canvas.paintRows(pz, legRows, SKIN_LEGEND);
  canvas.paintRows(nz, legRows, SKIN_LEGEND);
  canvas.fillRect(py, C.pantsDark);
  canvas.fillRect(ny, C.sole);
}

/**
 * Generates the raw 64x64 RGBA pixel buffer for the default classic Steve skin.
 */
export function generateDefaultSteveSkinPixels(): Uint8Array<ArrayBuffer> {
  const c = new SkinCanvas();

  // ---- HEAD ----
  const [hPX, hNX, hPY, hNY, hPZ, hNZ] = STEVE_SKIN_FACE_RECTS.head;
  // Top hair
  c.paintRows(
    hPY,
    [
      "HHhHhHHh",
      "HhhlhhHh",
      "hhlhhhhl",
      "HHhhHhhh",
      "hhlhhhHh",
      "hhHhlhhh",
      "HhhlhhHh",
      "HHhHhHHH",
    ],
    SKIN_LEGEND,
  );
  // Bottom chin
  c.fillRect(hNY, C.skinShadow);
  // Front face (+Z)
  c.paintRows(
    hPZ,
    [
      "HHhHhHHH",
      "hHhhlhhH",
      "hSSSSSSh",
      "SsSssSsS",
      "sWPssPWs",
      "sssNNsss",
      "ssBMMBss",
      "sdBBBBds",
    ],
    SKIN_LEGEND,
  );
  // Back hair (-Z)
  c.paintRows(
    hNZ,
    [
      "HHhHhHHH",
      "hhlhhhHh",
      "hhHhlhhh",
      "HhhhlhhH",
      "hhHhHhhh",
      "hhlhhhHh",
      "kHhhhhHk",
      "kkdkkdkk",
    ],
    SKIN_LEGEND,
  );
  // Left side (+X) & Right side (-X)
  const headSideRows = [
    "HHhHhHHH",
    "hHhhlhhH",
    "hhlhhlhH",
    "hhhSSsSs",
    "hhdSssSs",
    "kkdsssds",
    "sSssssds",
    "dksssskd",
  ];
  c.paintRows(hPX, headSideRows, SKIN_LEGEND);
  c.paintRows(
    hNX,
    headSideRows.map((r) => [...r].reverse().join("")),
    SKIN_LEGEND,
  );

  // ---- TORSO ----
  const [tPX, tNX, tPY, tNY, tPZ, tNZ] = STEVE_SKIN_FACE_RECTS.torso;
  c.fillRect(tPY, C.shirtLight);
  c.fillRect(tNY, C.pantsDark);
  // Front shirt (+Z) with classic V-neck collar showing skin
  c.paintRows(
    tPZ,
    [
      "TTsSSsTT",
      "TTTssTTT",
      "TTttttTT",
      "TtTTTTtT",
      "tttTTttt",
      "tTTTTTTt",
      "ttTTTTtt",
      "tttTTttt",
      "qttTTttq",
      "qqtqqqqq",
      "qqtqqppq",
      "qppppppq",
    ],
    SKIN_LEGEND,
  );
  // Back shirt (-Z)
  c.paintRows(
    tNZ,
    [
      "TTTTTTTT",
      "TTttttTT",
      "tTTTTTTt",
      "tttttttt",
      "tTTttTTt",
      "ttTTTTtt",
      "tttTTttt",
      "ttqTTqtt",
      "qttTTttq",
      "qqttttqq",
      "qqqqqqqq",
      "pppppppp",
    ],
    SKIN_LEGEND,
  );
  const torsoSideRows = [
    "TTTT",
    "TTtT",
    "tTTt",
    "tttt",
    "ttqt",
    "tqtt",
    "tttt",
    "ttqt",
    "qtqq",
    "qqqq",
    "qqqq",
    "pppp",
  ];
  c.paintRows(tPX, torsoSideRows, SKIN_LEGEND);
  c.paintRows(tNX, torsoSideRows, SKIN_LEGEND);

  // ---- ARMS & LEGS ----
  paintArm(c, STEVE_SKIN_FACE_RECTS.rightArm);
  paintArm(c, STEVE_SKIN_FACE_RECTS.leftArm);
  paintLeg(c, STEVE_SKIN_FACE_RECTS.rightLeg);
  paintLeg(c, STEVE_SKIN_FACE_RECTS.leftLeg);

  // ---- SECOND LAYER (overlay): hat, jacket, sleeves, pants ----
  paintSteveOverlays(c);

  return c.pixels;
}

function paintSteveOverlays(c: SkinCanvas): void {
  const L = SKIN_LEGEND;
  // Hair / hat: full top, back and sides, plus a short fringe on the front.
  const [hatPX, hatNX, hatPY, hatNY, hatPZ, hatNZ] = STEVE_SKIN_OVERLAY_FACE_RECTS.head;
  c.paintRows(
    hatPY,
    [
      "HHhHHhHH",
      "HhhlhHhH",
      "hhlhhhlh",
      "HHhhHhhH",
      "hhlhhhHh",
      "hhHhlhHh",
      "HhhlhHhH",
      "HHhHHhHH",
    ],
    L,
  );
  c.fillRect(hatNY, C.hairDark);
  c.paintRows(
    hatPZ,
    [
      "HHhHhHHH",
      "hHhhlhhH",
      "hhlhhhHh",
      "........",
      "........",
      "........",
      "........",
      "........",
    ],
    L,
  );
  c.paintRows(hatNZ, [
    "HHhHhHHH",
    "hhlhhhHh",
    "hhHhlhhh",
    "HhhhlhhH",
    "hhHhHhhh",
    "hhlhhhHh",
    "HHhhhhHH",
    "HHhhHhHH",
  ], L);
  const hatSide = [
    "HHhHhHHH",
    "hHhhlhhH",
    "hhlhhlhH",
    "HHhhHhhH",
    "hhHhHhhh",
    "hhlhhhHh",
    "HHhhhhHH",
    "HHhHHhHH",
  ];
  c.paintRows(hatPX, hatSide, L);
  c.paintRows(hatNX, hatSide.map((r) => [...r].reverse().join("")), L);

  // Jacket: slightly darker shirt shell around the torso.
  const jacket = STEVE_SKIN_OVERLAY_FACE_RECTS.torso;
  c.paintRows(jacket[0], ["qqqq", "qtqq", "qttq", "qqqq", "tqqt", "qqqq", "qtqq", "qqqq", "qqtq", "qqqq", "qqqq", "pppp"], L);
  c.paintRows(jacket[1], ["qqqq", "qtqq", "qttq", "qqqq", "tqqt", "qqqq", "qtqq", "qqqq", "qqtq", "qqqq", "qqqq", "pppp"], L);
  c.fillRect(jacket[2], C.shirtDark);
  c.fillRect(jacket[3], C.pantsDark);
  c.paintRows(jacket[4], ["qqqqqqqq", "qttttttq", "qqttttqq", "qqtqqqqq", "qtqqqqqq", "qqqqqqqq", "qqtqqqqq", "qqqqqqqq", "qqqqqqqq", "qqqqqqqq", "qqqqqqqq", "qqqqqqqq"], L);
  c.paintRows(jacket[5], ["qqqqqqqq", "qttttttq", "qqqqqqqq", "qqtqqqqq", "qqqqqqqq", "qqtqqqqq", "qqqqqqqq", "qqqqqqqq", "qqqqqqqq", "qqqqqqqq", "qqqqqqqq", "qqqqqqqq"], L);

  // Sleeves: shirt-colored cuff covering the upper arm, skin-free shell.
  const sleeveRows = ["TTTT", "TttT", "ttqt", "qqtq", "tttt", "tqqt", "tttt", "ttqt", "qtqq", "qqqq", "qqqq", "qqqq"];
  for (const part of ["rightArm", "leftArm"] as const) {
    const rects = STEVE_SKIN_OVERLAY_FACE_RECTS[part];
    for (const f of [0, 1, 4, 5] as const) {
      c.paintRows(rects[f], sleeveRows, L);
    }
    c.fillRect(rects[2], C.shirtLight);
    c.fillRect(rects[3], C.shirtDark);
  }

  // Pants: darker trouser shell.
  const pantsRows = ["pppp", "pppp", "pjjp", "pppp", "pjjp", "pppp", "ppjp", "pppp", "pjpp", "pppp", "qqqq", "qqqq"];
  for (const part of ["rightLeg", "leftLeg"] as const) {
    const rects = STEVE_SKIN_OVERLAY_FACE_RECTS[part];
    for (const f of [0, 1, 4, 5] as const) {
      c.paintRows(rects[f], pantsRows, L);
    }
    c.fillRect(rects[2], C.pantsDark);
    c.fillRect(rects[3], C.sole);
  }
}

/**
 * Creates a crisp pixel-art `THREE.DataTexture` for the default Steve skin.
 */
export function createDefaultSteveSkinTexture(): THREE.DataTexture {
  const data = generateDefaultSteveSkinPixels();
  const texture = new THREE.DataTexture(
    data,
    STEVE_SKIN_SIZE,
    STEVE_SKIN_SIZE,
    THREE.RGBAFormat,
  );
  texture.name = "defaultSteveSkin";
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

/**
 * Remaps the UV attribute of a `THREE.BoxGeometry` for `partId` so each of its 6 faces
 * samples its exact region from the 64x64 Minecraft player skin texture.
 */
export function applySteveSkinUVs(
  geometry: THREE.BoxGeometry,
  partId: SteveSkinPartId,
  layer: SteveSkinLayer = "base",
): void {
  const rects = layer === "overlay" ? STEVE_SKIN_OVERLAY_FACE_RECTS[partId] : STEVE_SKIN_FACE_RECTS[partId];
  const uvAttr = geometry.getAttribute("uv") as THREE.BufferAttribute;
  const inv = 1 / STEVE_SKIN_SIZE;
  const halfTexel = 0.25 * inv;

  for (let face = 0; face < 6; face++) {
    const rect = rects[face]!;
    const u0 = rect.x * inv + halfTexel;
    const u1 = (rect.x + rect.w) * inv - halfTexel;
    // Flip image-space rect.y to WebGL bottom-up UV space (flipY = false)
    const vTop = (STEVE_SKIN_SIZE - rect.y) * inv - halfTexel;
    const vBottom = (STEVE_SKIN_SIZE - (rect.y + rect.h)) * inv + halfTexel;

    const baseVertex = face * 4;
    // BoxGeometry default vertex order per face: (0,1), (1,1), (0,0), (1,0)
    uvAttr.setXY(baseVertex + 0, u0, vTop);
    uvAttr.setXY(baseVertex + 1, u1, vTop);
    uvAttr.setXY(baseVertex + 2, u0, vBottom);
    uvAttr.setXY(baseVertex + 3, u1, vBottom);
  }

  uvAttr.needsUpdate = true;
}

export const LEGACY_SKIN_WIDTH = 64;
export const LEGACY_SKIN_HEIGHT = 32;

/**
 * Returns true for the legacy 64x32 player skin format (no left limbs, no body overlays).
 */
export function detectLegacySkin(width: number, height: number): boolean {
  return width === LEGACY_SKIN_WIDTH && height === LEGACY_SKIN_HEIGHT;
}

/**
 * Copies each 16x16 limb block from a legacy right limb into the modern left limb
 * position, mirroring every face horizontally and swapping the inner/outer side faces
 * (standard Minecraft legacy skin upgrade).
 */
function mirrorLimbBlock(
  source: Uint8Array,
  dest: Uint8Array,
  srcX: number,
  dstX: number,
): void {
  // Both source and destination limb blocks span 16 image-space rows that map to the
  // same bottom-up data rows 0..15 (legacy image y16..31, modern image y48..63).
  for (let ly = 0; ly < 16; ly++) {
    const dataRow = 15 - ly;
    for (let lx = 0; lx < 16; lx++) {
      const sx = lx < 12 ? 11 - lx : 27 - lx;
      const srcOffset = (dataRow * LEGACY_SKIN_WIDTH + (srcX + sx)) * 4;
      if (source[srcOffset + 3] === 0) continue;
      const dstOffset = (dataRow * STEVE_SKIN_SIZE + (dstX + lx)) * 4;
      dest[dstOffset] = source[srcOffset]!;
      dest[dstOffset + 1] = source[srcOffset + 1]!;
      dest[dstOffset + 2] = source[srcOffset + 2]!;
      dest[dstOffset + 3] = 255;
    }
  }
}

/**
 * Upgrades a 64x32 legacy RGBA skin (bottom-up WebGL layout, as produced by the
 * generated skin buffers) to 64x64. The legacy top half is copied to the modern top
 * half and the right arm/leg are mirrored into the modern left arm/leg regions.
 * Unused regions stay fully transparent.
 */
export function upgradeLegacySkinPixels(pixels: Uint8Array): Uint8Array<ArrayBuffer> {
  const expected = LEGACY_SKIN_WIDTH * LEGACY_SKIN_HEIGHT * 4;
  if (pixels.length !== expected) {
    throw new RangeError(
      `upgradeLegacySkinPixels expected ${expected} bytes (64x32 RGBA), received ${pixels.length}`,
    );
  }
  const dest = new Uint8Array(new ArrayBuffer(STEVE_SKIN_SIZE * STEVE_SKIN_SIZE * 4));

  // Legacy data rows 0..31 map to modern data rows 32..63 (both bottom-up).
  for (let row = 0; row < LEGACY_SKIN_HEIGHT; row++) {
    const srcRowOffset = row * LEGACY_SKIN_WIDTH * 4;
    const dstRowOffset = (row + 32) * STEVE_SKIN_SIZE * 4;
    for (let x = 0; x < LEGACY_SKIN_WIDTH; x++) {
      const srcOffset = srcRowOffset + x * 4;
      if (pixels[srcOffset + 3] === 0) continue;
      const dstOffset = dstRowOffset + x * 4;
      dest[dstOffset] = pixels[srcOffset]!;
      dest[dstOffset + 1] = pixels[srcOffset + 1]!;
      dest[dstOffset + 2] = pixels[srcOffset + 2]!;
      dest[dstOffset + 3] = 255;
    }
  }

  // Right leg (0,16) -> modern left leg (16,48); right arm (40,16) -> modern left arm (32,48).
  mirrorLimbBlock(pixels, dest, 0, 16);
  mirrorLimbBlock(pixels, dest, 40, 32);

  return dest;
}
