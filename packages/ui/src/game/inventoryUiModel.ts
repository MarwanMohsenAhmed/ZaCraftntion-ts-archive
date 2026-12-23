// packages/ui/src/game/inventoryUiModel.ts
// Pure, headless-testable Minecraft-style slot interaction model for:
//   - Main inventory (27 slots: 9..35) + Hotbar (9 slots: 0..8)
//   - Cursor-held stack, left-click pick/place/merge/swap, right-click split/place-one
//   - Shift-click quick transfer between Hotbar <-> Main <-> Chest
//   - Armor slots (helmet/chestplate/leggings/boots) + Offhand + armor points/reduction
//   - Dynamic 2x2 & 3x3 Crafting Grids matching CRAFTING_RECIPES
//   - Furnace (input/fuel/output) & Chest (27 slots) transfer helpers
//   - Searchable & categorized Creative Palette catalog

import {
  CRAFTING_RECIPES,
  ITEM_DEFS,
  type ArmorSlot,
  type CraftingRecipe,
  type FurnaceState,
  type Inventory,
  type ItemStack,
} from "@minecraft-animation-engine/core";
import { formatBlockDisplayName } from "../mc/mcIcons.js";

export type CreativeCategory = "all" | "building" | "natural" | "functional" | "tools";

export interface CreativeCatalogItem {
  readonly id: string;
  readonly name: string;
  readonly category: Exclude<CreativeCategory, "all">;
}

export type ArmorEquipment = Record<ArmorSlot, ItemStack | null>;

export function cloneStack(s: ItemStack | null): ItemStack | null {
  return s ? { ...s } : null;
}

export function getArmorPoints(armor: ArmorEquipment): number {
  let pts = 0;
  for (const key of ["helmet", "chestplate", "leggings", "boots"] as const) {
    const stack = armor[key];
    if (stack) {
      pts += ITEM_DEFS[stack.id]?.armorPoints ?? 0;
    }
  }
  return Math.min(20, pts);
}

/** Simple Java-inspired damage reduction: 4% per armor point, capped at 80%. */
export function applyArmorDamageReduction(rawDamage: number, armorPoints: number): number {
  if (rawDamage <= 0) return 0;
  const reduction = Math.min(0.8, Math.max(0, armorPoints) * 0.04);
  return Math.max(0, rawDamage * (1 - reduction));
}

export function matchCraftingGrid(
  grid: readonly (ItemStack | null)[],
  hasCraftingTable: boolean,
): CraftingRecipe | null {
  const counts: Record<string, number> = {};
  let nonEmpty = 0;
  for (const s of grid) {
    if (!s || s.count <= 0) continue;
    counts[s.id] = (counts[s.id] ?? 0) + 1;
    nonEmpty++;
  }
  if (nonEmpty === 0) return null;

  for (const recipe of CRAFTING_RECIPES) {
    if (recipe.requiresTable && !hasCraftingTable) continue;
    const reqKeys = Object.keys(recipe.ingredients);
    if (reqKeys.length !== Object.keys(counts).length) continue;
    let ok = true;
    for (const k of reqKeys) {
      if (counts[k] !== recipe.ingredients[k]) {
        ok = false;
        break;
      }
    }
    if (ok) return recipe;
  }
  return null;
}

export function consumeCraftingGrid(grid: Array<ItemStack | null>): void {
  for (let i = 0; i < grid.length; i++) {
    const s = grid[i];
    if (!s) continue;
    s.count -= 1;
    if (s.count <= 0) grid[i] = null;
  }
}

export function categorizeItem(id: string): Exclude<CreativeCategory, "all"> {
  const def = ITEM_DEFS[id];
  if (def && (def.toolKind !== "none" || def.armorSlot)) return "tools";
  const clean = id.replace(/^minecraft:/, "");
  if (
    clean.includes("table") ||
    clean.includes("furnace") ||
    clean.includes("chest") ||
    clean.includes("tnt") ||
    clean.includes("torch")
  ) {
    return "functional";
  }
  if (
    clean.includes("grass") ||
    clean.includes("dirt") ||
    clean.includes("sand") ||
    clean.includes("gravel") ||
    clean.includes("log") ||
    clean.includes("leaves") ||
    clean.includes("ore") ||
    clean.includes("water") ||
    clean.includes("lava") ||
    clean.includes("coal") ||
    clean.includes("diamond") ||
    clean.includes("apple")
  ) {
    return "natural";
  }
  return "building";
}

