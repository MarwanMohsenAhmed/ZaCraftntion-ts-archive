// packages/renderer-three/src/particles.ts
// Deterministic, pure TypeScript particle simulation (torch flame/smoke,
// block-break debris, weather, explosions, splashes) plus a lightweight
// Three.js InstancedMesh pool. No DOM/WebGL dependencies in the simulation.

import * as THREE from "three";
import type { Scene, Vec3 } from "@minecraft-animation-engine/core";
import {
  BLOCK_ATLAS_COLS,
  BLOCK_ATLAS_HEIGHT,
  BLOCK_ATLAS_WIDTH,
  BLOCK_TILE_SIZE,
  generateBlockAtlasPixels,
  getBlockTileMapping,
} from "./blockAtlas.js";
import { getBlockColorHex, getBlockTextureTint } from "./blocks.js";

export type WeatherMode = "clear" | "rain" | "snow";

export type ParticleKind =
  | "flame"
  | "smoke"
  | "debris"
  | "rain"
  | "snow"
  | "puff"
  | "ember"
  | "splash";

export interface Particle {
  pos: [number, number, number];
  vel: [number, number, number];
  age: number;
  life: number;
  size: number;
  /** Normalized linear RGB in [0, 1]. */
  color: [number, number, number];
  kind: ParticleKind;
}

export interface ParticleSystemOptions {
  /** Seed for the deterministic Mulberry32 PRNG. */
  seed?: number;
  /** Maximum number of live particles (oldest are evicted). */
  maxParticles?: number;
}

export interface ParticleAccumulators {
  torchFlame: number;
  torchSmoke: number;
  weather: number;
}

const DEFAULT_SEED = 0x9e3779b9;
const DEFAULT_MAX_PARTICLES = 512;
const TWO_PI = Math.PI * 2;
const TORCH_FLAME_RATE = 12;
const TORCH_SMOKE_RATE = 4;
const WEATHER_RADIUS = 16;
const WEATHER_HEIGHT_MIN = 8;
const WEATHER_HEIGHT_MAX = 12;

let cachedAtlasPixels: Uint8Array<ArrayBuffer> | null = null;

