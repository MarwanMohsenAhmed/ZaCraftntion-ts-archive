// packages/ui/src/replay/replayStudioApp.ts
// End-to-end Replay Studio controller + 3D preview viewport + real export:
//   - Deterministic previewWorld reconstruction on load and every seek/scrub:
//     seeded terrain generation (rd 2|4|6) + lighting init + ordered block diffs
//   - Zero stale edits after backward/random seeks; zero empty-sky replay
//   - Incremental 3D chunk preview (ReplayViewport) + player marker
//   - Camera keyframes + Catmull-Rom spline camera driving viewport
//   - Real PNG-ZIP export (reconstruct/sync/render each tick + replay-manifest.json)
//   - WebM video-only export advancing through replay ticks via MediaRecorder
//     with honest unsupported-browser fallback and CLI ffmpeg command

import {
  GameWorld,
  SECTION_SIZE,
  decodeZcrep,
  generateChunk,
  worldToChunkCoord,
  type RenderDistance,
  type ZcrepArchive,
  type ZcrepCheckpoint,
} from "@minecraft-animation-engine/core";
import { createZipStore, type ZipStoreEntry } from "../editor/zipStore.js";
import { createDefaultStorageBackend, type StorageBackend } from "../game/worldStorage.js";
import { ReplayCameraDirector, type CameraKeyframe, type CameraSample } from "./replayStudio.js";
import { ReplayViewport } from "./replayViewport.js";
import { buildFfmpegStitchCommand } from "./videoExporter.js";

export interface PngExportOptions {
  readonly startTick?: number;
  readonly endTick?: number;
  readonly stepTicks?: number;
}

export interface WebmExportOptions {
  readonly startTick?: number;
  readonly endTick?: number;
  readonly stepTicks?: number;
  readonly fps?: number;
  readonly renderTick?: (tick: number) => void;
}

export interface WebmExportResult {
  readonly supported: boolean;
  readonly blob?: Blob;
  readonly framesRendered: number;
  readonly message: string;
  readonly ffmpegFallback: string;
}

function buildPaletteRemap(archive: ZcrepArchive, world: GameWorld): Uint16Array {
  const remap = new Uint16Array(archive.header.palette.length);
  for (let i = 1; i < archive.header.palette.length; i++) {
    remap[i] = world.registry.getStateIdByKey(archive.header.palette[i]!);
  }
  return remap;
}

function applyPlayerFromCheckpoint(world: GameWorld, cp: ZcrepCheckpoint | undefined): void {
  if (!cp) return;
  world.dayTime = cp.dayTime;
  world.weather = cp.weather;
  const p = cp.entities.find((e) => e.entityId === 1);
  if (!p) return;
  world.player.x = p.x;
  world.player.y = p.y;
  world.player.z = p.z;
  world.player.prevX = p.x;
  world.player.prevY = p.y;
  world.player.prevZ = p.z;
  world.player.yawDeg = p.yawDeg;
  world.player.pitchDeg = p.pitchDeg;
  world.player.health = p.health;
}

export class ReplayStudioController {
  readonly director = new ReplayCameraDirector();
  readonly storage: StorageBackend;
  archive: ZcrepArchive | null = null;
  previewWorld: GameWorld | null = null;
  /** Incremented whenever previewWorld is freshly rebuilt (signals ReplayViewport to reset tracker). */
  worldEpoch = 0;
  currentTick = 0;
  playing = false;
  speed = 1;
  renderDistance: RenderDistance = 2;
  weatherOverride: "clear" | "rain" | "snow" | null = null;
  dayTimeOverride: number | null = null;
  private baseTick = 0;

  constructor(storage?: StorageBackend, options?: { renderDistance?: RenderDistance }) {
    this.storage = storage ?? createDefaultStorageBackend();
    this.renderDistance = options?.renderDistance ?? 2;
  }

  setRenderDistance(rd: RenderDistance): void {
    this.renderDistance = rd;
    if (this.archive && this.previewWorld) {
      this.ensureTerrainForCurrentView();
    }
  }

