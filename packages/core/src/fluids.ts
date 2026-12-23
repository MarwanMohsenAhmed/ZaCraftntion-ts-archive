import { applyOp } from "./operations.js";
import { cloneProps, cloneScene, getPaletteEntryKey } from "./scene.js";
import type {
  BlockSetOp,
  NonBatchOperation,
  PaletteEntry,
  Scene,
  Vec3,
} from "./types.js";

/**
 * Deterministic Minecraft-style fluid simulation (water/lava cellular automata).
 *
 * Conventions:
 * - Game ticks at 20 TPS. Water updates every 5 ticks; lava every 30 ticks
 *   (both dimensions). Snapshots are recorded only on ticks that changed blocks.
 * - `level` 0 is a source; 1..7 is flowing distance from the source (higher is
 *   shallower). Water spreads up to distance 7; lava spreads up to distance 3
 *   in the overworld and 7 in the nether.
 * - `falling` marks cells in a falling column. A falling cell keeps the level of
 *   the cell above it (source stays level 0) and does not spread horizontally
 *   while the cell below it is a falling cell or empty.
 * - Source cells always serialize without a `level` prop; flowing cells carry
 *   `level: "N"`; falling cells additionally carry `falling: "true"`.
 * - Then-world world state treats any non-air, non-fluid block as a solid barrier.
 */

export type FluidType = "water" | "lava";

/** One fluid cell: level 0 = source, 1..7 = flowing distance, higher = shallower. */
export interface FluidCell {
  type: FluidType;
  level: number;
  falling: boolean;
}

export type FluidKey = string;

export const FLUID_TICK_RATE = 20;
export const WATER_UPDATE_INTERVAL_TICKS = 5;
export const LAVA_UPDATE_INTERVAL_TICKS = 30;
export const WATER_MAX_SPREAD_DISTANCE = 7;
export const LAVA_MAX_SPREAD_DISTANCE_OVERWORLD = 3;
export const LAVA_MAX_SPREAD_DISTANCE_NETHER = 7;
export const DOWNHILL_SEARCH_LIMIT = 4;

export interface FluidSimulationOptions {
  /** Number of game ticks to simulate (20 TPS). Defaults to 200. */
  maxTicks?: number;
  /** Dimension affects lava spread distance: overworld 3, nether 7. Defaults to overworld. */
  dimension?: "overworld" | "nether";
}

export interface FluidSnapshot {
  tick: number;
  timeSeconds: number;
  /** Diff block.set/block.remove ops from the previous state, sorted by x, y, z. */
  ops: NonBatchOperation[];
}

export interface FluidEvent {
  type: "reaction" | "infinite_source" | "flow";
  tick: number;
  timeSeconds: number;
  pos: Vec3;
  details?: string;
}

export interface FluidSimulationResult {
  snapshots: FluidSnapshot[];
  events: FluidEvent[];
  finalScene: Scene;
  finalOps: NonBatchOperation[];
  /** Applies snapshots 0..index-1 to a fresh clone of the original scene. */
  applySnapshot(index: number): Scene;
}

const AIR_BLOCK_ID = "minecraft:air";
const WATER_BLOCK_ID = "minecraft:water";
const LAVA_BLOCK_ID = "minecraft:lava";
const OBSIDIAN_BLOCK_ID = "minecraft:obsidian";
const COBBLESTONE_BLOCK_ID = "minecraft:cobblestone";
const STONE_BLOCK_ID = "minecraft:stone";

const HORIZONTAL_DIRS: readonly Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** Stable neighbor scan order for reactions: above, then horizontal, then below. */
const ADJACENT_OFFSETS: readonly Vec3[] = [
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, -1, 0],
];

interface BlockState {
  id: string;
  props?: Record<string, string>;
}

interface PendingChange {
  pos: Vec3;
  before: BlockState | undefined;
}

/** Canonical coordinate key, e.g. `"1,-2,3"`. */
export function fluidKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function parseFluidKey(key: string): Vec3 | undefined {
  const parts = key.split(",");
  if (parts.length !== 3) {
    return undefined;
  }
  const x = Number(parts[0]);
  const y = Number(parts[1]);
  const z = Number(parts[2]);
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(z)) {
    return undefined;
  }
  return [x, y, z];
}

