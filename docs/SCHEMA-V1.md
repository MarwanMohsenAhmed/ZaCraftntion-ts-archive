# Scene Schema v1 Specification (Frozen)

This document defines the frozen `schemaVersion: 1` contract for `minecraft-animation-engine`, matching the exact runtime behavior of `@minecraft-animation-engine/core` (`packages/core/src/`).

## 1. Conventions & Coordinate System

- **Coordinate system:** Right-handed, Y-up (`"right-handed-y-up"`).
- **Scale:** `1.0` world unit = `1` block = `1` meter (`16` Minecraft pixels).
- **Rotation order:** Intrinsic `YXZ` (`Ry * Rx * Rz`), Euler angles in **degrees**, matching Three.js `Euler(rx, ry, rz, 'YXZ')`.
- **Matrices:** 4x4 column-major (`Mat4 = number[16]`). Columns 0–2 are X/Y/Z basis vectors; translation is at indices `12, 13, 14`.
- **Camera basis:** OpenGL/WebGL convention; camera looks down local `-Z` (`forward = normalize(target - pos)`, `zAxis = -forward`). When `|dot(forward, [0, 1, 0])| > 1 - 1e-6`, `computeCameraMatrices` sets `usedVerticalFallback = true` and uses reference up `[0, 0, -1]` (looking down) or `[0, 0, 1]` (looking up).
- **Timing:** Safe-integer keyframe indices (`frame`, `Number.isSafeInteger`, `|n| <= 9007199254740991`) with fixed safe positive integer `fps`. `timeSeconds = frame / meta.fps`. `evaluateScene(scene, frame)` also accepts finite fractional frames for smooth scrubbing.
- **Safe integers:** Every integer field and integer operation input (`fps`, `durationFrames`, block coordinates, `paletteIndex`, keyframe `frame`, `world.meta.originOffset`) must satisfy `Number.isSafeInteger` (`|n| <= 9007199254740991`). Values outside this range are rejected by `validateScene()` and by `applyOp()` operation validation. Error message text historically refers to "finite integers", but the underlying check is `Number.isSafeInteger`.

## 2. Top-Level `Scene` Structure

| Field | Type | Required | Constraints |
| --- | --- | --- | --- |
| `schemaVersion` | `1` | Yes | Strictly `=== 1`. Any other value emits `{ path: "schemaVersion", message: "must be 1" }`. |
| `meta` | `SceneMeta` | Yes | Plain object. |
| `world` | `SceneWorld` | Yes | Plain object. |
| `rig` | `SceneRig` | Yes | Plain object. |
| `camera` | `CameraDefaults` | Yes | Plain object. |
| `tracks` | `KeyframeTrack[]` | Yes | Array. |

### 2.1 `meta` (`SceneMeta`)

| Field | Type | Required | Constraints |
| --- | --- | --- | --- |
| `fps` | `number` | Yes | Safe positive integer (`Number.isSafeInteger`, `> 0`). Default helper: `30`. |
| `durationFrames` | `number` | Yes | Safe positive integer (`Number.isSafeInteger`, `> 0`). Default helper: `300`. |
| `coordSystem` | `"right-handed-y-up"` | Yes | Exact string. |
| `rotationOrder` | `"YXZ"` | Yes | Exact string. |

### 2.2 `world` (`SceneWorld`)

| Field | Type | Required | Constraints |
| --- | --- | --- | --- |
| `meta` | `WorldMeta` | Yes | `{ source: "manual", originOffset: [int, int, int] }` (safe integers). `originOffset` is **reserved/frozen v1 metadata**: validated and preserved through `validateScene`/`applyOp`/`cloneScene`, with no runtime transform semantics (evaluation does not apply it). |
| `palette` | `PaletteEntry[]` | Yes | Non-empty array. `palette[0].id` **must** be `"minecraft:air"`. |
| `storage` | `WorldStorageSparse` | Yes | `{ kind: "sparse", blocks: SparseBlock[] }`. |