  loadZcrepBytes(bytes: Uint8Array): ZcrepArchive {
    const decoded = decodeZcrep(bytes);
    this.archive = decoded.archive;
    // Derive recording start tick so recordings started mid-session (tick > 0) map cleanly onto 0..totalTicks
    const firstCp = decoded.archive.checkpoints[0];
    const firstDelta = decoded.archive.deltas[0];
    this.baseTick = firstCp ? firstCp.tick : firstDelta ? Math.max(0, firstDelta.tick - 1) : 0;
    this.currentTick = 0;
    this.playing = false;
    this.reconstructAtFrame(0);
    return decoded.archive;
  }

  async saveCurrentBytes(bytes: Uint8Array, id = "studio-replay", name = "Studio Replay"): Promise<void> {
    await this.storage.put(id, "replay", name, bytes);
  }

  async loadFromStorage(id = "studio-replay"): Promise<ZcrepArchive | null> {
    const bytes = await this.storage.get(id);
    if (!bytes) return null;
    return this.loadZcrepBytes(bytes);
  }

  get totalTicks(): number {
    return this.archive?.header.totalTicks ?? 0;
  }

  setPlaying(p: boolean): void {
    this.playing = p;
  }

  setSpeed(s: number): void {
    this.speed = Math.max(0.25, Math.min(4, s));
  }

  /** Ensures a single chunk column is generated and lit without overwriting existing/edited columns. */
  private ensureChunk(world: GameWorld, seed: number, cx: number, cz: number): boolean {
    if (world.store.getChunk(cx, cz)) return false;
    const col = generateChunk(world.store, world.registry, seed, cx, cz);
    world.lighting.initializeChunk(col);
    col.lifecycle = "ACTIVE";
    return true;
  }

  /** Generates and lights all missing chunks in [pcx-rd..pcx+rd] x [pcz-rd..pcz+rd]. */
  ensureTerrainAround(world: GameWorld, x: number, z: number, rd: RenderDistance = this.renderDistance): number {
    if (!this.archive) return 0;
    const seed = this.archive.header.worldSeed;
    const pcx = worldToChunkCoord(Math.floor(x));
    const pcz = worldToChunkCoord(Math.floor(z));
    let generated = 0;
    for (let dz = -rd; dz <= rd; dz++) {
      for (let dx = -rd; dx <= rd; dx++) {
        if (this.ensureChunk(world, seed, pcx + dx, pcz + dz)) generated++;
      }
    }
    if (generated > 0) {
      world.lighting.flush();
    }
    return generated;
  }

  /** Ensures terrain exists around both the current player and the sampled spline camera. */
  private ensureTerrainForCurrentView(): void {
    if (!this.previewWorld) return;
    const rd = this.renderDistance;
    this.ensureTerrainAround(this.previewWorld, this.previewWorld.player.x, this.previewWorld.player.z, rd);
    const cam = this.director.sample(this.currentTick);
    if (cam) {
      this.ensureTerrainAround(this.previewWorld, cam.pos[0], cam.pos[2], rd);
    }
  }

