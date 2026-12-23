import {
  TRACK_TARGET_PATHS,
  applyOp,
  createDefaultScene,
  evaluateScene,
  validateScene,
  type CameraDefaults,
  type EasingMode,
  type Operation,
  type Scene,
  type TrackTargetPath,
  type Vec3,
} from "@minecraft-animation-engine/core";
import { formatCommandHelp, formatGlobalHelp } from "./help.js";
import {
  CliError,
  formatValidationIssue,
  readJsonFile,
  readOpsFile,
  readSceneFile,
  writeSceneFileAtomic,
} from "./io.js";
import { CLI_VERSION, parseArgv, type ParsedCommand } from "./parser.js";
import { startServeServer } from "./serve.js";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const VALID_TRACK_PATHS: ReadonlySet<string> = new Set<string>(TRACK_TARGET_PATHS);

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

      case "block.set": {
        const scene = await readSceneFile(command.file);
        const nextScene = applyOrThrow(scene, {
          type: "block.set",
          pos: command.pos,
          blockId: command.blockId,
        });
        await writeSceneFileAtomic(command.file, nextScene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "block set",
            file: command.file,
            pos: command.pos,
            blockId: command.blockId,
            blockCount: nextScene.world.storage.blocks.length,
          },
          `Set block ${command.blockId} at ${formatVec3(command.pos)} in "${command.file}".`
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
        });
        await writeSceneFileAtomic(command.file, nextScene);

        return formatSuccess(
          command.json,
          {
            ok: true,
            command: "block fill",
            file: command.file,
            from: command.from,
            to: command.to,
            blockId: command.blockId,
            blockCount: nextScene.world.storage.blocks.length,
          },
          `Filled ${formatVec3(command.from)}..${formatVec3(command.to)} with ${command.blockId} in "${command.file}".`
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
        const validation = validateScene(parsed);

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
        const scene = await readSceneFile(command.file);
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
