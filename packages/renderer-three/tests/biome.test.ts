// packages/renderer-three/tests/biome.test.ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createDefaultScene,
  getPaletteEntryKey,
  validateScene,
  type Scene,
} from "@minecraft-animation-engine/core";
import {
  BIOME_PRESET_LABELS,
  BIOME_PRESET_LIST,
  applyBiomeTintToColor,
  getBiomeTint,
  getBlockBiomeTint,
  type BiomePreset,
} from "../src/biomes.js";
import { getBlockTextureTint } from "../src/blocks.js";
import {
  buildChunkedVoxelMesh,
  VoxelWorldMesher,
} from "../src/voxelMesher.js";

interface BlockSpec {
  x: number;
  y: number;
  z: number;
  id: string;
  props?: Record<string, string>;
}

function getOrAddPaletteIndex(
  scene: Scene,
  id: string,
  props?: Record<string, string>,
): number {
  const normalized = id.includes(":") ? id : `minecraft:${id}`;
  const key = getPaletteEntryKey(normalized, props);
  for (let i = 1; i < scene.world.palette.length; i++) {
    const entry = scene.world.palette[i]!;
    if (getPaletteEntryKey(entry.id, entry.props) === key) return i;
  }
  const entry =
    props !== undefined && Object.keys(props).length > 0
      ? { id: normalized, props: { ...props } }
      : { id: normalized };
  scene.world.palette.push(entry);
  return scene.world.palette.length - 1;
}

function makeScene(blocks: BlockSpec[]): Scene {
  const scene = createDefaultScene();
  for (const block of blocks) {
    const paletteIndex = getOrAddPaletteIndex(scene, block.id, block.props);
    scene.world.storage.blocks.push([block.x, block.y, block.z, paletteIndex]);
  }
  return scene;
}

function firstTintOf(
  id: string,
  biome: BiomePreset | null | undefined,
  props?: Record<string, string>,
): [number, number, number] {
  const result = buildChunkedVoxelMesh(
    makeScene([{ x: 0, y: 0, z: 0, id, props }]),
    undefined,
    biome,
  );
  expect(result.chunks.length).toBeGreaterThan(0);
  const tints = result.chunks[0]!.tints;
  expect(tints.length).toBeGreaterThanOrEqual(3);
  return [tints[0]!, tints[1]!, tints[2]!];
}

function expectRgbClose(
  actual: readonly [number, number, number],
  expected: readonly [number, number, number],
): void {
  expect(actual[0]).toBeCloseTo(expected[0], 5);
  expect(actual[1]).toBeCloseTo(expected[1], 5);
  expect(actual[2]).toBeCloseTo(expected[2], 5);
}

