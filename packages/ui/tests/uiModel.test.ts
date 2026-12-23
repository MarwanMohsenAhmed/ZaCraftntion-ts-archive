// packages/ui/tests/uiModel.test.ts
// Pure unit tests for companion select -> renderer companion options mapping.

import { describe, expect, it } from "vitest";
import {
  buildCompanionOptions,
  isMobCompanionValue,
  parseCompanionSelection,
} from "../src/editor/uiModel.js";

describe("companion selection mapping", () => {
  it("maps none to null and hides position", () => {
    expect(parseCompanionSelection("none")).toEqual({ kind: "none" });
    expect(buildCompanionOptions("none", [2, 0, 2], -30)).toBeNull();
  });

  it("treats mob_ values and bare mob kinds as mob companions", () => {
    expect(parseCompanionSelection("mob_creeper")).toEqual({
      kind: "mob",
      mobKind: "creeper",
    });
    expect(parseCompanionSelection("enderman")).toEqual({
      kind: "mob",
      mobKind: "enderman",
    });
    expect(buildCompanionOptions("mob_pig", [2, 0, 2], -30, "torch")).toEqual({
      kind: "pig",
      pos: [2, 0, 2],
      yawDeg: -30,
    });
    expect(isMobCompanionValue("mob_chicken")).toBe(true);
    expect(isMobCompanionValue("creeper")).toBe(false);
  });

  it("keeps existing skin presets including creeper on Steve", () => {
    expect(parseCompanionSelection("creeper")).toEqual({
      kind: "skin",
      skin: "creeper",
    });
    expect(
      buildCompanionOptions("alex", [1.5, 0, -3], 45, "diamond_sword"),
    ).toEqual({
      skin: "alex",
      pos: [1.5, 0, -3],
      yawDeg: 45,
      heldItem: "diamond_sword",
    });
    expect(isMobCompanionValue("alex")).toBe(false);
  });

  it("falls back to none for unknown values", () => {
    expect(parseCompanionSelection("mob_unknown")).toEqual({ kind: "none" });
    expect(parseCompanionSelection("")).toEqual({ kind: "none" });
  });
});
