// packages/renderer-three/src/blockAtlas.ts
// Procedural 16x16 Minecraft-style pixel-art block texture atlas (8x8 grid = 128x128 RGBA).
// Pure TypeScript with zero DOM/canvas dependencies — works identically in WebGL and Node.js Vitest.

import * as THREE from "three";
import { KNOWN_BLOCK_COLORS } from "./blocks.js";

export const BLOCK_TILE_SIZE = 16;
export const BLOCK_ATLAS_COLS = 8;
export const BLOCK_ATLAS_ROWS = 8;
export const BLOCK_ATLAS_WIDTH = BLOCK_TILE_SIZE * BLOCK_ATLAS_COLS;
export const BLOCK_ATLAS_HEIGHT = BLOCK_TILE_SIZE * BLOCK_ATLAS_ROWS;

/**
 * Per-face tile indices inside the 8x8 block texture atlas.
 * `side` maps to +/-X and +/-Z faces, `top` to +Y, `bottom` to -Y.
 */
export interface BlockTileMapping {
  readonly side: number;
  readonly top: number;
  readonly bottom: number;
}

export type BlockRenderLayer = "opaque" | "cutout" | "translucent" | "emissive";

const CUTOUT_BLOCKS: ReadonlySet<string> = new Set([
  "minecraft:glass",
  "minecraft:oak_leaves",
]);

const TRANSLUCENT_BLOCKS: ReadonlySet<string> = new Set([
  "minecraft:water",
  "minecraft:ice",
]);

const EMISSIVE_BLOCKS: ReadonlySet<string> = new Set([
  "minecraft:lava",
  "minecraft:glowstone",
]);

export function getBlockRenderLayer(blockId: string): BlockRenderLayer {
  const normalized = blockId.trim().toLowerCase();
  const key = normalized.includes(":") ? normalized : `minecraft:${normalized}`;
  if (CUTOUT_BLOCKS.has(key)) return "cutout";
  if (TRANSLUCENT_BLOCKS.has(key)) return "translucent";
  if (EMISSIVE_BLOCKS.has(key)) return "emissive";
  return "opaque";
}

export const FALLBACK_BLOCK_TILE_INDEX = 0;

/** Deterministic seeded PRNG (Mulberry32) so every pixel texture is reproducible. */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function hexToRgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
}

function adjustRgb(
  rgb: readonly [number, number, number],
  delta: number,
): [number, number, number] {
  return [
    clampByte(rgb[0] + delta),
    clampByte(rgb[1] + delta),
    clampByte(rgb[2] + delta),
  ];
}

function scaleRgb(
  rgb: readonly [number, number, number],
  factor: number,
): [number, number, number] {
  return [
    clampByte(rgb[0] * factor),
    clampByte(rgb[1] * factor),
    clampByte(rgb[2] * factor),
  ];
}

function mixRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): [number, number, number] {
  return [
    clampByte(a[0] + (b[0] - a[0]) * t),
    clampByte(a[1] + (b[1] - a[1]) * t),
    clampByte(a[2] + (b[2] - a[2]) * t),
  ];
}

class AtlasWriter {
  public readonly pixels: Uint8Array<ArrayBuffer>;

  constructor() {
    this.pixels = new Uint8Array(BLOCK_ATLAS_WIDTH * BLOCK_ATLAS_HEIGHT * 4);
  }

  /**
   * Plots a single pixel inside tile `tileIndex` using image-space coordinates
   * where `y = 0` is the visual TOP of the face (converted for WebGL `flipY = false`).
   */
  public set(
    tileIndex: number,
    x: number,
    y: number,
    rgb: readonly [number, number, number],
    a = 255,
  ): void {
    const tileCol = tileIndex % BLOCK_ATLAS_COLS;
    const tileRowFromTop = Math.floor(tileIndex / BLOCK_ATLAS_COLS);
    const atlasX = tileCol * BLOCK_TILE_SIZE + x;
    const atlasYFromTop = tileRowFromTop * BLOCK_TILE_SIZE + y;
    const dataY = BLOCK_ATLAS_HEIGHT - 1 - atlasYFromTop;
    const offset = (dataY * BLOCK_ATLAS_WIDTH + atlasX) * 4;
    this.pixels[offset] = rgb[0];
    this.pixels[offset + 1] = rgb[1];
    this.pixels[offset + 2] = rgb[2];
    this.pixels[offset + 3] = a;
  }

