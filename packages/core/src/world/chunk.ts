// packages/core/src/world/chunk.ts
// Chunk column & 16x16x16 section storage locked to FINAL-PLAN-V2:
// - World height: y = -64 .. 191 (256 blocks, 16 sections/column)
// - Voxel indexing: YZX layout idx = (y << 8) | (z << 4) | x
// - Runtime sections: flat Uint16Array(4096) with shared EMPTY_SECTION
// - Light storage: lazy 4-bit nibble Uint8Array(2048) + uniform sentinel 0..15
// - Heightmaps: Int16Array(256) motion & light
// - Cached cardinal neighbor pointers on ChunkColumn

export const SECTION_SIZE = 16;
export const SECTION_VOLUME = SECTION_SIZE * SECTION_SIZE * SECTION_SIZE; // 4096
export const SECTION_LIGHT_BYTES = SECTION_VOLUME / 2; // 2048
export const CHUNK_COLUMN_AREA = SECTION_SIZE * SECTION_SIZE; // 256

export const WORLD_MIN_Y = -64;
export const WORLD_MAX_Y = 191;
export const WORLD_HEIGHT = WORLD_MAX_Y - WORLD_MIN_Y + 1; // 256
export const SECTION_COUNT = WORLD_HEIGHT / SECTION_SIZE; // 16

export const DIRTY_NONE = 0;
export const DIRTY_SAVE = 1 << 0;
export const DIRTY_MESH = 1 << 1;

export type ChunkLifecycle =
  | "UNLOADED"
  | "GENERATING"
  | "DECORATING"
  | "LIGHT_PENDING"
  | "LIT"
  | "ACTIVE"
  | "UNLOADING";

export interface BlockEntityBase {
  kind: string;
  data: Record<string, unknown>;
}

/** YZX local index inside a 16x16x16 section. */
export function localIndex(lx: number, ly: number, lz: number): number {
  return ((ly & 15) << 8) | ((lz & 15) << 4) | (lx & 15);
}

/** Column-local 2D index for heightmaps and biomes. */
export function columnIndex2D(lx: number, lz: number): number {
  return ((lz & 15) << 4) | (lx & 15);
}

/** Converts world Y coordinate to section index (0..sectionCount-1). */
export function worldYToSectionIndex(wy: number, minY = WORLD_MIN_Y): number {
  return Math.floor((wy - minY) / SECTION_SIZE);
}

/** Converts world X or Z to chunk coordinate. */
export function worldToChunkCoord(w: number): number {
  return Math.floor(w / SECTION_SIZE);
}

/** Converts world X, Y, or Z to local coordinate in 0..15. */
export function worldToLocalCoord(w: number): number {
  return w & 15;
}

/** Packs chunk coordinates into a numeric key safe for |cx|, |cz| < 2^20. */
export function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export function getNibble(arr: Uint8Array, idx: number): number {
  const byte = arr[idx >>> 1]!;
  return (idx & 1) === 0 ? byte & 0x0f : (byte >>> 4) & 0x0f;
}

export function setNibble(arr: Uint8Array, idx: number, value: number): void {
  const byteIdx = idx >>> 1;
  const v = value & 0x0f;
  const prev = arr[byteIdx]!;
  arr[byteIdx] = (idx & 1) === 0 ? (prev & 0xf0) | v : (prev & 0x0f) | (v << 4);
}

/**
 * A single 16x16x16 section in YZX layout.
 * Non-empty sections allocate flat Uint16Array(4096) for zero bit-unpacking overhead.
 * Sky and block light nibble arrays allocate lazily only when non-uniform.
 */
export class ChunkSection {
  readonly blocks: Uint16Array;
  nonAirCount = 0;

  skyLight: Uint8Array | null = null;
  uniformSky = 0;

  blockLight: Uint8Array | null = null;
  uniformBlock = 0;

  meshVersion = 0;

