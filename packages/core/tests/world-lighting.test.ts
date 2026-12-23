import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BlockRegistry,
  ChunkLightEngine,
  ChunkStore,
  FACE_NY,
  FACE_PY,
  FLAG_FULL_CUBE,
  FLAG_LIGHT_OCCLUDING,
  LAYER_CUTOUT,
  LAYER_EMISSIVE,
  LAYER_OPAQUE,
  LAYER_TRANSLUCENT,
  SECTION_COUNT,
  SECTION_SIZE,
  ScheduledTickQueue,
  WORLD_MAX_Y,
  WORLD_MIN_Y,
  ZCREP_CHECKPOINT_INTERVAL,
  ZCREP_FORMAT_VERSION,
  ZCREP_MAGIC,
  ZCREP_TICK_BLOCK_INTERVAL,
  chunkWorldToScene,
  computeWorldStateHash,
  createDefaultBlockRegistry,
  createWorldRngStreams,
  decodeAngleByte,
  dequantizePos,
  encodeAngleByte,
  localIndex,
  quantizePos,
  sceneToChunkWorld,
  type Scene,
} from "../src/index.js";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../../..");

function createLitWorld(chunks: Array<[number, number]> = [[0, 0]]) {
  const registry = createDefaultBlockRegistry();
  const store = new ChunkStore(WORLD_MIN_Y, SECTION_COUNT);
  const lighting = new ChunkLightEngine(store, registry);
  for (const [cx, cz] of chunks) {
    store.getOrCreateChunk(cx, cz);
  }
  return { registry, store, lighting };
}

function finalizeChunks(store: ChunkStore, lighting: ChunkLightEngine) {
  for (const col of store.columns.values()) {
    lighting.initializeChunk(col);
  }
  lighting.flush();
}

describe("Phase 0 — BlockRegistry SoA & bug fixes", () => {
  it("fixes legacy opaque classification bugs for torches, lanterns, slabs, stairs, leaves, air variants, and jack_o_lantern", () => {
    const reg = createDefaultBlockRegistry();

    const torch = reg.getStateId("minecraft:torch");
    expect(reg.stateOpacity[torch]).toBe(0);
    expect(reg.stateEmission[torch]).toBe(14);
    expect(reg.stateRenderLayer[torch]).toBe(LAYER_CUTOUT);

    const lantern = reg.getStateId("minecraft:lantern");
    expect(reg.stateOpacity[lantern]).toBe(0);
    expect(reg.stateEmission[lantern]).toBe(14);

    const jack = reg.getStateId("minecraft:jack_o_lantern");
    expect(reg.stateEmission[jack]).toBe(15);
    expect(reg.stateOpacity[jack]).toBe(15);
    expect(reg.stateRenderLayer[jack]).toBe(LAYER_OPAQUE);

    const glowstone = reg.getStateId("minecraft:glowstone");
    expect(reg.stateEmission[glowstone]).toBe(15);
    expect(reg.stateRenderLayer[glowstone]).toBe(LAYER_EMISSIVE);

    const lampOff = reg.getStateId("minecraft:redstone_lamp", { lit: "false" });
    const lampOn = reg.getStateId("minecraft:redstone_lamp", { lit: "true" });
    expect(reg.stateEmission[lampOff]).toBe(0);
    expect(reg.stateEmission[lampOn]).toBe(15);
    expect(reg.stateRenderLayer[lampOff]).toBe(LAYER_OPAQUE);
    expect(reg.stateRenderLayer[lampOn]).toBe(LAYER_EMISSIVE);

    for (const leavesId of ["minecraft:oak_leaves", "minecraft:spruce_leaves", "minecraft:birch_leaves", "minecraft:cherry_leaves"]) {
      const sid = reg.getStateId(leavesId);
      expect(reg.stateOpacity[sid]).toBe(1);
      expect(reg.stateRenderLayer[sid]).toBe(LAYER_CUTOUT);
    }

    for (const iceId of ["minecraft:ice", "minecraft:packed_ice", "minecraft:blue_ice"]) {
      const sid = reg.getStateId(iceId);
      expect(reg.stateOpacity[sid]).toBe(1);
      expect(reg.stateRenderLayer[sid]).toBe(LAYER_TRANSLUCENT);
    }

    const slabBottom = reg.getStateId("minecraft:oak_slab", { type: "bottom" });
    const slabTop = reg.getStateId("minecraft:oak_slab", { type: "top" });
    const slabDouble = reg.getStateId("minecraft:oak_slab", { type: "double" });
    expect(reg.stateOpacity[slabBottom]).toBe(0);
    expect(reg.stateLightFaceMask[slabBottom]).toBe(FACE_NY);
    expect(reg.stateLightFaceMask[slabTop]).toBe(FACE_PY);
    expect(reg.stateOpacity[slabDouble]).toBe(15);
    expect((reg.stateFlags[slabDouble]! & FLAG_FULL_CUBE) !== 0).toBe(true);
    expect((reg.stateFlags[slabBottom]! & FLAG_LIGHT_OCCLUDING) !== 0).toBe(false);

    expect(reg.getStateId("minecraft:cave_air")).toBe(0);
    expect(reg.getStateId("minecraft:void_air")).toBe(0);
    expect(reg.getStateId("")).toBe(0);
  });

  it("canonicalizes block state props and produces stable registry hashes", () => {
    const r1 = new BlockRegistry();
    const r2 = new BlockRegistry();
    const a = r1.getStateId("oak_stairs", { Half: "Top", Facing: "East" });
    const b = r1.getStateId("minecraft:oak_stairs", { facing: "east", half: "top" });
    expect(a).toBe(b);
    r2.getStateId("minecraft:oak_stairs", { facing: "east", half: "top" });
    expect(r1.computeRegistryHash()).toBe(r2.computeRegistryHash());
  });
});

