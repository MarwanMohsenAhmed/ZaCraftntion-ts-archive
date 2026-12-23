import { describe, expect, it } from "vitest";
import {
  ENTITY_KINDS,
  applyOp,
  cloneSceneV2,
  createDefaultScene,
  createDefaultSceneV2,
  createEntityRig,
  evaluateScene,
  evaluateSceneV2,
  evaluateValidatedSceneV2,
  getEntityTargetPaths,
  upgradeSceneV1ToV2,
  validateScene,
  validateSceneV2,
  type EntityDef,
  type EntityKind,
  type EntityTrack,
  type Scene,
  type SceneV2,
  type Vec3,
} from "../src/index.js";

const EPS = 1e-6;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function expectVec3Close(actual: readonly number[], expected: Vec3, eps = 1e-9): void {
  expect(actual).toHaveLength(3);
  expect(actual[0]).toBeCloseTo(expected[0], eps === 1e-9 ? 9 : 6);
  expect(actual[1]).toBeCloseTo(expected[1], eps === 1e-9 ? 9 : 6);
  expect(actual[2]).toBeCloseTo(expected[2], eps === 1e-9 ? 9 : 6);
}

function expectInvalidV2(input: unknown, path: string): void {
  const res = validateSceneV2(input);
  expect(res.valid).toBe(false);
  if (!res.valid) {
    expect(res.issues.some((i) => i.path === path)).toBe(true);
  }
}

function track(
  targetPath: string,
  keyframes: Array<{ frame: number; value: Vec3; easing?: "linear" | "step" | "easeIn" | "easeOut" | "easeInOut" }>
): EntityTrack {
  return {
    targetPath,
    valueType: "vec3",
    keyframes: keyframes.map((kf) => ({
      frame: kf.frame,
      value: kf.value,
      easing: kf.easing ?? "linear",
    })),
  };
}

