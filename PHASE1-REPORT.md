# Phase 1 Engineering Report — `packages/core`

## 1. Subagent Orchestration & Integration Summary

Phase 1 was executed in parallel across **3 actual subagents**, followed by direct integration, conflict resolution, and live verification by the Main Agent:

1. **Subagent 1 (`Schema & Validator Architect`):** Designed `types.ts`, `rig.ts`, `scene.ts`, and `validate.ts` (v1 schema types, canonical `steve_v1` rig hierarchy and dimensions, deep cloning, and strict untrusted-input validation).
2. **Subagent 2 (`Operations & Math Engineer`):** Designed `easing.ts`, `math.ts`, `operations.ts`, and `evaluate.ts` (normalized easing curves, column-major `Mat4` math, intrinsic `YXZ` Euler rotation, right-handed Look-At camera with vertical fallback, immutable `applyOp` + atomic `batch`, and deterministic `evaluateScene`).
3. **Subagent 3 (`Adversarial QA & Test Engineer`):** Designed the adversarial Vitest suite (`core.test.ts`) covering all operations, immutability, batch atomicity, left-keyframe easing, shoulder-pivot vs mesh-center rotation, hierarchy propagation, vertical camera degeneracy, and malformed validator inputs.

### Main Agent Conflict Resolution & Fixes

During integration, the Main Agent audited and reconciled the following cross-subagent discrepancies before running verification:
- **Operation discriminator & shape alignment:** Subagent 1 initially used `op: "meta.set"` and flat `x, y, z, id` fields, whereas Subagent 2 used `type: "meta.set"` and `pos: [x, y, z], blockId`. Unified on `type` + `pos` + `blockId` across `types.ts`, `operations.ts`, and tests.
- **Nested world structure alignment:** Subagent 2's initial `operations.ts` targeted flattened `scene.palette` / `scene.blocks`; updated to match the locked v1 schema (`scene.world.palette` and `scene.world.storage.blocks` with `[x, y, z, paletteIndex]` tuples and `KeyframeTrack.valueType`).
- **Default scene factory & defaults:** Standardized on `createDefaultScene` with `DEFAULT_FPS = 30`, `DEFAULT_DURATION_FRAMES = 300`, and deeply frozen `STEVE_V1_RIG` / `STEVE_V1_PARTS`.
- **Test contract alignment & Node 18 compatibility:** Aligned Subagent 3's track paths (`steve.<part>.rot`, `steve.root.pos`) and schema fields (`scene.meta.*`, `scene.world.*`), and added `tests/boundaries.test.ts` using `fileURLToPath` for Node 18+ compatibility.

## 2. File Tree

```text
minecraft-animation-engine/
├── package.json
├── package-lock.json
├── tsconfig.base.json
├── README.md
├── PHASE1-REPORT.md
├── docs/
│   └── V1-SPEC.md
└── packages/
    └── core/
        ├── package.json
        ├── tsconfig.json
        ├── vitest.config.ts
        ├── src/
        │   ├── index.ts
        │   ├── types.ts
        │   ├── rig.ts
        │   ├── scene.ts
        │   ├── validate.ts
        │   ├── easing.ts
        │   ├── math.ts
        │   ├── operations.ts
        │   └── evaluate.ts
        └── tests/
            ├── core.test.ts
            └── boundaries.test.ts
```

## 3. Public API (`packages/core/src/index.ts`)

- **Scene & Rig:** `createDefaultScene`, `cloneScene`, `STEVE_V1_RIG`, `STEVE_V1_PARTS`, `cloneSteveV1Parts`, `createSteveV1Rig`, `getSteveV1Part`, `canonicalizeBlockProps`, `getPaletteEntryKey`, and default constants (`DEFAULT_FPS`, `DEFAULT_DURATION_FRAMES`, `DEFAULT_ORIGIN_OFFSET`, `DEFAULT_CAMERA_POS`, `DEFAULT_CAMERA_TARGET`, `DEFAULT_CAMERA_FOV`).
- **Validation:** `validateScene`, `isValidNamespacedBlockId`, `getExpectedValueType`, `CAMERA_MIN_DISTANCE`, `MIN_FOV`, `MAX_FOV`.
- **Operations:** `applyOp`, `MAX_FILL_BLOCKS`.
- **Evaluation & Easing:** `evaluateScene`, `applyEasing`.
- **Math:** `mat4Identity`, `mat4Translation`, `mat4FromEulerYXZ`, `mat4Multiply`, `mat4TransformPoint`, `computeCameraMatrices`, and `vec3*` helpers.
- **Types & Constants:** `Scene`, `Operation`, `NonBatchOperation`, `BatchOp`, `ApplyOpResult`, `ValidationResult`, `ValidationIssue`, `EvaluatedScene`, `EvaluatedPart`, `EvaluatedCamera`, `Mat4`, `Vec3`, `EasingMode`, `RigPartId`, `TrackTargetPath`, `EASING_MODES`, `RIG_PART_IDS`, `TRACK_TARGET_PATHS`, `VEC3_TRACK_TARGET_PATHS`.

