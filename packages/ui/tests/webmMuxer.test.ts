// packages/ui/tests/webmMuxer.test.ts
import { describe, expect, it } from "vitest";
import { muxWebm, type WebmMuxFrame } from "../src/editor/webmMuxer.js";

interface ParsedElement {
  id: number;
  offset: number;
  payloadStart: number;
  payloadEnd: number;
  nextOffset: number;
}

function readVint(
  bytes: Uint8Array,
  offset: number,
  keepMarker: boolean,
): { value: number; length: number } {
  if (offset >= bytes.length) {
    throw new Error("Unexpected end of EBML data.");
  }
  const first = bytes[offset]!;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8) {
    throw new Error("Invalid EBML vint.");
  }
  let value = keepMarker ? first : first & (mask - 1);
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + bytes[offset + i]!;
  }
  return { value, length };
}

function readElement(bytes: Uint8Array, offset: number): ParsedElement {
  const id = readVint(bytes, offset, true);
  const size = readVint(bytes, offset + id.length, false);
  const payloadStart = offset + id.length + size.length;
  const payloadEnd = payloadStart + size.value;
  if (payloadEnd > bytes.length) {
    throw new Error("EBML element overruns buffer.");
  }
  return { id: id.value, offset, payloadStart, payloadEnd, nextOffset: payloadEnd };
}

function readChildren(bytes: Uint8Array, start: number, end: number): ParsedElement[] {
  const children: ParsedElement[] = [];
  let offset = start;
  while (offset < end) {
    const element = readElement(bytes, offset);
    children.push(element);
    offset = element.nextOffset;
  }
  return children;
}

function payload(bytes: Uint8Array, element: ParsedElement): Uint8Array {
  return bytes.subarray(element.payloadStart, element.payloadEnd);
}

function uintValue(bytes: Uint8Array, element: ParsedElement): number {
  let value = 0;
  for (let i = element.payloadStart; i < element.payloadEnd; i += 1) {
    value = value * 256 + bytes[i]!;
  }
  return value;
}

