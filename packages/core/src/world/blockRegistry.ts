// packages/core/src/world/blockRegistry.ts
// Unified Structure-of-Arrays (SoA) BlockRegistry indexed by session u16 BlockStateId.
// Single source of truth for lighting opacity/directional occlusion, emission,
// render layer, physics flags, hardness, tool tags, and string-palette mapping.
// Fixes the legacy blockAtlas.ts + voxelLighting.ts bug where torches, lanterns,
// slabs, stairs, doors, fences, flowers, and non-oak leaves were marked opaque.

import { fnv1a32String } from "./rng.js";

export type RenderLayerCode = 0 | 1 | 2 | 3 | 4;
export const LAYER_NONE: RenderLayerCode = 0;
export const LAYER_OPAQUE: RenderLayerCode = 1;
export const LAYER_CUTOUT: RenderLayerCode = 2;
export const LAYER_TRANSLUCENT: RenderLayerCode = 3;
export const LAYER_EMISSIVE: RenderLayerCode = 4;

// 6-bit directional light occlusion mask (matches +X, -X, +Y, -Y, +Z, -Z faces).
export const FACE_PX = 1 << 0; // east (+X)
export const FACE_NX = 1 << 1; // west (-X)
export const FACE_PY = 1 << 2; // top (+Y)
export const FACE_NY = 1 << 3; // bottom (-Y)
export const FACE_PZ = 1 << 4; // south (+Z)
export const FACE_NZ = 1 << 5; // north (-Z)
export const FACE_ALL = 0x3f;
export const FACE_NONE = 0;

// State flags (Uint16Array)
export const FLAG_FULL_CUBE = 1 << 0;
export const FLAG_SOLID_COLLISION = 1 << 1;
export const FLAG_FLUID = 1 << 2;
export const FLAG_REPLACEABLE = 1 << 3;
export const FLAG_RANDOM_TICK = 1 << 4;
export const FLAG_HAS_BLOCK_ENTITY = 1 << 5;
export const FLAG_FLAMMABLE = 1 << 6;
export const FLAG_MOTION_BLOCKING = 1 << 7;
export const FLAG_LIGHT_OCCLUDING = 1 << 8;

// Tool tag codes (Uint8Array)
export const TOOL_NONE = 0;
export const TOOL_PICKAXE = 1;
export const TOOL_AXE = 2;
export const TOOL_SHOVEL = 3;
export const TOOL_HOE = 4;
export const TOOL_SHEARS = 5;

// Shape ID codes (Uint16Array)
export const SHAPE_NONE = 0;
export const SHAPE_CUBE = 1;
export const SHAPE_SLAB_BOTTOM = 2;
export const SHAPE_SLAB_TOP = 3;
export const SHAPE_STAIRS = 4;
export const SHAPE_FENCE = 5;
export const SHAPE_WALL = 6;
export const SHAPE_DOOR = 7;
export const SHAPE_TRAPDOOR = 8;
export const SHAPE_TORCH = 9;
export const SHAPE_LANTERN = 10;
export const SHAPE_CROSS = 11;
export const SHAPE_FLUID = 12;

export interface BlockStateEntry {
  readonly stateId: number;
  readonly id: string; // canonical namespaced id, e.g. "minecraft:stone"
  readonly props?: Readonly<Record<string, string>>;
  readonly key: string; // canonical palette string, e.g. "minecraft:redstone_lamp[lit=true]"
}

export function normalizeBlockId(rawId: string): string {
  const trimmed = rawId.trim().toLowerCase();
  if (trimmed.length === 0) return "minecraft:air";
  const ns = trimmed.includes(":") ? trimmed : `minecraft:${trimmed}`;
  const path = ns.slice(ns.indexOf(":") + 1);
  if (path === "air" || path === "cave_air" || path === "void_air") {
    return "minecraft:air";
  }
  return ns;
}

export function stripNamespace(canonicalId: string): string {
  const idx = canonicalId.indexOf(":");
  return idx === -1 ? canonicalId : canonicalId.slice(idx + 1);
}

export function canonicalizeProps(
  props?: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined {
  if (!props) return undefined;
  const keys = Object.keys(props)
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length > 0)
    .sort();
  if (keys.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const k of keys) {
    // find original key case-insensitively
    for (const orig of Object.keys(props)) {
      if (orig.trim().toLowerCase() === k) {
        out[k] = String(props[orig]).trim().toLowerCase();
        break;
      }
    }
  }
  return out;
}

