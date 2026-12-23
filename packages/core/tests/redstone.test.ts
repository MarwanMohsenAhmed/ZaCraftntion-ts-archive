import { describe, expect, it } from "vitest";
import {
  BUTTON_PRESS_TICKS,
  PISTON_MAX_PUSH_BLOCKS,
  REDSTONE_TICK_RATE,
  TNT_FUSE_TICKS,
  TORCH_BURNOUT_DURATION_TICKS,
  applyOp,
  computeRedstonePower,
  createDefaultScene,
  createRedstonePowerState,
  getPaletteEntryKey,
  getRedstoneComponentKind,
  redstoneKey,
  simulateRedstone,
  validateScene,
  type NonBatchOperation,
  type RedstoneEvent,
  type RedstoneInput,
  type RedstoneSimulationResult,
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
    const id = entry.id.includes(":") ? entry.id : `minecraft:${entry.id}`;
    if (id === "minecraft:air") continue;
    const key = getPaletteEntryKey(id, entry.props);
    let index = keys.get(key);
    if (index === undefined) {
      index = scene.world.palette.length;
      scene.world.palette.push(
        entry.props !== undefined ? { id, props: { ...entry.props } } : { id }
      );
      keys.set(key, index);
    }
    scene.world.storage.blocks.push([entry.x, entry.y, entry.z, index]);
  }
  return scene;
}

