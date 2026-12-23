// packages/renderer-three/tests/voxel.test.ts
import { describe, expect, it } from "vitest";
import {
  createDefaultScene,
  getPaletteEntryKey,
  type Scene,
} from "@minecraft-animation-engine/core";
import {
  BLOCK_ATLAS_COLS,
  BLOCK_ATLAS_HEIGHT,
  BLOCK_ATLAS_ROWS,
  BLOCK_ATLAS_WIDTH,
  getBlockTileMapping,
  type BlockRenderLayer,
} from "../src/blockAtlas.js";
import {
  buildChunkedVoxelMesh,
  buildVoxelLookup,
  isOpaqueVoxel,
  VOXEL_CHUNK_SIZE,
  VoxelWorldMesher,
  voxelKey,
  type ChunkMeshData,
} from "../src/voxelMesher.js";
import {
  computeVertexAO,
  computeWorldLighting,
  getFaceDirectionalShade,
  getLightmapRgb,
  shouldFlipQuadDiagonal,
} from "../src/voxelLighting.js";
import { pickShapeVoxel, pickVoxel } from "../src/voxelPicker.js";

interface BlockSpec {
  x: number;
  y: number;
  z: number;
  id: string;
  props?: Record<string, string>;
}

function normalizeId(id: string): string {
  return id.includes(":") ? id : `minecraft:${id}`;
}

function getOrAddPaletteIndex(
  scene: Scene,
  id: string,
  props?: Record<string, string>,
): number {
  const normalized = normalizeId(id);
  const key = getPaletteEntryKey(normalized, props);
  for (let i = 1; i < scene.world.palette.length; i++) {
    const entry = scene.world.palette[i]!;
    if (getPaletteEntryKey(entry.id, entry.props) === key) return i;
  }
  const entry =
    props !== undefined && Object.keys(props).length > 0
      ? { id: normalized, props: { ...props } }
      : { id: normalized };
  scene.world.palette.push(entry);
  return scene.world.palette.length - 1;
}

function setBlock(
  scene: Scene,
  x: number,
  y: number,
  z: number,
  id: string,
  props?: Record<string, string>,
): void {
  const paletteIndex = getOrAddPaletteIndex(scene, id, props);
  for (const tuple of scene.world.storage.blocks) {
    if (tuple[0] === x && tuple[1] === y && tuple[2] === z) {
      tuple[3] = paletteIndex;
      return;
    }
  }
  scene.world.storage.blocks.push([x, y, z, paletteIndex]);
}

function makeScene(blocks: BlockSpec[]): Scene {
  const scene = createDefaultScene();
  for (const block of blocks) {
    setBlock(scene, block.x, block.y, block.z, block.id, block.props);
  }
  return scene;
}

function tileBounds(tile: number): {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
} {
  const col = tile % BLOCK_ATLAS_COLS;
  const rowFromTop = Math.floor(tile / BLOCK_ATLAS_COLS);
  const row = BLOCK_ATLAS_ROWS - 1 - rowFromTop;
  const halfU = 0.5 / BLOCK_ATLAS_WIDTH;
  const halfV = 0.5 / BLOCK_ATLAS_HEIGHT;
  return {
    minU: col / BLOCK_ATLAS_COLS + halfU,
    maxU: (col + 1) / BLOCK_ATLAS_COLS - halfU,
    minV: row / BLOCK_ATLAS_ROWS + halfV,
    maxV: (row + 1) / BLOCK_ATLAS_ROWS - halfV,
  };
}

function meshesByLayer(meshes: ChunkMeshData[]): Map<BlockRenderLayer, ChunkMeshData[]> {
  const map = new Map<BlockRenderLayer, ChunkMeshData[]>();
  for (const mesh of meshes) {
    const list = map.get(mesh.layer) ?? [];
    list.push(mesh);
    map.set(mesh.layer, list);
  }
  return map;
}

function shadeForNormal(
  mesh: ChunkMeshData,
  nx: number,
  ny: number,
  nz: number,
): number[] {
  const shades: number[] = [];
  for (let v = 0; v < mesh.vertexCount; v++) {
    const no = v * 3;
    if (
      mesh.normals[no] === nx &&
      mesh.normals[no + 1] === ny &&
      mesh.normals[no + 2] === nz
    ) {
      shades.push(mesh.shades[v]!);
    }
  }
  return shades;
}

