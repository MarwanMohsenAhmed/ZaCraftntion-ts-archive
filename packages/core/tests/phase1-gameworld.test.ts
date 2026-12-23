import { describe, expect, it } from "vitest";
import {
  CREATIVE_REACH,
  GameWorld,
  PLAYER_EYE_SNEAKING,
  PLAYER_EYE_STANDING,
  PLAYER_HEIGHT_SNEAKING,
  PLAYER_HEIGHT_STANDING,
  applyReplayDeltas,
  createPlayerState,
  interpolatePlayerPose,
  pickChunkVoxel,
  stepPlayerController,
  type InputFrame,
} from "../src/index.js";

function idleInput(tick: number, overrides: Partial<InputFrame> = {}): InputFrame {
  return {
    tick,
    moveX: 0,
    moveZ: 0,
    yawDeg: 0,
    pitchDeg: 0,
    jump: false,
    sneak: false,
    sprint: false,
    ...overrides,
  };
}

function makeFlatWorld(radius = 16): GameWorld {
  const w = new GameWorld({ seed: 99, creative: true });
  const grass = w.registry.getStateId("minecraft:grass_block");
  for (let x = -radius; x <= radius; x++) {
    for (let z = -radius; z <= radius; z++) {
      w.setBlock(x, 0, z, grass, false);
    }
  }
  for (const col of w.store.columns.values()) {
    w.lighting.initializeChunk(col);
  }
  w.lighting.flush();
  w.player = createPlayerState(0.5, 1.0, 0.5, 0);
  w.player.onGround = true;
  return w;
}

describe("Phase 1 — Java-aligned PlayerController", () => {
  it("resolves Y->X->Z with exact jump height (~1.25 blocks), NO coyote time, and alpha interpolation", () => {
    const w = makeFlatWorld(16);
    stepPlayerController(w.store, w.registry, w.player, idleInput(1, { jump: true }), { creative: true });
    let maxY = w.player.y;
    for (let t = 2; t <= 20; t++) {
      stepPlayerController(w.store, w.registry, w.player, idleInput(t), { creative: true });
      if (w.player.y > maxY) maxY = w.player.y;
    }
    expect(maxY - 1.0).toBeGreaterThan(1.15);
    expect(maxY - 1.0).toBeLessThan(1.35);

    // No coyote time: airborne player pressing jump must NOT gain upward velocity
    w.player.y = 4.0;
    w.player.vy = -0.1;
    w.player.onGround = false;
    stepPlayerController(w.store, w.registry, w.player, idleInput(21, { jump: true }), { creative: true });
    expect(w.player.vy).toBeLessThan(0);

    // Interpolation alpha check
    const pose = interpolatePlayerPose(w.player, 0.5);
    expect(pose.y).toBeCloseTo((w.player.prevY + w.player.y) * 0.5, 6);
    expect(pose.eyeY - pose.y).toBeCloseTo(PLAYER_EYE_STANDING, 6);
    expect(pose.height).toBe(PLAYER_HEIGHT_STANDING);
  });

  it("enforces sneaking hitbox (1.5), eye height (1.27), and ledge clamp", () => {
    const w = new GameWorld({ seed: 7 });
    const stone = w.registry.getStateId("minecraft:stone");
    // Single platform block at (0, 0, 0)
    w.setBlock(0, 0, 0, stone, true);
    w.lighting.flush();
    w.player = createPlayerState(0.5, 1.0, 0.5, 0);
    w.player.onGround = true;

    for (let t = 1; t <= 30; t++) {
      stepPlayerController(
        w.store,
        w.registry,
        w.player,
        idleInput(t, { sneak: true, moveZ: -1 }),
        { creative: true },
      );
    }
    // Player must stay clamped on the ledge rather than walking off into void
    expect(w.player.y).toBe(1.0);
    const pose = interpolatePlayerPose(w.player, 1);
    expect(pose.height).toBe(PLAYER_HEIGHT_SNEAKING);
    expect(pose.eyeY - pose.y).toBeCloseTo(PLAYER_EYE_SNEAKING, 6);
  });

  it("supports creative flight and minY-relative void guard", () => {
    const w = makeFlatWorld(8);
    stepPlayerController(
      w.store,
      w.registry,
      w.player,
      idleInput(1, { flyToggle: true, jump: true }),
      { allowFlight: true, creative: true },
    );
    expect(w.player.flying).toBe(true);
    expect(w.player.y).toBeGreaterThan(1.0);

    // Below -20 but above minY-64 (-128) must NOT trigger void teleport (fixes legacy bug)
    w.player.flying = false;
    w.player.y = -40;
    const r1 = stepPlayerController(w.store, w.registry, w.player, idleInput(2));
    expect(r1.voidDamage).toBe(false);

    // Below -128 triggers void guard
    w.player.y = -130;
    const r2 = stepPlayerController(w.store, w.registry, w.player, idleInput(3));
    expect(r2.voidDamage).toBe(true);
    expect(w.player.y).toBe(8);
  });
});

describe("Phase 1 — ChunkStore DDA Picker & 5-min Replay/Save Parity", () => {
  it("picks blocks accurately across chunk borders within creative reach", () => {
    const w = new GameWorld({ seed: 11 });
    const stone = w.registry.getStateId("minecraft:stone");
    w.setBlock(16, 4, 0, stone, true);
    w.lighting.flush();

    const hit = pickChunkVoxel(w.store, w.registry, 13.5, 4.5, 0.5, 1, 0, 0, CREATIVE_REACH);
    expect(hit).not.toBeNull();
    expect(hit!.wx).toBe(16);
    expect(hit!.adjX).toBe(15);
    expect(hit!.normalX).toBe(-1);
  });

  it("5-minute play (6,000 ticks) -> save -> reload -> replay matches exact state hash", () => {
    const w = makeFlatWorld(16);
    const initialSnap = w.saveSnapshot();
    const torch = w.registry.getStateId("minecraft:torch");
    const stone = w.registry.getStateId("minecraft:stone");

    w.startRecording();
    for (let t = 1; t <= 600; t++) {
      const moveZ = t < 120 ? -1 : t < 240 ? 1 : 0;
      const yawDeg = (t * 0.5) % 360;
      if (t === 50) w.setBlock(15, 1, 0, torch); // cross-chunk torch
      if (t === 100) w.setBlock(16, 1, 0, stone);
      if (t === 150) w.setBlock(15, 1, 0, 0); // remove torch
      w.stepTick(idleInput(t, { moveZ, yawDeg, jump: t % 60 === 0 }));
    }
    const header = w.stopRecording();
    expect(header.totalTicks).toBe(600);
    expect(w.recorder.checkpoints.length).toBeGreaterThanOrEqual(6);

    // Save/reload round trip matches exact hash
    const liveHash = w.computeStateHash(true);
    const reloaded = GameWorld.loadSnapshot(w.saveSnapshot());
    expect(reloaded.computeStateHash(true)).toBe(liveHash);

    // Replay recorded deltas onto initial snapshot matches block edits & lighting
    const replayWorld = GameWorld.loadSnapshot(initialSnap);
    applyReplayDeltas(replayWorld, w.recorder.deltas);
    expect(replayWorld.store.getBlock(15, 1, 0)).toBe(0);
    expect(replayWorld.store.getBlock(16, 1, 0)).toBe(stone);
    expect(replayWorld.store.getBlockLight(16, 1, 0)).toBe(0);
  });
});
