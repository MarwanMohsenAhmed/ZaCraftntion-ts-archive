import { describe, expect, it } from "vitest";
import { FURNACE_COOK_TICKS } from "@minecraft-animation-engine/core";
import { PlayRuntime } from "../src/game/playRuntime.js";
import {
  applyArmorDamageReduction,
  buildCreativeCatalog,
  filterCreativeCatalog,
} from "../src/game/inventoryUiModel.js";
import { getPlayerPreviewSvg } from "../src/mc/mcIcons.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Final-v6 GUI Completeness — Real Slots, Armor, Crafting Grids, Furnace, Chest & Palette", () => {
  it("supports left-click pick/place/merge/swap, right-click split/place-one, and shift-click transfer (hotbar <-> main <-> chest)", () => {
    const rt = new PlayRuntime({ seed: 11, creative: false, renderDistance: 2 });
    const ui = rt.uiState;

    // Clear slots for deterministic test
    rt.inventory.slots.fill(null);
    rt.chest.inv.slots.fill(null);
    rt.inventory.slots[0] = { id: "minecraft:cobblestone", count: 10 };

    // Right-click empty cursor splits half (5 on cursor, 5 left)
    ui.clickInventorySlot(0, "right");
    expect(ui.cursor).toEqual({ id: "minecraft:cobblestone", count: 5 });
    expect(rt.inventory.slots[0]).toEqual({ id: "minecraft:cobblestone", count: 5 });

    // Right-click empty slot 1 places 1
    ui.clickInventorySlot(1, "right");
    expect(ui.cursor?.count).toBe(4);
    expect(rt.inventory.slots[1]?.count).toBe(1);

    // Left-click slot 1 merges back (5 total in slot 1)
    ui.clickInventorySlot(1, "left");
    expect(ui.cursor).toBeNull();
    expect(rt.inventory.slots[1]?.count).toBe(5);

    // Shift-click hotbar slot 0 -> moves into main inventory (9..35)
    expect(ui.shiftClickInventory(0, false)).toBe(true);
    expect(rt.inventory.slots[0]).toBeNull();
    expect(rt.inventory.slots[9]?.count).toBe(5);

    // Shift-click main inventory slot 9 with chest open -> moves into chest
    expect(ui.shiftClickInventory(9, true)).toBe(true);
    expect(rt.inventory.slots[9]).toBeNull();
    expect(rt.chest.inv.slots[0]?.count).toBe(5);

    // Shift-click chest slot 0 -> moves back to player inventory
    expect(ui.shiftClickChest(0)).toBe(true);
    expect(rt.chest.inv.slots[0]).toBeNull();
    expect(rt.inventory.countItem("minecraft:cobblestone")).toBe(10);
  });

  it("consumes selected hotbar stack in Survival while keeping Creative infinite", () => {
    const creativeRt = new PlayRuntime({ seed: 22, creative: true, renderDistance: 2 });
    creativeRt.inventory.slots[0] = { id: "minecraft:cobblestone", count: 2 };
    creativeRt.world.player.selectedSlot = 0;
    expect(creativeRt.consumeSelectedBlockIfSurvival()).toBe(true);
    expect(creativeRt.inventory.slots[0]?.count).toBe(2); // unchanged in Creative

    const survRt = new PlayRuntime({ seed: 22, creative: false, renderDistance: 2 });
    survRt.inventory.slots[0] = { id: "minecraft:cobblestone", count: 2 };
    survRt.syncHotbarFromInventory();
    survRt.world.player.selectedSlot = 0;
    expect(survRt.consumeSelectedBlockIfSurvival()).toBe(true);
    expect(survRt.inventory.slots[0]?.count).toBe(1);
    expect(survRt.consumeSelectedBlockIfSurvival()).toBe(true);
    expect(survRt.inventory.slots[0]).toBeNull();
    expect(survRt.world.hotbar[0]).toBe(0);
    expect(survRt.consumeSelectedBlockIfSurvival()).toBe(false);
  });

  it("equips/unequips armor, computes armor points, reduces damage, and renders procedural preview SVG", () => {
    const rt = new PlayRuntime({ seed: 33, creative: false, renderDistance: 2 });
    const ui = rt.uiState;
    expect(ui.armorPoints).toBe(0);

    ui.grantArmorSet("iron");
    // Equip all iron pieces from inventory
    for (let i = 0; i < rt.inventory.slots.length; i++) {
      ui.equipArmorFromInventory(i);
    }
    expect(ui.armorPoints).toBe(15); // 2 + 6 + 5 + 2
    expect(applyArmorDamageReduction(10, ui.armorPoints)).toBeCloseTo(4.0, 5); // 60% reduction

    const svg = getPlayerPreviewSvg(ui.armorPoints);
    expect(svg).toContain("<svg");
    expect(svg).not.toMatch(/mojang|https:\/\//i);

    // Unequip helmet back to cursor
    ui.clickArmorSlot("helmet");
    expect(ui.cursor?.id).toBe("minecraft:iron_helmet");
    expect(ui.armorPoints).toBe(13);
  });

  it("matches and consumes real 2x2 and 3x3 crafting grid recipes", () => {
    const rt = new PlayRuntime({ seed: 44, creative: false, renderDistance: 2 });
    const ui = rt.uiState;

    // 2x2: 1 oak_log -> 4 oak_planks
    ui.craft2[0] = { id: "minecraft:oak_log", count: 2 };
    expect(ui.getCraftingOutput(false)?.outputId).toBe("minecraft:oak_planks");
    expect(ui.takeCraftingOutput(false)).toBe(true);
    expect(ui.cursor).toEqual({ id: "minecraft:oak_planks", count: 4 });
    expect(ui.craft2[0]?.count).toBe(1);

    // Clear cursor and test 3x3: wooden pickaxe (3 planks + 2 sticks)
    ui.cursor = null;
    ui.craft3[0] = { id: "minecraft:oak_planks", count: 1 };
    ui.craft3[1] = { id: "minecraft:oak_planks", count: 1 };
    ui.craft3[2] = { id: "minecraft:oak_planks", count: 1 };
    ui.craft3[4] = { id: "minecraft:stick", count: 1 };
    ui.craft3[7] = { id: "minecraft:stick", count: 1 };
    expect(ui.getCraftingOutput(true)?.outputId).toBe("minecraft:wooden_pickaxe");
    expect(ui.takeCraftingOutput(true)).toBe(true);
    expect(ui.cursor?.id).toBe("minecraft:wooden_pickaxe");
    expect(ui.craft3.every((s) => s === null)).toBe(true);
  });

  it("wires Furnace slots through smelt ticks and allows output collection", () => {
    const rt = new PlayRuntime({ seed: 55, creative: false, renderDistance: 2 });
    const ui = rt.uiState;
    rt.furnace.input = { id: "minecraft:iron_ore", count: 1 };
    rt.furnace.fuel = { id: "minecraft:coal", count: 1 };
    for (let i = 0; i < FURNACE_COOK_TICKS; i++) rt.furnace.step();
    expect(rt.furnace.output).toEqual({ id: "minecraft:iron_ingot", count: 1 });
    ui.clickFurnaceSlot("output", "left");
    expect(ui.cursor).toEqual({ id: "minecraft:iron_ingot", count: 1 });
    expect(rt.furnace.output).toBeNull();
  });

  it("searches/filters Creative Palette and assigns items to selected hotbar slot", () => {
    const rt = new PlayRuntime({ seed: 66, creative: true, renderDistance: 2 });
    const catalog = buildCreativeCatalog(rt.world.registry.getPaletteKeys());
    const armorResults = filterCreativeCatalog(catalog, "iron", "tools");
    expect(armorResults.some((i) => i.id === "minecraft:iron_chestplate")).toBe(true);

    rt.world.player.selectedSlot = 2;
    rt.assignPaletteItem("minecraft:cobblestone");
    expect(rt.inventory.slots[2]?.id).toBe("minecraft:cobblestone");
  });

  it("removes the non-Minecraft Next Splash button from TitleScreen", () => {
    const titleSrc = readFileSync(resolve(__dirname, "../src/mc/titleScreen.ts"), "utf8");
    expect(titleSrc).not.toContain("title-btn-splash");
    expect(titleSrc).not.toContain("Next Splash");
  });
});
