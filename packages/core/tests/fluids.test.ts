import { describe, expect, it } from "vitest";
import {
  applyOp,
  cloneScene,
  createDefaultScene,
  extractFluidGrid,
  fluidKey,
  getFluidEntityEffects,
  getFluidFlowVector,
  getPaletteEntryKey,
  simulateFluids,
  validateScene,
  type FluidCell,
  type FluidSimulationResult,
  type NonBatchOperation,
  type Scene,
  type Vec3,
} from "../src/index.js";

type Entry = {
  x: number;
  y: number;
  z: number;
  id: string;
  props?: Record<string, string>;
};

function buildScene(entries: Entry[]): Scene {
  const scene = createDefaultScene();
  const keys = new Map<string, number>([
    [getPaletteEntryKey("minecraft:air"), 0],
  ]);
  for (const entry of entries) {
    if (entry.id === "minecraft:air") {
      continue;
    }
    const key = getPaletteEntryKey(entry.id, entry.props);
    let index = keys.get(key);
    if (index === undefined) {
      index = scene.world.palette.length;
      scene.world.palette.push(
        entry.props !== undefined
          ? { id: entry.id, props: { ...entry.props } }
          : { id: entry.id }
      );
      keys.set(key, index);
    }
    scene.world.storage.blocks.push([entry.x, entry.y, entry.z, index]);
  }
  return scene;
}

function findBlock(
  scene: Scene,
  x: number,
  y: number,
  z: number
): { id: string; props?: Record<string, string> } | undefined {
  for (const block of scene.world.storage.blocks) {
    if (block[0] === x && block[1] === y && block[2] === z) {
      const entry = scene.world.palette[block[3]];
      return entry === undefined ? undefined : entry;
    }
  }
  return undefined;
}

function cellAt(scene: Scene, x: number, y: number, z: number): FluidCell | undefined {
  return extractFluidGrid(scene).get(fluidKey(x, y, z));
}

function floorEntries(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  y = -1,
  id = "minecraft:stone"
): Entry[] {
  const out: Entry[] = [];
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      out.push({ x, y, z, id });
    }
  }
  return out;
}

/** 1-wide channel along +X from the source at (0,0,0), floor through x=9, stone walls. */
function corridorScene(
  fluidId: string,
  sourceProps?: Record<string, string>
): Scene {
  const entries = floorEntries(-1, 9, -1, 1);
  for (let x = -1; x <= 9; x++) {
    entries.push({ x, y: 0, z: -1, id: "minecraft:stone" });
    entries.push({ x, y: 0, z: 1, id: "minecraft:stone" });
  }
  entries.push({ x: -1, y: 0, z: 0, id: "minecraft:stone" });
  entries.push({
    x: 0,
    y: 0,
    z: 0,
    id: fluidId,
    ...(sourceProps !== undefined ? { props: sourceProps } : {}),
  });
  return buildScene(entries);
}

/** Solid floor with two water/lava sources around a center hole at (0,0,0). */
function poolScene(fluidId: string): Scene {
  const entries = floorEntries(-6, 6, -6, 6);
  entries.push({ x: -1, y: 0, z: -1, id: "minecraft:stone" });
  entries.push({ x: -1, y: 0, z: 0, id: fluidId });
  entries.push({ x: 0, y: 0, z: -1, id: fluidId });
  return buildScene(entries);
}

function opPos(op: NonBatchOperation): Vec3 {
  if ("pos" in op) {
    return op.pos;
  }
  throw new Error(`Expected a block op with pos, got ${op.type}`);
}

function comparePos(a: Vec3, b: Vec3): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function expectSnapshotsSorted(result: FluidSimulationResult): void {
  for (const snapshot of result.snapshots) {
    for (let i = 1; i < snapshot.ops.length; i++) {
      const prev = opPos(snapshot.ops[i - 1] as NonBatchOperation);
      const cur = opPos(snapshot.ops[i] as NonBatchOperation);
      expect(comparePos(prev, cur)).toBeLessThan(0);
    }
    expect(snapshot.timeSeconds).toBe(snapshot.tick / 20);
  }
}

