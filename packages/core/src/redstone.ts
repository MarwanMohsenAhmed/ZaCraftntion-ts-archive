import { applyOp } from "./operations.js";
import { cloneProps, cloneScene, getPaletteEntryKey } from "./scene.js";
import type { BlockSetOp, NonBatchOperation, Scene, Vec3 } from "./types.js";

/**
 * Deterministic Minecraft-style Redstone logic / mechanism simulator.
 *
 * Timing:
 * - One Redstone tick = 2 game ticks = 0.1s (10 redstone ticks per second).
 *   `timeSeconds = tick / REDSTONE_TICK_RATE`.
 * - Ticks run `1..maxTicks` (`maxTicks` defaults to 40 = 4s). Tick 0 is the
 *   initial scene; snapshots are recorded only on ticks that produced ops.
 * - `RedstoneInput.tick` is a Redstone tick; inputs with tick < 1 are applied
 *   at tick 1. Inputs are ordered deterministically by (tick, pos, action).
 *
 * Power model (simplified, deterministic; no random, no block-entity order):
 * - Strong sources: `redstone_block` (15), powered lever/button/pressure_plate
 *   (15). They deliver 15 to every 6-adjacent wire (injection) and every
 *   6-adjacent component (lamp/door/trapdoor/piston/tnt/torch/repeater).
 * - A lit redstone torch (floor or wall) delivers 15 to every 6-adjacent wire
 *   and component.
 * - A powered repeater delivers 15 only to its front cell (`pos + facing`).
 *   It does not emit backwards or sideways; the front cell receiving it may be
 *   a wire (injected at 15), a component, or nothing (a solid block blocks it).
 * - Wires: a wire adjacent (6-neighbor) to a strong source, lit torch, or
 *   directly at the front of a powered repeater is injected at 15. Wire power
 *   then decays by 1 per wire step through the wire graph: an adjacent wire is
 *   14, the next 13, ... down to 0 (power never propagates below 1). Wires
 *   connect horizontally (4-neighbors) and diagonal-up/down by one block:
 *     - up from p=(x,y,z) to (x+dx,y+1,z+dz): allowed when the cell at
 *       (x+dx,y,z+dz) is a solid opaque block (the wire climbs that block) and
 *       the cell above p, (x,y+1,z), is not solid opaque (headroom).
 *     - down from p to (x+dx,y-1,z+dz): allowed when (x+dx,y,z+dz) is not solid
 *       opaque and the cell below p, (x,y-1,z), is solid opaque (p sits on a
 *       support block and steps down).
 *   Solid opaque blocks block wire-to-wire propagation (they are not
 *   conductors in this model; there is no strong-power-through-block chain).
 * - A wire delivers its current power level to 6-adjacent components.
 * - Components (lamp/door/trapdoor/piston/tnt/torch) receive the maximum
 *   power from their 6 neighbors (wire power, adjacent strong source/lit torch,
 *   or an adjacent powered repeater whose front cell is the component cell).
 *
 * Delays (all deterministic, applied at the start of the due tick):
 * - Redstone torch (inverter): lit = no input power. Its lit state changes
 *   TORCH_DELAY_TICKS (1) redstone tick after it observes a different desired
 *   state. Input power is evaluated on a network that excludes the torch's own
 *   output, so a wire powered by the torch never feeds back into it.
 *   Burnout: if a torch changes lit state more than
 *   TORCH_BURNOUT_TOGGLE_LIMIT (8) times within TORCH_BURNOUT_WINDOW_TICKS
 *   (20) redstone ticks, it is forced unlit for TORCH_BURNOUT_DURATION_TICKS
 *   (20) ticks and a `torch_burnout` event is emitted.
 * - Repeater: desired powered = power at the cell directly behind it
 *   (`pos - facing`). Facing is where it outputs (north = -Z, south = +Z,
 *   east = +X, west = -X; default north). A diode: never transmits backward or
 *   sideways. State changes are scheduled `delay` redstone ticks later
 *   (`props.delay`, clamped to 1..4; default 1).
 * - Lamp / door / trapdoor: react immediately during the tick in which their
 *   desired state changes (power > 0). Lamps update `lit`, doors/trapdoors
 *   update `open`, and all preserve unrelated props. Lamp lit state is exposed
 *   via props (`lit: "true"|"false"`), matching the lighting engine convention.
 * - Piston: desired extended = power > 0. Extends/retracts
 *   PISTON_DELAY_TICKS (1) redstone tick later.
 *   Extension pushes the contiguous line of non-air blocks starting at the
 *   front cell `pos + facing` forward by one block (into the air gap after the
 *   line). At most PISTON_MAX_PUSH_BLOCKS (12) blocks may be pushed; a longer
 *   line or an unpushable block (bedrock, obsidian, barrier, command block,
 *   structure block, end portal, piston head) blocks extension (no state
 *   change, no event; the piston stays retracted while continuously powered).
 *   Retraction clears `extended`. A sticky piston additionally pulls the
 *   nearest non-air pushable block in front (at distance >= 2; distance 1 is
 *   the head gap left by the push) back one cell toward the piston into the
 *   empty cell before it. A non-sticky piston leaves pushed blocks in place.
 * - TNT: when its cell receives power > 0, the block is removed immediately
 *   (snapshot op `block.remove`) and `tnt_ignited` is emitted; after
 *   TNT_FUSE_TICKS (40) redstone ticks (4s) `tnt_exploded` is emitted with
 *   details "4" (blast radius). No block destruction is performed here.
 * - Button: `press` sets powered true and schedules an automatic release after
 *   BUTTON_PRESS_TICKS (10) redstone ticks (1s), emitting `button_release`.
 *   `release` releases immediately. Lever `toggle` flips powered.
 *   Pressure plate `press`/`release` sets powered true/false.
 * - Wire blocks also store their current wire power in props (`power` "0".."15")
 *   when it differs from the computed level; this mutation is part of the ops.
 *
 * Snapshots:
 * - Each snapshot holds sorted `block.set` / `block.remove` ops that transform
 *   the previous tick state into the state at the end of `tick`.
 * - `applySnapshot(index)` follows the fluids convention: index 0 returns a
 *   clone of the original scene; index i applies `snapshots[0..i-1]`.
 *   `applySnapshot(snapshots.length)` equals `finalScene`.
 */