  public fillNoise(
    tileIndex: number,
    baseHex: number,
    spread: number,
    seed: number,
  ): void {
    const base = hexToRgb(baseHex);
    const rng = createRng(seed);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const delta = (rng() - 0.5) * 2 * spread;
        this.set(tileIndex, x, y, adjustRgb(base, delta));
      }
    }
  }

  public fillBevelBlock(
    tileIndex: number,
    baseHex: number,
    highlightHex: number,
    shadowHex: number,
    seed: number,
    innerPattern = false,
  ): void {
    const base = hexToRgb(baseHex);
    const hi = hexToRgb(highlightHex);
    const sh = hexToRgb(shadowHex);
    const rng = createRng(seed);

    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const isTopOrLeft = x === 0 || y === 0;
        const isBottomOrRight = x === 15 || y === 15;
        const isInnerBorder =
          x === 1 || y === 1 || x === 14 || y === 14;

        let color: [number, number, number];
        if (isTopOrLeft && !(x === 15 || y === 15)) {
          color = hi;
        } else if (isBottomOrRight) {
          color = sh;
        } else if (isInnerBorder) {
          color = adjustRgb(base, x <= 1 || y <= 1 ? 18 : -20);
        } else {
          const noise = (rng() - 0.5) * 18;
          color = adjustRgb(base, noise);
          if (innerPattern) {
            const dist = Math.abs(x - 7.5) + Math.abs(y - 7.5);
            if (dist >= 3.5 && dist <= 5.5) {
              color = mixRgb(color, hi, 0.35);
            } else if (dist < 2.2) {
              color = mixRgb(color, hi, 0.5);
            }
          }
          // Classic diagonal glint in upper-left quadrant
          if ((x === 3 && y === 3) || (x === 4 && y === 3) || (x === 3 && y === 4)) {
            color = mixRgb(color, [255, 255, 255], 0.55);
          }
        }
        this.set(tileIndex, x, y, color);
      }
    }
  }

  public fillPlanks(tileIndex: number, baseHex: number, seed: number): void {
    const base = hexToRgb(baseHex);
    const seam = scaleRgb(base, 0.62);
    const highlight = adjustRgb(base, 14);
    const rng = createRng(seed);
    const jointCols = [6, 12, 3, 10];

    for (let y = 0; y < 16; y++) {
      const plankBand = Math.floor(y / 4);
      const localY = y % 4;
      const jointX = jointCols[plankBand] ?? 8;
      for (let x = 0; x < 16; x++) {
        if (localY === 0 || x === jointX) {
          this.set(tileIndex, x, y, seam);
        } else if (localY === 1 && rng() > 0.35) {
          this.set(tileIndex, x, y, adjustRgb(highlight, (rng() - 0.5) * 10));
        } else {
          const streak = (rng() - 0.5) * 18 + (x % 3 === 0 ? -4 : 3);
          this.set(tileIndex, x, y, adjustRgb(base, streak));
        }
      }
    }
  }

  public fillWool(tileIndex: number, baseHex: number, seed: number): void {
    const base = hexToRgb(baseHex);
    const rng = createRng(seed);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const weave = ((x + y) % 2 === 0 ? 4 : -4) + (rng() - 0.5) * 14;
        const patch = ((Math.floor(x / 2) + Math.floor(y / 2)) % 3 === 0 ? -5 : 4);
        this.set(tileIndex, x, y, adjustRgb(base, weave + patch));
      }
    }
  }
}

const TILE = {
  fallback: 0,
  grassTop: 1,
  grassSide: 2,
  dirt: 3,
  stone: 4,
  cobblestone: 5,
  stoneBricks: 6,
  deepslate: 7,
  oakPlanks: 8,
  sprucePlanks: 9,
  birchPlanks: 10,
  oakLogSide: 11,
  oakLogTop: 12,
  oakLeaves: 13,
  sand: 14,
  gravel: 15,
  water: 16,
  lava: 17,
  glass: 18,
  bedrock: 19,
  obsidian: 20,
  netherrack: 21,
  goldBlock: 22,
  ironBlock: 23,
  diamondBlock: 24,
  emeraldBlock: 25,
  coalBlock: 26,
  redstoneBlock: 27,
  lapisBlock: 28,
  quartzBlock: 29,
  glowstone: 30,
  bricks: 31,
  snowBlock: 32,
  ice: 33,
  woolStart: 34,
} as const;