function replayOps(scene: Scene, ops: NonBatchOperation[]): Scene {
  let current = cloneScene(scene);
  for (const op of ops) {
    const applied = applyOp(current, op);
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      current = applied.scene;
    }
  }
  return current;
}

describe("extractFluidGrid", () => {
  it("reads source/flowing/falling props and ignores non-fluid blocks", () => {
    const scene = buildScene([
      { x: 0, y: 0, z: 0, id: "minecraft:water" },
      { x: 1, y: 0, z: 0, id: "minecraft:water", props: { level: "3" } },
      { x: 2, y: 0, z: 0, id: "minecraft:water", props: { level: "2", falling: "true" } },
      { x: 3, y: 0, z: 0, id: "minecraft:lava" },
      { x: 4, y: 0, z: 0, id: "minecraft:lava", props: { level: "9" } },
      { x: 5, y: 0, z: 0, id: "minecraft:lava", props: { level: "-2" } },
      { x: 6, y: 0, z: 0, id: "minecraft:water", props: { level: "abc" } },
      { x: 7, y: 0, z: 0, id: "minecraft:stone" },
    ]);

    const grid = extractFluidGrid(scene);
    expect(grid.size).toBe(7);
    expect(grid.get(fluidKey(0, 0, 0))).toEqual({ type: "water", level: 0, falling: false });
    expect(grid.get(fluidKey(1, 0, 0))).toEqual({ type: "water", level: 3, falling: false });
    expect(grid.get(fluidKey(2, 0, 0))).toEqual({ type: "water", level: 2, falling: true });
    expect(grid.get(fluidKey(3, 0, 0))).toEqual({ type: "lava", level: 0, falling: false });
    expect(grid.get(fluidKey(4, 0, 0))).toEqual({ type: "lava", level: 7, falling: false });
    expect(grid.get(fluidKey(5, 0, 0))).toEqual({ type: "lava", level: 0, falling: false });
    expect(grid.get(fluidKey(6, 0, 0))).toEqual({ type: "water", level: 0, falling: false });
    expect(grid.get(fluidKey(7, 0, 0))).toBeUndefined();
  });
});

