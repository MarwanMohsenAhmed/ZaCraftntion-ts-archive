import type { Vec3 } from "./types.js";

export const ENTITY_KINDS = [
  "steve",
  "alex",
  "creeper",
  "villager",
  "enderman",
  "spider",
  "pig",
  "cow",
  "chicken",
] as const;

export type EntityKind = (typeof ENTITY_KINDS)[number];

export const ENTITY_KIND_LIST: readonly EntityKind[] = ENTITY_KINDS;

export const ENTITY_SKIN_PRESETS = [
  "steve",
  "alex",
  "zombie",
  "skeleton",
  "creeper",
] as const;

export type EntitySkinPreset = (typeof ENTITY_SKIN_PRESETS)[number];

export const ENTITY_VARIANTS = ["classic", "slim"] as const;

export type EntityVariant = (typeof ENTITY_VARIANTS)[number];

export const ENTITY_CAPES = ["none", "cape", "elytra"] as const;

export type EntityCape = (typeof ENTITY_CAPES)[number];

export const RIG_TYPES = ["steve_v1", "mob_v1", "custom_v1"] as const;

export type EntityRigType = (typeof RIG_TYPES)[number];

export interface EntityRigPart {
  id: string;
  parentId: string | null;
  size: Vec3;
  pivot: Vec3;
  meshOffset: Vec3;
}

export interface EntityRig {
  type: EntityRigType;
  parts: EntityRigPart[];
}

export interface CreateEntityRigOptions {
  variant?: EntityVariant;
}

function v(x: number, y: number, z: number): Vec3 {
  return [x, y, z];
}

function part(
  id: string,
  parentId: string | null,
  size: Vec3,
  pivot: Vec3,
  meshOffset: Vec3
): EntityRigPart {
  return { id, parentId, size, pivot, meshOffset };
}

function steveParts(variant: EntityVariant): EntityRigPart[] {
  const armWidth = variant === "slim" ? 0.1875 : 0.25;
  return [
    part("root", null, v(0, 0, 0), v(0, 0.75, 0), v(0, 0, 0)),
    part("torso", "root", v(0.5, 0.75, 0.25), v(0, 0, 0), v(0, 0.375, 0)),
    part("head", "torso", v(0.5, 0.5, 0.5), v(0, 0.75, 0), v(0, 0.25, 0)),
    part("leftArm", "torso", v(armWidth, 0.75, 0.25), v(0.375, 0.625, 0), v(0, -0.25, 0)),
    part("rightArm", "torso", v(armWidth, 0.75, 0.25), v(-0.375, 0.625, 0), v(0, -0.25, 0)),
    part("leftLeg", "root", v(0.25, 0.75, 0.25), v(0.125, 0, 0), v(0, -0.375, 0)),
    part("rightLeg", "root", v(0.25, 0.75, 0.25), v(-0.125, 0, 0), v(0, -0.375, 0)),
  ];
}

function creeperParts(): EntityRigPart[] {
  return [
    part("root", null, v(0, 0, 0), v(0, 0.6, 0), v(0, 0, 0)),
    part("body", "root", v(0.5, 0.6, 0.3), v(0, 0, 0), v(0, 0.3, 0)),
    part("head", "body", v(0.5, 0.5, 0.5), v(0, 0.6, 0), v(0, 0.25, 0)),
    part("frontLeft", "root", v(0.2, 0.6, 0.2), v(0.15, 0, 0.15), v(0, -0.3, 0)),
    part("frontRight", "root", v(0.2, 0.6, 0.2), v(-0.15, 0, 0.15), v(0, -0.3, 0)),
    part("backLeft", "root", v(0.2, 0.6, 0.2), v(0.15, 0, -0.15), v(0, -0.3, 0)),
    part("backRight", "root", v(0.2, 0.6, 0.2), v(-0.15, 0, -0.15), v(0, -0.3, 0)),
  ];
}