describe("Schema v2 scene model", () => {
  it("creates a valid default v2 scene with a single Steve entity", () => {
    const scene = createDefaultSceneV2();
    expect(scene.schemaVersion).toBe(2);
    expect(validateSceneV2(scene)).toEqual({ valid: true, issues: [] });
    expect(scene.entities).toHaveLength(1);
    expect(scene.entities[0]?.id).toBe("steve");
    expect(scene.entities[0]?.kind).toBe("steve");
    expect(scene.entities[0]?.skin).toBe("steve");
    expect(scene.entities[0]?.position).toEqual([0, 0, 0]);
    expect(scene.entities[0]?.rotationDeg).toEqual([0, 0, 0]);
    expect(scene.entities[0]?.tracks).toEqual([]);
    expect(scene.entities[0]?.rig.parts[0]?.id).toBe("root");
    expect(scene.tracks).toEqual([]);
    expect(scene.world.palette[0]?.id).toBe("minecraft:air");

    const evaluated = evaluateSceneV2(scene, 0);
    expect(evaluated.schemaVersion).toBe(2);
    expect(evaluated.entities.steve?.kind).toBe("steve");
    expectVec3Close(evaluated.entities.steve?.rootWorldPosition ?? [0, 0, 0], [0, 0.75, 0]);
  });

  it("supports fps, durationFrames, and custom deep-cloned entities", () => {
    const creeper: EntityDef = {
      id: "creeper1",
      kind: "creeper",
      position: [1, 0, -2],
      rotationDeg: [0, 90, 0],
      rig: createEntityRig("creeper"),
      tracks: [],
      cape: "none",
    };
    const scene = createDefaultSceneV2({
      fps: 24,
      durationFrames: 48,
      entities: [creeper],
    });
    expect(scene.meta.fps).toBe(24);
    expect(scene.meta.durationFrames).toBe(48);
    expect(validateSceneV2(scene).valid).toBe(true);
    creeper.position[0] = 99;
    expect(scene.entities[0]?.position[0]).toBe(1);
  });

  it("provides recognizable rigs for every entity kind that evaluate with feet near y=0", () => {
    for (const kind of ENTITY_KINDS) {
      const rig = createEntityRig(kind);
      const ids = rig.parts.map((p) => p.id);
      expect(ids[0], `${kind} root`).toBe("root");
      expect(new Set(ids).size, `${kind} unique ids`).toBe(ids.length);
      expect(rig.parts[0]?.parentId, `${kind} root parent`).toBeNull();
      const seen = new Set<string>(["root"]);
      for (let i = 1; i < rig.parts.length; i++) {
        const p = rig.parts[i]!;
        expect(p.id.length, `${kind} part id`).toBeGreaterThan(0);
        expect(p.parentId).not.toBeNull();
        expect(seen.has(p.parentId as string), `${kind} ${p.id} parent order`).toBe(true);
        seen.add(p.id);
        const size = p.size;
        expect(Math.hypot(size[0], size[1], size[2])).toBeGreaterThan(0);
      }

      const scene = createDefaultSceneV2({
        entities: [
          {
            id: "e",
            kind,
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            rig,
            tracks: [],
          },
        ],
      });
      expect(validateSceneV2(scene), `${kind} validates`).toEqual({ valid: true, issues: [] });
      const evaluated = evaluateSceneV2(scene, 0);
      const entity = evaluated.entities.e;
      expect(entity).toBeDefined();
      for (const part of rig.parts) {
        expect(entity?.rig[part.id]).toBeDefined();
      }
      let minBottom = Infinity;
      for (const partId of Object.keys(entity?.rig ?? {})) {
        const ep = entity?.rig[partId]!;
        const bottom = ep.meshWorldPosition[1] - ep.size[1] / 2;
        if (bottom < minBottom) minBottom = bottom;
      }
      expect(minBottom, `${kind} feet near y=0`).toBeGreaterThan(-1e-6);
      expect(minBottom, `${kind} feet near y=0`).toBeLessThan(0.05);
    }
  });

  it("applies slim arm width for the slim variant and clones rigs", () => {
    const classic = createEntityRig("steve", { variant: "classic" });
    const slim = createEntityRig("alex", { variant: "slim" });
    const classicArm = classic.parts.find((p) => p.id === "leftArm")!;
    const slimArm = slim.parts.find((p) => p.id === "leftArm")!;
    expect(classicArm.size).toEqual([0.25, 0.75, 0.25]);
    expect(slimArm.size).toEqual([0.1875, 0.75, 0.25]);
    expect(classic).not.toBe(createEntityRig("steve", { variant: "classic" }));
  });

  it("clones scenes deeply without sharing mutable data", () => {
    const scene = createDefaultSceneV2();
    scene.tracks.push(track("camera.pos", [{ frame: 0, value: [1, 2, 3] }]));
    scene.entities[0]!.tracks.push(track("entities.steve.head.rot", [{ frame: 0, value: [0, 45, 0] }]));
    const cloned = cloneSceneV2(scene);
    expect(cloned).toEqual(scene);
    expect(cloned).not.toBe(scene);
    cloned.entities[0]!.tracks[0]!.keyframes[0]!.value = [9, 9, 9];
    cloned.entities[0]!.position[0] = 7;
    cloned.camera.pos[0] = 8;
    expect(scene.entities[0]!.tracks[0]!.keyframes[0]!.value).toEqual([0, 45, 0]);
    expect(scene.entities[0]!.position[0]).toBe(0);
    expect(scene.camera.pos[0]).not.toBe(8);
  });
});

