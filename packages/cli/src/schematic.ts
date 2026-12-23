import { gunzipSync } from "node:zlib";

/**
 * Pure NBT (Named Binary Tag) parser with Sponge `.schem` (v2/v3) and
 * vanilla structure `.nbt` conversion into a schematic description.
 */

export type NbtLong = number | bigint;

export interface ParsedNbt {
  readonly name: string;
  readonly value: Record<string, unknown>;
}

export interface ImportedSchematicBlock {
  readonly pos: [number, number, number];
  readonly blockId: string;
  readonly props?: Readonly<Record<string, string>>;
}

export interface ImportedSchematic {
  readonly format: "sponge-schem" | "structure-nbt";
  readonly width: number;
  readonly height: number;
  readonly length: number;
  readonly blocks: ImportedSchematicBlock[];
  readonly paletteSize: number;
}

const TAG_END = 0;
const TAG_BYTE = 1;
const TAG_SHORT = 2;
const TAG_INT = 3;
const TAG_LONG = 4;
const TAG_FLOAT = 5;
const TAG_DOUBLE = 6;
const TAG_BYTE_ARRAY = 7;
const TAG_STRING = 8;
const TAG_LIST = 9;
const TAG_COMPOUND = 10;
const TAG_INT_ARRAY = 11;
const TAG_LONG_ARRAY = 12;

const MAX_NBT_DEPTH = 512;
const MAX_AXIS = 4096;
const MAX_VOLUME = 1_000_000;
const MAX_STRUCTURE_BLOCKS = 1_000_000;
const AIR_BLOCK_ID = "minecraft:air";
const BLOCK_ID_RE = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Gunzips NBT bytes when they start with the gzip magic bytes (0x1f 0x8b);
 * otherwise returns the input unchanged.
 */
export function gunzipIfNeeded(bytes: Uint8Array): Uint8Array {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      const inflated = gunzipSync(bytes);
      return new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    } catch (err) {
      throw new Error(`Failed to gunzip NBT data: ${getErrorMessage(err)}`);
    }
  }
  return bytes;
}

class NbtReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private offset = 0;

  public constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  public get remaining(): number {
    return this.bytes.length - this.offset;
  }

  public get position(): number {
    return this.offset;
  }

  private require(size: number, what: string): void {
    if (size < 0 || this.offset + size > this.bytes.length) {
      throw new Error(
        `Truncated NBT data while reading ${what} at offset ${this.offset}: needed ${size} byte${size === 1 ? "" : "s"}, ${this.remaining} remaining.`
      );
    }
  }

  public readU8(what: string): number {
    this.require(1, what);
    const value = this.view.getUint8(this.offset);
    this.offset += 1;
    return value;
  }

  public readI8(what: string): number {
    this.require(1, what);
    const value = this.view.getInt8(this.offset);
    this.offset += 1;
    return value;
  }

  public readI16(what: string): number {
    this.require(2, what);
    const value = this.view.getInt16(this.offset, false);
    this.offset += 2;
    return value;
  }

  public readU16(what: string): number {
    this.require(2, what);
    const value = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return value;
  }

  public readI32(what: string): number {
    this.require(4, what);
    const value = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return value;
  }

  public readI64(what: string): NbtLong {
    this.require(8, what);
    const value = this.view.getBigInt64(this.offset, false);
    this.offset += 8;
    return value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT
      ? Number(value)
      : value;
  }

  public readF32(what: string): number {
    this.require(4, what);
    const value = this.view.getFloat32(this.offset, false);
    this.offset += 4;
    return value;
  }

  public readF64(what: string): number {
    this.require(8, what);
    const value = this.view.getFloat64(this.offset, false);
    this.offset += 8;
    return value;
  }

  public readString(what: string): string {
    const length = this.readU16(`${what} length`);
    this.require(length, what);
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    try {
      return UTF8_DECODER.decode(slice);
    } catch (err) {
      throw new Error(
        `Invalid UTF-8 in NBT ${what} at offset ${this.offset - length}: ${getErrorMessage(err)}`
      );
    }
  }

  public readLength(what: string, minElementBytes: number): number {
    const length = this.readI32(`${what} length`);
    if (length < 0) {
      throw new Error(`Invalid negative ${what} length ${length} at offset ${this.offset - 4}.`);
    }
    if (minElementBytes > 0 && length > Math.floor(this.remaining / minElementBytes)) {
      throw new Error(
        `Truncated NBT data: ${what} declares ${length} element${length === 1 ? "" : "s"} but only ${this.remaining} byte${this.remaining === 1 ? "" : "s"} remain at offset ${this.offset}.`
      );
    }
    return length;
  }

  public readPayload(type: number, depth: number): unknown {
    if (depth > MAX_NBT_DEPTH) {
      throw new Error(`NBT nesting exceeds maximum depth ${MAX_NBT_DEPTH}.`);
    }
    switch (type) {
      case TAG_BYTE:
        return this.readI8("TAG_Byte");
      case TAG_SHORT:
        return this.readI16("TAG_Short");
      case TAG_INT:
        return this.readI32("TAG_Int");
      case TAG_LONG:
        return this.readI64("TAG_Long");
      case TAG_FLOAT:
        return this.readF32("TAG_Float");
      case TAG_DOUBLE:
        return this.readF64("TAG_Double");
      case TAG_BYTE_ARRAY: {
        const length = this.readLength("TAG_Byte_Array", 1);
        this.require(length, "TAG_Byte_Array payload");
        const out = this.bytes.slice(this.offset, this.offset + length);
        this.offset += length;
        return out;
      }
      case TAG_STRING:
        return this.readString("TAG_String");
      case TAG_LIST: {
        const elementType = this.readU8("TAG_List element type");
        if (elementType > TAG_LONG_ARRAY) {
          throw new Error(
            `Unsupported NBT tag type ${elementType} in TAG_List at offset ${this.offset - 1}.`
          );
        }
        if (elementType === TAG_END) {
          const length = this.readI32("TAG_List length");
          if (length !== 0) {
            throw new Error(
              `Invalid TAG_List of TAG_End with length ${length} at offset ${this.offset - 4}.`
            );
          }
          return [];
        }
        const length = this.readLength("TAG_List", 1);
        const out: unknown[] = [];
        for (let i = 0; i < length; i++) {
          out.push(this.readPayload(elementType, depth + 1));
        }
        return out;
      }
      case TAG_COMPOUND: {
        const out: Record<string, unknown> = {};
        while (true) {
          const tagType = this.readU8("TAG_Compound child tag type");
          if (tagType === TAG_END) {
            return out;
          }
          if (tagType > TAG_LONG_ARRAY) {
            throw new Error(
              `Unsupported NBT tag type ${tagType} in TAG_Compound at offset ${this.offset - 1}.`
            );
          }
          const name = this.readString("TAG_Compound child name");
          out[name] = this.readPayload(tagType, depth + 1);
        }
      }
      case TAG_INT_ARRAY: {
        const length = this.readLength("TAG_Int_Array", 4);
        const out: number[] = [];
        for (let i = 0; i < length; i++) {
          out.push(this.readI32("TAG_Int_Array element"));
        }
        return out;
      }
      case TAG_LONG_ARRAY: {
        const length = this.readLength("TAG_Long_Array", 8);
        const out: NbtLong[] = [];
        for (let i = 0; i < length; i++) {
          out.push(this.readI64("TAG_Long_Array element"));
        }
        return out;
      }
      default:
        throw new Error(
          `Unsupported NBT tag type ${type} at offset ${this.offset - 1}.`
        );
    }
  }
}

/**
 * Parses big-endian NBT bytes (optionally gzip-compressed). Returns the root
 * compound name and value.
 */
