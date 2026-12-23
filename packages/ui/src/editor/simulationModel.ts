export type TickParseResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

/**
 * Parses a strict integer tick count in [min, max]. Empty, non-numeric,
 * fractional, and out-of-range inputs are rejected with a user-facing error.
 */
export function parseSimulationTicks(raw: string, min: number, max: number): TickParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, error: "Enter a tick count." };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false, error: "Ticks must be a number." };
  }
  if (!Number.isInteger(value)) {
    return { ok: false, error: "Ticks must be a whole number." };
  }
  if (value < min || value > max) {
    return { ok: false, error: `Ticks must be between ${min} and ${max}.` };
  }
  return { ok: true, value };
}

export function formatBakeSummary(
  sampleCount: number,
  opCount: number,
  eventCount: number,
): string {
  return `Physics: ${sampleCount} samples · ${opCount} ops · ${eventCount} events`;
}

export function formatSimSummary(
  kind: string,
  snapshotCount: number,
  opCount: number,
  eventCount: number,
  extra?: string,
): string {
  const base = `${kind}: ${snapshotCount} snapshots · ${opCount} ops · ${eventCount} events`;
  return extra ? `${base} · ${extra}` : base;
}

/**
 * Counts the user-facing redstone component events (lamp, door/trapdoor,
 * piston extend/retract) into a compact summary string.
 */
export function summarizeRedstoneEvents(events: readonly { type: string }[]): string {
  const counts = { lamp: 0, door: 0, trapdoor: 0, piston: 0 };
  let other = 0;
  for (const event of events) {
    switch (event.type) {
      case "lamp":
        counts.lamp += 1;
        break;
      case "door":
        counts.door += 1;
        break;
      case "trapdoor":
        counts.trapdoor += 1;
        break;
      case "piston_extend":
      case "piston_retract":
        counts.piston += 1;
        break;
      default:
        other += 1;
        break;
    }
  }
  const parts: string[] = [];
  if (counts.lamp > 0) parts.push(`lamp ${counts.lamp}`);
  if (counts.door > 0) parts.push(`door ${counts.door}`);
  if (counts.trapdoor > 0) parts.push(`trapdoor ${counts.trapdoor}`);
  if (counts.piston > 0) parts.push(`piston ${counts.piston}`);
  if (other > 0) parts.push(`other ${other}`);
  return parts.length > 0 ? parts.join(" · ") : "no component events";
}
