// packages/ui/src/editor/webmMuxer.ts
// Minimal dependency-free WebM (Matroska subset) muxer for a single VP8/VP9 video track.
// Produces a seekable WebM file with exact per-frame timestamps and Cues.

export type WebmCodecId = "V_VP8" | "V_VP9";

export interface WebmMuxFrame {
  /** Presentation timestamp in milliseconds. */
  timestampMs: number;
  /** Encoded VP8/VP9 frame bytes. */
  data: Uint8Array;
  keyframe: boolean;
}

export interface WebmMuxOptions {
  codecId: WebmCodecId;
  width: number;
  height: number;
  /** Total duration in milliseconds (written to Segment Info). */
  durationMs: number;
  frames: readonly WebmMuxFrame[];
  /** Optional nominal frame duration in nanoseconds (written as DefaultDuration). */
  defaultDurationNs?: number;
}

const ID_EBML = [0x1a, 0x45, 0xdf, 0xa3] as const;
const ID_EBML_VERSION = [0x42, 0x86] as const;
const ID_EBML_READ_VERSION = [0x42, 0xf7] as const;
const ID_EBML_MAX_ID_LENGTH = [0x42, 0xf2] as const;
const ID_EBML_MAX_SIZE_LENGTH = [0x42, 0xf3] as const;
const ID_DOC_TYPE = [0x42, 0x82] as const;
const ID_DOC_TYPE_VERSION = [0x42, 0x87] as const;
const ID_DOC_TYPE_READ_VERSION = [0x42, 0x85] as const;

const ID_SEGMENT = [0x18, 0x53, 0x80, 0x67] as const;
const ID_INFO = [0x15, 0x49, 0xa9, 0x66] as const;
const ID_TIMECODE_SCALE = [0x2a, 0xd7, 0xb1] as const;
const ID_MUXING_APP = [0x4d, 0x80] as const;
const ID_WRITING_APP = [0x57, 0x41] as const;
const ID_DURATION = [0x44, 0x89] as const;

const ID_TRACKS = [0x16, 0x54, 0xae, 0x6b] as const;
const ID_TRACK_ENTRY = [0xae] as const;
const ID_TRACK_NUMBER = [0xd7] as const;
const ID_TRACK_UID = [0x73, 0xc5] as const;
const ID_TRACK_TYPE = [0x83] as const;
const ID_FLAG_LACING = [0x9c] as const;
const ID_CODEC_ID = [0x86] as const;
const ID_DEFAULT_DURATION = [0x23, 0xe3, 0x83] as const;
const ID_VIDEO = [0xe0] as const;
const ID_PIXEL_WIDTH = [0xb0] as const;
const ID_PIXEL_HEIGHT = [0xba] as const;

const ID_CLUSTER = [0x1f, 0x43, 0xb6, 0x75] as const;
const ID_TIMECODE = [0xe7] as const;
const ID_SIMPLE_BLOCK = [0xa3] as const;

const ID_CUES = [0x1c, 0x53, 0xbb, 0x6b] as const;
const ID_CUE_POINT = [0xbb] as const;
const ID_CUE_TIME = [0xb3] as const;
const ID_CUE_TRACK_POSITIONS = [0xb7] as const;
const ID_CUE_TRACK = [0xf7] as const;
const ID_CUE_CLUSTER_POSITION = [0xf1] as const;

const TIMECODE_SCALE_NS = 1_000_000; // 1 ms per timestamp unit
const MAX_SIMPLE_BLOCK_RELATIVE_MS = 30_000;

const textEncoder = new TextEncoder();

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encodeVintSize(size: number): Uint8Array {
  if (!Number.isInteger(size) || size < 0) {
    throw new RangeError(`Invalid EBML size: ${String(size)}.`);
  }
  let length = 1;
  while (length <= 8 && size >= 2 ** (7 * length) - 1) {
    length += 1;
  }
  if (length > 8) {
    throw new RangeError("EBML element is too large to encode.");
  }
  const out = new Uint8Array(length);
  let value = size;
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = value % 256;
    value = Math.floor(value / 256);
  }
  out[0] = (out[0] ?? 0) | (0x80 >> (length - 1));
  return out;
}

function encodeUint(value: number): Uint8Array {
  const int = Math.max(0, Math.floor(value));
  if (int === 0) {
    return new Uint8Array([0]);
  }
  const bytes: number[] = [];
  let remaining = int;
  while (remaining > 0) {
    bytes.unshift(remaining % 256);
    remaining = Math.floor(remaining / 256);
  }
  return new Uint8Array(bytes);
}

function encodeFloat64(value: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, value, false);
  return out;
}

function element(id: readonly number[], payload: Uint8Array): Uint8Array {
  return concatBytes([new Uint8Array(id), encodeVintSize(payload.length), payload]);
}

function uintElement(id: readonly number[], value: number): Uint8Array {
  return element(id, encodeUint(value));
}

function floatElement(id: readonly number[], value: number): Uint8Array {
  return element(id, encodeFloat64(value));
}

function stringElement(id: readonly number[], value: string): Uint8Array {
  return element(id, textEncoder.encode(value));
}

/**
 * Muxes encoded VP8/VP9 frames into a WebM byte stream.
 * Frames must be ordered by ascending timestamp; the first frame should be a keyframe.
 */
