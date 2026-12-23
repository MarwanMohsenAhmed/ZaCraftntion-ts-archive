import { describe, expect, it } from "vitest";
import { parseInitialMode } from "../src/appShell.js";
import { PlayRuntime } from "../src/game/playRuntime.js";
import { createChunkDirtyCallback } from "../src/game/gameApp.js";
import { MemoryStorageBackend } from "../src/game/worldStorage.js";
import { ReplayStudioController } from "../src/replay/replayStudioApp.js";

describe("Completion Pass — End-to-End Integration Wiring", () => {
  it("parses Title / Editor / Play / Replay modes from query string and hash", () => {
    expect(parseInitialMode("", "")).toBe("title");
    expect(parseInitialMode("?mode=play", "")).toBe("play");
    expect(parseInitialMode("?mode=replay", "")).toBe("replay");
    expect(parseInitialMode("", "#play")).toBe("play");
    expect(parseInitialMode("", "#replay")).toBe("replay");
  });

  it("bootstraps chunks, enqueues initial meshes, remeshes on edit, and unloads distant chunks", async () => {
    const dirty: string[] = [];
    const unloaded: string[] = [];
    const storage = new MemoryStorageBackend();
    const rt = new PlayRuntime({
      seed: 101,
      creative: true,
      renderDistance: 2,
      storage,
      callbacks: {
        onChunkMeshDirty: (cx, cz) => dirty.push(`${cx},${cz}`),
        onChunkUnloaded: (cx, cz) => unloaded.push(`${cx},${cz}`),
      },
    });

    // Spawn world is populated immediately (never empty sky)
    expect(rt.world.store.columns.size).toBeGreaterThanOrEqual(25);
    expect(dirty.length).toBeGreaterThanOrEqual(25);
    expect(rt.mobs.length).toBeGreaterThanOrEqual(4);

    // Block edit triggers dirty remesh callback
    dirty.length = 0;
    rt.markBlockDirty(0, 64, 0);
    expect(dirty.length).toBeGreaterThanOrEqual(1);

    // Moving far east triggers streaming unload callback
    for (let i = 0; i < 40; i++) {
      rt.world.player.x += 8;
      rt.stepTick({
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
    }
    expect(unloaded.length).toBeGreaterThan(0);

    // Wired Survival, Settings, Audio, and Storage systems
    expect(rt.craft("oak_planks", false)).toBe(true);
    expect(rt.craft("crafting_table", false)).toBe(true);
    rt.loadFurnaceAndSmelt();
    rt.rebind("jump", "KeyJ");
    expect(rt.settings.keybinds.jump).toBe("KeyJ");
    rt.updateSettings({ muted: true, fov: 90 });
    expect(rt.audio.play("place")).toBe(0);
    expect(rt.settings.fov).toBe(90);
    expect(await rt.saveWorldToStorage()).toBeGreaterThan(100);
    expect(await rt.loadWorldFromStorage()).toBe(true);
  });

  it("does not dereference GameApp.runtime during PlayRuntime bootstrap callbacks", () => {
    // Regression: PlayRuntime generates spawn chunks inside its constructor and
    // fires onChunkMeshDirty before GameApp assigns this.runtime. The old
    // callback read this.runtime.world and Play hung at Building terrain 0/25.
    const holder: { runtime?: PlayRuntime } = {};
    const enqueued: string[] = [];
    const onChunkMeshDirty = createChunkDirtyCallback(
      () => holder.runtime,
      (cx, cz) => {
        // Mirror GameApp.enqueueChunkMesh's runtime access.
        expect(holder.runtime!.world.store.getChunk(cx, cz)).toBeTruthy();
        enqueued.push(`${cx},${cz}`);
      },
    );

    const rt = new PlayRuntime({
      seed: 42,
      creative: true,
      renderDistance: 2,
      storage: new MemoryStorageBackend(),
      callbacks: { onChunkMeshDirty },
    });
    holder.runtime = rt;

    expect(enqueued).toEqual([]);
    const bootstrapDirty = rt.consumeDirtyChunks();
    expect(bootstrapDirty.length).toBeGreaterThanOrEqual(25);
    for (const key of bootstrapDirty) {
      const [cx, cz] = key.split(",").map(Number) as [number, number];
      onChunkMeshDirty(cx, cz, false);
    }
    expect(enqueued.length).toBe(bootstrapDirty.length);
  });

  it("flows Play -> Record -> .zcrep bytes -> Replay Studio load/scrub/step/spline/ZIP export", async () => {
    const storage = new MemoryStorageBackend();
    const rt = new PlayRuntime({ seed: 202, creative: true, renderDistance: 2, storage });

    // Start recording (F9)
    expect(rt.toggleRecording().recording).toBe(true);
    for (let t = 0; t < 40; t++) {
      rt.stepTick({
        tick: rt.world.tick + 1,
        moveX: 0,
        moveZ: -1,
        yawDeg: t * 2,
        pitchDeg: 0,
        jump: t === 5,
        sneak: false,
        sprint: false,
        attack: false,
        use: false,
      });
    }
    const stop = rt.toggleRecording();
    expect(stop.recording).toBe(false);
    expect(stop.bytes).toBeDefined();
    expect(await rt.saveReplayToStorage("take1", "Take 1")).toBe(true);

    // Open in Replay Studio
    const studio = new ReplayStudioController(storage);
    const loaded = await studio.loadFromStorage("take1");
    expect(loaded).not.toBeNull();
    expect(studio.totalTicks).toBe(40);

    studio.addCurrentCameraKeyframe([0, 70, 10], [0, 65, 0], 65);
    studio.scrubTo(20);
    studio.addCurrentCameraKeyframe([5, 72, 2], [0, 65, 0], 70);
    studio.scrubTo(40);
    studio.addCurrentCameraKeyframe([10, 70, -6], [0, 65, 0], 60);

    const mid = studio.scrubTo(10);
    expect(mid.camera).not.toBeNull();
    studio.stepFrame(1);
    expect(studio.currentTick).toBe(11);
    studio.stepFrame(-1);
    expect(studio.currentTick).toBe(10);
    studio.setSpeed(2);
    studio.setPlaying(true);
    studio.advancePlayback();
    expect(studio.currentTick).toBe(12);

    const { zipBytes, frameCount } = studio.exportPngSequenceZip(
      () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      { startTick: 0, endTick: 2, stepTicks: 1 },
    );
    expect(frameCount).toBe(3);
    expect(zipBytes.byteLength).toBeGreaterThan(50);
  });
});