describe("Voxel chunk mesher", () => {
  it("emits 6 quads / 12 triangles for a single cube with valid buffers and winding", () => {
    const scene = makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:stone" }]);
    const result = buildChunkedVoxelMesh(scene);

    expect(result.blockCount).toBe(1);
    expect(result.chunks.length).toBe(1);
    expect(result.totalQuads).toBe(6);
    expect(result.totalTriangles).toBe(12);

    const mesh = result.chunks[0]!;
    expect(mesh.chunkKey).toBe("0,0,0");
    expect(mesh.chunk).toEqual([0, 0, 0]);
    expect(mesh.layer).toBe("opaque");
    expect(mesh.quadCount).toBe(6);
    expect(mesh.triangleCount).toBe(12);
    expect(mesh.vertexCount).toBe(24);
    expect(mesh.positions.length).toBe(24 * 3);
    expect(mesh.normals.length).toBe(24 * 3);
    expect(mesh.uvs.length).toBe(24 * 2);
    expect(mesh.lights.length).toBe(24 * 2);
    expect(mesh.shades.length).toBe(24);
    expect(mesh.tints.length).toBe(24 * 3);
    expect(mesh.indices.length).toBe(36);

    for (let i = 0; i < mesh.indices.length; i++) {
      expect(mesh.indices[i]!).toBeLessThan(mesh.vertexCount);
    }

    // Every triangle's geometric normal must agree with the vertex normal (CCW).
    for (let tri = 0; tri < mesh.indices.length; tri += 3) {
      const ia = mesh.indices[tri]! * 3;
      const ib = mesh.indices[tri + 1]! * 3;
      const ic = mesh.indices[tri + 2]! * 3;
      const ax = mesh.positions[ia]!;
      const ay = mesh.positions[ia + 1]!;
      const az = mesh.positions[ia + 2]!;
      const e1x = mesh.positions[ib]! - ax;
      const e1y = mesh.positions[ib + 1]! - ay;
      const e1z = mesh.positions[ib + 2]! - az;
      const e2x = mesh.positions[ic]! - ax;
      const e2y = mesh.positions[ic + 1]! - ay;
      const e2z = mesh.positions[ic + 2]! - az;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const dot = cx * mesh.normals[ia]! + cy * mesh.normals[ia + 1]! + cz * mesh.normals[ia + 2]!;
      expect(dot).toBeGreaterThan(0);
    }
  });

  it("culls shared faces between two adjacent stone blocks (10 quads total)", () => {
    const scene = makeScene([
      { x: 0, y: 0, z: 0, id: "minecraft:stone" },
      { x: 1, y: 0, z: 0, id: "minecraft:stone" },
    ]);
    const result = buildChunkedVoxelMesh(scene);
    expect(result.totalQuads).toBe(10);
    expect(result.totalTriangles).toBe(20);
  });

  it("culls internal same-block cutout/translucent faces but keeps opaque/cutout boundaries", () => {
    const twoGlass = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:glass" },
        { x: 1, y: 0, z: 0, id: "minecraft:glass" },
      ]),
    );
    expect(twoGlass.totalQuads).toBe(10);
    expect(twoGlass.chunks.map((m) => m.layer)).toEqual(["cutout"]);

    const twoWater = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:water" },
        { x: 1, y: 0, z: 0, id: "minecraft:water" },
      ]),
    );
    expect(twoWater.totalQuads).toBe(10);

    const twoLeaves = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:oak_leaves" },
        { x: 1, y: 0, z: 0, id: "minecraft:oak_leaves" },
      ]),
    );
    expect(twoLeaves.totalQuads).toBe(10);

    const glassWater = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:glass" },
        { x: 1, y: 0, z: 0, id: "minecraft:water" },
      ]),
    );
    expect(glassWater.totalQuads).toBe(12);
    const layers = meshesByLayer(glassWater.chunks);
    expect(layers.get("cutout")?.length).toBe(1);
    expect(layers.get("translucent")?.length).toBe(1);

    // Opaque stone next to glass: stone face toward glass stays, glass face toward stone hides.
    const stoneGlass = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:stone" },
        { x: 1, y: 0, z: 0, id: "minecraft:glass" },
      ]),
    );
    expect(stoneGlass.totalQuads).toBe(11);
    const stoneGlassLayers = meshesByLayer(stoneGlass.chunks);
    expect(stoneGlassLayers.get("opaque")?.[0]?.quadCount).toBe(6);
    expect(stoneGlassLayers.get("cutout")?.[0]?.quadCount).toBe(5);

    // Different props are not treated as the same internal block.
    const coloredGlass = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:glass", props: { color: "red" } },
        { x: 1, y: 0, z: 0, id: "minecraft:glass", props: { color: "blue" } },
      ]),
    );
    expect(coloredGlass.totalQuads).toBe(12);
  });

  it("partitions into 16x16x16 chunks and keeps 10k solid blocks under 21,072 triangles", () => {
    expect(VOXEL_CHUNK_SIZE).toBe(16);
    const blocks: BlockSpec[] = [];
    for (let x = 0; x < 20; x++) {
      for (let y = 0; y < 25; y++) {
        for (let z = 0; z < 20; z++) {
          blocks.push({ x, y, z, id: "minecraft:stone" });
        }
      }
    }
    const scene = makeScene(blocks);
    const result = buildChunkedVoxelMesh(scene);
    expect(result.blockCount).toBe(10_000);
    expect(result.totalTriangles).toBeLessThan(21_072);
    expect(result.totalQuads).toBe(2_800);
    expect(result.totalTriangles).toBe(5_600);
    expect(result.chunks.length).toBe(8);
    console.log(
      `[voxel] 10k solid world: ${result.totalTriangles} triangles, ${result.totalQuads} quads across ${result.chunks.length} chunk-layer meshes`,
    );
  });

  it("computes smooth AO shades that vary by occlusion and face direction", () => {
    const single = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:stone" }]),
    );
    const mesh = single.chunks[0]!;
    const top = shadeForNormal(mesh, 0, 1, 0);
    const side = shadeForNormal(mesh, 1, 0, 0);
    const bottom = shadeForNormal(mesh, 0, -1, 0);
    expect(top.length).toBeGreaterThan(0);
    expect(side.length).toBeGreaterThan(0);
    expect(bottom.length).toBeGreaterThan(0);
    expect(Math.max(...top)).toBeCloseTo(1.0);
    expect(Math.max(...side)).toBeCloseTo(0.6);
    expect(Math.max(...bottom)).toBeCloseTo(0.5);
    expect(Math.min(...top)).toBeGreaterThan(Math.max(...side));
    expect(Math.min(...side)).toBeGreaterThan(Math.max(...bottom));

    const occluded = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:stone" },
        { x: 1, y: 1, z: 0, id: "minecraft:stone" },
      ]),
    );
    const occludedMesh = occluded.chunks[0]!;
    const topShades: number[] = [];
    for (let v = 0; v < occludedMesh.vertexCount; v++) {
      const no = v * 3;
      const po = v * 3;
      if (
        occludedMesh.normals[no] === 0 &&
        occludedMesh.normals[no + 1] === 1 &&
        occludedMesh.normals[no + 2] === 0 &&
        occludedMesh.positions[po + 1] === 1
      ) {
        topShades.push(occludedMesh.shades[v]!);
      }
    }
    expect(topShades.length).toBe(4);
    const minTop = Math.min(...topShades);
    const maxTop = Math.max(...topShades);
    expect(maxTop).toBeCloseTo(1.0);
    expect(minTop).toBeLessThan(0.95);
    expect(minTop).toBeCloseTo(0.55 + 0.15 * 2);
  });

  it("maps face tiles to atlas UVs with half-texel inset and tint rules", () => {
    const stoneResult = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:stone" }]),
    );
    const stoneMesh = stoneResult.chunks[0]!;
    const stoneTile = tileBounds(getBlockTileMapping("minecraft:stone").side);
    for (let i = 0; i < stoneMesh.uvs.length; i += 2) {
      const u = stoneMesh.uvs[i]!;
      const v = stoneMesh.uvs[i + 1]!;
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(1);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      expect(u).toBeGreaterThanOrEqual(stoneTile.minU - 1e-6);
      expect(u).toBeLessThanOrEqual(stoneTile.maxU + 1e-6);
      expect(v).toBeGreaterThanOrEqual(stoneTile.minV - 1e-6);
      expect(v).toBeLessThanOrEqual(stoneTile.maxV + 1e-6);
    }
    // Textured blocks without props use an untinted [1,1,1] tint.
    for (let i = 0; i < stoneMesh.tints.length; i += 3) {
      expect(stoneMesh.tints[i]).toBeCloseTo(1);
      expect(stoneMesh.tints[i + 1]).toBeCloseTo(1);
      expect(stoneMesh.tints[i + 2]).toBeCloseTo(1);
    }

    const grassResult = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:grass_block" }]),
    );
    const grassMesh = grassResult.chunks[0]!;
    const mapping = getBlockTileMapping("minecraft:grass_block");
    for (let quad = 0; quad < grassMesh.quadCount; quad++) {
      const normalIndex = quad * 4 * 3;
      const ny = grassMesh.normals[normalIndex + 1]!;
      const expectedTile = ny > 0 ? mapping.top : ny < 0 ? mapping.bottom : mapping.side;
      const bounds = tileBounds(expectedTile);
      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      for (let corner = 0; corner < 4; corner++) {
        const uvIndex = (quad * 4 + corner) * 2;
        const u = grassMesh.uvs[uvIndex]!;
        const v = grassMesh.uvs[uvIndex + 1]!;
        minU = Math.min(minU, u);
        maxU = Math.max(maxU, u);
        minV = Math.min(minV, v);
        maxV = Math.max(maxV, v);
      }
      expect(minU).toBeCloseTo(bounds.minU);
      expect(maxU).toBeCloseTo(bounds.maxU);
      expect(minV).toBeCloseTo(bounds.minV);
      expect(maxV).toBeCloseTo(bounds.maxV);
    }

    // Non-textured blocks fall back to their color hex / 255.
    const customResult = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:test_block" }]),
    );
    const customMesh = customResult.chunks[0]!;
    expect(customMesh.tints.length).toBe(customMesh.vertexCount * 3);
    for (let i = 0; i < customMesh.tints.length; i++) {
      expect(customMesh.tints[i]!).toBeGreaterThanOrEqual(0);
      expect(customMesh.tints[i]!).toBeLessThanOrEqual(1);
    }
  });
});