describe("water spreading", () => {
  it("spreads one block every 5 ticks up to distance 7 and stops", () => {
    const scene = corridorScene("minecraft:water");
    const result = simulateFluids(scene, { maxTicks: 60 });

    expect(result.snapshots.map((s) => s.tick)).toEqual([5, 10, 15, 20, 25, 30, 35]);
    expect(result.snapshots[0]?.timeSeconds).toBe(0.25);
    expect(result.snapshots[0]?.ops).toEqual([
      { type: "block.set", pos: [1, 0, 0], blockId: "minecraft:water", props: { level: "1" } },
    ]);
    expectSnapshotsSorted(result);

    const finalGrid = extractFluidGrid(result.finalScene);
    expect(finalGrid.get(fluidKey(0, 0, 0))).toEqual({ type: "water", level: 0, falling: false });
    for (let x = 1; x <= 7; x++) {
      expect(finalGrid.get(fluidKey(x, 0, 0))).toEqual({
        type: "water",
        level: x,
        falling: false,
      });
    }
    expect(finalGrid.get(fluidKey(8, 0, 0))).toBeUndefined();
    expect(finalGrid.size).toBe(8);

    // Source keeps its original source representation (no level prop).
    expect(findBlock(result.finalScene, 0, 0, 0)?.props).toBeUndefined();

    // Intermediate snapshots reconstruct earlier states independently.
    expect(result.applySnapshot(0)).toEqual(scene);
    const afterOne = result.applySnapshot(1);
    expect(cellAt(afterOne, 1, 0, 0)).toEqual({ type: "water", level: 1, falling: false });
    expect(cellAt(afterOne, 2, 0, 0)).toBeUndefined();
    expect(() => result.applySnapshot(2)).not.toThrow();
    expect(result.applySnapshot(1)).toEqual(afterOne);
    expect(validateScene(result.finalScene).valid).toBe(true);
  });

  it("places a falling column below and does not spread horizontally until supported", () => {
    const scene = buildScene([
      ...floorEntries(-1, 1, -1, 1),
      { x: 0, y: 3, z: 0, id: "minecraft:water" },
    ]);
    const result = simulateFluids(scene, { maxTicks: 20 });

    expect(result.snapshots.map((s) => s.tick)).toEqual([5, 10, 15, 20]);
    // Tick 5: only the falling cell below the source changes; source props omitted.
    expect(result.snapshots[0]?.ops).toEqual([
      { type: "block.set", pos: [0, 2, 0], blockId: "minecraft:water", props: { falling: "true" } },
    ]);

    const grid = extractFluidGrid(result.finalScene);
    expect(grid.get(fluidKey(0, 3, 0))).toEqual({ type: "water", level: 0, falling: false });
    expect(grid.get(fluidKey(0, 2, 0))).toEqual({ type: "water", level: 0, falling: true });
    expect(grid.get(fluidKey(0, 1, 0))).toEqual({ type: "water", level: 0, falling: true });
    expect(grid.get(fluidKey(0, 0, 0))).toEqual({ type: "water", level: 0, falling: true });
    // Landing cell spreads horizontally only once supported by the solid floor.
    expect(grid.get(fluidKey(1, 0, 0))).toEqual({ type: "water", level: 1, falling: false });
    expect(grid.get(fluidKey(-1, 0, 0))).toEqual({ type: "water", level: 1, falling: false });
    expect(grid.get(fluidKey(0, 0, 1))).toEqual({ type: "water", level: 1, falling: false });
    expect(grid.get(fluidKey(0, 0, -1))).toEqual({ type: "water", level: 1, falling: false });
    // Upper falling-column cells never spread sideways.
    expect(grid.get(fluidKey(1, 1, 0))).toBeUndefined();
    expect(grid.get(fluidKey(1, 2, 0))).toBeUndefined();
    expect(grid.get(fluidKey(1, 3, 0))).toBeUndefined();
    expect(validateScene(result.finalScene).valid).toBe(true);
  });
});

describe("lava spreading", () => {
  it("spreads only 3 blocks in the overworld and runs on a 30-tick schedule", () => {
    const scene = corridorScene("minecraft:lava");
    const result = simulateFluids(scene, { maxTicks: 150 });

    expect(result.snapshots.map((s) => s.tick)).toEqual([30, 60, 90]);
    expect(result.snapshots[0]?.timeSeconds).toBe(1.5);
    const grid = extractFluidGrid(result.finalScene);
    expect(grid.get(fluidKey(0, 0, 0))).toEqual({ type: "lava", level: 0, falling: false });
    for (let x = 1; x <= 3; x++) {
      expect(grid.get(fluidKey(x, 0, 0))).toEqual({ type: "lava", level: x, falling: false });
    }
    expect(grid.get(fluidKey(4, 0, 0))).toBeUndefined();
    expect(grid.size).toBe(4);
    expectSnapshotsSorted(result);
  });

  it("spreads 7 blocks in the nether", () => {
    const scene = corridorScene("minecraft:lava");
    const result = simulateFluids(scene, { maxTicks: 240, dimension: "nether" });

    expect(result.snapshots.map((s) => s.tick)).toEqual([30, 60, 90, 120, 150, 180, 210]);
    const grid = extractFluidGrid(result.finalScene);
    for (let x = 1; x <= 7; x++) {
      expect(grid.get(fluidKey(x, 0, 0))).toEqual({ type: "lava", level: x, falling: false });
    }
    expect(grid.get(fluidKey(8, 0, 0))).toBeUndefined();
    expect(grid.size).toBe(8);
  });
});