export function parseNbt(bytes: Uint8Array): ParsedNbt {
  const data = gunzipIfNeeded(bytes);
  if (data.length === 0) {
    throw new Error("Empty NBT data: expected a root TAG_Compound (10).");
  }
  const reader = new NbtReader(data);
  const rootType = reader.readU8("root tag type");
  if (rootType === TAG_END) {
    throw new Error("Invalid NBT root tag: found TAG_End (0), expected TAG_Compound (10).");
  }
  if (rootType > TAG_LONG_ARRAY) {
    throw new Error(
      `Unsupported NBT root tag type ${rootType} at offset 0; expected TAG_Compound (10).`
    );
  }
  if (rootType !== TAG_COMPOUND) {
    throw new Error(
      `Unsupported NBT root tag type ${rootType}: expected TAG_Compound (10).`
    );
  }
  const name = reader.readString("root tag name");
  const value = reader.readPayload(TAG_COMPOUND, 0);
  if (reader.remaining > 0) {
    throw new Error(
      `Malformed NBT: ${reader.remaining} trailing byte${reader.remaining === 1 ? "" : "s"} after root compound at offset ${reader.position}.`
    );
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Malformed NBT: root compound did not produce an object.");
  }
  return { name, value: value as Record<string, unknown> };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
}

function hasAll(root: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => key in root);
}

function hasAny(root: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => key in root);
}

function toSafeInteger(value: unknown, label: string): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`Invalid ${label}: expected a safe integer, got ${String(value)}.`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === "bigint") {
    if (value < MIN_SAFE_BIGINT || value > MAX_SAFE_BIGINT) {
      throw new Error(`Invalid ${label}: integer ${value.toString()} is outside the safe range.`);
    }
    return Number(value);
  }
  throw new Error(`Invalid ${label}: expected an integer, got ${typeof value}.`);
}

function toPositiveDimension(value: unknown, label: string): number {
  const n = toSafeInteger(value, label);
  if (n <= 0) {
    throw new Error(`Invalid ${label}: expected a positive integer, got ${n}.`);
  }
  if (n > MAX_AXIS) {
    throw new Error(
      `Invalid ${label}: ${n} exceeds the maximum supported dimension of ${MAX_AXIS}.`
    );
  }
  return n;
}

function validateVolume(width: number, height: number, length: number): number {
  const volume = width * height * length;
  if (!Number.isSafeInteger(volume) || volume > MAX_VOLUME) {
    throw new Error(
      `Schematic volume ${volume} (${width}x${height}x${length}) exceeds the maximum supported volume of ${MAX_VOLUME} blocks.`
    );
  }
  return volume;
}

function parseBlockState(
  raw: string,
  label: string
): { readonly blockId: string; readonly props?: Record<string, string> } {
  const state = raw.trim();
  if (state.length === 0) {
    throw new Error(`Invalid ${label}: empty block state string.`);
  }
  const open = state.indexOf("[");
  const close = state.indexOf("]");
  if (open === -1 && close === -1) {
    if (!BLOCK_ID_RE.test(state)) {
      throw new Error(`Invalid ${label} "${raw}": expected a namespaced block id like "minecraft:stone".`);
    }
    return { blockId: state };
  }
  if (open === -1 || close !== state.length - 1 || close < open) {
    throw new Error(`Invalid ${label} "${raw}": malformed block state properties.`);
  }
  const blockId = state.slice(0, open).trim();
  if (!BLOCK_ID_RE.test(blockId)) {
    throw new Error(`Invalid ${label} "${raw}": expected a namespaced block id before "[".`);
  }
  const propsPart = state.slice(open + 1, close).trim();
  if (propsPart.length === 0) {
    return { blockId };
  }
  const props: Record<string, string> = {};
  for (const rawEntry of propsPart.split(",")) {
    const entry = rawEntry.trim();
    const eq = entry.indexOf("=");
    if (eq === -1) {
      throw new Error(
        `Invalid ${label} "${raw}": property entry "${entry}" must be in key=value form.`
      );
    }
    const key = entry.slice(0, eq).trim();
    const value = entry.slice(eq + 1).trim();
    if (key.length === 0 || value.length === 0) {
      throw new Error(
        `Invalid ${label} "${raw}": property entry "${entry}" must have a non-empty key and value.`
      );
    }
    if (/[[\],=]/.test(key) || /[[\],=]/.test(value)) {
      throw new Error(
        `Invalid ${label} "${raw}": property "${entry}" contains an illegal character.`
      );
    }
    if (Object.prototype.hasOwnProperty.call(props, key)) {
      throw new Error(`Invalid ${label} "${raw}": duplicate property "${key}".`);
    }
    props[key] = value;
  }
  return { blockId, props };
}