const WOOL_IDS: readonly string[] = [
  "minecraft:white_wool",
  "minecraft:orange_wool",
  "minecraft:magenta_wool",
  "minecraft:light_blue_wool",
  "minecraft:yellow_wool",
  "minecraft:lime_wool",
  "minecraft:pink_wool",
  "minecraft:gray_wool",
  "minecraft:light_gray_wool",
  "minecraft:cyan_wool",
  "minecraft:purple_wool",
  "minecraft:blue_wool",
  "minecraft:brown_wool",
  "minecraft:green_wool",
  "minecraft:red_wool",
  "minecraft:black_wool",
];

function buildBlockTileMap(): Readonly<Record<string, BlockTileMapping>> {
  const map: Record<string, BlockTileMapping> = {
    "minecraft:grass_block": {
      side: TILE.grassSide,
      top: TILE.grassTop,
      bottom: TILE.dirt,
    },
    "minecraft:dirt": { side: TILE.dirt, top: TILE.dirt, bottom: TILE.dirt },
    "minecraft:stone": { side: TILE.stone, top: TILE.stone, bottom: TILE.stone },
    "minecraft:cobblestone": {
      side: TILE.cobblestone,
      top: TILE.cobblestone,
      bottom: TILE.cobblestone,
    },
    "minecraft:stone_bricks": {
      side: TILE.stoneBricks,
      top: TILE.stoneBricks,
      bottom: TILE.stoneBricks,
    },
    "minecraft:deepslate": {
      side: TILE.deepslate,
      top: TILE.deepslate,
      bottom: TILE.deepslate,
    },
    "minecraft:oak_planks": {
      side: TILE.oakPlanks,
      top: TILE.oakPlanks,
      bottom: TILE.oakPlanks,
    },
    "minecraft:spruce_planks": {
      side: TILE.sprucePlanks,
      top: TILE.sprucePlanks,
      bottom: TILE.sprucePlanks,
    },
    "minecraft:birch_planks": {
      side: TILE.birchPlanks,
      top: TILE.birchPlanks,
      bottom: TILE.birchPlanks,
    },
    "minecraft:oak_log": {
      side: TILE.oakLogSide,
      top: TILE.oakLogTop,
      bottom: TILE.oakLogTop,
    },
    "minecraft:oak_leaves": {
      side: TILE.oakLeaves,
      top: TILE.oakLeaves,
      bottom: TILE.oakLeaves,
    },
    "minecraft:sand": { side: TILE.sand, top: TILE.sand, bottom: TILE.sand },
    "minecraft:gravel": { side: TILE.gravel, top: TILE.gravel, bottom: TILE.gravel },
    "minecraft:water": { side: TILE.water, top: TILE.water, bottom: TILE.water },
    "minecraft:lava": { side: TILE.lava, top: TILE.lava, bottom: TILE.lava },
    "minecraft:glass": { side: TILE.glass, top: TILE.glass, bottom: TILE.glass },
    "minecraft:bedrock": { side: TILE.bedrock, top: TILE.bedrock, bottom: TILE.bedrock },
    "minecraft:obsidian": { side: TILE.obsidian, top: TILE.obsidian, bottom: TILE.obsidian },
    "minecraft:netherrack": {
      side: TILE.netherrack,
      top: TILE.netherrack,
      bottom: TILE.netherrack,
    },
    "minecraft:gold_block": {
      side: TILE.goldBlock,
      top: TILE.goldBlock,
      bottom: TILE.goldBlock,
    },
    "minecraft:iron_block": {
      side: TILE.ironBlock,
      top: TILE.ironBlock,
      bottom: TILE.ironBlock,
    },
    "minecraft:diamond_block": {
      side: TILE.diamondBlock,
      top: TILE.diamondBlock,
      bottom: TILE.diamondBlock,
    },
    "minecraft:emerald_block": {
      side: TILE.emeraldBlock,
      top: TILE.emeraldBlock,
      bottom: TILE.emeraldBlock,
    },
    "minecraft:coal_block": {
      side: TILE.coalBlock,
      top: TILE.coalBlock,
      bottom: TILE.coalBlock,
    },
    "minecraft:redstone_block": {
      side: TILE.redstoneBlock,
      top: TILE.redstoneBlock,
      bottom: TILE.redstoneBlock,
    },
    "minecraft:lapis_block": {
      side: TILE.lapisBlock,
      top: TILE.lapisBlock,
      bottom: TILE.lapisBlock,
    },
    "minecraft:quartz_block": {
      side: TILE.quartzBlock,
      top: TILE.quartzBlock,
      bottom: TILE.quartzBlock,
    },
    "minecraft:glowstone": {
      side: TILE.glowstone,
      top: TILE.glowstone,
      bottom: TILE.glowstone,
    },
    "minecraft:bricks": { side: TILE.bricks, top: TILE.bricks, bottom: TILE.bricks },
    "minecraft:snow_block": {
      side: TILE.snowBlock,
      top: TILE.snowBlock,
      bottom: TILE.snowBlock,
    },
    "minecraft:ice": { side: TILE.ice, top: TILE.ice, bottom: TILE.ice },
  };

  for (let i = 0; i < WOOL_IDS.length; i++) {
    const id = WOOL_IDS[i]!;
    const tileIdx = TILE.woolStart + i;
    map[id] = { side: tileIdx, top: tileIdx, bottom: tileIdx };
  }

  return Object.freeze(map);
}

