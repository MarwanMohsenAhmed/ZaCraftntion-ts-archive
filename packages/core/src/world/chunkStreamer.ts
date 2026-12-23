// packages/core/src/world/chunkStreamer.ts
// Budgeted chunk streaming lifecycle manager (UNLOADED -> GENERATED -> LIT -> ACTIVE -> UNLOADING).
// Supports render distances 2 | 4 | 6 and preserves dirty player-modified chunks.

import type { BlockRegistry } from "./blockRegistry.js";
import { ChunkStore, chunkKey, worldToChunkCoord } from "./chunk.js";
import type { ChunkLightEngine } from "./lighting.js";
import { generateChunk } from "./terrainGen.js";

export type RenderDistance = 2 | 4 | 6;

export interface StreamUpdateResult {
  readonly loaded: string[];
  readonly unloaded: string[];
  readonly activeCount: number;
}

export class ChunkStreamer {
  renderDistance: RenderDistance;
  maxGenPerTick: number;
  maxUnloadPerTick: number;
  private readonly modifiedChunks = new Set<string>();

  constructor(
    private readonly store: ChunkStore,
    private readonly registry: BlockRegistry,
    private readonly lighting: ChunkLightEngine,
    private readonly seed: number,
    options: {
      renderDistance?: RenderDistance;
      maxGenPerTick?: number;
      maxUnloadPerTick?: number;
    } = {},
  ) {
    this.renderDistance = options.renderDistance ?? 4;
    this.maxGenPerTick = options.maxGenPerTick ?? 2;
    this.maxUnloadPerTick = options.maxUnloadPerTick ?? 4;
  }

  setRenderDistance(rd: RenderDistance): void {
    this.renderDistance = rd;
  }

  markModified(cx: number, cz: number): void {
    this.modifiedChunks.add(chunkKey(cx, cz));
  }

  isModified(cx: number, cz: number): boolean {
    return this.modifiedChunks.has(chunkKey(cx, cz));
  }

  /** Streams chunks around player position within configured budgets. */
  update(playerX: number, playerZ: number): StreamUpdateResult {
    const pcx = worldToChunkCoord(Math.floor(playerX));
    const pcz = worldToChunkCoord(Math.floor(playerZ));
    const rd = this.renderDistance;

    // 1. Collect missing chunks inside render distance square, sorted nearest-first
    const missing: Array<{ cx: number; cz: number; dist2: number }> = [];
    for (let dz = -rd; dz <= rd; dz++) {
      for (let dx = -rd; dx <= rd; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (!this.store.getChunk(cx, cz)) {
          missing.push({ cx, cz, dist2: dx * dx + dz * dz });
        }
      }
    }
    missing.sort((a, b) => a.dist2 - b.dist2);

    const loaded: string[] = [];
    const genCount = Math.min(this.maxGenPerTick, missing.length);
    for (let i = 0; i < genCount; i++) {
      const m = missing[i]!;
      const col = generateChunk(this.store, this.registry, this.seed, m.cx, m.cz);
      this.lighting.initializeChunk(col);
      col.lifecycle = "ACTIVE";
      loaded.push(chunkKey(m.cx, m.cz));
    }

    // 2. Unload unmodified chunks beyond renderDistance + 1 hysteresis band
    const unloadRadius = rd + 1;
    const unloaded: string[] = [];
    for (const col of [...this.store.columns.values()]) {
      if (unloaded.length >= this.maxUnloadPerTick) break;
      const dist = Math.max(Math.abs(col.cx - pcx), Math.abs(col.cz - pcz));
      const key = chunkKey(col.cx, col.cz);
      if (dist > unloadRadius && !this.modifiedChunks.has(key)) {
        col.lifecycle = "UNLOADING";
        this.store.deleteChunk(col.cx, col.cz);
        unloaded.push(key);
      }
    }

    return { loaded, unloaded, activeCount: this.store.columns.size };
  }
}