  /**
   * Deterministically rebuilds `previewWorld` from scratch at `frameIndex`:
   *   1. Fresh GameWorld (archive seed, minY, sectionCount)
   *   2. Restore player/time/weather from initial/nearest checkpoint + entityDeltas up to actualTick
   *   3. Generate seeded terrain chunks around checkpoint/player, camera, and all edited chunks
   *   4. Initialize lighting
   *   5. Apply all recorded blockDiffs with tick <= actualTick in exact tick order (edits override terrain)
   */
  private reconstructAtFrame(frameIndex: number): number {
    if (!this.archive) return 0;
    const start = typeof performance !== "undefined" ? performance.now() : Date.now();
    const archive = this.archive;
    const actualTick = this.baseTick + frameIndex;

    const world = new GameWorld({
      seed: archive.header.worldSeed,
      minY: archive.header.minY,
      sectionCount: archive.header.sectionCount,
    });
    const remap = buildPaletteRemap(archive, world);

    // 1. Seed player/time/weather from earliest checkpoint (fallback 0,0,0), then advance entity deltas
    const initialCp = archive.checkpoints[0];
    let entityCursorTick = initialCp ? initialCp.tick : 0;
    applyPlayerFromCheckpoint(world, initialCp);

    // Use nearest checkpoint <= actualTick if available for exact drifted player recovery
    let nearestCp: ZcrepCheckpoint | undefined;
    for (const c of archive.checkpoints) {
      if (c.tick <= actualTick) nearestCp = c;
      else break;
    }
    if (nearestCp) {
      entityCursorTick = nearestCp.tick;
      applyPlayerFromCheckpoint(world, nearestCp);
    }

    for (const d of archive.deltas) {
      if (d.tick <= entityCursorTick) continue;
      if (d.tick > actualTick) break;
      for (const e of d.entityDeltas) {
        if (e.entityId === 1) {
          world.player.x += e.dx / 4096;
          world.player.y += e.dy / 4096;
          world.player.z += e.dz / 4096;
          world.player.yawDeg = (e.yawByte / 256) * 360;
          world.player.pitchDeg = (e.pitchByte / 256) * 360;
        }
      }
    }

    // 2. Generate seeded terrain around player, camera, and every chunk touched by blockDiffs <= actualTick
    const seed = archive.header.worldSeed;
    this.ensureTerrainAround(world, world.player.x, world.player.z, this.renderDistance);
    const cam = this.director.sample(frameIndex);
    if (cam) {
      this.ensureTerrainAround(world, cam.pos[0], cam.pos[2], this.renderDistance);
    }
    for (const d of archive.deltas) {
      if (d.tick > actualTick) break;
      for (const b of d.blockDiffs) {
        this.ensureChunk(world, seed, b.cx, b.cz);
      }
    }

    // 3. Apply ALL recorded blockDiffs <= actualTick in exact tick order so edits override terrain
    for (const d of archive.deltas) {
      if (d.tick > actualTick) break;
      for (const b of d.blockDiffs) {
        const wx = b.cx * SECTION_SIZE + (b.localIdx & 15);
        const wz = b.cz * SECTION_SIZE + ((b.localIdx >>> 4) & 15);
        const wy = world.store.minY + b.sy * SECTION_SIZE + ((b.localIdx >>> 8) & 15);
        const mapped = remap[b.newStateId] ?? b.newStateId;
        world.setBlock(wx, wy, wz, mapped, false);
      }
    }

    world.tick = actualTick;
    if (this.dayTimeOverride !== null) world.dayTime = this.dayTimeOverride;
    if (this.weatherOverride !== null) world.weather = this.weatherOverride;
    world.lighting.flush();

    this.previewWorld = world;
    this.worldEpoch++;
    this.currentTick = frameIndex;

    const end = typeof performance !== "undefined" ? performance.now() : Date.now();
    return end - start;
  }

  scrubTo(targetTick: number): { elapsedMs: number; camera: CameraSample | null } {
    if (!this.archive || !this.previewWorld) return { elapsedMs: 0, camera: null };
    const clamped = Math.max(0, Math.min(this.totalTicks, Math.round(targetTick)));
    let elapsedMs = 0;

    if (clamped < this.currentTick) {
      // Backward seek: always reconstruct deterministically so no stale edit can survive.
      elapsedMs = this.reconstructAtFrame(clamped);
    } else if (clamped === this.currentTick) {
      this.ensureTerrainForCurrentView();
    } else {
      // Forward seek: generate any newly entered chunks BEFORE applying diffs in tick order.
      const start = typeof performance !== "undefined" ? performance.now() : Date.now();
      const fromActual = this.baseTick + this.currentTick;
      const toActual = this.baseTick + clamped;
      const world = this.previewWorld;
      const archive = this.archive;
      const remap = buildPaletteRemap(archive, world);
      const seed = archive.header.worldSeed;

      for (const d of archive.deltas) {
        if (d.tick <= fromActual) continue;
        if (d.tick > toActual) break;
        world.tick = d.tick;
        for (const e of d.entityDeltas) {
          if (e.entityId === 1) {
            world.player.x += e.dx / 4096;
            world.player.y += e.dy / 4096;
            world.player.z += e.dz / 4096;
            world.player.yawDeg = (e.yawByte / 256) * 360;
            world.player.pitchDeg = (e.pitchByte / 256) * 360;
          }
        }
        // Generate terrain around new player position & edit chunks before overriding with diffs
        this.ensureTerrainAround(world, world.player.x, world.player.z, this.renderDistance);
        for (const b of d.blockDiffs) {
          this.ensureChunk(world, seed, b.cx, b.cz);
          const wx = b.cx * SECTION_SIZE + (b.localIdx & 15);
          const wz = b.cz * SECTION_SIZE + ((b.localIdx >>> 4) & 15);
          const wy = world.store.minY + b.sy * SECTION_SIZE + ((b.localIdx >>> 8) & 15);
          const mapped = remap[b.newStateId] ?? b.newStateId;
          world.setBlock(wx, wy, wz, mapped, false);
        }
      }
      this.currentTick = clamped;
      this.ensureTerrainForCurrentView();
      if (this.dayTimeOverride !== null) world.dayTime = this.dayTimeOverride;
      if (this.weatherOverride !== null) world.weather = this.weatherOverride;
      world.lighting.flush();
      elapsedMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - start;
    }

    if (this.dayTimeOverride !== null) this.previewWorld.dayTime = this.dayTimeOverride;
    if (this.weatherOverride !== null) this.previewWorld.weather = this.weatherOverride;
    return { elapsedMs, camera: this.director.sample(this.currentTick) };
  }

