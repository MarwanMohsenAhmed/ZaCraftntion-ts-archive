// packages/renderer-three/src/voxelPicker.ts
// Pure, WebGL-free DDA voxel ray picking (Amanatides & Woo).

import type { Vec3 } from "@minecraft-animation-engine/core";
import { getBlockShapeModel, type ShapeBox } from "./blockShapes.js";
import { voxelKey, type VoxelBlockInfo } from "./voxelMesher.js";

export interface VoxelPickResult {
  blockPos: Vec3;
  adjacentPos: Vec3;
  faceNormal: Vec3;
  distance: number;
  blockId: string;
  props?: Readonly<Record<string, string>>;
}

const DEFAULT_MAX_DISTANCE = 64;
const DIRECTION_EPSILON = 1e-12;
const MAX_STEPS = 1_000_000;

/**
 * Casts a ray from `origin` along `direction` (normalized internally) through
 * the occupied voxel grid. Returns the nearest hit block, the outward face
 * normal of the face entered, the adjacent empty cell, and the entry distance.
 */
export function pickVoxel(
  lookup: ReadonlyMap<string, VoxelBlockInfo>,
  origin: Vec3,
  direction: Vec3,
  maxDistance: number = DEFAULT_MAX_DISTANCE,
): VoxelPickResult | null {
  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];
  const rawDx = direction[0];
  const rawDy = direction[1];
  const rawDz = direction[2];
  if (
    !Number.isFinite(ox) ||
    !Number.isFinite(oy) ||
    !Number.isFinite(oz) ||
    !Number.isFinite(rawDx) ||
    !Number.isFinite(rawDy) ||
    !Number.isFinite(rawDz)
  ) {
    return null;
  }
  const length = Math.hypot(rawDx, rawDy, rawDz);
  if (!Number.isFinite(length) || length <= DIRECTION_EPSILON) {
    return null;
  }
  const dx = rawDx / length;
  const dy = rawDy / length;
  const dz = rawDz / length;
  const limit = Number.isFinite(maxDistance)
    ? maxDistance
    : DEFAULT_MAX_DISTANCE;
  if (limit < 0) return null;

  let vx = Math.floor(ox);
  let vy = Math.floor(oy);
  let vz = Math.floor(oz);

  const initial = lookup.get(voxelKey(vx, vy, vz));
  if (initial !== undefined) {
    return {
      blockPos: [vx, vy, vz],
      adjacentPos: [vx, vy, vz],
      faceNormal: [0, 0, 0],
      distance: 0,
      blockId: initial.blockId,
      ...(initial.props !== undefined ? { props: initial.props } : {}),
    };
  }

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  const tDeltaX = stepX === 0 ? Infinity : Math.abs(1 / dx);
  const tDeltaY = stepY === 0 ? Infinity : Math.abs(1 / dy);
  const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(1 / dz);

  let tMaxX =
    stepX === 0 ? Infinity : ((stepX > 0 ? vx + 1 : vx) - ox) / dx;
  let tMaxY =
    stepY === 0 ? Infinity : ((stepY > 0 ? vy + 1 : vy) - oy) / dy;
  let tMaxZ =
    stepZ === 0 ? Infinity : ((stepZ > 0 ? vz + 1 : vz) - oz) / dz;

  let nx = 0;
  let ny = 0;
  let nz = 0;

  for (let step = 0; step < MAX_STEPS; step++) {
    let axis: 0 | 1 | 2;
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
      axis = 0;
    } else if (tMaxY <= tMaxZ) {
      axis = 1;
    } else {
      axis = 2;
    }

    let distance: number;
    if (axis === 0) {
      distance = tMaxX;
      if (!Number.isFinite(distance) || distance > limit) return null;
      vx += stepX;
      tMaxX += tDeltaX;
      nx = -stepX;
      ny = 0;
      nz = 0;
    } else if (axis === 1) {
      distance = tMaxY;
      if (!Number.isFinite(distance) || distance > limit) return null;
      vy += stepY;
      tMaxY += tDeltaY;
      nx = 0;
      ny = -stepY;
      nz = 0;
    } else {
      distance = tMaxZ;
      if (!Number.isFinite(distance) || distance > limit) return null;
      vz += stepZ;
      tMaxZ += tDeltaZ;
      nx = 0;
      ny = 0;
      nz = -stepZ;
    }

    const info = lookup.get(voxelKey(vx, vy, vz));
    if (info !== undefined) {
      return {
        blockPos: [vx, vy, vz],
        adjacentPos: [vx + nx, vy + ny, vz + nz],
        faceNormal: [nx, ny, nz],
        distance: distance < 0 ? 0 : distance,
        blockId: info.blockId,
        ...(info.props !== undefined ? { props: info.props } : {}),
      };
    }
  }
  return null;
}