describe("Schema v2 validation", () => {
  it("rejects wrong schemaVersion and malformed top-level sections", () => {
    const base = createDefaultSceneV2();
    expectInvalidV2({ ...base, schemaVersion: 1 }, "schemaVersion");
    expectInvalidV2({ ...base, schemaVersion: "2" }, "schemaVersion");
    expectInvalidV2({ ...base, schemaVersion: 3 }, "schemaVersion");
    expectInvalidV2(null, "");
    expectInvalidV2({ ...clone(base), meta: { ...base.meta, fps: 0 } }, "meta.fps");
    expectInvalidV2(
      { ...clone(base), meta: { ...base.meta, durationFrames: 2 ** 53 } },
      "meta.durationFrames"
    );
    expectInvalidV2(
      { ...clone(base), world: { ...base.world, palette: [] } },
      "world.palette"
    );
    expectInvalidV2(
      { ...clone(base), camera: { ...base.camera, fov: 200 } },
      "camera.fov"
    );
    expectInvalidV2({ ...clone(base), entities: [] }, "entities");
  });

  it("rejects missing, duplicate, and invalid entities", () => {
    const base = createDefaultSceneV2();
    const missingId = clone(base) as unknown as { entities: Array<Record<string, unknown>> };
    delete missingId.entities[0]!["id"];
    expectInvalidV2(missingId, "entities[0].id");

    const badId = clone(base);
    badId.entities[0]!.id = "1bad";
    expectInvalidV2(badId, "entities[0].id");

    const duplicate = clone(base);
    duplicate.entities.push(clone(duplicate.entities[0]!));
    expectInvalidV2(duplicate, "entities[1].id");

    const badKind = clone(base) as unknown as { entities: Array<Record<string, unknown>> };
    badKind.entities[0]!["kind"] = "dragon";
    expectInvalidV2(badKind, "entities[0].kind");

    const badPosition = clone(base);
    badPosition.entities[0]!.position = [0, Number.NaN, 0];
    expectInvalidV2(badPosition, "entities[0].position");

    const badRotation = clone(base);
    badRotation.entities[0]!.rotationDeg = [0, Infinity, 0];
    expectInvalidV2(badRotation, "entities[0].rotationDeg");

    const badSkin = clone(base) as unknown as { entities: Array<Record<string, unknown>> };
    badSkin.entities[0]!["skin"] = "herobrine";
    expectInvalidV2(badSkin, "entities[0].skin");

    const badCape = clone(base);
    badCape.entities[0]!.cape = "wings" as never;
    expectInvalidV2(badCape, "entities[0].cape");

    const badVariant = clone(base);
    badVariant.entities[0]!.variant = "huge" as never;
    expectInvalidV2(badVariant, "entities[0].variant");

    const emptyHeld = clone(base);
    emptyHeld.entities[0]!.heldItem = "";
    expectInvalidV2(emptyHeld, "entities[0].heldItem");
  });

  it("rejects malformed entity rigs (root/order/parent/values)", () => {
    const base = createDefaultSceneV2();

    const emptyRig = clone(base);
    emptyRig.entities[0]!.rig.parts = [];
    expectInvalidV2(emptyRig, "entities[0].rig.parts");

    const wrongRoot = clone(base);
    wrongRoot.entities[0]!.rig.parts[0]!.id = "hips";
    expectInvalidV2(wrongRoot, "entities[0].rig.parts[0].id");

    const rootHasParent = clone(base);
    rootHasParent.entities[0]!.rig.parts[0]!.parentId = "torso";
    expectInvalidV2(rootHasParent, "entities[0].rig.parts[0].parentId");

    const badType = clone(base);
    badType.entities[0]!.rig.type = "unknown_v1" as never;
    expectInvalidV2(badType, "entities[0].rig.type");

    const childBeforeParent = clone(base);
    const parts = childBeforeParent.entities[0]!.rig.parts;
    const head = parts.splice(2, 1)[0]!;
    parts.splice(1, 0, head);
    expectInvalidV2(childBeforeParent, "entities[0].rig.parts[1].parentId");

    const selfParent = clone(base);
    selfParent.entities[0]!.rig.parts[1]!.parentId = "torso";
    expectInvalidV2(selfParent, "entities[0].rig.parts[1].parentId");

    const dupPart = clone(base);
    dupPart.entities[0]!.rig.parts[2]!.id = "torso";
    expectInvalidV2(dupPart, "entities[0].rig.parts[2].id");

    const nanSize = clone(base);
    nanSize.entities[0]!.rig.parts[1]!.size = [0, Number.NaN, 0];
    expectInvalidV2(nanSize, "entities[0].rig.parts[1].size");

    const infPivot = clone(base);
    infPivot.entities[0]!.rig.parts[1]!.pivot = [0, Infinity, 0];
    expectInvalidV2(infPivot, "entities[0].rig.parts[1].pivot");

    const badOffset = clone(base);
    badOffset.entities[0]!.rig.parts[1]!.meshOffset = [0, 0, Number.NaN];
    expectInvalidV2(badOffset, "entities[0].rig.parts[1].meshOffset");
  });

  it("rejects invalid track paths, value types, and keyframes", () => {
    const withTop = () => {
      const s = createDefaultSceneV2();
      s.tracks.push(track("camera.pos", [{ frame: 0, value: [1, 2, 3] }]));
      return s;
    };

    const badTopPath = withTop();
    badTopPath.tracks[0]!.targetPath = "entities.steve.root.pos";
    expectInvalidV2(badTopPath, "tracks[0].targetPath");

    const badTopType = withTop();
    badTopType.tracks[0]!.valueType = "number";
    expectInvalidV2(badTopType, "tracks[0].valueType");

    const dupTopPath = withTop();
    dupTopPath.tracks.push(track("camera.pos", [{ frame: 1, value: [1, 2, 3] }]));
    expectInvalidV2(dupTopPath, "tracks[1].targetPath");

    const badFov = withTop();
    badFov.tracks[0] = {
      targetPath: "camera.fov",
      valueType: "number",
      keyframes: [{ frame: 0, value: 999, easing: "linear" }],
    };
    expectInvalidV2(badFov, "tracks[0].keyframes[0].value");

    const withEntityTrack = (t: EntityTrack) => {
      const s = createDefaultSceneV2();
      s.entities[0]!.tracks.push(t);
      return s;
    };

    const badEntityPath = withEntityTrack(track("entities.steve.unknown.rot", [{ frame: 0, value: [0, 0, 0] }]));
    expectInvalidV2(badEntityPath, "entities[0].tracks[0].targetPath");

    const wrongEntityId = withEntityTrack(track("entities.other.root.pos", [{ frame: 0, value: [0, 0, 0] }]));
    expectInvalidV2(wrongEntityId, "entities[0].tracks[0].targetPath");

    const badEntityPosPart = withEntityTrack(track("entities.steve.head.pos", [{ frame: 0, value: [0, 0, 0] }]));
    expectInvalidV2(badEntityPosPart, "entities[0].tracks[0].targetPath");

    const badEntityValueType = createDefaultSceneV2();
    badEntityValueType.entities[0]!.tracks.push({
      targetPath: "entities.steve.head.rot",
      valueType: "number",
      keyframes: [{ frame: 0, value: 5, easing: "linear" }],
    });
    expectInvalidV2(badEntityValueType, "entities[0].tracks[0].valueType");

    const badEasing = withEntityTrack({
      targetPath: "entities.steve.head.rot",
      valueType: "vec3",
      keyframes: [{ frame: 0, value: [0, 0, 0], easing: "bounce" as never }],
    });
    expectInvalidV2(badEasing, "entities[0].tracks[0].keyframes[0].easing");

    const nonFiniteValue = withEntityTrack({
      targetPath: "entities.steve.head.rot",
      valueType: "vec3",
      keyframes: [{ frame: 0, value: [0, Number.NaN, 0], easing: "linear" }],
    });
    expectInvalidV2(nonFiniteValue, "entities[0].tracks[0].keyframes[0].value");

    const fracFrame = withEntityTrack(track("entities.steve.head.rot", [{ frame: 1.5, value: [0, 0, 0] }]));
    expectInvalidV2(fracFrame, "entities[0].tracks[0].keyframes[0].frame");

    const negativeFrame = withEntityTrack(track("entities.steve.head.rot", [{ frame: -1, value: [0, 0, 0] }]));
    expectInvalidV2(negativeFrame, "entities[0].tracks[0].keyframes[0].frame");

    const outOfRange = withEntityTrack(
      track("entities.steve.head.rot", [{ frame: 301, value: [0, 0, 0] }])
    );
    expectInvalidV2(outOfRange, "entities[0].tracks[0].keyframes[0].frame");

    const dupFrames = withEntityTrack(
      track("entities.steve.head.rot", [
        { frame: 0, value: [0, 0, 0] },
        { frame: 0, value: [0, 1, 0] },
      ])
    );
    expectInvalidV2(dupFrames, "entities[0].tracks[0].keyframes[1].frame");

    const unsorted = withEntityTrack(
      track("entities.steve.head.rot", [
        { frame: 10, value: [0, 0, 0] },
        { frame: 5, value: [0, 1, 0] },
      ])
    );
    expectInvalidV2(unsorted, "entities[0].tracks[0].keyframes[1].frame");

    const unsafeFrame = withEntityTrack(
      track("entities.steve.head.rot", [
        { frame: 2 ** 53, value: [0, 0, 0] },
      ])
    );
    expectInvalidV2(unsafeFrame, "entities[0].tracks[0].keyframes[0].frame");

    const dupEntityTrack = createDefaultSceneV2();
    dupEntityTrack.entities[0]!.tracks.push(
      track("entities.steve.root.pos", [{ frame: 0, value: [0, 0, 0] }]),
      track("entities.steve.root.pos", [{ frame: 1, value: [0, 0, 0] }])
    );
    expectInvalidV2(dupEntityTrack, "entities[0].tracks[1].targetPath");
  });

  it("lists canonical target paths for entities", () => {
    const scene = createDefaultSceneV2();
    const paths = getEntityTargetPaths(scene.entities[0]!);
    expect(paths[0]).toBe("entities.steve.root.pos");
    expect(paths).toContain("entities.steve.root.rot");
    expect(paths).toContain("entities.steve.head.rot");
    expect(paths).toContain("entities.steve.rightLeg.rot");
  });
});

