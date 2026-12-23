// packages/renderer-three/src/pointLights.ts
// Pure emissive-block detection + a small reusable Three.js point-light pool
// and procedural contact-shadow texture generator. Shared by fast/cinematic
// render modes; pure helpers are safe to test in Node.js without WebGL.

import * as THREE from "three";
import type { Scene, Vec3 } from "@minecraft-animation-engine/core";

export interface EmissiveBlock {
  pos: Vec3;
  blockId: string;
  level: number;
  colorHex: number;
}

interface EmissiveInfo {
  level: number;
  colorHex: number;
}

const SPECIAL_EMISSIVE_BLOCKS: Readonly<Record<string, EmissiveInfo>> = {
  "minecraft:glowstone": { level: 15, colorHex: 0xffd27a },
  "minecraft:lava": { level: 15, colorHex: 0xff6a1a },
  "minecraft:sea_lantern": { level: 15, colorHex: 0x9be8ff },
  "minecraft:shroomlight": { level: 15, colorHex: 0xff9a4d },
};

const WARM_TORCH_COLOR = 0xffb35c;
const SOUL_TORCH_COLOR = 0x7fd8ff;
const LIT_REDSTONE_LAMP_COLOR = 0xffc66b;

const POINT_LIGHT_COLOR = 0xffd27a;
const POINT_LIGHT_DISTANCE = 9;
const POINT_LIGHT_DECAY = 2;
const POINT_LIGHT_BASE_INTENSITY = 2.0;

function normalizeBlockId(blockId: string): string {
  const trimmed = blockId.trim().toLowerCase();
  if (trimmed.includes(":")) return trimmed;
  return `minecraft:${trimmed}`;
}

function classifyEmissiveBlock(
  blockId: string,
  props?: Readonly<Record<string, string>>,
): EmissiveInfo | null {
  const normalized = normalizeBlockId(blockId);
  if (
    normalized === "minecraft:air" ||
    normalized === "minecraft:cave_air" ||
    normalized === "minecraft:void_air"
  ) {
    return null;
  }

  const special = SPECIAL_EMISSIVE_BLOCKS[normalized];
  if (special !== undefined) return special;

  if (normalized === "minecraft:redstone_lamp") {
    return props?.["lit"] === "true"
      ? { level: 15, colorHex: LIT_REDSTONE_LAMP_COLOR }
      : null;
  }

  const short = normalized.startsWith("minecraft:")
    ? normalized.slice("minecraft:".length)
    : normalized;
  if (short.includes("torch") || short.includes("lantern")) {
    const isSoul = short.includes("soul");
    return {
      level: 14,
      colorHex: isSoul ? SOUL_TORCH_COLOR : WARM_TORCH_COLOR,
    };
  }

  return null;
}

/**
 * Collects all emissive blocks (glowstone, lava, sea lantern, shroomlight,
 * torches/lanterns, and lit redstone lamps) from a scene's sparse storage.
 * Results are deterministic, deduplicated by coordinate, and sorted by x/y/z.
 */
