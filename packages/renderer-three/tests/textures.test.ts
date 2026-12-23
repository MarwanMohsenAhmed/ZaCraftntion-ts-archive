// packages/renderer-three/tests/textures.test.ts
// Pure Node.js Vitest tests for the procedural Minecraft block atlas and default Steve skin.

import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { KNOWN_BLOCK_COLORS } from "../src/blocks.js";
import {
  BLOCK_ATLAS_COLS,
  BLOCK_ATLAS_HEIGHT,
  BLOCK_ATLAS_WIDTH,
  BLOCK_TILE_SIZE,
  FALLBACK_BLOCK_TILE_INDEX,
  createBlockAtlasTexture,
  generateBlockAtlasPixels,
  getBlockRenderLayer,
  getBlockTileMapping,
  hasBlockTexture,
} from "../src/blockAtlas.js";
import {
  STEVE_SKIN_FACE_RECTS,
  STEVE_SKIN_SIZE,
  createDefaultSteveSkinTexture,
  generateDefaultSteveSkinPixels,
} from "../src/steveSkin.js";
import {
  STEVE_MESH_PART_IDS,
  createSteveGroup,
  disposeSteveGroup,
} from "../src/steve.js";

describe("Minecraft block texture atlas", () => {
  it("maps every KNOWN_BLOCK_COLORS entry to a dedicated pixel-art tile", () => {
    for (const blockId of Object.keys(KNOWN_BLOCK_COLORS)) {
      expect(hasBlockTexture(blockId)).toBe(true);
      const mapping = getBlockTileMapping(blockId);
      expect(mapping.side).toBeGreaterThan(FALLBACK_BLOCK_TILE_INDEX);
      expect(mapping.top).toBeGreaterThan(FALLBACK_BLOCK_TILE_INDEX);
      expect(mapping.bottom).toBeGreaterThan(FALLBACK_BLOCK_TILE_INDEX);
    }
  });

  it("assigns distinct top/side/bottom tiles for grass_block and oak_log", () => {
    const grass = getBlockTileMapping("minecraft:grass_block");
    const dirt = getBlockTileMapping("minecraft:dirt");
    expect(grass.top).not.toBe(grass.side);
    expect(grass.top).not.toBe(grass.bottom);
    expect(grass.side).not.toBe(grass.bottom);
    expect(grass.bottom).toBe(dirt.top);

    const log = getBlockTileMapping("minecraft:oak_log");
    expect(log.side).not.toBe(log.top);
    expect(log.top).toBe(log.bottom);
  });

  it("falls back to tile 0 for unknown/modded block IDs", () => {
    expect(hasBlockTexture("modpack:mystery_ore")).toBe(false);
    expect(getBlockTileMapping("modpack:mystery_ore")).toEqual({
      side: FALLBACK_BLOCK_TILE_INDEX,
      top: FALLBACK_BLOCK_TILE_INDEX,
      bottom: FALLBACK_BLOCK_TILE_INDEX,
    });
  });

  it("generates deterministic 128x128 RGBA pixel buffers with NearestFilter DataTexture", () => {
    const a = generateBlockAtlasPixels();
    const b = generateBlockAtlasPixels();
    expect(a.byteLength).toBe(BLOCK_ATLAS_WIDTH * BLOCK_ATLAS_HEIGHT * 4);
    expect(Buffer.compare(Buffer.from(a), Buffer.from(b))).toBe(0);

    const tex = createBlockAtlasTexture();
    expect(tex).toBeInstanceOf(THREE.DataTexture);
    expect(tex.magFilter).toBe(THREE.NearestFilter);
    expect(tex.minFilter).toBe(THREE.NearestFilter);
    expect(tex.generateMipmaps).toBe(false);
    expect(tex.flipY).toBe(false);
    expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
    tex.dispose();
  });

  it("assigns correct render layers and alpha profiles for glass, leaves, water, ice, and lava", () => {
    expect(getBlockRenderLayer("minecraft:glass")).toBe("cutout");
    expect(getBlockRenderLayer("minecraft:oak_leaves")).toBe("cutout");
    expect(getBlockRenderLayer("minecraft:water")).toBe("translucent");
    expect(getBlockRenderLayer("minecraft:ice")).toBe("translucent");
    expect(getBlockRenderLayer("minecraft:lava")).toBe("emissive");
    expect(getBlockRenderLayer("minecraft:glowstone")).toBe("emissive");
    expect(getBlockRenderLayer("minecraft:stone")).toBe("opaque");

    const pixels = generateBlockAtlasPixels();
    const readAlpha = (tileIndex: number, x: number, y: number): number => {
      const col = tileIndex % BLOCK_ATLAS_COLS;
      const rowFromTop = Math.floor(tileIndex / BLOCK_ATLAS_COLS);
      const ax = col * BLOCK_TILE_SIZE + x;
      const ayFromTop = rowFromTop * BLOCK_TILE_SIZE + y;
      const dataY = BLOCK_ATLAS_HEIGHT - 1 - ayFromTop;
      return pixels[(dataY * BLOCK_ATLAS_WIDTH + ax) * 4 + 3]!;
    };

    // Glass has opaque frame border & transparent center
    const glassTile = getBlockTileMapping("minecraft:glass").side;
    expect(readAlpha(glassTile, 0, 0)).toBe(255);
    expect(readAlpha(glassTile, 7, 7)).toBe(0);

    // Water is semi-transparent (0 < alpha < 255)
    const waterTile = getBlockTileMapping("minecraft:water").top;
    expect(readAlpha(waterTile, 7, 7)).toBeGreaterThan(0);
    expect(readAlpha(waterTile, 7, 7)).toBeLessThan(255);

    // Lava is fully opaque (emissive layer)
    const lavaTile = getBlockTileMapping("minecraft:lava").top;
    expect(readAlpha(lavaTile, 7, 7)).toBe(255);

    // Oak leaves has both transparent gaps and opaque pixels
    const leavesTile = getBlockTileMapping("minecraft:oak_leaves").side;
    let hasOpaque = false;
    let hasTransparent = false;
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const a = readAlpha(leavesTile, x, y);
        if (a === 255) hasOpaque = true;
        if (a === 0) hasTransparent = true;
      }
    }
    expect(hasOpaque).toBe(true);
    expect(hasTransparent).toBe(true);
  });
});