export function muxWebm(options: WebmMuxOptions): Uint8Array {
  if (!Number.isInteger(options.width) || options.width <= 0) {
    throw new RangeError(`Invalid WebM width: ${String(options.width)}.`);
  }
  if (!Number.isInteger(options.height) || options.height <= 0) {
    throw new RangeError(`Invalid WebM height: ${String(options.height)}.`);
  }
  if (!Number.isFinite(options.durationMs) || options.durationMs < 0) {
    throw new RangeError(`Invalid WebM duration: ${String(options.durationMs)}.`);
  }

  const ebmlHeader = element(
    ID_EBML,
    concatBytes([
      uintElement(ID_EBML_VERSION, 1),
      uintElement(ID_EBML_READ_VERSION, 1),
      uintElement(ID_EBML_MAX_ID_LENGTH, 4),
      uintElement(ID_EBML_MAX_SIZE_LENGTH, 8),
      stringElement(ID_DOC_TYPE, "webm"),
      uintElement(ID_DOC_TYPE_VERSION, 2),
      uintElement(ID_DOC_TYPE_READ_VERSION, 2),
    ]),
  );

  const info = element(
    ID_INFO,
    concatBytes([
      uintElement(ID_TIMECODE_SCALE, TIMECODE_SCALE_NS),
      stringElement(ID_MUXING_APP, "mc-anim"),
      stringElement(ID_WRITING_APP, "mc-anim"),
      floatElement(ID_DURATION, options.durationMs),
    ]),
  );

  const trackChildren: Uint8Array[] = [
    uintElement(ID_TRACK_NUMBER, 1),
    uintElement(ID_TRACK_UID, 1),
    uintElement(ID_TRACK_TYPE, 1),
    uintElement(ID_FLAG_LACING, 0),
    stringElement(ID_CODEC_ID, options.codecId),
  ];
  if (options.defaultDurationNs !== undefined && options.defaultDurationNs > 0) {
    trackChildren.push(uintElement(ID_DEFAULT_DURATION, options.defaultDurationNs));
  }
  trackChildren.push(
    element(
      ID_VIDEO,
      concatBytes([
        uintElement(ID_PIXEL_WIDTH, options.width),
        uintElement(ID_PIXEL_HEIGHT, options.height),
      ]),
    ),
  );
  const tracks = element(ID_TRACKS, element(ID_TRACK_ENTRY, concatBytes(trackChildren)));

  const clusters: Uint8Array[] = [];
  const cuePoints: { clusterIndex: number; timeMs: number }[] = [];
  let clusterTimeMs = 0;
  let clusterBlocks: Uint8Array[] = [];
  let hasCluster = false;
  let clusterIsKeyframe = false;

  const flushCluster = (): void => {
    if (!hasCluster) {
      return;
    }
    if (clusterIsKeyframe) {
      cuePoints.push({ clusterIndex: clusters.length, timeMs: clusterTimeMs });
    }
    clusters.push(
      element(
        ID_CLUSTER,
        concatBytes([uintElement(ID_TIMECODE, clusterTimeMs), ...clusterBlocks]),
      ),
    );
    clusterBlocks = [];
    hasCluster = false;
  };

  for (const frame of options.frames) {
    const timeMs = Math.max(0, Math.round(frame.timestampMs));
    const startsCluster =
      !hasCluster ||
      frame.keyframe ||
      timeMs < clusterTimeMs ||
      timeMs - clusterTimeMs > MAX_SIMPLE_BLOCK_RELATIVE_MS;
    if (startsCluster) {
      flushCluster();
      clusterTimeMs = timeMs;
      hasCluster = true;
      clusterIsKeyframe = frame.keyframe;
    }
    const relativeMs = timeMs - clusterTimeMs;
    if (relativeMs < 0 || relativeMs > 32_767) {
      throw new RangeError(`SimpleBlock relative timecode out of range: ${relativeMs}ms.`);
    }
    const blockHeader = new Uint8Array(4);
    blockHeader[0] = 0x81; // track number 1 as a 1-byte EBML vint
    blockHeader[1] = (relativeMs >> 8) & 0xff;
    blockHeader[2] = relativeMs & 0xff;
    blockHeader[3] = frame.keyframe ? 0x80 : 0x00;
    clusterBlocks.push(
      element(ID_SIMPLE_BLOCK, concatBytes([blockHeader, frame.data])),
    );
  }
  flushCluster();

  // Cues are appended after all clusters, so prefixed elements never shift offsets.
  const clusterOffsets: number[] = [];
  let nextOffset = info.length + tracks.length;
  for (const cluster of clusters) {
    clusterOffsets.push(nextOffset);
    nextOffset += cluster.length;
  }
  const cuePointElements = cuePoints.map(({ clusterIndex, timeMs }) =>
    element(
      ID_CUE_POINT,
      concatBytes([
        uintElement(ID_CUE_TIME, timeMs),
        element(
          ID_CUE_TRACK_POSITIONS,
          concatBytes([
            uintElement(ID_CUE_TRACK, 1),
            uintElement(ID_CUE_CLUSTER_POSITION, clusterOffsets[clusterIndex]!),
          ]),
        ),
      ]),
    ),
  );
  const cues = element(ID_CUES, concatBytes(cuePointElements));

  const segment = element(ID_SEGMENT, concatBytes([info, tracks, ...clusters, cues]));
  return concatBytes([ebmlHeader, segment]);
}
