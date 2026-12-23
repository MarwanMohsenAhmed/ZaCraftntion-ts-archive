// packages/renderer-three/tests/phase5-resources.test.ts
// Phase 5 Hardening: Pure Node.js Vitest resource-logic tests (NO WebGL context).
// IMPORTANT: These are resource-LOGIC and object-lifecycle tests verifying explicit
// .dispose() calls, scene-graph child counts, and InstancedMesh picking consistency.
// They are NOT proof of GPU/VRAM memory behavior on physical hardware.

import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import {
  applyOp,
  createDefaultScene,
  type Operation,
  type Scene,
} from "@minecraft-animation-engine/core";
import {
  BLOCK_CENTER_OFFSET,
  buildBlockInstanceData,
  type BlockInstanceData,
} from "../src/blocks.js";
import {
  resolveBlockInstanceHit,
  type BlockInstanceEntry,
  type EditorSelection,
} from "../src/picking.js";
import { createSteveGroup, disposeSteveGroup } from "../src/steve.js";

function mustApply(scene: Scene, op: Operation): Scene {
  const res = applyOp(scene, op);
  if (!res.ok) {
    throw new Error(`applyOp failed: ${res.error}`);
  }
  return res.scene;
}

/**
 * Mirrors renderer.ts setScene/disposeBlockMesh lifecycle using real Three.js objects
 * in headless Node.js without creating a WebGLContext.
 */
class HeadlessBlockSceneHarness {
  public readonly threeScene = new THREE.Scene();
  public readonly steveGroup = createSteveGroup();
  public readonly hoverBoxMesh: THREE.LineSegments;
  public readonly hoverFaceMesh: THREE.Mesh;
  public readonly ghostBoxMesh: THREE.Mesh;
  public readonly selectedBoxMesh: THREE.LineSegments;

  public blockMesh: THREE.InstancedMesh | null = null;
  public blockEntries: BlockInstanceEntry[] = [];
  public blockCount = 0;
  public disposedGeometries = 0;
  public disposedMaterials = 0;
  public createdGeometries = 0;
  public createdMaterials = 0;

  private readonly hoverEdgesGeo: THREE.EdgesGeometry;
  private readonly hoverBoxMat: THREE.LineBasicMaterial;
  private readonly hoverFaceGeo: THREE.PlaneGeometry;
  private readonly hoverFaceMat: THREE.MeshBasicMaterial;
  private readonly ghostBoxGeo: THREE.BoxGeometry;
  private readonly ghostBoxMat: THREE.MeshStandardMaterial;
  private readonly selectedEdgesGeo: THREE.EdgesGeometry;
  private readonly selectedBoxMat: THREE.LineBasicMaterial;
  private disposed = false;

