// packages/renderer-three/tests/renderer.test.ts
// Pure Node.js Vitest unit tests for non-WebGL block color, instancing, Steve rig, and picking logic.

import { describe, expect, it } from "vitest";
import {
  applyOp,
  createDefaultScene,
  evaluateScene,
  STEVE_V1_PARTS,
  type Scene,
} from "@minecraft-animation-engine/core";
import * as THREE from "three";
import {
  BLOCK_CENTER_OFFSET,
  KNOWN_BLOCK_COLORS,
  buildBlockInstanceData,
  getBlockColorHex,
  getBlockTextureTint,
} from "../src/blocks.js";
import {
  STEVE_MESH_PART_IDS,
  createSteveGroup,
  disposeSteveGroup,
  setSteveSelectionHighlight,
  updateSteveFromEvaluated,
} from "../src/steve.js";
import {
  getTargetPathsForStevePart,
  isClickWithinThreshold,
  isSteveBodyPartId,
  resolveBlockInstanceHit,
  snapFaceNormal,
} from "../src/picking.js";

function mustApply(scene: Scene, op: Parameters<typeof applyOp>[1]): Scene {
  const res = applyOp(scene, op);
  if (!res.ok) {
    throw new Error(`applyOp failed: ${res.error}`);
  }
  return res.scene;
}

describe("getBlockColorHex", () => {
  it("returns exact known hex colors for common minecraft:* blocks", () => {
    expect(getBlockColorHex("minecraft:grass_block")).toBe(
      KNOWN_BLOCK_COLORS["minecraft:grass_block"],
    );
    expect(getBlockColorHex("minecraft:stone")).toBe(
      KNOWN_BLOCK_COLORS["minecraft:stone"],
    );
    expect(getBlockColorHex("minecraft:diamond_block")).toBe(
      KNOWN_BLOCK_COLORS["minecraft:diamond_block"],
    );
  });

  it("produces deterministic fallback colors for unknown block IDs", () => {
    const first = getBlockColorHex("modpack:custom_crystal_ore");
    const second = getBlockColorHex("modpack:custom_crystal_ore");
    const other = getBlockColorHex("modpack:different_block_xyz");

    expect(first).toBe(second);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThanOrEqual(0xffffff);
    expect(first).not.toBe(other);
  });

  it("ignores omitted and empty props and derives deterministic props-aware colors", () => {
    const base = getBlockColorHex("minecraft:oak_log");
    expect(getBlockColorHex("minecraft:oak_log", {})).toBe(base);
    expect(getBlockColorHex("minecraft:oak_log", undefined)).toBe(base);

    const axisX = getBlockColorHex("minecraft:oak_log", { axis: "x" });
    const axisXOrder = getBlockColorHex("minecraft:oak_log", { axis: "x" });
    const axisY = getBlockColorHex("minecraft:oak_log", { axis: "y" });
    const extraProp = getBlockColorHex("minecraft:oak_log", { axis: "x", powered: "true" });

    expect(axisX).toBe(axisXOrder);
    expect(axisX).not.toBe(base);
    expect(axisY).not.toBe(base);
    expect(axisX).not.toBe(axisY);
    expect(extraProp).not.toBe(axisX);
    expect(axisX).toBeGreaterThanOrEqual(0);
    expect(axisX).toBeLessThanOrEqual(0xffffff);
  });

  it("is key-order independent for props colors", () => {
    const a = getBlockColorHex("minecraft:oak_log", { axis: "x", waterlogged: "false" });
    const b = getBlockColorHex("minecraft:oak_log", { waterlogged: "false", axis: "x" });
    expect(a).toBe(b);
  });
});

describe("getBlockTextureTint", () => {
  it("returns white for absent or empty props", () => {
    expect(getBlockTextureTint("minecraft:oak_log")).toEqual([1, 1, 1]);
    expect(getBlockTextureTint("minecraft:oak_log", {})).toEqual([1, 1, 1]);
  });

  it("returns deterministic, bounded multiplicative tints for non-empty props", () => {
    const axisX = getBlockTextureTint("minecraft:oak_log", { axis: "x" });
    const axisXAgain = getBlockTextureTint("minecraft:oak_log", { axis: "x" });
    const axisY = getBlockTextureTint("minecraft:oak_log", { axis: "y" });

    expect(axisX).toEqual(axisXAgain);
    expect(axisX).not.toEqual([1, 1, 1]);
    expect(axisX).not.toEqual(axisY);
    for (const channel of [...axisX, ...axisY]) {
      expect(channel).toBeGreaterThanOrEqual(0);
      expect(channel).toBeLessThanOrEqual(1);
    }
  });
});

