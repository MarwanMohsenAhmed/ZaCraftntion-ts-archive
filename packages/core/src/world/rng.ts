// packages/core/src/world/rng.ts
// Isolated deterministic PRNG streams (xoshiro128** seeded via splitmix32) and
// FNV-1a 32-bit hashing for state verification. Pure TypeScript, zero deps.

export type RngStreamName =
  | "terrain"
  | "weather"
  | "randomTick"
  | "spawn"
  | "mob"
  | "particle";

export const RNG_STREAM_NAMES: readonly RngStreamName[] = [
  "terrain",
  "weather",
  "randomTick",
  "spawn",
  "mob",
  "particle",
];

function rotl32(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

function splitmix32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad) >>> 0;
    t = t ^ (t >>> 15);
    t = Math.imul(t, 0x735a2d97) >>> 0;
    t = t ^ (t >>> 15);
    return t >>> 0;
  };
}

export interface RngState {
  s0: number;
  s1: number;
  s2: number;
  s3: number;
}

export class SeededRng {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;

  constructor(seed: number) {
    const gen = splitmix32(seed);
    this.s0 = gen() || 1;
    this.s1 = gen();
    this.s2 = gen();
    this.s3 = gen();
  }

  /** Returns a uniformly distributed unsigned 32-bit integer. */
  nextU32(): number {
    const result = Math.imul(rotl32(Math.imul(this.s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (this.s1 << 9) >>> 0;

    this.s2 = (this.s2 ^ this.s0) >>> 0;
    this.s3 = (this.s3 ^ this.s1) >>> 0;
    this.s1 = (this.s1 ^ this.s2) >>> 0;
    this.s0 = (this.s0 ^ this.s3) >>> 0;

    this.s2 = (this.s2 ^ t) >>> 0;
    this.s3 = rotl32(this.s3, 11);

    return result;
  }

  /** Returns a float in [0, 1). */
  nextFloat(): number {
    return this.nextU32() / 0x100000000;
  }

  /** Returns an integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number {
    if (max <= min) return min;
    const range = max - min + 1;
    return min + (this.nextU32() % range);
  }

  getState(): RngState {
    return { s0: this.s0, s1: this.s1, s2: this.s2, s3: this.s3 };
  }

  setState(state: RngState): void {
    this.s0 = state.s0 >>> 0;
    this.s1 = state.s1 >>> 0;
    this.s2 = state.s2 >>> 0;
    this.s3 = state.s3 >>> 0;
  }

  clone(): SeededRng {
    const c = new SeededRng(0);
    c.setState(this.getState());
    return c;
  }
}

/** Deterministic FNV-1a 32-bit string hash for deriving stream seeds. */
export function fnv1a32String(input: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Incremental FNV-1a 32-bit state hasher. */
export class StateHasher {
  private h = 0x811c9dc5;

  updateU32(value: number): void {
    const v = value >>> 0;
    this.h ^= v & 0xff;
    this.h = Math.imul(this.h, 0x01000193) >>> 0;
    this.h ^= (v >>> 8) & 0xff;
    this.h = Math.imul(this.h, 0x01000193) >>> 0;
    this.h ^= (v >>> 16) & 0xff;
    this.h = Math.imul(this.h, 0x01000193) >>> 0;
    this.h ^= (v >>> 24) & 0xff;
    this.h = Math.imul(this.h, 0x01000193) >>> 0;
  }

  updateI32(value: number): void {
    this.updateU32(value | 0);
  }

  updateF64Quantized(value: number, scale = 4096): void {
    const q = Math.round((Number.isFinite(value) ? value : 0) * scale) | 0;
    this.updateI32(q);
  }

  updateBytes(bytes: Uint8Array): void {
    for (let i = 0; i < bytes.length; i++) {
      this.h ^= bytes[i]!;
      this.h = Math.imul(this.h, 0x01000193) >>> 0;
    }
  }

  digestU32(): number {
    return this.h >>> 0;
  }

  digestHex(): string {
    return this.digestU32().toString(16).padStart(8, "0");
  }
}

export interface WorldRngStreams {
  readonly terrain: SeededRng;
  readonly weather: SeededRng;
  readonly randomTick: SeededRng;
  readonly spawn: SeededRng;
  readonly mob: SeededRng;
  readonly particle: SeededRng;
}

/** Creates isolated, deterministically seeded PRNG streams from a world seed. */
export function createWorldRngStreams(worldSeed: number): WorldRngStreams {
  const base = worldSeed >>> 0;
  return {
    terrain: new SeededRng((base ^ fnv1a32String("terrain")) >>> 0),
    weather: new SeededRng((base ^ fnv1a32String("weather")) >>> 0),
    randomTick: new SeededRng((base ^ fnv1a32String("randomTick")) >>> 0),
    spawn: new SeededRng((base ^ fnv1a32String("spawn")) >>> 0),
    mob: new SeededRng((base ^ fnv1a32String("mob")) >>> 0),
    particle: new SeededRng((base ^ fnv1a32String("particle")) >>> 0),
  };
}

/** Derives a deterministic seed for a chunk coordinate (cx, cz). */
export function deriveChunkSeed(worldSeed: number, cx: number, cz: number): number {
  let h = worldSeed >>> 0;
  h = Math.imul(h ^ (cx | 0), 0x9e3779b1) >>> 0;
  h = Math.imul(h ^ (cz | 0), 0x85ebca6b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}
