// packages/renderer-three/src/blockAtlas256.ts
// Expanded 16x16 (256-tile) procedural block texture atlas for ZaCraftntion v2.
// Preserves legacy 8x8 blockAtlas.ts untouched for v1 tests while unlocking
// Survival ores, woods, leaves, crops, redstone, and biome tiles.

import { BLOCK_ATLAS_COLS, BLOCK_ATLAS_ROWS, BLOCK_TILE_SIZE, generateBlockAtlasPixels } from "./blockAtlas.js";

export const ATLAS256_COLS = 16;
export const ATLAS256_ROWS = 16;
export const ATLAS256_TILE_SIZE = 16;
export const ATLAS256_CAPACITY = ATLAS256_COLS * ATLAS256_ROWS; // 256
export const ATLAS256_WIDTH = ATLAS256_COLS * ATLAS256_TILE_SIZE; // 256
export const ATLAS256_HEIGHT = ATLAS256_ROWS * ATLAS256_TILE_SIZE; // 256

/** Extra tile indices allocated in slots 64..255 (legacy 0..63 copied intact). */
export const EXTENDED_TILE_MAP: Readonly<Record<string, number>> = {
  "minecraft:spruce_log": 64,
  "minecraft:spruce_leaves": 65,
  "minecraft:birch_log": 66,
  "minecraft:birch_leaves": 67,
  "minecraft:cherry_leaves": 68,
  "minecraft:coal_ore": 69,
  "minecraft:iron_ore": 70,
  "minecraft:gold_ore": 71,
  "minecraft:diamond_ore": 72,
  "minecraft:crafting_table": 73,
  "minecraft:furnace": 74,
  "minecraft:chest": 75,
  "minecraft:tnt": 76,
  "minecraft:torch": 77,
  "minecraft:lantern": 78,
  "minecraft:soul_torch": 79,
  "minecraft:soul_lantern": 80,
  "minecraft:redstone_torch": 81,
  "minecraft:redstone_wire": 82,
  "minecraft:redstone_lamp": 83,
  "minecraft:sea_lantern": 84,
  "minecraft:shroomlight": 85,
  "minecraft:jack_o_lantern": 86,
  "minecraft:clay": 87,
  "minecraft:packed_ice": 88,
  "minecraft:blue_ice": 89,
  "minecraft:short_grass": 90,
  "minecraft:dandelion": 91,
  "minecraft:poppy": 92,
  "minecraft:oak_sapling": 93,
};

function paintSolidNoiseTile(
  out: Uint8Array,
  tileIdx: number,
  baseRgb: [number, number, number],
  accentRgb: [number, number, number] | null,
  seed: number,
): void {
  const col = tileIdx % ATLAS256_COLS;
  const rowFromTop = Math.floor(tileIdx / ATLAS256_COLS);
  const startRow = (ATLAS256_ROWS - 1 - rowFromTop) * ATLAS256_TILE_SIZE;
  const startCol = col * ATLAS256_TILE_SIZE;
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };

  for (let y = 0; y < ATLAS256_TILE_SIZE; y++) {
    for (let x = 0; x < ATLAS256_TILE_SIZE; x++) {
      const dst = ((startRow + y) * ATLAS256_WIDTH + (startCol + x)) * 4;
      const speck = accentRgb !== null && next() < 0.14;
      const jitter = (next() - 0.5) * 24;
      const c = speck ? accentRgb : baseRgb;
      out[dst] = Math.max(0, Math.min(255, Math.round(c[0] + jitter)));
      out[dst + 1] = Math.max(0, Math.min(255, Math.round(c[1] + jitter)));
      out[dst + 2] = Math.max(0, Math.min(255, Math.round(c[2] + jitter)));
      out[dst + 3] = 255;
    }
  }
}