describe("Phase 0 — ChunkColumn / ChunkSection storage", () => {
  it("supports y=-64..191 (16 sections) with YZX layout and empty-section collapse", () => {
    expect(WORLD_MIN_Y).toBe(-64);
    expect(WORLD_MAX_Y).toBe(191);
    expect(SECTION_COUNT).toBe(16);
    expect(localIndex(3, 5, 7)).toBe((5 << 8) | (7 << 4) | 3);

    const store = new ChunkStore();
    const col = store.getOrCreateChunk(0, 0);
    expect(col.sections.every((s) => s === null)).toBe(true);

    store.setBlock(2, -64, 3, 1);
    store.setBlock(2, 191, 3, 2);
    expect(store.getBlock(2, -64, 3)).toBe(1);
    expect(store.getBlock(2, 191, 3)).toBe(2);
    expect(col.sections[0]).not.toBeNull();
    expect(col.sections[15]).not.toBeNull();

    // Remove blocks -> sections collapse back to null
    store.setBlock(2, -64, 3, 0);
    expect(col.sections[0]).toBeNull();
  });

  it("builds a self-contained 18x18x18 SectionMeshInput including neighbor border blocks", () => {
    const store = new ChunkStore();
    store.setBlock(0, 0, 0, 5);
    store.setBlock(-1, 0, 0, 7); // west chunk border
    store.setBlock(0, 0, -1, 9); // north chunk border
    const input = store.buildSectionMeshInput(0, 0, 4); // y=0..15
    expect(input).not.toBeNull();
    expect(input!.blocks.length).toBe(18 * 18 * 18);
    expect(input!.skyLight.length).toBe(18 * 18 * 18);
    expect(input!.blockLight.length).toBe(18 * 18 * 18);
    expect(input!.biomes.length).toBe(18 * 18);
    // local (0,0,0) -> padded (1,1,1)
    expect(input!.blocks[1 * 324 + 1 * 18 + 1]).toBe(5);
    // west border (-1,0,0) -> padded (0,1,1)
    expect(input!.blocks[1 * 324 + 1 * 18 + 0]).toBe(7);
    // north border (0,0,-1) -> padded (1,1,0)
    expect(input!.blocks[1 * 324 + 0 * 18 + 1]).toBe(9);
  });
});

