// packages/core/src/world/tickContract.ts
// Authoritative 20 TPS tick contract, deterministic scheduled-tick min-heap,
// cosmetic cue buffer, and state hash helper.

import { ChunkStore } from "./chunk.js";
import { StateHasher } from "./rng.js";

export const WORLD_TICK_RATE = 20;
export const WORLD_TICK_DT_SECONDS = 1 / WORLD_TICK_RATE;
export const WORLD_TICK_DT_MS = 50;
export const MAX_TICKS_PER_FRAME = 3;
export const DAY_CYCLE_TICKS = 24000;

export interface InputFrame {
  readonly tick: number;
  readonly moveX: number; // -1..1
  readonly moveZ: number; // -1..1
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly jump: boolean;
  readonly sneak: boolean;
  readonly sprint: boolean;
  readonly flyToggle?: boolean;
  readonly attack?: boolean;
  readonly use?: boolean;
  readonly hotbarSlot?: number;
}

export interface CosmeticCue {
  readonly kind: "particle" | "audio";
  readonly tag: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly data?: number;
}

export class CosmeticEventBuffer {
  private readonly cues: CosmeticCue[] = [];

  push(cue: CosmeticCue): void {
    this.cues.push(cue);
  }

  drain(): CosmeticCue[] {
    if (this.cues.length === 0) return [];
    const out = this.cues.slice();
    this.cues.length = 0;
    return out;
  }

  get size(): number {
    return this.cues.length;
  }
}

export interface ScheduledTickEntry {
  readonly executeTick: number;
  readonly priority: number; // lower executes first
  readonly sequenceId: number;
  readonly wx: number;
  readonly wy: number;
  readonly wz: number;
  readonly kind: "fluid" | "redstone" | "falling" | "tnt" | "block";
  readonly stateId: number;
}

/** Deterministic binary min-heap sorted by (executeTick, priority, sequenceId). */
export class ScheduledTickQueue {
  private readonly heap: ScheduledTickEntry[] = [];
  private nextSeq = 0;

  get size(): number {
    return this.heap.length;
  }

  schedule(
    executeTick: number,
    priority: number,
    wx: number,
    wy: number,
    wz: number,
    kind: ScheduledTickEntry["kind"],
    stateId: number,
  ): number {
    const seq = this.nextSeq++;
    this.heap.push({
      executeTick,
      priority,
      sequenceId: seq,
      wx: wx | 0,
      wy: wy | 0,
      wz: wz | 0,
      kind,
      stateId,
    });
    this.siftUp(this.heap.length - 1);
    return seq;
  }

  popDue(currentTick: number): ScheduledTickEntry[] {
    const due: ScheduledTickEntry[] = [];
    while (this.heap.length > 0 && this.heap[0]!.executeTick <= currentTick) {
      due.push(this.popMin()!);
    }
    return due;
  }

  clear(): void {
    this.heap.length = 0;
  }

  private less(a: ScheduledTickEntry, b: ScheduledTickEntry): boolean {
    if (a.executeTick !== b.executeTick) return a.executeTick < b.executeTick;
    if (a.priority !== b.priority) return a.priority < b.priority;
    return a.sequenceId < b.sequenceId;
  }

  private popMin(): ScheduledTickEntry | undefined {
    if (this.heap.length === 0) return undefined;
    const min = this.heap[0]!;
    const last = this.heap.pop()!;
    if (this.heap.length > 0) {
      this.heap[0] = last;
      this.siftDown(0);
    }
    return min;
  }

  private siftUp(i: number): void {
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      if (!this.less(this.heap[i]!, this.heap[parent]!)) break;
      const tmp = this.heap[i]!;
      this.heap[i] = this.heap[parent]!;
      this.heap[parent] = tmp;
      i = parent;
    }
  }

  private siftDown(i: number): void {
    const n = this.heap.length;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n && this.less(this.heap[left]!, this.heap[smallest]!)) smallest = left;
      if (right < n && this.less(this.heap[right]!, this.heap[smallest]!)) smallest = right;
      if (smallest === i) break;
      const tmp = this.heap[i]!;
      this.heap[i] = this.heap[smallest]!;
      this.heap[smallest] = tmp;
      i = smallest;
    }
  }
}

export interface WorldHashOptions {
  tick: number;
  dayTime: number;
  playerPos?: readonly [number, number, number];
  playerVel?: readonly [number, number, number];
  includeLighting?: boolean;
}

/**
 * Deterministic state hash over loaded chunks (sorted by cx, cz), tick metadata,
 * and optional player transform. Used by Node & browser determinism harnesses.
 */
export function computeWorldStateHash(store: ChunkStore, opts: WorldHashOptions): string {
  const hasher = new StateHasher();
  hasher.updateU32(opts.tick);
  hasher.updateU32(opts.dayTime);

  if (opts.playerPos) {
    hasher.updateF64Quantized(opts.playerPos[0]);
    hasher.updateF64Quantized(opts.playerPos[1]);
    hasher.updateF64Quantized(opts.playerPos[2]);
  }
  if (opts.playerVel) {
    hasher.updateF64Quantized(opts.playerVel[0]);
    hasher.updateF64Quantized(opts.playerVel[1]);
    hasher.updateF64Quantized(opts.playerVel[2]);
  }

  const cols = [...store.columns.values()].sort((a, b) => a.cx - b.cx || a.cz - b.cz);
  for (const col of cols) {
    hasher.updateI32(col.cx);
    hasher.updateI32(col.cz);
    for (let sy = 0; sy < col.sectionCount; sy++) {
      const sec = col.sections[sy];
      if (sec === null || sec === undefined) continue;
      hasher.updateU32(sy);
      hasher.updateBytes(new Uint8Array(sec.blocks.buffer, sec.blocks.byteOffset, sec.blocks.byteLength));
      if (opts.includeLighting) {
        hashCanonicalLight(hasher, sec.skyLight, sec.uniformSky, 0x100);
        hashCanonicalLight(hasher, sec.blockLight, sec.uniformBlock, 0x200);
      }
    }
  }
  return hasher.digestHex();
}

function hashCanonicalLight(
  hasher: StateHasher,
  arr: Uint8Array | null,
  uniform: number,
  tag: number,
): void {
  if (!arr) {
    hasher.updateU32(tag | (uniform & 0x0f));
    return;
  }
  const first = arr[0] ?? 0;
  const lo = first & 0x0f;
  if ((first >>> 4) === lo) {
    let allSame = true;
    for (let i = 1; i < arr.length; i++) {
      if (arr[i] !== first) {
        allSame = false;
        break;
      }
    }
    if (allSame) {
      hasher.updateU32(tag | lo);
      return;
    }
  }
  hasher.updateBytes(arr);
}
