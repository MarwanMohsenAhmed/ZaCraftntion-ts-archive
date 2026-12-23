// packages/ui/src/game/chunkGpuManager.ts
// Owns Three.js BufferGeometry/Mesh lifecycle for chunk sections with explicit
// disposal, empty-layer omission, and 2.5 ms/frame GPU upload time budget.

import {
  THREE,
  createVoxelMaterial,
  type BlockRenderLayer,
  type SectionLayerMeshBuffers,
} from "@minecraft-animation-engine/renderer-three";

export const GPU_UPLOAD_BUDGET_MS = 2.5;

export class ChunkGpuManager {
  readonly group = new THREE.Group();
  readonly materials: Record<BlockRenderLayer, THREE.ShaderMaterial>;
  private readonly sectionMeshes = new Map<string, THREE.Mesh[]>();
  private uploadQueue: Array<{
    cx: number;
    cz: number;
    sy: number;
    layers: SectionLayerMeshBuffers[];
  }> = [];

  constructor(atlasTexture: THREE.Texture) {
    this.group.name = "chunkedWorldV2";
    this.materials = {
      opaque: createVoxelMaterial({ layer: "opaque", atlasTexture }),
      cutout: createVoxelMaterial({ layer: "cutout", atlasTexture }),
      translucent: createVoxelMaterial({ layer: "translucent", atlasTexture }),
      emissive: createVoxelMaterial({ layer: "emissive", atlasTexture }),
    };
  }

  enqueueUpload(cx: number, cz: number, sy: number, layers: SectionLayerMeshBuffers[]): void {
    this.uploadQueue.push({ cx, cz, sy, layers });
  }

  flushUploads(budgetMs = GPU_UPLOAD_BUDGET_MS): number {
    const start = performance.now();
    let uploaded = 0;
    while (this.uploadQueue.length > 0) {
      if (uploaded > 0 && performance.now() - start >= budgetMs) break;
      const item = this.uploadQueue.shift()!;
      this.applySection(item.cx, item.cz, item.sy, item.layers);
      uploaded++;
    }
    return uploaded;
  }

  applySection(cx: number, cz: number, sy: number, layers: SectionLayerMeshBuffers[]): void {
    const key = `${cx},${cz},${sy}`;
    this.disposeSection(key);
    if (layers.length === 0) return;

    const meshes: THREE.Mesh[] = [];
    for (const l of layers) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(l.positions, 3));
      geo.setAttribute("normal", new THREE.BufferAttribute(l.normals, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(l.uvs, 2));
      geo.setAttribute("aLight", new THREE.BufferAttribute(l.lights, 2));
      geo.setAttribute("aShade", new THREE.BufferAttribute(l.shades, 1));
      geo.setAttribute("aTint", new THREE.BufferAttribute(l.tints, 3));
      geo.setIndex(new THREE.BufferAttribute(l.indices, 1));
      geo.computeBoundingBox();
      geo.computeBoundingSphere();

      const mesh = new THREE.Mesh(geo, this.materials[l.layer]);
      mesh.name = `sec_${key}_${l.layer}`;
      mesh.frustumCulled = true;
      this.group.add(mesh);
      meshes.push(mesh);
    }
    this.sectionMeshes.set(key, meshes);
  }

  disposeChunk(cx: number, cz: number): void {
    const prefix = `${cx},${cz},`;
    for (const key of [...this.sectionMeshes.keys()]) {
      if (key.startsWith(prefix)) this.disposeSection(key);
    }
  }

  private disposeSection(key: string): void {
    const existing = this.sectionMeshes.get(key);
    if (!existing) return;
    for (const m of existing) {
      this.group.remove(m);
      m.geometry.dispose();
    }
    this.sectionMeshes.delete(key);
  }

  get activeMeshCount(): number {
    let total = 0;
    for (const arr of this.sectionMeshes.values()) total += arr.length;
    return total;
  }

  dispose(): void {
    for (const key of [...this.sectionMeshes.keys()]) {
      this.disposeSection(key);
    }
    for (const mat of Object.values(this.materials)) {
      mat.dispose();
    }
  }
}