export const BLOCK_TILE_MAP: Readonly<Record<string, BlockTileMapping>> = buildBlockTileMap();

export function hasBlockTexture(blockId: string): boolean {
  const normalized = blockId.trim().toLowerCase();
  const key = normalized.includes(":") ? normalized : `minecraft:${normalized}`;
  return BLOCK_TILE_MAP[key] !== undefined;
}

export function getBlockTileMapping(blockId: string): BlockTileMapping {
  const normalized = blockId.trim().toLowerCase();
  const key = normalized.includes(":") ? normalized : `minecraft:${normalized}`;
  return (
    BLOCK_TILE_MAP[key] ?? {
      side: FALLBACK_BLOCK_TILE_INDEX,
      top: FALLBACK_BLOCK_TILE_INDEX,
      bottom: FALLBACK_BLOCK_TILE_INDEX,
    }
  );
}

/**
 * Generates the raw 128x128 RGBA pixel buffer containing all procedural Minecraft block faces.
 */
export function generateBlockAtlasPixels(): Uint8Array<ArrayBuffer> {
  const atlas = new AtlasWriter();

  // 0: Fallback neutral grayscale noise (tinted via instanceColor for unknown/modded blocks)
  atlas.fillNoise(TILE.fallback, 0xd8d8d8, 22, 1001);

  // 1: Grass top (mottled lush green)
  {
    const rng = createRng(1002);
    const palette: readonly [number, number, number][] = [
      hexToRgb(0x6ab53a),
      hexToRgb(0x5fa633),
      hexToRgb(0x74be42),
      hexToRgb(0x52932a),
      hexToRgb(0x7ec84b),
    ];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const pick = palette[Math.floor(rng() * palette.length)]!;
        atlas.set(TILE.grassTop, x, y, pick);
      }
    }
  }

  // 3: Dirt (warm brown with subtle pebbles)
  {
    const rng = createRng(1003);
    const base = hexToRgb(0x866043);
    const pebble = hexToRgb(0x9a938c);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const r = rng();
        if (r > 0.94) {
          atlas.set(TILE.dirt, x, y, pebble);
        } else {
          atlas.set(TILE.dirt, x, y, adjustRgb(base, (r - 0.5) * 32));
        }
      }
    }
  }

  // 2: Grass side (dirt base with ragged overhanging grass fringe)
  {
    const rng = createRng(1004);
    const dirt = hexToRgb(0x866043);
    const grass = hexToRgb(0x62ab34);
    const grassDark = hexToRgb(0x4c8a27);
    const grassLight = hexToRgb(0x77c143);
    const fringeDepth = [3, 4, 5, 3, 4, 3, 5, 4, 3, 4, 6, 4, 3, 5, 4, 3];
    for (let x = 0; x < 16; x++) {
      const depth = fringeDepth[x] ?? 4;
      for (let y = 0; y < 16; y++) {
        if (y < depth) {
          const isEdge = y === depth - 1;
          const r = rng();
          const c = isEdge
            ? grassDark
            : r > 0.72
              ? grassLight
              : r > 0.25
                ? grass
                : grassDark;
          atlas.set(TILE.grassSide, x, y, adjustRgb(c, (rng() - 0.5) * 14));
        } else {
          const r = rng();
          if (r > 0.95) {
            atlas.set(TILE.grassSide, x, y, hexToRgb(0x969089));
          } else {
            atlas.set(TILE.grassSide, x, y, adjustRgb(dirt, (r - 0.5) * 30));
          }
        }
      }
    }
  }

  // 4: Stone (smooth gray with subtle stratified bands)
  {
    const rng = createRng(1005);
    const base = hexToRgb(0x7f7f7f);
    for (let y = 0; y < 16; y++) {
      const band = (y % 4 === 0 ? -5 : y % 4 === 2 ? 4 : 0);
      for (let x = 0; x < 16; x++) {
        const delta = band + (rng() - 0.5) * 20;
        atlas.set(TILE.stone, x, y, adjustRgb(base, delta));
      }
    }
  }

  // 5: Cobblestone (rounded stones with dark mortar seams)
  {
    const rng = createRng(1006);
    const mortar = hexToRgb(0x4b4b4b);
    const light = hexToRgb(0x9a9a9a);
    const mid = hexToRgb(0x767676);
    const dark = hexToRgb(0x5e5e5e);
    const mask = [
      "0111101111011110",
      "1222211222122221",
      "1233211232123321",
      "1222210111012221",
      "0111011111110110",
      "1122122222211221",
      "1232123332212321",
      "1222122222112221",
      "0110111001110110",
      "1221222112221221",
      "1321232112321321",
      "1221222112221221",
      "0111011011101110",
      "1222122122212221",
      "1232123123212321",
      "0111011001101110",
    ];
    for (let y = 0; y < 16; y++) {
      const row = mask[y]!;
      for (let x = 0; x < 16; x++) {
        const ch = row[x];
        const base = ch === "0" ? mortar : ch === "1" ? dark : ch === "2" ? mid : light;
        atlas.set(TILE.cobblestone, x, y, adjustRgb(base, (rng() - 0.5) * 14));
      }
    }
  }

  // 6: Stone bricks (clean masonry blocks)
  {
    const rng = createRng(1007);
    const mortar = hexToRgb(0x555555);
    const base = hexToRgb(0x828282);
    const hi = hexToRgb(0x9a9a9a);
    for (let y = 0; y < 16; y++) {
      const rowBand = Math.floor(y / 8);
      const localY = y % 8;
      const offsetX = rowBand === 0 ? 0 : 8;
      for (let x = 0; x < 16; x++) {
        const isMortar = localY === 0 || (x + offsetX) % 16 === 0 || (x + offsetX) % 16 === 8;
        if (isMortar && (localY === 0 || (rowBand === 0 ? x === 0 || x === 8 : x === 4 || x === 12))) {
          atlas.set(TILE.stoneBricks, x, y, mortar);
        } else if (localY === 0) {
          atlas.set(TILE.stoneBricks, x, y, mortar);
        } else if (localY === 1) {
          atlas.set(TILE.stoneBricks, x, y, adjustRgb(hi, (rng() - 0.5) * 10));
        } else if (localY === 7) {
          atlas.set(TILE.stoneBricks, x, y, adjustRgb(mortar, 14 + (rng() - 0.5) * 10));
        } else {
          atlas.set(TILE.stoneBricks, x, y, adjustRgb(base, (rng() - 0.5) * 18));
        }
      }
    }
  }

  // 7: Deepslate (dark layered slate)
  {
    const rng = createRng(1008);
    const base = hexToRgb(0x505056);
    for (let y = 0; y < 16; y++) {
      const wave = (Math.sin(y * 1.1) * 7);
      for (let x = 0; x < 16; x++) {
        atlas.set(TILE.deepslate, x, y, adjustRgb(base, wave + (rng() - 0.5) * 18));
      }
    }
  }

  // 8-10: Planks
  atlas.fillPlanks(TILE.oakPlanks, 0xa2824e, 1009);
  atlas.fillPlanks(TILE.sprucePlanks, 0x725430, 1010);
  atlas.fillPlanks(TILE.birchPlanks, 0xc8b780, 1011);

  // 11: Oak log side (vertical bark grooves)
  {
    const rng = createRng(1012);
    const dark = hexToRgb(0x4c3a22);
    const mid = hexToRgb(0x6d5533);
    const light = hexToRgb(0x826740);
    for (let x = 0; x < 16; x++) {
      const groove = x % 4 === 0 || x % 7 === 3;
      const ridge = x % 4 === 2;
      for (let y = 0; y < 16; y++) {
        const base = groove ? dark : ridge ? light : mid;
        atlas.set(TILE.oakLogSide, x, y, adjustRgb(base, (rng() - 0.5) * 16));
      }
    }
  }

  // 12: Oak log top (bark rim + concentric wood rings)
  {
    const rng = createRng(1013);
    const bark = hexToRgb(0x5f492a);
    const ringDark = hexToRgb(0x8b6c3e);
    const ringLight = hexToRgb(0xb8965d);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const borderDist = Math.min(x, y, 15 - x, 15 - y);
        if (borderDist === 0) {
          atlas.set(TILE.oakLogTop, x, y, adjustRgb(bark, (rng() - 0.5) * 14));
        } else if (borderDist % 2 === 1) {
          atlas.set(TILE.oakLogTop, x, y, adjustRgb(ringLight, (rng() - 0.5) * 12));
        } else {
          atlas.set(TILE.oakLogTop, x, y, adjustRgb(ringDark, (rng() - 0.5) * 12));
        }
      }
    }
  }

  // 13: Oak leaves (authentic chunky foliage clusters with transparent cutout gaps)
  {
    const rng = createRng(1014);
    const dark = hexToRgb(0x2d5e1e);
    const mid = hexToRgb(0x3f7f29);
    const light = hexToRgb(0x569c39);
    const deep = hexToRgb(0x1f4314);
    const mask = [
      "1220233202212320",
      "2321223221223221",
      "0212022132202122",
      "2202211223221023",
      "1232220212222212",
      "2123122220231220",
      "0221223122122321",
      "2312022212320212",
      "2220212322212223",
      "1022320213220122",
      "2231222122123220",
      "0122231202232122",
      "2213022221221231",
      "1222210322022322",
      "2310222212321022",
      "0222132022122210",
    ];
    for (let y = 0; y < 16; y++) {
      const row = mask[y]!;
      for (let x = 0; x < 16; x++) {
        const ch = row[x];
        if (ch === "0") {
          atlas.set(TILE.oakLeaves, x, y, deep, 0);
        } else {
          const base = ch === "1" ? dark : ch === "2" ? mid : light;
          atlas.set(TILE.oakLeaves, x, y, adjustRgb(base, (rng() - 0.5) * 14), 255);
        }
      }
    }
  }

  // 14-15: Sand & Gravel
  atlas.fillNoise(TILE.sand, 0xdfd89e, 14, 1015);
  atlas.fillNoise(TILE.gravel, 0x837f7e, 34, 1016);

  // 16: Water (smooth translucent Minecraft water with soft wave caustics)
  {
    const rng = createRng(1017);
    const deep = hexToRgb(0x2860cf);
    const mid = hexToRgb(0x3674e8);
    const light = hexToRgb(0x5292f8);
    const foam = hexToRgb(0x78b2ff);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const wave =
          Math.sin((x + y * 0.6) * 0.78) * 0.5 +
          Math.cos((y - x * 0.4) * 0.65) * 0.5;
        const c =
          wave > 0.65
            ? foam
            : wave > 0.15
              ? light
              : wave > -0.35
                ? mid
                : deep;
        atlas.set(TILE.water, x, y, adjustRgb(c, (rng() - 0.5) * 10), 195);
      }
    }
  }

  // 17: Lava (chunky flowing molten magma cells with bright yellow veins)
  {
    const rng = createRng(1018);
    const crust = hexToRgb(0xb23109);
    const darkOrange = hexToRgb(0xd95610);
    const orange = hexToRgb(0xf48418);
    const hotYellow = hexToRgb(0xfdd84a);
    const magma = [
      "1122332211001122",
      "1223322110001222",
      "2232211001112233",
      "2321100112222332",
      "1100112223321221",
      "0011223322110110",
      "1122333221100011",
      "2223322110011222",
      "2332211001222332",
      "1221100112233221",
      "0110112223322110",
      "0011223222110011",
      "1122332110011222",
      "2233221001122332",
      "2321100112233221",
      "1100011223322110",
    ];
    for (let y = 0; y < 16; y++) {
      const row = magma[y]!;
      for (let x = 0; x < 16; x++) {
        const ch = row[x];
        const base =
          ch === "0" ? crust : ch === "1" ? darkOrange : ch === "2" ? orange : hotYellow;
        atlas.set(TILE.lava, x, y, adjustRgb(base, (rng() - 0.5) * 12), 255);
      }
    }
  }

  // 18: Glass (transparent cutout center + crisp framed border + white glints)
  {
    const frame = hexToRgb(0xaadfee);
    const frameShadow = hexToRgb(0x88c8dc);
    const glint = hexToRgb(0xffffff);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const isFrame = x === 0 || y === 0 || x === 15 || y === 15;
        const isGlint =
          (x === 3 && y === 3) ||
          (x === 4 && y === 2) ||
          (x === 2 && y === 4) ||
          (x === 11 && y === 12) ||
          (x === 12 && y === 11) ||
          (x === 12 && y === 10);
        if (isFrame) {
          const isBottomRight = x === 15 || y === 15;
          atlas.set(TILE.glass, x, y, isBottomRight ? frameShadow : frame, 255);
        } else if (isGlint) {
          atlas.set(TILE.glass, x, y, glint, 255);
        } else {
          // Fully transparent interior so you can see right through windows!
          atlas.set(TILE.glass, x, y, [215, 244, 252], 0);
        }
      }
    }
  }

  // 19: Bedrock (iconic chaotic dark/light stone)
  {
    const rng = createRng(1019);
    const palette: readonly [number, number, number][] = [
      hexToRgb(0x1e1e1e),
      hexToRgb(0x3a3a3a),
      hexToRgb(0x5b5b5b),
      hexToRgb(0x747474),
      hexToRgb(0x2b2b2b),
    ];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        atlas.set(TILE.bedrock, x, y, palette[Math.floor(rng() * palette.length)]!);
      }
    }
  }

  // 20: Obsidian (deep indigo-black with purple glint flecks)
  {
    const rng = createRng(1020);
    const palette: readonly [number, number, number][] = [
      hexToRgb(0x100b19),
      hexToRgb(0x1c132d),
      hexToRgb(0x2a1d42),
      hexToRgb(0x46306e),
    ];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const r = rng();
        const c =
          r > 0.88 ? palette[3]! : r > 0.55 ? palette[2]! : r > 0.25 ? palette[1]! : palette[0]!;
        atlas.set(TILE.obsidian, x, y, c);
      }
    }
  }

  // 21: Netherrack
  atlas.fillNoise(TILE.netherrack, 0x6f3131, 28, 1021);

  // 22-29: Mineral & Metal blocks
  atlas.fillBevelBlock(TILE.goldBlock, 0xf6d03d, 0xfff176, 0xb8860b, 1022, false);
  atlas.fillBevelBlock(TILE.ironBlock, 0xd8d8d8, 0xf5f5f5, 0x999999, 1023, false);
  atlas.fillBevelBlock(TILE.diamondBlock, 0x5be6dc, 0xb4fbf5, 0x249c96, 1024, true);
  atlas.fillBevelBlock(TILE.emeraldBlock, 0x2ecb5b, 0x8ef7ac, 0x168536, 1025, true);
  atlas.fillBevelBlock(TILE.coalBlock, 0x222222, 0x3f3f3f, 0x101010, 1026, false);
  atlas.fillBevelBlock(TILE.redstoneBlock, 0xb32016, 0xf25244, 0x6e0e08, 1027, true);
  atlas.fillBevelBlock(TILE.lapisBlock, 0x1f4ea3, 0x4b7ee0, 0x112b63, 1028, false);
  atlas.fillBevelBlock(TILE.quartzBlock, 0xebe6df, 0xfaf8f5, 0xc7bfb2, 1029, false);

  // 30: Glowstone (bright golden clusters with amber cracks)
  {
    const rng = createRng(1030);
    const palette: readonly [number, number, number][] = [
      hexToRgb(0xfef3b6),
      hexToRgb(0xf9d571),
      hexToRgb(0xd99b38),
      hexToRgb(0x9e6722),
    ];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const crack = (x + y) % 5 === 0 && rng() > 0.4;
        const r = rng();
        const c = crack
          ? palette[3]!
          : r > 0.65
            ? palette[0]!
            : r > 0.3
              ? palette[1]!
              : palette[2]!;
        atlas.set(TILE.glowstone, x, y, c);
      }
    }
  }

  // 31: Bricks (red terracotta masonry + light gray mortar)
  {
    const rng = createRng(1031);
    const mortar = hexToRgb(0xc2bbb4);
    const base = hexToRgb(0x9c5542);
    for (let y = 0; y < 16; y++) {
      const band = Math.floor(y / 4);
      const localY = y % 4;
      const offsetX = band % 2 === 0 ? 0 : 4;
      for (let x = 0; x < 16; x++) {
        const isMortar = localY === 0 || (x + offsetX) % 8 === 0;
        if (isMortar) {
          atlas.set(TILE.bricks, x, y, adjustRgb(mortar, (rng() - 0.5) * 10));
        } else {
          atlas.set(TILE.bricks, x, y, adjustRgb(base, (rng() - 0.5) * 26));
        }
      }
    }
  }

  // 32: Snow block
  atlas.fillNoise(TILE.snowBlock, 0xf2f7f9, 8, 1032);

  // 33: Ice (cool pale translucent blue with diagonal shine streaks)
  {
    const rng = createRng(1033);
    const base = hexToRgb(0x91b8fe);
    const streak = hexToRgb(0xd8e8ff);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const isStreak = (x + y === 6) || (x + y === 7) || (x + y === 20);
        const c = isStreak ? streak : base;
        atlas.set(TILE.ice, x, y, adjustRgb(c, (rng() - 0.5) * 10), isStreak ? 235 : 195);
      }
    }
  }

  // 34-49: All 16 Wool colors
  for (let i = 0; i < WOOL_IDS.length; i++) {
    const id = WOOL_IDS[i]!;
    const hex = KNOWN_BLOCK_COLORS[id] ?? 0xe9ecec;
    atlas.fillWool(TILE.woolStart + i, hex, 1100 + i);
  }

  return atlas.pixels;
}

