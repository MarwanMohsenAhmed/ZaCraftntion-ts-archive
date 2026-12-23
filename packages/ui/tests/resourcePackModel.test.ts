import { describe, expect, it } from "vitest";
import {
  customResourcePackValue,
  formatResourcePackInfo,
  formatResourcePackSuccess,
  getResourcePackOptions,
  RESOURCE_PACK_OPTIONS,
} from "../src/editor/resourcePackModel.js";

describe("resourcePackModel", () => {
  it("exposes the built-in preset options with labels", () => {
    const options = getResourcePackOptions();
    expect(options).toBe(RESOURCE_PACK_OPTIONS);
    expect(options.map((o) => o.value)).toEqual([
      "default",
      "faithful32",
      "barebones",
      "medieval",
      "retro_alpha",
    ]);
    expect(options.map((o) => o.label)).toEqual([
      "Default Minecraft Style",
      "Faithful 32×",
      "Bare Bones / Plastic",
      "Medieval / Rustic",
      "Retro Alpha",
    ]);
  });

  it("formats custom option values from pack names", () => {
    expect(customResourcePackValue("my_pack.zip")).toBe("custom:my_pack.zip");
  });

  it("formats success summaries with and without animations", () => {
    expect(formatResourcePackSuccess("Faithful 32×", 32, 48, 0)).toBe(
      "Faithful 32× — 32px tiles, 48 matched",
    );
    expect(formatResourcePackSuccess("Pack: my_pack.zip", 16, 48, 3)).toBe(
      "Pack: my_pack.zip — 16px tiles, 48 matched, 3 animated",
    );
  });

  it("formats info from a pack summary", () => {
    expect(
      formatResourcePackInfo("Default Minecraft Style", {
        tileSize: 16,
        matchedTiles: 48,
        animationCount: 2,
      }),
    ).toBe("Default Minecraft Style — 16px tiles, 48 matched, 2 animated");
  });
});
