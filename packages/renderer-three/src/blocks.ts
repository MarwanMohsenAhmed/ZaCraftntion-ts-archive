// packages/renderer-three/src/blocks.ts
// Pure, non-WebGL block color lookup and instancing buffer builders.
// Safe to import and test in Node.js (Vitest) without WebGL or DOM APIs.

import { getPaletteEntryKey, type Scene } from "@minecraft-animation-engine/core";
import type { BlockInstanceEntry } from "./picking.js";

/**
 * Standard Minecraft voxel center offset.
 * An integer block coordinate (x, y, z) occupies the unit cube
 * [x, x + 1] x [y, y + 1] x [z, z + 1], centered at (x + 0.5, y + 0.5, z + 0.5).
 * Consequently, a floor block at (x, -1, z) spans y = -1..0 so its top face
 * sits flush at y = 0, matching the Steve rig convention (feet at y = 0).
 */
export const BLOCK_CENTER_OFFSET = 0.5;

/**
 * Recognized hex colors (sRGB 24-bit) for common `minecraft:*` block IDs.
 */
export const KNOWN_BLOCK_COLORS: Readonly<Record<string, number>> = {
  "minecraft:grass_block": 0x5ea832,
  "minecraft:dirt": 0x866043,
  "minecraft:stone": 0x7d7d7d,
  "minecraft:cobblestone": 0x6b6b6b,
  "minecraft:stone_bricks": 0x7a7a7a,
  "minecraft:deepslate": 0x505056,
  "minecraft:oak_planks": 0xa2824e,
  "minecraft:spruce_planks": 0x725430,
  "minecraft:birch_planks": 0xc0af79,
  "minecraft:oak_log": 0x6d5533,
  "minecraft:oak_leaves": 0x3b7a28,
  "minecraft:sand": 0xdbe0a1,
  "minecraft:gravel": 0x837f7e,
  "minecraft:water": 0x3f76e4,
  "minecraft:lava": 0xcf5b13,
  "minecraft:glass": 0xc8eef5,
  "minecraft:bedrock": 0x343434,
  "minecraft:obsidian": 0x1b1228,
  "minecraft:netherrack": 0x6b2f2f,
  "minecraft:gold_block": 0xf6d03d,
  "minecraft:iron_block": 0xdcdcdc,
  "minecraft:diamond_block": 0x62ede4,
  "minecraft:emerald_block": 0x2ecb5b,
  "minecraft:coal_block": 0x1c1c1c,
  "minecraft:redstone_block": 0xaa1d14,
  "minecraft:lapis_block": 0x1d4b9a,
  "minecraft:quartz_block": 0xebe6df,
  "minecraft:glowstone": 0xf9d571,
  "minecraft:bricks": 0x966153,
  "minecraft:snow_block": 0xf2f7f7,
  "minecraft:ice": 0x91b8fe,
  "minecraft:white_wool": 0xe9ecec,
  "minecraft:orange_wool": 0xf07613,
  "minecraft:magenta_wool": 0xbd44b3,
  "minecraft:light_blue_wool": 0x3aafd9,
  "minecraft:yellow_wool": 0xf8c627,
  "minecraft:lime_wool": 0x70b919,
  "minecraft:pink_wool": 0xed8dac,
  "minecraft:gray_wool": 0x3e4447,
  "minecraft:light_gray_wool": 0x8e8e86,
  "minecraft:cyan_wool": 0x158991,
  "minecraft:purple_wool": 0x792aac,
  "minecraft:blue_wool": 0x35399d,
  "minecraft:brown_wool": 0x724728,
  "minecraft:green_wool": 0x546d1b,
  "minecraft:red_wool": 0xa12722,
  "minecraft:black_wool": 0x141519,
};

/**
 * Packed instancing buffers and O(1) picking metadata for all non-air blocks in a scene.
 */
export interface BlockInstanceData {
  count: number;
  matrices: Float32Array;
  colors: Float32Array;
  entries: BlockInstanceEntry[];
}

