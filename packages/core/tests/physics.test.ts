import { describe, expect, it } from "vitest";
import {
  PHYSICS_AIR_DRAG,
  PHYSICS_DT,
  PHYSICS_GRAVITY,
  PHYSICS_GROUND_FRICTION,
  PHYSICS_ICE_FRICTION,
  PHYSICS_JUMP_SPEED,
  PHYSICS_STEP_HEIGHT,
  PHYSICS_TICK_RATE,
  PLAYER_HALF_WIDTH,
  PLAYER_HEIGHT,
  PLAYER_WIDTH,
  applyKnockback,
  applyOp,
  bakePhysicsToKeyframes,
  createDefaultScene,
  createPhysicsWorld,
  createPhysicsWorldFromLookup,
  evaluateScene,
  getBlockCollisionBoxes,
  stepPhysics,
  type PhysicsBakeResult,
  type PhysicsEvent,
  type PhysicsInput,
  type PhysicsWorld,
  type PlayerState,
  type Scene,
  type Vec3,
} from "../src/index.js";

type BlockEntry = { id: string; props?: Record<string, string> };

function setupWorld(
  blockAt: (x: number, y: number, z: number) => BlockEntry | undefined
): PhysicsWorld {
  return createPhysicsWorldFromLookup(
    (x, y, z) => blockAt(x, y, z)?.id,
    (x, y, z) => blockAt(x, y, z)?.props
  );
}

function flatWorld(
  groundId = "minecraft:stone",
  extra?: (x: number, y: number, z: number) => BlockEntry | undefined
): PhysicsWorld {
  return setupWorld((x, y, z) => {
    const custom = extra?.(x, y, z);
    if (custom !== undefined) {
      return custom;
    }
    return y <= -1 ? { id: groundId } : undefined;
  });
}

function groundedState(pos: Vec3 = [0, 0, 0], overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    pos: [pos[0], pos[1], pos[2]],
    vel: [0, 0, 0],
    onGround: true,
    inWater: false,
    yawDeg: 0,
    ...overrides,
  };
}

function simulate(
  world: PhysicsWorld,
  initial: PlayerState,
  ticks: number,
  inputAt: (tick: number) => PhysicsInput
): { state: PlayerState; states: PlayerState[]; events: PhysicsEvent[] } {
  let state = initial;
  const states: PlayerState[] = [initial];
  const events: PhysicsEvent[] = [];
  for (let tick = 0; tick < ticks; tick++) {
    const result = stepPhysics(world, state, inputAt(tick), tick);
    state = result.state;
    states.push(state);
    events.push(...result.events);
  }
  return { state, states, events };
}

function expectClose(actual: number, expected: number, tolerance = 1e-6): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
}

function sceneWithFlatGround(): Scene {
  let scene = createDefaultScene();
  const filled = applyOp(scene, {
    type: "block.fill",
    from: [-6, -1, -6],
    to: [12, -1, 6],
    blockId: "minecraft:stone",
  });
  expect(filled.ok).toBe(true);
  if (!filled.ok) {
    throw new Error(filled.error);
  }
  scene = filled.scene;
  return scene;
}

function numberNodesFinite(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every(numberNodesFinite);
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).every(numberNodesFinite);
  }
  return true;
}

describe("physics constants", () => {
  it("exports the exact documented constants", () => {
    expect(PHYSICS_TICK_RATE).toBe(20);
    expect(PHYSICS_DT).toBe(1 / 20);
    expect(PHYSICS_GRAVITY).toBe(-32);
    expect(PHYSICS_AIR_DRAG).toBe(0.98);
    expect(PHYSICS_GROUND_FRICTION).toBe(0.6);
    expect(PHYSICS_ICE_FRICTION).toBe(0.98);
    expect(PHYSICS_JUMP_SPEED).toBe(8.4);
    expect(PLAYER_WIDTH).toBe(0.6);
    expect(PLAYER_HEIGHT).toBe(1.8);
    expect(PLAYER_HALF_WIDTH).toBe(0.3);
    expect(PHYSICS_STEP_HEIGHT).toBe(0.6);
  });
});

