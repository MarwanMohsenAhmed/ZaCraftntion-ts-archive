// packages/renderer-three/tests/resourcePackIntegration.test.ts
// Pure Node.js Vitest integration tests for Phase 8 live resource pack atlas swaps:
// runtime DataTexture creation, zip pack -> runtime atlas conversion, atlas animation
// sampling into the texture buffer, and shared voxel material uniform hot-swapping.

import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { strToU8, zipSync, zlibSync } from "fflate";
import { BLOCK_ATLAS_COLS } from "../src/blockAtlas.js";
import { createRuntimeAtlasTexture } from "../src/renderer.js";
import {
  applyAtlasAnimations,
  buildAtlasFromResourcePack,
  generatePresetAtlas,
  parseResourcePackZip,
  type RuntimeAtlas,
} from "../src/resourcePack.js";
import {
  createVoxelMaterial,
  getVoxelMaterialUniforms,
} from "../src/voxelMaterial.js";

// ---------------------------------------------------------------------------
// Minimal RGBA PNG encoder for synthetic resource packs
// ---------------------------------------------------------------------------

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]!;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function encodeRgbaPng(width: number, height: number, pixels: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const scanlines: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    const line = new Uint8Array(1 + width * 4);
    line.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), 1);
    scanlines.push(line);
  }
  return concatBytes([
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", zlibSync(concatBytes(scanlines))),
    makeChunk("IEND", new Uint8Array(0)),
  ]);
}

function solidPng(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = r;
    pixels[i * 4 + 1] = g;
    pixels[i * 4 + 2] = b;
    pixels[i * 4 + 3] = 255;
  }
  return encodeRgbaPng(width, height, pixels);
}

function expectSameBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.length).toBe(expected.length);
  let mismatch = -1;
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) {
      mismatch = i;
      break;
    }
  }
  expect(mismatch).toBe(-1);
}

function atlasPixelAtBuffer(
  pixels: Uint8Array,
  atlas: RuntimeAtlas,
  tileIndex: number,
  xImg: number,
  yImg: number,
): number[] {
  const col = tileIndex % atlas.cols;
  const rowFromTop = Math.floor(tileIndex / atlas.cols);
  const dataY = atlas.height - 1 - (rowFromTop * atlas.tileSize + yImg);
  const offset = (dataY * atlas.width + col * atlas.tileSize + xImg) * 4;
  return Array.from(pixels.subarray(offset, offset + 4));
}

function buildAnimatedPackZip(): Uint8Array {
  const waterPixels = new Uint8Array(16 * 48 * 4);
  const frameColors: [number, number, number][] = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
  ];
  for (let frame = 0; frame < 3; frame++) {
    const color = frameColors[frame]!;
    for (let i = 0; i < 16 * 16; i++) {
      const offset = (frame * 16 * 16 + i) * 4;
      waterPixels[offset] = color[0];
      waterPixels[offset + 1] = color[1];
      waterPixels[offset + 2] = color[2];
      waterPixels[offset + 3] = 255;
    }
  }
  // 32px texture listed first determines the atlas tile size.
  return zipSync({
    "pack.mcmeta": strToU8(
      JSON.stringify({ pack: { pack_format: 42, description: "Integration Pack" } }),
    ),
    "assets/minecraft/textures/block/oak_planks.png": solidPng(32, 32, 0, 0, 255),
    "assets/minecraft/textures/block/stone.png": solidPng(16, 16, 255, 0, 0),
    "assets/minecraft/textures/block/water.png": encodeRgbaPng(16, 48, waterPixels),
    "assets/minecraft/textures/block/water.png.mcmeta": strToU8(
      JSON.stringify({ animation: { frametime: 5, frames: [0, 1, 2] } }),
    ),
  });
}

// ---------------------------------------------------------------------------
// createRuntimeAtlasTexture
// ---------------------------------------------------------------------------

