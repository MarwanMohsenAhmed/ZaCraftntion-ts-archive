// packages/ui/src/editor/blockProps.ts
// Pure helpers for parsing, cloning, and formatting optional block state props.

export type ParseBlockPropsResult =
  | { ok: true; props?: Record<string, string> }
  | { ok: false; error: string };

/**
 * Parses the optional custom-block props JSON input.
 * Empty input means "no props". Non-empty input must be a JSON object whose
 * own values are all strings.
 */
export function parseBlockPropsInput(raw: string): ParseBlockPropsResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Invalid props JSON: ${detail}` };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Props must be a JSON object of string values." };
  }

  const copy: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== "string") {
      return {
        ok: false,
        error: `Property "${key}" must be a string.`,
      };
    }
    Object.defineProperty(copy, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    count += 1;
  }

  if (count === 0) {
    return { ok: true };
  }
  return { ok: true, props: copy };
}

/**
 * Returns a fresh shallow/deep-cloned props record (string values are immutable),
 * or undefined when there are no props or the record is empty.
 */
export function cloneBlockProps(
  props: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
  if (props === undefined) {
    return undefined;
  }
  const keys = Object.keys(props);
  if (keys.length === 0) {
    return undefined;
  }
  const copy: Record<string, string> = {};
  for (const key of keys) {
    const value = props[key];
    if (value !== undefined) {
      Object.defineProperty(copy, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return copy;
}

/**
 * Compact JSON with sorted keys for display labels/inspector.
 */
export function formatBlockPropsJson(
  props: Readonly<Record<string, string>> | undefined,
): string {
  if (props === undefined) {
    return "{}";
  }
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(props).sort()) {
    const value = props[key];
    if (value !== undefined) {
      sorted[key] = value;
    }
  }
  return JSON.stringify(sorted);
}
