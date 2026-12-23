// packages/renderer-three/src/sectionMesher.ts
// Stateless, WebGL-free section mesher consuming 18x18x18 SectionMeshInput
// snapshots for Web Worker execution. Emits transferable typed arrays matching
// voxelMaterial.ts attributes (position, normal, uv, aLight, aShade, aTint).

import {
  LAYER_CUTOUT,
  LAYER_EMISSIVE,
  LAYER_NONE,
  LAYER_OPAQUE,
  LAYER_TRANSLUCENT,
  PADDED_SIZE,
  PADDED_SLICE,
  SECTION_SIZE,
  paddedIndex,
  type BlockRegistry,
  type SectionMeshInput,
} from "@minecraft-animation-engine/core";
import { getBlockTileMapping, type BlockRenderLayer } from "./blockAtlas.js";
import { ATLAS256_COLS, EXTENDED_TILE_MAP, getAtlas256TileUv } from "./blockAtlas256.js";
import {
  computeVertexAO,
  getFaceDirectionalShade,
  shouldFlipQuadDiagonal,
} from "./voxelLighting.js";

export interface SectionLayerMeshBuffers {
  readonly cx: number;
  readonly cz: number;
  readonly sy: number;
  readonly meshVersion: number;
  readonly layer: BlockRenderLayer;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly lights: Float32Array;
  readonly shades: Float32Array;
  readonly tints: Float32Array;
  readonly indices: Uint32Array;
  readonly quadCount: number;
}

export interface SectionMeshOutput {
  readonly cx: number;
  readonly cz: number;
  readonly sy: number;
  readonly meshVersion: number;
  readonly layers: SectionLayerMeshBuffers[];
  readonly transferables: ArrayBuffer[];
}

interface LayerBuilder {
  layer: BlockRenderLayer;
  pos: number[];
  norm: number[];
  uv: number[];
  light: number[];
  shade: number[];
  tint: number[];
  idx: number[];
}

function createBuilder(layer: BlockRenderLayer): LayerBuilder {
  return { layer, pos: [], norm: [], uv: [], light: [], shade: [], tint: [], idx: [] };
}

function layerCodeToName(code: number): BlockRenderLayer | null {
  if (code === LAYER_OPAQUE) return "opaque";
  if (code === LAYER_CUTOUT) return "cutout";
  if (code === LAYER_TRANSLUCENT) return "translucent";
  if (code === LAYER_EMISSIVE) return "emissive";
  return null;
}

interface FaceDef {
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  readonly verts: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  readonly slot: "top" | "bottom" | "side";
  readonly side1: readonly [number, number, number][];
  readonly side2: readonly [number, number, number][];
  readonly corner: readonly [number, number, number][];
}

const FACES: readonly FaceDef[] = [
  // +Y (top)
  {
    dx: 0, dy: 1, dz: 0,
    verts: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
    slot: "top",
    side1: [[-1, 1, 0], [1, 1, 0], [1, 1, 0], [-1, 1, 0]],
    side2: [[0, 1, 1], [0, 1, 1], [0, 1, -1], [0, 1, -1]],
    corner: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]],
  },
  // -Y (bottom)
  {
    dx: 0, dy: -1, dz: 0,
    verts: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
    slot: "bottom",
    side1: [[-1, -1, 0], [1, -1, 0], [1, -1, 0], [-1, -1, 0]],
    side2: [[0, -1, -1], [0, -1, -1], [0, -1, 1], [0, -1, 1]],
    corner: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]],
  },
  // +X (east)
  {
    dx: 1, dy: 0, dz: 0,
    verts: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
    slot: "side",
    side1: [[1, -1, 0], [1, -1, 0], [1, 1, 0], [1, 1, 0]],
    side2: [[1, 0, 1], [1, 0, -1], [1, 0, -1], [1, 0, 1]],
    corner: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]],
  },
  // -X (west)
  {
    dx: -1, dy: 0, dz: 0,
    verts: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
    slot: "side",
    side1: [[-1, -1, 0], [-1, -1, 0], [-1, 1, 0], [-1, 1, 0]],
    side2: [[-1, 0, -1], [-1, 0, 1], [-1, 0, 1], [-1, 0, -1]],
    corner: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]],
  },
  // +Z (south)
  {
    dx: 0, dy: 0, dz: 1,
    verts: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    slot: "side",
    side1: [[-1, 0, 1], [1, 0, 1], [1, 0, 1], [-1, 0, 1]],
    side2: [[0, -1, 1], [0, -1, 1], [0, 1, 1], [0, 1, 1]],
    corner: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
  },
  // -Z (north)
  {
    dx: 0, dy: 0, dz: -1,
    verts: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
    slot: "side",
    side1: [[1, 0, -1], [-1, 0, -1], [-1, 0, -1], [1, 0, -1]],
    side2: [[0, -1, -1], [0, -1, -1], [0, 1, -1], [0, 1, -1]],
    corner: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]],
  },
];

