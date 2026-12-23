// packages/renderer-three/src/voxelLighting.ts
// Pure, WebGL-free Minecraft-style sky/block lighting sampler.
// Deterministic dense-grid propagation (direct sky columns + 6-neighbor BFS).

import type { Scene } from "@minecraft-animation-engine/core";
import { getBlockRenderLayer } from "./blockAtlas.js";

export type LightPreset = "day" | "sunset" | "night" | "studio";

/**
 * Queryable lighting grid. All positions are integer block coordinates and
 * returned light levels are in the inclusive range 0..15.
 */
export interface WorldLighting {
  getSkyLight(x: number, y: number, z: number): number;
  getBlockLight(x: number, y: number, z: number): number;
}

function normalizeBlockId(blockId: string): string {
  const trimmed = blockId.trim().toLowerCase();
  return trimmed.includes(":") ? trimmed : `minecraft:${trimmed}`;
}

function isAirId(blockId: string): boolean {
  return normalizeBlockId(blockId) === "minecraft:air";
}

function skyAttenuationFor(id: string, opaque: boolean): number {
  if (opaque) return 0;
  if (id === "minecraft:water") return 2;
  if (id.includes("leaves")) return 1;
  if (id.includes("ice")) return 1;
  return 0;
}

function blockAttenuationFor(id: string): number {
  if (id === "minecraft:water") return 2;
  return 1;
}

function emissionFor(
  id: string,
  props: Readonly<Record<string, string>> | undefined,
): number {
  if (
    id === "minecraft:glowstone" ||
    id === "minecraft:lava" ||
    id === "minecraft:sea_lantern" ||
    id === "minecraft:shroomlight"
  ) {
    return 15;
  }
  if (id === "minecraft:redstone_lamp") {
    const lit = props?.["lit"]?.trim().toLowerCase();
    return lit === "true" || lit === "1" ? 15 : 0;
  }
  if (id.includes("torch") || id.includes("lantern")) {
    return 14;
  }
  return 0;
}

/**
 * Lighting-relevant classification of a block type, shared by the lighting
 * solver and incremental lighting-reuse checks.
 */
export interface BlockLightingProperties {
  readonly opaque: boolean;
  readonly skyAttenuation: number;
  readonly skyDecay: number;
  readonly blockAttenuation: number;
  readonly emission: number;
}

export function getBlockLightingProperties(
  blockId: string,
  props?: Readonly<Record<string, string>>,
): BlockLightingProperties {
  const id = normalizeBlockId(blockId);
  if (id === "minecraft:air") {
    return {
      opaque: false,
      skyAttenuation: 0,
      skyDecay: 1,
      blockAttenuation: 1,
      emission: 0,
    };
  }
  const layer = getBlockRenderLayer(blockId);
  const isOpaque = layer === "opaque" || layer === "emissive";
  const skyAttenuation = skyAttenuationFor(id, isOpaque);
  return {
    opaque: isOpaque,
    skyAttenuation,
    skyDecay: Math.max(1, skyAttenuation),
    blockAttenuation: blockAttenuationFor(id),
    emission: emissionFor(id, props),
  };
}

/**
 * Compact signature of all lighting-relevant properties. Two block infos with
 * the same signature behave identically inside `computeWorldLighting`.
 */
export function getVoxelLightingSignature(
  blockId: string,
  props?: Readonly<Record<string, string>>,
): string {
  const p = getBlockLightingProperties(blockId, props);
  return `${p.opaque ? 1 : 0}|${p.skyAttenuation}|${p.blockAttenuation}|${p.emission}`;
}

/**
 * Builds a dense, deterministic lighting grid around all non-air blocks in
 * `scene.world`, padded by one block on every axis so neighbor sampling stays
 * in bounds. Out-of-bounds queries return 0.
 */