describe("muxWebm", () => {
  it("writes EBML/WebM headers, track metadata, duration, and keyframe clusters", () => {
    const largeDelta = new Uint8Array(300).fill(0xab);
    const frames: WebmMuxFrame[] = [
      { timestampMs: 0, data: new Uint8Array([0x10, 0x20]), keyframe: true },
      { timestampMs: 42, data: largeDelta, keyframe: false },
      { timestampMs: 83, data: new Uint8Array([0x30]), keyframe: false },
      { timestampMs: 1010, data: new Uint8Array([0x40, 0x41]), keyframe: true },
    ];

    const bytes = muxWebm({
      codecId: "V_VP9",
      width: 640,
      height: 360,
      durationMs: 1042,
      defaultDurationNs: 41_666_667,
      frames,
    });

    const fileElements = readChildren(bytes, 0, bytes.length);
    expect(fileElements).toHaveLength(2);
    const [ebml, segment] = fileElements;
    expect(ebml!.id).toBe(0x1a45dfa3);
    expect(segment!.id).toBe(0x18538067);
    expect(segment!.payloadEnd).toBe(bytes.length);

    const segmentChildren = readChildren(bytes, segment!.payloadStart, segment!.payloadEnd);
    expect(segmentChildren.slice(0, 2).map((el) => el.id)).toEqual([0x1549a966, 0x1654ae6b]);

    const info = segmentChildren[0]!;
    const durationEl = readChildren(bytes, info.payloadStart, info.payloadEnd).find(
      (el) => el.id === 0x4489,
    );
    expect(durationEl).toBeDefined();
    const duration = new DataView(bytes.buffer, durationEl!.payloadStart, 8).getFloat64(0, false);
    expect(duration).toBeCloseTo(1042, 6);

    const tracks = segmentChildren[1]!;
    const codecIdEl = readChildren(bytes, tracks.payloadStart, tracks.payloadEnd)
      .flatMap((entry) => readChildren(bytes, entry.payloadStart, entry.payloadEnd))
      .find((el) => el.id === 0x86);
    expect(codecIdEl).toBeDefined();
    expect(new TextDecoder().decode(payload(bytes, codecIdEl!))).toBe("V_VP9");

    const clusters = segmentChildren.filter((el) => el.id === 0x1f43b675);
    expect(clusters).toHaveLength(2);

    const parseBlock = (element: ParsedElement) => {
      const view = new DataView(bytes.buffer, element.payloadStart, element.payloadEnd - element.payloadStart);
      return {
        track: bytes[element.payloadStart],
        relativeMs: view.getInt16(1, false),
        flags: bytes[element.payloadStart + 3],
        data: bytes.subarray(element.payloadStart + 4, element.payloadEnd),
      };
    };

    const firstClusterChildren = readChildren(
      bytes,
      clusters[0]!.payloadStart,
      clusters[0]!.payloadEnd,
    );
    const firstTimecode = firstClusterChildren.find((el) => el.id === 0xe7);
    expect(uintValue(bytes, firstTimecode!)).toBe(0);
    const firstBlocks = firstClusterChildren.filter((el) => el.id === 0xa3);
    expect(firstBlocks).toHaveLength(3);

    const b0 = parseBlock(firstBlocks[0]!);
    const b1 = parseBlock(firstBlocks[1]!);
    const b2 = parseBlock(firstBlocks[2]!);
    expect(b0.track).toBe(0x81);
    expect(b0.relativeMs).toBe(0);
    expect(b0.flags).toBe(0x80);
    expect([...b0.data]).toEqual([0x10, 0x20]);
    expect(b1.relativeMs).toBe(42);
    expect(b1.flags).toBe(0x00);
    expect(b1.data).toHaveLength(300);
    expect(b1.data[0]).toBe(0xab);
    expect(b1.data[299]).toBe(0xab);
    expect(b2.relativeMs).toBe(83);
    expect(b2.flags).toBe(0x00);
    expect([...b2.data]).toEqual([0x30]);

    const secondClusterChildren = readChildren(
      bytes,
      clusters[1]!.payloadStart,
      clusters[1]!.payloadEnd,
    );
    const secondTimecode = secondClusterChildren.find((el) => el.id === 0xe7);
    expect(uintValue(bytes, secondTimecode!)).toBe(1010);
    const secondBlocks = secondClusterChildren.filter((el) => el.id === 0xa3);
    expect(secondBlocks).toHaveLength(1);
    const b3 = parseBlock(secondBlocks[0]!);
    expect(b3.relativeMs).toBe(0);
    expect(b3.flags).toBe(0x80);
    expect([...b3.data]).toEqual([0x40, 0x41]);

    // Cues: one CuePoint per keyframe cluster, positioned relative to Segment payload.
    const cuesElements = segmentChildren.filter((el) => el.id === 0x1c53bb6b);
    expect(cuesElements).toHaveLength(1);
    const cues = cuesElements[0]!;
    const cuePoints = readChildren(bytes, cues.payloadStart, cues.payloadEnd);
    const keyframeClusters = clusters.filter((cluster) => {
      const children = readChildren(bytes, cluster.payloadStart, cluster.payloadEnd);
      const firstBlock = children.find((el) => el.id === 0xa3);
      return firstBlock !== undefined && (bytes[firstBlock.payloadStart + 3]! & 0x80) !== 0;
    });
    expect(cuePoints).toHaveLength(keyframeClusters.length);
    expect(cuePoints.length).toBe(2);

    const expectedClusterTimes = keyframeClusters.map((cluster) => {
      const children = readChildren(bytes, cluster.payloadStart, cluster.payloadEnd);
      return uintValue(bytes, children.find((el) => el.id === 0xe7)!);
    });
    const expectedClusterPositions = keyframeClusters.map(
      (cluster) => cluster.offset - segment!.payloadStart,
    );
    const actualTimes: number[] = [];
    const actualPositions: number[] = [];
    for (const cuePoint of cuePoints) {
      expect(cuePoint.id).toBe(0xbb);
      const cueChildren = readChildren(bytes, cuePoint.payloadStart, cuePoint.payloadEnd);
      const cueTime = cueChildren.find((el) => el.id === 0xb3);
      expect(cueTime).toBeDefined();
      actualTimes.push(uintValue(bytes, cueTime!));

      const positions = cueChildren.find((el) => el.id === 0xb7);
      expect(positions).toBeDefined();
      const positionChildren = readChildren(
        bytes,
        positions!.payloadStart,
        positions!.payloadEnd,
      );
      const cueTrack = positionChildren.find((el) => el.id === 0xf7);
      const cueClusterPosition = positionChildren.find((el) => el.id === 0xf1);
      expect(uintValue(bytes, cueTrack!)).toBe(1);
      const clusterPosition = uintValue(bytes, cueClusterPosition!);
      actualPositions.push(clusterPosition);
      const target = readElement(bytes, segment!.payloadStart + clusterPosition);
      expect(target.id).toBe(0x1f43b675);
    }
    expect(actualTimes).toEqual(expectedClusterTimes);
    expect(actualPositions).toEqual(expectedClusterPositions);
  });

  it("emits valid Cues and handles an empty frame list", () => {
    const empty = muxWebm({
      codecId: "V_VP8",
      width: 320,
      height: 240,
      durationMs: 0,
      frames: [],
    });
    const emptyFile = readChildren(empty, 0, empty.length);
    expect(emptyFile).toHaveLength(2);
    const emptySegment = emptyFile[1]!;
    expect(emptySegment.id).toBe(0x18538067);
    expect(emptySegment.payloadEnd).toBe(empty.length);
    const emptyChildren = readChildren(empty, emptySegment.payloadStart, emptySegment.payloadEnd);
    expect(emptyChildren.map((el) => el.id)).toEqual([0x1549a966, 0x1654ae6b, 0x1c53bb6b]);
    const emptyCues = emptyChildren[2]!;
    expect(readChildren(empty, emptyCues.payloadStart, emptyCues.payloadEnd)).toHaveLength(0);

    const withLead = muxWebm({
      codecId: "V_VP8",
      width: 320,
      height: 240,
      durationMs: 100,
      frames: [
        { timestampMs: 0, data: new Uint8Array([0x01]), keyframe: false },
        { timestampMs: 50, data: new Uint8Array([0x02]), keyframe: true },
      ],
    });
    const file = readChildren(withLead, 0, withLead.length);
    const segment = file[1]!;
    const children = readChildren(withLead, segment.payloadStart, segment.payloadEnd);
    const clusters = children.filter((el) => el.id === 0x1f43b675);
    expect(clusters).toHaveLength(2);
    const cues = children.find((el) => el.id === 0x1c53bb6b)!;
    const cuePoints = readChildren(withLead, cues.payloadStart, cues.payloadEnd);
    expect(cuePoints).toHaveLength(1);
    const positions = readChildren(withLead, cuePoints[0]!.payloadStart, cuePoints[0]!.payloadEnd)
      .find((el) => el.id === 0xb7)!;
    const positionChildren = readChildren(withLead, positions.payloadStart, positions.payloadEnd);
    const pos = uintValue(withLead, positionChildren.find((el) => el.id === 0xf1)!);
    const target = readElement(withLead, segment.payloadStart + pos);
    expect(target.id).toBe(0x1f43b675);
    expect(target.offset).toBe(clusters[1]!.offset);
  });

  it("rejects invalid dimensions and durations", () => {
    expect(() =>
      muxWebm({ codecId: "V_VP8", width: 0, height: 360, durationMs: 100, frames: [] }),
    ).toThrow();
    expect(() =>
      muxWebm({
        codecId: "V_VP8",
        width: 640,
        height: 360,
        durationMs: Number.NaN,
        frames: [],
      }),
    ).toThrow();
  });
});
