import { describe, expect, it } from "vitest";
import {
  MAX_FILL_BLOCKS,
  STEVE_V1_PARTS,
  STEVE_V1_RIG,
  applyEasing,
  applyOp,
  cloneScene,
  computeCameraMatrices,
  createDefaultScene,
  evaluateScene,
  evaluateValidatedScene,
  mat4FromEulerYXZ,
  mat4Identity,
  mat4Multiply,
  mat4TransformPoint,
  mat4Translation,
  validateScene,
  type EasingMode,
  type Mat4,
  type Operation,
  type RigPartId,
  type Scene,
  type Vec3,
} from "../src/index.js";

const EPS = 1e-6;

function expectVec3Close(actual: readonly number[], expected: Vec3, eps = EPS): void {
  expect(actual).toHaveLength(3);
  const digits = -Math.log10(eps);
  expect(actual[0]).toBeCloseTo(expected[0], digits);
  expect(actual[1]).toBeCloseTo(expected[1], digits);
  expect(actual[2]).toBeCloseTo(expected[2], digits);
}

function expectMat4Close(
  actual: readonly number[],
  expected: readonly number[],
  eps = EPS
): void {
  expect(actual).toHaveLength(16);
  const digits = -Math.log10(eps);
  for (let i = 0; i < 16; i++) {
    expect(actual[i]).toBeCloseTo(expected[i] as number, digits);
  }
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vecLen(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== "object") {
    return obj;
  }
  Object.freeze(obj);
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    deepFreeze((obj as Record<string, unknown>)[key]);
  }
  return obj;
}

function assertValid(scene: unknown): void {
  const res = validateScene(scene);
  expect(
    res.valid,
    `Expected valid scene, got: ${JSON.stringify(res.issues)}`
  ).toBe(true);
  expect(res.issues).toEqual([]);
}

function assertInvalid(scene: unknown, label: string): void {
  const res = validateScene(scene);
  expect(res.valid, `Expected invalid scene (${label})`).toBe(false);
  expect(res.issues.length).toBeGreaterThan(0);
}