export function formatPaletteKey(
  rawId: string,
  props?: Readonly<Record<string, string>>,
): string {
  const id = normalizeBlockId(rawId);
  if (id === "minecraft:air") return "minecraft:air";
  const cProps = canonicalizeProps(props);
  if (!cProps) return id;
  const parts = Object.keys(cProps).map((k) => `${k}=${cProps[k]}`);
  return `${id}[${parts.join(",")}]`;
}

export function parsePaletteKey(key: string): { id: string; props?: Record<string, string> } {
  const trimmed = key.trim();
  const bracket = trimmed.indexOf("[");
  if (bracket === -1 || !trimmed.endsWith("]")) {
    return { id: normalizeBlockId(trimmed) };
  }
  const id = normalizeBlockId(trimmed.slice(0, bracket));
  const inner = trimmed.slice(bracket + 1, -1).trim();
  if (inner.length === 0) return { id };
  const props: Record<string, string> = {};
  for (const pair of inner.split(",")) {
    const eq = pair.indexOf("=");
    if (eq > 0) {
      props[pair.slice(0, eq).trim().toLowerCase()] = pair.slice(eq + 1).trim().toLowerCase();
    }
  }
  return { id, props };
}

const NON_SOLID_EXACT = new Set([
  "air", "cave_air", "void_air",
  "water", "flowing_water", "lava", "flowing_lava", "bubble_column",
  "torch", "wall_torch", "soul_torch", "soul_wall_torch", "redstone_torch", "redstone_wall_torch",
  "lantern", "soul_lantern",
  "grass", "short_grass", "tall_grass", "fern", "large_fern", "dead_bush",
  "seagrass", "tall_seagrass", "kelp", "kelp_plant",
  "dandelion", "poppy", "blue_orchid", "orchid", "allium", "azure_bluet",
  "red_tulip", "orange_tulip", "white_tulip", "pink_tulip",
  "oxeye_daisy", "cornflower", "lily_of_the_valley", "wither_rose",
  "sunflower", "lilac", "rose_bush", "peony", "torchflower", "pitcher_plant",
  "brown_mushroom", "red_mushroom", "crimson_fungus", "warped_fungus",
  "crimson_roots", "warped_roots", "nether_sprouts", "pink_petals",
  "redstone_wire", "lever", "vine", "glow_lichen", "hanging_roots",
  "sugar_cane", "wheat", "carrots", "carrot", "potatoes", "potato", "beetroots", "beetroot",
  "nether_wart", "melon_stem", "pumpkin_stem", "attached_melon_stem", "attached_pumpkin_stem",
  "sweet_berry_bush", "cocoa", "lily_pad",
  "rail", "powered_rail", "detector_rail", "activator_rail",
]);

const NON_SOLID_SUFFIXES = [
  "_torch", "_lantern", "_sapling", "_flower", "_tulip", "_mushroom",
  "_crop", "_crops", "_plant", "_grass", "_fern", "_bush",
  "_roots", "_sprouts", "_button", "_pressure_plate", "_sign", "_banner",
];

function isCrossOrPlant(path: string): boolean {
  if (NON_SOLID_EXACT.has(path)) return true;
  if (path === "melon_stem" || path === "pumpkin_stem") return true;
  for (const suffix of NON_SOLID_SUFFIXES) {
    if (path.endsWith(suffix)) return true;
  }
  return false;
}

function isLeaves(path: string): boolean {
  return path.endsWith("_leaves") || path === "leaves";
}

function isIce(path: string): boolean {
  return path === "ice" || path === "packed_ice" || path === "blue_ice" || path === "frosted_ice";
}

function isWater(path: string): boolean {
  return path === "water" || path === "flowing_water";
}

function isLava(path: string): boolean {
  return path === "lava" || path === "flowing_lava";
}

function isGlass(path: string): boolean {
  return path === "glass" || path.endsWith("_glass") || path.endsWith("_glass_pane");
}

/**
 * Pure Structure-of-Arrays block state registry.
 * Grows dynamically up to 65,535 states while exposing O(1) typed arrays.
 */
export class BlockRegistry {
  private readonly keyToId = new Map<string, number>();
  private readonly entries: BlockStateEntry[] = [];
  private capacity = 256;

