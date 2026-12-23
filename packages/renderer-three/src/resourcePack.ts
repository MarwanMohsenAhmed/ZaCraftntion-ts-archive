// packages/renderer-three/src/resourcePack.ts
// Pure TypeScript resource-pack / legacy texture-pack loader and preset atlas generator.
// Zero DOM / canvas / Node zlib dependencies: zip extraction uses fflate `unzipSync` and PNG
// decoding uses the local pure decoder in `png.ts`.
//
// Atlas pixel layout matches `blockAtlas.ts`:
// - 8x8 logical tile grid (64 tiles, tile indices 0..63, row-major from the top of the image).
// - Tile rowFromTop `r` occupies buffer data rows `(rows - 1 - r) * tileSize` .. `(rows - r) * tileSize - 1`.
// - Inside a tile, image row 0 (visual top) is stored at the HIGHEST data row of that tile,
//   because the atlas is sampled with WebGL `flipY = false`. All generators and the resource
//   pack writer follow this convention so existing mesh UVs keep working at 16/32/64 px tiles.
//
// `png.ts` decodes to standard top-down RGBA (y = 0 is the image top); this module performs the
// vertical conversion when writing decoded pixels into atlas tiles / animation frame buffers.

import { unzipSync } from "fflate";
import {
  BLOCK_ATLAS_COLS,
  BLOCK_ATLAS_HEIGHT,
  BLOCK_ATLAS_ROWS,
  BLOCK_ATLAS_WIDTH,
  BLOCK_TILE_MAP,
  BLOCK_TILE_SIZE,
  FALLBACK_BLOCK_TILE_INDEX,
  generateBlockAtlasPixels,
  getBlockTileMapping,
} from "./blockAtlas.js";
import { decodePng, type DecodedPng } from "./png.js";

export type ResourcePackPreset =
  | "default"
  | "faithful32"
  | "barebones"
  | "medieval"
  | "retro_alpha";

export const RESOURCE_PACK_PRESET_LIST: readonly ResourcePackPreset[] = [
  "default",
  "faithful32",
  "barebones",
  "medieval",
  "retro_alpha",
];

export const RESOURCE_PACK_PRESET_LABELS: Readonly<Record<ResourcePackPreset, string>> = {
  default: "Default Minecraft Style",
  faithful32: "Faithful 32×",
  barebones: "Bare Bones / Plastic",
  medieval: "Medieval / Rustic",
  retro_alpha: "Retro Alpha",
};

export interface AtlasAnimation {
  tileIndex: number;
  frameTimeMs: number;
  /**
   * Tile-sized RGBA buffers in the same per-tile data orientation as the atlas:
   * frame row 0 is the BOTTOM image row of the tile (so a frame copies row-for-row into
   * the tile's atlas region starting at its lowest data row).
   */
  frames: Uint8Array<ArrayBuffer>[];
}

export interface RuntimeAtlas {
  source: string;
  tileSize: number;
  cols: number;
  rows: number;
  width: number;
  height: number;
  /** RGBA8 atlas buffer in blockAtlas data orientation (see file header). */
  pixels: Uint8Array<ArrayBuffer>;
  preset?: ResourcePackPreset;
  packFormat?: number;
  packMeta?: Record<string, unknown>;
  animations: AtlasAnimation[];
  matchedTiles: number;
}

export interface ResourcePackData {
  name: string;
  packFormat?: number;
  packMeta?: Record<string, unknown>;
  files: Map<string, Uint8Array>;
}

// ---------------------------------------------------------------------------
// Shared pixel helpers
// ---------------------------------------------------------------------------

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function atlasTilePixelOffset(
  atlasWidth: number,
  atlasHeight: number,
  cols: number,
  tileSize: number,
  tileIndex: number,
  xImg: number,
  yImg: number,
): number {
  const col = tileIndex % cols;
  const rowFromTop = Math.floor(tileIndex / cols);
  const atlasX = col * tileSize + xImg;
  const dataY = atlasHeight - 1 - (rowFromTop * tileSize + yImg);
  return (dataY * atlasWidth + atlasX) * 4;
}

function hashUnit(x: number, y: number, seed: number): number {
  let h =
    Math.imul(x + 0x9e3779b9, 0x85ebca6b) ^
    Math.imul(y + 0x7f4a7c15, 0xc2b2ae35) ^
    Math.imul(seed, 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hueToChannel(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const gray = Math.round(l * 255);
    return [gray, gray, gray];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hueToChannel(p, q, h + 1 / 3) * 255),
    Math.round(hueToChannel(p, q, h) * 255),
    Math.round(hueToChannel(p, q, h - 1 / 3) * 255),
  ];
}

function barebonesPixel(r: number, g: number, b: number): [number, number, number] {
  const [h, s, l] = rgbToHsl(r, g, b);
  const [rr, gg, bb] = hslToRgb(h, Math.min(1, s * 1.35 + 0.05), Math.min(1, l * 1.06 + 0.06));
  const q = 32;
  const quantize = (v: number) => Math.min(255, Math.round(v / q) * q);
  return [quantize(rr), quantize(gg), quantize(bb)];
}