describe("biome tint presets", () => {
  it("lists presets with labels and normalized RGB channels", () => {
    expect(BIOME_PRESET_LIST).toEqual([
      "plains",
      "desert",
      "taiga",
      "cherry_grove",
      "swamp",
    ]);
    expect(BIOME_PRESET_LABELS).toMatchObject({
      plains: "Plains",
      desert: "Desert",
      taiga: "Taiga",
      cherry_grove: "Cherry Grove",
      swamp: "Swamp",
    });
    for (const preset of BIOME_PRESET_LIST) {
      const tint = getBiomeTint(preset);
      for (const channel of [tint.grass, tint.leaves, tint.water]) {
        for (const value of channel) {
          expect(value).toBeGreaterThanOrEqual(0);
          expect(value).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("captures distinct grass, leaf, and water hues", () => {
    const plains = getBiomeTint("plains");
    const desert = getBiomeTint("desert");
    const cherry = getBiomeTint("cherry_grove");
    const swamp = getBiomeTint("swamp");

    expectRgbClose(plains.grass, [0x91 / 255, 0xbd / 255, 0x59 / 255]);
    expectRgbClose(plains.leaves, [0x77 / 255, 0xab / 255, 0x2f / 255]);
    expectRgbClose(plains.water, [0x3f / 255, 0x76 / 255, 0xe4 / 255]);

    // Cherry leaves are pink-dominant (red > green and red > blue).
    expect(cherry.leaves[0]).toBeGreaterThan(cherry.leaves[1]);
    expect(cherry.leaves[0]).toBeGreaterThan(cherry.leaves[2]);
    // Desert grass is yellow-ish (red and green well above blue).
    expect(desert.grass[0]).toBeGreaterThan(desert.grass[2]);
    expect(desert.grass[1]).toBeGreaterThan(desert.grass[2]);
    // Swamp grass/leaves are much darker than plains.
    const luminance = (c: readonly [number, number, number]): number =>
      c[0] + c[1] + c[2];
    expect(luminance(swamp.grass)).toBeLessThan(luminance(plains.grass));
    expect(luminance(swamp.leaves)).toBeLessThan(luminance(plains.leaves));
    expect(swamp.water).not.toEqual(plains.water);
  });

  it("maps block ids to biome tint channels and ignores untinted blocks", () => {
    expect(getBlockBiomeTint("minecraft:grass_block", undefined, "desert")).toEqual(
      getBiomeTint("desert").grass,
    );
    expect(getBlockBiomeTint("grass_path", {}, "plains")).toEqual(
      getBiomeTint("plains").grass,
    );
    expect(getBlockBiomeTint("minecraft:oak_leaves", undefined, "cherry_grove")).toEqual(
      getBiomeTint("cherry_grove").leaves,
    );
    expect(getBlockBiomeTint("spruce_leaves", undefined, "taiga")).toEqual(
      getBiomeTint("taiga").leaves,
    );
    expect(getBlockBiomeTint("minecraft:water", { level: "0" }, "swamp")).toEqual(
      getBiomeTint("swamp").water,
    );
    expect(getBlockBiomeTint("minecraft:stone", undefined, "plains")).toBeNull();
    expect(getBlockBiomeTint("minecraft:oak_stairs", { facing: "north" }, "plains")).toBeNull();
  });

  it("multiplies and clamps optional colors and tints", () => {
    expect(applyBiomeTintToColor(null, null)).toEqual([1, 1, 1]);
    expect(applyBiomeTintToColor([0.5, 0.5, 0.5], [2, 0.5, 1])).toEqual([
      1, 0.25, 0.5,
    ]);
    expect(applyBiomeTintToColor(null, [0.25, 0.5, 0.75])).toEqual([
      0.25, 0.5, 0.75,
    ]);
  });
});

describe("biome tint in voxel meshing", () => {
  it("leaves default tints unchanged when biome is null or omitted", () => {
    const omitted = firstTintOf("minecraft:grass_block", undefined);
    const explicitNull = firstTintOf("minecraft:grass_block", null);
    expectRgbClose(omitted, [1, 1, 1]);
    expectRgbClose(explicitNull, [1, 1, 1]);
    expect(
      buildChunkedVoxelMesh(
        makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:grass_block" }]),
      ).chunks[0]!.vertexCount,
    ).toBe(24);
  });

  it("tints grass, leaves, and water vertex colors per biome", () => {
    for (const preset of BIOME_PRESET_LIST) {
      const tint = getBiomeTint(preset);
      expectRgbClose(
        firstTintOf("minecraft:grass_block", preset),
        tint.grass,
      );
      expectRgbClose(firstTintOf("minecraft:oak_leaves", preset), tint.leaves);
      expectRgbClose(firstTintOf("minecraft:water", preset), tint.water);
    }
    const plainsGrass = firstTintOf("minecraft:grass_block", "plains");
    const desertGrass = firstTintOf("minecraft:grass_block", "desert");
    const swampGrass = firstTintOf("minecraft:grass_block", "swamp");
    const plainsLeaves = firstTintOf("minecraft:oak_leaves", "plains");
    const cherryLeaves = firstTintOf("minecraft:oak_leaves", "cherry_grove");
    expect(desertGrass).not.toEqual(plainsGrass);
    expect(cherryLeaves[0]).toBeGreaterThan(cherryLeaves[1]);
    expect(cherryLeaves[0]).toBeGreaterThan(plainsLeaves[0]);
    expect(swampGrass[0] + swampGrass[1] + swampGrass[2]).toBeLessThan(
      plainsGrass[0] + plainsGrass[1] + plainsGrass[2],
    );
  });

  it("multiplies biome tint with texture-prop tint", () => {
    const props = { snowy: "false" };
    const textureTint = getBlockTextureTint("minecraft:grass_block", props);
    const expected = applyBiomeTintToColor(
      textureTint,
      getBiomeTint("plains").grass,
    );
    const actual = firstTintOf("minecraft:grass_block", "plains", props);
    expectRgbClose(actual, expected);
    for (const value of actual) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it("rebuilds all chunk tint data when VoxelWorldMesher.setBiome changes", () => {
    const scene = makeScene([
      { x: 0, y: 0, z: 0, id: "minecraft:grass_block" },
      { x: 1, y: 0, z: 0, id: "minecraft:oak_leaves" },
      { x: 2, y: 0, z: 0, id: "minecraft:water" },
    ]);
    const mesher = new VoxelWorldMesher(scene);
    expect(mesher.getBiome()).toBeNull();
    const initial = mesher.getResult();

    expect(mesher.setBiome("plains")).not.toBe(initial);
    const plains = mesher.getResult();
    expect(mesher.getBiome()).toBe("plains");
    expect(plains.chunks[0]).not.toBe(initial.chunks[0]);

    const desert = mesher.setBiome("desert");
    expect(mesher.getBiome()).toBe("desert");
    expect(desert).toBe(mesher.getResult());
    expect(desert.chunks[0]!.tints[0]).not.toBeCloseTo(
      plains.chunks[0]!.tints[0]!,
      4,
    );

    // Repeated same biome keeps result identity.
    expect(mesher.setBiome("desert")).toBe(desert);

    // Incremental scene updates keep the active biome tint.
    scene.world.storage.blocks.push([
      3,
      0,
      0,
      getOrAddPaletteIndex(scene, "minecraft:stone"),
    ]);
    const update = mesher.updateScene(scene);
    const desertGrass = getBiomeTint("desert").grass;
    let foundDesertGrass = false;
    for (const chunk of update.result.chunks) {
      for (let i = 0; i + 2 < chunk.tints.length; i += 3) {
        if (
          Math.abs(chunk.tints[i]! - desertGrass[0]) < 1e-4 &&
          Math.abs(chunk.tints[i + 1]! - desertGrass[1]) < 1e-4 &&
          Math.abs(chunk.tints[i + 2]! - desertGrass[2]) < 1e-4
        ) {
          foundDesertGrass = true;
        }
      }
    }
    expect(foundDesertGrass).toBe(true);
    expect(mesher.getBiome()).toBe("desert");
  });
});

interface PaletteEntryLike {
  id: string;
  props?: Record<string, string>;
}

describe("village sample Phase 3 shapes", () => {
  const samplePath = fileURLToPath(
    new URL("../../../samples/village.scene.json", import.meta.url),
  );
  const village = JSON.parse(readFileSync(samplePath, "utf8")) as Scene;

  function usedPaletteEntries(scene: Scene): PaletteEntryLike[] {
    const used = new Set<number>();
    for (const tuple of scene.world.storage.blocks) {
      if (tuple !== undefined && tuple[3] > 0) used.add(tuple[3]);
    }
    const entries: PaletteEntryLike[] = [];
    for (const index of used) {
      const entry = scene.world.palette[index];
      if (entry !== undefined && entry.id !== "minecraft:air") entries.push(entry);
    }
    return entries;
  }

  it("validates as a scene and includes stairs, fences, torches, plants, slabs, and recessed water", () => {
    const check = validateScene(village);
    expect(check.valid).toBe(true);

    const entries = usedPaletteEntries(village);
    const ids = new Set(entries.map((entry) => entry.id));

    const stairIds = [...ids].filter((id) => id.endsWith("_stairs"));
    expect(stairIds.length).toBeGreaterThan(0);
    expect(ids.has("minecraft:spruce_stairs")).toBe(true);
    expect(ids.has("minecraft:oak_stairs")).toBe(true);
    const stairs = entries.filter((entry) => entry.id.endsWith("_stairs"));
    expect(stairs.length).toBeGreaterThan(0);
    for (const stair of stairs) {
      expect(stair.props?.facing).toMatch(/^(north|south|east|west)$/);
      expect(stair.props?.half).toBe("bottom");
    }

    expect([...ids].some((id) => id.endsWith("_fence"))).toBe(true);
    expect(ids.has("minecraft:oak_fence")).toBe(true);

    expect(ids.has("minecraft:torch")).toBe(true);
    expect(ids.has("minecraft:wall_torch")).toBe(true);
    const wallTorches = entries.filter((entry) => entry.id === "minecraft:wall_torch");
    expect(wallTorches.length).toBeGreaterThan(0);
    for (const torch of wallTorches) {
      expect(torch.props?.facing).toMatch(/^(north|south|east|west)$/);
    }

    for (const plant of [
      "minecraft:poppy",
      "minecraft:dandelion",
      "minecraft:short_grass",
    ]) {
      expect(ids.has(plant)).toBe(true);
    }

    expect(ids.has("minecraft:stone_brick_slab")).toBe(true);
    expect(ids.has("minecraft:oak_slab")).toBe(true);
    for (const slab of entries.filter((entry) => entry.id.endsWith("_slab"))) {
      expect(slab.props?.type).toBe("bottom");
    }

    const waterLevels = new Set(
      entries
        .filter((entry) => entry.id === "minecraft:water")
        .map((entry) => entry.props?.level),
    );
    expect(waterLevels.has("0")).toBe(true);
    expect(waterLevels.has("1")).toBe(true);
  });

  it("meshes sampled stairs, connected fences, and cross plants as Phase 3 shapes", () => {
    const stairEntry = usedPaletteEntries(village).find((entry) =>
      entry.id.endsWith("_stairs"),
    )!;
    const stairMesh = buildChunkedVoxelMesh(
      makeScene([
        {
          x: 0,
          y: 0,
          z: 0,
          id: stairEntry.id,
          props: stairEntry.props,
        },
      ]),
    );
    expect(stairMesh.chunks.length).toBe(1);
    // Stairs are two boxes (base slab + upper step) with interior culling.
    expect(stairMesh.chunks[0]!.quadCount).toBeGreaterThan(6);

    const fenceMesh = buildChunkedVoxelMesh(
      makeScene([
        { x: 0, y: 0, z: 0, id: "minecraft:oak_fence" },
        { x: 1, y: 0, z: 0, id: "minecraft:oak_fence" },
      ]),
    );
    // Connected fences emit extra rail boxes beyond the two center posts.
    expect(fenceMesh.totalQuads).toBeGreaterThan(12);

    const plantMesh = buildChunkedVoxelMesh(
      makeScene([{ x: 0, y: 0, z: 0, id: "minecraft:poppy" }]),
    );
    expect(plantMesh.chunks.length).toBe(1);
    expect(plantMesh.chunks[0]!.layer).toBe("cutout");
    expect(plantMesh.chunks[0]!.quadCount).toBe(2);
  });
});