function villagerParts(): EntityRigPart[] {
  return [
    part("root", null, v(0, 0, 0), v(0, 0.7, 0), v(0, 0, 0)),
    part("body", "root", v(0.45, 0.8, 0.3), v(0, 0, 0), v(0, 0.4, 0)),
    part("head", "body", v(0.4, 0.45, 0.4), v(0, 0.85, 0), v(0, 0.225, 0)),
    part("nose", "head", v(0.1, 0.2, 0.1), v(0, 0, 0.2), v(0, 0, 0.05)),
    part("leftArm", "body", v(0.15, 0.5, 0.15), v(0.3, 0.6, 0), v(0, -0.2, 0)),
    part("rightArm", "body", v(0.15, 0.5, 0.15), v(-0.3, 0.6, 0), v(0, -0.2, 0)),
    part("leftLeg", "root", v(0.15, 0.7, 0.2), v(0.12, 0, 0), v(0, -0.35, 0)),
    part("rightLeg", "root", v(0.15, 0.7, 0.2), v(-0.12, 0, 0), v(0, -0.35, 0)),
  ];
}

function endermanParts(): EntityRigPart[] {
  return [
    part("root", null, v(0, 0, 0), v(0, 1.6, 0), v(0, 0, 0)),
    part("body", "root", v(0.3, 0.7, 0.2), v(0, 0, 0), v(0, 0.35, 0)),
    part("head", "body", v(0.5, 0.5, 0.4), v(0, 0.7, 0), v(0, 0.25, 0)),
    part("leftArm", "body", v(0.12, 1.5, 0.12), v(0.2, 0.6, 0), v(0, -0.55, 0)),
    part("rightArm", "body", v(0.12, 1.5, 0.12), v(-0.2, 0.6, 0), v(0, -0.55, 0)),
    part("leftLeg", "root", v(0.15, 1.6, 0.15), v(0.1, 0, 0), v(0, -0.8, 0)),
    part("rightLeg", "root", v(0.15, 1.6, 0.15), v(-0.1, 0, 0), v(0, -0.8, 0)),
  ];
}

function spiderParts(): EntityRigPart[] {
  const legs: Array<[string, number, number]> = [
    ["frontLeft", 0.35, 0.3],
    ["frontRight", -0.35, 0.3],
    ["midFrontLeft", 0.35, 0.1],
    ["midFrontRight", -0.35, 0.1],
    ["midBackLeft", 0.35, -0.1],
    ["midBackRight", -0.35, -0.1],
    ["backLeft", 0.35, -0.3],
    ["backRight", -0.35, -0.3],
  ];
  const parts: EntityRigPart[] = [
    part("root", null, v(0, 0, 0), v(0, 0.5, 0), v(0, 0, 0)),
    part("body", "root", v(0.8, 0.4, 1.0), v(0, 0, 0), v(0, 0.2, 0)),
    part("head", "body", v(0.4, 0.35, 0.4), v(0, 0.15, 0.5), v(0, 0, 0.2)),
  ];
  for (const [id, x, z] of legs) {
    parts.push(part(id, "root", v(0.1, 0.5, 0.1), v(x, 0, z), v(0, -0.25, 0)));
  }
  return parts;
}

function pigParts(): EntityRigPart[] {
  return [
    part("root", null, v(0, 0, 0), v(0, 0.5, 0), v(0, 0, 0)),
    part("body", "root", v(0.6, 0.5, 0.9), v(0, 0, 0), v(0, 0.25, 0)),
    part("head", "body", v(0.5, 0.5, 0.4), v(0, 0.25, 0.55), v(0, 0.15, 0.15)),
    part("snout", "head", v(0.25, 0.15, 0.1), v(0, -0.1, 0.25), v(0, 0, 0.05)),
    part("frontLeft", "root", v(0.2, 0.5, 0.2), v(0.2, 0, 0.3), v(0, -0.25, 0)),
    part("frontRight", "root", v(0.2, 0.5, 0.2), v(-0.2, 0, 0.3), v(0, -0.25, 0)),
    part("backLeft", "root", v(0.2, 0.5, 0.2), v(0.2, 0, -0.3), v(0, -0.25, 0)),
    part("backRight", "root", v(0.2, 0.5, 0.2), v(-0.2, 0, -0.3), v(0, -0.25, 0)),
  ];
}