  stepFrame(deltaTicks: number): { elapsedMs: number; camera: CameraSample | null } {
    return this.scrubTo(this.currentTick + deltaTicks);
  }

  advancePlayback(): CameraSample | null {
    if (!this.playing || !this.archive) return null;
    const next = this.currentTick + Math.max(1, Math.round(this.speed));
    if (next >= this.totalTicks) {
      this.scrubTo(this.totalTicks);
      this.playing = false;
      return this.director.sample(this.currentTick);
    }
    return this.scrubTo(next).camera;
  }

  addCurrentCameraKeyframe(pos: [number, number, number], target: [number, number, number], fov = 65): CameraKeyframe {
    const kf: CameraKeyframe = { tick: this.currentTick, pos, target, fov };
    this.director.addKeyframe(kf);
    return kf;
  }

  /**
   * Reconstructs, scrubs, renders, and packs actual PNG frames across [startTick..endTick]
   * PLUS `replay-manifest.json` into a ZIP archive.
   */
  exportPngSequenceZip(
    captureFramePng: (tick: number) => Uint8Array,
    options: PngExportOptions = {},
  ): { zipBytes: Uint8Array; frameCount: number } {
    const start = Math.max(0, options.startTick ?? 0);
    const end = Math.min(this.totalTicks, options.endTick ?? this.totalTicks);
    const step = Math.max(1, options.stepTicks ?? 1);

    const entries: ZipStoreEntry[] = [];
    let frameIndex = 0;
    for (let tick = start; tick <= end; tick += step) {
      this.scrubTo(tick);
      const pngBytes = captureFramePng(tick);
      const name = `frame_${String(frameIndex).padStart(5, "0")}.png`;
      entries.push({ name, data: pngBytes });
      frameIndex++;
    }

    const manifest = {
      totalTicks: this.totalTicks,
      exportedRange: { start, end, step },
      frameCount: frameIndex,
      renderDistance: this.renderDistance,
      keyframes: this.director.getKeyframes(),
      speed: this.speed,
      dayTime: this.dayTimeOverride,
      weather: this.weatherOverride,
      ffmpegCommand: buildFfmpegStitchCommand("frames", "replay.mp4", 20),
    };
    entries.push({
      name: "replay-manifest.json",
      data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
    });
    return { zipBytes: createZipStore(entries), frameCount: frameIndex };
  }