function resolveTileIndex(blockId: string, slot: "top" | "bottom" | "side"): number {
  const ext = EXTENDED_TILE_MAP[blockId];
  if (ext !== undefined) return ext;
  const legacy = getBlockTileMapping(blockId);
  return legacy[slot];
}

/**
 * Pure worker-safe section mesher. Omits empty render layers so draw calls
 * stay minimal on integrated GPUs (Ryzen 5 3400G / Vega 11).
 */
export function meshSection(
  input: SectionMeshInput,
  registry: BlockRegistry,
): SectionMeshOutput {
  const builders: Record<BlockRenderLayer, LayerBuilder> = {
    opaque: createBuilder("opaque"),
    cutout: createBuilder("cutout"),
    translucent: createBuilder("translucent"),
    emissive: createBuilder("emissive"),
  };

  const baseWx = input.cx * SECTION_SIZE;
  const baseWy = input.minY + input.sy * SECTION_SIZE;
  const baseWz = input.cz * SECTION_SIZE;
  const blocks = input.blocks;
  const sky = input.skyLight;
  const blk = input.blockLight;

  const isOccluder = (sid: number) => sid !== 0 && registry.isFullCube(sid) && registry.stateRenderLayer[sid] === LAYER_OPAQUE;

  for (let ly = 0; ly < SECTION_SIZE; ly++) {
    const py = ly + 1;
    for (let lz = 0; lz < SECTION_SIZE; lz++) {
      const pz = lz + 1;
      for (let lx = 0; lx < SECTION_SIZE; lx++) {
        const px = lx + 1;
        const pIdx = paddedIndex(px, py, pz);
        const sid = blocks[pIdx]!;
        if (sid === 0) continue;

        const layerCode = registry.stateRenderLayer[sid] ?? LAYER_NONE;
        const layer = layerCodeToName(layerCode);
        if (!layer) continue;

        const entry = registry.getEntry(sid);
        const blockId = entry ? entry.id : "minecraft:stone";
        const b = builders[layer];
        const wx = baseWx + lx;
        const wy = baseWy + ly;
        const wz = baseWz + lz;

        for (let f = 0; f < 6; f++) {
          const face = FACES[f]!;
          const nIdx = paddedIndex(px + face.dx, py + face.dy, pz + face.dz);
          const nSid = blocks[nIdx]!;
          if (nSid !== 0) {
            const nLayer = registry.stateRenderLayer[nSid] ?? LAYER_NONE;
            const nFull = registry.isFullCube(nSid);
            if (nLayer === LAYER_OPAQUE && nFull) continue;
            if (layerCode === LAYER_TRANSLUCENT && nLayer === LAYER_TRANSLUCENT) continue;
            if (layerCode === LAYER_CUTOUT && nLayer === LAYER_CUTOUT && blockId.includes("leaves")) continue;
          }

          const tileIdx = resolveTileIndex(blockId, face.slot);
          const [u0, v0, u1, v1] = getAtlas256TileUv(tileIdx);
          const dirShade = getFaceDirectionalShade(face.dx, face.dy, face.dz);
          const sLight = sky[nIdx]! / 15;
          const bLight = blk[nIdx]! / 15;

          const baseVert = b.pos.length / 3;
          const aoLevels: [number, number, number, number] = [3, 3, 3, 3];

          for (let v = 0; v < 4; v++) {
            const [vx, vy, vz] = face.verts[v]!;
            b.pos.push(wx + vx, wy + vy, wz + vz);
            b.norm.push(face.dx, face.dy, face.dz);

            const u = v === 1 || v === 2 ? u1 : u0;
            const vt = v === 2 || v === 3 ? v1 : v0;
            b.uv.push(u, vt);
            b.light.push(sLight, bLight);

            const s1 = face.side1[v]!;
            const s2 = face.side2[v]!;
            const cr = face.corner[v]!;
            const ao = layerCode === LAYER_EMISSIVE
              ? 3
              : computeVertexAO(
                  isOccluder(blocks[paddedIndex(px + s1[0]!, py + s1[1]!, pz + s1[2]!)]!),
                  isOccluder(blocks[paddedIndex(px + s2[0]!, py + s2[1]!, pz + s2[2]!)]!),
                  isOccluder(blocks[paddedIndex(px + cr[0]!, py + cr[1]!, pz + cr[2]!)]!),
                );
            aoLevels[v] = ao;
            const aoFactor = 0.45 + (ao / 3) * 0.55;
            b.shade.push(dirShade * aoFactor);
            b.tint.push(1, 1, 1);
          }

          if (shouldFlipQuadDiagonal(aoLevels[0], aoLevels[1], aoLevels[2], aoLevels[3])) {
            b.idx.push(baseVert + 1, baseVert + 2, baseVert + 3, baseVert + 1, baseVert + 3, baseVert + 0);
          } else {
            b.idx.push(baseVert + 0, baseVert + 1, baseVert + 2, baseVert + 0, baseVert + 2, baseVert + 3);
          }
        }
      }
    }
  }

  // Keep padded constants referenced for strict builds
  void PADDED_SIZE;
  void PADDED_SLICE;
  void ATLAS256_COLS;

  const layers: SectionLayerMeshBuffers[] = [];
  const transferables: ArrayBuffer[] = [];

  for (const key of ["opaque", "cutout", "translucent", "emissive"] as const) {
    const b = builders[key];
    if (b.idx.length === 0) continue;
    const positions = new Float32Array(b.pos);
    const normals = new Float32Array(b.norm);
    const uvs = new Float32Array(b.uv);
    const lights = new Float32Array(b.light);
    const shades = new Float32Array(b.shade);
    const tints = new Float32Array(b.tint);
    const indices = new Uint32Array(b.idx);
    transferables.push(
      positions.buffer,
      normals.buffer,
      uvs.buffer,
      lights.buffer,
      shades.buffer,
      tints.buffer,
      indices.buffer,
    );
    layers.push({
      cx: input.cx,
      cz: input.cz,
      sy: input.sy,
      meshVersion: input.meshVersion,
      layer: key,
      positions,
      normals,
      uvs,
      lights,
      shades,
      tints,
      indices,
      quadCount: b.idx.length / 6,
    });
  }

  return {
    cx: input.cx,
    cz: input.cz,
    sy: input.sy,
    meshVersion: input.meshVersion,
    layers,
    transferables,
  };
}

