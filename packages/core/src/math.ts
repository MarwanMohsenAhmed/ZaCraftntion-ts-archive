import type { Mat4, Vec3 } from "./types.js";

const DEG_TO_RAD = Math.PI / 180;
const EPSILON = 1e-12;
const VERTICAL_DOT_THRESHOLD = 1 - 1e-6;

export interface CameraBasisAndMatrices {
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  usedVerticalFallback: boolean;
  viewMatrix: Mat4;
  worldMatrix: Mat4;
}

export function vec3Clone(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]];
}

export function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vec3Dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vec3Cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function vec3Length(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

export function vec3Normalize(v: Vec3): Vec3 {
  const len = vec3Length(v);
  if (len <= EPSILON || !Number.isFinite(len)) {
    throw new Error("Cannot normalize a zero-length or non-finite vector.");
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function vec3Lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

/**
 * Returns the 4x4 column-major identity matrix.
 * Layout (WebGL / Three.js):
 * - Column 0 (X basis): indices 0..3
 * - Column 1 (Y basis): indices 4..7
 * - Column 2 (Z basis): indices 8..11
 * - Column 3 (translation): indices 12..15
 */
export function mat4Identity(): Mat4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

/**
 * Returns a 4x4 column-major translation matrix for `v`.
 */
export function mat4Translation(v: Vec3): Mat4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    v[0], v[1], v[2], 1,
  ];
}

/**
 * Multiplies two 4x4 column-major matrices (`a * b`).
 */
export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out: Mat4 = [
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
  ];

  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4] as number;
    const b1 = b[col * 4 + 1] as number;
    const b2 = b[col * 4 + 2] as number;
    const b3 = b[col * 4 + 3] as number;

    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }

  return out;
}

/**
 * Builds a 4x4 column-major rotation matrix from Euler angles in degrees
 * using intrinsic Y -> X -> Z order (`Ry * Rx * Rz`), matching Three.js
 * `Euler(rx, ry, rz, 'YXZ')`.
 */
export function mat4FromEulerYXZ(rotDeg: Vec3): Mat4 {
  const rx = rotDeg[0] * DEG_TO_RAD;
  const ry = rotDeg[1] * DEG_TO_RAD;
  const rz = rotDeg[2] * DEG_TO_RAD;

  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  const rxMat: Mat4 = [
    1, 0, 0, 0,
    0, cx, sx, 0,
    0, -sx, cx, 0,
    0, 0, 0, 1,
  ];

  const ryMat: Mat4 = [
    cy, 0, -sy, 0,
    0, 1, 0, 0,
    sy, 0, cy, 0,
    0, 0, 0, 1,
  ];

  const rzMat: Mat4 = [
    cz, sz, 0, 0,
    -sz, cz, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];

  return mat4Multiply(mat4Multiply(ryMat, rxMat), rzMat);
}

/**
 * Transforms a 3D point `p` by a 4x4 column-major matrix `m` (homogeneous w = 1).
 */
export function mat4TransformPoint(m: Mat4, p: Vec3): Vec3 {
  const x = p[0];
  const y = p[1];
  const z = p[2];

  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  const ox = m[0] * x + m[4] * y + m[8] * z + m[12];
  const oy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const oz = m[2] * x + m[6] * y + m[10] * z + m[14];

  if (w !== 1 && Math.abs(w) > EPSILON) {
    return [ox / w, oy / w, oz / w];
  }
  return [ox, oy, oz];
}

/**
 * Computes orthonormal right-handed Y-up camera basis and matrices.
 *
 * Convention (OpenGL / WebGL / Three.js):
 * - Camera looks down local `-Z`, so `zAxis = normalize(pos - target)` and
 *   `forward = normalize(target - pos)`.
 * - Normal case: reference up is `[0, 1, 0]`.
 * - Vertical fallback (`|dot(forward, [0, 1, 0])| > 1 - 1e-6`):
 *   - Looking straight down (`forward[1] < 0`): reference up is `[0, 0, -1]`,
 *     yielding `right = [1, 0, 0]` and `up = [0, 0, -1]`.
 *   - Looking straight up (`forward[1] > 0`): reference up is `[0, 0, 1]`,
 *     yielding `right = [1, 0, 0]` and `up = [0, 0, 1]`.
 * - `viewMatrix` is the exact rigid inverse of `worldMatrix` (`viewMatrix * worldMatrix == I`).
 */
export function computeCameraMatrices(
  pos: Vec3,
  target: Vec3
): CameraBasisAndMatrices {
  const delta = vec3Sub(target, pos);
  if (vec3Length(delta) <= 1e-6) {
    throw new Error(
      `Degenerate camera: pos (${pos.join(", ")}) and target (${target.join(", ")}) must be distinct.`
    );
  }

  const forward = vec3Normalize(delta);
  const zAxis: Vec3 = [-forward[0], -forward[1], -forward[2]];

  const worldUp: Vec3 = [0, 1, 0];
  const usedVerticalFallback =
    Math.abs(vec3Dot(forward, worldUp)) > VERTICAL_DOT_THRESHOLD;
  const refUp: Vec3 = usedVerticalFallback
    ? forward[1] < 0
      ? [0, 0, -1]
      : [0, 0, 1]
    : worldUp;

  const right = vec3Normalize(vec3Cross(refUp, zAxis));
  const up = vec3Normalize(vec3Cross(zAxis, right));

  const worldMatrix: Mat4 = [
    right[0], right[1], right[2], 0,
    up[0], up[1], up[2], 0,
    zAxis[0], zAxis[1], zAxis[2], 0,
    pos[0], pos[1], pos[2], 1,
  ];

  const viewMatrix: Mat4 = [
    right[0], up[0], zAxis[0], 0,
    right[1], up[1], zAxis[1], 0,
    right[2], up[2], zAxis[2], 0,
    -vec3Dot(right, pos), -vec3Dot(up, pos), -vec3Dot(zAxis, pos), 1,
  ];

  return {
    forward,
    right,
    up,
    usedVerticalFallback,
    viewMatrix,
    worldMatrix,
  };
}
