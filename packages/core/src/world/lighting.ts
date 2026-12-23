// packages/core/src/world/lighting.ts
// Zero-GC dual-queue incremental sky & block light propagation engine.
// Uses pre-allocated Int32Array ring buffers, directional face occlusion masks
// (slabs/stairs), and heightmap vertical sky-light fast-paths.
// Pure TypeScript, zero DOM/Three.js/Node dependencies.

import {
  BlockRegistry,
  FACE_NX,
  FACE_NY,
  FACE_NZ,
  FACE_PX,
  FACE_PY,
  FACE_PZ,
} from "./blockRegistry.js";
import {
  ChunkColumn,
  ChunkStore,
  SECTION_SIZE,
  columnIndex2D,
  worldToChunkCoord,
  worldToLocalCoord,
} from "./chunk.js";

// Neighbor directions: +X, -X, +Y, -Y, +Z, -Z
const DX = [1, -1, 0, 0, 0, 0] as const;
const DY = [0, 0, 1, -1, 0, 0] as const;
const DZ = [0, 0, 0, 0, 1, -1] as const;
const FROM_FACE = [FACE_PX, FACE_NX, FACE_PY, FACE_NY, FACE_PZ, FACE_NZ] as const;
const TO_FACE = [FACE_NX, FACE_PX, FACE_NY, FACE_PY, FACE_NZ, FACE_PZ] as const;

const DEFAULT_QUEUE_CAPACITY = 16384; // must be power of two

class Int32RingQueue {
  private buf: Int32Array;
  private mask: number;
  private head = 0;
  private tail = 0;

  constructor(capacity = DEFAULT_QUEUE_CAPACITY) {
    this.buf = new Int32Array(capacity);
    this.mask = capacity - 1;
  }

  get size(): number {
    return (this.tail - this.head + this.buf.length) & this.mask;
  }

  isEmpty(): boolean {
    return this.head === this.tail;
  }

  push4(x: number, y: number, z: number, v: number): void {
    const nextSize = this.size + 4;
    if (nextSize >= this.buf.length - 4) {
      this.grow();
    }
    this.buf[this.tail] = x | 0;
    this.tail = (this.tail + 1) & this.mask;
    this.buf[this.tail] = y | 0;
    this.tail = (this.tail + 1) & this.mask;
    this.buf[this.tail] = z | 0;
    this.tail = (this.tail + 1) & this.mask;
    this.buf[this.tail] = v | 0;
    this.tail = (this.tail + 1) & this.mask;
  }

  pop(): number {
    const v = this.buf[this.head]!;
    this.head = (this.head + 1) & this.mask;
    return v;
  }

  clear(): void {
    this.head = 0;
    this.tail = 0;
  }

  private grow(): void {
    const oldLen = this.buf.length;
    const newBuf = new Int32Array(oldLen * 2);
    let idx = 0;
    while (this.head !== this.tail) {
      newBuf[idx++] = this.buf[this.head]!;
      this.head = (this.head + 1) & this.mask;
    }
    this.buf = newBuf;
    this.mask = newBuf.length - 1;
    this.head = 0;
    this.tail = idx;
  }
}

export interface LightFlushStats {
  visitedBlockAdd: number;
  visitedBlockRemove: number;
  visitedSkyAdd: number;
  visitedSkyRemove: number;
  remaining: number;
}

/**
 * Incremental sky & block light engine bound to a ChunkStore and BlockRegistry.
 */
export class ChunkLightEngine {
  private readonly store: ChunkStore;
  private readonly registry: BlockRegistry;

  private readonly blockAddQueue = new Int32RingQueue();
  private readonly blockRemoveQueue = new Int32RingQueue();
  private readonly skyAddQueue = new Int32RingQueue();
  private readonly skyRemoveQueue = new Int32RingQueue();

  constructor(store: ChunkStore, registry: BlockRegistry) {
    this.store = store;
    this.registry = registry;
  }

  private isFaceBlocked(fromState: number, toState: number, dir: number): boolean {
    const fromMask = this.registry.stateLightFaceMask[fromState] ?? 0;
    if ((fromMask & FROM_FACE[dir]!) !== 0) return true;
    const toMask = this.registry.stateLightFaceMask[toState] ?? 0;
    if ((toMask & TO_FACE[dir]!) !== 0) return true;
    return false;
  }