describe("Default Steve 64x64 skin", () => {
  it("generates deterministic RGBA pixels covering all 6 body part face regions", () => {
    const pixels = generateDefaultSteveSkinPixels();
    const repeat = generateDefaultSteveSkinPixels();
    expect(pixels.byteLength).toBe(STEVE_SKIN_SIZE * STEVE_SKIN_SIZE * 4);
    expect(Buffer.compare(Buffer.from(pixels), Buffer.from(repeat))).toBe(0);

    // Every mapped face rect must be fully opaque (alpha === 255)
    for (const partId of STEVE_MESH_PART_IDS) {
      const rects = STEVE_SKIN_FACE_RECTS[partId];
      for (const rect of rects) {
        for (let dy = 0; dy < rect.h; dy++) {
          for (let dx = 0; dx < rect.w; dx++) {
            const x = rect.x + dx;
            const y = rect.y + dy;
            const dataY = STEVE_SKIN_SIZE - 1 - y;
            const alphaOffset = (dataY * STEVE_SKIN_SIZE + x) * 4 + 3;
            expect(pixels[alphaOffset]).toBe(255);
          }
        }
      }
    }

    const tex = createDefaultSteveSkinTexture();
    expect(tex.magFilter).toBe(THREE.NearestFilter);
    expect(tex.minFilter).toBe(THREE.NearestFilter);
    expect(tex.flipY).toBe(false);
    expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
    tex.dispose();
  });

  it("applies the shared skin texture and valid UVs on createSteveGroup and disposes it cleanly", () => {
    const group = createSteveGroup();
    const skinTex = group.userData["skinTexture"] as THREE.DataTexture;
    expect(skinTex).toBeInstanceOf(THREE.DataTexture);
    const disposeSpy = vi.spyOn(skinTex, "dispose");

    for (const partId of STEVE_MESH_PART_IDS) {
      const mesh = group.getObjectByName(partId) as THREE.Mesh;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      expect(mat.map).toBe(skinTex);
      expect(mat.color.getHex()).toBe(0xffffff);

      const uv = mesh.geometry.getAttribute("uv") as THREE.BufferAttribute;
      expect(uv.count).toBe(24);
      for (let i = 0; i < uv.count; i++) {
        expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getX(i)).toBeLessThanOrEqual(1);
        expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getY(i)).toBeLessThanOrEqual(1);
      }
    }

    disposeSteveGroup(group);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(group.userData["skinTexture"]).toBeUndefined();
    expect(group.children.length).toBe(0);
  });
});
