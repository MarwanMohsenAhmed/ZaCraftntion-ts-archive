// packages/renderer-three/tests/phase5-resources.test.ts
// Phase 5 Hardening: Pure Node.js Vitest resource-logic tests (NO WebGL context).
// IMPORTANT: These are resource-LOGIC and object-lifecycle tests verifying explicit
// .dispose() calls, scene-graph child counts, and layered InstancedMesh picking
// consistency (1-4 layers from getBlockRenderLayer). They are NOT proof of
// GPU/VRAM memory behavior on physical hardware.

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
  getBlockTextureTint,
  type BlockInstanceData,
} from "../src/blocks.js";
import {
  resolveBlockInstanceHit,
  type BlockInstanceEntry,
  type EditorSelection,
} from "../src/picking.js";
import {
  getBlockRenderLayer,
  getBlockTileMapping,
  hasBlockTexture,
  type BlockRenderLayer,
} from "../src/blockAtlas.js";
import { createSteveGroup, disposeSteveGroup } from "../src/steve.js";

function mustApply(scene: Scene, op: Operation): Scene {
  const res = applyOp(scene, op);
  if (!res.ok) {
    throw new Error(`applyOp failed: ${res.error}`);
  }
  return res.scene;
}

interface BlockLayerState {
  layer: BlockRenderLayer;
  mesh: THREE.InstancedMesh;
  entries: BlockInstanceEntry[];
}

/**
 * Mirrors renderer.ts setScene/disposeBlockMesh lifecycle using real Three.js objects
 * in headless Node.js without creating a WebGLContext. Blocks are partitioned into
 * 1-4 InstancedMeshes by getBlockRenderLayer, each with its own geometry, atlas
 * `aTileIndices` attribute, material, entries, and instance colors.
 */
class HeadlessBlockSceneHarness {
  public readonly threeScene = new THREE.Scene();
  public readonly steveGroup = createSteveGroup();
  public readonly hoverBoxMesh: THREE.LineSegments;
  public readonly hoverFaceMesh: THREE.Mesh;
  public readonly ghostBoxMesh: THREE.Mesh;
  public readonly selectedBoxMesh: THREE.LineSegments;

