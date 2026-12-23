# Schema v2 — Multi-Entity Scenes (`schemaVersion: 2`)

Status: **implemented in `packages/core` and `packages/cli`** (parity phase 3). `schemaVersion 1` remains frozen and unchanged (see `docs/SCHEMA-V1.md`). Schema v2 is additive: it replaces the single `steve_v1` rig with a list of entities while keeping the same world, camera, coordinate, timing and validation conventions.

> **Renderer/UI scope note:** The browser renderer (`packages/renderer-three`) and editor (`packages/ui`) currently consume **schemaVersion 1 scenes only**. Mobs and capes appear in the browser as client-side companion previews (`setCompanion`), not as serialized v2 entities. Schema v2 is validated/evaluated in core and authored/inspected via the CLI.

## 1. Top-Level Structure (`SceneV2`)

```json
{
  "schemaVersion": 2,
  "meta": { "fps": 24, "durationFrames": 120, "coordSystem": "right-handed-y-up", "rotationOrder": "YXZ" },
  "world": {
    "meta": { "source": "manual", "originOffset": [0, 0, 0] },
    "palette": [{ "id": "minecraft:air" }, { "id": "minecraft:stone" }],
    "storage": { "kind": "sparse", "blocks": [[0, 0, 0, 1]] }
  },
  "camera": { "pos": [6, 5, 10], "target": [0, 1, 0], "fov": 60 },
  "entities": [ /* EntityDef[] */ ],
  "tracks": [ /* top-level camera EntityTrack[] */ ]
}
```

| Field | Type | Rules |
| --- | --- | --- |
| `schemaVersion` | `2` | Must be exactly `2`. |
| `meta` | `SceneMeta` | `fps` and `durationFrames` positive safe integers; `coordSystem: "right-handed-y-up"`; `rotationOrder: "YXZ"`. |
| `world` | `SceneWorld` | Same as v1: non-empty `palette` with index `0` = `"minecraft:air"`, namespaced ids, optional string-to-string `props`, unique `(id, props)` keys; sparse blocks `[x, y, z, paletteIndex]` with safe-integer coordinates, unique coords, `paletteIndex` in `[1, palette.length - 1]`; `world.meta.originOffset` is a safe-integer Vec3 (no runtime transform). |
| `camera` | `CameraDefaults` | Finite Vec3 `pos`/`target` with distance `> 1e-6`; `fov` in `[1, 179]`. |
| `entities` | `EntityDef[]` | Non-empty array; unique entity ids. |
| `tracks` | `EntityTrack[]` | Top-level tracks only support `camera.pos`, `camera.target` (vec3) and `camera.fov` (number); at most one track per `targetPath`. |

## 2. `EntityDef`

```ts
interface EntityDef {
  id: string;                 // /^[A-Za-z][A-Za-z0-9_-]*$/, unique among entities
  kind: EntityKind;           // steve | alex | creeper | villager | enderman | spider | pig | cow | chicken
  position: Vec3;             // finite world-space base position (blocks)
  rotationDeg: Vec3;          // finite YXZ Euler degrees applied to the root
  rig: EntityRig;             // explicit rig (see §3)
  tracks: EntityTrack[];      // entity tracks prefixed with `entities.<id>.`
  skin?: EntitySkinPreset;    // steve | alex | zombie | skeleton | creeper
  heldItem?: string;          // non-empty string (e.g. "minecraft:diamond_sword")
  expression?: string;        // non-empty string (e.g. "angry")
  cape?: EntityCape;          // none | cape | elytra
  variant?: EntityVariant;    // classic | slim
}
```

- **Allowed kinds:** `steve`, `alex`, `creeper`, `villager`, `enderman`, `spider`, `pig`, `cow`, `chicken`.
- **Optional presentation fields** are validated for type/domain but do not affect core evaluation (they are carried for renderer/CLI consumers). Unknown extra fields are ignored by validation, matching v1 behavior.
- **`createEntityRig(kind, { variant })`** produces the standard rig for a kind. `alex` defaults to `variant: "slim"` (arm width `0.1875`); other kinds default to `classic` (arm width `0.25`).

## 3. Entity Rig (`EntityRig`)

```ts
type EntityRigType = "steve_v1" | "mob_v1" | "custom_v1";

interface EntityRigPart {
  id: string;             // non-empty, unique within the rig
  parentId: string | null;
  size: Vec3;             // full box extents
  pivot: Vec3;            // pivot offset in parent-local space
  meshOffset: Vec3;       // box-center offset from the pivot
}

interface EntityRig {
  type: EntityRigType;
  parts: EntityRigPart[];  // non-empty, root-first topological order
}
```

Part order rules:
1. `parts[0]` must have `id: "root"` and `parentId: null`.
2. Every later part must have a non-empty `parentId` that references a part **appearing earlier** in the array (no cycles, no forward references).
3. Part ids must be unique and non-empty; `size`, `pivot` and `meshOffset` must be finite Vec3s.

**Standard rigs (`createEntityRig`):**

