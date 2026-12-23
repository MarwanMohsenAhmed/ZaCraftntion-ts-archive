// packages/ui/tests/inspectorModel.test.ts
// Pure unit tests for frame-dependent inspector text/value helpers.

import { describe, expect, it } from "vitest";
import {
  clampControlValue,
  formatCameraModeNote,
  formatSteveModeNote,
  formatVec3InputValue,
} from "../src/editor/inspectorModel.js";

describe("inspector frame-dependent formatting", () => {
  it("formats Steve mode notes for editing vs committing a keyframe", () => {
    expect(formatSteveModeNote(12, "linear")).toBe("Editing keyframe @ frame 12 (linear)");
    expect(formatSteveModeNote(12, null)).toBe(
      "Commits kf.set @ frame 12 (schema stores Steve poses as tracks)",
    );
  });

  it("formats camera mode notes for keyframe, base default, and interpolated states", () => {
    expect(formatCameraModeNote(7, true, true)).toBe("Editing keyframe @ frame 7");
    expect(formatCameraModeNote(7, false, false)).toBe(
      "Editing Base Default (camera.setDefault)",
    );
    expect(formatCameraModeNote(7, false, true)).toBe(
      "Interpolated — edits create KF @ frame 7",
    );
  });

  it("formats vec3 numeric inputs to at most three decimals without trailing zeros", () => {
    expect(formatVec3InputValue(1.23456)).toBe("1.235");
    expect(formatVec3InputValue(2)).toBe("2");
    expect(formatVec3InputValue(-0.0001)).toBe("0");
  });

  it("clamps control values to the slider range", () => {
    expect(clampControlValue(15, -10, 10)).toBe(10);
    expect(clampControlValue(-15, -10, 10)).toBe(-10);
    expect(clampControlValue(3.5, -10, 10)).toBe(3.5);
  });
});
