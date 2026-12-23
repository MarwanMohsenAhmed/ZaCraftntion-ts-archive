// packages/core/src/world/picker.ts
// Pure Amanatides & Woo DDA raycast directly against ChunkStore + BlockRegistry.
// Zero DOM/Three.js/Node dependencies.

import { BlockRegistry } from "./blockRegistry.js";
import { ChunkStore } from "./chunk.js";

export interface ChunkPickHit {
  readonly wx: number;
  readonly wy: number;
  readonly wz: number;
  readonly adjX: number;
  readonly adjY: number;
  readonly adjZ: number;
  readonly normalX: number;
  readonly normalY: number;
  readonly normalZ: number;
  readonly distance: number;
  readonly stateId: number;
}

export const CREATIVE_REACH = 5.0;
export const SURVIVAL_REACH = 4.5;
export const ENTITY_ATTACK_REACH = 3.0;

/**
 * Casts a ray through ChunkStore skipping air and optional replaceable fluids.
 */
export function pickChunkVoxel(
  store: ChunkStore,
  registry: BlockRegistry,
  originX: number,
  originY: number,
  originZ: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  maxDistance = CREATIVE_REACH,
  skipFluids = true,
): ChunkPickHit | null {
  const len = Math.hypot(dirX, dirY, dirZ);
  if (!Number.isFinite(len) || len < 1e-12 || maxDistance < 0) return null;
  const dx = dirX / len;
  const dy = dirY / len;
  const dz = dirZ / len;

  let vx = Math.floor(originX);
  let vy = Math.floor(originY);
  let vz = Math.floor(originZ);

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dz) : Infinity;

  let tMaxX =
    stepX > 0 ? (vx + 1 - originX) * tDeltaX : stepX < 0 ? (originX - vx) * tDeltaX : Infinity;
  let tMaxY =
    stepY > 0 ? (vy + 1 - originY) * tDeltaY : stepY < 0 ? (originY - vy) * tDeltaY : Infinity;
  let tMaxZ =
    stepZ > 0 ? (vz + 1 - originZ) * tDeltaZ : stepZ < 0 ? (originZ - vz) * tDeltaZ : Infinity;

  let nx = 0;
  let ny = 0;
  let nz = 0;
  let dist = 0;

  for (let i = 0; i < 512; i++) {
    const sid = store.getBlock(vx, vy, vz);
    if (sid !== 0 && !(skipFluids && registry.isFluid(sid))) {
      return {
        wx: vx,
        wy: vy,
        wz: vz,
        adjX: vx + nx,
        adjY: vy + ny,
        adjZ: vz + nz,
        normalX: nx,
        normalY: ny,
        normalZ: nz,
        distance: dist,
        stateId: sid,
      };
    }

    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
      if (tMaxX > maxDistance) break;
      dist = tMaxX;
      vx += stepX;
      tMaxX += tDeltaX;
      nx = -stepX;
      ny = 0;
      nz = 0;
    } else if (tMaxY <= tMaxZ) {
      if (tMaxY > maxDistance) break;
      dist = tMaxY;
      vy += stepY;
      tMaxY += tDeltaY;
      nx = 0;
      ny = -stepY;
      nz = 0;
    } else {
      if (tMaxZ > maxDistance) break;
      dist = tMaxZ;
      vz += stepZ;
      tMaxZ += tDeltaZ;
      nx = 0;
      ny = 0;
      nz = -stepZ;
    }
  }

  return null;
}