describe("buildBlockInstanceData", () => {
  it("builds exact column-major matrices centered at (x+0.5, y+0.5, z+0.5) and deterministic entries", () => {
    let scene = createDefaultScene();
    scene = mustApply(scene, {
      type: "block.set",
      pos: [0, -1, 0],
      blockId: "minecraft:grass_block",
    });
    scene = mustApply(scene, {
      type: "block.set",
      pos: [-3, -2, 5],
      blockId: "minecraft:stone",
    });

    const data = buildBlockInstanceData(scene);
    expect(data.count).toBe(2);
    expect(data.matrices.length).toBe(32);
    expect(data.colors.length).toBe(6);
    expect(data.entries).toEqual([
      { pos: [0, -1, 0], blockId: "minecraft:grass_block" },
      { pos: [-3, -2, 5], blockId: "minecraft:stone" },
    ]);

    // Block 0: (0, -1, 0) -> centered at (0.5, -0.5, 0.5) so top face is y = 0
    expect(data.matrices[0]).toBe(1);
    expect(data.matrices[5]).toBe(1);
    expect(data.matrices[10]).toBe(1);
    expect(data.matrices[12]).toBeCloseTo(0 + BLOCK_CENTER_OFFSET, 6);
    expect(data.matrices[13]).toBeCloseTo(-1 + BLOCK_CENTER_OFFSET, 6);
    expect(data.matrices[14]).toBeCloseTo(0 + BLOCK_CENTER_OFFSET, 6);
    expect(data.matrices[15]).toBe(1);

    // Block 1: (-3, -2, 5) -> centered at (-2.5, -1.5, 5.5)
    expect(data.matrices[16 + 12]).toBeCloseTo(-3 + BLOCK_CENTER_OFFSET, 6);
    expect(data.matrices[16 + 13]).toBeCloseTo(-2 + BLOCK_CENTER_OFFSET, 6);
    expect(data.matrices[16 + 14]).toBeCloseTo(5 + BLOCK_CENTER_OFFSET, 6);

    // Colors match normalized sRGB
    const grassHex = KNOWN_BLOCK_COLORS["minecraft:grass_block"] ?? 0;
    expect(data.colors[0]).toBeCloseTo(((grassHex >> 16) & 0xff) / 255, 5);
    expect(data.colors[1]).toBeCloseTo(((grassHex >> 8) & 0xff) / 255, 5);
    expect(data.colors[2]).toBeCloseTo((grassHex & 0xff) / 255, 5);
  });

  it("handles a 2,000-block scene cleanly in a single instanced buffer", () => {
    let scene = createDefaultScene();
    // 20 x 5 x 20 = 2,000 blocks
    scene = mustApply(scene, {
      type: "block.fill",
      from: [-10, -5, -10],
      to: [9, -1, 9],
      blockId: "minecraft:stone_bricks",
    });

    const data = buildBlockInstanceData(scene);
    expect(data.count).toBe(2000);
    expect(data.matrices.length).toBe(2000 * 16);
    expect(data.colors.length).toBe(2000 * 3);
    expect(data.entries.length).toBe(2000);

    // Spot-check last instance diagonal & w=1
    const lastOffset = 1999 * 16;
    expect(data.matrices[lastOffset]).toBe(1);
    expect(data.matrices[lastOffset + 5]).toBe(1);
    expect(data.matrices[lastOffset + 10]).toBe(1);
    expect(data.matrices[lastOffset + 15]).toBe(1);
  });

  it("keeps same-id entries with different props separate, colors them, and exposes props only when non-empty", () => {
    let scene = createDefaultScene();
    scene = mustApply(scene, {
      type: "block.set",
      pos: [0, 0, 0],
      blockId: "minecraft:oak_log",
      props: { axis: "x" },
    });
    scene = mustApply(scene, {
      type: "block.set",
      pos: [1, 0, 0],
      blockId: "minecraft:oak_log",
    });
    scene = mustApply(scene, {
      type: "block.set",
      pos: [2, 0, 0],
      blockId: "minecraft:oak_log",
      props: { axis: "y" },
    });

    const data = buildBlockInstanceData(scene);
    expect(data.count).toBe(3);
    expect(data.entries).toEqual([
      { pos: [0, 0, 0], blockId: "minecraft:oak_log", props: { axis: "x" } },
      { pos: [1, 0, 0], blockId: "minecraft:oak_log" },
      { pos: [2, 0, 0], blockId: "minecraft:oak_log", props: { axis: "y" } },
    ]);
    expect("props" in data.entries[1]!).toBe(false);

    const hexAt = (i: number): number => {
      const o = i * 3;
      return (
        (Math.round((data.colors[o] ?? 0) * 255) << 16) |
        (Math.round((data.colors[o + 1] ?? 0) * 255) << 8) |
        Math.round((data.colors[o + 2] ?? 0) * 255)
      );
    };
    expect(hexAt(0)).not.toBe(hexAt(1));
    expect(hexAt(2)).not.toBe(hexAt(1));
    expect(hexAt(0)).not.toBe(hexAt(2));
  });
});

