// packages/ui/src/editor/audioWaveform.ts
// Pure helpers for timeline audio tracks: waveform peak extraction and
// frame-to-audio playback offset computation.

/**
 * Reduce an array of normalized mono samples to per-bucket peak absolute
 * amplitudes in the range 0..1.
 *
 * - `buckets <= 0` (or non-finite) returns an empty array.
 * - Empty samples return `buckets` zeros.
 * - Non-finite sample values contribute 0; amplitudes are clamped to 0..1.
 */
export function computeWaveformPeaks(samples: Float32Array, buckets: number): Float32Array {
  if (!Number.isFinite(buckets) || buckets <= 0) {
    return new Float32Array(0);
  }
  const bucketCount = Math.floor(buckets);
  if (bucketCount <= 0) {
    return new Float32Array(0);
  }
  const peaks = new Float32Array(bucketCount);
  const sampleCount = samples.length;
  if (sampleCount === 0) {
    return peaks;
  }

  for (let b = 0; b < bucketCount; b += 1) {
    let start = Math.floor((b * sampleCount) / bucketCount);
    let end = Math.floor(((b + 1) * sampleCount) / bucketCount);
    if (end <= start) {
      if (start >= sampleCount) continue;
      end = start + 1;
    }
    if (end > sampleCount) end = sampleCount;
    let peak = 0;
    for (let i = start; i < end; i += 1) {
      const v = samples[i]!;
      if (!Number.isFinite(v)) continue;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    peaks[b] = peak > 1 ? 1 : peak;
  }
  return peaks;
}

/**
 * Convert a scene frame to a playback offset in seconds into the audio track.
 * Result is clamped to [0, max(0, audioDurationSeconds)]. Invalid inputs
 * (non-finite frame/fps/duration or fps <= 0) return 0.
 */
export function frameToAudioOffsetSeconds(
  frame: number,
  fps: number,
  audioDurationSeconds: number,
): number {
  if (
    !Number.isFinite(frame) ||
    !Number.isFinite(fps) ||
    !Number.isFinite(audioDurationSeconds) ||
    fps <= 0 ||
    audioDurationSeconds <= 0
  ) {
    return 0;
  }
  const maxOffset = audioDurationSeconds;
  const raw = frame / fps;
  if (!Number.isFinite(raw)) return 0;
  if (raw <= 0) return 0;
  if (raw >= maxOffset) return maxOffset;
  return raw;
}

/** Format a duration in seconds for the audio track label, e.g. `1.25s`. */
export function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "0.00s";
  }
  return `${seconds.toFixed(2)}s`;
}
