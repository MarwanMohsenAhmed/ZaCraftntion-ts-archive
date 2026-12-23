/**
 * Help text and canonical usage strings for `mc-anim`.
 */

export type HelpTopic =
  | "scene"
  | "scene init"
  | "scene meta"
  | "block"
  | "block set"
  | "block remove"
  | "block fill"
  | "kf"
  | "kf set"
  | "kf remove"
  | "kf list"
  | "camera"
  | "camera set"
  | "apply"
  | "validate"
  | "eval"
  | "serve";

export const COMMAND_USAGE: Readonly<Record<HelpTopic, string>> = {
  scene: "mc-anim scene <init|meta> ...",
  "scene init":
    "mc-anim scene init <file> [--fps <n>] [--duration-frames <n>] [--force] [--json]",
  "scene meta":
    "mc-anim scene meta <file> [--fps <n>] [--duration-frames <n>] [--json]",
  block: "mc-anim block <set|remove|fill> ...",
  "block set": "mc-anim block set <file> <x> <y> <z> <blockId> [--json]",
  "block remove": "mc-anim block remove <file> <x> <y> <z> [--json]",
  "block fill":
    "mc-anim block fill <file> <x1> <y1> <z1> <x2> <y2> <z2> <blockId> [--json]",
  kf: "mc-anim kf <set|remove|list> ...",
  "kf set":
    "mc-anim kf set <file> <targetPath> --frame <n> --value <x,y,z|number> [--easing <mode>] [--json]",
  "kf remove": "mc-anim kf remove <file> <targetPath> --frame <n> [--json]",
  "kf list": "mc-anim kf list <file> [targetPath] [--json]",
  camera: "mc-anim camera <set> ...",
  "camera set":
    "mc-anim camera set <file> [--pos <x,y,z>] [--target <x,y,z>] [--fov <n>] [--json]",
  apply: "mc-anim apply <file> <ops.json> [--json]",
  validate: "mc-anim validate <file> [--json]",
  eval: "mc-anim eval <file> --frame <n> [--json]",
  serve: "mc-anim serve <file> [--port <n>] [--host <host>] [--json]",
};

export const GLOBAL_USAGE = "mc-anim <command> [options]";

export function formatGlobalHelp(version: string): string {
  return [
    `mc-anim v${version} — Minecraft Animation Engine CLI`,
    "",
    "Usage:",
    `  ${GLOBAL_USAGE}`,
    "",
    "Commands:",
    `  ${COMMAND_USAGE["scene init"]}`,
    `  ${COMMAND_USAGE["scene meta"]}`,
    `  ${COMMAND_USAGE["block set"]}`,
    `  ${COMMAND_USAGE["block remove"]}`,
    `  ${COMMAND_USAGE["block fill"]}`,
    `  ${COMMAND_USAGE["kf set"]}`,
    `  ${COMMAND_USAGE["kf remove"]}`,
    `  ${COMMAND_USAGE["kf list"]}`,
    `  ${COMMAND_USAGE["camera set"]}`,
    `  ${COMMAND_USAGE.apply}`,
    `  ${COMMAND_USAGE.validate}`,
    `  ${COMMAND_USAGE.eval}`,
    `  ${COMMAND_USAGE.serve}`,
    "",
    "Global Options:",
    "  -h, --help       Show help (globally or for a specific command)",
    "  -v, --version    Show CLI version",
    "  --json           Emit machine-readable JSON output",
    "",
    "Notes:",
    "  - Flags accept both '--flag value' and '--flag=value' syntax.",
    "  - Negative numbers (e.g. -10, -64, -3,1.5,-2) are accepted as values.",
    "  - Coordinates, --fps, --duration-frames, and kf --frame require integers.",
    "  - Vec3 components (x,y,z), --fov, and eval --frame accept finite numbers.",
  ].join("\n");
}