function medievalPixel(r: number, g: number, b: number): [number, number, number] {
  const gray = 0.299 * r + 0.587 * g + 0.114 * b;
  let rr = gray + (r - gray) * 0.55;
  let gg = gray + (g - gray) * 0.55;
  let bb = gray + (b - gray) * 0.55;
  // Warm sepia blend
  rr = rr * 0.82 + 236 * 0.18;
  gg = gg * 0.82 + 190 * 0.18;
  bb = bb * 0.82 + 128 * 0.18;
  // Soften contrast around mid-grey and darken slightly for a muted rustic look
  const soften = (v: number) => clampByte(((v - 128) * 0.86 + 128) * 0.92);
  return [soften(rr), soften(gg), soften(bb)];
}

function retroAlphaPixel(r: number, g: number, b: number): [number, number, number] {
  const [h, s, l] = rgbToHsl(r, g, b);
  const s2 = Math.min(1, s * 1.65 + 0.06);
  const l2 = l < 0.5 ? Math.max(0, l * 0.82) : Math.min(1, l * 1.1 + 0.02);
  let [rr, gg, bb] = hslToRgb(h, s2, l2);
  const contrast = (v: number) => clampByte((v - 128) * 1.22 + 128 + 4);
  rr = contrast(rr);
  gg = contrast(gg);
  bb = contrast(bb);
  // Push grass / lime tones brighter and greener
  if (gg > rr * 1.08 && gg > bb * 1.08) {
    gg = clampByte(gg * 1.18 + 10);
  }
  return [rr, gg, bb];
}

function transform16Atlas(preset: "barebones" | "medieval" | "retro_alpha"): Uint8Array<ArrayBuffer> {
  const base = generateBlockAtlasPixels();
  const out = new Uint8Array(base.length);
  out.set(base);
  const transform =
    preset === "barebones"
      ? barebonesPixel
      : preset === "medieval"
        ? medievalPixel
        : retroAlphaPixel;
  const tileCount = BLOCK_ATLAS_COLS * BLOCK_ATLAS_ROWS;
  for (let tile = 0; tile < tileCount; tile++) {
    for (let y = 0; y < BLOCK_TILE_SIZE; y++) {
      for (let x = 0; x < BLOCK_TILE_SIZE; x++) {
        const offset = atlasTilePixelOffset(
          BLOCK_ATLAS_WIDTH,
          BLOCK_ATLAS_HEIGHT,
          BLOCK_ATLAS_COLS,
          BLOCK_TILE_SIZE,
          tile,
          x,
          y,
        );
        const a = base[offset + 3]!;
        if (a === 0) continue; // preserve fully transparent cutouts untouched
        const [rr, gg, bb] = transform(base[offset]!, base[offset + 1]!, base[offset + 2]!);
        out[offset] = rr;
        out[offset + 1] = gg;
        out[offset + 2] = bb;
        out[offset + 3] = a;
      }
    }
  }
  return out;
}

