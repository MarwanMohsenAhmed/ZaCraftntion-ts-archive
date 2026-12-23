// packages/core/src/world/entities.ts
// Authoritative entity/mob simulation for ZaCraftntion v2 (sub-milestones 6a/6b/6c):
//   - Spatial hash grid (O(1) cell queries)
//   - Budgeted A* pathfinding (<= 128 nodes/search, <= 4 searches/tick)
//   - 6a Passive: pig, cow, chicken
//   - 6b Melee Hostile: zombie, spider
//   - 6c Ranged/Special: skeleton, creeper, enderman
// Pure TypeScript, zero DOM/Three.js/Node dependencies (Rust-portable).

import type { ChunkStore } from "./chunk.js";
import type { BlockRegistry } from "./blockRegistry.js";
import type { SeededRng } from "./rng.js";

export const MAX_ASTAR_NODES = 128;
export const MAX_PATHFINDS_PER_TICK = 4;

export type MobKind =
  | "pig"
  | "cow"
  | "chicken"
  | "zombie"
  | "spider"
  | "skeleton"
  | "creeper"
  | "enderman";

export type MobFamily = "passive" | "hostile_melee" | "hostile_special";

export interface MobSpec {
  readonly kind: MobKind;
  readonly family: MobFamily;
  readonly maxHealth: number;
  readonly speedPerTick: number;
  readonly attackDamage: number;
  readonly xpDrop: number;
  readonly itemDrop: string;
  readonly burnsInDaylight: boolean;
}

export const MOB_SPECS: Readonly<Record<MobKind, MobSpec>> = {
  pig: { kind: "pig", family: "passive", maxHealth: 10, speedPerTick: 0.08, attackDamage: 0, xpDrop: 2, itemDrop: "minecraft:porkchop", burnsInDaylight: false },
  cow: { kind: "cow", family: "passive", maxHealth: 10, speedPerTick: 0.07, attackDamage: 0, xpDrop: 2, itemDrop: "minecraft:beef", burnsInDaylight: false },
  chicken: { kind: "chicken", family: "passive", maxHealth: 4, speedPerTick: 0.08, attackDamage: 0, xpDrop: 1, itemDrop: "minecraft:feather", burnsInDaylight: false },
  zombie: { kind: "zombie", family: "hostile_melee", maxHealth: 20, speedPerTick: 0.11, attackDamage: 3, xpDrop: 5, itemDrop: "minecraft:rotten_flesh", burnsInDaylight: true },
  spider: { kind: "spider", family: "hostile_melee", maxHealth: 16, speedPerTick: 0.14, attackDamage: 2, xpDrop: 5, itemDrop: "minecraft:string", burnsInDaylight: false },
  skeleton: { kind: "skeleton", family: "hostile_special", maxHealth: 20, speedPerTick: 0.1, attackDamage: 3, xpDrop: 5, itemDrop: "minecraft:bone", burnsInDaylight: true },
  creeper: { kind: "creeper", family: "hostile_special", maxHealth: 20, speedPerTick: 0.1, attackDamage: 0, xpDrop: 5, itemDrop: "minecraft:gunpowder", burnsInDaylight: false },
  enderman: { kind: "enderman", family: "hostile_special", maxHealth: 40, speedPerTick: 0.15, attackDamage: 5, xpDrop: 5, itemDrop: "minecraft:ender_pearl", burnsInDaylight: false },
};

export interface MobEntity {
  id: number;
  kind: MobKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  health: number;
  hurtCooldownTicks: number;
  fleeTicks: number;
  creeperFuseTicks: number;
  attackCooldownTicks: number;
  dead: boolean;
}

export interface ProjectileEntity {
  id: number;
  ownerId: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  damage: number;
  ageTicks: number;
}

export function createMob(id: number, kind: MobKind, x: number, y: number, z: number): MobEntity {
  return {
    id,
    kind,
    x,
    y,
    z,
    vx: 0,
    vy: 0,
    vz: 0,
    health: MOB_SPECS[kind].maxHealth,
    hurtCooldownTicks: 0,
    fleeTicks: 0,
    creeperFuseTicks: 0,
    attackCooldownTicks: 0,
    dead: false,
  };
}

/** Light-based spawn eligibility matching Java rules. */
export function canSpawnMobAtLight(kind: MobKind, blockLight: number, skyLight: number): boolean {
  const spec = MOB_SPECS[kind];
  if (spec.family === "passive") return skyLight >= 9;
  return blockLight === 0 && skyLight <= 7;
}

/** Spatial hash grid with O(1) cell insertion and bounded radius queries. */
export class SpatialHashGrid {
  private readonly cellSize: number;
  private readonly buckets = new Map<string, MobEntity[]>();

  constructor(cellSize = 8) {
    this.cellSize = cellSize;
  }