  constructor(uniformSky = 15, uniformBlock = 0) {
    this.blocks = new Uint16Array(SECTION_VOLUME);
    this.uniformSky = uniformSky & 0x0f;
    this.uniformBlock = uniformBlock & 0x0f;
  }

  getBlock(lx: number, ly: number, lz: number): number {
    return this.blocks[localIndex(lx, ly, lz)]!;
  }

  setBlockByIndex(idx: number, stateId: number): number {
    const prev = this.blocks[idx]!;
    if (prev === stateId) return prev;
    if (prev === 0 && stateId !== 0) this.nonAirCount++;
    else if (prev !== 0 && stateId === 0) this.nonAirCount--;
    this.blocks[idx] = stateId;
    this.meshVersion++;
    return prev;
  }

  getSkyLightByIndex(idx: number): number {
    if (this.skyLight === null) return this.uniformSky;
    return getNibble(this.skyLight, idx);
  }

  setSkyLightByIndex(idx: number, value: number): boolean {
    const v = value & 0x0f;
    if (this.skyLight === null) {
      if (this.uniformSky === v) return false;
      this.skyLight = new Uint8Array(SECTION_LIGHT_BYTES);
      const fill = this.uniformSky | (this.uniformSky << 4);
      this.skyLight.fill(fill);
    }
    const prev = getNibble(this.skyLight, idx);
    if (prev === v) return false;
    setNibble(this.skyLight, idx, v);
    this.meshVersion++;
    return true;
  }

  fillUniformSky(value: number): void {
    const v = value & 0x0f;
    this.uniformSky = v;
    this.skyLight = null;
    this.meshVersion++;
  }

  getBlockLightByIndex(idx: number): number {
    if (this.blockLight === null) return this.uniformBlock;
    return getNibble(this.blockLight, idx);
  }

  setBlockLightByIndex(idx: number, value: number): boolean {
    const v = value & 0x0f;
    if (this.blockLight === null) {
      if (this.uniformBlock === v) return false;
      this.blockLight = new Uint8Array(SECTION_LIGHT_BYTES);
      const fill = this.uniformBlock | (this.uniformBlock << 4);
      this.blockLight.fill(fill);
    }
    const prev = getNibble(this.blockLight, idx);
    if (prev === v) return false;
    setNibble(this.blockLight, idx, v);
    this.meshVersion++;
    return true;
  }

  fillUniformBlock(value: number): void {
    const v = value & 0x0f;
    this.uniformBlock = v;
    this.blockLight = null;
    this.meshVersion++;
  }

  isEmpty(): boolean {
    return this.nonAirCount === 0;
  }

  /** Collapses uniform light arrays back to 1-byte sentinels to save RAM. */
  compactLight(): void {
    if (this.skyLight !== null) {
      const first = this.skyLight[0]!;
      if ((first & 0x0f) === (first >>> 4)) {
        let uniform = true;
        for (let i = 1; i < SECTION_LIGHT_BYTES; i++) {
          if (this.skyLight[i] !== first) {
            uniform = false;
            break;
          }
        }
        if (uniform) {
          this.uniformSky = first & 0x0f;
          this.skyLight = null;
        }
      }
    }
    if (this.blockLight !== null) {
      const first = this.blockLight[0]!;
      if ((first & 0x0f) === (first >>> 4)) {
        let uniform = true;
        for (let i = 1; i < SECTION_LIGHT_BYTES; i++) {
          if (this.blockLight[i] !== first) {
            uniform = false;
            break;
          }
        }
        if (uniform) {
          this.uniformBlock = first & 0x0f;
          this.blockLight = null;
        }
      }
    }
  }
}

/** Shared immutable empty section sentinel descriptor. */
export const EMPTY_SECTION_BLOCKS: Readonly<Uint16Array> = new Uint16Array(SECTION_VOLUME);

/**
 * A 16x256x16 chunk column at (cx, cz).
 */
