// packages/renderer-three/tests/phase6Render.test.ts
// Pure Node.js tests for Phase 6A renderer features: emissive block point-light
// pool, shadow focus span, contact shadow texture, and refined water shader.

import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createDefaultScene, type Scene, type Vec3 } from "@minecraft-animation-engine/core";
import {
  collectEmissiveBlocks,
  createContactShadowPixels,
  createPointLightPool,
  getTorchFlicker,
  selectNearestEmissiveBlocks,
  type EmissiveBlock,
} from "../src/pointLights.js";
import {
  SHADOW_FOCUS_SPAN_MAX,
  SHADOW_FOCUS_SPAN_MIN,
  computeShadowFocusSpan,
} from "../src/cinematic.js";
import {
  createVoxelMaterial,
  getVoxelMaterialUniforms,
} from "../src/voxelMaterial.js";
import type { BlockRenderLayer } from "../src/blockAtlas.js";

interface BlockSpec {
  id: string;
  pos: Vec3;
  props?: Record<string, string>;
}

function sceneWithBlocks(specs: readonly BlockSpec[]): Scene {
  const scene = createDefaultScene();
  for (const spec of specs) {
    scene.world.palette.push(
      spec.props !== undefined
        ? { id: spec.id, props: spec.props }
        : { id: spec.id },
    );
    const paletteIndex = scene.world.palette.length - 1;
    scene.world.storage.blocks.push([
      spec.pos[0],
      spec.pos[1],
      spec.pos[2],
      paletteIndex,
    ]);
  }
  return scene;
}

function makeMaterial(layer: BlockRenderLayer): THREE.ShaderMaterial {
  return createVoxelMaterial({
    layer,
    atlasTexture: new THREE.Texture(),
  });
}

describe("collectEmissiveBlocks", () => {
  it("collects supported emissive blocks with expected levels and colors, sorted by coords", () => {
    const scene = sceneWithBlocks([
      { id: "minecraft:glowstone", pos: [2, 0, 0] },
      { id: "minecraft:torch", pos: [0, 0, 0] },
      { id: "minecraft:soul_lantern", pos: [1, 2, 3] },
      { id: "minecraft:redstone_lamp", pos: [5, 1, 5], props: { lit: "true" } },
      { id: "minecraft:redstone_lamp", pos: [6, 1, 6], props: { lit: "false" } },
      { id: "minecraft:air", pos: [0, 1, 0] },
      { id: "minecraft:lava", pos: [-1, 0, 0] },
      { id: "minecraft:sea_lantern", pos: [3, 3, 3] },
      { id: "minecraft:shroomlight", pos: [4, 4, 4] },
      // Duplicate coordinate of an already collected emissive block.
      { id: "minecraft:glowstone", pos: [2, 0, 0] },
    ]);

    const blocks = collectEmissiveBlocks(scene);
    expect(blocks.map((b) => b.pos)).toEqual([
      [-1, 0, 0],
      [0, 0, 0],
      [1, 2, 3],
      [2, 0, 0],
      [3, 3, 3],
      [4, 4, 4],
      [5, 1, 5],
    ]);
    const byPos = new Map(blocks.map((b) => [b.pos.join(","), b]));
    expect(byPos.get("-1,0,0")).toMatchObject({
      blockId: "minecraft:lava",
      level: 15,
      colorHex: 0xff6a1a,
    });
    expect(byPos.get("0,0,0")).toMatchObject({
      blockId: "minecraft:torch",
      level: 14,
      colorHex: 0xffb35c,
    });
    expect(byPos.get("1,2,3")).toMatchObject({
      blockId: "minecraft:soul_lantern",
      level: 14,
      colorHex: 0x7fd8ff,
    });
    expect(byPos.get("2,0,0")).toMatchObject({
      blockId: "minecraft:glowstone",
      level: 15,
      colorHex: 0xffd27a,
    });
    expect(byPos.get("3,3,3")).toMatchObject({
      blockId: "minecraft:sea_lantern",
      level: 15,
      colorHex: 0x9be8ff,
    });
    expect(byPos.get("4,4,4")).toMatchObject({
      blockId: "minecraft:shroomlight",
      level: 15,
      colorHex: 0xff9a4d,
    });
    expect(byPos.get("5,1,5")).toMatchObject({
      blockId: "minecraft:redstone_lamp",
      level: 15,
      colorHex: 0xffc66b,
    });
    // Dark redstone lamp omitted.
    expect(blocks).toHaveLength(7);
  });

  it("handles soul torches, wall torches, redstone torches, and bare ids", () => {
    const scene = sceneWithBlocks([
      { id: "torch", pos: [0, 0, 0] },
      { id: "minecraft:soul_torch", pos: [1, 0, 0] },
      { id: "minecraft:soul_wall_torch", pos: [2, 0, 0] },
      { id: "minecraft:redstone_torch", pos: [3, 0, 0] },
      { id: "minecraft:lantern", pos: [4, 0, 0] },
      { id: "minecraft:stone", pos: [5, 0, 0] },
    ]);
    const blocks = collectEmissiveBlocks(scene);
    expect(blocks).toHaveLength(5);
    expect(blocks[0]).toMatchObject({ blockId: "minecraft:torch", colorHex: 0xffb35c });
    expect(blocks[1]).toMatchObject({ blockId: "minecraft:soul_torch", colorHex: 0x7fd8ff });
    expect(blocks[2]).toMatchObject({ blockId: "minecraft:soul_wall_torch", colorHex: 0x7fd8ff });
    expect(blocks[3]).toMatchObject({ blockId: "minecraft:redstone_torch", colorHex: 0xffb35c });
    expect(blocks[4]).toMatchObject({ blockId: "minecraft:lantern", colorHex: 0xffb35c });
  });

  it("returns an empty array when no emissive blocks exist", () => {
    const scene = sceneWithBlocks([{ id: "minecraft:stone", pos: [0, 0, 0] }]);
    expect(collectEmissiveBlocks(scene)).toEqual([]);
  });
});