**`PaletteEntry`:**
- `id` (`string`, required): Must match `/^[a-z0-9_.-]+:[a-z0-9_./-]+$/`.
- `props` (`Record<string, string>`, optional): If present, must be a plain object whose own property values are all strings. Supported end-to-end: CLI `block set/fill --props '<json>'`, the UI custom block props form, and deterministic props-aware renderer tint/picking/selection (distinct `(id, props)` pairs are distinct palette entries).
- **Uniqueness:** Deduplicated via canonical key `getPaletteEntryKey(id, props)` where keys are sorted and omitted `props` is equivalent to `{}`.

**`SparseBlock`:**
- 4-element tuple `[x, y, z, paletteIndex]`.
- `x`, `y`, `z`: safe signed integers (`Number.isSafeInteger`, `|n| <= 9007199254740991`; unique across all blocks).
- `paletteIndex`: safe integer in `[1, palette.length - 1]`. Index `0` (`minecraft:air`) is forbidden in sparse storage.

### 2.3 `camera` (`CameraDefaults`)

| Field | Type | Required | Constraints |
| --- | --- | --- | --- |
| `pos` | `Vec3` | Yes | Finite `[x, y, z]`. Default helper: `[3, 2.5, 4]`. |
| `target` | `Vec3` | Yes | Finite `[x, y, z]`. Default helper: `[0, 1, 0]`. |
| `fov` | `number` | Yes | Finite number in `[1, 179]` (`MIN_FOV = 1`, `MAX_FOV = 179`). Default helper: `50`. |

- **Non-degenerate invariant:** `Math.hypot(target - pos) > 1e-6` (`CAMERA_MIN_DISTANCE`).

## 3. Canonical `steve_v1` Rig

- `rig.type` must be `"steve_v1"`.
- `rig.parts` must contain **exactly 7 parts** in this exact topological order, with exact `===` equality on `id`, `parentId`, `size`, `pivot`, and `meshOffset`:

| Index | `id` | `parentId` | `size` | `pivot` (parent space) | `meshOffset` (local space) |
| --- | --- | --- | --- | --- | --- |
| 0 | `root` | `null` | `[0, 0, 0]` | `[0, 0.75, 0]` | `[0, 0, 0]` |
| 1 | `torso` | `root` | `[0.5, 0.75, 0.25]` | `[0, 0, 0]` | `[0, 0.375, 0]` |
| 2 | `head` | `torso` | `[0.5, 0.5, 0.5]` | `[0, 0.75, 0]` | `[0, 0.25, 0]` |
| 3 | `leftArm` | `torso` | `[0.25, 0.75, 0.25]` | `[0.375, 0.625, 0]` | `[0, -0.25, 0]` |
| 4 | `rightArm` | `torso` | `[0.25, 0.75, 0.25]` | `[-0.375, 0.625, 0]` | `[0, -0.25, 0]` |
| 5 | `leftLeg` | `root` | `[0.25, 0.75, 0.25]` | `[0.125, 0, 0]` | `[0, -0.375, 0]` |
| 6 | `rightLeg` | `root` | `[0.25, 0.75, 0.25]` | `[-0.125, 0, 0]` | `[0, -0.375, 0]` |

Rest pose: feet at `y = 0`, facing `+Z`, top of head at `y = 2.0`, virtual `root` at pelvis/hips `y = 0.75`.

## 4. Tracks, Keyframes & Easing

### 4.1 Canonical `TrackTargetPath` (11 total)

