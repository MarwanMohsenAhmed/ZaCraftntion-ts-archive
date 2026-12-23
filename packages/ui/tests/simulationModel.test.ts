import { describe, expect, it } from "vitest";
import {
  formatBakeSummary,
  formatSimSummary,
  parseSimulationTicks,
  summarizeRedstoneEvents,
} from "../src/editor/simulationModel.js";

describe("parseSimulationTicks", () => {
  it("accepts integer ticks within range", () => {
    expect(parseSimulationTicks("20", 1, 200)).toEqual({ ok: true, value: 20 });
    expect(parseSimulationTicks(" 1 ", 1, 200)).toEqual({ ok: true, value: 1 });
    expect(parseSimulationTicks("200", 1, 200)).toEqual({ ok: true, value: 200 });
  });

  it("rejects empty, non-numeric, and fractional inputs", () => {
    expect(parseSimulationTicks("", 1, 200).ok).toBe(false);
    expect(parseSimulationTicks("   ", 1, 200).ok).toBe(false);
    expect(parseSimulationTicks("abc", 1, 200).ok).toBe(false);
    expect(parseSimulationTicks("NaN", 1, 200).ok).toBe(false);
    expect(parseSimulationTicks("2.5", 1, 200).ok).toBe(false);
    expect(parseSimulationTicks("Infinity", 1, 200).ok).toBe(false);
  });

  it("rejects out-of-range inputs at both bounds", () => {
    expect(parseSimulationTicks("0", 1, 200).ok).toBe(false);
    expect(parseSimulationTicks("201", 1, 200).ok).toBe(false);
    expect(parseSimulationTicks("-5", 1, 10).ok).toBe(false);
    expect(parseSimulationTicks("101", 1, 100).ok).toBe(false);
  });

  it("reports the allowed range in the error message", () => {
    const result = parseSimulationTicks("500", 1, 200);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("1 and 200");
  });
});

describe("summary formatters", () => {
  it("formats physics bake summaries", () => {
    expect(formatBakeSummary(48, 12, 3)).toBe("Physics: 48 samples · 12 ops · 3 events");
  });

  it("formats simulation summaries with optional extra details", () => {
    expect(formatSimSummary("Fluid", 2, 5, 1)).toBe("Fluid: 2 snapshots · 5 ops · 1 events");
    expect(formatSimSummary("Fluid", 2, 5, 1, "1 reactions")).toBe(
      "Fluid: 2 snapshots · 5 ops · 1 events · 1 reactions",
    );
  });

  it("summarizes redstone component events", () => {
    expect(
      summarizeRedstoneEvents([
        { type: "lamp" },
        { type: "lamp" },
        { type: "door" },
        { type: "piston_extend" },
        { type: "piston_retract" },
        { type: "torch_burnout" },
      ]),
    ).toBe("lamp 2 · door 1 · piston 2 · other 1");
    expect(summarizeRedstoneEvents([])).toBe("no component events");
  });
});