function blockAt(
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

/** Scene state after all snapshots with tick <= tick (snapshots are changed ticks only). */
function sceneAtTick(result: RedstoneSimulationResult, tick: number): Scene {
  const count = result.snapshots.filter((snapshot) => snapshot.tick <= tick).length;
  return result.applySnapshot(count);
}

function eventsOf(result: RedstoneSimulationResult, type: RedstoneEvent["type"]): RedstoneEvent[] {
  return result.events.filter((event) => event.type === type);
}

function idsAt(entries: Entry[]): RedstoneSimulationResult {
  return simulateRedstone(buildScene(entries));
}

function assertSnapshotsSorted(result: RedstoneSimulationResult): void {
  let previousTick = 0;
  for (const snapshot of result.snapshots) {
    expect(snapshot.tick).toBeGreaterThan(previousTick);
    previousTick = snapshot.tick;
    expect(snapshot.timeSeconds).toBeCloseTo(snapshot.tick / REDSTONE_TICK_RATE, 10);
    expect(snapshot.ops.length).toBeGreaterThan(0);
    let previousPos: Vec3 | undefined;
    for (const op of snapshot.ops) {
      expect(op.type === "block.set" || op.type === "block.remove").toBe(true);
      if (previousPos !== undefined) {
        const pos = op.pos;
        const order =
          pos[0] !== previousPos[0]
            ? pos[0] - previousPos[0]
            : pos[1] !== previousPos[1]
              ? pos[1] - previousPos[1]
              : pos[2] - previousPos[2];
        expect(order).toBeGreaterThan(0);
      }
      previousPos = op.pos;
    }
  }
}

describe("redstone classification and power helpers", () => {
  it("classifies namespaced and un-namespaced block ids", () => {
    expect(getRedstoneComponentKind("redstone_block")).toBe("redstone_block");
    expect(getRedstoneComponentKind("minecraft:redstone_wire")).toBe("wire");
    expect(getRedstoneComponentKind("oak_lever")).toBe("lever");
    expect(getRedstoneComponentKind("stone_button")).toBe("button");
    expect(getRedstoneComponentKind("oak_pressure_plate")).toBe("pressure_plate");
    expect(getRedstoneComponentKind("minecraft:redstone_torch")).toBe("torch");
    expect(getRedstoneComponentKind("minecraft:redstone_wall_torch")).toBe("torch");
    expect(getRedstoneComponentKind("minecraft:repeater")).toBe("repeater");
    expect(getRedstoneComponentKind("powered_repeater")).toBe("repeater");
    expect(getRedstoneComponentKind("redstone_lamp")).toBe("lamp");
    expect(getRedstoneComponentKind("oak_door")).toBe("door");
    expect(getRedstoneComponentKind("oak_trapdoor")).toBe("trapdoor");
    expect(getRedstoneComponentKind("sticky_piston")).toBe("piston");
    expect(getRedstoneComponentKind("tnt")).toBe("tnt");
    expect(getRedstoneComponentKind("stone")).toBe("block");
    expect(getRedstoneComponentKind("air")).toBe("air");
  });

  it("computeRedstonePower reports wire decay and component power", () => {
    const scene = buildScene([
      { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 2, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 3, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 4, y: 0, z: 0, id: "minecraft:redstone_lamp" },
    ]);
    const power = computeRedstonePower(scene);
    expect(power.get(redstoneKey(1, 0, 0))).toBe(15);
    expect(power.get(redstoneKey(2, 0, 0))).toBe(14);
    expect(power.get(redstoneKey(3, 0, 0))).toBe(13);
    expect(power.get(redstoneKey(4, 0, 0))).toBe(13);
    expect(power.get(redstoneKey(0, 0, 0))).toBe(15);
    const state = createRedstonePowerState(scene);
    expect(state.getWirePowerAt(2, 0, 0)).toBe(14);
    expect(state.getWirePowerAt(4, 0, 0)).toBe(0);
    expect(state.getPowerAt(4, 0, 0)).toBe(13);
    expect(state.getPowerAt(99, 0, 0)).toBe(0);
  });
});

describe("redstone sources, wires, and lamps", () => {
  it("lights a lamp adjacent to a redstone block at tick 1", () => {
    const result = idsAt([
      { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
    ]);
    expect(result.snapshots.map((s) => s.tick)).toEqual([1]);
    expect(result.snapshots[0]?.timeSeconds).toBeCloseTo(0.1, 10);
    expect(result.snapshots[0]?.ops).toEqual([
      {
        type: "block.set",
        pos: [1, 0, 0],
        blockId: "minecraft:redstone_lamp",
        props: { lit: "true" },
      },
    ]);
    const lampEvents = eventsOf(result, "lamp");
    expect(lampEvents).toHaveLength(1);
    expect(lampEvents[0]).toMatchObject({ tick: 1, timeSeconds: 0.1, pos: [1, 0, 0] });
    expect(blockAt(result.finalScene, 1, 0, 0)?.props?.lit).toBe("true");
  });

  it("decays wire power 15, 14, 13 and stores it in wire props", () => {
    const result = idsAt([
      { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 2, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 3, y: 0, z: 0, id: "minecraft:redstone_wire" },
    ]);
    expect(blockAt(result.finalScene, 1, 0, 0)?.props?.power).toBe("15");
    expect(blockAt(result.finalScene, 2, 0, 0)?.props?.power).toBe("14");
    expect(blockAt(result.finalScene, 3, 0, 0)?.props?.power).toBe("13");
    const snapshot = result.snapshots[0];
    expect(snapshot?.tick).toBe(1);
    expect(snapshot?.ops).toEqual([
      { type: "block.set", pos: [1, 0, 0], blockId: "minecraft:redstone_wire", props: { power: "15" } },
      { type: "block.set", pos: [2, 0, 0], blockId: "minecraft:redstone_wire", props: { power: "14" } },
      { type: "block.set", pos: [3, 0, 0], blockId: "minecraft:redstone_wire", props: { power: "13" } },
    ]);
    const power = computeRedstonePower(result.finalScene);
    expect(power.get(redstoneKey(1, 0, 0))).toBe(15);
    expect(power.get(redstoneKey(2, 0, 0))).toBe(14);
    expect(power.get(redstoneKey(3, 0, 0))).toBe(13);
  });

  it("lights a lamp adjacent to a powered wire and drops it when unpowered", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:lever", props: { powered: "false" } },
        { x: 1, y: 0, z: 0, id: "minecraft:redstone_wire" },
        { x: 2, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      ]),
      {
        maxTicks: 10,
        inputs: [
          { tick: 1, pos: [0, 0, 0], action: "toggle" },
          { tick: 3, pos: [0, 0, 0], action: "toggle" },
        ],
      }
    );
    expect(blockAt(result.finalScene, 1, 0, 0)?.props?.power).toBe("0");
    expect(blockAt(result.finalScene, 2, 0, 0)?.props?.lit).toBe("false");
    expect(sceneAtTick(result, 1)).toBeDefined();
    expect(blockAt(sceneAtTick(result, 1), 2, 0, 0)?.props?.lit).toBe("true");
    expect(blockAt(sceneAtTick(result, 1), 1, 0, 0)?.props?.power).toBe("15");
    expect(blockAt(sceneAtTick(result, 2), 0, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 3), 0, 0, 0)?.props?.powered).toBe("false");
    expect(blockAt(sceneAtTick(result, 3), 2, 0, 0)?.props?.lit).toBe("false");
    const lampEvents = eventsOf(result, "lamp");
    expect(lampEvents.map((e) => e.tick)).toEqual([1, 3]);
    expect(lampEvents.map((e) => e.details)).toEqual(["lit", "unlit"]);
  });

  it("connects wires up and down one block on a staircase", () => {
    const upScene = buildScene([
      { x: -1, y: 0, z: 0, id: "minecraft:redstone_block" },
      { x: 0, y: -1, z: 0, id: "minecraft:stone" },
      { x: 0, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 1, y: 0, z: 0, id: "minecraft:stone" },
      { x: 1, y: 1, z: 0, id: "minecraft:redstone_wire" },
    ]);
    const upPower = computeRedstonePower(upScene);
    expect(upPower.get(redstoneKey(0, 0, 0))).toBe(15);
    expect(upPower.get(redstoneKey(1, 1, 0))).toBe(14);

    const downScene = buildScene([
      { x: 0, y: 2, z: 0, id: "minecraft:redstone_block" },
      { x: 0, y: 0, z: 0, id: "minecraft:stone" },
      { x: 0, y: 1, z: 0, id: "minecraft:redstone_wire" },
      { x: 1, y: -1, z: 0, id: "minecraft:stone" },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_wire" },
    ]);
    const downPower = computeRedstonePower(downScene);
    expect(downPower.get(redstoneKey(0, 1, 0))).toBe(15);
    expect(downPower.get(redstoneKey(1, 0, 0))).toBe(14);
  });

  it("cuts wire propagation through a solid block", () => {
    const scene = buildScene([
      { x: -1, y: 0, z: 0, id: "minecraft:redstone_block" },
      { x: 0, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 1, y: 0, z: 0, id: "minecraft:stone" },
      { x: 2, y: 0, z: 0, id: "minecraft:redstone_wire" },
    ]);
    const power = computeRedstonePower(scene);
    expect(power.get(redstoneKey(0, 0, 0))).toBe(15);
    expect(power.get(redstoneKey(2, 0, 0)) ?? 0).toBe(0);
  });
});