function buildFaithful32Pixels(): Uint8Array<ArrayBuffer> {
  const base = generateBlockAtlasPixels();
  const tileSize = 32;
  const width = BLOCK_ATLAS_COLS * tileSize;
  const height = BLOCK_ATLAS_ROWS * tileSize;
  const out = new Uint8Array(width * height * 4);
  const tileCount = BLOCK_ATLAS_COLS * BLOCK_ATLAS_ROWS;
  for (let tile = 0; tile < tileCount; tile++) {
    for (let y = 0; y < BLOCK_TILE_SIZE; y++) {
      for (let x = 0; x < BLOCK_TILE_SIZE; x++) {
        const srcOff = atlasTilePixelOffset(
          BLOCK_ATLAS_WIDTH,
          BLOCK_ATLAS_HEIGHT,
          BLOCK_ATLAS_COLS,
          BLOCK_TILE_SIZE,
          tile,
          x,
          y,
        );
        const r = base[srcOff]!;
        const g = base[srcOff + 1]!;
        const b = base[srcOff + 2]!;
        const a = base[srcOff + 3]!;
        for (let subY = 0; subY < 2; subY++) {
          for (let subX = 0; subX < 2; subX++) {
            const dx = x * 2 + subX;
            const dy = y * 2 + subY;
            const dstOff = atlasTilePixelOffset(
              width,
              height,
              BLOCK_ATLAS_COLS,
              tileSize,
              tile,
              dx,
              dy,
            );
            if (a === 0) {
              out[dstOff] = r;
              out[dstOff + 1] = g;
              out[dstOff + 2] = b;
              out[dstOff + 3] = 0;
              continue;
            }
            // 2x nearest upscale plus deterministic micro-detail: fine grain, a subtle
            // diagonal bevel, and occasional per-pixel highlight speckles.
            const grain = (hashUnit(dx + tile * 37, dy, 0x51ed270b) - 0.5) * 14;
            const edge = subX === 0 && subY === 0 ? -3 : subX === 1 && subY === 1 ? 3 : 0;
            const speckle = hashUnit(dx, dy + tile * 53, 0x9e3779b1) > 0.82 ? 7 : 0;
            const shift = grain + edge + speckle;
            out[dstOff] = clampByte(r + shift);
            out[dstOff + 1] = clampByte(g + shift * 0.9);
            out[dstOff + 2] = clampByte(b + shift * 0.8);
            out[dstOff + 3] = a;
          }
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Built-in preset atlases
// ---------------------------------------------------------------------------

export function generatePresetAtlas(preset: ResourcePackPreset): RuntimeAtlas {
  if (preset === "faithful32") {
    const tileSize = 32;
    const pixels = buildFaithful32Pixels();
    return {
      source: "preset:faithful32",
      tileSize,
      cols: BLOCK_ATLAS_COLS,
      rows: BLOCK_ATLAS_ROWS,
      width: BLOCK_ATLAS_COLS * tileSize,
      height: BLOCK_ATLAS_ROWS * tileSize,
      pixels,
      preset,
      animations: [],
      matchedTiles: 0,
    };
  }
  const pixels =
    preset === "default"
      ? new Uint8Array(generateBlockAtlasPixels())
      : transform16Atlas(preset);
  return {
    source: `preset:${preset}`,
    tileSize: BLOCK_TILE_SIZE,
    cols: BLOCK_ATLAS_COLS,
    rows: BLOCK_ATLAS_ROWS,
    width: BLOCK_ATLAS_WIDTH,
    height: BLOCK_ATLAS_HEIGHT,
    pixels,
    preset,
    animations: [],
    matchedTiles: 0,
  };
}

// ---------------------------------------------------------------------------
// Animation sampling
// ---------------------------------------------------------------------------

function writeTileBuffer(
  pixels: Uint8Array,
  atlasWidth: number,
  atlasHeight: number,
  cols: number,
  tileSize: number,
  tileIndex: number,
  tile: Uint8Array,
): void {
  const tileCount = cols * (atlasHeight / tileSize);
  if (tileIndex < 0 || tileIndex >= tileCount) {
    throw new Error(`Atlas tile index ${tileIndex} is out of range (0..${tileCount - 1})`);
  }
  const tileBytes = tileSize * tileSize * 4;
  if (tile.length !== tileBytes) {
    throw new Error(`Atlas tile buffer has ${tile.length} bytes (expected ${tileBytes})`);
  }
  const col = tileIndex % cols;
  const rowFromTop = Math.floor(tileIndex / cols);
  const baseDataY = atlasHeight - (rowFromTop + 1) * tileSize;
  const baseX = col * tileSize;
  const rowBytes = tileSize * 4;
  for (let row = 0; row < tileSize; row++) {
    const dstStart = ((baseDataY + row) * atlasWidth + baseX) * 4;
    const srcStart = row * rowBytes;
    pixels.set(tile.subarray(srcStart, srcStart + rowBytes), dstStart);
  }
}

export function applyAtlasAnimations(
  atlas: RuntimeAtlas,
  timeMs: number,
  outPixels?: Uint8Array,
): Uint8Array {
  const out =
    outPixels && outPixels.length === atlas.pixels.length && outPixels !== atlas.pixels
      ? outPixels
      : new Uint8Array(atlas.pixels.length);
  out.set(atlas.pixels);
  const safeTime = Number.isFinite(timeMs) && timeMs > 0 ? timeMs : 0;
  for (const animation of atlas.animations) {
    const frames = animation.frames;
    if (frames.length === 0) continue;
    const frameTime = animation.frameTimeMs > 0 ? animation.frameTimeMs : 100;
    const frameIndex = Math.floor(safeTime / frameTime) % frames.length;
    writeTileBuffer(
      out,
      atlas.width,
      atlas.height,
      atlas.cols,
      atlas.tileSize,
      animation.tileIndex,
      frames[frameIndex]!,
    );
  }
  return out;
}

export function getAtlasAnimationFramePixels(
  atlas: RuntimeAtlas,
  timeMs: number,
): Uint8Array {
  return applyAtlasAnimations(atlas, timeMs);
}

// ---------------------------------------------------------------------------
// Resource pack archive / folder parsing
// ---------------------------------------------------------------------------

const utf8Decoder = new TextDecoder("utf-8");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function findEntry(
  files: Map<string, Uint8Array>,
  path: string,
): [string, Uint8Array] | undefined {
  const exact = files.get(path);
  if (exact !== undefined) return [path, exact];
  const lower = path.toLowerCase();
  for (const [key, value] of files) {
    if (key.toLowerCase() === lower) return [key, value];
  }
  return undefined;
}

function normalizeEntryPath(raw: string): string {
  let path = raw.replace(/\\/g, "/").trim();
  while (path.startsWith("./")) path = path.slice(2);
  while (path.startsWith("/")) path = path.slice(1);
  return path;
}

function normalizeEntries(entries: Iterable<[string, Uint8Array]>): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (const [rawPath, data] of entries) {
    const path = normalizeEntryPath(rawPath);
    if (path.length === 0 || path.endsWith("/")) continue;
    if (path.split("/").includes("..")) continue;
    files.set(path, data);
  }
  return files;
}

const LEGACY_TERRAIN_PATHS: readonly string[] = [
  "terrain.png",
  "assets/minecraft/textures/terrain.png",
  "assets/minecraft/textures/blocks/terrain.png",
];

function findLegacyTerrainEntry(
  files: Map<string, Uint8Array>,
  prefix = "",
): [string, Uint8Array] | undefined {
  for (const relPath of LEGACY_TERRAIN_PATHS) {
    const found = findEntry(files, prefix + relPath);
    if (found) return found;
  }
  return undefined;
}

/**
 * If every entry lives under a single top-level directory and that directory contains a pack
 * marker (`pack.mcmeta`, `pack.txt`, or legacy `terrain.png`), strip the wrapper directory.
 */
function stripSingleRootFolder(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  let root: string | undefined;
  for (const path of files.keys()) {
    const slash = path.indexOf("/");
    if (slash <= 0) return files;
    const top = path.slice(0, slash);
    if (root === undefined) root = top;
    else if (root !== top) return files;
  }
  if (root === undefined) return files;
  const prefix = `${root}/`;
  const lowerPrefix = prefix.toLowerCase();
  let hasMarker = false;
  for (const path of files.keys()) {
    const lower = path.toLowerCase();
    if (
      lower === `${lowerPrefix}pack.mcmeta` ||
      lower === `${lowerPrefix}pack.txt` ||
      lower === `${lowerPrefix}terrain.png` ||
      lower === `${lowerPrefix}assets/minecraft/textures/terrain.png` ||
      lower === `${lowerPrefix}assets/minecraft/textures/blocks/terrain.png`
    ) {
      hasMarker = true;
      break;
    }
  }
  if (!hasMarker) return files;
  const stripped = new Map<string, Uint8Array>();
  for (const [path, data] of files) {
    stripped.set(path.slice(prefix.length), data);
  }
  return stripped;
}

function buildResourcePackData(
  rawFiles: Map<string, Uint8Array>,
  fallbackName: string,
): ResourcePackData {
  const files = stripSingleRootFolder(rawFiles);
  const metaEntry = findEntry(files, "pack.mcmeta");
  let packFormat: number | undefined;
  let packMeta: Record<string, unknown> | undefined;
  let name = fallbackName;

  if (metaEntry) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(utf8Decoder.decode(metaEntry[1]));
    } catch (error) {
      throw new Error(
        `Invalid resource pack: pack.mcmeta is not valid JSON (${errorMessage(error)})`,
      );
    }
    if (!isRecord(parsed)) {
      throw new Error("Invalid resource pack: pack.mcmeta must contain a JSON object");
    }
    const pack = parsed.pack;
    if (!isRecord(pack)) {
      throw new Error("Invalid resource pack: pack.mcmeta is missing the 'pack' object");
    }
    if (typeof pack.pack_format !== "number" || !Number.isFinite(pack.pack_format)) {
      throw new Error(
        "Invalid resource pack: pack.mcmeta pack.pack_format must be a number",
      );
    }
    packFormat = pack.pack_format;
    packMeta = parsed;
    const description = pack.description;
    if (typeof description === "string" && description.trim().length > 0) {
      name = description;
    } else if (isRecord(description) && typeof description.text === "string") {
      name = description.text;
    }
  } else {
    if (!findLegacyTerrainEntry(files)) {
      throw new Error(
        "Invalid resource pack: missing pack.mcmeta (and no legacy terrain.png was found)",
      );
    }
    // Legacy texture packs: pack.txt holds a human-readable name on its first line.
    name = "Legacy Resource Pack";
    const packTxt = findEntry(files, "pack.txt");
    if (packTxt) {
      const firstLine = utf8Decoder
        .decode(packTxt[1])
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      if (firstLine) name = firstLine;
    }
  }

  return {
    name,
    ...(packFormat !== undefined ? { packFormat } : {}),
    ...(packMeta !== undefined ? { packMeta } : {}),
    files,
  };
}

export function parseResourcePackZip(zipBytes: Uint8Array): ResourcePackData {
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(zipBytes);
  } catch (error) {
    throw new Error(
      `Invalid resource pack: unable to read zip archive (${errorMessage(error)})`,
    );
  }
  return buildResourcePackData(normalizeEntries(Object.entries(unzipped)), "Resource Pack");
}

export function parseResourcePackFiles(
  files: Record<string, Uint8Array> | Map<string, Uint8Array>,
): ResourcePackData {
  const entries: Iterable<[string, Uint8Array]> =
    files instanceof Map ? files.entries() : Object.entries(files);
  return buildResourcePackData(normalizeEntries(entries), "Resource Pack");
}

// ---------------------------------------------------------------------------
// Block texture name mapping
// ---------------------------------------------------------------------------

const FACE_KEYS = ["top", "side", "bottom"] as const;
type BlockFace = (typeof FACE_KEYS)[number];

function blockTextureCandidates(blockId: string, face: BlockFace): string[] {
  const path = blockId.startsWith("minecraft:") ? blockId.slice("minecraft:".length) : blockId;
  if (path === "grass_block") {
    if (face === "top") return ["grass_block_top", "grass_top"];
    if (face === "side") return ["grass_block_side", "grass_side", "grass_block"];
    return ["dirt"];
  }
  if (path === "oak_log") {
    if (face === "top" || face === "bottom") return ["oak_log_top", "log_oak_top"];
    return ["oak_log", "log_oak"];
  }
  const candidates = [path];
  if (path.endsWith("_planks")) {
    candidates.push(`planks_${path.slice(0, -"_planks".length)}`);
  } else if (path === "oak_leaves") {
    candidates.push("leaves", "leaves_oak");
  } else if (path === "snow_block") {
    candidates.push("snow");
  } else if (path === "stone_bricks") {
    candidates.push("stonebrick");
  } else if (path === "bricks") {
    candidates.push("brick");
  } else if (path.endsWith("_wool")) {
    candidates.push(`wool_colored_${path.slice(0, -"_wool".length)}`);
  }
  return candidates;
}

let cachedTileCandidates: Map<number, string[]> | undefined;

/**
 * For each logical atlas tile index, the ordered list of vanilla / legacy block texture base
 * names (without `.png`) that can fill it. Derived from `BLOCK_TILE_MAP` + `getBlockTileMapping`
 * so it stays in lockstep with the renderer's tile assignments.
 */
function getTileTextureCandidates(): Map<number, string[]> {
  if (cachedTileCandidates) return cachedTileCandidates;
  const byTile = new Map<number, string[]>();
  for (const blockId of Object.keys(BLOCK_TILE_MAP)) {
    const mapping = getBlockTileMapping(blockId);
    for (const face of FACE_KEYS) {
      const tileIndex = mapping[face];
      let list = byTile.get(tileIndex);
      if (!list) {
        list = [];
        byTile.set(tileIndex, list);
      }
      for (const name of blockTextureCandidates(blockId, face)) {
        if (!list.includes(name)) list.push(name);
      }
    }
  }
  cachedTileCandidates = byTile;
  return byTile;
}

interface BlockPngEntry {
  path: string;
  fileNameLower: string;
  data: Uint8Array;
}

const SUPPORTED_BLOCK_TILE_SIZES: readonly number[] = [16, 32, 64];

function validateBlockTextureDimensions(png: DecodedPng, label: string): number {
  const { width, height } = png;
  if (!SUPPORTED_BLOCK_TILE_SIZES.includes(width)) {
    throw new Error(
      `Resource pack block texture "${label}" has unsupported width ${width} (expected 16, 32, or 64)`,
    );
  }
  if (height < width || height % width !== 0) {
    throw new Error(
      `Resource pack block texture "${label}" dimensions ${width}x${height} are not a square tile or vertical animation strip`,
    );
  }
  return width;
}

function extractTileFrame(
  png: DecodedPng,
  frameIndex: number,
  targetSize: number,
): Uint8Array<ArrayBuffer> {
  const srcSize = png.width;
  const frameTop = frameIndex * srcSize;
  if (frameTop + srcSize > png.height) {
    throw new Error(`PNG: animation frame ${frameIndex} is out of range`);
  }
  const out = new Uint8Array(targetSize * targetSize * 4);
  for (let dy = 0; dy < targetSize; dy++) {
    const sy = Math.min(srcSize - 1, Math.floor((dy * srcSize) / targetSize));
    for (let dx = 0; dx < targetSize; dx++) {
      const sx = Math.min(srcSize - 1, Math.floor((dx * srcSize) / targetSize));
      const srcOffset = ((frameTop + sy) * png.width + sx) * 4;
      // Decoded PNG is top-down; write to per-tile data orientation (row 0 = bottom image row).
      const dstOffset = ((targetSize - 1 - dy) * targetSize + dx) * 4;
      out[dstOffset] = png.data[srcOffset]!;
      out[dstOffset + 1] = png.data[srcOffset + 1]!;
      out[dstOffset + 2] = png.data[srcOffset + 2]!;
      out[dstOffset + 3] = png.data[srcOffset + 3]!;
    }
  }
  return out;
}

/** Builds the 128x128 default atlas, nearest-upscaled to `tileSize` when larger than 16. */
function buildDefaultAtlasForTileSize(tileSize: number): Uint8Array<ArrayBuffer> {
  const base = generateBlockAtlasPixels();
  if (tileSize === BLOCK_TILE_SIZE) return new Uint8Array(base);
  const cols = BLOCK_ATLAS_COLS;
  const rows = BLOCK_ATLAS_ROWS;
  const width = cols * tileSize;
  const height = rows * tileSize;
  const out = new Uint8Array(width * height * 4);
  const tileCount = cols * rows;
  for (let tile = 0; tile < tileCount; tile++) {
    for (let dy = 0; dy < tileSize; dy++) {
      const sy = Math.floor((dy * BLOCK_TILE_SIZE) / tileSize);
      for (let dx = 0; dx < tileSize; dx++) {
        const sx = Math.floor((dx * BLOCK_TILE_SIZE) / tileSize);
        const srcOffset = atlasTilePixelOffset(
          BLOCK_ATLAS_WIDTH,
          BLOCK_ATLAS_HEIGHT,
          cols,
          BLOCK_TILE_SIZE,
          tile,
          sx,
          sy,
        );
        const dstOffset = atlasTilePixelOffset(width, height, cols, tileSize, tile, dx, dy);
        out[dstOffset] = base[srcOffset]!;
        out[dstOffset + 1] = base[srcOffset + 1]!;
        out[dstOffset + 2] = base[srcOffset + 2]!;
        out[dstOffset + 3] = base[srcOffset + 3]!;
      }
    }
  }
  return out;
}

interface ParsedAnimationMeta {
  frameTimeMs: number;
  /** Undefined when the mcmeta did not list an explicit `frames` array. */
  frameIndices: number[] | undefined;
}

/**
 * Parses `<texture>.png.mcmeta` animation data. Returns undefined for malformed JSON, a missing
 * `animation` object, or non-object payloads; callers skip animation in that case without
 * failing the pack.
 */
function parseAnimationMeta(mcmetaBytes: Uint8Array): ParsedAnimationMeta | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decoder.decode(mcmetaBytes));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !isRecord(parsed.animation)) return undefined;
  const anim = parsed.animation;
  let frameTimeMs = 100; // default 2 ticks when `frametime` is omitted
  if (
    typeof anim.frametime === "number" &&
    Number.isFinite(anim.frametime) &&
    anim.frametime > 0
  ) {
    frameTimeMs = anim.frametime * 50;
  }
  let frameIndices: number[] | undefined;
  if (Array.isArray(anim.frames)) {
    frameIndices = anim.frames.map((entry) => {
      if (typeof entry === "number" && Number.isInteger(entry)) return entry;
      if (isRecord(entry) && typeof entry.index === "number" && Number.isInteger(entry.index)) {
        return entry.index;
      }
      return 0; // invalid entries fall back to the first frame
    });
  }
  return { frameTimeMs, frameIndices };
}