export class ChunkColumn {
  readonly cx: number;
  readonly cz: number;
  readonly minY: number;
  readonly sectionCount: number;

  /** Null entries represent shared EMPTY_SECTION (all air). */
  readonly sections: (ChunkSection | null)[];
  /** Tracks uniform sky light for empty sections (0..15). */
  readonly emptySkyLight: Uint8Array;
  /** Tracks uniform block light for empty sections (0..15). */
  readonly emptyBlockLight: Uint8Array;
  /** Tracks allocated nibble arrays for empty (all-air) sections that hold non-uniform light. */
  readonly emptySkyArrays: (Uint8Array | null)[];
  readonly emptyBlockArrays: (Uint8Array | null)[];
  readonly meshVersions: Uint32Array;

  readonly heightmapMotion: Int16Array;
  readonly heightmapLight: Int16Array;
  readonly biomes: Uint8Array;
  readonly blockEntities = new Map<number, BlockEntityBase>();

  north: ChunkColumn | null = null; // cz - 1
  south: ChunkColumn | null = null; // cz + 1
  east: ChunkColumn | null = null; // cx + 1
  west: ChunkColumn | null = null; // cx - 1

  lifecycle: ChunkLifecycle = "LIGHT_PENDING";
  dirtyFlags = DIRTY_NONE;

  /** Packed world coordinates queued when a neighbor propagated light before this chunk was lit. */
  pendingBorderLight: number[] = [];

  constructor(cx: number, cz: number, minY = WORLD_MIN_Y, sectionCount = SECTION_COUNT) {
    this.cx = cx | 0;
    this.cz = cz | 0;
    this.minY = minY;
    this.sectionCount = sectionCount;

    this.sections = new Array<ChunkSection | null>(sectionCount).fill(null);
    this.emptySkyLight = new Uint8Array(sectionCount);
    this.emptySkyLight.fill(15);
    this.emptyBlockLight = new Uint8Array(sectionCount);
    this.emptySkyArrays = new Array<Uint8Array | null>(sectionCount).fill(null);
    this.emptyBlockArrays = new Array<Uint8Array | null>(sectionCount).fill(null);
    this.meshVersions = new Uint32Array(sectionCount);

    this.heightmapMotion = new Int16Array(CHUNK_COLUMN_AREA);
    this.heightmapMotion.fill(minY - 1);
    this.heightmapLight = new Int16Array(CHUNK_COLUMN_AREA);
    this.heightmapLight.fill(minY - 1);
    this.biomes = new Uint8Array(CHUNK_COLUMN_AREA);
  }

  getBlock(lx: number, wy: number, lz: number): number {
    const sy = Math.floor((wy - this.minY) / SECTION_SIZE);
    if (sy < 0 || sy >= this.sectionCount) return 0;
    const sec = this.sections[sy];
    if (sec === null || sec === undefined) return 0;
    return sec.blocks[localIndex(lx, wy - this.minY - sy * SECTION_SIZE, lz)]!;
  }

  getOrCreateSection(sy: number): ChunkSection {
    let sec = this.sections[sy];
    if (sec === null || sec === undefined) {
      sec = new ChunkSection(this.emptySkyLight[sy]!, this.emptyBlockLight[sy]!);
      if (this.emptySkyArrays[sy] !== null) {
        sec.skyLight = this.emptySkyArrays[sy]!;
        this.emptySkyArrays[sy] = null;
      }
      if (this.emptyBlockArrays[sy] !== null) {
        sec.blockLight = this.emptyBlockArrays[sy]!;
        this.emptyBlockArrays[sy] = null;
      }
      sec.meshVersion = this.meshVersions[sy]!;
      this.sections[sy] = sec;
    }
    return sec;
  }

