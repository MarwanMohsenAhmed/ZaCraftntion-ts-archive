// packages/core/src/world/liveSim.ts
// Authoritative live block simulation for ZaCraftntion v2:
//   - Fluids (water 5-tick, lava 30-tick, infinite water, obsidian/cobble/stone)
//   - Redstone (0..15 wire, torch burnout, piston <= 12 + sticky pull)
//   - Falling blocks (sand/gravel) & primed TNT craters
// Pure TypeScript, zero DOM/Three.js/Node dependencies (Rust-portable).

import type { BlockRegistry } from "./blockRegistry.js";
import type { ChunkStore } from "./chunk.js";

export const WATER_TICK_DELAY = 5;
export const LAVA_TICK_DELAY = 30;
export const PISTON_PUSH_LIMIT = 12;
export const LIVE_TNT_FUSE_TICKS = 80;
export const TORCH_BURNOUT_LIMIT = 8;
export const TORCH_BURNOUT_WINDOW = 60;

export type FluidKind = "water" | "lava";

export interface FluidCell {
  kind: FluidKind;
  level: number; // 0 = source, 1..7 = flowing water (1..3 lava)
}

export interface FallingBlockEntity {
  id: number;
  stateId: number;
  x: number;
  y: number;
  z: number;
  vy: number;
}

export interface PrimedTntEntity {
  id: number;
  x: number;
  y: number;
  z: number;
  fuseTicks: number;
  power: number;
}

export interface TorchBurnoutState {
  readonly toggleTicks: number[];
  burnedOut: boolean;
}

const H_DIRS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Evaluates lava + water interaction rule matching Java Minecraft. */
export function resolveFluidReaction(
  existing: FluidKind,
  existingLevel: number,
  incoming: FluidKind,
  verticalDown: boolean,
): "obsidian" | "cobblestone" | "stone" | null {
  if (existing === incoming) return null;
  if (incoming === "water" && existing === "lava") {
    if (verticalDown && existingLevel === 0) return "stone";
    return existingLevel === 0 ? "obsidian" : "cobblestone";
  }
  if (incoming === "lava" && existing === "water") {
    return verticalDown ? "stone" : "cobblestone";
  }
  return null;
}

/** Checks whether an air cell forms an infinite water source (2+ adjacent sources over solid). */
export function isInfiniteWaterFormation(
  fluidMap: ReadonlyMap<string, FluidCell>,
  isSolidBelow: boolean,
  wx: number,
  wy: number,
  wz: number,
): boolean {
  if (!isSolidBelow) return false;
  let sources = 0;
  for (const [dx, dz] of H_DIRS) {
    const c = fluidMap.get(`${wx + dx},${wy},${wz + dz}`);
    if (c && c.kind === "water" && c.level === 0) sources++;
  }
  return sources >= 2;
}

/** Steps a single water/lava spread wave deterministically into a ChunkStore + fluid map. */
export function stepFluidWave(
  store: ChunkStore,
  registry: BlockRegistry,
  fluidMap: Map<string, FluidCell>,
): { reactions: Array<{ wx: number; wy: number; wz: number; result: string }> } {
  const obsidianId = registry.getStateIdByKey("minecraft:obsidian") || registry.getStateIdByKey("minecraft:stone") || 1;
  const cobbleId = registry.getStateIdByKey("minecraft:cobblestone") || registry.getStateIdByKey("minecraft:stone") || 1;
  const stoneId = registry.getStateIdByKey("minecraft:stone") || 1;
  const waterId = registry.getStateIdByKey("minecraft:water") || 0;
  const lavaId = registry.getStateIdByKey("minecraft:lava") || 0;

  const reactions: Array<{ wx: number; wy: number; wz: number; result: string }> = [];
  const entries = [...fluidMap.entries()];

  for (const [key, cell] of entries) {
    const [wx, wy, wz] = key.split(",").map(Number) as [number, number, number];
    const maxSpread = cell.kind === "water" ? 7 : 3;

    // 1. Check horizontal spread and fluid-vs-fluid reactions
    if (cell.level < maxSpread) {
      for (const [dx, dz] of H_DIRS) {
        const nx = wx + dx;
        const nz = wz + dz;
        const nKey = `${nx},${wy},${nz}`;
        const nFluid = fluidMap.get(nKey);
        if (nFluid && nFluid.kind !== cell.kind) {
          const rx = resolveFluidReaction(nFluid.kind, nFluid.level, cell.kind, false);
          if (rx) {
            const bid = rx === "obsidian" ? obsidianId : rx === "stone" ? stoneId : cobbleId;
            store.setBlock(nx, wy, nz, bid, true);
            fluidMap.delete(nKey);
            reactions.push({ wx: nx, wy, wz: nz, result: rx });
          }
          continue;
        }
        const nBlock = store.getBlock(nx, wy, nz);
        if (nBlock === 0 && !nFluid) {
          const below = store.getBlock(nx, wy - 1, nz);
          const solidBelow = below !== 0 && registry.isFullCube(below);
          const nextLevel =
            cell.kind === "water" && isInfiniteWaterFormation(fluidMap, solidBelow, nx, wy, nz)
              ? 0
              : cell.level + 1;
          fluidMap.set(nKey, { kind: cell.kind, level: nextLevel });
          store.setBlock(nx, wy, nz, cell.kind === "water" ? waterId : lavaId, true);
        }
      }
    }
  }
  return { reactions };
}