describe("inputs: lever, button, pressure plate", () => {
  it("toggles a lever and drives a lamp through wire", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:oak_lever", props: { powered: "false" } },
        { x: 1, y: 0, z: 0, id: "minecraft:redstone_wire" },
        { x: 2, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      ]),
      {
        maxTicks: 10,
        inputs: [
          { tick: 1, pos: [0, 0, 0], action: "toggle" },
          { tick: 4, pos: [0, 0, 0], action: "toggle" },
          { tick: 6, pos: [0, 0, 0], action: "toggle" },
        ],
      }
    );
    expect(blockAt(sceneAtTick(result, 4), 0, 0, 0)?.props?.powered).toBe("false");
    expect(blockAt(sceneAtTick(result, 4), 2, 0, 0)?.props?.lit).toBe("false");
    expect(blockAt(sceneAtTick(result, 6), 0, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 6), 2, 0, 0)?.props?.lit).toBe("true");
    expect(eventsOf(result, "lamp").map((e) => e.details)).toEqual(["lit", "unlit", "lit"]);
  });

  it("auto-releases a button after 10 redstone ticks", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:stone_button", props: { powered: "false" } },
        { x: 1, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      ]),
      {
        maxTicks: 20,
        inputs: [{ tick: 1, pos: [0, 0, 0], action: "press" }],
      }
    );
    expect(sceneAtTick(result, 1)).toBeDefined();
    expect(blockAt(sceneAtTick(result, 1), 0, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 1), 1, 0, 0)?.props?.lit).toBe("true");
    expect(blockAt(sceneAtTick(result, 10), 0, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 11), 0, 0, 0)?.props?.powered).toBe("false");
    expect(blockAt(sceneAtTick(result, 11), 1, 0, 0)?.props?.lit).toBe("false");
    const releases = eventsOf(result, "button_release");
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ tick: 1 + BUTTON_PRESS_TICKS, timeSeconds: 1.1 });
    expect(releases[0]?.pos).toEqual([0, 0, 0]);
    expect(eventsOf(result, "lamp").map((e) => e.tick)).toEqual([1, 11]);
  });

  it("supports manual button release and pressure plate press/release", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:oak_button", props: { powered: "false" } },
        { x: 2, y: 0, z: 0, id: "minecraft:oak_pressure_plate", props: { powered: "false" } },
        { x: 3, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      ]),
      {
        maxTicks: 8,
        inputs: [
          { tick: 1, pos: [0, 0, 0], action: "press" },
          { tick: 2, pos: [0, 0, 0], action: "release" },
          { tick: 3, pos: [2, 0, 0], action: "press" },
          { tick: 5, pos: [2, 0, 0], action: "release" },
        ],
      }
    );
    expect(blockAt(sceneAtTick(result, 1), 0, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 2), 0, 0, 0)?.props?.powered).toBe("false");
    expect(blockAt(sceneAtTick(result, 3), 2, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 3), 3, 0, 0)?.props?.lit).toBe("true");
    expect(blockAt(sceneAtTick(result, 5), 2, 0, 0)?.props?.powered).toBe("false");
    expect(blockAt(sceneAtTick(result, 5), 3, 0, 0)?.props?.lit).toBe("false");
    expect(eventsOf(result, "button_release").map((e) => e.tick)).toEqual([2]);
  });
});

