// packages/renderer-three/src/biomes.ts
// Pure biome tint presets and block tint mapping (RGB multipliers in 0..1).

export type BiomePreset =
  | "plains"
  | "desert"
  | "taiga"
  | "cherry_grove"
  | "swamp";

export interface BiomeTint {
  grass: readonly [number, number, number];
  leaves: readonly [number, number, number];
  water: readonly [number, number, number];
}

export const BIOME_PRESET_LIST: readonly BiomePreset[] = [
  "plains",
  "desert",
  "taiga",
  "cherry_grove",
  "swamp",
];

export const BIOME_PRESET_LABELS: Readonly<Record<BiomePreset, string>> = {
  plains: "Plains",
  desert: "Desert",
  taiga: "Taiga",
  cherry_grove: "Cherry Grove",
  swamp: "Swamp",
};

function hexToRgb(hex: number): readonly [number, number, number] {
  return [
    ((hex >> 16) & 0xff) / 255,
    ((hex >> 8) & 0xff) / 255,
    (hex & 0xff) / 255,
  ];
}

const BIOME_TINTS: Readonly<Record<BiomePreset, BiomeTint>> = {
  plains: {
    grass: hexToRgb(0x91bd59),
    leaves: hexToRgb(0x77ab2f),
    water: hexToRgb(0x3f76e4),
  },
  desert: {
    grass: hexToRgb(0xbfb755),
    leaves: hexToRgb(0xaeba2c),
    water: hexToRgb(0x32a598),
  },
  taiga: {
    grass: hexToRgb(0x86b783),
    leaves: hexToRgb(0x68a464),
    water: hexToRgb(0x287082),
  },
  cherry_grove: {
    grass: hexToRgb(0xb6d57c),
    leaves: hexToRgb(0xf5a6d6),
    water: hexToRgb(0x5db7ef),
  },
  swamp: {
    grass: hexToRgb(0x6a7039),
    leaves: hexToRgb(0x6a7039),
    water: hexToRgb(0x617b64),
  },
};

/** Returns a fresh biome tint preset (arrays safe to mutate). */
export function getBiomeTint(preset: BiomePreset): BiomeTint {
  const tint = BIOME_TINTS[preset] ?? BIOME_TINTS.plains;
  return {
    grass: [tint.grass[0], tint.grass[1], tint.grass[2]],
    leaves: [tint.leaves[0], tint.leaves[1], tint.leaves[2]],
    water: [tint.water[0], tint.water[1], tint.water[2]],
  };
}

/**
 * Maps a block id to the biome tint channel it uses, or null for untinted
 * blocks. Grass blocks/paths use grass, `*_leaves` use leaves, water uses
 * water.
 */
export function getBlockBiomeTint(
  blockId: string,
  _props: Readonly<Record<string, string>> | undefined,
  preset: BiomePreset,
): readonly [number, number, number] | null {
  const trimmed = blockId.trim().toLowerCase();
  const colon = trimmed.indexOf(":");
  const path = colon >= 0 ? trimmed.slice(colon + 1) : trimmed;
  const tint = BIOME_TINTS[preset] ?? BIOME_TINTS.plains;
  if (path === "grass_block" || path === "grass_path") return tint.grass;
  if (path.endsWith("_leaves")) return tint.leaves;
  if (path === "water") return tint.water;
  return null;
}

/** Multiplies an optional base color by an optional tint, clamping to 0..1. */
export function applyBiomeTintToColor(
  rgb: readonly [number, number, number] | null,
  tint: readonly [number, number, number] | null,
): [number, number, number] {
  const base = rgb ?? [1, 1, 1];
  const mul = tint ?? [1, 1, 1];
  return [
    Math.min(1, Math.max(0, base[0] * mul[0])),
    Math.min(1, Math.max(0, base[1] * mul[1])),
    Math.min(1, Math.max(0, base[2] * mul[2])),
  ];
}
