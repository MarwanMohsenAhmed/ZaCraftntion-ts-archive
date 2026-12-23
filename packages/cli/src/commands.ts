import { readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  EASING_MODES,
  ENTITY_CAPES,
  ENTITY_KINDS,
  ENTITY_SKIN_PRESETS,
  ENTITY_VARIANTS,
  TRACK_TARGET_PATHS,
  applyOp,
  bakePhysicsToKeyframes,
  createDefaultScene,
  createEntityRig,
  evaluateScene,
  evaluateSceneV2,
  simulateFluids,
  simulateRedstone,
  upgradeSceneV1ToV2,
  validateScene,
  validateSceneV2,
  type CameraDefaults,
  type EasingMode,
  type EntityDef,
  type NonBatchOperation,
  type Operation,
  type Scene,
  type SceneV2,
  type TrackTargetPath,
  type Vec3,
} from "@minecraft-animation-engine/core";
import { formatCommandHelp, formatGlobalHelp } from "./help.js";
import {
  CliError,
  formatValidationIssue,
  readAnySceneFile,
  readJsonFile,
  readOpsFile,
  readSceneFile,
  writeSceneFileAtomic,
} from "./io.js";
import { CLI_VERSION, parseArgv, type ParsedCommand } from "./parser.js";
import { parseSchematic, type ImportedSchematic } from "./schematic.js";
import { startServeServer } from "./serve.js";
import { buildFfmpegArgs, parseFramePattern, runFfmpeg } from "./videoExport.js";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const VALID_TRACK_PATHS: ReadonlySet<string> = new Set<string>(TRACK_TARGET_PATHS);
const VALID_EASINGS: ReadonlySet<string> = new Set<string>(EASING_MODES);
const ENTITY_ID_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readV2SceneFile(filePath: string): Promise<SceneV2> {
  const anyScene = await readAnySceneFile(filePath);
  if (anyScene.version !== 2) {
    throw new CliError(
      `Scene is schemaVersion 1; this command requires schemaVersion 2 (use scene upgrade-v2).`,
      { code: "UNSUPPORTED_SCHEMA_VERSION" }
    );
  }
  return anyScene.scene;
}

function assertValidSceneV2(scene: SceneV2): void {
  const validation = validateSceneV2(scene);
  if (!validation.valid) {
    throw new CliError(
      `Invalid scene (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}).`,
      {
        code: "INVALID_SCENE",
        details: validation.issues.map(formatValidationIssue),
      }
    );
  }
}

function summarizeEntity(entity: EntityDef): Record<string, unknown> {
  return {
    id: entity.id,
    kind: entity.kind,
    position: entity.position,
    rotationDeg: entity.rotationDeg,
    ...(entity.skin !== undefined ? { skin: entity.skin } : {}),
    ...(entity.heldItem !== undefined ? { heldItem: entity.heldItem } : {}),
    ...(entity.expression !== undefined ? { expression: entity.expression } : {}),
    ...(entity.cape !== undefined ? { cape: entity.cape } : {}),
    ...(entity.variant !== undefined ? { variant: entity.variant } : {}),
    partCount: entity.rig.parts.length,
    trackCount: entity.tracks.length,
  };
}

function toJsonLine(payload: unknown): string {
  return `${JSON.stringify(payload)}\n`;
}

function formatVec3(vec: Vec3): string {
  return `[${vec[0]}, ${vec[1]}, ${vec[2]}]`;
}

function formatCameraLine(camera: CameraDefaults): string {
  return `camera pos=${formatVec3(camera.pos)} target=${formatVec3(camera.target)} fov=${camera.fov}`;
}

function formatSuccess(
  json: boolean,
  payload: unknown,
  humanText: string
): CommandResult {
  return {
    exitCode: 0,
    stdout: json ? toJsonLine(payload) : `${humanText}\n`,
    stderr: "",
  };
}

function formatFailure(err: unknown, json: boolean): CommandResult {
  const cliErr =
    err instanceof CliError
      ? err
      : new CliError(err instanceof Error ? err.message : String(err), {
          code: "UNEXPECTED_ERROR",
          exitCode: 1,
          cause: err,
        });

  if (json) {
    return {
      exitCode: cliErr.exitCode,
      stdout: "",
      stderr: toJsonLine({
        ok: false,
        error: {
          code: cliErr.code,
          message: cliErr.message,
          details: cliErr.details,
          ...(cliErr.usage !== undefined ? { usage: cliErr.usage } : {}),
        },
      }),
    };
  }

  const lines = [`Error: ${cliErr.message}`];
  for (const detail of cliErr.details) {
    lines.push(`  - ${detail}`);
  }
  if (cliErr.usage !== undefined) {
    lines.push(`Usage: ${cliErr.usage}`);
  }
  return {
    exitCode: cliErr.exitCode,
    stdout: "",
    stderr: `${lines.join("\n")}\n`,
  };
}