export function computeWorldLighting(scene: Scene): WorldLighting {
  const palette = scene.world.palette;
  const rawBlocks = scene.world.storage.blocks;

  const paletteLength = palette.length;
  const opaque = new Uint8Array(paletteLength);
  const skyAtten = new Uint8Array(paletteLength);
  const skyDecay = new Uint8Array(paletteLength);
  const blockAtten = new Uint8Array(paletteLength);
  const emission = new Uint8Array(paletteLength);

  for (let i = 1; i < paletteLength; i++) {
    const entry = palette[i];
    if (entry === undefined || isAirId(entry.id)) continue;
    const properties = getBlockLightingProperties(entry.id, entry.props);
    opaque[i] = properties.opaque ? 1 : 0;
    skyAtten[i] = properties.skyAttenuation;
    skyDecay[i] = properties.skyDecay;
    blockAtten[i] = properties.blockAttenuation;
    emission[i] = properties.emission;
  }

  let anyBlock = false;
  let minX = 0;
  let minY = 0;
  let minZ = 0;
  let maxX = 0;
  let maxY = 0;
  let maxZ = 0;

  for (let i = 0; i < rawBlocks.length; i++) {
    const tuple = rawBlocks[i];
    if (tuple === undefined) continue;
    const x = tuple[0];
    const y = tuple[1];
    const z = tuple[2];
    const paletteIndex = tuple[3];
    if (
      paletteIndex <= 0 ||
      paletteIndex >= paletteLength ||
      palette[paletteIndex] === undefined ||
      isAirId(palette[paletteIndex]!.id)
    ) {
      continue;
    }
    if (!anyBlock) {
      anyBlock = true;
      minX = maxX = x;
      minY = maxY = y;
      minZ = maxZ = z;
    } else {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }

  // Padding of 1 block on each side.
  const originX = minX - 1;
  const originY = minY - 1;
  const originZ = minZ - 1;
  const sx = maxX - minX + 3;
  const sy = maxY - minY + 3;
  const sz = maxZ - minZ + 3;
  const strideX = 1;
  const strideZ = sx;
  const strideY = sx * sz;
  const total = sx * sy * sz;

  const cells = new Int32Array(total);
  for (let i = 0; i < rawBlocks.length; i++) {
    const tuple = rawBlocks[i];
    if (tuple === undefined) continue;
    const paletteIndex = tuple[3];
    if (
      paletteIndex <= 0 ||
      paletteIndex >= paletteLength ||
      palette[paletteIndex] === undefined ||
      isAirId(palette[paletteIndex]!.id)
    ) {
      continue;
    }
    const ix = tuple[0] - originX;
    const iy = tuple[1] - originY;
    const iz = tuple[2] - originZ;
    cells[ix * strideX + iz * strideZ + iy * strideY] = paletteIndex;
  }

  const sky = new Uint8Array(total);
  const block = new Uint8Array(total);

  // --- Direct sky columns: top-down through the full padded grid ---
  const skyQueue: number[] = [];
  for (let iz = 0; iz < sz; iz++) {
    for (let ix = 0; ix < sx; ix++) {
      let light = 15;
      for (let iy = sy - 1; iy >= 0; iy--) {
        const idx = ix * strideX + iz * strideZ + iy * strideY;
        const p = cells[idx]!;
        if (p === 0) {
          sky[idx] = light;
          if (light > 0) skyQueue.push(idx);
        } else if (opaque[p] === 1) {
          // Opaque roof blocks direct skylight and everything below it.
          break;
        } else {
          const atten = skyAtten[p]!;
          light = light > atten ? light - atten : 0;
          if (light === 0) break;
          sky[idx] = light;
          skyQueue.push(idx);
        }
      }
    }
  }

  // Flood-fill sky light across all 6 neighbors with attenuation.
  let head = 0;
  while (head < skyQueue.length) {
    const idx = skyQueue[head++]!;
    const value = sky[idx]!;
    if (value <= 1) continue;
    const ix = idx % sx;
    const rem = (idx - ix) / sx;
    const iz = rem % sz;
    const iy = (rem - iz) / sz;

    if (ix > 0) {
      const n = idx - strideX;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : skyDecay[p]!;
        const next = value - decay;
        if (next > sky[n]!) {
          sky[n] = next;
          skyQueue.push(n);
        }
      }
    }
    if (ix < sx - 1) {
      const n = idx + strideX;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : skyDecay[p]!;
        const next = value - decay;
        if (next > sky[n]!) {
          sky[n] = next;
          skyQueue.push(n);
        }
      }
    }
    if (iz > 0) {
      const n = idx - strideZ;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : skyDecay[p]!;
        const next = value - decay;
        if (next > sky[n]!) {
          sky[n] = next;
          skyQueue.push(n);
        }
      }
    }
    if (iz < sz - 1) {
      const n = idx + strideZ;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : skyDecay[p]!;
        const next = value - decay;
        if (next > sky[n]!) {
          sky[n] = next;
          skyQueue.push(n);
        }
      }
    }
    if (iy > 0) {
      const n = idx - strideY;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : skyDecay[p]!;
        const next = value - decay;
        if (next > sky[n]!) {
          sky[n] = next;
          skyQueue.push(n);
        }
      }
    }
    if (iy < sy - 1) {
      const n = idx + strideY;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : skyDecay[p]!;
        const next = value - decay;
        if (next > sky[n]!) {
          sky[n] = next;
          skyQueue.push(n);
        }
      }
    }
  }

  // --- Block light emitters + flood fill ---
  const blockQueue: number[] = [];
  for (let idx = 0; idx < total; idx++) {
    const p = cells[idx]!;
    if (p === 0) continue;
    const emit = emission[p]!;
    if (emit > block[idx]!) {
      block[idx] = emit;
      blockQueue.push(idx);
    }
  }

  head = 0;
  while (head < blockQueue.length) {
    const idx = blockQueue[head++]!;
    const value = block[idx]!;
    if (value <= 1) continue;
    const ix = idx % sx;
    const rem = (idx - ix) / sx;
    const iz = rem % sz;
    const iy = (rem - iz) / sz;

    if (ix > 0) {
      const n = idx - strideX;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : blockAtten[p]!;
        const next = value - decay;
        if (next > block[n]!) {
          block[n] = next;
          blockQueue.push(n);
        }
      }
    }
    if (ix < sx - 1) {
      const n = idx + strideX;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : blockAtten[p]!;
        const next = value - decay;
        if (next > block[n]!) {
          block[n] = next;
          blockQueue.push(n);
        }
      }
    }
    if (iz > 0) {
      const n = idx - strideZ;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : blockAtten[p]!;
        const next = value - decay;
        if (next > block[n]!) {
          block[n] = next;
          blockQueue.push(n);
        }
      }
    }
    if (iz < sz - 1) {
      const n = idx + strideZ;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : blockAtten[p]!;
        const next = value - decay;
        if (next > block[n]!) {
          block[n] = next;
          blockQueue.push(n);
        }
      }
    }
    if (iy > 0) {
      const n = idx - strideY;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : blockAtten[p]!;
        const next = value - decay;
        if (next > block[n]!) {
          block[n] = next;
          blockQueue.push(n);
        }
      }
    }
    if (iy < sy - 1) {
      const n = idx + strideY;
      const p = cells[n]!;
      if (p === 0 || opaque[p] === 0) {
        const decay = p === 0 ? 1 : blockAtten[p]!;
        const next = value - decay;
        if (next > block[n]!) {
          block[n] = next;
          blockQueue.push(n);
        }
      }
    }
  }

  const sample = (grid: Uint8Array, x: number, y: number, z: number): number => {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      return 0;
    }
    const ix = Math.floor(x) - originX;
    const iy = Math.floor(y) - originY;
    const iz = Math.floor(z) - originZ;
    if (ix < 0 || ix >= sx || iy < 0 || iy >= sy || iz < 0 || iz >= sz) {
      return 0;
    }
    return grid[ix * strideX + iz * strideZ + iy * strideY]!;
  };

  return {
    getSkyLight(x: number, y: number, z: number): number {
      return sample(sky, x, y, z);
    },
    getBlockLight(x: number, y: number, z: number): number {
      return sample(block, x, y, z);
    },
  };
}