/**
 * Creates a crisp pixel-art `THREE.DataTexture` for the block atlas.
 * Uses `NearestFilter` and disables mipmaps to preserve authentic voxel pixel edges.
 */
export function createBlockAtlasTexture(): THREE.DataTexture {
  const data = generateBlockAtlasPixels();
  const texture = new THREE.DataTexture(
    data,
    BLOCK_ATLAS_WIDTH,
    BLOCK_ATLAS_HEIGHT,
    THREE.RGBAFormat,
  );
  texture.name = "minecraftBlockAtlas";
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
 * Patches a `THREE.MeshStandardMaterial` so each `InstancedMesh` block selects
 * its `side` / `top` / `bottom` tile from the atlas using the per-instance
 * `aTileIndices` (`vec3`) attribute and the box face normal.
 */
export function configureBlockAtlasMaterial(
  material: THREE.MeshStandardMaterial,
  atlasTexture: THREE.DataTexture,
  cacheVariant = "opaque",
): void {
  material.map = atlasTexture;
  material.customProgramCacheKey = () => `mc-block-atlas-v2-${cacheVariant}`;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec3 aTileIndices;
varying vec2 vAtlasUv;`,
      )
      .replace(
        "#include <uv_vertex>",
        `#include <uv_vertex>
float mcTileIndex = aTileIndices.x;
if (normal.y > 0.5) {
  mcTileIndex = aTileIndices.y;
} else if (normal.y < -0.5) {
  mcTileIndex = aTileIndices.z;
}
float mcCols = ${BLOCK_ATLAS_COLS.toFixed(1)};
float mcRows = ${BLOCK_ATLAS_ROWS.toFixed(1)};
float mcTileCol = mod(mcTileIndex, mcCols);
float mcTileRowFromTop = floor(mcTileIndex / mcCols);
float mcTileRow = (mcRows - 1.0) - mcTileRowFromTop;
float mcHalfTexelU = 0.5 / ${BLOCK_ATLAS_WIDTH.toFixed(1)};
float mcHalfTexelV = 0.5 / ${BLOCK_ATLAS_HEIGHT.toFixed(1)};
vec2 mcLocalUv = clamp(uv, vec2(0.0), vec2(1.0));
vec2 mcTileMin = vec2(mcTileCol / mcCols + mcHalfTexelU, mcTileRow / mcRows + mcHalfTexelV);
vec2 mcTileMax = vec2((mcTileCol + 1.0) / mcCols - mcHalfTexelU, (mcTileRow + 1.0) / mcRows - mcHalfTexelV);
vAtlasUv = mix(mcTileMin, mcTileMax, mcLocalUv);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec2 vAtlasUv;`,
      )
      .replace(
        "#include <map_fragment>",
        `#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vAtlasUv );
  diffuseColor *= sampledDiffuseColor;
#endif`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#ifdef USE_EMISSIVEMAP
  vec4 emissiveColor = texture2D( emissiveMap, vAtlasUv );
  totalEmissiveRadiance *= emissiveColor.rgb;
#endif`,
      );
  };
}