| Kind | Rig type | Parts |
| --- | --- | --- |
| `steve`, `alex` | `steve_v1` | `root`, `torso`, `head`, `leftArm`, `rightArm`, `leftLeg`, `rightLeg` |
| `creeper` | `mob_v1` | `root`, `body`, `head`, `frontLeft`, `frontRight`, `backLeft`, `backRight` |
| `villager` | `mob_v1` | `root`, `body`, `head`, `nose`, `leftArm`, `rightArm`, `leftLeg`, `rightLeg` |
| `enderman` | `mob_v1` | `root`, `body`, `head`, `leftArm`, `rightArm`, `leftLeg`, `rightLeg` |
| `spider` | `mob_v1` | `root`, `body`, `head`, `frontLeft/Right`, `midFrontLeft/Right`, `midBackLeft/Right`, `backLeft/Right` (8 legs) |
| `pig` | `mob_v1` | `root`, `body`, `head`, `snout`, `frontLeft`, `frontRight`, `backLeft`, `backRight` |
| `cow` | `mob_v1` | `root`, `body`, `head`, `leftHorn`, `rightHorn`, `frontLeft`, `frontRight`, `backLeft`, `backRight` |
| `chicken` | `mob_v1` | `root`, `body`, `head`, `beak`, `leftWing`, `rightWing`, `leftLeg`, `rightLeg` |

`custom_v1` is accepted for arbitrary part layouts as long as the ordering/parent rules above hold.

## 4. Tracks

```ts
interface EntityTrack {
  targetPath: string;
  valueType: "vec3" | "number";
  keyframes: Array<{ frame: number; value: Vec3 | number; easing: EasingMode }>;
}
```

Supported target paths:

| Scope | `targetPath` | `valueType` |
| --- | --- | --- |
| Top-level `tracks` | `camera.pos`, `camera.target` | `"vec3"` |
| Top-level `tracks` | `camera.fov` | `"number"` |
| Entity `tracks` | `entities.<id>.root.pos` | `"vec3"` |
| Entity `tracks` | `entities.<id>.root.rot` | `"vec3"` |
| Entity `tracks` | `entities.<id>.<partId>.rot` (any rig part, including `root`) | `"vec3"` |

- Only `root` supports a **`.pos`** track. Every rig part supports **`.rot`**.
- Entity track paths must be prefixed with the owning entity's id; duplicate `targetPath`s within one entity (or within top-level tracks) are rejected.
- `getEntityTargetPaths(entity)` lists `entities.<id>.root.pos` followed by `entities.<id>.<part>.rot` for every part.

### Keyframe rules (v1 and v2)

- `frame`: safe integer, `>= 0` and `<= meta.durationFrames`; strictly ascending and unique within a track.
- `value`: finite Vec3 for vec3 tracks; finite number for number tracks; `camera.fov` keyframes must be within `[1, 179]`.
- `easing`: one of `step`, `linear`, `easeIn`, `easeOut`, `easeInOut`.
- Empty keyframe arrays are valid (track falls back to the entity/camera default).

## 5. Validation (`validateSceneV2`)

Strict, non-throwing, collects all `{ path, message }` issues:
- Top-level object and `schemaVersion === 2`.
- Meta, world, camera and keyframe rules listed above (safe integers everywhere an integer is expected).
- Unique entity ids matching `/^[A-Za-z][A-Za-z0-9_-]*$/`, non-empty entity list, valid kinds and optional field domains.
- Rig part ordering/parent/duplicate rules.
- Track path resolution against the entity's own id and rig parts, value-type matching, duplicate path checks and keyframe rules.

`evaluateSceneV2(scene, frame)` validates first and throws on invalid scenes or non-finite frames. `evaluateValidatedSceneV2(scene, frame)` skips validation for callers that already validated (same fast-path convention as v1).

## 6. Evaluation Semantics

All math uses the same conventions as v1: right-handed Y-up, 1 unit = 1 block, Euler degrees in intrinsic **YXZ** order (`Ry * Rx * Rz`), column-major `Mat4`.

For each entity:

- Sample `root.pos` and `root.rot` offsets from `entities.<id>.root.pos` / `.rot` (default `[0,0,0]` when untracked).
- **Root local position** = `entity.position + root.pivot + rootPosOffset`.
- **Root local rotation** = `entity.rotationDeg + rootRotOffset`.
- For each non-root part: **local position** = `part.pivot`; **local rotation** = `entities.<id>.<partId>.rot` track value at `frame` (default `[0,0,0]`).
- `localMatrix = T(localPosition) * R_yxz(localRotation)`.
- `pivotWorldMatrix = parent.pivotWorldMatrix * localMatrix` (root uses `localMatrix` directly).
- `meshWorldMatrix = pivotWorldMatrix * T(part.meshOffset)`.
- `pivotWorldPosition` / `meshWorldPosition` are the transformed origins of those matrices.

Track sampling uses the same easing/lerp behavior as v1: clamp before the first / after the last keyframe, otherwise interpolate between the bracketing pair with the **left** keyframe's easing.

