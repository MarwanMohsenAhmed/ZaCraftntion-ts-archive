// packages/ui/src/editor/validation.ts
// Pure client-side validation helpers executed before sending operations to POST /api/ops.

import type { Vec3 } from "@minecraft-animation-engine/core";

export const NAMESPACED_BLOCK_ID_RE = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;

export type ValidationResult = { ok: true } | { ok: false; error: string };
export type Vec3ValidationResult =
  | { ok: true; value: Vec3 }
  | { ok: false; error: string };

/**
 * Validates that a block identifier uses the `namespace:path` format.
 */
export function validateBlockId(blockId: string): ValidationResult {
  const trimmed = blockId.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Block ID must be a non-empty string." };
  }
  if (!NAMESPACED_BLOCK_ID_RE.test(trimmed)) {
    return {
      ok: false,
      error: `Invalid block ID "${blockId}". Expected "namespace:path" using lowercase letters, digits, "_", ".", "-", or "/".`,
    };
  }
  return { ok: true };
}

/**
 * Validates that an array has exactly 3 finite numeric components and narrows it to Vec3.
 */
export function validateVec3(v: readonly number[]): Vec3ValidationResult {
  if (v.length !== 3) {
    return {
      ok: false,
      error: `Expected a 3-element vector, received ${v.length} element(s).`,
    };
  }

  const x = v[0];
  const y = v[1];
  const z = v[2];

  if (
    x === undefined ||
    y === undefined ||
    z === undefined ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return {
      ok: false,
      error: "All vector components must be finite numbers.",
    };
  }

  return { ok: true, value: [x, y, z] };
}

/**
 * Validates camera inputs: finite coordinates, pos != target (distance > 1e-6), and fov in [1, 179].
 */
export function validateCameraInputs(
  pos: Vec3,
  target: Vec3,
  fov: number,
): ValidationResult {
  const posResult = validateVec3(pos);
  if (!posResult.ok) {
    return { ok: false, error: `Invalid camera position: ${posResult.error}` };
  }

  const targetResult = validateVec3(target);
  if (!targetResult.ok) {
    return { ok: false, error: `Invalid camera target: ${targetResult.error}` };
  }

  if (!Number.isFinite(fov)) {
    return { ok: false, error: "Camera FOV must be a finite number." };
  }
  if (fov < 1 || fov > 179) {
    return {
      ok: false,
      error: `Camera FOV must be between 1 and 179 degrees (received ${fov}).`,
    };
  }

  const dx = posResult.value[0] - targetResult.value[0];
  const dy = posResult.value[1] - targetResult.value[1];
  const dz = posResult.value[2] - targetResult.value[2];
  const distance = Math.hypot(dx, dy, dz);

  if (distance <= 1e-6) {
    return {
      ok: false,
      error: "Camera position and target must not coincide (distance must exceed 1e-6).",
    };
  }

  return { ok: true };
}