interface ShapeRayHit {
  distance: number;
  normal: Vec3;
}

function intersectBox(
  box: ShapeBox,
  bx: number,
  by: number,
  bz: number,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  limit: number,
): ShapeRayHit | null {
  const minX = bx + box.min[0];
  const minY = by + box.min[1];
  const minZ = bz + box.min[2];
  const maxX = bx + box.max[0];
  const maxY = by + box.max[1];
  const maxZ = bz + box.max[2];

  let tMin = -Infinity;
  let tMax = Infinity;
  let hitAxis = -1;
  let hitSign = 0;

  const axes: readonly [number, number, number, number, number][] = [
    [ox, dx, minX, maxX, 0],
    [oy, dy, minY, maxY, 1],
    [oz, dz, minZ, maxZ, 2],
  ];

  for (let i = 0; i < 3; i++) {
    const axis = axes[i]!;
    const origin = axis[0];
    const dir = axis[1];
    const min = axis[2];
    const max = axis[3];
    if (Math.abs(dir) < DIRECTION_EPSILON) {
      if (origin < min || origin > max) return null;
      continue;
    }
    const inv = 1 / dir;
    let near = (min - origin) * inv;
    let far = (max - origin) * inv;
    if (near > far) {
      const tmp = near;
      near = far;
      far = tmp;
    }
    if (near > tMin) {
      tMin = near;
      hitAxis = i;
      hitSign = dir > 0 ? -1 : 1;
    }
    if (far < tMax) tMax = far;
    if (tMin > tMax) return null;
  }

  if (tMax < 0 || tMin > limit) return null;
  if (tMin < 0) {
    // Ray starts inside the box: report an immediate hit with no face normal.
    return { distance: 0, normal: [0, 0, 0] };
  }
  if (hitAxis < 0) return null;
  const normal: Vec3 = [0, 0, 0];
  normal[hitAxis] = hitSign;
  return { distance: tMin, normal };
}

function intersectCellShape(
  info: VoxelBlockInfo,
  vx: number,
  vy: number,
  vz: number,
  lookup: ReadonlyMap<string, VoxelBlockInfo>,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  limit: number,
): ShapeRayHit | null {
  const neighborQuery = (ndx: number, ndy: number, ndz: number) => {
    const neighbor = lookup.get(voxelKey(vx + ndx, vy + ndy, vz + ndz));
    return neighbor === undefined
      ? undefined
      : { blockId: neighbor.blockId, props: neighbor.props };
  };
  const shape = getBlockShapeModel(info.blockId, info.props, neighborQuery);
  const boxes =
    shape.boxes.length > 0
      ? shape.boxes
      : [
          {
            min: [0, 0, 0] as [number, number, number],
            max: [1, 1, 1] as [number, number, number],
          },
        ];
  let nearest: ShapeRayHit | null = null;
  for (let i = 0; i < boxes.length; i++) {
    const hit = intersectBox(
      boxes[i]!,
      vx,
      vy,
      vz,
      ox,
      oy,
      oz,
      dx,
      dy,
      dz,
      limit,
    );
    if (hit === null) continue;
    if (nearest === null || hit.distance < nearest.distance) {
      nearest = hit;
    }
  }
  return nearest;
}

/**
 * Shape-aware voxel ray picker. Walks the occupied cell grid with DDA and
 * intersects each non-air cell's declarative shape boxes (slabs, stairs,
 * fences, torches, cross plants, water levels, etc.) using the slab method.
 * Cross plants / empty-box shapes fall back to a full-cell cube. Unlike
 * `pickVoxel`, a ray that misses a partial box continues to the next cell.
 */
