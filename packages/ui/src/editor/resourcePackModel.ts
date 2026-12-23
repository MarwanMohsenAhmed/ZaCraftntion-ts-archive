// Pure UI model helpers for the resource/texture pack controls.

export interface ResourcePackOption {
  value: string;
  label: string;
}

export const DEFAULT_RESOURCE_PACK_VALUE = "default";

export const RESOURCE_PACK_OPTIONS: readonly ResourcePackOption[] = [
  { value: "default", label: "Default Minecraft Style" },
  { value: "faithful32", label: "Faithful 32×" },
  { value: "barebones", label: "Bare Bones / Plastic" },
  { value: "medieval", label: "Medieval / Rustic" },
  { value: "retro_alpha", label: "Retro Alpha" },
];

export function getResourcePackOptions(): readonly ResourcePackOption[] {
  return RESOURCE_PACK_OPTIONS;
}

export function customResourcePackValue(name: string): string {
  return `custom:${name}`;
}

export interface ResourcePackSummary {
  tileSize: number;
  matchedTiles: number;
  animationCount: number;
}

export function formatResourcePackSuccess(
  source: string,
  tileSize: number,
  matchedTiles: number,
  animationCount: number,
): string {
  const animated =
    animationCount > 0
      ? `, ${animationCount} animated`
      : "";
  return `${source} — ${tileSize}px tiles, ${matchedTiles} matched${animated}`;
}

export function formatResourcePackInfo(
  sourceLabel: string,
  info: ResourcePackSummary,
): string {
  return formatResourcePackSuccess(
    sourceLabel,
    info.tileSize,
    info.matchedTiles,
    info.animationCount,
  );
}
