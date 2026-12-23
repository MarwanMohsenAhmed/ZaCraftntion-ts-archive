import {
  ENTITY_CAPES,
  ENTITY_KINDS,
  ENTITY_SKIN_PRESETS,
  ENTITY_VARIANTS,
  type EntityCape,
  type EntityKind,
  type EntitySkinPreset,
  type EntityVariant,
  type Vec3,
} from "@minecraft-animation-engine/core";
import { COMMAND_USAGE, GLOBAL_USAGE, type HelpTopic } from "./help.js";

export const CLI_VERSION = "0.1.0";

export type ParsedCommand =
  | { readonly kind: "help"; readonly topic?: HelpTopic; readonly json: boolean }
  | { readonly kind: "version"; readonly json: boolean }
  | {
      readonly kind: "scene.init";
      readonly file: string;
      readonly fps?: number;
      readonly durationFrames?: number;
      readonly force: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: "scene.meta";
      readonly file: string;
      readonly fps?: number;
      readonly durationFrames?: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "scene.upgradeV2";
      readonly file: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "entity.add";
      readonly file: string;
      readonly id: string;
      readonly entityKind: EntityKind;
      readonly pos?: Vec3;
      readonly skin?: EntitySkinPreset;
      readonly heldItem?: string;
      readonly expression?: string;
      readonly cape?: EntityCape;
      readonly variant?: EntityVariant;
      readonly json: boolean;
    }
  | {
      readonly kind: "entity.list";
      readonly file: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "entity.remove";
      readonly file: string;
      readonly id: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "entity.kfSet";
      readonly file: string;
      readonly id: string;
      readonly part: string;
      readonly mode: "pos" | "rot";
      readonly frame: number;
      readonly value: Vec3;
      readonly easing?: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "block.set";
      readonly file: string;
      readonly pos: Vec3;
      readonly blockId: string;
      readonly props?: Record<string, string>;
      readonly json: boolean;
    }
  | {
      readonly kind: "block.remove";
      readonly file: string;
      readonly pos: Vec3;
      readonly json: boolean;
    }
  | {
      readonly kind: "block.fill";
      readonly file: string;
      readonly from: Vec3;
      readonly to: Vec3;
      readonly blockId: string;
      readonly props?: Record<string, string>;
      readonly json: boolean;
    }
  | {
      readonly kind: "kf.set";
      readonly file: string;
      readonly targetPath: string;
      readonly frame: number;
      readonly value: number | Vec3;
      readonly easing?: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "kf.remove";
      readonly file: string;
      readonly targetPath: string;
      readonly frame: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "kf.list";
      readonly file: string;
      readonly targetPath?: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "camera.set";
      readonly file: string;
      readonly pos?: Vec3;
      readonly target?: Vec3;
      readonly fov?: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "apply";
      readonly file: string;
      readonly opsFile: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "validate";
      readonly file: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "eval";
      readonly file: string;
      readonly frame: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "serve";
      readonly file: string;
      readonly host?: string;
      readonly port?: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "physics.bake";
      readonly file: string;
      readonly start: Vec3;
      readonly startVelocity?: Vec3;
      readonly startYaw?: number;
      readonly startFrame?: number;
      readonly durationTicks?: number;
      readonly waypoints?: Vec3[];
      readonly jumpTicks?: number[];
      readonly knockback?: { readonly tick: number; readonly impulse: Vec3 }[];
      readonly walkSpeed?: number;
      readonly sprintSpeed?: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "fluid.simulate";
      readonly file: string;
      readonly maxTicks?: number;
      readonly dimension?: "overworld" | "nether";
      readonly apply: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: "redstone.simulate";
      readonly file: string;
      readonly maxTicks?: number;
      readonly inputs?: {
        readonly tick: number;
        readonly pos: Vec3;
        readonly action: "toggle" | "press" | "release";
      }[];
      readonly apply: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: "import";
      readonly file: string;
      readonly out: string;
      readonly origin: Vec3;
      readonly fps?: number;
      readonly durationFrames?: number;
      readonly force: boolean;
      readonly json: boolean;
    }
  | {
      readonly kind: "export.mp4";
      readonly framesDir: string;
      readonly out: string;
      readonly fps: number;
      readonly pattern: string;
      readonly crf: number;
      readonly ffmpeg: string;
      readonly json: boolean;
    };

export interface ParseError {
  readonly ok: false;
  readonly error: string;
  readonly usage?: string;
}

export type ParseResult =
  | { readonly ok: true; readonly command: ParsedCommand }
  | ParseError;

