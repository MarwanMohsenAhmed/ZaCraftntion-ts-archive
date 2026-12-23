import { describe, expect, it } from "vitest";
import {
  ChunkStore,
  PISTON_PUSH_LIMIT,
  LIVE_TNT_FUSE_TICKS,
  TORCH_BURNOUT_LIMIT,
  createDefaultBlockRegistry,
  isInfiniteWaterFormation,
  recordTorchToggle,
  resolveFluidReaction,
  stepFallingBlocks,
  stepFluidWave,
  stepPrimedTnt,
  triggerPiston,
  type FallingBlockEntity,
  type FluidCell,
  type PrimedTntEntity,
  type TorchBurnoutState,
} from "../src/index.js";

describe("Phase 5 — Live Fluids, Redstone, Falling Blocks & TNT", () => {
  it("resolves cobblestone generator and obsidian reactions deterministically", () => {
    const reg = createDefaultBlockRegistry();
    const store = new ChunkStore();
    const stone = reg.getStateId("minecraft:stone");
    store.setBlock(0, 0, 0, stone, true);
    store.setBlock(1, 0, 0, stone, true);
    store.setBlock(2, 0, 0, stone, true);

    expect(resolveFluidReaction("lava", 0, "water", false)).toBe("obsidian");
    expect(resolveFluidReaction("lava", 1, "water", false)).toBe("cobblestone");
    expect(resolveFluidReaction("lava", 0, "water", true)).toBe("stone");

    const map = new Map<string, FluidCell>([
      ["0,1,0", { kind: "water", level: 0 }],
      ["1,1,0", { kind: "lava", level: 1 }],
    ]);
    const res = stepFluidWave(store, reg, map);
    expect(res.reactions.some((r) => r.result === "cobblestone")).toBe(true);
  });

  it("detects infinite water source formation", () => {
    const map = new Map<string, FluidCell>([
      ["0,1,0", { kind: "water", level: 0 }],
      ["2,1,0", { kind: "water", level: 0 }],
    ]);
    expect(isInfiniteWaterFormation(map, true, 1, 1, 0)).toBe(true);
    expect(isInfiniteWaterFormation(map, false, 1, 1, 0)).toBe(false);
  });

  it("enforces piston push limit (12) and sticky piston pull", () => {
    const reg = createDefaultBlockRegistry();
    const store = new ChunkStore();
    const stone = reg.getStateId("minecraft:stone");
    for (let i = 1; i <= PISTON_PUSH_LIMIT + 1; i++) {
      store.setBlock(i, 5, 0, stone, true);
    }
    expect(triggerPiston(store, reg, 0, 5, 0, 1, 0, 0, true, false).ok).toBe(false);

    // Clear 13th block -> push succeeds
    store.setBlock(PISTON_PUSH_LIMIT + 1, 5, 0, 0, true);
    const push = triggerPiston(store, reg, 0, 5, 0, 1, 0, 0, true, false);
    expect(push.ok).toBe(true);
    expect(push.moved).toBe(PISTON_PUSH_LIMIT);

    // Sticky pull retracts block at x=2 back to x=1
    store.setBlock(1, 5, 0, 0, true);
    const pull = triggerPiston(store, reg, 0, 5, 0, 1, 0, 0, false, true);
    expect(pull.moved).toBe(1);
    expect(store.getBlock(1, 5, 0)).toBe(stone);
  });

  it("triggers redstone torch burnout after rapid toggles", () => {
    const state: TorchBurnoutState = { toggleTicks: [], burnedOut: false };
    for (let i = 0; i < TORCH_BURNOUT_LIMIT; i++) {
      recordTorchToggle(state, i * 2);
    }
    expect(state.burnedOut).toBe(true);
  });

  it("drops falling sand and explodes primed TNT while preserving bedrock", () => {
    const reg = createDefaultBlockRegistry();
    const store = new ChunkStore();
    const stone = reg.getStateId("minecraft:stone");
    const sand = reg.getStateId("minecraft:sand");
    const bedrock = reg.getStateIdByKey("minecraft:bedrock");

    store.setBlock(0, 0, 0, bedrock || stone, true);
    store.setBlock(0, 1, 0, stone, true);
    store.setBlock(1, 1, 0, stone, true);

    const falling: FallingBlockEntity[] = [{ id: 1, stateId: sand, x: 0.5, y: 5, z: 0.5, vy: 0 }];
    let landed = 0;
    for (let t = 0; t < 40; t++) landed += stepFallingBlocks(store, reg, falling);
    expect(landed).toBe(1);
    expect(store.getBlock(0, 2, 0)).toBe(sand);

    const tnts: PrimedTntEntity[] = [{ id: 2, x: 0.5, y: 2.5, z: 0.5, fuseTicks: LIVE_TNT_FUSE_TICKS, power: 2.5 }];
    let destroyed = 0;
    for (let t = 0; t < LIVE_TNT_FUSE_TICKS; t++) destroyed += stepPrimedTnt(store, reg, tnts);
    expect(destroyed).toBeGreaterThan(0);
    if (bedrock !== 0) expect(store.getBlock(0, 0, 0)).toBe(bedrock);
  });
});