describe("VoxelWorldMesher incremental updates", () => {
  function buildChunkSpreadScene(): Scene {
    const blocks: BlockSpec[] = [];
    for (let cx = 0; cx < 2; cx++) {
      for (let cy = 0; cy < 2; cy++) {
        for (let cz = 0; cz < 2; cz++) {
          blocks.push({
            x: cx * 16 + 2,
            y: cy * 16 + 2,
            z: cz * 16 + 2,
            id: "minecraft:stone",
          });
        }
      }
    }
    // Extra block on the x chunk boundary (local x = 0) in chunk (1,0,0).
    blocks.push({ x: 16, y: 2, z: 2, id: "minecraft:stone" });
    return makeScene(blocks);
  }

  it("rebuilds only the changed interior chunk and preserves untouched mesh identity", () => {
    const scene = buildChunkSpreadScene();
    const mesher = new VoxelWorldMesher(scene);
    const initial = mesher.getResult();
    expect(initial.chunks.length).toBe(8);
    const before = new Map(initial.chunks.map((m) => [m.chunkKey, m]));

    setBlock(scene, 2, 2, 2, "minecraft:dirt");
    const update = mesher.updateScene(scene);
    expect(update.fullRebuild).toBe(false);
    expect(update.rebuiltChunkKeys).toEqual(["0,0,0"]);
    expect(update.result.chunks.length).toBe(8);
    const after = new Map(update.result.chunks.map((m) => [m.chunkKey, m]));
    for (const [key, mesh] of before) {
      if (key === "0,0,0") {
        expect(after.get(key)).not.toBe(mesh);
      } else {
        expect(after.get(key)).toBe(mesh);
      }
    }
  });

  it("also rebuilds the adjacent chunk when a changed block sits on a chunk boundary", () => {
    const scene = buildChunkSpreadScene();
    const mesher = new VoxelWorldMesher(scene);
    const initial = mesher.getResult();
    const before = new Map(initial.chunks.map((m) => [m.chunkKey, m]));

    setBlock(scene, 16, 2, 2, "minecraft:dirt");
    const update = mesher.updateScene(scene);
    expect(update.fullRebuild).toBe(false);
    expect(update.rebuiltChunkKeys).toEqual(["0,0,0", "1,0,0"]);
    const after = new Map(update.result.chunks.map((m) => [m.chunkKey, m]));
    for (const [key, mesh] of before) {
      if (key === "0,0,0" || key === "1,0,0") {
        expect(after.get(key)).not.toBe(mesh);
      } else {
        expect(after.get(key)).toBe(mesh);
      }
    }
  });

  it("handles block removal and addition incrementally", () => {
    const scene = buildChunkSpreadScene();
    const mesher = new VoxelWorldMesher(scene);
    const initial = mesher.getResult();
    const before = new Map(initial.chunks.map((m) => [m.chunkKey, m]));

    // Remove the only block in chunk (0,0,0).
    scene.world.storage.blocks = scene.world.storage.blocks.filter(
      (tuple) => !(tuple[0] === 2 && tuple[1] === 2 && tuple[2] === 2),
    );
    const removed = mesher.updateScene(scene);
    expect(removed.fullRebuild).toBe(false);
    expect(removed.rebuiltChunkKeys).toEqual(["0,0,0"]);
    expect(removed.result.chunks.length).toBe(7);
    const afterRemove = new Map(
      removed.result.chunks.map((m) => [m.chunkKey, m]),
    );
    expect(afterRemove.has("0,0,0")).toBe(false);
    for (const [key, mesh] of before) {
      if (key !== "0,0,0") expect(afterRemove.get(key)).toBe(mesh);
    }

    // Add a block to a brand-new chunk (2,0,0).
    setBlock(scene, 40, 2, 2, "minecraft:stone");
    const added = mesher.updateScene(scene);
    expect(added.fullRebuild).toBe(false);
    expect(added.rebuiltChunkKeys).toEqual(["2,0,0"]);
    expect(added.result.chunks.length).toBe(8);
    expect(added.result.chunks.some((m) => m.chunkKey === "2,0,0")).toBe(true);
    expect(added.result.blockCount).toBe(initial.blockCount);
  });

  it("does a full rebuild when an existing palette entry changes render layer", () => {
    const scene = makeScene([
      { x: 0, y: 0, z: 0, id: "minecraft:stone" },
    ]);
    scene.world.palette.push({ id: "minecraft:stone" });
    const mesher = new VoxelWorldMesher(scene);
    scene.world.palette[2] = { id: "minecraft:glass" };
    const update = mesher.updateScene(scene);
    expect(update.fullRebuild).toBe(true);
    expect(update.rebuiltChunkKeys).toEqual(["0,0,0"]);
  });

  it("returns the same result with no rebuild work when nothing changed", () => {
    const scene = buildChunkSpreadScene();
    const mesher = new VoxelWorldMesher(scene);
    const initial = mesher.getResult();
    const update = mesher.updateScene(scene);
    expect(update.fullRebuild).toBe(false);
    expect(update.rebuiltChunkKeys).toEqual([]);
    expect(update.result).toBe(initial);
    mesher.dispose();
    expect(mesher.getResult().chunks.length).toBe(0);
  });

  it("updates a single block in a 10k-block world quickly and logs the measured time", () => {
    const blocks: BlockSpec[] = [];
    for (let x = 0; x < 20; x++) {
      for (let y = 0; y < 25; y++) {
        for (let z = 0; z < 20; z++) {
          blocks.push({ x, y, z, id: "minecraft:stone" });
        }
      }
    }
    const scene = makeScene(blocks);
    const mesher = new VoxelWorldMesher(scene);
    const before = mesher.getResult();
    expect(before.blockCount).toBe(10_000);

    const beforeChunks = new Map(
      before.chunks.map((mesh) => [mesh.chunkKey, mesh]),
    );

    // Warm up all update/geometry-neutral paths on a separate interior cell.
    for (let i = 0; i < 6; i++) {
      setBlock(scene, 5, 5, 5, i % 2 === 0 ? "minecraft:dirt" : "minecraft:stone");
      const warmup = mesher.updateScene(scene);
      expect(warmup.fullRebuild).toBe(false);
      expect(warmup.rebuiltChunkKeys).toEqual(["0,0,0"]);
      expect(warmup.result.lighting).toBe(before.lighting);
    }

    const samples: number[] = [];
    let lastUpdate = mesher.getResult();
    for (let i = 0; i < 15; i++) {
      setBlock(
        scene,
        10,
        10,
        10,
        i % 2 === 0 ? "minecraft:dirt" : "minecraft:stone",
      );
      const start = performance.now();
      const update = mesher.updateScene(scene);
      const elapsedMs = performance.now() - start;
      expect(update.fullRebuild).toBe(false);
      expect(update.rebuiltChunkKeys).toEqual(["0,0,0"]);
      expect(update.result.lighting).toBe(before.lighting);
      expect(update.result.totalTriangles).toBeLessThan(21_072);
      expect(update.result.chunks.length).toBe(beforeChunks.size);
      const currentChunks = new Map(
        update.result.chunks.map((mesh) => [mesh.chunkKey, mesh]),
      );
      for (const [key, mesh] of beforeChunks) {
        expect(currentChunks.get(key)).toBe(mesh);
      }
      lastUpdate = update.result;
      samples.push(elapsedMs);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const medianMs = sorted[7]!;
    console.log(
      `[voxel] 10k single-block update: median ${medianMs.toFixed(2)} ms ` +
        `(min ${sorted[0]!.toFixed(2)}, max ${sorted[14]!.toFixed(2)})`,
    );
    expect(medianMs).toBeLessThan(2);

    // After an odd number of toggles the block is dirt and still incremental.
    const finalTuple = scene.world.storage.blocks.find(
      (tuple) => tuple[0] === 10 && tuple[1] === 10 && tuple[2] === 10,
    );
    expect(finalTuple).toBeDefined();
    expect(scene.world.palette[finalTuple![3]]?.id).toBe("minecraft:dirt");
    setBlock(scene, 10, 10, 10, "minecraft:stone");
    const settling = mesher.updateScene(scene);
    expect(settling.fullRebuild).toBe(false);
    expect(settling.rebuiltChunkKeys).toEqual(["0,0,0"]);
    expect(settling.result.lighting).toBe(before.lighting);
    expect(settling.result.totalTriangles).toBe(lastUpdate.totalTriangles);
    const settlingChunks = new Map(
      settling.result.chunks.map((mesh) => [mesh.chunkKey, mesh]),
    );
    for (const [key, mesh] of beforeChunks) {
      expect(settlingChunks.get(key)).toBe(mesh);
    }
  });

  it("recomputes lighting when a block change affects light propagation", () => {
    const scene = buildChunkSpreadScene();
    const mesher = new VoxelWorldMesher(scene);
    const initial = mesher.getResult();
    expect(initial.lighting.getSkyLight(2, 2, 2)).toBe(0);

    // Removing an isolated exposed block opens sky light at its cell.
    scene.world.storage.blocks = scene.world.storage.blocks.filter(
      (tuple) => !(tuple[0] === 2 && tuple[1] === 2 && tuple[2] === 2),
    );
    const removed = mesher.updateScene(scene);
    expect(removed.fullRebuild).toBe(false);
    expect(removed.rebuiltChunkKeys).toEqual(["0,0,0"]);
    expect(removed.result.lighting).not.toBe(initial.lighting);
    // Open to the side padding (the column above still has another block).
    expect(removed.result.lighting.getSkyLight(2, 2, 2)).toBe(14);

    // Adding glowstone introduces block light (15 at source, 14 adjacent).
    setBlock(scene, 40, 2, 2, "minecraft:glowstone");
    const beforeGlow = removed.result.lighting;
    const added = mesher.updateScene(scene);
    expect(added.fullRebuild).toBe(false);
    expect(added.result.lighting).not.toBe(beforeGlow);
    expect(added.result.lighting.getBlockLight(40, 2, 2)).toBe(15);
    expect(added.result.lighting.getBlockLight(41, 2, 2)).toBe(14);
  });
});

describe("Voxel lighting", () => {
  it("computes open sky (15), padded air above surface, and out-of-bounds 0", () => {
    const scene = makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:stone" }]);
    const lighting = computeWorldLighting(scene);
    expect(lighting.getSkyLight(0, 1, 0)).toBe(15);
    expect(lighting.getSkyLight(1, 1, 0)).toBe(15);
    expect(lighting.getSkyLight(0, 0, 0)).toBe(0); // opaque stone
    expect(lighting.getSkyLight(0, 5, 0)).toBe(0); // outside padded bounds
  });

  it("grades sky light under a roof via BFS from the open sides", () => {
    const blocks: BlockSpec[] = [];
    for (let x = -4; x <= 4; x++) {
      for (let z = -4; z <= 4; z++) {
        blocks.push({ x, y: 3, z, id: "minecraft:stone" });
      }
    }
    const lighting = computeWorldLighting(makeScene(blocks));
    const roofed = lighting.getSkyLight(0, 2, 0);
    const outside = lighting.getSkyLight(5, 2, 0);
    expect(outside).toBe(15);
    expect(roofed).toBeGreaterThanOrEqual(0);
    expect(roofed).toBeLessThan(outside - 2);
    expect(roofed).toBe(10);
    // Directly above the roof is open sky.
    expect(lighting.getSkyLight(0, 4, 0)).toBe(15);
  });

  it("attenuates direct sky through leaves (1) and water (2), but not glass", () => {
    const leaves = computeWorldLighting(
      makeScene([{ x: 0, y: 5, z: 0, id: "minecraft:oak_leaves" }]),
    );
    expect(leaves.getSkyLight(0, 5, 0)).toBe(14);

    const water = computeWorldLighting(
      makeScene([{ x: 0, y: 5, z: 0, id: "minecraft:water" }]),
    );
    expect(water.getSkyLight(0, 5, 0)).toBe(13);

    const glass = computeWorldLighting(
      makeScene([{ x: 0, y: 5, z: 0, id: "minecraft:glass" }]),
    );
    expect(glass.getSkyLight(0, 5, 0)).toBe(15);

    expect(water.getSkyLight(0, 5, 0)).toBeLessThan(leaves.getSkyLight(0, 5, 0));
    expect(leaves.getSkyLight(0, 5, 0)).toBeLessThan(glass.getSkyLight(0, 5, 0));
  });

  it("emits 15 from glowstone/lava and 14 from torches/lanterns", () => {
    for (const id of ["minecraft:glowstone", "minecraft:lava"]) {
      const lighting = computeWorldLighting(
        makeScene([{ x: 0, y: 0, z: 0, id }]),
      );
      expect(lighting.getBlockLight(0, 0, 0)).toBe(15);
      expect(lighting.getBlockLight(1, 0, 0)).toBe(14);
      expect(lighting.getBlockLight(0, 1, 0)).toBe(14);
    }

    for (const id of ["minecraft:torch", "minecraft:soul_torch", "minecraft:lantern"]) {
      const lighting = computeWorldLighting(
        makeScene([{ x: 0, y: 0, z: 0, id }]),
      );
      expect(lighting.getBlockLight(0, 0, 0)).toBe(14);
      expect(lighting.getBlockLight(1, 0, 0)).toBe(13);
    }
  });

  it("stops block light behind an opaque wall", () => {
    const blocks: BlockSpec[] = [{ x: 0, y: 0, z: 0, id: "minecraft:glowstone" }];
    for (let y = -8; y <= 8; y++) {
      for (let z = -8; z <= 8; z++) {
        blocks.push({ x: 1, y, z, id: "minecraft:stone" });
      }
    }
    const lighting = computeWorldLighting(makeScene(blocks));
    expect(lighting.getBlockLight(0, 0, 0)).toBe(15);
    expect(lighting.getBlockLight(1, 0, 0)).toBe(0);
    expect(lighting.getBlockLight(2, 0, 0)).toBe(0);
    expect(lighting.getBlockLight(0, 0, 1)).toBe(14);
  });
});

describe("Voxel AO, shade, and lightmap helpers", () => {
  it("matches the AO truth table", () => {
    expect(computeVertexAO(false, false, false)).toBe(3);
    expect(computeVertexAO(true, false, false)).toBe(2);
    expect(computeVertexAO(false, true, false)).toBe(2);
    expect(computeVertexAO(false, false, true)).toBe(2);
    expect(computeVertexAO(true, true, false)).toBe(0);
    expect(computeVertexAO(true, true, true)).toBe(0);
    expect(computeVertexAO(true, false, true)).toBe(1);
    expect(computeVertexAO(false, true, true)).toBe(1);
    for (const side1 of [false, true]) {
      for (const side2 of [false, true]) {
        for (const corner of [false, true]) {
          const expected =
            side1 && side2
              ? 0
              : 3 - (Number(side1) + Number(side2) + Number(corner));
          expect(computeVertexAO(side1, side2, corner)).toBe(expected);
        }
      }
    }
  });

  it("chooses the quad diagonal by AO sums", () => {
    expect(shouldFlipQuadDiagonal(3, 0, 0, 0)).toBe(true);
    expect(shouldFlipQuadDiagonal(0, 3, 0, 0)).toBe(false);
    expect(shouldFlipQuadDiagonal(3, 2, 1, 2)).toBe(false); // 4 > 4 false
    expect(shouldFlipQuadDiagonal(2, 0, 1, 0)).toBe(true); // 3 > 0
    expect(shouldFlipQuadDiagonal(0, 0, 0, 0)).toBe(false);
    expect(shouldFlipQuadDiagonal(1, 1, 1, 0)).toBe(true); // 2 > 1
  });

  it("assigns directional face shades deterministically", () => {
    expect(getFaceDirectionalShade(0, 1, 0)).toBe(1.0);
    expect(getFaceDirectionalShade(0, -1, 0)).toBe(0.5);
    expect(getFaceDirectionalShade(0, 0, 1)).toBe(0.8);
    expect(getFaceDirectionalShade(0, 0, -1)).toBe(0.8);
    expect(getFaceDirectionalShade(1, 0, 0)).toBe(0.6);
    expect(getFaceDirectionalShade(-1, 0, 0)).toBe(0.6);
    expect(getFaceDirectionalShade(0.2, 1, 0.1)).toBe(1.0);
    expect(getFaceDirectionalShade(-0.5, -0.7, -0.2)).toBe(0.5);
    expect(getFaceDirectionalShade(0, 0, 0)).toBe(1.0);
    expect(getFaceDirectionalShade(Number.NaN, 0, 0)).toBe(1.0);
  });

  it("produces day/night/sunset/block-light lightmap colors", () => {
    const day = getLightmapRgb(15, 0, "day");
    const night = getLightmapRgb(15, 0, "night");
    const sunset = getLightmapRgb(15, 0, "sunset");
    const studio = getLightmapRgb(15, 0, "studio");

    const brightness = (rgb: [number, number, number]): number =>
      (rgb[0] + rgb[1] + rgb[2]) / 3;
    const dayB = brightness(day);
    const nightB = brightness(night);
    const sunsetB = brightness(sunset);

    expect(dayB).toBeGreaterThan(0.9);
    expect(day[0]).toBeGreaterThan(0.95);
    expect(nightB).toBeLessThan(dayB * 0.4);
    expect(night[2]).toBeGreaterThan(night[0]);
    expect(night[2]).toBeGreaterThan(night[1]);
    expect(nightB).toBeLessThan(sunsetB);
    expect(sunsetB).toBeLessThan(dayB);
    expect(sunset[0]).toBeGreaterThan(sunset[2]);
    expect(studio[0]).toBeGreaterThan(0.8);

    const ambient = getLightmapRgb(0, 0, "day");
    for (const channel of ambient) {
      expect(channel).toBeGreaterThan(0);
      expect(channel).toBeLessThan(0.1);
    }

    for (const preset of ["day", "sunset", "night", "studio"] as const) {
      const warm = getLightmapRgb(0, 15, preset);
      expect(warm[0]).toBeGreaterThan(warm[1]);
      expect(warm[1]).toBeGreaterThan(warm[2]);
      expect(warm[0]).toBeGreaterThan(0.9);
    }
  });
});

describe("DDA voxel picking", () => {
  const lookupFor = (specs: BlockSpec[]) =>
    buildVoxelLookup(makeScene(specs));

  it("hits a block along +X from the negative side", () => {
    const lookup = lookupFor([{ x: 0, y: 0, z: 0, id: "minecraft:stone" }]);
    const hit = pickVoxel(lookup, [-3, 0.5, 0.5], [1, 0, 0]);
    expect(hit).not.toBeNull();
    expect(hit!.blockPos).toEqual([0, 0, 0]);
    expect(hit!.faceNormal).toEqual([-1, 0, 0]);
    expect(hit!.adjacentPos).toEqual([-1, 0, 0]);
    expect(hit!.distance).toBeCloseTo(3);
    expect(hit!.blockId).toBe("minecraft:stone");
  });

  it("normalizes the ray direction", () => {
    const lookup = lookupFor([{ x: 0, y: 0, z: 0, id: "minecraft:stone" }]);
    const hit = pickVoxel(lookup, [-3, 0.5, 0.5], [5, 0, 0]);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(3);
    expect(hit!.blockPos).toEqual([0, 0, 0]);
  });

  it("handles negative direction hits and face normals", () => {
    const lookup = lookupFor([
      { x: 0, y: 0, z: 0, id: "minecraft:stone" },
      { x: -2, y: 0, z: 0, id: "minecraft:stone" },
    ]);

    const minusZ = pickVoxel(lookup, [0.5, 0.5, 3.5], [0, 0, -1]);
    expect(minusZ).not.toBeNull();
    expect(minusZ!.blockPos).toEqual([0, 0, 0]);
    expect(minusZ!.faceNormal).toEqual([0, 0, 1]);
    expect(minusZ!.adjacentPos).toEqual([0, 0, 1]);
    expect(minusZ!.distance).toBeCloseTo(2.5);

    const minusX = pickVoxel(lookup, [-0.5, 0.5, 0.5], [-1, 0, 0]);
    expect(minusX).not.toBeNull();
    expect(minusX!.blockPos).toEqual([-2, 0, 0]);
    expect(minusX!.faceNormal).toEqual([1, 0, 0]);
    expect(minusX!.adjacentPos).toEqual([-1, 0, 0]);
    expect(minusX!.distance).toBeCloseTo(0.5);

    const top = pickVoxel(lookup, [0.5, 3.5, 0.5], [0, -1, 0]);
    expect(top).not.toBeNull();
    expect(top!.blockPos).toEqual([0, 0, 0]);
    expect(top!.faceNormal).toEqual([0, 1, 0]);
    expect(top!.adjacentPos).toEqual([0, 1, 0]);
    expect(top!.distance).toBeCloseTo(2.5);
  });

  it("hits along a diagonal ray", () => {
    const lookup = lookupFor([{ x: 2, y: 0, z: 1, id: "minecraft:stone" }]);
    const direction: [number, number, number] = [1, 0, 0.5];
    const hit = pickVoxel(lookup, [0.5, 0.5, 0.5], direction);
    expect(hit).not.toBeNull();
    expect(hit!.blockPos).toEqual([2, 0, 1]);
    expect(hit!.faceNormal).toEqual([-1, 0, 0]);
    expect(hit!.adjacentPos).toEqual([1, 0, 1]);
    expect(hit!.distance).toBeCloseTo(1.5 * Math.sqrt(1.25));
  });

  it("returns null for empty rays, zero/non-finite directions, and maxDistance cutoffs", () => {
    const lookup = lookupFor([{ x: 0, y: 0, z: 0, id: "minecraft:stone" }]);
    expect(pickVoxel(lookup, [0.5, 5.5, 0.5], [0, 1, 0])).toBeNull();
    expect(pickVoxel(new Map(), [-3, 0.5, 0.5], [1, 0, 0])).toBeNull();
    expect(pickVoxel(lookup, [-3, 0.5, 0.5], [0, 0, 0])).toBeNull();
    expect(pickVoxel(lookup, [-3, 0.5, 0.5], [Number.NaN, 0, 0])).toBeNull();
    expect(pickVoxel(lookup, [-3, 0.5, 0.5], [Number.POSITIVE_INFINITY, 0, 0])).toBeNull();
    expect(pickVoxel(lookup, [-3, 0.5, 0.5], [1, 0, 0], 2.5)).toBeNull();
    const hit = pickVoxel(lookup, [-3, 0.5, 0.5], [1, 0, 0], 3);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(3);
  });

  it("ignores air cells and returns the nearest occupied voxel", () => {
    const lookup = lookupFor([
      { x: 3, y: 0, z: 0, id: "minecraft:stone" },
      { x: 5, y: 0, z: 0, id: "minecraft:dirt" },
    ]);
    const hit = pickVoxel(lookup, [-1, 0.5, 0.5], [1, 0, 0]);
    expect(hit).not.toBeNull();
    expect(hit!.blockPos).toEqual([3, 0, 0]);
    expect(hit!.blockId).toBe("minecraft:stone");
    expect(hit!.distance).toBeCloseTo(4);
  });
});

describe("Voxel helper contracts", () => {
  it("exposes stable block lookup keys and opacity classification", () => {
    expect(voxelKey(1, -2, 3)).toBe("1,-2,3");
    expect(isOpaqueVoxel("minecraft:stone")).toBe(true);
    expect(isOpaqueVoxel("minecraft:glowstone")).toBe(true);
    expect(isOpaqueVoxel("minecraft:glass")).toBe(false);
    expect(isOpaqueVoxel("minecraft:oak_leaves")).toBe(false);
    expect(isOpaqueVoxel("minecraft:water")).toBe(false);
    expect(isOpaqueVoxel("minecraft:ice")).toBe(false);
    expect(isOpaqueVoxel("minecraft:air")).toBe(false);

    const lookup = buildVoxelLookup(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:stone" },
        { x: 1, y: 0, z: 0, id: "minecraft:glass", props: { color: "blue" } },
      ]),
    );
    expect(lookup.size).toBe(2);
    expect(lookup.get("0,0,0")?.layer).toBe("opaque");
    expect(lookup.get("0,0,0")?.props).toBeUndefined();
    expect(lookup.get("1,0,0")?.layer).toBe("cutout");
    expect(lookup.get("1,0,0")?.props).toEqual({ color: "blue" });
    expect(lookup.get("9,9,9")).toBeUndefined();
  });
});

