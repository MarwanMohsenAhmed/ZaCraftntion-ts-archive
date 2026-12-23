import type { Vec3 } from "./types.js";

/**
 * Axis-aligned collision box in block-local coordinates, relative to the
 * block cell origin `[bx, by, bz]` and contained within `[0, 1]^3`.
 */
export interface CollisionBox {
  min: Vec3;
  max: Vec3;
}

function makeBox(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number
): CollisionBox {
  return { min: [x0, y0, z0], max: [x1, y1, z1] };
}

function fullCube(): CollisionBox {
  return makeBox(0, 0, 0, 1, 1, 1);
}

function stripNamespace(blockId: string): string {
  const idx = blockId.indexOf(":");
  return (idx === -1 ? blockId : blockId.slice(idx + 1)).toLowerCase();
}

function prop(props: Readonly<Record<string, string>> | undefined, key: string): string | undefined {
  if (props === undefined) {
    return undefined;
  }
  const value = props[key];
  return value === undefined ? undefined : value.toLowerCase();
}

const DOOR_THICKNESS = 0.1875; // 3/16 block, matching Minecraft door/trapdoor panels

/** Blocks (by namespace-stripped id) that never block movement. */
const NON_SOLID_EXACT: Readonly<Record<string, true>> = {
  air: true,
  cave_air: true,
  void_air: true,
  water: true,
  flowing_water: true,
  lava: true,
  flowing_lava: true,
  bubble_column: true,
  torch: true,
  wall_torch: true,
  soul_torch: true,
  soul_wall_torch: true,
  redstone_torch: true,
  redstone_wall_torch: true,
  lantern: true,
  soul_lantern: true,
  grass: true,
  short_grass: true,
  tall_grass: true,
  fern: true,
  large_fern: true,
  dead_bush: true,
  seagrass: true,
  tall_seagrass: true,
  kelp: true,
  kelp_plant: true,
  dandelion: true,
  poppy: true,
  blue_orchid: true,
  allium: true,
  azure_bluet: true,
  red_tulip: true,
  orange_tulip: true,
  white_tulip: true,
  pink_tulip: true,
  oxeye_daisy: true,
  cornflower: true,
  lily_of_the_valley: true,
  wither_rose: true,
  sunflower: true,
  lilac: true,
  rose_bush: true,
  peony: true,
  torchflower: true,
  pitcher_plant: true,
  brown_mushroom: true,
  red_mushroom: true,
  crimson_fungus: true,
  warped_fungus: true,
  crimson_roots: true,
  warped_roots: true,
  nether_sprouts: true,
  pink_petals: true,
  redstone_wire: true,
  lever: true,
  vine: true,
  glow_lichen: true,
  hanging_roots: true,
  sugar_cane: true,
  wheat: true,
  carrots: true,
  potatoes: true,
  beetroots: true,
  nether_wart: true,
  melon_stem: true,
  pumpkin_stem: true,
  attached_melon_stem: true,
  attached_pumpkin_stem: true,
  sweet_berry_bush: true,
  cocoa: true,
  lily_pad: true,
  rail: true,
  powered_rail: true,
  detector_rail: true,
  activator_rail: true,
};

const NON_SOLID_SUFFIXES: readonly string[] = [
  "_torch",
  "_lantern",
  "_sapling",
  "_flower",
  "_tulip",
  "_mushroom",
  "_crop",
  "_crops",
  "_plant",
  "_grass",
  "_fern",
  "_bush",
  "_stem",
  "_roots",
  "_sprouts",
  "_button",
  "_pressure_plate",
  "_sign",
  "_banner",
];

function isNonSolidName(name: string): boolean {
  if (NON_SOLID_EXACT[name] === true) {
    return true;
  }
  for (const suffix of NON_SOLID_SUFFIXES) {
    if (name.endsWith(suffix)) {
      return true;
    }
  }
  return false;
}

/** Thin vertical panel along the named edge of the block. */
function edgePanel(facing: string, thickness: number): CollisionBox {
  switch (facing) {
    case "south":
      return makeBox(0, 0, 1 - thickness, 1, 1, 1);
    case "west":
      return makeBox(0, 0, 0, thickness, 1, 1);
    case "east":
      return makeBox(1 - thickness, 0, 0, 1, 1, 1);
    case "north":
    default:
      return makeBox(0, 0, 0, 1, 1, thickness);
  }
}

