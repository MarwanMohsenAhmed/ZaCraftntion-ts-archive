// packages/renderer-three/src/blockShapes.ts
// Pure declarative Minecraft block-shape registry and geometry model.
// Every shape is expressed in local block-cell coordinates within [0, 1]^3:
//   +X = east, +Y = up, +Z = south/front.
// No DOM / Three.js dependencies so the registry is safe to consume from the
// voxel mesher and from Node.js tests.

import type { Vec3 } from "@minecraft-animation-engine/core";
import { getBlockRenderLayer, getBlockTileMapping } from "./blockAtlas.js";

export type ShapeKind =
  | "cube"
  | "slab"
  | "stairs"
  | "fence"
  | "wall"
  | "door"
  | "trapdoor"
  | "torch"
  | "lantern"
  | "cross"
  | "directional"
  | "water"
  | "custom";

export type BlockFacing = "north" | "south" | "east" | "west";

/** Per-face tile index overrides. Base values come from `getBlockTileMapping`. */
export interface ShapeTileMap {
  px?: number;
  nx?: number;
  py?: number;
  ny?: number;
  pz?: number;
  nz?: number;
}

export interface ShapeBox {
  min: [number, number, number];
  max: [number, number, number];
  tiles?: ShapeTileMap;
}

export interface ShapeCrossQuad {
  corners: readonly [Vec3, Vec3, Vec3, Vec3];
  normal: Vec3;
  tile?: number;
  doubleSided: true;
}

export type FrontFace = "px" | "nx" | "pz" | "nz" | "py" | "ny";

export interface BlockShapeModel {
  kind: ShapeKind;
  boxes: ShapeBox[];
  crossQuads: ShapeCrossQuad[];
  waterHeight?: number;
  frontFace?: FrontFace | null;
  fullCube: boolean;
}

export interface NeighborBlock {
  blockId: string;
  props?: Readonly<Record<string, string>>;
}

/**
 * Queries a neighbour relative to the current block cell.
 * `undefined` (or any air block) means empty.
 */
export type NeighborQuery = (dx: number, dy: number, dz: number) => NeighborBlock | undefined;

// ---------------------------------------------------------------------------
// Id / property helpers
// ---------------------------------------------------------------------------

function normalizeId(blockId: string): string {
  const id = blockId.trim().toLowerCase();
  if (id.length === 0) return "minecraft:air";
  return id.includes(":") ? id : `minecraft:${id}`;
}

function pathOf(normalizedId: string): string {
  const colon = normalizedId.indexOf(":");
  return colon >= 0 ? normalizedId.slice(colon + 1) : normalizedId;
}