  setBlockLocal(lx: number, wy: number, lz: number, stateId: number): number {
    const sy = Math.floor((wy - this.minY) / SECTION_SIZE);
    if (sy < 0 || sy >= this.sectionCount) return 0;
    const ly = wy - this.minY - sy * SECTION_SIZE;
    const idx = localIndex(lx, ly, lz);

    const existing = this.sections[sy];
    if ((existing === null || existing === undefined) && stateId === 0) {
      return 0;
    }
    const sec = this.getOrCreateSection(sy);
    const prev = sec.setBlockByIndex(idx, stateId);
    if (prev !== stateId) {
      this.meshVersions[sy] = sec.meshVersion;
      this.dirtyFlags |= DIRTY_SAVE | DIRTY_MESH;
      if (sec.isEmpty()) {
        // Preserve light arrays on collapse so neighboring light doesn't vanish
        this.emptySkyLight[sy] = sec.uniformSky;
        this.emptyBlockLight[sy] = sec.uniformBlock;
        this.emptySkyArrays[sy] = sec.skyLight;
        this.emptyBlockArrays[sy] = sec.blockLight;
        this.sections[sy] = null;
      }
    }
    return prev;
  }

  getSkyLight(lx: number, wy: number, lz: number): number {
    const sy = Math.floor((wy - this.minY) / SECTION_SIZE);
    if (sy < 0) return 0;
    if (sy >= this.sectionCount) return 15;
    const sec = this.sections[sy];
    const ly = wy - this.minY - sy * SECTION_SIZE;
    const idx = localIndex(lx, ly, lz);
    if (sec !== null && sec !== undefined) {
      return sec.getSkyLightByIndex(idx);
    }
    const arr = this.emptySkyArrays[sy];
    if (arr !== null && arr !== undefined) {
      return getNibble(arr, idx);
    }
    return this.emptySkyLight[sy]!;
  }

  setSkyLight(lx: number, wy: number, lz: number, value: number): boolean {
    const sy = Math.floor((wy - this.minY) / SECTION_SIZE);
    if (sy < 0 || sy >= this.sectionCount) return false;
    const ly = wy - this.minY - sy * SECTION_SIZE;
    const idx = localIndex(lx, ly, lz);
    const v = value & 0x0f;

    const sec = this.sections[sy];
    if (sec !== null && sec !== undefined) {
      if (sec.setSkyLightByIndex(idx, v)) {
        this.meshVersions[sy] = sec.meshVersion;
        this.dirtyFlags |= DIRTY_MESH;
        return true;
      }
      return false;
    }

    let arr = this.emptySkyArrays[sy] ?? null;
    if (arr === null) {
      const uniform = this.emptySkyLight[sy]!;
      if (uniform === v) return false;
      arr = new Uint8Array(SECTION_LIGHT_BYTES);
      arr.fill(uniform | (uniform << 4));
      this.emptySkyArrays[sy] = arr;
    }
    const prev = getNibble(arr, idx);
    if (prev === v) return false;
    setNibble(arr, idx, v);
    this.meshVersions[sy] = (this.meshVersions[sy]! + 1) >>> 0;
    this.dirtyFlags |= DIRTY_MESH;
    return true;
  }

  getBlockLight(lx: number, wy: number, lz: number): number {
    const sy = Math.floor((wy - this.minY) / SECTION_SIZE);
    if (sy < 0 || sy >= this.sectionCount) return 0;
    const sec = this.sections[sy];
    const ly = wy - this.minY - sy * SECTION_SIZE;
    const idx = localIndex(lx, ly, lz);
    if (sec !== null && sec !== undefined) {
      return sec.getBlockLightByIndex(idx);
    }
    const arr = this.emptyBlockArrays[sy];
    if (arr !== null && arr !== undefined) {
      return getNibble(arr, idx);
    }
    return this.emptyBlockLight[sy]!;
  }

