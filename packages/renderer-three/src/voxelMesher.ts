// packages/renderer-three/src/voxelMesher.ts
// Pure, WebGL-free chunked voxel mesher with face culling, smooth AO,
// per-vertex sky/block light sampling, and deterministic incremental updates.

import type { Scene, SparseBlock, Vec3 } from "@minecraft-animation-engine/core";
import {
  BLOCK_ATLAS_COLS,
  BLOCK_ATLAS_HEIGHT,
  BLOCK_ATLAS_ROWS,
  BLOCK_ATLAS_WIDTH,
  FALLBACK_BLOCK_TILE_INDEX,
  getBlockRenderLayer,
  getBlockTileMapping,
  hasBlockTexture,
  type BlockRenderLayer,
  type BlockTileMapping,
} from "./blockAtlas.js";
import { getBlockColorHex, getBlockTextureTint } from "./blocks.js";
import {
  applyBiomeTintToColor,
  getBlockBiomeTint,
  type BiomePreset,
} from "./biomes.js";
import {
  getBlockShapeModel,
  isShapeBlock,
  type BlockShapeModel,
  type ShapeBox,
  type ShapeCrossQuad,
} from "./blockShapes.js";
import {
  computeVertexAO,
  computeWorldLighting,
  getFaceDirectionalShade,
  getVoxelLightingSignature,
  shouldFlipQuadDiagonal,
  type WorldLighting,
} from "./voxelLighting.js";

export const VOXEL_CHUNK_SIZE = 16;

export interface VoxelBlockInfo {
  pos: Vec3;
  blockId: string;
  props?: Readonly<Record<string, string>>;
  layer: BlockRenderLayer;
}

export interface ChunkMeshData {
  chunkKey: string;
  chunk: [number, number, number];
  layer: BlockRenderLayer;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  lights: Float32Array;
  shades: Float32Array;
  tints: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
  quadCount: number;
}

export interface VoxelMeshResult {
  chunks: ChunkMeshData[];
  totalTriangles: number;
  totalQuads: number;
  blockCount: number;
  lighting: WorldLighting;
}

export interface VoxelSceneUpdate {
  fullRebuild: boolean;
  rebuiltChunkKeys: string[];
  result: VoxelMeshResult;
}

export function voxelKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function normalizeBlockId(blockId: string): string {
  const trimmed = blockId.trim().toLowerCase();
  return trimmed.includes(":") ? trimmed : `minecraft:${trimmed}`;
}

function isAirId(blockId: string): boolean {
  return normalizeBlockId(blockId) === "minecraft:air";
}

function propsKey(props?: Readonly<Record<string, string>>): string {
  if (props === undefined) return "";
  const keys = Object.keys(props);
  if (keys.length === 0) return "";
  keys.sort();
  let out = "";
  for (const key of keys) {
    out += `${key}=${props[key] ?? ""};`;
  }
  return out;
}

/**
 * Opaque voxels block light and hide adjacent faces. Layers "opaque" and
 * "emissive" are opaque; cutout/translucent layers (glass, leaves, water, ice)
 * are non-opaque. Air is never opaque.
 */
export function isOpaqueVoxel(blockId: string): boolean {
  if (isAirId(blockId)) return false;
  const layer = getBlockRenderLayer(blockId);
  return layer === "opaque" || layer === "emissive";
}

function isOpaqueRenderLayer(layer: BlockRenderLayer): boolean {
  return layer === "opaque" || layer === "emissive";
}

interface PaletteMeta {
  ids: Array<string | undefined>;
  layers: Array<BlockRenderLayer | undefined>;
  props: Array<Readonly<Record<string, string>> | undefined>;
  propsKeys: string[];
}

function buildPaletteMeta(scene: Scene): PaletteMeta {
  const palette = scene.world.palette;
  const ids: Array<string | undefined> = new Array(palette.length);
  const layers: Array<BlockRenderLayer | undefined> = new Array(palette.length);
  const props: Array<Readonly<Record<string, string>> | undefined> = new Array(
    palette.length,
  );
  const propsKeys: string[] = new Array(palette.length).fill("");

  for (let i = 1; i < palette.length; i++) {
    const entry = palette[i];
    if (entry === undefined || isAirId(entry.id)) continue;
    ids[i] = entry.id;
    layers[i] = getBlockRenderLayer(entry.id);
    const sourceProps = entry.props;
    if (sourceProps !== undefined && Object.keys(sourceProps).length > 0) {
      const copied = { ...sourceProps };
      props[i] = copied;
      propsKeys[i] = propsKey(copied);
    }
  }
  return { ids, layers, props, propsKeys };
}

/**
 * Builds a coordinate -> block info lookup for all non-air blocks in `scene`,
 * skipping palette index 0 and any palette entry whose id is air.
 */
export function buildVoxelLookup(scene: Scene): Map<string, VoxelBlockInfo> {
  const lookup = new Map<string, VoxelBlockInfo>();
  const meta = buildPaletteMeta(scene);
  const rawBlocks = scene.world.storage.blocks;

  for (let i = 0; i < rawBlocks.length; i++) {
    const tuple = rawBlocks[i];
    if (tuple === undefined) continue;
    const x = tuple[0];
    const y = tuple[1];
    const z = tuple[2];
    const paletteIndex = tuple[3];
    if (paletteIndex <= 0 || paletteIndex >= meta.ids.length) continue;
    const blockId = meta.ids[paletteIndex];
    if (blockId === undefined) continue;
    const layer = meta.layers[paletteIndex]!;
    const props = meta.props[paletteIndex];
    const info: VoxelBlockInfo =
      props !== undefined
        ? { pos: [x, y, z], blockId, props, layer }
        : { pos: [x, y, z], blockId, layer };
    lookup.set(voxelKey(x, y, z), info);
  }

  return lookup;
}

interface FaceDefinition {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly ux: number;
  readonly uy: number;
  readonly uz: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly tile: "side" | "top" | "bottom";
  readonly key: "px" | "nx" | "py" | "ny" | "pz" | "nz";
}

// Each face uses u x v = n so corners (0,0),(1,0),(1,1),(0,1) wind CCW from
// outside with UVs mapped bottom-left -> top-right.
const FACES: readonly FaceDefinition[] = [
  // +X
  {
    nx: 1,
    ny: 0,
    nz: 0,
    ux: 0,
    uy: 0,
    uz: -1,
    vx: 0,
    vy: 1,
    vz: 0,
    bx: 1,
    by: 0,
    bz: 1,
    tile: "side",
    key: "px",
  },
  // -X
  {
    nx: -1,
    ny: 0,
    nz: 0,
    ux: 0,
    uy: 0,
    uz: 1,
    vx: 0,
    vy: 1,
    vz: 0,
    bx: 0,
    by: 0,
    bz: 0,
    tile: "side",
    key: "nx",
  },
  // +Y
  {
    nx: 0,
    ny: 1,
    nz: 0,
    ux: 1,
    uy: 0,
    uz: 0,
    vx: 0,
    vy: 0,
    vz: -1,
    bx: 0,
    by: 1,
    bz: 1,
    tile: "top",
    key: "py",
  },
  // -Y
  {
    nx: 0,
    ny: -1,
    nz: 0,
    ux: 1,
    uy: 0,
    uz: 0,
    vx: 0,
    vy: 0,
    vz: 1,
    bx: 0,
    by: 0,
    bz: 0,
    tile: "bottom",
    key: "ny",
  },
  // +Z
  {
    nx: 0,
    ny: 0,
    nz: 1,
    ux: 1,
    uy: 0,
    uz: 0,
    vx: 0,
    vy: 1,
    vz: 0,
    bx: 0,
    by: 0,
    bz: 1,
    tile: "side",
    key: "pz",
  },
  // -Z
  {
    nx: 0,
    ny: 0,
    nz: -1,
    ux: -1,
    uy: 0,
    uz: 0,
    vx: 0,
    vy: 1,
    vz: 0,
    bx: 1,
    by: 0,
    bz: 0,
    tile: "side",
    key: "nz",
  },
];

