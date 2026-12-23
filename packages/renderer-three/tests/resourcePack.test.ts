// packages/renderer-three/tests/resourcePack.test.ts
// Pure Node.js Vitest tests for the PNG decoder, built-in preset atlases, resource-pack
// zip/folder parsing, block atlas conversion, animations, and legacy terrain.png fallback.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { strToU8, zipSync, zlibSync } from "fflate";
import {
  BLOCK_ATLAS_COLS,
  BLOCK_ATLAS_HEIGHT,
  BLOCK_ATLAS_ROWS,
  BLOCK_ATLAS_WIDTH,
  BLOCK_TILE_SIZE,
  generateBlockAtlasPixels,
  getBlockTileMapping,
} from "../src/blockAtlas.js";
import { decodePng } from "../src/png.js";
import {
  RESOURCE_PACK_PRESET_LABELS,
  RESOURCE_PACK_PRESET_LIST,
  applyAtlasAnimations,
  buildAtlasFromResourcePack,
  generatePresetAtlas,
  getAtlasAnimationFramePixels,
  getResourcePackBlockModelOverrides,
  getResourcePackEntityTexture,
  parseResourcePackFiles,
  parseResourcePackZip,
  type ResourcePackData,
  type ResourcePackPreset,
  type RuntimeAtlas,
} from "../src/resourcePack.js";

// ---------------------------------------------------------------------------
// Test PNG encoder helpers (independent CRC32 implementation)
// ---------------------------------------------------------------------------

function testCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]!;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, testCrc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function makeIhdr(
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  interlace = 0,
): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  data[8] = bitDepth;
  data[9] = colorType;
  data[10] = 0;
  data[11] = 0;
  data[12] = interlace;
  return data;
}

function testPaeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function filterRow(
  row: Uint8Array,
  previous: Uint8Array | undefined,
  filterType: number,
  bpp: number,
): Uint8Array {
  const out = new Uint8Array(row.length);
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? row[i - bpp]! : 0;
    const up = previous ? previous[i]! : 0;
    const upperLeft = previous && i >= bpp ? previous[i - bpp]! : 0;
    let predictor: number;
    switch (filterType) {
      case 1:
        predictor = left;
        break;
      case 2:
        predictor = up;
        break;
      case 3:
        predictor = Math.floor((left + up) / 2);
        break;
      case 4:
        predictor = testPaeth(left, up, upperLeft);
        break;
      default:
        predictor = 0;
        break;
    }
    out[i] = (row[i]! - predictor) & 0xff;
  }
  return out;
}

interface PngSpec {
  width: number;
  height: number;
  colorType: number;
  bitDepth?: number;
  rows: Uint8Array[];
  filters?: number[];
  palette?: number[];
  trns?: Uint8Array;
  interlace?: number;
}

function encodePng(spec: PngSpec): Uint8Array {
  const bitDepth = spec.bitDepth ?? 8;
  const channels: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = Math.max(1, Math.ceil((channels[spec.colorType]! * bitDepth) / 8));
  const scanlines: Uint8Array[] = [];
  for (let y = 0; y < spec.height; y++) {
    const row = spec.rows[y]!;
    const filterType = spec.filters?.[y] ?? 0;
    const filtered = filterRow(row, y > 0 ? spec.rows[y - 1] : undefined, filterType, bpp);
    const line = new Uint8Array(1 + row.length);
    line[0] = filterType;
    line.set(filtered, 1);
    scanlines.push(line);
  }
  const idat = zlibSync(concatBytes(scanlines));
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk("IHDR", makeIhdr(spec.width, spec.height, bitDepth, spec.colorType, spec.interlace ?? 0)),
  ];
  if (spec.palette) parts.push(makeChunk("PLTE", Uint8Array.from(spec.palette)));
  if (spec.trns) parts.push(makeChunk("tRNS", spec.trns));
  parts.push(makeChunk("IDAT", idat));
  parts.push(makeChunk("IEND", new Uint8Array(0)));
  return concatBytes(parts);
}

function encodeRgbaPng(width: number, height: number, pixels: Uint8Array): Uint8Array {
  const rows: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(pixels.subarray(y * width * 4, (y + 1) * width * 4));
  }
  return encodePng({ width, height, colorType: 6, bitDepth: 8, rows });
}

function solidPixels(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = r;
    pixels[i * 4 + 1] = g;
    pixels[i * 4 + 2] = b;
    pixels[i * 4 + 3] = a;
  }
  return pixels;
}

