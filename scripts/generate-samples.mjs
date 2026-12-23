import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyOp,
  createDefaultScene,
  validateScene,
} from "../packages/core/dist/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const samplesDir = resolve(repoRoot, "samples");

class SceneBuilder {
  constructor(fps = 24, durationFrames = 120) {
    this.scene = createDefaultScene({ fps, durationFrames });
    this.ops = [];
  }

  set(x, y, z, blockId, props) {
    const op = { type: "block.set", pos: [x, y, z], blockId };
    if (props !== undefined) op.props = { ...props };
    this.ops.push(op);
    return this;
  }

  remove(x, y, z) {
    this.ops.push({ type: "block.remove", pos: [x, y, z] });
    return this;
  }

  fill(x1, y1, z1, x2, y2, z2, blockId, props) {
    const op = {
      type: "block.fill",
      from: [x1, y1, z1],
      to: [x2, y2, z2],
      blockId,
    };
    if (props !== undefined) op.props = { ...props };
    this.ops.push(op);
    return this;
  }

  hollowBox(x1, y1, z1, x2, y2, z2, blockId) {
    this.fill(x1, y1, z1, x2, y2, z2, blockId);
    if (x2 - x1 >= 2 && z2 - z1 >= 2 && y2 - y1 >= 0) {
      this.fill(x1 + 1, y1, z1 + 1, x2 - 1, y2, z2 - 1, "minecraft:air");
    }
    return this;
  }

  tree(cx, baseY, cz, trunkHeight = 4) {
    // Trunk
    this.fill(cx, baseY, cz, cx, baseY + trunkHeight - 1, cz, "minecraft:oak_log");
    // Lower canopy layer
    const l1 = baseY + trunkHeight - 1;
    this.fill(cx - 2, l1, cz - 2, cx + 2, l1, cz + 2, "minecraft:oak_leaves");
    // Second canopy layer
    this.fill(cx - 2, l1 + 1, cz - 2, cx + 2, l1 + 1, cz + 2, "minecraft:oak_leaves");
    this.remove(cx - 2, l1 + 1, cz - 2);
    this.remove(cx + 2, l1 + 1, cz - 2);
    this.remove(cx - 2, l1 + 1, cz + 2);
    this.remove(cx + 2, l1 + 1, cz + 2);
    // Third canopy layer
    this.fill(cx - 1, l1 + 2, cz - 1, cx + 1, l1 + 2, cz + 1, "minecraft:oak_leaves");
    // Crown
    this.set(cx, l1 + 3, cz, "minecraft:oak_leaves");
    this.set(cx - 1, l1 + 3, cz, "minecraft:oak_leaves");
    this.set(cx + 1, l1 + 3, cz, "minecraft:oak_leaves");
    this.set(cx, l1 + 3, cz - 1, "minecraft:oak_leaves");
    this.set(cx, l1 + 3, cz + 1, "minecraft:oak_leaves");
    // Keep trunk inside lower canopy
    this.fill(cx, baseY, cz, cx, baseY + trunkHeight - 1, cz, "minecraft:oak_log");
    return this;
  }

  lampPost(x, baseY, z, height = 3) {
    this.fill(x, baseY, z, x, baseY + height - 1, z, "minecraft:oak_log");
    this.set(x, baseY + height, z, "minecraft:glowstone");
    return this;
  }

  camera(pos, target, fov = 50) {
    this.ops.push({ type: "camera.setDefault", pos, target, fov });
    return this;
  }

  kf(targetPath, frame, value, easing = "easeInOut") {
    this.ops.push({ type: "kf.set", targetPath, frame, value, easing });
    return this;
  }