  stateOpacity: Uint8Array;
  stateLightFaceMask: Uint8Array;
  stateEmission: Uint8Array;
  stateRenderLayer: Uint8Array;
  stateFlags: Uint16Array;
  stateHardness: Float32Array;
  stateToolTag: Uint8Array;
  stateShapeId: Uint16Array;

  constructor() {
    this.stateOpacity = new Uint8Array(this.capacity);
    this.stateLightFaceMask = new Uint8Array(this.capacity);
    this.stateEmission = new Uint8Array(this.capacity);
    this.stateRenderLayer = new Uint8Array(this.capacity);
    this.stateFlags = new Uint16Array(this.capacity);
    this.stateHardness = new Float32Array(this.capacity);
    this.stateToolTag = new Uint8Array(this.capacity);
    this.stateShapeId = new Uint16Array(this.capacity);

    // State 0 is permanently minecraft:air
    this.entries.push({ stateId: 0, id: "minecraft:air", key: "minecraft:air" });
    this.keyToId.set("minecraft:air", 0);
    this.stateFlags[0] = FLAG_REPLACEABLE;
    this.stateRenderLayer[0] = LAYER_NONE;
    this.stateShapeId[0] = SHAPE_NONE;
    this.stateOpacity[0] = 0;
    this.stateLightFaceMask[0] = FACE_NONE;
  }

  get count(): number {
    return this.entries.length;
  }

  getEntry(stateId: number): BlockStateEntry | undefined {
    return this.entries[stateId];
  }

  getPaletteKeys(): string[] {
    return this.entries.map((e) => e.key);
  }

  getStateId(rawId: string, props?: Readonly<Record<string, string>>): number {
    const key = formatPaletteKey(rawId, props);
    const existing = this.keyToId.get(key);
    if (existing !== undefined) return existing;
    return this.register(rawId, props);
  }

  getStateIdByKey(key: string): number {
    const existing = this.keyToId.get(key);
    if (existing !== undefined) return existing;
    const parsed = parsePaletteKey(key);
    return this.register(parsed.id, parsed.props);
  }

  /** Registers (or returns existing) block state ID and derives all SoA properties. */
  register(rawId: string, props?: Readonly<Record<string, string>>): number {
    const id = normalizeBlockId(rawId);
    const cProps = id === "minecraft:air" ? undefined : canonicalizeProps(props);
    const key = formatPaletteKey(id, cProps);
    const existing = this.keyToId.get(key);
    if (existing !== undefined) return existing;

    const stateId = this.entries.length;
    if (stateId >= 65535) {
      throw new Error("BlockRegistry exceeded u16 BlockStateId limit (65535)");
    }
    if (stateId >= this.capacity) {
      this.grow();
    }

    const entry: BlockStateEntry = cProps
      ? { stateId, id, props: cProps, key }
      : { stateId, id, key };
    this.entries.push(entry);
    this.keyToId.set(key, stateId);
    this.populateSoA(stateId, id, cProps);
    return stateId;
  }

  private grow(): void {
    const nextCap = Math.min(65536, this.capacity * 2);
    const growU8 = (src: Uint8Array) => {
      const dst = new Uint8Array(nextCap);
      dst.set(src);
      return dst;
    };
    const growU16 = (src: Uint16Array) => {
      const dst = new Uint16Array(nextCap);
      dst.set(src);
      return dst;
    };
    const growF32 = (src: Float32Array) => {
      const dst = new Float32Array(nextCap);
      dst.set(src);
      return dst;
    };
    this.stateOpacity = growU8(this.stateOpacity);
    this.stateLightFaceMask = growU8(this.stateLightFaceMask);
    this.stateEmission = growU8(this.stateEmission);
    this.stateRenderLayer = growU8(this.stateRenderLayer);
    this.stateFlags = growU16(this.stateFlags);
    this.stateHardness = growF32(this.stateHardness);
    this.stateToolTag = growU8(this.stateToolTag);
    this.stateShapeId = growU16(this.stateShapeId);
    this.capacity = nextCap;
  }