| `targetPath` | `valueType` | Value Constraints | Fallback when no keyframes |
| --- | --- | --- | --- |
| `steve.root.pos` | `"vec3"` | Finite `Vec3` (offset added to `root.pivot`) | `[0, 0, 0]` |
| `steve.root.rot` | `"vec3"` | Finite `Vec3` (degrees, `YXZ`) | `[0, 0, 0]` |
| `steve.torso.rot` | `"vec3"` | Finite `Vec3` (degrees, `YXZ`) | `[0, 0, 0]` |
| `steve.head.rot` | `"vec3"` | Finite `Vec3` (degrees, `YXZ`) | `[0, 0, 0]` |
| `steve.leftArm.rot` | `"vec3"` | Finite `Vec3` (degrees, `YXZ`) | `[0, 0, 0]` |
| `steve.rightArm.rot` | `"vec3"` | Finite `Vec3` (degrees, `YXZ`) | `[0, 0, 0]` |
| `steve.leftLeg.rot` | `"vec3"` | Finite `Vec3` (degrees, `YXZ`) | `[0, 0, 0]` |
| `steve.rightLeg.rot` | `"vec3"` | Finite `Vec3` (degrees, `YXZ`) | `[0, 0, 0]` |
| `camera.pos` | `"vec3"` | Finite `Vec3` | `scene.camera.pos` |
| `camera.target` | `"vec3"` | Finite `Vec3` | `scene.camera.target` |
| `camera.fov` | `"number"` | Finite number in `[1, 179]` | `scene.camera.fov` |

- Each `targetPath` may appear **at most once** in `tracks`.
- Each track's `keyframes` must have safe integer `frame` (`Number.isSafeInteger`) in `[0, meta.durationFrames]`, strictly ascending and unique.
- **Sampling:** Clamped before first keyframe and after last keyframe (or if only 1 keyframe). Between consecutive keyframes `k0` and `k1`, interpolation uses `k0.easing` on `u = (frame - k0.frame) / (k1.frame - k0.frame)`.

### 4.2 Easing Modes (`applyEasing`)

With `x` clamped to `[0, 1]` (non-finite `t > 0 -> 1`, else `0`):
- `"step"`: `x < 1 ? 0 : 1`
- `"linear"`: `x`
- `"easeIn"`: `x^3`
- `"easeOut"`: `1 - (1 - x)^3`
- `"easeInOut"`: `x < 0.5 ? 4 * x^3 : 1 - (-2 * x + 2)^3 / 2`

## 5. Operations (`applyOp` — 8 types)

All mutations are pure and immutable (`applyOp` validates input, deep-clones via `cloneScene`, applies, and validates output):

1. `meta.set`: `{ type: "meta.set", fps?, durationFrames? }` — refuses reducing `durationFrames` below any existing keyframe frame.
2. `block.set`: `{ type: "block.set", pos, blockId, props? }` — `"minecraft:air"` removes the block at `pos`.
3. `block.remove`: `{ type: "block.remove", pos }` — idempotent removal.
4. `block.fill`: `{ type: "block.fill", from, to, blockId, props? }` — inclusive AABB; rejects volume `> MAX_FILL_BLOCKS (65,536)`; `"minecraft:air"` clears region.
5. `kf.set`: `{ type: "kf.set", targetPath, frame, value, easing? }` — default `easing` is `"linear"`; creates track if missing, replaces same-frame keyframe, keeps sorted ascending.
6. `kf.remove`: `{ type: "kf.remove", targetPath, frame }` — removes keyframe; removes empty track when last keyframe is deleted.
7. `camera.setDefault`: `{ type: "camera.setDefault", pos?, target?, fov? }` — checks `dist > 1e-6` and `fov` in `[1, 179]`.
8. `batch`: `{ type: "batch", ops: NonBatchOperation[] }` — strictly atomic; nested `batch` ops are forbidden at runtime.

## 6. Validation Limits & Compatibility Rules