export function pickShapeVoxel(
  lookup: ReadonlyMap<string, VoxelBlockInfo>,
  origin: Vec3,
  direction: Vec3,
  maxDistance: number = DEFAULT_MAX_DISTANCE,
): VoxelPickResult | null {
  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];
  const rawDx = direction[0];
  const rawDy = direction[1];
  const rawDz = direction[2];
  if (
    !Number.isFinite(ox) ||
    !Number.isFinite(oy) ||
    !Number.isFinite(oz) ||
    !Number.isFinite(rawDx) ||
    !Number.isFinite(rawDy) ||
    !Number.isFinite(rawDz)
  ) {
    return null;
  }
  const length = Math.hypot(rawDx, rawDy, rawDz);
  if (!Number.isFinite(length) || length <= DIRECTION_EPSILON) {
    return null;
  }
  const dx = rawDx / length;
  const dy = rawDy / length;
  const dz = rawDz / length;
  const limit = Number.isFinite(maxDistance)
    ? maxDistance
    : DEFAULT_MAX_DISTANCE;
  if (limit < 0) return null;

  let vx = Math.floor(ox);
  let vy = Math.floor(oy);
  let vz = Math.floor(oz);

  const makeResult = (
    info: VoxelBlockInfo,
    hit: ShapeRayHit,
  ): VoxelPickResult => {
    const blockPos: Vec3 = [vx, vy, vz];
    const normal: Vec3 = [hit.normal[0], hit.normal[1], hit.normal[2]];
    const adjacentPos: Vec3 = [
      vx + normal[0],
      vy + normal[1],
      vz + normal[2],
    ];
    // Starting inside a shape: match pickVoxel's zero-distance convention.
    const insideCell =
      normal[0] === 0 && normal[1] === 0 && normal[2] === 0;
    return {
      blockPos,
      adjacentPos: insideCell ? blockPos : adjacentPos,
      faceNormal: normal,
      distance: hit.distance < 0 ? 0 : hit.distance,
      blockId: info.blockId,
      ...(info.props !== undefined ? { props: info.props } : {}),
    };
  };

  const initial = lookup.get(voxelKey(vx, vy, vz));
  if (initial !== undefined) {
    const hit = intersectCellShape(
      initial,
      vx,
      vy,
      vz,
      lookup,
      ox,
      oy,
      oz,
      dx,
      dy,
      dz,
      limit,
    );
    if (hit !== null) return makeResult(initial, hit);
  }

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  const tDeltaX = stepX === 0 ? Infinity : Math.abs(1 / dx);
  const tDeltaY = stepY === 0 ? Infinity : Math.abs(1 / dy);
  const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(1 / dz);

  let tMaxX =
    stepX === 0 ? Infinity : ((stepX > 0 ? vx + 1 : vx) - ox) / dx;
  let tMaxY =
    stepY === 0 ? Infinity : ((stepY > 0 ? vy + 1 : vy) - oy) / dy;
  let tMaxZ =
    stepZ === 0 ? Infinity : ((stepZ > 0 ? vz + 1 : vz) - oz) / dz;

  for (let step = 0; step < MAX_STEPS; step++) {
    let distance: number;
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
      distance = tMaxX;
      if (!Number.isFinite(distance) || distance > limit) return null;
      vx += stepX;
      tMaxX += tDeltaX;
    } else if (tMaxY <= tMaxZ) {
      distance = tMaxY;
      if (!Number.isFinite(distance) || distance > limit) return null;
      vy += stepY;
      tMaxY += tDeltaY;
    } else {
      distance = tMaxZ;
      if (!Number.isFinite(distance) || distance > limit) return null;
      vz += stepZ;
      tMaxZ += tDeltaZ;
    }

    const info = lookup.get(voxelKey(vx, vy, vz));
    if (info === undefined) continue;
    const hit = intersectCellShape(
      info,
      vx,
      vy,
      vz,
      lookup,
      ox,
      oy,
      oz,
      dx,
      dy,
      dz,
      limit,
    );
    if (hit !== null) return makeResult(info, hit);
  }
  return null;
}