  /**
   * Initializes full sky heightmap, direct sky light (with 0-attenuation
   * vertical fast-path above heightmapLight), and block emitters for a chunk column.
   */
  initializeChunk(col: ChunkColumn): void {
    const baseX = col.cx * SECTION_SIZE;
    const baseZ = col.cz * SECTION_SIZE;
    const minY = this.store.minY;
    const maxY = this.store.maxY;

    // 1a. Recompute all heightmaps first so neighbor spill checks see accurate heights
    for (let lz = 0; lz < SECTION_SIZE; lz++) {
      for (let lx = 0; lx < SECTION_SIZE; lx++) {
        col.recomputeHeightmapColumn(
          lx,
          lz,
          (sid) => this.registry.isLightOccluding(sid),
          (sid) => this.registry.isMotionBlocking(sid),
        );
      }
    }

    // 1b. Seed direct sky columns and horizontal side-spill
    for (let lz = 0; lz < SECTION_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let lx = 0; lx < SECTION_SIZE; lx++) {
        const wx = baseX + lx;
        const hLight = col.heightmapLight[columnIndex2D(lx, lz)]!;
        let sky = 15;
        for (let wy = maxY; wy >= minY; wy--) {
          const sid = col.getBlock(lx, wy, lz);
          if (wy > hLight) {
            // Fast-path: unobstructed open sky above highest occluding block
            col.setSkyLight(lx, wy, lz, 15);
            continue;
          }
          const opacity = this.registry.stateOpacity[sid] ?? 0;
          if (opacity >= 15) {
            col.setSkyLight(lx, wy, lz, 0);
            sky = 0;
          } else if (opacity > 0) {
            sky = sky > opacity ? sky - opacity : 0;
            col.setSkyLight(lx, wy, lz, sky);
            if (sky > 0) this.skyAddQueue.push4(wx, wy, wz, sky);
          } else {
            col.setSkyLight(lx, wy, lz, sky);
            if (sky > 0) this.skyAddQueue.push4(wx, wy, wz, sky);
          }
        }
        // Seed side-spill from open sky just above heightmapLight
        if (hLight >= minY && hLight < maxY) {
          this.skyAddQueue.push4(wx, hLight + 1, wz, 15);
        }
        // Seed open-sky voxels adjacent to shadowed regions inside the same chunk
        let maxNeighborH = minY - 1;
        for (let d = 0; d < 4; d++) {
          const nlx = lx + DX[d === 2 ? 4 : d === 3 ? 5 : d]!;
          const nlz = lz + DZ[d === 2 ? 4 : d === 3 ? 5 : d]!;
          if (nlx < 0 || nlx >= SECTION_SIZE || nlz < 0 || nlz >= SECTION_SIZE) continue;
          const nh = col.heightmapLight[columnIndex2D(nlx, nlz)]!;
          if (nh > maxNeighborH) maxNeighborH = nh;
        }
        if (maxNeighborH > hLight) {
          const startY = Math.max(minY, hLight + 1);
          const endY = Math.min(maxY, maxNeighborH);
          for (let wy = startY; wy <= endY; wy++) {
            this.skyAddQueue.push4(wx, wy, wz, 15);
          }
        }
      }
    }

    // 2. Seed block emitters in non-empty sections
    for (let sy = 0; sy < col.sectionCount; sy++) {
      const sec = col.sections[sy];
      if (sec === null || sec === undefined) continue;
      const baseWy = minY + sy * SECTION_SIZE;
      for (let ly = 0; ly < SECTION_SIZE; ly++) {
        const wy = baseWy + ly;
        const yOff = ly << 8;
        for (let lz = 0; lz < SECTION_SIZE; lz++) {
          const wz = baseZ + lz;
          const yzOff = yOff | (lz << 4);
          for (let lx = 0; lx < SECTION_SIZE; lx++) {
            const sid = sec.blocks[yzOff | lx]!;
            if (sid === 0) continue;
            const emit = this.registry.stateEmission[sid] ?? 0;
            if (emit > 0) {
              const wx = baseX + lx;
              col.setBlockLight(lx, wy, lz, emit);
              this.blockAddQueue.push4(wx, wy, wz, emit);
            }
          }
        }
      }
    }

    col.lifecycle = "LIT";

