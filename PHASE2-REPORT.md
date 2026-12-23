# Phase 2 Engineering Report — `packages/cli` (`mc-anim`)

## 1. Subagent Division & Main Agent Integration

Phase 2 was executed in parallel across **3 actual subagents**, followed by integration, conflict resolution, and live end-to-end verification by the Main Agent:

1. **Subagent 1 (`CLI Command & Parser Architect`):** Designed `help.ts` and `parser.ts` (strict zero-dependency argument parser supporting negative numeric tokens like `-10`, `-64`, `-3,1.5,-2`, `--flag value` and `--flag=value`, unknown/duplicate flag rejection, and exact positional counts).
2. **Subagent 2 (`Scene IO & Command Engineer`):** Designed `io.ts` (atomic same-directory temp write + rename with Windows `EPERM`/`EBUSY`/`EACCES` retries + temp cleanup, strict `readSceneFile` and `readOpsFile`), `commands.ts`, and `bin.ts`.
3. **Subagent 3 (`CLI Integration QA & Demo Engineer`):** Designed real-subprocess Vitest integration tests (`packages/cli/tests/cli.test.ts`) and the cross-platform Node ESM demo script (`scripts/demo-cli.mjs`).

### Main Agent Conflict Resolution & Fixes

During integration, the Main Agent reconciled the following cross-subagent mismatches before verification:
- **Core `applyOp` return contract:** Subagent 2 assumed `applyOp` threw on failure and used `position` / `keyframe.set` / `Object.entries(scene.tracks)`; updated `commands.ts` to consume `ApplyOpResult` (`{ ok: true; scene } | { ok: false; error; issues? }`), `pos`, `kf.set`/`kf.remove`, and `scene.tracks` array from `@minecraft-animation-engine/core` without touching `packages/core`.
- **Integration test op schema & palette assertions:** Aligned Subagent 3's `apply` test payloads (`{ type: "block.set", pos: [...], blockId }` and `{ type: "batch", ops: [...] }`) and palette assertions (`palette[0].id === "minecraft:air"` with zero sparse blocks referencing index `0`) with the locked v1 schema.
- **Fresh-checkout typecheck support:** Added `packages/cli/tsconfig.typecheck.json` so `npm ci && npm run typecheck` passes cleanly even before `npm run build` emits `packages/core/dist/`.
- **Zero modifications to `packages/core`:** `packages/core` was kept 100% untouched from Phase 1.

## 2. File Tree

```text
minecraft-animation-engine/
├── package.json
├── package-lock.json
├── tsconfig.base.json
├── README.md
├── PHASE1-REPORT.md
├── PHASE2-REPORT.md
├── docs/
│   └── V1-SPEC.md
├── scripts/
│   └── demo-cli.mjs
└── packages/
    ├── core/
    │   ├── package.json
    │   ├── tsconfig.json
    │   ├── vitest.config.ts
    │   ├── src/ (unchanged from Phase 1)
    │   └── tests/ (unchanged from Phase 1)
    └── cli/
        ├── package.json
        ├── tsconfig.json
        ├── tsconfig.typecheck.json
        ├── vitest.config.ts
        ├── src/
        │   ├── bin.ts
        │   ├── commands.ts
        │   ├── help.ts
        │   ├── index.ts
        │   ├── io.ts
        │   └── parser.ts
        └── tests/
            └── cli.test.ts
```

## 3. Command Reference (`mc-anim`)