describe("redstone torches", () => {
  it("inverts input with a 1-tick delay and drives an adjacent lamp", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:lever", props: { powered: "false" } },
        { x: 1, y: 0, z: 0, id: "minecraft:redstone_wire" },
        { x: 2, y: 0, z: 0, id: "minecraft:redstone_torch", props: { lit: "true" } },
        { x: 3, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      ]),
      {
        maxTicks: 12,
        inputs: [
          { tick: 1, pos: [0, 0, 0], action: "toggle" },
          { tick: 5, pos: [0, 0, 0], action: "toggle" },
        ],
      }
    );
    // Tick 1: lever on; torch still lit (delayed), lamp lit.
    expect(blockAt(sceneAtTick(result, 1), 2, 0, 0)?.props?.lit).toBe("true");
    expect(blockAt(sceneAtTick(result, 1), 3, 0, 0)?.props?.lit).toBe("true");
    // Tick 2: torch turns off and lamp follows.
    expect(blockAt(sceneAtTick(result, 2), 2, 0, 0)?.props?.lit).toBe("false");
    expect(blockAt(sceneAtTick(result, 2), 3, 0, 0)?.props?.lit).toBe("false");
    // Tick 5: lever off; torch is still off until tick 6.
    expect(blockAt(sceneAtTick(result, 5), 0, 0, 0)?.props?.powered).toBe("false");
    expect(blockAt(sceneAtTick(result, 5), 2, 0, 0)?.props?.lit).toBe("false");
    expect(blockAt(sceneAtTick(result, 6), 2, 0, 0)?.props?.lit).toBe("true");
    expect(blockAt(sceneAtTick(result, 6), 3, 0, 0)?.props?.lit).toBe("true");
    expect(blockAt(result.finalScene, 2, 0, 0)?.props?.lit).toBe("true");
  });

  it("treats wall torches as inverters too", () => {
    const result = idsAt([
      { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_wall_torch", props: { lit: "true", facing: "east" } },
      { x: 2, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
    ]);
    expect(blockAt(sceneAtTick(result, 1), 1, 0, 0)?.props?.lit).toBe("true");
    expect(blockAt(sceneAtTick(result, 2), 1, 0, 0)?.props?.lit).toBe("false");
    expect(blockAt(sceneAtTick(result, 2), 2, 0, 0)?.props?.lit).toBe("false");
  });

  it("burns out after more than 8 toggles within 20 ticks and recovers", () => {
    const entries: Entry[] = [
      { x: 0, y: 0, z: 0, id: "minecraft:lever", props: { powered: "false" } },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 2, y: 0, z: 0, id: "minecraft:redstone_torch", props: { lit: "true" } },
      { x: 3, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
    ];
    const inputs: RedstoneInput[] = [];
    for (let tick = 1; tick <= 10; tick++) {
      inputs.push({ tick, pos: [0, 0, 0], action: "toggle" });
    }
    const burnout = simulateRedstone(buildScene(entries), { maxTicks: 20, inputs });
    const burnoutEvents = eventsOf(burnout, "torch_burnout");
    expect(burnoutEvents).toHaveLength(1);
    expect(burnoutEvents[0]).toMatchObject({ tick: 10, pos: [2, 0, 0] });
    expect(burnoutEvents[0]?.timeSeconds).toBeCloseTo(1.0, 10);
    expect(blockAt(burnout.finalScene, 2, 0, 0)?.props?.lit).toBe("false");

    const recovered = simulateRedstone(buildScene(entries), { maxTicks: 40, inputs });
    expect(eventsOf(recovered, "torch_burnout")).toHaveLength(1);
    const staticUnlit = sceneAtTick(
      recovered,
      10 + TORCH_BURNOUT_DURATION_TICKS - 1
    );
    expect(blockAt(staticUnlit, 2, 0, 0)?.props?.lit).toBe("false");
    expect(blockAt(recovered.finalScene, 2, 0, 0)?.props?.lit).toBe("true");
  });
});