function rotateClockwise(facing: string): string {
  switch (facing) {
    case "north":
      return "east";
    case "east":
      return "south";
    case "south":
      return "west";
    case "west":
      return "north";
    default:
      return "north";
  }
}

function slabBoxes(props: Readonly<Record<string, string>> | undefined): CollisionBox[] {
  const type = prop(props, "type") ?? prop(props, "half") ?? "bottom";
  if (type === "double") {
    return [fullCube()];
  }
  if (type === "top") {
    return [makeBox(0, 0.5, 0, 1, 1, 1)];
  }
  return [makeBox(0, 0, 0, 1, 0.5, 1)];
}

function stairsBoxes(props: Readonly<Record<string, string>> | undefined): CollisionBox[] {
  const facing = prop(props, "facing") ?? "north";
  const half = prop(props, "half") ?? "bottom";
  const topHalf = half === "top";
  // Base slab occupies the lower half for bottom stairs and the upper half for
  // top stairs; the facing half gets an extra half-box making it full height.
  const base = topHalf ? makeBox(0, 0.5, 0, 1, 1, 1) : makeBox(0, 0, 0, 1, 0.5, 1);
  const y0 = topHalf ? 0 : 0.5;
  const y1 = topHalf ? 0.5 : 1;
  let extra: CollisionBox;
  switch (facing) {
    case "east":
      extra = makeBox(0.5, y0, 0, 1, y1, 1);
      break;
    case "south":
      extra = makeBox(0, y0, 0.5, 1, y1, 1);
      break;
    case "west":
      extra = makeBox(0, y0, 0, 0.5, y1, 1);
      break;
    case "north":
    default:
      extra = makeBox(0, y0, 0, 1, y1, 0.5);
      break;
  }
  return [base, extra];
}

/**
 * Returns solid collision boxes for a Minecraft block id and optional block
 * state properties, relative to the block cell (`[0, 1]^3`).
 *
 * - Air, fluids, torches, lanterns, cross plants, flowers, saplings, crops,
 *   signs, buttons and pressure plates return `[]`.
 * - Slabs, stairs, doors, trapdoors, fences and walls return their
 *   Minecraft-like partial shapes.
 * - Everything else (including ice and unknown ids) is a full cube.
 */
export function getBlockCollisionBoxes(
  blockId: string,
  props?: Readonly<Record<string, string>>
): CollisionBox[] {
  if (typeof blockId !== "string" || blockId.length === 0) {
    return [];
  }
  const name = stripNamespace(blockId);
  if (name === "air" || isNonSolidName(name)) {
    return [];
  }

  if (name.endsWith("_slab") || name === "slab") {
    return slabBoxes(props);
  }

  if (name.endsWith("_stairs") || name === "stairs") {
    return stairsBoxes(props);
  }

  if (name.endsWith("_door") && !name.endsWith("_trapdoor")) {
    const facing = prop(props, "facing") ?? "north";
    const open = prop(props, "open") === "true";
    const dir = open ? rotateClockwise(facing) : facing;
    return [edgePanel(dir, DOOR_THICKNESS)];
  }

  if (name.endsWith("_trapdoor") || name === "trapdoor") {
    const facing = prop(props, "facing") ?? "north";
    const half = prop(props, "half") ?? "bottom";
    const open = prop(props, "open") === "true";
    if (open) {
      return [edgePanel(facing, DOOR_THICKNESS)];
    }
    if (half === "top") {
      return [makeBox(0, 1 - DOOR_THICKNESS, 0, 1, 1, 1)];
    }
    return [makeBox(0, 0, 0, 1, DOOR_THICKNESS, 1)];
  }

  if (
    name.endsWith("_fence") ||
    name.endsWith("_fence_gate") ||
    name.endsWith("_wall") ||
    name === "fence" ||
    name === "wall" ||
    name === "iron_bars"
  ) {
    // Without neighbor information the post-only center column is used.
    return [makeBox(0.375, 0, 0.375, 0.625, 1, 0.625)];
  }

  return [fullCube()];
}
