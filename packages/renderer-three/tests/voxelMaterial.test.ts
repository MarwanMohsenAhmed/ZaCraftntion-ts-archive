// packages/renderer-three/tests/voxelMaterial.test.ts
// Pure Node.js tests for the voxel shader material, chunk geometry adapter,
// and lightmap preset uniform application (no WebGL context required).

import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createDefaultScene } from "@minecraft-animation-engine/core";
import { buildChunkedVoxelMesh, type ChunkMeshData } from "../src/voxelMesher.js";
import {
  applyLightmapToMaterial,
  createChunkGeometry,
  createVoxelMaterial,
  getVoxelMaterialUniforms,
  type VoxelMaterialUniforms,
} from "../src/voxelMaterial.js";
import type { BlockRenderLayer } from "../src/blockAtlas.js";

const UNIFORM_NAMES: readonly (keyof VoxelMaterialUniforms)[] = [
  "uAtlas",
  "uSkyColor",
  "uBlockColor",
  "uDayFactor",
  "uAmbient",
  "uFogColor",
  "uFogNear",
  "uFogFar",
  "uTime",
  "uWaterRipple",
];

const LAYERS: readonly BlockRenderLayer[] = [
  "opaque",
  "cutout",
  "translucent",
  "emissive",
];

function makeMaterial(layer: BlockRenderLayer): THREE.ShaderMaterial {
  const atlas = new THREE.Texture();
  return createVoxelMaterial({ layer, atlasTexture: atlas });
}

function brightness(color: THREE.Color): number {
  return (color.r + color.g + color.b) / 3;
}

describe("createVoxelMaterial", () => {
  it("creates materials with all voxel uniforms and required attributes in shaders", () => {
    const atlas = new THREE.Texture();
    for (const layer of LAYERS) {
      const material = createVoxelMaterial({ layer, atlasTexture: atlas });
      expect(material).toBeInstanceOf(THREE.ShaderMaterial);
      const uniforms = getVoxelMaterialUniforms(material);
      expect(uniforms).toBe(material.userData["voxelUniforms"]);
      for (const name of UNIFORM_NAMES) {
        expect(material.uniforms[name]).toBeDefined();
        expect(uniforms[name]).toBeDefined();
      }
      expect(uniforms.uAtlas.value).toBe(atlas);
      expect(uniforms.uTime.value).toBe(0);
      expect(uniforms.uWaterRipple.value).toBeGreaterThan(0);

      for (const attribute of ["aTint", "aLight", "aShade", "normal", "uv"]) {
        expect(material.vertexShader).toContain(attribute);
      }
      expect(material.fragmentShader).toContain("uAtlas");
      expect(material.fragmentShader).toContain("smoothstep(uFogNear, uFogFar");
      expect(material.vertexColors).toBe(false);
      expect(material.fog).toBe(false);
    }
  });

  it("configures transparency, depth, culling and defines per render layer", () => {
    const opaque = makeMaterial("opaque");
    expect(opaque.transparent).toBe(false);
    expect(opaque.depthWrite).toBe(true);
    expect(opaque.side).toBe(THREE.FrontSide);
    expect(opaque.alphaTest).toBe(0);
    expect(opaque.defines).toEqual({});

    const cutout = makeMaterial("cutout");
    expect(cutout.transparent).toBe(false);
    expect(cutout.depthWrite).toBe(true);
    expect(cutout.side).toBe(THREE.DoubleSide);
    expect(cutout.alphaTest).toBe(0.5);
    expect(cutout.defines["VOXEL_CUTOUT"]).toBe(1);
    expect(cutout.fragmentShader).toContain("discard");

    const translucent = makeMaterial("translucent");
    expect(translucent.transparent).toBe(true);
    expect(translucent.depthWrite).toBe(false);
    expect(translucent.side).toBe(THREE.FrontSide);
    expect(translucent.defines["VOXEL_TRANSLUCENT"]).toBe(1);
    expect(translucent.fragmentShader).toContain("uTime");

    const emissive = makeMaterial("emissive");
    expect(emissive.transparent).toBe(false);
    expect(emissive.depthWrite).toBe(true);
    expect(emissive.side).toBe(THREE.FrontSide);
    expect(emissive.defines["VOXEL_EMISSIVE"]).toBe(1);
    expect(emissive.fragmentShader).toContain("0.85");
  });

  it("getVoxelMaterialUniforms falls back to material.uniforms when userData is absent", () => {
    const material = makeMaterial("opaque");
    delete material.userData["voxelUniforms"];
    const uniforms = getVoxelMaterialUniforms(material);
    expect(uniforms.uSkyColor).toBe(material.uniforms["uSkyColor"]);
  });
});