Camera: `camera.pos`, `camera.target` and `camera.fov` are sampled from top-level tracks with `scene.camera` defaults, then passed through the same camera matrix computation as v1.

`EvaluatedSceneV2`:

```ts
interface EvaluatedEntity {
  id: string;
  kind: EntityKind;
  rig: Record<string, EvaluatedPart>;
  rootWorldPosition: Vec3;
  rootRotationDeg: Vec3;
}

interface EvaluatedSceneV2 {
  schemaVersion: 2;
  frame: number;
  timeSeconds: number;   // frame / meta.fps
  camera: EvaluatedCamera;
  entities: Record<string, EvaluatedEntity>;  // keyed by entity id
}
```

## 7. v1 → v2 Upgrade (`upgradeSceneV1ToV2`)

- Validates the v1 input first (via `cloneScene` round-trip); invalid v1 is rejected.
- Converts the v1 `steve_v1` rig into a single entity: `id: "steve"`, `kind: "steve"`, `position: [0,0,0]`, `rotationDeg: [0,0,0]`, `skin: "steve"`, rig parts copied with `type: "steve_v1"`.
- Remaps `steve.*` tracks to `entities.steve.*`; `camera.pos` / `camera.target` / `camera.fov` remain top-level.
- Preserves `meta`, `world` and `camera` unchanged.
- Evaluates identically to the v1 scene for Steve and camera; throws if the result fails v2 validation.

## 8. CLI (`mc-anim`)

```bash
mc-anim scene upgrade-v2 <file> [--json]
mc-anim entity add <file> --id <id> --kind <kind> [--pos <x,y,z>] [--skin <skin>]
                     [--held-item <item>] [--expression <expr>]
                     [--cape <none|cape|elytra>] [--variant <classic|slim>] [--json]
mc-anim entity list <file> [--json]
mc-anim entity remove <file> --id <id> [--json]
mc-anim entity kf set <file> --id <id> --part <partId> <pos|rot> \
                     --frame <n> --value <x,y,z> [--easing <mode>] [--json]
mc-anim validate <file> [--json]   # auto-detects v1 or v2
mc-anim eval <file> --frame <n> [--json]  # auto-detects v1 or v2
```

- `scene upgrade-v2` upgrades a v1 scene in place (atomic write); running it on an already-v2 scene errors without modifying the file.
- `entity add` validates the id/kind/options, builds the standard rig via `createEntityRig(kind, { variant })`, appends the entity, re-validates the full scene and writes atomically.
- `entity kf set` accepts `--part root pos` for `entities.<id>.root.pos`, or `--part <partId> rot` for `entities.<id>.<partId>.rot`; frames outside `[0, durationFrames]` and unknown parts are rejected. Setting an existing frame replaces its value/easing; new frames are inserted in ascending order.
- `entity remove` rejects removing the last entity (v2 requires a non-empty `entities` array) via post-mutation validation.
- `validate` / `eval` read either schema version and report v2-specific entity output; `eval` prints one line per entity with root position (and head rotation when present).

### Version guards

- **v1-only commands reject v2 files**: `block set/remove/fill`, `kf set/remove/list`, `camera set`, `apply`, `physics bake`, `fluid simulate`, `redstone simulate`, and `serve` (`readSceneFile` errors with `Scene is schemaVersion 2; this command supports v1 only (use entity/scene upgrade-v2/validate/eval).`). `scene init` always creates v1.
- **v2-only commands reject v1 files**: `scene upgrade-v2` (already-v2 case errors), `entity add/list/remove/kf set` (`Scene is schemaVersion 1; this command requires schemaVersion 2 (use scene upgrade-v2).`).
- `validate`, `eval` and `import` accept either version as appropriate; `import` always emits a v1 scene.

## 9. v1 Compatibility & Freeze

- `docs/SCHEMA-V1.md` and `fixtures/golden-v1.scene.json` remain the frozen v1 contract; v1 validation, evaluation, operations and CLI behavior are unchanged.
- All existing v1 commands continue to operate on v1 scenes; the v2 additions do not alter v1 output.
- `evaluateScene` / `validateScene` / `applyOp` are v1 APIs; `evaluateSceneV2` / `validateSceneV2` / `cloneSceneV2` / `createDefaultSceneV2` / `upgradeSceneV1ToV2` are the v2 APIs exported from `@minecraft-animation-engine/core`.

## 10. Reference Implementation Files

- `packages/core/src/entityRigs.ts` — entity kinds, skin/cape/variant enums, standard rigs, `createEntityRig`, `cloneEntityRig`.
- `packages/core/src/v2.ts` — `SceneV2`, `EntityDef`, `validateSceneV2`, `evaluateSceneV2`, `evaluateValidatedSceneV2`, `upgradeSceneV1ToV2`, `getEntityTargetPaths`, `cloneSceneV2`.
- `packages/cli/src/commands.ts` — `scene upgrade-v2` and `entity ...` handlers; `packages/cli/src/help.ts` — usage/help text.
- Tests: `packages/core/tests/v2.test.ts` (18 tests) and `packages/cli/tests/v2.test.ts` (4 tests).