  constructor() {
    this.threeScene.add(this.steveGroup);

    const hoverBase = new THREE.BoxGeometry(1.012, 1.012, 1.012);
    this.hoverEdgesGeo = new THREE.EdgesGeometry(hoverBase);
    hoverBase.dispose();
    this.hoverBoxMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 });
    this.hoverBoxMesh = new THREE.LineSegments(this.hoverEdgesGeo, this.hoverBoxMat);
    this.hoverBoxMesh.visible = false;
    this.threeScene.add(this.hoverBoxMesh);

    this.hoverFaceGeo = new THREE.PlaneGeometry(1.004, 1.004);
    this.hoverFaceMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.3 });
    this.hoverFaceMesh = new THREE.Mesh(this.hoverFaceGeo, this.hoverFaceMat);
    this.hoverFaceMesh.visible = false;
    this.threeScene.add(this.hoverFaceMesh);

    this.ghostBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.ghostBoxMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42 });
    this.ghostBoxMesh = new THREE.Mesh(this.ghostBoxGeo, this.ghostBoxMat);
    this.ghostBoxMesh.visible = false;
    this.threeScene.add(this.ghostBoxMesh);

    const selBase = new THREE.BoxGeometry(1.028, 1.028, 1.028);
    this.selectedEdgesGeo = new THREE.EdgesGeometry(selBase);
    selBase.dispose();
    this.selectedBoxMat = new THREE.LineBasicMaterial({ color: 0x22d3ee });
    this.selectedBoxMesh = new THREE.LineSegments(this.selectedEdgesGeo, this.selectedBoxMat);
    this.selectedBoxMesh.visible = false;
    this.threeScene.add(this.selectedBoxMesh);
  }

  private trackDisposable(geo: THREE.BufferGeometry, mat: THREE.Material): void {
    this.createdGeometries += 1;
    this.createdMaterials += 1;
    const origGeoDispose = geo.dispose.bind(geo);
    const origMatDispose = mat.dispose.bind(mat);
    geo.dispose = () => {
      this.disposedGeometries += 1;
      origGeoDispose();
    };
    mat.dispose = () => {
      this.disposedMaterials += 1;
      origMatDispose();
    };
  }

  disposeBlockMesh(): void {
    if (this.blockMesh !== null) {
      this.threeScene.remove(this.blockMesh);
      this.blockMesh.geometry.dispose();
      if (Array.isArray(this.blockMesh.material)) {
        for (const mat of this.blockMesh.material) mat.dispose();
      } else {
        this.blockMesh.material.dispose();
      }
      this.blockMesh = null;
    }
    this.blockEntries = [];
    this.blockCount = 0;
  }

  setScene(scene: Scene): BlockInstanceData {
    if (this.disposed) {
      return { count: 0, matrices: new Float32Array(0), colors: new Float32Array(0), entries: [] };
    }
    this.disposeBlockMesh();
    const data = buildBlockInstanceData(scene);
    this.blockCount = data.count;
    this.blockEntries = data.entries;

    if (data.count > 0) {
      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const boxMat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.05 });
      this.trackDisposable(boxGeo, boxMat);

      const mesh = new THREE.InstancedMesh(boxGeo, boxMat, data.count);
      mesh.name = "blocks";
      const tmpMatrix = new THREE.Matrix4();
      const tmpColor = new THREE.Color();

      for (let i = 0; i < data.count; i++) {
        tmpMatrix.fromArray(data.matrices, i * 16);
        mesh.setMatrixAt(i, tmpMatrix);
        const c = i * 3;
        tmpColor.setRGB(
          data.colors[c] ?? 1,
          data.colors[c + 1] ?? 1,
          data.colors[c + 2] ?? 1,
          THREE.SRGBColorSpace,
        );
        mesh.setColorAt(i, tmpColor);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();

      this.threeScene.add(mesh);
      this.blockMesh = mesh;
    }
    return data;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeBlockMesh();
    disposeSteveGroup(this.steveGroup);
    this.threeScene.remove(this.steveGroup);

    this.hoverEdgesGeo.dispose();
    this.hoverBoxMat.dispose();
    this.threeScene.remove(this.hoverBoxMesh);

    this.hoverFaceGeo.dispose();
    this.hoverFaceMat.dispose();
    this.threeScene.remove(this.hoverFaceMesh);

    this.ghostBoxGeo.dispose();
    this.ghostBoxMat.dispose();
    this.threeScene.remove(this.ghostBoxMesh);

    this.selectedEdgesGeo.dispose();
    this.selectedBoxMat.dispose();
    this.threeScene.remove(this.selectedBoxMesh);
  }
}