function resolveAnimationSequence(
  frameIndices: number[] | undefined,
  stripFrames: number,
): number[] {
  if (!frameIndices || frameIndices.length === 0) {
    return Array.from({ length: stripFrames }, (_, index) => index);
  }
  return frameIndices.map((index) =>
    index >= 0 && index < stripFrames ? index : 0,
  );
}

function buildModernAtlas(
  pack: ResourcePackData,
  blockEntries: BlockPngEntry[],
): RuntimeAtlas {
  const tileCandidates = getTileTextureCandidates();
  const knownNames = new Set<string>();
  for (const names of tileCandidates.values()) {
    for (const name of names) knownNames.add(name.toLowerCase());
  }
  const knownEntries: BlockPngEntry[] = [];
  for (const entry of blockEntries) {
    if (knownNames.has(entry.fileNameLower.slice(0, -4))) knownEntries.push(entry);
  }

  const decodedByPath = new Map<string, DecodedPng>();
  const decodeEntry = (entry: BlockPngEntry): DecodedPng => {
    let png = decodedByPath.get(entry.path);
    if (!png) {
      png = decodePng(entry.data);
      decodedByPath.set(entry.path, png);
    }
    return png;
  };

  let tileSize = BLOCK_TILE_SIZE;
  if (knownEntries.length > 0) {
    const first = knownEntries[0]!;
    tileSize = validateBlockTextureDimensions(decodeEntry(first), first.path);
  }

  const cols = BLOCK_ATLAS_COLS;
  const rows = BLOCK_ATLAS_ROWS;
  const width = cols * tileSize;
  const height = rows * tileSize;
  const pixels = buildDefaultAtlasForTileSize(tileSize);
  const animations: AtlasAnimation[] = [];
  let matchedTiles = 0;

  const entryByBaseName = new Map<string, BlockPngEntry>();
  for (const entry of knownEntries) {
    const baseName = entry.fileNameLower.slice(0, -4);
    if (!entryByBaseName.has(baseName)) entryByBaseName.set(baseName, entry);
  }

  const tileIndices = [...tileCandidates.keys()].sort((a, b) => a - b);
  for (const tileIndex of tileIndices) {
    const names = tileCandidates.get(tileIndex)!;
    let entry: BlockPngEntry | undefined;
    for (const name of names) {
      const found = entryByBaseName.get(name.toLowerCase());
      if (found) {
        entry = found;
        break;
      }
    }
    if (!entry) continue;

    const png = decodeEntry(entry);
    validateBlockTextureDimensions(png, entry.path);
    const stripFrames = png.height / png.width;
    writeTileBuffer(
      pixels,
      width,
      height,
      cols,
      tileSize,
      tileIndex,
      extractTileFrame(png, 0, tileSize),
    );
    matchedTiles++;

    if (stripFrames > 1) {
      const mcmeta = findEntry(pack.files, `${entry.path}.mcmeta`);
      if (mcmeta) {
        const meta = parseAnimationMeta(mcmeta[1]);
        if (meta) {
          const sequence = resolveAnimationSequence(meta.frameIndices, stripFrames);
          if (sequence.length > 1) {
            animations.push({
              tileIndex,
              frameTimeMs: meta.frameTimeMs,
              frames: sequence.map((frameIndex) =>
                extractTileFrame(png, frameIndex, tileSize),
              ),
            });
          }
        }
        // Malformed mcmeta: skip animation; the first frame stays in the atlas.
      } else {
        const sequence = resolveAnimationSequence(undefined, stripFrames);
        animations.push({
          tileIndex,
          frameTimeMs: 100,
          frames: sequence.map((frameIndex) => extractTileFrame(png, frameIndex, tileSize)),
        });
      }
    }
  }

  return {
    source: `pack:${pack.name}`,
    tileSize,
    cols,
    rows,
    width,
    height,
    pixels,
    packFormat: pack.packFormat,
    packMeta: pack.packMeta,
    animations,
    matchedTiles,
  };
}