function mustApply(scene: Scene, op: Operation): Scene {
  const snapshot = JSON.stringify(scene);
  const res = applyOp(scene, op);
  expect(
    res.ok,
    `Expected op to succeed: ${JSON.stringify(op)} -> ${!res.ok ? res.error : ""}`
  ).toBe(true);
  expect(JSON.stringify(scene)).toBe(snapshot);
  if (!res.ok) {
    throw new Error(res.error);
  }
  return res.scene;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe("1. Default scene & STEVE_V1_RIG integrity", () => {
  it("createDefaultScene() produces a valid v1 scene with palette[0] = minecraft:air", () => {
    const scene = createDefaultScene();
    assertValid(scene);
    expect(scene.schemaVersion).toBe(1);
    expect(scene.meta.coordSystem).toBe("right-handed-y-up");
    expect(scene.meta.rotationOrder).toBe("YXZ");
    expect(scene.world.palette[0]?.id).toBe("minecraft:air");
    expect(scene.world.meta.originOffset).toEqual([0, 0, 0]);
    expect(scene.world.storage.kind).toBe("sparse");
  });

  it("createDefaultScene respects custom fps and durationFrames", () => {
    const scene = createDefaultScene({ fps: 60, durationFrames: 240 });
    assertValid(scene);
    expect(scene.meta.fps).toBe(60);
    expect(scene.meta.durationFrames).toBe(240);
  });

  it("STEVE_V1_RIG contains exactly 7 canonical parts and is deeply frozen", () => {
    const ids = STEVE_V1_PARTS.map((p) => p.id);
    expect(ids).toEqual([
      "root",
      "torso",
      "head",
      "leftArm",
      "rightArm",
      "leftLeg",
      "rightLeg",
    ]);
    expect(Object.isFrozen(STEVE_V1_RIG)).toBe(true);
    expect(Object.isFrozen(STEVE_V1_PARTS)).toBe(true);
    for (const part of STEVE_V1_PARTS) {
      expect(Object.isFrozen(part)).toBe(true);
      expect(Object.isFrozen(part.pivot)).toBe(true);
      expect(Object.isFrozen(part.size)).toBe(true);
      expect(Object.isFrozen(part.meshOffset)).toBe(true);
    }
  });

  it("mutating a scene's rig parts does not corrupt STEVE_V1_RIG or other scenes", () => {
    const s1 = createDefaultScene();
    const s2 = createDefaultScene();
    const head1 = s1.rig.parts.find((p) => p.id === "head");
    expect(head1).toBeDefined();
    head1!.pivot[1] = 999;
    const head2 = s2.rig.parts.find((p) => p.id === "head");
    expect(head2?.pivot).toEqual([0, 0.75, 0]);
    expect(STEVE_V1_PARTS[2]?.pivot).toEqual([0, 0.75, 0]);
  });
});

describe("2. Operations, purity, and immutability", () => {
  it("deeply frozen scene succeeds across all operations without mutating input", () => {
    const s0 = deepFreeze(createDefaultScene({ fps: 30, durationFrames: 100 }));
    const s1 = mustApply(s0, { type: "meta.set", fps: 24, durationFrames: 120 });
    const s2 = mustApply(s1, {
      type: "block.set",
      pos: [0, 0, 0],
      blockId: "minecraft:stone",
    });
    const s3 = mustApply(s2, {
      type: "block.fill",
      from: [1, 0, 1],
      to: [2, 1, 2],
      blockId: "minecraft:dirt",
    });
    const s4 = mustApply(s3, { type: "block.remove", pos: [0, 0, 0] });
    const s5 = mustApply(s4, {
      type: "kf.set",
      targetPath: "steve.rightArm.rot",
      frame: 10,
      value: [90, 0, 0],
      easing: "linear",
    });
    const s6 = mustApply(s5, {
      type: "camera.setDefault",
      pos: [0, 3, 6],
      target: [0, 1, 0],
      fov: 60,
    });
    const s7 = mustApply(s6, {
      type: "kf.remove",
      targetPath: "steve.rightArm.rot",
      frame: 10,
    });
    assertValid(s7);
  });

  describe("meta.set", () => {
    it("rejects shrinking durationFrames below an existing keyframe frame", () => {
      let scene = createDefaultScene({ durationFrames: 100 });
      scene = mustApply(scene, {
        type: "kf.set",
        targetPath: "steve.head.rot",
        frame: 60,
        value: [0, 45, 0],
        easing: "linear",
      });
      const snapshot = JSON.stringify(scene);
      const res = applyOp(scene, { type: "meta.set", durationFrames: 59 });
      expect(res.ok).toBe(false);
      expect(JSON.stringify(scene)).toBe(snapshot);
    });

    it("accepts durationFrames equal to max existing keyframe frame", () => {
      let scene = createDefaultScene({ durationFrames: 100 });
      scene = mustApply(scene, {
        type: "kf.set",
        targetPath: "steve.head.rot",
        frame: 60,
        value: [0, 45, 0],
        easing: "linear",
      });
      const updated = mustApply(scene, { type: "meta.set", durationFrames: 60 });
      expect(updated.meta.durationFrames).toBe(60);
      assertValid(updated);
    });
  });

  describe("block.set / block.remove / block.fill", () => {
    it("supports negative coordinates and updates existing blocks without reordering palette", () => {
      let scene = createDefaultScene();
      scene = mustApply(scene, {
        type: "block.set",
        pos: [-10, -64, 5],
        blockId: "minecraft:bedrock",
      });
      assertValid(scene);
      const paletteAfterFirst = cloneJson(scene.world.palette);

      scene = mustApply(scene, {
        type: "block.set",
        pos: [-10, -64, 5],
        blockId: "minecraft:obsidian",
      });
      assertValid(scene);
      expect(scene.world.palette.slice(0, paletteAfterFirst.length)).toEqual(
        paletteAfterFirst
      );
      expect(scene.world.storage.blocks).toHaveLength(1);
    });

    it("setting minecraft:air deletes the block without reordering palette", () => {
      let scene = createDefaultScene();
      scene = mustApply(scene, {
        type: "block.set",
        pos: [0, 0, 0],
        blockId: "minecraft:stone",
      });
      scene = mustApply(scene, {
        type: "block.set",
        pos: [1, 0, 0],
        blockId: "minecraft:dirt",
      });
      const paletteBefore = cloneJson(scene.world.palette);

      scene = mustApply(scene, {
        type: "block.set",
        pos: [0, 0, 0],
        blockId: "minecraft:air",
      });
      assertValid(scene);
      expect(scene.world.storage.blocks).toHaveLength(1);
      expect(scene.world.palette).toEqual(paletteBefore);
    });

    it("block.remove on a non-existent block is an idempotent no-op without reordering palette", () => {
      let scene = createDefaultScene();
      scene = mustApply(scene, {
        type: "block.set",
        pos: [1, 2, 3],
        blockId: "minecraft:stone",
      });
      const paletteBefore = cloneJson(scene.world.palette);
      const blocksBefore = cloneJson(scene.world.storage.blocks);

      scene = mustApply(scene, { type: "block.remove", pos: [99, 99, 99] });
      assertValid(scene);
      expect(scene.world.palette).toEqual(paletteBefore);
      expect(scene.world.storage.blocks).toEqual(blocksBefore);
    });

    it("block.fill handles reversed bounds and clears with minecraft:air", () => {
      let scene = createDefaultScene();
      scene = mustApply(scene, {
        type: "block.fill",
        from: [3, 2, 1],
        to: [1, 0, -1],
        blockId: "minecraft:oak_planks",
      });
      assertValid(scene);
      expect(scene.world.storage.blocks).toHaveLength(27);

      scene = mustApply(scene, {
        type: "block.fill",
        from: [2, 1, 0],
        to: [1, 0, -1],
        blockId: "minecraft:air",
      });
      assertValid(scene);
      expect(scene.world.storage.blocks).toHaveLength(19);
    });

    it("block.fill rejects volumes exceeding MAX_FILL_BLOCKS", () => {
      const scene = createDefaultScene();
      // 41 * 41 * 41 = 68,921 > 65,536
      const res = applyOp(scene, {
        type: "block.fill",
        from: [0, 0, 0],
        to: [40, 40, 40],
        blockId: "minecraft:stone",
      });
      expect(res.ok).toBe(false);
      expect(MAX_FILL_BLOCKS).toBe(65_536);
    });
  });

  describe("kf.set / kf.remove", () => {
    it("out-of-order kf.set keeps keyframes strictly sorted; duplicate frame replaces existing", () => {
      let scene = createDefaultScene({ durationFrames: 100 });
      scene = mustApply(scene, {
        type: "kf.set",
        targetPath: "steve.head.rot",
        frame: 30,
        value: [0, 30, 0],
        easing: "linear",
      });
      scene = mustApply(scene, {
        type: "kf.set",
        targetPath: "steve.head.rot",
        frame: 10,
        value: [0, 10, 0],
        easing: "easeIn",
      });
      scene = mustApply(scene, {
        type: "kf.set",
        targetPath: "steve.head.rot",
        frame: 20,
        value: [0, 20, 0],
        easing: "easeOut",
      });
      scene = mustApply(scene, {
        type: "kf.set",
        targetPath: "steve.head.rot",
        frame: 20,
        value: [0, 99, 0],
        easing: "step",
      });

      assertValid(scene);
      const track = scene.tracks.find((t) => t.targetPath === "steve.head.rot");
      expect(track).toBeDefined();
      expect(track!.keyframes.map((k) => k.frame)).toEqual([10, 20, 30]);
      expect(track!.keyframes[1]?.value).toEqual([0, 99, 0]);
      expect(track!.keyframes[1]?.easing).toBe("step");
    });

    it("kf.remove deletes empty track cleanly and is an idempotent no-op for absent frames", () => {
      let scene = createDefaultScene({ durationFrames: 100 });
      scene = mustApply(scene, {
        type: "kf.set",
        targetPath: "steve.head.rot",
        frame: 10,
        value: [0, 10, 0],
        easing: "linear",
      });

      const afterAbsent = mustApply(scene, {
        type: "kf.remove",
        targetPath: "steve.head.rot",
        frame: 55,
      });
      expect(afterAbsent.tracks).toHaveLength(1);

      const afterLast = mustApply(afterAbsent, {
        type: "kf.remove",
        targetPath: "steve.head.rot",
        frame: 10,
      });
      expect(afterLast.tracks).toHaveLength(0);
      assertValid(afterLast);

      const afterAbsentTrack = mustApply(afterLast, {
        type: "kf.remove",
        targetPath: "steve.head.rot",
        frame: 10,
      });
      expect(afterAbsentTrack.tracks).toHaveLength(0);
    });
  });

  describe("batch", () => {
    it("is atomic: when op 2 fails, op 1 is rolled back and scene is unchanged", () => {
      const scene = createDefaultScene({ durationFrames: 50 });
      const snapshot = JSON.stringify(scene);

      const res = applyOp(scene, {
        type: "batch",
        ops: [
          {
            type: "block.set",
            pos: [0, 0, 0],
            blockId: "minecraft:diamond_block",
          },
          {
            type: "kf.set",
            targetPath: "steve.head.rot",
            frame: 999,
            value: [0, 0, 0],
            easing: "linear",
          },
        ],
      });

      expect(res.ok).toBe(false);
      expect(JSON.stringify(scene)).toBe(snapshot);
    });

    it("rejects nested batch at runtime", () => {
      const scene = createDefaultScene();
      const nestedBatch = {
        type: "batch",
        ops: [
          {
            type: "batch",
            ops: [
              {
                type: "block.set",
                pos: [0, 0, 0],
                blockId: "minecraft:stone",
              },
            ],
          },
        ],
      } as unknown as Operation;

      const res = applyOp(scene, nestedBatch);
      expect(res.ok).toBe(false);
    });
  });
});

describe("3. Easing functions & left-keyframe interval semantics", () => {
  const modes: EasingMode[] = ["step", "linear", "easeIn", "easeOut", "easeInOut"];
  const samples = [0, 0.25, 0.5, 0.75, 1];

  it("evaluates all 5 easing modes accurately and clamps t < 0 and t > 1", () => {
    for (const mode of modes) {
      expect(applyEasing(mode, -0.5)).toBeCloseTo(applyEasing(mode, 0), 6);
      expect(applyEasing(mode, 1.5)).toBeCloseTo(applyEasing(mode, 1), 6);
      expect(applyEasing(mode, 0)).toBeCloseTo(0, 6);
      expect(applyEasing(mode, 1)).toBeCloseTo(1, 6);
      for (const t of samples) {
        const v = applyEasing(mode, t);
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }

    expect(applyEasing("step", 0)).toBe(0);
    expect(applyEasing("step", 0.25)).toBe(0);
    expect(applyEasing("step", 0.5)).toBe(0);
    expect(applyEasing("step", 0.75)).toBe(0);
    expect(applyEasing("step", 1)).toBe(1);

    for (const t of samples) {
      expect(applyEasing("linear", t)).toBeCloseTo(t, 6);
    }

    expect(applyEasing("easeIn", 0.25)).toBeLessThan(0.25);
    expect(applyEasing("easeIn", 0.5)).toBeCloseTo(0.125, 6);
    expect(applyEasing("easeOut", 0.5)).toBeCloseTo(0.875, 6);
    expect(applyEasing("easeInOut", 0.25)).toBeLessThan(0.25);
    expect(applyEasing("easeInOut", 0.5)).toBeCloseTo(0.5, 6);
    expect(applyEasing("easeInOut", 0.75)).toBeGreaterThan(0.75);
    expect(
      applyEasing("easeInOut", 0.25) + applyEasing("easeInOut", 0.75)
    ).toBeCloseTo(1, 6);
  });

  it("applies the LEFT keyframe's easing to the interval [k0, k1]", () => {
    let scene = createDefaultScene({ durationFrames: 20 });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "camera.fov",
      frame: 0,
      value: 40,
      easing: "step",
    });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "camera.fov",
      frame: 10,
      value: 80,
      easing: "linear",
    });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "camera.fov",
      frame: 20,
      value: 100,
      easing: "step",
    });

    expect(evaluateScene(scene, 5).camera.fov).toBeCloseTo(40, 6);
    expect(evaluateScene(scene, 9.99).camera.fov).toBeCloseTo(40, 6);
    expect(evaluateScene(scene, 10).camera.fov).toBeCloseTo(80, 6);
    expect(evaluateScene(scene, 15).camera.fov).toBeCloseTo(90, 6);
  });
});

