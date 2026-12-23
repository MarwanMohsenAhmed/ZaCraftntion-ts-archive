import { describe, expect, it } from "vitest";
import {
  GameWorld,
  decodeZcrep,
  encodeZcrep,
  revertTickDelta,
  seekWorldToTick,
} from "../src/index.js";

describe("Phase 4 — .zcrep v1 Codec & Replay Seek Benchmarks", () => {
  it("encodes, decodes, CRC-checks, and seeks a 60s (1,200-tick) replay accurately", () => {
    const w = new GameWorld({ seed: 777 });
    const stone = w.registry.getStateId("minecraft:stone");
    for (let x = -4; x <= 4; x++) {
      for (let z = -4; z <= 4; z++) {
        w.setBlock(x, 0, z, stone, false);
      }
    }
    for (const c of w.store.columns.values()) w.lighting.initializeChunk(c);
    w.lighting.flush();

    w.startRecording();
    for (let t = 1; t <= 1200; t++) {
      if (t === 150) w.setBlock(2, 1, 2, stone, false);
      if (t === 450) w.setBlock(2, 2, 2, stone, false);
      w.stepTick({
        tick: t,
        moveX: 0,
        moveZ: t % 200 < 100 ? -1 : 1,
        yawDeg: (t * 0.3) % 360,
        pitchDeg: 0,
        jump: t % 100 === 0,
        sneak: false,
        sprint: false,
        attack: false,
        use: false,
      });
    }
    const header = w.stopRecording();
    expect(header.totalTicks).toBe(1200);
    expect(w.recorder.checkpoints.length).toBeGreaterThanOrEqual(12);

    const bytes = encodeZcrep({
      header,
      checkpoints: w.recorder.checkpoints,
      deltas: w.recorder.deltas,
    });
    const decoded = decodeZcrep(bytes);
    expect(decoded.footerCrc32).toBe(decoded.computedCrc32);
    expect(decoded.archive.header.totalTicks).toBe(1200);

    // Corruption detection
    const corrupted = new Uint8Array(bytes);
    corrupted[20] ^= 0xff;
    expect(() => decodeZcrep(corrupted)).toThrow(/CRC32/);

    // Seek benchmark (10 random seeks)
    const seekWorld = new GameWorld({ seed: 777 });
    const seekTimes: number[] = [];
    for (const target of [100, 350, 750, 1100, 500, 200, 950, 600, 1200, 160]) {
      seekTimes.push(seekWorldToTick(decoded.archive, target, seekWorld));
    }
    seekTimes.sort((a, b) => a - b);
    const p95 = seekTimes[Math.floor(seekTimes.length * 0.95)]!;
    console.log(`[zcrep 60s] bytes=${bytes.length} checkpoints=${decoded.archive.checkpoints.length} seek_p95=${p95.toFixed(2)}ms`);
    expect(p95).toBeLessThan(50);

    // Verify block state at tick 460
    seekWorldToTick(decoded.archive, 460, seekWorld);
    expect(seekWorld.store.getBlock(2, 1, 2)).toBe(stone);
    expect(seekWorld.store.getBlock(2, 2, 2)).toBe(stone);

    // Short backward scrub via revertTickDelta restores old block
    const d450 = decoded.archive.deltas.find((d) => d.tick === 450)!;
    revertTickDelta(seekWorld, d450);
    expect(seekWorld.store.getBlock(2, 2, 2)).toBe(0);
  });
});
