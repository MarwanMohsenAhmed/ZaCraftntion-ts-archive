// packages/ui/src/editor/inspectorModel.ts
// Pure helpers for frame-dependent inspector text and input values.

import type { EasingMode } from "@minecraft-animation-engine/core";

export function formatSteveModeNote(intFrame: number, existingEasing: EasingMode | null): string {
  return existingEasing !== null
    ? `Editing keyframe @ frame ${intFrame} (${existingEasing})`
    : `Commits kf.set @ frame ${intFrame} (schema stores Steve poses as tracks)`;
}

export function formatCameraModeNote(
  intFrame: number,
  hasKeyframeHere: boolean,
  hasTrackKeyframes: boolean,
): string {
  if (hasKeyframeHere) return `Editing keyframe @ frame ${intFrame}`;
  if (!hasTrackKeyframes) return "Editing Base Default (camera.setDefault)";
  return `Interpolated — edits create KF @ frame ${intFrame}`;
}

export function formatVec3InputValue(value: number): string {
  return String(Number(value.toFixed(3)));
}

export function clampControlValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
