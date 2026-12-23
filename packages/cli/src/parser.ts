import type { Vec3 } from "@minecraft-animation-engine/core";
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
      readonly kind: "block.set";
      readonly file: string;
      readonly pos: Vec3;
      readonly blockId: string;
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
}

interface TokenizedArgs {
  readonly helpRequested: boolean;
  readonly positionals: string[];
  readonly booleanFlags: Set<string>;
  readonly valueFlags: Map<string, string>;
}

function tokenizeCommandArgs(
  args: readonly string[],
  spec: FlagSpec,
  usage: string
): TokenizedArgs | ParseError {
  const positionals: string[] = [];
  const booleanFlags = new Set<string>();
  const valueFlags = new Map<string, string>();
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

  return { helpRequested, positionals, booleanFlags, valueFlags };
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

const SCENE_INIT_SPEC: FlagSpec = {
  booleanFlags: new Set(["--force", "--json"]),
  valueFlags: new Set(["--fps", "--duration-frames"]),
};

const SCENE_META_SPEC: FlagSpec = {
  booleanFlags: new Set(["--json"]),
  valueFlags: new Set(["--fps", "--duration-frames"]),
};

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

  return fail(`Unknown scene subcommand: '${sub}'.`, COMMAND_USAGE.scene);
}

function parseBlockCommand(args: readonly string[]): ParseResult {
  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    return { ok: true, command: { kind: "help", topic: "block", json: args.includes("--json") } };
  }
  const rest = args.slice(1);

  if (sub === "set") {
    const usage = COMMAND_USAGE["block set"];
    const parsed = tokenizeCommandArgs(rest, JSON_ONLY_SPEC, usage);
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

    return {
      ok: true,
      command: {
        kind: "block.set",
        file,
        pos: [x, y, z],
        blockId,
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
    const parsed = tokenizeCommandArgs(rest, JSON_ONLY_SPEC, usage);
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

    return {
      ok: true,
      command: {
        kind: "block.fill",
        file,
        from: [x1, y1, z1],
        to: [x2, y2, z2],
        blockId,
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
    case "block":
      return parseBlockCommand(rest);
    case "kf":
      return parseKfCommand(rest);
    case "camera":
      return parseCameraCommand(rest);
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