describe("Schema v2 evaluation", () => {
  it("evaluates entity position, rotation, root tracks, and part rotation tracks", () => {
    const scene = createDefaultSceneV2();
    const entity = scene.entities[0]!;
    entity.position = [1, 2, 3];
    entity.rotationDeg = [0, 90, 0];
    entity.tracks = [
      track("entities.steve.root.pos", [
        { frame: 0, value: [0, 0, 0], easing: "linear" },
        { frame: 10, value: [2, 0, 0], easing: "linear" },
      ]),
      track("entities.steve.root.rot", [
        { frame: 0, value: [0, 90, 0], easing: "linear" },
      ]),
      track("entities.steve.head.rot", [
        { frame: 0, value: [0, 45, 0], easing: "linear" },
      ]),
    ];
    expect(validateSceneV2(scene).valid).toBe(true);

    const f0 = evaluateSceneV2(scene, 0);
    const e0 = f0.entities.steve!;
    expectVec3Close(e0.rootWorldPosition, [1, 2.75, 3]);
    expectVec3Close(e0.rootRotationDeg, [0, 180, 0]);
    expectVec3Close(e0.rig.root!.localRotationDeg, [0, 180, 0]);
    expectVec3Close(e0.rig.head!.localRotationDeg, [0, 45, 0]);
    expectVec3Close(e0.rig.head!.pivotWorldPosition, [1, 3.5, 3]);

    const f5 = evaluateSceneV2(scene, 5);
    const e5 = f5.entities.steve!;
    expectVec3Close(e5.rootWorldPosition, [2, 2.75, 3]);
    expect(f5.timeSeconds).toBeCloseTo(5 / 30, 12);
    expect(evaluateValidatedSceneV2(scene, 5).entities.steve?.rootWorldPosition).toEqual(
      e5.rootWorldPosition
    );
  });

  it("interpolates part tracks with easing and applies entity rotation to children", () => {
    const scene = createDefaultSceneV2();
    const entity = scene.entities[0]!;
    entity.position = [0, 0, 0];
    entity.rotationDeg = [0, 90, 0];
    entity.tracks = [
      track("entities.steve.head.rot", [
        { frame: 0, value: [0, 0, 0], easing: "linear" },
        { frame: 10, value: [0, 180, 0], easing: "linear" },
      ]),
    ];
    const evaluated = evaluateSceneV2(scene, 5);
    const head = evaluated.entities.steve!.rig.head!;
    expectVec3Close(head.localRotationDeg, [0, 90, 0]);
    // Entity Y rotation does not move the head pivot (on the Y axis).
    expectVec3Close(head.pivotWorldPosition, [0, 1.5, 0]);
    // But it does rotate the head's mesh offset around the pivot.
    const mesh = evaluated.entities.steve!.rig.head!.meshWorldPosition;
    expect(mesh[0]).toBeCloseTo(0, 9);
    expect(mesh[1]).toBeCloseTo(1.75, 9);
    expect(mesh[2]).toBeCloseTo(0, 9);
  });

  it("samples camera tracks identically to v1", () => {
    const v1 = createDefaultScene({ fps: 30, durationFrames: 60 });
    const opResult = applyOp(v1, {
      type: "batch",
      ops: [
        { type: "kf.set", targetPath: "camera.pos", frame: 0, value: [3, 2.5, 4], easing: "linear" },
        { type: "kf.set", targetPath: "camera.pos", frame: 24, value: [5, 3.5, 7], easing: "easeInOut" },
        { type: "kf.set", targetPath: "camera.target", frame: 0, value: [0, 1, 0], easing: "linear" },
        { type: "kf.set", targetPath: "camera.target", frame: 24, value: [1, 2, -1], easing: "linear" },
        { type: "kf.set", targetPath: "camera.fov", frame: 0, value: 50, easing: "linear" },
        { type: "kf.set", targetPath: "camera.fov", frame: 24, value: 35, easing: "easeOut" },
      ],
    });
    expect(opResult.ok).toBe(true);
    if (!opResult.ok) return;
    const upgraded = upgradeSceneV1ToV2(opResult.scene);

    for (const frame of [0, 6, 12, 18, 24, 40]) {
      const a = evaluateScene(opResult.scene, frame);
      const b = evaluateSceneV2(upgraded, frame);
      expectVec3Close(b.camera.pos, a.camera.pos, 1e-9);
      expectVec3Close(b.camera.target, a.camera.target, 1e-9);
      expect(b.camera.fov).toBeCloseTo(a.camera.fov, 9);
      expect(b.camera.usedVerticalFallback).toBe(a.camera.usedVerticalFallback);
      for (let i = 0; i < 16; i++) {
        expect(b.camera.worldMatrix[i]).toBeCloseTo(a.camera.worldMatrix[i]!, 9);
        expect(b.camera.viewMatrix[i]).toBeCloseTo(a.camera.viewMatrix[i]!, 9);
      }
    }
  });

  it("throws on non-finite frames, invalid scenes, and degenerate cameras", () => {
    const scene = createDefaultSceneV2();
    expect(() => evaluateSceneV2(scene, Number.NaN)).toThrow(/Invalid evaluation frame/);
    expect(() => evaluateValidatedSceneV2(scene, Infinity)).toThrow(/Invalid evaluation frame/);

    const invalid = clone(scene);
    invalid.entities[0]!.kind = "nope" as EntityKind;
    expect(() => evaluateSceneV2(invalid, 0)).toThrow(/Cannot evaluate invalid scene/);

    const degenerate = clone(scene);
    degenerate.camera.pos = [0, 1, 0];
    degenerate.camera.target = [0, 1, 0];
    expect(validateSceneV2(degenerate).valid).toBe(false);
  });

  it("evaluates all entity kinds together in one scene", () => {
    const entities: EntityDef[] = ENTITY_KINDS.map((kind, i) => ({
      id: `e${i}`,
      kind,
      position: [i * 2, 0, 0],
      rotationDeg: [0, i * 15, 0],
      rig: createEntityRig(kind),
      tracks: [],
    }));
    const scene = createDefaultSceneV2({ entities });
    expect(validateSceneV2(scene)).toEqual({ valid: true, issues: [] });
    const evaluated = evaluateSceneV2(scene, 0);
    expect(Object.keys(evaluated.entities)).toHaveLength(ENTITY_KINDS.length);
    for (let i = 0; i < ENTITY_KINDS.length; i++) {
      const id = `e${i}`;
      const entity = evaluated.entities[id]!;
      expect(entity.kind).toBe(ENTITY_KINDS[i]);
      expect(entity.rig.root).toBeDefined();
      expectVec3Close(entity.rootWorldPosition, [
        i * 2 + entity.rig.root!.pivot[0],
        entity.rig.root!.pivot[1],
        entity.rig.root!.pivot[2],
      ]);
    }
  });
});