describe("repeaters", () => {
  it("delays output by 1 redstone tick and powers the front lamp", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:lever", props: { powered: "false" } },
        { x: 1, y: 0, z: 0, id: "minecraft:repeater", props: { facing: "east", delay: "1", powered: "false" } },
        { x: 2, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      ]),
      {
        maxTicks: 12,
        inputs: [
          { tick: 1, pos: [0, 0, 0], action: "toggle" },
          { tick: 5, pos: [0, 0, 0], action: "toggle" },
        ],
      }
    );
    expect(blockAt(sceneAtTick(result, 1), 1, 0, 0)?.props?.powered ?? "false").toBe("false");
    expect(blockAt(sceneAtTick(result, 1), 2, 0, 0)?.props?.lit).toBe("false");
    expect(blockAt(sceneAtTick(result, 2), 1, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 2), 2, 0, 0)?.props?.lit).toBe("true");
    // Off at tick 5 -> powered changes at tick 6.
    expect(blockAt(sceneAtTick(result, 5), 1, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 6), 1, 0, 0)?.props?.powered).toBe("false");
    expect(blockAt(sceneAtTick(result, 6), 2, 0, 0)?.props?.lit).toBe("false");
  });

  it("honors delay 3 and clamps larger delays", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
        { x: 1, y: 0, z: 0, id: "minecraft:repeater", props: { facing: "east", delay: "3", powered: "false" } },
        { x: 2, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      ]),
      { maxTicks: 8 }
    );
    expect(blockAt(sceneAtTick(result, 3), 1, 0, 0)?.props?.powered ?? "false").toBe("false");
    expect(blockAt(sceneAtTick(result, 3), 2, 0, 0)?.props?.lit).toBe("false");
    expect(blockAt(sceneAtTick(result, 4), 1, 0, 0)?.props?.powered).toBe("true");
    expect(blockAt(sceneAtTick(result, 4), 2, 0, 0)?.props?.lit).toBe("true");

    const clamped = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
        { x: 1, y: 0, z: 0, id: "minecraft:repeater", props: { facing: "east", delay: "9", powered: "false" } },
      ]),
      { maxTicks: 8 }
    );
    expect(blockAt(sceneAtTick(clamped, 4), 1, 0, 0)?.props?.powered ?? "false").toBe("false");
    expect(blockAt(sceneAtTick(clamped, 5), 1, 0, 0)?.props?.powered).toBe("true");
  });

  it("is a diode: does not transmit backward", () => {
    const result = idsAt([
      { x: 0, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      { x: 1, y: 0, z: 0, id: "minecraft:repeater", props: { facing: "east", delay: "1", powered: "false" } },
      { x: 2, y: 0, z: 0, id: "minecraft:redstone_block" },
    ]);
    expect(blockAt(result.finalScene, 1, 0, 0)?.props?.powered ?? "false").toBe("false");
    expect(blockAt(result.finalScene, 0, 0, 0)?.props?.lit).toBe("false");
    expect(result.events).toEqual([]);
  });

  it("supports all four facings and wire input behind", () => {
    const cases: { facing: string; dir: Vec3 }[] = [
      { facing: "east", dir: [1, 0, 0] },
      { facing: "west", dir: [-1, 0, 0] },
      { facing: "south", dir: [0, 0, 1] },
      { facing: "north", dir: [0, 0, -1] },
    ];
    for (const { facing, dir } of cases) {
      const repeaterPos: Vec3 = [0, 0, 0];
      const leverPos: Vec3 = [-dir[0], -dir[1], -dir[2]];
      const wirePos: Vec3 = [-2 * dir[0], -2 * dir[1], -2 * dir[2]];
      const lampPos: Vec3 = [dir[0], dir[1], dir[2]];
      const result = simulateRedstone(
        buildScene([
          { x: repeaterPos[0], y: 0, z: repeaterPos[2], id: "minecraft:repeater", props: { facing, delay: "1", powered: "false" } },
          { x: leverPos[0], y: 0, z: leverPos[2], id: "minecraft:lever", props: { powered: "false" } },
          { x: wirePos[0], y: 0, z: wirePos[2], id: "minecraft:redstone_wire" },
          { x: lampPos[0], y: 0, z: lampPos[2], id: "minecraft:redstone_lamp", props: { lit: "false" } },
        ]),
        {
          maxTicks: 6,
          inputs: [{ tick: 1, pos: leverPos, action: "toggle" }],
        }
      );
      expect(blockAt(sceneAtTick(result, 1), 0, 0, 0)?.props?.powered ?? "false").toBe("false");
      expect(blockAt(sceneAtTick(result, 2), 0, 0, 0)?.props?.powered).toBe("true");
      expect(blockAt(sceneAtTick(result, 2), lampPos[0], 0, lampPos[2])?.props?.lit).toBe("true");
    }
  });
});

describe("doors, trapdoors, and lamps", () => {
  it("opens and closes doors and trapdoors when powered", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:lever", props: { powered: "false" } },
        { x: 1, y: 0, z: 0, id: "minecraft:oak_door", props: { open: "false", facing: "east", hinge: "left" } },
        { x: 0, y: 1, z: 0, id: "minecraft:oak_trapdoor", props: { open: "false", facing: "north" } },
      ]),
      {
        maxTicks: 8,
        inputs: [
          { tick: 1, pos: [0, 0, 0], action: "toggle" },
          { tick: 4, pos: [0, 0, 0], action: "toggle" },
        ],
      }
    );
    expect(blockAt(sceneAtTick(result, 1), 1, 0, 0)?.props).toEqual({
      open: "true",
      facing: "east",
      hinge: "left",
    });
    expect(blockAt(sceneAtTick(result, 1), 0, 1, 0)?.props).toEqual({
      open: "true",
      facing: "north",
    });
    expect(blockAt(sceneAtTick(result, 4), 1, 0, 0)?.props?.open).toBe("false");
    expect(blockAt(sceneAtTick(result, 4), 0, 1, 0)?.props?.open).toBe("false");
    expect(eventsOf(result, "door").map((e) => e.details)).toEqual(["open", "closed"]);
    expect(eventsOf(result, "trapdoor").map((e) => e.details)).toEqual(["open", "closed"]);
  });
});

