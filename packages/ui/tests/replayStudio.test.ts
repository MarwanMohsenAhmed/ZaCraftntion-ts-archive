import { describe, expect, it } from "vitest";
import { ReplayCameraDirector } from "../src/replay/replayStudio.js";
import { buildFfmpegStitchCommand } from "../src/replay/videoExporter.js";

describe("Phase 4 — Replay Camera Director & Exporter", () => {
  it("interpolates camera path smoothly with Catmull-Rom splines", () => {
    const dir = new ReplayCameraDirector();
    dir.setKeyframes([
      { tick: 0, pos: [0, 5, 10], target: [0, 2, 0], fov: 60 },
      { tick: 100, pos: [10, 8, 5], target: [2, 2, 0], fov: 70 },
      { tick: 200, pos: [20, 6, -5], target: [4, 2, 0], fov: 65 },
    ]);
    const mid = dir.sample(50);
    expect(mid).not.toBeNull();
    expect(mid!.pos[0]).toBeGreaterThan(3);
    expect(mid!.pos[0]).toBeLessThan(7);
    expect(mid!.fov).toBeGreaterThan(60);
    expect(mid!.fov).toBeLessThan(70);
  });

  it("builds CLI ffmpeg stitch commands for video-only and audio-muxed MP4", () => {
    const cmd = buildFfmpegStitchCommand("frames", "out.mp4", 30, "audio.wav");
    expect(cmd).toContain("ffmpeg");
    expect(cmd).toContain("libx264");
    expect(cmd).toContain("audio.wav");
  });
});