/** Priority scheduler with stale meshVersion cancellation for worker meshing. */
export interface MeshJob {
  readonly cx: number;
  readonly cz: number;
  readonly sy: number;
  readonly meshVersion: number;
  readonly distSq: number;
  readonly inFrustum: boolean;
  readonly isPlayerEdit: boolean;
}

export class MeshScheduler {
  private readonly pending = new Map<string, MeshJob>();
  private readonly activeVersions = new Map<string, number>();

  static jobKey(cx: number, cz: number, sy: number): string {
    return `${cx},${cz},${sy}`;
  }

  static score(job: MeshJob): number {
    return (job.inFrustum ? 0 : 1000) + job.distSq + (job.isPlayerEdit ? -500 : 0);
  }

  enqueue(job: MeshJob): void {
    const key = MeshScheduler.jobKey(job.cx, job.cz, job.sy);
    const prevVersion = this.activeVersions.get(key) ?? -1;
    if (job.meshVersion < prevVersion) return;
    this.activeVersions.set(key, job.meshVersion);
    this.pending.set(key, job);
  }

  cancelChunk(cx: number, cz: number): void {
    const prefix = `${cx},${cz},`;
    for (const key of this.pending.keys()) {
      if (key.startsWith(prefix)) this.pending.delete(key);
    }
    for (const key of this.activeVersions.keys()) {
      if (key.startsWith(prefix)) this.activeVersions.delete(key);
    }
  }

  next(): MeshJob | null {
    let bestKey: string | null = null;
    let bestScore = Infinity;
    for (const [key, job] of this.pending.entries()) {
      const s = MeshScheduler.score(job);
      if (s < bestScore) {
        bestScore = s;
        bestKey = key;
      }
    }
    if (bestKey === null) return null;
    const job = this.pending.get(bestKey)!;
    this.pending.delete(bestKey);
    return job;
  }

  isResultFresh(cx: number, cz: number, sy: number, meshVersion: number): boolean {
    const latest = this.activeVersions.get(MeshScheduler.jobKey(cx, cz, sy));
    return latest !== undefined && meshVersion >= latest;
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