describe("Phase 0 — Incremental Sky & Block Lighting Fixtures", () => {
  it("Fixture 1 & 2: open sky is 15; fully enclosed cave is 0 sky and 0 block", () => {
    const { registry, store, lighting } = createLitWorld([[0, 0]]);
    const stone = registry.getStateId("minecraft:stone");

    // Enclose a 3x3x3 hollow chamber around (8, 10, 8)
    for (let x = 6; x <= 10; x++) {
      for (let y = 8; y <= 12; y++) {
        for (let z = 6; z <= 10; z++) {
          const isShell = x === 6 || x === 10 || y === 8 || y === 12 || z === 6 || z === 10;
          if (isShell) store.setBlock(x, y, z, stone);
        }
      }
    }
    finalizeChunks(store, lighting);

    expect(store.getSkyLight(8, 20, 8)).toBe(15);
    expect(store.getSkyLight(8, 10, 8)).toBe(0);
    expect(store.getBlockLight(8, 10, 8)).toBe(0);
  });

  it("Fixture 3: 3-block overhang attenuates sky light horizontally under roof", () => {
    const { registry, store, lighting } = createLitWorld([[0, 0]]);
    const stone = registry.getStateId("minecraft:stone");
    for (let x = 2; x <= 12; x++) {
      store.setBlock(x, 10, 5, stone);
      store.setBlock(x, 10, 6, stone);
      store.setBlock(x, 10, 7, stone);
    }
    finalizeChunks(store, lighting);

    expect(store.getSkyLight(7, 9, 4)).toBe(15); // open air adjacent
    expect(store.getSkyLight(7, 9, 5)).toBe(14); // 1 block under overhang
    expect(store.getSkyLight(7, 9, 6)).toBe(13); // 2 blocks under overhang
  });

  it("Fixture 4: 3-layer oak and spruce leaf canopies attenuate sky light by 1 per layer", () => {
    const { registry, store, lighting } = createLitWorld([[0, 0]]);
    const oakLeaves = registry.getStateId("minecraft:oak_leaves");
    const spruceLeaves = registry.getStateId("minecraft:spruce_leaves");

    for (let x = 2; x <= 6; x++) {
      for (let z = 2; z <= 6; z++) {
        store.setBlock(x, 12, z, oakLeaves);
        store.setBlock(x, 11, z, oakLeaves);
        store.setBlock(x, 10, z, oakLeaves);
      }
    }
    for (let x = 9; x <= 13; x++) {
      for (let z = 2; z <= 6; z++) {
        store.setBlock(x, 12, z, spruceLeaves);
        store.setBlock(x, 11, z, spruceLeaves);
        store.setBlock(x, 10, z, spruceLeaves);
      }
    }
    finalizeChunks(store, lighting);

    expect(store.getSkyLight(4, 12, 4)).toBe(14);
    expect(store.getSkyLight(4, 11, 4)).toBe(13);
    expect(store.getSkyLight(4, 10, 4)).toBe(12);
    // Spruce leaves previously broken as opaque=true in legacy engine
    expect(store.getSkyLight(11, 12, 4)).toBe(14);
    expect(store.getSkyLight(11, 11, 4)).toBe(13);
    expect(store.getSkyLight(11, 10, 4)).toBe(12);
  });

  it("Fixture 5 & 6: water attenuates sky light by 2/block; glass passes sky light with 0 attenuation", () => {
    const { registry, store, lighting } = createLitWorld([[0, 0]]);
    const water = registry.getStateId("minecraft:water");
    const glass = registry.getStateId("minecraft:glass");
    const stone = registry.getStateId("minecraft:stone");

    // Wide water pool so side-fill doesn't mask vertical attenuation
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        store.setBlock(x, 10, z, water);
        store.setBlock(x, 9, z, water);
        store.setBlock(x, 8, z, water);
      }
    }
    // Isolated glass roof column above enclosed stone shaft
    for (let x = 6; x <= 8; x++) {
      for (let z = 6; z <= 8; z++) {
        for (let y = 14; y <= 18; y++) {
          if (x === 7 && z === 7 && y === 18) store.setBlock(x, y, z, glass);
          else if (x === 7 && z === 7) continue;
          else store.setBlock(x, y, z, stone);
        }
      }
    }
    finalizeChunks(store, lighting);

    expect(store.getSkyLight(2, 10, 2)).toBe(13);
    expect(store.getSkyLight(2, 9, 2)).toBe(11);
    expect(store.getSkyLight(2, 8, 2)).toBe(9);
    expect(store.getSkyLight(7, 17, 7)).toBe(15); // directly under glass roof
    expect(store.getSkyLight(7, 15, 7)).toBe(15); // glass column passes 15 downward
  });

  it("Fixture 7: torch add and remove next to a surviving lantern inside a dark cave", () => {
    const { registry, store, lighting } = createLitWorld([[0, 0]]);
    const stone = registry.getStateId("minecraft:stone");
    const torch = registry.getStateId("minecraft:torch");
    const lantern = registry.getStateId("minecraft:lantern");

    // Hollow sealed box x:1..14, y:1..9, z:1..14
    for (let x = 1; x <= 14; x++) {
      for (let y = 1; y <= 9; y++) {
        for (let z = 1; z <= 14; z++) {
          if (x === 1 || x === 14 || y === 1 || y === 9 || z === 1 || z === 14) {
            store.setBlock(x, y, z, stone);
          }
        }
      }
    }
    finalizeChunks(store, lighting);
    expect(store.getBlockLight(5, 5, 5)).toBe(0);

    // Place torch at (5,5,5)
    const e1 = store.setBlock(5, 5, 5, torch)!;
    lighting.onBlockChanged(5, 5, 5, e1.oldStateId, e1.newStateId);
    lighting.flush();
    expect(store.getBlockLight(5, 5, 5)).toBe(14);
    expect(store.getBlockLight(8, 5, 5)).toBe(11);

    // Place surviving lantern at (8,5,5)
    const e2 = store.setBlock(8, 5, 5, lantern)!;
    lighting.onBlockChanged(8, 5, 5, e2.oldStateId, e2.newStateId);
    lighting.flush();
    expect(store.getBlockLight(8, 5, 5)).toBe(14);
    expect(store.getBlockLight(5, 5, 5)).toBe(14);

    // Remove torch at (5,5,5) -> lantern at (8,5,5) must keep lighting (5,5,5) at 11!
    const e3 = store.setBlock(5, 5, 5, 0)!;
    lighting.onBlockChanged(5, 5, 5, e3.oldStateId, e3.newStateId);
    lighting.flush();
    expect(store.getBlockLight(8, 5, 5)).toBe(14);
    expect(store.getBlockLight(5, 5, 5)).toBe(11);
    expect(store.getBlockLight(3, 5, 5)).toBe(9);
  });

  it("Fixture 8: cross-chunk-border torch & roof add/remove propagate seamlessly", () => {
    const { registry, store, lighting } = createLitWorld([[0, 0], [1, 0]]);
    const stone = registry.getStateId("minecraft:stone");
    const torch = registry.getStateId("minecraft:torch");

    // Place torch at x=15 (chunk 0 edge), check x=16,17 (chunk 1)
    finalizeChunks(store, lighting);
    const addTorch = store.setBlock(15, 20, 8, torch)!;
    lighting.onBlockChanged(15, 20, 8, addTorch.oldStateId, addTorch.newStateId);
    lighting.flush();
    expect(store.getBlockLight(15, 20, 8)).toBe(14);
    expect(store.getBlockLight(16, 20, 8)).toBe(13);
    expect(store.getBlockLight(17, 20, 8)).toBe(12);

    // Remove torch across border -> chunk 1 light clears to 0
    const remTorch = store.setBlock(15, 20, 8, 0)!;
    lighting.onBlockChanged(15, 20, 8, remTorch.oldStateId, remTorch.newStateId);
    lighting.flush();
    expect(store.getBlockLight(16, 20, 8)).toBe(0);
    expect(store.getBlockLight(17, 20, 8)).toBe(0);

    // Place opaque stone roof at (15, 10, 8) and remove it -> sky light restores
    const addRoof = store.setBlock(15, 10, 8, stone)!;
    lighting.onBlockChanged(15, 10, 8, addRoof.oldStateId, addRoof.newStateId);
    lighting.flush();
    expect(store.getSkyLight(15, 10, 8)).toBe(0);

    const remRoof = store.setBlock(15, 10, 8, 0)!;
    lighting.onBlockChanged(15, 10, 8, remRoof.oldStateId, remRoof.newStateId);
    lighting.flush();
    expect(store.getSkyLight(15, 10, 8)).toBe(15);
    expect(store.getSkyLight(15, 9, 8)).toBe(15);
  });

  it("Fixture 9: bottom slab directional occlusion blocks downward light without marking whole cell opaque", () => {
    const { registry, store, lighting } = createLitWorld([[0, 0]]);
    const stone = registry.getStateId("minecraft:stone");
    const slabBottom = registry.getStateId("minecraft:oak_slab", { type: "bottom" });
    const torch = registry.getStateId("minecraft:torch");

    // Chamber where (5,5,5) holds bottom slab directly above dark (5,4,5)
    for (let x = 3; x <= 7; x++) {
      for (let z = 3; z <= 7; z++) {
        store.setBlock(x, 6, z, stone);
        store.setBlock(x, 3, z, stone);
      }
    }
    store.setBlock(5, 5, 5, slabBottom);
    store.setBlock(5, 5, 6, torch);
    finalizeChunks(store, lighting);

    // Horizontal light passes into slab (5,5,5) because bottom slab open faces are horizontal
    expect(store.getBlockLight(5, 5, 5)).toBe(13);
    // Direct downward crossing through FACE_NY is blocked by slabBottom
    expect(store.getBlockLight(5, 4, 5)).toBeLessThan(store.getBlockLight(5, 5, 5));
  });
});