describe("Steve rig group parity and highlight", () => {
  it("creates 6 boxes matching STEVE_V1_PARTS dimensions, tags partId, and supports highlight", () => {
    const group = createSteveGroup();
    expect(group.children.length).toBe(6);

    for (const partId of STEVE_MESH_PART_IDS) {
      const mesh = group.getObjectByName(partId);
      expect(mesh).toBeInstanceOf(THREE.Mesh);
      if (mesh instanceof THREE.Mesh) {
        expect(mesh.matrixAutoUpdate).toBe(false);
        expect(mesh.userData["partId"]).toBe(partId);
        const def = STEVE_V1_PARTS.find((p) => p.id === partId);
        expect(def).toBeDefined();
        const params = (mesh.geometry as THREE.BoxGeometry).parameters;
        expect(params.width).toBeCloseTo(def!.size[0], 6);
        expect(params.height).toBeCloseTo(def!.size[1], 6);
        expect(params.depth).toBeCloseTo(def!.size[2], 6);
      }
    }

    const scene = createDefaultScene();
    const evaluated = evaluateScene(scene, 0);
    updateSteveFromEvaluated(group, evaluated.rig);

    const headMesh = group.getObjectByName("head") as THREE.Mesh;
    for (let i = 0; i < 16; i++) {
      expect(headMesh.matrix.elements[i]).toBeCloseTo(
        evaluated.rig.head.meshWorldMatrix[i]!,
        6,
      );
    }

    // Highlight single part
    setSteveSelectionHighlight(group, "head");
    const headMat = headMesh.material as THREE.MeshLambertMaterial;
    const torsoMat = (group.getObjectByName("torso") as THREE.Mesh)
      .material as THREE.MeshLambertMaterial;
    expect(headMat.emissive.getHex()).not.toBe(0x000000);
    expect(torsoMat.emissive.getHex()).toBe(0x000000);

    // Highlight root highlights all parts
    setSteveSelectionHighlight(group, "root");
    expect(headMat.emissive.getHex()).not.toBe(0x000000);
    expect(torsoMat.emissive.getHex()).not.toBe(0x000000);

    // Clear highlight
    setSteveSelectionHighlight(group, null);
    expect(headMat.emissive.getHex()).toBe(0x000000);
    expect(torsoMat.emissive.getHex()).toBe(0x000000);

    disposeSteveGroup(group);
    expect(group.children.length).toBe(0);
  });
});