| Rule | Exact Runtime Behavior |
| --- | --- |
| `schemaVersion !== 1` | Emits `{ path: "schemaVersion", message: "must be 1" }` and continues validating remaining sections. Never throws. |
| Missing required fields | Rejected with field-level `ValidationIssue` entries. |
| Extra / unknown fields | **Accepted by `validateScene()`** on `root`, `meta`, `world`, `world.meta`, `world.palette[i]`, `world.storage`, `rig`, `rig.parts[i]`, `camera`, `tracks[i]`, and `tracks[i].keyframes[j]`. **Stripped by `cloneScene()`** during `applyOp()`. |
| Block / track / keyframe count caps | No hard limit in `validateScene()`; `block.fill` caps single-operation volume at `65,536`. |
| Integer fields / op inputs | Must satisfy `Number.isSafeInteger` (`|n| <= 9007199254740991`): `fps`, `durationFrames`, block coordinates, `paletteIndex`, keyframe `frame`, `world.meta.originOffset`, and `meta.set`/`block`/`kf` op integer inputs. `block.fill` also rejects volume `> 65,536`. |
| `world.meta.originOffset` | Reserved/frozen v1 metadata: validated as a safe-integer `[x, y, z]` triple and preserved by round-trip/operations; no runtime transform effect. |
| Palette props | Arbitrary string-to-string key/value pairs permitted; authored via CLI `--props` or UI custom props form; renderer tint and picking discriminate palette entries by `(id, props)` deterministically. |
| Compatibility policy | `schemaVersion: 1` is frozen. Breaking changes (renaming fields, changing rig geometry/order, changing rotation order or units, removing tracks/easings) require `schemaVersion: 2`. Valid v1 scenes remain compatible except that integers outside the safe range (previously accepted) are now rejected. |

## 7. Minimal Valid & Invalid JSON Examples

### Valid Minimal Scene
```json
{
  "schemaVersion": 1,
  "meta": {
    "fps": 30,
    "durationFrames": 60,
    "coordSystem": "right-handed-y-up",
    "rotationOrder": "YXZ"
  },
  "world": {
    "meta": { "source": "manual", "originOffset": [0, 0, 0] },
    "palette": [{ "id": "minecraft:air" }],
    "storage": { "kind": "sparse", "blocks": [] }
  },
  "rig": {
    "type": "steve_v1",
    "parts": [
      { "id": "root", "parentId": null, "size": [0, 0, 0], "pivot": [0, 0.75, 0], "meshOffset": [0, 0, 0] },
      { "id": "torso", "parentId": "root", "size": [0.5, 0.75, 0.25], "pivot": [0, 0, 0], "meshOffset": [0, 0.375, 0] },
      { "id": "head", "parentId": "torso", "size": [0.5, 0.5, 0.5], "pivot": [0, 0.75, 0], "meshOffset": [0, 0.25, 0] },
      { "id": "leftArm", "parentId": "torso", "size": [0.25, 0.75, 0.25], "pivot": [0.375, 0.625, 0], "meshOffset": [0, -0.25, 0] },
      { "id": "rightArm", "parentId": "torso", "size": [0.25, 0.75, 0.25], "pivot": [-0.375, 0.625, 0], "meshOffset": [0, -0.25, 0] },
      { "id": "leftLeg", "parentId": "root", "size": [0.25, 0.75, 0.25], "pivot": [0.125, 0, 0], "meshOffset": [0, -0.375, 0] },
      { "id": "rightLeg", "parentId": "root", "size": [0.25, 0.75, 0.25], "pivot": [-0.125, 0, 0], "meshOffset": [0, -0.375, 0] }
    ]
  },
  "camera": { "pos": [3, 2.5, 4], "target": [0, 1, 0], "fov": 50 },
  "tracks": []
}
```

### Invalid Examples
- **Unsupported `schemaVersion`:** `"schemaVersion": 2` -> `{ path: "schemaVersion", message: "must be 1" }`.
- **Missing required field:** omit `meta.fps` -> `{ path: "meta.fps", message: "must be a finite positive integer" }` (validator message wording; the check is `Number.isSafeInteger`).
- **Air block in sparse storage:** `[0, 0, 0, 0]` -> `{ path: "world.storage.blocks[0][3]", message: "paletteIndex 0 (minecraft:air) is not allowed in sparse blocks" }`.
- **Degenerate camera:** `"pos": [1, 1, 1], "target": [1, 1, 1]` -> `{ path: "camera", message: "camera.pos and camera.target must be distinct (distance > 1e-6)" }`.
- **Invalid FOV:** `"fov": 180` -> `{ path: "camera.fov", message: "must be a finite number in [1, 179]" }`.
- **Unsorted/duplicate keyframes:** frames `[10, 10]` -> `{ path: "tracks[0].keyframes[1].frame", message: "keyframes must be strictly sorted ascending with unique frames (got 10 after 10)" }`.