describe("4. Evaluator clamping, fallback, fractional frames & determinism", () => {
  it("clamps before first keyframe, clamps after last keyframe, and falls back for missing tracks", () => {
    let scene = createDefaultScene({ durationFrames: 30 });
    scene = mustApply(scene, {
      type: "camera.setDefault",
      pos: [0, 2, 5],
      target: [0, 1, 0],
      fov: 55,
    });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "camera.fov",
      frame: 10,
      value: 40,
      easing: "linear",
    });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "camera.fov",
      frame: 20,
      value: 80,
      easing: "linear",
    });

    expect(evaluateScene(scene, 0).camera.fov).toBeCloseTo(40, 6);
    expect(evaluateScene(scene, 10).camera.fov).toBeCloseTo(40, 6);
    expect(evaluateScene(scene, 15).camera.fov).toBeCloseTo(60, 6);
    expect(evaluateScene(scene, 20).camera.fov).toBeCloseTo(80, 6);
    expect(evaluateScene(scene, 30).camera.fov).toBeCloseTo(80, 6);

    expectVec3Close(evaluateScene(scene, 15).camera.pos, [0, 2, 5]);
  });

  it("handles fractional frames deterministically to 1e-6", () => {
    let scene = createDefaultScene({ durationFrames: 10 });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.head.rot",
      frame: 0,
      value: [0, 0, 0],
      easing: "easeInOut",
    });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.head.rot",
      frame: 3,
      value: [0, 90, 0],
      easing: "linear",
    });

    const a = evaluateScene(scene, 1.5);
    const b = evaluateScene(scene, 1.5);
    expect(a.timeSeconds).toBeCloseTo(1.5 / scene.meta.fps, 6);
    expectVec3Close(a.rig.head.meshWorldPosition, b.rig.head.meshWorldPosition, 1e-6);
    expectMat4Close(a.rig.head.meshWorldMatrix, b.rig.head.meshWorldMatrix, 1e-6);
  });

  it("throws on non-finite evaluation frames", () => {
    const scene = createDefaultScene();
    expect(() => evaluateScene(scene, Number.NaN)).toThrow();
    expect(() => evaluateScene(scene, Number.POSITIVE_INFINITY)).toThrow();
  });

  it("evaluateValidatedScene matches evaluateScene on validated scenes and still checks frames", () => {
    let scene = createDefaultScene({ durationFrames: 48 });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.root.pos",
      frame: 0,
      value: [0, 0, 0],
      easing: "linear",
    });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.root.pos",
      frame: 48,
      value: [4, 0, 2],
      easing: "easeInOut",
    });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.head.rot",
      frame: 0,
      value: [0, 0, 0],
      easing: "linear",
    });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.head.rot",
      frame: 12,
      value: [15, 90, 0],
      easing: "linear",
    });

    for (const frame of [0, 1.5, 12, 47.99]) {
      expect(evaluateValidatedScene(scene, frame)).toEqual(evaluateScene(scene, frame));
    }
    expect(() => evaluateValidatedScene(scene, Number.NaN)).toThrow(/Invalid evaluation frame/);
    expect(() =>
      evaluateValidatedScene(scene, Number.POSITIVE_INFINITY),
    ).toThrow(/Invalid evaluation frame/);
  });
});