export function buildCreativeCatalog(registryKeys: readonly string[]): CreativeCatalogItem[] {
  const seen = new Set<string>();
  const out: CreativeCatalogItem[] = [];
  const push = (rawId: string) => {
    const id = rawId.includes(":") ? rawId : `minecraft:${rawId}`;
    const clean = id.replace(/^minecraft:/, "").replace(/\[.*$/, "");
    if (!clean || clean === "air" || seen.has(id)) return;
    seen.add(id);
    const fullId = `minecraft:${clean}`;
    out.push({
      id: fullId,
      name: formatBlockDisplayName(clean),
      category: categorizeItem(fullId),
    });
  };
  for (const k of registryKeys) push(k);
  for (const k of Object.keys(ITEM_DEFS)) push(k);
  return out;
}

export function filterCreativeCatalog(
  catalog: readonly CreativeCatalogItem[],
  query: string,
  category: CreativeCategory,
): CreativeCatalogItem[] {
  const q = query.trim().toLowerCase();
  return catalog.filter((item) => {
    if (category !== "all" && item.category !== category) return false;
    if (!q) return true;
    return item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q);
  });
}

/**
 * Pure slot array interaction supporting:
 *   - Left-click: pick up, place, merge same-ID stack up to maxStack, or swap
 *   - Right-click: split half when cursor empty, or place 1 when holding stack
 */
export function interactSlot(
  slots: Array<ItemStack | null>,
  index: number,
  cursor: ItemStack | null,
  button: "left" | "right",
): ItemStack | null {
  if (index < 0 || index >= slots.length) return cursor;
  const target = slots[index];

  if (button === "right") {
    if (!cursor) {
      if (!target) return null;
      const take = Math.ceil(target.count / 2);
      const remain = target.count - take;
      slots[index] = remain > 0 ? { ...target, count: remain } : null;
      return { ...target, count: take };
    }
    if (!target) {
      slots[index] = { ...cursor, count: 1 };
      return cursor.count > 1 ? { ...cursor, count: cursor.count - 1 } : null;
    }
    const maxStack = ITEM_DEFS[cursor.id]?.maxStack ?? 64;
    if (target.id === cursor.id && target.count < maxStack) {
      target.count += 1;
      return cursor.count > 1 ? { ...cursor, count: cursor.count - 1 } : null;
    }
    return cursor;
  }

  // Left-click
  if (!cursor) {
    slots[index] = null;
    return target ? { ...target } : null;
  }
  if (!target) {
    slots[index] = { ...cursor };
    return null;
  }
  if (target.id === cursor.id) {
    const maxStack = ITEM_DEFS[cursor.id]?.maxStack ?? 64;
    if (target.count < maxStack) {
      const room = maxStack - target.count;
      const add = Math.min(room, cursor.count);
      target.count += add;
      const left = cursor.count - add;
      return left > 0 ? { ...cursor, count: left } : null;
    }
  }
  // Swap
  slots[index] = { ...cursor };
  return { ...target };
}

/** Moves a stack from `source[idx]` into the first matching/empty slots in `targetSlots[start..end)`. */
export function moveStackToRange(
  source: Array<ItemStack | null>,
  index: number,
  targetSlots: Array<ItemStack | null>,
  start: number,
  end: number,
): boolean {
  const stack = source[index];
  if (!stack || stack.count <= 0) return false;
  const maxStack = ITEM_DEFS[stack.id]?.maxStack ?? 64;
  let moved = false;

  // Merge into existing matching stacks first
  for (let i = start; i < end && stack.count > 0; i++) {
    if (source === targetSlots && i === index) continue;
    const t = targetSlots[i];
    if (t && t.id === stack.id && t.count < maxStack) {
      const take = Math.min(stack.count, maxStack - t.count);
      t.count += take;
      stack.count -= take;
      moved = true;
    }
  }
  // Fill empty slots next
  for (let i = start; i < end && stack.count > 0; i++) {
    if (source === targetSlots && i === index) continue;
    if (!targetSlots[i]) {
      const take = Math.min(stack.count, maxStack);
      targetSlots[i] = { ...stack, count: take };
      stack.count -= take;
      moved = true;
    }
  }
  if (stack.count <= 0) source[index] = null;
  return moved;
}

export class InventoryUiModel {
  cursor: ItemStack | null = null;
  offhand: ItemStack | null = null;
  readonly armor: ArmorEquipment = {
    helmet: null,
    chestplate: null,
    leggings: null,
    boots: null,
  };
  readonly craft2: Array<ItemStack | null> = [null, null, null, null];
  readonly craft3: Array<ItemStack | null> = new Array(9).fill(null);

  constructor(
    readonly inventory: Inventory,
    readonly chestInv: Inventory,
    readonly furnace: FurnaceState,
  ) {}