describe("downhill pathfinding", () => {
  it("restricts spread toward the shortest drop within 4 cells", () => {
    const entries: Entry[] = [];
    // Floor under x=-6..3; cell (4,0,0) has empty below and is the drop.
    for (let x = -6; x <= 3; x++) {
      for (let z = -1; z <= 1; z++) {
        entries.push({ x, y: -1, z, id: "minecraft:stone" });
      }
    }
    // Walls along both sides so only +X / -X are open.
    for (let x = -6; x <= 4; x++) {
      entries.push({ x, y: 0, z: -1, id: "minecraft:stone" });
      entries.push({ x, y: 0, z: 1, id: "minecraft:stone" });
    }
    entries.push({ x: 0, y: 0, z: 0, id: "minecraft:water" });
    const scene = buildScene(entries);

    const result = simulateFluids(scene, { maxTicks: 5 });
    expect(result.snapshots).toHaveLength(1);
    expect(result.snapshots[0]?.ops).toEqual([
      { type: "block.set", pos: [1, 0, 0], blockId: "minecraft:water", props: { level: "1" } },
    ]);
    expect(cellAt(result.finalScene, 1, 0, 0)).toEqual({ type: "water", level: 1, falling: false });
    expect(cellAt(result.finalScene, -1, 0, 0)).toBeUndefined();
  });

  it("spreads to every open neighbor when no drop is within 4 cells", () => {
    const scene = buildScene([
      ...floorEntries(-2, 2, -2, 2),
      { x: 0, y: 0, z: 0, id: "minecraft:water" },
    ]);
    const result = simulateFluids(scene, { maxTicks: 5 });
    const grid = extractFluidGrid(result.finalScene);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      expect(grid.get(fluidKey(dx, 0, dz))).toEqual({ type: "water", level: 1, falling: false });
    }
  });
});

describe("infinite water sources", () => {
  it("turns a flowing water cell with 2 adjacent sources over solid into a source", () => {
    const scene = poolScene("minecraft:water");
    const result = simulateFluids(scene, { maxTicks: 5 });

    const grid = extractFluidGrid(result.finalScene);
    expect(grid.get(fluidKey(0, 0, 0))).toEqual({ type: "water", level: 0, falling: false });
    expect(findBlock(result.finalScene, 0, 0, 0)?.props).toBeUndefined();

    const infinite = result.events.filter((event) => event.type === "infinite_source");
    expect(infinite).toHaveLength(1);
    expect(infinite[0]).toEqual({
      type: "infinite_source",
      tick: 5,
      timeSeconds: 0.25,
      pos: [0, 0, 0],
      details: "water",
    });
    expectSnapshotsSorted(result);
  });

  it("never forms infinite lava sources", () => {
    const scene = poolScene("minecraft:lava");
    const result = simulateFluids(scene, { maxTicks: 30 });

    const grid = extractFluidGrid(result.finalScene);
    expect(grid.get(fluidKey(0, 0, 0))).toEqual({ type: "lava", level: 1, falling: false });
    expect(result.events.filter((event) => event.type === "infinite_source")).toHaveLength(0);
  });
});