describe("5. Math utilities & Steve v1 rig hierarchy", () => {
  it("uses column-major Mat4 layout (translation at indices 12, 13, 14)", () => {
    const id = mat4Identity();
    expectMat4Close(id, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

    const t = mat4Translation([3, -4, 5]);
    expect(t[12]).toBeCloseTo(3, 6);
    expect(t[13]).toBeCloseTo(-4, 6);
    expect(t[14]).toBeCloseTo(5, 6);
    expect(t[15]).toBeCloseTo(1, 6);
    expectVec3Close(mat4TransformPoint(t, [1, 2, 3]), [4, -2, 8]);
  });

  it("uses YXZ rotation order (distinguishable from XYZ with [45, 90, 0])", () => {
    const m = mat4FromEulerYXZ([45, 90, 0]);
    // YXZ: Ry(90) * Rx(45) * [1, 0, 0] = Ry(90) * [1, 0, 0] = [0, 0, -1]
    expectVec3Close(mat4TransformPoint(m, [1, 0, 0]), [0, 0, -1]);
  });

  it("Steve v1 rest-pose world positions place feet at y=0 and head top at y=2.0", () => {
    const scene = createDefaultScene();
    const ev = evaluateScene(scene, 0);

    expectVec3Close(ev.rig.root.pivotWorldPosition, [0, 0.75, 0]);
    expectVec3Close(ev.rig.torso.pivotWorldPosition, [0, 0.75, 0]);
    expectVec3Close(ev.rig.torso.meshWorldPosition, [0, 1.125, 0]);
    expectVec3Close(ev.rig.head.pivotWorldPosition, [0, 1.5, 0]);
    expectVec3Close(ev.rig.head.meshWorldPosition, [0, 1.75, 0]);
    expectVec3Close(ev.rig.leftArm.pivotWorldPosition, [0.375, 1.375, 0]);
    expectVec3Close(ev.rig.leftArm.meshWorldPosition, [0.375, 1.125, 0]);
    expectVec3Close(ev.rig.rightArm.pivotWorldPosition, [-0.375, 1.375, 0]);
    expectVec3Close(ev.rig.rightArm.meshWorldPosition, [-0.375, 1.125, 0]);
    expectVec3Close(ev.rig.leftLeg.pivotWorldPosition, [0.125, 0.75, 0]);
    expectVec3Close(ev.rig.leftLeg.meshWorldPosition, [0.125, 0.375, 0]);
    expectVec3Close(ev.rig.rightLeg.pivotWorldPosition, [-0.125, 0.75, 0]);
    expectVec3Close(ev.rig.rightLeg.meshWorldPosition, [-0.125, 0.375, 0]);
  });

  it("rotating rightArm by +90 deg around X keeps shoulder pivot fixed and rotates mesh center around shoulder", () => {
    let scene = createDefaultScene({ durationFrames: 10 });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.rightArm.rot",
      frame: 0,
      value: [90, 0, 0],
      easing: "linear",
    });
    const ev = evaluateScene(scene, 0);
    expectVec3Close(ev.rig.rightArm.pivotWorldPosition, [-0.375, 1.375, 0]);
    expectVec3Close(ev.rig.rightArm.meshWorldPosition, [-0.375, 1.375, -0.25]);
  });

  it("rotating torso by +90 deg around Y propagates to head and arms, leaving legs untouched", () => {
    let scene = createDefaultScene({ durationFrames: 10 });
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.torso.rot",
      frame: 0,
      value: [0, 90, 0],
      easing: "linear",
    });
    const ev = evaluateScene(scene, 0);

    expectVec3Close(ev.rig.head.pivotWorldPosition, [0, 1.5, 0]);
    expectVec3Close(ev.rig.head.meshWorldPosition, [0, 1.75, 0]);
    expectVec3Close(ev.rig.leftArm.pivotWorldPosition, [0, 1.375, -0.375]);
    expectVec3Close(ev.rig.leftArm.meshWorldPosition, [0, 1.125, -0.375]);
    expectVec3Close(ev.rig.rightArm.pivotWorldPosition, [0, 1.375, 0.375]);
    expectVec3Close(ev.rig.rightArm.meshWorldPosition, [0, 1.125, 0.375]);

    expectVec3Close(ev.rig.leftLeg.meshWorldPosition, [0.125, 0.375, 0]);
    expectVec3Close(ev.rig.rightLeg.meshWorldPosition, [-0.125, 0.375, 0]);
  });

  it("translating steve.root.pos translates all 7 parts equally", () => {
    let scene = createDefaultScene({ durationFrames: 10 });
    const rest = evaluateScene(scene, 0);
    scene = mustApply(scene, {
      type: "kf.set",
      targetPath: "steve.root.pos",
      frame: 0,
      value: [2, 3, -1],
      easing: "linear",
    });
    const moved = evaluateScene(scene, 0);

    const partIds: RigPartId[] = [
      "root",
      "torso",
      "head",
      "leftArm",
      "rightArm",
      "leftLeg",
      "rightLeg",
    ];
    for (const partId of partIds) {
      const rp = rest.rig[partId].meshWorldPosition;
      const mp = moved.rig[partId].meshWorldPosition;
      expectVec3Close(mp, [rp[0] + 2, rp[1] + 3, rp[2] - 1]);
    }
  });
});

