import { describe, expect, it } from "vitest";
import {
  ChestState,
  FURNACE_COOK_TICKS,
  FurnaceState,
  Inventory,
  canHarvestBlock,
  collectNearbyItems,
  computeBreakTicks,
  craftRecipe,
  createSurvivalVitals,
  getBlockDrop,
  respawnVitals,
  spawnOrMergeDroppedItem,
  stepSurvivalVitals,
  type DroppedItem,
} from "../src/index.js";

describe("Phase 3 — Survival Gameplay Loop", () => {
  it("runs complete scripted survival progression: chop -> craft -> mine -> smelt -> chest", () => {
    const inv = new Inventory();

    // 1. Chop 4 oak logs
    const dropped: DroppedItem[] = [];
    let nextId = 1;
    for (let i = 0; i < 4; i++) {
      const drop = getBlockDrop("minecraft:oak_log", null);
      expect(drop).toBe("minecraft:oak_log");
      nextId = spawnOrMergeDroppedItem(dropped, nextId, drop!, 1, 0, 0, 0);
    }
    expect(dropped.length).toBe(1); // merged
    expect(collectNearbyItems(dropped, inv, 0, 0, 0)).toBe(4);

    // 2. Convert logs to planks, craft crafting table & sticks
    expect(craftRecipe(inv, "oak_planks", false)).toBe(true); // 4 planks, 3 logs
    expect(craftRecipe(inv, "oak_planks", false)).toBe(true); // 8 planks, 2 logs
    expect(craftRecipe(inv, "oak_planks", false)).toBe(true); // 12 planks, 1 log
    expect(craftRecipe(inv, "oak_planks", false)).toBe(true); // 16 planks, 0 logs
    expect(craftRecipe(inv, "crafting_table", false)).toBe(true); // 12 planks left
    expect(craftRecipe(inv, "sticks", false)).toBe(true); // 10 planks left, 4 sticks

    // 3. Cannot craft pickaxe without table
    expect(craftRecipe(inv, "wooden_pickaxe", false)).toBe(false);
    // Craft with table
    expect(craftRecipe(inv, "wooden_pickaxe", true)).toBe(true); // 7 planks, 2 sticks
    expect(inv.countItem("minecraft:wooden_pickaxe")).toBe(1);

    // 4. Mine cobblestone with wood pickaxe; iron ore requires stone pickaxe
    expect(canHarvestBlock("minecraft:stone", null)).toBe(false);
    expect(canHarvestBlock("minecraft:stone", "minecraft:wooden_pickaxe")).toBe(true);
    expect(canHarvestBlock("minecraft:iron_ore", "minecraft:wooden_pickaxe")).toBe(false);
    inv.addItem("minecraft:cobblestone", 11);
    inv.addItem("minecraft:stick", 2);
    expect(craftRecipe(inv, "stone_pickaxe", true)).toBe(true); // 8 cobble left
    expect(canHarvestBlock("minecraft:iron_ore", "minecraft:stone_pickaxe")).toBe(true);
    expect(computeBreakTicks("minecraft:iron_ore", "minecraft:stone_pickaxe")).toBeLessThan(
      computeBreakTicks("minecraft:iron_ore", null),
    );

    // 5. Craft furnace and smelt iron_ore using coal
    expect(craftRecipe(inv, "furnace", true)).toBe(true);
    const furnace = new FurnaceState();
    furnace.input = { id: "minecraft:iron_ore", count: 1 };
    furnace.fuel = { id: "minecraft:coal", count: 1 };
    let smelted = false;
    for (let t = 0; t < FURNACE_COOK_TICKS + 5; t++) {
      if (furnace.step()) smelted = true;
    }
    expect(smelted).toBe(true);
    expect(furnace.output?.id).toBe("minecraft:iron_ingot");
    expect(furnace.output?.count).toBe(1);

    // 6. Craft chest and store iron ingot
    inv.addItem("minecraft:oak_planks", 1); // total 8
    expect(craftRecipe(inv, "chest", true)).toBe(true);
    const chest = new ChestState();
    chest.inv.addItem("minecraft:iron_ingot", furnace.output!.count);
    expect(chest.inv.countItem("minecraft:iron_ingot")).toBe(1);
  });

  it("handles drowning, death, and respawn vitals", () => {
    const v = createSurvivalVitals();
    for (let t = 1; t <= 520; t++) {
      stepSurvivalVitals(v, true, t);
    }
    expect(v.dead).toBe(true);
    expect(v.health).toBe(0);
    respawnVitals(v);
    expect(v.dead).toBe(false);
    expect(v.health).toBe(20);
    expect(v.airTicks).toBe(300);
  });
});