describe("selectNearestEmissiveBlocks", () => {
  const blocks: readonly EmissiveBlock[] = [
    { pos: [0, 0, 0], blockId: "minecraft:glowstone", level: 15, colorHex: 0xffd27a },
    { pos: [1, 0, 0], blockId: "minecraft:torch", level: 14, colorHex: 0xffb35c },
    { pos: [-1, 0, 0], blockId: "minecraft:torch", level: 14, colorHex: 0xffb35c },
    { pos: [0, 1, 0], blockId: "minecraft:torch", level: 14, colorHex: 0xffb35c },
    { pos: [0, 0, 3], blockId: "minecraft:torch", level: 14, colorHex: 0xffb35c },
  ];

  it("caps results to maxLights nearest blocks in deterministic tie-break order", () => {
    const selected = selectNearestEmissiveBlocks(blocks, [0, 0, 0], 3);
    expect(selected.map((b) => b.pos)).toEqual([
      [0, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
    ]);
    const two = selectNearestEmissiveBlocks(blocks, [0, 0, 0], 2);
    expect(two.map((b) => b.pos)).toEqual([
      [0, 0, 0],
      [-1, 0, 0],
    ]);
    expect(selectNearestEmissiveBlocks(blocks, [0, 0, 0], 0)).toEqual([]);
  });

  it("defaults maxLights to 8 and does not mutate its input", () => {
    const many: EmissiveBlock[] = [];
    for (let i = 0; i < 12; i++) {
      many.push({
        pos: [i, 0, 0],
        blockId: "minecraft:glowstone",
        level: 15,
        colorHex: 0xffd27a,
      });
    }
    const before = many.map((b) => b.pos.slice());
    const selected = selectNearestEmissiveBlocks(many, [11, 0, 0]);
    expect(selected).toHaveLength(8);
    expect(selected[0]!.pos).toEqual([11, 0, 0]);
    expect(selected[7]!.pos).toEqual([4, 0, 0]);
    expect(many.map((b) => b.pos)).toEqual(before);
  });
});

describe("getTorchFlicker", () => {
  it("is deterministic and bounded in [0.88, 1.08]", () => {
    for (let index = 0; index < 6; index++) {
      for (const t of [0, 0.1, 0.75, 1, 2.5, 10.37, 123.456]) {
        const value = getTorchFlicker(index, t);
        expect(value).toBe(getTorchFlicker(index, t));
        expect(value).toBeGreaterThanOrEqual(0.88);
        expect(value).toBeLessThanOrEqual(1.08);
      }
    }
    expect(getTorchFlicker(0, 1.2)).not.toBe(getTorchFlicker(1, 1.2));
    expect(getTorchFlicker(0, 1.2)).not.toBe(getTorchFlicker(0, 2.4));
  });
});

describe("createPointLightPool", () => {
  function makeBlock(
    x: number,
    z: number,
    colorHex: number,
    level = 15,
  ): EmissiveBlock {
    return {
      pos: [x, 0, z],
      blockId: "minecraft:glowstone",
      level,
      colorHex,
    };
  }

  it("pre-creates hidden lights, activates nearest blocks, and sets positions/colors", () => {
    const scene = new THREE.Scene();
    const pool = createPointLightPool(scene, 3);
    const lights = scene.children.filter(
      (child): child is THREE.PointLight => child instanceof THREE.PointLight,
    );
    expect(lights).toHaveLength(3);
    for (const light of lights) {
      expect(light.visible).toBe(false);
      expect(light.intensity).toBe(0);
      expect(light.castShadow).toBe(false);
      expect(light.distance).toBeGreaterThanOrEqual(8);
      expect(light.distance).toBeLessThanOrEqual(10);
      expect(light.decay).toBe(2);
    }
    expect(pool.getActiveCount()).toBe(0);

    const blocks = [
      makeBlock(0, 0, 0xffd27a),
      makeBlock(1, 0, 0xff6a1a),
      makeBlock(5, 0, 0x9be8ff),
      makeBlock(9, 0, 0xff9a4d),
    ];
    pool.update(blocks, [0, 0, 0], 1.25, true);
    expect(pool.getActiveCount()).toBe(3);
    expect(lights[0]!.visible).toBe(true);
    expect(lights[0]!.position.toArray()).toEqual([0.5, 0.5, 0.5]);
    expect(lights[0]!.color.getHex()).toBe(0xffd27a);
    expect(lights[0]!.intensity).toBeGreaterThan(0);
    expect(lights[0]!.intensity).toBeLessThanOrEqual(2.2);
    expect(lights[1]!.position.toArray()).toEqual([1.5, 0.5, 0.5]);
    expect(lights[1]!.color.getHex()).toBe(0xff6a1a);
    expect(lights[2]!.position.toArray()).toEqual([5.5, 0.5, 0.5]);
    expect(lights[2]!.color.getHex()).toBe(0x9be8ff);

    // Distinct light colors for distinct emissive blocks.
    expect(lights[0]!.color.getHex()).not.toBe(lights[1]!.color.getHex());
    expect(lights[1]!.color.getHex()).not.toBe(lights[2]!.color.getHex());

    // Fewer blocks than lights: unused lights are hidden.
    pool.update(blocks.slice(0, 2), [0, 0, 0], 2, true);
    expect(pool.getActiveCount()).toBe(2);
    expect(lights[2]!.visible).toBe(false);
    expect(lights[2]!.intensity).toBe(0);

    // Disabled (fast mode) hides every light.
    pool.update(blocks, [0, 0, 0], 3, false);
    expect(pool.getActiveCount()).toBe(0);
    for (const light of lights) {
      expect(light.visible).toBe(false);
      expect(light.intensity).toBe(0);
    }

    // Re-enabling restores lights.
    pool.update(blocks, [0, 0, 0], 3, true);
    expect(pool.getActiveCount()).toBe(3);

    pool.dispose();
    expect(pool.getActiveCount()).toBe(0);
    expect(
      scene.children.filter((child) => child instanceof THREE.PointLight),
    ).toHaveLength(0);
    // Update after dispose is a safe no-op.
    pool.update(blocks, [0, 0, 0], 4, true);
    expect(pool.getActiveCount()).toBe(0);
    expect(scene.children).toHaveLength(0);
  });

  it("scales intensity by block light level and flicker", () => {
    const scene = new THREE.Scene();
    const pool = createPointLightPool(scene, 1);
    const light = scene.children[0] as THREE.PointLight;
    const block: EmissiveBlock = {
      pos: [0, 0, 0],
      blockId: "minecraft:torch",
      level: 14,
      colorHex: 0xffb35c,
    };
    pool.update([block], [0, 0, 0], 0.5, true);
    const torchIntensity = light.intensity;
    pool.update([{ ...block, level: 15 }], [0, 0, 0], 0.5, true);
    expect(light.intensity).toBeGreaterThan(torchIntensity);
    pool.dispose();
  });
});

describe("computeShadowFocusSpan", () => {
  it("grows with camera distance and clamps to [14, 28]", () => {
    expect(SHADOW_FOCUS_SPAN_MIN).toBe(14);
    expect(SHADOW_FOCUS_SPAN_MAX).toBe(28);
    expect(computeShadowFocusSpan(0)).toBe(14);
    expect(computeShadowFocusSpan(-10)).toBe(14);
    expect(computeShadowFocusSpan(5)).toBe(14);
    expect(computeShadowFocusSpan(16)).toBeCloseTo(18, 5);
    const near = computeShadowFocusSpan(12);
    const mid = computeShadowFocusSpan(18);
    const far = computeShadowFocusSpan(24);
    expect(mid).toBeGreaterThan(near);
    expect(far).toBeGreaterThan(mid);
    expect(computeShadowFocusSpan(1000)).toBe(28);
    expect(computeShadowFocusSpan(Infinity)).toBe(28);
    expect(computeShadowFocusSpan(NaN)).toBe(14);
  });
});

describe("createContactShadowPixels", () => {
  it("creates an RGBA radial alpha blob with transparent edges and a dark center", () => {
    const size = 32;
    const pixels = createContactShadowPixels(size);
    expect(pixels).toBeInstanceOf(Uint8Array);
    expect(pixels).toHaveLength(size * size * 4);

    const alphaAt = (x: number, y: number): number =>
      pixels[(y * size + x) * 4 + 3]!;

    // Every border pixel is fully transparent.
    for (let i = 0; i < size; i++) {
      expect(alphaAt(i, 0)).toBe(0);
      expect(alphaAt(i, size - 1)).toBe(0);
      expect(alphaAt(0, i)).toBe(0);
      expect(alphaAt(size - 1, i)).toBe(0);
    }
    // RGB stays black everywhere while alpha forms the radial gradient.
    for (let i = 0; i < pixels.length; i += 4) {
      expect(pixels[i]).toBe(0);
      expect(pixels[i + 1]).toBe(0);
      expect(pixels[i + 2]).toBe(0);
    }
    const center = alphaAt(size / 2, size / 2);
    expect(center).toBeGreaterThan(140);
    expect(center).toBeLessThanOrEqual(150);
    const midRing = alphaAt(size / 2 + size / 4, size / 2);
    expect(midRing).toBeGreaterThan(0);
    expect(midRing).toBeLessThan(center);
    expect(center).toBeGreaterThan(midRing);

    const defaultPixels = createContactShadowPixels();
    expect(defaultPixels).toHaveLength(64 * 64 * 4);
  });
});

describe("refined water shader", () => {
  it("adds depth tint and Fresnel sky reflection while keeping layer flags", () => {
    const translucent = makeMaterial("translucent");
    expect(translucent.transparent).toBe(true);
    expect(translucent.depthWrite).toBe(false);
    expect(translucent.defines["VOXEL_TRANSLUCENT"]).toBe(1);

    const fragment = translucent.fragmentShader;
    expect(fragment).toContain("VOXEL_TRANSLUCENT");
    expect(fragment).toContain("uWaterRipple");
    expect(fragment).toContain("uTime");
    expect(fragment).toContain("vViewDepth");
    expect(fragment).toContain("depthFactor");
    expect(fragment).toContain("shallowWater");
    expect(fragment).toContain("deepWater");
    expect(fragment).toContain("fresnel");
    expect(fragment).toContain("skyReflection");
    expect(fragment).toContain("uSkyColor");
    expect(translucent.vertexShader).toContain("vViewDepth");
    expect(translucent.vertexShader).toContain("length(mvPosition.xyz)");

    const uniforms = getVoxelMaterialUniforms(translucent);
    expect(uniforms.uSkyColor.value).toBeInstanceOf(THREE.Color);
    expect(uniforms.uWaterRipple.value).toBeGreaterThan(0);

    // Opaque/cutout/emissive material flags remain unchanged.
    const opaque = makeMaterial("opaque");
    expect(opaque.transparent).toBe(false);
    expect(opaque.depthWrite).toBe(true);
    expect(opaque.defines).toEqual({});

    const cutout = makeMaterial("cutout");
    expect(cutout.transparent).toBe(false);
    expect(cutout.depthWrite).toBe(true);
    expect(cutout.side).toBe(THREE.DoubleSide);
    expect(cutout.alphaTest).toBe(0.5);
    expect(cutout.defines["VOXEL_CUTOUT"]).toBe(1);

    const emissive = makeMaterial("emissive");
    expect(emissive.transparent).toBe(false);
    expect(emissive.depthWrite).toBe(true);
    expect(emissive.defines["VOXEL_EMISSIVE"]).toBe(1);
  });
});