describe("createRuntimeAtlasTexture", () => {
  it("wraps the default preset as a crisp 128x128 sRGB DataTexture", () => {
    const atlas = generatePresetAtlas("default");
    const texture = createRuntimeAtlasTexture(atlas);

    expect(texture).toBeInstanceOf(THREE.DataTexture);
    expect(texture.image.width).toBe(128);
    expect(texture.image.height).toBe(128);
    expect(texture.image.width).toBe(atlas.width);
    expect(texture.image.height).toBe(atlas.height);
    expectSameBytes(texture.image.data, atlas.pixels);

    expect(texture.format).toBe(THREE.RGBAFormat);
    expect(texture.magFilter).toBe(THREE.NearestFilter);
    expect(texture.minFilter).toBe(THREE.NearestFilter);
    expect(texture.generateMipmaps).toBe(false);
    expect(texture.flipY).toBe(false);
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(texture.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(texture.wrapT).toBe(THREE.ClampToEdgeWrapping);
    // `needsUpdate` is a write-only setter in Three.js; setting it bumps `version`.
    expect(texture.version).toBeGreaterThan(0);
    expect(texture.name).toBe(`runtimeAtlas:${atlas.source}`);
    expect(texture.name).toContain("preset:default");

    const disposeSpy = vi.spyOn(texture, "dispose");
    texture.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it("creates a 256x256 DataTexture for faithful32 with matching pixels", () => {
    const atlas = generatePresetAtlas("faithful32");
    const texture = createRuntimeAtlasTexture(atlas);

    expect(texture.image.width).toBe(256);
    expect(texture.image.height).toBe(256);
    expect(texture.image.width).toBe(atlas.tileSize * BLOCK_ATLAS_COLS);
    expectSameBytes(texture.image.data, atlas.pixels);
    expect(texture.name).toContain("faithful32");
    texture.dispose();
  });
});

// ---------------------------------------------------------------------------
// Zip pack atlas -> runtime texture + animations
// ---------------------------------------------------------------------------

describe("resource pack zip to runtime atlas integration", () => {
  it("builds a runtime atlas from a zip pack and matches texture dimensions/pixels", () => {
    const pack = parseResourcePackZip(buildAnimatedPackZip());
    expect(pack.name).toBe("Integration Pack");
    expect(pack.packFormat).toBe(42);

    const atlas = buildAtlasFromResourcePack(pack);
    expect(atlas.source).toBe("pack:Integration Pack");
    expect(atlas.tileSize).toBe(32);
    expect(atlas.width).toBe(256);
    expect(atlas.height).toBe(256);
    expect(atlas.animations).toHaveLength(1);

    const texture = createRuntimeAtlasTexture(atlas);
    expect(texture.image.width).toBe(atlas.tileSize * 8);
    expect(texture.image.height).toBe(atlas.tileSize * 8);
    expect(texture.image.width).toBe(atlas.width);
    expect(texture.image.height).toBe(atlas.height);
    expectSameBytes(texture.image.data, atlas.pixels);
    expect(texture.name).toBe("runtimeAtlas:pack:Integration Pack");
    texture.dispose();
  });

  it("samples atlas animation frames into the texture pixel buffer deterministically", () => {
    const pack = parseResourcePackZip(buildAnimatedPackZip());
    const atlas = buildAtlasFromResourcePack(pack);
    const animation = atlas.animations[0]!;
    expect(animation.frameTimeMs).toBe(250);

    const texture = createRuntimeAtlasTexture(atlas);
    // First call receives the aliased atlas buffer and returns a fresh output buffer.
    const initial = applyAtlasAnimations(atlas, 0, texture.image.data);
    expect(initial).not.toBe(texture.image.data);
    texture.image.data = initial;
    // Subsequent calls reuse the texture buffer in place.
    const reused = new Uint8Array(atlas.pixels.length);
    expect(applyAtlasAnimations(atlas, 0, reused)).toBe(reused);
    expect(atlasPixelAtBuffer(reused, atlas, animation.tileIndex, 4, 4)).toEqual([
      255, 0, 0, 255,
    ]);
    expect(applyAtlasAnimations(atlas, 300, reused)).toBe(reused);
    expect(atlasPixelAtBuffer(reused, atlas, animation.tileIndex, 4, 4)).toEqual([
      0, 255, 0, 255,
    ]);
    expect(applyAtlasAnimations(atlas, 600, reused)).toBe(reused);
    expect(atlasPixelAtBuffer(reused, atlas, animation.tileIndex, 4, 4)).toEqual([
      0, 0, 255, 255,
    ]);
    expect(applyAtlasAnimations(atlas, 750, reused)).toBe(reused);
    expect(atlasPixelAtBuffer(reused, atlas, animation.tileIndex, 4, 4)).toEqual([
      255, 0, 0, 255,
    ]);
    // Other tiles remain from the base atlas.
    const otherTile = (animation.tileIndex + 1) % (atlas.cols * atlas.rows);
    expect(atlasPixelAtBuffer(reused, atlas, otherTile, 0, 0)).toEqual(
      atlasPixelAtBuffer(atlas.pixels, atlas, otherTile, 0, 0),
    );

    texture.dispose();
  });
});

// ---------------------------------------------------------------------------
// Shared voxel material hot-swap
// ---------------------------------------------------------------------------

describe("voxel material atlas hot-swap", () => {
  it("repoints the shared uAtlas uniform without triggering a shader rebuild", () => {
    const initialAtlas = generatePresetAtlas("default");
    const initialTexture = createRuntimeAtlasTexture(initialAtlas);
    const material = createVoxelMaterial({
      layer: "opaque",
      atlasTexture: initialTexture,
    });
    const uniforms = getVoxelMaterialUniforms(material);
    expect(uniforms.uAtlas.value).toBe(initialTexture);
    expect(material.uniforms["uAtlas"]?.value).toBe(initialTexture);

    const nextAtlas = generatePresetAtlas("faithful32");
    const nextTexture = createRuntimeAtlasTexture(nextAtlas);
    const versionBefore = material.version;
    const initialDispose = vi.spyOn(initialTexture, "dispose");

    // Mirrors renderer applyRuntimeAtlas: repoint the uniform, then dispose the old texture.
    for (const layer of ["opaque", "cutout", "translucent", "emissive"] as const) {
      const layerMaterial = createVoxelMaterial({
        layer,
        atlasTexture: initialTexture,
      });
      getVoxelMaterialUniforms(layerMaterial).uAtlas.value = nextTexture;
      expect(getVoxelMaterialUniforms(layerMaterial).uAtlas.value).toBe(nextTexture);
      expect(layerMaterial.uniforms["uAtlas"]?.value).toBe(nextTexture);
      layerMaterial.dispose();
    }

    uniforms.uAtlas.value = nextTexture;
    initialTexture.dispose();

    expect(uniforms.uAtlas.value).toBe(nextTexture);
    expect(getVoxelMaterialUniforms(material).uAtlas.value).toBe(nextTexture);
    expect(material.uniforms["uAtlas"]?.value).toBe(nextTexture);
    expect(material.version).toBe(versionBefore);
    expect(initialDispose).toHaveBeenCalledTimes(1);

    nextTexture.dispose();
    material.dispose();
  });
});
