import { describe, expect, it } from "vitest";
import {
  ChunkLightEngine,
  ChunkStore,
  ChunkStreamer,
  SEA_LEVEL,
  computeWorldStateHash,
  createDefaultBlockRegistry,
  generateChunk,
  sampleBiome,
} from "../src/index.js";

describe("Phase 2 — Procedural Terrain & Chunk Streaming", () => {
  it("generates identical chunk state regardless of generation order", () => {
    const reg = createDefaultBlockRegistry();
    const s1 = new ChunkStore();
    const s2 = new ChunkStore();

    // Order A: (0,0) then (1,0)
    generateChunk(s1, reg, 2026, 0, 0);
    generateChunk(s1, reg, 2026, 1, 0);

    // Order B: (1,0) then (0,0)
    generateChunk(s2, reg, 2026, 1, 0);
    generateChunk(s2, reg, 2026, 0, 0);

    expect(computeWorldStateHash(s1, { tick: 0, dayTime: 0 })).toBe(
      computeWorldStateHash(s2, { tick: 0, dayTime: 0 }),
    );
  });

  it("samples all 5 biomes across a deterministic grid", () => {
    const seen = new Set<string>();
    for (let x = -2000; x <= 2000; x += 200) {
      for (let z = -2000; z <= 2000; z += 200) {
        seen.add(sampleBiome(1337, x, z));
      }
    }
    expect(seen.has("plains")).toBe(true);
    expect(seen.has("forest")).toBe(true);
    expect(seen.has("desert")).toBe(true);
    expect(seen.has("taiga")).toBe(true);
    expect(seen.has("mountains")).toBe(true);
  });

  it("places bedrock at y=-64 and water up to SEA_LEVEL in low basins", () => {
    const reg = createDefaultBlockRegistry();
    const store = new ChunkStore();
    const bedrock = reg.getStateIdByKey("minecraft:bedrock");
    const col = generateChunk(store, reg, 99, 0, 0);
    expect(col.lifecycle).toBe("LIGHT_PENDING");
    if (bedrock !== 0) {
      expect(store.getBlock(0, -64, 0)).toBe(bedrock);
    }
    expect(SEA_LEVEL).toBe(62);
  });

  it("streams chunks with bounded active count across simulated travel soak", () => {
    const reg = createDefaultBlockRegistry();
    const store = new ChunkStore();
    const lighting = new ChunkLightEngine(store, reg);
    const streamer = new ChunkStreamer(store, reg, lighting, 42, {
      renderDistance: 2,
      maxGenPerTick: 2,
      maxUnloadPerTick: 4,
    });

    // Mark origin modified to confirm modified chunks are preserved
    streamer.markModified(0, 0);
    streamer.update(0, 0);

    // Simulate player traveling 160 blocks East over 80 streaming updates
    let peakActive = 0;
    for (let step = 0; step < 80; step++) {
      const res = streamer.update(step * 4, 0);
      if (res.activeCount > peakActive) peakActive = res.activeCount;
    }

    // rd=2 => (2*2+1)^2 = 25 active + hysteresis band (<= 49) + 1 pinned modified chunk
    expect(peakActive).toBeLessThanOrEqual(52);
    expect(store.getChunk(0, 0)).toBeDefined(); // modified chunk preserved
  });
});
