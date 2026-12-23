// packages/core/src/world/survival.ts
// Authoritative Survival gameplay systems for ZaCraftntion v2.
// Pure TypeScript, zero DOM/Three.js/Node dependencies (Rust-portable).

export type ToolTier = "none" | "wood" | "stone" | "iron" | "diamond";
export type ToolKind = "none" | "pickaxe" | "axe" | "shovel" | "sword";

export type ArmorSlot = "helmet" | "chestplate" | "leggings" | "boots";

export interface ItemDef {
  readonly id: string;
  readonly maxStack: number;
  readonly toolKind: ToolKind;
  readonly toolTier: ToolTier;
  readonly durability: number;
  readonly fuelTicks: number;
  readonly armorSlot?: ArmorSlot;
  readonly armorPoints?: number;
}

export interface ItemStack {
  id: string;
  count: number;
  durability?: number;
}

export const TIER_RANK: Record<ToolTier, number> = {
  none: 0,
  wood: 1,
  stone: 2,
  iron: 3,
  diamond: 4,
};

export const TOOL_SPEED_MULT: Record<ToolTier, number> = {
  none: 1,
  wood: 2,
  stone: 4,
  iron: 6,
  diamond: 8,
};

export const ITEM_DEFS: Record<string, ItemDef> = {
  "minecraft:oak_log": { id: "minecraft:oak_log", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 300 },
  "minecraft:oak_planks": { id: "minecraft:oak_planks", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 300 },
  "minecraft:stick": { id: "minecraft:stick", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 100 },
  "minecraft:crafting_table": { id: "minecraft:crafting_table", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 300 },
  "minecraft:cobblestone": { id: "minecraft:cobblestone", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:stone": { id: "minecraft:stone", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:dirt": { id: "minecraft:dirt", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:sand": { id: "minecraft:sand", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:glass": { id: "minecraft:glass", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:coal": { id: "minecraft:coal", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 1600 },
  "minecraft:iron_ore": { id: "minecraft:iron_ore", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:iron_ingot": { id: "minecraft:iron_ingot", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:gold_ore": { id: "minecraft:gold_ore", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:gold_ingot": { id: "minecraft:gold_ingot", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:diamond": { id: "minecraft:diamond", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:furnace": { id: "minecraft:furnace", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:chest": { id: "minecraft:chest", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 300 },
  "minecraft:torch": { id: "minecraft:torch", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:wooden_pickaxe": { id: "minecraft:wooden_pickaxe", maxStack: 1, toolKind: "pickaxe", toolTier: "wood", durability: 59, fuelTicks: 200 },
  "minecraft:stone_pickaxe": { id: "minecraft:stone_pickaxe", maxStack: 1, toolKind: "pickaxe", toolTier: "stone", durability: 131, fuelTicks: 0 },
  "minecraft:iron_pickaxe": { id: "minecraft:iron_pickaxe", maxStack: 1, toolKind: "pickaxe", toolTier: "iron", durability: 250, fuelTicks: 0 },
  "minecraft:diamond_pickaxe": { id: "minecraft:diamond_pickaxe", maxStack: 1, toolKind: "pickaxe", toolTier: "diamond", durability: 1561, fuelTicks: 0 },
  "minecraft:wooden_sword": { id: "minecraft:wooden_sword", maxStack: 1, toolKind: "sword", toolTier: "wood", durability: 59, fuelTicks: 200 },
  "minecraft:stone_sword": { id: "minecraft:stone_sword", maxStack: 1, toolKind: "sword", toolTier: "stone", durability: 131, fuelTicks: 0 },
  "minecraft:iron_sword": { id: "minecraft:iron_sword", maxStack: 1, toolKind: "sword", toolTier: "iron", durability: 250, fuelTicks: 0 },
  "minecraft:apple": { id: "minecraft:apple", maxStack: 64, toolKind: "none", toolTier: "none", durability: 0, fuelTicks: 0 },
  "minecraft:leather_helmet": { id: "minecraft:leather_helmet", maxStack: 1, toolKind: "none", toolTier: "none", durability: 55, fuelTicks: 0, armorSlot: "helmet", armorPoints: 1 },
  "minecraft:leather_chestplate": { id: "minecraft:leather_chestplate", maxStack: 1, toolKind: "none", toolTier: "none", durability: 80, fuelTicks: 0, armorSlot: "chestplate", armorPoints: 3 },
  "minecraft:leather_leggings": { id: "minecraft:leather_leggings", maxStack: 1, toolKind: "none", toolTier: "none", durability: 75, fuelTicks: 0, armorSlot: "leggings", armorPoints: 2 },
  "minecraft:leather_boots": { id: "minecraft:leather_boots", maxStack: 1, toolKind: "none", toolTier: "none", durability: 65, fuelTicks: 0, armorSlot: "boots", armorPoints: 1 },
  "minecraft:iron_helmet": { id: "minecraft:iron_helmet", maxStack: 1, toolKind: "none", toolTier: "none", durability: 165, fuelTicks: 0, armorSlot: "helmet", armorPoints: 2 },
  "minecraft:iron_chestplate": { id: "minecraft:iron_chestplate", maxStack: 1, toolKind: "none", toolTier: "none", durability: 240, fuelTicks: 0, armorSlot: "chestplate", armorPoints: 6 },
  "minecraft:iron_leggings": { id: "minecraft:iron_leggings", maxStack: 1, toolKind: "none", toolTier: "none", durability: 225, fuelTicks: 0, armorSlot: "leggings", armorPoints: 5 },
  "minecraft:iron_boots": { id: "minecraft:iron_boots", maxStack: 1, toolKind: "none", toolTier: "none", durability: 195, fuelTicks: 0, armorSlot: "boots", armorPoints: 2 },
};

export interface BlockHarvestRule {
  readonly hardness: number;
  readonly preferredTool: ToolKind;
  readonly minTier: ToolTier;
  readonly dropItem: string | null;
}

export const BLOCK_HARVEST_RULES: Record<string, BlockHarvestRule> = {
  "minecraft:oak_log": { hardness: 2.0, preferredTool: "axe", minTier: "none", dropItem: "minecraft:oak_log" },
  "minecraft:oak_planks": { hardness: 2.0, preferredTool: "axe", minTier: "none", dropItem: "minecraft:oak_planks" },
  "minecraft:dirt": { hardness: 0.5, preferredTool: "shovel", minTier: "none", dropItem: "minecraft:dirt" },
  "minecraft:grass_block": { hardness: 0.6, preferredTool: "shovel", minTier: "none", dropItem: "minecraft:dirt" },
  "minecraft:sand": { hardness: 0.5, preferredTool: "shovel", minTier: "none", dropItem: "minecraft:sand" },
  "minecraft:stone": { hardness: 1.5, preferredTool: "pickaxe", minTier: "wood", dropItem: "minecraft:cobblestone" },
  "minecraft:cobblestone": { hardness: 2.0, preferredTool: "pickaxe", minTier: "wood", dropItem: "minecraft:cobblestone" },
  "minecraft:coal_ore": { hardness: 3.0, preferredTool: "pickaxe", minTier: "wood", dropItem: "minecraft:coal" },
  "minecraft:iron_ore": { hardness: 3.0, preferredTool: "pickaxe", minTier: "stone", dropItem: "minecraft:iron_ore" },
  "minecraft:gold_ore": { hardness: 3.0, preferredTool: "pickaxe", minTier: "iron", dropItem: "minecraft:gold_ore" },
  "minecraft:diamond_ore": { hardness: 3.0, preferredTool: "pickaxe", minTier: "iron", dropItem: "minecraft:diamond" },
  "minecraft:bedrock": { hardness: -1, preferredTool: "none", minTier: "none", dropItem: null },
};

export function canHarvestBlock(blockKey: string, toolId: string | null): boolean {
  const rule = BLOCK_HARVEST_RULES[blockKey];
  if (!rule) return true;
  if (rule.hardness < 0) return false;
  if (rule.minTier === "none") return true;
  if (!toolId) return false;
  const def = ITEM_DEFS[toolId];
  if (!def || def.toolKind !== rule.preferredTool) return false;
  return TIER_RANK[def.toolTier] >= TIER_RANK[rule.minTier];
}

export function computeBreakTicks(blockKey: string, toolId: string | null): number {
  const rule = BLOCK_HARVEST_RULES[blockKey];
  if (!rule) return 10;
  if (rule.hardness < 0) return Infinity;
  const harvestable = canHarvestBlock(blockKey, toolId);
  const def = toolId ? ITEM_DEFS[toolId] : undefined;
  let speed = 1;
  if (def && def.toolKind === rule.preferredTool) {
    speed = TOOL_SPEED_MULT[def.toolTier];
  }
  const damagePerTick = speed / rule.hardness / (harvestable ? 30 : 100);
  return Math.max(1, Math.ceil(1 / damagePerTick));
}

export function getBlockDrop(blockKey: string, toolId: string | null): string | null {
  if (!canHarvestBlock(blockKey, toolId)) return null;
  const rule = BLOCK_HARVEST_RULES[blockKey];
  return rule ? rule.dropItem : blockKey;
}

// --- Inventory ---
export class Inventory {
  readonly slots: Array<ItemStack | null>;

  constructor(size = 36) {
    this.slots = new Array(size).fill(null);
  }

  addItem(id: string, count: number): number {
    const maxStack = ITEM_DEFS[id]?.maxStack ?? 64;
    let remaining = count;
    // Fill existing stacks first
    for (let i = 0; i < this.slots.length && remaining > 0; i++) {
      const s = this.slots[i];
      if (s && s.id === id && s.count < maxStack) {
        const take = Math.min(remaining, maxStack - s.count);
        s.count += take;
        remaining -= take;
      }
    }
    // Empty slots next
    for (let i = 0; i < this.slots.length && remaining > 0; i++) {
      if (!this.slots[i]) {
        const take = Math.min(remaining, maxStack);
        const dur = ITEM_DEFS[id]?.durability ?? 0;
        this.slots[i] = dur > 0 ? { id, count: take, durability: dur } : { id, count: take };
        remaining -= take;
      }
    }
    return count - remaining;
  }

  removeItem(id: string, count: number): number {
    let remaining = count;
    for (let i = 0; i < this.slots.length && remaining > 0; i++) {
      const s = this.slots[i];
      if (s && s.id === id) {
        const take = Math.min(remaining, s.count);
        s.count -= take;
        remaining -= take;
        if (s.count <= 0) this.slots[i] = null;
      }
    }
    return count - remaining;
  }

  countItem(id: string): number {
    let total = 0;
    for (const s of this.slots) {
      if (s && s.id === id) total += s.count;
    }
    return total;
  }
}

// --- Crafting ---
export interface CraftingRecipe {
  readonly id: string;
  readonly requiresTable: boolean;
  readonly ingredients: Readonly<Record<string, number>>;
  readonly outputId: string;
  readonly outputCount: number;
}

export const CRAFTING_RECIPES: readonly CraftingRecipe[] = [
  { id: "oak_planks", requiresTable: false, ingredients: { "minecraft:oak_log": 1 }, outputId: "minecraft:oak_planks", outputCount: 4 },
  { id: "sticks", requiresTable: false, ingredients: { "minecraft:oak_planks": 2 }, outputId: "minecraft:stick", outputCount: 4 },
  { id: "crafting_table", requiresTable: false, ingredients: { "minecraft:oak_planks": 4 }, outputId: "minecraft:crafting_table", outputCount: 1 },
  { id: "torch", requiresTable: false, ingredients: { "minecraft:coal": 1, "minecraft:stick": 1 }, outputId: "minecraft:torch", outputCount: 4 },
  { id: "wooden_pickaxe", requiresTable: true, ingredients: { "minecraft:oak_planks": 3, "minecraft:stick": 2 }, outputId: "minecraft:wooden_pickaxe", outputCount: 1 },
  { id: "stone_pickaxe", requiresTable: true, ingredients: { "minecraft:cobblestone": 3, "minecraft:stick": 2 }, outputId: "minecraft:stone_pickaxe", outputCount: 1 },
  { id: "iron_pickaxe", requiresTable: true, ingredients: { "minecraft:iron_ingot": 3, "minecraft:stick": 2 }, outputId: "minecraft:iron_pickaxe", outputCount: 1 },
  { id: "diamond_pickaxe", requiresTable: true, ingredients: { "minecraft:diamond": 3, "minecraft:stick": 2 }, outputId: "minecraft:diamond_pickaxe", outputCount: 1 },
  { id: "furnace", requiresTable: true, ingredients: { "minecraft:cobblestone": 8 }, outputId: "minecraft:furnace", outputCount: 1 },
  { id: "chest", requiresTable: true, ingredients: { "minecraft:oak_planks": 8 }, outputId: "minecraft:chest", outputCount: 1 },
];

export function craftRecipe(
  inv: Inventory,
  recipeId: string,
  hasCraftingTable: boolean,
): boolean {
  const recipe = CRAFTING_RECIPES.find((r) => r.id === recipeId);
  if (!recipe) return false;
  if (recipe.requiresTable && !hasCraftingTable) return false;
  for (const [id, need] of Object.entries(recipe.ingredients)) {
    if (inv.countItem(id) < need) return false;
  }
  for (const [id, need] of Object.entries(recipe.ingredients)) {
    inv.removeItem(id, need);
  }
  inv.addItem(recipe.outputId, recipe.outputCount);
  return true;
}

// --- Dropped items ---
export interface DroppedItem {
  id: number;
  itemId: string;
  count: number;
  x: number;
  y: number;
  z: number;
  ageTicks: number;
}

export function spawnOrMergeDroppedItem(
  items: DroppedItem[],
  nextId: number,
  itemId: string,
  count: number,
  x: number,
  y: number,
  z: number,
): number {
  const maxStack = ITEM_DEFS[itemId]?.maxStack ?? 64;
  for (const it of items) {
    if (it.itemId === itemId && it.count + count <= maxStack) {
      const dist2 = (it.x - x) ** 2 + (it.y - y) ** 2 + (it.z - z) ** 2;
      if (dist2 <= 1.5 * 1.5) {
        it.count += count;
        return nextId;
      }
    }
  }
  items.push({ id: nextId, itemId, count, x, y, z, ageTicks: 0 });
  return nextId + 1;
}

export function collectNearbyItems(
  items: DroppedItem[],
  inv: Inventory,
  px: number,
  py: number,
  pz: number,
  radius = 1.5,
): number {
  const r2 = radius * radius;
  let collected = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    const d2 = (it.x - px) ** 2 + (it.y - py) ** 2 + (it.z - pz) ** 2;
    if (d2 <= r2) {
      const added = inv.addItem(it.itemId, it.count);
      collected += added;
      if (added >= it.count) {
        items.splice(i, 1);
      } else {
        it.count -= added;
      }
    }
  }
  return collected;
}

// --- Survival Vitals ---
export interface SurvivalVitals {
  health: number;
  maxHealth: number;
  hunger: number;
  saturation: number;
  airTicks: number;
  maxAirTicks: number;
  dead: boolean;
}

export function createSurvivalVitals(): SurvivalVitals {
  return {
    health: 20,
    maxHealth: 20,
    hunger: 20,
    saturation: 5,
    airTicks: 300,
    maxAirTicks: 300,
    dead: false,
  };
}

export function stepSurvivalVitals(
  v: SurvivalVitals,
  inWaterHead: boolean,
  tick: number,
): void {
  if (v.dead) return;
  if (inWaterHead) {
    v.airTicks = Math.max(0, v.airTicks - 1);
    if (v.airTicks === 0 && tick % 20 === 0) {
      v.health = Math.max(0, v.health - 2);
    }
  } else {
    v.airTicks = v.maxAirTicks;
  }
  if (v.hunger === 0 && tick % 80 === 0) {
    v.health = Math.max(0, v.health - 1);
  }
  if (v.hunger >= 18 && v.health < v.maxHealth && tick % 80 === 0) {
    v.health = Math.min(v.maxHealth, v.health + 1);
  }
  if (v.health <= 0) {
    v.dead = true;
  }
}

export function respawnVitals(v: SurvivalVitals): void {
  v.health = v.maxHealth;
  v.hunger = 20;
  v.saturation = 5;
  v.airTicks = v.maxAirTicks;
  v.dead = false;
}

// --- Block Entities: Chest & Furnace ---
export const SMELTING_RECIPES: Record<string, string> = {
  "minecraft:iron_ore": "minecraft:iron_ingot",
  "minecraft:gold_ore": "minecraft:gold_ingot",
  "minecraft:sand": "minecraft:glass",
  "minecraft:cobblestone": "minecraft:stone",
};

export const FURNACE_COOK_TICKS = 200;

export class FurnaceState {
  input: ItemStack | null = null;
  fuel: ItemStack | null = null;
  output: ItemStack | null = null;
  burnTimeRemaining = 0;
  cookProgress = 0;

  step(): boolean {
    let produced = false;
    if (this.burnTimeRemaining > 0) this.burnTimeRemaining--;

    const resultId = this.input ? SMELTING_RECIPES[this.input.id] : undefined;
    const canAcceptOutput =
      resultId !== undefined &&
      (!this.output || (this.output.id === resultId && this.output.count < 64));

    if (canAcceptOutput && this.burnTimeRemaining === 0 && this.fuel) {
      const ft = ITEM_DEFS[this.fuel.id]?.fuelTicks ?? 0;
      if (ft > 0) {
        this.burnTimeRemaining = ft;
        this.fuel.count--;
        if (this.fuel.count <= 0) this.fuel = null;
      }
    }

    if (canAcceptOutput && this.burnTimeRemaining > 0 && resultId && this.input) {
      this.cookProgress++;
      if (this.cookProgress >= FURNACE_COOK_TICKS) {
        this.cookProgress = 0;
        this.input.count--;
        if (this.input.count <= 0) this.input = null;
        if (!this.output) this.output = { id: resultId, count: 1 };
        else this.output.count++;
        produced = true;
      }
    } else if (!canAcceptOutput) {
      this.cookProgress = 0;
    }

    return produced;
  }
}

export class ChestState {
  readonly inv = new Inventory(27);
}