  setBlockLight(lx: number, wy: number, lz: number, value: number): boolean {
    const sy = Math.floor((wy - this.minY) / SECTION_SIZE);
    if (sy < 0 || sy >= this.sectionCount) return false;
    const ly = wy - this.minY - sy * SECTION_SIZE;
    const idx = localIndex(lx, ly, lz);
    const v = value & 0x0f;

    const sec = this.sections[sy];
    if (sec !== null && sec !== undefined) {
      if (sec.setBlockLightByIndex(idx, v)) {
        this.meshVersions[sy] = sec.meshVersion;
        this.dirtyFlags |= DIRTY_MESH;
        return true;
      }
      return false;
    }

    let arr = this.emptyBlockArrays[sy] ?? null;
    if (arr === null) {
      const uniform = this.emptyBlockLight[sy]!;
      if (uniform === v) return false;
      arr = new Uint8Array(SECTION_LIGHT_BYTES);
      arr.fill(uniform | (uniform << 4));
      this.emptyBlockArrays[sy] = arr;
    }
    const prev = getNibble(arr, idx);
    if (prev === v) return false;
    setNibble(arr, idx, v);
    this.meshVersions[sy] = (this.meshVersions[sy]! + 1) >>> 0;
    this.dirtyFlags |= DIRTY_MESH;
    return true;
  }

  bumpSectionMeshVersion(sy: number): void {
    if (sy < 0 || sy >= this.sectionCount) return;
    const next = (this.meshVersions[sy]! + 1) >>> 0;
    this.meshVersions[sy] = next;
    const sec = this.sections[sy];
    if (sec !== null && sec !== undefined) {
      sec.meshVersion = next;
    }
    this.dirtyFlags |= DIRTY_MESH;
  }

  /** Recomputes light & motion heightmaps for a single column (lx, lz). */
  recomputeHeightmapColumn(
    lx: number,
    lz: number,
    isLightOccluding: (stateId: number) => boolean,
    isMotionBlocking: (stateId: number) => boolean,
  ): void {
    const colIdx = columnIndex2D(lx, lz);
    let lightY = this.minY - 1;
    let motionY = this.minY - 1;

    for (let sy = this.sectionCount - 1; sy >= 0; sy--) {
      const sec = this.sections[sy];
      if (sec === null || sec === undefined) continue;
      const baseWy = this.minY + sy * SECTION_SIZE;
      for (let ly = SECTION_SIZE - 1; ly >= 0; ly--) {
        const state = sec.blocks[localIndex(lx, ly, lz)]!;
        if (state === 0) continue;
        const wy = baseWy + ly;
        if (motionY < this.minY && isMotionBlocking(state)) {
          motionY = wy;
        }
        if (lightY < this.minY && isLightOccluding(state)) {
          lightY = wy;
        }
        if (lightY >= this.minY && motionY >= this.minY) {
          this.heightmapLight[colIdx] = lightY;
          this.heightmapMotion[colIdx] = motionY;
          return;
        }
      }
    }

    this.heightmapLight[colIdx] = lightY;
    this.heightmapMotion[colIdx] = motionY;
  }
}

/**
 * Self-contained 18x18x18 snapshot handed to a meshing worker.
 * Zero shared mutable memory with the main thread.
 */
export interface SectionMeshInput {
  readonly cx: number;
  readonly cz: number;
  readonly sy: number;
  readonly minY: number;
  readonly meshVersion: number;
  /** Padded 18x18x18 block state IDs in YZX layout: ((y+1)*324) + ((z+1)*18) + (x+1). */
  readonly blocks: Uint16Array;
  /** Padded 18x18x18 sky light values (0..15). */
  readonly skyLight: Uint8Array;
  /** Padded 18x18x18 block light values (0..15). */
  readonly blockLight: Uint8Array;
  /** Padded 18x18 biome IDs: ((z+1)*18) + (x+1). */
  readonly biomes: Uint8Array;
}

export const PADDED_SIZE = SECTION_SIZE + 2; // 18
export const PADDED_SLICE = PADDED_SIZE * PADDED_SIZE; // 324
export const PADDED_VOLUME = PADDED_SIZE * PADDED_SIZE * PADDED_SIZE; // 5832