interface PaletteBlock {
  readonly blockId: string;
  readonly props?: Record<string, string>;
}

function isAirBlock(block: PaletteBlock): boolean {
  return block.blockId === AIR_BLOCK_ID;
}

function parseSpongeSchematic(root: Record<string, unknown>): ImportedSchematic {
  const width = toPositiveDimension(root["Width"], "Width");
  const height = toPositiveDimension(root["Height"], "Height");
  const length = toPositiveDimension(root["Length"], "Length");
  const volume = validateVolume(width, height, length);

  const rawPalette = root["Palette"];
  if (!isPlainRecord(rawPalette)) {
    throw new Error("Invalid Sponge schematic: Palette must be a TAG_Compound.");
  }
  const stateEntries = Object.entries(rawPalette);
  if (stateEntries.length === 0) {
    throw new Error("Invalid Sponge schematic: Palette is empty.");
  }
  const paletteByIndex = new Map<number, PaletteBlock>();
  for (const [stateString, rawIndex] of stateEntries) {
    const index = toSafeInteger(rawIndex, `Palette index for "${stateString}"`);
    if (index < 0) {
      throw new Error(
        `Invalid Sponge schematic: Palette index for "${stateString}" must be non-negative, got ${index}.`
      );
    }
    if (paletteByIndex.has(index)) {
      throw new Error(`Invalid Sponge schematic: duplicate Palette index ${index}.`);
    }
    const parsed = parseBlockState(stateString, "Sponge Palette state");
    paletteByIndex.set(
      index,
      parsed.props !== undefined
        ? { blockId: parsed.blockId, props: parsed.props }
        : { blockId: parsed.blockId }
    );
  }

  const rawBlockData = root["BlockData"];
  if (!(rawBlockData instanceof Uint8Array)) {
    throw new Error("Invalid Sponge schematic: BlockData must be a TAG_Byte_Array.");
  }

  const blocks: ImportedSchematicBlock[] = [];
  let byteOffset = 0;
  let blockIndex = 0;
  while (byteOffset < rawBlockData.length) {
    let value = 0;
    let shift = 0;
    let terminated = false;
    while (byteOffset < rawBlockData.length) {
      const byte = rawBlockData[byteOffset] ?? 0;
      byteOffset += 1;
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) {
        terminated = true;
        break;
      }
      shift += 7;
      if (shift > 35) {
        throw new Error(
          `Invalid Sponge schematic: BlockData varint starting near byte ${byteOffset} is too long.`
        );
      }
    }
    if (!terminated) {
      throw new Error(
        `Invalid Sponge schematic: truncated BlockData varint at byte ${byteOffset - 1}.`
      );
    }
    if (blockIndex >= volume) {
      throw new Error(
        `Invalid Sponge schematic: BlockData contains more than ${volume} entries for ${width}x${height}x${length}.`
      );
    }
    const paletteEntry = paletteByIndex.get(value);
    if (paletteEntry === undefined) {
      throw new Error(
        `Invalid Sponge schematic: BlockData entry ${blockIndex} references unknown palette index ${value}.`
      );
    }
    if (!isAirBlock(paletteEntry)) {
      // Sponge index order: x + z * width + y * width * length.
      const x = blockIndex % width;
      const z = Math.floor(blockIndex / width) % length;
      const y = Math.floor(blockIndex / (width * length));
      blocks.push({
        pos: [x, y, z],
        blockId: paletteEntry.blockId,
        ...(paletteEntry.props !== undefined ? { props: paletteEntry.props } : {}),
      });
    }
    blockIndex += 1;
  }
  if (blockIndex !== volume) {
    throw new Error(
      `Invalid Sponge schematic: BlockData contains ${blockIndex} entries but ${volume} are required for ${width}x${height}x${length}.`
    );
  }

  return {
    format: "sponge-schem",
    width,
    height,
    length,
    blocks,
    paletteSize: stateEntries.length,
  };
}

