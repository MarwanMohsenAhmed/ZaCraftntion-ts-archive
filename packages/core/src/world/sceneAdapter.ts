// packages/core/src/world/sceneAdapter.ts
// SceneImportAdapter: isolates legacy v1 Scene JSON behind an adapter so
// golden fixtures and sample worlds load into the chunked world without
// infecting live game state.

import { createDefaultScene } from "../scene.js";
import type { Scene, SparseBlock } from "../types.js";
import { BlockRegistry, createDefaultBlockRegistry } from "./blockRegistry.js";
import {
  ChunkStore,
  SECTION_SIZE,
  WORLD_MIN_Y,
  SECTION_COUNT,
} from "./chunk.js";
import { ChunkLightEngine } from "./lighting.js";

export interface ImportedChunkWorld {
  readonly store: ChunkStore;
  readonly registry: BlockRegistry;
  readonly lighting: ChunkLightEngine;
  readonly blockCount: number;
}

/** Imports a v1 Scene into a fresh ChunkStore + BlockRegistry and lights all chunks. */
export function sceneToChunkWorld(
  scene: Scene,
  options: { registry?: BlockRegistry; minY?: number; sectionCount?: number; initLighting?: boolean } = {},
): ImportedChunkWorld {
  const registry = options.registry ?? createDefaultBlockRegistry();
  const store = new ChunkStore(
    options.minY ?? WORLD_MIN_Y,
    options.sectionCount ?? SECTION_COUNT,
  );
  const lighting = new ChunkLightEngine(store, registry);

  const palette = scene.world.palette;
  const paletteStateIds = new Uint16Array(palette.length);
  for (let i = 1; i < palette.length; i++) {
    const entry = palette[i];
    if (!entry) continue;
    paletteStateIds[i] = registry.register(entry.id, entry.props);
  }

  let blockCount = 0;
  for (const [bx, by, bz, palIdx] of scene.world.storage.blocks) {
    if (palIdx <= 0 || palIdx >= paletteStateIds.length) continue;
    const stateId = paletteStateIds[palIdx]!;
    if (stateId === 0) continue;
    store.setBlock(bx, by, bz, stateId, true);
    blockCount++;
  }

  if (options.initLighting !== false) {
    for (const col of store.columns.values()) {
      lighting.initializeChunk(col);
    }
    lighting.flush();
  }

  return { store, registry, lighting, blockCount };
}

/** Exports a bounded ChunkStore back to a sparse v1 Scene (for legacy tools/fixtures). */
export function chunkWorldToScene(
  store: ChunkStore,
  registry: BlockRegistry,
  meta?: { fps?: number; durationFrames?: number },
): Scene {
  const scene = createDefaultScene({
    fps: meta?.fps ?? 24,
    durationFrames: meta?.durationFrames ?? 120,
  });
  const paletteMap = new Map<number, number>();
  paletteMap.set(0, 0);
  const blocks: SparseBlock[] = [];

  for (const col of store.columns.values()) {
    const baseX = col.cx * SECTION_SIZE;
    const baseZ = col.cz * SECTION_SIZE;
    for (let sy = 0; sy < col.sectionCount; sy++) {
      const sec = col.sections[sy];
      if (!sec) continue;
      const baseWy = store.minY + sy * SECTION_SIZE;
      for (let ly = 0; ly < SECTION_SIZE; ly++) {
        const yOff = ly << 8;
        for (let lz = 0; lz < SECTION_SIZE; lz++) {
          const yzOff = yOff | (lz << 4);
          for (let lx = 0; lx < SECTION_SIZE; lx++) {
            const sid = sec.blocks[yzOff | lx]!;
            if (sid === 0) continue;
            let pIdx = paletteMap.get(sid);
            if (pIdx === undefined) {
              const entry = registry.getEntry(sid);
              if (!entry) continue;
              pIdx = scene.world.palette.length;
              scene.world.palette.push(
                entry.props ? { id: entry.id, props: { ...entry.props } } : { id: entry.id },
              );
              paletteMap.set(sid, pIdx);
            }
            blocks.push([baseX + lx, baseWy + ly, baseZ + lz, pIdx]);
          }
        }
      }
    }
  }

  scene.world.storage.blocks = blocks;
  return scene;
}