describe("fluid reactions", () => {
  it("turns a lava source adjacent to water into obsidian", () => {
    const scene = buildScene([
      ...floorEntries(-1, 2, -1, 1),
      { x: 0, y: 0, z: 0, id: "minecraft:lava" },
      { x: 1, y: 0, z: 0, id: "minecraft:water" },
    ]);
    const result = simulateFluids(scene, { maxTicks: 5 });

    expect(findBlock(result.finalScene, 0, 0, 0)?.id).toBe("minecraft:obsidian");
    expect(cellAt(result.finalScene, 0, 0, 0)).toBeUndefined();
    expect(cellAt(result.finalScene, 1, 0, 0)).toEqual({ type: "water", level: 0, falling: false });
    const reactions = result.events.filter((event) => event.type === "reaction");
    expect(reactions).toEqual([
      {
        type: "reaction",
        tick: 5,
        timeSeconds: 0.25,
        pos: [0, 0, 0],
        details: "obsidian",
      },
    ]);
    expect(validateScene(result.finalScene).valid).toBe(true);
  });

  it("turns flowing lava adjacent to water into cobblestone", () => {
    const scene = buildScene([
      ...floorEntries(-1, 2, -1, 1),
      { x: 0, y: 0, z: 0, id: "minecraft:lava", props: { level: "2" } },
      { x: 1, y: 0, z: 0, id: "minecraft:water" },
    ]);
    const result = simulateFluids(scene, { maxTicks: 5 });

    expect(findBlock(result.finalScene, 0, 0, 0)?.id).toBe("minecraft:cobblestone");
    const reactions = result.events.filter((event) => event.type === "reaction");
    expect(reactions).toHaveLength(1);
    expect(reactions[0]?.details).toBe("cobblestone");
    expect(reactions[0]?.pos).toEqual([0, 0, 0]);
    expect(validateScene(result.finalScene).valid).toBe(true);
  });

  it("turns a water source under falling lava into stone and keeps the lava cell", () => {
    const scene = buildScene([
      ...floorEntries(-1, 1, -1, 1),
      { x: 0, y: 0, z: 0, id: "minecraft:water" },
      { x: 0, y: 2, z: 0, id: "minecraft:lava" },
    ]);
    const result = simulateFluids(scene, { maxTicks: 30 });

    expect(findBlock(result.finalScene, 0, 0, 0)?.id).toBe("minecraft:stone");
    expect(cellAt(result.finalScene, 0, 0, 0)).toBeUndefined();
    expect(cellAt(result.finalScene, 0, 1, 0)).toEqual({ type: "lava", level: 0, falling: true });
    expect(cellAt(result.finalScene, 0, 2, 0)).toEqual({ type: "lava", level: 0, falling: false });

    const stoneEvents = result.events.filter(
      (event) => event.type === "reaction" && event.details === "stone"
    );
    expect(stoneEvents).toEqual([
      {
        type: "reaction",
        tick: 30,
        timeSeconds: 1.5,
        pos: [0, 0, 0],
        details: "stone",
      },
    ]);
    expect(validateScene(result.finalScene).valid).toBe(true);
  });
});