function solidPng(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8Array {
  return encodeRgbaPng(width, height, solidPixels(width, height, r, g, b, a));
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function atlasPixelAt(atlas: RuntimeAtlas, tileIndex: number, xImg: number, yImg: number): number[] {
  const col = tileIndex % atlas.cols;
  const rowFromTop = Math.floor(tileIndex / atlas.cols);
  const dataY = atlas.height - 1 - (rowFromTop * atlas.tileSize + yImg);
  const offset = (dataY * atlas.width + col * atlas.tileSize + xImg) * 4;
  return Array.from(atlas.pixels.subarray(offset, offset + 4));
}

// ---------------------------------------------------------------------------
// PNG decoder
// ---------------------------------------------------------------------------

describe("decodePng", () => {
  it("decodes a 2x2 RGBA image into top-down row-major pixels", () => {
    const pixels = Uint8Array.from([
      255, 0, 0, 255,
      0, 255, 0, 128,
      0, 0, 255, 0,
      255, 255, 255, 255,
    ]);
    const decoded = decodePng(encodeRgbaPng(2, 2, pixels));
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect(Array.from(decoded.data)).toEqual(Array.from(pixels));
  });

  it("decodes 8-bit and 16-bit RGB images (alpha defaults to 255, 16-bit keeps high byte)", () => {
    const rgb8 = decodePng(
      encodePng({
        width: 2,
        height: 1,
        colorType: 2,
        rows: [Uint8Array.from([255, 0, 0, 0, 255, 0])],
      }),
    );
    expect(Array.from(rgb8.data)).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);

    const rgb16 = decodePng(
      encodePng({
        width: 1,
        height: 1,
        colorType: 2,
        bitDepth: 16,
        rows: [Uint8Array.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66])],
      }),
    );
    expect(Array.from(rgb16.data)).toEqual([0x11, 0x33, 0x55, 255]);
  });

  it("decodes palette images with tRNS alpha and 4-bit palette indices", () => {
    const pal8 = decodePng(
      encodePng({
        width: 2,
        height: 1,
        colorType: 3,
        rows: [Uint8Array.from([0, 1])],
        palette: [255, 0, 0, 0, 0, 255],
        trns: Uint8Array.from([0, 128]),
      }),
    );
    expect(Array.from(pal8.data)).toEqual([255, 0, 0, 0, 0, 0, 255, 128]);

    const pal4 = decodePng(
      encodePng({
        width: 3,
        height: 1,
        colorType: 3,
        bitDepth: 4,
        rows: [Uint8Array.from([0x01, 0x20])],
        palette: [255, 0, 0, 0, 255, 0, 0, 0, 255],
        trns: Uint8Array.from([255, 0, 128]),
      }),
    );
    expect(Array.from(pal4.data)).toEqual([
      255, 0, 0, 255,
      0, 255, 0, 0,
      0, 0, 255, 128,
    ]);
  });

  it("decodes grayscale at 1/4/8/16-bit plus gray+alpha", () => {
    const gray1 = decodePng(
      encodePng({
        width: 4,
        height: 1,
        colorType: 0,
        bitDepth: 1,
        rows: [Uint8Array.from([0b01010000])],
      }),
    );
    expect(Array.from(gray1.data)).toEqual([
      0, 0, 0, 255,
      255, 255, 255, 255,
      0, 0, 0, 255,
      255, 255, 255, 255,
    ]);

    const gray4 = decodePng(
      encodePng({
        width: 2,
        height: 1,
        colorType: 0,
        bitDepth: 4,
        rows: [Uint8Array.from([0x0f])],
      }),
    );
    expect(Array.from(gray4.data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);

    const gray16 = decodePng(
      encodePng({
        width: 2,
        height: 1,
        colorType: 0,
        bitDepth: 16,
        rows: [Uint8Array.from([0x12, 0x34, 0xab, 0xcd])],
      }),
    );
    expect(Array.from(gray16.data)).toEqual([0x12, 0x12, 0x12, 255, 0xab, 0xab, 0xab, 255]);

    const grayAlpha = decodePng(
      encodePng({
        width: 1,
        height: 1,
        colorType: 4,
        rows: [Uint8Array.from([120, 200])],
      }),
    );
    expect(Array.from(grayAlpha.data)).toEqual([120, 120, 120, 200]);

    const rgba16 = decodePng(
      encodePng({
        width: 1,
        height: 1,
        colorType: 6,
        bitDepth: 16,
        rows: [Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])],
      }),
    );
    expect(Array.from(rgba16.data)).toEqual([1, 3, 5, 7]);
  });

  it("honors grayscale tRNS color-key transparency", () => {
    const decoded = decodePng(
      encodePng({
        width: 2,
        height: 1,
        colorType: 0,
        rows: [Uint8Array.from([10, 20])],
        trns: Uint8Array.from([0, 20]),
      }),
    );
    expect(Array.from(decoded.data)).toEqual([10, 10, 10, 255, 20, 20, 20, 0]);
  });

  it("unfilters all five PNG scanline filters (None/Sub/Up/Average/Paeth)", () => {
    const width = 6;
    const height = 5;
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        pixels[offset] = (x * 47 + y * 13) % 256;
        pixels[offset + 1] = (x * 31 + y * 59) % 256;
        pixels[offset + 2] = (x * 17 + y * 97) % 256;
        pixels[offset + 3] = 255 - ((x + y * 3) % 64);
      }
    }
    const rows: Uint8Array[] = [];
    for (let y = 0; y < height; y++) {
      rows.push(pixels.subarray(y * width * 4, (y + 1) * width * 4));
    }
    const png = encodePng({
      width,
      height,
      colorType: 6,
      rows,
      filters: [0, 1, 2, 3, 4],
    });
    const decoded = decodePng(png);
    expect(Array.from(decoded.data)).toEqual(Array.from(pixels));

    // RGB (bpp = 3) through the same filter set, ensuring filter offsets are channel-aware.
    const rgbRows: Uint8Array[] = [];
    for (let y = 0; y < height; y++) {
      const row = new Uint8Array(width * 3);
      for (let i = 0; i < row.length; i++) row[i] = (i * 29 + y * 71) % 256;
      rgbRows.push(row);
    }
    const rgbDecoded = decodePng(
      encodePng({ width, height, colorType: 2, rows: rgbRows, filters: [4, 3, 2, 1, 0] }),
    );
    expect(rgbDecoded.width).toBe(width);
    expect(Array.from(rgbDecoded.data.subarray(0, 3))).toEqual([
      rgbRows[0]![0]!,
      rgbRows[0]![1]!,
      rgbRows[0]![2]!,
    ]);
    expect(rgbDecoded.data[rgbDecoded.data.length - 1]).toBe(255);
  });

  it("rejects malformed PNG data with descriptive errors", () => {
    const valid = solidPng(2, 2, 10, 20, 30, 255);

    const badSignature = Uint8Array.from(valid);
    badSignature[0] = 0x00;
    expect(() => decodePng(badSignature)).toThrow(/signature/i);

    expect(() => decodePng(valid.slice(0, 4))).toThrow(/truncated/i);
    expect(() => decodePng(valid.slice(0, 24))).toThrow(/truncated/i);
    expect(() => decodePng(valid.slice(0, valid.length - 12))).toThrow(/IEND/i);

    const badCrc = Uint8Array.from(valid);
    const idatIndex = Buffer.from(badCrc).indexOf("IDAT");
    expect(idatIndex).toBeGreaterThan(0);
    badCrc[idatIndex + 4] ^= 0xff;
    expect(() => decodePng(badCrc)).toThrow(/CRC/i);

    const interlaced = encodePng({
      width: 2,
      height: 2,
      colorType: 6,
      rows: [new Uint8Array(8), new Uint8Array(8)],
      interlace: 1,
    });
    expect(() => decodePng(interlaced)).toThrow(/Adam7|interlac/i);

    const missingPalette = encodePng({
      width: 1,
      height: 1,
      colorType: 3,
      rows: [Uint8Array.from([0])],
    });
    expect(() => decodePng(missingPalette)).toThrow(/PLTE/i);

    const badIndex = encodePng({
      width: 1,
      height: 1,
      colorType: 3,
      rows: [Uint8Array.from([5])],
      palette: [255, 0, 0],
    });
    expect(() => decodePng(badIndex)).toThrow(/palette index/i);
  });
});

