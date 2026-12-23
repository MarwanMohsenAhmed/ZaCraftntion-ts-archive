import { spawnSync, type SpawnSyncReturns } from "node:child_process";

export interface FfmpegArgsOptions {
  readonly framesPattern: string;
  readonly fps: number;
  readonly outFile: string;
  readonly crf?: number;
}

/**
 * Builds deterministic ffmpeg CLI arguments to encode a numbered frame
 * sequence into an H.264 MP4.
 */
export function buildFfmpegArgs(options: FfmpegArgsOptions): string[] {
  return [
    "-y",
    "-framerate",
    String(options.fps),
    "-i",
    options.framesPattern,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-crf",
    String(options.crf ?? 18),
    options.outFile,
  ];
}

export interface FramePatternInfo {
  readonly prefix: string;
  readonly suffix: string;
  readonly regex: RegExp;
  /** Filename for frame 0 using printf-style zero padding. */
  readonly frameZeroFile: string;
  /** Formats a frame index using the pattern's printf-style zero padding. */
  formatFrame(index: number): string;
}

const PLACEHOLDER_RE = /%(?:0(\d+))?d/g;

/**
 * Parses a printf-style frame pattern such as `frame_%04d.png`. Returns
 * undefined when the pattern does not contain exactly one `%d`/`%0Nd`
 * placeholder.
 */
export function parseFramePattern(pattern: string): FramePatternInfo | undefined {
  const matches = [...pattern.matchAll(PLACEHOLDER_RE)];
  if (matches.length !== 1) {
    return undefined;
  }
  const match = matches[0];
  if (match === undefined || match.index === undefined) {
    return undefined;
  }
  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  const rawWidth = match[1];
  const width = rawWidth !== undefined ? Number(rawWidth) : undefined;
  if (width !== undefined && (!Number.isSafeInteger(width) || width <= 0 || width > 12)) {
    return undefined;
  }
  const formatFrame = (index: number): string => {
    const digits = String(index);
    return `${prefix}${width !== undefined ? digits.padStart(width, "0") : digits}${suffix}`;
  };
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedSuffix = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    prefix,
    suffix,
    regex: new RegExp(`^${escapedPrefix}(\\d+)${escapedSuffix}$`),
    frameZeroFile: formatFrame(0),
    formatFrame,
  };
}

export interface FfmpegRunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: NodeJS.ErrnoException | undefined;
}

/**
 * Runs ffmpeg with `shell: false`, capturing stdout/stderr for diagnostics.
 */
export function runFfmpeg(ffmpegPath: string, args: readonly string[]): FfmpegRunResult {
  const result: SpawnSyncReturns<string> = spawnSync(ffmpegPath, [...args], {
    shell: false,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error as NodeJS.ErrnoException | undefined,
  };
}
