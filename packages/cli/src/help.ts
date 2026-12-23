/**
 * Help text and canonical usage strings for `mc-anim`.
 */

export type HelpTopic =
  | "scene"
  | "scene init"
  | "scene meta"
  | "scene upgrade-v2"
  | "entity"
  | "entity add"
  | "entity list"
  | "entity remove"
  | "entity kf"
  | "entity kf set"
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
  | "serve"
  | "physics"
  | "physics bake"
  | "fluid"
  | "fluid simulate"
  | "redstone"
  | "redstone simulate"
  | "import"
  | "export"
  | "export mp4";

export const COMMAND_USAGE: Readonly<Record<HelpTopic, string>> = {
  scene: "mc-anim scene <init|meta|upgrade-v2> ...",
  "scene init":
    "mc-anim scene init <file> [--fps <n>] [--duration-frames <n>] [--force] [--json]",
  "scene meta":
    "mc-anim scene meta <file> [--fps <n>] [--duration-frames <n>] [--json]",
  "scene upgrade-v2": "mc-anim scene upgrade-v2 <file> [--json]",
  entity: "mc-anim entity <add|list|remove|kf> ...",
  "entity add":
    "mc-anim entity add <file> --id <id> --kind <kind> [--pos <x,y,z>] [--skin <skin>] [--held-item <item>] [--expression <expr>] [--cape <none|cape|elytra>] [--variant <classic|slim>] [--json]",
  "entity list": "mc-anim entity list <file> [--json]",
  "entity remove": "mc-anim entity remove <file> --id <id> [--json]",
  "entity kf": "mc-anim entity kf <set> ...",
  "entity kf set":
    "mc-anim entity kf set <file> --id <id> --part <partId> <pos|rot> --frame <n> --value <x,y,z> [--easing <mode>] [--json]",
  block: "mc-anim block <set|remove|fill> ...",
  "block set":
    "mc-anim block set <file> <x> <y> <z> <blockId> [--props <json>] [--json]",
  "block remove": "mc-anim block remove <file> <x> <y> <z> [--json]",
  "block fill":
    "mc-anim block fill <file> <x1> <y1> <z1> <x2> <y2> <z2> <blockId> [--props <json>] [--json]",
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
  physics: "mc-anim physics <bake> ...",
  "physics bake":
    "mc-anim physics bake <file> --start <x,y,z> [--start-velocity <x,y,z>] [--start-yaw <deg>] [--start-frame <int>] [--duration-ticks <int>] [--waypoint <x,y,z>]... [--jump-tick <int>]... [--knockback <tick:x,y,z>]... [--walk-speed <num>] [--sprint-speed <num>] [--json]",
  fluid: "mc-anim fluid <simulate> ...",
  "fluid simulate":
    "mc-anim fluid simulate <file> [--max-ticks <int>] [--dimension <overworld|nether>] [--apply] [--json]",
  redstone: "mc-anim redstone <simulate> ...",
  "redstone simulate":
    "mc-anim redstone simulate <file> [--max-ticks <int>] [--input <tick:x,y,z:toggle|press|release>]... [--apply] [--json]",
  import:
    "mc-anim import <schematic-file> <out-scene> [--origin <x,y,z>] [--fps <int>] [--duration-frames <int>] [--force] [--json]",
  export: "mc-anim export <mp4> ...",
  "export mp4":
    "mc-anim export mp4 --frames <dir> --fps <num> --out <file> [--pattern <printf-pattern>] [--crf <0..51>] [--ffmpeg <path>] [--json]",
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
    `  ${COMMAND_USAGE["scene upgrade-v2"]}`,
    `  ${COMMAND_USAGE.entity}`,
    `  ${COMMAND_USAGE["entity add"]}`,
    `  ${COMMAND_USAGE["entity list"]}`,
    `  ${COMMAND_USAGE["entity remove"]}`,
    `  ${COMMAND_USAGE["entity kf set"]}`,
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
    `  ${COMMAND_USAGE.physics}`,
    `  ${COMMAND_USAGE["physics bake"]}`,
    `  ${COMMAND_USAGE.fluid}`,
    `  ${COMMAND_USAGE["fluid simulate"]}`,
    `  ${COMMAND_USAGE.redstone}`,
    `  ${COMMAND_USAGE["redstone simulate"]}`,
    `  ${COMMAND_USAGE.import}`,
    `  ${COMMAND_USAGE.export}`,
    `  ${COMMAND_USAGE["export mp4"]}`,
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
    "  - block set/fill --props must be a JSON object whose values are all strings (e.g. {\"axis\":\"x\"}).",
    "  - schemaVersion 2 scenes use entity commands; v1-only commands report a clear error.",
    "  - `validate` and `eval` support both schemaVersion 1 and 2 scenes.",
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
    "  init        Create a new scene JSON file",
    "  meta        Read or update scene metadata (fps, duration-frames)",
    "  upgrade-v2  Upgrade a schemaVersion 1 scene to schemaVersion 2 (entities)",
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

  "scene upgrade-v2": [
    "Upgrade a schemaVersion 1 scene file to schemaVersion 2 in place.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["scene upgrade-v2"]}`,
    "",
    "The v1 Steve rig becomes a single \"steve\" entity; steve.* tracks are",
    "remapped to entities.steve.* and camera tracks remain top-level.",
  ].join("\n"),

  entity: [
    "Manage entities in a schemaVersion 2 scene.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.entity}`,
    "",
    "Subcommands:",
    "  add     Add an entity with a rig for its kind",
    "  list    List entities",
    "  remove  Remove an entity by id",
    "  kf      Manage entity keyframes",
  ].join("\n"),

  "entity add": [
    "Add a new entity to a schemaVersion 2 scene.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["entity add"]}`,
    "",
    "Options:",
    "  --id <id>              Unique entity id (required)",
    "  --kind <kind>          Entity kind (required): steve, alex, creeper, villager, enderman, spider, pig, cow, chicken",
    "  --pos <x,y,z>          Entity root position (default 0,0,0)",
    "  --skin <skin>          Skin preset: steve, alex, zombie, skeleton, creeper",
    "  --held-item <item>     Held item identifier",
    "  --expression <expr>    Facial expression identifier",
    "  --cape <mode>          Cape: none, cape, elytra",
    "  --variant <variant>    Variant: classic, slim",
    "  --json                 Emit JSON output",
    "  -h, --help             Show this help message",
  ].join("\n"),

  "entity list": [
    "List entities in a schemaVersion 2 scene.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["entity list"]}`,
  ].join("\n"),

  "entity remove": [
    "Remove an entity by id from a schemaVersion 2 scene.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["entity remove"]}`,
  ].join("\n"),

  "entity kf": [
    "Manage keyframes for entities in a schemaVersion 2 scene.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["entity kf"]}`,
    "",
    "Subcommands:",
    "  set  Add or update an entity keyframe",
  ].join("\n"),

  "entity kf set": [
    "Add or update a keyframe for an entity part.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["entity kf set"]}`,
    "",
    "Arguments:",
    "  <pos|rot>  Use pos with --part root for the entity root position track,",
    "             or rot for a part rotation track.",
    "",
    "Options:",
    "  --id <id>           Entity id (required)",
    "  --part <partId>     Rig part id (required; root for pos)",
    "  --frame <n>         Integer frame index (required)",
    "  --value <x,y,z>     Finite Vec3 value (required)",
    "  --easing <mode>     Optional easing (step, linear, easeIn, easeOut, easeInOut; default linear)",
    "  --json              Emit JSON output",
    "  -h, --help          Show this help message",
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
    "",
    "Options:",
    "  --props <json>  Block state properties as a JSON object whose values are all strings (e.g. '{\"axis\":\"x\"}')",
    "  --json          Emit JSON output",
    "  -h, --help      Show this help message",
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
    "",
    "Options:",
    "  --props <json>  Block state properties as a JSON object whose values are all strings (e.g. '{\"axis\":\"x\"}')",
    "  --json          Emit JSON output",
    "  -h, --help      Show this help message",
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

  physics: [
    "Deterministic player physics simulation baked into keyframes.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.physics}`,
    "",
    "Subcommands:",
    "  bake  Simulate player movement at 20 TPS and bake steve keyframes",
  ].join("\n"),

  "physics bake": [
    "Deterministically simulate player movement and bake the result into the scene keyframes.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["physics bake"]}`,
    "",
    "Options:",
    "  --start <x,y,z>             Starting feet position (required)",
    "  --start-velocity <x,y,z>    Initial velocity (finite numbers)",
    "  --start-yaw <deg>           Initial yaw in degrees (finite number)",
    "  --start-frame <int>         First scene frame to key (non-negative integer; default 0)",
    "  --duration-ticks <int>      Simulation length in 20 TPS ticks (non-negative integer)",
    "  --waypoint <x,y,z>          Walk target; repeatable",
    "  --jump-tick <int>           Tick on which to jump; repeatable (non-negative integer)",
    "  --knockback <tick:x,y,z>    Impulse at tick; repeatable (non-negative tick, finite vec3)",
    "  --walk-speed <num>          Walk speed in blocks/second (finite number)",
    "  --sprint-speed <num>        Sprint speed in blocks/second (finite number)",
    "  --json                      Emit JSON output",
    "  -h, --help                  Show this help message",
  ].join("\n"),

  fluid: [
    "Deterministic water and lava flow simulation.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.fluid}`,
    "",
    "Subcommands:",
    "  simulate  Simulate fluid flow snapshots; optionally apply the final state",
  ].join("\n"),

  "fluid simulate": [
    "Deterministically simulate water and lava flow over game ticks.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["fluid simulate"]}`,
    "",
    "Options:",
    "  --max-ticks <int>            Number of game ticks to simulate (positive integer; default 200)",
    "  --dimension <dimension>      overworld (default) or nether (affects lava spread)",
    "  --apply                      Apply the final fluid state to the scene file",
    "  --json                       Emit JSON output",
    "  -h, --help                   Show this help message",
  ].join("\n"),

  redstone: [
    "Deterministic redstone power, delay, piston, and TNT simulation.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.redstone}`,
    "",
    "Subcommands:",
    "  simulate  Simulate redstone ticks and events; optionally apply the final state",
  ].join("\n"),

  "redstone simulate": [
    "Deterministically simulate redstone components and inputs over redstone ticks.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["redstone simulate"]}`,
    "",
    "Options:",
    "  --max-ticks <int>                           Number of redstone ticks to simulate (positive integer; default 40)",
    "  --input <tick:x,y,z:action>                 Input at tick and integer position; repeatable; action is toggle, press, or release",
    "  --apply                                     Apply the final redstone state to the scene file",
    "  --json                                      Emit JSON output",
    "  -h, --help                                  Show this help message",
  ].join("\n"),

  import: [
    "Import a Sponge .schem (v2/v3) or structure .nbt file into a new schemaVersion 1 scene.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.import}`,
    "",
    "Arguments:",
    "  <schematic-file>  Gzipped or raw NBT schematic file",
    "  <out-scene>       Output scene JSON path",
    "",
    "Options:",
    "  --origin <x,y,z>        Integer offset added to imported block positions (default 0,0,0; negatives allowed)",
    "  --fps <n>               Scene frames per second (positive integer)",
    "  --duration-frames <n>   Scene duration in frames (positive integer)",
    "  --force                 Overwrite existing output file if it exists",
    "  --json                  Emit JSON output",
    "  -h, --help              Show this help message",
  ].join("\n"),

  export: [
    "Export rendered frame sequences to video.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE.export}`,
    "",
    "Subcommands:",
    "  mp4  Encode a numbered PNG frame sequence to MP4 via ffmpeg",
  ].join("\n"),

  "export mp4": [
    "Encode a numbered frame directory to H.264 MP4 using ffmpeg.",
    "",
    "Usage:",
    `  ${COMMAND_USAGE["export mp4"]}`,
    "",
    "Options:",
    "  --frames <dir>              Directory containing rendered frames (required)",
    "  --fps <num>                 Input frame rate, finite number > 0 (required)",
    "  --out <file>                Output MP4 path (required)",
    "  --pattern <pattern>         printf frame pattern (default frame_%04d.png)",
    "  --crf <int>                 H.264 CRF integer 0..51 (default 18)",
    "  --ffmpeg <path>             ffmpeg executable path (default ffmpeg on PATH)",
    "  --json                      Emit JSON output",
    "  -h, --help                  Show this help message",
  ].join("\n"),
};

export function formatCommandHelp(topic: HelpTopic): string {
  return COMMAND_DETAILS[topic];
}
