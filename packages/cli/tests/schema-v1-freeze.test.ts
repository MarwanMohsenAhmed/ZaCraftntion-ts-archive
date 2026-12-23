// packages/cli/tests/schema-v1-freeze.test.ts
// Schema v1 freeze, golden fixture evaluation parity, and compatibility tests.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  cloneScene,
  evaluateScene,
  validateScene,
  type Scene,
} from "@minecraft-animation-engine/core";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = resolve(THIS_DIR, "../../../fixtures/golden-v1.scene.json");

function loadGolden(): Scene {
  return JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as Scene;
}

describe("Schema v1 freeze & golden fixture", () => {
  it("validates golden-v1.scene.json cleanly", () => {
    const golden = loadGolden();
    const res = validateScene(golden);
    expect(res).toEqual({ valid: true, issues: [] });
  });

  it("evaluates exact deterministic outputs at frames 0, 12, 24, 36, 48", () => {
    const golden = loadGolden();

    const f0 = evaluateScene(golden, 0);
    expect(f0.timeSeconds).toBe(0);
    expect(f0.rig.root.localPosition).toEqual([0, 0.75, 0]);
    expect(f0.rig.head.pivotWorldPosition).toEqual([0, 1.5, 0]);
    expect(f0.rig.head.meshWorldPosition).toEqual([0, 1.75, 0]);
    expect(f0.rig.leftArm.meshWorldPosition).toEqual([0.375, 1.125, 0]);
    expect(f0.camera.pos).toEqual([4, 2.5, 6]);
    expect(f0.camera.fov).toBe(50);
    expect(f0.camera.usedVerticalFallback).toBe(false);

    const f12 = evaluateScene(golden, 12);
    expect(f12.timeSeconds).toBe(0.5);
    expect(f12.rig.root.localPosition).toEqual([1, 1, -0.5]);
    expect(f12.rig.head.localRotationDeg).toEqual([0, 45, 0]);
    expect(f12.rig.head.meshWorldPosition).toEqual([1, 2, -0.5]);
    expect(f12.rig.leftArm.localRotationDeg).toEqual([-7.5, 0, 0]);
    expect(f12.rig.leftArm.meshWorldPosition[0]).toBeCloseTo(1.375, 10);
    expect(f12.rig.leftArm.meshWorldPosition[1]).toBeCloseTo(1.3771387846565475, 10);
    expect(f12.rig.leftArm.meshWorldPosition[2]).toBeCloseTo(-0.4673684519449871, 10);
    expect(f12.camera.pos).toEqual([3, 2.875, 6.5]);
    expect(f12.camera.fov).toBe(49);

    const f24 = evaluateScene(golden, 24);
    expect(f24.timeSeconds).toBe(1);
    expect(f24.rig.root.localPosition).toEqual([2, 1.25, -1]);
    expect(f24.rig.head.localRotationDeg).toEqual([0, 90, 0]);
    expect(f24.rig.head.meshWorldPosition).toEqual([2, 2.25, -1]);
    expect(f24.rig.leftArm.localRotationDeg).toEqual([-60, 0, 0]);
    expect(f24.rig.leftArm.meshWorldPosition[0]).toBeCloseTo(2.375, 10);
    expect(f24.rig.leftArm.meshWorldPosition[1]).toBeCloseTo(1.75, 10);
    expect(f24.rig.leftArm.meshWorldPosition[2]).toBeCloseTo(-0.7834936490538904, 10);
    expect(f24.camera.pos).toEqual([2, 3.25, 7]);
    expect(f24.camera.fov).toBe(42);

    const f36 = evaluateScene(golden, 36);
    expect(f36.timeSeconds).toBe(1.5);
    expect(f36.rig.root.localPosition).toEqual([2, 0.8125, -1]);
    expect(f36.rig.head.localRotationDeg).toEqual([0, 90, 0]);
    expect(f36.camera.pos).toEqual([1, 3.625, 7.5]);
    expect(f36.camera.fov).toBe(35);

    const f48 = evaluateScene(golden, 48);
    expect(f48.timeSeconds).toBe(2);
    expect(f48.rig.root.localPosition).toEqual([2, 0.75, -1]);
    expect(f48.rig.head.localRotationDeg).toEqual([0, 90, 0]);
    expect(f48.camera.pos).toEqual([0, 4, 8]);
    expect(f48.camera.fov).toBe(34);
  });

  it("rejects unsupported or missing schemaVersion with exact issue", () => {
    for (const badVersion of [0, 2, "1", null, undefined]) {
      const candidate = { ...loadGolden(), schemaVersion: badVersion } as unknown;
      const res = validateScene(candidate);
      expect(res.valid).toBe(false);
      expect(res.issues).toContainEqual({
        path: "schemaVersion",
        message: "must be 1",
      });
    }
  });

  it("rejects missing required fields across top-level sections", () => {
    const cases: Array<{ mutate: (s: Record<string, unknown>) => void; path: string }> = [
      { mutate: (s) => { delete (s.meta as Record<string, unknown>).fps; }, path: "meta.fps" },
      { mutate: (s) => { delete (s.world as Record<string, unknown>).storage; }, path: "world.storage" },
      { mutate: (s) => { delete (s.rig as Record<string, unknown>).parts; }, path: "rig.parts" },
      { mutate: (s) => { delete (s.camera as Record<string, unknown>).fov; }, path: "camera.fov" },
      { mutate: (s) => { delete s.tracks; }, path: "tracks" },
    ];

    for (const c of cases) {
      const candidate = JSON.parse(JSON.stringify(loadGolden())) as Record<string, unknown>;
      c.mutate(candidate);
      const res = validateScene(candidate);
      expect(res.valid).toBe(false);
      expect(res.issues.some((i) => i.path === c.path)).toBe(true);
    }
  });

  it("accepts extra/unknown fields in validateScene and strips them in cloneScene", () => {
    const extended = JSON.parse(JSON.stringify(loadGolden())) as Record<string, unknown>;
    extended.extraRoot = true;
    (extended.meta as Record<string, unknown>).extraMeta = "x";
    (extended.world as Record<string, unknown>).extraWorld = 123;
    ((extended.world as Record<string, unknown>).palette as Array<Record<string, unknown>>)[0]!.extraPalette = "p";
    (extended.rig as Record<string, unknown>).extraRig = [];
    (extended.camera as Record<string, unknown>).extraCamera = "c";
    ((extended.tracks as Array<Record<string, unknown>>)[0]!).extraTrack = "t";
    (((extended.tracks as Array<Record<string, unknown>>)[0]!.keyframes as Array<Record<string, unknown>>)[0]!).extraKf = "k";

    const res = validateScene(extended);
    expect(res).toEqual({ valid: true, issues: [] });

    const cloned = cloneScene(extended as unknown as Scene) as unknown as Record<string, unknown>;
    expect("extraRoot" in cloned).toBe(false);
    expect("extraMeta" in (cloned.meta as Record<string, unknown>)).toBe(false);
    expect("extraWorld" in (cloned.world as Record<string, unknown>)).toBe(false);
    expect("extraCamera" in (cloned.camera as Record<string, unknown>)).toBe(false);
  });
});