  private key(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  clear(): void {
    this.buckets.clear();
  }

  insert(mob: MobEntity): void {
    const k = this.key(Math.floor(mob.x / this.cellSize), Math.floor(mob.z / this.cellSize));
    let arr = this.buckets.get(k);
    if (!arr) {
      arr = [];
      this.buckets.set(k, arr);
    }
    arr.push(mob);
  }

  queryRadius(x: number, z: number, radius: number): MobEntity[] {
    const minX = Math.floor((x - radius) / this.cellSize);
    const maxX = Math.floor((x + radius) / this.cellSize);
    const minZ = Math.floor((z - radius) / this.cellSize);
    const maxZ = Math.floor((z + radius) / this.cellSize);
    const r2 = radius * radius;
    const out: MobEntity[] = [];
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cx = minX; cx <= maxX; cx++) {
        const bucket = this.buckets.get(this.key(cx, cz));
        if (!bucket) continue;
        for (const m of bucket) {
          const dx = m.x - x;
          const dz = m.z - z;
          if (dx * dx + dz * dz <= r2) out.push(m);
        }
      }
    }
    return out;
  }
}

export interface PathNode {
  x: number;
  z: number;
}

/** Budgeted 2D A* grid pathfinder capped at `maxNodes` expansions. */
export function findPathAStar(
  store: ChunkStore,
  registry: BlockRegistry,
  sx: number,
  sy: number,
  sz: number,
  gx: number,
  gz: number,
  maxNodes = MAX_ASTAR_NODES,
): PathNode[] {
  const startKey = `${sx},${sz}`;
  const open: Array<{ x: number; z: number; g: number; f: number }> = [
    { x: sx, z: sz, g: 0, f: Math.abs(gx - sx) + Math.abs(gz - sz) },
  ];
  const cameFrom = new Map<string, PathNode>();
  const gScore = new Map<string, number>([[startKey, 0]]);
  const closed = new Set<string>();
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const;

  let expanded = 0;
  while (open.length > 0 && expanded < maxNodes) {
    let bestIdx = 0;
    for (let i = 1; i < open.length; i++) {
      if (open[i]!.f < open[bestIdx]!.f) bestIdx = i;
    }
    const cur = open.splice(bestIdx, 1)[0]!;
    const cKey = `${cur.x},${cur.z}`;
    if (cur.x === gx && cur.z === gz) {
      const path: PathNode[] = [{ x: gx, z: gz }];
      let step = cameFrom.get(cKey);
      while (step) {
        path.push(step);
        step = cameFrom.get(`${step.x},${step.z}`);
      }
      path.reverse();
      return path;
    }
    closed.add(cKey);
    expanded++;

    for (const [dx, dz] of dirs) {
      const nx = cur.x + dx;
      const nz = cur.z + dz;
      const nKey = `${nx},${nz}`;
      if (closed.has(nKey)) continue;
      // Check walkability at feet y
      const feet = store.getBlock(nx, sy, nz);
      const head = store.getBlock(nx, sy + 1, nz);
      if ((feet !== 0 && registry.isFullCube(feet)) || (head !== 0 && registry.isFullCube(head))) {
        continue;
      }
      const tentative = cur.g + 1;
      if (tentative < (gScore.get(nKey) ?? Infinity)) {
        cameFrom.set(nKey, { x: cur.x, z: cur.z });
        gScore.set(nKey, tentative);
        open.push({ x: nx, z: nz, g: tentative, f: tentative + Math.abs(gx - nx) + Math.abs(gz - nz) });
      }
    }
  }
  return [];
}

/** Applies melee damage with knockback and hurt-immunity frames. */
export function damageMob(
  mob: MobEntity,
  amount: number,
  fromX: number,
  fromZ: number,
  rng?: SeededRng,
): { killed: boolean; xp: number; drop: string | null } {
  if (mob.dead || mob.hurtCooldownTicks > 0) return { killed: false, xp: 0, drop: null };
  mob.health = Math.max(0, mob.health - amount);
  mob.hurtCooldownTicks = 10;

  const dx = mob.x - fromX;
  const dz = mob.z - fromZ;
  const dist = Math.hypot(dx, dz) || 1;
  mob.vx += (dx / dist) * 0.4;
  mob.vz += (dz / dist) * 0.4;
  mob.vy += 0.25;

  const spec = MOB_SPECS[mob.kind];
  if (spec.family === "passive") mob.fleeTicks = 60;

  if (mob.kind === "enderman" && mob.health > 0 && rng) {
    mob.x += (rng.nextFloat() - 0.5) * 16;
    mob.z += (rng.nextFloat() - 0.5) * 16;
  }

  if (mob.health <= 0) {
    mob.dead = true;
    return { killed: true, xp: spec.xpDrop, drop: spec.itemDrop };
  }
  return { killed: false, xp: 0, drop: null };
}