describe("6. Camera evaluation (normal, vertical fallback, tracks)", () => {
  function assertOrthonormalAndInverse(
    cam: ReturnType<typeof computeCameraMatrices>
  ): void {
    for (const v of [cam.forward, cam.right, cam.up]) {
      expect(vecLen(v)).toBeCloseTo(1, 6);
      expect(
        Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])
      ).toBe(true);
    }
    expect(dot(cam.forward, cam.right)).toBeCloseTo(0, 6);
    expect(dot(cam.forward, cam.up)).toBeCloseTo(0, 6);
    expect(dot(cam.right, cam.up)).toBeCloseTo(0, 6);

    const prod = mat4Multiply(cam.viewMatrix as Mat4, cam.worldMatrix as Mat4);
    expectMat4Close(prod, mat4Identity(), 1e-5);
  }

  it("normal camera produces orthonormal basis, usedVerticalFallback=false, view*world=I", () => {
    const cam = computeCameraMatrices([0, 2, 5], [0, 1, 0]);
    expect(cam.usedVerticalFallback).toBe(false);
    assertOrthonormalAndInverse(cam);
  });

  it("vertical camera directly above target uses safe fallback without NaN", () => {
    const cam = computeCameraMatrices([0, 10, 0], [0, 0, 0]);
    expect(cam.usedVerticalFallback).toBe(true);
    expectVec3Close(cam.forward, [0, -1, 0]);
    expectVec3Close(cam.right, [1, 0, 0]);
    expectVec3Close(cam.up, [0, 0, -1]);
    assertOrthonormalAndInverse(cam);
  });

  it("vertical camera directly below target uses safe fallback without NaN", () => {
    const cam = computeCameraMatrices([0, -10, 0], [0, 0, 0]);
    expect(cam.usedVerticalFallback).toBe(true);
    expectVec3Close(cam.forward, [0, 1, 0]);
    expectVec3Close(cam.right, [1, 0, 0]);
    expectVec3Close(cam.up, [0, 0, 1]);
    assertOrthonormalAndInverse(cam);
  });

  it("interpolates camera.pos, camera.target, and camera.fov tracks cleanly", () => {
    let scene = createDefaultScene({ durationFrames: 20 });
    scene = mustApply(scene, {
      type: "batch",
      ops: [
        { type: "kf.set", targetPath: "camera.pos", frame: 0, value: [0, 2, 10], easing: "linear" },
        { type: "kf.set", targetPath: "camera.pos", frame: 10, value: [10, 2, 0], easing: "linear" },
        { type: "kf.set", targetPath: "camera.target", frame: 0, value: [0, 1, 0], easing: "linear" },
        { type: "kf.set", targetPath: "camera.target", frame: 10, value: [0, 3, 0], easing: "linear" },
        { type: "kf.set", targetPath: "camera.fov", frame: 0, value: 40, easing: "linear" },
        { type: "kf.set", targetPath: "camera.fov", frame: 10, value: 80, easing: "linear" },
      ],
    });

    const ev = evaluateScene(scene, 5);
    expectVec3Close(ev.camera.pos, [5, 2, 5]);
    expectVec3Close(ev.camera.target, [0, 2, 0]);
    expect(ev.camera.fov).toBeCloseTo(60, 6);
    expect(ev.camera.usedVerticalFallback).toBe(false);
  });
});