describe("Picking & mapping helpers", () => {
  it("snaps arbitrary normals to axis-aligned unit vectors", () => {
    expect(snapFaceNormal(0.02, 0.99, -0.01)).toEqual([0, 1, 0]);
    expect(snapFaceNormal(0.0, -0.95, 0.1)).toEqual([0, -1, 0]);
    expect(snapFaceNormal(0.98, 0.1, 0.05)).toEqual([1, 0, 0]);
    expect(snapFaceNormal(-0.8, 0.2, 0.3)).toEqual([-1, 0, 0]);
    expect(snapFaceNormal(0.1, 0.1, 0.99)).toEqual([0, 0, 1]);
    expect(snapFaceNormal(0.1, 0.1, -0.99)).toEqual([0, 0, -1]);
  });

  it("maps InstancedMesh instanceId and face normal to blockPos and adjacentPos deterministically", () => {
    let scene = createDefaultScene();
    scene = mustApply(scene, {
      type: "block.set",
      pos: [2, 0, -1],
      blockId: "minecraft:oak_planks",
    });
    scene = mustApply(scene, {
      type: "block.set",
      pos: [-4, 3, 2],
      blockId: "minecraft:obsidian",
    });

    const data = buildBlockInstanceData(scene);
    const hit0 = resolveBlockInstanceHit(data.entries, 0, [0, 1, 0]);
    expect(hit0).toEqual({
      kind: "block",
      instanceId: 0,
      blockPos: [2, 0, -1],
      adjacentPos: [2, 1, -1],
      faceNormal: [0, 1, 0],
      blockId: "minecraft:oak_planks",
    });

    const hit1 = resolveBlockInstanceHit(data.entries, 1, [-0.99, 0.01, 0]);
    expect(hit1).toEqual({
      kind: "block",
      instanceId: 1,
      blockPos: [-4, 3, 2],
      adjacentPos: [-5, 3, 2],
      faceNormal: [-1, 0, 0],
      blockId: "minecraft:obsidian",
    });

    expect(resolveBlockInstanceHit(data.entries, -1, [0, 1, 0])).toBeNull();
    expect(resolveBlockInstanceHit(data.entries, 2, [0, 1, 0])).toBeNull();
    expect(resolveBlockInstanceHit(data.entries, 0.5, [0, 1, 0])).toBeNull();
  });

  it("passes block props through to pick hits and omits props when absent", () => {
    let scene = createDefaultScene();
    scene = mustApply(scene, {
      type: "block.set",
      pos: [0, 0, 0],
      blockId: "minecraft:oak_log",
      props: { axis: "x" },
    });
    scene = mustApply(scene, {
      type: "block.set",
      pos: [1, 0, 0],
      blockId: "minecraft:stone",
    });

    const data = buildBlockInstanceData(scene);
    const hitWithProps = resolveBlockInstanceHit(data.entries, 0, [0, 1, 0]);
    expect(hitWithProps?.props).toEqual({ axis: "x" });

    const hitPlain = resolveBlockInstanceHit(data.entries, 1, [0, 1, 0]);
    expect(hitPlain).not.toBeNull();
    expect("props" in hitPlain!).toBe(false);
  });

  it("distinguishes discrete click from orbit drag via threshold", () => {
    expect(isClickWithinThreshold(100, 100, 100, 100, 5)).toBe(true);
    expect(isClickWithinThreshold(100, 100, 103, 104, 5)).toBe(true); // dist = 5.0
    expect(isClickWithinThreshold(100, 100, 104, 104, 5)).toBe(false); // dist = 5.65
    expect(isClickWithinThreshold(100, 100, 120, 100, 5)).toBe(false);
    expect(isClickWithinThreshold(Number.NaN, 0, 0, 0, 5)).toBe(false);
  });

  it("maps every Steve part to its canonical TrackTargetPath list", () => {
    expect(isSteveBodyPartId("head")).toBe(true);
    expect(isSteveBodyPartId("root")).toBe(false);
    expect(isSteveBodyPartId("unknown")).toBe(false);

    expect(getTargetPathsForStevePart("root")).toEqual([
      "steve.root.pos",
      "steve.root.rot",
    ]);
    expect(getTargetPathsForStevePart("torso")).toEqual(["steve.torso.rot"]);
    expect(getTargetPathsForStevePart("head")).toEqual(["steve.head.rot"]);
    expect(getTargetPathsForStevePart("leftArm")).toEqual(["steve.leftArm.rot"]);
    expect(getTargetPathsForStevePart("rightArm")).toEqual(["steve.rightArm.rot"]);
    expect(getTargetPathsForStevePart("leftLeg")).toEqual(["steve.leftLeg.rot"]);
    expect(getTargetPathsForStevePart("rightLeg")).toEqual(["steve.rightLeg.rot"]);
  });
});
