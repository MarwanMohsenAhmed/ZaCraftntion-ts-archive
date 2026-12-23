// packages/core/src/world/replayContract.ts
// .zcrep v1 binary container wire contract & reversible block-diff types.
// Pure TypeScript, zero DOM/Three.js/Node dependencies.

export const ZCREP_MAGIC = "ZCRP";
export const ZCREP_FORMAT_VERSION = 1;
export const ZCREP_TICK_BLOCK_INTERVAL = 20; // 1 second at 20 TPS
export const ZCREP_CHECKPOINT_INTERVAL = 100; // 5 seconds at 20 TPS
export const ZCREP_POS_SCALE = 4096; // 1/4096 block fixed-point precision

export const enum ZcrepSectionType {
  HEADER = 1,
  INITIAL_WORLD = 2,
  TICK_BLOCK = 3,
  CHECKPOINT = 4,
  INDEX_FOOTER = 5,
}

export interface ZcrepHeader {
  readonly magic: typeof ZCREP_MAGIC;
  readonly formatVersion: number;
  readonly engineSemver: string;
  readonly worldSeed: number;
  readonly minY: number;
  readonly sectionCount: number;
  readonly blockRegistryHash: number;
  /** Maps replayStateId (array index) -> canonical "namespace:name[k=v,...]". */
  readonly palette: string[];
  readonly totalTicks: number;
}

export interface ZcrepReversibleBlockDiff {
  readonly cx: number;
  readonly cz: number;
  readonly sy: number;
  readonly localIdx: number;
  readonly oldStateId: number;
  readonly newStateId: number;
}

export interface ZcrepEntityTransformDelta {
  readonly entityId: number;
  /** Quantized delta in 1/4096 blocks. */
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  /** Quantized 0..255 angle (yaw/pitch/headYaw). */
  readonly yawByte: number;
  readonly pitchByte: number;
  readonly headYawByte: number;
  readonly poseFlags: number;
}

export interface ZcrepEntitySnapshot {
  readonly entityId: number;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly headYawDeg: number;
  readonly health: number;
  readonly poseFlags: number;
}

export interface ZcrepCosmeticEvent {
  readonly tick: number;
  readonly kind: "particle" | "audio";
  readonly tag: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly data?: number;
}

export interface ZcrepStateEvent {
  readonly kind: "entity_spawn" | "entity_despawn" | "inventory" | "health" | "time" | "weather" | "block_entity";
  readonly entityId?: number;
  readonly payload: Record<string, unknown>;
}

export interface ZcrepTickDelta {
  readonly tick: number;
  readonly entityDeltas: ZcrepEntityTransformDelta[];
  readonly blockDiffs: ZcrepReversibleBlockDiff[];
  readonly stateEvents: ZcrepStateEvent[];
  readonly cosmeticEvents: ZcrepCosmeticEvent[];
}

export interface ZcrepCheckpoint {
  readonly tick: number;
  readonly dayTime: number;
  readonly weather: "clear" | "rain" | "snow";
  readonly blockDiffCursor: number;
  readonly entities: ZcrepEntitySnapshot[];
  readonly playerInventory?: Record<string, number>;
}

export interface ZcrepIndexEntry {
  readonly tick: number;
  readonly sectionType: ZcrepSectionType.TICK_BLOCK | ZcrepSectionType.CHECKPOINT;
  readonly byteOffset: number;
  readonly byteLength: number;
}

export function encodeAngleByte(deg: number): number {
  const wrapped = ((deg % 360) + 360) % 360;
  return Math.round((wrapped / 360) * 256) & 0xff;
}

export function decodeAngleByte(byte: number): number {
  return ((byte & 0xff) / 256) * 360;
}

export function quantizePos(value: number): number {
  return Math.round(value * ZCREP_POS_SCALE);
}

export function dequantizePos(quantized: number): number {
  return quantized / ZCREP_POS_SCALE;
}