describe("7. Adversarial validator tests", () => {
  it("rejects non-objects, wrong schemaVersion, and non-finite meta values", () => {
    assertInvalid(null, "null");
    assertInvalid(undefined, "undefined");
    assertInvalid({}, "empty object");

    const badVer = cloneJson(createDefaultScene()) as Record<string, unknown>;
    badVer["schemaVersion"] = 2;
    assertInvalid(badVer, "schemaVersion 2");

    const badFps = cloneJson(createDefaultScene());
    badFps.meta.fps = Number.NaN;
    assertInvalid(badFps, "NaN fps");

    const badDur = cloneJson(createDefaultScene());
    badDur.meta.durationFrames = 0;
    assertInvalid(badDur, "durationFrames 0");
  });

  it("rejects corrupted world palette and sparse blocks", () => {
    const noAir = cloneJson(createDefaultScene());
    noAir.world.palette[0] = { id: "minecraft:stone" };
    assertInvalid(noAir, "palette[0] not air");

    const badNs = cloneJson(createDefaultScene());
    badNs.world.palette.push({ id: "stone" });
    assertInvalid(badNs, "block id missing namespace");

    const dupPalette = cloneJson(createDefaultScene());
    dupPalette.world.palette.push({ id: "minecraft:stone" }, { id: "minecraft:stone" });
    assertInvalid(dupPalette, "duplicate palette entry");

    const airInSparse = cloneJson(createDefaultScene());
    airInSparse.world.storage.blocks.push([0, 0, 0, 0]);
    assertInvalid(airInSparse, "paletteIndex 0 in sparse blocks");

    const oobPalette = cloneJson(createDefaultScene());
    oobPalette.world.storage.blocks.push([0, 0, 0, 5]);
    assertInvalid(oobPalette, "out-of-range paletteIndex");

    const floatBlock = cloneJson(createDefaultScene());
    floatBlock.world.palette.push({ id: "minecraft:stone" });
    floatBlock.world.storage.blocks.push([1.5, 0, 0, 1]);
    assertInvalid(floatBlock, "non-integer block coord");

    const dupBlock = cloneJson(createDefaultScene());
    dupBlock.world.palette.push({ id: "minecraft:stone" });
    dupBlock.world.storage.blocks.push([0, 0, 0, 1], [0, 0, 0, 1]);
    assertInvalid(dupBlock, "duplicate block coords");
  });

  it("rejects invalid camera defaults and corrupted rig", () => {
    const sameCam = cloneJson(createDefaultScene());
    sameCam.camera.pos = [1, 2, 3];
    sameCam.camera.target = [1, 2, 3];
    assertInvalid(sameCam, "camera pos equals target");

    const lowFov = cloneJson(createDefaultScene());
    lowFov.camera.fov = 0;
    assertInvalid(lowFov, "fov 0");

    const highFov = cloneJson(createDefaultScene());
    highFov.camera.fov = 180;
    assertInvalid(highFov, "fov 180");

    const badRig = cloneJson(createDefaultScene());
    badRig.rig.parts.pop();
    assertInvalid(badRig, "missing rig part");
  });

  it("rejects invalid tracks, unsorted/duplicate frames, wrong valueType, and bad easing", () => {
    const dupTrack = cloneJson(createDefaultScene());
    dupTrack.tracks.push(
      { targetPath: "camera.fov", valueType: "number", keyframes: [{ frame: 0, value: 50, easing: "linear" }] },
      { targetPath: "camera.fov", valueType: "number", keyframes: [{ frame: 1, value: 60, easing: "linear" }] }
    );
    assertInvalid(dupTrack, "duplicate targetPath");

    const unsorted = cloneJson(createDefaultScene());
    unsorted.tracks.push({
      targetPath: "camera.fov",
      valueType: "number",
      keyframes: [
        { frame: 10, value: 50, easing: "linear" },
        { frame: 5, value: 60, easing: "linear" },
      ],
    });
    assertInvalid(unsorted, "unsorted keyframes");

    const dupFrame = cloneJson(createDefaultScene());
    dupFrame.tracks.push({
      targetPath: "camera.fov",
      valueType: "number",
      keyframes: [
        { frame: 5, value: 50, easing: "linear" },
        { frame: 5, value: 60, easing: "linear" },
      ],
    });
    assertInvalid(dupFrame, "duplicate keyframe frame");

    const oobFrame = cloneJson(createDefaultScene({ durationFrames: 10 }));
    oobFrame.tracks.push({
      targetPath: "camera.fov",
      valueType: "number",
      keyframes: [{ frame: 11, value: 50, easing: "linear" }],
    });
    assertInvalid(oobFrame, "frame > durationFrames");

    const negFrame = cloneJson(createDefaultScene());
    negFrame.tracks.push({
      targetPath: "camera.fov",
      valueType: "number",
      keyframes: [{ frame: -1, value: 50, easing: "linear" }],
    });
    assertInvalid(negFrame, "negative frame");

    const badEasing = cloneJson(createDefaultScene());
    (badEasing.tracks as unknown[]).push({
      targetPath: "camera.fov",
      valueType: "number",
      keyframes: [{ frame: 0, value: 50, easing: "bounce" }],
    });
    assertInvalid(badEasing, "invalid easing");

    const wrongType = cloneJson(createDefaultScene());
    (wrongType.tracks as unknown[]).push({
      targetPath: "camera.fov",
      valueType: "vec3",
      keyframes: [{ frame: 0, value: [1, 2, 3], easing: "linear" }],
    });
    assertInvalid(wrongType, "wrong valueType for camera.fov");

    const nanKf = cloneJson(createDefaultScene());
    nanKf.tracks.push({
      targetPath: "steve.head.rot",
      valueType: "vec3",
      keyframes: [{ frame: 0, value: [Number.NaN, 0, 0], easing: "linear" }],
    });
    assertInvalid(nanKf, "NaN keyframe value");
  });
});