  flush() {
    if (this.ops.length === 0) return this.scene;
    // Apply in chunks so very large scenes stay clean & responsive
    const chunkSize = 100;
    for (let i = 0; i < this.ops.length; i += chunkSize) {
      const chunk = this.ops.slice(i, i + chunkSize);
      const res = applyOp(this.scene, { type: "batch", ops: chunk });
      if (!res.ok) {
        throw new Error(`Batch failed at offset ${i}: ${res.error}`);
      }
      this.scene = res.scene;
    }
    this.ops = [];
    const check = validateScene(this.scene);
    if (!check.valid) {
      throw new Error(
        `Generated invalid scene: ${check.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
      );
    }
    return this.scene;
  }
}

function addSteveWalkAndWave(b, { startX = 0, startZ = 2, endX = 0, endZ = 5 } = {}) {
  // Root movement forward and back
  b.kf("steve.root.pos", 0, [startX, 0, startZ], "easeInOut");
  b.kf("steve.root.pos", 60, [endX, 0, endZ], "easeInOut");
  b.kf("steve.root.pos", 120, [startX, 0, startZ], "easeInOut");

  // Slight torso turn while looking around
  b.kf("steve.head.rot", 0, [0, 0, 0], "easeInOut");
  b.kf("steve.head.rot", 30, [-5, 22, 0], "easeInOut");
  b.kf("steve.head.rot", 60, [0, -18, 0], "easeInOut");
  b.kf("steve.head.rot", 90, [-4, 15, 0], "easeInOut");
  b.kf("steve.head.rot", 120, [0, 0, 0], "easeInOut");

  // Friendly right-arm wave
  b.kf("steve.rightArm.rot", 0, [0, 0, 0], "easeInOut");
  b.kf("steve.rightArm.rot", 20, [-145, 0, 18], "easeInOut");
  b.kf("steve.rightArm.rot", 40, [-125, 0, -12], "easeInOut");
  b.kf("steve.rightArm.rot", 60, [-145, 0, 18], "easeInOut");
  b.kf("steve.rightArm.rot", 80, [-125, 0, -12], "easeInOut");
  b.kf("steve.rightArm.rot", 120, [0, 0, 0], "easeInOut");

  // Left arm natural swing
  b.kf("steve.leftArm.rot", 0, [-18, 0, 0], "linear");
  b.kf("steve.leftArm.rot", 30, [18, 0, 0], "linear");
  b.kf("steve.leftArm.rot", 60, [-18, 0, 0], "linear");
  b.kf("steve.leftArm.rot", 90, [18, 0, 0], "linear");
  b.kf("steve.leftArm.rot", 120, [-18, 0, 0], "linear");

  // Walking legs
  b.kf("steve.leftLeg.rot", 0, [22, 0, 0], "linear");
  b.kf("steve.leftLeg.rot", 20, [-22, 0, 0], "linear");
  b.kf("steve.leftLeg.rot", 40, [22, 0, 0], "linear");
  b.kf("steve.leftLeg.rot", 60, [-22, 0, 0], "linear");
  b.kf("steve.leftLeg.rot", 80, [22, 0, 0], "linear");
  b.kf("steve.leftLeg.rot", 100, [-22, 0, 0], "linear");
  b.kf("steve.leftLeg.rot", 120, [22, 0, 0], "linear");

  b.kf("steve.rightLeg.rot", 0, [-22, 0, 0], "linear");
  b.kf("steve.rightLeg.rot", 20, [22, 0, 0], "linear");
  b.kf("steve.rightLeg.rot", 40, [-22, 0, 0], "linear");
  b.kf("steve.rightLeg.rot", 60, [22, 0, 0], "linear");
  b.kf("steve.rightLeg.rot", 80, [-22, 0, 0], "linear");
  b.kf("steve.rightLeg.rot", 100, [22, 0, 0], "linear");
  b.kf("steve.rightLeg.rot", 120, [-22, 0, 0], "linear");
}

/**
 * Sample 1: Cozy Minecraft Village (also used as the default demo scene).
 * Includes: crossroads, town well, oak cottage, blacksmith workshop with lava forge,
 * irrigated garden plot, pond, lamp posts, oak trees, and animated Steve.
 */
export function buildVillageScene() {
  const b = new SceneBuilder(24, 120);

  // Base terrain: grassy plateau with dirt underside
  b.fill(-12, -2, -12, 11, -2, 11, "minecraft:dirt");
  b.fill(-12, -1, -12, 11, -1, 11, "minecraft:grass_block");

  // Cobblestone & gravel crossroads
  b.fill(-11, -1, 0, 10, -1, 2, "minecraft:gravel");
  b.fill(-1, -1, -10, 1, -1, 10, "minecraft:gravel");
  b.fill(-2, -1, -1, 2, -1, 3, "minecraft:cobblestone");
  // Subtle cobblestone curb stones
  b.set(-4, -1, 0, "minecraft:cobblestone");
  b.set(4, -1, 2, "minecraft:cobblestone");
  b.set(0, -1, -3, "minecraft:cobblestone");
  b.set(0, -1, 6, "minecraft:cobblestone");
  b.set(-7, -1, 1, "minecraft:cobblestone");
  b.set(7, -1, 1, "minecraft:cobblestone");

  // ---- 1. Village Well (center-back) ----
  b.hollowBox(-2, 0, -7, 1, 0, -4, "minecraft:cobblestone");
  b.fill(-1, -1, -6, 0, -1, -5, "minecraft:water", { level: "0" });
  // Fence posts and rails around the well rim (linked to each other)
  b.fill(-2, 1, -7, -2, 2, -7, "minecraft:oak_fence");
  b.fill(1, 1, -7, 1, 2, -7, "minecraft:oak_fence");
  b.fill(-2, 1, -4, -2, 2, -4, "minecraft:oak_fence");
  b.fill(1, 1, -4, 1, 2, -4, "minecraft:oak_fence");
  b.fill(-1, 1, -7, 0, 1, -7, "minecraft:oak_fence");
  b.fill(-1, 1, -4, 0, 1, -4, "minecraft:oak_fence");
  b.fill(-2, 1, -6, -2, 1, -5, "minecraft:oak_fence");
  b.fill(1, 1, -6, 1, 1, -5, "minecraft:oak_fence");
  // Standing torches beside the well
  b.set(-3, 0, -5, "minecraft:torch");
  b.set(2, 0, -5, "minecraft:torch");
  // Pitched oak stair roof over well
  b.fill(-2, 3, -7, 1, 3, -7, "minecraft:oak_stairs", {
    facing: "north",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-2, 3, -4, 1, 3, -4, "minecraft:oak_stairs", {
    facing: "south",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-2, 4, -6, 1, 4, -6, "minecraft:oak_stairs", {
    facing: "north",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-2, 4, -5, 1, 4, -5, "minecraft:oak_stairs", {
    facing: "south",
    half: "bottom",
    shape: "straight",
  });

  // ---- 2. Classic Oak Cottage (left, facing +Z road) ----
  // Floor & cobblestone foundation
  b.fill(-10, -1, -9, -5, -1, -4, "minecraft:cobblestone");
  b.hollowBox(-10, 0, -9, -5, 0, -4, "minecraft:cobblestone");
  // Walls
  b.hollowBox(-10, 1, -9, -5, 2, -4, "minecraft:oak_planks");
  // Oak log corner pillars
  for (const [cx, cz] of [
    [-10, -9],
    [-5, -9],
    [-10, -4],
    [-5, -4],
  ]) {
    b.fill(cx, 0, cz, cx, 3, cz, "minecraft:oak_log");
  }
  // Door opening facing the road (+Z)
  b.remove(-8, 0, -4);
  b.remove(-8, 1, -4);
  b.set(-8, -1, -3, "minecraft:cobblestone");
  b.set(-7, -1, -3, "minecraft:cobblestone");
  // Glass windows
  b.set(-6, 1, -4, "minecraft:glass");
  b.set(-10, 1, -6, "minecraft:glass");
  b.set(-10, 1, -7, "minecraft:glass");
  b.set(-5, 1, -6, "minecraft:glass");
  b.set(-8, 1, -9, "minecraft:glass");
  b.set(-7, 1, -9, "minecraft:glass");
  // Top plank plate
  b.fill(-10, 3, -9, -5, 3, -4, "minecraft:oak_planks");
  // Pitched spruce stair roof with 1-block overhang
  b.fill(-11, 3, -10, -4, 3, -10, "minecraft:spruce_stairs", {
    facing: "north",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-11, 3, -3, -4, 3, -3, "minecraft:spruce_stairs", {
    facing: "south",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-11, 4, -9, -4, 4, -9, "minecraft:spruce_stairs", {
    facing: "north",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-11, 4, -4, -4, 4, -4, "minecraft:spruce_stairs", {
    facing: "south",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-11, 5, -8, -4, 5, -8, "minecraft:spruce_stairs", {
    facing: "north",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-11, 5, -5, -4, 5, -5, "minecraft:spruce_stairs", {
    facing: "south",
    half: "bottom",
    shape: "straight",
  });
  b.fill(-11, 6, -7, -4, 6, -6, "minecraft:spruce_planks");
  // Gable ends
  b.fill(-10, 4, -8, -10, 4, -5, "minecraft:oak_planks");
  b.fill(-5, 4, -8, -5, 4, -5, "minecraft:oak_planks");
  b.fill(-10, 5, -7, -10, 5, -6, "minecraft:oak_planks");
  b.fill(-5, 5, -7, -5, 5, -6, "minecraft:oak_planks");
  // Stone brick chimney
  b.fill(-9, 4, -8, -9, 7, -8, "minecraft:stone_bricks");
  b.set(-9, 8, -8, "minecraft:cobblestone");
  // Warm porch lantern, wall torch, and oak slab doorstep
  b.set(-7, 2, -3, "minecraft:glowstone");
  b.set(-9, 1, -3, "minecraft:wall_torch", { facing: "south" });
  b.set(-8, 0, -3, "minecraft:oak_slab", { type: "bottom" });

  // ---- 3. Blacksmith Workshop (right, facing +Z road) ----
  b.fill(4, -1, -9, 9, -1, -4, "minecraft:stone_bricks");
  b.fill(4, 0, -9, 9, 0, -7, "minecraft:stone_bricks");
  b.hollowBox(4, 1, -9, 9, 2, -7, "minecraft:cobblestone");
  // Open front porch with oak log pillars
  b.fill(4, 0, -4, 4, 2, -4, "minecraft:oak_log");
  b.fill(9, 0, -4, 9, 2, -4, "minecraft:oak_log");
  b.fill(6, 0, -4, 6, 2, -4, "minecraft:oak_log");
  // Stone brick roof overhang with stone brick slab cap
  b.fill(3, 3, -10, 10, 3, -3, "minecraft:stone_bricks");
  b.fill(4, 4, -9, 9, 4, -4, "minecraft:stone_brick_slab", {
    type: "bottom",
  });
  // Wall torches on the forge front wall
  b.set(5, 2, -6, "minecraft:wall_torch", { facing: "south" });
  b.set(8, 2, -6, "minecraft:wall_torch", { facing: "south" });
  // Forge lava pit & iron block anvil
  b.set(8, 0, -6, "minecraft:lava");
  b.set(8, 0, -5, "minecraft:stone_bricks");
  b.set(7, 0, -6, "minecraft:stone_bricks");
  b.set(7, 1, -6, "minecraft:stone_bricks");
  b.set(5, 0, -5, "minecraft:iron_block");
  b.set(5, 1, -6, "minecraft:glowstone");
  // Side glass window
  b.set(9, 1, -8, "minecraft:glass");
  b.set(4, 1, -8, "minecraft:glass");

  // ---- 4. Irrigated Farm Plot (front-right) ----
  b.hollowBox(4, 0, 4, 9, 0, 9, "minecraft:oak_log");
  b.fill(5, -1, 5, 8, -1, 8, "minecraft:dirt");
  b.fill(6, -1, 5, 7, -1, 8, "minecraft:water");
  // Cross plant flowers, grass, and a sapling along the dirt rows
  const gardenPlants = [
    "minecraft:poppy",
    "minecraft:dandelion",
    "minecraft:short_grass",
    "minecraft:oak_sapling",
  ];
  for (let z = 5; z <= 8; z++) {
    b.set(5, 0, z, gardenPlants[z - 5]);
    b.set(8, 0, z, gardenPlants[8 - z]);
  }
  // Remove front gate block for access
  b.remove(6, 0, 4);
  b.remove(7, 0, 4);

  // ---- 5. Village Pond (front-left, recessed basin) ----
  b.fill(-9, -1, 4, -5, -1, 8, "minecraft:sand");
  b.fill(-8, -1, 5, -6, -1, 7, "minecraft:air");
  b.fill(-8, -2, 5, -6, -2, 7, "minecraft:water", { level: "0" });
  b.set(-7, -2, 6, "minecraft:water", { level: "1" });
  b.set(-7, -1, 4, "minecraft:sand");
  b.set(-5, -1, 6, "minecraft:sand");
  b.set(-9, 0, 4, "minecraft:cobblestone");
  b.set(-8, 0, 8, "minecraft:oak_leaves");

  // ---- 6. Lamp Posts along crossroads ----
  b.lampPost(-3, 0, 3, 3);
  b.lampPost(3, 0, 3, 3);
  b.lampPost(-3, 0, -1, 3);
  b.lampPost(3, 0, -1, 3);

  // ---- 7. Decorative Oak Trees ----
  b.tree(-10, 0, 9, 4);
  b.tree(10, 0, -11, 4);
  b.tree(-3, 0, -10, 4);

  // ---- 8. Market Stall (small colorful touch near square) ----
  b.set(3, 0, 5, "minecraft:oak_log");
  b.set(3, 1, 5, "minecraft:oak_log");
  b.set(3, 0, 7, "minecraft:oak_log");
  b.set(3, 1, 7, "minecraft:oak_log");
  b.fill(2, 2, 5, 3, 2, 7, "minecraft:red_wool");
  b.set(2, 2, 6, "minecraft:white_wool");
  b.set(3, 2, 6, "minecraft:white_wool");

  // ---- Camera & Animated Steve ----
  b.camera([11, 7.5, 15], [0, 1.5, -1], 50);
  b.kf("camera.pos", 0, [11, 7.5, 15], "easeInOut");
  b.kf("camera.pos", 60, [-10, 6.8, 15], "easeInOut");
  b.kf("camera.pos", 120, [11, 7.5, 15], "easeInOut");
  b.kf("camera.target", 0, [0, 1.5, -1], "easeInOut");
  b.kf("camera.target", 60, [0, 1.5, 1], "easeInOut");
  b.kf("camera.target", 120, [0, 1.5, -1], "easeInOut");

  addSteveWalkAndWave(b, { startX: 0, startZ: 1, endX: 0, endZ: 5 });

  return b.flush();
}

/**
 * Sample 2: Nice Two-Story Minecraft House Showcase.
 * Stone brick foundation, timber-framed oak/birch walls, glass bay windows,
 * pitched spruce gable roof, tall fireplace chimney, front porch, awning, and yard.
 */
export function buildCozyHouseScene() {
  const b = new SceneBuilder(24, 120);

  // Lush yard terrain
  b.fill(-9, -2, -9, 9, -2, 9, "minecraft:dirt");
  b.fill(-9, -1, -9, 9, -1, 9, "minecraft:grass_block");

  // Winding cobblestone & gravel walkway
  b.fill(-1, -1, 2, 1, -1, 8, "minecraft:gravel");
  b.set(0, -1, 2, "minecraft:cobblestone");
  b.set(0, -1, 4, "minecraft:cobblestone");
  b.set(-1, -1, 6, "minecraft:cobblestone");
  b.set(1, -1, 7, "minecraft:cobblestone");

  // Raised stone brick foundation (y = 0)
  b.fill(-5, 0, -6, 5, 0, 1, "minecraft:stone_bricks");
  // Front entry step
  b.fill(-1, 0, 2, 1, 0, 2, "minecraft:cobblestone");

  // First floor walls (y = 1..3)
  b.hollowBox(-5, 1, -6, 5, 3, 1, "minecraft:oak_planks");
  // Oak log corner pillars
  for (const [cx, cz] of [
    [-5, -6],
    [5, -6],
    [-5, 1],
    [5, 1],
    [-2, 1],
    [2, 1],
  ]) {
    b.fill(cx, 0, cz, cx, 7, cz, "minecraft:oak_log");
  }
  // Wide front doorway
  b.remove(0, 1, 1);
  b.remove(0, 2, 1);
  // First-floor glass windows
  b.fill(-4, 2, 1, -3, 2, 1, "minecraft:glass");
  b.fill(3, 2, 1, 4, 2, 1, "minecraft:glass");
  b.fill(-5, 2, -4, -5, 2, -2, "minecraft:glass");
  b.fill(5, 2, -4, 5, 2, -2, "minecraft:glass");
  b.fill(-2, 2, -6, 2, 2, -6, "minecraft:glass");

  // Front porch canopy + lanterns
  b.fill(-2, 3, 2, 2, 3, 3, "minecraft:spruce_planks");
  b.fill(-2, 0, 3, -2, 2, 3, "minecraft:oak_log");
  b.fill(2, 0, 3, 2, 2, 3, "minecraft:oak_log");
  b.set(-1, 2, 2, "minecraft:glowstone");
  b.set(1, 2, 2, "minecraft:glowstone");

  // Second floor timber belt & birch walls (y = 4..6)
  b.fill(-5, 4, -6, 5, 4, 1, "minecraft:oak_log");
  b.hollowBox(-5, 5, -6, 5, 6, 1, "minecraft:birch_planks");
  b.fill(-3, 5, 1, -2, 6, 1, "minecraft:glass");
  b.fill(2, 5, 1, 3, 6, 1, "minecraft:glass");
  b.fill(0, 5, 1, 0, 6, 1, "minecraft:glass");
  b.fill(-5, 5, -3, -5, 5, -2, "minecraft:glass");
  b.fill(5, 5, -3, 5, 5, -2, "minecraft:glass");

  // Pitched spruce gable roof with overhang
  for (let step = 0; step <= 4; step++) {
    const y = 7 + step;
    const zFront = 2 - step;
    const zBack = -7 + step;
    if (zFront >= zBack) {
      b.fill(-6, y, zFront, 6, y, zFront, "minecraft:spruce_planks");
      b.fill(-6, y, zBack, 6, y, zBack, "minecraft:spruce_planks");
      // Fill interior gable ends
      if (zFront > zBack) {
        b.fill(-5, y, zBack + 1, -5, y, zFront - 1, "minecraft:birch_planks");
        b.fill(5, y, zBack + 1, 5, y, zFront - 1, "minecraft:birch_planks");
      }
    }
  }
  // Stone brick roof ridge cap
  b.fill(-6, 11, -3, 6, 11, -2, "minecraft:stone_bricks");

  // Tall brick chimney on left side
  b.fill(-6, 0, -4, -6, 12, -3, "minecraft:bricks");
  b.set(-6, 13, -4, "minecraft:cobblestone");
  b.set(-6, 13, -3, "minecraft:cobblestone");

  // Side patio awning (red & white wool)
  b.fill(6, 3, -4, 8, 3, -1, "minecraft:red_wool");
  b.fill(6, 3, -3, 8, 3, -3, "minecraft:white_wool");
  b.fill(6, 3, -1, 8, 3, -1, "minecraft:white_wool");
  b.fill(8, 0, -4, 8, 2, -4, "minecraft:oak_log");
  b.fill(8, 0, -1, 8, 2, -1, "minecraft:oak_log");

  // Yard hedges, small pond, and oak tree
  b.fill(-4, 0, 2, -3, 0, 2, "minecraft:oak_leaves");
  b.fill(3, 0, 2, 4, 0, 2, "minecraft:oak_leaves");
  b.fill(-7, -1, 3, -4, -1, 6, "minecraft:sand");
  b.fill(-6, -1, 4, -5, -1, 5, "minecraft:water");
  b.tree(7, 0, 6, 4);
  b.lampPost(-2, 0, 7, 3);
  b.lampPost(2, 0, 7, 3);

  // Camera & animated Steve
  b.camera([10, 6.5, 13], [0, 3.2, -1.5], 50);
  b.kf("camera.pos", 0, [10, 6.5, 13], "easeInOut");
  b.kf("camera.pos", 60, [-9, 6.0, 12.5], "easeInOut");
  b.kf("camera.pos", 120, [10, 6.5, 13], "easeInOut");
  b.kf("camera.target", 0, [0, 3.2, -1.5], "easeInOut");
  b.kf("camera.target", 120, [0, 3.2, -1.5], "easeInOut");

  addSteveWalkAndWave(b, { startX: 0, startZ: 3, endX: 0, endZ: 6 });

  return b.flush();
}

/**
 * Sample 3: Diamond Mine & Obsidian Portal Cutaway.
 * Showcases underground stone/deepslate layers, mine supports, lava pool,
 * diamond/emerald/gold/redstone/lapis mineral blocks, and glowing lanterns.
 */
export function buildDiamondMineScene() {
  const b = new SceneBuilder(24, 120);

  // Cave floor (deepslate & cobblestone)
  b.fill(-8, -2, -8, 8, -2, 8, "minecraft:deepslate");
  b.fill(-8, -1, -8, 8, -1, 8, "minecraft:stone");
  b.fill(-2, -1, -6, 2, -1, 7, "minecraft:cobblestone");

  // Back & side cutaway walls
  b.fill(-8, 0, -8, 8, 5, -7, "minecraft:stone");
  b.fill(-8, 0, -7, -7, 4, 4, "minecraft:deepslate");
  b.fill(7, 0, -7, 8, 4, 4, "minecraft:deepslate");
  // Grass cap on top of hillside cutaway
  b.fill(-8, 6, -8, 8, 6, -7, "minecraft:grass_block");
  b.fill(-8, 5, -7, -7, 5, 4, "minecraft:grass_block");
  b.fill(7, 5, -7, 8, 5, 4, "minecraft:grass_block");

  // Oak mine support arches
  for (const z of [-4, -1, 2]) {
    b.fill(-3, 0, z, -3, 3, z, "minecraft:oak_log");
    b.fill(3, 0, z, 3, 3, z, "minecraft:oak_log");
    b.fill(-3, 4, z, 3, 4, z, "minecraft:oak_planks");
    b.set(-2, 3, z, "minecraft:glowstone");
    b.set(2, 3, z, "minecraft:glowstone");
  }

  // Obsidian portal frame in back wall
  b.fill(-2, 0, -6, 2, 0, -6, "minecraft:obsidian");
  b.fill(-2, 4, -6, 2, 4, -6, "minecraft:obsidian");
  b.fill(-2, 1, -6, -2, 3, -6, "minecraft:obsidian");
  b.fill(2, 1, -6, 2, 3, -6, "minecraft:obsidian");
  b.fill(-1, 1, -6, 1, 3, -6, "minecraft:purple_wool");

  // Glowing lava pool on right side
  b.fill(4, -1, -4, 6, -1, 1, "minecraft:obsidian");
  b.fill(4, -1, -3, 6, -1, 0, "minecraft:lava");

  // Sparkling ore / mineral clusters
  b.set(-5, 0, -2, "minecraft:diamond_block");
  b.set(-6, 1, -2, "minecraft:diamond_block");
  b.set(-5, 0, -1, "minecraft:lapis_block");
  b.set(-5, 1, 2, "minecraft:emerald_block");
  b.set(-6, 0, 2, "minecraft:emerald_block");
  b.set(5, 0, 3, "minecraft:gold_block");
  b.set(6, 1, 3, "minecraft:gold_block");
  b.set(5, 0, -5, "minecraft:redstone_block");
  b.set(6, 0, -5, "minecraft:redstone_block");
  b.set(-5, 2, -6, "minecraft:quartz_block");

  // Camera & animated Steve
  b.camera([7, 5, 12], [0, 1.8, -2], 52);
  b.kf("camera.pos", 0, [7, 5, 12], "easeInOut");
  b.kf("camera.pos", 60, [-7, 4.5, 11], "easeInOut");
  b.kf("camera.pos", 120, [7, 5, 12], "easeInOut");
  b.kf("camera.target", 0, [0, 1.8, -2], "easeInOut");
  b.kf("camera.target", 120, [0, 1.8, -2], "easeInOut");

  addSteveWalkAndWave(b, { startX: 0, startZ: 4, endX: 0, endZ: 0 });

  return b.flush();
}

async function writeScene(filePath, scene) {
  await writeFile(filePath, `${JSON.stringify(scene, null, 2)}\n`, "utf8");
  console.log(
    `[sample] ${filePath} (${scene.world.storage.blocks.length} blocks, ${scene.tracks.length} tracks)`,
  );
}

async function main() {
  await mkdir(samplesDir, { recursive: true });

  const village = buildVillageScene();
  const house = buildCozyHouseScene();
  const mine = buildDiamondMineScene();

  await writeScene(resolve(samplesDir, "village.scene.json"), village);
  await writeScene(resolve(samplesDir, "cozy-house.scene.json"), house);
  await writeScene(resolve(samplesDir, "diamond-mine.scene.json"), mine);
  // Make the village the default demo scene
  await writeScene(resolve(repoRoot, "demo-serve.scene.json"), village);
}

const isDirectRun =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  await main();
}
