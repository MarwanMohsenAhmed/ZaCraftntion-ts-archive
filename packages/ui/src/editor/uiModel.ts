// packages/ui/src/editor/uiModel.ts
// Pure mapping from character panel select values to renderer companion options.

import type {
  CharacterSkinPreset,
  CompanionOptions,
  HeldItemId,
  MobKind,
} from "@minecraft-animation-engine/renderer-three";

export const COMPANION_MOB_KINDS: readonly MobKind[] = [
  "creeper",
  "villager",
  "enderman",
  "spider",
  "pig",
  "cow",
  "chicken",
];

const COMPANION_SKIN_PRESETS: readonly CharacterSkinPreset[] = [
  "steve",
  "alex",
  "zombie",
  "skeleton",
  "creeper",
];

export type CompanionSelection =
  | { kind: "none" }
  | { kind: "mob"; mobKind: MobKind }
  | { kind: "skin"; skin: CharacterSkinPreset };

export function parseCompanionSelection(value: string): CompanionSelection {
  if (value === "none" || value === "") return { kind: "none" };
  if (value.startsWith("mob_")) {
    const mobKind = value.slice("mob_".length);
    if ((COMPANION_MOB_KINDS as readonly string[]).includes(mobKind)) {
      return { kind: "mob", mobKind: mobKind as MobKind };
    }
    return { kind: "none" };
  }
  // Existing skin presets win for bare values so "creeper" stays a Steve skin;
  // mobs are selected with the distinct `mob_<kind>` values.
  if ((COMPANION_SKIN_PRESETS as readonly string[]).includes(value)) {
    return { kind: "skin", skin: value as CharacterSkinPreset };
  }
  if ((COMPANION_MOB_KINDS as readonly string[]).includes(value)) {
    return { kind: "mob", mobKind: value as MobKind };
  }
  return { kind: "none" };
}

export function isMobCompanionValue(value: string): boolean {
  return parseCompanionSelection(value).kind === "mob";
}

export function buildCompanionOptions(
  value: string,
  pos: readonly [number, number, number],
  yawDeg: number,
  heldItem?: HeldItemId,
): CompanionOptions | null {
  const selection = parseCompanionSelection(value);
  const position: [number, number, number] = [pos[0], pos[1], pos[2]];
  if (selection.kind === "none") return null;
  if (selection.kind === "mob") {
    return { kind: selection.mobKind, pos: position, yawDeg };
  }
  return { skin: selection.skin, pos: position, yawDeg, heldItem };
}
