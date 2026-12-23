// packages/renderer-three/tests/particles.test.ts
// Pure Node.js tests for Phase 6B deterministic particles and the instanced pool.

import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import {
  createDefaultScene,
  type Scene,
  type Vec3,
} from "@minecraft-animation-engine/core";
import {
  ParticleSystem,
  createParticlePool,
  type Particle,
} from "../src/particles.js";
import {
  BLOCK_ATLAS_COLS,
  BLOCK_ATLAS_HEIGHT,
  BLOCK_ATLAS_WIDTH,
  BLOCK_TILE_SIZE,
  generateBlockAtlasPixels,
  getBlockTileMapping,
} from "../src/blockAtlas.js";

function sceneWithBlock(blockId: string, pos: Vec3): Scene {
  const scene = createDefaultScene();
  scene.world.palette.push({ id: blockId });
  const paletteIndex = scene.world.palette.length - 1;
  scene.world.storage.blocks.push([pos[0], pos[1], pos[2], paletteIndex]);
  return scene;
}

function tilePixelColorSet(tileIndex: number): Set<string> {
  const pixels = generateBlockAtlasPixels();
  const tileCol = tileIndex % BLOCK_ATLAS_COLS;
  const tileRow = Math.floor(tileIndex / BLOCK_ATLAS_COLS);
  const colors = new Set<string>();
  for (let y = 0; y < BLOCK_TILE_SIZE; y++) {
    for (let x = 0; x < BLOCK_TILE_SIZE; x++) {
      const atlasX = tileCol * BLOCK_TILE_SIZE + x;
      const dataY = BLOCK_ATLAS_HEIGHT - 1 - (tileRow * BLOCK_TILE_SIZE + y);
      const offset = (dataY * BLOCK_ATLAS_WIDTH + atlasX) * 4;
      if ((pixels[offset + 3] ?? 0) === 0) continue;
      colors.add(
        `${pixels[offset]},${pixels[offset + 1]},${pixels[offset + 2]}`,
      );
    }
  }
  return colors;
}

function updateMany(
  system: ParticleSystem,
  steps: number,
  dt: number,
  cameraPos?: Vec3,
  scene?: Scene | null,
): void {
  for (let i = 0; i < steps; i++) {
    system.update(dt, cameraPos, scene);
  }
}