function meshBounds(mesh: ChunkMeshData): {
  min: [number, number, number];
  max: [number, number, number];
} {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < mesh.vertexCount; v++) {
    const o = v * 3;
    for (let axis = 0; axis < 3; axis++) {
      const value = mesh.positions[o + axis]!;
      if (value < min[axis]!) min[axis] = value;
      if (value > max[axis]!) max[axis] = value;
    }
  }
  return { min, max };
}

function expectWithinCell(mesh: ChunkMeshData, cell: [number, number, number]): void {
  for (let v = 0; v < mesh.vertexCount; v++) {
    const o = v * 3;
    for (let axis = 0; axis < 3; axis++) {
      const value = mesh.positions[o + axis]!;
      expect(value).toBeGreaterThanOrEqual(cell[axis]! - 1e-6);
      expect(value).toBeLessThanOrEqual(cell[axis]! + 1 + 1e-6);
    }
  }
}

describe("Shape-aware voxel meshing", () => {
  it("renders a bottom slab within y <= 0.5 and full cube within the cell", () => {
    const slab = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:oak_slab", props: { type: "bottom" } }]),
    );
    const cube = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:dirt" }]),
    );
    expect(slab.chunks.length).toBe(1);
    expect(cube.chunks.length).toBe(1);
    const slabMesh = slab.chunks[0]!;
    const cubeMesh = cube.chunks[0]!;

    expect(slabMesh.quadCount).toBe(6);
    expect(slabMesh.triangleCount).toBe(12);
    const slabBounds = meshBounds(slabMesh);
    const cubeBounds = meshBounds(cubeMesh);
    expect(slabBounds.min[1]).toBeCloseTo(0);
    expect(slabBounds.max[1]).toBeCloseTo(0.5);
    expect(slabBounds.max[1]).toBeLessThan(cubeBounds.max[1]!);
    expect(slabBounds.min[0]).toBeCloseTo(0);
    expect(slabBounds.max[0]).toBeCloseTo(1);
    expect(slabBounds.min[2]).toBeCloseTo(0);
    expect(slabBounds.max[2]).toBeCloseTo(1);
    expectWithinCell(slabMesh, [0, 0, 0]);
    expectWithinCell(cubeMesh, [0, 0, 0]);

    // Slab top face lies at y = 0.5 with +Y normal.
    let topVerts = 0;
    for (let v = 0; v < slabMesh.vertexCount; v++) {
      const o = v * 3;
      if (
        slabMesh.normals[o + 1] === 1 &&
        Math.abs(slabMesh.positions[o + 1]! - 0.5) < 1e-6
      ) {
        topVerts++;
      }
    }
    expect(topVerts).toBe(4);
  });

  it("emits multiple boxes for stairs within the cell", () => {
    const stairs = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:oak_stairs", props: { facing: "south", half: "bottom", shape: "straight" } },
      ]),
    );
    expect(stairs.chunks.length).toBe(1);
    const mesh = stairs.chunks[0]!;
    // Base slab + upper step = 2 boxes * 6 faces.
    expect(mesh.quadCount).toBe(12);
    expect(mesh.triangleCount).toBe(24);
    expect(mesh.vertexCount).toBe(48);
    const bounds = meshBounds(mesh);
    expect(bounds.min[1]).toBeCloseTo(0);
    expect(bounds.max[1]).toBeCloseTo(1);
    expectWithinCell(mesh, [0, 0, 0]);
  });

  it("emits two double-sided cross quads and no cube faces for plants", () => {
    const plantScene = makeScene([{ x: 2, y: 1, z: -1, id: "minecraft:short_grass" }]);
    const plant = buildChunkedVoxelMesh(plantScene);
    const expectedSky = computeWorldLighting(plantScene).getSkyLight(2, 1, -1) / 15;
    expect(plant.chunks.length).toBe(1);
    const mesh = plant.chunks[0]!;
    expect(mesh.layer).toBe("cutout");
    expect(mesh.quadCount).toBe(2);
    expect(mesh.triangleCount).toBe(4);
    expect(mesh.vertexCount).toBe(8);
    expectWithinCell(mesh, [2, 1, -1]);
    for (let v = 0; v < mesh.vertexCount; v++) {
      const o = v * 3;
      expect(mesh.normals[o + 1]).toBe(0);
      expect(Math.abs(mesh.normals[o])).toBeGreaterThan(0.5);
      expect(Math.abs(mesh.normals[o + 2])).toBeGreaterThan(0.5);
    }
    // Full sky/block light sampled from the plant's own cell.
    for (let v = 0; v < mesh.vertexCount; v++) {
      expect(mesh.lights[v * 2]).toBeCloseTo(expectedSky);
      expect(mesh.lights[v * 2 + 1]).toBe(0);
    }
  });

  it("renders torches as a small central box", () => {
    const torch = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:torch" }]),
    );
    expect(torch.chunks.length).toBe(1);
    const mesh = torch.chunks[0]!;
    expect(mesh.quadCount).toBe(6);
    const bounds = meshBounds(mesh);
    expect(bounds.min[0]).toBeCloseTo(0.4375);
    expect(bounds.max[0]).toBeCloseTo(0.5625);
    expect(bounds.min[1]).toBeCloseTo(0);
    expect(bounds.max[1]).toBeCloseTo(0.625);
    expect(bounds.min[2]).toBeCloseTo(0.4375);
    expect(bounds.max[2]).toBeCloseTo(0.5625);
    expectWithinCell(mesh, [0, 0, 0]);
  });

  it("recesses water top to 0.875 in the translucent layer", () => {
    const water = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:water" }]),
    );
    expect(water.chunks.length).toBe(1);
    const mesh = water.chunks[0]!;
    expect(mesh.layer).toBe("translucent");
    expect(mesh.quadCount).toBe(6);
    const bounds = meshBounds(mesh);
    expect(bounds.min[1]).toBeCloseTo(0);
    expect(bounds.max[1]).toBeCloseTo(0.875);
    expect(bounds.max[1]).toBeLessThan(1);
    expectWithinCell(mesh, [0, 0, 0]);

    // Lower water level further reduces top height.
    const shallow = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:water", props: { level: "2" } }]),
    );
    expect(meshBounds(shallow.chunks[0]!).max[1]).toBeCloseTo(0.65625);
  });
});

