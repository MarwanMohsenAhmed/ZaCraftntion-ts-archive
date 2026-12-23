// packages/renderer-three/src/png.ts
// Pure TypeScript PNG decoder (8-bit / selected lower & 16-bit depths) built on fflate's
// synchronous zlib inflate. Zero DOM / canvas / Node zlib dependencies, so it runs unchanged
// in browsers and Node.js.
//
// Decoded pixels are stored in standard top-down RGBA8, row-major image space:
//   data[(y * width + x) * 4 + channel], with (0, 0) at the visual TOP-LEFT of the image.
// Note: `blockAtlas.ts` stores its atlas buffer with flipY=false (image top row at high dataY).
// Callers copying decoded pixels into that atlas must flip Y accordingly (resourcePack.ts does).

import { unzlibSync } from "fflate";

export interface DecodedPng {
  width: number;
  height: number;
  /** RGBA8, row-major, top-down image space (y = 0 is the top row). */
  data: Uint8Array;
}

/** Maximum accepted width/height for a decoded PNG. */
export const PNG_MAX_DIMENSION = 2048;

const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CHANNELS_BY_COLOR_TYPE: Readonly<Record<number, number>> = {
  0: 1, // grayscale
  2: 3, // RGB
  3: 1, // palette index
  4: 2, // grayscale + alpha
  6: 4, // RGBA
};

const ALLOWED_DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