function normalizeBlockId(blockId: string): string {
  const trimmed = blockId.trim().toLowerCase();
  if (trimmed.includes(":")) {
    return trimmed;
  }
  return `minecraft:${trimmed}`;
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function hslToRgbHex(h: number, s: number, l: number): number {
  const hue2rgb = (p: number, q: number, tInput: number): number => {
    let t = tInput;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  let r: number;
  let g: number;
  let b: number;

  if (s === 0) {
    r = l;
    g = l;
    b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }

  const ri = Math.round(r * 255) & 0xff;
  const gi = Math.round(g * 255) & 0xff;
  const bi = Math.round(b * 255) & 0xff;
  return (ri << 16) | (gi << 8) | bi;
}

function colorHexFromHash(hash: number): number {
  const hue = (hash % 360) / 360;
  const saturation = 0.45 + (((hash >>> 8) & 0xff) / 255) * 0.25;
  const lightness = 0.38 + (((hash >>> 16) & 0xff) / 255) * 0.24;
  return hslToRgbHex(hue, saturation, lightness);
}

function hasNonEmptyProps(props?: Readonly<Record<string, string>>): boolean {
  return props !== undefined && Object.keys(props).length > 0;
}

export function getBlockColorHex(
  blockId: string,
  props?: Readonly<Record<string, string>>,
): number {
  const normalized = normalizeBlockId(blockId);
  if (!hasNonEmptyProps(props)) {
    const known = KNOWN_BLOCK_COLORS[normalized];
    if (known !== undefined) {
      return known;
    }
    return colorHexFromHash(fnv1a32(normalized));
  }

  const key = getPaletteEntryKey(normalized, props as Record<string, string>);
  const baseHex = KNOWN_BLOCK_COLORS[normalized] ?? colorHexFromHash(fnv1a32(normalized));
  let hex = colorHexFromHash(fnv1a32(key));
  if (hex === baseHex) {
    hex = colorHexFromHash(fnv1a32(`${key}#props`));
  }
  return hex;
}

/**
 * Deterministic multiplicative tint for textured blocks that carry non-empty props.
 * Returns [1, 1, 1] (no tint) when props are absent or empty; channels are clamped to [0, 1].
 */
export function getBlockTextureTint(
  blockId: string,
  props?: Readonly<Record<string, string>>,
): [number, number, number] {
  if (!hasNonEmptyProps(props)) {
    return [1, 1, 1];
  }
  const normalized = normalizeBlockId(blockId);
  const key = getPaletteEntryKey(normalized, props as Record<string, string>);
  const hash = fnv1a32(key);
  const channel = (shift: number): number => {
    const value = 0.55 + (((hash >>> shift) & 0xff) / 255) * 0.4;
    return Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
  };
  return [channel(0), channel(8), channel(16)];
}

/**
 * Builds packed column-major instance matrices, normalized sRGB colors,
 * and O(1) picking entries for all non-air blocks in `scene.world.storage.blocks`.
 */
export function buildBlockInstanceData(scene: Scene): BlockInstanceData {
  const palette = scene.world.palette;
  const rawBlocks = scene.world.storage.blocks;

  const paletteColors = new Uint32Array(palette.length);
  for (let i = 0; i < palette.length; i++) {
    const entry = palette[i];
    paletteColors[i] =
      entry !== undefined ? getBlockColorHex(entry.id, entry.props) : 0x808080;
  }

  let validCount = 0;
  for (let i = 0; i < rawBlocks.length; i++) {
    const tuple = rawBlocks[i];
    if (tuple === undefined) continue;
    const paletteIndex = tuple[3];
    const paletteEntry = palette[paletteIndex];
    if (
      paletteIndex > 0 &&
      paletteIndex < palette.length &&
      paletteEntry !== undefined &&
      paletteEntry.id !== "minecraft:air"
    ) {
      validCount++;
    }
  }

  const matrices = new Float32Array(validCount * 16);
  const colors = new Float32Array(validCount * 3);
  const entries: BlockInstanceEntry[] = new Array<BlockInstanceEntry>(validCount);

  let outIdx = 0;
  for (let i = 0; i < rawBlocks.length; i++) {
    const tuple = rawBlocks[i];
    if (tuple === undefined) continue;
    const x = tuple[0];
    const y = tuple[1];
    const z = tuple[2];
    const paletteIndex = tuple[3];
    const paletteEntry = palette[paletteIndex];
    if (
      paletteIndex <= 0 ||
      paletteIndex >= palette.length ||
      paletteEntry === undefined ||
      paletteEntry.id === "minecraft:air"
    ) {
      continue;
    }

    const mOffset = outIdx * 16;
    matrices[mOffset] = 1;
    matrices[mOffset + 5] = 1;
    matrices[mOffset + 10] = 1;
    matrices[mOffset + 12] = x + BLOCK_CENTER_OFFSET;
    matrices[mOffset + 13] = y + BLOCK_CENTER_OFFSET;
    matrices[mOffset + 14] = z + BLOCK_CENTER_OFFSET;
    matrices[mOffset + 15] = 1;

    const hex = paletteColors[paletteIndex] ?? 0x808080;
    const cOffset = outIdx * 3;
    colors[cOffset] = ((hex >> 16) & 0xff) / 255;
    colors[cOffset + 1] = ((hex >> 8) & 0xff) / 255;
    colors[cOffset + 2] = (hex & 0xff) / 255;

    const entryProps = paletteEntry.props;
    entries[outIdx] = {
      pos: [x, y, z],
      blockId: paletteEntry.id,
      ...(entryProps !== undefined && Object.keys(entryProps).length > 0
        ? { props: { ...entryProps } }
        : {}),
    };
    outIdx++;
  }

  return { count: validCount, matrices, colors, entries };
}