describe("pistons", () => {
  function pistonScene(
    pistonId: string,
    stoneCount: number,
    extra: Entry[] = []
  ): Entry[] {
    const entries: Entry[] = [
      { x: 0, y: 0, z: 0, id: pistonId, props: { facing: "east", extended: "false" } },
      { x: 0, y: 1, z: 0, id: "minecraft:lever", props: { powered: "false" } },
    ];
    for (let i = 1; i <= stoneCount; i++) {
      entries.push({ x: i, y: 0, z: 0, id: "minecraft:stone" });
    }
    entries.push(...extra);
    return entries;
  }

  it("produces no ops or events when unpowered", () => {
    const result = idsAt(pistonScene("minecraft:piston", 1));
    expect(result.snapshots).toEqual([]);
    expect(result.events).toEqual([]);
    expect(result.finalOps).toEqual([]);
    expect(blockAt(result.finalScene, 1, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(result.finalScene, 0, 0, 0)?.props?.extended).toBe("false");
  });

  it("pushes 1 block and leaves it on normal retract", () => {
    const result = simulateRedstone(buildScene(pistonScene("minecraft:piston", 1)), {
      maxTicks: 8,
      inputs: [
        { tick: 1, pos: [0, 1, 0], action: "toggle" },
        { tick: 4, pos: [0, 1, 0], action: "toggle" },
      ],
    });
    expect(blockAt(sceneAtTick(result, 1), 0, 0, 0)?.props?.extended).toBe("false");
    expect(blockAt(sceneAtTick(result, 2), 0, 0, 0)?.props?.extended).toBe("true");
    expect(blockAt(sceneAtTick(result, 2), 1, 0, 0)).toBeUndefined();
    expect(blockAt(sceneAtTick(result, 2), 2, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(sceneAtTick(result, 4), 0, 0, 0)?.props?.extended).toBe("true");
    expect(blockAt(sceneAtTick(result, 5), 0, 0, 0)?.props?.extended).toBe("false");
    expect(blockAt(sceneAtTick(result, 5), 2, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(sceneAtTick(result, 5), 1, 0, 0)).toBeUndefined();

    const extendEvents = eventsOf(result, "piston_extend");
    expect(extendEvents).toHaveLength(1);
    expect(extendEvents[0]).toMatchObject({
      tick: 2,
      timeSeconds: 0.2,
      pos: [0, 0, 0],
      details: "1",
    });
    const retractEvents = eventsOf(result, "piston_retract");
    expect(retractEvents).toHaveLength(1);
    expect(retractEvents[0]).toMatchObject({ tick: 5, pos: [0, 0, 0], details: "none" });

    const tick2 = result.snapshots.find((s) => s.tick === 2);
    expect(tick2?.ops).toEqual([
      { type: "block.set", pos: [0, 0, 0], blockId: "minecraft:piston", props: { facing: "east", extended: "true" } },
      { type: "block.remove", pos: [1, 0, 0] },
      { type: "block.set", pos: [2, 0, 0], blockId: "minecraft:stone" },
    ]);
  });

  it("pushes 3 blocks", () => {
    const result = simulateRedstone(buildScene(pistonScene("minecraft:piston", 3)), {
      maxTicks: 4,
      inputs: [{ tick: 1, pos: [0, 1, 0], action: "toggle" }],
    });
    const state = sceneAtTick(result, 2);
    expect(blockAt(state, 1, 0, 0)).toBeUndefined();
    expect(blockAt(state, 2, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(state, 3, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(state, 4, 0, 0)?.id).toBe("minecraft:stone");
    expect(eventsOf(result, "piston_extend")[0]?.details).toBe("3");
  });

  it(`allows pushing ${PISTON_MAX_PUSH_BLOCKS} blocks and rejects ${PISTON_MAX_PUSH_BLOCKS + 1}`, () => {
    const allowed = simulateRedstone(
      buildScene(pistonScene("minecraft:piston", PISTON_MAX_PUSH_BLOCKS)),
      {
        maxTicks: 4,
        inputs: [{ tick: 1, pos: [0, 1, 0], action: "toggle" }],
      }
    );
    const allowedState = sceneAtTick(allowed, 2);
    expect(blockAt(allowedState, 0, 0, 0)?.props?.extended).toBe("true");
    expect(blockAt(allowedState, 1, 0, 0)).toBeUndefined();
    expect(blockAt(allowedState, PISTON_MAX_PUSH_BLOCKS + 1, 0, 0)?.id).toBe("minecraft:stone");
    expect(eventsOf(allowed, "piston_extend")).toHaveLength(1);
    expect(eventsOf(allowed, "piston_extend")[0]?.details).toBe("12");

    const rejected = simulateRedstone(
      buildScene(pistonScene("minecraft:piston", PISTON_MAX_PUSH_BLOCKS + 1)),
      {
        maxTicks: 6,
        inputs: [{ tick: 1, pos: [0, 1, 0], action: "toggle" }],
      }
    );
    expect(blockAt(rejected.finalScene, 0, 0, 0)?.props?.extended).toBe("false");
    expect(blockAt(rejected.finalScene, 1, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(rejected.finalScene, 13, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(rejected.finalScene, 14, 0, 0)).toBeUndefined();
    expect(eventsOf(rejected, "piston_extend")).toEqual([]);
    expect(eventsOf(rejected, "piston_retract")).toEqual([]);
    // Only the lever toggle is committed.
    expect(rejected.snapshots.map((s) => s.tick)).toEqual([1]);
  });

  it("blocks extension when an unpushable block is in the line", () => {
    const result = simulateRedstone(
      buildScene(
        pistonScene("minecraft:piston", 1, [
          { x: 2, y: 0, z: 0, id: "minecraft:obsidian" },
        ])
      ),
      {
        maxTicks: 4,
        inputs: [{ tick: 1, pos: [0, 1, 0], action: "toggle" }],
      }
    );
    expect(blockAt(result.finalScene, 0, 0, 0)?.props?.extended).toBe("false");
    expect(blockAt(result.finalScene, 1, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(result.finalScene, 2, 0, 0)?.id).toBe("minecraft:obsidian");
    expect(eventsOf(result, "piston_extend")).toEqual([]);
  });

  it("sticky piston pulls the pushed block back on retract", () => {
    const result = simulateRedstone(buildScene(pistonScene("minecraft:sticky_piston", 1)), {
      maxTicks: 8,
      inputs: [
        { tick: 1, pos: [0, 1, 0], action: "toggle" },
        { tick: 4, pos: [0, 1, 0], action: "toggle" },
      ],
    });
    expect(blockAt(sceneAtTick(result, 2), 2, 0, 0)?.id).toBe("minecraft:stone");
    const retracted = sceneAtTick(result, 5);
    expect(blockAt(retracted, 0, 0, 0)?.props?.extended).toBe("false");
    expect(blockAt(retracted, 1, 0, 0)?.id).toBe("minecraft:stone");
    expect(blockAt(retracted, 2, 0, 0)).toBeUndefined();
    expect(eventsOf(result, "piston_retract")[0]?.details).toBe("pulled");
  });

  it("pushes along west, south, and north facings and defaults to north", () => {
    const cases: { facing: string | undefined; dir: Vec3 }[] = [
      { facing: "west", dir: [-1, 0, 0] },
      { facing: "south", dir: [0, 0, 1] },
      { facing: "north", dir: [0, 0, -1] },
      { facing: undefined, dir: [0, 0, -1] },
    ];
    for (const { facing, dir } of cases) {
      const props: Record<string, string> = { extended: "false" };
      if (facing !== undefined) props.facing = facing;
      const result = idsAt([
        { x: 0, y: 0, z: 0, id: "minecraft:piston", props },
        { x: 0, y: 1, z: 0, id: "minecraft:redstone_block" },
        { x: dir[0], y: 0, z: dir[2], id: "minecraft:stone" },
      ]);
      const moved = sceneAtTick(result, 2);
      expect(blockAt(moved, 0, 0, 0)?.props?.extended).toBe("true");
      expect(blockAt(moved, dir[0], 0, dir[2])).toBeUndefined();
      expect(blockAt(moved, 2 * dir[0], 0, 2 * dir[2])?.id).toBe("minecraft:stone");
    }
  });
});

describe("TNT", () => {
  it("ignites, removes the block, and explodes after 40 ticks", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
        { x: 1, y: 0, z: 0, id: "minecraft:tnt" },
      ]),
      { maxTicks: 45 }
    );
    const ignited = eventsOf(result, "tnt_ignited");
    expect(ignited).toHaveLength(1);
    expect(ignited[0]).toMatchObject({
      tick: 1,
      timeSeconds: 0.1,
      pos: [1, 0, 0],
      details: "40",
    });
    expect(result.snapshots[0]).toEqual({
      tick: 1,
      timeSeconds: 0.1,
      ops: [{ type: "block.remove", pos: [1, 0, 0] }],
    });
    expect(blockAt(result.finalScene, 1, 0, 0)).toBeUndefined();
    const exploded = eventsOf(result, "tnt_exploded");
    expect(exploded).toHaveLength(1);
    expect(exploded[0]).toMatchObject({
      tick: 1 + TNT_FUSE_TICKS,
      timeSeconds: (1 + TNT_FUSE_TICKS) / REDSTONE_TICK_RATE,
      pos: [1, 0, 0],
      details: "4",
    });
  });

  it("does not explode before the fuse ends", () => {
    const result = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
        { x: 1, y: 0, z: 0, id: "minecraft:tnt" },
      ]),
      { maxTicks: 40 }
    );
    expect(eventsOf(result, "tnt_ignited")).toHaveLength(1);
    expect(eventsOf(result, "tnt_exploded")).toEqual([]);
  });

  it("ignites from an adjacent redstone block but not across a gap", () => {
    const adjacent = idsAt([
      { x: 0, y: 0, z: 0, id: "minecraft:tnt" },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_block" },
    ]);
    expect(eventsOf(adjacent, "tnt_ignited")).toHaveLength(1);

    const isolated = simulateRedstone(
      buildScene([
        { x: 0, y: 0, z: 0, id: "minecraft:tnt" },
        { x: 3, y: 0, z: 0, id: "minecraft:redstone_block" },
      ]),
      { maxTicks: 45 }
    );
    expect(isolated.snapshots).toEqual([]);
    expect(isolated.events).toEqual([]);
    expect(blockAt(isolated.finalScene, 0, 0, 0)?.id).toBe("minecraft:tnt");
  });
});

describe("snapshots and determinism", () => {
  function complexScene(): Scene {
    return buildScene([
      { x: 0, y: 0, z: 0, id: "minecraft:lever", props: { powered: "false" } },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 2, y: 0, z: 0, id: "minecraft:redstone_wire" },
      { x: 3, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      { x: 1, y: 0, z: 1, id: "minecraft:repeater", props: { facing: "south", delay: "2", powered: "false" } },
      { x: 1, y: 0, z: 2, id: "minecraft:redstone_wire" },
      { x: 1, y: 0, z: 3, id: "minecraft:redstone_wire" },
      { x: 1, y: 0, z: 4, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      { x: 5, y: 0, z: 2, id: "minecraft:lever", props: { powered: "false" } },
      { x: 6, y: 0, z: 2, id: "minecraft:redstone_torch", props: { lit: "true" } },
      { x: 7, y: 0, z: 2, id: "minecraft:redstone_lamp", props: { lit: "false" } },
      { x: 0, y: 2, z: 0, id: "minecraft:sticky_piston", props: { facing: "east", extended: "false" } },
      { x: 0, y: 3, z: 0, id: "minecraft:lever", props: { powered: "false" } },
      { x: 1, y: 2, z: 0, id: "minecraft:stone" },
    ]);
  }

  it("is deterministic for repeated runs with inputs", () => {
    const inputs: RedstoneInput[] = [
      { tick: 1, pos: [0, 0, 0], action: "toggle" },
      { tick: 2, pos: [5, 0, 2], action: "toggle" },
      { tick: 2, pos: [0, 3, 0], action: "toggle" },
      { tick: 8, pos: [0, 3, 0], action: "toggle" },
      { tick: 12, pos: [0, 0, 0], action: "toggle" },
      { tick: 12, pos: [5, 0, 2], action: "toggle" },
    ];
    const first = simulateRedstone(complexScene(), { maxTicks: 25, inputs });
    const second = simulateRedstone(complexScene(), { maxTicks: 25, inputs });
    expect(first.snapshots).toEqual(second.snapshots);
    expect(first.events).toEqual(second.events);
    expect(first.finalOps).toEqual(second.finalOps);
    expect(first.finalScene).toEqual(second.finalScene);
    assertSnapshotsSorted(first);
  });

  it("reconstructs every snapshot cleanly and matches finalScene", () => {
    const scene = complexScene();
    const result = simulateRedstone(scene, {
      maxTicks: 20,
      inputs: [
        { tick: 1, pos: [0, 0, 0], action: "toggle" },
        { tick: 2, pos: [5, 0, 2], action: "toggle" },
        { tick: 2, pos: [0, 3, 0], action: "toggle" },
        { tick: 7, pos: [0, 3, 0], action: "toggle" },
        { tick: 9, pos: [0, 0, 0], action: "toggle" },
        { tick: 11, pos: [5, 0, 2], action: "toggle" },
      ],
    });
    expect(result.snapshots.length).toBeGreaterThan(0);
    // applySnapshot(0) is a clone of the original.
    expect(result.applySnapshot(0)).toEqual(scene);
    expect(result.applySnapshot(0)).not.toBe(scene);
    for (let i = 0; i <= result.snapshots.length; i++) {
      const reconstructed = result.applySnapshot(i);
      const validation = validateScene(reconstructed);
      expect(validation.valid).toBe(true);
      if (i > 0 && i < result.snapshots.length) {
        expect(reconstructed).not.toEqual(result.applySnapshot(i + 1));
      }
    }
    expect(result.finalScene).toEqual(result.applySnapshot(result.snapshots.length));

    let current: Scene = scene;
    for (const snapshot of result.snapshots) {
      for (const op of snapshot.ops) {
        const applied = applyOp(current, op);
        if (!applied.ok) throw new Error(applied.error);
        current = applied.scene;
      }
    }
    expect(current).toEqual(result.finalScene);

    const finalOpsReplay = applyOps(scene, result.finalOps);
    expect(finalOpsReplay).toEqual(result.finalScene);
    expect(validateScene(result.finalScene).valid).toBe(true);
    assertSnapshotsSorted(result);
  });

  it("produces empty snapshots and events for a no-op scene", () => {
    const scene = createDefaultScene();
    const result = simulateRedstone(scene);
    expect(result.snapshots).toEqual([]);
    expect(result.events).toEqual([]);
    expect(result.finalOps).toEqual([]);
    expect(result.finalScene).toEqual(scene);
    expect(result.finalScene).not.toBe(scene);
    expect(result.applySnapshot(0)).toEqual(scene);
    expect(result.applySnapshot(0)).not.toBe(scene);
    expect(result.applySnapshot(5)).toEqual(scene);
  });

  it("supports an empty tick range with maxTicks 0", () => {
    const scene = buildScene([
      { x: 0, y: 0, z: 0, id: "minecraft:redstone_block" },
      { x: 1, y: 0, z: 0, id: "minecraft:redstone_lamp", props: { lit: "false" } },
    ]);
    const result = simulateRedstone(scene, { maxTicks: 0 });
    expect(result.snapshots).toEqual([]);
    expect(result.events).toEqual([]);
    expect(result.finalScene).toEqual(scene);
  });
});

function applyOps(scene: Scene, ops: NonBatchOperation[]): Scene {
  let current = scene;
  for (const op of ops) {
    const result = applyOp(current, op);
    if (!result.ok) throw new Error(result.error);
    current = result.scene;
  }
  return current;
}