describe("ParticleSystem determinism and capacity", () => {
  it("produces identical particle arrays for identical seeded sequences", () => {
    const torchScene = sceneWithBlock("minecraft:torch", [0, 0, 0]);
    const camera: Vec3 = [4, 10, 4];
    const run = () => {
      const system = new ParticleSystem({ seed: 12345 });
      system.setWeather("rain");
      system.emitBlockBreak([2, 0, 2], "minecraft:grass_block");
      system.emitExplosion([0, 1, 0], 3);
      system.emitWaterSplash([1, 0, 1], 5);
      updateMany(system, 40, 1 / 60, camera, torchScene);
      return JSON.parse(JSON.stringify(system.getParticles())) as Particle[];
    };
    const a = run();
    const b = run();
    expect(a.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });

  it("clear removes all particles and resets capacity usage", () => {
    const system = new ParticleSystem({ seed: 7, maxParticles: 32 });
    system.emitExplosion([0, 0, 0]);
    expect(system.getParticleCount()).toBeGreaterThan(0);
    system.clear();
    expect(system.getParticleCount()).toBe(0);
    expect(system.getParticles()).toHaveLength(0);
  });

  it("enforces maxParticles and keeps ages/life finite and valid", () => {
    const system = new ParticleSystem({ seed: 99, maxParticles: 8 });
    system.emitExplosion([0, 0, 0], 4);
    system.emitBlockBreak([0, 0, 0], "minecraft:stone");
    system.emitWaterSplash([0, 0, 0], 8);
    expect(system.getParticleCount()).toBeLessThanOrEqual(8);
    updateMany(system, 10, 0.05);
    expect(system.getParticleCount()).toBeLessThanOrEqual(8);
    for (const p of system.getParticles()) {
      expect(p.age).toBeLessThan(p.life);
      expect(Number.isFinite(p.pos[0])).toBe(true);
      expect(Number.isFinite(p.pos[1])).toBe(true);
      expect(Number.isFinite(p.pos[2])).toBe(true);
      expect(Number.isFinite(p.vel[0])).toBe(true);
      expect(Number.isFinite(p.vel[1])).toBe(true);
      expect(Number.isFinite(p.vel[2])).toBe(true);
    }
    // Eventually all particles expire.
    updateMany(system, 100, 0.1);
    expect(system.getParticleCount()).toBe(0);
  });
});

describe("torch emission", () => {
  it("spawns warm flames and gray rising smoke from torches and lanterns", () => {
    const scene = createDefaultScene();
    scene.world.palette.push({ id: "minecraft:torch" });
    scene.world.palette.push({ id: "minecraft:lantern" });
    scene.world.storage.blocks.push([0, 0, 0, 1]);
    scene.world.storage.blocks.push([3, 2, 0, 2]);

    const system = new ParticleSystem({ seed: 42 });
    updateMany(system, 60, 1 / 60, [0, 8, 0], scene);

    const particles = system.getParticles();
    const flames = particles.filter((p) => p.kind === "flame");
    const smoke = particles.filter((p) => p.kind === "smoke");
    expect(flames.length).toBeGreaterThan(0);
    expect(smoke.length).toBeGreaterThan(0);

    for (const flame of flames) {
      expect(flame.life).toBeGreaterThanOrEqual(0.5);
      expect(flame.life).toBeLessThanOrEqual(1.1);
      expect(flame.color[0]).toBeGreaterThan(0.9);
      expect(flame.color[1]).toBeGreaterThan(0.45);
      expect(flame.color[2]).toBeLessThan(0.35);
      expect(flame.size).toBeLessThanOrEqual(0.12);
      expect(flame.vel[1]).toBeGreaterThan(0);
    }
    for (const puff of smoke) {
      expect(puff.life).toBeGreaterThanOrEqual(1.2);
      expect(puff.life).toBeLessThanOrEqual(2.0);
      expect(puff.color[0]).toBeLessThan(0.6);
      expect(Math.abs(puff.color[0] - puff.color[1])).toBeLessThan(0.02);
      expect(puff.vel[1]).toBeGreaterThan(0);
    }
  });

  it("spawns no torch particles without torch or lantern blocks", () => {
    const scene = sceneWithBlock("minecraft:stone", [0, 0, 0]);
    const system = new ParticleSystem({ seed: 42 });
    updateMany(system, 60, 1 / 60, [0, 8, 0], scene);
    expect(system.getParticleCount()).toBe(0);
  });

  it("emitTorchFlame emits a flame and deterministically occasional smoke", () => {
    const system = new ParticleSystem({ seed: 5 });
    let smokeSeen = false;
    for (let i = 0; i < 200; i++) {
      system.emitTorchFlame([0, 1, 0]);
      if (system.getParticles().some((p) => p.kind === "smoke")) {
        smokeSeen = true;
      }
    }
    expect(smokeSeen).toBe(true);
  });
});

describe("block break debris", () => {
  it("spawns 10-16 atlas-colored debris for stone and grass_block", () => {
    for (const blockId of ["minecraft:stone", "minecraft:grass_block"]) {
      const system = new ParticleSystem({ seed: 11 });
      system.emitBlockBreak([2, 3, 4], blockId);
      const particles = system.getParticles();
      expect(particles.length).toBeGreaterThanOrEqual(10);
      expect(particles.length).toBeLessThanOrEqual(16);
      const tileIndex = getBlockTileMapping(blockId).side;
      const allowed = tilePixelColorSet(tileIndex);
      for (const p of particles) {
        expect(p.kind).toBe("debris");
        expect(p.life).toBeGreaterThanOrEqual(0.5);
        expect(p.life).toBeLessThanOrEqual(0.9);
        expect(p.size).toBeGreaterThanOrEqual(0.08);
        expect(p.size).toBeLessThanOrEqual(0.16);
        const key = `${Math.round(p.color[0] * 255)},${Math.round(p.color[1] * 255)},${Math.round(p.color[2] * 255)}`;
        expect(allowed.has(key)).toBe(true);
        expect(p.pos[0]).toBeGreaterThan(2);
        expect(p.pos[0]).toBeLessThan(4);
      }
    }
  });

  it("applies gravity to debris and is deterministic with props", () => {
    const system = new ParticleSystem({ seed: 3 });
    system.emitBlockBreak([0, 0, 0], "minecraft:stone", { variant: "x" });
    const before = system.getParticles().map((p) => p.vel[1]);
    const countBefore = before.length;
    system.update(0.05);
    expect(system.getParticleCount()).toBe(countBefore);
    system.getParticles().forEach((p, i) => {
      expect(p.vel[1]).toBeLessThan(before[i]! - 0.5);
    });

    const propsA = new ParticleSystem({ seed: 8 });
    const propsB = new ParticleSystem({ seed: 8 });
    const plain = new ParticleSystem({ seed: 8 });
    propsA.emitBlockBreak([0, 0, 0], "minecraft:stone", { variant: "a" });
    propsB.emitBlockBreak([0, 0, 0], "minecraft:stone", { variant: "b" });
    plain.emitBlockBreak([0, 0, 0], "minecraft:stone");
    expect(propsA.getParticles()[0]!.color).not.toEqual(plain.getParticles()[0]!.color);
    expect(propsA.getParticles()[0]!.color).not.toEqual(propsB.getParticles()[0]!.color);
  });
});

describe("explosion and splash", () => {
  it("emits puff and ember rings with expected colors and velocities", () => {
    const system = new ParticleSystem({ seed: 21 });
    system.emitExplosion([0, 1, 0]);
    const particles = system.getParticles();
    const puffs = particles.filter((p) => p.kind === "puff");
    const embers = particles.filter((p) => p.kind === "ember");
    expect(puffs.length).toBeGreaterThanOrEqual(20);
    expect(puffs.length).toBeLessThanOrEqual(28);
    expect(embers.length).toBeGreaterThanOrEqual(14);
    expect(embers.length).toBeLessThanOrEqual(20);

    for (const puff of puffs) {
      expect(puff.vel[1]).toBeGreaterThan(0);
      expect(Math.abs(puff.color[0] - puff.color[1])).toBeLessThan(0.02);
      expect(Math.hypot(puff.vel[0], puff.vel[2])).toBeGreaterThan(0.5);
    }
    for (const ember of embers) {
      expect(ember.color[0]).toBe(1);
      expect(ember.color[1]).toBeGreaterThan(0.4);
      expect(ember.color[2]).toBeLessThan(0.3);
      expect(Math.hypot(ember.vel[0], ember.vel[1], ember.vel[2])).toBeGreaterThan(2);
    }

    const small = new ParticleSystem({ seed: 21 });
    small.emitExplosion([0, 0, 0], 1);
    const large = new ParticleSystem({ seed: 21 });
    large.emitExplosion([0, 0, 0], 4);
    expect(large.getParticleCount()).toBeGreaterThan(small.getParticleCount());
  });

  it("emits splash droplets scaled and bounded by impact speed", () => {
    const system = new ParticleSystem({ seed: 31 });
    system.emitWaterSplash([0, 0, 0], 4);
    const particles = system.getParticles();
    expect(particles.length).toBeGreaterThanOrEqual(6);
    expect(particles.length).toBeLessThanOrEqual(14);
    for (const p of particles) {
      expect(p.kind).toBe("splash");
      expect(p.vel[1]).toBeGreaterThan(0);
      expect(p.color[2]).toBe(1);
      expect(p.color[1]).toBeGreaterThan(0.7);
    }
    const vyBefore = particles.map((p) => p.vel[1]);
    system.update(0.05);
    system.getParticles().forEach((p, i) => {
      expect(p.vel[1]).toBeLessThan(vyBefore[i]!);
    });

    const slow = new ParticleSystem({ seed: 31 });
    slow.emitWaterSplash([0, 0, 0], 0);
    expect(slow.getParticleCount()).toBe(6);
    const fast = new ParticleSystem({ seed: 31 });
    fast.emitWaterSplash([0, 0, 0], 100);
    expect(fast.getParticleCount()).toBe(14);
    for (const p of fast.getParticles()) {
      expect(Math.hypot(p.vel[0], p.vel[1], p.vel[2])).toBeLessThan(12);
    }
  });
});

describe("weather", () => {
  it("spawns rain around the camera, falling downward, and follows camera movement", () => {
    const system = new ParticleSystem({ seed: 51, maxParticles: 2000 });
    const camera: Vec3 = [0, 10, 0];
    system.setWeather("rain");
    expect(system.getWeather()).toBe("rain");
    updateMany(system, 30, 0.05, camera);
    const rain = system.getParticles().filter((p) => p.kind === "rain");
    expect(rain.length).toBeGreaterThan(0);
    for (const p of rain) {
      const dx = p.pos[0] - camera[0];
      const dz = p.pos[2] - camera[2];
      expect(Math.hypot(dx, dz)).toBeLessThan(22);
      expect(p.vel[1]).toBeLessThan(-10);
      expect(p.color[2]).toBe(1);
      expect(p.color[2]).toBeGreaterThan(p.color[0]);
    }

    const moved: Vec3 = [100, 30, -60];
    updateMany(system, 30, 0.05, moved);
    const nearMoved = system
      .getParticles()
      .filter((p) => p.kind === "rain")
      .filter((p) => Math.hypot(p.pos[0] - moved[0], p.pos[2] - moved[2]) < 22);
    expect(nearMoved.length).toBeGreaterThan(0);

    system.setWeather("clear");
    updateMany(system, 80, 0.1, moved);
    expect(system.getParticleCount()).toBe(0);
  });

  it("spawns slow snow with white/pale-blue color deterministically", () => {
    const run = () => {
      const system = new ParticleSystem({ seed: 61 });
      system.setWeather("snow");
      updateMany(system, 20, 0.05, [0, 12, 0]);
      return JSON.parse(JSON.stringify(system.getParticles())) as Particle[];
    };
    const a = run();
    const b = run();
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
    const snow = a.filter((p) => p.kind === "snow");
    expect(snow.length).toBeGreaterThan(0);
    for (const p of snow) {
      expect(p.vel[1]).toBeGreaterThan(-4);
      expect(p.vel[1]).toBeLessThan(0);
      expect(p.color[0]).toBeGreaterThan(0.8);
      expect(p.color[1]).toBeGreaterThan(0.85);
      expect(p.color[2]).toBe(1);
    }
    const clearSystem = new ParticleSystem({ seed: 61 });
    updateMany(clearSystem, 20, 0.05, [0, 12, 0]);
    expect(clearSystem.getParticleCount()).toBe(0);
  });
});

describe("createParticlePool", () => {
  it("packs live particles into the InstancedMesh with finite matrices and colors", () => {
    const scene = new THREE.Scene();
    const system = new ParticleSystem({ seed: 71 });
    system.emitExplosion([0, 0, 0], 2);
    system.emitWaterSplash([1, 0, 1], 4);

    const pool = createParticlePool(scene, 512);
    const mesh = pool.getMesh();
    expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(mesh.name).toBe("particles");
    expect(mesh.frustumCulled).toBe(false);
    expect(scene.children).toContain(mesh);

    pool.update(system);
    expect(mesh.count).toBe(system.getParticleCount());
    expect(mesh.count).toBeLessThanOrEqual(512);
    expect(mesh.instanceColor).not.toBeNull();

    const matrix = new THREE.Matrix4();
    const color = new THREE.Color();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      expect(matrix.elements.every((v) => Number.isFinite(v))).toBe(true);
      mesh.getColorAt(i, color);
      expect(Number.isFinite(color.r)).toBe(true);
      expect(color.r).toBeGreaterThanOrEqual(0);
      expect(color.r).toBeLessThanOrEqual(1);
      expect(color.g).toBeGreaterThanOrEqual(0);
      expect(color.g).toBeLessThanOrEqual(1);
      expect(color.b).toBeGreaterThanOrEqual(0);
      expect(color.b).toBeLessThanOrEqual(1);
    }

    pool.update(new ParticleSystem({ seed: 1 }));
    expect(mesh.count).toBe(0);

    const geometry = mesh.geometry;
    const material = mesh.material as THREE.Material;
    const geoSpy = vi.spyOn(geometry, "dispose");
    const matSpy = vi.spyOn(material, "dispose");
    pool.dispose();
    expect(scene.children).not.toContain(mesh);
    expect(geoSpy).toHaveBeenCalled();
    expect(matSpy).toHaveBeenCalled();
    pool.update(system);
    expect(mesh.count).toBe(0);
  });

  it("caps visible instances at pool capacity", () => {
    const scene = new THREE.Scene();
    const system = new ParticleSystem({ seed: 81, maxParticles: 64 });
    system.emitExplosion([0, 0, 0], 4);
    const pool = createParticlePool(scene, 8);
    pool.update(system);
    expect(pool.getMesh().count).toBe(8);
    pool.dispose();
  });
});