const INTEGER_RE = /^-?\d+$/;
const FINITE_NUMBER_RE = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function fail(error: string, usage?: string): ParseError {
  return usage !== undefined ? { ok: false, error, usage } : { ok: false, error };
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

/**
 * Distinguishes CLI flags from negative numbers and negative-leading vec3 strings
 * (such as `-10`, `-64`, `-3,1.5,-2`, or `-.5`).
 */
function isFlagToken(token: string): boolean {
  if (token.startsWith("--")) {
    return true;
  }
  if (token.startsWith("-") && token.length > 1) {
    const nextChar = token[1];
    if (nextChar !== undefined && nextChar >= "0" && nextChar <= "9") {
      return false;
    }
    if (nextChar === ".") {
      return false;
    }
    return true;
  }
  return false;
}

function parseStrictInt(raw: string, label: string, usage: string): number | ParseError {
  if (raw.length === 0 || raw !== raw.trim() || !INTEGER_RE.test(raw)) {
    return fail(`Invalid integer for ${label}: '${raw}'.`, usage);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    return fail(`Integer out of safe range for ${label}: '${raw}'.`, usage);
  }
  return normalizeZero(n);
}

function parsePositiveInt(raw: string, label: string, usage: string): number | ParseError {
  const parsed = parseStrictInt(raw, label, usage);
  if (typeof parsed !== "number") {
    return parsed;
  }
  if (parsed < 1) {
    return fail(`Expected positive integer (>= 1) for ${label}, got ${parsed}.`, usage);
  }
  return parsed;
}

function parseNonNegativeInt(raw: string, label: string, usage: string): number | ParseError {
  const parsed = parseStrictInt(raw, label, usage);
  if (typeof parsed !== "number") {
    return parsed;
  }
  if (parsed < 0) {
    return fail(`Expected non-negative integer (>= 0) for ${label}, got ${parsed}.`, usage);
  }
  return parsed;
}

function parseStrictFiniteNumber(
  raw: string,
  label: string,
  usage: string
): number | ParseError {
  if (raw.length === 0 || raw !== raw.trim() || !FINITE_NUMBER_RE.test(raw)) {
    return fail(`Invalid finite number for ${label}: '${raw}'.`, usage);
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return fail(`Non-finite number for ${label}: '${raw}'.`, usage);
  }
  return normalizeZero(n);
}

function parseIntegerVec3(raw: string, label: string, usage: string): Vec3 | ParseError {
  const parts = raw.split(",");
  if (parts.length !== 3) {
    return fail(
      `Invalid integer vec3 for ${label}: '${raw}'. Expected 3 comma-separated integers (x,y,z).`,
      usage
    );
  }
  const x = parseStrictInt(parts[0] ?? "", `${label}.x`, usage);
  if (typeof x !== "number") return x;
  const y = parseStrictInt(parts[1] ?? "", `${label}.y`, usage);
  if (typeof y !== "number") return y;
  const z = parseStrictInt(parts[2] ?? "", `${label}.z`, usage);
  if (typeof z !== "number") return z;
  return [x, y, z];
}

function parseVec3(raw: string, label: string, usage: string): Vec3 | ParseError {
  const parts = raw.split(",");
  if (parts.length !== 3) {
    return fail(
      `Invalid vec3 for ${label}: '${raw}'. Expected 3 comma-separated finite numbers (x,y,z).`,
      usage
    );
  }
  const x = parseStrictFiniteNumber(parts[0] ?? "", `${label}.x`, usage);
  if (typeof x !== "number") return x;
  const y = parseStrictFiniteNumber(parts[1] ?? "", `${label}.y`, usage);
  if (typeof y !== "number") return y;
  const z = parseStrictFiniteNumber(parts[2] ?? "", `${label}.z`, usage);
  if (typeof z !== "number") return z;
  return [x, y, z];
}

function parseKeyframeValue(raw: string, usage: string): number | Vec3 | ParseError {
  if (raw.includes(",")) {
    return parseVec3(raw, "--value", usage);
  }
  return parseStrictFiniteNumber(raw, "--value", usage);
}

function parseKnockbackFlag(
  raw: string,
  usage: string
): { readonly tick: number; readonly impulse: Vec3 } | ParseError {
  const parts = raw.split(":");
  if (parts.length !== 2) {
    return fail(
      `Invalid --knockback: '${raw}'. Expected <tick:x,y,z> (e.g. 5:1,0.4,0).`,
      usage
    );
  }
  const tick = parseNonNegativeInt(parts[0] ?? "", "--knockback tick", usage);
  if (typeof tick !== "number") return tick;
  const impulse = parseVec3(parts[1] ?? "", "--knockback impulse", usage);
  if (isParseError(impulse)) return impulse;
  return { tick, impulse };
}

function parseRedstoneInputFlag(
  raw: string,
  usage: string
): { readonly tick: number; readonly pos: Vec3; readonly action: "toggle" | "press" | "release" } | ParseError {
  const parts = raw.split(":");
  if (parts.length !== 3) {
    return fail(
      `Invalid --input: '${raw}'. Expected <tick:x,y,z:toggle|press|release>.`,
      usage
    );
  }
  const tick = parseNonNegativeInt(parts[0] ?? "", "--input tick", usage);
  if (typeof tick !== "number") return tick;
  const coordParts = (parts[1] ?? "").split(",");
  if (coordParts.length !== 3) {
    return fail(
      `Invalid --input position: '${parts[1] ?? ""}'. Expected 3 comma-separated integers (x,y,z).`,
      usage
    );
  }
  const x = parseStrictInt(coordParts[0] ?? "", "--input x", usage);
  if (typeof x !== "number") return x;
  const y = parseStrictInt(coordParts[1] ?? "", "--input y", usage);
  if (typeof y !== "number") return y;
  const z = parseStrictInt(coordParts[2] ?? "", "--input z", usage);
  if (typeof z !== "number") return z;
  const action = parts[2];
  if (action !== "toggle" && action !== "press" && action !== "release") {
    return fail(
      `Invalid --input action: '${String(action)}'. Expected one of: toggle, press, release.`,
      usage
    );
  }
  return { tick, pos: [x, y, z], action };
}

function parsePropsFlag(
  raw: string,
  usage: string
): Record<string, string> | ParseError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return fail(
      `Invalid --props JSON: ${detail}. Expected a JSON object whose values are all strings.`,
      usage
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const kind = parsed === null ? "null" : Array.isArray(parsed) ? "array" : typeof parsed;
    return fail(
      `Invalid --props: expected a JSON object whose values are all strings, got ${kind}.`,
      usage
    );
  }
  const record = parsed as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (typeof value !== "string") {
      return fail(
        `Invalid --props: value for "${key}" must be a string.`,
        usage
      );
    }
    out[key] = value;
  }
  return out;
}

function isParseError(value: unknown): value is ParseError {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    (value as { ok: unknown }).ok === false
  );
}

interface FlagSpec {
  readonly booleanFlags: ReadonlySet<string>;
  readonly valueFlags: ReadonlySet<string>;
  readonly repeatableValueFlags?: ReadonlySet<string>;
}

interface TokenizedArgs {
  readonly helpRequested: boolean;
  readonly positionals: string[];
  readonly booleanFlags: Set<string>;
  readonly valueFlags: Map<string, string>;
  readonly multiValueFlags: Map<string, string[]>;
}