  /**
   * Records a video-only WebM clip by advancing through replay ticks at the chosen fps
   * and rendering each step onto the canvas while MediaRecorder captures the stream.
   * Returns a clear unsupported-browser fallback with CLI ffmpeg command when unavailable.
   */
  async exportWebmVideo(
    canvas: HTMLCanvasElement | null,
    options: WebmExportOptions = {},
  ): Promise<WebmExportResult> {
    const fps = Math.max(1, options.fps ?? 20);
    const ffmpegFallback = buildFfmpegStitchCommand("frames", "replay.mp4", fps);
    if (!this.archive) {
      return {
        supported: false,
        framesRendered: 0,
        message: "Load a .zcrep replay first before exporting WebM.",
        ffmpegFallback,
      };
    }
    if (
      !canvas ||
      typeof canvas.captureStream !== "function" ||
      typeof MediaRecorder === "undefined"
    ) {
      return {
        supported: false,
        framesRendered: 0,
        message: "WebM MediaRecorder is not supported in this browser. Export PNG ZIP and stitch with CLI ffmpeg.",
        ffmpegFallback,
      };
    }

    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : MediaRecorder.isTypeSupported("video/webm")
        ? "video/webm"
        : "";
    if (!mimeType) {
      return {
        supported: false,
        framesRendered: 0,
        message: "No supported video/webm codec found in MediaRecorder. Export PNG ZIP and stitch with CLI ffmpeg.",
        ffmpegFallback,
      };
    }

    const start = Math.max(0, options.startTick ?? 0);
    const end = Math.min(this.totalTicks, options.endTick ?? this.totalTicks);
    const step = Math.max(1, Math.round(options.stepTicks ?? this.speed));
    const frameIntervalMs = Math.max(16, Math.round(1000 / fps));

    const stream = canvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    let framesRendered = 0;
    const stopPromise = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
    });

    recorder.start();
    for (let tick = start; tick <= end; tick += step) {
      this.scrubTo(tick);
      options.renderTick?.(tick);
      framesRendered++;
      await new Promise((r) => setTimeout(r, frameIntervalMs));
    }
    recorder.stop();
    const blob = await stopPromise;
    return {
      supported: true,
      blob,
      framesRendered,
      message: `Recorded WebM video (${framesRendered} ticks, ${blob.size} bytes).`,
      ffmpegFallback,
    };
  }
}

export interface ReplayStudioAppOptions {
  readonly onNavigateMode?: (mode: "title" | "editor" | "play") => void;
}

export class ReplayStudioApp {
  readonly controller: ReplayStudioController;
  readonly viewport: ReplayViewport;
  private readonly root: HTMLElement;
  private readonly viewportHost: HTMLElement;
  private readonly topLeftHost: HTMLElement;
  private readonly topRightHost: HTMLElement;
  private readonly sidePanelHost: HTMLElement;
  private readonly timelineHost: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly onNavigateMode?: (mode: "title" | "editor" | "play") => void;
  private lastBytes: Uint8Array | null = null;
  private rafId: number | null = null;
  private activeSideTab: "none" | "keyframes" | "export" = "none";

  constructor(
    container: HTMLElement,
    controller?: ReplayStudioController,
    options?: ReplayStudioAppOptions,
  ) {
    this.controller = controller ?? new ReplayStudioController();
    this.onNavigateMode = options?.onNavigateMode;

    this.root = document.createElement("div");
    this.root.id = "mc-replay-studio";
    this.root.className = "mc-replay-root";

    this.viewportHost = document.createElement("div");
    this.viewportHost.className = "mc-replay-viewport";

    this.topLeftHost = document.createElement("div");
    this.topLeftHost.className = "mc-replay-top-left";

    this.topRightHost = document.createElement("div");
    this.topRightHost.className = "mc-replay-top-right";

    this.sidePanelHost = document.createElement("div");
    this.sidePanelHost.className = "mc-replay-side-panel";
    this.sidePanelHost.style.display = "none";

    this.timelineHost = document.createElement("div");
    this.timelineHost.className = "mc-replay-timeline";

    this.statusEl = document.createElement("div");
    this.statusEl.className = "mc-chat-line";
    this.statusEl.style.display = "none";

    this.root.appendChild(this.viewportHost);
    this.root.appendChild(this.topLeftHost);
    this.root.appendChild(this.topRightHost);
    this.root.appendChild(this.sidePanelHost);
    this.root.appendChild(this.timelineHost);
    container.appendChild(this.root);

    this.viewport = new ReplayViewport(this.viewportHost);
    this.renderControls();
    this.syncViewport();
  }