describe("block collision shapes", () => {
  it("returns full cube for solid and unknown blocks and empty for air/fluids/plants", () => {
    expect(getBlockCollisionBoxes("minecraft:stone")).toEqual([
      { min: [0, 0, 0], max: [1, 1, 1] },
    ]);
    expect(getBlockCollisionBoxes("minecraft:ice")).toEqual([
      { min: [0, 0, 0], max: [1, 1, 1] },
    ]);
    expect(getBlockCollisionBoxes("minecraft:some_unknown_block")).toEqual([
      { min: [0, 0, 0], max: [1, 1, 1] },
    ]);
    expect(getBlockCollisionBoxes("minecraft:air")).toEqual([]);
    expect(getBlockCollisionBoxes("minecraft:water")).toEqual([]);
    expect(getBlockCollisionBoxes("minecraft:lava")).toEqual([]);
    expect(getBlockCollisionBoxes("minecraft:torch")).toEqual([]);
    expect(getBlockCollisionBoxes("minecraft:lantern")).toEqual([]);
    expect(getBlockCollisionBoxes("minecraft:poppy")).toEqual([]);
    expect(getBlockCollisionBoxes("minecraft:oak_sapling")).toEqual([]);
    expect(getBlockCollisionBoxes("minecraft:short_grass")).toEqual([]);
    expect(getBlockCollisionBoxes("minecraft:wheat")).toEqual([]);
  });

  it("returns slab shapes from type property", () => {
    expect(getBlockCollisionBoxes("minecraft:oak_slab", { type: "bottom" })).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
    ]);
    expect(getBlockCollisionBoxes("minecraft:oak_slab", { type: "top" })).toEqual([
      { min: [0, 0.5, 0], max: [1, 1, 1] },
    ]);
    expect(getBlockCollisionBoxes("minecraft:oak_slab", { type: "double" })).toEqual([
      { min: [0, 0, 0], max: [1, 1, 1] },
    ]);
    expect(getBlockCollisionBoxes("minecraft:oak_slab")).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
    ]);
  });

  it("returns stairs shapes respecting facing and half", () => {
    expect(
      getBlockCollisionBoxes("minecraft:oak_stairs", { facing: "east", half: "bottom" })
    ).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
      { min: [0.5, 0.5, 0], max: [1, 1, 1] },
    ]);
    expect(
      getBlockCollisionBoxes("minecraft:oak_stairs", { facing: "north", half: "bottom" })
    ).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
      { min: [0, 0.5, 0], max: [1, 1, 0.5] },
    ]);
    expect(
      getBlockCollisionBoxes("minecraft:oak_stairs", { facing: "west", half: "top" })
    ).toEqual([
      { min: [0, 0.5, 0], max: [1, 1, 1] },
      { min: [0, 0, 0], max: [0.5, 0.5, 1] },
    ]);
  });

  it("returns thin panels for doors/trapdoors and center posts for fences/walls", () => {
    const closedDoor = getBlockCollisionBoxes("minecraft:oak_door", {
      facing: "north",
      half: "lower",
      open: "false",
    });
    expect(closedDoor).toHaveLength(1);
    expect(closedDoor[0]).toEqual({ min: [0, 0, 0], max: [1, 1, 0.1875] });

    const openDoor = getBlockCollisionBoxes("minecraft:oak_door", {
      facing: "north",
      open: "true",
    });
    expect(openDoor[0]).toEqual({ min: [0.8125, 0, 0], max: [1, 1, 1] });

    expect(
      getBlockCollisionBoxes("minecraft:oak_trapdoor", {
        facing: "south",
        half: "bottom",
        open: "false",
      })
    ).toEqual([{ min: [0, 0, 0], max: [1, 0.1875, 1] }]);
    expect(
      getBlockCollisionBoxes("minecraft:oak_trapdoor", {
        facing: "south",
        half: "top",
        open: "false",
      })
    ).toEqual([{ min: [0, 0.8125, 0], max: [1, 1, 1] }]);
    expect(
      getBlockCollisionBoxes("minecraft:oak_trapdoor", {
        facing: "west",
        open: "true",
      })
    ).toEqual([{ min: [0, 0, 0], max: [0.1875, 1, 1] }]);

    expect(getBlockCollisionBoxes("minecraft:oak_fence")).toEqual([
      { min: [0.375, 0, 0.375], max: [0.625, 1, 0.625] },
    ]);
    expect(getBlockCollisionBoxes("minecraft:cobblestone_wall")).toEqual([
      { min: [0.375, 0, 0.375], max: [0.625, 1, 0.625] },
    ]);
  });
});

