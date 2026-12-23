// packages/ui/tests/walkGenerator.test.ts
import { describe, expect, it } from "vitest";
import {
  applyOp,
  createDefaultScene,
  evaluateScene,
} from "@minecraft-animation-engine/core";
import {
  buildMultiSegmentWalkOp,
  buildWalkAnimationOp,
  type WalkActionMode,
} from "../src/editor/walkGenerator.js";

describe("buildWalkAnimationOp", () => {
  it("auto-calculates frames, facing yaw, and step keyframes for walking from A to B", () => {
    const scene = createDefaultScene({ fps: 24, durationFrames: 120 });
    const res = buildWalkAnimationOp(scene, {
      from: [0, 0, 0],
      to: [0, 0, 6],
      speed: 2.0,
      startFrame: 0,
      action: "none",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.summary.distance).toBeCloseTo(6, 3);
    expect(res.summary.startFrame).toBe(0);
    expect(res.summary.endFrame).toBe(72); // 6 / 2 = 3s * 24fps = 72
    expect(res.summary.yawDeg).toBeCloseTo(0, 1);
    expect(res.summary.clamped).toBe(false);
    expect(res.summary.stepCount).toBeGreaterThanOrEqual(4);

    const applied = applyOp(scene, res.op);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;

    const startEval = evaluateScene(applied.scene, 0);
    const midEval = evaluateScene(applied.scene, 36);
    const endEval = evaluateScene(applied.scene, 72);

    expect(startEval.rig.root.localPosition[2]).toBeCloseTo(0, 3);
    expect(midEval.rig.root.localPosition[2]).toBeCloseTo(3, 2);
    expect(endEval.rig.root.localPosition[2]).toBeCloseTo(6, 3);
    // Legs settle cleanly at start and stop
    expect(startEval.rig.leftLeg.localRotationDeg[0]).toBeCloseTo(0, 3);
    expect(endEval.rig.leftLeg.localRotationDeg[0]).toBeCloseTo(0, 3);
  });

  it("computes accurate facing yaw for +X, -X, and -Z movement", () => {
    const scene = createDefaultScene({ fps: 24, durationFrames: 120 });
    const east = buildWalkAnimationOp(scene, {
      from: [0, 0, 0],
      to: [4, 0, 0],
      speed: 2,
      startFrame: 0,
      action: "none",
    });
    expect(east.ok && east.summary.yawDeg).toBeCloseTo(90, 1);

    const west = buildWalkAnimationOp(scene, {
      from: [0, 0, 0],
      to: [-4, 0, 0],
      speed: 2,
      startFrame: 0,
      action: "none",
    });
    expect(west.ok && west.summary.yawDeg).toBeCloseTo(-90, 1);

    const north = buildWalkAnimationOp(scene, {
      from: [0, 0, 4],
      to: [0, 0, 0],
      speed: 2,
      startFrame: 0,
      action: "none",
    });
    expect(north.ok && Math.abs(north.summary.yawDeg)).toBeCloseTo(180, 1);
  });

  it("generates valid atomic batches for every default and custom action mode", () => {
    const scene = createDefaultScene({ fps: 24, durationFrames: 120 });
    const actions: WalkActionMode[] = [
      "none",
      "wave",
      "lookAround",
      "carry",
      "cheer",
      "custom",
    ];

    for (const action of actions) {
      const res = buildWalkAnimationOp(scene, {
        from: [0, 0, 0],
        to: [3, 0, 4],
        speed: 2.5,
        startFrame: 10,
        action,
        customPose:
          action === "custom"
            ? { rightArmX: -110, rightArmZ: 15, leftArmX: -30, headYaw: 20, headPitch: -5 }
            : undefined,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;

      const applied = applyOp(scene, res.op);
      expect(applied.ok).toBe(true);
    }
  });

  it("clears existing keyframes in [startFrame, endFrame] but keeps keyframes outside", () => {
    let scene = createDefaultScene({ fps: 24, durationFrames: 120 });
    const seed = applyOp(scene, {
      type: "batch",
      ops: [
        { type: "kf.set", targetPath: "steve.head.rot", frame: 5, value: [10, 0, 0], easing: "linear" },
        { type: "kf.set", targetPath: "steve.head.rot", frame: 20, value: [20, 0, 0], easing: "linear" },
        { type: "kf.set", targetPath: "steve.head.rot", frame: 110, value: [30, 0, 0], easing: "linear" },
      ],
    });
    expect(seed.ok).toBe(true);
    if (!seed.ok) return;
    scene = seed.scene;

    const res = buildWalkAnimationOp(scene, {
      from: [0, 0, 0],
      to: [0, 0, 4],
      speed: 2,
      startFrame: 10,
      action: "none",
      clearExistingInRange: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const applied = applyOp(scene, res.op);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;

    const headTrack = applied.scene.tracks.find((t) => t.targetPath === "steve.head.rot");
    const frames = headTrack?.keyframes.map((k) => k.frame) ?? [];
    expect(frames).toContain(5);
    expect(frames).toContain(110);
    expect(frames).not.toContain(20);
  });

  it("rejects invalid inputs and clamps gracefully when exceeding timeline end", () => {
    const scene = createDefaultScene({ fps: 24, durationFrames: 48 });

    expect(
      buildWalkAnimationOp(scene, {
        from: [1, 0, 1],
        to: [1, 0, 1],
        speed: 2,
        startFrame: 0,
        action: "none",
      }).ok,
    ).toBe(false);

    expect(
      buildWalkAnimationOp(scene, {
        from: [0, 0, 0],
        to: [5, 0, 0],
        speed: 0,
        startFrame: 0,
        action: "none",
      }).ok,
    ).toBe(false);

    const clamped = buildWalkAnimationOp(scene, {
      from: [0, 0, 0],
      to: [0, 0, 20],
      speed: 2,
      startFrame: 10,
      action: "wave",
    });
    expect(clamped.ok).toBe(true);
    if (clamped.ok) {
      expect(clamped.summary.clamped).toBe(true);
      expect(clamped.summary.endFrame).toBe(48);
    }
  });

  it("chains multi-segment waypoints A -> B -> C into one valid atomic batch", () => {
    const scene = createDefaultScene({ fps: 24, durationFrames: 240 });
    const res = buildMultiSegmentWalkOp(
      scene,
      [
        [0, 0, 0],
        [0, 0, 4],
        [4, 0, 4],
      ],
      {
        speed: 2,
        startFrame: 0,
        action: "wave",
      },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.summary.distance).toBeCloseTo(8, 2);
    expect(res.summary.endFrame).toBe(96);
    expect(res.summary.yawDeg).toBeCloseTo(90, 1);

    const applied = applyOp(scene, res.op);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;

    const endEval = evaluateScene(applied.scene, 96);
    expect(endEval.rig.root.localPosition[0]).toBeCloseTo(4, 2);
    expect(endEval.rig.root.localPosition[2]).toBeCloseTo(4, 2);
  });
});