  private populateSoA(
    sid: number,
    id: string,
    props?: Readonly<Record<string, string>>,
  ): void {
    const path = stripNamespace(id);

    let opacity = 15;
    let faceMask = FACE_ALL;
    let emission = 0;
    let layer: RenderLayerCode = LAYER_OPAQUE;
    let flags = FLAG_FULL_CUBE | FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING | FLAG_LIGHT_OCCLUDING;
    let hardness = 1.5;
    let tool = TOOL_PICKAXE;
    let shape = SHAPE_CUBE;

    if (isWater(path)) {
      opacity = 2;
      faceMask = FACE_NONE;
      layer = LAYER_TRANSLUCENT;
      flags = FLAG_FLUID | FLAG_REPLACEABLE;
      hardness = 100;
      tool = TOOL_NONE;
      shape = SHAPE_FLUID;
    } else if (isLava(path)) {
      opacity = 2;
      faceMask = FACE_NONE;
      emission = 15;
      layer = LAYER_EMISSIVE;
      flags = FLAG_FLUID | FLAG_REPLACEABLE;
      hardness = 100;
      tool = TOOL_NONE;
      shape = SHAPE_FLUID;
    } else if (isGlass(path)) {
      opacity = 0;
      faceMask = FACE_NONE;
      layer = LAYER_CUTOUT;
      flags = FLAG_FULL_CUBE | FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
      hardness = 0.3;
      tool = TOOL_NONE;
      shape = SHAPE_CUBE;
    } else if (isLeaves(path)) {
      opacity = 1;
      faceMask = FACE_NONE;
      layer = LAYER_CUTOUT;
      flags = FLAG_FULL_CUBE | FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING | FLAG_RANDOM_TICK | FLAG_FLAMMABLE;
      hardness = 0.2;
      tool = TOOL_SHEARS;
      shape = SHAPE_CUBE;
    } else if (isIce(path)) {
      opacity = 1;
      faceMask = FACE_NONE;
      layer = LAYER_TRANSLUCENT;
      flags = FLAG_FULL_CUBE | FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
      hardness = 0.5;
      tool = TOOL_PICKAXE;
      shape = SHAPE_CUBE;
    } else if (path === "jack_o_lantern") {
      // Explicit check BEFORE substring "lantern" (fixes voxelLighting.ts trap)
      opacity = 15;
      faceMask = FACE_ALL;
      emission = 15;
      layer = LAYER_OPAQUE;
      hardness = 1.0;
      tool = TOOL_AXE;
    } else if (path === "glowstone" || path === "sea_lantern" || path === "shroomlight") {
      opacity = 15;
      faceMask = FACE_ALL;
      emission = 15;
      layer = LAYER_EMISSIVE;
      hardness = 0.3;
    } else if (path === "redstone_lamp") {
      const lit = props?.["lit"] === "true" || props?.["lit"] === "1";
      opacity = 15;
      faceMask = FACE_ALL;
      emission = lit ? 15 : 0;
      layer = lit ? LAYER_EMISSIVE : LAYER_OPAQUE;
      hardness = 0.3;
    } else if (path.includes("torch")) {
      opacity = 0;
      faceMask = FACE_NONE;
      emission = path.includes("redstone") ? (props?.["lit"] === "false" ? 0 : 7) : 14;
      layer = LAYER_CUTOUT;
      flags = FLAG_REPLACEABLE;
      hardness = 0;
      tool = TOOL_NONE;
      shape = SHAPE_TORCH;
    } else if (path.includes("lantern")) {
      opacity = 0;
      faceMask = FACE_NONE;
      emission = 14;
      layer = LAYER_CUTOUT;
      flags = FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
      hardness = 3.5;
      tool = TOOL_PICKAXE;
      shape = SHAPE_LANTERN;
    } else if (path.endsWith("_slab") || path === "slab") {
      const slabType = props?.["type"] ?? props?.["half"] ?? "bottom";
      if (slabType === "double") {
        opacity = 15;
        faceMask = FACE_ALL;
        flags = FLAG_FULL_CUBE | FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING | FLAG_LIGHT_OCCLUDING;
        shape = SHAPE_CUBE;
      } else {
        opacity = 0;
        faceMask = slabType === "top" ? FACE_PY : FACE_NY;
        layer = LAYER_CUTOUT;
        flags = FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
        shape = slabType === "top" ? SHAPE_SLAB_TOP : SHAPE_SLAB_BOTTOM;
      }
      hardness = 2.0;
      tool = path.includes("wood") || path.includes("oak") || path.includes("spruce") || path.includes("birch")
        ? TOOL_AXE
        : TOOL_PICKAXE;
    } else if (path.endsWith("_stairs") || path === "stairs") {
      const half = props?.["half"] ?? "bottom";
      const facing = props?.["facing"] ?? "north";
      let mask = half === "top" ? FACE_PY : FACE_NY;
      // Solid back face is opposite facing (Minecraft convention)
      if (facing === "north") mask |= FACE_PZ;
      else if (facing === "south") mask |= FACE_NZ;
      else if (facing === "east") mask |= FACE_NX;
      else if (facing === "west") mask |= FACE_PX;
      opacity = 0;
      faceMask = mask;
      layer = LAYER_CUTOUT;
      flags = FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
      shape = SHAPE_STAIRS;
      hardness = 2.0;
    } else if (path.endsWith("_door") && !path.endsWith("_trapdoor")) {
      opacity = 0;
      faceMask = FACE_NONE;
      layer = LAYER_CUTOUT;
      flags = FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
      shape = SHAPE_DOOR;
      hardness = path.includes("iron") ? 5.0 : 3.0;
      tool = path.includes("iron") ? TOOL_PICKAXE : TOOL_AXE;
    } else if (path.endsWith("_trapdoor") || path === "trapdoor") {
      opacity = 0;
      faceMask = FACE_NONE;
      layer = LAYER_CUTOUT;
      flags = FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
      shape = SHAPE_TRAPDOOR;
      hardness = path.includes("iron") ? 5.0 : 3.0;
      tool = path.includes("iron") ? TOOL_PICKAXE : TOOL_AXE;
    } else if (path.endsWith("_fence") || path === "fence" || path.endsWith("_fence_gate") || path === "iron_bars") {
      opacity = 0;
      faceMask = FACE_NONE;
      layer = LAYER_CUTOUT;
      flags = FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
      shape = SHAPE_FENCE;
      hardness = 2.0;
      tool = path.includes("nether_brick") || path === "iron_bars" ? TOOL_PICKAXE : TOOL_AXE;
    } else if (path.endsWith("_wall") || path === "wall") {
      opacity = 0;
      faceMask = FACE_NONE;
      layer = LAYER_CUTOUT;
      flags = FLAG_SOLID_COLLISION | FLAG_MOTION_BLOCKING;
      shape = SHAPE_WALL;
      hardness = 2.0;
      tool = TOOL_PICKAXE;
    } else if (isCrossOrPlant(path)) {
      opacity = 0;
      faceMask = FACE_NONE;
      layer = LAYER_CUTOUT;
      flags = FLAG_REPLACEABLE;
      hardness = 0;
      tool = TOOL_NONE;
      shape = SHAPE_CROSS;
    } else {
      // Standard full-cube solid blocks
      if (path === "dirt" || path === "grass_block" || path === "sand" || path === "gravel" || path === "snow_block" || path === "clay") {
        hardness = path === "grass_block" ? 0.6 : 0.5;
        tool = TOOL_SHOVEL;
        if (path === "grass_block") flags |= FLAG_RANDOM_TICK;
      } else if (path.endsWith("_log") || path.endsWith("_planks") || path.endsWith("_wood") || path === "crafting_table" || path === "chest" || path === "barrel" || path === "trapped_chest") {
        hardness = 2.0;
        tool = TOOL_AXE;
        flags |= FLAG_FLAMMABLE;
        if (path === "chest" || path === "trapped_chest" || path === "barrel") {
          flags |= FLAG_HAS_BLOCK_ENTITY;
        }
      } else if (path === "furnace" || path === "smoker" || path === "blast_furnace") {
        hardness = 3.5;
        tool = TOOL_PICKAXE;
        flags |= FLAG_HAS_BLOCK_ENTITY;
        if (props?.["lit"] === "true") emission = 13;
      } else if (path === "bedrock") {
        hardness = -1;
      } else if (path === "obsidian") {
        hardness = 50;
      } else if (path.endsWith("_ore")) {
        hardness = 3.0;
      } else if (path.endsWith("_wool")) {
        hardness = 0.8;
        tool = TOOL_SHEARS;
        flags |= FLAG_FLAMMABLE;
      } else if (path === "tnt") {
        hardness = 0;
        tool = TOOL_NONE;
        flags |= FLAG_FLAMMABLE;
      } else if (path === "cobblestone") {
        hardness = 2.0;
      } else if (path === "stone") {
        hardness = 1.5;
      } else if (path === "deepslate") {
        hardness = 3.0;
      } else if (path === "lever" || path === "repeater" || path === "piston" || path === "sticky_piston" || path === "redstone_block") {
        hardness = path === "redstone_block" ? 5.0 : 0.5;
      }
    }

    this.stateOpacity[sid] = opacity;
    this.stateLightFaceMask[sid] = faceMask;
    this.stateEmission[sid] = emission;
    this.stateRenderLayer[sid] = layer;
    this.stateFlags[sid] = flags;
    this.stateHardness[sid] = hardness;
    this.stateToolTag[sid] = tool;
    this.stateShapeId[sid] = shape;
  }