function parseStructurePalette(rawPalette: unknown): PaletteBlock[] {
  if (!Array.isArray(rawPalette)) {
    throw new Error("Invalid structure NBT: palette must be a TAG_List.");
  }
  if (rawPalette.length === 0) {
    throw new Error("Invalid structure NBT: palette is empty.");
  }
  const palette: PaletteBlock[] = [];
  for (let i = 0; i < rawPalette.length; i++) {
    const entry = rawPalette[i];
    if (!isPlainRecord(entry)) {
      throw new Error(`Invalid structure NBT: palette[${i}] must be a TAG_Compound.`);
    }
    const rawName = entry["Name"];
    if (typeof rawName !== "string" || rawName.trim().length === 0) {
      throw new Error(`Invalid structure NBT: palette[${i}].Name must be a non-empty string.`);
    }
    const name = rawName.trim();
    if (!BLOCK_ID_RE.test(name)) {
      throw new Error(
        `Invalid structure NBT: palette[${i}].Name "${rawName}" is not a valid namespaced block id.`
      );
    }
    let props: Record<string, string> | undefined;
    const rawProps = entry["Properties"];
    if (rawProps !== undefined) {
      if (!isPlainRecord(rawProps)) {
        throw new Error(
          `Invalid structure NBT: palette[${i}].Properties must be a TAG_Compound of strings.`
        );
      }
      const entries = Object.entries(rawProps);
      if (entries.length > 0) {
        props = {};
        for (const [key, value] of entries) {
          if (key.length === 0) {
            throw new Error(`Invalid structure NBT: palette[${i}].Properties has an empty key.`);
          }
          if (typeof value !== "string") {
            throw new Error(
              `Invalid structure NBT: palette[${i}].Properties["${key}"] must be a string.`
            );
          }
          props[key] = value;
        }
      }
    }
    palette.push(props !== undefined ? { blockId: name, props } : { blockId: name });
  }
  return palette;
}

function readIntVec3(value: unknown, label: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`Invalid ${label}: expected a TAG_List of 3 integers.`);
  }
  return [
    toSafeInteger(value[0], `${label}[0]`),
    toSafeInteger(value[1], `${label}[1]`),
    toSafeInteger(value[2], `${label}[2]`),
  ];
}

