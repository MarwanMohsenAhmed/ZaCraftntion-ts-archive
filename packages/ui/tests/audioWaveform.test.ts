// packages/ui/tests/audioWaveform.test.ts
import { describe, expect, it } from "vitest";
import {
  computeWaveformPeaks,
  formatAudioTime,
  frameToAudioOffsetSeconds,
} from "../src/editor/audioWaveform.js";

describe("computeWaveformPeaks", () => {
  it("returns zeros for empty samples", () => {
    const peaks = computeWaveformPeaks(new Float32Array(0), 4);
    expect(Array.from(peaks)).toEqual([0, 0, 0, 0]);
  });

  it("returns empty array for non-positive or invalid bucket counts", () => {
    const samples = new Float32Array([0.5, -0.5]);
    expect(computeWaveformPeaks(samples, 0).length).toBe(0);
    expect(computeWaveformPeaks(samples, -3).length).toBe(0);
    expect(computeWaveformPeaks(samples, Number.NaN).length).toBe(0);
    expect(computeWaveformPeaks(samples, Number.POSITIVE_INFINITY).length).toBe(0);
  });

  it("computes per-bucket peak absolute amplitude", () => {
    const samples = new Float32Array([0.1, -0.8, 0.2, 0.3, -0.4, 0.25, -0.1, 0.05]);
    const peaks = computeWaveformPeaks(samples, 4);
    expect(peaks.length).toBe(4);
    expect(peaks[0]).toBeCloseTo(0.8, 5);
    expect(peaks[1]).toBeCloseTo(0.3, 5);
    expect(peaks[2]).toBeCloseTo(0.4, 5);
    expect(peaks[3]).toBeCloseTo(0.1, 5);
  });

  it("clamps amplitudes above 1 and ignores non-finite samples", () => {
    const samples = new Float32Array([2, Number.NaN, -1.5, Number.POSITIVE_INFINITY]);
    const peaks = computeWaveformPeaks(samples, 2);
    expect(Array.from(peaks)).toEqual([1, 1]);
  });

  it("handles more buckets than samples without throwing", () => {
    const peaks = computeWaveformPeaks(new Float32Array([0.5, 0.25]), 4);
    expect(peaks.length).toBe(4);
    for (const peak of peaks) {
      expect(peak).toBeGreaterThanOrEqual(0);
      expect(peak).toBeLessThanOrEqual(1);
    }
    expect(peaks[0]).toBeCloseTo(0.5, 5);
    expect(peaks[2]).toBeCloseTo(0.25, 5);
    expect(peaks[3]).toBeCloseTo(0.25, 5);
  });

  it("produces exact bucket count for a long signal", () => {
    const samples = new Float32Array(1000);
    samples[999] = 0.75;
    const peaks = computeWaveformPeaks(samples, 160);
    expect(peaks.length).toBe(160);
    expect(peaks[159]).toBeCloseTo(0.75, 6);
    expect(peaks[0]).toBe(0);
  });
});

describe("frameToAudioOffsetSeconds", () => {
  it("maps frame/fps into audio seconds", () => {
    expect(frameToAudioOffsetSeconds(48, 24, 10)).toBeCloseTo(2, 6);
    expect(frameToAudioOffsetSeconds(0, 30, 5)).toBe(0);
  });

  it("clamps to audio duration when scene time exceeds audio length", () => {
    expect(frameToAudioOffsetSeconds(300, 30, 4)).toBe(4);
  });

  it("returns 0 for invalid inputs", () => {
    expect(frameToAudioOffsetSeconds(-10, 24, 10)).toBe(0);
    expect(frameToAudioOffsetSeconds(Number.NaN, 24, 10)).toBe(0);
    expect(frameToAudioOffsetSeconds(10, 0, 10)).toBe(0);
    expect(frameToAudioOffsetSeconds(10, -24, 10)).toBe(0);
    expect(frameToAudioOffsetSeconds(10, 24, 0)).toBe(0);
    expect(frameToAudioOffsetSeconds(10, 24, -1)).toBe(0);
    expect(frameToAudioOffsetSeconds(10, 24, Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("formatAudioTime", () => {
  it("formats valid durations with two decimals", () => {
    expect(formatAudioTime(1.25)).toBe("1.25s");
    expect(formatAudioTime(12)).toBe("12.00s");
  });

  it("formats invalid or negative durations as zero", () => {
    expect(formatAudioTime(-3)).toBe("0.00s");
    expect(formatAudioTime(Number.NaN)).toBe("0.00s");
  });
});