  /** Stable hash of the current registered palette for .zcrep headers. */
  computeRegistryHash(): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < this.entries.length; i++) {
      h = fnv1a32String(this.entries[i]!.key, h);
    }
    return h >>> 0;
  }

  isLightOccluding(stateId: number): boolean {
    return (this.stateOpacity[stateId] ?? 0) > 0;
  }

  isMotionBlocking(stateId: number): boolean {
    return ((this.stateFlags[stateId] ?? 0) & FLAG_MOTION_BLOCKING) !== 0;
  }

  isFullCube(stateId: number): boolean {
    return ((this.stateFlags[stateId] ?? 0) & FLAG_FULL_CUBE) !== 0;
  }

  isSolidCollision(stateId: number): boolean {
    return ((this.stateFlags[stateId] ?? 0) & FLAG_SOLID_COLLISION) !== 0;
  }

  isFluid(stateId: number): boolean {
    return ((this.stateFlags[stateId] ?? 0) & FLAG_FLUID) !== 0;
  }

  isReplaceable(stateId: number): boolean {
    return ((this.stateFlags[stateId] ?? 0) & FLAG_REPLACEABLE) !== 0;
  }
}

/** Creates a default registry pre-seeded with the core ZaCraftntion block set. */
export function createDefaultBlockRegistry(): BlockRegistry {
  const reg = new BlockRegistry();
  const baseBlocks = [
    "minecraft:grass_block", "minecraft:dirt", "minecraft:stone", "minecraft:cobblestone",
    "minecraft:stone_bricks", "minecraft:deepslate", "minecraft:bedrock", "minecraft:obsidian",
    "minecraft:sand", "minecraft:gravel", "minecraft:snow_block", "minecraft:clay",
    "minecraft:oak_log", "minecraft:oak_planks", "minecraft:oak_leaves",
    "minecraft:spruce_log", "minecraft:spruce_planks", "minecraft:spruce_leaves",
    "minecraft:birch_log", "minecraft:birch_planks", "minecraft:birch_leaves",
    "minecraft:cherry_leaves",
    "minecraft:water", "minecraft:lava", "minecraft:glass", "minecraft:ice",
    "minecraft:packed_ice", "minecraft:blue_ice",
    "minecraft:coal_ore", "minecraft:iron_ore", "minecraft:gold_ore", "minecraft:diamond_ore",
    "minecraft:coal_block", "minecraft:iron_block", "minecraft:gold_block",
    "minecraft:diamond_block", "minecraft:emerald_block", "minecraft:lapis_block",
    "minecraft:quartz_block", "minecraft:redstone_block", "minecraft:bricks", "minecraft:netherrack",
    "minecraft:glowstone", "minecraft:sea_lantern", "minecraft:shroomlight", "minecraft:jack_o_lantern",
    "minecraft:torch", "minecraft:lantern", "minecraft:soul_torch", "minecraft:soul_lantern",
    "minecraft:crafting_table", "minecraft:furnace", "minecraft:chest",
    "minecraft:tnt", "minecraft:redstone_wire", "minecraft:redstone_torch",
    "minecraft:oak_slab", "minecraft:stone_slab", "minecraft:oak_stairs", "minecraft:stone_stairs",
    "minecraft:oak_door", "minecraft:oak_trapdoor", "minecraft:oak_fence", "minecraft:cobblestone_wall",
    "minecraft:short_grass", "minecraft:dandelion", "minecraft:poppy", "minecraft:oak_sapling",
  ];
  for (const id of baseBlocks) reg.register(id);
  reg.register("minecraft:redstone_lamp", { lit: "false" });
  reg.register("minecraft:redstone_lamp", { lit: "true" });
  reg.register("minecraft:oak_slab", { type: "top" });
  reg.register("minecraft:oak_slab", { type: "double" });
  return reg;
}