const GRID_SIZE = VOXEL_CHUNK_SIZE + 2;
const GRID_STRIDE_Z = GRID_SIZE;
const GRID_STRIDE_Y = GRID_SIZE * GRID_SIZE;

interface FaceGrid {
  readonly offset: number;
  readonly uOffset: number;
  readonly vOffset: number;
}

const FACE_GRID: readonly FaceGrid[] = FACES.map((face) => ({
  offset: face.nx + face.nz * GRID_STRIDE_Z + face.ny * GRID_STRIDE_Y,
  uOffset: face.ux + face.uz * GRID_STRIDE_Z + face.uy * GRID_STRIDE_Y,
  vOffset: face.vx + face.vz * GRID_STRIDE_Z + face.vy * GRID_STRIDE_Y,
}));

const FACE_CORNERS: readonly [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

const LAYER_ORDER: readonly BlockRenderLayer[] = [
  "opaque",
  "cutout",
  "translucent",
  "emissive",
];

const LAYER_RANK: Readonly<Record<BlockRenderLayer, number>> = {
  opaque: 0,
  cutout: 1,
  translucent: 2,
  emissive: 3,
};

const HALF_TEXEL_U = 0.5 / BLOCK_ATLAS_WIDTH;
const HALF_TEXEL_V = 0.5 / BLOCK_ATLAS_HEIGHT;

interface TileUvBounds {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
}

function getTileUvBounds(tile: number): TileUvBounds {
  const maxTile = BLOCK_ATLAS_COLS * BLOCK_ATLAS_ROWS;
  const safeTile =
    Number.isInteger(tile) && tile >= 0 && tile < maxTile
      ? tile
      : FALLBACK_BLOCK_TILE_INDEX;
  const col = safeTile % BLOCK_ATLAS_COLS;
  const rowFromTop = Math.floor(safeTile / BLOCK_ATLAS_COLS);
  const row = BLOCK_ATLAS_ROWS - 1 - rowFromTop;
  return {
    minU: col / BLOCK_ATLAS_COLS + HALF_TEXEL_U,
    maxU: (col + 1) / BLOCK_ATLAS_COLS - HALF_TEXEL_U,
    minV: row / BLOCK_ATLAS_ROWS + HALF_TEXEL_V,
    maxV: (row + 1) / BLOCK_ATLAS_ROWS - HALF_TEXEL_V,
  };
}

function selectFaceTile(
  mapping: BlockTileMapping,
  kind: FaceDefinition["tile"],
): number {
  if (kind === "top") return mapping.top;
  if (kind === "bottom") return mapping.bottom;
  return mapping.side;
}

function selectBoxFaceTile(
  mapping: BlockTileMapping,
  box: ShapeBox,
  face: FaceDefinition,
): number {
  const override = box.tiles?.[face.key];
  if (override !== undefined) return override;
  return selectFaceTile(mapping, face.tile);
}

const UNIT_CUBE_MODEL: BlockShapeModel = {
  kind: "cube",
  boxes: [{ min: [0, 0, 0], max: [1, 1, 1] }],
  crossQuads: [],
  fullCube: true,
  frontFace: null,
};

const UNIT_MIN: readonly [number, number, number] = [0, 0, 0];
const UNIT_MAX: readonly [number, number, number] = [1, 1, 1];

/**
 * Maps a unit-cube face corner (s,t) in [0,1]^2 onto a (possibly partial)
 * box in local cell coordinates.
 */
function boxFaceCoordinate(
  min: number,
  max: number,
  fixed: number,
  base: number,
  u: number,
  v: number,
  s: number,
  t: number,
): number {
  if (fixed > 0) return max;
  if (fixed < 0) return min;
  return min + (base + s * u + t * v) * (max - min);
}

function isBoxFaceOnBoundary(box: ShapeBox, face: FaceDefinition): boolean {
  const eps = 1e-6;
  if (face.nx > 0) return box.max[0] >= 1 - eps;
  if (face.nx < 0) return box.min[0] <= eps;
  if (face.ny > 0) return box.max[1] >= 1 - eps;
  if (face.ny < 0) return box.min[1] <= eps;
  if (face.nz > 0) return box.max[2] >= 1 - eps;
  return box.min[2] <= eps;
}

function computeBlockTint(
  block: VoxelBlockInfo,
  biome: BiomePreset | null,
): [number, number, number] {
  let base: [number, number, number];
  if (hasBlockTexture(block.blockId)) {
    base = getBlockTextureTint(block.blockId, block.props);
  } else {
    const hex = getBlockColorHex(block.blockId, block.props);
    base = [
      ((hex >> 16) & 0xff) / 255,
      ((hex >> 8) & 0xff) / 255,
      (hex & 0xff) / 255,
    ];
  }
  if (biome !== null) {
    const biomeTint = getBlockBiomeTint(block.blockId, block.props, biome);
    if (biomeTint !== null) {
      return applyBiomeTintToColor(base, biomeTint);
    }
  }
  return base;
}



interface MeshBuilder {
  layer: BlockRenderLayer;
  positions: number[];
  normals: number[];
  uvs: number[];
  lights: number[];
  shades: number[];
  tints: number[];
  indices: number[];
  vertexCount: number;
  quadCount: number;
}

function createMeshBuilder(layer: BlockRenderLayer): MeshBuilder {
  return {
    layer,
    positions: [],
    normals: [],
    uvs: [],
    lights: [],
    shades: [],
    tints: [],
    indices: [],
    vertexCount: 0,
    quadCount: 0,
  };
}

interface FaceScratch {
  opaque: Uint8Array;
  sky: Uint8Array;
  block: Uint8Array;
  ao: number[];
  skyAvg: number[];
  blockAvg: number[];
  cachedSky: Uint8Array;
  cachedBlock: Uint8Array;
}

function createFaceScratch(): FaceScratch {
  const gridCells = GRID_SIZE * GRID_SIZE * GRID_SIZE;
  return {
    opaque: new Uint8Array(9),
    sky: new Uint8Array(9),
    block: new Uint8Array(9),
    ao: [0, 0, 0, 0],
    skyAvg: [0, 0, 0, 0],
    blockAvg: [0, 0, 0, 0],
    cachedSky: new Uint8Array(gridCells).fill(255),
    cachedBlock: new Uint8Array(gridCells).fill(255),
  };
}

function appendFace(
  builder: MeshBuilder,
  block: VoxelBlockInfo,
  x: number,
  y: number,
  z: number,
  face: FaceDefinition,
  faceGrid: FaceGrid,
  tile: number,
  box: ShapeBox | null,
  tint: readonly [number, number, number],
  opaqueCells: Uint8Array,
  outBase: number,
  lighting: WorldLighting,
  scratch: FaceScratch,
): void {
  void block;
  const uvBounds = getTileUvBounds(tile);
  const faceShade = getFaceDirectionalShade(face.nx, face.ny, face.nz);
  const outX = x + face.nx;
  const outY = y + face.ny;
  const outZ = z + face.nz;
  const opaqueGrid = scratch.opaque;
  const skyGrid = scratch.sky;
  const blockGrid = scratch.block;
  const aoValues = scratch.ao;
  const skyValues = scratch.skyAvg;
  const blockValues = scratch.blockAvg;
  const cachedSky = scratch.cachedSky;
  const cachedBlock = scratch.cachedBlock;

  // Sample the 3x3 layer of cells adjacent to this face once. Each vertex
  // corner's AO sides/corner and light average are subsets of these cells.
  for (let iu = -1; iu <= 1; iu++) {
    for (let iv = -1; iv <= 1; iv++) {
      const slot = (iu + 1) * 3 + (iv + 1);
      const cellIdx =
        outBase + iu * faceGrid.uOffset + iv * faceGrid.vOffset;
      const opaque = opaqueCells[cellIdx]!;
      opaqueGrid[slot] = opaque;
      if (opaque === 0 || slot === 4) {
        let sky = cachedSky[cellIdx]!;
        let blk = cachedBlock[cellIdx]!;
        if (sky === 255 || blk === 255) {
          const cx = outX + iu * face.ux + iv * face.vx;
          const cy = outY + iu * face.uy + iv * face.vy;
          const cz = outZ + iu * face.uz + iv * face.vz;
          sky = lighting.getSkyLight(cx, cy, cz);
          blk = lighting.getBlockLight(cx, cy, cz);
          cachedSky[cellIdx] = sky;
          cachedBlock[cellIdx] = blk;
        }
        skyGrid[slot] = sky;
        blockGrid[slot] = blk;
      } else {
        skyGrid[slot] = 0;
        blockGrid[slot] = 0;
      }
    }
  }

  for (let corner = 0; corner < 4; corner++) {
    const [s, t] = FACE_CORNERS[corner]!;
    const signU = s === 1 ? 1 : -1;
    const signV = t === 1 ? 1 : -1;
    const side1Slot = (signU + 1) * 3 + 1;
    const side2Slot = 3 + (signV + 1);
    const cornerSlot = (signU + 1) * 3 + (signV + 1);

    aoValues[corner] = computeVertexAO(
      opaqueGrid[side1Slot] === 1,
      opaqueGrid[side2Slot] === 1,
      opaqueGrid[cornerSlot] === 1,
    );

    let skySum = 0;
    let blockSum = 0;
    let count = 0;
    if (opaqueGrid[4] === 0) {
      skySum += skyGrid[4]!;
      blockSum += blockGrid[4]!;
      count++;
    }
    if (opaqueGrid[side1Slot] === 0) {
      skySum += skyGrid[side1Slot]!;
      blockSum += blockGrid[side1Slot]!;
      count++;
    }
    if (opaqueGrid[side2Slot] === 0) {
      skySum += skyGrid[side2Slot]!;
      blockSum += blockGrid[side2Slot]!;
      count++;
    }
    if (opaqueGrid[cornerSlot] === 0) {
      skySum += skyGrid[cornerSlot]!;
      blockSum += blockGrid[cornerSlot]!;
      count++;
    }
    if (count === 0) {
      skySum = skyGrid[4]!;
      blockSum = blockGrid[4]!;
      count = 1;
    }
    skyValues[corner] = skySum / count / 15;
    blockValues[corner] = blockSum / count / 15;
  }

  const vertexBase = builder.vertexCount;
  const boxMin = box !== null ? box.min : UNIT_MIN;
  const boxMax = box !== null ? box.max : UNIT_MAX;
  for (let corner = 0; corner < 4; corner++) {
    const [s, t] = FACE_CORNERS[corner]!;
    const px =
      x +
      boxFaceCoordinate(
        boxMin[0],
        boxMax[0],
        face.nx,
        face.bx,
        face.ux,
        face.vx,
        s,
        t,
      );
    const py =
      y +
      boxFaceCoordinate(
        boxMin[1],
        boxMax[1],
        face.ny,
        face.by,
        face.uy,
        face.vy,
        s,
        t,
      );
    const pz =
      z +
      boxFaceCoordinate(
        boxMin[2],
        boxMax[2],
        face.nz,
        face.bz,
        face.uz,
        face.vz,
        s,
        t,
      );
    const u = s === 1 ? uvBounds.maxU : uvBounds.minU;
    const v = t === 1 ? uvBounds.maxV : uvBounds.minV;
    const ao = aoValues[corner]!;
    const shade = faceShade * (0.55 + 0.15 * ao);

    builder.positions.push(px, py, pz);
    builder.normals.push(face.nx, face.ny, face.nz);
    builder.uvs.push(u, v);
    builder.lights.push(skyValues[corner]!, blockValues[corner]!);
    builder.shades.push(shade);
    builder.tints.push(tint[0], tint[1], tint[2]);
    builder.vertexCount++;
  }

  if (
    shouldFlipQuadDiagonal(
      aoValues[0]!,
      aoValues[1]!,
      aoValues[2]!,
      aoValues[3]!,
    )
  ) {
    builder.indices.push(
      vertexBase,
      vertexBase + 1,
      vertexBase + 3,
      vertexBase + 1,
      vertexBase + 2,
      vertexBase + 3,
    );
  } else {
    builder.indices.push(
      vertexBase,
      vertexBase + 1,
      vertexBase + 2,
      vertexBase,
      vertexBase + 2,
      vertexBase + 3,
    );
  }
  builder.quadCount++;
}

/**
 * Emits an internal partial-box face (a face that lies inside the block cell,
 * e.g. the top of a slab or a stair step). Samples the open neighbour cell in
 * the face's outward direction as well as the current cell light and treats
 * ambient occlusion as open.
 */
function appendInteriorBoxFace(
  builder: MeshBuilder,
  x: number,
  y: number,
  z: number,
  face: FaceDefinition,
  tile: number,
  box: ShapeBox,
  tint: readonly [number, number, number],
  lighting: WorldLighting,
): void {
  const uvBounds = getTileUvBounds(tile);
  const faceShade = getFaceDirectionalShade(face.nx, face.ny, face.nz);
  const nx = x + face.nx;
  const ny = y + face.ny;
  const nz = z + face.nz;
  let sky = lighting.getSkyLight(nx, ny, nz);
  let blk = lighting.getBlockLight(nx, ny, nz);
  const localSky = lighting.getSkyLight(x, y, z);
  const localBlk = lighting.getBlockLight(x, y, z);
  if (localSky > sky) sky = localSky;
  if (localBlk > blk) blk = localBlk;
  const skyLight = sky / 15;
  const blockLight = blk / 15;

  const vertexBase = builder.vertexCount;
  for (let corner = 0; corner < 4; corner++) {
    const [s, t] = FACE_CORNERS[corner]!;
    const px =
      x +
      boxFaceCoordinate(
        box.min[0],
        box.max[0],
        face.nx,
        face.bx,
        face.ux,
        face.vx,
        s,
        t,
      );
    const py =
      y +
      boxFaceCoordinate(
        box.min[1],
        box.max[1],
        face.ny,
        face.by,
        face.uy,
        face.vy,
        s,
        t,
      );
    const pz =
      z +
      boxFaceCoordinate(
        box.min[2],
        box.max[2],
        face.nz,
        face.bz,
        face.uz,
        face.vz,
        s,
        t,
      );
    const u = s === 1 ? uvBounds.maxU : uvBounds.minU;
    const v = t === 1 ? uvBounds.maxV : uvBounds.minV;
    builder.positions.push(px, py, pz);
    builder.normals.push(face.nx, face.ny, face.nz);
    builder.uvs.push(u, v);
    builder.lights.push(skyLight, blockLight);
    builder.shades.push(faceShade);
    builder.tints.push(tint[0], tint[1], tint[2]);
    builder.vertexCount++;
  }

  builder.indices.push(
    vertexBase,
    vertexBase + 1,
    vertexBase + 2,
    vertexBase,
    vertexBase + 2,
    vertexBase + 3,
  );
  builder.quadCount++;
}

/**
 * Emits a double-sided cutout cross quad (plants, saplings, flowers) using the
 * current cell's full sky/block light and a directional face shade.
 */
function appendCrossQuad(
  builder: MeshBuilder,
  x: number,
  y: number,
  z: number,
  quad: ShapeCrossQuad,
  baseSideTile: number,
  tint: readonly [number, number, number],
  lighting: WorldLighting,
): void {
  const tile = quad.tile ?? baseSideTile;
  const uvBounds = getTileUvBounds(tile);
  const skyLight = lighting.getSkyLight(x, y, z) / 15;
  const blockLight = lighting.getBlockLight(x, y, z) / 15;
  const shade = getFaceDirectionalShade(
    quad.normal[0],
    quad.normal[1],
    quad.normal[2],
  );
  const uvCorners: readonly [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const vertexBase = builder.vertexCount;
  for (let corner = 0; corner < 4; corner++) {
    const point = quad.corners[corner]!;
    const [uc, vc] = uvCorners[corner]!;
    builder.positions.push(x + point[0], y + point[1], z + point[2]);
    builder.normals.push(quad.normal[0], quad.normal[1], quad.normal[2]);
    builder.uvs.push(
      uc === 1 ? uvBounds.maxU : uvBounds.minU,
      vc === 1 ? uvBounds.maxV : uvBounds.minV,
    );
    builder.lights.push(skyLight, blockLight);
    builder.shades.push(shade);
    builder.tints.push(tint[0], tint[1], tint[2]);
    builder.vertexCount++;
  }
  builder.indices.push(
    vertexBase,
    vertexBase + 1,
    vertexBase + 2,
    vertexBase,
    vertexBase + 2,
    vertexBase + 3,
  );
  builder.quadCount++;
}

function finalizeChunkMesh(
  builder: MeshBuilder,
  chunkKey: string,
  chunk: [number, number, number],
): ChunkMeshData {
  return {
    chunkKey,
    chunk: [chunk[0], chunk[1], chunk[2]],
    layer: builder.layer,
    positions: Float32Array.from(builder.positions),
    normals: Float32Array.from(builder.normals),
    uvs: Float32Array.from(builder.uvs),
    lights: Float32Array.from(builder.lights),
    shades: Float32Array.from(builder.shades),
    tints: Float32Array.from(builder.tints),
    indices: Uint32Array.from(builder.indices),
    vertexCount: builder.vertexCount,
    triangleCount: builder.quadCount * 2,
    quadCount: builder.quadCount,
  };
}

function buildChunkLayerMeshes(
  blocks: readonly VoxelBlockInfo[],
  chunk: [number, number, number],
  lookup: ReadonlyMap<string, VoxelBlockInfo>,
  lighting: WorldLighting,
  biome: BiomePreset | null,
): ChunkMeshData[] {
  const chunkKey = voxelKey(chunk[0], chunk[1], chunk[2]);
  const builders = new Map<BlockRenderLayer, MeshBuilder>();
  const faceScratch = createFaceScratch();

  // Dense padded (18^3) occupancy grid for this chunk: local 0..15 maps to
  // grid 1..16, and the border holds neighboring chunk/air cells. This avoids
  // allocating string keys for every face/AO/light sample.
  const originX = chunk[0] * VOXEL_CHUNK_SIZE;
  const originY = chunk[1] * VOXEL_CHUNK_SIZE;
  const originZ = chunk[2] * VOXEL_CHUNK_SIZE;
  const grid: (VoxelBlockInfo | undefined)[] = new Array(
    GRID_SIZE * GRID_SIZE * GRID_SIZE,
  );
  const opaqueCells = new Uint8Array(GRID_SIZE * GRID_SIZE * GRID_SIZE);

  for (const block of blocks) {
    const gx = block.pos[0] - originX + 1;
    const gy = block.pos[1] - originY + 1;
    const gz = block.pos[2] - originZ + 1;
    const idx = gx + gz * GRID_STRIDE_Z + gy * GRID_STRIDE_Y;
    grid[idx] = block;
    opaqueCells[idx] =
      block.layer === "opaque" || block.layer === "emissive" ? 1 : 0;
  }
  for (let gy = 0; gy < GRID_SIZE; gy++) {
    for (let gz = 0; gz < GRID_SIZE; gz++) {
      for (let gx = 0; gx < GRID_SIZE; gx++) {
        if (
          gx > 0 &&
          gx < GRID_SIZE - 1 &&
          gy > 0 &&
          gy < GRID_SIZE - 1 &&
          gz > 0 &&
          gz < GRID_SIZE - 1
        ) {
          continue;
        }
        const idx = gx + gz * GRID_STRIDE_Z + gy * GRID_STRIDE_Y;
        const info = lookup.get(
          voxelKey(originX + gx - 1, originY + gy - 1, originZ + gz - 1),
        );
        grid[idx] = info;
        opaqueCells[idx] =
          info !== undefined &&
          (info.layer === "opaque" || info.layer === "emissive")
            ? 1
            : 0;
      }
    }
  }

  for (const block of blocks) {
    const x = block.pos[0];
    const y = block.pos[1];
    const z = block.pos[2];
    const baseIdx =
      x -
      originX +
      1 +
      (z - originZ + 1) * GRID_STRIDE_Z +
      (y - originY + 1) * GRID_STRIDE_Y;
    const blockNonOpaque =
      block.layer === "cutout" || block.layer === "translucent";
    let tileMapping: BlockTileMapping | null = null;
    let tint: [number, number, number] | null = null;

    const shape: BlockShapeModel = isShapeBlock(block.blockId)
      ? getBlockShapeModel(block.blockId, block.props, (dx, dy, dz) => {
          const info = lookup.get(voxelKey(x + dx, y + dy, z + dz));
          return info === undefined
            ? undefined
            : { blockId: info.blockId, props: info.props };
        })
      : UNIT_CUBE_MODEL;

    // Cross plants (two intersecting quads) need the double-sided cutout
    // material even when their block layer is classified as opaque.
    const builderLayer: BlockRenderLayer =
      shape.kind === "cross" ? "cutout" : block.layer;
    const getBuilder = (): MeshBuilder => {
      let builder = builders.get(builderLayer);
      if (builder === undefined) {
        builder = createMeshBuilder(builderLayer);
        builders.set(builderLayer, builder);
      }
      return builder;
    };

    const isFullCube = shape.fullCube && shape.boxes.length === 1;
    if (isFullCube) {
      const box = shape.boxes[0]!;
      for (let fi = 0; fi < FACES.length; fi++) {
        const face = FACES[fi]!;
        const faceGrid = FACE_GRID[fi]!;
        const outIdx = baseIdx + faceGrid.offset;
        if (opaqueCells[outIdx] === 1) continue;
        if (blockNonOpaque) {
          const neighbor = grid[outIdx];
          if (neighbor !== undefined) {
            const neighborNonOpaque =
              neighbor.layer === "cutout" || neighbor.layer === "translucent";
            if (
              neighborNonOpaque &&
              block.blockId === neighbor.blockId &&
              propsKey(block.props) === propsKey(neighbor.props)
            ) {
              continue;
            }
          }
        }
        if (tileMapping === null) {
          tileMapping = getBlockTileMapping(block.blockId);
        }
        if (tint === null) tint = computeBlockTint(block, biome);
        appendFace(
          getBuilder(),
          block,
          x,
          y,
          z,
          face,
          faceGrid,
          selectBoxFaceTile(tileMapping, box, face),
          null,
          tint,
          opaqueCells,
          outIdx,
          lighting,
          faceScratch,
        );
      }
      continue;
    }

    for (let bi = 0; bi < shape.boxes.length; bi++) {
      const box = shape.boxes[bi]!;
      for (let fi = 0; fi < FACES.length; fi++) {
        const face = FACES[fi]!;
        const faceGrid = FACE_GRID[fi]!;
        const outIdx = baseIdx + faceGrid.offset;
        const onBoundary = isBoxFaceOnBoundary(box, face);
        if (onBoundary && blockNonOpaque) {
          const neighbor = grid[outIdx];
          if (neighbor !== undefined) {
            const neighborNonOpaque =
              neighbor.layer === "cutout" || neighbor.layer === "translucent";
            if (
              neighborNonOpaque &&
              block.blockId === neighbor.blockId &&
              propsKey(block.props) === propsKey(neighbor.props)
            ) {
              continue;
            }
          }
        }
        if (tileMapping === null) {
          tileMapping = getBlockTileMapping(block.blockId);
        }
        if (tint === null) tint = computeBlockTint(block, biome);
        const tile = selectBoxFaceTile(tileMapping, box, face);
        const builder = getBuilder();
        if (onBoundary) {
          appendFace(
            builder,
            block,
            x,
            y,
            z,
            face,
            faceGrid,
            tile,
            box,
            tint,
            opaqueCells,
            outIdx,
            lighting,
            faceScratch,
          );
        } else {
          appendInteriorBoxFace(
            builder,
            x,
            y,
            z,
            face,
            tile,
            box,
            tint,
            lighting,
          );
        }
      }
    }

    if (shape.crossQuads.length > 0) {
      if (tint === null) tint = computeBlockTint(block, biome);
      if (tileMapping === null) {
        tileMapping = getBlockTileMapping(block.blockId);
      }
      const builder = getBuilder();
      for (let qi = 0; qi < shape.crossQuads.length; qi++) {
        appendCrossQuad(
          builder,
          x,
          y,
          z,
          shape.crossQuads[qi]!,
          tileMapping.side,
          tint,
          lighting,
        );
      }
    }
  }

  const meshes: ChunkMeshData[] = [];
  for (const layer of LAYER_ORDER) {
    const builder = builders.get(layer);
    if (builder !== undefined && builder.quadCount > 0) {
      meshes.push(finalizeChunkMesh(builder, chunkKey, chunk));
    }
  }
  return meshes;
}

interface ChunkState {
  chunk: [number, number, number];
  meshes: Map<BlockRenderLayer, ChunkMeshData>;
}

function compareBlocks(a: VoxelBlockInfo, b: VoxelBlockInfo): number {
  return (
    a.pos[0] - b.pos[0] || a.pos[1] - b.pos[1] || a.pos[2] - b.pos[2]
  );
}

function chunkCoordsOf(x: number, y: number, z: number): [number, number, number] {
  return [
    Math.floor(x / VOXEL_CHUNK_SIZE),
    Math.floor(y / VOXEL_CHUNK_SIZE),
    Math.floor(z / VOXEL_CHUNK_SIZE),
  ];
}

interface GroupedChunk {
  chunk: [number, number, number];
  blocks: VoxelBlockInfo[];
}

type GroupedChunks = Map<string, GroupedChunk>;

function groupBlocksByChunk(
  lookup: ReadonlyMap<string, VoxelBlockInfo>,
): GroupedChunks {
  const grouped: GroupedChunks = new Map();
  for (const block of lookup.values()) {
    const chunk = chunkCoordsOf(block.pos[0], block.pos[1], block.pos[2]);
    const key = voxelKey(chunk[0], chunk[1], chunk[2]);
    let entry = grouped.get(key);
    if (entry === undefined) {
      entry = { chunk, blocks: [] };
      grouped.set(key, entry);
    }
    entry.blocks.push(block);
  }
  return grouped;
}

function parseChunkKey(key: string): [number, number, number] {
  const parts = key.split(",");
  return [
    Number(parts[0] ?? 0),
    Number(parts[1] ?? 0),
    Number(parts[2] ?? 0),
  ];
}

function compareChunkCoords(
  a: [number, number, number],
  b: [number, number, number],
): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function compareChunkKeys(a: string, b: string): number {
  const pa = a.split(",");
  const pb = b.split(",");
  const ax = Number(pa[0] ?? 0);
  const ay = Number(pa[1] ?? 0);
  const az = Number(pa[2] ?? 0);
  const bx = Number(pb[0] ?? 0);
  const by = Number(pb[1] ?? 0);
  const bz = Number(pb[2] ?? 0);
  return ax - bx || ay - by || az - bz;
}

function sortedChunkStates(
  states: Map<string, ChunkState>,
): ChunkState[] {
  return [...states.values()].sort((a, b) =>
    compareChunkCoords(a.chunk, b.chunk),
  );
}

function flattenChunkStates(
  states: Map<string, ChunkState>,
  lighting: WorldLighting,
  blockCount: number,
): VoxelMeshResult {
  const chunks: ChunkMeshData[] = [];
  let totalTriangles = 0;
  let totalQuads = 0;
  for (const state of sortedChunkStates(states)) {
    const layers = [...state.meshes.values()].sort(
      (a, b) => LAYER_RANK[a.layer] - LAYER_RANK[b.layer],
    );
    for (const mesh of layers) {
      chunks.push(mesh);
      totalTriangles += mesh.triangleCount;
      totalQuads += mesh.quadCount;
    }
  }
  return { chunks, totalTriangles, totalQuads, blockCount, lighting };
}

function buildChunkStates(
  grouped: GroupedChunks,
  lookup: ReadonlyMap<string, VoxelBlockInfo>,
  blockCount: number,
  lighting: WorldLighting,
  biome: BiomePreset | null,
): {
  states: Map<string, ChunkState>;
  result: VoxelMeshResult;
} {
  const states = new Map<string, ChunkState>();
  for (const [key, entry] of grouped) {
    const blocks = entry.blocks;
    blocks.sort(compareBlocks);
    const meshes = buildChunkLayerMeshes(
      blocks,
      entry.chunk,
      lookup,
      lighting,
      biome,
    );
    if (meshes.length > 0) {
      const map = new Map<BlockRenderLayer, ChunkMeshData>();
      for (const mesh of meshes) {
        map.set(mesh.layer, mesh);
      }
      states.set(key, { chunk: entry.chunk, meshes: map });
    }
  }
  const result = flattenChunkStates(states, lighting, blockCount);
  return { states, result };
}

/**
 * Builds deterministic chunked voxel geometry (one ChunkMeshData per non-empty
 * chunk + render layer) for the given scene.
 */
export function buildChunkedVoxelMesh(
  scene: Scene,
  lighting?: WorldLighting,
  biome?: BiomePreset | null,
): VoxelMeshResult {
  const lookup = buildVoxelLookup(scene);
  const resolvedLighting = lighting ?? computeWorldLighting(scene);
  const grouped = groupBlocksByChunk(lookup);
  return buildChunkStates(
    grouped,
    lookup,
    lookup.size,
    resolvedLighting,
    biome ?? null,
  ).result;
}

const AIR_LIGHT_SIGNATURE = getVoxelLightingSignature("minecraft:air");

function buildPaletteSignature(meta: PaletteMeta): string[] {
  const signature: string[] = new Array(meta.ids.length).fill("");
  for (let i = 1; i < meta.ids.length; i++) {
    const id = meta.ids[i];
    if (id === undefined) continue;
    signature[i] = `${id}\u0000${meta.propsKeys[i]}\u0000${meta.layers[i]}`;
  }
  return signature;
}

/**
 * Existing palette entries must be stable for incremental updates. Appending
 * new palette entries is allowed; truncating or changing an existing entry
 * (id/props/layer) forces a full rebuild.
 */
function palettePrefixChanged(
  previous: readonly string[],
  next: readonly string[],
): boolean {
  if (next.length < previous.length) return true;
  for (let i = 1; i < previous.length; i++) {
    if (previous[i] !== next[i]) return true;
  }
  return false;
}

function compareSparseBlocks(a: SparseBlock, b: SparseBlock): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * Collects valid non-air blocks in strictly ascending (x,y,z) order. Scenes
 * that are already sorted (the common case) are scanned in place; unsorted or
 * duplicate-coordinate scenes are sorted/deduplicated (last wins) first.
 */
function collectSortedValidBlocks(
  scene: Scene,
  meta: PaletteMeta,
): SparseBlock[] {
  const raw = scene.world.storage.blocks;
  const paletteSize = meta.ids.length;
  let sortedUnique = true;
  let hasLast = false;
  let lastX = 0;
  let lastY = 0;
  let lastZ = 0;

  for (let i = 0; i < raw.length; i++) {
    const tuple = raw[i];
    if (tuple === undefined) {
      sortedUnique = false;
      continue;
    }
    const paletteIndex = tuple[3];
    if (
      paletteIndex <= 0 ||
      paletteIndex >= paletteSize ||
      meta.ids[paletteIndex] === undefined
    ) {
      sortedUnique = false;
      continue;
    }
    const x = tuple[0];
    const y = tuple[1];
    const z = tuple[2];
    if (hasLast) {
      if (
        x < lastX ||
        (x === lastX && (y < lastY || (y === lastY && z <= lastZ)))
      ) {
        sortedUnique = false;
      }
    }
    lastX = x;
    lastY = y;
    lastZ = z;
    hasLast = true;
  }
  if (sortedUnique) return raw;

  const blocks: SparseBlock[] = [];
  for (let i = 0; i < raw.length; i++) {
    const tuple = raw[i];
    if (tuple === undefined) continue;
    const paletteIndex = tuple[3];
    if (paletteIndex <= 0 || paletteIndex >= paletteSize) continue;
    if (meta.ids[paletteIndex] === undefined) continue;
    blocks.push(tuple);
  }
  {
    blocks.sort(compareSparseBlocks);
    let write = 0;
    for (let read = 0; read < blocks.length; read++) {
      const current = blocks[read]!;
      if (write > 0) {
        const previous = blocks[write - 1]!;
        if (
          previous[0] === current[0] &&
          previous[1] === current[1] &&
          previous[2] === current[2]
        ) {
          blocks[write - 1] = current;
          continue;
        }
      }
      blocks[write++] = current;
    }
    blocks.length = write;
  }
  return blocks;
}

function makeBlockInfo(tuple: SparseBlock, meta: PaletteMeta): VoxelBlockInfo {
  const paletteIndex = tuple[3];
  const blockId = meta.ids[paletteIndex]!;
  const layer = meta.layers[paletteIndex]!;
  const props = meta.props[paletteIndex];
  return props !== undefined
    ? { pos: [tuple[0], tuple[1], tuple[2]], blockId, props, layer }
    : { pos: [tuple[0], tuple[1], tuple[2]], blockId, layer };
}

function buildLookupFromSortedBlocks(
  blocks: readonly SparseBlock[],
  meta: PaletteMeta,
): Map<string, VoxelBlockInfo> {
  const lookup = new Map<string, VoxelBlockInfo>();
  for (const tuple of blocks) {
    lookup.set(
      voxelKey(tuple[0], tuple[1], tuple[2]),
      makeBlockInfo(tuple, meta),
    );
  }
  return lookup;
}

function lowerBoundBlock(
  blocks: readonly VoxelBlockInfo[],
  x: number,
  y: number,
  z: number,
): number {
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const block = blocks[mid]!;
    const cmp =
      block.pos[0] - x || block.pos[1] - y || block.pos[2] - z;
    if (cmp < 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}


function markDirtyForBlock(
  dirty: Map<string, [number, number, number]>,
  x: number,
  y: number,
  z: number,
): void {
  const [cx, cy, cz] = chunkCoordsOf(x, y, z);
  const mark = (ax: number, ay: number, az: number): void => {
    dirty.set(voxelKey(ax, ay, az), [ax, ay, az]);
  };
  mark(cx, cy, cz);
  const lx = x - cx * VOXEL_CHUNK_SIZE;
  const ly = y - cy * VOXEL_CHUNK_SIZE;
  const lz = z - cz * VOXEL_CHUNK_SIZE;
  if (lx === 0) mark(cx - 1, cy, cz);
  if (lx === VOXEL_CHUNK_SIZE - 1) mark(cx + 1, cy, cz);
  if (ly === 0) mark(cx, cy - 1, cz);
  if (ly === VOXEL_CHUNK_SIZE - 1) mark(cx, cy + 1, cz);
  if (lz === 0) mark(cx, cy, cz - 1);
  if (lz === VOXEL_CHUNK_SIZE - 1) mark(cx, cy, cz + 1);
}

/**
 * Stateful mesher that supports incremental chunk rebuilds when a scene's
 * blocks change. Untouched ChunkMeshData objects keep their identity.
 */
export class VoxelWorldMesher {
  private lookup: Map<string, VoxelBlockInfo>;
  private paletteSignature: string[];
  private chunkBlocks: GroupedChunks;
  private chunkStates: Map<string, ChunkState>;
  private result: VoxelMeshResult;
  private prevCount = 0;
  private prevX = new Float64Array(0);
  private prevY = new Float64Array(0);
  private prevZ = new Float64Array(0);
  private prevPalette = new Int32Array(0);
  private biome: BiomePreset | null;

  constructor(scene: Scene, biome: BiomePreset | null = null) {
    this.biome = biome;
    this.lookup = buildVoxelLookup(scene);
    const meta = buildPaletteMeta(scene);
    this.paletteSignature = buildPaletteSignature(meta);
    this.storePreviousBlocks(collectSortedValidBlocks(scene, meta));
    // buildChunkStates sorts the block lists in place, so the grouped map is
    // already in the canonical order for later incremental patches.
    this.chunkBlocks = groupBlocksByChunk(this.lookup);
    const lighting = computeWorldLighting(scene);
    const built = buildChunkStates(
      this.chunkBlocks,
      this.lookup,
      this.lookup.size,
      lighting,
      this.biome,
    );
    this.chunkStates = built.states;
    this.result = built.result;
  }

  public getResult(): VoxelMeshResult {
    return this.result;
  }

  public getBiome(): BiomePreset | null {
    return this.biome;
  }

  /**
   * Changes the active biome tint preset and rebuilds every chunk mesh so all
   * tinted vertex colors reflect the new biome. Unchanged biome is a no-op.
   */
  public setBiome(biome: BiomePreset | null): VoxelMeshResult {
    if (biome === this.biome) {
      return this.result;
    }
    this.biome = biome;
    const lighting = this.result.lighting;
    const built = buildChunkStates(
      this.chunkBlocks,
      this.lookup,
      this.lookup.size,
      lighting,
      biome,
    );
    this.chunkStates = built.states;
    this.result = built.result;
    return this.result;
  }

  private storePreviousBlocks(blocks: readonly SparseBlock[]): void {
    const count = blocks.length;
    if (this.prevX.length !== count) {
      this.prevX = new Float64Array(count);
      this.prevY = new Float64Array(count);
      this.prevZ = new Float64Array(count);
      this.prevPalette = new Int32Array(count);
    }
    this.prevCount = count;
    for (let i = 0; i < count; i++) {
      const tuple = blocks[i]!;
      this.prevX[i] = tuple[0];
      this.prevY[i] = tuple[1];
      this.prevZ[i] = tuple[2];
      this.prevPalette[i] = tuple[3];
    }
  }

  private applyFullRebuild(
    lookup: Map<string, VoxelBlockInfo>,
    chunkBlocks: GroupedChunks,
    nextBlocks: readonly SparseBlock[],
    nextPaletteSignature: string[],
    lighting: WorldLighting,
  ): VoxelSceneUpdate {
    this.storePreviousBlocks(nextBlocks);
    this.paletteSignature = nextPaletteSignature;
    this.lookup = lookup;
    this.chunkBlocks = chunkBlocks;
    const built = buildChunkStates(
      chunkBlocks,
      lookup,
      lookup.size,
      lighting,
      this.biome,
    );
    this.chunkStates = built.states;
    this.result = built.result;
    const rebuiltChunkKeys = sortedChunkStates(built.states).map((state) =>
      voxelKey(state.chunk[0], state.chunk[1], state.chunk[2]),
    );
    return {
      fullRebuild: true,
      rebuiltChunkKeys: rebuiltChunkKeys.sort(compareChunkKeys),
      result: this.result,
    };
  }

  public updateScene(scene: Scene): VoxelSceneUpdate {
    const meta = buildPaletteMeta(scene);
    const nextPaletteSignature = buildPaletteSignature(meta);
    const nextBlocks = collectSortedValidBlocks(scene, meta);

    if (palettePrefixChanged(this.paletteSignature, nextPaletteSignature)) {
      const lookup = buildLookupFromSortedBlocks(nextBlocks, meta);
      const chunkBlocks = groupBlocksByChunk(lookup);
      const lighting = computeWorldLighting(scene);
      return this.applyFullRebuild(
        lookup,
        chunkBlocks,
        nextBlocks,
        nextPaletteSignature,
        lighting,
      );
    }

    const lookup = this.lookup;
    const lightSignatures: string[] = new Array(meta.ids.length).fill(
      AIR_LIGHT_SIGNATURE,
    );
    for (let i = 1; i < meta.ids.length; i++) {
      const id = meta.ids[i];
      if (id !== undefined) {
        lightSignatures[i] = getVoxelLightingSignature(id, meta.props[i]);
      }
    }

    interface BlockChange {
      x: number;
      y: number;
      z: number;
      nextInfo: VoxelBlockInfo | null;
      oldInfo: VoxelBlockInfo | null;
    }

    const dirty = new Map<string, [number, number, number]>();
    const changes = new Map<string, BlockChange[]>();
    const recordChange = (
      x: number,
      y: number,
      z: number,
      nextInfo: VoxelBlockInfo | null,
      oldInfo: VoxelBlockInfo | null,
    ): void => {
      markDirtyForBlock(dirty, x, y, z);
      const [cx, cy, cz] = chunkCoordsOf(x, y, z);
      const chunkKey = voxelKey(cx, cy, cz);
      let list = changes.get(chunkKey);
      if (list === undefined) {
        list = [];
        changes.set(chunkKey, list);
      }
      list.push({ x, y, z, nextInfo, oldInfo });
    };

    // Two-pointer diff of previous/next sorted block coordinates. Only
    // changed coordinates touch the lookup map (delete/set by string key).
    const prevX = this.prevX;
    const prevY = this.prevY;
    const prevZ = this.prevZ;
    const prevPalette = this.prevPalette;
    const prevCount = this.prevCount;
    const nextCount = nextBlocks.length;
    let prevIndex = 0;
    let nextIndex = 0;
    let lightingChanged = false;

    const applySameCoordReplacement = (
      px: number,
      py: number,
      pz: number,
      nextTuple: SparseBlock,
    ): void => {
      const paletteIndex = nextTuple[3];
      const key = voxelKey(px, py, pz);
      const oldInfo = lookup.get(key);
      const newInfo = makeBlockInfo(nextTuple, meta);
      const sameVisual =
        oldInfo !== undefined &&
        oldInfo.blockId === newInfo.blockId &&
        oldInfo.layer === newInfo.layer &&
        propsKey(oldInfo.props) === meta.propsKeys[paletteIndex];
      if (!sameVisual) {
        const oldSignature =
          oldInfo !== undefined
            ? getVoxelLightingSignature(oldInfo.blockId, oldInfo.props)
            : AIR_LIGHT_SIGNATURE;
        const newSignature = lightSignatures[paletteIndex]!;
        lookup.set(key, newInfo);
        recordChange(px, py, pz, newInfo, oldInfo ?? null);
        if (oldSignature !== newSignature) lightingChanged = true;
      }
    };

    // Fast path for the common sorted scene: align matching coordinates from
    // both sorted lists with cheap inline comparisons before the two-pointer
    // resynchronization loop handles inserts/removes.
    const commonLimit = prevCount < nextCount ? prevCount : nextCount;
    for (; prevIndex < commonLimit; prevIndex++, nextIndex++) {
      const tuple = nextBlocks[prevIndex]!;
      if (
        prevX[prevIndex] !== tuple[0] ||
        prevY[prevIndex] !== tuple[1] ||
        prevZ[prevIndex] !== tuple[2]
      ) {
        break;
      }
      if (prevPalette[prevIndex] !== tuple[3]) {
        applySameCoordReplacement(tuple[0], tuple[1], tuple[2], tuple);
      }
    }

    while (prevIndex < prevCount || nextIndex < nextCount) {
      if (nextIndex >= nextCount) {
        const x = prevX[prevIndex]!;
        const y = prevY[prevIndex]!;
        const z = prevZ[prevIndex]!;
        const key = voxelKey(x, y, z);
        const oldInfo = lookup.get(key);
        lookup.delete(key);
        if (
          oldInfo !== undefined &&
          getVoxelLightingSignature(oldInfo.blockId, oldInfo.props) !==
            AIR_LIGHT_SIGNATURE
        ) {
          lightingChanged = true;
        }
        recordChange(x, y, z, null, oldInfo ?? null);
        prevIndex++;
        continue;
      }
      if (prevIndex >= prevCount) {
        const tuple = nextBlocks[nextIndex]!;
        const paletteIndex = tuple[3];
        const info = makeBlockInfo(tuple, meta);
        lookup.set(voxelKey(tuple[0], tuple[1], tuple[2]), info);
        if (lightSignatures[paletteIndex] !== AIR_LIGHT_SIGNATURE) {
          lightingChanged = true;
        }
        recordChange(tuple[0], tuple[1], tuple[2], info, null);
        nextIndex++;
        continue;
      }

      const px = prevX[prevIndex]!;
      const py = prevY[prevIndex]!;
      const pz = prevZ[prevIndex]!;
      const nextTuple = nextBlocks[nextIndex]!;
      const cmp = px - nextTuple[0] || py - nextTuple[1] || pz - nextTuple[2];

      if (cmp < 0) {
        const key = voxelKey(px, py, pz);
        const oldInfo = lookup.get(key);
        lookup.delete(key);
        if (
          oldInfo !== undefined &&
          getVoxelLightingSignature(oldInfo.blockId, oldInfo.props) !==
            AIR_LIGHT_SIGNATURE
        ) {
          lightingChanged = true;
        }
        recordChange(px, py, pz, null, oldInfo ?? null);
        prevIndex++;
      } else if (cmp > 0) {
        const paletteIndex = nextTuple[3];
        const info = makeBlockInfo(nextTuple, meta);
        lookup.set(voxelKey(nextTuple[0], nextTuple[1], nextTuple[2]), info);
        if (lightSignatures[paletteIndex] !== AIR_LIGHT_SIGNATURE) {
          lightingChanged = true;
        }
        recordChange(nextTuple[0], nextTuple[1], nextTuple[2], info, null);
        nextIndex++;
      } else {
        if (prevPalette[prevIndex] !== nextTuple[3]) {
          applySameCoordReplacement(px, py, pz, nextTuple);
        }
        prevIndex++;
        nextIndex++;
      }
    }

    if (dirty.size === 0) {
      this.lookup = lookup;
      this.paletteSignature = nextPaletteSignature;
      this.storePreviousBlocks(nextBlocks);
      return { fullRebuild: false, rebuiltChunkKeys: [], result: this.result };
    }

    // Patch cached chunk block lists in place (sorted invariant maintained).
    const chunkBlocks = this.chunkBlocks;
    for (const [chunkKey, changeList] of changes) {
      const entry = chunkBlocks.get(chunkKey);
      if (entry === undefined) {
        const blocks: VoxelBlockInfo[] = [];
        for (const change of changeList) {
          if (change.nextInfo !== null) blocks.push(change.nextInfo);
        }
        if (blocks.length > 0) {
          if (blocks.length > 1) blocks.sort(compareBlocks);
          chunkBlocks.set(chunkKey, { chunk: parseChunkKey(chunkKey), blocks });
        }
        continue;
      }
      const blocks = entry.blocks;
      for (const change of changeList) {
        const idx = lowerBoundBlock(blocks, change.x, change.y, change.z);
        const existing = blocks[idx];
        const matches =
          existing !== undefined &&
          existing.pos[0] === change.x &&
          existing.pos[1] === change.y &&
          existing.pos[2] === change.z;
        if (matches) {
          if (change.nextInfo === null) {
            blocks.splice(idx, 1);
          } else {
            blocks[idx] = change.nextInfo;
          }
        } else if (change.nextInfo !== null) {
          blocks.splice(idx, 0, change.nextInfo);
        }
      }
      if (blocks.length === 0) chunkBlocks.delete(chunkKey);
    }

    // A single opaque->opaque replacement that is fully surrounded by opaque
    // blocks has no visible faces and cannot affect neighbor culling/AO/light.
    // If lighting is unchanged too, every chunk mesh stays byte-identical.
    if (!lightingChanged) {
      let totalChanges = 0;
      let singleChange: BlockChange | null = null;
      for (const list of changes.values()) {
        totalChanges += list.length;
        if (list.length === 1) singleChange = list[0]!;
      }
      if (totalChanges === 1 && singleChange !== null) {
        const oldInfo = singleChange.oldInfo;
        const nextInfo = singleChange.nextInfo;
        if (
          oldInfo !== null &&
          nextInfo !== null &&
          isOpaqueRenderLayer(oldInfo.layer) &&
          isOpaqueRenderLayer(nextInfo.layer)
        ) {
          let fullyOccluded = true;
          for (const face of FACES) {
            const neighbor = lookup.get(
              voxelKey(
                singleChange.x + face.nx,
                singleChange.y + face.ny,
                singleChange.z + face.nz,
              ),
            );
            if (
              neighbor === undefined ||
              !isOpaqueRenderLayer(neighbor.layer)
            ) {
              fullyOccluded = false;
              break;
            }
          }
          if (fullyOccluded) {
            this.lookup = lookup;
            this.paletteSignature = nextPaletteSignature;
            this.storePreviousBlocks(nextBlocks);
            this.chunkBlocks = chunkBlocks;
            return {
              fullRebuild: false,
              rebuiltChunkKeys: [...dirty.keys()].sort(compareChunkKeys),
              result: this.result,
            };
          }
        }
      }
    }

    const totalChunks = chunkBlocks.size;
    const lighting = lightingChanged
      ? computeWorldLighting(scene)
      : this.result.lighting;
    if (dirty.size > totalChunks * 0.25) {
      return this.applyFullRebuild(
        lookup,
        chunkBlocks,
        nextBlocks,
        nextPaletteSignature,
        lighting,
      );
    }

    // Incremental path: rebuild only dirty chunks, reusing untouched meshes.
    const nextStates = new Map(this.chunkStates);
    for (const [key, chunk] of dirty) {
      const entry = chunkBlocks.get(key);
      if (entry === undefined) {
        nextStates.delete(key);
        continue;
      }
      const meshes = buildChunkLayerMeshes(
        entry.blocks,
        chunk,
        lookup,
        lighting,
        this.biome,
      );
      if (meshes.length === 0) {
        nextStates.delete(key);
      } else {
        const map = new Map<BlockRenderLayer, ChunkMeshData>();
        for (const mesh of meshes) {
          map.set(mesh.layer, mesh);
        }
        nextStates.set(key, { chunk, meshes: map });
      }
    }

    this.lookup = lookup;
    this.paletteSignature = nextPaletteSignature;
    this.storePreviousBlocks(nextBlocks);
    this.chunkBlocks = chunkBlocks;
    this.chunkStates = nextStates;
    this.result = flattenChunkStates(nextStates, lighting, lookup.size);

    const rebuiltChunkKeys = [...dirty.keys()].sort(compareChunkKeys);
    return {
      fullRebuild: false,
      rebuiltChunkKeys,
      result: this.result,
    };
  }

  public dispose(): void {
    this.chunkStates.clear();
    this.lookup.clear();
    this.prevCount = 0;
    this.prevX = new Float64Array(0);
    this.prevY = new Float64Array(0);
    this.prevZ = new Float64Array(0);
    this.prevPalette = new Int32Array(0);
    this.result = {
      chunks: [],
      totalTriangles: 0,
      totalQuads: 0,
      blockCount: 0,
      lighting: this.result.lighting,
    };
  }
}