describe("Shape-aware voxel picking", () => {
  const lookupFor = (specs: BlockSpec[]) => buildVoxelLookup(makeScene(specs));

  it("hits a bottom slab at low y and misses above it to hit the block behind", () => {
    const lookup = lookupFor([
      { x: 0, y: 0, z: 0, id: "minecraft:oak_slab", props: { type: "bottom" } },
      { x: 0, y: 0, z: -1, id: "minecraft:stone" },
    ]);

    const low = pickShapeVoxel(lookup, [0.5, 0.25, 2.5], [0, 0, -1]);
    expect(low).not.toBeNull();
    expect(low!.blockPos).toEqual([0, 0, 0]);
    expect(low!.blockId).toBe("minecraft:oak_slab");
    expect(low!.faceNormal).toEqual([0, 0, 1]);
    expect(low!.adjacentPos).toEqual([0, 0, 1]);
    expect(low!.distance).toBeCloseTo(1.5);

    // Above the slab's 0.5 top the ray continues and hits the stone behind.
    const high = pickShapeVoxel(lookup, [0.5, 0.75, 2.5], [0, 0, -1]);
    expect(high).not.toBeNull();
    expect(high!.blockPos).toEqual([0, 0, -1]);
    expect(high!.blockId).toBe("minecraft:stone");
    expect(high!.faceNormal).toEqual([0, 0, 1]);
    expect(high!.distance).toBeCloseTo(2.5);

    // Straight down onto the slab top hits y=0.5 face.
    const top = pickShapeVoxel(lookup, [0.5, 2, 0.5], [0, -1, 0]);
    expect(top).not.toBeNull();
    expect(top!.blockPos).toEqual([0, 0, 0]);
    expect(top!.faceNormal).toEqual([0, 1, 0]);
    expect(top!.distance).toBeCloseTo(1.5);
  });

  it("respects stair step heights for picking", () => {
    const lookup = lookupFor([
      {
        x: 0,
        y: 0,
        z: 0,
        id: "minecraft:oak_stairs",
        props: { facing: "south", half: "bottom", shape: "straight" },
      },
    ]);
    // Facing south: upper step occupies z 0..0.5, lower half z 0.5..1.
    const upper = pickShapeVoxel(lookup, [0.5, 3, 0.25], [0, -1, 0]);
    expect(upper).not.toBeNull();
    expect(upper!.blockPos).toEqual([0, 0, 0]);
    expect(upper!.faceNormal).toEqual([0, 1, 0]);
    expect(upper!.distance).toBeCloseTo(2);

    const lower = pickShapeVoxel(lookup, [0.5, 3, 0.75], [0, -1, 0]);
    expect(lower).not.toBeNull();
    expect(lower!.blockPos).toEqual([0, 0, 0]);
    expect(lower!.distance).toBeCloseTo(2.5);
  });

  it("still hits full cubes and treats cross plants as full-cell targets", () => {
    const lookup = lookupFor([
      { x: 0, y: 0, z: 0, id: "minecraft:stone" },
      { x: 2, y: 0, z: 0, id: "minecraft:short_grass" },
    ]);
    const cube = pickShapeVoxel(lookup, [-3, 0.5, 0.5], [1, 0, 0]);
    expect(cube).not.toBeNull();
    expect(cube!.blockPos).toEqual([0, 0, 0]);
    expect(cube!.faceNormal).toEqual([-1, 0, 0]);
    expect(cube!.adjacentPos).toEqual([-1, 0, 0]);
    expect(cube!.distance).toBeCloseTo(3);

    const plant = pickShapeVoxel(lookup, [1.5, 0.5, 0.5], [1, 0, 0]);
    expect(plant).not.toBeNull();
    expect(plant!.blockPos).toEqual([2, 0, 0]);
    expect(plant!.blockId).toBe("minecraft:short_grass");
    expect(plant!.faceNormal).toEqual([-1, 0, 0]);
  });

  it("returns null for invalid rays and maxDistance cutoffs", () => {
    const lookup = lookupFor([{ x: 0, y: 0, z: 0, id: "minecraft:stone" }]);
    expect(pickShapeVoxel(lookup, [-3, 0.5, 0.5], [0, 0, 0])).toBeNull();
    expect(pickShapeVoxel(lookup, [-3, 0.5, 0.5], [Number.NaN, 0, 0])).toBeNull();
    expect(pickShapeVoxel(lookup, [-3, 0.5, 0.5], [1, 0, 0], 2.5)).toBeNull();
    const hit = pickShapeVoxel(lookup, [-3, 0.5, 0.5], [1, 0, 0], 3);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(3);
  });
});
