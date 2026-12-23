import { describe, expect, it } from "vitest";
import {
  ChunkStore,
  SpatialHashGrid,
  canSpawnMobAtLight,
  createDefaultBlockRegistry,
  createMob,
  SeededRng,
  damageMob,
  findPathAStar,
  stepMobs,
  type MobKind,
  type ProjectileEntity,
} from "../src/index.js";

describe("Phase 6 — Entities & Mobs (6a/6b/6c)", () => {
  it("verifies light-based spawning, passive flee/drops, melee burn, creeper fuse, skeleton arrows, and enderman teleport", () => {
    expect(canSpawnMobAtLight("pig", 0, 15)).toBe(true);
    expect(canSpawnMobAtLight("zombie", 0, 0)).toBe(true);
    expect(canSpawnMobAtLight("zombie", 8, 0)).toBe(false);

    const rng = new SeededRng(42);
    const nextProj = { value: 1 };
    const projs: ProjectileEntity[] = [];

    // 6a Passive flee & kill drop
    const pig = createMob(1, "pig", 5, 0, 5);
    const hit1 = damageMob(pig, 2, 0, 0, rng);
    expect(hit1.killed).toBe(false);
    expect(pig.fleeTicks).toBeGreaterThan(0);
    pig.hurtCooldownTicks = 0;
    const kill = damageMob(pig, 20, 0, 0, rng);
    expect(kill.killed).toBe(true);
    expect(kill.drop).toBe("minecraft:porkchop");

    // 6b Zombie daylight burn
    const z = createMob(2, "zombie", 10, 0, 10);
    stepMobs([z], projs, 0, 0, 0, true, 15, rng, nextProj);
    expect(z.health).toBeLessThan(20);

    // 6c Skeleton arrow firing
    const sk = createMob(3, "skeleton", 8, 0, 0);
    const sRes = stepMobs([sk], projs, 0, 0, 0, false, 0, rng, nextProj);
    expect(sRes.arrowsFired).toBe(1);
    expect(projs.length).toBe(1);

    // 6c Creeper fuse explosion
    const cr = createMob(4, "creeper", 1.5, 0, 0);
    let exploded = 0;
    for (let t = 0; t < 35; t++) {
      exploded += stepMobs([cr], projs, 0, 0, 0, false, 0, rng, nextProj).creeperExplosions.length;
    }
    expect(exploded).toBe(1);

    // 6c Enderman teleport on damage
    const em = createMob(5, "enderman", 0, 0, 0);
    damageMob(em, 5, 1, 0, rng);
    expect(Math.hypot(em.x, em.z)).toBeGreaterThan(0.1);
  });

  it("queries spatial hash grid and runs budgeted A* around walls", () => {
    const grid = new SpatialHashGrid(8);
    grid.insert(createMob(1, "cow", 2, 0, 2));
    grid.insert(createMob(2, "pig", 50, 0, 50));
    expect(grid.queryRadius(0, 0, 6).length).toBe(1);

    const reg = createDefaultBlockRegistry();
    const store = new ChunkStore();
    const stone = reg.getStateId("minecraft:stone");
    store.setBlock(2, 0, 0, stone, true);
    store.setBlock(2, 1, 0, stone, true);
    const path = findPathAStar(store, reg, 0, 0, 0, 4, 0);
    expect(path.length).toBeGreaterThan(4);
    expect(path[path.length - 1]).toEqual({ x: 4, z: 0 });
  });

  it("benchmarks 25 active mobs across 100 ticks well under 2 ms/tick", () => {
    const kinds: MobKind[] = ["pig", "cow", "chicken", "zombie", "spider", "skeleton", "creeper", "enderman"];
    const mobs = Array.from({ length: 25 }, (_, i) => createMob(i + 1, kinds[i % kinds.length]!, i * 1.5, 0, 5));
    const projs: ProjectileEntity[] = [];
    const rng = new SeededRng(99);
    const nextProj = { value: 1 };

    const t0 = performance.now();
    for (let t = 0; t < 100; t++) {
      stepMobs(mobs, projs, 0, 0, 0, false, 0, rng, nextProj);
    }
    const perTick = (performance.now() - t0) / 100;
    console.log(`[phase6 25-mob bench] ${perTick.toFixed(4)} ms/tick`);
    expect(perTick).toBeLessThan(2.0);
  });
});
