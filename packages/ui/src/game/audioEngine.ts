// packages/ui/src/game/audioEngine.ts
// Procedural Web Audio SFX engine for ZaCraftntion v2.
// Zero Mojang or external audio assets; all sounds are synthesized procedurally.

export type SfxKind = "step" | "break" | "place" | "hurt" | "splash" | "explode" | "click";

export function computeDistanceAttenuation(
  listener: readonly [number, number, number],
  source: readonly [number, number, number],
  maxDistance = 24,
): number {
  const dx = source[0] - listener[0];
  const dy = source[1] - listener[1];
  const dz = source[2] - listener[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist >= maxDistance) return 0;
  return Math.max(0, 1 - dist / maxDistance);
}

const SFX_BASE_FREQ: Record<SfxKind, number> = {
  step: 140,
  break: 220,
  place: 190,
  hurt: 160,
  splash: 320,
  explode: 65,
  click: 600,
};

export class ProceduralAudioEngine {
  masterVolume = 0.7;
  muted = false;
  private ctx: AudioContext | null = null;

  private ensureContext(): AudioContext | null {
    if (this.muted || this.masterVolume <= 0) return null;
    if (typeof AudioContext === "undefined") return null;
    if (!this.ctx) this.ctx = new AudioContext();
    return this.ctx;
  }

  play(
    kind: SfxKind,
    listener?: readonly [number, number, number],
    source?: readonly [number, number, number],
  ): number {
    const atten =
      listener && source ? computeDistanceAttenuation(listener, source) : 1;
    const gainValue = this.muted ? 0 : Math.max(0, Math.min(1, this.masterVolume * atten));
    if (gainValue <= 0.001) return 0;

    const ctx = this.ensureContext();
    if (!ctx) return gainValue;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === "explode" ? "sawtooth" : kind === "click" ? "square" : "triangle";
    osc.frequency.setValueAtTime(SFX_BASE_FREQ[kind], ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(SFX_BASE_FREQ[kind] * 0.45, ctx.currentTime + 0.12);

    gain.gain.setValueAtTime(gainValue * 0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
    return gainValue;
  }
}