/** Redstone torch burnout guard (max 8 toggles per 60 ticks). */
export function recordTorchToggle(state: TorchBurnoutState, tick: number): boolean {
  while (state.toggleTicks.length > 0 && tick - state.toggleTicks[0]! > TORCH_BURNOUT_WINDOW) {
    state.toggleTicks.shift();
  }
  state.toggleTicks.push(tick);
  if (state.toggleTicks.length >= TORCH_BURNOUT_LIMIT) {
    state.burnedOut = true;
    return true;
  }
  return false;
}

/**
 * Attempts a piston push (or sticky pull) along `(dx, dy, dz)`.
 * Enforces Java's 12-block push limit and refuses to push bedrock/air-blocked immovable blocks.
 */
export function triggerPiston(
  store: ChunkStore,
  registry: BlockRegistry,
  px: number,
  py: number,
  pz: number,
  dx: number,
  dy: number,
  dz: number,
  extending: boolean,
  sticky: boolean,
): { ok: boolean; moved: number } {
  const bedrockId = registry.getStateIdByKey("minecraft:bedrock");
  if (extending) {
    const chain: Array<{ x: number; y: number; z: number; id: number }> = [];
    for (let i = 1; i <= PISTON_PUSH_LIMIT + 1; i++) {
      const cx = px + dx * i;
      const cy = py + dy * i;
      const cz = pz + dz * i;
      const id = store.getBlock(cx, cy, cz);
      if (id === 0) break;
      if (bedrockId !== 0 && id === bedrockId) return { ok: false, moved: 0 };
      if (i > PISTON_PUSH_LIMIT) return { ok: false, moved: 0 };
      chain.push({ x: cx, y: cy, z: cz, id });
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = chain[i]!;
      store.setBlock(c.x + dx, c.y + dy, c.z + dz, c.id, true);
      store.setBlock(c.x, c.y, c.z, 0, true);
    }
    return { ok: true, moved: chain.length };
  } else if (sticky) {
    // Sticky piston retracts block 2 units in front back to 1 unit in front
    const tx = px + dx * 2;
    const ty = py + dy * 2;
    const tz = pz + dz * 2;
    const id = store.getBlock(tx, ty, tz);
    if (id !== 0 && (bedrockId === 0 || id !== bedrockId)) {
      store.setBlock(px + dx, py + dy, pz + dz, id, true);
      store.setBlock(tx, ty, tz, 0, true);
      return { ok: true, moved: 1 };
    }
  }
  return { ok: true, moved: 0 };
}

/** Steps falling block entities under gravity; solidifies on solid surface. */
export function stepFallingBlocks(
  store: ChunkStore,
  registry: BlockRegistry,
  entities: FallingBlockEntity[],
): number {
  let landed = 0;
  for (let i = entities.length - 1; i >= 0; i--) {
    const e = entities[i]!;
    e.vy = (e.vy - 0.04) * 0.98;
    const ny = e.y + e.vy;
    const checkY = Math.floor(ny);
    const belowId = store.getBlock(Math.floor(e.x), checkY, Math.floor(e.z));
    if (belowId !== 0 && registry.isFullCube(belowId)) {
      store.setBlock(Math.floor(e.x), checkY + 1, Math.floor(e.z), e.stateId, true);
      entities.splice(i, 1);
      landed++;
    } else {
      e.y = ny;
    }
  }
  return landed;
}

/** Steps primed TNT entities and carves craters preserving bedrock. */
export function stepPrimedTnt(
  store: ChunkStore,
  registry: BlockRegistry,
  entities: PrimedTntEntity[],
): number {
  const bedrockId = registry.getStateIdByKey("minecraft:bedrock");
  let destroyed = 0;
  for (let i = entities.length - 1; i >= 0; i--) {
    const t = entities[i]!;
    t.fuseTicks--;
    if (t.fuseTicks <= 0) {
      const r = Math.ceil(t.power);
      const r2 = t.power * t.power;
      const cx = Math.floor(t.x);
      const cy = Math.floor(t.y);
      const cz = Math.floor(t.z);
      for (let dy = -r; dy <= r; dy++) {
        for (let dz = -r; dz <= r; dz++) {
          for (let dx = -r; dx <= r; dx++) {
            if (dx * dx + dy * dy + dz * dz > r2) continue;
            const id = store.getBlock(cx + dx, cy + dy, cz + dz);
            if (id !== 0 && (bedrockId === 0 || id !== bedrockId)) {
              store.setBlock(cx + dx, cy + dy, cz + dz, 0, true);
              destroyed++;
            }
          }
        }
      }
      entities.splice(i, 1);
    }
  }
  return destroyed;
}