// ---------------------------------------------------------------------------
// Built-in preset atlases
// ---------------------------------------------------------------------------

describe("preset atlases", () => {
  it("exposes the five presets in order with labels", () => {
    expect(RESOURCE_PACK_PRESET_LIST).toEqual([
      "default",
      "faithful32",
      "barebones",
      "medieval",
      "retro_alpha",
    ]);
    expect(RESOURCE_PACK_PRESET_LABELS).toEqual({
      default: "Default Minecraft Style",
      faithful32: "Faithful 32×",
      barebones: "Bare Bones / Plastic",
      medieval: "Medieval / Rustic",
      retro_alpha: "Retro Alpha",
    });
  });

  it("default preset deep-copies generateBlockAtlasPixels at 16px", () => {
    const atlas = generatePresetAtlas("default");
    const base = generateBlockAtlasPixels();
    expect(atlas.source).toBe("preset:default");
    expect(atlas.preset).toBe("default");
    expect(atlas.tileSize).toBe(16);
    expect(atlas.cols).toBe(8);
    expect(atlas.rows).toBe(8);
    expect(atlas.width).toBe(BLOCK_ATLAS_WIDTH);
    expect(atlas.height).toBe(BLOCK_ATLAS_HEIGHT);
    expect(atlas.width).toBe(128);
    expect(atlas.height).toBe(128);
    expect(atlas.matchedTiles).toBe(0);
    expect(atlas.animations).toEqual([]);
    expect(atlas.pixels).toEqual(base);
    expect(atlas.pixels).not.toBe(base);

    atlas.pixels[0] = atlas.pixels[0]! ^ 0xff;
    expect(generateBlockAtlasPixels()[0]).not.toBe(atlas.pixels[0]);
  });

  it("faithful32 produces a deterministic 32px (256x256) atlas with extra detail", () => {
    const a = generatePresetAtlas("faithful32");
    const b = generatePresetAtlas("faithful32");
    expect(a.tileSize).toBe(32);
    expect(a.width).toBe(256);
    expect(a.height).toBe(256);
    expect(a.cols).toBe(BLOCK_ATLAS_COLS);
    expect(a.rows).toBe(BLOCK_ATLAS_ROWS);
    expect(a.pixels.length).toBe(256 * 256 * 4);
    expect(a.source).toBe("preset:faithful32");
    expect(a.preset).toBe("faithful32");
    expect(a.animations).toEqual([]);
    expect(a.matchedTiles).toBe(0);
    expect(Array.from(a.pixels)).toEqual(Array.from(b.pixels));

    // Detail: the 2x2 subpixels derived from one base pixel are not all identical.
    const stoneTile = getBlockTileMapping("minecraft:stone").side;
    const base = generateBlockAtlasPixels();
    const baseOffset = ((BLOCK_ATLAS_HEIGHT - 1 - (Math.floor(stoneTile / BLOCK_ATLAS_COLS) * BLOCK_TILE_SIZE + 4)) * BLOCK_ATLAS_WIDTH + (stoneTile % BLOCK_ATLAS_COLS) * BLOCK_TILE_SIZE + 4) * 4;
    const baseColor = Array.from(base.subarray(baseOffset, baseOffset + 4));
    const subColors = new Set<string>();
    for (let sy = 0; sy < 2; sy++) {
      for (let sx = 0; sx < 2; sx++) {
        const xImg = 4 * 2 + sx;
        const yImg = 4 * 2 + sy;
        const col = stoneTile % a.cols;
        const rowFromTop = Math.floor(stoneTile / a.cols);
        const dataY = a.height - 1 - (rowFromTop * a.tileSize + yImg);
        const offset = (dataY * a.width + col * a.tileSize + xImg) * 4;
        subColors.add(Array.from(a.pixels.subarray(offset, offset + 4)).join(","));
      }
    }
    expect(subColors.size).toBeGreaterThan(1);
    // Still recognizably the same base color (subtle variation, not a new palette).
    const rgb = baseColor.slice(0, 3);
    for (const color of subColors) {
      const [r, g, bl] = color.split(",").map(Number) as [number, number, number];
      expect(Math.abs(r - rgb[0]!)).toBeLessThanOrEqual(24);
      expect(Math.abs(g - rgb[1]!)).toBeLessThanOrEqual(24);
      expect(Math.abs(bl - rgb[2]!)).toBeLessThanOrEqual(24);
    }
  });

  it("generates deterministic 16px 128x128 atlases for barebones, medieval and retro_alpha", () => {
    for (const preset of ["barebones", "medieval", "retro_alpha"] as const) {
      const first = generatePresetAtlas(preset);
      const second = generatePresetAtlas(preset);
      expect(first.tileSize).toBe(16);
      expect(first.width).toBe(128);
      expect(first.height).toBe(128);
      expect(first.pixels.length).toBe(128 * 128 * 4);
      expect(first.source).toBe(`preset:${preset}`);
      expect(first.preset).toBe(preset);
      expect(first.animations).toEqual([]);
      expect(first.matchedTiles).toBe(0);
      expect(Array.from(first.pixels)).toEqual(Array.from(second.pixels));
      const base = generateBlockAtlasPixels();
      expect(Array.from(first.pixels)).not.toEqual(Array.from(base));
    }
  });

  it("gives every preset a distinct deterministic pixel hash", () => {
    const hashes = new Map<string, string>();
    for (const preset of RESOURCE_PACK_PRESET_LIST) {
      const atlas = generatePresetAtlas(preset);
      const hash = sha256Hex(atlas.pixels);
      expect(hashes.has(hash)).toBe(false);
      hashes.set(hash, preset);
      expect(sha256Hex(generatePresetAtlas(preset).pixels)).toBe(hash);
    }
    expect(hashes.size).toBe(5);
  });

  it("preserves transparent (glass/leaves) pixels and all alpha values across presets", () => {
    const base = generateBlockAtlasPixels();
    let transparentCount = 0;
    for (let i = 3; i < base.length; i += 4) {
      if (base[i] === 0) transparentCount++;
    }
    expect(transparentCount).toBeGreaterThan(0);

    for (const preset of ["barebones", "medieval", "retro_alpha", "default"] as ResourcePackPreset[]) {
      const atlas = generatePresetAtlas(preset);
      let alphaMismatch = 0;
      let transparentGainedAlpha = 0;
      for (let i = 0; i < base.length; i += 4) {
        if (atlas.pixels[i + 3] !== base[i + 3]) alphaMismatch++;
        if (base[i + 3] === 0 && atlas.pixels[i + 3] !== 0) transparentGainedAlpha++;
      }
      expect(alphaMismatch).toBe(0);
      expect(transparentGainedAlpha).toBe(0);
    }

    const faithful = generatePresetAtlas("faithful32");
    for (let tile = 0; tile < BLOCK_ATLAS_COLS * BLOCK_ATLAS_ROWS; tile++) {
      for (let y = 0; y < BLOCK_TILE_SIZE; y++) {
        for (let x = 0; x < BLOCK_TILE_SIZE; x++) {
          const baseOffset =
            ((BLOCK_ATLAS_HEIGHT - 1 - (Math.floor(tile / BLOCK_ATLAS_COLS) * BLOCK_TILE_SIZE + y)) *
              BLOCK_ATLAS_WIDTH +
              (tile % BLOCK_ATLAS_COLS) * BLOCK_TILE_SIZE +
              x) *
            4;
          const baseAlpha = base[baseOffset + 3]!;
          for (let sy = 0; sy < 2; sy++) {
            for (let sx = 0; sx < 2; sx++) {
              const xImg = x * 2 + sx;
              const yImg = y * 2 + sy;
              const col = tile % faithful.cols;
              const rowFromTop = Math.floor(tile / faithful.cols);
              const dataY = faithful.height - 1 - (rowFromTop * faithful.tileSize + yImg);
              const offset = (dataY * faithful.width + col * faithful.tileSize + xImg) * 4;
              expect(faithful.pixels[offset + 3]).toBe(baseAlpha);
            }
          }
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Resource pack parsing + atlas building
// ---------------------------------------------------------------------------

function buildTestPackZip(): Uint8Array {
  const waterPixels = new Uint8Array(16 * 48 * 4);
  const frameColors: [number, number, number][] = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
  ];
  for (let frame = 0; frame < 3; frame++) {
    const color = frameColors[frame]!;
    for (let i = 0; i < 16 * 16; i++) {
      const offset = (frame * 16 * 16 + i) * 4;
      waterPixels[offset] = color[0];
      waterPixels[offset + 1] = color[1];
      waterPixels[offset + 2] = color[2];
      waterPixels[offset + 3] = 255;
    }
  }

  // oak_planks.png (32px) is intentionally listed first so it determines the atlas tileSize.
  return zipSync({
    "pack.mcmeta": strToU8(
      JSON.stringify({ pack: { pack_format: 42, description: "Test Pack" } }),
    ),
    "assets/minecraft/textures/block/oak_planks.png": solidPng(32, 32, 0, 0, 255),
    "assets/minecraft/textures/block/stone.png": solidPng(16, 16, 255, 0, 0),
    "assets/minecraft/textures/block/grass_block_top.png": solidPng(16, 16, 10, 200, 10),
    "assets/minecraft/textures/block/grass_block_side.png": solidPng(16, 16, 120, 80, 30),
    "assets/minecraft/textures/block/dirt.png": solidPng(16, 16, 90, 60, 40),
    "assets/minecraft/textures/block/oak_log.png": solidPng(16, 16, 100, 70, 20),
    "assets/minecraft/textures/block/oak_log_top.png": solidPng(16, 16, 200, 170, 90),
    "assets/minecraft/textures/block/water.png": encodeRgbaPng(16, 48, waterPixels),
    "assets/minecraft/textures/block/water.png.mcmeta": strToU8(
      JSON.stringify({ animation: { frametime: 5, frames: [0, 1, 2] } }),
    ),
    "assets/minecraft/textures/entity/steve.png": solidPng(2, 2, 1, 2, 3),
    "assets/minecraft/models/block/stone.json": strToU8(JSON.stringify({ parent: "block/cube_all" })),
    "assets/minecraft/blockstates/stone.json": strToU8(JSON.stringify({ variants: {} })),
    "assets/minecraft/textures/not_a_model.json": strToU8("{}"),
  });
}

describe("parseResourcePackZip / parseResourcePackFiles", () => {
  it("parses a standard zip pack and keeps preserved files", () => {
    const pack = parseResourcePackZip(buildTestPackZip());
    expect(pack.name).toBe("Test Pack");
    expect(pack.packFormat).toBe(42);
    expect(pack.packMeta).toEqual({ pack: { pack_format: 42, description: "Test Pack" } });
    expect(pack.files).toBeInstanceOf(Map);
    expect(pack.files.has("pack.mcmeta")).toBe(true);
    expect(pack.files.has("assets/minecraft/textures/block/stone.png")).toBe(true);
    expect(pack.files.has("assets/minecraft/textures/entity/steve.png")).toBe(true);
  });

  it("strips a single nested root folder wrapper from zip and folder imports", () => {
    const zip = zipSync({
      "MyPack/pack.mcmeta": strToU8(
        JSON.stringify({ pack: { pack_format: 34, description: "Nested Pack" } }),
      ),
      "MyPack/assets/minecraft/textures/block/stone.png": solidPng(16, 16, 255, 0, 0),
    });
    const fromZip = parseResourcePackZip(zip);
    expect(fromZip.name).toBe("Nested Pack");
    expect(fromZip.packFormat).toBe(34);
    expect(fromZip.files.has("pack.mcmeta")).toBe(true);
    expect(fromZip.files.has("assets/minecraft/textures/block/stone.png")).toBe(true);
    expect(fromZip.files.has("MyPack/pack.mcmeta")).toBe(false);

    const atlas = buildAtlasFromResourcePack(fromZip);
    expect(atlas.tileSize).toBe(16);
    expect(atlas.matchedTiles).toBe(1);
    const stoneTile = getBlockTileMapping("minecraft:stone").side;
    expect(atlasPixelAt(atlas, stoneTile, 0, 0)).toEqual([255, 0, 0, 255]);

    // Folder-style import (Record and Map) with the same wrapper + "./" prefix handling.
    const baseEntries: [string, Uint8Array][] = [
      [
        "MyFolder/pack.mcmeta",
        strToU8(JSON.stringify({ pack: { pack_format: 34, description: "Folder Pack" } })),
      ],
      ["MyFolder/assets/minecraft/textures/block/stone.png", solidPng(16, 16, 0, 255, 0)],
    ];
    const fromRecord = parseResourcePackFiles(Object.fromEntries(baseEntries));
    expect(fromRecord.name).toBe("Folder Pack");
    expect(fromRecord.files.has("assets/minecraft/textures/block/stone.png")).toBe(true);

    const fromMap = parseResourcePackFiles(new Map(baseEntries));
    expect(fromMap.name).toBe("Folder Pack");
    expect(fromMap.files.has("pack.mcmeta")).toBe(true);
  });

  it("rejects malformed or missing pack.mcmeta with clear errors", () => {
    expect(() =>
      parseResourcePackZip(zipSync({ "pack.mcmeta": strToU8("{ not valid json") })),
    ).toThrow(/pack\.mcmeta/i);

    expect(() =>
      parseResourcePackZip(
        zipSync({ "pack.mcmeta": strToU8(JSON.stringify({ pack: { description: "No format" } })) }),
      ),
    ).toThrow(/pack_format/i);

    expect(() =>
      parseResourcePackZip(
        zipSync({ "pack.mcmeta": strToU8(JSON.stringify({ pack: { pack_format: "42" } })) }),
      ),
    ).toThrow(/pack_format/i);

    expect(() =>
      parseResourcePackZip(zipSync({ "README.txt": strToU8("not a pack") })),
    ).toThrow(/pack\.mcmeta/i);

    expect(() =>
      parseResourcePackFiles({
        "assets/minecraft/textures/block/stone.png": solidPng(16, 16, 255, 0, 0),
      }),
    ).toThrow(/pack\.mcmeta/i);
  });

  it("accepts legacy packs with pack.txt + terrain.png but no pack.mcmeta", () => {
    const terrain = new Uint8Array(256 * 256 * 4);
    terrain.fill(40);
    const fillCell = (index: number, color: [number, number, number, number]) => {
      const col = index % 16;
      const row = Math.floor(index / 16);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const offset = ((row * 16 + y) * 256 + col * 16 + x) * 4;
          terrain[offset] = color[0];
          terrain[offset + 1] = color[1];
          terrain[offset + 2] = color[2];
          terrain[offset + 3] = color[3];
        }
      }
    };
    fillCell(0, [10, 200, 10, 255]); // grass top
    fillCell(3, [120, 80, 30, 255]); // grass side
    fillCell(2, [90, 60, 40, 255]); // dirt
    // Stone cell: top half red, bottom half blue to verify top-down -> data orientation flip.
    fillCell(1, [0, 0, 0, 255]);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 15; x++) {
        const offset = ((0 * 16 + y) * 256 + 1 * 16 + x) * 4;
        terrain[offset] = y < 8 ? 255 : 0;
        terrain[offset + 1] = 0;
        terrain[offset + 2] = y < 8 ? 0 : 255;
        terrain[offset + 3] = 255;
      }
    }
    fillCell(16, [150, 150, 150, 255]); // cobblestone
    fillCell(4, [210, 170, 90, 255]); // oak planks
    fillCell(5, [100, 70, 20, 255]); // oak log side
    fillCell(21, [200, 170, 90, 255]); // oak log top
    fillCell(52, [30, 160, 30, 255]); // leaves
    fillCell(205, [20, 40, 220, 255]); // water

    const zip = zipSync({
      "pack.txt": strToU8("Legacy Pack\n"),
      "terrain.png": encodeRgbaPng(256, 256, terrain),
    });
    const pack = parseResourcePackZip(zip);
    expect(pack.name).toBe("Legacy Pack");
    expect(pack.packFormat).toBeUndefined();

    const atlas = buildAtlasFromResourcePack(pack);
    expect(atlas.source).toBe("legacy-terrain");
    expect(atlas.tileSize).toBe(16);
    expect(atlas.width).toBe(128);
    expect(atlas.height).toBe(128);
    expect(atlas.animations).toEqual([]);
    expect(atlas.matchedTiles).toBe(14);

    const grass = getBlockTileMapping("minecraft:grass_block");
    expect(atlasPixelAt(atlas, grass.top, 0, 0)).toEqual([10, 200, 10, 255]);
    expect(atlasPixelAt(atlas, grass.side, 8, 8)).toEqual([120, 80, 30, 255]);
    expect(atlasPixelAt(atlas, getBlockTileMapping("minecraft:dirt").side, 0, 0)).toEqual([
      90, 60, 40, 255,
    ]);
    const stoneTile = getBlockTileMapping("minecraft:stone").side;
    expect(atlasPixelAt(atlas, stoneTile, 4, 0)).toEqual([255, 0, 0, 255]);
    expect(atlasPixelAt(atlas, stoneTile, 4, 15)).toEqual([0, 0, 255, 255]);
    expect(atlasPixelAt(atlas, getBlockTileMapping("minecraft:cobblestone").side, 0, 0)).toEqual([
      150, 150, 150, 255,
    ]);
    expect(atlasPixelAt(atlas, getBlockTileMapping("minecraft:oak_planks").side, 0, 0)).toEqual([
      210, 170, 90, 255,
    ]);
    const log = getBlockTileMapping("minecraft:oak_log");
    expect(atlasPixelAt(atlas, log.side, 0, 0)).toEqual([100, 70, 20, 255]);
    expect(atlasPixelAt(atlas, log.top, 0, 0)).toEqual([200, 170, 90, 255]);
    expect(atlasPixelAt(atlas, getBlockTileMapping("minecraft:oak_leaves").side, 0, 0)).toEqual([
      30, 160, 30, 255,
    ]);
    expect(atlasPixelAt(atlas, getBlockTileMapping("minecraft:water").side, 0, 0)).toEqual([
      20, 40, 220, 255,
    ]);

    // Alternate legacy terrain location is accepted too.
    const altPack = parseResourcePackFiles({
      "assets/minecraft/textures/terrain.png": encodeRgbaPng(256, 256, terrain),
    });
    expect(altPack.name).toBe("Legacy Resource Pack");
    expect(buildAtlasFromResourcePack(altPack).source).toBe("legacy-terrain");
  });
});

describe("buildAtlasFromResourcePack", () => {
  it("maps block textures, resamples mixed resolutions, and keeps defaults for missing tiles", () => {
    const pack = parseResourcePackZip(buildTestPackZip());
    const atlas = buildAtlasFromResourcePack(pack);

    expect(atlas.source).toBe("pack:Test Pack");
    expect(atlas.tileSize).toBe(32);
    expect(atlas.cols).toBe(8);
    expect(atlas.rows).toBe(8);
    expect(atlas.width).toBe(256);
    expect(atlas.height).toBe(256);
    expect(atlas.pixels.length).toBe(256 * 256 * 4);
    expect(atlas.packFormat).toBe(42);
    expect(atlas.packMeta).toEqual({ pack: { pack_format: 42, description: "Test Pack" } });
    expect(atlas.matchedTiles).toBe(8);

    const stone = getBlockTileMapping("minecraft:stone").side;
    const planks = getBlockTileMapping("minecraft:oak_planks").side;
    const grass = getBlockTileMapping("minecraft:grass_block");
    const log = getBlockTileMapping("minecraft:oak_log");
    const water = getBlockTileMapping("minecraft:water").side;

    // 32px native oak_planks (blue) at image-space corners (bottom-up data orientation).
    expect(atlasPixelAt(atlas, planks, 0, 0)).toEqual([0, 0, 255, 255]);
    expect(atlasPixelAt(atlas, planks, 31, 31)).toEqual([0, 0, 255, 255]);
    // 16px stone upscaled to 32px (red).
    expect(atlasPixelAt(atlas, stone, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(atlasPixelAt(atlas, stone, 31, 31)).toEqual([255, 0, 0, 255]);
    expect(atlasPixelAt(atlas, grass.top, 5, 5)).toEqual([10, 200, 10, 255]);
    expect(atlasPixelAt(atlas, grass.side, 5, 5)).toEqual([120, 80, 30, 255]);
    expect(atlasPixelAt(atlas, grass.bottom, 5, 5)).toEqual([90, 60, 40, 255]);
    expect(atlasPixelAt(atlas, log.side, 5, 5)).toEqual([100, 70, 20, 255]);
    expect(atlasPixelAt(atlas, log.top, 5, 5)).toEqual([200, 170, 90, 255]);
    // First water strip frame written into the atlas tile.
    expect(atlasPixelAt(atlas, water, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(atlasPixelAt(atlas, water, 31, 31)).toEqual([255, 0, 0, 255]);

    // Unmatched tile (sand) keeps the default base content upscaled 16 -> 32.
    const base = generateBlockAtlasPixels();
    const sand = getBlockTileMapping("minecraft:sand").side;
    const baseOffset =
      ((BLOCK_ATLAS_HEIGHT - 1 - (Math.floor(sand / BLOCK_ATLAS_COLS) * BLOCK_TILE_SIZE + 3)) *
        BLOCK_ATLAS_WIDTH +
        (sand % BLOCK_ATLAS_COLS) * BLOCK_TILE_SIZE +
        2) *
      4;
    expect(atlasPixelAt(atlas, sand, 5, 7)).toEqual(Array.from(base.subarray(baseOffset, baseOffset + 4)));
  });

  it("parses animation mcmeta, slices strip frames, and cycles via applyAtlasAnimations", () => {
    const pack = parseResourcePackZip(buildTestPackZip());
    const atlas = buildAtlasFromResourcePack(pack);
    const water = getBlockTileMapping("minecraft:water").side;

    expect(atlas.animations).toHaveLength(1);
    const animation = atlas.animations[0]!;
    expect(animation.tileIndex).toBe(water);
    expect(animation.frameTimeMs).toBe(250);
    expect(animation.frames).toHaveLength(3);
    for (const frame of animation.frames) {
      expect(frame.length).toBe(32 * 32 * 4);
    }
    // Frame buffers are in per-tile data orientation; center pixel reflects strip frame color.
    expect(Array.from(animation.frames[0]!.subarray(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(animation.frames[1]!.subarray(0, 4))).toEqual([0, 255, 0, 255]);
    expect(Array.from(animation.frames[2]!.subarray(0, 4))).toEqual([0, 0, 255, 255]);

    const originalFirst = Array.from(atlas.pixels.subarray(0, 16));
    const at0 = applyAtlasAnimations(atlas, 0);
    expect(atlasPixelFromBuffer(at0, atlas, water, 4, 4)).toEqual([255, 0, 0, 255]);

    const at300 = applyAtlasAnimations(atlas, 300);
    expect(atlasPixelFromBuffer(at300, atlas, water, 4, 4)).toEqual([0, 255, 0, 255]);

    const at600 = applyAtlasAnimations(atlas, 600);
    expect(atlasPixelFromBuffer(at600, atlas, water, 4, 4)).toEqual([0, 0, 255, 255]);

    const at750 = applyAtlasAnimations(atlas, 750);
    expect(atlasPixelFromBuffer(at750, atlas, water, 4, 4)).toEqual([255, 0, 0, 255]);

    // Tiles without animation are copied unchanged.
    const stone = getBlockTileMapping("minecraft:stone").side;
    expect(atlasPixelFromBuffer(at300, atlas, stone, 4, 4)).toEqual([255, 0, 0, 255]);

    // Pure: original atlas pixels are untouched, and outPixels is honored.
    expect(Array.from(atlas.pixels.subarray(0, 16))).toEqual(originalFirst);
    expect(Array.from(getAtlasAnimationFramePixels(atlas, 300))).toEqual(Array.from(at300));
    const reused = new Uint8Array(atlas.pixels.length);
    const returned = applyAtlasAnimations(atlas, 300, reused);
    expect(returned).toBe(reused);
    expect(atlasPixelFromBuffer(reused, atlas, water, 4, 4)).toEqual([0, 255, 0, 255]);
  });

  it("ignores malformed mcmeta, non-strip mcmeta, and accepts strips without mcmeta", () => {
    const waterStrip = new Uint8Array(16 * 32 * 4);
    for (let i = 0; i < 16 * 16; i++) {
      waterStrip[i * 4] = 255;
      waterStrip[i * 4 + 3] = 255;
      const offset = (16 * 16 + i) * 4;
      waterStrip[offset + 1] = 255;
      waterStrip[offset + 3] = 255;
    }
    const pack = parseResourcePackFiles({
      "pack.mcmeta": strToU8(JSON.stringify({ pack: { pack_format: 42, description: "Anim Pack" } })),
      "assets/minecraft/textures/block/water.png": encodeRgbaPng(16, 32, waterStrip),
      "assets/minecraft/textures/block/water.png.mcmeta": strToU8("{ broken json"),
    });
    const atlas = buildAtlasFromResourcePack(pack);
    expect(atlas.matchedTiles).toBe(1);
    expect(atlas.animations).toEqual([]);
    const water = getBlockTileMapping("minecraft:water").side;
    expect(atlasPixelAt(atlas, water, 0, 0)).toEqual([255, 0, 0, 255]);

    // Strip without mcmeta animates with default 100ms frames.
    const noMetaPack = parseResourcePackFiles({
      "pack.mcmeta": strToU8(JSON.stringify({ pack: { pack_format: 42, description: "Strip" } })),
      "assets/minecraft/textures/block/water.png": encodeRgbaPng(16, 32, waterStrip),
    });
    const noMetaAtlas = buildAtlasFromResourcePack(noMetaPack);
    expect(noMetaAtlas.animations).toHaveLength(1);
    expect(noMetaAtlas.animations[0]!.frameTimeMs).toBe(100);
    expect(noMetaAtlas.animations[0]!.frames).toHaveLength(2);

    // Static texture with mcmeta frames list is ignored.
    const staticPack = parseResourcePackFiles({
      "pack.mcmeta": strToU8(JSON.stringify({ pack: { pack_format: 42, description: "Static" } })),
      "assets/minecraft/textures/block/stone.png": solidPng(16, 16, 255, 0, 0),
      "assets/minecraft/textures/block/stone.png.mcmeta": strToU8(
        JSON.stringify({ animation: { frames: [0, 1] } }),
      ),
    });
    const staticAtlas = buildAtlasFromResourcePack(staticPack);
    expect(staticAtlas.matchedTiles).toBe(1);
    expect(staticAtlas.animations).toEqual([]);
  });

  it("resolves animation frame lists with repeated and invalid entries", () => {
    const strip = new Uint8Array(16 * 48 * 4);
    const colors: [number, number, number][] = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
    ];
    for (let frame = 0; frame < 3; frame++) {
      for (let i = 0; i < 256; i++) {
        const offset = (frame * 256 + i) * 4;
        strip[offset] = colors[frame]![0];
        strip[offset + 1] = colors[frame]![1];
        strip[offset + 2] = colors[frame]![2];
        strip[offset + 3] = 255;
      }
    }
    const pack = parseResourcePackFiles({
      "pack.mcmeta": strToU8(JSON.stringify({ pack: { pack_format: 42, description: "Frames" } })),
      "assets/minecraft/textures/block/water.png": encodeRgbaPng(16, 48, strip),
      "assets/minecraft/textures/block/water.png.mcmeta": strToU8(
        JSON.stringify({ animation: { frametime: 2, frames: [2, 2, { index: 1 }, 99, "bad"] } }),
      ),
    });
    const atlas = buildAtlasFromResourcePack(pack);
    expect(atlas.animations).toHaveLength(1);
    const animation = atlas.animations[0]!;
    expect(animation.frameTimeMs).toBe(100);
    expect(animation.frames).toHaveLength(5);
    expect(Array.from(animation.frames[0]!.subarray(0, 3))).toEqual([0, 0, 255]);
    expect(Array.from(animation.frames[1]!.subarray(0, 3))).toEqual([0, 0, 255]);
    expect(Array.from(animation.frames[2]!.subarray(0, 3))).toEqual([0, 255, 0]);
    // Out-of-range / invalid entries default to the first frame (red).
    expect(Array.from(animation.frames[3]!.subarray(0, 3))).toEqual([255, 0, 0]);
    expect(Array.from(animation.frames[4]!.subarray(0, 3))).toEqual([255, 0, 0]);
  });

  it("rejects unsupported block texture dimensions", () => {
    const pack = parseResourcePackFiles({
      "pack.mcmeta": strToU8(JSON.stringify({ pack: { pack_format: 42, description: "Bad Size" } })),
      "assets/minecraft/textures/block/stone.png": solidPng(24, 24, 255, 0, 0),
    });
    expect(() => buildAtlasFromResourcePack(pack)).toThrow(/unsupported width 24|dimensions/i);
  });

  it("keeps the default 16px atlas when a modern pack matches no block textures", () => {
    const pack = parseResourcePackFiles({
      "pack.mcmeta": strToU8(JSON.stringify({ pack: { pack_format: 42, description: "Empty" } })),
      "assets/minecraft/textures/block/unknown_custom.png": solidPng(16, 16, 1, 2, 3),
    });
    const atlas = buildAtlasFromResourcePack(pack);
    expect(atlas.tileSize).toBe(16);
    expect(atlas.width).toBe(128);
    expect(atlas.height).toBe(128);
    expect(atlas.matchedTiles).toBe(0);
    expect(Array.from(atlas.pixels)).toEqual(Array.from(generateBlockAtlasPixels()));
  });
});

function atlasPixelFromBuffer(
  buffer: Uint8Array,
  atlas: RuntimeAtlas,
  tileIndex: number,
  xImg: number,
  yImg: number,
): number[] {
  const col = tileIndex % atlas.cols;
  const rowFromTop = Math.floor(tileIndex / atlas.cols);
  const dataY = atlas.height - 1 - (rowFromTop * atlas.tileSize + yImg);
  const offset = (dataY * atlas.width + col * atlas.tileSize + xImg) * 4;
  return Array.from(buffer.subarray(offset, offset + 4));
}

describe("resource pack helper accessors", () => {
  it("exposes entity textures and block model/blockstate overrides", () => {
    const pack: ResourcePackData = parseResourcePackZip(buildTestPackZip());
    const steveBytes = pack.files.get("assets/minecraft/textures/entity/steve.png")!;
    expect(getResourcePackEntityTexture(pack, "steve")).toBe(steveBytes);
    expect(getResourcePackEntityTexture(pack, "entity/steve")).toBe(steveBytes);
    expect(getResourcePackEntityTexture(pack, "textures/entity/steve.png")).toBe(steveBytes);
    expect(getResourcePackEntityTexture(pack, "assets/minecraft/textures/entity/steve.png")).toBe(
      steveBytes,
    );
    expect(getResourcePackEntityTexture(pack, "zombie")).toBeUndefined();
    expect(getResourcePackEntityTexture(pack, "")).toBeUndefined();

    expect(getResourcePackBlockModelOverrides(pack)).toEqual([
      "assets/minecraft/blockstates/stone.json",
      "assets/minecraft/models/block/stone.json",
    ]);
  });
});