| Command | Behavior |
| :--- | :--- |
| `mc-anim scene init <file> [--fps <n>] [--duration-frames <n>] [--force] [--json]` | Creates a valid v1 scene via `createDefaultScene` (+ `meta.set` if flags given); refuses overwrite unless `--force` is passed. |
| `mc-anim scene meta <file> [--fps <n>] [--duration-frames <n>] [--json]` | Displays `scene.meta` when no flags are given; updates via `applyOp("meta.set")` when flags are given. |
| `mc-anim block set <file> <x> <y> <z> <blockId> [--json]` | Places/updates block via `applyOp("block.set")`; `minecraft:air` removes block without reordering palette. |
| `mc-anim block remove <file> <x> <y> <z> [--json]` | Removes block via `applyOp("block.remove")` (idempotent no-op if absent). |
| `mc-anim block fill <file> <x1> <y1> <z1> <x2> <y2> <z2> <blockId> [--json]` | Fills/clears inclusive AABB via `applyOp("block.fill")`. |
| `mc-anim kf set <file> <targetPath> --frame <n> --value <x,y,z\|number> [--easing <mode>] [--json]` | Upserts keyframe via `applyOp("kf.set")` with integer `--frame`. |
| `mc-anim kf remove <file> <targetPath> --frame <n> [--json]` | Removes keyframe via `applyOp("kf.remove")` (drops empty track). |
| `mc-anim kf list <file> [targetPath] [--json]` | Lists all tracks or filters by a validated `targetPath`. |
| `mc-anim camera set <file> [--pos <x,y,z>] [--target <x,y,z>] [--fov <n>] [--json]` | Displays default camera when no flags are given; updates via `applyOp("camera.setDefault")` when flags are given. |
| `mc-anim apply <file> <ops.json> [--json]` | Accepts `Operation[]` or `{ "ops": [...] }` and applies as a single atomic `batch` with one atomic write. |
| `mc-anim validate <file> [--json]` | Validates JSON against `schemaVersion: 1`; exits `0` on valid, `1` on invalid. |
| `mc-anim eval <file> --frame <n> [--json]` | Deterministically evaluates scene at finite frame `<n>` (integer or fractional). |
| `mc-anim --help` / `mc-anim --version` | Prints global or per-command help / CLI version (`0.1.0`). |

## 4. Key Design Decisions

- **Zero external CLI dependencies:** Writing `parser.ts` in pure TypeScript avoids third-party parser quirks with negative coordinates (`-10 -64 5`) and negative vec3 values (`--value -3,1.5,-2`) while keeping `packages/cli` lightweight and deterministic.
- **Strict integer vs finite number parsing:** Block coordinates, `--fps`, `--duration-frames`, and `kf set`/`kf remove` `--frame` strictly require safe integers; `vec3` components, `--fov`, and `eval --frame` accept finite numbers (enabling fractional-frame scrubbing in `eval`).
- **Atomic writes & Windows resilience:** `writeSceneFileAtomic` formats JSON with 2-space indentation and trailing `\n`, writes exclusively (`flag: "wx"`) to a unique hidden temp file in the target's directory, renames over the target with 5 retries (20ms delay) on `EPERM`/`EBUSY`/`EACCES`, and always unlinks the temp file on failure.
- **Single source of truth:** Zero scene mutations exist in `packages/cli`; every edit goes through `applyOp` from `@minecraft-animation-engine/core`.

## 5. Verification Commands & Real Results

Executed on **Node `v18.20.4` / npm `9.2.0`**:

- `npm install --no-audit --no-fund` → `added 49 packages in 2s` (exit code `0`)
- `npm run typecheck` (executed **before** `build`) → both `packages/core` and `packages/cli` passed with 0 errors (exit code `0`)
- `npm run build` → both `packages/core` and `packages/cli` built cleanly (exit code `0`)
- `npm run test`:
  - `@minecraft-animation-engine/core`: **2 test files passed (2), 37 tests passed (37)** in `1.04s`
  - `@minecraft-animation-engine/cli`: **1 test file passed (1), 10 integration tests passed (10)** in `10.13s`
  - **Total: 3 test files passed, 47 tests passed, 0 failed**
- `npm run demo` (`node scripts/demo-cli.mjs`):
  - Built 84 blocks (81 floor + 3 accents), animated `steve.root.pos`, `steve.rightArm.rot`, `camera.pos`, `camera.target`
  - `validate`: `valid=true, issues=0`
  - Evaluated frames `[0, 30, 45.5, 90]` cleanly
  - **Determinism proof at frame `45.5`:** Two identical `mc-anim eval --frame 45.5 --json` runs produced byte-for-byte identical stdout with SHA-256 `f79aedbd510f6219b91f4fb6a8c4ba59fb944182199280b33bfc4c510236f5f0`.

## 6. Phase Boundaries & Honest Remaining Risks

- **Phase boundary respected:** Only `packages/core` and `packages/cli` exist. No `serve` daemon, no GUI, no `renderer-three`, no Three.js, no Live Reload, and no GitHub publishing.
- **Honest remaining risks/gaps:**
  1. **Cross-process concurrent writes before Phase 3:** Atomic rename prevents torn/corrupted JSON files, but two external CLI processes editing the same file simultaneously still follow last-writer-wins until Phase 3's `serve` daemon introduces `baseRevision` optimistic concurrency.
  2. **Windows rename lock retry testing:** Retry logic for `EPERM`/`EBUSY`/`EACCES` is implemented and verified structurally, but real Windows Explorer/antivirus file-lock contention can only be stress-tested on Windows locally.
  3. **Zip metadata:** Final archive size and SHA-256 are reported in the delivery message.
