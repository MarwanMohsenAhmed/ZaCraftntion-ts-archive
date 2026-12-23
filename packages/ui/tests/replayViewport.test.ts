import { describe, expect, it } from "vitest";
import { GameWorld } from "@minecraft-animation-engine/core";
import { PlayRuntime } from "../src/game/playRuntime.js";
import { ReplayStudioController } from "../src/replay/replayStudioApp.js";
import { SectionSyncTracker } from "../src/replay/replayViewport.js";

function parseZipEntryNames(zipBytes: Uint8Array): string[] {
  const names: string[] = [];
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let off = 0;
  const dec = new TextDecoder();
  while (off + 30 <= zipBytes.length) {
    const sig = view.getUint32(off, true);
    if (sig !== 0x04034b50) break; // local file header
    const compSize = view.getUint32(off + 18, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = dec.decode(zipBytes.subarray(off + 30, off + 30 + nameLen));
    names.push(name);
    off += 30 + nameLen + extraLen + compSize;
  }
  return names;
}

describe("Final-v3 — Replay 3D Viewport Sync & Real PNG-ZIP / WebM Export", () => {
  it("tracks dirty/changed sections incrementally on load, unchanged tick, and block edits", () => {
    const w = new GameWorld({ seed: 55 });
    const stone = w.registry.getStateId("minecraft:stone");
    w.setBlock(0, 1, 0, stone, false);
    w.setBlock(16, 1, 0, stone, false);

    const tracker = new SectionSyncTracker();
    // Initial load enqueues both sections
    const d1 = tracker.diff(w);
    expect(d1.remesh.length).toBe(2);

    // Unchanged scrub remeshes 0 sections
    const d2 = tracker.diff(w);
    expect(d2.remesh.length).toBe(0);

    // Edit in chunk (0,0) only remeshes chunk (0,0), not (1,0)
    w.setBlock(1, 1, 0, stone, false);
    const d3 = tracker.diff(w);
    expect(d3.remesh.length).toBe(1);
    expect(d3.remesh[0]!.cx).toBe(0);
  });

  it("exports real PNG frame entries plus replay-manifest.json and reports honest WebM fallback", async () => {
    const rt = new PlayRuntime({ seed: 303, creative: true, renderDistance: 2 });
    rt.toggleRecording();
    for (let t = 0; t < 4; t++) {
      rt.stepTick({
        tick: rt.world.tick + 1,
        moveX: 0,
        moveZ: -1,
        yawDeg: 0,
        pitchDeg: 0,
        jump: false,
        sneak: false,
        sprint: false,
        attack: false,
        use: false,
      });
    }
    const stop = rt.toggleRecording();
    const studio = new ReplayStudioController();
    studio.loadZcrepBytes(stop.bytes!);

    // Minimal valid 8-byte PNG signature stub returned by canvas capture callback
    const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { zipBytes, frameCount } = studio.exportPngSequenceZip(() => pngSig, {
      startTick: 0,
      endTick: 4,
      stepTicks: 1,
    });
    expect(frameCount).toBe(5);
    const names = parseZipEntryNames(zipBytes);
    expect(names).toContain("frame_00000.png");
    expect(names).toContain("frame_00004.png");
    expect(names).toContain("replay-manifest.json");

    // In Node (no canvas.captureStream/MediaRecorder), WebM reports clear fallback
    const webm = await studio.exportWebmVideo(null);
    expect(webm.supported).toBe(false);
    expect(webm.message).toMatch(/not supported/i);
    expect(webm.ffmpegFallback).toContain("ffmpeg");
  });

  it("reconstructs seeded terrain on load, applies edits in tick order, and leaves zero stale edits on backward/random seeks", () => {
    const rt = new PlayRuntime({ seed: 404, creative: true, renderDistance: 2 });
    // Pick a real non-air surface block generated near spawn (0, surfaceY, 0)
    let surfaceY = 64;
    for (let y = rt.world.store.maxY; y >= rt.world.store.minY; y--) {
      const id = rt.world.store.getBlock(0, y, 0);
      if (id !== 0) {
        surfaceY = y;
        break;
      }
    }
    const origBlock = rt.world.store.getBlock(0, surfaceY, 0);
    const placedBlock = rt.world.registry.getStateId("minecraft:oak_planks");
    expect(origBlock).not.toBe(0);
    expect(placedBlock).not.toBe(0);

    const idleInput = () => ({
      tick: rt.world.tick + 1,
      moveX: 0,
      moveZ: 0,
      yawDeg: 0,
      pitchDeg: 0,
      jump: false,
      sneak: false,
      sprint: false,
      attack: false,
      use: false,
    });

    rt.toggleRecording();
    // Tick 1..2: unmodified terrain
    rt.stepTick(idleInput());
    rt.stepTick(idleInput());
    // Tick 3: break generated surface block at (0, surfaceY, 0)
    rt.world.setBlock(0, surfaceY, 0, 0, true);
    rt.stepTick(idleInput());
    // Tick 4..5: keep broken
    rt.stepTick(idleInput());
    rt.stepTick(idleInput());
    // Tick 6: place oak_planks above it at (0, surfaceY + 1, 0)
    rt.world.setBlock(0, surfaceY + 1, 0, placedBlock, true);
    rt.stepTick(idleInput());
    // Tick 7..8: keep both edits
    rt.stepTick(idleInput());
    rt.stepTick(idleInput());

    const stop = rt.toggleRecording();
    expect(stop.bytes).toBeDefined();

    const studio = new ReplayStudioController(undefined, { renderDistance: 2 });
    studio.loadZcrepBytes(stop.bytes!);
    const epochAtLoad = studio.worldEpoch;

    // 1. At tick 0, previewWorld has substantial seeded terrain around spawn (never empty sky)
    expect(studio.previewWorld).not.toBeNull();
    expect(studio.previewWorld!.store.columns.size).toBeGreaterThanOrEqual(25);
    let nonAirCount = 0;
    for (let x = -8; x <= 8; x++) {
      for (let z = -8; z <= 8; z++) {
        for (let y = 55; y <= 75; y++) {
          if (studio.previewWorld!.store.getBlock(x, y, z) !== 0) nonAirCount++;
        }
      }
    }
    expect(nonAirCount).toBeGreaterThan(500);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY, 0)).toBe(origBlock);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY + 1, 0)).toBe(0);

    // 2. Scrub forward to tick 4 (after break, before place)
    studio.scrubTo(4);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY, 0)).toBe(0);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY + 1, 0)).toBe(0);

    // 3. Scrub forward to tick 8 (after both break and place)
    studio.scrubTo(8);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY, 0)).toBe(0);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY + 1, 0)).toBe(placedBlock);

    // 4. Scrub backward to tick 4 -> placedBlock MUST be gone (no stale edit)
    studio.scrubTo(4);
    expect(studio.worldEpoch).toBeGreaterThan(epochAtLoad);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY, 0)).toBe(0);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY + 1, 0)).toBe(0);

    // 5. Random seek back to tick 0 -> original generated block MUST be restored exactly
    studio.scrubTo(0);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY, 0)).toBe(origBlock);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY + 1, 0)).toBe(0);

    // 6. Random seek forward to tick 7 -> both edits applied on top of seeded terrain
    studio.scrubTo(7);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY, 0)).toBe(0);
    expect(studio.previewWorld!.store.getBlock(0, surfaceY + 1, 0)).toBe(placedBlock);

    // 7. Export PNG ZIP scrubs every tick and records real PNG entries + manifest
    const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const sampledTicks: number[] = [];
    const { zipBytes, frameCount } = studio.exportPngSequenceZip(
      (tick) => {
        sampledTicks.push(tick);
        return pngSig;
      },
      { startTick: 0, endTick: 8, stepTicks: 2 },
    );
    expect(frameCount).toBe(5);
    expect(sampledTicks).toEqual([0, 2, 4, 6, 8]);
    const names = parseZipEntryNames(zipBytes);
    expect(names).toContain("frame_00000.png");
    expect(names).toContain("frame_00004.png");
    expect(names).toContain("replay-manifest.json");
  });
});
