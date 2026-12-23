// packages/ui/tests/playController.test.ts
import { describe, expect, it } from "vitest";
import {
  applyOp,
  createDefaultScene,
  type Scene,
} from "@minecraft-animation-engine/core";
import {
  EYE_HEIGHT_SNEAKING,
  EYE_HEIGHT_STANDING,
  LivePlayController,
  createEmptyInput,
} from "../src/editor/playController.js";

function makeFloorScene(): Scene {
  const base = createDefaultScene({ fps: 24, durationFrames: 120 });
  const res = applyOp(base, {
    type: "block.fill",
    from: [-10, -1, -10],
    to: [10, -1, 10],
    blockId: "minecraft:grass_block",
  });
  if (!res.ok) throw new Error(res.error);
  return res.scene;
}

describe("LivePlayController", () => {
  it("lands cleanly on a solid floor under gravity and walks forward along yaw", () => {
    const scene = makeFloorScene();
    const ctrl = new LivePlayController(scene, [0, 1.0, 0], 0);
    const input = createEmptyInput();

    // Let gravity settle onto y = 0 floor
    for (let i = 0; i < 15; i++) {
      ctrl.step(0.05, input);
    }
    const settled = ctrl.getState();
    expect(settled.onGround).toBe(true);
    expect(settled.pos[1]).toBeCloseTo(0, 2);

    // Walk forward (+Z at yaw = 0)
    input.forward = true;
    for (let i = 0; i < 12; i++) {
      ctrl.step(0.05, input);
    }
    expect(ctrl.getState().pos[2]).toBeGreaterThan(1.0);
  });

  it("jumps upward, dips eye height when sneaking, and toggles 1st/3rd person view", () => {
    const scene = makeFloorScene();
    const ctrl = new LivePlayController(scene, [0, 0.01, 0], 0);
    const input = createEmptyInput();
    for (let i = 0; i < 10; i++) ctrl.step(0.05, input);

    expect(ctrl.getView()).toBe("thirdPerson");
    expect(ctrl.toggleView()).toBe("firstPerson");

    input.sneak = true;
    expect(ctrl.step(0.05, input).pose.eyeHeight).toBeCloseTo(EYE_HEIGHT_SNEAKING, 2);
    input.sneak = false;
    expect(ctrl.step(0.05, input).pose.eyeHeight).toBeCloseTo(EYE_HEIGHT_STANDING, 2);

    input.jump = true;
    const afterJump = ctrl.step(0.05, input);
    expect(afterJump.pose.pos[1]).toBeGreaterThan(0.1);
    expect(afterJump.pose.onGround).toBe(false);
  });

  it("records a live walk take into a valid atomic batch op", () => {
    const scene = makeFloorScene();
    const ctrl = new LivePlayController(scene, [0, 0.01, 0], 0);
    const input = createEmptyInput();
    for (let i = 0; i < 6; i++) ctrl.step(0.05, input);

    ctrl.startRecording();
    input.forward = true;
    for (let i = 0; i < 12; i++) {
      ctrl.step(0.05, input);
    }
    expect(ctrl.getSampleCount()).toBeGreaterThanOrEqual(2);

    const op = ctrl.stopRecordingAndBuildOp(scene, 0);
    expect(op).not.toBeNull();
    if (!op) return;

    const applied = applyOp(scene, op);
    expect(applied.ok).toBe(true);
  });
});
