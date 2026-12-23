// packages/ui/src/replay/replayStudio.ts
// Standalone Replay Studio camera director using Catmull-Rom spline interpolation
// over keyframes. Keeps legacy main.ts/SceneRenderer frozen.

export interface CameraKeyframe {
  readonly tick: number;
  readonly pos: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly fov: number;
}

export interface CameraSample {
  readonly pos: [number, number, number];
  readonly target: [number, number, number];
  readonly fov: number;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

export class ReplayCameraDirector {
  private keyframes: CameraKeyframe[] = [];

  setKeyframes(kfs: readonly CameraKeyframe[]): void {
    this.keyframes = [...kfs].sort((a, b) => a.tick - b.tick);
  }

  getKeyframes(): readonly CameraKeyframe[] {
    return this.keyframes;
  }

  addKeyframe(kf: CameraKeyframe): void {
    this.keyframes = [...this.keyframes.filter((k) => k.tick !== kf.tick), kf].sort(
      (a, b) => a.tick - b.tick,
    );
  }

  sample(tick: number): CameraSample | null {
    const kfs = this.keyframes;
    if (kfs.length === 0) return null;
    if (kfs.length === 1 || tick <= kfs[0]!.tick) {
      const k = kfs[0]!;
      return { pos: [...k.pos], target: [...k.target], fov: k.fov };
    }
    const last = kfs[kfs.length - 1]!;
    if (tick >= last.tick) {
      return { pos: [...last.pos], target: [...last.target], fov: last.fov };
    }

    let idx = 0;
    for (let i = 0; i < kfs.length - 1; i++) {
      if (tick >= kfs[i]!.tick && tick <= kfs[i + 1]!.tick) {
        idx = i;
        break;
      }
    }

    const k1 = kfs[idx]!;
    const k2 = kfs[idx + 1]!;
    const k0 = kfs[Math.max(0, idx - 1)]!;
    const k3 = kfs[Math.min(kfs.length - 1, idx + 2)]!;
    const span = Math.max(1e-6, k2.tick - k1.tick);
    const t = (tick - k1.tick) / span;

    return {
      pos: [
        catmullRom(k0.pos[0], k1.pos[0], k2.pos[0], k3.pos[0], t),
        catmullRom(k0.pos[1], k1.pos[1], k2.pos[1], k3.pos[1], t),
        catmullRom(k0.pos[2], k1.pos[2], k2.pos[2], k3.pos[2], t),
      ],
      target: [
        catmullRom(k0.target[0], k1.target[0], k2.target[0], k3.target[0], t),
        catmullRom(k0.target[1], k1.target[1], k2.target[1], k3.target[1], t),
        catmullRom(k0.target[2], k1.target[2], k2.target[2], k3.target[2], t),
      ],
      fov: Math.max(20, Math.min(120, catmullRom(k0.fov, k1.fov, k2.fov, k3.fov, t))),
    };
  }
}