// ---------------------------------------------------------------------------
// Legacy terrain.png fallback
// ---------------------------------------------------------------------------

interface LegacyTileMapping {
  legacyIndex: number;
  blockId: string;
  face: BlockFace;
}

/**
 * Best-effort mapping from classic 16x16 `terrain.png` tile indices (row-major from the top)
 * to our logical atlas tiles. Unlisted legacy indices are ignored and keep default pixels.
 */
const LEGACY_TERRAIN_MAPPING: readonly LegacyTileMapping[] = [
  { legacyIndex: 0, blockId: "minecraft:grass_block", face: "top" },
  { legacyIndex: 1, blockId: "minecraft:stone", face: "side" },
  { legacyIndex: 2, blockId: "minecraft:dirt", face: "side" },
  { legacyIndex: 3, blockId: "minecraft:grass_block", face: "side" },
  { legacyIndex: 4, blockId: "minecraft:oak_planks", face: "side" },
  { legacyIndex: 5, blockId: "minecraft:oak_log", face: "side" },
  { legacyIndex: 7, blockId: "minecraft:bricks", face: "side" },
  { legacyIndex: 16, blockId: "minecraft:cobblestone", face: "side" },
  { legacyIndex: 18, blockId: "minecraft:sand", face: "side" },
  { legacyIndex: 19, blockId: "minecraft:gravel", face: "side" },
  { legacyIndex: 21, blockId: "minecraft:oak_log", face: "top" },
  { legacyIndex: 49, blockId: "minecraft:glass", face: "side" },
  { legacyIndex: 52, blockId: "minecraft:oak_leaves", face: "side" },
  { legacyIndex: 205, blockId: "minecraft:water", face: "side" },
];