export const REDSTONE_TICK_RATE = 10;
export const REDSTONE_TICK_SECONDS = 0.1;
export const DEFAULT_REDSTONE_MAX_TICKS = 40;

export const TORCH_DELAY_TICKS = 1;
export const TORCH_BURNOUT_TOGGLE_LIMIT = 8;
export const TORCH_BURNOUT_WINDOW_TICKS = 20;
export const TORCH_BURNOUT_DURATION_TICKS = 20;

export const REPEATER_MIN_DELAY_TICKS = 1;
export const REPEATER_MAX_DELAY_TICKS = 4;

export const PISTON_DELAY_TICKS = 1;
export const PISTON_MAX_PUSH_BLOCKS = 12;

export const BUTTON_PRESS_TICKS = 10;
export const TNT_FUSE_TICKS = 40;
export const TNT_BLAST_RADIUS = 4;

export type RedstoneAction = "toggle" | "press" | "release";

export interface RedstoneInput {
  /** Redstone tick (0.1s each) at which the input is applied. */
  tick: number;
  pos: Vec3;
  action: RedstoneAction;
}

export interface RedstoneSnapshot {
  tick: number;
  timeSeconds: number;
  ops: NonBatchOperation[];
}

export type RedstoneEventType =
  | "lamp"
  | "door"
  | "trapdoor"
  | "piston_extend"
  | "piston_retract"
  | "tnt_ignited"
  | "tnt_exploded"
  | "torch_burnout"
  | "button_release";

export interface RedstoneEvent {
  type: RedstoneEventType;
  tick: number;
  timeSeconds: number;
  pos: Vec3;
  details?: string;
}

export interface RedstoneSimulationOptions {
  /** Number of redstone ticks to simulate. Default 40. */
  maxTicks?: number;
  inputs?: readonly RedstoneInput[];
}

export interface RedstoneSimulationResult {
  snapshots: RedstoneSnapshot[];
  events: RedstoneEvent[];
  finalScene: Scene;
  finalOps: NonBatchOperation[];
  applySnapshot(index: number): Scene;
}

export interface RedstonePowerState {
  getPowerAt(x: number, y: number, z: number): number;
  getWirePowerAt(x: number, y: number, z: number): number;
}

export type RedstoneComponentKind =
  | "air"
  | "redstone_block"
  | "lever"
  | "button"
  | "pressure_plate"
  | "wire"
  | "torch"
  | "repeater"
  | "lamp"
  | "door"
  | "trapdoor"
  | "piston"
  | "tnt"
  | "block";

/** Deterministic map key for a block cell. */
export function redstoneKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function parseKey(key: string): Vec3 {
  const parts = key.split(",");
  return [Number(parts[0] ?? 0), Number(parts[1] ?? 0), Number(parts[2] ?? 0)];
}

function comparePos(a: Vec3, b: Vec3): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function normalizeBlockId(blockId: string): string {
  const trimmed = blockId.trim();
  return trimmed.includes(":") ? trimmed : `minecraft:${trimmed}`;
}

function localName(blockId: string): string {
  const normalized = normalizeBlockId(blockId);
  const idx = normalized.indexOf(":");
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

/**
 * Classifies a block id (namespaced or un-namespaced) into a redstone role.
 */
export function getRedstoneComponentKind(blockId: string): RedstoneComponentKind {
  const local = localName(blockId);
  if (local === "air" || local === "cave_air" || local === "void_air") return "air";
  if (local === "redstone_block") return "redstone_block";
  if (local === "redstone_wire") return "wire";
  if (local === "redstone_lamp") return "lamp";
  if (local === "redstone_torch" || local === "redstone_wall_torch") return "torch";
  if (local === "unlit_redstone_torch" || local === "unlit_redstone_wall_torch") {
    return "torch";
  }
  if (local.includes("repeater")) return "repeater";
  if (local.includes("lever")) return "lever";
  if (local.includes("button")) return "button";
  if (local.includes("pressure_plate")) return "pressure_plate";
  if (local.endsWith("_trapdoor")) return "trapdoor";
  if (local.endsWith("_door")) return "door";
  if (local === "tnt") return "tnt";
  if (local === "piston" || local === "sticky_piston") return "piston";
  return "block";
}

function isSolidOpaque(kind: RedstoneComponentKind): boolean {
  return (
    kind === "block" ||
    kind === "redstone_block" ||
    kind === "lamp" ||
    kind === "piston" ||
    kind === "tnt"
  );
}

interface BlockState {
  id: string;
  props?: Record<string, string>;
}

type BlocksMap = Map<string, BlockState>;

function cloneState(state: BlockState): BlockState {
  const props = cloneProps(state.props);
  return props !== undefined ? { id: state.id, props } : { id: state.id };
}

function cloneBlocks(blocks: BlocksMap): BlocksMap {
  const out: BlocksMap = new Map();
  for (const [key, state] of blocks) {
    out.set(key, cloneState(state));
  }
  return out;
}

function stateSignature(state: BlockState | undefined): string {
  if (state === undefined) return "";
  return getPaletteEntryKey(state.id, state.props);
}

function buildBlocks(scene: Scene): BlocksMap {
  const out: BlocksMap = new Map();
  const palette = scene.world.palette;
  for (const block of scene.world.storage.blocks) {
    const entry = palette[block[3]];
    if (entry === undefined) continue;
    const id = normalizeBlockId(entry.id);
    if (getRedstoneComponentKind(id) === "air") continue;
    const props = cloneProps(entry.props);
    out.set(
      redstoneKey(block[0], block[1], block[2]),
      props !== undefined ? { id, props } : { id }
    );
  }
  return out;
}

function propBool(state: BlockState | undefined, key: string, fallback = false): boolean {
  const value = state?.props?.[key];
  if (value === undefined) return fallback;
  return value === "true" || value === "1";
}

function updateBlockProps(
  blocks: BlocksMap,
  key: string,
  patch: Record<string, string | undefined>
): void {
  const current = blocks.get(key);
  if (current === undefined) return;
  const next: Record<string, string> = {};
  if (current.props !== undefined) {
    for (const k of Object.keys(current.props)) {
      const v = current.props[k];
      if (v !== undefined) next[k] = v;
    }
  }
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    if (v === undefined) {
      delete next[k];
    } else {
      next[k] = v;
    }
  }
  blocks.set(key, Object.keys(next).length > 0 ? { id: current.id, props: next } : { id: current.id });
}