## 4. Implementation Decisions & Conventions

- **Dev tooling choice:** `typescript@^5.6.3` (strict ESM + declarations, `"lib": ["ES2022"]` to statically forbid DOM APIs in `src/`) and `vitest@^2.1.8` (fast native ESM TypeScript runner compatible with Node 18.20.4). Zero runtime dependencies in `packages/core`.
- **Coordinate & Steve v1 convention:** Right-handed Y-up, `16px = 1.0 unit = 1 block`. Steve stands with feet at `y = 0`, facing `+Z`, head top at `y = 2.0`. `root` pivot sits at pelvis `[0, 0.75, 0]`; `torso` extends `[0.75..1.50]`; `head` pivot at neck `[0, 0.75, 0]` (world `y = 1.50`); `leftArm`/`rightArm` pivots at shoulders `[±0.375, 0.625, 0]` (world `y = 1.375`) with `meshOffset [0, -0.25, 0]` so arm rotations swing around the shoulder joint rather than the arm center.
- **Matrix layout & Euler order:** Column-major `Mat4` (`number[16]`, translation at indices `12, 13, 14`) matching WebGL/Three.js. Intrinsic `YXZ` rotation order (`Ry * Rx * Rz`) with Euler angles in degrees.
- **Camera vertical fallback:** When `|dot(forward, [0, 1, 0])| > 1 - 1e-6`, `computeCameraMatrices` sets `usedVerticalFallback = true` and selects reference up `[0, 0, -1]` (looking straight down) or `[0, 0, 1]` (looking straight up), preserving an orthonormal right-handed basis (`right = [1, 0, 0]`) and exact `viewMatrix * worldMatrix = I`.
- **Idempotent removals:** `block.remove` on an absent coordinate and `kf.remove` on an absent track/frame succeed as idempotent no-ops. Removing the last keyframe of a track removes the empty track. Deleting blocks or setting `"minecraft:air"` never reorders `world.palette`.
- **`block.fill` volume guard:** `MAX_FILL_BLOCKS = 65_536` (inclusive AABB volume) prevents accidental memory exhaustion from mistyped coordinates while remaining generous for v1 miniature scenes.
- **FOV bounds & degenerate camera:** Vertical FOV is constrained to `[1, 179]` degrees. `camera.pos` and `camera.target` must remain separated by `> 1e-6` (`CAMERA_MIN_DISTANCE`). If interpolated camera tracks cross at an intermediate frame so `pos` coincides with `target`, `evaluateScene` throws a descriptive error rather than returning `NaN`.
- **Easing curves:** `step` holds `0` on `[0, 1)` and jumps to `1` at `1`; `easeIn` = `t^3`, `easeOut` = `1 - (1 - t)^3`, `easeInOut` = standard cubic piecewise.

## 5. Verification Commands & Real Results

Executed on Node `v18.20.4`, npm `9.2.0`:

- `npm install --no-audit --no-fund`: `added 46 packages in 7s` (exit code `0`).
- `npm run typecheck` (`tsc --noEmit`): passed with 0 errors (exit code `0`).
- `npm run build` (`tsc -p tsconfig.json`): passed with 0 errors, emitted ESM `.js` and `.d.ts` files into `packages/core/dist/` (exit code `0`).
- `npm run test` (`vitest run`):
  - `tests/core.test.ts`: **35 passed**
  - `tests/boundaries.test.ts`: **2 passed**
  - Total: **2 test files passed (2), 37 tests passed (37)** in `975ms` (exit code `0`).
- **Boundary audit:** Automated test (`boundaries.test.ts`) + compiler `"lib": ["ES2022"]` verified zero runtime dependencies in `packages/core/package.json` and zero imports/references to `three`, `fs`, `node:*`, or DOM APIs inside `packages/core/src/`.

## 6. Phase Boundaries & Remaining Risks / Gaps

- **Strictly in Phase 1:** Only `packages/core` and its unit/boundary tests exist. No CLI, no GUI, no `renderer-three`, no Three.js, and no Git/GitHub publishing.
- **Honest remaining risks/gaps for later phases:**
  1. **Crossing camera tracks at intermediate frames:** Valid `camera.pos` and `camera.target` keyframes can still intersect at an intermediate fractional frame `t`; currently `evaluateScene` throws on that frame. Phase 3/4 UI should catch and display a non-fatal viewport warning if a user scrubs onto a degenerate crossing frame.
  2. **Linear block lookup in `applyOp`:** `block.set` and `block.remove` use linear scan over `world.storage.blocks` (fine for v1 miniature worlds of a few thousand blocks; `block.fill` already uses a temporary `Map` index). For v2 full Minecraft worlds, chunked storage will replace sparse scan.
  3. **Unused palette entry retention:** By locked spec, removing blocks never reorders `world.palette`, meaning orphaned palette entries can accumulate over long editing sessions. A future optional `palette.compact` maintenance operation can be added in Phase 2+ if needed without changing the schema.
  4. **Zip delivery metadata:** Zip byte size and SHA-256 checksum are reported in the final delivery message alongside the downloadable archive.