function propOf(
  props: Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined {
  if (!props) return undefined;
  const direct = props[key];
  if (direct !== undefined) return direct.trim().toLowerCase();
  // Tolerate differently-cased property keys.
  for (const k of Object.keys(props)) {
    if (k.trim().toLowerCase() === key) return props[k]?.trim().toLowerCase();
  }
  return undefined;
}

function isAirPath(path: string): boolean {
  return path === "air" || path === "cave_air" || path === "void_air";
}

function isFacing(value: string | undefined): value is BlockFacing {
  return value === "north" || value === "south" || value === "east" || value === "west";
}

function facingOf(props: Readonly<Record<string, string>> | undefined): BlockFacing {
  const value = propOf(props, "facing");
  return isFacing(value) ? value : "north";
}

function frontFaceOf(facing: BlockFacing): FrontFace {
  // Minecraft convention: north = -Z, south = +Z, east = +X, west = -X.
  switch (facing) {
    case "north":
      return "nz";
    case "south":
      return "pz";
    case "east":
      return "px";
    case "west":
      return "nx";
  }
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

const CROSS_EXACT: Readonly<Record<string, true>> = {
  short_grass: true,
  grass: true,
  tall_grass: true,
  fern: true,
  dead_bush: true,
  poppy: true,
  dandelion: true,
  orchid: true,
  cornflower: true,
  lily_of_the_valley: true,
  wither_rose: true,
  sunflower: true,
  lilac: true,
  rose_bush: true,
  peony: true,
  wheat: true,
  carrot: true,
  potato: true,
  beetroot: true,
  seagrass: true,
};

const DIRECTIONAL_FACING_EXACT: Readonly<Record<string, true>> = {
  furnace: true,
  smoker: true,
  chest: true,
  trapped_chest: true,
  barrel: true,
  dispenser: true,
  dropper: true,
  pumpkin: true,
  carved_pumpkin: true,
  jack_o_lantern: true,
};

function isCrossPlantPath(path: string): boolean {
  return (
    CROSS_EXACT[path] === true ||
    path.endsWith("_sapling") ||
    path.endsWith("_tulip") ||
    path.endsWith("_flower")
  );
}

function isLogLikePath(path: string): boolean {
  return (
    path.endsWith("_log") ||
    path.endsWith("_wood") ||
    path.endsWith("_stem") ||
    path.endsWith("_hyphae")
  );
}

function isDirectionalFacingPath(path: string): boolean {
  return (
    DIRECTIONAL_FACING_EXACT[path] === true ||
    path.endsWith("_furnace") ||
    path.endsWith("_cabinet")
  );
}

function classify(blockId: string): { kind: ShapeKind; path: string } {
  const normalized = normalizeId(blockId);
  const path = pathOf(normalized);

  if (path === "water") return { kind: "water", path };
  if (path.endsWith("_slab")) return { kind: "slab", path };
  if (path.endsWith("_stairs")) return { kind: "stairs", path };
  if (path.endsWith("_fence") || path === "nether_brick_fence") {
    return { kind: "fence", path };
  }
  if (path.endsWith("_wall")) return { kind: "wall", path };
  if (path.endsWith("_trapdoor")) return { kind: "trapdoor", path };
  if (path.endsWith("_door")) return { kind: "door", path };
  if (path === "torch" || path.includes("torch")) return { kind: "torch", path };
  if (path !== "jack_o_lantern" && path.includes("lantern")) {
    return { kind: "lantern", path };
  }
  if (isCrossPlantPath(path)) return { kind: "cross", path };
  if (isLogLikePath(path) || isDirectionalFacingPath(path)) {
    return { kind: "directional", path };
  }
  return { kind: "cube", path };
}

export function getBlockShapeKind(blockId: string, props?: Readonly<Record<string, string>>): ShapeKind {
  void props;
  return classify(blockId).kind;
}

/** True for blocks whose geometry is defined by a non-default (non-cube) shape model. */
export function isShapeBlock(blockId: string): boolean {
  return classify(blockId).kind !== "cube";
}

// ---------------------------------------------------------------------------
// Box / geometry helpers
// ---------------------------------------------------------------------------

type BoxTiles = ShapeTileMap | undefined;

function box(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  tiles?: BoxTiles,
): ShapeBox {
  const result: ShapeBox = { min: [x0, y0, z0], max: [x1, y1, z1] };
  if (tiles !== undefined) result.tiles = tiles;
  return result;
}

function unitBox(tiles?: BoxTiles): ShapeBox {
  return box(0, 0, 0, 1, 1, 1, tiles);
}

function sideTileMap(blockId: string): ShapeTileMap {
  const side = getBlockTileMapping(blockId).side;
  return { px: side, nx: side, py: side, ny: side, pz: side, nz: side };
}

// ---------------------------------------------------------------------------
// Slabs
// ---------------------------------------------------------------------------

function slabModel(props: Readonly<Record<string, string>> | undefined): BlockShapeModel {
  const requested = propOf(props, "type") ?? propOf(props, "half") ?? "bottom";
  let minY = 0;
  let maxY = 0.5;
  let fullCube = false;
  if (requested === "top") {
    minY = 0.5;
    maxY = 1;
  } else if (requested === "double") {
    minY = 0;
    maxY = 1;
    fullCube = true;
  }
  return {
    kind: "slab",
    boxes: [box(0, minY, 0, 1, maxY, 1)],
    crossQuads: [],
    fullCube,
    frontFace: null,
  };
}

// ---------------------------------------------------------------------------
// Stairs
// ---------------------------------------------------------------------------

type StairShape = "straight" | "inner_left" | "inner_right" | "outer_left" | "outer_right";

function isStairShape(value: string | undefined): value is StairShape {
  return (
    value === "straight" ||
    value === "inner_left" ||
    value === "inner_right" ||
    value === "outer_left" ||
    value === "outer_right"
  );
}

/**
 * Facing convention for stairs: `facing` points toward the LOWER step side
 * (the direction the step descends toward). Hence the upper half-slab (for a
 * bottom stair) occupies the horizontal half-cell OPPOSITE `facing`:
 *   facing north (-Z): upper half at z 0.5..1
 *   facing south (+Z): upper half at z 0..0.5
 *   facing east  (+X): upper half at x 0..0.5
 *   facing west  (-X): upper half at x 0.5..1
 * `half=top` vertically inverts the whole composition (y -> 1 - y).
 * `inner_left`/`inner_right` add a 0.5x0.5 quarter in the missing front corner
 * at the upper step level; `outer_left`/`outer_right` keep only the back
 * quarter on the opposite side of the upper slab.
 */
function stairsModel(props: Readonly<Record<string, string>> | undefined): BlockShapeModel {
  const facing = facingOf(props);
  const topHalf = propOf(props, "half") === "top";
  const shapeProp = propOf(props, "shape");
  const shape: StairShape = isStairShape(shapeProp) ? shapeProp : "straight";
  const boxes: ShapeBox[] = [];

  // Add a box given bottom-stair y coordinates; invert y for top stairs.
  const add = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void => {
    if (topHalf) boxes.push(box(x0, 1 - y1, z0, x1, 1 - y0, z1));
    else boxes.push(box(x0, y0, z0, x1, y1, z1));
  };

  // Base full slab: bottom slab for bottom stairs (0..0.5), top slab for top stairs.
  add(0, 1, 0, 0.5, 0, 1);

  // Horizontal regions of the cell for this facing.
  type Region = { x0: number; x1: number; z0: number; z1: number };
  const intersect = (a: Region, b: Region): Region => ({
    x0: Math.max(a.x0, b.x0),
    x1: Math.min(a.x1, b.x1),
    z0: Math.max(a.z0, b.z0),
    z1: Math.min(a.z1, b.z1),
  });
  let front: Region;
  let back: Region;
  let left: Region;
  let right: Region;
  switch (facing) {
    case "north":
      front = { x0: 0, x1: 1, z0: 0, z1: 0.5 };
      back = { x0: 0, x1: 1, z0: 0.5, z1: 1 };
      left = { x0: 0, x1: 0.5, z0: 0, z1: 1 };
      right = { x0: 0.5, x1: 1, z0: 0, z1: 1 };
      break;
    case "south":
      front = { x0: 0, x1: 1, z0: 0.5, z1: 1 };
      back = { x0: 0, x1: 1, z0: 0, z1: 0.5 };
      left = { x0: 0.5, x1: 1, z0: 0, z1: 1 };
      right = { x0: 0, x1: 0.5, z0: 0, z1: 1 };
      break;
    case "east":
      front = { x0: 0.5, x1: 1, z0: 0, z1: 1 };
      back = { x0: 0, x1: 0.5, z0: 0, z1: 1 };
      left = { x0: 0, x1: 1, z0: 0, z1: 0.5 };
      right = { x0: 0, x1: 1, z0: 0.5, z1: 1 };
      break;
    case "west":
      front = { x0: 0, x1: 0.5, z0: 0, z1: 1 };
      back = { x0: 0.5, x1: 1, z0: 0, z1: 1 };
      left = { x0: 0, x1: 1, z0: 0.5, z1: 1 };
      right = { x0: 0, x1: 1, z0: 0, z1: 0.5 };
      break;
  }

  const addUpperRegion = (region: Region): void => {
    add(region.x0, region.x1, 0.5, 1, region.z0, region.z1);
  };

  if (shape === "straight") {
    addUpperRegion(back);
  } else if (shape === "inner_left") {
    addUpperRegion(back);
    addUpperRegion(intersect(front, left));
  } else if (shape === "inner_right") {
    addUpperRegion(back);
    addUpperRegion(intersect(front, right));
  } else if (shape === "outer_left") {
    // Remove the left quarter from the upper slab, leaving the back-right quarter.
    addUpperRegion(intersect(back, right));
  } else {
    // outer_right: remove the right quarter from the upper slab.
    addUpperRegion(intersect(back, left));
  }

  return {
    kind: "stairs",
    boxes,
    crossQuads: [],
    fullCube: false,
    frontFace: frontFaceOf(facing),
  };
}

// ---------------------------------------------------------------------------
// Fences and walls
// ---------------------------------------------------------------------------

const NON_SOLID_KINDS: Readonly<Partial<Record<ShapeKind, true>>> = {
  door: true,
  trapdoor: true,
  torch: true,
  lantern: true,
  cross: true,
  water: true,
};

function isSolidNeighbor(neighbor: NeighborBlock): boolean {
  const normalized = normalizeId(neighbor.blockId);
  const path = pathOf(normalized);
  if (isAirPath(path)) return false;
  const kind = classify(neighbor.blockId).kind;
  if (kind === "fence" || kind === "wall") return true;
  if (NON_SOLID_KINDS[kind] === true) return false;
  const layer = getBlockRenderLayer(neighbor.blockId);
  return layer === "opaque" || layer === "emissive";
}

type ConnectDirection = BlockFacing;

function connectedDirections(neighbor: NeighborQuery | undefined): ConnectDirection[] {
  if (!neighbor) return [];
  const offsets: ReadonlyArray<readonly [ConnectDirection, number, number, number]> = [
    ["north", 0, 0, -1],
    ["south", 0, 0, 1],
    ["east", 1, 0, 0],
    ["west", -1, 0, 0],
  ];
  const dirs: ConnectDirection[] = [];
  for (const [dir, dx, dy, dz] of offsets) {
    const found = neighbor(dx, dy, dz);
    if (!found) continue;
    if (isSolidNeighbor(found)) dirs.push(dir);
  }
  return dirs;
}

const FENCE_RAILS: ReadonlyArray<readonly [number, number]> = [
  [0.375, 0.5625],
  [0.75, 0.9375],
];

function fenceModel(neighbor: NeighborQuery | undefined): BlockShapeModel {
  const boxes: ShapeBox[] = [
    // Center post: 4px x 4px, full block height (16px).
    box(0.375, 0, 0.375, 0.625, 1, 0.625),
  ];
  const dirs = connectedDirections(neighbor);
  for (const dir of dirs) {
    for (const [y0, y1] of FENCE_RAILS) {
      // Rails are 2px (0.125) thick centered on the perpendicular axis and run
      // from the cell edge to the center post.
      if (dir === "north") boxes.push(box(0.4375, y0, 0, 0.5625, y1, 0.5));
      else if (dir === "south") boxes.push(box(0.4375, y0, 0.5, 0.5625, y1, 1));
      else if (dir === "west") boxes.push(box(0, y0, 0.4375, 0.5, y1, 0.5625));
      else boxes.push(box(0.5, y0, 0.4375, 1, y1, 0.5625));
    }
  }
  return {
    kind: "fence",
    boxes,
    crossQuads: [],
    fullCube: false,
    frontFace: null,
  };
}

function wallModel(neighbor: NeighborQuery | undefined): BlockShapeModel {
  const boxes: ShapeBox[] = [
    // Center post: 8px x 8px, full block height.
    box(0.25, 0, 0.25, 0.75, 1, 0.75),
  ];
  const dirs = connectedDirections(neighbor);
  for (const dir of dirs) {
    // Arms: 4px (0.25) thick, 14px tall (0..0.875), from cell edge to center.
    if (dir === "north") boxes.push(box(0.375, 0, 0, 0.625, 0.875, 0.5));
    else if (dir === "south") boxes.push(box(0.375, 0, 0.5, 0.625, 0.875, 1));
    else if (dir === "west") boxes.push(box(0, 0, 0.375, 0.5, 0.875, 0.625));
    else boxes.push(box(0.5, 0, 0.375, 1, 0.875, 0.625));
  }
  return {
    kind: "wall",
    boxes,
    crossQuads: [],
    fullCube: false,
    frontFace: null,
  };
}

// ---------------------------------------------------------------------------
// Doors and trapdoors
// ---------------------------------------------------------------------------

const DOOR_THICKNESS = 0.1875; // 3px
const DOOR_CLOSED_CENTER_MIN = 0.5 - DOOR_THICKNESS / 2; // 0.40625
const DOOR_CLOSED_CENTER_MAX = 0.5 + DOOR_THICKNESS / 2; // 0.59375

/**
 * Closed doors lie in the plane normal to `facing`, centered on the cell:
 *   facing north/south -> panel spans X 0..1, Z 0.40625..0.59375
 *   facing east/west  -> panel spans Z 0..1, X 0.40625..0.59375
 * Open doors rotate 90 degrees around the hinge edge (left/right relative to
 * `facing`, viewed from above) and lie in the perpendicular plane thickness
 * 0.1875 at the hinge side:
 *   facing north: hinge left = west (x 0..0.1875), hinge right = east (x 0.8125..1)
 *   facing south: hinge left = east (x 0.8125..1), hinge right = west (x 0..0.1875)
 *   facing east:  hinge left = north (z 0..0.1875), hinge right = south (z 0.8125..1)
 *   facing west:  hinge left = south (z 0.8125..1), hinge right = north (z 0..0.1875)
 */
function doorModel(blockId: string, props: Readonly<Record<string, string>> | undefined): BlockShapeModel {
  const facing = facingOf(props);
  const open = propOf(props, "open") === "true";
  const hinge = propOf(props, "hinge") === "right" ? "right" : "left";
  let geometry: ShapeBox;

  if (!open) {
    if (facing === "north" || facing === "south") {
      geometry = box(0, 0, DOOR_CLOSED_CENTER_MIN, 1, 1, DOOR_CLOSED_CENTER_MAX);
    } else {
      geometry = box(DOOR_CLOSED_CENTER_MIN, 0, 0, DOOR_CLOSED_CENTER_MAX, 1, 1);
    }
  } else {
    // Hinge side in the closed panel's long axis: left vs right relative to facing.
    const leftIsLow =
      facing === "north" || facing === "east"
        ? hinge === "left"
        : hinge === "right";
    const low = leftIsLow;
    if (facing === "north" || facing === "south") {
      // Closed panel along X -> open panel along Z near hinge X edge.
      geometry = low
        ? box(0, 0, 0, DOOR_THICKNESS, 1, 1)
        : box(1 - DOOR_THICKNESS, 0, 0, 1, 1, 1);
    } else {
      // Closed panel along Z -> open panel along X near hinge Z edge.
      geometry = low
        ? box(0, 0, 0, 1, 1, DOOR_THICKNESS)
        : box(0, 0, 1 - DOOR_THICKNESS, 1, 1, 1);
    }
  }

  geometry.tiles = sideTileMap(blockId);
  return {
    kind: "door",
    boxes: [geometry],
    crossQuads: [],
    fullCube: false,
    frontFace: frontFaceOf(facing),
  };
}

/**
 * Trapdoors: closed is a horizontal 3px slab at the bottom (y 0..0.1875) or
 * top (y 0.8125..1). Open is a vertical 3px panel against the cell edge
 * indicated by `facing`:
 *   north -> z 0..0.1875, south -> z 0.8125..1,
 *   west  -> x 0..0.1875, east  -> x 0.8125..1.
 */
function trapdoorModel(blockId: string, props: Readonly<Record<string, string>> | undefined): BlockShapeModel {
  const half = propOf(props, "half") === "top" ? "top" : "bottom";
  const open = propOf(props, "open") === "true";
  const facing = facingOf(props);
  let geometry: ShapeBox;

  if (!open) {
    if (half === "top") geometry = box(0, 1 - DOOR_THICKNESS, 0, 1, 1, 1);
    else geometry = box(0, 0, 0, 1, DOOR_THICKNESS, 1);
  } else if (facing === "north") {
    geometry = box(0, 0, 0, 1, 1, DOOR_THICKNESS);
  } else if (facing === "south") {
    geometry = box(0, 0, 1 - DOOR_THICKNESS, 1, 1, 1);
  } else if (facing === "west") {
    geometry = box(0, 0, 0, DOOR_THICKNESS, 1, 1);
  } else {
    geometry = box(1 - DOOR_THICKNESS, 0, 0, 1, 1, 1);
  }

  geometry.tiles = sideTileMap(blockId);
  return {
    kind: "trapdoor",
    boxes: [geometry],
    crossQuads: [],
    fullCube: false,
    frontFace: frontFaceOf(facing),
  };
}

// ---------------------------------------------------------------------------
// Torches and lanterns
// ---------------------------------------------------------------------------

function torchModel(
  blockId: string,
  path: string,
  props: Readonly<Record<string, string>> | undefined,
): BlockShapeModel {
  const wallVariant = path.includes("wall") || propOf(props, "attachment") === "wall";
  const tiles = sideTileMap(blockId);
  let geometry: ShapeBox;

  if (!wallVariant) {
    // Standing torch: 2px x 2px post, 10px tall.
    geometry = box(0.4375, 0, 0.4375, 0.5625, 0.625, 0.5625, tiles);
  } else {
    // Wall torch: thin post against the wall opposite `facing`, y 0.2..0.8.
    const facing = facingOf(props);
    const t = 0.125; // 2px thick
    if (facing === "north") {
      // Wall is south (+Z edge).
      geometry = box(0.4375, 0.2, 1 - t, 0.5625, 0.8, 1, tiles);
    } else if (facing === "south") {
      // Wall is north (-Z edge).
      geometry = box(0.4375, 0.2, 0, 0.5625, 0.8, t, tiles);
    } else if (facing === "east") {
      // Wall is west (-X edge).
      geometry = box(0, 0.2, 0.4375, t, 0.8, 0.5625, tiles);
    } else {
      // facing west: wall is east (+X edge).
      geometry = box(1 - t, 0.2, 0.4375, 1, 0.8, 0.5625, tiles);
    }
  }

  return {
    kind: "torch",
    boxes: [geometry],
    crossQuads: [],
    fullCube: false,
    frontFace: wallVariant ? frontFaceOf(facingOf(props)) : null,
  };
}

function lanternModel(props: Readonly<Record<string, string>> | undefined): BlockShapeModel {
  const hanging = propOf(props, "hanging") === "true";
  const boxes: ShapeBox[] = [];
  if (!hanging) {
    // Floor lantern: 6px x 6px body, 8px tall.
    boxes.push(box(0.3125, 0, 0.3125, 0.6875, 0.5, 0.6875));
  } else {
    // Hanging lantern body below the top plus a thin chain to y=1.
    boxes.push(box(0.3125, 0.5, 0.3125, 0.6875, 0.875, 0.6875));
    boxes.push(box(0.46875, 0.875, 0.46875, 0.53125, 1, 0.53125));
  }
  return {
    kind: "lantern",
    boxes,
    crossQuads: [],
    fullCube: false,
    frontFace: null,
  };
}

// ---------------------------------------------------------------------------
// Cross plants
// ---------------------------------------------------------------------------

const DIAG = Math.SQRT1_2;

/**
 * Two diagonal quads crossing at the block center, each spanning
 * 0.125..0.875 horizontally and 0..1 vertically. Corners are ordered
 * bottom-A, bottom-B, top-B, top-A; normals are edge1 x edge2.
 */
function crossModel(blockId: string): BlockShapeModel {
  const tile = getBlockTileMapping(blockId).side;
  const quads: ShapeCrossQuad[] = [
    {
      corners: [
        [0.125, 0, 0.125],
        [0.875, 0, 0.875],
        [0.875, 1, 0.875],
        [0.125, 1, 0.125],
      ],
      normal: [-DIAG, 0, DIAG],
      tile,
      doubleSided: true,
    },
    {
      corners: [
        [0.875, 0, 0.125],
        [0.125, 0, 0.875],
        [0.125, 1, 0.875],
        [0.875, 1, 0.125],
      ],
      normal: [-DIAG, 0, -DIAG],
      tile,
      doubleSided: true,
    },
  ];
  return {
    kind: "cross",
    boxes: [],
    crossQuads: quads,
    fullCube: false,
    frontFace: null,
  };
}

// ---------------------------------------------------------------------------
// Directional blocks (logs, wood, stems, hyphae; furnaces/chests/etc.)
// ---------------------------------------------------------------------------

/**
 * Log axis convention: the two faces perpendicular to `axis` show end-grain
 * tiles (`top` on the positive end, `bottom` on the negative end); the other
 * four faces show the `side` tile.
 *   axis y (default): py=top, ny=bottom, px/nx/pz/nz=side
 *   axis x: px=top, nx=bottom, py/ny/pz/nz=side
 *   axis z: pz=top, nz=bottom, py/ny/px/nx=side
 */
function logModel(blockId: string, props: Readonly<Record<string, string>> | undefined): BlockShapeModel {
  const base = getBlockTileMapping(blockId);
  const axisProp = propOf(props, "axis");
  const axis = axisProp === "x" || axisProp === "z" ? axisProp : "y";
  const tiles: ShapeTileMap =
    axis === "x"
      ? { px: base.top, nx: base.bottom, py: base.side, ny: base.side, pz: base.side, nz: base.side }
      : axis === "z"
        ? { px: base.side, nx: base.side, py: base.side, ny: base.side, pz: base.top, nz: base.bottom }
        : { px: base.side, nx: base.side, py: base.top, ny: base.bottom, pz: base.side, nz: base.side };
  return {
    kind: "directional",
    boxes: [unitBox(tiles)],
    crossQuads: [],
    fullCube: true,
    frontFace: null,
  };
}

/**
 * Facing convention for furnaces/chests/etc.: north = -Z (nz),
 * south = +Z (pz), east = +X (px), west = -X (nx). Default facing is north.
 * frontFace records the semantic front; the front face's tile override is the
 * block's side tile.
 */
function facingBlockModel(blockId: string, props: Readonly<Record<string, string>> | undefined): BlockShapeModel {
  const frontFace = frontFaceOf(facingOf(props));
  const side = getBlockTileMapping(blockId).side;
  const tiles: ShapeTileMap = {};
  tiles[frontFace] = side;
  return {
    kind: "directional",
    boxes: [unitBox(tiles)],
    crossQuads: [],
    fullCube: true,
    frontFace,
  };
}

// ---------------------------------------------------------------------------
// Water
// ---------------------------------------------------------------------------

const WATER_SOURCE_HEIGHT = 0.875;
const WATER_MIN_HEIGHT = 0.001; // keeps level 8 non-degenerate (~0 high)

function waterModel(props: Readonly<Record<string, string>> | undefined): BlockShapeModel {
  const falling = propOf(props, "falling") === "true";
  let height = WATER_SOURCE_HEIGHT;
  if (!falling) {
    const raw = propOf(props, "level");
    if (raw !== undefined && raw.length > 0) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        const level = Math.max(0, Math.min(8, Math.round(parsed)));
        height = level === 0 ? WATER_SOURCE_HEIGHT : (WATER_SOURCE_HEIGHT * (8 - level)) / 8;
        if (level === 8) height = WATER_MIN_HEIGHT;
      }
    }
  }
  return {
    kind: "water",
    boxes: [box(0, 0, 0, 1, height, 1)],
    crossQuads: [],
    waterHeight: height,
    fullCube: false,
    frontFace: null,
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Resolves the declarative shape model for a block id. Pure and deterministic:
 * the returned geometry depends only on the id, props, and the optional
 * neighbour query (used for fence/wall connections).
 */
export function getBlockShapeModel(
  blockId: string,
  props?: Readonly<Record<string, string>>,
  neighbor?: NeighborQuery,
): BlockShapeModel {
  const { kind, path } = classify(blockId);

  switch (kind) {
    case "slab":
      return slabModel(props);
    case "stairs":
      return stairsModel(props);
    case "fence":
      return fenceModel(neighbor);
    case "wall":
      return wallModel(neighbor);
    case "door":
      return doorModel(blockId, props);
    case "trapdoor":
      return trapdoorModel(blockId, props);
    case "torch":
      return torchModel(blockId, path, props);
    case "lantern":
      return lanternModel(props);
    case "cross":
      return crossModel(blockId);
    case "directional": {
      if (isLogLikePath(path)) return logModel(blockId, props);
      return facingBlockModel(blockId, props);
    }
    case "water":
      return waterModel(props);
    case "cube":
    default:
      return {
        kind: "cube",
        boxes: [unitBox()],
        crossQuads: [],
        fullCube: true,
        frontFace: null,
      };
  }
}