function buildLegacyAtlas(
  pack: ResourcePackData,
  terrainData: Uint8Array,
  terrainLabel: string,
): RuntimeAtlas {
  const terrain = decodePng(terrainData);
  if (
    terrain.width < 16 ||
    terrain.height < 16 ||
    terrain.width % 16 !== 0 ||
    terrain.height % 16 !== 0
  ) {
    throw new Error(
      `Legacy terrain texture "${terrainLabel}" has unsupported dimensions ${terrain.width}x${terrain.height} (expected a 16x16 tile grid)`,
    );
  }
  const cellWidth = terrain.width / 16;
  const cellHeight = terrain.height / 16;
  const tileSize = BLOCK_TILE_SIZE;
  const cols = BLOCK_ATLAS_COLS;
  const rows = BLOCK_ATLAS_ROWS;
  const pixels = new Uint8Array(generateBlockAtlasPixels());
  let matchedTiles = 0;

  for (const mapping of LEGACY_TERRAIN_MAPPING) {
    if (mapping.legacyIndex < 0 || mapping.legacyIndex >= 256) continue;
    const tileIndex = getBlockTileMapping(mapping.blockId)[mapping.face];
    if (tileIndex === FALLBACK_BLOCK_TILE_INDEX) continue;
    const legacyCol = mapping.legacyIndex % 16;
    const legacyRow = Math.floor(mapping.legacyIndex / 16);
    for (let dy = 0; dy < tileSize; dy++) {
      const sy =
        legacyRow * cellHeight +
        Math.min(cellHeight - 1, Math.floor((dy * cellHeight) / tileSize));
      for (let dx = 0; dx < tileSize; dx++) {
        const sx =
          legacyCol * cellWidth +
          Math.min(cellWidth - 1, Math.floor((dx * cellWidth) / tileSize));
        const srcOffset = (sy * terrain.width + sx) * 4;
        const dstOffset = atlasTilePixelOffset(
          BLOCK_ATLAS_WIDTH,
          BLOCK_ATLAS_HEIGHT,
          cols,
          tileSize,
          tileIndex,
          dx,
          dy,
        );
        pixels[dstOffset] = terrain.data[srcOffset]!;
        pixels[dstOffset + 1] = terrain.data[srcOffset + 1]!;
        pixels[dstOffset + 2] = terrain.data[srcOffset + 2]!;
        pixels[dstOffset + 3] = terrain.data[srcOffset + 3]!;
      }
    }
    matchedTiles++;
  }

  return {
    source: "legacy-terrain",
    tileSize,
    cols,
    rows,
    width: BLOCK_ATLAS_WIDTH,
    height: BLOCK_ATLAS_HEIGHT,
    pixels,
    packFormat: pack.packFormat,
    packMeta: pack.packMeta,
    animations: [],
    matchedTiles,
  };
}