function applyOrThrow(scene: Scene, op: Operation): Scene {
  const result = applyOp(scene, op);
  if (!result.ok) {
    throw new CliError(result.error, {
      code: "APPLY_OP_FAILED",
      details: result.issues ? result.issues.map(formatValidationIssue) : [],
    });
  }
  return result.scene;
}

export async function executeCommand(
  command: ParsedCommand
): Promise<CommandResult> {
  try {
    switch (command.kind) {
      case "help": {
        const text =
          command.topic !== undefined
            ? formatCommandHelp(command.topic)
            : formatGlobalHelp(CLI_VERSION);
        return formatSuccess(
          command.json,
          { ok: true, command: "help", help: text },
          text
        );
      }

      case "version": {
        return formatSuccess(
          command.json,
          { ok: true, command: "version", version: CLI_VERSION },
          CLI_VERSION
        );
      }

      case "scene.init": {
        let scene = createDefaultScene();
        if (command.fps !== undefined || command.durationFrames !== undefined) {
          scene = applyOrThrow(scene, {
            type: "meta.set",
            ...(command.fps !== undefined ? { fps: command.fps } : {}),
            ...(command.durationFrames !== undefined
              ? { durationFrames: command.durationFrames }
              : {}),
          });
        }
        await writeSceneFileAtomic(command.file, scene, {
          allowOverwrite: command.force,
        });
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "scene init",
            file: command.file,
            meta: scene.meta,
          },
          `Initialized scene "${command.file}" (fps=${scene.meta.fps}, durationFrames=${scene.meta.durationFrames}).`
        );
      }

      case "scene.meta": {
        const scene = await readSceneFile(command.file);
        const hasUpdate =
          command.fps !== undefined || command.durationFrames !== undefined;

        if (!hasUpdate) {
          return formatSuccess(
            command.json,
            {
              ok: true,
              command: "scene meta",
              file: command.file,
              meta: scene.meta,
            },
            `meta fps=${scene.meta.fps} durationFrames=${scene.meta.durationFrames} coordSystem=${scene.meta.coordSystem} rotationOrder=${scene.meta.rotationOrder}`
          );
        }

        const nextScene = applyOrThrow(scene, {
          type: "meta.set",
          ...(command.fps !== undefined ? { fps: command.fps } : {}),
          ...(command.durationFrames !== undefined
            ? { durationFrames: command.durationFrames }
            : {}),
        });
        await writeSceneFileAtomic(command.file, nextScene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "scene meta",
            file: command.file,
            updated: true,
            meta: nextScene.meta,
          },
          `Updated meta in "${command.file}" (fps=${nextScene.meta.fps}, durationFrames=${nextScene.meta.durationFrames}).`
        );
      }

      case "scene.upgradeV2": {
        const anyScene = await readAnySceneFile(command.file);
        if (anyScene.version === 2) {
          throw new CliError(
            `Scene "${command.file}" is already schemaVersion 2; nothing to upgrade.`,
            { code: "ALREADY_V2" }
          );
        }
        const upgraded = upgradeSceneV1ToV2(anyScene.scene as Scene);
        await writeSceneFileAtomic(command.file, upgraded);
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "scene upgrade-v2",
            file: command.file,
            schemaVersion: 2,
            entityCount: upgraded.entities.length,
          },
          `Upgraded "${command.file}" to schemaVersion 2 (entities=${upgraded.entities.length}).`
        );
      }

      case "entity.add": {
        const scene = await readV2SceneFile(command.file);
        if (!ENTITY_ID_RE.test(command.id)) {
          throw new CliError(
            `Invalid entity id "${command.id}". Expected /^[A-Za-z][A-Za-z0-9_-]*$/.`,
            { code: "INVALID_ENTITY_ID" }
          );
        }
        if (scene.entities.some((e) => e.id === command.id)) {
          throw new CliError(`Entity "${command.id}" already exists.`, {
            code: "DUPLICATE_ENTITY_ID",
          });
        }
        if (!(ENTITY_KINDS as readonly string[]).includes(command.entityKind)) {
          throw new CliError(
            `Invalid entity kind "${String(command.entityKind)}". Expected one of: ${ENTITY_KINDS.join(", ")}.`,
            { code: "INVALID_ENTITY_KIND" }
          );
        }
        if (command.skin !== undefined && !(ENTITY_SKIN_PRESETS as readonly string[]).includes(command.skin)) {
          throw new CliError(`Invalid skin "${String(command.skin)}".`, {
            code: "INVALID_ENTITY_SKIN",
          });
        }
        if (command.cape !== undefined && !(ENTITY_CAPES as readonly string[]).includes(command.cape)) {
          throw new CliError(`Invalid cape "${String(command.cape)}".`, {
            code: "INVALID_ENTITY_CAPE",
          });
        }
        if (command.variant !== undefined && !(ENTITY_VARIANTS as readonly string[]).includes(command.variant)) {
          throw new CliError(`Invalid variant "${String(command.variant)}".`, {
            code: "INVALID_ENTITY_VARIANT",
          });
        }

        const entity: EntityDef = {
          id: command.id,
          kind: command.entityKind,
          position: command.pos !== undefined ? [...command.pos] : [0, 0, 0],
          rotationDeg: [0, 0, 0],
          rig: createEntityRig(
            command.entityKind,
            command.variant !== undefined ? { variant: command.variant } : undefined
          ),
          tracks: [],
          ...(command.skin !== undefined ? { skin: command.skin } : {}),
          ...(command.heldItem !== undefined ? { heldItem: command.heldItem } : {}),
          ...(command.expression !== undefined ? { expression: command.expression } : {}),
          ...(command.cape !== undefined ? { cape: command.cape } : {}),
          ...(command.variant !== undefined ? { variant: command.variant } : {}),
        };
        scene.entities.push(entity);
        assertValidSceneV2(scene);
        await writeSceneFileAtomic(command.file, scene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "entity add",
            file: command.file,
            entityCount: scene.entities.length,
            entity: summarizeEntity(entity),
          },
          `Added entity "${entity.id}" (kind=${entity.kind}, parts=${entity.rig.parts.length}) to "${command.file}".`
        );
      }

      case "entity.list": {
        const scene = await readV2SceneFile(command.file);
        const summaries = scene.entities.map(summarizeEntity);
        const lines = scene.entities.map((e) => {
          const extras = [
            e.skin !== undefined ? ` skin=${e.skin}` : "",
            e.heldItem !== undefined ? ` heldItem=${e.heldItem}` : "",
            e.expression !== undefined ? ` expression=${e.expression}` : "",
            e.cape !== undefined ? ` cape=${e.cape}` : "",
            e.variant !== undefined ? ` variant=${e.variant}` : "",
          ].join("");
          return `${e.id} kind=${e.kind} pos=${formatVec3(e.position)} parts=${e.rig.parts.length}${extras}`;
        });
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "entity list",
            file: command.file,
            entities: summaries,
          },
          lines.length > 0 ? lines.join("\n") : "No entities."
        );
      }

      case "entity.remove": {
        const scene = await readV2SceneFile(command.file);
        const index = scene.entities.findIndex((e) => e.id === command.id);
        if (index === -1) {
          throw new CliError(`Entity "${command.id}" not found.`, {
            code: "ENTITY_NOT_FOUND",
          });
        }
        scene.entities.splice(index, 1);
        assertValidSceneV2(scene);
        await writeSceneFileAtomic(command.file, scene);
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "entity remove",
            file: command.file,
            id: command.id,
            removed: true,
            entityCount: scene.entities.length,
          },
          `Removed entity "${command.id}" from "${command.file}".`
        );
      }

      case "entity.kfSet": {
        const scene = await readV2SceneFile(command.file);
        const entity = scene.entities.find((e) => e.id === command.id);
        if (entity === undefined) {
          throw new CliError(`Entity "${command.id}" not found.`, {
            code: "ENTITY_NOT_FOUND",
          });
        }
        const easing = command.easing ?? "linear";
        if (!VALID_EASINGS.has(easing)) {
          throw new CliError(
            `Invalid easing "${String(easing)}". Expected one of: ${EASING_MODES.join(", ")}.`,
            { code: "INVALID_EASING" }
          );
        }
        let targetPath: string;
        if (command.mode === "pos") {
          if (command.part !== "root") {
            throw new CliError(
              `Only the "root" part supports entity pos tracks (got "${command.part}").`,
              { code: "INVALID_TARGET_PATH" }
            );
          }
          targetPath = `entities.${entity.id}.root.pos`;
        } else {
          if (!entity.rig.parts.some((p) => p.id === command.part)) {
            throw new CliError(
              `Unknown part "${command.part}" for entity "${entity.id}".`,
              { code: "UNKNOWN_PART" }
            );
          }
          targetPath = `entities.${entity.id}.${command.part}.rot`;
        }
        if (
          command.frame < 0 ||
          command.frame > scene.meta.durationFrames
        ) {
          throw new CliError(
            `Invalid kf frame ${command.frame}: must be an integer in [0, ${scene.meta.durationFrames}].`,
            { code: "INVALID_FRAME" }
          );
        }

        let track = entity.tracks.find((t) => t.targetPath === targetPath);
        if (track === undefined) {
          track = { targetPath, valueType: "vec3", keyframes: [] };
          entity.tracks.push(track);
        }
        const newKf = {
          frame: command.frame,
          value: [...command.value] as Vec3,
          easing: easing as EasingMode,
        };
        const existingIdx = track.keyframes.findIndex(
          (kf) => kf.frame === command.frame
        );
        if (existingIdx !== -1) {
          track.keyframes[existingIdx] = newKf;
        } else {
          track.keyframes.push(newKf);
          track.keyframes.sort((a, b) => a.frame - b.frame);
        }

        assertValidSceneV2(scene);
        await writeSceneFileAtomic(command.file, scene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "entity kf set",
            file: command.file,
            entityId: entity.id,
            part: command.part,
            mode: command.mode,
            targetPath,
            frame: command.frame,
            value: command.value,
            easing,
          },
          `Set entity keyframe ${targetPath} @ frame ${command.frame} in "${command.file}".`
        );
      }

      case "block.set": {
        const scene = await readSceneFile(command.file);
        const nextScene = applyOrThrow(scene, {
          type: "block.set",
          pos: command.pos,
          blockId: command.blockId,
          ...(command.props !== undefined ? { props: command.props } : {}),
        });
        await writeSceneFileAtomic(command.file, nextScene);

        const propsInfo =
          command.props !== undefined ? ` props=${JSON.stringify(command.props)}` : "";
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "block set",
            file: command.file,
            pos: command.pos,
            blockId: command.blockId,
            ...(command.props !== undefined ? { props: command.props } : {}),
            blockCount: nextScene.world.storage.blocks.length,
          },
          `Set block ${command.blockId} at ${formatVec3(command.pos)}${propsInfo} in "${command.file}".`
        );
      }

      case "block.remove": {
        const scene = await readSceneFile(command.file);
        const nextScene = applyOrThrow(scene, {
          type: "block.remove",
          pos: command.pos,
        });
        await writeSceneFileAtomic(command.file, nextScene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "block remove",
            file: command.file,
            pos: command.pos,
            blockCount: nextScene.world.storage.blocks.length,
          },
          `Removed block at ${formatVec3(command.pos)} in "${command.file}".`
        );
      }

      case "block.fill": {
        const scene = await readSceneFile(command.file);
        const nextScene = applyOrThrow(scene, {
          type: "block.fill",
          from: command.from,
          to: command.to,
          blockId: command.blockId,
          ...(command.props !== undefined ? { props: command.props } : {}),
        });
        await writeSceneFileAtomic(command.file, nextScene);

        const propsInfo =
          command.props !== undefined ? ` props=${JSON.stringify(command.props)}` : "";
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "block fill",
            file: command.file,
            from: command.from,
            to: command.to,
            blockId: command.blockId,
            ...(command.props !== undefined ? { props: command.props } : {}),
            blockCount: nextScene.world.storage.blocks.length,
          },
          `Filled ${formatVec3(command.from)}..${formatVec3(command.to)} with ${command.blockId}${propsInfo} in "${command.file}".`
        );
      }

      case "kf.set": {
        const scene = await readSceneFile(command.file);
        const op = {
          type: "kf.set",
          targetPath: command.targetPath as TrackTargetPath,
          frame: command.frame,
          value: command.value,
          ...(command.easing !== undefined
            ? { easing: command.easing as EasingMode }
            : {}),
        } as Operation;
        const nextScene = applyOrThrow(scene, op);
        await writeSceneFileAtomic(command.file, nextScene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "kf set",
            file: command.file,
            targetPath: command.targetPath,
            frame: command.frame,
            value: command.value,
            easing: command.easing ?? "linear",
          },
          `Set keyframe ${command.targetPath} @ frame ${command.frame} in "${command.file}".`
        );
      }

      case "kf.remove": {
        const scene = await readSceneFile(command.file);
        const nextScene = applyOrThrow(scene, {
          type: "kf.remove",
          targetPath: command.targetPath as TrackTargetPath,
          frame: command.frame,
        });
        await writeSceneFileAtomic(command.file, nextScene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "kf remove",
            file: command.file,
            targetPath: command.targetPath,
            frame: command.frame,
          },
          `Removed keyframe ${command.targetPath} @ frame ${command.frame} in "${command.file}".`
        );
      }

      case "kf.list": {
        const scene = await readSceneFile(command.file);
        if (
          command.targetPath !== undefined &&
          !VALID_TRACK_PATHS.has(command.targetPath)
        ) {
          throw new CliError(`Invalid targetPath: "${command.targetPath}".`, {
            code: "INVALID_TARGET_PATH",
          });
        }

        const matched =
          command.targetPath !== undefined
            ? scene.tracks.filter((t) => t.targetPath === command.targetPath)
            : scene.tracks;

        const lines: string[] = [];
        for (const track of matched) {
          lines.push(
            `${track.targetPath} (${track.keyframes.length} keyframe${track.keyframes.length === 1 ? "" : "s"}):`
          );
          for (const kf of track.keyframes) {
            lines.push(
              `  frame ${kf.frame}: ${JSON.stringify(kf.value)} easing=${kf.easing}`
            );
          }
        }

        const humanText =
          lines.length > 0
            ? lines.join("\n")
            : command.targetPath !== undefined
              ? `No keyframes found for "${command.targetPath}".`
              : "No keyframes found.";

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "kf list",
            file: command.file,
            ...(command.targetPath !== undefined
              ? { targetPath: command.targetPath }
              : {}),
            tracks: matched,
          },
          humanText
        );
      }

      case "camera.set": {
        const scene = await readSceneFile(command.file);
        const hasUpdate =
          command.pos !== undefined ||
          command.target !== undefined ||
          command.fov !== undefined;

        if (!hasUpdate) {
          return formatSuccess(
            command.json,
            {
              ok: true,
              command: "camera set",
              file: command.file,
              camera: scene.camera,
            },
            formatCameraLine(scene.camera)
          );
        }

        const nextScene = applyOrThrow(scene, {
          type: "camera.setDefault",
          ...(command.pos !== undefined ? { pos: command.pos } : {}),
          ...(command.target !== undefined ? { target: command.target } : {}),
          ...(command.fov !== undefined ? { fov: command.fov } : {}),
        });
        await writeSceneFileAtomic(command.file, nextScene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "camera set",
            file: command.file,
            updated: true,
            camera: nextScene.camera,
          },
          `Updated camera in "${command.file}" (${formatCameraLine(nextScene.camera)}).`
        );
      }

      case "apply": {
        const scene = await readSceneFile(command.file);
        const ops = await readOpsFile(command.opsFile);
        const nextScene = applyOrThrow(scene, {
          type: "batch",
          ops,
        });
        await writeSceneFileAtomic(command.file, nextScene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "apply",
            file: command.file,
            opsFile: command.opsFile,
            appliedCount: ops.length,
          },
          `Applied ${ops.length} operation${ops.length === 1 ? "" : "s"} from "${command.opsFile}" to "${command.file}".`
        );
      }

      case "validate": {
        const parsed = await readJsonFile(command.file);
        const validation =
          isPlainRecord(parsed) && parsed["schemaVersion"] === 2
            ? validateSceneV2(parsed)
            : validateScene(parsed);

        if (validation.valid) {
          return formatSuccess(
            command.json,
            {
              ok: true,
              command: "validate",
              file: command.file,
              valid: true,
              issues: [],
            },
            `Valid scene: "${command.file}".`
          );
        }

        const formattedIssues = validation.issues.map(formatValidationIssue);
        if (command.json) {
          return {
            exitCode: 1,
            stdout: toJsonLine({
              ok: false,
              command: "validate",
              file: command.file,
              valid: false,
              issues: validation.issues,
            }),
            stderr: `Error: Invalid scene "${command.file}" (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}).\n`,
          };
        }

        const lines = [
          `Error: Invalid scene "${command.file}" (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}):`,
          ...formattedIssues.map((line) => `  - ${line}`),
        ];
        return {
          exitCode: 1,
          stdout: "",
          stderr: `${lines.join("\n")}\n`,
        };
      }

      case "eval": {
        const anyScene = await readAnySceneFile(command.file);
        if (anyScene.version === 2) {
          const evaluated = evaluateSceneV2(anyScene.scene, command.frame);
          const entityLines = Object.keys(evaluated.entities).map((id) => {
            const entity = evaluated.entities[id];
            if (entity === undefined) return "";
            const head = entity.rig["head"];
            const headInfo =
              head !== undefined
                ? ` headMesh=${formatVec3(head.meshWorldPosition)}`
                : "";
            return `  entity ${entity.id} (${entity.kind}): root=${formatVec3(entity.rootWorldPosition)}${headInfo}`;
          });
          const human = [
            `Evaluated "${command.file}" at frame ${command.frame} (t=${evaluated.timeSeconds.toFixed(4)}s) [schemaVersion 2]:`,
            `camera pos=${formatVec3(evaluated.camera.pos)} target=${formatVec3(evaluated.camera.target)} fov=${evaluated.camera.fov}`,
            ...entityLines,
          ].join("\n");
          return formatSuccess(
            command.json,
            {
              ok: true,
              schemaVersion: 2,
              frame: command.frame,
              timeSeconds: evaluated.timeSeconds,
              camera: evaluated.camera,
              entities: evaluated.entities,
            },
            human
          );
        }
        const scene = anyScene.scene;
        const evaluated = evaluateScene(scene, command.frame);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "eval",
            file: command.file,
            frame: command.frame,
            evaluated,
          },
          `Evaluated "${command.file}" at frame ${command.frame} (t=${evaluated.timeSeconds.toFixed(4)}s): root=${formatVec3(evaluated.rig.root.pivotWorldPosition)}, rightArmMesh=${formatVec3(evaluated.rig.rightArm.meshWorldPosition)}, cameraPos=${formatVec3(evaluated.camera.pos)}, cameraTarget=${formatVec3(evaluated.camera.target)}, fov=${evaluated.camera.fov}`
        );
      }

      case "physics.bake": {
        const scene = await readSceneFile(command.file);
        const result = bakePhysicsToKeyframes({
          scene,
          startPos: command.start,
          ...(command.startVelocity !== undefined
            ? { startVelocity: command.startVelocity }
            : {}),
          ...(command.startYaw !== undefined ? { startYawDeg: command.startYaw } : {}),
          ...(command.startFrame !== undefined ? { startFrame: command.startFrame } : {}),
          ...(command.durationTicks !== undefined
            ? { durationTicks: command.durationTicks }
            : {}),
          ...(command.waypoints !== undefined ? { waypoints: command.waypoints } : {}),
          ...(command.jumpTicks !== undefined ? { jumpTicks: command.jumpTicks } : {}),
          ...(command.knockback !== undefined ? { knockback: command.knockback } : {}),
          ...(command.walkSpeed !== undefined ? { walkSpeed: command.walkSpeed } : {}),
          ...(command.sprintSpeed !== undefined
            ? { sprintSpeed: command.sprintSpeed }
            : {}),
        });
        const nextScene = applyOrThrow(scene, result.batchOp);
        await writeSceneFileAtomic(command.file, nextScene);
        const startFrame =
          result.samples[0]?.frame ?? command.startFrame ?? 0;
        const opCount = result.ops.length;
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "physics bake",
            file: command.file,
            startFrame,
            sampleCount: result.samples.length,
            opCount,
            durationTicks: result.durationTicks,
            events: result.events,
            batch: { type: "batch", opCount },
          },
          `Baked physics into "${command.file}" (startFrame=${startFrame}, samples=${result.samples.length}, ops=${opCount}, durationTicks=${result.durationTicks}, events=${result.events.length}).`
        );
      }

      case "fluid.simulate": {
        const scene = await readSceneFile(command.file);
        const result = simulateFluids(scene, {
          ...(command.maxTicks !== undefined ? { maxTicks: command.maxTicks } : {}),
          ...(command.dimension !== undefined ? { dimension: command.dimension } : {}),
        });
        if (command.apply) {
          const nextScene = applyOrThrow(scene, {
            type: "batch",
            ops: result.finalOps,
          });
          await writeSceneFileAtomic(command.file, nextScene);
        }
        const snapshots = result.snapshots.map((snapshot) => ({
          tick: snapshot.tick,
          timeSeconds: snapshot.timeSeconds,
          ops: snapshot.ops,
        }));
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "fluid simulate",
            file: command.file,
            applied: command.apply,
            snapshotCount: result.snapshots.length,
            finalOpCount: result.finalOps.length,
            events: result.events,
            finalOps: result.finalOps,
            snapshots,
          },
          `Simulated fluids in "${command.file}" (applied=${command.apply ? "yes" : "no"}, snapshots=${result.snapshots.length}, finalOps=${result.finalOps.length}, events=${result.events.length}).`
        );
      }

      case "redstone.simulate": {
        const scene = await readSceneFile(command.file);
        const result = simulateRedstone(scene, {
          ...(command.maxTicks !== undefined ? { maxTicks: command.maxTicks } : {}),
          ...(command.inputs !== undefined ? { inputs: command.inputs } : {}),
        });
        if (command.apply) {
          const nextScene = applyOrThrow(scene, {
            type: "batch",
            ops: result.finalOps,
          });
          await writeSceneFileAtomic(command.file, nextScene);
        }
        const snapshots = result.snapshots.map((snapshot) => ({
          tick: snapshot.tick,
          timeSeconds: snapshot.timeSeconds,
          ops: snapshot.ops,
        }));
        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "redstone simulate",
            file: command.file,
            applied: command.apply,
            snapshotCount: result.snapshots.length,
            finalOpCount: result.finalOps.length,
            eventCount: result.events.length,
            events: result.events,
            snapshots,
          },
          `Simulated redstone in "${command.file}" (applied=${command.apply ? "yes" : "no"}, snapshots=${result.snapshots.length}, finalOps=${result.finalOps.length}, events=${result.events.length}).`
        );
      }

      case "import": {
        let bytes: Buffer;
        try {
          bytes = await readFile(command.file);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            throw new CliError(`File not found: ${command.file}`, {
              code: "FILE_NOT_FOUND",
              cause: err,
            });
          }
          throw new CliError(
            `Failed to read schematic "${command.file}": ${err instanceof Error ? err.message : String(err)}`,
            { code: "FILE_READ_ERROR", cause: err }
          );
        }

        let schematic: ImportedSchematic;
        try {
          schematic = parseSchematic(bytes, command.file);
        } catch (err) {
          throw new CliError(
            `Invalid schematic "${command.file}": ${err instanceof Error ? err.message : String(err)}`,
            { code: "INVALID_SCHEMATIC", cause: err }
          );
        }

        const origin: Vec3 = [command.origin[0], command.origin[1], command.origin[2]];
        let scene = createDefaultScene({
          ...(command.fps !== undefined ? { fps: command.fps } : {}),
          ...(command.durationFrames !== undefined
            ? { durationFrames: command.durationFrames }
            : {}),
        });
        const ops: NonBatchOperation[] = schematic.blocks.map((block) => ({
          type: "block.set",
          pos: [
            block.pos[0] + origin[0],
            block.pos[1] + origin[1],
            block.pos[2] + origin[2],
          ],
          blockId: block.blockId,
          ...(block.props !== undefined ? { props: { ...block.props } } : {}),
        }));
        if (ops.length > 0) {
          scene = applyOrThrow(scene, { type: "batch", ops });
        }
        const validation = validateScene(scene);
        if (!validation.valid) {
          throw new CliError(
            `Imported scene failed validation (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}).`,
            {
              code: "INVALID_SCENE",
              details: validation.issues.map(formatValidationIssue),
            }
          );
        }
        await writeSceneFileAtomic(command.out, scene, {
          allowOverwrite: command.force,
        });

        let bounds: { min: Vec3; max: Vec3 } | null = null;
        if (schematic.blocks.length > 0) {
          const min: Vec3 = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
          const max: Vec3 = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
          for (let i = 0; i < ops.length; i++) {
            const op = ops[i];
            if (op === undefined || op.type !== "block.set") continue;
            for (let axis = 0; axis < 3; axis++) {
              const value = op.pos[axis] ?? 0;
              if (value < (min[axis] ?? Infinity)) min[axis] = value;
              if (value > (max[axis] ?? -Infinity)) max[axis] = value;
            }
          }
          bounds = { min, max };
        }

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "import",
            file: command.file,
            out: command.out,
            format: schematic.format,
            width: schematic.width,
            height: schematic.height,
            length: schematic.length,
            blockCount: schematic.blocks.length,
            paletteSize: schematic.paletteSize,
            origin,
            bounds,
            meta: scene.meta,
          },
          `Imported ${schematic.format} "${command.file}" to "${command.out}" (${schematic.width}x${schematic.height}x${schematic.length}, blocks=${schematic.blocks.length}, palette=${schematic.paletteSize}, origin=${formatVec3(origin)}).`
        );
      }

      case "export.mp4": {
        let dirStat;
        try {
          dirStat = statSync(command.framesDir);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            throw new CliError(`Frames directory not found: "${command.framesDir}".`, {
              code: "FRAMES_DIR_NOT_FOUND",
              cause: err,
            });
          }
          throw new CliError(
            `Cannot inspect frames directory "${command.framesDir}": ${err instanceof Error ? err.message : String(err)}`,
            { code: "FRAMES_DIR_ERROR", cause: err }
          );
        }
        if (!dirStat.isDirectory()) {
          throw new CliError(`Frames path is not a directory: "${command.framesDir}".`, {
            code: "FRAMES_DIR_NOT_FOUND",
          });
        }

        const patternInfo = parseFramePattern(command.pattern);
        if (patternInfo === undefined) {
          throw new CliError(
            `Invalid --pattern "${command.pattern}": expected exactly one printf placeholder such as %d or %04d (e.g. frame_%04d.png).`,
            { code: "INVALID_PATTERN" }
          );
        }

        let frameCount = 0;
        for (const entry of readdirSync(command.framesDir, { withFileTypes: true })) {
          if (!entry.isFile() && !entry.isSymbolicLink()) continue;
          if (patternInfo.regex.test(entry.name)) frameCount += 1;
        }
        if (frameCount === 0) {
          throw new CliError(
            `No frames matching pattern "${command.pattern}" found in "${command.framesDir}" (expected "${patternInfo.frameZeroFile}" for frame 0).`,
            { code: "NO_FRAMES_FOUND" }
          );
        }
        let zeroStat;
        try {
          zeroStat = statSync(join(command.framesDir, patternInfo.frameZeroFile));
        } catch {
          zeroStat = undefined;
        }
        if (zeroStat === undefined || !zeroStat.isFile()) {
          throw new CliError(
            `Frame 0 not found in "${command.framesDir}": expected "${patternInfo.frameZeroFile}" (pattern "${command.pattern}").`,
            { code: "FRAME_ZERO_MISSING" }
          );
        }

        const framesPattern = join(command.framesDir, command.pattern);
        const args = buildFfmpegArgs({
          framesPattern,
          fps: command.fps,
          outFile: command.out,
          crf: command.crf,
        });
        const run = runFfmpeg(command.ffmpeg, args);
        if (run.error !== undefined) {
          if (run.error.code === "ENOENT") {
            throw new CliError(
              `ffmpeg executable not found ("${command.ffmpeg}"). Install ffmpeg and ensure it is on PATH, or pass --ffmpeg <path>.`,
              { code: "FFMPEG_NOT_FOUND", cause: run.error }
            );
          }
          throw new CliError(
            `Failed to launch ffmpeg ("${command.ffmpeg}"): ${run.error.message}`,
            { code: "FFMPEG_SPAWN_ERROR", cause: run.error }
          );
        }
        if (run.status !== 0) {
          const tail = (run.stderr.trim() || run.stdout.trim()).slice(-500);
          throw new CliError(
            `ffmpeg failed with exit status ${String(run.status)}${tail.length > 0 ? `: ${tail}` : "."}`,
            { code: "FFMPEG_FAILED" }
          );
        }

        let outStat;
        try {
          outStat = statSync(command.out);
        } catch (err) {
          throw new CliError(
            `ffmpeg reported success but output file is missing: "${command.out}".`,
            { code: "FFMPEG_OUTPUT_MISSING", cause: err }
          );
        }
        if (!outStat.isFile() || outStat.size <= 0) {
          throw new CliError(
            `ffmpeg reported success but output file is empty: "${command.out}".`,
            { code: "FFMPEG_OUTPUT_EMPTY" }
          );
        }

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "export mp4",
            out: command.out,
            framesDir: command.framesDir,
            pattern: command.pattern,
            fps: command.fps,
            crf: command.crf,
            frameCount,
            bytes: outStat.size,
          },
          `Exported ${frameCount} frame${frameCount === 1 ? "" : "s"} to "${command.out}" (fps=${command.fps}, crf=${command.crf}, bytes=${outStat.size}).`
        );
      }

      case "serve": {
        const handle = await startServeServer({
          filePath: command.file,
          ...(command.host !== undefined ? { host: command.host } : {}),
          ...(command.port !== undefined ? { port: command.port } : {}),
        });

        const startOutput = command.json
          ? toJsonLine({
              ok: true,
              command: "serve",
              file: handle.file,
              url: handle.url,
              host: handle.host,
              port: handle.port,
              revision: handle.revision,
            })
          : `Serving "${handle.file}" at ${handle.url} (rev ${handle.revision.slice(0, 8)})
Press Ctrl+C to stop.
`;

        process.stdout.write(startOutput);

        await new Promise<void>((resolvePromise) => {
          let shuttingDown = false;
          const shutdown = (): void => {
            if (shuttingDown) {
              return;
            }
            shuttingDown = true;
            process.off("SIGINT", shutdown);
            process.off("SIGTERM", shutdown);
            void handle.close().finally(() => {
              resolvePromise();
            });
          };
          process.on("SIGINT", shutdown);
          process.on("SIGTERM", shutdown);
        });

        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
        };
      }
    }
  } catch (err) {
    return formatFailure(err, command.json);
  }
}

export async function runCli(argv: readonly string[]): Promise<CommandResult> {
  const jsonHint = argv.includes("--json");
  const parsed = parseArgv(argv);
  if (!parsed.ok) {
    return formatFailure(
      new CliError(parsed.error, {
        code: "PARSE_ERROR",
        ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
      }),
      jsonHint
    );
  }
  return executeCommand(parsed.command);
}