describe("8. Safe integers & originOffset metadata contract", () => {
  const UNSAFE_VALUES = [1e20, 9_007_199_254_740_992, 1e300];

  it("validateScene rejects unsafe integer block coordinates", () => {
    for (const bad of UNSAFE_VALUES) {
      const scene = cloneJson(createDefaultScene());
      scene.world.palette.push({ id: "minecraft:stone" });
      scene.world.storage.blocks.push([bad, 0, 0, 1]);
      assertInvalid(scene, `block coordinate ${bad}`);
    }
  });

  it("validateScene rejects unsafe integer keyframe frames", () => {
    for (const bad of UNSAFE_VALUES) {
      const scene = cloneJson(createDefaultScene({ durationFrames: Number.MAX_SAFE_INTEGER }));
      scene.tracks.push({
        targetPath: "camera.fov",
        valueType: "number",
        keyframes: [{ frame: bad, value: 50, easing: "linear" }],
      });
      assertInvalid(scene, `keyframe frame ${bad}`);
    }
  });

  it("validateScene rejects unsafe integer originOffset, fps, durationFrames and paletteIndex", () => {
    for (const bad of UNSAFE_VALUES) {
      const offset = cloneJson(createDefaultScene());
      offset.world.meta.originOffset = [5, -3, bad];
      assertInvalid(offset, `originOffset ${bad}`);

      const fps = cloneJson(createDefaultScene());
      fps.meta.fps = bad;
      assertInvalid(fps, `fps ${bad}`);

      const duration = cloneJson(createDefaultScene());
      duration.meta.durationFrames = bad;
      assertInvalid(duration, `durationFrames ${bad}`);

      const paletteIndex = cloneJson(createDefaultScene());
      paletteIndex.world.palette.push({ id: "minecraft:stone" });
      paletteIndex.world.storage.blocks.push([0, 0, 0, bad]);
      assertInvalid(paletteIndex, `paletteIndex ${bad}`);
    }
  });

  it("validateScene accepts Number.MAX_SAFE_INTEGER where semantically valid", () => {
    const scene = cloneJson(createDefaultScene({ durationFrames: Number.MAX_SAFE_INTEGER }));
    scene.meta.fps = Number.MAX_SAFE_INTEGER;
    scene.world.meta.originOffset = [
      Number.MAX_SAFE_INTEGER,
      -Number.MAX_SAFE_INTEGER,
      0,
    ];
    scene.world.palette.push({ id: "minecraft:stone" });
    scene.world.storage.blocks.push([
      Number.MAX_SAFE_INTEGER,
      -Number.MAX_SAFE_INTEGER,
      0,
      1,
    ]);
    scene.tracks.push({
      targetPath: "camera.fov",
      valueType: "number",
      keyframes: [{ frame: Number.MAX_SAFE_INTEGER, value: 50, easing: "linear" }],
    });
    assertValid(scene);
  });

  it("applyOp rejects unsafe integer operation inputs without throwing", () => {
    const scene = createDefaultScene();
    const unsafeOps: Operation[] = [
      { type: "meta.set", fps: 1e20 },
      { type: "meta.set", durationFrames: 9_007_199_254_740_992 },
      { type: "block.set", pos: [1e20, 0, 0], blockId: "minecraft:stone" },
      { type: "block.remove", pos: [0, 9_007_199_254_740_992, 0] },
      {
        type: "block.fill",
        from: [1e300, 0, 0],
        to: [1, 1, 1],
        blockId: "minecraft:stone",
      },
      { type: "kf.set", targetPath: "camera.fov", frame: 9_007_199_254_740_992, value: 50 },
      { type: "kf.remove", targetPath: "camera.fov", frame: 1e20 },
    ];
    for (const op of unsafeOps) {
      const res = applyOp(scene, op);
      expect(res.ok, `Expected op to be rejected: ${JSON.stringify(op)}`).toBe(false);
      if (!res.ok) {
        expect(res.error.length).toBeGreaterThan(0);
      }
    }
  });

  it("block.fill rejects huge safe-integer bounds via volume check", () => {
    const res = applyOp(createDefaultScene(), {
      type: "block.fill",
      from: [-Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER],
      to: [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      blockId: "minecraft:stone",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("MAX_FILL_BLOCKS");
    }
  });

  it("preserves nonzero originOffset through validateScene, applyOp and cloneScene without changing evaluation", () => {
    const withOffset = createDefaultScene({ originOffset: [5, -3, 2] });
    const zeroOffset = createDefaultScene({ fps: 60, originOffset: [0, 0, 0] });
    assertValid(withOffset);

    const applied = mustApply(withOffset, { type: "meta.set", fps: 60 });
    expect(applied.world.meta.originOffset).toEqual([5, -3, 2]);

    const cloned = cloneScene(applied);
    expect(cloned.world.meta.originOffset).toEqual([5, -3, 2]);
    assertValid(cloned);

    for (const frame of [0, 10, 10.5, 299]) {
      expect(evaluateScene(cloned, frame)).toEqual(evaluateScene(zeroOffset, frame));
    }
    // original scene remains untouched by operations/cloning
    expect(withOffset.world.meta.originOffset).toEqual([5, -3, 2]);
  });
});
