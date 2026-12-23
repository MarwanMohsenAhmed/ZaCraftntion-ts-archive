// packages/ui/src/editor/evaluatedTargets.ts
// Pure helper for reading a track target's current value in keyframe space.

import {
  evaluateValidatedScene,
  type RigPartId,
  type Scene,
  type TrackTargetPath,
  type Vec3,
} from "@minecraft-animation-engine/core";

/**
 * Returns the value of `targetPath` at `frame` in the same representation used by
 * `kf.set`:
 * - `steve.root.pos` is an offset added to the canonical root pivot `[0, 0.75, 0]`,
 *   so the pivot is subtracted back out (writing the displayed value back must not
 *   shift Steve).
 * - Rotations are local Euler degrees.
 * - Camera targets use the evaluated value, falling back to scene defaults if the
 *   scene cannot be evaluated at this frame.
 */
export function getEvaluatedValueForTarget(
  scene: Scene,
  targetPath: TrackTargetPath,
  frame: number,
): Vec3 | number {
  try {
    // UI scenes always come from validated server payloads or applyOp results.
    const evaluated = evaluateValidatedScene(scene, frame);
    if (targetPath === "camera.pos") return [...evaluated.camera.pos];
    if (targetPath === "camera.target") return [...evaluated.camera.target];
    if (targetPath === "camera.fov") return evaluated.camera.fov;
    if (targetPath === "steve.root.pos") {
      const root = evaluated.rig.root;
      return [
        root.localPosition[0] - root.pivot[0],
        root.localPosition[1] - root.pivot[1],
        root.localPosition[2] - root.pivot[2],
      ];
    }
    const partId = targetPath.split(".")[1] as RigPartId;
    return [...evaluated.rig[partId].localRotationDeg];
  } catch {
    if (targetPath === "camera.fov") return scene.camera.fov;
    if (targetPath === "camera.pos") return [...scene.camera.pos];
    if (targetPath === "camera.target") return [...scene.camera.target];
    return [0, 0, 0];
  }
}