export interface MobStepSummary {
  playerDamage: number;
  creeperExplosions: Array<{ x: number; y: number; z: number }>;
  arrowsFired: number;
}

/** Advances all active mobs by 1 authoritative 20 TPS tick. */
export function stepMobs(
  mobs: MobEntity[],
  projectiles: ProjectileEntity[],
  playerX: number,
  playerY: number,
  playerZ: number,
  isDaylight: boolean,
  ambientLight: number,
  rng: SeededRng,
  nextProjId: { value: number },
): MobStepSummary {
  const summary: MobStepSummary = { playerDamage: 0, creeperExplosions: [], arrowsFired: 0 };
  for (let i = mobs.length - 1; i >= 0; i--) {
    const m = mobs[i]!;
    if (m.dead) {
      mobs.splice(i, 1);
      continue;
    }
    if (m.hurtCooldownTicks > 0) m.hurtCooldownTicks--;
    if (m.attackCooldownTicks > 0) m.attackCooldownTicks--;
    const spec = MOB_SPECS[m.kind];

    if (spec.burnsInDaylight && isDaylight && m.hurtCooldownTicks === 0) {
      m.health -= 1;
      m.hurtCooldownTicks = 20;
      if (m.health <= 0) {
        m.dead = true;
        continue;
      }
    }

    const dx = playerX - m.x;
    const dz = playerZ - m.z;
    const dist = Math.hypot(dx, dz) || 1e-4;

    if (spec.family === "passive") {
      if (m.fleeTicks > 0) {
        m.fleeTicks--;
        m.vx = -(dx / dist) * spec.speedPerTick * 1.6;
        m.vz = -(dz / dist) * spec.speedPerTick * 1.6;
      } else if (rng.nextFloat() < 0.05) {
        const ang = rng.nextFloat() * Math.PI * 2;
        m.vx = Math.cos(ang) * spec.speedPerTick;
        m.vz = Math.sin(ang) * spec.speedPerTick;
      }
    } else if (m.kind === "spider" && ambientLight >= 12 && m.hurtCooldownTicks === 0) {
      // Neutral in bright daylight unless provoked
      m.vx *= 0.85;
      m.vz *= 0.85;
    } else if (m.kind === "creeper") {
      if (dist <= 3.0) {
        m.creeperFuseTicks++;
        if (m.creeperFuseTicks >= 30) {
          summary.creeperExplosions.push({ x: m.x, y: m.y, z: m.z });
          m.dead = true;
          continue;
        }
      } else {
        m.creeperFuseTicks = Math.max(0, m.creeperFuseTicks - 1);
        m.vx = (dx / dist) * spec.speedPerTick;
        m.vz = (dz / dist) * spec.speedPerTick;
      }
    } else if (m.kind === "skeleton") {
      if (dist <= 12 && m.attackCooldownTicks === 0) {
        projectiles.push({
          id: nextProjId.value++,
          ownerId: m.id,
          x: m.x,
          y: m.y + 1.4,
          z: m.z,
          vx: (dx / dist) * 0.7,
          vy: (playerY + 1.0 - (m.y + 1.4)) / Math.max(1, dist / 0.7),
          vz: (dz / dist) * 0.7,
          damage: spec.attackDamage,
          ageTicks: 0,
        });
        m.attackCooldownTicks = 40;
        summary.arrowsFired++;
      } else if (dist > 8) {
        m.vx = (dx / dist) * spec.speedPerTick;
        m.vz = (dz / dist) * spec.speedPerTick;
      }
    } else {
      // Zombie / Enderman / hostile Spider melee chase
      if (dist <= 1.8 && m.attackCooldownTicks === 0) {
        summary.playerDamage += spec.attackDamage;
        m.attackCooldownTicks = 20;
      } else if (dist <= 16) {
        m.vx = (dx / dist) * spec.speedPerTick;
        m.vz = (dz / dist) * spec.speedPerTick;
      }
    }

    m.x += m.vx;
    m.y += m.vy;
    m.z += m.vz;
    m.vx *= 0.85;
    m.vz *= 0.85;
    m.vy *= 0.85;
  }

  // Step projectiles
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i]!;
    p.x += p.vx;
    p.y += p.vy;
    p.z += p.vz;
    p.vy -= 0.03;
    p.ageTicks++;
    if (Math.hypot(p.x - playerX, p.z - playerZ) < 0.8 && Math.abs(p.y - (playerY + 1)) < 1.2) {
      summary.playerDamage += p.damage;
      projectiles.splice(i, 1);
      continue;
    }
    if (p.ageTicks > 120) projectiles.splice(i, 1);
  }
  return summary;
}