function parseStructureNbt(root: Record<string, unknown>): ImportedSchematic {
  const size = readIntVec3(root["size"], "size");
  const [width, height, length] = size;
  if (width <= 0 || height <= 0 || length <= 0) {
    throw new Error(
      `Invalid structure NBT: size dimensions must be positive, got [${width}, ${height}, ${length}].`
    );
  }
  if (width > MAX_AXIS || height > MAX_AXIS || length > MAX_AXIS) {
    throw new Error(
      `Invalid structure NBT: size [${width}, ${height}, ${length}] exceeds the maximum supported dimension of ${MAX_AXIS} per axis.`
    );
  }
  validateVolume(width, height, length);

  const palette = parseStructurePalette(root["palette"]);
  const rawBlocks = root["blocks"];
  if (!Array.isArray(rawBlocks)) {
    throw new Error("Invalid structure NBT: blocks must be a TAG_List.");
  }
  if (rawBlocks.length > MAX_STRUCTURE_BLOCKS) {
    throw new Error(
      `Invalid structure NBT: blocks list contains ${rawBlocks.length} entries, exceeding the maximum of ${MAX_STRUCTURE_BLOCKS}.`
    );
  }

  const blocks: ImportedSchematicBlock[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const entry = rawBlocks[i];
    if (!isPlainRecord(entry)) {
      throw new Error(`Invalid structure NBT: blocks[${i}] must be a TAG_Compound.`);
    }
    const pos = readIntVec3(entry["pos"], `blocks[${i}].pos`);
    const [x, y, z] = pos;
    if (x < 0 || x >= width || y < 0 || y >= height || z < 0 || z >= length) {
      throw new Error(
        `Invalid structure NBT: blocks[${i}].pos [${x}, ${y}, ${z}] is outside size [${width}, ${height}, ${length}].`
      );
    }
    const state = toSafeInteger(entry["state"], `blocks[${i}].state`);
    if (state < 0 || state >= palette.length) {
      throw new Error(
        `Invalid structure NBT: blocks[${i}].state ${state} is outside palette range 0..${palette.length - 1}.`
      );
    }
    const paletteEntry = palette[state];
    if (paletteEntry === undefined) {
      throw new Error(`Invalid structure NBT: blocks[${i}].state ${state} has no palette entry.`);
    }
    if (!isAirBlock(paletteEntry)) {
      blocks.push({
        pos: [x, y, z],
        blockId: paletteEntry.blockId,
        ...(paletteEntry.props !== undefined ? { props: paletteEntry.props } : {}),
      });
    }
  }

  return {
    format: "structure-nbt",
    width,
    height,
    length,
    blocks,
    paletteSize: palette.length,
  };
}

function unwrapStructureRoot(root: Record<string, unknown>): Record<string, unknown> | undefined {
  if (hasAll(root, ["size", "palette", "blocks"])) {
    return root;
  }
  for (const value of Object.values(root)) {
    if (isPlainRecord(value) && hasAll(value, ["size", "palette", "blocks"])) {
      return value;
    }
  }
  return undefined;
}

const SPONGE_KEYS = ["Width", "Height", "Length", "Palette", "BlockData"] as const;
const STRUCTURE_KEYS = ["size", "palette", "blocks"] as const;

/**
 * Parses a Sponge `.schem` (v2/v3) or vanilla structure `.nbt` payload into a
 * format-neutral schematic description. Air blocks are filtered out.
 */
export function parseSchematic(bytes: Uint8Array, fileName?: string): ImportedSchematic {
  const label = fileName !== undefined ? `"${fileName}"` : "schematic";
  let parsed: ParsedNbt;
  try {
    parsed = parseNbt(bytes);
  } catch (err) {
    throw new Error(`Failed to parse ${label} as NBT: ${getErrorMessage(err)}`);
  }
  const root = parsed.value;

  if (hasAll(root, SPONGE_KEYS)) {
    try {
      return parseSpongeSchematic(root);
    } catch (err) {
      throw new Error(`Failed to parse ${label} as Sponge schematic: ${getErrorMessage(err)}`);
    }
  }

  const structureRoot = unwrapStructureRoot(root);
  if (structureRoot !== undefined) {
    try {
      return parseStructureNbt(structureRoot);
    } catch (err) {
      throw new Error(`Failed to parse ${label} as structure NBT: ${getErrorMessage(err)}`);
    }
  }

  if (hasAny(root, SPONGE_KEYS)) {
    const missing = SPONGE_KEYS.filter((key) => !(key in root));
    throw new Error(
      `Unsupported schematic ${label}: Sponge .schem is missing required tag${missing.length === 1 ? "" : "s"} ${missing.join(", ")}.`
    );
  }
  if (hasAny(root, STRUCTURE_KEYS)) {
    const missing = STRUCTURE_KEYS.filter((key) => !(key in root));
    throw new Error(
      `Unsupported structure NBT ${label}: missing required tag${missing.length === 1 ? "" : "s"} ${missing.join(", ")}.`
    );
  }
  throw new Error(
    `Unsupported schematic ${label}: expected a Sponge .schem (Width/Height/Length/Palette/BlockData) or structure NBT (size/palette/blocks).`
  );
}