function parseFacing(props: Record<string, string> | undefined): Vec3 {
  const raw = (props?.facing ?? "north").toLowerCase();
  switch (raw) {
    case "east":
      return [1, 0, 0];
    case "west":
      return [-1, 0, 0];
    case "south":
      return [0, 0, 1];
    case "north":
      return [0, 0, -1];
    default:
      return [0, 0, -1];
  }
}

function parseRepeaterDelay(props: Record<string, string> | undefined): number {
  const raw = props?.delay;
  const parsed = raw === undefined ? 1 : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return REPEATER_MIN_DELAY_TICKS;
  return Math.max(
    REPEATER_MIN_DELAY_TICKS,
    Math.min(REPEATER_MAX_DELAY_TICKS, Math.trunc(parsed))
  );
}

function initialTorchLit(id: string, props: Record<string, string> | undefined): boolean {
  if (props?.lit !== undefined) return props.lit === "true";
  return !localName(id).startsWith("unlit_");
}

function initialRepeaterPowered(
  id: string,
  props: Record<string, string> | undefined
): boolean {
  if (props?.powered !== undefined) return props.powered === "true";
  return localName(id).includes("powered_repeater");
}

function isStrongSource(state: BlockState | undefined): boolean {
  if (state === undefined) return false;
  const kind = getRedstoneComponentKind(state.id);
  if (kind === "redstone_block") return true;
  if (kind === "lever" || kind === "button" || kind === "pressure_plate") {
    return propBool(state, "powered", false);
  }
  return false;
}

const NEIGHBORS_6: readonly Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

const HORIZONTAL_4: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

interface TorchState {
  pos: Vec3;
  lit: boolean;
  toggles: number[];
  burnoutUntil: number;
}

interface RepeaterState {
  pos: Vec3;
  dir: Vec3;
  delay: number;
  powered: boolean;
}

interface PendingBool {
  dueTick: number;
  target: boolean;
}

interface WireNetwork {
  wirePower: Map<string, number>;
}

interface SceneComponentStates {
  torches: Map<string, TorchState>;
  repeaters: Map<string, RepeaterState>;
}

function initComponentStates(blocks: BlocksMap): SceneComponentStates {
  const torches = new Map<string, TorchState>();
  const repeaters = new Map<string, RepeaterState>();
  for (const [key, state] of blocks) {
    const kind = getRedstoneComponentKind(state.id);
    const pos = parseKey(key);
    if (kind === "torch") {
      torches.set(key, {
        pos,
        lit: initialTorchLit(state.id, state.props),
        toggles: [],
        burnoutUntil: 0,
      });
    } else if (kind === "repeater") {
      repeaters.set(key, {
        pos,
        dir: parseFacing(state.props),
        delay: parseRepeaterDelay(state.props),
        powered: initialRepeaterPowered(state.id, state.props),
      });
    }
  }
  return { torches, repeaters };
}

function wireNeighbors(p: Vec3, blocks: BlocksMap): Vec3[] {
  const out: Vec3[] = [];
  const isWire = (pos: Vec3): boolean => {
    const st = blocks.get(redstoneKey(pos[0], pos[1], pos[2]));
    return st !== undefined && getRedstoneComponentKind(st.id) === "wire";
  };
  const isSolid = (pos: Vec3): boolean => {
    const st = blocks.get(redstoneKey(pos[0], pos[1], pos[2]));
    if (st === undefined) return false;
    return isSolidOpaque(getRedstoneComponentKind(st.id));
  };
  for (const [dx, dz] of HORIZONTAL_4) {
    const h: Vec3 = [p[0] + dx, p[1], p[2] + dz];
    if (isWire(h)) out.push(h);
    const up: Vec3 = [p[0] + dx, p[1] + 1, p[2] + dz];
    if (isWire(up) && isSolid(h) && !isSolid([p[0], p[1] + 1, p[2]])) {
      out.push(up);
    }
    const down: Vec3 = [p[0] + dx, p[1] - 1, p[2] + dz];
    if (isWire(down) && !isSolid(h) && isSolid([p[0], p[1] - 1, p[2]])) {
      out.push(down);
    }
  }
  return out;
}

