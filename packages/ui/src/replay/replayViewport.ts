// packages/ui/src/replay/replayViewport.ts
// Lightweight 3D preview viewport for Replay Studio reusing ChunkGpuManager,
// meshSection(), and the shared procedural 256-tile atlas.
// Tracks per-section mesh versions so forward/backward scrubbing remeshes only
// changed/dirty sections and never leaves stale terrain.

import { SECTION_SIZE, type GameWorld } from "@minecraft-animation-engine/core";
import {
  THREE,
  ATLAS256_HEIGHT,
  ATLAS256_WIDTH,
  generateBlockAtlas256Pixels,
  meshSection,
} from "@minecraft-animation-engine/renderer-three";
import { ChunkGpuManager } from "../game/chunkGpuManager.js";
import type { CameraSample } from "./replayStudio.js";

export interface DirtySectionDiff {
  readonly remesh: Array<{ cx: number; cz: number; sy: number; version: number }>;
  readonly unloadChunks: Array<{ cx: number; cz: number }>;
}

/**
 * Pure, headless-testable diff tracker comparing a GameWorld's current section
 * meshVersions against the previously uploaded versions.
 */
export class SectionSyncTracker {
  private readonly uploaded = new Map<string, number>();

  diff(world: GameWorld): DirtySectionDiff {
    const remesh: DirtySectionDiff["remesh"] = [];
    const seenKeys = new Set<string>();
    const activeChunks = new Set<string>();

    for (const col of world.store.columns.values()) {
      activeChunks.add(`${col.cx},${col.cz}`);
      for (let sy = 0; sy < col.sectionCount; sy++) {
        const sec = col.sections[sy];
        if (!sec || sec.isEmpty()) continue;
        const key = `${col.cx},${col.cz},${sy}`;
        const version = col.meshVersions[sy] ?? 0;
        seenKeys.add(key);
        if (this.uploaded.get(key) !== version) {
          this.uploaded.set(key, version);
          remesh.push({ cx: col.cx, cz: col.cz, sy, version });
        }
      }
    }

    const unloadSet = new Set<string>();
    for (const key of [...this.uploaded.keys()]) {
      if (!seenKeys.has(key)) {
        this.uploaded.delete(key);
        const [cx, cz] = key.split(",").map(Number) as [number, number];
        const ck = `${cx},${cz}`;
        if (!activeChunks.has(ck)) unloadSet.add(ck);
      }
    }
    const unloadChunks = [...unloadSet].map((ck) => {
      const [cx, cz] = ck.split(",").map(Number) as [number, number];
      return { cx, cz };
    });

    return { remesh, unloadChunks };
  }

  reset(): void {
    this.uploaded.clear();
  }

  get trackedSectionCount(): number {
    return this.uploaded.size;
  }
}

export class ReplayViewport {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.1, 256);
  readonly renderer: THREE.WebGLRenderer;
  readonly gpu: ChunkGpuManager;
  readonly tracker = new SectionSyncTracker();
  private readonly container: HTMLElement;
  private readonly playerMesh: THREE.Mesh;
  private readonly onResize: () => void;
  private orbitAngle = 0.6;
  private lastWorldEpoch = -1;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene.background = new THREE.Color(0x6fa8dc);

    const pixels = generateBlockAtlas256Pixels();
    const atlasTex = new THREE.DataTexture(
      pixels as unknown as Uint8Array<ArrayBuffer>,
      ATLAS256_WIDTH,
      ATLAS256_HEIGHT,
      THREE.RGBAFormat,
    );
    atlasTex.magFilter = THREE.NearestFilter;
    atlasTex.minFilter = THREE.NearestFilter;
    atlasTex.generateMipmaps = false;
    atlasTex.flipY = false;
    atlasTex.needsUpdate = true;

    this.gpu = new ChunkGpuManager(atlasTex);
    this.scene.add(this.gpu.group);

    this.playerMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 1.8, 0.6),
      new THREE.MeshBasicMaterial({ color: 0x3b82f6 }),
    );
    this.scene.add(this.playerMesh);

    const w = container.clientWidth || 960;
    const h = container.clientHeight || 420;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();

    // preserveDrawingBuffer ensures reliable PNG canvas captures
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: "default",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(w, h);
    this.container.appendChild(this.renderer.domElement);

    this.onResize = () => {
      const nw = this.container.clientWidth || 960;
      const nh = this.container.clientHeight || 420;
      this.camera.aspect = nw / Math.max(1, nh);
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(nw, nh);
    };
    window.addEventListener("resize", this.onResize);
  }

  /** Syncs dirty/changed chunk sections, player marker, day-night sky, and camera. */
  renderWorld(world: GameWorld | null, camSample: CameraSample | null, worldEpoch = 0): number {
    if (!world) {
      this.renderer.render(this.scene, this.camera);
      return 0;
    }

    // If previewWorld was deterministically rebuilt (e.g., backward/random seek),
    // reset tracker so identical meshVersions on the new world cannot mask stale GPU meshes.
    if (worldEpoch !== this.lastWorldEpoch) {
      this.lastWorldEpoch = worldEpoch;
      this.tracker.reset();
    }

    const diff = this.tracker.diff(world);
    for (const u of diff.unloadChunks) {
      this.gpu.disposeChunk(u.cx, u.cz);
    }
    for (const job of diff.remesh) {
      const input = world.store.buildSectionMeshInput(job.cx, job.cz, job.sy);
      if (!input) continue;
      const out = meshSection(input, world.registry);
      this.gpu.applySection(out.cx, out.cz, out.sy, out.layers);
    }

    // Sky/day-night tint
    const dayPhase = (world.dayTime % 24000) / 24000;
    const sun = Math.max(0.08, Math.sin(dayPhase * Math.PI * 2) * 0.5 + 0.5);
    (this.scene.background as THREE.Color).setRGB(
      0.08 + sun * 0.45,
      0.1 + sun * 0.62,
      0.18 + sun * 0.75,
    );

    // Player marker
    const p = world.player;
    this.playerMesh.position.set(p.x, p.y + 0.9, p.z);

    // Camera driven by spline keyframes, or orbit fallback around player
    if (camSample) {
      this.camera.fov = camSample.fov;
      this.camera.updateProjectionMatrix();
      this.camera.position.set(camSample.pos[0], camSample.pos[1], camSample.pos[2]);
      this.camera.lookAt(camSample.target[0], camSample.target[1], camSample.target[2]);
    } else {
      const dist = 10;
      const cx = p.x + Math.cos(this.orbitAngle) * dist;
      const cz = p.z + Math.sin(this.orbitAngle) * dist;
      this.camera.position.set(cx, p.y + 6, cz);
      this.camera.lookAt(p.x, p.y + 1, p.z);
    }

    void SECTION_SIZE;
    this.renderer.render(this.scene, this.camera);
    return diff.remesh.length;
  }

  /** Captures current rendered frame as PNG bytes from the WebGL canvas. */
  capturePngBytes(): Uint8Array {
    const dataUrl = this.renderer.domElement.toDataURL("image/png");
    const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  dispose(): void {
    window.removeEventListener("resize", this.onResize);
    this.playerMesh.geometry.dispose();
    (this.playerMesh.material as THREE.Material).dispose();
    this.gpu.dispose();
    this.renderer.domElement.remove();
    this.renderer.dispose();
    this.tracker.reset();
    this.lastWorldEpoch = -1;
  }
}