const COMMAND_DETAILS: Readonly<Record<HelpTopic, string>> = {
  scene: [
    "Manage scene files and metadata.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.scene}`,
    "",
    "Subcommands:",
    "  init   Create a new scene JSON file",
    "  meta   Read or update scene metadata (fps, duration-frames)",
  ].join("\n"),

  "scene init": [
    "Initialize a new scene JSON file.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["scene init"]}`,
    "",
    "Options:",
    "  --fps <n>              Frames per second (positive integer)",
    "  --duration-frames <n>  Total duration in frames (positive integer)",
    "  --force                Overwrite existing file if it exists",
    "  --json                 Emit JSON output",
    "  -h, --help             Show this help message",
  ].join("\n"),

  "scene meta": [
    "Inspect or update scene metadata. Without flags, prints current metadata.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["scene meta"]}`,
    "",
    "Options:",
    "  --fps <n>              Set frames per second (positive integer)",
    "  --duration-frames <n>  Set total duration in frames (positive integer)",
    "  --json                 Emit JSON output",
    "  -h, --help             Show this help message",
  ].join("\n"),

  block: [
    "Manipulate blocks in a scene.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.block}`,
    "",
    "Subcommands:",
    "  set      Place a single block at integer coordinates",
    "  remove   Remove a block at integer coordinates",
    "  fill     Fill an axis-aligned box with a block",
  ].join("\n"),

  "block set": [
    "Place a block at (x, y, z). Setting minecraft:air removes the block.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["block set"]}`,
  ].join("\n"),

  "block remove": [
    "Remove a block at (x, y, z).",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["block remove"]}`,
  ].join("\n"),

  "block fill": [
    "Fill an inclusive axis-aligned box from (x1, y1, z1) to (x2, y2, z2).",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["block fill"]}`,
  ].join("\n"),

  kf: [
    "Manage animation keyframes.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.kf}`,
    "",
    "Subcommands:",
    "  set     Add or update a keyframe",
    "  remove  Remove a keyframe at a frame",
    "  list    List keyframes (optionally filtered by targetPath)",
  ].join("\n"),

  "kf set": [
    "Add or update a keyframe for targetPath at the given integer frame.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["kf set"]}`,
    "",
    "Options:",
    "  --frame <n>              Integer frame index (required)",
    "  --value <x,y,z|number>   Finite number or 3-component vector (required)",
    "  --easing <mode>          Optional easing (step, linear, easeIn, easeOut, easeInOut)",
    "  --json                   Emit JSON output",
    "  -h, --help               Show this help message",
  ].join("\n"),

  "kf remove": [
    "Remove a keyframe for targetPath at the given integer frame.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["kf remove"]}`,
  ].join("\n"),

  "kf list": [
    "List keyframes in a scene, optionally filtered by targetPath.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["kf list"]}`,
  ].join("\n"),

  camera: [
    "Inspect or configure the default scene camera.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.camera}`,
    "",
    "Subcommands:",
    "  set  Show or update camera position, target, and/or vertical FOV",
  ].join("\n"),

  "camera set": [
    "Show or update default camera properties. Without flags, prints current camera.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["camera set"]}`,
    "",
    "Options:",
    "  --pos <x,y,z>     Camera position (3 finite numbers)",
    "  --target <x,y,z>  Camera look-at target (3 finite numbers)",
    "  --fov <n>         Vertical field of view in degrees (finite number, 1..179)",
    "  --json            Emit JSON output",
    "  -h, --help        Show this help message",
  ].join("\n"),

  apply: [
    "Apply an atomic batch of operations from an ops JSON file (array or { ops: [...] }).",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.apply}`,
  ].join("\n"),

  validate: [
    "Validate a scene JSON file against schemaVersion 1.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.validate}`,
  ].join("\n"),

  eval: [
    "Deterministically evaluate a scene at a specific finite frame.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.eval}`,
  ].join("\n"),

  serve: [
    "Start the local Live Reload HTTP/WebSocket server and read-only 3D viewport.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.serve}`,
    "",
    "Options:",
    "  --port <n>     TCP port to bind (0..65535; default 4173, 0 = ephemeral)",
    "  --host <host>  Host interface to bind (default 127.0.0.1)",
    "  --json         Emit JSON startup message",
    "  -h, --help     Show this help message",
  ].join("\n"),
};

export function formatCommandHelp(topic: HelpTopic): string {
  return COMMAND_DETAILS[topic];
}