function computeWireNetwork(
  blocks: BlocksMap,
  torches: Map<string, TorchState>,
  repeaters: Map<string, RepeaterState>,
  excludeTorchKey?: string,
  excludeRepeaterKey?: string
): WireNetwork {
  const wireKeys: string[] = [];
  const wirePos = new Map<string, Vec3>();
  for (const [key, state] of blocks) {
    if (getRedstoneComponentKind(state.id) === "wire") {
      wireKeys.push(key);
      wirePos.set(key, parseKey(key));
    }
  }
  wireKeys.sort();

  const power = new Map<string, number>();
  const queue: string[] = [];

  for (const key of wireKeys) {
    const p = wirePos.get(key);
    if (p === undefined) continue;
    let seeded = false;
    for (const d of NEIGHBORS_6) {
      const np: Vec3 = [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
      const nk = redstoneKey(np[0], np[1], np[2]);
      const nst = blocks.get(nk);
      if (nst === undefined) continue;
      if (isStrongSource(nst)) {
        seeded = true;
        break;
      }
      const nkind = getRedstoneComponentKind(nst.id);
      if (nkind === "torch" && nk !== excludeTorchKey) {
        if (torches.get(nk)?.lit === true) {
          seeded = true;
          break;
        }
      }
      if (nkind === "repeater" && nk !== excludeRepeaterKey) {
        const rep = repeaters.get(nk);
        if (
          rep !== undefined &&
          rep.powered &&
          np[0] + rep.dir[0] === p[0] &&
          np[1] + rep.dir[1] === p[1] &&
          np[2] + rep.dir[2] === p[2]
        ) {
          seeded = true;
          break;
        }
      }
    }
    if (seeded) {
      power.set(key, 15);
      queue.push(key);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const currentKey = queue[head++];
    if (currentKey === undefined) continue;
    const currentPower = power.get(currentKey);
    if (currentPower === undefined || currentPower <= 1) continue;
    const p = wirePos.get(currentKey);
    if (p === undefined) continue;
    const nextPower = currentPower - 1;
    for (const q of wireNeighbors(p, blocks)) {
      const qk = redstoneKey(q[0], q[1], q[2]);
      const existing = power.get(qk) ?? 0;
      if (nextPower > existing) {
        power.set(qk, nextPower);
        queue.push(qk);
      }
    }
  }

  return { wirePower: power };
}

function powerFromNeighbor(
  neighbor: BlockState,
  neighborPos: Vec3,
  targetPos: Vec3,
  network: WireNetwork,
  torches: Map<string, TorchState>,
  repeaters: Map<string, RepeaterState>,
  excludeTorchKey?: string,
  excludeRepeaterKey?: string
): number {
  const nk = redstoneKey(neighborPos[0], neighborPos[1], neighborPos[2]);
  const kind = getRedstoneComponentKind(neighbor.id);
  if (kind === "wire") return network.wirePower.get(nk) ?? 0;
  if (kind === "torch") {
    if (nk === excludeTorchKey) return 0;
    return torches.get(nk)?.lit === true ? 15 : 0;
  }
  if (kind === "repeater") {
    if (nk === excludeRepeaterKey) return 0;
    const rep = repeaters.get(nk);
    if (rep === undefined || !rep.powered) return 0;
    return neighborPos[0] + rep.dir[0] === targetPos[0] &&
      neighborPos[1] + rep.dir[1] === targetPos[1] &&
      neighborPos[2] + rep.dir[2] === targetPos[2]
      ? 15
      : 0;
  }
  if (isStrongSource(neighbor)) return 15;
  return 0;
}

function receivedPowerAt(
  pos: Vec3,
  blocks: BlocksMap,
  network: WireNetwork,
  torches: Map<string, TorchState>,
  repeaters: Map<string, RepeaterState>,
  excludeTorchKey?: string,
  excludeRepeaterKey?: string
): number {
  let best = 0;
  for (const d of NEIGHBORS_6) {
    const np: Vec3 = [pos[0] + d[0], pos[1] + d[1], pos[2] + d[2]];
    const nst = blocks.get(redstoneKey(np[0], np[1], np[2]));
    if (nst === undefined) continue;
    const value = powerFromNeighbor(
      nst,
      np,
      pos,
      network,
      torches,
      repeaters,
      excludeTorchKey,
      excludeRepeaterKey
    );
    if (value > best) best = value;
  }
  return best;
}

function powerAtSourceCell(
  sourcePos: Vec3,
  targetPos: Vec3,
  blocks: BlocksMap,
  network: WireNetwork,
  torches: Map<string, TorchState>,
  repeaters: Map<string, RepeaterState>,
  excludeRepeaterKey?: string
): number {
  const st = blocks.get(redstoneKey(sourcePos[0], sourcePos[1], sourcePos[2]));
  if (st === undefined) return 0;
  return powerFromNeighbor(
    st,
    sourcePos,
    targetPos,
    network,
    torches,
    repeaters,
    undefined,
    excludeRepeaterKey
  );
}

function isUnpushableId(id: string): boolean {
  const local = localName(id);
  return (
    local.includes("bedrock") ||
    local.includes("obsidian") ||
    local.includes("barrier") ||
    local.includes("command_block") ||
    local.includes("structure_block") ||
    local.includes("end_portal") ||
    local === "piston_head"
  );
}

function isStickyPiston(id: string): boolean {
  return localName(id) === "sticky_piston";
}

interface PushResult {
  ok: boolean;
  count: number;
}

function tryExtendPiston(blocks: BlocksMap, pos: Vec3, dir: Vec3): PushResult {
  const line: { state: BlockState; dist: number }[] = [];
  for (let k = 1; k <= PISTON_MAX_PUSH_BLOCKS + 1; k++) {
    const p: Vec3 = [pos[0] + dir[0] * k, pos[1] + dir[1] * k, pos[2] + dir[2] * k];
    const st = blocks.get(redstoneKey(p[0], p[1], p[2]));
    if (st === undefined) break;
    if (isUnpushableId(st.id)) return { ok: false, count: 0 };
    line.push({ state: st, dist: k });
    if (line.length > PISTON_MAX_PUSH_BLOCKS) return { ok: false, count: 0 };
  }
  for (let i = line.length - 1; i >= 0; i--) {
    const entry = line[i];
    if (entry === undefined) continue;
    const dst: Vec3 = [
      pos[0] + dir[0] * (entry.dist + 1),
      pos[1] + dir[1] * (entry.dist + 1),
      pos[2] + dir[2] * (entry.dist + 1),
    ];
    blocks.set(redstoneKey(dst[0], dst[1], dst[2]), cloneState(entry.state));
  }
  if (line.length > 0) {
    const front: Vec3 = [pos[0] + dir[0], pos[1] + dir[1], pos[2] + dir[2]];
    blocks.delete(redstoneKey(front[0], front[1], front[2]));
  }
  return { ok: true, count: line.length };
}

function tryStickyPull(blocks: BlocksMap, pos: Vec3, dir: Vec3): boolean {
  for (let k = 2; k <= PISTON_MAX_PUSH_BLOCKS + 1; k++) {
    const p: Vec3 = [pos[0] + dir[0] * k, pos[1] + dir[1] * k, pos[2] + dir[2] * k];
    const pKey = redstoneKey(p[0], p[1], p[2]);
    const st = blocks.get(pKey);
    if (st === undefined) continue;
    if (isUnpushableId(st.id)) return false;
    const dest: Vec3 = [
      pos[0] + dir[0] * (k - 1),
      pos[1] + dir[1] * (k - 1),
      pos[2] + dir[2] * (k - 1),
    ];
    const destKey = redstoneKey(dest[0], dest[1], dest[2]);
    if (blocks.has(destKey)) return false;
    blocks.set(destKey, cloneState(st));
    blocks.delete(pKey);
    return true;
  }
  return false;
}

function normalizeMaxTicks(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_REDSTONE_MAX_TICKS;
  return Math.max(0, Math.floor(value));
}

const ACTION_ORDER: Record<RedstoneAction, number> = { toggle: 0, press: 1, release: 2 };

function groupInputs(
  inputs: readonly RedstoneInput[] | undefined
): Map<number, RedstoneInput[]> {
  const grouped = new Map<number, RedstoneInput[]>();
  if (inputs === undefined) return grouped;
  const normalized: { tick: number; order: number; input: RedstoneInput }[] = [];
  inputs.forEach((input, index) => {
    const rawTick = Number.isFinite(input.tick) ? Math.floor(input.tick) : 1;
    normalized.push({
      tick: Math.max(1, rawTick),
      order: index,
      input,
    });
  });
  normalized.sort((a, b) => {
    if (a.tick !== b.tick) return a.tick - b.tick;
    const pa = a.input.pos;
    const pb = b.input.pos;
    if (pa[0] !== pb[0]) return pa[0] - pb[0];
    if (pa[1] !== pb[1]) return pa[1] - pb[1];
    if (pa[2] !== pb[2]) return pa[2] - pb[2];
    const ao = ACTION_ORDER[a.input.action] ?? 3;
    const bo = ACTION_ORDER[b.input.action] ?? 3;
    if (ao !== bo) return ao - bo;
    return a.order - b.order;
  });
  for (const entry of normalized) {
    const list = grouped.get(entry.tick);
    if (list === undefined) grouped.set(entry.tick, [entry.input]);
    else list.push(entry.input);
  }
  return grouped;
}

/**
 * Pure static power evaluation for a scene using the scene's stored props
 * (`lit` on torches, `powered` on repeaters/levers/buttons/plates).
 * Returns a map from `redstoneKey(x,y,z)` to power 0..15 for wire cells
 * (their propagated wire level) and non-wire redstone components (the power
 * they receive, or their emitted 15 for sources/torches/repeaters).
 */
export function computeRedstonePower(scene: Scene): Map<string, number> {
  const blocks = buildBlocks(scene);
  const { torches, repeaters } = initComponentStates(blocks);
  const network = computeWireNetwork(blocks, torches, repeaters);
  const result = new Map<string, number>();
  for (const [key, state] of blocks) {
    const kind = getRedstoneComponentKind(state.id);
    const pos = parseKey(key);
    let power = 0;
    switch (kind) {
      case "wire":
        power = network.wirePower.get(key) ?? 0;
        break;
      case "redstone_block":
        power = 15;
        break;
      case "lever":
      case "button":
      case "pressure_plate":
        power = propBool(state, "powered", false) ? 15 : 0;
        break;
      case "torch":
        power = torches.get(key)?.lit === true ? 15 : 0;
        break;
      case "repeater":
        power = repeaters.get(key)?.powered === true ? 15 : 0;
        break;
      case "lamp":
      case "door":
      case "trapdoor":
      case "piston":
      case "tnt":
        power = receivedPowerAt(pos, blocks, network, torches, repeaters);
        break;
      default:
        continue;
    }
    result.set(key, power);
  }
  return result;
}

/**
 * Convenience reader over `computeRedstonePower` implementing
 * `RedstonePowerState`. Wire cells report their propagated wire level.
 */
export function createRedstonePowerState(scene: Scene): RedstonePowerState {
  const power = computeRedstonePower(scene);
  const wireKeys = new Set<string>();
  for (const [key, state] of buildBlocks(scene)) {
    if (getRedstoneComponentKind(state.id) === "wire") wireKeys.add(key);
  }
  return {
    getPowerAt(x: number, y: number, z: number): number {
      return power.get(redstoneKey(x, y, z)) ?? 0;
    },
    getWirePowerAt(x: number, y: number, z: number): number {
      const key = redstoneKey(x, y, z);
      return wireKeys.has(key) ? (power.get(key) ?? 0) : 0;
    },
  };
}

/**
 * Deterministic redstone simulation. See the module header for the full power,
 * delay, piston, torch, repeater, TNT, and snapshot conventions.
 */
export function simulateRedstone(
  scene: Scene,
  options?: RedstoneSimulationOptions
): RedstoneSimulationResult {
  const originalScene = cloneScene(scene);
  const maxTicks = normalizeMaxTicks(options?.maxTicks);
  const inputsByTick = groupInputs(options?.inputs);

  const blocks: BlocksMap = buildBlocks(originalScene);
  const events: RedstoneEvent[] = [];
  const snapshots: RedstoneSnapshot[] = [];

  const torches = new Map<string, TorchState>();
  const repeaters = new Map<string, RepeaterState>();
  const torchPending = new Map<string, PendingBool>();
  const repeaterPending = new Map<string, PendingBool>();
  const pistonPending = new Map<string, PendingBool>();
  const pistonFailed = new Set<string>();
  const buttonReleases = new Map<string, number>();
  let tntFuses: { pos: Vec3; explodeTick: number }[] = [];

  syncComponentStates();

  function pushEvent(
    type: RedstoneEventType,
    tick: number,
    pos: Vec3,
    details?: string
  ): void {
    const event: RedstoneEvent = {
      type,
      tick,
      timeSeconds: tick / REDSTONE_TICK_RATE,
      pos: [pos[0], pos[1], pos[2]],
    };
    if (details !== undefined) event.details = details;
    events.push(event);
  }

  function sortEntries<T extends { pos: Vec3 }>(map: Map<string, T>): [string, T][] {
    return Array.from(map.entries()).sort((a, b) => comparePos(a[1].pos, b[1].pos));
  }

  function syncComponentStates(): void {
    for (const key of Array.from(torches.keys())) {
      const st = blocks.get(key);
      if (st === undefined || getRedstoneComponentKind(st.id) !== "torch") {
        torches.delete(key);
        torchPending.delete(key);
      }
    }
    for (const key of Array.from(repeaters.keys())) {
      const st = blocks.get(key);
      if (st === undefined || getRedstoneComponentKind(st.id) !== "repeater") {
        repeaters.delete(key);
        repeaterPending.delete(key);
      }
    }
    for (const key of Array.from(pistonPending.keys())) {
      const st = blocks.get(key);
      if (st === undefined || getRedstoneComponentKind(st.id) !== "piston") {
        pistonPending.delete(key);
      }
    }
    for (const key of Array.from(pistonFailed)) {
      const st = blocks.get(key);
      if (st === undefined || getRedstoneComponentKind(st.id) !== "piston") {
        pistonFailed.delete(key);
      }
    }
    for (const key of Array.from(buttonReleases.keys())) {
      const st = blocks.get(key);
      if (st === undefined || getRedstoneComponentKind(st.id) !== "button") {
        buttonReleases.delete(key);
      }
    }

    for (const [key, state] of blocks) {
      const kind = getRedstoneComponentKind(state.id);
      if (kind === "torch") {
        if (!torches.has(key)) {
          torches.set(key, {
            pos: parseKey(key),
            lit: initialTorchLit(state.id, state.props),
            toggles: [],
            burnoutUntil: 0,
          });
        }
      } else if (kind === "repeater") {
        if (!repeaters.has(key)) {
          repeaters.set(key, {
            pos: parseKey(key),
            dir: parseFacing(state.props),
            delay: parseRepeaterDelay(state.props),
            powered: initialRepeaterPowered(state.id, state.props),
          });
        }
      }
    }
  }

  function applyInput(input: RedstoneInput, tick: number): void {
    const key = redstoneKey(input.pos[0], input.pos[1], input.pos[2]);
    const st = blocks.get(key);
    if (st === undefined) return;
    const kind = getRedstoneComponentKind(st.id);
    if (kind === "lever") {
      if (input.action !== "toggle") return;
      const current = propBool(st, "powered", false);
      updateBlockProps(blocks, key, { powered: current ? "false" : "true" });
    } else if (kind === "button") {
      if (input.action === "press") {
        if (propBool(st, "powered", false)) return;
        updateBlockProps(blocks, key, { powered: "true" });
        const due = tick + BUTTON_PRESS_TICKS;
        const existing = buttonReleases.get(key);
        if (existing === undefined || due < existing) {
          buttonReleases.set(key, due);
        }
      } else if (input.action === "release") {
        buttonReleases.delete(key);
        if (propBool(st, "powered", false)) {
          updateBlockProps(blocks, key, { powered: "false" });
          pushEvent("button_release", tick, input.pos);
        }
      }
    } else if (kind === "pressure_plate") {
      if (input.action === "press") {
        updateBlockProps(blocks, key, { powered: "true" });
      } else if (input.action === "release") {
        updateBlockProps(blocks, key, { powered: "false" });
      }
    }
  }

  function processButtonReleases(tick: number): void {
    const due: { key: string; dueTick: number; pos: Vec3 }[] = [];
    for (const [key, dueTick] of buttonReleases) {
      if (dueTick <= tick) due.push({ key, dueTick, pos: parseKey(key) });
    }
    due.sort((a, b) => a.dueTick - b.dueTick || comparePos(a.pos, b.pos));
    for (const entry of due) {
      buttonReleases.delete(entry.key);
      const st = blocks.get(entry.key);
      if (
        st !== undefined &&
        getRedstoneComponentKind(st.id) === "button" &&
        propBool(st, "powered", false)
      ) {
        updateBlockProps(blocks, entry.key, { powered: "false" });
        pushEvent("button_release", tick, entry.pos);
      }
    }
  }

  function applyTorchLit(key: string, torch: TorchState, tick: number, target: boolean): void {
    torch.toggles.push(tick);
    const windowStart = tick - TORCH_BURNOUT_WINDOW_TICKS;
    torch.toggles = torch.toggles.filter((t) => t > windowStart);
    if (torch.toggles.length > TORCH_BURNOUT_TOGGLE_LIMIT) {
      torch.lit = false;
      torch.burnoutUntil = tick + TORCH_BURNOUT_DURATION_TICKS;
      torch.toggles = [];
      torchPending.delete(key);
      updateBlockProps(blocks, key, { lit: "false" });
      pushEvent("torch_burnout", tick, torch.pos, String(TORCH_BURNOUT_DURATION_TICKS));
      return;
    }
    torch.lit = target;
    updateBlockProps(blocks, key, { lit: target ? "true" : "false" });
  }

  function processDueTorches(tick: number): void {
    const due: { key: string; pending: PendingBool; pos: Vec3 }[] = [];
    for (const [key, pending] of torchPending) {
      if (pending.dueTick <= tick) due.push({ key, pending, pos: parseKey(key) });
    }
    due.sort((a, b) => a.pending.dueTick - b.pending.dueTick || comparePos(a.pos, b.pos));
    for (const entry of due) {
      torchPending.delete(entry.key);
      const torch = torches.get(entry.key);
      if (torch === undefined) continue;
      if (torch.lit === entry.pending.target) continue;
      applyTorchLit(entry.key, torch, tick, entry.pending.target);
    }
  }

  function processDueRepeaters(tick: number): void {
    const due: { key: string; pending: PendingBool; pos: Vec3 }[] = [];
    for (const [key, pending] of repeaterPending) {
      if (pending.dueTick <= tick) due.push({ key, pending, pos: parseKey(key) });
    }
    due.sort((a, b) => a.pending.dueTick - b.pending.dueTick || comparePos(a.pos, b.pos));
    for (const entry of due) {
      repeaterPending.delete(entry.key);
      const rep = repeaters.get(entry.key);
      if (rep === undefined || rep.powered === entry.pending.target) continue;
      rep.powered = entry.pending.target;
      updateBlockProps(blocks, entry.key, { powered: rep.powered ? "true" : "false" });
    }
  }

  function processDuePistons(tick: number): void {
    const due: { key: string; pending: PendingBool; pos: Vec3 }[] = [];
    for (const [key, pending] of pistonPending) {
      if (pending.dueTick <= tick) due.push({ key, pending, pos: parseKey(key) });
    }
    due.sort((a, b) => a.pending.dueTick - b.pending.dueTick || comparePos(a.pos, b.pos));
    for (const entry of due) {
      pistonPending.delete(entry.key);
      const st = blocks.get(entry.key);
      if (st === undefined || getRedstoneComponentKind(st.id) !== "piston") continue;
      const extended = propBool(st, "extended", false);
      if (extended === entry.pending.target) continue;
      const dir = parseFacing(st.props);
      if (entry.pending.target) {
        const result = tryExtendPiston(blocks, entry.pos, dir);
        if (!result.ok) {
          pistonFailed.add(entry.key);
          continue;
        }
        updateBlockProps(blocks, entry.key, { extended: "true" });
        pushEvent("piston_extend", tick, entry.pos, String(result.count));
      } else {
        let pulled = false;
        if (isStickyPiston(st.id)) {
          pulled = tryStickyPull(blocks, entry.pos, dir);
        }
        updateBlockProps(blocks, entry.key, { extended: "false" });
        pistonFailed.delete(entry.key);
        pushEvent("piston_retract", tick, entry.pos, pulled ? "pulled" : "none");
      }
    }
  }

  function processTntExplosions(tick: number): void {
    const due = tntFuses
      .filter((fuse) => fuse.explodeTick <= tick)
      .sort((a, b) => a.explodeTick - b.explodeTick || comparePos(a.pos, b.pos));
    if (due.length === 0) return;
    tntFuses = tntFuses.filter((fuse) => fuse.explodeTick > tick);
    for (const fuse of due) {
      pushEvent("tnt_exploded", tick, fuse.pos, String(TNT_BLAST_RADIUS));
    }
  }

  function evaluateTorches(
    tick: number,
    networkFor: (torchKey?: string, repeaterKey?: string) => WireNetwork
  ): void {
    for (const [key, torch] of sortEntries(torches)) {
      if (torch.burnoutUntil > 0) {
        if (tick >= torch.burnoutUntil) {
          torch.burnoutUntil = 0;
          torch.toggles = [];
        } else {
          torchPending.delete(key);
          continue;
        }
      }
      const network = networkFor(key, undefined);
      const inputPower = receivedPowerAt(
        torch.pos,
        blocks,
        network,
        torches,
        repeaters,
        key,
        undefined
      );
      const desired = inputPower === 0;
      if (desired === torch.lit) {
        torchPending.delete(key);
        continue;
      }
      const pending = torchPending.get(key);
      if (pending !== undefined) {
        if (pending.target !== desired) {
          torchPending.set(key, { dueTick: tick + TORCH_DELAY_TICKS, target: desired });
        }
        continue;
      }
      torchPending.set(key, { dueTick: tick + TORCH_DELAY_TICKS, target: desired });
    }
  }

  function evaluateRepeaters(
    tick: number,
    networkFor: (torchKey?: string, repeaterKey?: string) => WireNetwork
  ): void {
    for (const [key, rep] of sortEntries(repeaters)) {
      const network = networkFor(undefined, key);
      const behind: Vec3 = [
        rep.pos[0] - rep.dir[0],
        rep.pos[1] - rep.dir[1],
        rep.pos[2] - rep.dir[2],
      ];
      const inputPower = powerAtSourceCell(
        behind,
        rep.pos,
        blocks,
        network,
        torches,
        repeaters,
        key
      );
      const desired = inputPower > 0;
      if (desired === rep.powered) {
        repeaterPending.delete(key);
        continue;
      }
      const pending = repeaterPending.get(key);
      if (pending !== undefined) {
        if (pending.target !== desired) {
          repeaterPending.set(key, { dueTick: tick + rep.delay, target: desired });
        }
        continue;
      }
      repeaterPending.set(key, { dueTick: tick + rep.delay, target: desired });
    }
  }

  function evaluateSimpleComponents(tick: number, network: WireNetwork): void {
    const entries: { key: string; state: BlockState; pos: Vec3 }[] = [];
    for (const [key, state] of blocks) {
      entries.push({ key, state, pos: parseKey(key) });
    }
    entries.sort((a, b) => comparePos(a.pos, b.pos));
    for (const entry of entries) {
      const state = blocks.get(entry.key);
      if (state === undefined) continue;
      const kind = getRedstoneComponentKind(state.id);
      if (kind !== "lamp" && kind !== "door" && kind !== "trapdoor") continue;
      const power = receivedPowerAt(entry.pos, blocks, network, torches, repeaters);
      const desired = power > 0;
      if (kind === "lamp") {
        const current = propBool(state, "lit", false);
        if (current !== desired) {
          updateBlockProps(blocks, entry.key, { lit: desired ? "true" : "false" });
          pushEvent("lamp", tick, entry.pos, desired ? "lit" : "unlit");
        }
      } else {
        const current = propBool(state, "open", false);
        if (current !== desired) {
          updateBlockProps(blocks, entry.key, { open: desired ? "true" : "false" });
          pushEvent(kind, tick, entry.pos, desired ? "open" : "closed");
        }
      }
    }
  }

  function evaluatePistons(tick: number, network: WireNetwork): void {
    const entries = Array.from(blocks.entries())
      .filter(([, state]) => getRedstoneComponentKind(state.id) === "piston")
      .map(([key]) => ({ key, pos: parseKey(key) }))
      .sort((a, b) => comparePos(a.pos, b.pos));
    for (const entry of entries) {
      const state = blocks.get(entry.key);
      if (state === undefined) continue;
      const power = receivedPowerAt(entry.pos, blocks, network, torches, repeaters);
      const desired = power > 0;
      const extended = propBool(state, "extended", false);
      if (desired === extended) {
        pistonPending.delete(entry.key);
        pistonFailed.delete(entry.key);
        continue;
      }
      if (pistonFailed.has(entry.key)) continue;
      const pending = pistonPending.get(entry.key);
      if (pending !== undefined) {
        if (pending.target === desired) continue;
        pistonPending.delete(entry.key);
      }
      pistonPending.set(entry.key, { dueTick: tick + PISTON_DELAY_TICKS, target: desired });
    }
  }

  function evaluateTnt(tick: number, network: WireNetwork): void {
    const entries = Array.from(blocks.entries())
      .filter(([, state]) => getRedstoneComponentKind(state.id) === "tnt")
      .map(([key]) => ({ key, pos: parseKey(key) }))
      .sort((a, b) => comparePos(a.pos, b.pos));
    for (const entry of entries) {
      if (!blocks.has(entry.key)) continue;
      const power = receivedPowerAt(entry.pos, blocks, network, torches, repeaters);
      if (power <= 0) continue;
      blocks.delete(entry.key);
      tntFuses.push({ pos: [entry.pos[0], entry.pos[1], entry.pos[2]], explodeTick: tick + TNT_FUSE_TICKS });
      pushEvent("tnt_ignited", tick, entry.pos, String(TNT_FUSE_TICKS));
    }
  }

  function syncWireProps(network: WireNetwork): void {
    const entries: { key: string; pos: Vec3 }[] = [];
    for (const [key, state] of blocks) {
      if (getRedstoneComponentKind(state.id) === "wire") {
        entries.push({ key, pos: parseKey(key) });
      }
    }
    entries.sort((a, b) => comparePos(a.pos, b.pos));
    for (const entry of entries) {
      const state = blocks.get(entry.key);
      if (state === undefined) continue;
      const power = network.wirePower.get(entry.key) ?? 0;
      const raw = state.props?.power;
      const current = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : 0;
      if (current !== power) {
        updateBlockProps(blocks, entry.key, { power: String(power) });
      }
    }
  }

  function diffBlocks(start: BlocksMap, end: BlocksMap): NonBatchOperation[] {
    const keys = new Set<string>();
    for (const key of start.keys()) keys.add(key);
    for (const key of end.keys()) keys.add(key);
    const cells = Array.from(keys)
      .map((key) => ({ key, pos: parseKey(key) }))
      .sort((a, b) => comparePos(a.pos, b.pos));
    const ops: NonBatchOperation[] = [];
    for (const cell of cells) {
      const before = start.get(cell.key);
      const after = end.get(cell.key);
      if (stateSignature(before) === stateSignature(after)) continue;
      const pos: Vec3 = [cell.pos[0], cell.pos[1], cell.pos[2]];
      if (after === undefined || getRedstoneComponentKind(after.id) === "air") {
        ops.push({ type: "block.remove", pos });
      } else {
        const op: BlockSetOp = { type: "block.set", pos, blockId: after.id };
        const props = cloneProps(after.props);
        if (props !== undefined) op.props = props;
        ops.push(op);
      }
    }
    return ops;
  }

  for (let tick = 1; tick <= maxTicks; tick++) {
    const tickStart = cloneBlocks(blocks);

    const tickInputs = inputsByTick.get(tick);
    if (tickInputs !== undefined) {
      for (const input of tickInputs) applyInput(input, tick);
    }

    processButtonReleases(tick);
    syncComponentStates();
    processDueTorches(tick);
    processDueRepeaters(tick);
    processDuePistons(tick);
    processTntExplosions(tick);
    syncComponentStates();

    const networkCache = new Map<string, WireNetwork>();
    const networkFor = (torchKey?: string, repeaterKey?: string): WireNetwork => {
      const cacheKey = `${torchKey ?? ""}|${repeaterKey ?? ""}`;
      const cached = networkCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const computed = computeWireNetwork(blocks, torches, repeaters, torchKey, repeaterKey);
      networkCache.set(cacheKey, computed);
      return computed;
    };
    const fullNetwork = networkFor(undefined, undefined);

    evaluateTorches(tick, networkFor);
    evaluateRepeaters(tick, networkFor);
    evaluateSimpleComponents(tick, fullNetwork);
    evaluatePistons(tick, fullNetwork);
    evaluateTnt(tick, fullNetwork);
    syncWireProps(fullNetwork);

    const ops = diffBlocks(tickStart, blocks);
    if (ops.length > 0) {
      snapshots.push({
        tick,
        timeSeconds: tick / REDSTONE_TICK_RATE,
        ops,
      });
    }
  }

  function applySnapshot(index: number): Scene {
    const count = Number.isFinite(index)
      ? Math.max(0, Math.min(snapshots.length, Math.floor(index)))
      : 0;
    let current = cloneScene(originalScene);
    for (let i = 0; i < count; i++) {
      const snapshot = snapshots[i];
      if (snapshot === undefined) continue;
      for (const op of snapshot.ops) {
        const result = applyOp(current, op);
        if (!result.ok) {
          throw new Error(`Failed to apply redstone snapshot op: ${result.error}`);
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
        if (props !== undefined) copy.props = props;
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