    // Flush any cross-chunk border seeds queued before this chunk was lit
    if (col.pendingBorderLight.length > 0) {
      const pending = col.pendingBorderLight;
      col.pendingBorderLight = [];
      for (let i = 0; i < pending.length; i += 4) {
        const wx = pending[i]!;
        const wy = pending[i + 1]!;
        const wz = pending[i + 2]!;
        const packed = pending[i + 3]!;
        if ((packed & 0x100) !== 0) {
          this.skyAddQueue.push4(wx, wy, wz, packed & 0x0f);
        } else {
          this.blockAddQueue.push4(wx, wy, wz, packed & 0x0f);
        }
      }
    }

    // Also pull seeds from already-lit cardinal neighbors along shared borders
    this.seedFromNeighbors(col);
  }

  private seedFromNeighbors(col: ChunkColumn): void {
    const baseX = col.cx * SECTION_SIZE;
    const baseZ = col.cz * SECTION_SIZE;
    const minY = this.store.minY;
    const maxY = this.store.maxY;

    const pullEdge = (
      nCol: ChunkColumn | null,
      getCoords: (i: number) => [number, number, number, number],
    ) => {
      if (!nCol || (nCol.lifecycle !== "LIT" && nCol.lifecycle !== "ACTIVE")) return;
      for (let i = 0; i < SECTION_SIZE; i++) {
        const [nlx, nlz, nwx, nwz] = getCoords(i);
        for (let wy = minY; wy <= maxY; wy++) {
          const sl = nCol.getSkyLight(nlx, wy, nlz);
          if (sl > 1) this.skyAddQueue.push4(nwx, wy, nwz, sl);
          const bl = nCol.getBlockLight(nlx, wy, nlz);
          if (bl > 1) this.blockAddQueue.push4(nwx, wy, nwz, bl);
        }
      }
    };

    pullEdge(col.west, (lz) => [15, lz, baseX - 1, baseZ + lz]);
    pullEdge(col.east, (lz) => [0, lz, baseX + 16, baseZ + lz]);
    pullEdge(col.north, (lx) => [lx, 15, baseX + lx, baseZ - 1]);
    pullEdge(col.south, (lx) => [lx, 0, baseX + lx, baseZ + 16]);
  }

  /**
   * Queues incremental sky & block light updates for a single world block edit.
   */
  onBlockChanged(
    wx: number,
    wy: number,
    wz: number,
    oldStateId: number,
    newStateId: number,
  ): void {
    if (wy < this.store.minY || wy > this.store.maxY) return;
    const col = this.store.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!col) return;
    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);

    // --- 1. Block Light Update ---
    const oldEmit = this.registry.stateEmission[oldStateId] ?? 0;
    const newEmit = this.registry.stateEmission[newStateId] ?? 0;
    const oldBlockLight = col.getBlockLight(lx, wy, lz);

    if (newEmit !== oldEmit) {
      if (oldBlockLight > 0) {
        col.setBlockLight(lx, wy, lz, 0);
        this.blockRemoveQueue.push4(wx, wy, wz, oldBlockLight);
      }
      if (newEmit > 0) {
        col.setBlockLight(lx, wy, lz, newEmit);
        this.blockAddQueue.push4(wx, wy, wz, newEmit);
      }
    } else {
      const oldOp = this.registry.stateOpacity[oldStateId] ?? 0;
      const newOp = this.registry.stateOpacity[newStateId] ?? 0;
      const oldMask = this.registry.stateLightFaceMask[oldStateId] ?? 0;
      const newMask = this.registry.stateLightFaceMask[newStateId] ?? 0;
      if (newOp > oldOp || newMask !== oldMask) {
        if (oldBlockLight > 0 && newEmit === 0) {
          col.setBlockLight(lx, wy, lz, 0);
          this.blockRemoveQueue.push4(wx, wy, wz, oldBlockLight);
        }
        // Re-check neighbors that may have been occluded/opened
        for (let d = 0; d < 6; d++) {
          const nx = wx + DX[d]!;
          const ny = wy + DY[d]!;
          const nz = wz + DZ[d]!;
          const nl = this.store.getBlockLight(nx, ny, nz);
          if (nl > 1) this.blockAddQueue.push4(nx, ny, nz, nl);
          if (nl > 0 && newOp >= 15) {
            // Re-flood check
            this.blockRemoveQueue.push4(nx, ny, nz, nl);
            this.store.setBlockLight(nx, ny, nz, 0);
          }
        }
        if (newEmit > 0) {
          col.setBlockLight(lx, wy, lz, newEmit);
          this.blockAddQueue.push4(wx, wy, wz, newEmit);
        }
      } else if (newOp < oldOp || newMask !== oldMask) {
        for (let d = 0; d < 6; d++) {
          const nx = wx + DX[d]!;
          const ny = wy + DY[d]!;
          const nz = wz + DZ[d]!;
          const nl = this.store.getBlockLight(nx, ny, nz);
          if (nl > 1) this.blockAddQueue.push4(nx, ny, nz, nl);
        }
      }
    }

    // --- 2. Sky Light Update + Heightmap Maintenance ---
    const colIdx = columnIndex2D(lx, lz);
    const prevHeight = col.heightmapLight[colIdx]!;
    col.recomputeHeightmapColumn(
      lx,
      lz,
      (sid) => this.registry.isLightOccluding(sid),
      (sid) => this.registry.isMotionBlocking(sid),
    );
    const newHeight = col.heightmapLight[colIdx]!;

    const oldSky = col.getSkyLight(lx, wy, lz);
    const oldOp = this.registry.stateOpacity[oldStateId] ?? 0;
    const newOp = this.registry.stateOpacity[newStateId] ?? 0;
    const oldMask = this.registry.stateLightFaceMask[oldStateId] ?? 0;
    const newMask = this.registry.stateLightFaceMask[newStateId] ?? 0;

    if (newHeight > prevHeight) {
      // Newly placed light-occluding block at the top of the column: darken down to prevHeight
      let sky = 15;
      for (let cy = newHeight; cy >= this.store.minY; cy--) {
        const sid = col.getBlock(lx, cy, lz);
        const op = this.registry.stateOpacity[sid] ?? 0;
        if (op >= 15) {
          sky = 0;
          const prevS = col.getSkyLight(lx, cy, lz);
          if (prevS > 0) {
            col.setSkyLight(lx, cy, lz, 0);
            this.skyRemoveQueue.push4(wx, cy, wz, prevS);
          }
        } else if (op > 0) {
          sky = sky > op ? sky - op : 0;
          const prevS = col.getSkyLight(lx, cy, lz);
          if (prevS > sky) {
            col.setSkyLight(lx, cy, lz, sky);
            this.skyRemoveQueue.push4(wx, cy, wz, prevS);
            if (sky > 0) this.skyAddQueue.push4(wx, cy, wz, sky);
          } else if (sky > prevS) {
            col.setSkyLight(lx, cy, lz, sky);
            this.skyAddQueue.push4(wx, cy, wz, sky);
          }
        } else {
          const prevS = col.getSkyLight(lx, cy, lz);
          if (cy <= prevHeight && sky === 0) break;
          if (prevS > sky) {
            col.setSkyLight(lx, cy, lz, sky);
            this.skyRemoveQueue.push4(wx, cy, wz, prevS);
            if (sky > 0) this.skyAddQueue.push4(wx, cy, wz, sky);
          }
        }
      }
      // Also seed neighbor light around the newly placed block to re-fill sides
      for (let d = 0; d < 6; d++) {
        const nx = wx + DX[d]!;
        const ny = wy + DY[d]!;
        const nz = wz + DZ[d]!;
        const ns = this.store.getSkyLight(nx, ny, nz);
        if (ns > 1) this.skyAddQueue.push4(nx, ny, nz, ns);
      }
    } else if (newHeight < prevHeight) {
      // Removed top light-occluding block: fill newly exposed column down to newHeight with 15
      for (let cy = prevHeight; cy > newHeight; cy--) {
        col.setSkyLight(lx, cy, lz, 15);
        this.skyAddQueue.push4(wx, cy, wz, 15);
      }
      // Continue through attenuating blocks below newHeight if any
      let sky = 15;
      for (let cy = newHeight; cy >= this.store.minY; cy--) {
        const sid = col.getBlock(lx, cy, lz);
        const op = this.registry.stateOpacity[sid] ?? 0;
        if (op >= 15) break;
        sky = sky > op ? sky - op : 0;
        const prevS = col.getSkyLight(lx, cy, lz);
        if (sky > prevS) {
          col.setSkyLight(lx, cy, lz, sky);
          this.skyAddQueue.push4(wx, cy, wz, sky);
        }
        if (sky === 0) break;
      }
    } else if (newOp !== oldOp || newMask !== oldMask) {
      // Edit strictly below heightmapLight
      if (newOp > oldOp || newMask !== oldMask) {
        if (oldSky > 0) {
          col.setSkyLight(lx, wy, lz, 0);
          this.skyRemoveQueue.push4(wx, wy, wz, oldSky);
        }
      }
      for (let d = 0; d < 6; d++) {
        const nx = wx + DX[d]!;
        const ny = wy + DY[d]!;
        const nz = wz + DZ[d]!;
        const ns = this.store.getSkyLight(nx, ny, nz);
        if (ns > 1) this.skyAddQueue.push4(nx, ny, nz, ns);
      }
    }
  }

  /**
   * Drains removal queues before addition queues.
   * Pass `budgetMs` to cap bulk light work on the main thread (default unlimited).
   */
  flush(budgetMs = Infinity): LightFlushStats {
    const start = typeof performance !== "undefined" ? performance.now() : Date.now();
    const hasBudget = Number.isFinite(budgetMs);
    let visitedBlockRemove = 0;
    let visitedBlockAdd = 0;
    let visitedSkyRemove = 0;
    let visitedSkyAdd = 0;
    let ops = 0;

    const overBudget = () => {
      if (!hasBudget) return false;
      ops++;
      if ((ops & 255) !== 0) return false;
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      return now - start >= budgetMs;
    };

    // 1. Block light decrease
    while (!this.blockRemoveQueue.isEmpty()) {
      if (overBudget()) break;
      const wx = this.blockRemoveQueue.pop();
      const wy = this.blockRemoveQueue.pop();
      const wz = this.blockRemoveQueue.pop();
      const oldVal = this.blockRemoveQueue.pop();
      visitedBlockRemove++;

      for (let d = 0; d < 6; d++) {
        const nx = wx + DX[d]!;
        const ny = wy + DY[d]!;
        const nz = wz + DZ[d]!;
        if (ny < this.store.minY || ny > this.store.maxY) continue;
        const nCol = this.store.getChunk(worldToChunkCoord(nx), worldToChunkCoord(nz));
        if (!nCol) continue;
        const nlx = worldToLocalCoord(nx);
        const nlz = worldToLocalCoord(nz);
        const nl = nCol.getBlockLight(nlx, ny, nlz);
        if (nl === 0) continue;

        if (nl < oldVal) {
          nCol.setBlockLight(nlx, ny, nlz, 0);
          this.blockRemoveQueue.push4(nx, ny, nz, nl);
          // Re-seed if neighbor itself is an emitter
          const nState = nCol.getBlock(nlx, ny, nlz);
          const emit = this.registry.stateEmission[nState] ?? 0;
          if (emit > 0) {
            nCol.setBlockLight(nlx, ny, nlz, emit);
            this.blockAddQueue.push4(nx, ny, nz, emit);
          }
        } else {
          this.blockAddQueue.push4(nx, ny, nz, nl);
        }
      }
    }

    // 2. Block light increase
    while (!this.blockAddQueue.isEmpty() && this.blockRemoveQueue.isEmpty()) {
      if (overBudget()) break;
      const wx = this.blockAddQueue.pop();
      const wy = this.blockAddQueue.pop();
      const wz = this.blockAddQueue.pop();
      const val = this.blockAddQueue.pop();
      if (val <= 1) continue;
      visitedBlockAdd++;

      const col = this.store.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
      const lx = worldToLocalCoord(wx);
      const lz = worldToLocalCoord(wz);
      if (col && col.getBlockLight(lx, wy, lz) !== val) continue;
      const fromState = col ? col.getBlock(lx, wy, lz) : 0;

      for (let d = 0; d < 6; d++) {
        const nx = wx + DX[d]!;
        const ny = wy + DY[d]!;
        const nz = wz + DZ[d]!;
        if (ny < this.store.minY || ny > this.store.maxY) continue;
        const nCol = this.store.getChunk(worldToChunkCoord(nx), worldToChunkCoord(nz));
        if (!nCol) continue;
        if (nCol.lifecycle !== "LIT" && nCol.lifecycle !== "ACTIVE") {
          nCol.pendingBorderLight.push(wx, wy, wz, val & 0x0f);
          continue;
        }
        const nlx = worldToLocalCoord(nx);
        const nlz = worldToLocalCoord(nz);
        const toState = nCol.getBlock(nlx, ny, nlz);
        const opacity = this.registry.stateOpacity[toState] ?? 0;
        if (opacity >= 15) continue;
        if (this.isFaceBlocked(fromState, toState, d)) continue;
        const atten = opacity > 1 ? opacity : 1;
        const nextVal = val - atten;
        if (nextVal > nCol.getBlockLight(nlx, ny, nlz)) {
          nCol.setBlockLight(nlx, ny, nlz, nextVal);
          if (nextVal > 1) this.blockAddQueue.push4(nx, ny, nz, nextVal);
        }
      }
    }

    // 3. Sky light decrease
    while (!this.skyRemoveQueue.isEmpty()) {
      if (overBudget()) break;
      const wx = this.skyRemoveQueue.pop();
      const wy = this.skyRemoveQueue.pop();
      const wz = this.skyRemoveQueue.pop();
      const oldVal = this.skyRemoveQueue.pop();
      visitedSkyRemove++;

      for (let d = 0; d < 6; d++) {
        const nx = wx + DX[d]!;
        const ny = wy + DY[d]!;
        const nz = wz + DZ[d]!;
        if (ny < this.store.minY || ny > this.store.maxY) continue;
        const nCol = this.store.getChunk(worldToChunkCoord(nx), worldToChunkCoord(nz));
        if (!nCol) continue;
        const nlx = worldToLocalCoord(nx);
        const nlz = worldToLocalCoord(nz);
        const ns = nCol.getSkyLight(nlx, ny, nlz);
        if (ns === 0) continue;

        const isDown = d === 3;
        if ((isDown && oldVal === 15 && ns === 15) || ns < oldVal) {
          // Stop darkening if this neighbor is actually open sky above its own heightmap
          const hLight = nCol.heightmapLight[columnIndex2D(nlx, nlz)]!;
          if (ny > hLight) {
            this.skyAddQueue.push4(nx, ny, nz, ns);
            continue;
          }
          nCol.setSkyLight(nlx, ny, nlz, 0);
          this.skyRemoveQueue.push4(nx, ny, nz, ns);
        } else {
          this.skyAddQueue.push4(nx, ny, nz, ns);
        }
      }
    }

    // 4. Sky light increase
    while (!this.skyAddQueue.isEmpty() && this.skyRemoveQueue.isEmpty()) {
      if (overBudget()) break;
      const wx = this.skyAddQueue.pop();
      const wy = this.skyAddQueue.pop();
      const wz = this.skyAddQueue.pop();
      const val = this.skyAddQueue.pop();
      if (val <= 0) continue;
      visitedSkyAdd++;

      const col = this.store.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
      const fromState = col ? col.getBlock(worldToLocalCoord(wx), wy, worldToLocalCoord(wz)) : 0;

      for (let d = 0; d < 6; d++) {
        const nx = wx + DX[d]!;
        const ny = wy + DY[d]!;
        const nz = wz + DZ[d]!;
        if (ny < this.store.minY || ny > this.store.maxY) continue;
        const nCol = this.store.getChunk(worldToChunkCoord(nx), worldToChunkCoord(nz));
        if (!nCol) continue;
        if (nCol.lifecycle !== "LIT" && nCol.lifecycle !== "ACTIVE") {
          nCol.pendingBorderLight.push(wx, wy, wz, 0x100 | (val & 0x0f));
          continue;
        }
        const nlx = worldToLocalCoord(nx);
        const nlz = worldToLocalCoord(nz);
        const toState = nCol.getBlock(nlx, ny, nlz);
        const opacity = this.registry.stateOpacity[toState] ?? 0;
        if (opacity >= 15) continue;
        if (this.isFaceBlocked(fromState, toState, d)) continue;

        const isDown = d === 3;
        const atten = isDown && val === 15 && opacity === 0 ? 0 : opacity > 1 ? opacity : 1;
        const nextVal = val - atten;
        if (nextVal > nCol.getSkyLight(nlx, ny, nlz)) {
          nCol.setSkyLight(nlx, ny, nlz, nextVal);
          if (nextVal > 1 || (isDown && nextVal === 15)) {
            this.skyAddQueue.push4(nx, ny, nz, nextVal);
          }
        }
      }
    }

    const remaining =
      (this.blockRemoveQueue.size +
        this.blockAddQueue.size +
        this.skyRemoveQueue.size +
        this.skyAddQueue.size) /
      4;

    return { visitedBlockAdd, visitedBlockRemove, visitedSkyAdd, visitedSkyRemove, remaining };
  }
}