function fluidTypeForBlockId(id: string): FluidType | undefined {
  if (id === WATER_BLOCK_ID) {
    return "water";
  }
  if (id === LAVA_BLOCK_ID) {
    return "lava";
  }
  return undefined;
}

function fluidBlockId(type: FluidType): string {
  return type === "water" ? WATER_BLOCK_ID : LAVA_BLOCK_ID;
}

function parseFluidLevel(raw: string | undefined): number {
  if (raw === undefined) {
    return 0;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return 0;
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    return 0;
  }
  if (value < 0) {
    return 0;
  }
  if (value > 7) {
    return 7;
  }
  return value;
}

function fluidCellFromEntry(type: FluidType, props?: Record<string, string>): FluidCell {
  const level = parseFluidLevel(props?.["level"]);
  const falling = props?.["falling"] === "true";
  return { type, level, falling };
}

function encodeFluidProps(cell: FluidCell): Record<string, string> | undefined {
  const props: Record<string, string> = {};
  if (cell.level > 0) {
    props["level"] = String(cell.level);
  }
  if (cell.falling) {
    props["falling"] = "true";
  }
  return Object.keys(props).length > 0 ? props : undefined;
}

function blockStateFromEntry(entry: PaletteEntry): BlockState {
  const props = cloneProps(entry.props);
  return props !== undefined ? { id: entry.id, props } : { id: entry.id };
}

function comparePos(a: Vec3, b: Vec3): number {
  if (a[0] !== b[0]) {
    return a[0] - b[0];
  }
  if (a[1] !== b[1]) {
    return a[1] - b[1];
  }
  return a[2] - b[2];
}

function stateSignature(state: BlockState | undefined): string {
  if (state === undefined || state.id === AIR_BLOCK_ID) {
    return "";
  }
  return getPaletteEntryKey(state.id, state.props);
}

/**
 * Reads water/lava cells from the scene's sparse blocks.
 * `level` defaults to 0 and clamps to 0..7; `falling` is true only for "true".
 * Non-fluid blocks (including air) are ignored.
 */
export function extractFluidGrid(scene: Scene): Map<string, FluidCell> {
  const grid = new Map<string, FluidCell>();
  const palette = scene.world.palette;
  for (const block of scene.world.storage.blocks) {
    const entry = palette[block[3]];
    if (entry === undefined) {
      continue;
    }
    const type = fluidTypeForBlockId(entry.id);
    if (type === undefined) {
      continue;
    }
    grid.set(fluidKey(block[0], block[1], block[2]), fluidCellFromEntry(type, entry.props));
  }
  return grid;
}

function normalizeMaxTicks(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 200;
  }
  return Math.max(0, Math.floor(value));
}

/**
 * Simulates deterministic water/lava cellular automata over a scene.
 *
 * Ticks run from 1 to `maxTicks` (default 200) at 20 TPS. On each tick whose
 * schedule is due, fluid passes run in sorted coordinate order:
 * 1. Water (every 5 ticks): falling, horizontal spread, infinite sources, reactions.
 * 2. Lava (every 30 ticks): falling, horizontal spread, reactions.
 *
 * Reactions:
 * - Lava falling (falling: true) directly above a water source replaces that
 *   water source with `minecraft:stone`; the lava cell remains.
 * - Any other lava cell adjacent (6-neighbor) to water becomes solid: lava
 *   source (level 0) -> `minecraft:obsidian`, flowing lava -> `minecraft:cobblestone`.
 *
 * Snapshots contain only ticks that produced block changes. `applySnapshot` is
 * pure and replays ops over a fresh clone of the original scene.
 */