  private setStatus(msg: string): void {
    this.statusEl.textContent = msg;
    this.statusEl.style.display = msg ? "block" : "none";
  }

  loadBytes(bytes: Uint8Array): void {
    this.lastBytes = bytes;
    this.controller.loadZcrepBytes(bytes);
    this.viewport.tracker.reset();
    this.renderControls();
    this.syncViewport();
  }

  private syncViewport(): void {
    const c = this.controller;
    const cam = c.director.sample(c.currentTick);
    this.viewport.renderWorld(c.previewWorld, cam, c.worldEpoch);
  }

  private renderControls(): void {
    const c = this.controller;
    const cam = c.director.sample(c.currentTick);
    const total = Math.max(1, c.totalTicks);
    const chunkCount = c.previewWorld?.store.columns.size ?? 0;
    const kfs = c.director.getKeyframes();
    const cps = c.archive?.checkpoints ?? [];
    const ffmpegCmd = buildFfmpegStitchCommand("frames", "replay.mp4", 20);

    // Top-left Minecraft HUD badge
    this.topLeftHost.innerHTML = `
      <div class="mc-panel--hud" style="padding:6px 10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <button id="rs-btn-title" class="mc-btn mc-btn--sm" type="button">Title</button>
        <strong style="color:var(--mc-yellow);font-size:13px;">Replay Studio</strong>
        <span style="font-size:11px;color:#d8d8d8;">.zcrep v1</span>
      </div>
      <div class="mc-panel--hud" style="padding:4px 8px;font-size:11px;">
        Tick: ${c.currentTick}/${c.totalTicks} | Chunks: ${chunkCount} | Sections: ${this.viewport.tracker.trackedSectionCount} | Cam: ${cam ? cam.pos.map((n) => n.toFixed(1)).join(",") : "orbit"}
      </div>
    `;
    this.topLeftHost.appendChild(this.statusEl);

    // Top-right actions
    this.topRightHost.innerHTML = `
      <button id="rs-save-db" class="mc-btn mc-btn--sm" type="button">Save .zcrep</button>
      <button id="rs-load-db" class="mc-btn mc-btn--sm" type="button">Load .zcrep</button>
      <label class="mc-btn mc-btn--sm" style="cursor:pointer;">
        Open File<input id="rs-file" type="file" accept=".zcrep" hidden />
      </label>
      <button id="rs-tab-kf" class="mc-btn mc-btn--sm ${this.activeSideTab === "keyframes" ? "mc-btn--green" : ""}" type="button">Keyframes (${kfs.length})</button>
      <button id="rs-tab-export" class="mc-btn mc-btn--sm ${this.activeSideTab === "export" ? "mc-btn--green" : ""}" type="button">Export</button>
    `;

    // Collapsible side panel
    if (this.activeSideTab === "none") {
      this.sidePanelHost.style.display = "none";
      this.sidePanelHost.innerHTML = "";
    } else if (this.activeSideTab === "keyframes") {
      this.sidePanelHost.style.display = "flex";
      const list = kfs.length
        ? kfs
            .map(
              (k) =>
                `<div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;padding:3px 4px;background:rgba(0,0,0,0.35);border:1px solid #000;">
                  <span>t=${k.tick} (${k.pos.map((n) => n.toFixed(0)).join(",")})</span>
                  <button class="mc-btn mc-btn--sm" data-kf-jump="${k.tick}" type="button">Go</button>
                </div>`,
            )
            .join("")
        : `<div style="font-size:11px;color:#b8b8b8;">No camera keyframes yet.</div>`;
      this.sidePanelHost.innerHTML = `
        <div class="mc-panel" style="display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="color:var(--mc-cyan);font-size:12px;">Camera Keyframes</strong>
            <button id="rs-add-kf" class="mc-btn mc-btn--sm mc-btn--green" type="button">+ Add</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;max-height:180px;overflow-y:auto;">${list}</div>
        </div>
      `;
    } else {
      this.sidePanelHost.style.display = "flex";
      this.sidePanelHost.innerHTML = `
        <div class="mc-panel" style="display:flex;flex-direction:column;gap:8px;">
          <strong style="color:var(--mc-yellow);font-size:12px;">Export Replay</strong>
          <button id="rs-export-png-zip" class="mc-btn mc-btn--sm mc-btn--green" type="button">Export PNG ZIP</button>
          <button id="rs-export-webm" class="mc-btn mc-btn--sm" type="button">Export WebM</button>
          <div style="font-size:10px;color:#c2c2c2;word-break:break-all;">
            Offline MP4/Audio stitch:<br/><code>${ffmpegCmd}</code>
          </div>
        </div>
      `;
    }

    // Bottom timeline scrubber with ruler, checkpoint markers & keyframe diamonds
    const cpMarkers = cps
      .map((cp) => {
        const pct = Math.max(0, Math.min(100, (cp.tick / total) * 100));
        return `<span class="mc-ruler-marker mc-ruler-marker--cp" style="left:${pct.toFixed(2)}%;" title="Checkpoint tick ${cp.tick}"></span>`;
      })
      .join("");
    const kfMarkers = kfs
      .map((kf) => {
        const pct = Math.max(0, Math.min(100, (kf.tick / total) * 100));
        return `<span class="mc-ruler-marker mc-ruler-marker--kf" style="left:${pct.toFixed(2)}%;" title="Keyframe tick ${kf.tick}"></span>`;
      })
      .join("");

    this.timelineHost.innerHTML = `
      <div class="mc-panel--hud" style="padding:8px 10px;display:flex;flex-direction:column;gap:6px;">
        <div id="rs-ruler" class="mc-ruler" aria-label="Replay timeline ruler">
          ${cpMarkers}
          ${kfMarkers}
        </div>
        <input id="rs-scrub" class="mc-slider" type="range" min="0" max="${total}" value="${c.currentTick}" />
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:space-between;">
          <div style="display:flex;align-items:center;gap:4px;">
            <button id="rs-prev" class="mc-btn mc-btn--sm" type="button">-1 Tick</button>
            <button id="rs-play" class="mc-btn mc-btn--sm mc-btn--green" type="button">${c.playing ? "Pause" : "Play"}</button>
            <button id="rs-next" class="mc-btn mc-btn--sm" type="button">+1 Tick</button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;">
            <label>Speed <select id="rs-speed" class="mc-select">
              ${[0.25, 0.5, 1, 2, 4].map((s) => `<option value="${s}" ${c.speed === s ? "selected" : ""}>${s}x</option>`).join("")}
            </select></label>
            <label>RD <select id="rs-rd" class="mc-select">
              ${([2, 4, 6] as const).map((r) => `<option value="${r}" ${c.renderDistance === r ? "selected" : ""}>${r}</option>`).join("")}
            </select></label>
            <label>Time <input id="rs-time" class="mc-input" type="number" min="0" max="24000" value="${c.dayTimeOverride ?? c.previewWorld?.dayTime ?? 6000}" style="width:68px"/></label>
            <label>Weather <select id="rs-weather" class="mc-select">
              ${["clear", "rain", "snow"].map((w) => `<option value="${w}" ${(c.weatherOverride ?? c.previewWorld?.weather ?? "clear") === w ? "selected" : ""}>${w}</option>`).join("")}
            </select></label>
          </div>
        </div>
      </div>
    `;

    // Wire events
    this.root.querySelector("#rs-btn-title")?.addEventListener("click", () => this.onNavigateMode?.("title"));
    this.root.querySelector("#rs-tab-kf")?.addEventListener("click", () => {
      this.activeSideTab = this.activeSideTab === "keyframes" ? "none" : "keyframes";
      this.renderControls();
    });
    this.root.querySelector("#rs-tab-export")?.addEventListener("click", () => {
      this.activeSideTab = this.activeSideTab === "export" ? "none" : "export";
      this.renderControls();
    });
    this.root.querySelector("#rs-play")?.addEventListener("click", () => {
      c.setPlaying(!c.playing);
      this.renderControls();
    });
    this.root.querySelector("#rs-prev")?.addEventListener("click", () => {
      c.stepFrame(-1);
      this.syncViewport();
      this.renderControls();
    });
    this.root.querySelector("#rs-next")?.addEventListener("click", () => {
      c.stepFrame(1);
      this.syncViewport();
      this.renderControls();
    });
    this.root.querySelector("#rs-speed")?.addEventListener("change", (e) => {
      c.setSpeed(Number((e.target as HTMLSelectElement).value));
    });
    this.root.querySelector("#rs-rd")?.addEventListener("change", (e) => {
      c.setRenderDistance(Number((e.target as HTMLSelectElement).value) as RenderDistance);
      this.syncViewport();
      this.renderControls();
    });
    this.root.querySelector("#rs-time")?.addEventListener("change", (e) => {
      c.dayTimeOverride = Number((e.target as HTMLInputElement).value);
      if (c.previewWorld) c.previewWorld.dayTime = c.dayTimeOverride;
      this.syncViewport();
    });
    this.root.querySelector("#rs-weather")?.addEventListener("change", (e) => {
      c.weatherOverride = (e.target as HTMLSelectElement).value as "clear" | "rain" | "snow";
      if (c.previewWorld) c.previewWorld.weather = c.weatherOverride;
      this.syncViewport();
    });
    this.root.querySelector("#rs-scrub")?.addEventListener("input", (e) => {
      c.scrubTo(Number((e.target as HTMLInputElement).value));
      this.syncViewport();
      this.renderControls();
    });
    this.root.querySelector("#rs-add-kf")?.addEventListener("click", () => {
      const p = c.previewWorld?.player;
      c.addCurrentCameraKeyframe(
        [p?.x ?? 0, (p?.y ?? 65) + 4, (p?.z ?? 0) + 8],
        [p?.x ?? 0, p?.y ?? 64, p?.z ?? 0],
      );
      this.syncViewport();
      this.renderControls();
    });
    this.root.querySelectorAll("[data-kf-jump]").forEach((el) => {
      el.addEventListener("click", () => {
        c.scrubTo(Number(el.getAttribute("data-kf-jump")));
        this.syncViewport();
        this.renderControls();
      });
    });
    this.root.querySelector("#rs-save-db")?.addEventListener("click", async () => {
      if (this.lastBytes) {
        await c.saveCurrentBytes(this.lastBytes);
        this.setStatus("Saved .zcrep replay to storage.");
      }
    });
    this.root.querySelector("#rs-load-db")?.addEventListener("click", async () => {
      const loaded = await c.loadFromStorage();
      if (loaded) {
        this.viewport.tracker.reset();
        this.syncViewport();
        this.renderControls();
        this.setStatus(`Loaded .zcrep replay (${loaded.header.totalTicks} ticks).`);
      }
    });
    this.root.querySelector("#rs-file")?.addEventListener("change", async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      this.loadBytes(new Uint8Array(await f.arrayBuffer()));
      this.setStatus(`Loaded ${f.name}.`);
    });
    this.root.querySelector("#rs-export-png-zip")?.addEventListener("click", () => {
      if (!c.archive) {
        this.setStatus("Load a .zcrep replay first before exporting PNG frames.");
        return;
      }
      const { zipBytes, frameCount } = c.exportPngSequenceZip(() => {
        this.syncViewport();
        return this.viewport.capturePngBytes();
      });
      const blob = new Blob([zipBytes as unknown as Uint8Array<ArrayBuffer>], {
        type: "application/zip",
      });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "zacraftntion-replay-png-frames.zip";
      a.click();
      this.setStatus(`Exported ${frameCount} PNG frames + replay-manifest.json (${zipBytes.byteLength} bytes).`);
    });
    this.root.querySelector("#rs-export-webm")?.addEventListener("click", async () => {
      const res = await c.exportWebmVideo(this.viewport.canvas, {
        fps: 20,
        renderTick: () => this.syncViewport(),
      });
      if (res.supported && res.blob) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(res.blob);
        a.download = "zacraftntion-replay.webm";
        a.click();
      }
      this.setStatus(res.message);
    });
  }

  start(): void {
    const loop = () => {
      if (this.controller.playing) {
        this.controller.advancePlayback();
        this.syncViewport();
        this.renderControls();
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  dispose(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.viewport.dispose();
    this.root.remove();
  }
}