// ---------------------------------------------------------------------------
// Atlas construction from a resource pack
// ---------------------------------------------------------------------------

export function buildAtlasFromResourcePack(pack: ResourcePackData): RuntimeAtlas {
  const blockEntries: BlockPngEntry[] = [];
  for (const [path, data] of pack.files) {
    const match = /^assets\/minecraft\/textures\/block\/([^/]+)\.png$/i.exec(path);
    if (match) {
      blockEntries.push({
        path,
        fileNameLower: `${match[1]!.toLowerCase()}.png`,
        data,
      });
    }
  }

  if (blockEntries.length > 0) {
    return buildModernAtlas(pack, blockEntries);
  }

  const legacyEntry = findLegacyTerrainEntry(pack.files);
  if (legacyEntry) {
    return buildLegacyAtlas(pack, legacyEntry[1], legacyEntry[0]);
  }

  // No block textures and no legacy terrain: plain default atlas.
  return {
    source: `pack:${pack.name}`,
    tileSize: BLOCK_TILE_SIZE,
    cols: BLOCK_ATLAS_COLS,
    rows: BLOCK_ATLAS_ROWS,
    width: BLOCK_ATLAS_WIDTH,
    height: BLOCK_ATLAS_HEIGHT,
    pixels: new Uint8Array(generateBlockAtlasPixels()),
    packFormat: pack.packFormat,
    packMeta: pack.packMeta,
    animations: [],
    matchedTiles: 0,
  };
}