export function paddedIndex(px: number, py: number, pz: number): number {
  return py * PADDED_SLICE + pz * PADDED_SIZE + px;
}

export interface ChunkEditEvent {
  readonly wx: number;
  readonly wy: number;
  readonly wz: number;
  readonly oldStateId: number;
  readonly newStateId: number;
}

/**
 * Owns all loaded ChunkColumns and maintains cardinal neighbor links.
 */
export class ChunkStore {
  readonly minY: number;
  readonly maxY: number;
  readonly sectionCount: number;
  readonly columns = new Map<string, ChunkColumn>();

  constructor(minY = WORLD_MIN_Y, sectionCount = SECTION_COUNT) {
    this.minY = minY;
    this.sectionCount = sectionCount;
    this.maxY = minY + sectionCount * SECTION_SIZE - 1;
  }

  deleteChunk(cx: number, cz: number): boolean {
    return this.columns.delete(chunkKey(cx, cz));
  }

  getChunk(cx: number, cz: number): ChunkColumn | undefined {
    return this.columns.get(chunkKey(cx, cz));
  }

  getOrCreateChunk(cx: number, cz: number): ChunkColumn {
    const key = chunkKey(cx, cz);
    let col = this.columns.get(key);
    if (col !== undefined) return col;

    col = new ChunkColumn(cx, cz, this.minY, this.sectionCount);
    this.columns.set(key, col);
    this.linkNeighbors(col);
    return col;
  }

  removeChunk(cx: number, cz: number): ChunkColumn | undefined {
    const key = chunkKey(cx, cz);
    const col = this.columns.get(key);
    if (col === undefined) return undefined;
    this.unlinkNeighbors(col);
    this.columns.delete(key);
    col.lifecycle = "UNLOADED";
    return col;
  }

  private linkNeighbors(col: ChunkColumn): void {
    const n = this.getChunk(col.cx, col.cz - 1);
    const s = this.getChunk(col.cx, col.cz + 1);
    const e = this.getChunk(col.cx + 1, col.cz);
    const w = this.getChunk(col.cx - 1, col.cz);
    if (n) {
      col.north = n;
      n.south = col;
    }
    if (s) {
      col.south = s;
      s.north = col;
    }
    if (e) {
      col.east = e;
      e.west = col;
    }
    if (w) {
      col.west = w;
      w.east = col;
    }
  }

  private unlinkNeighbors(col: ChunkColumn): void {
    if (col.north) {
      col.north.south = null;
      col.north = null;
    }
    if (col.south) {
      col.south.north = null;
      col.south = null;
    }
    if (col.east) {
      col.east.west = null;
      col.east = null;
    }
    if (col.west) {
      col.west.east = null;
      col.west = null;
    }
  }