let crcTable: Uint32Array | undefined;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(bytes: Uint8Array, start: number, end: number): number {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = table[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! * 0x1000000 +
    ((bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!)
  );
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readSample(row: Uint8Array, rowOffset: number, sampleIndex: number, bitDepth: number): number {
  if (bitDepth === 8) return row[rowOffset + sampleIndex]!;
  const bitOffset = sampleIndex * bitDepth;
  const byte = row[rowOffset + (bitOffset >>> 3)]!;
  const shift = 8 - bitDepth - (bitOffset & 7);
  return (byte >>> shift) & ((1 << bitDepth) - 1);
}

/**
 * Decodes a PNG byte stream into top-down RGBA8 pixels.
 *
 * Supported:
 * - color types 0 (gray), 2 (RGB), 3 (palette + PLTE/tRNS), 4 (gray+alpha), 6 (RGBA)
 * - bit depths 1/2/4 (gray + palette), 8, and 16 (high byte is kept)
 * - non-interlaced images, all five PNG scanline filters
 * - tRNS transparency for grayscale, RGB, and palette images
 *
 * Rejected with a descriptive Error: bad signature, truncation, CRC mismatch, invalid
 * IHDR values, Adam7 interlacing, unsupported color type / bit depth, index out of range,
 * or invalid zlib data.
 */
export function decodePng(bytes: Uint8Array): DecodedPng {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error("PNG: input must be a Uint8Array");
  }
  if (bytes.length < PNG_SIGNATURE.length) {
    throw new Error("PNG: truncated file (missing 8-byte signature)");
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error("PNG: invalid signature (expected 89 50 4E 47 0D 0A 1A 0A)");
    }
  }

  interface Ihdr {
    width: number;
    height: number;
    bitDepth: number;
    colorType: number;
  }

  let ihdr: Ihdr | undefined;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idatChunks: Uint8Array[] = [];
  let sawIend = false;
  let pos = 8;
  let chunkIndex = 0;

  while (pos < bytes.length) {
    if (pos + 8 > bytes.length) {
      throw new Error("PNG: truncated chunk header");
    }
    const length = readU32(bytes, pos);
    const typeStart = pos + 4;
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    const crcEnd = dataEnd + 4;
    if (dataEnd < dataStart || crcEnd > bytes.length) {
      throw new Error(`PNG: truncated chunk at offset ${pos} (declared length ${length})`);
    }
    const type = String.fromCharCode(
      bytes[typeStart]!,
      bytes[typeStart + 1]!,
      bytes[typeStart + 2]!,
      bytes[typeStart + 3]!,
    );
    for (let i = 0; i < 4; i++) {
      const code = bytes[typeStart + i]!;
      const isLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
      if (!isLetter) {
        throw new Error(`PNG: invalid chunk type at offset ${pos}`);
      }
    }
    const expectedCrc = readU32(bytes, dataEnd);
    const actualCrc = crc32(bytes, typeStart, dataEnd);
    if (actualCrc !== expectedCrc) {
      throw new Error(`PNG: CRC mismatch in ${type} chunk`);
    }
    const data = bytes.subarray(dataStart, dataEnd);

    if (chunkIndex === 0 && type !== "IHDR") {
      throw new Error(`PNG: first chunk must be IHDR (found ${type})`);
    }

    switch (type) {
      case "IHDR": {
        if (ihdr) throw new Error("PNG: duplicate IHDR chunk");
        if (length !== 13) throw new Error(`PNG: invalid IHDR length ${length} (expected 13)`);
        const width = readU32(data, 0);
        const height = readU32(data, 4);
        const bitDepth = data[8]!;
        const colorType = data[9]!;
        const compression = data[10]!;
        const filterMethod = data[11]!;
        const interlace = data[12]!;
        if (width === 0 || height === 0) {
          throw new Error(`PNG: invalid image dimensions ${width}x${height}`);
        }
        if (width > PNG_MAX_DIMENSION || height > PNG_MAX_DIMENSION) {
          throw new Error(
            `PNG: image dimensions ${width}x${height} exceed maximum supported ${PNG_MAX_DIMENSION}`,
          );
        }
        const channels = CHANNELS_BY_COLOR_TYPE[colorType];
        if (channels === undefined) {
          throw new Error(`PNG: unsupported color type ${colorType}`);
        }
        const allowed = ALLOWED_DEPTHS[colorType];
        if (!allowed || !allowed.includes(bitDepth)) {
          throw new Error(`PNG: unsupported bit depth ${bitDepth} for color type ${colorType}`);
        }
        if (compression !== 0) {
          throw new Error(`PNG: unsupported compression method ${compression}`);
        }
        if (filterMethod !== 0) {
          throw new Error(`PNG: unsupported filter method ${filterMethod}`);
        }
        if (interlace === 1) {
          throw new Error("PNG: Adam7 interlaced images are not supported");
        }
        if (interlace !== 0) {
          throw new Error(`PNG: unsupported interlace method ${interlace}`);
        }
        ihdr = { width, height, bitDepth, colorType };
        break;
      }
      case "PLTE": {
        if (length === 0 || length % 3 !== 0 || length > 768) {
          throw new Error(`PNG: invalid PLTE length ${length}`);
        }
        palette = data.slice();
        break;
      }
      case "tRNS": {
        trns = data.slice();
        break;
      }
      case "IDAT": {
        idatChunks.push(data);
        break;
      }
      case "IEND": {
        if (length !== 0) throw new Error(`PNG: invalid IEND length ${length}`);
        sawIend = true;
        break;
      }
      default: {
        // Ancillary chunks (lowercase first letter) are ignored. Unknown critical chunks
        // (uppercase first letter) cannot be safely ignored.
        if (type.charCodeAt(0) < 97) {
          throw new Error(`PNG: unsupported critical chunk ${type}`);
        }
        break;
      }
    }

    chunkIndex++;
    pos = crcEnd;
    if (sawIend) break;
  }

  if (!ihdr) throw new Error("PNG: missing IHDR chunk");
  if (!sawIend) throw new Error("PNG: missing IEND chunk (truncated file)");
  if (idatChunks.length === 0) throw new Error("PNG: missing IDAT chunk");

  const { width, height, bitDepth, colorType } = ihdr;
  const channels = CHANNELS_BY_COLOR_TYPE[colorType]!;
  const bitsPerPixel = channels * bitDepth;
  const bytesPerRow = Math.ceil((width * bitsPerPixel) / 8);
  const filterBpp = Math.max(1, Math.ceil(bitsPerPixel / 8));

  let compressed: Uint8Array;
  if (idatChunks.length === 1) {
    compressed = idatChunks[0]!;
  } else {
    let total = 0;
    for (const chunk of idatChunks) total += chunk.length;
    compressed = new Uint8Array(total);
    let offset = 0;
    for (const chunk of idatChunks) {
      compressed.set(chunk, offset);
      offset += chunk.length;
    }
  }

  let inflated: Uint8Array;
  try {
    inflated = unzlibSync(compressed);
  } catch (error) {
    throw new Error(`PNG: failed to decompress IDAT stream (${errorMessage(error)})`);
  }

  const expectedLength = height * (bytesPerRow + 1);
  if (inflated.length < expectedLength) {
    throw new Error(
      `PNG: decompressed image data too short (got ${inflated.length} bytes, expected ${expectedLength})`,
    );
  }

  // Unfilter scanlines into raw bytes (still packed per bit depth).
  const raw = new Uint8Array(height * bytesPerRow);
  for (let y = 0; y < height; y++) {
    const scanStart = y * (bytesPerRow + 1);
    const filterType = inflated[scanStart]!;
    if (filterType > 4) {
      throw new Error(`PNG: invalid scanline filter ${filterType} on row ${y}`);
    }
    const outStart = y * bytesPerRow;
    for (let x = 0; x < bytesPerRow; x++) {
      const rawByte = inflated[scanStart + 1 + x]!;
      const left = x >= filterBpp ? raw[outStart + x - filterBpp]! : 0;
      const up = y > 0 ? raw[outStart - bytesPerRow + x]! : 0;
      const upperLeft = y > 0 && x >= filterBpp ? raw[outStart - bytesPerRow + x - filterBpp]! : 0;
      let value: number;
      switch (filterType) {
        case 0:
          value = rawByte;
          break;
        case 1:
          value = rawByte + left;
          break;
        case 2:
          value = rawByte + up;
          break;
        case 3:
          value = rawByte + Math.floor((left + up) / 2);
          break;
        case 4:
        default:
          value = rawByte + paethPredictor(left, up, upperLeft);
          break;
      }
      raw[outStart + x] = value & 0xff;
    }
  }

  const out = new Uint8Array(width * height * 4);
  const paletteCount = palette ? Math.floor(palette.length / 3) : 0;
  if (colorType === 3 && paletteCount === 0) {
    throw new Error("PNG: palette image is missing a valid PLTE chunk");
  }
  const trnsLength = trns ? trns.length : 0;
  const trnsGray = trns && trnsLength >= 2 ? (trns[0]! << 8) | trns[1]! : -1;
  const trnsR = trns && trnsLength >= 6 ? (trns[0]! << 8) | trns[1]! : -1;
  const trnsG = trns && trnsLength >= 6 ? (trns[2]! << 8) | trns[3]! : -1;
  const trnsB = trns && trnsLength >= 6 ? (trns[4]! << 8) | trns[5]! : -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * bytesPerRow;
    const outRowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const outOffset = outRowOffset + x * 4;
      switch (colorType) {
        case 0: {
          // Grayscale
          let gray: number;
          let alpha = 255;
          if (bitDepth === 16) {
            const sample = (raw[rowOffset + x * 2]! << 8) | raw[rowOffset + x * 2 + 1]!;
            gray = raw[rowOffset + x * 2]!;
            if (trnsGray >= 0 && sample === trnsGray) alpha = 0;
          } else if (bitDepth === 8) {
            const sample = raw[rowOffset + x]!;
            gray = sample;
            if (trnsGray >= 0 && sample === trnsGray) alpha = 0;
          } else {
            const sample = readSample(raw, rowOffset, x, bitDepth);
            const max = (1 << bitDepth) - 1;
            gray = Math.round((sample * 255) / max);
            if (trnsGray >= 0 && sample === trnsGray) alpha = 0;
          }
          out[outOffset] = gray;
          out[outOffset + 1] = gray;
          out[outOffset + 2] = gray;
          out[outOffset + 3] = alpha;
          break;
        }
        case 2: {
          // RGB (optionally with tRNS color key)
          if (bitDepth === 16) {
            const base = rowOffset + x * 6;
            const r16 = (raw[base]! << 8) | raw[base + 1]!;
            const g16 = (raw[base + 2]! << 8) | raw[base + 3]!;
            const b16 = (raw[base + 4]! << 8) | raw[base + 5]!;
            out[outOffset] = raw[base]!;
            out[outOffset + 1] = raw[base + 2]!;
            out[outOffset + 2] = raw[base + 4]!;
            out[outOffset + 3] =
              trnsR >= 0 && r16 === trnsR && g16 === trnsG && b16 === trnsB ? 0 : 255;
          } else {
            const base = rowOffset + x * 3;
            const r = raw[base]!;
            const g = raw[base + 1]!;
            const b = raw[base + 2]!;
            out[outOffset] = r;
            out[outOffset + 1] = g;
            out[outOffset + 2] = b;
            out[outOffset + 3] =
              trnsR >= 0 && r === trnsR && g === trnsG && b === trnsB ? 0 : 255;
          }
          break;
        }
        case 3: {
          // Palette index
          let index: number;
          if (bitDepth === 8) {
            index = raw[rowOffset + x]!;
          } else {
            index = readSample(raw, rowOffset, x, bitDepth);
          }
          if (index < 0 || index >= paletteCount) {
            throw new Error(
              `PNG: palette index ${index} out of range (palette has ${paletteCount} entries)`,
            );
          }
          const palOffset = index * 3;
          out[outOffset] = palette![palOffset]!;
          out[outOffset + 1] = palette![palOffset + 1]!;
          out[outOffset + 2] = palette![palOffset + 2]!;
          out[outOffset + 3] = index < trnsLength ? trns![index]! : 255;
          break;
        }
        case 4: {
          // Grayscale + alpha
          if (bitDepth === 16) {
            const base = rowOffset + x * 4;
            const gray = raw[base]!;
            out[outOffset] = gray;
            out[outOffset + 1] = gray;
            out[outOffset + 2] = gray;
            out[outOffset + 3] = raw[base + 2]!;
          } else {
            const base = rowOffset + x * 2;
            const gray = raw[base]!;
            out[outOffset] = gray;
            out[outOffset + 1] = gray;
            out[outOffset + 2] = gray;
            out[outOffset + 3] = raw[base + 1]!;
          }
          break;
        }
        case 6:
        default: {
          // RGBA
          if (bitDepth === 16) {
            const base = rowOffset + x * 8;
            out[outOffset] = raw[base]!;
            out[outOffset + 1] = raw[base + 2]!;
            out[outOffset + 2] = raw[base + 4]!;
            out[outOffset + 3] = raw[base + 6]!;
          } else {
            const base = rowOffset + x * 4;
            out[outOffset] = raw[base]!;
            out[outOffset + 1] = raw[base + 1]!;
            out[outOffset + 2] = raw[base + 2]!;
            out[outOffset + 3] = raw[base + 3]!;
          }
          break;
        }
      }
    }
  }

  return { width, height, data: out };
}
