import type { EasingMode } from "./types.js";

/**
 * Evaluates a normalized easing curve for `t` clamped to `[0, 1]`.
 *
 * Curves:
 * - `step`: holds `0` on `[0, 1)`, jumps to `1` at `t === 1`.
 * - `linear`: `t`
 * - `easeIn`: standard cubic `t^3`
 * - `easeOut`: standard cubic `1 - (1 - t)^3`
 * - `easeInOut`: standard cubic piecewise
 *   `t < 0.5 ? 4 * t^3 : 1 - (-2 * t + 2)^3 / 2`
 */
export function applyEasing(mode: EasingMode, t: number): number {
  const x = !Number.isFinite(t) ? (t > 0 ? 1 : 0) : t <= 0 ? 0 : t >= 1 ? 1 : t;

  switch (mode) {
    case "step":
      return x < 1 ? 0 : 1;
    case "linear":
      return x;
    case "easeIn":
      return x * x * x;
    case "easeOut": {
      const inv = 1 - x;
      return 1 - inv * inv * inv;
    }
    case "easeInOut":
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
}