function cowParts(): EntityRigPart[] {
  return [
    part("root", null, v(0, 0, 0), v(0, 0.65, 0), v(0, 0, 0)),
    part("body", "root", v(0.8, 0.7, 1.1), v(0, 0, 0), v(0, 0.35, 0)),
    part("head", "body", v(0.5, 0.5, 0.4), v(0, 0.35, 0.65), v(0, 0.1, 0.2)),
    part("leftHorn", "head", v(0.1, 0.15, 0.1), v(0.2, 0.25, 0), v(0.05, 0.05, 0)),
    part("rightHorn", "head", v(0.1, 0.15, 0.1), v(-0.2, 0.25, 0), v(-0.05, 0.05, 0)),
    part("frontLeft", "root", v(0.2, 0.65, 0.2), v(0.25, 0, 0.4), v(0, -0.325, 0)),
    part("frontRight", "root", v(0.2, 0.65, 0.2), v(-0.25, 0, 0.4), v(0, -0.325, 0)),
    part("backLeft", "root", v(0.2, 0.65, 0.2), v(0.25, 0, -0.4), v(0, -0.325, 0)),
    part("backRight", "root", v(0.2, 0.65, 0.2), v(-0.25, 0, -0.4), v(0, -0.325, 0)),
  ];
}

function chickenParts(): EntityRigPart[] {
  return [
    part("root", null, v(0, 0, 0), v(0, 0.4, 0), v(0, 0, 0)),
    part("body", "root", v(0.3, 0.3, 0.45), v(0, 0, 0), v(0, 0.15, 0)),
    part("head", "body", v(0.25, 0.25, 0.2), v(0, 0.25, 0.2), v(0, 0.12, 0)),
    part("beak", "head", v(0.1, 0.08, 0.12), v(0, 0, 0.1), v(0, -0.02, 0.06)),
    part("leftWing", "body", v(0.05, 0.25, 0.35), v(0.175, 0.2, 0), v(0, -0.05, 0)),
    part("rightWing", "body", v(0.05, 0.25, 0.35), v(-0.175, 0.2, 0), v(0, -0.05, 0)),
    part("leftLeg", "root", v(0.06, 0.4, 0.06), v(0.08, 0, 0), v(0, -0.2, 0)),
    part("rightLeg", "root", v(0.06, 0.4, 0.06), v(-0.08, 0, 0), v(0, -0.2, 0)),
  ];
}

function partsForKind(kind: EntityKind, variant: EntityVariant): { rigType: EntityRigType; parts: EntityRigPart[] } {
  switch (kind) {
    case "steve":
    case "alex":
      return { rigType: "steve_v1", parts: steveParts(variant) };
    case "creeper":
      return { rigType: "mob_v1", parts: creeperParts() };
    case "villager":
      return { rigType: "mob_v1", parts: villagerParts() };
    case "enderman":
      return { rigType: "mob_v1", parts: endermanParts() };
    case "spider":
      return { rigType: "mob_v1", parts: spiderParts() };
    case "pig":
      return { rigType: "mob_v1", parts: pigParts() };
    case "cow":
      return { rigType: "mob_v1", parts: cowParts() };
    case "chicken":
      return { rigType: "mob_v1", parts: chickenParts() };
  }
}

function cloneRigPart(p: EntityRigPart): EntityRigPart {
  return {
    id: p.id,
    parentId: p.parentId,
    size: [p.size[0], p.size[1], p.size[2]],
    pivot: [p.pivot[0], p.pivot[1], p.pivot[2]],
    meshOffset: [p.meshOffset[0], p.meshOffset[1], p.meshOffset[2]],
  };
}

/**
 * Returns a fresh rig definition for the given entity kind. Parts are ordered
 * root-first/topologically (every parent precedes its children) and all
 * arrays are freshly allocated.
 */
export function createEntityRig(
  kind: EntityKind,
  options?: CreateEntityRigOptions
): EntityRig {
  const variant: EntityVariant =
    options?.variant ?? (kind === "alex" ? "slim" : "classic");
  const { rigType, parts } = partsForKind(kind, variant);
  return {
    type: rigType,
    parts: parts.map(cloneRigPart),
  };
}

export function cloneEntityRig(rig: EntityRig): EntityRig {
  return {
    type: rig.type,
    parts: rig.parts.map(cloneRigPart),
  };
}