  get armorPoints(): number {
    return getArmorPoints(this.armor);
  }

  clickInventorySlot(index: number, button: "left" | "right" = "left"): void {
    this.cursor = interactSlot(this.inventory.slots, index, this.cursor, button);
  }

  clickChestSlot(index: number, button: "left" | "right" = "left"): void {
    this.cursor = interactSlot(this.chestInv.slots, index, this.cursor, button);
  }

  clickCraftSlot(isTable: boolean, index: number, button: "left" | "right" = "left"): void {
    const grid = isTable ? this.craft3 : this.craft2;
    this.cursor = interactSlot(grid, index, this.cursor, button);
  }

  clickOffhand(button: "left" | "right" = "left"): void {
    const arr: Array<ItemStack | null> = [this.offhand];
    this.cursor = interactSlot(arr, 0, this.cursor, button);
    this.offhand = arr[0] ?? null;
  }

  clickArmorSlot(slot: ArmorSlot): void {
    const current = this.armor[slot];
    if (this.cursor) {
      const def = ITEM_DEFS[this.cursor.id];
      if (def?.armorSlot !== slot) return;
      this.armor[slot] = this.cursor;
      this.cursor = current;
    } else if (current) {
      this.cursor = current;
      this.armor[slot] = null;
    }
  }

  equipArmorFromInventory(invIndex: number): boolean {
    const stack = this.inventory.slots[invIndex];
    if (!stack) return false;
    const slot = ITEM_DEFS[stack.id]?.armorSlot;
    if (!slot) return false;
    const prev = this.armor[slot];
    this.armor[slot] = stack;
    this.inventory.slots[invIndex] = prev;
    return true;
  }

  shiftClickInventory(index: number, chestOpen = false): boolean {
    if (chestOpen) {
      return moveStackToRange(this.inventory.slots, index, this.chestInv.slots, 0, this.chestInv.slots.length);
    }
    if (index < 9) {
      return moveStackToRange(this.inventory.slots, index, this.inventory.slots, 9, 36);
    }
    return moveStackToRange(this.inventory.slots, index, this.inventory.slots, 0, 9);
  }

  shiftClickChest(index: number): boolean {
    return moveStackToRange(this.chestInv.slots, index, this.inventory.slots, 0, 36);
  }

  clickFurnaceSlot(kind: "input" | "fuel" | "output", button: "left" | "right" = "left"): void {
    if (kind === "output") {
      if (!this.furnace.output) return;
      if (!this.cursor) {
        this.cursor = this.furnace.output;
        this.furnace.output = null;
      } else if (this.cursor.id === this.furnace.output.id) {
        const maxStack = ITEM_DEFS[this.cursor.id]?.maxStack ?? 64;
        const add = Math.min(maxStack - this.cursor.count, this.furnace.output.count);
        this.cursor.count += add;
        this.furnace.output.count -= add;
        if (this.furnace.output.count <= 0) this.furnace.output = null;
      }
      return;
    }
    const arr: Array<ItemStack | null> = [this.furnace[kind]];
    this.cursor = interactSlot(arr, 0, this.cursor, button);
    this.furnace[kind] = arr[0] ?? null;
  }

  getCraftingOutput(isTable: boolean): CraftingRecipe | null {
    return matchCraftingGrid(isTable ? this.craft3 : this.craft2, isTable);
  }

  takeCraftingOutput(isTable: boolean): boolean {
    const grid = isTable ? this.craft3 : this.craft2;
    const recipe = matchCraftingGrid(grid, isTable);
    if (!recipe) return false;
    const maxStack = ITEM_DEFS[recipe.outputId]?.maxStack ?? 64;
    if (this.cursor) {
      if (this.cursor.id !== recipe.outputId || this.cursor.count + recipe.outputCount > maxStack) {
        return false;
      }
      this.cursor.count += recipe.outputCount;
    } else {
      const dur = ITEM_DEFS[recipe.outputId]?.durability ?? 0;
      this.cursor =
        dur > 0
          ? { id: recipe.outputId, count: recipe.outputCount, durability: dur }
          : { id: recipe.outputId, count: recipe.outputCount };
    }
    consumeCraftingGrid(grid);
    return true;
  }

  grantArmorSet(tier: "leather" | "iron"): void {
    const pieces = [
      `minecraft:${tier}_helmet`,
      `minecraft:${tier}_chestplate`,
      `minecraft:${tier}_leggings`,
      `minecraft:${tier}_boots`,
    ];
    for (const id of pieces) {
      this.inventory.addItem(id, 1);
    }
  }
}
