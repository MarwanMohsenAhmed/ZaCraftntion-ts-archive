// packages/ui/src/editor/zipStore.ts
// Dependency-free store-only (method 0, no compression) ZIP writer.
// Output is deterministic: fixed DOS timestamp (1980-01-01 00:00:00),
// UTF-8 file names (flag bit 11), no extra fields, no comments.

export interface ZipStoreEntry {
  name: string;
  data: Uint8Array;
}

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const VERSION_NEEDED = 20;
const UTF8_FLAG = 0x0800;
const METHOD_STORE = 0;
// DOS date 1980-01-01: ((1980 - 1980) << 9) | (1 << 5) | 1
const FIXED_DOS_DATE = 0x0021;
const FIXED_DOS_TIME = 0x0000;
const MAX_ENTRIES = 0xffff;
const MAX_UINT32 = 0xffffffff;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** Standard IEEE 802.3 CRC-32 (check value 0xCBF43926 for "123456789"). */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface EncodedEntry {
  nameBytes: Uint8Array;
  data: Uint8Array;
  crc: number;
  localOffset: number;
}

function writeU16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value & 0xffff, true);
}

function writeU32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

export function createZipStore(entries: readonly ZipStoreEntry[]): Uint8Array {
  if (entries.length > MAX_ENTRIES) {
    throw new RangeError(
      `ZIP store supports at most ${MAX_ENTRIES} entries (received ${entries.length}).`,
    );
  }

  const encoder = new TextEncoder();
  const seenNames = new Set<string>();
  const encoded: EncodedEntry[] = [];
  const localParts: Array<{ nameBytes: Uint8Array; data: Uint8Array; crc: number }> = [];

  let localOffset = 0;
  for (const entry of entries) {
    if (typeof entry.name !== "string" || entry.name.length === 0) {
      throw new RangeError("ZIP entry names must be non-empty strings.");
    }
    if (seenNames.has(entry.name)) {
      throw new RangeError(`Duplicate ZIP entry name: ${entry.name}`);
    }
    seenNames.add(entry.name);
    const nameBytes = encoder.encode(entry.name);
    if (nameBytes.length > 0xffff) {
      throw new RangeError(`ZIP entry name too long: ${entry.name}`);
    }
    if (!(entry.data instanceof Uint8Array)) {
      throw new TypeError(`ZIP entry data must be a Uint8Array: ${entry.name}`);
    }
    if (entry.data.length > MAX_UINT32) {
      throw new RangeError(`ZIP entry too large: ${entry.name}`);
    }
    const crc = crc32(entry.data);
    encoded.push({ nameBytes, data: entry.data, crc, localOffset });
    localParts.push({ nameBytes, data: entry.data, crc });
    localOffset += 30 + nameBytes.length + entry.data.length;
    if (localOffset > MAX_UINT32) {
      throw new RangeError("ZIP archive exceeds 4 GiB limit.");
    }
  }

  let centralSize = 0;
  for (const item of encoded) {
    centralSize += 46 + item.nameBytes.length;
  }
  const centralOffset = localOffset;
  const totalSize = centralOffset + centralSize + 22;
  if (totalSize > MAX_UINT32) {
    throw new RangeError("ZIP archive exceeds 4 GiB limit.");
  }

  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);
  const bytes = output;

  // Local file headers + file data.
  let cursor = 0;
  for (const item of localParts) {
    writeU32(view, cursor + 0, LOCAL_FILE_HEADER_SIG);
    writeU16(view, cursor + 4, VERSION_NEEDED);
    writeU16(view, cursor + 6, UTF8_FLAG);
    writeU16(view, cursor + 8, METHOD_STORE);
    writeU16(view, cursor + 10, FIXED_DOS_TIME);
    writeU16(view, cursor + 12, FIXED_DOS_DATE);
    writeU32(view, cursor + 14, item.crc);
    writeU32(view, cursor + 18, item.data.length);
    writeU32(view, cursor + 22, item.data.length);
    writeU16(view, cursor + 26, item.nameBytes.length);
    writeU16(view, cursor + 28, 0);
    bytes.set(item.nameBytes, cursor + 30);
    bytes.set(item.data, cursor + 30 + item.nameBytes.length);
    cursor += 30 + item.nameBytes.length + item.data.length;
  }

  // Central directory.
  for (const item of encoded) {
    writeU32(view, cursor + 0, CENTRAL_DIR_HEADER_SIG);
    writeU16(view, cursor + 4, VERSION_NEEDED); // version made by
    writeU16(view, cursor + 6, VERSION_NEEDED);
    writeU16(view, cursor + 8, UTF8_FLAG);
    writeU16(view, cursor + 10, METHOD_STORE);
    writeU16(view, cursor + 12, FIXED_DOS_TIME);
    writeU16(view, cursor + 14, FIXED_DOS_DATE);
    writeU32(view, cursor + 16, item.crc);
    writeU32(view, cursor + 20, item.data.length);
    writeU32(view, cursor + 24, item.data.length);
    writeU16(view, cursor + 28, item.nameBytes.length);
    writeU16(view, cursor + 30, 0);
    writeU16(view, cursor + 32, 0);
    writeU16(view, cursor + 34, 0);
    writeU16(view, cursor + 36, 0);
    writeU32(view, cursor + 38, 0);
    writeU32(view, cursor + 42, item.localOffset);
    bytes.set(item.nameBytes, cursor + 46);
    cursor += 46 + item.nameBytes.length;
  }

  // End of central directory record.
  writeU32(view, cursor + 0, END_OF_CENTRAL_DIR_SIG);
  writeU16(view, cursor + 4, 0);
  writeU16(view, cursor + 6, 0);
  writeU16(view, cursor + 8, encoded.length);
  writeU16(view, cursor + 10, encoded.length);
  writeU32(view, cursor + 12, centralSize);
  writeU32(view, cursor + 16, centralOffset);
  writeU16(view, cursor + 20, 0);

  return output;
}