export function simulateFluids(
  scene: Scene,
  options?: FluidSimulationOptions
): FluidSimulationResult {
  const maxTicks = normalizeMaxTicks(options?.maxTicks);
  const dimension: "overworld" | "nether" =
    options?.dimension === "nether" ? "nether" : "overworld";
  const originalScene = cloneScene(scene);

  const blocks = new Map<string, BlockState>();
  const fluids = new Map<string, FluidCell>();
  const solids = new Set<string>();
  const pending = new Map<string, PendingChange>();
  const snapshots: FluidSnapshot[] = [];
  const events: FluidEvent[] = [];

  const palette = originalScene.world.palette;
  for (const block of originalScene.world.storage.blocks) {
    const entry = palette[block[3]];
    if (entry === undefined || entry.id === AIR_BLOCK_ID) {
      continue;
    }
    const key = fluidKey(block[0], block[1], block[2]);
    blocks.set(key, blockStateFromEntry(entry));
    const type = fluidTypeForBlockId(entry.id);
    if (type !== undefined) {
      fluids.set(key, fluidCellFromEntry(type, entry.props));
    } else {
      solids.add(key);
    }
  }

  function recordBefore(key: string, pos: Vec3): void {
    if (pending.has(key)) {
      return;
    }
    const existing = blocks.get(key);
    const beforeProps = existing === undefined ? undefined : cloneProps(existing.props);
    pending.set(key, {
      pos: [pos[0], pos[1], pos[2]],
      before:
        existing === undefined
          ? undefined
          : beforeProps !== undefined
            ? { id: existing.id, props: beforeProps }
            : { id: existing.id },
    });
  }

  function setFluid(pos: Vec3, cell: FluidCell): void {
    const key = fluidKey(pos[0], pos[1], pos[2]);
    recordBefore(key, pos);
    const props = encodeFluidProps(cell);
    blocks.set(
      key,
      props !== undefined
        ? { id: fluidBlockId(cell.type), props }
        : { id: fluidBlockId(cell.type) }
    );
    fluids.set(key, { type: cell.type, level: cell.level, falling: cell.falling });
    solids.delete(key);
  }

  function setSolid(pos: Vec3, blockId: string): void {
    const key = fluidKey(pos[0], pos[1], pos[2]);
    recordBefore(key, pos);
    blocks.set(key, { id: blockId });
    fluids.delete(key);
    solids.add(key);
  }

  function sortedFluidPositions(type?: FluidType): Vec3[] {
    const out: Vec3[] = [];
    for (const [key, cell] of fluids) {
      if (type !== undefined && cell.type !== type) {
        continue;
      }
      const pos = parseFluidKey(key);
      if (pos !== undefined) {
        out.push(pos);
      }
    }
    out.sort(comparePos);
    return out;
  }

  /**
   * Shortest BFS path (in cells, candidate cell = 1) from `start` across
   * same-level empty cells to a cell whose below cell is empty (a drop).
   * Returns Infinity when no drop is reachable within DOWNHILL_SEARCH_LIMIT.
   */
  function computeDropDistance(start: Vec3): number {
    const startKey = fluidKey(start[0], start[1], start[2]);
    const visited = new Set<string>([startKey]);
    const queue: Array<{ x: number; z: number; distance: number }> = [
      { x: start[0], z: start[2], distance: 1 },
    ];
    let head = 0;
    while (head < queue.length) {
      const node = queue[head];
      head++;
      if (node === undefined) {
        continue;
      }
      const belowKey = fluidKey(node.x, start[1] - 1, node.z);
      if (!solids.has(belowKey) && !fluids.has(belowKey)) {
        return node.distance;
      }
      if (node.distance >= DOWNHILL_SEARCH_LIMIT) {
        continue;
      }
      for (const dir of HORIZONTAL_DIRS) {
        const nx = node.x + dir[0];
        const nz = node.z + dir[2];
        const key = fluidKey(nx, start[1], nz);
        if (visited.has(key)) {
          continue;
        }
        visited.add(key);
        if (solids.has(key) || fluids.has(key)) {
          continue;
        }
        queue.push({ x: nx, z: nz, distance: node.distance + 1 });
      }
    }
    return Infinity;
  }

  function updateFluid(type: FluidType): void {
    const maxDistance =
      type === "water"
        ? WATER_MAX_SPREAD_DISTANCE
        : dimension === "nether"
          ? LAVA_MAX_SPREAD_DISTANCE_NETHER
          : LAVA_MAX_SPREAD_DISTANCE_OVERWORLD;
    const cells = sortedFluidPositions(type);

    // Falling first: place a falling cell directly below into empty space.
    for (const pos of cells) {
      const cell = fluids.get(fluidKey(pos[0], pos[1], pos[2]));
      if (cell === undefined || cell.type !== type) {
        continue;
      }
      const below: Vec3 = [pos[0], pos[1] - 1, pos[2]];
      const belowKey = fluidKey(below[0], below[1], below[2]);
      if (!solids.has(belowKey) && !fluids.has(belowKey)) {
        setFluid(below, { type, level: cell.level, falling: true });
      }
    }

    // Horizontal spread from cells that are supported below.
    for (const pos of cells) {
      const key = fluidKey(pos[0], pos[1], pos[2]);
      const cell = fluids.get(key);
      if (cell === undefined || cell.type !== type) {
        continue;
      }
      const belowKey = fluidKey(pos[0], pos[1] - 1, pos[2]);
      const belowSolid = solids.has(belowKey);
      const belowFluid = fluids.get(belowKey);
      if (!belowSolid && belowFluid === undefined) {
        // Empty below: this cell can fall and never spreads horizontally.
        continue;
      }
      if (belowFluid !== undefined) {
        if (belowFluid.falling) {
          // Part of a falling column; only the landing cell spreads.
          continue;
        }
        if (belowFluid.type !== type) {
          // Opposite fluid below; reaction pass handles it.
          continue;
        }
      }

      const newLevel = cell.level + 1;
      if (newLevel > maxDistance) {
        continue;
      }

      const candidates: Array<{ pos: Vec3; dropDistance: number }> = [];
      for (const dir of HORIZONTAL_DIRS) {
        const target: Vec3 = [pos[0] + dir[0], pos[1], pos[2] + dir[2]];
        const targetKey = fluidKey(target[0], target[1], target[2]);
        if (solids.has(targetKey)) {
          continue;
        }
        const targetFluid = fluids.get(targetKey);
        if (targetFluid !== undefined) {
          if (targetFluid.type !== type) {
            continue;
          }
          if (targetFluid.level <= newLevel) {
            continue;
          }
        }
        candidates.push({ pos: target, dropDistance: computeDropDistance(target) });
      }
      if (candidates.length === 0) {
        continue;
      }

      let bestDrop = Infinity;
      for (const candidate of candidates) {
        if (candidate.dropDistance < bestDrop) {
          bestDrop = candidate.dropDistance;
        }
      }
      const restrictToDrop = bestDrop <= DOWNHILL_SEARCH_LIMIT;

      for (const candidate of candidates) {
        if (restrictToDrop && candidate.dropDistance !== bestDrop) {
          continue;
        }
        const target = candidate.pos;
        const targetKey = fluidKey(target[0], target[1], target[2]);
        if (solids.has(targetKey)) {
          continue;
        }
        const existing = fluids.get(targetKey);
        if (existing !== undefined) {
          if (existing.type !== type) {
            continue;
          }
          if (existing.level <= newLevel) {
            continue;
          }
        }
        setFluid(target, { type, level: newLevel, falling: false });
      }
    }
  }

  function applyInfiniteWaterSources(tick: number): void {
    const timeSeconds = tick / FLUID_TICK_RATE;
    const cells = sortedFluidPositions("water");
    for (const pos of cells) {
      const key = fluidKey(pos[0], pos[1], pos[2]);
      const cell = fluids.get(key);
      if (cell === undefined || cell.type !== "water" || cell.level < 1) {
        continue;
      }
      const belowKey = fluidKey(pos[0], pos[1] - 1, pos[2]);
      if (!solids.has(belowKey)) {
        continue;
      }
      let adjacentSources = 0;
      for (const dir of HORIZONTAL_DIRS) {
        const neighbor = fluids.get(fluidKey(pos[0] + dir[0], pos[1], pos[2] + dir[2]));
        if (neighbor !== undefined && neighbor.type === "water" && neighbor.level === 0) {
          adjacentSources++;
        }
      }
      if (adjacentSources < 2) {
        continue;
      }
      setFluid(pos, { type: "water", level: 0, falling: false });
      events.push({
        type: "infinite_source",
        tick,
        timeSeconds,
        pos: [pos[0], pos[1], pos[2]],
        details: "water",
      });
    }
  }

  function applyReactions(tick: number): void {
    const timeSeconds = tick / FLUID_TICK_RATE;
    const lavaCells = sortedFluidPositions("lava");
    for (const pos of lavaCells) {
      const key = fluidKey(pos[0], pos[1], pos[2]);
      const lava = fluids.get(key);
      if (lava === undefined || lava.type !== "lava") {
        continue;
      }
      const belowPos: Vec3 = [pos[0], pos[1] - 1, pos[2]];
      const belowFluid = fluids.get(fluidKey(belowPos[0], belowPos[1], belowPos[2]));
      if (
        lava.falling &&
        belowFluid !== undefined &&
        belowFluid.type === "water" &&
        belowFluid.level === 0
      ) {
        // Falling lava onto a water source: water becomes stone, lava remains.
        setSolid(belowPos, STONE_BLOCK_ID);
        events.push({
          type: "reaction",
          tick,
          timeSeconds,
          pos: belowPos,
          details: "stone",
        });
        continue;
      }

      let touchesWater = false;
      for (const offset of ADJACENT_OFFSETS) {
        const neighbor = fluids.get(
          fluidKey(pos[0] + offset[0], pos[1] + offset[1], pos[2] + offset[2])
        );
        if (neighbor !== undefined && neighbor.type === "water") {
          touchesWater = true;
          break;
        }
      }
      if (!touchesWater) {
        continue;
      }
      const isSource = lava.level === 0;
      setSolid(pos, isSource ? OBSIDIAN_BLOCK_ID : COBBLESTONE_BLOCK_ID);
      events.push({
        type: "reaction",
        tick,
        timeSeconds,
        pos: [pos[0], pos[1], pos[2]],
        details: isSource ? "obsidian" : "cobblestone",
      });
    }
  }

  function commitTick(tick: number): FluidSnapshot | undefined {
    const changes = Array.from(pending.values()).sort((a, b) => comparePos(a.pos, b.pos));
    const ops: NonBatchOperation[] = [];
    for (const change of changes) {
      const key = fluidKey(change.pos[0], change.pos[1], change.pos[2]);
      const after = blocks.get(key);
      if (stateSignature(change.before) === stateSignature(after)) {
        continue;
      }
      const pos: Vec3 = [change.pos[0], change.pos[1], change.pos[2]];
      if (after === undefined || after.id === AIR_BLOCK_ID) {
        ops.push({ type: "block.remove", pos });
      } else {
        const op: BlockSetOp = { type: "block.set", pos, blockId: after.id };
        const props = cloneProps(after.props);
        if (props !== undefined) {
          op.props = props;
        }
        ops.push(op);
      }
    }
    pending.clear();
    if (ops.length === 0) {
      return undefined;
    }
    return { tick, timeSeconds: tick / FLUID_TICK_RATE, ops };
  }

  for (let tick = 1; tick <= maxTicks; tick++) {
    if (tick % WATER_UPDATE_INTERVAL_TICKS === 0) {
      updateFluid("water");
      applyInfiniteWaterSources(tick);
      applyReactions(tick);
    }
    if (tick % LAVA_UPDATE_INTERVAL_TICKS === 0) {
      updateFluid("lava");
      applyReactions(tick);
    }
    const snapshot = commitTick(tick);
    if (snapshot !== undefined) {
      snapshots.push(snapshot);
    }
  }

  function applySnapshot(index: number): Scene {
    const count = Number.isFinite(index)
      ? Math.max(0, Math.min(snapshots.length, Math.floor(index)))
      : 0;
    let current = cloneScene(originalScene);
    for (let i = 0; i < count; i++) {
      const snapshot = snapshots[i];
      if (snapshot === undefined) {
        continue;
      }
      for (const op of snapshot.ops) {
        const result = applyOp(current, op);
        if (!result.ok) {
          throw new Error(`Failed to apply fluid snapshot op: ${result.error}`);
        }
        current = result.scene;
      }
    }
    return current;
  }

  const finalOps: NonBatchOperation[] = [];
  for (const snapshot of snapshots) {
    for (const op of snapshot.ops) {
      if (op.type === "block.set") {
        const copy: BlockSetOp = {
          type: "block.set",
          pos: [op.pos[0], op.pos[1], op.pos[2]],
          blockId: op.blockId,
        };
        const props = cloneProps(op.props);
        if (props !== undefined) {
          copy.props = props;
        }
        finalOps.push(copy);
      } else if (op.type === "block.remove") {
        finalOps.push({
          type: "block.remove",
          pos: [op.pos[0], op.pos[1], op.pos[2]],
        });
      } else {
        finalOps.push(op);
      }
    }
  }

  const finalScene = applySnapshot(snapshots.length);

  return {
    snapshots,
    events,
    finalScene,
    finalOps,
    applySnapshot,
  };
}