export function collectEmissiveBlocks(scene: Scene): EmissiveBlock[] {
  const palette = scene.world.palette;
  const blocks = scene.world.storage.blocks;
  const seen = new Set<string>();
  const out: EmissiveBlock[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const tuple = blocks[i];
    if (tuple === undefined) continue;
    const x = tuple[0];
    const y = tuple[1];
    const z = tuple[2];
    const paletteIndex = tuple[3];
    if (
      paletteIndex <= 0 ||
      paletteIndex >= palette.length ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      continue;
    }
    const entry = palette[paletteIndex];
    if (entry === undefined) continue;
    const info = classifyEmissiveBlock(entry.id, entry.props);
    if (info === null) continue;
    const key = `${x},${y},${z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      pos: [x, y, z],
      blockId: normalizeBlockId(entry.id),
      level: info.level,
      colorHex: info.colorHex,
    });
  }

  out.sort((a, b) => {
    if (a.pos[0] !== b.pos[0]) return a.pos[0] - b.pos[0];
    if (a.pos[1] !== b.pos[1]) return a.pos[1] - b.pos[1];
    if (a.pos[2] !== b.pos[2]) return a.pos[2] - b.pos[2];
    return a.blockId < b.blockId ? -1 : a.blockId > b.blockId ? 1 : 0;
  });
  return out;
}

function squaredDistance(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Returns up to `maxLights` emissive blocks nearest to `cameraPos`, ordered by
 * squared distance then x/y/z coordinates. The input array is never mutated.
 */
export function selectNearestEmissiveBlocks(
  blocks: readonly EmissiveBlock[],
  cameraPos: Vec3,
  maxLights = 8,
): EmissiveBlock[] {
  const limit = Math.floor(maxLights);
  if (Number.isNaN(limit) || limit <= 0) return [];
  const sorted = blocks.slice();
  sorted.sort((a, b) => {
    const da = squaredDistance(a.pos, cameraPos);
    const db = squaredDistance(b.pos, cameraPos);
    if (da !== db) return da - db;
    if (a.pos[0] !== b.pos[0]) return a.pos[0] - b.pos[0];
    if (a.pos[1] !== b.pos[1]) return a.pos[1] - b.pos[1];
    if (a.pos[2] !== b.pos[2]) return a.pos[2] - b.pos[2];
    return 0;
  });
  return sorted.slice(0, limit);
}

/**
 * Deterministic smooth flame flicker in [0.88, 1.08] driven only by the light
 * index and time (no randomness, no allocations).
 */
export function getTorchFlicker(index: number, timeSeconds: number): number {
  const phase = index * 1.61803398875;
  const wave =
    0.6 * Math.sin(timeSeconds * 5.7 + phase) +
    0.4 * Math.cos(timeSeconds * 3.1 + index * 2.39996322973);
  const normalized = 0.5 + 0.5 * wave;
  return 0.88 + normalized * 0.2;
}

export interface PointLightPool {
  update(
    blocks: readonly EmissiveBlock[],
    cameraPos: Vec3,
    timeSeconds: number,
    enabled: boolean,
  ): void;
  getActiveCount(): number;
  dispose(): void;
}

/**
 * Creates a fixed-size pool of hidden Three.js point lights driven by the
 * nearest emissive blocks. Fast mode disables the pool (baked lightmap used).
 */
export function createPointLightPool(
  scene: THREE.Scene,
  maxLights = 8,
): PointLightPool {
  const count = Number.isFinite(maxLights)
    ? Math.max(0, Math.floor(maxLights))
    : 0;
  const lights: THREE.PointLight[] = [];
  for (let i = 0; i < count; i++) {
    const light = new THREE.PointLight(
      POINT_LIGHT_COLOR,
      0,
      POINT_LIGHT_DISTANCE,
      POINT_LIGHT_DECAY,
    );
    light.name = `emissivePointLight_${i}`;
    light.castShadow = false;
    light.visible = false;
    scene.add(light);
    lights.push(light);
  }

  let disposed = false;
  let activeCount = 0;

  function update(
    blocks: readonly EmissiveBlock[],
    cameraPos: Vec3,
    timeSeconds: number,
    enabled: boolean,
  ): void {
    if (disposed) return;
    const selected = enabled
      ? selectNearestEmissiveBlocks(blocks, cameraPos, count)
      : [];
    activeCount = selected.length;
    for (let i = 0; i < lights.length; i++) {
      const light = lights[i]!;
      const block = selected[i];
      if (block === undefined) {
        light.visible = false;
        light.intensity = 0;
        continue;
      }
      light.position.set(
        block.pos[0] + 0.5,
        block.pos[1] + 0.5,
        block.pos[2] + 0.5,
      );
      light.color.setHex(block.colorHex);
      const levelFactor = Math.max(0, Math.min(1, block.level / 15));
      light.intensity =
        POINT_LIGHT_BASE_INTENSITY *
        levelFactor *
        getTorchFlicker(i, timeSeconds);
      light.distance = POINT_LIGHT_DISTANCE;
      light.decay = POINT_LIGHT_DECAY;
      light.visible = true;
    }
  }

  function getActiveCount(): number {
    if (disposed) return 0;
    let visible = 0;
    for (let i = 0; i < lights.length; i++) {
      if (lights[i]!.visible) visible++;
    }
    return visible;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < lights.length; i++) {
      const light = lights[i]!;
      light.parent?.remove(light);
      light.shadow.map?.dispose();
      light.dispose();
    }
    lights.length = 0;
    activeCount = 0;
  }

  return { update, getActiveCount, dispose };
}

/**
 * Generates a radial black contact-shadow blob (RGBA, premultiplied-free) with
 * alpha ~150 at the center falling smoothly to 0 at the texture edges.
 */
export function createContactShadowPixels(size = 64): Uint8Array<ArrayBuffer> {
  const safeSize = Math.max(2, Math.floor(size));
  const pixels = new Uint8Array(safeSize * safeSize * 4);
  const center = (safeSize - 1) / 2;
  const radius = safeSize / 2;

  for (let y = 0; y < safeSize; y++) {
    for (let x = 0; x < safeSize; x++) {
      const offset = (y * safeSize + x) * 4;
      pixels[offset] = 0;
      pixels[offset + 1] = 0;
      pixels[offset + 2] = 0;
      let alpha = 0;
      if (
        x > 0 &&
        y > 0 &&
        x < safeSize - 1 &&
        y < safeSize - 1
      ) {
        const dx = (x - center) / radius;
        const dy = (y - center) / radius;
        const distance = Math.hypot(dx, dy);
        const falloff = Math.max(0, 1 - distance);
        alpha = Math.round(150 * Math.pow(falloff, 1.35));
      }
      pixels[offset + 3] = alpha;
    }
  }
  return pixels;
}