describe("entity effects and flow vectors", () => {
  it("returns deterministic effects for water, lava, and no fluid", () => {
    expect(getFluidEntityEffects({ type: "water", level: 0, falling: false })).toEqual({
      water: true,
      lava: false,
      dragFactor: 0.5,
      gravityFactor: 0.35,
      extinguishFire: true,
      upwardPush: 1.2,
      slowFactor: 0.5,
    });
    expect(getFluidEntityEffects({ type: "water", level: 3, falling: false }).upwardPush).toBe(0.4);
    expect(getFluidEntityEffects({ type: "water", level: 0, falling: true }).upwardPush).toBe(0);
    expect(getFluidEntityEffects({ type: "lava", level: 0, falling: false })).toEqual({
      water: false,
      lava: true,
      dragFactor: 0.35,
      gravityFactor: 0.6,
      extinguishFire: false,
      upwardPush: 0,
      slowFactor: 0.25,
    });
    expect(getFluidEntityEffects(undefined)).toEqual({
      water: false,
      lava: false,
      dragFactor: 1,
      gravityFactor: 1,
      extinguishFire: false,
      upwardPush: 0,
      slowFactor: 1,
    });
  });

  it("computes flow vectors downhill or toward lower fluid levels", () => {
    const grid = new Map<string, FluidCell>([
      [fluidKey(0, 0, 0), { type: "water", level: 0, falling: false }],
      [fluidKey(1, 0, 0), { type: "water", level: 3, falling: false }],
      [fluidKey(2, 0, 0), { type: "water", level: 4, falling: false }],
      [fluidKey(5, 5, 5), { type: "lava", level: 0, falling: true }],
    ]);

    expect(getFluidFlowVector(grid, 1, 0, 0)).toEqual([-1, 0, 0]);
    expect(getFluidFlowVector(grid, 5, 5, 5)).toEqual([0, -1, 0]);
    // Non-fluid cell next to the lower-level source points toward it.
    expect(getFluidFlowVector(grid, 0, 0, 1)).toEqual([0, 0, -1]);
    // Empty grid returns no flow.
    expect(getFluidFlowVector(new Map(), 0, 0, 0)).toEqual([0, 0, 0]);

    const diagonal = new Map<string, FluidCell>([
      [fluidKey(1, 0, 0), { type: "water", level: 2, falling: false }],
      [fluidKey(0, 0, 0), { type: "water", level: 0, falling: false }],
      [fluidKey(1, 0, 1), { type: "water", level: 0, falling: false }],
    ]);
    const vector = getFluidFlowVector(diagonal, 1, 0, 0);
    expect(vector[0]).toBeCloseTo(-Math.SQRT1_2, 9);
    expect(vector[1]).toBe(0);
    expect(vector[2]).toBeCloseTo(Math.SQRT1_2, 9);
  });
});

describe("determinism and snapshots", () => {
  it("is deterministic and reconstructs every state from snapshots", () => {
    const scene = buildScene([
      ...floorEntries(-1, 2, -1, 1),
      { x: 0, y: 0, z: 0, id: "minecraft:water" },
      { x: 2, y: 0, z: 0, id: "minecraft:lava" },
    ]);

    const first = simulateFluids(scene, { maxTicks: 30 });
    const second = simulateFluids(scene, { maxTicks: 30 });
    expect(second.snapshots).toEqual(first.snapshots);
    expect(second.events).toEqual(first.events);
    expect(second.finalOps).toEqual(first.finalOps);
    expect(second.finalScene).toEqual(first.finalScene);

    expect(first.snapshots.length).toBeGreaterThan(1);
    expect(first.applySnapshot(0)).toEqual(scene);
    expect(first.applySnapshot(0)).not.toBe(scene);

    for (let i = 0; i <= first.snapshots.length; i++) {
      const applied = first.applySnapshot(i);
      expect(validateScene(applied).valid).toBe(true);
      const opsPrefix = first.snapshots
        .slice(0, i)
        .flatMap((snapshot) => snapshot.ops);
      expect(applied).toEqual(replayOps(scene, opsPrefix));
      if (i < first.snapshots.length) {
        expect(first.applySnapshot(i)).not.toEqual(first.applySnapshot(i + 1));
      }
    }

    expect(first.finalScene).toEqual(first.applySnapshot(first.snapshots.length));
    expect(first.finalOps).toEqual(
      first.snapshots.flatMap((snapshot) => snapshot.ops)
    );
    expect(replayOps(scene, first.finalOps)).toEqual(first.finalScene);
    expect(validateScene(first.finalScene).valid).toBe(true);
    expectSnapshotsSorted(first);
  });

  it("produces no snapshots and an unchanged final scene when nothing changes", () => {
    const scene = buildScene([
      ...floorEntries(-1, 1, -1, 1),
      { x: 0, y: 0, z: 0, id: "minecraft:stone" },
    ]);
    const result = simulateFluids(scene, { maxTicks: 10 });

    expect(result.snapshots).toEqual([]);
    expect(result.events).toEqual([]);
    expect(result.finalOps).toEqual([]);
    expect(result.finalScene).toEqual(scene);
    expect(result.applySnapshot(0)).toEqual(scene);
    expect(validateScene(result.finalScene).valid).toBe(true);
  });
});