describe("Phase 5 resource-logic tests (Node.js, NOT GPU-memory proof)", () => {
  it("disposes previous block InstancedMesh resources across 50 repeated rebuilds with no accumulation", () => {
    const harness = new HeadlessBlockSceneHarness();
    const baseChildren = harness.threeScene.children.length;

    let scene = createDefaultScene();
    for (let i = 0; i < 50; i++) {
      scene = mustApply(scene, {
        type: "block.set",
        pos: [i % 10, 0, Math.floor(i / 10)],
        blockId: i % 2 === 0 ? "minecraft:stone" : "minecraft:oak_planks",
      });
      harness.setScene(scene);

      // Exactly 1 block InstancedMesh live at any time; highlight/ghost meshes are reused
      const instancedMeshes = harness.threeScene.children.filter(
        (c) => c instanceof THREE.InstancedMesh,
      );
      expect(instancedMeshes.length).toBe(1);
      expect(harness.threeScene.children.length).toBe(baseChildren + 1);
      expect(harness.createdGeometries).toBe(i + 1);
      expect(harness.disposedGeometries).toBe(i);
      expect(harness.createdMaterials).toBe(i + 1);
      expect(harness.disposedMaterials).toBe(i);
    }

    // Rebuilding with an empty scene disposes the final block mesh without creating a new one
    harness.setScene(createDefaultScene());
    expect(harness.blockMesh).toBeNull();
    expect(harness.blockCount).toBe(0);
    expect(harness.disposedGeometries).toBe(harness.createdGeometries);
    expect(harness.disposedMaterials).toBe(harness.createdMaterials);

    // Full dispose() clears every scene child and is idempotent
    harness.dispose();
    expect(harness.threeScene.children.length).toBe(0);
    const spyDispose = vi.spyOn(harness, "disposeBlockMesh");
    harness.dispose();
    expect(spyDispose).not.toHaveBeenCalled();
  });

  it("keeps instanceId -> block picking mapping exact across repeated reloads and flags stale selection", () => {
    const harness = new HeadlessBlockSceneHarness();
    let scene = createDefaultScene();
    scene = mustApply(scene, { type: "block.set", pos: [0, 0, 0], blockId: "minecraft:stone" });
    scene = mustApply(scene, { type: "block.set", pos: [2, 0, 0], blockId: "minecraft:dirt" });
    scene = mustApply(scene, { type: "block.set", pos: [4, 0, 0], blockId: "minecraft:glass" });
    harness.setScene(scene);

    // Select middle block
    const midHit = resolveBlockInstanceHit(harness.blockEntries, 1, [0, 1, 0]);
    expect(midHit?.blockPos).toEqual([2, 0, 0]);
    expect(midHit?.blockId).toBe("minecraft:dirt");
    const selection: EditorSelection = midHit
      ? { kind: "block", pos: [...midHit.blockPos], blockId: midHit.blockId }
      : null;

    // External reload removes block [2, 0, 0] -> indices shift cleanly
    scene = mustApply(scene, { type: "block.remove", pos: [2, 0, 0] });
    harness.setScene(scene);

    expect(harness.blockCount).toBe(2);
    expect(resolveBlockInstanceHit(harness.blockEntries, 0, [0, 1, 0])?.blockPos).toEqual([0, 0, 0]);
    expect(resolveBlockInstanceHit(harness.blockEntries, 1, [0, 1, 0])?.blockPos).toEqual([4, 0, 0]);
    expect(resolveBlockInstanceHit(harness.blockEntries, 2, [0, 1, 0])).toBeNull();

    // Verify selected block is no longer present in rebuilt entries (stale selection)
    const stillExists =
      selection !== null &&
      selection.kind === "block" &&
      harness.blockEntries.some(
        (e) =>
          e.pos[0] === selection.pos[0] &&
          e.pos[1] === selection.pos[1] &&
          e.pos[2] === selection.pos[2],
      );
    expect(stillExists).toBe(false);

    harness.dispose();
  });

  it("builds a 2,000-block scene into a single InstancedMesh with exact first/middle/last picking", () => {
    let scene = createDefaultScene();
    // 20 x 5 x 20 = 2,000 blocks
    scene = mustApply(scene, {
      type: "block.fill",
      from: [-10, -5, -10],
      to: [9, -1, 9],
      blockId: "minecraft:stone_bricks",
    });

    const harness = new HeadlessBlockSceneHarness();
    const startMs = performance.now();
    const data = harness.setScene(scene);
    const elapsedMs = performance.now() - startMs;

    // Explicitly logged as test-environment CPU/logic timing only (not WebGL FPS)
    console.info(
      `[phase5-resources] 2,000-block headless InstancedMesh logic build: ${elapsedMs.toFixed(2)} ms`,
    );

    expect(data.count).toBe(2000);
    expect(harness.blockCount).toBe(2000);
    const instancedMeshes = harness.threeScene.children.filter(
      (c) => c instanceof THREE.InstancedMesh,
    );
    expect(instancedMeshes.length).toBe(1); // single InstancedMesh draw-call design
    expect(instancedMeshes[0]?.count).toBe(2000);

    // Verify picking mapping at first (0), middle (1000), and last (1999) instances
    const sampleIndices = [0, 1000, 1999];
    const tmpMatrix = new THREE.Matrix4();
    const mesh = harness.blockMesh!;
    for (const idx of sampleIndices) {
      const hit = resolveBlockInstanceHit(harness.blockEntries, idx, [0, 1, 0]);
      expect(hit).not.toBeNull();
      expect(hit?.instanceId).toBe(idx);
      expect(hit?.blockId).toBe("minecraft:stone_bricks");

      mesh.getMatrixAt(idx, tmpMatrix);
      expect(tmpMatrix.elements[12]).toBeCloseTo(hit!.blockPos[0] + BLOCK_CENTER_OFFSET, 6);
      expect(tmpMatrix.elements[13]).toBeCloseTo(hit!.blockPos[1] + BLOCK_CENTER_OFFSET, 6);
      expect(tmpMatrix.elements[14]).toBeCloseTo(hit!.blockPos[2] + BLOCK_CENTER_OFFSET, 6);
    }

    harness.dispose();
    expect(harness.disposedGeometries).toBe(1);
    expect(harness.disposedMaterials).toBe(1);
  });
});
