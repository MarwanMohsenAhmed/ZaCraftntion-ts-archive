// packages/ui/tests/blockProps.test.ts
import { describe, expect, it } from "vitest";
import {
  cloneBlockProps,
  formatBlockPropsJson,
  parseBlockPropsInput,
} from "../src/editor/blockProps.js";

describe("parseBlockPropsInput", () => {
  it("treats empty and whitespace-only input as no props", () => {
    expect(parseBlockPropsInput("")).toEqual({ ok: true });
    expect(parseBlockPropsInput("   \n\t ")).toEqual({ ok: true });
  });

  it("parses a valid string-valued JSON object and preserves key order", () => {
    const result = parseBlockPropsInput('  {"z":"1","a":"2","facing":"east"}  ');
    expect(result).toEqual({
      ok: true,
      props: { z: "1", a: "2", facing: "east" },
    });
    if (result.ok && result.props !== undefined) {
      expect(Object.keys(result.props)).toEqual(["z", "a", "facing"]);
    }
  });

  it("returns a cloned plain object", () => {
    const result = parseBlockPropsInput('{"axis":"x"}');
    expect(result.ok).toBe(true);
    if (result.ok && result.props !== undefined) {
      expect(Object.getPrototypeOf(result.props)).toBe(Object.prototype);
      result.props.axis = "y";
      expect(result.props.axis).toBe("y");
    }
  });

  it("rejects invalid JSON with a clear error", () => {
    const result = parseBlockPropsInput("{axis:x}");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Invalid props JSON/i);
    }
  });

  it("rejects arrays and null", () => {
    const arr = parseBlockPropsInput('["x"]');
    expect(arr.ok).toBe(false);
    if (!arr.ok) {
      expect(arr.error).toMatch(/object/i);
    }

    const nul = parseBlockPropsInput("null");
    expect(nul.ok).toBe(false);
    if (!nul.ok) {
      expect(nul.error).toMatch(/object/i);
    }
  });

  it("rejects non-string values (numbers and null)", () => {
    const num = parseBlockPropsInput('{"axis":1}');
    expect(num.ok).toBe(false);
    if (!num.ok) {
      expect(num.error).toContain("axis");
      expect(num.error).toMatch(/string/i);
    }

    const nul = parseBlockPropsInput('{"axis":null}');
    expect(nul.ok).toBe(false);
    if (!nul.ok) {
      expect(nul.error).toMatch(/string/i);
    }
  });
});

describe("block props helpers", () => {
  it("cloneBlockProps returns undefined for undefined/empty and clones non-empty", () => {
    expect(cloneBlockProps(undefined)).toBeUndefined();
    expect(cloneBlockProps({})).toBeUndefined();
    const source = { axis: "x", facing: "east" };
    const copy = cloneBlockProps(source);
    expect(copy).toEqual(source);
    expect(copy).not.toBe(source);
  });

  it("formatBlockPropsJson sorts keys compactly", () => {
    expect(formatBlockPropsJson({ z: "1", axis: "x" })).toBe(
      '{"axis":"x","z":"1"}',
    );
    expect(formatBlockPropsJson(undefined)).toBe("{}");
  });
});