  getBlock(wx: number, wy: number, wz: number): number {
    if (wy < this.minY || wy > this.maxY) return 0;
    const col = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (col === undefined) return 0;
    return col.getBlock(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  setBlock(wx: number, wy: number, wz: number, stateId: number, autoCreate = true): ChunkEditEvent | null {
    if (wy < this.minY || wy > this.maxY) return null;
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const col = autoCreate ? this.getOrCreateChunk(cx, cz) : this.getChunk(cx, cz);
    if (col === undefined) return null;
    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);
    const oldStateId = col.setBlockLocal(lx, wy, lz, stateId);
    if (oldStateId === stateId) return null;

    // Mark neighbor section mesh dirty when editing on a border
    const sy = Math.floor((wy - this.minY) / SECTION_SIZE);
    const ly = wy - this.minY - sy * SECTION_SIZE;
    if (lx === 0 && col.west) col.west.bumpSectionMeshVersion(sy);
    if (lx === 15 && col.east) col.east.bumpSectionMeshVersion(sy);
    if (lz === 0 && col.north) col.north.bumpSectionMeshVersion(sy);
    if (lz === 15 && col.south) col.south.bumpSectionMeshVersion(sy);
    if (ly === 0 && sy > 0) col.bumpSectionMeshVersion(sy - 1);
    if (ly === 15 && sy + 1 < this.sectionCount) col.bumpSectionMeshVersion(sy + 1);

    return { wx: wx | 0, wy: wy | 0, wz: wz | 0, oldStateId, newStateId: stateId };
  }

  getSkyLight(wx: number, wy: number, wz: number): number {
    if (wy > this.maxY) return 15;
    if (wy < this.minY) return 0;
    const col = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (col === undefined) return 15;
    return col.getSkyLight(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  setSkyLight(wx: number, wy: number, wz: number, value: number): boolean {
    if (wy < this.minY || wy > this.maxY) return false;
    const col = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (col === undefined) return false;
    return col.setSkyLight(worldToLocalCoord(wx), wy, worldToLocalCoord(wz), value);
  }

  getBlockLight(wx: number, wy: number, wz: number): number {
    if (wy < this.minY || wy > this.maxY) return 0;
    const col = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (col === undefined) return 0;
    return col.getBlockLight(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  setBlockLight(wx: number, wy: number, wz: number, value: number): boolean {
    if (wy < this.minY || wy > this.maxY) return false;
    const col = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (col === undefined) return false;
    return col.setBlockLight(worldToLocalCoord(wx), wy, worldToLocalCoord(wz), value);
  }

  /** Builds a transferable 18x18x18 snapshot for meshing worker consumption. */
  buildSectionMeshInput(cx: number, cz: number, sy: number): SectionMeshInput | null {
    const col = this.getChunk(cx, cz);
    if (col === undefined || sy < 0 || sy >= this.sectionCount) return null;
    const sec = col.sections[sy];
    if (sec === null || sec === undefined || sec.isEmpty()) return null;

    const blocks = new Uint16Array(PADDED_VOLUME);
    const skyLight = new Uint8Array(PADDED_VOLUME);
    const blockLight = new Uint8Array(PADDED_VOLUME);
    const biomes = new Uint8Array(PADDED_SLICE);

    const baseX = cx * SECTION_SIZE;
    const baseY = this.minY + sy * SECTION_SIZE;
    const baseZ = cz * SECTION_SIZE;

    for (let pz = 0; pz < PADDED_SIZE; pz++) {
      const wz = baseZ + pz - 1;
      for (let px = 0; px < PADDED_SIZE; px++) {
        const wx = baseX + px - 1;
        const nCol = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
        const lx = worldToLocalCoord(wx);
        const lz = worldToLocalCoord(wz);
        biomes[pz * PADDED_SIZE + px] = nCol ? nCol.biomes[columnIndex2D(lx, lz)]! : 0;

        for (let py = 0; py < PADDED_SIZE; py++) {
          const wy = baseY + py - 1;
          const pIdx = paddedIndex(px, py, pz);
          if (wy < this.minY || wy > this.maxY) {
            blocks[pIdx] = 0;
            skyLight[pIdx] = wy > this.maxY ? 15 : 0;
            blockLight[pIdx] = 0;
            continue;
          }
          if (nCol === undefined) {
            blocks[pIdx] = 0;
            skyLight[pIdx] = 15;
            blockLight[pIdx] = 0;
            continue;
          }
          blocks[pIdx] = nCol.getBlock(lx, wy, lz);
          skyLight[pIdx] = nCol.getSkyLight(lx, wy, lz);
          blockLight[pIdx] = nCol.getBlockLight(lx, wy, lz);
        }
      }
    }

    return {
      cx,
      cz,
      sy,
      minY: this.minY,
      meshVersion: col.meshVersions[sy]!,
      blocks,
      skyLight,
      blockLight,
      biomes,
    };
  }
}
