// packages/ui/tests/zipStore.test.ts
import { describe, expect, it } from "vitest";
import { createZipStore, crc32, type ZipStoreEntry } from "../src/editor/zipStore.js";

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

describe("crc32", () => {
  it("matches the standard IEEE check vector for '123456789'", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
  });

  it("returns 0 for empty input", () => {
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe("createZipStore", () => {
  const entries: ZipStoreEntry[] = [
    { name: "frame_0000.png", data: new Uint8Array([1, 2, 3, 4]) },
    { name: "frame_0001.png", data: text("hello-zip") },
  ];

  it("writes valid local headers, data, central directory, and EOCD", () => {
    const zip = createZipStore(entries);

    let cursor = 0;
    const centralOffsets: number[] = [];
    for (const entry of entries) {
      const localOffset = cursor;
      expect(u32(zip, cursor)).toBe(LOCAL_SIG);
      expect(u16(zip, cursor + 4)).toBe(20); // version needed
      expect(u16(zip, cursor + 6)).toBe(0x0800); // UTF-8 flag
      expect(u16(zip, cursor + 8)).toBe(0); // store method
      expect(u16(zip, cursor + 10)).toBe(0); // fixed time
      expect(u16(zip, cursor + 12)).toBe(0x21); // fixed date 1980-01-01
      const crc = u32(zip, cursor + 14);
      const compSize = u32(zip, cursor + 18);
      const uncompSize = u32(zip, cursor + 22);
      const nameLen = u16(zip, cursor + 26);
      const extraLen = u16(zip, cursor + 28);
      expect(extraLen).toBe(0);
      const nameStart = cursor + 30;
      const name = new TextDecoder().decode(zip.subarray(nameStart, nameStart + nameLen));
      expect(name).toBe(entry.name);
      const dataStart = nameStart + nameLen;
      expect(compSize).toBe(entry.data.length);
      expect(uncompSize).toBe(entry.data.length);
      expect(crc).toBe(crc32(entry.data));
      expect(Array.from(zip.subarray(dataStart, dataStart + compSize))).toEqual(
        Array.from(entry.data),
      );
      centralOffsets.push(localOffset);
      cursor = dataStart + compSize;
    }

    const centralStart = cursor;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      expect(u32(zip, cursor)).toBe(CENTRAL_SIG);
      expect(u16(zip, cursor + 6)).toBe(20);
      expect(u16(zip, cursor + 8)).toBe(0x0800);
      expect(u16(zip, cursor + 10)).toBe(0);
      expect(u32(zip, cursor + 16)).toBe(crc32(entry.data));
      expect(u32(zip, cursor + 20)).toBe(entry.data.length);
      expect(u32(zip, cursor + 24)).toBe(entry.data.length);
      const nameLen = u16(zip, cursor + 28);
      const extraLen = u16(zip, cursor + 30);
      const commentLen = u16(zip, cursor + 32);
      expect(extraLen).toBe(0);
      expect(commentLen).toBe(0);
      const localOffset = u32(zip, cursor + 42);
      expect(localOffset).toBe(centralOffsets[i]);
      expect(u32(zip, localOffset)).toBe(LOCAL_SIG);
      const name = new TextDecoder().decode(
        zip.subarray(cursor + 46, cursor + 46 + nameLen),
      );
      expect(name).toBe(entry.name);
      cursor += 46 + nameLen + extraLen + commentLen;
    }

    const centralSize = cursor - centralStart;
    expect(u32(zip, cursor)).toBe(EOCD_SIG);
    expect(u16(zip, cursor + 4)).toBe(0);
    expect(u16(zip, cursor + 6)).toBe(0);
    expect(u16(zip, cursor + 8)).toBe(entries.length);
    expect(u16(zip, cursor + 10)).toBe(entries.length);
    expect(u32(zip, cursor + 12)).toBe(centralSize);
    expect(u32(zip, cursor + 16)).toBe(centralStart);
    expect(u16(zip, cursor + 20)).toBe(0);
    expect(cursor + 22).toBe(zip.length);
  });

  it("produces a valid archive for zero entries", () => {
    const zip = createZipStore([]);
    expect(zip.length).toBe(22);
    expect(u32(zip, 0)).toBe(EOCD_SIG);
    expect(u16(zip, 8)).toBe(0);
    expect(u16(zip, 10)).toBe(0);
    expect(u32(zip, 12)).toBe(0);
    expect(u32(zip, 16)).toBe(0);
  });

  it("is deterministic for repeated calls with identical entries", () => {
    const a = createZipStore(entries);
    const b = createZipStore(entries);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it("supports UTF-8 entry names", () => {
    const zip = createZipStore([{ name: "café_帧.png", data: new Uint8Array([9]) }]);
    const nameLen = u16(zip, 26);
    const name = new TextDecoder().decode(zip.subarray(30, 30 + nameLen));
    expect(name).toBe("café_帧.png");
  });

  it("throws RangeError for more than 65535 entries", () => {
    const tooMany: ZipStoreEntry[] = Array.from({ length: 65536 }, (_, i) => ({
      name: `f${i}`,
      data: new Uint8Array(0),
    }));
    expect(() => createZipStore(tooMany)).toThrow(RangeError);
  });

  it("rejects empty and duplicate names", () => {
    expect(() => createZipStore([{ name: "", data: new Uint8Array(0) }])).toThrow(RangeError);
    expect(() =>
      createZipStore([
        { name: "a.png", data: new Uint8Array(0) },
        { name: "a.png", data: new Uint8Array(1) },
      ]),
    ).toThrow(RangeError);
  });
});