describe("Phase 0 — ScheduledTickQueue, Replay Contract, SceneImportAdapter & Determinism", () => {
  it("pops scheduled ticks strictly ordered by (executeTick, priority, sequenceId)", () => {
    const q = new ScheduledTickQueue();
    q.schedule(10, 1, 0, 0, 0, "fluid", 1);
    q.schedule(5, 2, 1, 0, 0, "redstone", 2);
    q.schedule(5, 1, 2, 0, 0, "block", 3);
    q.schedule(5, 1, 3, 0, 0, "block", 4);

    const due = q.popDue(5);
    expect(due.map((e) => e.stateId)).toEqual([3, 4, 2]);
    expect(q.size).toBe(1);
    expect(q.popDue(10).map((e) => e.stateId)).toEqual([1]);
  });

  it("verifies .zcrep v1 contract constants and quantization helpers", () => {
    expect(ZCREP_MAGIC).toBe("ZCRP");
    expect(ZCREP_FORMAT_VERSION).toBe(1);
    expect(ZCREP_TICK_BLOCK_INTERVAL).toBe(20);
    expect(ZCREP_CHECKPOINT_INTERVAL).toBe(100);
    expect(dequantizePos(quantizePos(12.345))).toBeCloseTo(12.345, 3);
    expect(decodeAngleByte(encodeAngleByte(180))).toBeCloseTo(180, 0);
  });

  it("imports samples/village.scene.json cleanly through SceneImportAdapter", () => {
    const villageJson = readFileSync(resolve(REPO_ROOT, "samples/village.scene.json"), "utf8");
    const village = JSON.parse(villageJson) as Scene;
    const imported = sceneToChunkWorld(village);

    expect(imported.blockCount).toBe(village.world.storage.blocks.length);
    expect(imported.store.columns.size).toBeGreaterThan(0);

    const exported = chunkWorldToScene(imported.store, imported.registry);
    expect(exported.world.storage.blocks.length).toBe(village.world.storage.blocks.length);
  });

  it("produces identical deterministic state hash and isolated PRNG sequences", () => {
    const run = () => {
      const rng = createWorldRngStreams(123456);
      const { registry, store, lighting } = createLitWorld([[0, 0], [1, 0]]);
      const stone = registry.getStateId("minecraft:stone");
      const torch = registry.getStateId("minecraft:torch");
      for (let i = 0; i < 25; i++) {
        const x = rng.terrain.nextInt(0, 20);
        const z = rng.terrain.nextInt(0, 12);
        const y = rng.terrain.nextInt(0, 8);
        store.setBlock(x, y, z, i % 5 === 0 ? torch : stone);
      }
      finalizeChunks(store, lighting);
      return computeWorldStateHash(store, {
        tick: 100,
        dayTime: 6000,
        playerPos: [1.5, 4.0, 2.25],
        includeLighting: true,
      });
    };
    const h1 = run();
    const h2 = run();
    expect(h1).toBe(h2);
    expect(SECTION_SIZE).toBe(16);
  });
});