  public blockLayers: BlockLayerState[] = [];
  public blockEntriesByMesh = new Map<THREE.Object3D, BlockInstanceEntry[]>();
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
    for (const layer of this.blockLayers) {
      this.threeScene.remove(layer.mesh);
      layer.mesh.geometry.dispose();
      const mat = layer.mesh.material;
      if (Array.isArray(mat)) {
        for (const m of mat) m.dispose();
      } else {
        mat.dispose();
      }
    }
    this.blockLayers = [];
    this.blockEntriesByMesh.clear();
    this.blockCount = 0;
  }

  setScene(scene: Scene): BlockInstanceData {
    if (this.disposed) {
      return { count: 0, matrices: new Float32Array(0), colors: new Float32Array(0), entries: [] };
    }
    this.disposeBlockMesh();
    const data = buildBlockInstanceData(scene);
    this.blockCount = data.count;

    if (data.count > 0) {
      const buckets: Record<BlockRenderLayer, number[]> = {
        opaque: [],
        cutout: [],
        translucent: [],
        emissive: [],
      };
      for (let i = 0; i < data.count; i++) {
        buckets[getBlockRenderLayer(data.entries[i]?.blockId ?? "")].push(i);
      }

      const layerOrder: readonly BlockRenderLayer[] = [
        "opaque",
        "cutout",
        "emissive",
        "translucent",
      ];

      for (const layerName of layerOrder) {
        const indices = buckets[layerName];
        if (indices.length === 0) continue;

        const boxGeo = new THREE.BoxGeometry(1, 1, 1);
        const boxMat = new THREE.MeshStandardMaterial({
          roughness: layerName === "translucent" ? 0.25 : 0.9,
          metalness: 0,
        });
        if (layerName === "cutout") {
          boxMat.alphaTest = 0.5;
          boxMat.transparent = false;
          boxMat.side = THREE.DoubleSide;
        } else if (layerName === "translucent") {
          boxMat.transparent = true;
          boxMat.depthWrite = false;
        } else if (layerName === "emissive") {
          boxMat.emissive.setHex(0xffffff);
          boxMat.emissiveIntensity = 0.85;
        }
        this.trackDisposable(boxGeo, boxMat);

        const tileIndices = new Float32Array(indices.length * 3);
        const layerEntries = new Array<BlockInstanceEntry>(indices.length);
        const mesh = new THREE.InstancedMesh(boxGeo, boxMat, indices.length);
        mesh.name = layerName === "opaque" ? "blocks" : `blocks_${layerName}`;
        if (layerName === "translucent") {
          mesh.renderOrder = 2;
        }

        const tmpMatrix = new THREE.Matrix4();
        const tmpColor = new THREE.Color();
        for (let localIdx = 0; localIdx < indices.length; localIdx++) {
          const srcIdx = indices[localIdx]!;
          const entry = data.entries[srcIdx]!;
          layerEntries[localIdx] = entry;

          const mapping = getBlockTileMapping(entry.blockId);
          const tOffset = localIdx * 3;
          tileIndices[tOffset] = mapping.side;
          tileIndices[tOffset + 1] = mapping.top;
          tileIndices[tOffset + 2] = mapping.bottom;

          tmpMatrix.fromArray(data.matrices, srcIdx * 16);
          mesh.setMatrixAt(localIdx, tmpMatrix);

          if (hasBlockTexture(entry.blockId)) {
            const tint = getBlockTextureTint(entry.blockId, entry.props);
            tmpColor.setRGB(tint[0], tint[1], tint[2], THREE.SRGBColorSpace);
          } else {
            const cOffset = srcIdx * 3;
            tmpColor.setRGB(
              data.colors[cOffset] ?? 1,
              data.colors[cOffset + 1] ?? 1,
              data.colors[cOffset + 2] ?? 1,
              THREE.SRGBColorSpace,
            );
          }
          mesh.setColorAt(localIdx, tmpColor);
        }

        boxGeo.setAttribute(
          "aTileIndices",
          new THREE.InstancedBufferAttribute(tileIndices, 3),
        );
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();

        this.threeScene.add(mesh);
        this.blockLayers.push({ layer: layerName, mesh, entries: layerEntries });
        this.blockEntriesByMesh.set(mesh, layerEntries);
      }
    }
    return data;
  }

  getLayer(layerName: BlockRenderLayer): BlockLayerState {
    const found = this.blockLayers.find((layer) => layer.layer === layerName);
    if (found === undefined) {
      throw new Error(`Missing block render layer "${layerName}".`);
    }
    return found;
  }

  pickFromLayer(
    layerName: BlockRenderLayer,
    instanceId: number,
    normal: [number, number, number] = [0, 1, 0],
  ) {
    return resolveBlockInstanceHit(this.getLayer(layerName).entries, instanceId, normal);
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

function buildMixedScene(): Scene {
  let scene = createDefaultScene();
  scene = mustApply(scene, { type: "block.set", pos: [0, 0, 0], blockId: "minecraft:stone" });
  scene = mustApply(scene, { type: "block.set", pos: [2, 0, 0], blockId: "minecraft:glass" });
  scene = mustApply(scene, { type: "block.set", pos: [4, 0, 0], blockId: "minecraft:glowstone" });
  scene = mustApply(scene, { type: "block.set", pos: [6, 0, 0], blockId: "minecraft:water" });
  scene = mustApply(scene, {
    type: "block.set",
    pos: [8, 0, 0],
    blockId: "minecraft:oak_log",
    props: { axis: "x" },
  });
  return scene;
}

describe("Phase 5 resource-logic tests (Node.js, NOT GPU-memory proof)", () => {
  it("disposes all layered InstancedMesh resources across 50 repeated rebuilds with no accumulation", () => {
    const harness = new HeadlessBlockSceneHarness();
    const baseChildren = harness.threeScene.children.length;

    let scene = buildMixedScene();
    harness.setScene(scene);
    expect(harness.blockLayers.length).toBe(4);
    expect(harness.createdGeometries).toBe(4);
    expect(harness.createdMaterials).toBe(4);
    expect(harness.disposedGeometries).toBe(0);
    expect(harness.disposedMaterials).toBe(0);

    for (let i = 0; i < 50; i++) {
      scene = mustApply(scene, {
        type: "block.set",
        pos: [i % 10, 10 + Math.floor(i / 10), 0],
        blockId: i % 2 === 0 ? "minecraft:stone" : "minecraft:oak_planks",
      });
      harness.setScene(scene);

      // Exactly the 4 layer InstancedMeshes live at any time; highlight/ghost meshes are reused
      const instancedMeshes = harness.threeScene.children.filter(
        (c) => c instanceof THREE.InstancedMesh,
      );
      expect(instancedMeshes.length).toBe(4);
      expect(harness.blockLayers.length).toBe(4);
      expect(harness.threeScene.children.length).toBe(baseChildren + 4);
      expect(harness.createdGeometries).toBe(4 * (i + 2));
      expect(harness.disposedGeometries).toBe(4 * (i + 1));
      expect(harness.createdMaterials).toBe(4 * (i + 2));
      expect(harness.disposedMaterials).toBe(4 * (i + 1));
    }

    // Rebuilding with an empty scene disposes every final layer without creating new resources
    harness.setScene(createDefaultScene());
    expect(harness.blockLayers).toHaveLength(0);
    expect(harness.blockEntriesByMesh.size).toBe(0);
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

  it("keeps per-layer instanceId -> block picking exact across reloads and preserves props", () => {
    const harness = new HeadlessBlockSceneHarness();
    let scene = createDefaultScene();
    scene = mustApply(scene, { type: "block.set", pos: [0, 0, 0], blockId: "minecraft:stone" });
    scene = mustApply(scene, { type: "block.set", pos: [2, 0, 0], blockId: "minecraft:dirt" });
    scene = mustApply(scene, { type: "block.set", pos: [4, 0, 0], blockId: "minecraft:glass" });
    scene = mustApply(scene, {
      type: "block.set",
      pos: [6, 0, 0],
      blockId: "minecraft:stone",
      props: { axis: "x" },
    });
    harness.setScene(scene);

    expect(harness.blockLayers.map((layer) => layer.layer)).toEqual(["opaque", "cutout"]);
    expect(harness.getLayer("opaque").entries).toHaveLength(3);
    expect(harness.getLayer("cutout").entries).toHaveLength(1);

    // Select middle opaque block (dirt)
    const midHit = harness.pickFromLayer("opaque", 1, [0, 1, 0]);
    expect(midHit?.blockPos).toEqual([2, 0, 0]);
    expect(midHit?.blockId).toBe("minecraft:dirt");
    expect(midHit !== null && "props" in midHit).toBe(false);
    const selection: EditorSelection = midHit
      ? {
          kind: "block",
          pos: [...midHit.blockPos],
          blockId: midHit.blockId,
          ...(midHit.props !== undefined ? { props: midHit.props } : {}),
        }
      : null;

    // Same-id stone with props stays a separate opaque instance and carries props
    const propsHit = harness.pickFromLayer("opaque", 2, [0, 1, 0]);
    expect(propsHit?.blockPos).toEqual([6, 0, 0]);
    expect(propsHit?.blockId).toBe("minecraft:stone");
    expect(propsHit?.props).toEqual({ axis: "x" });

    // Cutout layer has its own local instance indices
    const glassHit = harness.pickFromLayer("cutout", 0, [0, 1, 0]);
    expect(glassHit?.blockPos).toEqual([4, 0, 0]);
    expect(glassHit?.blockId).toBe("minecraft:glass");
    expect(harness.pickFromLayer("cutout", 1, [0, 1, 0])).toBeNull();

    // External reload removes dirt -> opaque indices shift cleanly; cutout untouched
    scene = mustApply(scene, { type: "block.remove", pos: [2, 0, 0] });
    harness.setScene(scene);

    expect(harness.blockCount).toBe(3);
    expect(harness.getLayer("opaque").entries).toHaveLength(2);
    expect(harness.pickFromLayer("opaque", 0, [0, 1, 0])?.blockPos).toEqual([0, 0, 0]);
    expect(harness.pickFromLayer("opaque", 1, [0, 1, 0])?.blockPos).toEqual([6, 0, 0]);
    expect(harness.pickFromLayer("opaque", 1, [0, 1, 0])?.props).toEqual({ axis: "x" });
    expect(harness.pickFromLayer("opaque", 2, [0, 1, 0])).toBeNull();
    expect(harness.pickFromLayer("cutout", 0, [0, 1, 0])?.blockPos).toEqual([4, 0, 0]);

    // Verify selected block is no longer present in rebuilt entries (stale selection)
    const stillExists =
      selection !== null &&
      selection.kind === "block" &&
      harness.blockLayers.some((layer) =>
        layer.entries.some(
          (e) =>
            e.pos[0] === selection.pos[0] &&
            e.pos[1] === selection.pos[1] &&
            e.pos[2] === selection.pos[2],
        ),
      );
    expect(stillExists).toBe(false);

    harness.dispose();
  });

  it("builds a 2,000-block mixed-layer scene into 1-4 InstancedMeshes with exact picking and resource balance", () => {
    let scene = createDefaultScene();
    // 20 x 20 per layer x 5 layers = 2,000 blocks across all 4 render layers + a props variant
    scene = mustApply(scene, {
      type: "block.fill",
      from: [-10, -5, -10],
      to: [9, -5, 9],
      blockId: "minecraft:stone",
    });
    scene = mustApply(scene, {
      type: "block.fill",
      from: [-10, -4, -10],
      to: [9, -4, 9],
      blockId: "minecraft:glass",
    });
    scene = mustApply(scene, {
      type: "block.fill",
      from: [-10, -3, -10],
      to: [9, -3, 9],
      blockId: "minecraft:glowstone",
    });
    scene = mustApply(scene, {
      type: "block.fill",
      from: [-10, -2, -10],
      to: [9, -2, 9],
      blockId: "minecraft:water",
    });
    scene = mustApply(scene, {
      type: "block.fill",
      from: [-10, -1, -10],
      to: [9, -1, 9],
      blockId: "minecraft:stone_bricks",
      props: { variant: "mossy" },
    });

    const harness = new HeadlessBlockSceneHarness();
    const startMs = performance.now();
    const data = harness.setScene(scene);
    const elapsedMs = performance.now() - startMs;

    // Explicitly logged as test-environment CPU/logic timing only (not WebGL FPS)
    console.info(
      `[phase5-resources] 2,000-block layered headless InstancedMesh logic build: ${elapsedMs.toFixed(2)} ms`,
    );

    expect(data.count).toBe(2000);
    expect(harness.blockCount).toBe(2000);
    expect(harness.blockLayers.map((layer) => layer.layer)).toEqual([
      "opaque",
      "cutout",
      "emissive",
      "translucent",
    ]);
    expect(harness.getLayer("opaque").mesh.count).toBe(800);
    expect(harness.getLayer("cutout").mesh.count).toBe(400);
    expect(harness.getLayer("emissive").mesh.count).toBe(400);
    expect(harness.getLayer("translucent").mesh.count).toBe(400);
    expect(harness.createdGeometries).toBe(4);
    expect(harness.createdMaterials).toBe(4);
    expect(harness.disposedGeometries).toBe(0);
    expect(harness.disposedMaterials).toBe(0);

    const instancedMeshes = harness.threeScene.children.filter(
      (c) => c instanceof THREE.InstancedMesh,
    );
    expect(instancedMeshes.length).toBe(4);

    const tmpMatrix = new THREE.Matrix4();
    const sampleIndices = [0, 400, 799];
    const opaqueLayer = harness.getLayer("opaque");
    for (const idx of sampleIndices) {
      const hit = harness.pickFromLayer("opaque", idx, [0, 1, 0]);
      expect(hit).not.toBeNull();
      expect(hit?.instanceId).toBe(idx);
      expect(hit?.blockId).toBe(idx < 400 ? "minecraft:stone" : "minecraft:stone_bricks");
      expect(hit?.props).toEqual(idx < 400 ? undefined : { variant: "mossy" });

      opaqueLayer.mesh.getMatrixAt(idx, tmpMatrix);
      expect(tmpMatrix.elements[12]).toBeCloseTo(hit!.blockPos[0] + BLOCK_CENTER_OFFSET, 6);
      expect(tmpMatrix.elements[13]).toBeCloseTo(hit!.blockPos[1] + BLOCK_CENTER_OFFSET, 6);
      expect(tmpMatrix.elements[14]).toBeCloseTo(hit!.blockPos[2] + BLOCK_CENTER_OFFSET, 6);
    }

    const perLayerSamples: Array<{ layer: BlockRenderLayer; blockId: string }> = [
      { layer: "cutout", blockId: "minecraft:glass" },
      { layer: "emissive", blockId: "minecraft:glowstone" },
      { layer: "translucent", blockId: "minecraft:water" },
    ];
    for (const { layer, blockId } of perLayerSamples) {
      const state = harness.getLayer(layer);
      expect(state.entries).toHaveLength(400);
      expect(state.mesh.geometry.getAttribute("aTileIndices")).toBeInstanceOf(
        THREE.InstancedBufferAttribute,
      );
      for (const idx of [0, 200, 399]) {
        const hit = resolveBlockInstanceHit(state.entries, idx, [0, 1, 0]);
        expect(hit).not.toBeNull();
        expect(hit?.instanceId).toBe(idx);
        expect(hit?.blockId).toBe(blockId);
        state.mesh.getMatrixAt(idx, tmpMatrix);
        expect(tmpMatrix.elements[12]).toBeCloseTo(hit!.blockPos[0] + BLOCK_CENTER_OFFSET, 6);
        expect(tmpMatrix.elements[13]).toBeCloseTo(hit!.blockPos[1] + BLOCK_CENTER_OFFSET, 6);
        expect(tmpMatrix.elements[14]).toBeCloseTo(hit!.blockPos[2] + BLOCK_CENTER_OFFSET, 6);
      }
    }

    const opaqueTileIndices = opaqueLayer.mesh.geometry.getAttribute("aTileIndices");
    expect(opaqueTileIndices).toBeInstanceOf(THREE.InstancedBufferAttribute);
    expect(opaqueTileIndices.count).toBe(800);

    harness.dispose();
    expect(harness.blockLayers).toHaveLength(0);
    expect(harness.threeScene.children.length).toBe(0);
    expect(harness.disposedGeometries).toBe(4);
    expect(harness.disposedMaterials).toBe(4);
    expect(harness.disposedGeometries).toBe(harness.createdGeometries);
    expect(harness.disposedMaterials).toBe(harness.createdMaterials);
  });
});