describe("Schema v1 -> v2 upgrade", () => {
  function buildV1Scene(): Scene {
    const base = createDefaultScene({ fps: 30, durationFrames: 60 });
    const res = applyOp(base, {
      type: "batch",
      ops: [
        { type: "kf.set", targetPath: "steve.root.pos", frame: 0, value: [0, 0, 0], easing: "linear" },
        { type: "kf.set", targetPath: "steve.root.pos", frame: 24, value: [2, 0.5, -1], easing: "linear" },
        { type: "kf.set", targetPath: "steve.root.rot", frame: 0, value: [0, 0, 0], easing: "linear" },
        { type: "kf.set", targetPath: "steve.root.rot", frame: 24, value: [0, 90, 0], easing: "linear" },
        { type: "kf.set", targetPath: "steve.head.rot", frame: 0, value: [0, 0, 0], easing: "linear" },
        { type: "kf.set", targetPath: "steve.head.rot", frame: 24, value: [15, 90, 0], easing: "easeInOut" },
        { type: "kf.set", targetPath: "steve.leftArm.rot", frame: 0, value: [0, 0, 0], easing: "linear" },
        { type: "kf.set", targetPath: "steve.leftArm.rot", frame: 24, value: [-60, 0, 0], easing: "easeOut" },
        { type: "kf.set", targetPath: "camera.pos", frame: 0, value: [4, 2.5, 6], easing: "linear" },
        { type: "kf.set", targetPath: "camera.pos", frame: 24, value: [2, 3.25, 7], easing: "linear" },
        { type: "kf.set", targetPath: "camera.fov", frame: 0, value: 50, easing: "linear" },
        { type: "kf.set", targetPath: "camera.fov", frame: 24, value: 42, easing: "linear" },
        { type: "block.set", pos: [0, 0, 0], blockId: "minecraft:stone" },
      ],
    });
    if (!res.ok) throw new Error(res.error);
    return res.scene;
  }

  it("preserves world/meta/camera and maps steve tracks to entity tracks", () => {
    const v1 = buildV1Scene();
    expect(validateScene(v1)).toEqual({ valid: true, issues: [] });
    const v2 = upgradeSceneV1ToV2(v1);
    expect(validateSceneV2(v2)).toEqual({ valid: true, issues: [] });
    expect(v2.schemaVersion).toBe(2);
    expect(v2.meta).toEqual(v1.meta);
    expect(v2.world).toEqual(v1.world);
    expect(v2.camera).toEqual(v1.camera);
    expect(v2.entities).toHaveLength(1);
    const steve = v2.entities[0]!;
    expect(steve.id).toBe("steve");
    expect(steve.kind).toBe("steve");
    expect(steve.skin).toBe("steve");
    expect(steve.position).toEqual([0, 0, 0]);
    expect(steve.rotationDeg).toEqual([0, 0, 0]);
    expect(steve.rig.parts).toEqual(v1.rig.parts);
    expect(steve.tracks.map((t) => t.targetPath).sort()).toEqual([
      "entities.steve.head.rot",
      "entities.steve.leftArm.rot",
      "entities.steve.root.pos",
      "entities.steve.root.rot",
    ]);
    expect(v2.tracks.map((t) => t.targetPath).sort()).toEqual(["camera.fov", "camera.pos"]);
    // Source scene is untouched.
    expect(v1.tracks.some((t) => t.targetPath === "steve.root.pos")).toBe(true);
  });

  it("evaluates the upgraded Steve identically to v1 at frames 0 and 12", () => {
    const v1 = buildV1Scene();
    const v2 = upgradeSceneV1ToV2(v1);
    for (const frame of [0, 12]) {
      const a = evaluateScene(v1, frame);
      const b = evaluateSceneV2(v2, frame);
      const steve = b.entities.steve!;
      expect(b.timeSeconds).toBe(a.timeSeconds);
      expectVec3Close(steve.rig.root!.pivotWorldPosition, a.rig.root.pivotWorldPosition);
      expectVec3Close(steve.rig.head!.pivotWorldPosition, a.rig.head.pivotWorldPosition);
      expectVec3Close(steve.rig.head!.meshWorldPosition, a.rig.head.meshWorldPosition);
      expectVec3Close(steve.rig.leftArm!.meshWorldPosition, a.rig.leftArm.meshWorldPosition);
      expectVec3Close(steve.rig.leftArm!.localRotationDeg, a.rig.leftArm.localRotationDeg);
      expectVec3Close(steve.rootWorldPosition, a.rig.root.pivotWorldPosition);
      expectVec3Close(steve.rootRotationDeg, a.rig.root.localRotationDeg);
      for (const partId of ["root", "head", "leftArm"] as const) {
        for (let i = 0; i < 16; i++) {
          expect(steve.rig[partId]!.meshWorldMatrix[i]).toBeCloseTo(
            a.rig[partId].meshWorldMatrix[i]!,
            9
          );
        }
      }
    }
  });

  it("rejects upgrading an invalid v1 scene before producing v2", () => {
    const v1 = buildV1Scene();
    const invalidV1 = clone(v1) as unknown as Record<string, unknown>;
    invalidV1["rig"] = { type: "steve_v1", parts: [] };
    // upgrade uses the cloned v1 scene directly; an invalid rig produces invalid v2.
    expect(() =>
      upgradeSceneV1ToV2(invalidV1 as unknown as Scene)
    ).toThrow(/failed v2 validation/);
  });
});