/**
 * Snaps a face normal to its dominant axis and returns a deterministic
 * directional shade factor (top brightest, bottom darkest).
 */
export function getFaceDirectionalShade(
  nx: number,
  ny: number,
  nz: number,
): number {
  const fx = Number.isFinite(nx) ? nx : 0;
  const fy = Number.isFinite(ny) ? ny : 0;
  const fz = Number.isFinite(nz) ? nz : 0;
  const ax = Math.abs(fx);
  const ay = Math.abs(fy);
  const az = Math.abs(fz);
  if (ax === 0 && ay === 0 && az === 0) return 1;
  if (ay >= ax && ay >= az) {
    return fy < 0 ? 0.5 : 1.0;
  }
  if (az >= ax) {
    return 0.8;
  }
  return 0.6;
}

/**
 * Classic voxel ambient occlusion vertex level.
 * Returns 0 (fully occluded) .. 3 (open corner).
 */
export function computeVertexAO(
  side1: boolean,
  side2: boolean,
  corner: boolean,
): number {
  if (side1 && side2) return 0;
  return 3 - (Number(side1) + Number(side2) + Number(corner));
}

/**
 * True when the quad's AO values favor splitting along the 1-3 diagonal
 * instead of the default 0-2 diagonal.
 */
export function shouldFlipQuadDiagonal(
  ao0: number,
  ao1: number,
  ao2: number,
  ao3: number,
): boolean {
  return ao0 + ao2 > ao1 + ao3;
}