// ---------------------------------------------------------------------------
// Future-facing helpers for entity skins / block models preserved in pack.files
// ---------------------------------------------------------------------------

/**
 * Looks up an entity texture retained in `pack.files`. Accepts `"steve"`, `"entity/steve"`,
 * `"textures/entity/steve.png"`, or a full `"assets/minecraft/textures/entity/steve.png"` path
 * (`.png` is appended when omitted). Returns the raw PNG bytes, or undefined if absent.
 */
export function getResourcePackEntityTexture(
  pack: ResourcePackData,
  name: string,
): Uint8Array | undefined {
  const cleaned = name.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (cleaned.length === 0) return undefined;
  const lower = cleaned.toLowerCase();
  const hasPng = lower.endsWith(".png");
  let candidate: string;
  if (lower.startsWith("assets/")) {
    candidate = hasPng ? cleaned : `${cleaned}.png`;
  } else if (lower.startsWith("textures/")) {
    candidate = hasPng
      ? `assets/minecraft/${cleaned}`
      : `assets/minecraft/${cleaned}.png`;
  } else if (lower.startsWith("entity/")) {
    candidate = hasPng
      ? `assets/minecraft/textures/${cleaned}`
      : `assets/minecraft/textures/${cleaned}.png`;
  } else {
    candidate = hasPng
      ? `assets/minecraft/textures/entity/${cleaned}`
      : `assets/minecraft/textures/entity/${cleaned}.png`;
  }
  return findEntry(pack.files, candidate)?.[1];
}

/**
 * Lists block model and blockstate JSON paths present in the pack (sorted). The loader preserves
 * these files for future geometry support but does not interpret blockstate/model JSON yet.
 */
export function getResourcePackBlockModelOverrides(pack: ResourcePackData): string[] {
  const paths: string[] = [];
  for (const path of pack.files.keys()) {
    const lower = path.toLowerCase();
    if (!lower.endsWith(".json")) continue;
    if (
      lower.startsWith("assets/minecraft/models/") ||
      lower.startsWith("assets/minecraft/blockstates/")
    ) {
      paths.push(path);
    }
  }
  paths.sort();
  return paths;
}