describe("physics worlds", () => {
  it("lookup worlds expose water, solidity, friction, and box helpers", () => {
    const world = flatWorld("minecraft:stone", (x, y, z) => {
      if (x === 1 && y === 0 && z === 0) return { id: "minecraft:oak_slab", props: { type: "top" } };
      if (x === 2 && y === 0 && z === 0) return { id: "minecraft:water" };
      return undefined;
    });
    expect(world.getBlockId(0, -1, 0)).toBe("minecraft:stone");
    expect(world.getBlockId(9, 9, 9)).toBeUndefined();
    expect(world.isWater(2, 0, 0)).toBe(true);
    expect(world.isWater(0, 0, 0)).toBe(false);
    expect(world.getFriction(0, -1, 0)).toBe(PHYSICS_GROUND_FRICTION);
    expect(world.getCollisionBoxes(1, 0, 0)).toEqual([{ min: [0, 0.5, 0], max: [1, 1, 1] }]);
    expect(world.getBlockProps?.(1, 0, 0)).toEqual({ type: "top" });
    expect(world.isSolidAt?.(1, 0, 0)).toBe(true);
    expect(world.isSolidAt?.(2, 0, 0)).toBe(false);
  });

  it("createPhysicsWorld reads sparse scene blocks and ice friction", () => {
    let scene = createDefaultScene();
    let res = applyOp(scene, {
      type: "block.fill",
      from: [-2, -1, -2],
      to: [2, -1, 2],
      blockId: "minecraft:stone",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error);
    scene = res.scene;
    res = applyOp(scene, { type: "block.set", pos: [1, 0, 0], blockId: "minecraft:water" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error);
    scene = res.scene;
    res = applyOp(scene, {
      type: "block.set",
      pos: [0, 0, 0],
      blockId: "minecraft:oak_slab",
      props: { type: "top" },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error);
    scene = res.scene;
    res = applyOp(scene, { type: "block.set", pos: [2, -1, 0], blockId: "minecraft:ice" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error);
    scene = res.scene;

    const world = createPhysicsWorld(scene);
    expect(world.getBlockId(0, -1, 0)).toBe("minecraft:stone");
    expect(world.getBlockId(8, 8, 8)).toBeUndefined();
    expect(world.isWater(1, 0, 0)).toBe(true);
    expect(world.getBlockProps?.(0, 0, 0)).toEqual({ type: "top" });
    expect(world.getCollisionBoxes(0, 0, 0)).toEqual([{ min: [0, 0.5, 0], max: [1, 1, 1] }]);
    expect(world.isSolidAt?.(1, 0, 0)).toBe(false);
    expect(world.isSolidAt?.(0, 0, 0)).toBe(true);
    expect(world.getFriction(2, -1, 0)).toBe(PHYSICS_ICE_FRICTION);
    expect(world.getFriction(0, -1, 0)).toBe(PHYSICS_GROUND_FRICTION);

    expect(flatWorld("minecraft:packed_ice").getFriction(0, -1, 0)).toBe(PHYSICS_ICE_FRICTION);
    expect(flatWorld("minecraft:blue_ice").getFriction(0, -1, 0)).toBe(PHYSICS_ICE_FRICTION);
  });
});

describe("vertical motion", () => {
  it("free-falls and lands exactly on y=0 without penetration", () => {
    const world = flatWorld();
    const initial = groundedState([0, 5, 0], { onGround: false });
    const { state, states, events } = simulate(world, initial, 80, () => ({ moveX: 0, moveZ: 0 }));
    expectClose(state.pos[1], 0);
    expect(state.onGround).toBe(true);
    expectClose(state.vel[1], 0);
    for (const s of states) {
      expect(s.pos[1]).toBeGreaterThanOrEqual(-1e-9);
    }
    expect(events.some((e) => e.type === "land")).toBe(true);
  });

  it("jumps to an apex near 1.1-1.35 blocks and lands again", () => {
    const world = flatWorld();
    const initial = groundedState([0, 0, 0]);
    const { state, states, events } = simulate(world, initial, 60, (tick) => ({
      moveX: 0,
      moveZ: 0,
      jump: tick === 0,
    }));
    let apex = 0;
    for (const s of states) {
      apex = Math.max(apex, s.pos[1]);
    }
    expect(apex).toBeGreaterThan(1.1);
    expect(apex).toBeLessThan(1.35);
    expect(events.filter((e) => e.type === "jump")).toHaveLength(1);
    expect(events.find((e) => e.type === "jump")?.tick).toBe(0);
    expect(events.some((e) => e.type === "land")).toBe(true);
    expectClose(state.pos[1], 0);
    expect(state.onGround).toBe(true);
  });

  it("applies air drag horizontally and gravity vertically", () => {
    const world = flatWorld();
    const initial = groundedState([0, 50, 0], { onGround: false, vel: [4, 0, 0] });
    const result = stepPhysics(world, initial, { moveX: 0, moveZ: 0 }, 0);
    expectClose(result.state.vel[0], 4 * PHYSICS_AIR_DRAG);
    expectClose(result.state.vel[1], PHYSICS_GRAVITY * PHYSICS_DT);
    expectClose(result.state.pos[0], 4 * PHYSICS_AIR_DRAG * PHYSICS_DT);
    // Input/state objects are not mutated.
    expect(initial.pos).toEqual([0, 50, 0]);
    expect(initial.vel).toEqual([4, 0, 0]);
  });
});

describe("horizontal motion, friction, and speed", () => {
  it("ground friction stops horizontal motion", () => {
    const world = flatWorld();
    const initial = groundedState([0, 0, 0], { vel: [4, 0, 0] });
    const first = stepPhysics(world, initial, { moveX: 0, moveZ: 0 }, 0);
    expectClose(first.state.vel[0], 4 * PHYSICS_GROUND_FRICTION);
    const { state } = simulate(world, initial, 30, () => ({ moveX: 0, moveZ: 0 }));
    expectClose(state.vel[0], 0, 1e-6);
    expect(state.pos[0]).toBeGreaterThan(0);
    expect(state.pos[0]).toBeLessThan(1);
    expect(state.onGround).toBe(true);
  });

  it("ice slides much farther than stone", () => {
    const initial = groundedState([0, 0, 0], { vel: [4, 0, 0] });
    const stone = simulate(flatWorld("minecraft:stone"), initial, 40, () => ({
      moveX: 0,
      moveZ: 0,
    }));
    const ice = simulate(flatWorld("minecraft:ice"), initial, 40, () => ({
      moveX: 0,
      moveZ: 0,
    }));
    expect(ice.state.pos[0]).toBeGreaterThan(stone.state.pos[0] * 3);
    expect(ice.state.pos[0]).toBeGreaterThan(5);
    expect(ice.state.pos[0]).toBeLessThan(stone.state.pos[0] + 15);
  });

  it("sprinting is faster than walking and sneaking is slower", () => {
    const world = flatWorld();
    const walk = simulate(world, groundedState([0, 0, 0]), 30, () => ({
      moveX: 1,
      moveZ: 0,
    }));
    const sprint = simulate(world, groundedState([0, 0, 0]), 30, () => ({
      moveX: 1,
      moveZ: 0,
      sprint: true,
    }));
    const sneak = simulate(world, groundedState([0, 0, 0]), 30, () => ({
      moveX: 1,
      moveZ: 0,
      sneak: true,
    }));
    expect(sprint.state.pos[0]).toBeGreaterThan(walk.state.pos[0] + 0.5);
    expect(sneak.state.pos[0]).toBeLessThan(walk.state.pos[0]);
    expect(walk.state.vel[0]).toBeGreaterThan(3.5);
    expect(walk.state.vel[0]).toBeLessThan(4.317 + 1e-6);
  });
});

describe("collision and step-up", () => {
  const wallWorld = flatWorld("minecraft:stone", (x, y, z) => {
    if (x === 1 && y >= 0 && y <= 1 && z >= -5 && z <= 10) {
      return { id: "minecraft:stone" };
    }
    return undefined;
  });

  it("stops against a wall and slides diagonally along it", () => {
    const straight = simulate(wallWorld, groundedState([0, 0, 0]), 40, () => ({
      moveX: 1,
      moveZ: 0,
    }));
    expectClose(straight.state.pos[0], 1 - PLAYER_HALF_WIDTH, 1e-5);
    expect(straight.state.pos[0]).toBeLessThanOrEqual(1 - PLAYER_HALF_WIDTH + 1e-6);
    expectClose(straight.state.vel[0], 0);
    expectClose(straight.state.pos[2], 0);
    expectClose(straight.state.pos[1], 0);
    expect(straight.events.some((e) => e.type === "collision")).toBe(true);

    const diagonal = simulate(wallWorld, groundedState([0, 0, 0]), 40, () => ({
      moveX: 1,
      moveZ: 1,
    }));
    expectClose(diagonal.state.pos[0], 1 - PLAYER_HALF_WIDTH, 1e-5);
    expect(diagonal.state.pos[2]).toBeGreaterThan(1);
    expectClose(diagonal.state.pos[1], 0);
    expect(diagonal.state.onGround).toBe(true);
  });

  it("does not step up over a full one-block wall", () => {
    const { state, states } = simulate(wallWorld, groundedState([0, 0, 0]), 40, () => ({
      moveX: 1,
      moveZ: 0,
    }));
    expectClose(state.pos[1], 0);
    expectClose(state.pos[0], 1 - PLAYER_HALF_WIDTH, 1e-5);
    for (const s of states) {
      expectClose(s.pos[1], 0);
    }
  });

  it("steps up onto a bottom slab (0.5) and stays on it", () => {
    const world = flatWorld("minecraft:stone", (x, y, z) => {
      if (x === 1 && y === 0 && z === 0) {
        return { id: "minecraft:oak_slab", props: { type: "bottom" } };
      }
      return undefined;
    });
    const { state, states } = simulate(world, groundedState([0, 0, 0]), 25, (tick) => ({
      moveX: tick < 6 ? 1 : 0,
      moveZ: 0,
    }));
    expect(states.some((s) => Math.abs(s.pos[1] - 0.5) < 1e-6 && s.onGround)).toBe(true);
    expectClose(state.pos[1], 0.5);
    expect(state.pos[0]).toBeGreaterThan(0.7);
    expect(state.pos[0]).toBeLessThan(2);
    expect(state.onGround).toBe(true);
    for (const s of states) {
      expect(s.pos[1]).toBeLessThanOrEqual(0.5 + 1e-6);
    }
  });

  it("climbs a stair block via 0.5 to 1.0 support surfaces", () => {
    const world = flatWorld("minecraft:stone", (x, y, z) => {
      if (x === 1 && y === 0 && z === 0) {
        return { id: "minecraft:oak_stairs", props: { facing: "east", half: "bottom" } };
      }
      return undefined;
    });
    const { states } = simulate(world, groundedState([0, 0, 0]), 25, () => ({
      moveX: 1,
      moveZ: 0,
    }));
    expect(
      states.some((s) => Math.abs(s.pos[1] - 0.5) < 1e-6 && s.onGround)
    ).toBe(true);
    expect(
      states.some((s) => Math.abs(s.pos[1] - 1.0) < 1e-6 && s.onGround)
    ).toBe(true);
    let maxY = 0;
    for (const s of states) {
      maxY = Math.max(maxY, s.pos[1]);
    }
    expect(maxY).toBeLessThanOrEqual(1.0 + 1e-6);
  });

  it("never tunnels through a one-block wall at high speed", () => {
    const world = flatWorld("minecraft:stone", (x, y, z) => {
      if (x === 2 && y >= 0 && y <= 1 && z >= -5 && z <= 5) {
        return { id: "minecraft:stone" };
      }
      return undefined;
    });
    const initial = groundedState([0, 0, 0], { vel: [80, 0, 0] });
    const result = stepPhysics(world, initial, { moveX: 0, moveZ: 0 }, 0);
    expect(result.state.pos[0]).toBeLessThanOrEqual(2 - PLAYER_HALF_WIDTH + 1e-6);
    expectClose(result.state.pos[0], 2 - PLAYER_HALF_WIDTH, 1e-6);
    expect(result.state.onGround).toBe(true);
    expect(result.events.some((e) => e.type === "collision")).toBe(true);
  });
});

describe("water", () => {
  const waterWorld = setupWorld((x, y, z) => {
    if (y <= -1) {
      return { id: "minecraft:stone" };
    }
    if (x >= 0 && x <= 3 && z >= -2 && z <= 2 && y >= 0 && y <= 2) {
      return { id: "minecraft:water" };
    }
    return undefined;
  });

  it("reduces gravity and applies vertical drag in water", () => {
    const initial = groundedState([1.5, 1.5, 0.5], {
      onGround: false,
      inWater: true,
      vel: [0, 0, 0],
    });
    const result = stepPhysics(waterWorld, initial, { moveX: 0, moveZ: 0 }, 0);
    expectClose(result.state.vel[1], -0.4, 1e-9);
    expect(result.state.inWater).toBe(true);
    expectClose(result.state.pos[1], 1.5 - 0.4 * PHYSICS_DT);

    const drag = stepPhysics(
      waterWorld,
      groundedState([1.5, 1.5, 0.5], { onGround: false, inWater: true, vel: [0, -3, 0] }),
      { moveX: 0, moveZ: 0 },
      0
    );
    // -3 * 0.8 - 0.4 = -2.8 (much less than air gravity would produce).
    expectClose(drag.state.vel[1], -2.8, 1e-9);

    const clamped = stepPhysics(
      waterWorld,
      groundedState([1.5, 1.5, 0.5], { onGround: false, inWater: true, vel: [0, -50, 0] }),
      { moveX: 0, moveZ: 0 },
      0
    );
    expect(clamped.state.vel[1]).toBeGreaterThanOrEqual(-3 - 1e-9);
  });

  it("swims up with jump held and does not emit jump events in water", () => {
    const initial = groundedState([1.5, 1.0, 0.5], {
      onGround: false,
      inWater: true,
    });
    const { state, events } = simulate(waterWorld, initial, 15, () => ({
      moveX: 0,
      moveZ: 0,
      jump: true,
    }));
    expect(state.pos[1]).toBeGreaterThan(1.5);
    expect(state.vel[1]).toBeGreaterThan(1);
    expect(state.inWater).toBe(true);
    expect(events.some((e) => e.type === "jump")).toBe(false);
  });

  it("emits enterWater and splash when falling into water", () => {
    const initial = groundedState([1.5, 5, 0.5], { onGround: false });
    const { state, states, events } = simulate(waterWorld, initial, 50, () => ({
      moveX: 0,
      moveZ: 0,
    }));
    const enterIdx = events.findIndex((e) => e.type === "enterWater");
    const splashIdx = events.findIndex((e) => e.type === "splash");
    expect(enterIdx).toBeGreaterThanOrEqual(0);
    expect(splashIdx).toBeGreaterThan(enterIdx);
    expect(events.filter((e) => e.type === "enterWater")).toHaveLength(1);
    expect(state.inWater).toBe(true);
    expect(state.pos[1]).toBeGreaterThanOrEqual(-1e-9);
    expect(state.onGround).toBe(true);
    // After the entry tick, sink speed is clamped.
    for (let i = 1; i < states.length; i++) {
      const prev = states[i - 1];
      const cur = states[i];
      if (prev !== undefined && cur !== undefined && prev.inWater && cur.inWater) {
        expect(cur.vel[1]).toBeGreaterThanOrEqual(-3 - 1e-9);
      }
    }
  });

  it("emits exitWater when swimming out", () => {
    const initial = groundedState([1.5, 2.0, 0.5], {
      onGround: false,
      inWater: true,
    });
    const { events } = simulate(waterWorld, initial, 45, () => ({
      moveX: 0,
      moveZ: 0,
      jump: true,
    }));
    expect(events.some((e) => e.type === "exitWater")).toBe(true);
  });

  it("does not splash when walking into water with no downward speed", () => {
    const world = setupWorld((x, y, z) => {
      if (y <= -1) return { id: "minecraft:stone" };
      if (x >= 1 && x <= 3 && y === 0 && z >= -2 && z <= 2) return { id: "minecraft:water" };
      return undefined;
    });
    const { events } = simulate(world, groundedState([0.5, 0, 0.5]), 20, () => ({
      moveX: 1,
      moveZ: 0,
    }));
    expect(events.some((e) => e.type === "enterWater")).toBe(true);
    expect(events.some((e) => e.type === "splash")).toBe(false);
  });
});

describe("knockback", () => {
  it("applyKnockback clones state and adds impulse", () => {
    const state = groundedState([1, 2, 3], { vel: [1, 0, 0] });
    const knocked = applyKnockback(state, [3, 4, -2]);
    expect(knocked).not.toBe(state);
    expect(knocked.vel).toEqual([4, 4, -2]);
    expect(knocked.onGround).toBe(false);
    expect(state.vel).toEqual([1, 0, 0]);
    expect(state.onGround).toBe(true);
    const downward = applyKnockback(state, [0, -2, 0]);
    expect(downward.onGround).toBe(true);
    expect(downward.vel).toEqual([1, -2, 0]);
  });

  it("changes the simulated trajectory", () => {
    const world = flatWorld();
    const base = simulate(world, groundedState([0, 0, 0]), 20, () => ({
      moveX: 1,
      moveZ: 0,
    }));
    const knockedRun = simulate(
      world,
      applyKnockback(groundedState([0, 0, 0]), [5, 4, 0]),
      20,
      () => ({ moveX: 1, moveZ: 0 })
    );
    expect(knockedRun.state.pos[0]).toBeGreaterThan(base.state.pos[0] + 0.5);
    const baseMaxY = Math.max(...base.states.map((s) => s.pos[1]));
    const knockedMaxY = Math.max(...knockedRun.states.map((s) => s.pos[1]));
    expect(baseMaxY).toBeLessThan(1e-9);
    expect(knockedMaxY).toBeGreaterThan(0.1);
  });
});

describe("bakePhysicsToKeyframes", () => {
  it("waypoint walking reaches the target, stops, and is deterministic", () => {
    const scene = sceneWithFlatGround();
    const world = flatWorld();
    const input = {
      scene,
      world,
      startPos: [0, 0, 0] as Vec3,
      durationTicks: 60,
      waypoints: [[3, 0, 0] as Vec3],
    };
    const first = bakePhysicsToKeyframes(input);
    const second = bakePhysicsToKeyframes(input);
    expect(second).toEqual(first);

    const last = first.samples[first.samples.length - 1];
    expect(last).toBeDefined();
    if (last === undefined) return;
    expect(last.frame).toBe(90);
    expect(Math.abs(last.state.pos[0] - 3)).toBeLessThanOrEqual(0.4);
    expect(last.state.pos[0]).toBeGreaterThan(2.7);
    expect(last.state.pos[0]).toBeLessThan(3.5);
    expectClose(last.state.pos[2], 0);
    expectClose(last.state.pos[1], 0);
    expect(last.state.onGround).toBe(true);
    expect(Math.hypot(last.state.vel[0], last.state.vel[2])).toBeLessThan(0.01);

    const tail = first.samples.slice(-3);
    const tailFirst = tail[0];
    expect(tailFirst).toBeDefined();
    if (tailFirst !== undefined) {
      for (const sample of tail) {
        expectClose(sample.state.pos[0], tailFirst.state.pos[0], 1e-4);
      }
    }
    expect(first.events.every((e) => e.timeSeconds >= 0)).toBe(true);
  });

  it("supports input spans, jumpTicks, and yawDeg", () => {
    const scene = sceneWithFlatGround();
    const world = flatWorld();
    const result = bakePhysicsToKeyframes({
      scene,
      world,
      startPos: [0, 0, 0],
      durationTicks: 40,
      inputs: [
        { fromTick: 0, toTick: 39, moveX: 1, moveZ: 0, yawDeg: 45 },
        { fromTick: 20, toTick: 29, moveX: 0, moveZ: -1, yawDeg: 135 },
      ],
      jumpTicks: [5],
    });
    const jumps = result.events.filter((e) => e.type === "jump");
    expect(jumps).toHaveLength(1);
    expect(jumps[0]?.tick).toBe(5);

    const sampleAt = (frame: number) => result.samples.find((s) => s.frame === frame);
    const frame9 = sampleAt(9); // tick 6, just after jump at tick 5
    expect(frame9).toBeDefined();
    if (frame9 !== undefined) {
      expect(frame9.state.pos[1]).toBeGreaterThan(0.2);
      expect(frame9.state.onGround).toBe(false);
      expectClose(frame9.state.yawDeg, 45);
    }
    const frame33 = sampleAt(33); // tick 22, inside second span
    expect(frame33).toBeDefined();
    if (frame33 !== undefined) {
      expect(frame33.state.pos[2]).toBeLessThan(-0.1);
      expectClose(frame33.state.yawDeg, 135);
    }
    const frame12 = sampleAt(12); // tick 8
    expect(frame12).toBeDefined();
    if (frame12 !== undefined) {
      expect(frame12.state.pos[0]).toBeGreaterThan(0.5);
      expectClose(frame12.state.yawDeg, 45);
    }
  });

  it("bakes valid keyframes that match simulation and animate limbs/landing", () => {
    const scene = sceneWithFlatGround();
    const world = createPhysicsWorld(scene);
    const durationTicks = 60;
    const input = {
      scene,
      startPos: [0, 0, 0] as Vec3,
      startYawDeg: 30,
      durationTicks,
      inputs: [{ fromTick: 2, toTick: 15, moveX: 1, moveZ: 0 }],
      jumpTicks: [20],
    };
    const result: PhysicsBakeResult = bakePhysicsToKeyframes(input);
    const again = bakePhysicsToKeyframes(input);
    expect(again).toEqual(result);

    // Ops basic shape.
    expect(result.ops.length).toBe(result.samples.length * 8);
    expect(result.batchOp.type).toBe("batch");
    expect(result.batchOp.ops).toEqual(result.ops);
    expect(result.samples[0]?.frame).toBe(0);
    expect(result.samples[result.samples.length - 1]?.frame).toBe(90);
    expect(result.samples[result.samples.length - 1]?.frame).toBeLessThanOrEqual(
      scene.meta.durationFrames
    );
    expect(result.durationTicks).toBe(durationTicks);
    for (let i = 0; i < result.samples.length; i++) {
      const sample = result.samples[i];
      expect(sample).toBeDefined();
      if (sample !== undefined) {
        expect(sample.frame).toBe(i);
        expectClose(sample.state.yawDeg, 30);
      }
    }
    for (const op of result.ops) {
      expect(op.type).toBe("kf.set");
      if (op.type === "kf.set") {
        expect(op.easing).toBe("linear");
        expect(numberNodesFinite(op.value)).toBe(true);
      }
    }
    expect(numberNodesFinite(result.samples)).toBe(true);
    expect(numberNodesFinite(result.events)).toBe(true);

    // Apply to scene.
    const applied = applyOp(scene, result.batchOp);
    expect(applied.ok).toBe(true);
    if (!applied.ok) throw new Error(applied.error);
    const bakedScene = applied.scene;

    // Independent manual simulation of the same inputs.
    const manualStates: PlayerState[] = [
      groundedState([0, 0, 0], { yawDeg: 30 }),
    ];
    let manual = manualStates[0];
    if (manual === undefined) throw new Error("missing initial state");
    for (let tick = 0; tick < durationTicks; tick++) {
      const res = stepPhysics(
        world,
        manual,
        {
          moveX: tick >= 2 && tick <= 15 ? 1 : 0,
          moveZ: 0,
          jump: tick === 20,
          sprint: false,
          sneak: false,
        },
        tick
      );
      manual = res.state;
      manualStates.push(manual);
    }

    // Tick-aligned frames (30 fps vs 20 tps => every frame divisible by 3).
    for (const sample of result.samples) {
      if (sample.frame % 3 !== 0) continue;
      const tick = (sample.frame * 20) / 30;
      const manualState = manualStates[tick];
      expect(manualState).toBeDefined();
      if (manualState === undefined) continue;
      for (let axis = 0; axis < 3; axis++) {
        expectClose(sample.state.pos[axis] ?? NaN, manualState.pos[axis] ?? NaN, 1e-6);
      }
      const evaluated = evaluateScene(bakedScene, sample.frame);
      const rootPos: Vec3 = [
        evaluated.rig.root.pivotWorldPosition[0],
        evaluated.rig.root.pivotWorldPosition[1] - 0.75,
        evaluated.rig.root.pivotWorldPosition[2],
      ];
      for (let axis = 0; axis < 3; axis++) {
        expectClose(rootPos[axis] ?? NaN, sample.state.pos[axis] ?? NaN, 1e-3);
      }
      expectClose(evaluated.rig.root.localRotationDeg[1], 30, 1e-6);
    }

    // Standing at frame 0: neutral pose.
    const standFrame = evaluateScene(bakedScene, 0);
    expectClose(standFrame.rig.leftLeg.localRotationDeg[0], 0, 1e-9);
    expectClose(standFrame.rig.rightLeg.localRotationDeg[0], 0, 1e-9);
    expectClose(standFrame.rig.leftArm.localRotationDeg[0], 0, 1e-9);

    // Walking frames: legs and arms swing in opposite phase.
    let sawWalk = false;
    for (const sample of result.samples) {
      if (sample.frame < 6 || sample.frame > 21) continue;
      if (!sample.state.onGround) continue;
      const ev = evaluateScene(bakedScene, sample.frame);
      const leftLeg = ev.rig.leftLeg.localRotationDeg[0];
      const rightLeg = ev.rig.rightLeg.localRotationDeg[0];
      const leftArm = ev.rig.leftArm.localRotationDeg[0];
      const rightArm = ev.rig.rightArm.localRotationDeg[0];
      if (Math.abs(leftLeg) > 5 && Math.abs(leftArm) > 3) {
        expect(leftLeg * rightLeg).toBeLessThan(0);
        expect(leftArm * rightArm).toBeLessThan(0);
        sawWalk = true;
        break;
      }
    }
    expect(sawWalk).toBe(true);

    // Airborne jump pose.
    const airSample = result.samples.find((s) => !s.state.onGround);
    expect(airSample).toBeDefined();
    if (airSample !== undefined) {
      const ev = evaluateScene(bakedScene, airSample.frame);
      expect(ev.rig.leftArm.localRotationDeg[0]).toBeLessThan(-80);
      expect(ev.rig.rightArm.localRotationDeg[0]).toBeLessThan(-80);
      expect(ev.rig.leftLeg.localRotationDeg[0]).toBeLessThan(-10);
    }

    // Jump and landing events.
    const jumpEvent = result.events.find((e) => e.type === "jump");
    const landEvent = result.events.find((e) => e.type === "land");
    expect(jumpEvent).toBeDefined();
    expect(jumpEvent?.tick).toBe(20);
    expect(landEvent).toBeDefined();
    expect(landEvent?.tick).toBeGreaterThan(20);

    // Landing squash/bob shortly after the land event.
    if (landEvent !== undefined) {
      const landFrame = result.samples.find((s) => {
        const time = s.frame / scene.meta.fps;
        const since = time - landEvent.timeSeconds;
        return s.state.onGround && since > 0.04 && since < 0.2;
      });
      expect(landFrame).toBeDefined();
      if (landFrame !== undefined) {
        const ev = evaluateScene(bakedScene, landFrame.frame);
        expect(ev.rig.torso.localRotationDeg[0]).toBeGreaterThan(5);
      }
    }
  });

  it("includes knockback impulses in baked trajectories", () => {
    const scene = sceneWithFlatGround();
    const world = flatWorld();
    const plain = bakePhysicsToKeyframes({
      scene,
      world,
      startPos: [0, 0, 0],
      durationTicks: 20,
    });
    const knocked = bakePhysicsToKeyframes({
      scene,
      world,
      startPos: [0, 0, 0],
      durationTicks: 20,
      knockback: [{ tick: 1, impulse: [4, 5, 0] }],
    });
    const plainEnd = plain.samples[plain.samples.length - 1];
    const knockedEnd = knocked.samples[knocked.samples.length - 1];
    expect(plainEnd).toBeDefined();
    expect(knockedEnd).toBeDefined();
    if (plainEnd !== undefined && knockedEnd !== undefined) {
      expect(knockedEnd.state.pos[0]).toBeGreaterThan(plainEnd.state.pos[0] + 0.2);
    }
    const knockedAir = knocked.samples.some((s) => !s.state.onGround && s.state.pos[1] > 0.1);
    expect(knockedAir).toBe(true);
  });
});