interface SkyPresetConfig {
  readonly color: readonly [number, number, number];
  readonly factor: number;
}

const SKY_PRESETS: Readonly<Record<LightPreset, SkyPresetConfig>> = {
  day: { color: [1, 1, 1], factor: 1 },
  sunset: { color: [1.0, 0.78, 0.58], factor: 0.72 },
  night: { color: [0.30, 0.40, 0.68], factor: 0.22 },
  studio: { color: [0.95, 0.95, 0.95], factor: 0.85 },
};

const BLOCK_LIGHT_WARM: readonly [number, number, number] = [1.0, 0.68, 0.34];
const BLOCK_LIGHT_STUDIO: readonly [number, number, number] = [1, 0.82, 0.62];
const LIGHTMAP_AMBIENT = 0.05;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function normalizeLightLevel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 15) return 1;
  return value / 15;
}

/**
 * Converts sampled sky/block light (0..15) into a normalized RGB lightmap color
 * for the requested atmosphere preset. Both channels at 0 return near-ambient
 * dark (0.05, 0.05, 0.05).
 */
export function getLightmapRgb(
  skyLight: number,
  blockLight: number,
  preset: LightPreset,
): [number, number, number] {
  const sky = normalizeLightLevel(skyLight);
  const blk = normalizeLightLevel(blockLight);
  const config = SKY_PRESETS[preset] ?? SKY_PRESETS.day;
  const blockColor = preset === "studio" ? BLOCK_LIGHT_STUDIO : BLOCK_LIGHT_WARM;

  const r =
    sky * config.factor * config.color[0] +
    blk * blockColor[0] +
    LIGHTMAP_AMBIENT;
  const g =
    sky * config.factor * config.color[1] +
    blk * blockColor[1] +
    LIGHTMAP_AMBIENT;
  const b =
    sky * config.factor * config.color[2] +
    blk * blockColor[2] +
    LIGHTMAP_AMBIENT;
  return [clamp01(r), clamp01(g), clamp01(b)];
}