describe("applyLightmapToMaterial", () => {
  it("maps day/sunset/night/studio presets to distinct sky and warm block colors", () => {
    const material = makeMaterial("opaque");
    const uniforms = getVoxelMaterialUniforms(material);

    applyLightmapToMaterial(material, "day");
    const daySky = uniforms.uSkyColor.value.clone();
    const dayBlock = uniforms.uBlockColor.value.clone();
    expect(brightness(daySky)).toBeGreaterThan(0.9);
    expect(uniforms.uAmbient.value).toBeGreaterThan(0);
    expect(uniforms.uAmbient.value).toBeLessThan(0.1);
    expect(uniforms.uDayFactor.value).toBe(1);

    applyLightmapToMaterial(material, "sunset");
    const sunsetSky = uniforms.uSkyColor.value.clone();
    expect(sunsetSky.r).toBeGreaterThan(sunsetSky.b);
    expect(brightness(sunsetSky)).toBeLessThan(brightness(daySky));
    expect(brightness(sunsetSky)).toBeGreaterThan(0.2);

    applyLightmapToMaterial(material, "night");
    const nightSky = uniforms.uSkyColor.value.clone();
    expect(nightSky.b).toBeGreaterThan(nightSky.r);
    expect(nightSky.b).toBeGreaterThan(nightSky.g);
    expect(brightness(nightSky)).toBeLessThan(brightness(sunsetSky) * 0.5);

    applyLightmapToMaterial(material, "studio");
    const studioSky = uniforms.uSkyColor.value.clone();
    expect(brightness(studioSky)).toBeGreaterThan(0.6);
    expect(Math.abs(studioSky.r - studioSky.b)).toBeLessThan(0.1);

    for (const preset of ["day", "sunset", "night", "studio"] as const) {
      applyLightmapToMaterial(material, preset);
      const block = uniforms.uBlockColor.value;
      expect(block.r).toBeGreaterThan(block.g);
      expect(block.g).toBeGreaterThan(block.b);
      expect(block.r).toBeGreaterThan(0.8);
    }

    expect(dayBlock.r).toBeGreaterThan(dayBlock.b);
  });
});

describe("createChunkGeometry", () => {
  it("sets position, normal, uv, light, shade, tint attributes and index from chunk mesh data", () => {
    const scene = createDefaultScene();
    scene.world.palette.push({ id: "minecraft:stone" });
    scene.world.storage.blocks.push([0, 0, 0, 1]);
    const result = buildChunkedVoxelMesh(scene);
    expect(result.chunks.length).toBe(1);
    const data = result.chunks[0]!;

    const geometry = createChunkGeometry(data);
    expect(geometry).toBeInstanceOf(THREE.BufferGeometry);
    expect(geometry.name).toBe(`chunk_${data.chunkKey}_${data.layer}`);

    const expected: ReadonlyArray<[string, number, number]> = [
      ["position", 3, data.vertexCount],
      ["normal", 3, data.vertexCount],
      ["uv", 2, data.vertexCount],
      ["aLight", 2, data.vertexCount],
      ["aShade", 1, data.vertexCount],
      ["aTint", 3, data.vertexCount],
    ];
    for (const [name, itemSize, count] of expected) {
      const attribute = geometry.getAttribute(name) as THREE.BufferAttribute;
      expect(attribute).toBeDefined();
      expect(attribute.itemSize).toBe(itemSize);
      expect(attribute.count).toBe(count);
      expect(attribute.array).toBeInstanceOf(Float32Array);
    }
    const index = geometry.getIndex();
    expect(index).not.toBeNull();
    expect(index!.count).toBe(data.indices.length);
    expect(index!.array).toBeInstanceOf(Uint32Array);
    expect(geometry.boundingSphere).not.toBeNull();
    expect(geometry.boundingSphere!.radius).toBeGreaterThan(0);
    expect(geometry.boundingSphere!.center.y).toBeCloseTo(0.5, 5);
    geometry.dispose();
  });

  it("handles a cross-quad mesh with eight vertices and no cube faces", () => {
    const scene = createDefaultScene();
    scene.world.palette.push({ id: "minecraft:short_grass" });
    scene.world.storage.blocks.push([0, 0, 0, 1]);
    const data: ChunkMeshData = buildChunkedVoxelMesh(scene).chunks[0]!;
    const geometry = createChunkGeometry(data);
    expect(geometry.getAttribute("position").count).toBe(8);
    expect(geometry.getIndex()!.count).toBe(12);
    geometry.dispose();
  });
});