/**
 * Entity effects while inside a fluid cell.
 *
 * Water: dragFactor 0.5, gravityFactor 0.35, extinguishFire true, slowFactor 0.5,
 * upwardPush 1.2 for a non-falling source, 0.4 for flowing water, 0 in a falling column.
 * Lava: dragFactor 0.35, gravityFactor 0.6, slowFactor 0.25, no extinguish, no push.
 * Undefined: neutral factors (drag 1, gravity 1, slow 1, no push).
 */
export function getFluidEntityEffects(cell: FluidCell | Readonly<FluidCell> | undefined): {
  water: boolean;
  lava: boolean;
  dragFactor: number;
  gravityFactor: number;
  extinguishFire: boolean;
  upwardPush: number;
  slowFactor: number;
} {
  if (cell === undefined) {
    return {
      water: false,
      lava: false,
      dragFactor: 1,
      gravityFactor: 1,
      extinguishFire: false,
      upwardPush: 0,
      slowFactor: 1,
    };
  }
  if (cell.type === "water") {
    const upwardPush = cell.falling ? 0 : cell.level === 0 ? 1.2 : 0.4;
    return {
      water: true,
      lava: false,
      dragFactor: 0.5,
      gravityFactor: 0.35,
      extinguishFire: true,
      upwardPush,
      slowFactor: 0.5,
    };
  }
  return {
    water: false,
    lava: true,
    dragFactor: 0.35,
    gravityFactor: 0.6,
    extinguishFire: false,
    upwardPush: 0,
    slowFactor: 0.25,
  };
}

