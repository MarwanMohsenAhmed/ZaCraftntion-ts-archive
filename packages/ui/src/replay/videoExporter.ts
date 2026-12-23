// packages/ui/src/replay/videoExporter.ts
// Decoupled browser export contract: video-only WebM + PNG ZIP.
// CLI ffmpeg command builder is provided for MP4/audio stitching offline.

export interface ExportSpec {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly format: "webm-video-only" | "png-zip";
}

export function buildFfmpegStitchCommand(
  inputDir: string,
  outputMp4: string,
  fps = 30,
  audioPath?: string,
): string {
  const base = `ffmpeg -y -framerate ${fps} -i "${inputDir}/frame_%05d.png"`;
  if (audioPath) {
    return `${base} -i "${audioPath}" -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest "${outputMp4}"`;
  }
  return `${base} -c:v libx264 -pix_fmt yuv420p "${outputMp4}"`;
}