function getAtlasPixels(): Uint8Array<ArrayBuffer> {
  if (cachedAtlasPixels === null) {
    cachedAtlasPixels = generateBlockAtlasPixels();
  }
  return cachedAtlasPixels;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function normalizeBlockId(blockId: string): string {
  const trimmed = blockId.trim().toLowerCase();
  return trimmed.includes(":") ? trimmed : `minecraft:${trimmed}`;
}

interface TorchSource {
  pos: [number, number, number];
  isSoul: boolean;
}

function collectTorchSources(scene: Scene): TorchSource[] {
  const palette = scene.world.palette;
  const blocks = scene.world.storage.blocks;
  const sources: TorchSource[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const tuple = blocks[i];
    if (tuple === undefined) continue;
    const x = tuple[0];
    const y = tuple[1];
    const z = tuple[2];
    const paletteIndex = tuple[3];
    if (
      paletteIndex <= 0 ||
      paletteIndex >= palette.length ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      continue;
    }
    const entry = palette[paletteIndex];
    if (entry === undefined) continue;
    const normalized = normalizeBlockId(entry.id);
    const short = normalized.startsWith("minecraft:")
      ? normalized.slice("minecraft:".length)
      : normalized;
    if (!short.includes("torch") && !short.includes("lantern")) continue;
    const isLantern = short.includes("lantern");
    const yOffset = isLantern ? 0.9 : 0.66;
    sources.push({
      pos: [x + 0.5, y + yOffset, z + 0.5],
      isSoul: short.includes("soul"),
    });
  }
  return sources;
}

function sampleTileColor(
  blockId: string,
  props: Readonly<Record<string, string>> | undefined,
  rng: () => number,
): [number, number, number] {
  const pixels = getAtlasPixels();
  const tileIndex = getBlockTileMapping(blockId).side;
  const tileCol = tileIndex % BLOCK_ATLAS_COLS;
  const tileRowFromTop = Math.floor(tileIndex / BLOCK_ATLAS_COLS);
  const tint = getBlockTextureTint(blockId, props);

  for (let attempt = 0; attempt < 8; attempt++) {
    const px = Math.min(BLOCK_TILE_SIZE - 1, Math.floor(rng() * BLOCK_TILE_SIZE));
    const py = Math.min(BLOCK_TILE_SIZE - 1, Math.floor(rng() * BLOCK_TILE_SIZE));
    const atlasX = tileCol * BLOCK_TILE_SIZE + px;
    const atlasYFromTop = tileRowFromTop * BLOCK_TILE_SIZE + py;
    // AtlasWriter stores rows bottom-up for WebGL flipY=false.
    const dataY = BLOCK_ATLAS_HEIGHT - 1 - atlasYFromTop;
    const offset = (dataY * BLOCK_ATLAS_WIDTH + atlasX) * 4;
    const alpha = pixels[offset + 3] ?? 0;
    if (alpha === 0) continue;
    return [
      clamp(((pixels[offset] ?? 0) / 255) * tint[0], 0, 1),
      clamp(((pixels[offset + 1] ?? 0) / 255) * tint[1], 0, 1),
      clamp(((pixels[offset + 2] ?? 0) / 255) * tint[2], 0, 1),
    ];
  }

  const hex = getBlockColorHex(blockId, props);
  return [
    ((hex >> 16) & 0xff) / 255,
    ((hex >> 8) & 0xff) / 255,
    (hex & 0xff) / 255,
  ];
}

export class ParticleSystem {
  private readonly maxParticles: number;
  private readonly initialSeed: number;
  private rngState: number;
  private particles: Particle[] = [];
  private weather: WeatherMode = "clear";
  private readonly accumulators: ParticleAccumulators = {
    torchFlame: 0,
    torchSmoke: 0,
    weather: 0,
  };

  constructor(options: ParticleSystemOptions = {}) {
    const seed = options.seed ?? DEFAULT_SEED;
    this.initialSeed = Number.isFinite(seed) ? seed >>> 0 : DEFAULT_SEED;
    this.rngState = this.initialSeed;
    const max =
      options.maxParticles ?? DEFAULT_MAX_PARTICLES;
    this.maxParticles = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : DEFAULT_MAX_PARTICLES;
  }

  /** Mulberry32 deterministic PRNG step returning [0, 1). */
  private nextRandom(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) >>> 0;
    let t = this.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private randomRange(min: number, max: number): number {
    return min + this.nextRandom() * (max - min);
  }

  private addParticle(particle: Particle): void {
    if (this.maxParticles <= 0) return;
    if (this.particles.length >= this.maxParticles) {
      // Deterministically drop the oldest particle.
      this.particles.shift();
    }
    this.particles.push(particle);
  }

  clear(): void {
    this.particles.length = 0;
    this.accumulators.torchFlame = 0;
    this.accumulators.torchSmoke = 0;
    this.accumulators.weather = 0;
    this.rngState = this.initialSeed;
  }

  getParticles(): readonly Particle[] {
    return this.particles;
  }

  getParticleCount(): number {
    return this.particles.length;
  }

  setWeather(mode: WeatherMode): void {
    this.weather = mode;
    if (mode === "clear") {
      this.accumulators.weather = 0;
    }
  }

  getWeather(): WeatherMode {
    return this.weather;
  }

  private spawnFlameAt(pos: Vec3, isSoul: boolean): void {
    const warm = this.nextRandom();
    const color: [number, number, number] = isSoul
      ? [0.35 + warm * 0.25, 0.75 + warm * 0.2, 1.0]
      : [1.0, 0.5 + warm * 0.32, 0.08 + warm * 0.16];
    this.addParticle({
      pos: [pos[0] + this.randomRange(-0.06, 0.06), pos[1] + this.randomRange(0, 0.08), pos[2] + this.randomRange(-0.06, 0.06)],
      vel: [this.randomRange(-0.16, 0.16), this.randomRange(0.65, 1.4), this.randomRange(-0.16, 0.16)],
      age: 0,
      life: this.randomRange(0.5, 1.1),
      size: this.randomRange(0.06, 0.12),
      color,
      kind: "flame",
    });
  }

  private spawnSmokeAt(pos: Vec3): void {
    const g = this.randomRange(0.34, 0.55);
    this.addParticle({
      pos: [pos[0] + this.randomRange(-0.08, 0.08), pos[1] + this.randomRange(0.1, 0.25), pos[2] + this.randomRange(-0.08, 0.08)],
      vel: [this.randomRange(-0.22, 0.22), this.randomRange(0.35, 0.72), this.randomRange(-0.22, 0.22)],
      age: 0,
      life: this.randomRange(1.2, 2.0),
      size: this.randomRange(0.1, 0.19),
      color: [g, g, g * 1.04],
      kind: "smoke",
    });
  }

  /** Emits one flame and (deterministically ~30% of the time) one smoke puff. */
  emitTorchFlame(pos: Vec3): void {
    this.spawnFlameAt(pos, false);
    if (this.nextRandom() < 0.3) {
      this.spawnSmokeAt(pos);
    }
  }

  emitFromScene(
    scene: Scene,
    dtSeconds: number,
    accumulators: ParticleAccumulators = this.accumulators,
  ): void {
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return;
    const torches = collectTorchSources(scene);
    if (torches.length === 0) {
      accumulators.torchFlame = 0;
      accumulators.torchSmoke = 0;
      return;
    }

    const cap = Math.min(64, this.maxParticles * 2);
    accumulators.torchFlame = Math.min(
      accumulators.torchFlame + dtSeconds * TORCH_FLAME_RATE * torches.length,
      cap,
    );
    accumulators.torchSmoke = Math.min(
      accumulators.torchSmoke + dtSeconds * TORCH_SMOKE_RATE * torches.length,
      cap,
    );

    let spawned = 0;
    while (accumulators.torchFlame >= 1 && spawned < this.maxParticles * 2) {
      accumulators.torchFlame -= 1;
      const source = torches[Math.floor(this.nextRandom() * torches.length)]!;
      this.spawnFlameAt(source.pos, source.isSoul);
      spawned++;
    }
    while (accumulators.torchSmoke >= 1 && spawned < this.maxParticles * 2) {
      accumulators.torchSmoke -= 1;
      const source = torches[Math.floor(this.nextRandom() * torches.length)]!;
      this.spawnSmokeAt(source.pos);
      spawned++;
    }
  }

  private emitWeather(dtSeconds: number, cameraPos: Vec3): void {
    if (this.weather === "clear") return;
    if (this.maxParticles <= 0) return;
    const rate = this.weather === "rain" ? 90 : 30;
    this.accumulators.weather = Math.min(
      this.accumulators.weather + dtSeconds * rate,
      64,
    );
    let spawnCount = Math.min(
      Math.floor(this.accumulators.weather),
      this.maxParticles * 2,
    );
    this.accumulators.weather -= spawnCount;
    while (spawnCount > 0) {
      spawnCount--;
      const angle = this.nextRandom() * TWO_PI;
      const radius = 2 + this.nextRandom() * (WEATHER_RADIUS - 2);
      const px = cameraPos[0] + Math.cos(angle) * radius;
      const pz = cameraPos[2] + Math.sin(angle) * radius;
      const py =
        cameraPos[1] + this.randomRange(WEATHER_HEIGHT_MIN, WEATHER_HEIGHT_MAX);
      if (this.weather === "rain") {
        this.addParticle({
          pos: [px, py, pz],
          vel: [
            this.randomRange(0.6, 1.1),
            -this.randomRange(12, 16),
            this.randomRange(0.2, 0.5),
          ],
          age: 0,
          life: this.randomRange(1.3, 1.7),
          size: this.randomRange(0.035, 0.06),
          color: [
            this.randomRange(0.62, 0.76),
            this.randomRange(0.75, 0.88),
            1.0,
          ],
          kind: "rain",
        });
      } else {
        this.addParticle({
          pos: [px, py, pz],
          vel: [
            this.randomRange(-0.25, 0.25),
            -this.randomRange(1.6, 2.4),
            this.randomRange(-0.25, 0.25),
          ],
          age: 0,
          life: this.randomRange(6, 8),
          size: this.randomRange(0.055, 0.09),
          color: [
            this.randomRange(0.88, 0.98),
            this.randomRange(0.93, 1.0),
            1.0,
          ],
          kind: "snow",
        });
      }
    }
  }

  emitBlockBreak(
    pos: Vec3,
    blockId: string,
    props?: Readonly<Record<string, string>>,
  ): void {
    if (this.maxParticles <= 0) return;
    const count = 10 + Math.floor(this.nextRandom() * 7);
    const cx = pos[0] + 0.5;
    const cy = pos[1] + 0.5;
    const cz = pos[2] + 0.5;
    for (let i = 0; i < count; i++) {
      const color = sampleTileColor(blockId, props, () => this.nextRandom());
      const angle = this.nextRandom() * TWO_PI;
      const speed = this.randomRange(1.2, 3.8);
      this.addParticle({
        pos: [
          cx + this.randomRange(-0.28, 0.28),
          cy + this.randomRange(-0.28, 0.28),
          cz + this.randomRange(-0.28, 0.28),
        ],
        vel: [
          Math.cos(angle) * speed,
          this.randomRange(-0.2, 2.8),
          Math.sin(angle) * speed,
        ],
        age: 0,
        life: this.randomRange(0.5, 0.9),
        size: this.randomRange(0.08, 0.16),
        color,
        kind: "debris",
      });
    }
  }

  emitExplosion(pos: Vec3, radius = 2): void {
    if (this.maxParticles <= 0) return;
    const safeRadius = Number.isFinite(radius) ? Math.max(0, radius) : 2;
    const scale = clamp(safeRadius / 2, 0.6, 1.4);
    const puffCount = Math.max(1, Math.round(24 * scale));
    const emberCount = Math.max(1, Math.round(16 * scale));

    for (let i = 0; i < puffCount; i++) {
      const g = this.randomRange(0.16, 0.46);
      const angle = this.nextRandom() * TWO_PI;
      const horizontal = this.randomRange(1.2, 4.4) * scale;
      this.addParticle({
        pos: [
          pos[0] + this.randomRange(-0.3, 0.3) * scale,
          pos[1] + this.randomRange(-0.2, 0.4) * scale,
          pos[2] + this.randomRange(-0.3, 0.3) * scale,
        ],
        vel: [
          Math.cos(angle) * horizontal,
          this.randomRange(0.4, 2.6) * scale,
          Math.sin(angle) * horizontal,
        ],
        age: 0,
        life: this.randomRange(0.8, 1.6),
        size: this.randomRange(0.25, 0.55) * scale,
        color: [g, g, g * 1.03],
        kind: "puff",
      });
    }

    for (let i = 0; i < emberCount; i++) {
      const warmth = this.nextRandom();
      const angle = this.nextRandom() * TWO_PI;
      const horizontal = this.randomRange(3, 8) * scale;
      this.addParticle({
        pos: [
          pos[0] + this.randomRange(-0.2, 0.2) * scale,
          pos[1] + this.randomRange(0, 0.3) * scale,
          pos[2] + this.randomRange(-0.2, 0.2) * scale,
        ],
        vel: [
          Math.cos(angle) * horizontal,
          this.randomRange(0.8, 4.8) * scale,
          Math.sin(angle) * horizontal,
        ],
        age: 0,
        life: this.randomRange(0.35, 0.95),
        size: this.randomRange(0.045, 0.105) * scale,
        color: [1.0, 0.48 + warmth * 0.42, 0.06 + (1 - warmth) * 0.18],
        kind: "ember",
      });
    }
  }

  emitWaterSplash(pos: Vec3, impactSpeed = 3): void {
    if (this.maxParticles <= 0) return;
    const speed = Number.isFinite(impactSpeed) ? Math.max(0, impactSpeed) : 3;
    const count = clamp(Math.round(6 + speed * 1.5), 6, 14);
    const strength = clamp(speed / 4, 0.5, 1.5);
    for (let i = 0; i < count; i++) {
      const angle = this.nextRandom() * TWO_PI;
      const horizontal = this.randomRange(0.4, 2.2) * strength;
      this.addParticle({
        pos: [
          pos[0] + this.randomRange(-0.2, 0.2),
          pos[1] + this.randomRange(0, 0.12),
          pos[2] + this.randomRange(-0.2, 0.2),
        ],
        vel: [
          Math.cos(angle) * horizontal,
          this.randomRange(1.4, 4.2) * strength,
          Math.sin(angle) * horizontal,
        ],
        age: 0,
        life: this.randomRange(0.4, 0.9),
        size: this.randomRange(0.05, 0.12),
        color: [
          this.randomRange(0.6, 0.85),
          this.randomRange(0.78, 0.95),
          1.0,
        ],
        kind: "splash",
      });
    }
  }

  private integrateParticle(p: Particle, dt: number): void {
    const drag = (rate: number): void => {
      const factor = Math.max(0, 1 - rate * dt);
      p.vel[0] *= factor;
      p.vel[1] *= factor;
      p.vel[2] *= factor;
    };

    switch (p.kind) {
      case "flame":
        p.vel[1] += 2.4 * dt;
        drag(0.9);
        break;
      case "smoke":
        p.vel[1] += 0.45 * dt;
        drag(0.6);
        break;
      case "debris":
        p.vel[1] -= 20 * dt;
        drag(0.1);
        break;
      case "rain":
        p.vel[1] -= 3 * dt;
        break;
      case "snow": {
        p.vel[0] +=
          Math.sin(p.age * 2.2 + p.pos[0] * 1.3 + p.pos[2] * 0.7) * 1.8 * dt;
        p.vel[2] +=
          Math.cos(p.age * 1.7 + p.pos[2] * 1.1 + p.pos[0] * 0.5) * 0.8 * dt;
        drag(0.45);
        break;
      }
      case "puff":
        p.vel[1] += 0.9 * dt;
        drag(1.4);
        break;
      case "ember":
        p.vel[1] -= 8 * dt;
        drag(0.25);
        break;
      case "splash":
        p.vel[1] -= 18 * dt;
        drag(0.15);
        break;
    }

    p.pos[0] += p.vel[0] * dt;
    p.pos[1] += p.vel[1] * dt;
    p.pos[2] += p.vel[2] * dt;
  }

  update(dtSeconds: number, cameraPos?: Vec3, scene?: Scene | null): void {
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return;
    const dt = dtSeconds;

    const alive: Particle[] = [];
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i]!;
      p.age += dt;
      if (p.age >= p.life) continue;
      this.integrateParticle(p, dt);
      alive.push(p);
    }
    this.particles = alive;

    if (scene !== undefined && scene !== null) {
      this.emitFromScene(scene, dt, this.accumulators);
    }
    if (this.weather !== "clear" && cameraPos !== undefined) {
      this.emitWeather(dt, cameraPos);
    }
  }
}