/**
 * Computes a normalized flow vector from neighboring fluid levels.
 *
 * - Falling cells flow straight down `[0, -1, 0]`.
 * - Otherwise the horizontal gradient pushes away from higher-level neighbors
 *   (equivalently toward lower-level neighbors); normalized to unit length.
 * - With no horizontal gradient, a fluid cell is treated as able to fall
 *   (grids carry no solidity data) and returns `[0, -1, 0]`.
 * - For a non-fluid cell, the vector points toward nearby fluid weighted by
 *   depth (lower levels attract more); `[0, 0, 0]` when no fluid neighbors exist.
 */
export function getFluidFlowVector(
  grid: ReadonlyMap<string, FluidCell>,
  x: number,
  y: number,
  z: number
): Vec3 {
  const self = grid.get(fluidKey(x, y, z));
  if (self !== undefined && self.falling) {
    return [0, -1, 0];
  }

  let vx = 0;
  let vz = 0;
  if (self !== undefined) {
    for (const dir of HORIZONTAL_DIRS) {
      const neighbor = grid.get(fluidKey(x + dir[0], y, z + dir[2]));
      if (neighbor === undefined || neighbor.type !== self.type) {
        continue;
      }
      const weight = self.level - neighbor.level;
      vx += dir[0] * weight;
      vz += dir[2] * weight;
    }
  } else {
    for (const dir of HORIZONTAL_DIRS) {
      const neighbor = grid.get(fluidKey(x + dir[0], y, z + dir[2]));
      if (neighbor === undefined) {
        continue;
      }
      const weight = 8 - neighbor.level;
      vx += dir[0] * weight;
      vz += dir[2] * weight;
    }
  }

  const length = Math.hypot(vx, vz);
  if (length > 1e-9) {
    return [vx / length, 0, vz / length];
  }
  if (self !== undefined) {
    return [0, -1, 0];
  }
  return [0, 0, 0];
}