/** Generates the 256x256 RGBA procedural atlas (256 tiles of 16x16 px). */
export function generateBlockAtlas256Pixels(): Uint8Array {
  const out = new Uint8Array(ATLAS256_WIDTH * ATLAS256_HEIGHT * 4);
  const legacy = generateBlockAtlasPixels();
  const legacyW = BLOCK_ATLAS_COLS * BLOCK_TILE_SIZE;

  // Copy legacy 64 tiles into indices 0..63 preserving bottom-up orientation
  for (let tileIdx = 0; tileIdx < BLOCK_ATLAS_COLS * BLOCK_ATLAS_ROWS; tileIdx++) {
    const srcCol = tileIdx % BLOCK_ATLAS_COLS;
    const srcRowTop = Math.floor(tileIdx / BLOCK_ATLAS_COLS);
    const dstCol = tileIdx % ATLAS256_COLS;
    const dstRowTop = Math.floor(tileIdx / ATLAS256_COLS);

    const srcBaseRow = (BLOCK_ATLAS_ROWS - 1 - srcRowTop) * BLOCK_TILE_SIZE;
    const dstBaseRow = (ATLAS256_ROWS - 1 - dstRowTop) * ATLAS256_TILE_SIZE;

    for (let y = 0; y < BLOCK_TILE_SIZE; y++) {
      const srcOff = ((srcBaseRow + y) * legacyW + srcCol * BLOCK_TILE_SIZE) * 4;
      const dstOff = ((dstBaseRow + y) * ATLAS256_WIDTH + dstCol * ATLAS256_TILE_SIZE) * 4;
      out.set(legacy.subarray(srcOff, srcOff + BLOCK_TILE_SIZE * 4), dstOff);
    }
  }

  paintSolidNoiseTile(out, 64, [62, 42, 24], [42, 28, 16], 1064);
  paintSolidNoiseTile(out, 65, [48, 86, 52], [32, 62, 36], 1065);
  paintSolidNoiseTile(out, 66, [218, 214, 206], [48, 44, 40], 1066);
  paintSolidNoiseTile(out, 67, [106, 152, 68], [82, 122, 48], 1067);
  paintSolidNoiseTile(out, 68, [238, 184, 202], [220, 150, 178], 1068);
  paintSolidNoiseTile(out, 69, [126, 126, 126], [30, 30, 34], 1069);
  paintSolidNoiseTile(out, 70, [126, 126, 126], [210, 174, 146], 1070);
  paintSolidNoiseTile(out, 71, [126, 126, 126], [242, 206, 62], 1071);
  paintSolidNoiseTile(out, 72, [126, 126, 126], [76, 224, 218], 1072);
  paintSolidNoiseTile(out, 73, [156, 114, 68], [88, 60, 32], 1073);
  paintSolidNoiseTile(out, 74, [118, 118, 118], [52, 52, 56], 1074);
  paintSolidNoiseTile(out, 75, [166, 118, 54], [64, 46, 22], 1075);
  paintSolidNoiseTile(out, 76, [202, 56, 44], [238, 232, 218], 1076);
  paintSolidNoiseTile(out, 77, [242, 196, 82], [255, 240, 168], 1077);
  paintSolidNoiseTile(out, 78, [230, 180, 92], [58, 64, 72], 1078);
  paintSolidNoiseTile(out, 79, [92, 212, 226], [190, 248, 255], 1079);
  paintSolidNoiseTile(out, 80, [86, 192, 210], [52, 58, 68], 1080);
  paintSolidNoiseTile(out, 81, [224, 46, 36], [255, 130, 112], 1081);
  paintSolidNoiseTile(out, 82, [196, 24, 20], [120, 10, 10], 1082);
  paintSolidNoiseTile(out, 83, [128, 92, 56], [248, 216, 128], 1083);
  paintSolidNoiseTile(out, 84, [176, 222, 214], [116, 184, 178], 1084);
  paintSolidNoiseTile(out, 85, [238, 164, 76], [255, 218, 132], 1085);
  paintSolidNoiseTile(out, 86, [224, 122, 24], [255, 230, 120], 1086);
  paintSolidNoiseTile(out, 87, [158, 166, 178], [136, 144, 156], 1087);
  paintSolidNoiseTile(out, 88, [146, 182, 242], [118, 158, 226], 1088);
  paintSolidNoiseTile(out, 89, [106, 158, 248], [84, 136, 234], 1089);
  paintSolidNoiseTile(out, 90, [96, 164, 58], [72, 132, 42], 1090);
  paintSolidNoiseTile(out, 91, [242, 224, 62], [86, 152, 48], 1091);
  paintSolidNoiseTile(out, 92, [218, 48, 48], [76, 142, 46], 1092);
  paintSolidNoiseTile(out, 93, [104, 148, 62], [96, 68, 40], 1093);

  return out;
}

/** Returns UV rect [u0, v0, u1, v1] inside the 16x16 atlas with half-texel inset. */
export function getAtlas256TileUv(tileIdx: number): [number, number, number, number] {
  const col = tileIdx % ATLAS256_COLS;
  const rowFromTop = Math.floor(tileIdx / ATLAS256_COLS);
  const rowFromBottom = ATLAS256_ROWS - 1 - rowFromTop;
  const halfU = 0.5 / ATLAS256_WIDTH;
  const halfV = 0.5 / ATLAS256_HEIGHT;
  const u0 = col / ATLAS256_COLS + halfU;
  const u1 = (col + 1) / ATLAS256_COLS - halfU;
  const v0 = rowFromBottom / ATLAS256_ROWS + halfV;
  const v1 = (rowFromBottom + 1) / ATLAS256_ROWS - halfV;
  return [u0, v0, u1, v1];
}