function tokenizeCommandArgs(
  args: readonly string[],
  spec: FlagSpec,
  usage: string
): TokenizedArgs | ParseError {
  const positionals: string[] = [];
  const booleanFlags = new Set<string>();
  const valueFlags = new Map<string, string>();
  const multiValueFlags = new Map<string, string[]>();
  let helpRequested = false;
  let endOfFlags = false;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === undefined) {
      continue;
    }

    if (endOfFlags) {
      positionals.push(token);
      continue;
    }

    if (token === "--") {
      endOfFlags = true;
      continue;
    }

    if (token === "-h" || token === "--help") {
      helpRequested = true;
      continue;
    }

    if (!isFlagToken(token)) {
      positionals.push(token);
      continue;
    }

    const eqIndex = token.indexOf("=");
    const flagName = eqIndex === -1 ? token : token.slice(0, eqIndex);
    const inlineValue = eqIndex === -1 ? undefined : token.slice(eqIndex + 1);

    if (spec.booleanFlags.has(flagName)) {
      if (inlineValue !== undefined) {
        return fail(`Boolean flag '${flagName}' does not accept a value.`, usage);
      }
      if (booleanFlags.has(flagName)) {
        return fail(`Duplicate flag: '${flagName}'.`, usage);
      }
      booleanFlags.add(flagName);
      continue;
    }

    if (spec.repeatableValueFlags?.has(flagName) === true) {
      let rawValue: string;
      if (inlineValue !== undefined) {
        if (inlineValue.length === 0) {
          return fail(`Missing value for flag '${flagName}'.`, usage);
        }
        rawValue = inlineValue;
      } else {
        const next = args[i + 1];
        if (next === undefined || isFlagToken(next)) {
          return fail(`Missing value for flag '${flagName}'.`, usage);
        }
        rawValue = next;
        i += 1;
      }
      const existing = multiValueFlags.get(flagName);
      if (existing === undefined) {
        multiValueFlags.set(flagName, [rawValue]);
      } else {
        existing.push(rawValue);
      }
      continue;
    }

    if (spec.valueFlags.has(flagName)) {
      if (valueFlags.has(flagName)) {
        return fail(`Duplicate flag: '${flagName}'.`, usage);
      }
      if (inlineValue !== undefined) {
        if (inlineValue.length === 0) {
          return fail(`Missing value for flag '${flagName}'.`, usage);
        }
        valueFlags.set(flagName, inlineValue);
        continue;
      }
      const next = args[i + 1];
      if (next === undefined || isFlagToken(next)) {
        return fail(`Missing value for flag '${flagName}'.`, usage);
      }
      valueFlags.set(flagName, next);
      i += 1;
      continue;
    }

    return fail(`Unknown flag: '${flagName}'.`, usage);
  }

  return { helpRequested, positionals, booleanFlags, valueFlags, multiValueFlags };
}

function checkPositionalCount(
  positionals: readonly string[],
  min: number,
  max: number,
  usage: string
): ParseError | undefined {
  if (positionals.length < min) {
    return fail(
      `Missing required positional argument(s): expected ${min === max ? `${min}` : `${min}-${max}`}, got ${positionals.length}.`,
      usage
    );
  }
  if (positionals.length > max) {
    const extra = positionals.slice(max).join(" ");
    return fail(`Unexpected extra argument(s): '${extra}'.`, usage);
  }
  return undefined;
}

function requireNonEmpty(
  value: string | undefined,
  label: string,
  usage: string
): string | ParseError {
  if (value === undefined || value.trim().length === 0) {
    return fail(`Missing or empty ${label}.`, usage);
  }
  return value;
}

const JSON_ONLY_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(),
};

const BLOCK_SET_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--props"]),
};

const BLOCK_FILL_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--props"]),
};

const SCENE_INIT_SPEC: FlagSpec = {
  booleanFlags: new Set(["--force", "--json"]),
  valueFlags: new Set(["--fps", "--duration-frames"]),
};

const SCENE_META_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--fps", "--duration-frames"]),
};

const ENTITY_ADD_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set([
    "--id",
    "--kind",
    "--pos",
    "--skin",
    "--held-item",
    "--expression",
    "--cape",
    "--variant",
  ]),
};

const ENTITY_REMOVE_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--id"]),
};

const ENTITY_KF_SET_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--id", "--part", "--frame", "--value", "--easing"]),
};

const VALID_ENTITY_KINDS: ReadonlySet<string> = new Set<string>(ENTITY_KINDS);
const VALID_SKIN_PRESETS: ReadonlySet<string> = new Set<string>(ENTITY_SKIN_PRESETS);
const VALID_CAPES: ReadonlySet<string> = new Set<string>(ENTITY_CAPES);
const VALID_VARIANTS: ReadonlySet<string> = new Set<string>(ENTITY_VARIANTS);

const KF_SET_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--frame", "--value", "--easing"]),
};

const KF_REMOVE_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--frame"]),
};

const SERVE_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--port", "--host"]),
};

const CAMERA_SET_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--pos", "--target", "--fov"]),
};

const EVAL_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--frame"]),
};

const PHYSICS_BAKE_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set([
    "--start",
    "--start-velocity",
    "--start-yaw",
    "--start-frame",
    "--duration-ticks",
    "--walk-speed",
    "--sprint-speed",
  ]),
  repeatableValueFlags: new Set(["--waypoint", "--jump-tick", "--knockback"]),
};

const FLUID_SIMULATE_SPEC: FlagSpec = {
  booleanFlags: new Set(["--apply", "--json"]),
  valueFlags: new Set(["--max-ticks", "--dimension"]),
};

const REDSTONE_SIMULATE_SPEC: FlagSpec = {
  booleanFlags: new Set(["--apply", "--json"]),
  valueFlags: new Set(["--max-ticks"]),
  repeatableValueFlags: new Set(["--input"]),
};

const IMPORT_SPEC: FlagSpec = {
  booleanFlags: new Set(["--force", "--json"]),
  valueFlags: new Set(["--origin", "--fps", "--duration-frames"]),
};

const EXPORT_MP4_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--frames", "--fps", "--out", "--pattern", "--crf", "--ffmpeg"]),
};

function parseSceneCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "scene", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "init") {
    const usage = COMMAND_USAGE["scene init"];
    const parsed = tokenizeCommandArgs(rest, SCENE_INIT_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "scene init", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;

    const rawFps = parsed.valueFlags.get("--fps");
    let fps: number | undefined;
    if (rawFps !== undefined) {
      const p = parsePositiveInt(rawFps, "--fps", usage);
      if (typeof p !== "number") return p;
      fps = p;
    }

    const rawDuration = parsed.valueFlags.get("--duration-frames");
    let durationFrames: number | undefined;
    if (rawDuration !== undefined) {
      const p = parsePositiveInt(rawDuration, "--duration-frames", usage);
      if (typeof p !== "number") return p;
      durationFrames = p;
    }

    return {
      ok: true,
      command: {
        kind: "scene.init",
        file,
        ...(fps !== undefined ? { fps } : {}),
        ...(durationFrames !== undefined ? { durationFrames } : {}),
        force: parsed.booleanFlags.has("--force"),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "meta") {
    const usage = COMMAND_USAGE["scene meta"];
    const parsed = tokenizeCommandArgs(rest, SCENE_META_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "scene meta", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;

    const rawFps = parsed.valueFlags.get("--fps");
    let fps: number | undefined;
    if (rawFps !== undefined) {
      const p = parsePositiveInt(rawFps, "--fps", usage);
      if (typeof p !== "number") return p;
      fps = p;
    }

    const rawDuration = parsed.valueFlags.get("--duration-frames");
    let durationFrames: number | undefined;
    if (rawDuration !== undefined) {
      const p = parsePositiveInt(rawDuration, "--duration-frames", usage);
      if (typeof p !== "number") return p;
      durationFrames = p;
    }

    return {
      ok: true,
      command: {
        kind: "scene.meta",
        file,
        ...(fps !== undefined ? { fps } : {}),
        ...(durationFrames !== undefined ? { durationFrames } : {}),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "upgrade-v2") {
    const usage = COMMAND_USAGE["scene upgrade-v2"];
    const parsed = tokenizeCommandArgs(rest, JSON_ONLY_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return {
        ok: true,
        command: {
          kind: "help",
          topic: "scene upgrade-v2",
          json: parsed.booleanFlags.has("--json"),
        },
      };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    return {
      ok: true,
      command: {
        kind: "scene.upgradeV2",
        file,
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  return fail(`Unknown scene subcommand: '${sub}'.`, COMMAND_USAGE.scene);
}

function parseEntityCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "entity", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "add") {
    const usage = COMMAND_USAGE["entity add"];
    const parsed = tokenizeCommandArgs(rest, ENTITY_ADD_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "entity add", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;

    const rawId = parsed.valueFlags.get("--id");
    if (rawId === undefined) return fail("Missing required flag '--id'.", usage);
    const id = requireNonEmpty(rawId, "--id", usage);
    if (isParseError(id)) return id;

    const rawKind = parsed.valueFlags.get("--kind");
    if (rawKind === undefined) return fail("Missing required flag '--kind'.", usage);
    if (!VALID_ENTITY_KINDS.has(rawKind)) {
      return fail(
        `Invalid --kind '${rawKind}'. Expected one of: ${ENTITY_KINDS.join(", ")}.`,
        usage
      );
    }

    let pos: Vec3 | undefined;
    const rawPos = parsed.valueFlags.get("--pos");
    if (rawPos !== undefined) {
      const p = parseVec3(rawPos, "--pos", usage);
      if (isParseError(p)) return p;
      pos = p;
    }

    let skin: EntitySkinPreset | undefined;
    const rawSkin = parsed.valueFlags.get("--skin");
    if (rawSkin !== undefined) {
      if (!VALID_SKIN_PRESETS.has(rawSkin)) {
        return fail(
          `Invalid --skin '${rawSkin}'. Expected one of: ${ENTITY_SKIN_PRESETS.join(", ")}.`,
          usage
        );
      }
      skin = rawSkin as EntitySkinPreset;
    }

    let cape: EntityCape | undefined;
    const rawCape = parsed.valueFlags.get("--cape");
    if (rawCape !== undefined) {
      if (!VALID_CAPES.has(rawCape)) {
        return fail(
          `Invalid --cape '${rawCape}'. Expected one of: ${ENTITY_CAPES.join(", ")}.`,
          usage
        );
      }
      cape = rawCape as EntityCape;
    }

    let variant: EntityVariant | undefined;
    const rawVariant = parsed.valueFlags.get("--variant");
    if (rawVariant !== undefined) {
      if (!VALID_VARIANTS.has(rawVariant)) {
        return fail(
          `Invalid --variant '${rawVariant}'. Expected one of: ${ENTITY_VARIANTS.join(", ")}.`,
          usage
        );
      }
      variant = rawVariant as EntityVariant;
    }

    let heldItem: string | undefined;
    const rawHeldItem = parsed.valueFlags.get("--held-item");
    if (rawHeldItem !== undefined) {
      const v = requireNonEmpty(rawHeldItem, "--held-item", usage);
      if (isParseError(v)) return v;
      heldItem = v;
    }

    let expression: string | undefined;
    const rawExpression = parsed.valueFlags.get("--expression");
    if (rawExpression !== undefined) {
      const v = requireNonEmpty(rawExpression, "--expression", usage);
      if (isParseError(v)) return v;
      expression = v;
    }

    return {
      ok: true,
      command: {
        kind: "entity.add",
        file,
        id,
        entityKind: rawKind as EntityKind,
        ...(pos !== undefined ? { pos } : {}),
        ...(skin !== undefined ? { skin } : {}),
        ...(heldItem !== undefined ? { heldItem } : {}),
        ...(expression !== undefined ? { expression } : {}),
        ...(cape !== undefined ? { cape } : {}),
        ...(variant !== undefined ? { variant } : {}),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "list") {
    const usage = COMMAND_USAGE["entity list"];
    const parsed = tokenizeCommandArgs(rest, JSON_ONLY_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "entity list", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    return {
      ok: true,
      command: {
        kind: "entity.list",
        file,
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "remove") {
    const usage = COMMAND_USAGE["entity remove"];
    const parsed = tokenizeCommandArgs(rest, ENTITY_REMOVE_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "entity remove", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    const rawId = parsed.valueFlags.get("--id");
    if (rawId === undefined) return fail("Missing required flag '--id'.", usage);
    const id = requireNonEmpty(rawId, "--id", usage);
    if (isParseError(id)) return id;
    return {
      ok: true,
      command: {
        kind: "entity.remove",
        file,
        id,
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "kf") {
    const kfSub = rest[0];
    if (kfSub === undefined || kfSub === "-h" || kfSub === "--help") {
      return { ok: true, command: { kind: "help", topic: "entity kf", json: rest.includes("--json") } };
    }
    if (kfSub === "set") {
      const usage = COMMAND_USAGE["entity kf set"];
      const parsed = tokenizeCommandArgs(rest.slice(1), ENTITY_KF_SET_SPEC, usage);
      if (isParseError(parsed)) return parsed;
      if (parsed.helpRequested) {
        return { ok: true, command: { kind: "help", topic: "entity kf set", json: parsed.booleanFlags.has("--json") } };
      }
      const countErr = checkPositionalCount(parsed.positionals, 2, 2, usage);
      if (countErr !== undefined) return countErr;
      const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
      if (isParseError(file)) return file;
      const mode = parsed.positionals[1];
      if (mode !== "pos" && mode !== "rot") {
        return fail(`Invalid entity kf mode '${String(mode)}'. Expected 'pos' or 'rot'.`, usage);
      }

      const rawId = parsed.valueFlags.get("--id");
      if (rawId === undefined) return fail("Missing required flag '--id'.", usage);
      const id = requireNonEmpty(rawId, "--id", usage);
      if (isParseError(id)) return id;

      const rawPart = parsed.valueFlags.get("--part");
      if (rawPart === undefined) return fail("Missing required flag '--part'.", usage);
      const part = requireNonEmpty(rawPart, "--part", usage);
      if (isParseError(part)) return part;

      const rawFrame = parsed.valueFlags.get("--frame");
      if (rawFrame === undefined) return fail("Missing required flag '--frame'.", usage);
      const frame = parseStrictInt(rawFrame, "--frame", usage);
      if (typeof frame !== "number") return frame;

      const rawValue = parsed.valueFlags.get("--value");
      if (rawValue === undefined) return fail("Missing required flag '--value'.", usage);
      const value = parseVec3(rawValue, "--value", usage);
      if (isParseError(value)) return value;

      const easing = parsed.valueFlags.get("--easing");
      return {
        ok: true,
        command: {
          kind: "entity.kfSet",
          file,
          id,
          part,
          mode,
          frame,
          value,
          ...(easing !== undefined ? { easing } : {}),
          json: parsed.booleanFlags.has("--json"),
        },
      };
    }
    return fail(`Unknown entity kf subcommand: '${kfSub}'.`, COMMAND_USAGE["entity kf"]);
  }

  return fail(`Unknown entity subcommand: '${sub}'.`, COMMAND_USAGE.entity);
}

function parseBlockCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "block", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "set") {
    const usage = COMMAND_USAGE["block set"];
    const parsed = tokenizeCommandArgs(rest, BLOCK_SET_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "block set", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 5, 5, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    const x = parseStrictInt(parsed.positionals[1] ?? "", "<x>", usage);
    if (typeof x !== "number") return x;
    const y = parseStrictInt(parsed.positionals[2] ?? "", "<y>", usage);
    if (typeof y !== "number") return y;
    const z = parseStrictInt(parsed.positionals[3] ?? "", "<z>", usage);
    if (typeof z !== "number") return z;
    const blockId = requireNonEmpty(parsed.positionals[4], "<blockId>", usage);
    if (isParseError(blockId)) return blockId;

    const rawProps = parsed.valueFlags.get("--props");
    let props: Record<string, string> | undefined;
    if (rawProps !== undefined) {
      const p = parsePropsFlag(rawProps, usage);
      if (isParseError(p)) return p;
      props = p;
    }

    return {
      ok: true,
      command: {
        kind: "block.set",
        file,
        pos: [x, y, z],
        blockId,
        ...(props !== undefined ? { props } : {}),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "remove") {
    const usage = COMMAND_USAGE["block remove"];
    const parsed = tokenizeCommandArgs(rest, JSON_ONLY_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "block remove", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 4, 4, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    const x = parseStrictInt(parsed.positionals[1] ?? "", "<x>", usage);
    if (typeof x !== "number") return x;
    const y = parseStrictInt(parsed.positionals[2] ?? "", "<y>", usage);
    if (typeof y !== "number") return y;
    const z = parseStrictInt(parsed.positionals[3] ?? "", "<z>", usage);
    if (typeof z !== "number") return z;

    return {
      ok: true,
      command: {
        kind: "block.remove",
        file,
        pos: [x, y, z],
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "fill") {
    const usage = COMMAND_USAGE["block fill"];
    const parsed = tokenizeCommandArgs(rest, BLOCK_FILL_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "block fill", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 8, 8, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    const x1 = parseStrictInt(parsed.positionals[1] ?? "", "<x1>", usage);
    if (typeof x1 !== "number") return x1;
    const y1 = parseStrictInt(parsed.positionals[2] ?? "", "<y1>", usage);
    if (typeof y1 !== "number") return y1;
    const z1 = parseStrictInt(parsed.positionals[3] ?? "", "<z1>", usage);
    if (typeof z1 !== "number") return z1;
    const x2 = parseStrictInt(parsed.positionals[4] ?? "", "<x2>", usage);
    if (typeof x2 !== "number") return x2;
    const y2 = parseStrictInt(parsed.positionals[5] ?? "", "<y2>", usage);
    if (typeof y2 !== "number") return y2;
    const z2 = parseStrictInt(parsed.positionals[6] ?? "", "<z2>", usage);
    if (typeof z2 !== "number") return z2;
    const blockId = requireNonEmpty(parsed.positionals[7], "<blockId>", usage);
    if (isParseError(blockId)) return blockId;

    const rawProps = parsed.valueFlags.get("--props");
    let props: Record<string, string> | undefined;
    if (rawProps !== undefined) {
      const p = parsePropsFlag(rawProps, usage);
      if (isParseError(p)) return p;
      props = p;
    }

    return {
      ok: true,
      command: {
        kind: "block.fill",
        file,
        from: [x1, y1, z1],
        to: [x2, y2, z2],
        blockId,
        ...(props !== undefined ? { props } : {}),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  return fail(`Unknown block subcommand: '${sub}'.`, COMMAND_USAGE.block);
}

function parseKfCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "kf", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "set") {
    const usage = COMMAND_USAGE["kf set"];
    const parsed = tokenizeCommandArgs(rest, KF_SET_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "kf set", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 2, 2, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    const targetPath = requireNonEmpty(parsed.positionals[1], "<targetPath>", usage);
    if (isParseError(targetPath)) return targetPath;

    const rawFrame = parsed.valueFlags.get("--frame");
    if (rawFrame === undefined) {
      return fail("Missing required flag '--frame'.", usage);
    }
    const frame = parseStrictInt(rawFrame, "--frame", usage);
    if (typeof frame !== "number") return frame;

    const rawValue = parsed.valueFlags.get("--value");
    if (rawValue === undefined) {
      return fail("Missing required flag '--value'.", usage);
    }
    const value = parseKeyframeValue(rawValue, usage);
    if (isParseError(value)) return value;

    const easing = parsed.valueFlags.get("--easing");

    return {
      ok: true,
      command: {
        kind: "kf.set",
        file,
        targetPath,
        frame,
        value,
        ...(easing !== undefined ? { easing } : {}),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "remove") {
    const usage = COMMAND_USAGE["kf remove"];
    const parsed = tokenizeCommandArgs(rest, KF_REMOVE_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "kf remove", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 2, 2, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    const targetPath = requireNonEmpty(parsed.positionals[1], "<targetPath>", usage);
    if (isParseError(targetPath)) return targetPath;

    const rawFrame = parsed.valueFlags.get("--frame");
    if (rawFrame === undefined) {
      return fail("Missing required flag '--frame'.", usage);
    }
    const frame = parseStrictInt(rawFrame, "--frame", usage);
    if (typeof frame !== "number") return frame;

    return {
      ok: true,
      command: {
        kind: "kf.remove",
        file,
        targetPath,
        frame,
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  if (sub === "list") {
    const usage = COMMAND_USAGE["kf list"];
    const parsed = tokenizeCommandArgs(rest, JSON_ONLY_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "kf list", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 2, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;
    const targetPath = parsed.positionals[1];

    return {
      ok: true,
      command: {
        kind: "kf.list",
        file,
        ...(targetPath !== undefined ? { targetPath } : {}),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  return fail(`Unknown kf subcommand: '${sub}'.`, COMMAND_USAGE.kf);
}

function parseCameraCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "camera", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "set") {
    const usage = COMMAND_USAGE["camera set"];
    const parsed = tokenizeCommandArgs(rest, CAMERA_SET_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "camera set", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;

    const rawPos = parsed.valueFlags.get("--pos");
    let pos: Vec3 | undefined;
    if (rawPos !== undefined) {
      const p = parseVec3(rawPos, "--pos", usage);
      if (isParseError(p)) return p;
      pos = p;
    }

    const rawTarget = parsed.valueFlags.get("--target");
    let target: Vec3 | undefined;
    if (rawTarget !== undefined) {
      const p = parseVec3(rawTarget, "--target", usage);
      if (isParseError(p)) return p;
      target = p;
    }

    const rawFov = parsed.valueFlags.get("--fov");
    let fov: number | undefined;
    if (rawFov !== undefined) {
      const p = parseStrictFiniteNumber(rawFov, "--fov", usage);
      if (typeof p !== "number") return p;
      fov = p;
    }

    return {
      ok: true,
      command: {
        kind: "camera.set",
        file,
        ...(pos !== undefined ? { pos } : {}),
        ...(target !== undefined ? { target } : {}),
        ...(fov !== undefined ? { fov } : {}),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  return fail(`Unknown camera subcommand: '${sub}'.`, COMMAND_USAGE.camera);
}

function parsePhysicsCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "physics", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "bake") {
    const usage = COMMAND_USAGE["physics bake"];
    const parsed = tokenizeCommandArgs(rest, PHYSICS_BAKE_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "physics bake", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;

    const rawStart = parsed.valueFlags.get("--start");
    if (rawStart === undefined) return fail("Missing required flag '--start'.", usage);
    const start = parseVec3(rawStart, "--start", usage);
    if (isParseError(start)) return start;

    let startVelocity: Vec3 | undefined;
    const rawStartVelocity = parsed.valueFlags.get("--start-velocity");
    if (rawStartVelocity !== undefined) {
      const p = parseVec3(rawStartVelocity, "--start-velocity", usage);
      if (isParseError(p)) return p;
      startVelocity = p;
    }

    let startYaw: number | undefined;
    const rawStartYaw = parsed.valueFlags.get("--start-yaw");
    if (rawStartYaw !== undefined) {
      const p = parseStrictFiniteNumber(rawStartYaw, "--start-yaw", usage);
      if (typeof p !== "number") return p;
      startYaw = p;
    }

    let startFrame: number | undefined;
    const rawStartFrame = parsed.valueFlags.get("--start-frame");
    if (rawStartFrame !== undefined) {
      const p = parseNonNegativeInt(rawStartFrame, "--start-frame", usage);
      if (typeof p !== "number") return p;
      startFrame = p;
    }

    let durationTicks: number | undefined;
    const rawDurationTicks = parsed.valueFlags.get("--duration-ticks");
    if (rawDurationTicks !== undefined) {
      const p = parseNonNegativeInt(rawDurationTicks, "--duration-ticks", usage);
      if (typeof p !== "number") return p;
      durationTicks = p;
    }

    let walkSpeed: number | undefined;
    const rawWalkSpeed = parsed.valueFlags.get("--walk-speed");
    if (rawWalkSpeed !== undefined) {
      const p = parseStrictFiniteNumber(rawWalkSpeed, "--walk-speed", usage);
      if (typeof p !== "number") return p;
      walkSpeed = p;
    }

    let sprintSpeed: number | undefined;
    const rawSprintSpeed = parsed.valueFlags.get("--sprint-speed");
    if (rawSprintSpeed !== undefined) {
      const p = parseStrictFiniteNumber(rawSprintSpeed, "--sprint-speed", usage);
      if (typeof p !== "number") return p;
      sprintSpeed = p;
    }

    const waypoints: Vec3[] = [];
    for (const raw of parsed.multiValueFlags.get("--waypoint") ?? []) {
      const p = parseVec3(raw, "--waypoint", usage);
      if (isParseError(p)) return p;
      waypoints.push(p);
    }

    const jumpTicks: number[] = [];
    for (const raw of parsed.multiValueFlags.get("--jump-tick") ?? []) {
      const p = parseNonNegativeInt(raw, "--jump-tick", usage);
      if (typeof p !== "number") return p;
      jumpTicks.push(p);
    }

    const knockback: { readonly tick: number; readonly impulse: Vec3 }[] = [];
    for (const raw of parsed.multiValueFlags.get("--knockback") ?? []) {
      const p = parseKnockbackFlag(raw, usage);
      if (isParseError(p)) return p;
      knockback.push(p);
    }

    return {
      ok: true,
      command: {
        kind: "physics.bake",
        file,
        start,
        ...(startVelocity !== undefined ? { startVelocity } : {}),
        ...(startYaw !== undefined ? { startYaw } : {}),
        ...(startFrame !== undefined ? { startFrame } : {}),
        ...(durationTicks !== undefined ? { durationTicks } : {}),
        ...(waypoints.length > 0 ? { waypoints } : {}),
        ...(jumpTicks.length > 0 ? { jumpTicks } : {}),
        ...(knockback.length > 0 ? { knockback } : {}),
        ...(walkSpeed !== undefined ? { walkSpeed } : {}),
        ...(sprintSpeed !== undefined ? { sprintSpeed } : {}),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  return fail(`Unknown physics subcommand: '${sub}'.`, COMMAND_USAGE.physics);
}

function parseFluidCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "fluid", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "simulate") {
    const usage = COMMAND_USAGE["fluid simulate"];
    const parsed = tokenizeCommandArgs(rest, FLUID_SIMULATE_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "fluid simulate", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;

    let maxTicks: number | undefined;
    const rawMaxTicks = parsed.valueFlags.get("--max-ticks");
    if (rawMaxTicks !== undefined) {
      const p = parsePositiveInt(rawMaxTicks, "--max-ticks", usage);
      if (typeof p !== "number") return p;
      maxTicks = p;
    }

    let dimension: "overworld" | "nether" | undefined;
    const rawDimension = parsed.valueFlags.get("--dimension");
    if (rawDimension !== undefined) {
      if (rawDimension !== "overworld" && rawDimension !== "nether") {
        return fail(
          `Invalid --dimension '${rawDimension}'. Expected one of: overworld, nether.`,
          usage
        );
      }
      dimension = rawDimension;
    }

    return {
      ok: true,
      command: {
        kind: "fluid.simulate",
        file,
        ...(maxTicks !== undefined ? { maxTicks } : {}),
        ...(dimension !== undefined ? { dimension } : {}),
        apply: parsed.booleanFlags.has("--apply"),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  return fail(`Unknown fluid subcommand: '${sub}'.`, COMMAND_USAGE.fluid);
}

function parseRedstoneCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "redstone", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "simulate") {
    const usage = COMMAND_USAGE["redstone simulate"];
    const parsed = tokenizeCommandArgs(rest, REDSTONE_SIMULATE_SPEC, usage);
    if (isParseError(parsed)) return parsed;
    if (parsed.helpRequested) {
      return { ok: true, command: { kind: "help", topic: "redstone simulate", json: parsed.booleanFlags.has("--json") } };
    }
    const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
    if (countErr !== undefined) return countErr;
    const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
    if (isParseError(file)) return file;

    let maxTicks: number | undefined;
    const rawMaxTicks = parsed.valueFlags.get("--max-ticks");
    if (rawMaxTicks !== undefined) {
      const p = parsePositiveInt(rawMaxTicks, "--max-ticks", usage);
      if (typeof p !== "number") return p;
      maxTicks = p;
    }

    const inputs: { readonly tick: number; readonly pos: Vec3; readonly action: "toggle" | "press" | "release" }[] = [];
    for (const raw of parsed.multiValueFlags.get("--input") ?? []) {
      const p = parseRedstoneInputFlag(raw, usage);
      if (isParseError(p)) return p;
      inputs.push(p);
    }

    return {
      ok: true,
      command: {
        kind: "redstone.simulate",
        file,
        ...(maxTicks !== undefined ? { maxTicks } : {}),
        ...(inputs.length > 0 ? { inputs } : {}),
        apply: parsed.booleanFlags.has("--apply"),
        json: parsed.booleanFlags.has("--json"),
      },
    };
  }

  return fail(`Unknown redstone subcommand: '${sub}'.`, COMMAND_USAGE.redstone);
}

function parseImportCommand(args: readonly string[]): ParseResult {
  if (args[0] === "-h" || args[0] === "--help") {
    return { ok: true, command: { kind: "help", topic: "import", json: args.includes("--json") } };
  }
  const usage = COMMAND_USAGE.import;
  const parsed = tokenizeCommandArgs(args, IMPORT_SPEC, usage);
  if (isParseError(parsed)) return parsed;
  if (parsed.helpRequested) {
    return { ok: true, command: { kind: "help", topic: "import", json: parsed.booleanFlags.has("--json") } };
  }
  const countErr = checkPositionalCount(parsed.positionals, 2, 2, usage);
  if (countErr !== undefined) return countErr;
  const file = requireNonEmpty(parsed.positionals[0], "<schematic-file>", usage);
  if (isParseError(file)) return file;
  const out = requireNonEmpty(parsed.positionals[1], "<out-scene>", usage);
  if (isParseError(out)) return out;

  let origin: Vec3 = [0, 0, 0];
  const rawOrigin = parsed.valueFlags.get("--origin");
  if (rawOrigin !== undefined) {
    const p = parseIntegerVec3(rawOrigin, "--origin", usage);
    if (isParseError(p)) return p;
    origin = p;
  }

  let fps: number | undefined;
  const rawFps = parsed.valueFlags.get("--fps");
  if (rawFps !== undefined) {
    const p = parsePositiveInt(rawFps, "--fps", usage);
    if (typeof p !== "number") return p;
    fps = p;
  }

  let durationFrames: number | undefined;
  const rawDuration = parsed.valueFlags.get("--duration-frames");
  if (rawDuration !== undefined) {
    const p = parsePositiveInt(rawDuration, "--duration-frames", usage);
    if (typeof p !== "number") return p;
    durationFrames = p;
  }

  return {
    ok: true,
    command: {
      kind: "import",
      file,
      out,
      origin,
      ...(fps !== undefined ? { fps } : {}),
      ...(durationFrames !== undefined ? { durationFrames } : {}),
      force: parsed.booleanFlags.has("--force"),
      json: parsed.booleanFlags.has("--json"),
    },
  };
}

function parseExportCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "export", json: args.includes("--json") } };
  }
  if (sub !== "mp4") {
    return fail(`Unknown export subcommand: '${sub}'.`, COMMAND_USAGE.export);
  }
  const usage = COMMAND_USAGE["export mp4"];
  const parsed = tokenizeCommandArgs(args.slice(1), EXPORT_MP4_SPEC, usage);
  if (isParseError(parsed)) return parsed;
  if (parsed.helpRequested) {
    return { ok: true, command: { kind: "help", topic: "export mp4", json: parsed.booleanFlags.has("--json") } };
  }
  const countErr = checkPositionalCount(parsed.positionals, 0, 0, usage);
  if (countErr !== undefined) return countErr;

  const rawFrames = parsed.valueFlags.get("--frames");
  if (rawFrames === undefined) return fail("Missing required flag '--frames'.", usage);
  const framesDir = requireNonEmpty(rawFrames, "--frames", usage);
  if (isParseError(framesDir)) return framesDir;

  const rawFps = parsed.valueFlags.get("--fps");
  if (rawFps === undefined) return fail("Missing required flag '--fps'.", usage);
  const fps = parseStrictFiniteNumber(rawFps, "--fps", usage);
  if (typeof fps !== "number") return fps;
  if (fps <= 0) {
    return fail(`Expected positive number (> 0) for --fps, got ${fps}.`, usage);
  }

  const rawOut = parsed.valueFlags.get("--out");
  if (rawOut === undefined) return fail("Missing required flag '--out'.", usage);
  const out = requireNonEmpty(rawOut, "--out", usage);
  if (isParseError(out)) return out;

  const rawPattern = parsed.valueFlags.get("--pattern");
  let pattern = "frame_%04d.png";
  if (rawPattern !== undefined) {
    const validPattern = requireNonEmpty(rawPattern, "--pattern", usage);
    if (isParseError(validPattern)) return validPattern;
    pattern = validPattern;
  }

  let crf = 18;
  const rawCrf = parsed.valueFlags.get("--crf");
  if (rawCrf !== undefined) {
    const p = parseStrictInt(rawCrf, "--crf", usage);
    if (typeof p !== "number") return p;
    if (p < 0 || p > 51) {
      return fail(`Expected integer between 0 and 51 for --crf, got ${p}.`, usage);
    }
    crf = p;
  }

  const rawFfmpeg = parsed.valueFlags.get("--ffmpeg");
  let ffmpeg = "ffmpeg";
  if (rawFfmpeg !== undefined) {
    const validFfmpeg = requireNonEmpty(rawFfmpeg, "--ffmpeg", usage);
    if (isParseError(validFfmpeg)) return validFfmpeg;
    ffmpeg = validFfmpeg;
  }

  return {
    ok: true,
    command: {
      kind: "export.mp4",
      framesDir,
      out,
      fps,
      pattern,
      crf,
      ffmpeg,
      json: parsed.booleanFlags.has("--json"),
    },
  };
}

/**
 * Strictly parses CLI arguments (excluding node and script path).
 */
export function parseArgv(argv: readonly string[]): ParseResult {
  const first = argv[0];
  if (first === undefined || first === "-h" || first === "--help" || first === "help") {
    return { ok: true, command: { kind: "help", json: argv.includes("--json") } };
  }
  if (first === "-v" || first === "--version") {
    if (argv.length > 2 || (argv.length === 2 && argv[1] !== "--json")) {
      return fail(`Unexpected extra argument(s) for '${first}'.`, GLOBAL_USAGE);
    }
    return { ok: true, command: { kind: "version", json: argv.includes("--json") } };
  }

  const rest = argv.slice(1);

  switch (first) {
    case "scene":
      return parseSceneCommand(rest);
    case "entity":
      return parseEntityCommand(rest);
    case "block":
      return parseBlockCommand(rest);
    case "kf":
      return parseKfCommand(rest);
    case "camera":
      return parseCameraCommand(rest);
    case "physics":
      return parsePhysicsCommand(rest);
    case "fluid":
      return parseFluidCommand(rest);
    case "redstone":
      return parseRedstoneCommand(rest);
    case "import":
      return parseImportCommand(rest);
    case "export":
      return parseExportCommand(rest);
    case "apply": {
      const usage = COMMAND_USAGE.apply;
      const parsed = tokenizeCommandArgs(rest, JSON_ONLY_SPEC, usage);
      if (isParseError(parsed)) return parsed;
      if (parsed.helpRequested) {
        return { ok: true, command: { kind: "help", topic: "apply", json: parsed.booleanFlags.has("--json") } };
      }
      const countErr = checkPositionalCount(parsed.positionals, 2, 2, usage);
      if (countErr !== undefined) return countErr;
      const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
      if (isParseError(file)) return file;
      const opsFile = requireNonEmpty(parsed.positionals[1], "<ops.json>", usage);
      if (isParseError(opsFile)) return opsFile;
      return {
        ok: true,
        command: {
          kind: "apply",
          file,
          opsFile,
          json: parsed.booleanFlags.has("--json"),
        },
      };
    }
    case "validate": {
      const usage = COMMAND_USAGE.validate;
      const parsed = tokenizeCommandArgs(rest, JSON_ONLY_SPEC, usage);
      if (isParseError(parsed)) return parsed;
      if (parsed.helpRequested) {
        return { ok: true, command: { kind: "help", topic: "validate", json: parsed.booleanFlags.has("--json") } };
      }
      const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
      if (countErr !== undefined) return countErr;
      const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
      if (isParseError(file)) return file;
      return {
        ok: true,
        command: {
          kind: "validate",
          file,
          json: parsed.booleanFlags.has("--json"),
        },
      };
    }
    case "eval": {
      const usage = COMMAND_USAGE.eval;
      const parsed = tokenizeCommandArgs(rest, EVAL_SPEC, usage);
      if (isParseError(parsed)) return parsed;
      if (parsed.helpRequested) {
        return { ok: true, command: { kind: "help", topic: "eval", json: parsed.booleanFlags.has("--json") } };
      }
      const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
      if (countErr !== undefined) return countErr;
      const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
      if (isParseError(file)) return file;
      const rawFrame = parsed.valueFlags.get("--frame");
      if (rawFrame === undefined) {
        return fail("Missing required flag '--frame'.", usage);
      }
      const frame = parseStrictFiniteNumber(rawFrame, "--frame", usage);
      if (typeof frame !== "number") return frame;
      return {
        ok: true,
        command: {
          kind: "eval",
          file,
          frame,
          json: parsed.booleanFlags.has("--json"),
        },
      };
    }
    case "serve": {
      const usage = COMMAND_USAGE.serve;
      const parsed = tokenizeCommandArgs(rest, SERVE_SPEC, usage);
      if (isParseError(parsed)) return parsed;
      if (parsed.helpRequested) {
        return { ok: true, command: { kind: "help", topic: "serve", json: parsed.booleanFlags.has("--json") } };
      }
      const countErr = checkPositionalCount(parsed.positionals, 1, 1, usage);
      if (countErr !== undefined) return countErr;
      const file = requireNonEmpty(parsed.positionals[0], "<file>", usage);
      if (isParseError(file)) return file;

      let port: number | undefined;
      const rawPort = parsed.valueFlags.get("--port");
      if (rawPort !== undefined) {
        const parsedPort = parseStrictInt(rawPort, "--port", usage);
        if (typeof parsedPort !== "number") return parsedPort;
        if (parsedPort < 0 || parsedPort > 65535) {
          return fail(`Expected port between 0 and 65535 for --port, got ${parsedPort}.`, usage);
        }
        port = parsedPort;
      }

      let host: string | undefined;
      const rawHost = parsed.valueFlags.get("--host");
      if (rawHost !== undefined) {
        const validHost = requireNonEmpty(rawHost, "--host", usage);
        if (isParseError(validHost)) return validHost;
        host = validHost;
      }

      return {
        ok: true,
        command: {
          kind: "serve",
          file,
          ...(host !== undefined ? { host } : {}),
          ...(port !== undefined ? { port } : {}),
          json: parsed.booleanFlags.has("--json"),
        },
      };
    }
    default:
      return fail(`Unknown command: '${first}'.`, GLOBAL_USAGE);
  }
}