export interface ParticlePool {
  update(system: ParticleSystem): void;
  dispose(): void;
  getMesh(): THREE.InstancedMesh;
}

const IDENTITY_QUATERNION = new THREE.Quaternion();

export function createParticlePool(
  scene: THREE.Scene,
  capacity = DEFAULT_MAX_PARTICLES,
): ParticlePool {
  const maxInstances = Number.isFinite(capacity)
    ? Math.max(0, Math.floor(capacity))
    : DEFAULT_MAX_PARTICLES;
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    vertexColors: false,
    toneMapped: false,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, maxInstances);
  mesh.name = "particles";
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  // Allocate instanceColor up front so material shaders compile consistently.
  const white = new THREE.Color(1, 1, 1);
  const identity = new THREE.Matrix4();
  for (let i = 0; i < maxInstances; i++) {
    mesh.setMatrixAt(i, identity);
    mesh.setColorAt(i, white);
  }
  if (mesh.instanceColor !== null) {
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor.needsUpdate = true;
  }
  scene.add(mesh);

  const scratchMatrix = new THREE.Matrix4();
  const scratchPos = new THREE.Vector3();
  const scratchScale = new THREE.Vector3();
  const scratchColor = new THREE.Color();
  let disposed = false;

  function update(system: ParticleSystem): void {
    if (disposed) return;
    const particles = system.getParticles();
    const visible = Math.min(particles.length, maxInstances);
    for (let i = 0; i < visible; i++) {
      const p = particles[i]!;
      const lifeFraction =
        p.life > 0 ? clamp(1 - p.age / p.life, 0, 1) : 0;
      const brightness = 0.55 + 0.45 * lifeFraction;
      const scale = p.size * (0.35 + 0.65 * lifeFraction);
      scratchPos.set(p.pos[0], p.pos[1], p.pos[2]);
      scratchScale.set(scale, scale, scale);
      scratchMatrix.compose(scratchPos, IDENTITY_QUATERNION, scratchScale);
      mesh.setMatrixAt(i, scratchMatrix);
      scratchColor.setRGB(
        clamp(p.color[0] * brightness, 0, 1),
        clamp(p.color[1] * brightness, 0, 1),
        clamp(p.color[2] * brightness, 0, 1),
      );
      mesh.setColorAt(i, scratchColor);
    }
    mesh.count = visible;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor !== null) {
      mesh.instanceColor.needsUpdate = true;
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    mesh.count = 0;
    scene.remove(mesh);
    geometry.dispose();
    material.dispose();
    mesh.dispose();
  }

  function getMesh(): THREE.InstancedMesh {
    return mesh;
  }

  return { update, dispose, getMesh };
}
