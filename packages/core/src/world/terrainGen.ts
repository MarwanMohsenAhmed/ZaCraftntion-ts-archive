// packages/core/src/world/terrainGen.ts
// Deterministic seeded procedural terrain generator for ZaCraftntion v2.
// Pure TypeScript, zero DOM/Three.js/Node dependencies (Rust-portable math).
// World height: y = -64..191 (256 blocks, 16 sections). Sea level: y = 62.

import type { BlockRegistry } from "./blockRegistry.js";
import { ChunkColumn, ChunkStore, SECTION_SIZE } from "./chunk.js";
import { deriveChunkSeed } from "./rng.js";

export const SEA_LEVEL = 62;

export type BiomeId = "plains" | "forest" | "desert" | "taiga" | "mountains";

export const BIOME_INDEX: Record<BiomeId, number> = {
  plains: 0,
  forest: 1,
  desert: 2,
  taiga: 3,
  mountains: 4,
};

function hash2D(seed: number, x: number, z: number): number {
  let h = (seed ^ Math.imul(x, 374761393) ^ Math.imul(z, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash3D(seed: number, x: number, y: number, z: number): number {
  let h =
    (seed ^
      Math.imul(x, 374761393) ^
      Math.imul(y, 1442695041) ^
      Math.imul(z, 668265263)) >>>
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function valueNoise2D(seed: number, x: number, z: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = smooth(x - xi);
  const zf = smooth(z - zi);
  const n00 = hash2D(seed, xi, zi);
  const n10 = hash2D(seed, xi + 1, zi);
  const n01 = hash2D(seed, xi, zi + 1);
  const n11 = hash2D(seed, xi + 1, zi + 1);
  return lerp(lerp(n00, n10, xf), lerp(n01, n11, xf), zf);
}

export function fbm2D(seed: number, x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D((seed + i * 1013) >>> 0, x * freq, z * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return value / norm;
}

export function valueNoise3D(seed: number, x: number, y: number, z: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = smooth(x - xi);
  const yf = smooth(y - yi);
  const zf = smooth(z - zi);

  const c000 = hash3D(seed, xi, yi, zi);
  const c100 = hash3D(seed, xi + 1, yi, zi);
  const c010 = hash3D(seed, xi, yi + 1, zi);
  const c110 = hash3D(seed, xi + 1, yi + 1, zi);
  const c001 = hash3D(seed, xi, yi, zi + 1);
  const c101 = hash3D(seed, xi + 1, yi, zi + 1);
  const c011 = hash3D(seed, xi, yi + 1, zi + 1);
  const c111 = hash3D(seed, xi + 1, yi + 1, zi + 1);

  const x00 = lerp(c000, c100, xf);
  const x10 = lerp(c010, c110, xf);
  const x01 = lerp(c001, c101, xf);
  const x11 = lerp(c011, c111, xf);
  return lerp(lerp(x00, x10, yf), lerp(x01, x11, yf), zf);
}

/** Order-independent biome selection from temperature/moisture/elevation noise. */
export function sampleBiome(seed: number, wx: number, wz: number): BiomeId {
  const temp = fbm2D((seed ^ 0x9e3779b9) >>> 0, wx * 0.004, wz * 0.004, 3);
  const moist = fbm2D((seed ^ 0x85ebca6b) >>> 0, wx * 0.004 + 17.3, wz * 0.004 - 9.1, 3);
  const elev = fbm2D((seed ^ 0xc2b2ae35) >>> 0, wx * 0.006, wz * 0.006, 3);

  if (elev > 0.68) return "mountains";
  if (temp > 0.62 && moist < 0.48) return "desert";
  if (temp < 0.36) return "taiga";
  if (moist > 0.56) return "forest";
  return "plains";
}

/** Deterministic surface height (clamped safely inside [-50, 175]). */
export function sampleSurfaceHeight(seed: number, wx: number, wz: number, biome: BiomeId): number {
  const base = fbm2D(seed, wx * 0.012, wz * 0.012, 4);
  const detail = fbm2D((seed + 7919) >>> 0, wx * 0.045, wz * 0.045, 2);

  let h: number;
  switch (biome) {
    case "mountains":
      h = SEA_LEVEL + 6 + base * 58 + detail * 14;
      break;
    case "desert":
      h = SEA_LEVEL + 1 + (base - 0.35) * 14 + detail * 4;
      break;
    case "taiga":
      h = SEA_LEVEL + 2 + (base - 0.3) * 24 + detail * 6;
      break;
    case "forest":
      h = SEA_LEVEL + 1 + (base - 0.35) * 18 + detail * 5;
      break;
    case "plains":
    default:
      h = SEA_LEVEL + (base - 0.42) * 12 + detail * 3;
      break;
  }
  return Math.max(-48, Math.min(170, Math.round(h)));
}

function getId(registry: BlockRegistry, ...keys: string[]): number {
  for (const k of keys) {
    const id = registry.getStateIdByKey(k);
    if (id !== 0) return id;
  }
  return registry.getStateIdByKey("minecraft:stone") || 1;
}

/**
 * Generates a single 16x256x16 ChunkColumn deterministically and order-independently.
 * Trees are strictly constrained to interior coordinates (lx, lz in 2..13) so chunks
 * never depend on neighbor generation order.
 */
export function generateChunk(
  store: ChunkStore,
  registry: BlockRegistry,
  seed: number,
  cx: number,
  cz: number,
): ChunkColumn {
  const col = store.getOrCreateChunk(cx, cz);
  const airId = 0;
  const bedrockId = getId(registry, "minecraft:bedrock", "minecraft:obsidian", "minecraft:stone");
  const stoneId = getId(registry, "minecraft:stone");
  const dirtId = getId(registry, "minecraft:dirt");
  const grassId = getId(registry, "minecraft:grass_block");
  const sandId = getId(registry, "minecraft:sand");
  const sandstoneId = getId(registry, "minecraft:sandstone", "minecraft:sand");
  const waterId = getId(registry, "minecraft:water");
  const logId = getId(registry, "minecraft:oak_log");
  const leavesId = getId(registry, "minecraft:oak_leaves");
  const snowId = getId(registry, "minecraft:snow_block", "minecraft:snow", "minecraft:white_wool", "minecraft:stone");
  const coalOreId = getId(registry, "minecraft:coal_ore", "minecraft:cobblestone", "minecraft:stone");
  const ironOreId = getId(registry, "minecraft:iron_ore", "minecraft:andesite", "minecraft:stone");
  const goldOreId = getId(registry, "minecraft:gold_ore", "minecraft:stone");
  const diamondOreId = getId(registry, "minecraft:diamond_ore", "minecraft:stone");

  const chunkSeed = deriveChunkSeed(seed, cx, cz);
  const baseX = cx * SECTION_SIZE;
  const baseZ = cz * SECTION_SIZE;
  const surfaceHeights = new Int16Array(SECTION_SIZE * SECTION_SIZE);
  const biomes: BiomeId[] = new Array(SECTION_SIZE * SECTION_SIZE);

  // 1. Base strata + caves + ores + sea-level water
  for (let lz = 0; lz < SECTION_SIZE; lz++) {
    for (let lx = 0; lx < SECTION_SIZE; lx++) {
      const wx = baseX + lx;
      const wz = baseZ + lz;
      const biome = sampleBiome(seed, wx, wz);
      const topY = sampleSurfaceHeight(seed, wx, wz, biome);
      const idx2d = lz * SECTION_SIZE + lx;
      surfaceHeights[idx2d] = topY;
      biomes[idx2d] = biome;

      for (let wy = store.minY; wy <= Math.max(topY, SEA_LEVEL); wy++) {
        if (wy === store.minY) {
          store.setBlock(wx, wy, wz, bedrockId, true);
          continue;
        }
        if (wy <= store.minY + 3 && hash3D(seed ^ 0x1234567, wx, wy, wz) < 0.55) {
          store.setBlock(wx, wy, wz, bedrockId, true);
          continue;
        }
        if (wy > topY) {
          if (wy <= SEA_LEVEL) {
            store.setBlock(wx, wy, wz, waterId, true);
          }
          continue;
        }

        // Cave carving strictly below surface topsoil
        if (wy > store.minY + 4 && wy < topY - 4) {
          const cave = valueNoise3D((seed ^ 0x4f1bbcdc) >>> 0, wx * 0.065, wy * 0.085, wz * 0.065);
          if (cave > 0.72) {
            store.setBlock(wx, wy, wz, airId, true);
            continue;
          }
        }

        // Surface & subsurface layers
        if (wy === topY) {
          if (topY < SEA_LEVEL - 1) {
            store.setBlock(wx, wy, wz, sandId, true);
          } else if (biome === "desert") {
            store.setBlock(wx, wy, wz, sandId, true);
          } else if (biome === "mountains" && topY >= 102) {
            store.setBlock(wx, wy, wz, snowId, true);
          } else {
            store.setBlock(wx, wy, wz, grassId, true);
          }
        } else if (wy >= topY - 3) {
          store.setBlock(wx, wy, wz, biome === "desert" ? sandId : dirtId, true);
        } else if (biome === "desert" && wy >= topY - 6) {
          store.setBlock(wx, wy, wz, sandstoneId, true);
        } else {
          // Deterministic ore veins by depth band
          const r = hash3D((seed ^ 0x7f4a7c15) >>> 0, wx, wy, wz);
          if (wy <= -16 && r < 0.008) {
            store.setBlock(wx, wy, wz, diamondOreId, true);
          } else if (wy <= 24 && r < 0.015) {
            store.setBlock(wx, wy, wz, goldOreId, true);
          } else if (wy <= 56 && r < 0.032) {
            store.setBlock(wx, wy, wz, ironOreId, true);
          } else if (wy <= 96 && r < 0.055) {
            store.setBlock(wx, wy, wz, coalOreId, true);
          } else {
            store.setBlock(wx, wy, wz, stoneId, true);
          }
        }
      }
    }
  }

  // 2. Order-independent trees strictly inside lx, lz in [2..13]
  const treeAttempts = 4;
  for (let i = 0; i < treeAttempts; i++) {
    const lx = 2 + Math.floor(hash2D(chunkSeed, i * 17, 1) * 12);
    const lz = 2 + Math.floor(hash2D(chunkSeed, i * 17, 2) * 12);
    const idx2d = lz * SECTION_SIZE + lx;
    const biome = biomes[idx2d]!;
    const topY = surfaceHeights[idx2d]!;
    if (topY <= SEA_LEVEL) continue;
    if (biome === "desert" || biome === "mountains") continue;

    const chance = biome === "forest" ? 0.78 : biome === "taiga" ? 0.55 : 0.16;
    if (hash2D(chunkSeed, i * 17, 3) > chance) continue;

    const wx = baseX + lx;
    const wz = baseZ + lz;
    const trunkH = 4 + Math.floor(hash2D(chunkSeed, i * 17, 4) * 2);
    if (topY + trunkH + 3 > store.maxY) continue;

    for (let dy = 1; dy <= trunkH; dy++) {
      store.setBlock(wx, topY + dy, wz, logId, true);
    }
    for (let dy = trunkH - 1; dy <= trunkH + 2; dy++) {
      const radius = dy >= trunkH + 1 ? 1 : 2;
      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx === 0 && dz === 0 && dy <= trunkH) continue;
          if (Math.abs(dx) === radius && Math.abs(dz) === radius && dy >= trunkH + 1) continue;
          const existing = store.getBlock(wx + dx, topY + dy, wz + dz);
          if (existing === 0) {
            store.setBlock(wx + dx, topY + dy, wz + dz, leavesId, true);
          }
        }
      }
    }
  }

  col.lifecycle = "LIGHT_PENDING";
  return col;
}
