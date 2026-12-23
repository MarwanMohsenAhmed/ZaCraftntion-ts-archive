import { describe, expect, it } from "vitest";
import { ChunkLightEngine, ChunkStore, createDefaultBlockRegistry } from "@minecraft-animation-engine/core";
import {
  ATLAS256_CAPACITY,
  ATLAS256_HEIGHT,
  ATLAS256_WIDTH,
  MeshScheduler,
  generateBlockAtlas256Pixels,
  getAtlas256TileUv,
  meshSection,
} from "../src/index.js";

describe("Phase 1 — 16x16 Expanded Atlas & Stateless Worker SectionMesher", () => {
  it("generates a 256x256 (256-tile) procedural atlas preserving legacy and extended tiles", () => {
    expect(ATLAS256_CAPACITY).toBe(256);
    const pixels = generateBlockAtlas256Pixels();
    expect(pixels.length).toBe(ATLAS256_WIDTH * ATLAS256_HEIGHT * 4);
    const [u0, v0, u1, v1] = getAtlas256TileUv(69); // coal_ore
    expect(u1).toBeGreaterThan(u0);
    expect(v1).toBeGreaterThan(v0);
  });

  it("meshes ChunkStore sections into transferable buffers with empty-layer omission", () => {
    const registry = createDefaultBlockRegistry();
    const store = new ChunkStore();
    const lighting = new ChunkLightEngine(store, registry);
    const stone = registry.getStateId("minecraft:stone");
    const torch = registry.getStateId("minecraft:torch");

    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        store.setBlock(x, 0, z, stone, true);
      }
    }
    store.setBlock(8, 1, 8, torch, true);
    for (const col of store.columns.values()) lighting.initializeChunk(col);
    lighting.flush();

    const input = store.buildSectionMeshInput(0, 0, 4)!; // y=0..15
    const out = meshSection(input, registry);
    expect(out.layers.length).toBe(2); // opaque + cutout (translucent & emissive omitted!)
    expect(out.transferables.length).toBe(14); // 7 typed arrays per layer

    const opaque = out.layers.find((l) => l.layer === "opaque")!;
    expect(opaque.positions.length).toBeGreaterThan(0);
    expect(opaque.lights.length).toBe((opaque.positions.length / 3) * 2);
    expect(opaque.shades.length).toBe(opaque.positions.length / 3);
    expect(opaque.tints.length).toBe(opaque.positions.length);
  });

  it("prioritizes player edits inside frustum and cancels stale meshVersion results", () => {
    const sched = new MeshScheduler();
    sched.enqueue({ cx: 4, cz: 4, sy: 4, meshVersion: 1, distSq: 32, inFrustum: false, isPlayerEdit: false });
    sched.enqueue({ cx: 0, cz: 0, sy: 4, meshVersion: 2, distSq: 0, inFrustum: true, isPlayerEdit: true });
    sched.enqueue({ cx: 0, cz: 0, sy: 4, meshVersion: 1, distSq: 0, inFrustum: true, isPlayerEdit: false }); // stale

    expect(sched.isResultFresh(0, 0, 4, 1)).toBe(false);
    expect(sched.isResultFresh(0, 0, 4, 2)).toBe(true);
    const first = sched.next()!;
    expect(first.cx).toBe(0);
    expect(first.meshVersion).toBe(2);

    sched.cancelChunk(4, 4);
    expect(sched.pendingCount).toBe(0);
  });
});
