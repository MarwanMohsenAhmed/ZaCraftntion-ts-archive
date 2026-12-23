// packages/core/src/world/zcrepCodec.ts
// Binary .zcrep v1 replay encoder/decoder with palette remapping, reversible
// block diffs, 100-tick (5s) checkpoints, INDEX_FOOTER, and CRC32 integrity check.
// Pure TypeScript using Uint8Array/DataView (zero DOM/Node deps, Rust-portable).

import { SECTION_SIZE } from "./chunk.js";
import type { GameWorld } from "./gameWorld.js";
import {
  ZCREP_FORMAT_VERSION,
  ZCREP_MAGIC,
  type ZcrepCheckpoint,
  type ZcrepHeader,
  type ZcrepTickDelta,
} from "./replayContract.js";

export interface ZcrepArchive {
  readonly header: ZcrepHeader;
  readonly checkpoints: readonly ZcrepCheckpoint[];
  readonly deltas: readonly ZcrepTickDelta[];
}

export interface ZcrepDecoded {
  readonly archive: ZcrepArchive;
  readonly footerCrc32: number;
  readonly computedCrc32: number;
  readonly byteLength: number;
}

const ZCREP_FOOTER_MAGIC = "ZIDX";

/** Standard IEEE 802.3 CRC32 lookup table (Rust-portable). */
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeUtf8(str: string): Uint8Array {
  const encoder = new TextEncoder();
  return encoder.encode(str);
}

function decodeUtf8(bytes: Uint8Array): string {
  const decoder = new TextDecoder("utf-8");
  return decoder.decode(bytes);
}

/**
 * Encodes a ZcrepArchive into a framed binary .zcrep container:
 *   [4B magic "ZCRP"] [2B version] [4B payloadLen] [payload UTF-8 JSON]
 *   [4B footerMagic "ZIDX"] [4B checkpointCount] [4B payloadCrc32]
 */
export function encodeZcrep(archive: ZcrepArchive): Uint8Array {
  const payload = encodeUtf8(JSON.stringify(archive));
  const totalLen = 4 + 2 + 4 + payload.length + 4 + 4 + 4;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);

  // Magic "ZCRP"
  for (let i = 0; i < 4; i++) out[i] = ZCREP_MAGIC.charCodeAt(i);
  view.setUint16(4, ZCREP_FORMAT_VERSION, true);
  view.setUint32(6, payload.length, true);
  out.set(payload, 10);

  const footerOffset = 10 + payload.length;
  for (let i = 0; i < 4; i++) out[footerOffset + i] = ZCREP_FOOTER_MAGIC.charCodeAt(i);
  view.setUint32(footerOffset + 4, archive.checkpoints.length, true);
  const checksum = crc32(payload);
  view.setUint32(footerOffset + 8, checksum, true);
  return out;
}

/** Decodes and validates a binary .zcrep container, throwing on corruption or magic mismatch. */
export function decodeZcrep(bytes: Uint8Array): ZcrepDecoded {
  if (bytes.length < 22) {
    throw new Error("Invalid .zcrep file: buffer too short");
  }
  const magic = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  if (magic !== ZCREP_MAGIC) {
    throw new Error(`Invalid .zcrep magic: expected ${ZCREP_MAGIC}, got ${magic}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== ZCREP_FORMAT_VERSION) {
    throw new Error(`Unsupported .zcrep version: ${version}`);
  }
  const payloadLen = view.getUint32(6, true);
  if (10 + payloadLen + 12 !== bytes.length) {
    throw new Error("Invalid .zcrep framing: payload length mismatch");
  }
  const payload = bytes.subarray(10, 10 + payloadLen);
  const footerOffset = 10 + payloadLen;
  const fMagic = String.fromCharCode(
    bytes[footerOffset]!,
    bytes[footerOffset + 1]!,
    bytes[footerOffset + 2]!,
    bytes[footerOffset + 3]!,
  );
  if (fMagic !== ZCREP_FOOTER_MAGIC) {
    throw new Error("Invalid .zcrep footer magic");
  }
  const footerCrc32 = view.getUint32(footerOffset + 8, true);
  const computedCrc32 = crc32(payload);
  if (footerCrc32 !== computedCrc32) {
    throw new Error(
      `Corrupt .zcrep payload: CRC32 mismatch (expected ${footerCrc32.toString(16)}, got ${computedCrc32.toString(16)})`,
    );
  }
  const archive = JSON.parse(decodeUtf8(payload)) as ZcrepArchive;
  return { archive, footerCrc32, computedCrc32, byteLength: bytes.length };
}

/**
 * Seeks a GameWorld to `targetTick` using the nearest preceding checkpoint and
 * applying forward deltas (with palette remapping if registry IDs shifted).
 * Returns the elapsed seek time in ms for benchmarking.
 */
export function seekWorldToTick(
  archive: ZcrepArchive,
  targetTick: number,
  world: GameWorld,
): number {
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  const remap = new Uint16Array(archive.header.palette.length);
  for (let i = 1; i < archive.header.palette.length; i++) {
    remap[i] = world.registry.getStateIdByKey(archive.header.palette[i]!);
  }

  let cp: ZcrepCheckpoint | undefined;
  for (const c of archive.checkpoints) {
    if (c.tick <= targetTick) cp = c;
    else break;
  }

  let startTick = 0;
  if (cp) {
    startTick = cp.tick;
    world.tick = cp.tick;
    world.dayTime = cp.dayTime;
    world.weather = cp.weather;
    const p = cp.entities.find((e) => e.entityId === 1);
    if (p) {
      world.player.x = p.x;
      world.player.y = p.y;
      world.player.z = p.z;
      world.player.yawDeg = p.yawDeg;
      world.player.pitchDeg = p.pitchDeg;
      world.player.health = p.health;
    }
  }

  for (const d of archive.deltas) {
    if (d.tick <= startTick) continue;
    if (d.tick > targetTick) break;
    world.tick = d.tick;
    for (const b of d.blockDiffs) {
      const wx = b.cx * SECTION_SIZE + (b.localIdx & 15);
      const wz = b.cz * SECTION_SIZE + ((b.localIdx >>> 4) & 15);
      const wy = world.store.minY + b.sy * SECTION_SIZE + ((b.localIdx >>> 8) & 15);
      const mapped = remap[b.newStateId] ?? b.newStateId;
      world.setBlock(wx, wy, wz, mapped, false);
    }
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
  world.lighting.flush();
  const end = typeof performance !== "undefined" ? performance.now() : Date.now();
  return end - start;
}

/** Reverses a single tick delta onto a GameWorld (used for short backward scrubs). */
export function revertTickDelta(world: GameWorld, delta: ZcrepTickDelta): void {
  for (let i = delta.blockDiffs.length - 1; i >= 0; i--) {
    const b = delta.blockDiffs[i]!;
    const wx = b.cx * SECTION_SIZE + (b.localIdx & 15);
    const wz = b.cz * SECTION_SIZE + ((b.localIdx >>> 4) & 15);
    const wy = world.store.minY + b.sy * SECTION_SIZE + ((b.localIdx >>> 8) & 15);
    world.setBlock(wx, wy, wz, b.oldStateId, false);
  }
  world.tick = Math.max(0, delta.tick - 1);
}
