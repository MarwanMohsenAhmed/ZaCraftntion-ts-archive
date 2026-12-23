// packages/renderer-three/tests/blockShapes.test.ts
import { describe, expect, it } from "vitest";
import { getBlockTileMapping } from "../src/blockAtlas.js";
import {
  getBlockShapeKind,
  getBlockShapeModel,
  isShapeBlock,
  type BlockShapeModel,
  type NeighborBlock,
  type NeighborQuery,
} from "../src/blockShapes.js";

const SOLID_NEIGHBOR: NeighborBlock = { blockId: "minecraft:stone" };

function forEachBox(model: BlockShapeModel, fn: (min: readonly number[], max: readonly number[]) => void): void {
  for (const b of model.boxes) fn(b.min, b.max);
}

function expectWellFormed(model: BlockShapeModel): void {
  for (const b of model.boxes) {
    for (let i = 0; i < 3; i++) {
      expect(b.min[i]).toBeGreaterThanOrEqual(0);
      expect(b.max[i]).toBeLessThanOrEqual(1);
      expect(b.min[i]).toBeLessThan(b.max[i]);
    }
  }
  for (const q of model.crossQuads) {
    expect(q.doubleSided).toBe(true);
    for (const c of q.corners) {
      for (const v of c) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
    const len = Math.hypot(q.normal[0], q.normal[1], q.normal[2]);
    expect(len).toBeCloseTo(1, 5);
  }
  if (model.kind === "cross") expect(model.boxes).toHaveLength(0);
  else expect(model.boxes.length).toBeGreaterThan(0);
}

function totalVolume(model: BlockShapeModel): number {
  let volume = 0;
  for (const b of model.boxes) {
    volume +=
      (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
  }
  return volume;
}

describe("blockShapes registry classification", () => {
  it("returns a full cube for unknown blocks", () => {
    const model = getBlockShapeModel("definitely_not_a_block", undefined);
    expect(model.kind).toBe("cube");
    expect(model.fullCube).toBe(true);
    expect(model.frontFace).toBeNull();
    expect(model.boxes).toHaveLength(1);
    expect(model.boxes[0]!.min).toEqual([0, 0, 0]);
    expect(model.boxes[0]!.max).toEqual([1, 1, 1]);
    expect(model.crossQuads).toEqual([]);
  });

  it("classifies representative ids", () => {
    expect(getBlockShapeKind("minecraft:oak_slab")).toBe("slab");
    expect(getBlockShapeKind("oak_stairs")).toBe("stairs");
    expect(getBlockShapeKind("minecraft:oak_fence")).toBe("fence");
    expect(getBlockShapeKind("nether_brick_fence")).toBe("fence");
    expect(getBlockShapeKind("cobblestone_wall")).toBe("wall");
    expect(getBlockShapeKind("minecraft:oak_door")).toBe("door");
    expect(getBlockShapeKind("minecraft:oak_trapdoor")).toBe("trapdoor");
    expect(getBlockShapeKind("torch")).toBe("torch");
    expect(getBlockShapeKind("wall_torch")).toBe("torch");
    expect(getBlockShapeKind("soul_lantern")).toBe("lantern");
    expect(getBlockShapeKind("short_grass")).toBe("cross");
    expect(getBlockShapeKind("oak_log")).toBe("directional");
    expect(getBlockShapeKind("minecraft:chest")).toBe("directional");
    expect(getBlockShapeKind("minecraft:water")).toBe("water");
    expect(getBlockShapeKind("minecraft:stone")).toBe("cube");
  });

  it("isShapeBlock is true only for non-cube kinds", () => {
    expect(isShapeBlock("stone")).toBe(false);
    expect(isShapeBlock("minecraft:unknown_block")).toBe(false);
    expect(isShapeBlock("oak_slab")).toBe(true);
    expect(isShapeBlock("minecraft:oak_stairs")).toBe(true);
    expect(isShapeBlock("oak_log")).toBe(true);
    expect(isShapeBlock("minecraft:water")).toBe(true);
    expect(isShapeBlock("potato")).toBe(true);
  });

  it("normalizes namespaced and un-namespaced ids", () => {
    const plain = getBlockShapeModel("oak_stairs", { facing: "south" });
    const namespaced = getBlockShapeModel("minecraft:oak_stairs", { facing: "south" });
    const wrapped = getBlockShapeModel("  MineCraft:Oak_Stairs ", { facing: "south" });
    expect(plain).toEqual(namespaced);
    expect(wrapped).toEqual(namespaced);
  });
});

describe("slabs", () => {
  it("bottom, top and double slabs", () => {
    const bottom = getBlockShapeModel("oak_slab", { type: "bottom" });
    expect(bottom.kind).toBe("slab");
    expect(bottom.fullCube).toBe(false);
    expect(bottom.boxes).toEqual([{ min: [0, 0, 0], max: [1, 0.5, 1] }]);

    const top = getBlockShapeModel("minecraft:stone_slab", { type: "top" });
    expect(top.fullCube).toBe(false);
    expect(top.boxes).toEqual([{ min: [0, 0.5, 0], max: [1, 1, 1] }]);

    const double = getBlockShapeModel("oak_slab", { type: "double" });
    expect(double.fullCube).toBe(true);
    expect(double.boxes).toEqual([{ min: [0, 0, 0], max: [1, 1, 1] }]);
    expectWellFormed(double);
  });

  it("accepts half alias and defaults safely", () => {
    expect(getBlockShapeModel("oak_slab", { half: "top" }).boxes).toEqual([
      { min: [0, 0.5, 0], max: [1, 1, 1] },
    ]);
    expect(getBlockShapeModel("oak_slab", undefined).boxes).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
    ]);
    expect(getBlockShapeModel("oak_slab", { type: "nonsense" }).boxes).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
    ]);
  });
});

describe("stairs", () => {
  it("all facings and halves stay in bounds and produce distinct geometry", () => {
    const seen = new Set<string>();
    for (const facing of ["north", "south", "east", "west"] as const) {
      for (const half of ["bottom", "top"] as const) {
        const model = getBlockShapeModel("minecraft:oak_stairs", { facing, half });
        expect(model.kind).toBe("stairs");
        expect(model.fullCube).toBe(false);
        expect(model.boxes).toHaveLength(2);
        expectWellFormed(model);
        seen.add(JSON.stringify(model.boxes));
      }
    }
    expect(seen.size).toBe(8);
  });

  it("bottom straight faces the lower step toward facing", () => {
    const north = getBlockShapeModel("oak_stairs", { facing: "north", half: "bottom" });
    expect(north.boxes).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
      { min: [0, 0.5, 0.5], max: [1, 1, 1] },
    ]);
    const south = getBlockShapeModel("oak_stairs", { facing: "south", half: "bottom" });
    expect(south.boxes).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
      { min: [0, 0.5, 0], max: [1, 1, 0.5] },
    ]);
    const east = getBlockShapeModel("oak_stairs", { facing: "east", half: "bottom" });
    expect(east.boxes).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
      { min: [0, 0.5, 0], max: [0.5, 1, 1] },
    ]);
    const west = getBlockShapeModel("oak_stairs", { facing: "west", half: "bottom" });
    expect(west.boxes).toEqual([
      { min: [0, 0, 0], max: [1, 0.5, 1] },
      { min: [0.5, 0.5, 0], max: [1, 1, 1] },
    ]);
  });

  it("top halves invert the vertical layout", () => {
    const bottom = getBlockShapeModel("oak_stairs", { facing: "south", half: "bottom" });
    const top = getBlockShapeModel("oak_stairs", { facing: "south", half: "top" });
    expect(top.boxes).toEqual([
      { min: [0, 0.5, 0], max: [1, 1, 1] },
      { min: [0, 0, 0], max: [1, 0.5, 0.5] },
    ]);
    expect(totalVolume(top)).toBeCloseTo(totalVolume(bottom), 10);
    for (let i = 0; i < bottom.boxes.length; i++) {
      const b = bottom.boxes[i]!;
      const t = top.boxes[i]!;
      expect(t.min[1]).toBeCloseTo(1 - b.max[1], 10);
      expect(t.max[1]).toBeCloseTo(1 - b.min[1], 10);
    }
  });

  it("inner/outer shape variants add or trim quarter boxes", () => {
    const straight = getBlockShapeModel("oak_stairs", { facing: "north", shape: "straight" });
    const innerLeft = getBlockShapeModel("oak_stairs", { facing: "north", shape: "inner_left" });
    const innerRight = getBlockShapeModel("oak_stairs", { facing: "north", shape: "inner_right" });
    const outerLeft = getBlockShapeModel("oak_stairs", { facing: "north", shape: "outer_left" });
    const outerRight = getBlockShapeModel("oak_stairs", { facing: "north", shape: "outer_right" });

    expect(innerLeft.boxes).toHaveLength(3);
    expect(innerRight.boxes).toHaveLength(3);
    expect(outerLeft.boxes).toHaveLength(2);
    expect(outerRight.boxes).toHaveLength(2);

    // Inner variants add a 0.5x0.5 quarter in the missing front corner.
    expect(innerLeft.boxes[2]).toEqual({ min: [0, 0.5, 0], max: [0.5, 1, 0.5] });
    expect(innerRight.boxes[2]).toEqual({ min: [0.5, 0.5, 0], max: [1, 1, 0.5] });

    // Outer variants leave only one upper quarter, on opposite sides.
    expect(outerLeft.boxes[1]).toEqual({ min: [0.5, 0.5, 0.5], max: [1, 1, 1] });
    expect(outerRight.boxes[1]).toEqual({ min: [0, 0.5, 0.5], max: [0.5, 1, 1] });

    expect(totalVolume(innerLeft)).toBeGreaterThan(totalVolume(straight));
    expect(totalVolume(straight)).toBeGreaterThan(totalVolume(outerLeft));
    expect(totalVolume(innerLeft)).toBeCloseTo(totalVolume(innerRight), 10);
    expect(totalVolume(outerLeft)).toBeCloseTo(totalVolume(outerRight), 10);

    for (const model of [innerLeft, innerRight, outerLeft, outerRight]) {
      expectWellFormed(model);
    }
  });

  it("defaults facing north and handles invalid shape values", () => {
    const fallback = getBlockShapeModel("oak_stairs", { facing: "sideways", shape: "bogus" });
    expect(fallback).toEqual(
      getBlockShapeModel("oak_stairs", { facing: "north", shape: "straight" }),
    );
  });
});

describe("fences", () => {
  const allSolid: NeighborQuery = (dx, dy, dz) =>
    dx !== 0 || dy !== 0 || dz !== 0 ? SOLID_NEIGHBOR : undefined;

  it("isolated fence is just the center post", () => {
    const model = getBlockShapeModel("minecraft:oak_fence", undefined);
    expect(model.kind).toBe("fence");
    expect(model.fullCube).toBe(false);
    expect(model.boxes).toEqual([{ min: [0.375, 0, 0.375], max: [0.625, 1, 0.625] }]);
  });

  it("adds two rails per solid neighbour", () => {
    const model = getBlockShapeModel("oak_fence", undefined, allSolid);
    expect(model.boxes).toHaveLength(9); // post + 4 directions * 2 rails
    expectWellFormed(model);
    const rails = model.boxes.slice(1);
    // Each rail runs from the cell edge to the center and has two levels.
    expect(rails.some((b) => b.min[2] === 0 && b.max[2] === 0.5)).toBe(true);
    expect(rails.some((b) => b.min[2] === 0.5 && b.max[2] === 1)).toBe(true);
    expect(rails.some((b) => b.min[0] === 0 && b.max[0] === 0.5)).toBe(true);
    expect(rails.some((b) => b.min[0] === 0.5 && b.max[0] === 1)).toBe(true);
    const levels = new Set(rails.map((b) => `${b.min[1]}:${b.max[1]}`));
    expect(levels).toEqual(new Set(["0.375:0.5625", "0.75:0.9375"]));
  });

  it("connects to solid, fence and wall neighbours but not non-solid blocks", () => {
    const eastOnly: NeighborQuery = (dx, dy, dz) => {
      if (dx === 1 && dy === 0 && dz === 0) return { blockId: "stone" };
      return undefined;
    };
    expect(getBlockShapeModel("oak_fence", undefined, eastOnly).boxes).toHaveLength(3);

    const fenceEast: NeighborQuery = (dx, dy, dz) =>
      dx === 1 && dy === 0 && dz === 0 ? { blockId: "minecraft:spruce_fence" } : undefined;
    expect(getBlockShapeModel("oak_fence", undefined, fenceEast).boxes).toHaveLength(3);

    const wallNorth: NeighborQuery = (dx, dy, dz) =>
      dx === 0 && dy === 0 && dz === -1 ? { blockId: "cobblestone_wall" } : undefined;
    expect(getBlockShapeModel("oak_fence", undefined, wallNorth).boxes).toHaveLength(3);

    const nonSolid: ReadonlyArray<NeighborBlock> = [
      { blockId: "minecraft:air" },
      { blockId: "oak_door" },
      { blockId: "oak_trapdoor" },
      { blockId: "torch" },
      { blockId: "short_grass" },
      { blockId: "water" },
      { blockId: "minecraft:glass" },
      { blockId: "lantern" },
    ];
    for (const neighbor of nonSolid) {
      const query: NeighborQuery = () => neighbor;
      expect(getBlockShapeModel("oak_fence", undefined, query).boxes).toHaveLength(1);
    }

    const opaqueQuery: NeighborQuery = () => ({ blockId: "oak_log" });
    expect(getBlockShapeModel("oak_fence", undefined, opaqueQuery).boxes).toHaveLength(9);
  });
});

describe("walls", () => {
  const allSolid: NeighborQuery = () => ({ blockId: "minecraft:cobblestone" });

  it("isolated wall is just its center post", () => {
    const model = getBlockShapeModel("cobblestone_wall", undefined);
    expect(model.kind).toBe("wall");
    expect(model.fullCube).toBe(false);
    expect(model.boxes).toEqual([{ min: [0.25, 0, 0.25], max: [0.75, 1, 0.75] }]);
  });

  it("connects arms toward solid/wall neighbours with shorter arm height", () => {
    const model = getBlockShapeModel("minecraft:cobblestone_wall", undefined, allSolid);
    expect(model.boxes).toHaveLength(5);
    expectWellFormed(model);
    for (const arm of model.boxes.slice(1)) {
      expect(arm.max[1]).toBeCloseTo(0.875, 10);
      expect(arm.min[1]).toBe(0);
    }
    const wallNeighbor: NeighborQuery = (dx, dy, dz) =>
      dx === -1 && dy === 0 && dz === 0 ? { blockId: "oak_fence" } : undefined;
    expect(getBlockShapeModel("cobblestone_wall", undefined, wallNeighbor).boxes).toHaveLength(2);

    const airNeighbor: NeighborQuery = (dx, dy, dz) =>
      dx !== 0 || dy !== 0 || dz !== 0 ? { blockId: "air" } : undefined;
    expect(getBlockShapeModel("cobblestone_wall", undefined, airNeighbor).boxes).toHaveLength(1);
  });
});

describe("doors", () => {
  it("closed doors are thin panels centered along the wall plane", () => {
    const north = getBlockShapeModel("oak_door", { facing: "north", open: "false" });
    expect(north.kind).toBe("door");
    expect(north.fullCube).toBe(false);
    expect(north.boxes).toHaveLength(1);
    expect(north.boxes[0]!.min).toEqual([0, 0, 0.40625]);
    expect(north.boxes[0]!.max).toEqual([1, 1, 0.59375]);

    const east = getBlockShapeModel("oak_door", { facing: "east", open: "false" });
    expect(east.boxes).toHaveLength(1);
    expect(east.boxes[0]!.min).toEqual([0.40625, 0, 0]);
    expect(east.boxes[0]!.max).toEqual([0.59375, 1, 1]);
  });

  it("open doors rotate 90 degrees near the hinge edge", () => {
    const left = getBlockShapeModel("oak_door", {
      facing: "north",
      open: "true",
      hinge: "left",
    });
    expect(left.boxes).toHaveLength(1);
    expect(left.boxes[0]!.min).toEqual([0, 0, 0]);
    expect(left.boxes[0]!.max).toEqual([0.1875, 1, 1]);

    const right = getBlockShapeModel("oak_door", {
      facing: "north",
      open: "true",
      hinge: "right",
    });
    expect(right.boxes).toHaveLength(1);
    expect(right.boxes[0]!.min).toEqual([0.8125, 0, 0]);
    expect(right.boxes[0]!.max).toEqual([1, 1, 1]);

    const southLeft = getBlockShapeModel("oak_door", {
      facing: "south",
      open: "true",
      hinge: "left",
    });
    expect(southLeft.boxes).toHaveLength(1);
    expect(southLeft.boxes[0]!.min).toEqual([0.8125, 0, 0]);
    expect(southLeft.boxes[0]!.max).toEqual([1, 1, 1]);

    const eastLeft = getBlockShapeModel("oak_door", {
      facing: "east",
      open: "true",
      hinge: "left",
    });
    expect(eastLeft.boxes).toHaveLength(1);
    expect(eastLeft.boxes[0]!.min).toEqual([0, 0, 0]);
    expect(eastLeft.boxes[0]!.max).toEqual([1, 1, 0.1875]);
  });

  it("closed and open differ, and every facing/open/hinge stays in bounds", () => {
    for (const facing of ["north", "south", "east", "west"] as const) {
      for (const hinge of ["left", "right"] as const) {
        const closed = getBlockShapeModel("oak_door", { facing, hinge, open: "false" });
        const open = getBlockShapeModel("minecraft:spruce_door", { facing, hinge, open: "true" });
        expect(closed.boxes).not.toEqual(open.boxes);
        expect(closed.boxes[0]!.tiles).toBeDefined();
        expectWellFormed(closed);
        expectWellFormed(open);
      }
    }
  });
});

describe("trapdoors", () => {
  it("closed trapdoors are horizontal 3px slabs at bottom or top", () => {
    const bottom = getBlockShapeModel("oak_trapdoor", { half: "bottom", open: "false" });
    expect(bottom.kind).toBe("trapdoor");
    expect(bottom.boxes).toHaveLength(1);
    expect(bottom.boxes[0]!.min).toEqual([0, 0, 0]);
    expect(bottom.boxes[0]!.max).toEqual([1, 0.1875, 1]);

    const top = getBlockShapeModel("oak_trapdoor", { half: "top", open: "false" });
    expect(top.boxes).toHaveLength(1);
    expect(top.boxes[0]!.min).toEqual([0, 0.8125, 0]);
    expect(top.boxes[0]!.max).toEqual([1, 1, 1]);
  });

  it("open trapdoors are vertical panels against the facing edge", () => {
    const expected: Record<string, { min: number[]; max: number[] }> = {
      north: { min: [0, 0, 0], max: [1, 1, 0.1875] },
      south: { min: [0, 0, 0.8125], max: [1, 1, 1] },
      west: { min: [0, 0, 0], max: [0.1875, 1, 1] },
      east: { min: [0.8125, 0, 0], max: [1, 1, 1] },
    };
    for (const facing of ["north", "south", "east", "west"] as const) {
      const model = getBlockShapeModel("oak_trapdoor", { facing, open: "true" });
      expect(model.boxes).toHaveLength(1);
      expect({ min: model.boxes[0]!.min, max: model.boxes[0]!.max }).toEqual(expected[facing]);
      expectWellFormed(model);
    }
  });
});

describe("torches", () => {
  it("standing torches are a small central post", () => {
    const model = getBlockShapeModel("torch", undefined);
    expect(model.kind).toBe("torch");
    expect(model.fullCube).toBe(false);
    expect(model.boxes).toEqual([{ min: [0.4375, 0, 0.4375], max: [0.5625, 0.625, 0.5625], tiles: expect.any(Object) }]);
    const side = getBlockTileMapping("torch").side;
    expect(model.boxes[0]!.tiles).toEqual({ px: side, nx: side, py: side, ny: side, pz: side, nz: side });
  });

  it("wall torches and attachment=wall sit against the wall opposite facing", () => {
    const east = getBlockShapeModel("wall_torch", { facing: "east" });
    expect(east.boxes[0]!.min).toEqual([0, 0.2, 0.4375]);
    expect(east.boxes[0]!.max).toEqual([0.125, 0.8, 0.5625]);

    const north = getBlockShapeModel("soul_torch", { attachment: "wall", facing: "north" });
    expect(north.boxes[0]!.min).toEqual([0.4375, 0.2, 0.875]);
    expect(north.boxes[0]!.max).toEqual([0.5625, 0.8, 1]);

    const propWall = getBlockShapeModel("torch", { attachment: "wall", facing: "west" });
    expect(propWall.boxes[0]!.min).toEqual([0.875, 0.2, 0.4375]);
    expect(propWall.boxes[0]!.max).toEqual([1, 0.8, 0.5625]);
    expectWellFormed(east);
    expectWellFormed(north);
    expectWellFormed(propWall);
  });
});

describe("lanterns", () => {
  it("floor lanterns sit at the bottom; hanging lanterns hang with a chain", () => {
    const floor = getBlockShapeModel("lantern", undefined);
    expect(floor.kind).toBe("lantern");
    expect(floor.fullCube).toBe(false);
    expect(floor.boxes).toEqual([{ min: [0.3125, 0, 0.3125], max: [0.6875, 0.5, 0.6875] }]);

    const hanging = getBlockShapeModel("minecraft:soul_lantern", { hanging: "true" });
    expect(hanging.boxes).toEqual([
      { min: [0.3125, 0.5, 0.3125], max: [0.6875, 0.875, 0.6875] },
      { min: [0.46875, 0.875, 0.46875], max: [0.53125, 1, 0.53125] },
    ]);
    expectWellFormed(hanging);
  });
});

describe("cross plants", () => {
  it("produce two double-sided crossing diagonal quads and no boxes", () => {
    for (const id of ["short_grass", "minecraft:oak_sapling", "red_tulip", "poppy", "wheat"]) {
      const model = getBlockShapeModel(id, undefined);
      expect(model.kind).toBe("cross");
      expect(model.fullCube).toBe(false);
      expect(model.boxes).toEqual([]);
      expect(model.crossQuads).toHaveLength(2);
      const tile = getBlockTileMapping(id).side;
      for (const q of model.crossQuads) {
        expect(q.doubleSided).toBe(true);
        expect(q.tile).toBe(tile);
        expect(q.corners[0]![1]).toBe(0);
        expect(q.corners[1]![1]).toBe(0);
        expect(q.corners[2]![1]).toBe(1);
        expect(q.corners[3]![1]).toBe(1);
        // Diagonal in X/Z.
        expect(Math.abs(q.corners[1]![0] - q.corners[0]![0])).toBeCloseTo(0.75, 10);
        expect(Math.abs(q.corners[1]![2] - q.corners[0]![2])).toBeCloseTo(0.75, 10);
      }
      // The two quads cross in opposite diagonal directions.
      expect(model.crossQuads[0]!.corners[0]).toEqual([0.125, 0, 0.125]);
      expect(model.crossQuads[1]!.corners[0]).toEqual([0.875, 0, 0.125]);
      expectWellFormed(model);
    }
  });
});

describe("directional blocks", () => {
  it("logs rotate end-grain tile overrides by axis", () => {
    const base = getBlockTileMapping("minecraft:oak_log");
    expect(base.top).not.toBe(base.side);

    const y = getBlockShapeModel("oak_log", undefined);
    expect(y.kind).toBe("directional");
    expect(y.fullCube).toBe(true);
    expect(y.frontFace).toBeNull();
    expect(y.boxes[0]!.min).toEqual([0, 0, 0]);
    expect(y.boxes[0]!.max).toEqual([1, 1, 1]);
    expect(y.boxes[0]!.tiles).toEqual({
      px: base.side,
      nx: base.side,
      py: base.top,
      ny: base.bottom,
      pz: base.side,
      nz: base.side,
    });

    const x = getBlockShapeModel("minecraft:oak_log", { axis: "x" });
    expect(x.boxes[0]!.tiles).toEqual({
      px: base.top,
      nx: base.bottom,
      py: base.side,
      ny: base.side,
      pz: base.side,
      nz: base.side,
    });

    const z = getBlockShapeModel("oak_log", { axis: "z" });
    expect(z.boxes[0]!.tiles).toEqual({
      px: base.side,
      nx: base.side,
      py: base.side,
      ny: base.side,
      pz: base.top,
      nz: base.bottom,
    });

    expect(y.boxes[0]!.tiles).not.toEqual(x.boxes[0]!.tiles);
    expect(x.boxes[0]!.tiles).not.toEqual(z.boxes[0]!.tiles);
    expect(getBlockShapeModel("oak_log", { axis: "bogus" })).toEqual(y);
    expect(getBlockShapeModel("stripped_oak_wood", { axis: "x" }).kind).toBe("directional");
    expect(getBlockShapeModel("crimson_stem", undefined).kind).toBe("directional");
    expect(getBlockShapeModel("warped_hyphae", undefined).kind).toBe("directional");
  });

  it("furnaces and chests map facing to frontFace and front tile override", () => {
    const cases = [
      ["south", "pz"],
      ["north", "nz"],
      ["east", "px"],
      ["west", "nx"],
    ] as const;
    for (const id of ["minecraft:furnace", "chest", "trapped_chest", "barrel", "pumpkin"]) {
      const base = getBlockTileMapping(id);
      for (const [facing, face] of cases) {
        const model = getBlockShapeModel(id, { facing });
        expect(model.kind).toBe("directional");
        expect(model.fullCube).toBe(true);
        expect(model.frontFace).toBe(face);
        expect(model.boxes[0]!.tiles).toEqual({ [face]: base.side });
        expect(model.boxes[0]!.min).toEqual([0, 0, 0]);
        expect(model.boxes[0]!.max).toEqual([1, 1, 1]);
      }
      const defaultFacing = getBlockShapeModel(id, undefined);
      expect(defaultFacing.frontFace).toBe("nz");
    }
    expect(getBlockShapeModel("jack_o_lantern", { facing: "east" }).frontFace).toBe("px");
    expect(getBlockShapeModel("minecraft:smoker", { facing: "west" }).frontFace).toBe("nx");
  });
});

describe("water", () => {
  it("source and falling water are 0.875 high and heights decrease with level", () => {
    const source = getBlockShapeModel("minecraft:water", undefined);
    expect(source.kind).toBe("water");
    expect(source.fullCube).toBe(false);
    expect(source.waterHeight).toBeCloseTo(0.875, 10);
    expect(source.boxes[0]!.min).toEqual([0, 0, 0]);
    expect(source.boxes[0]!.max[1]).toBeCloseTo(0.875, 10);

    expect(getBlockShapeModel("water", { level: "0" }).waterHeight).toBeCloseTo(0.875, 10);
    expect(getBlockShapeModel("water", { level: "0", falling: "true" }).waterHeight).toBeCloseTo(
      0.875,
      10,
    );
    expect(getBlockShapeModel("water", { level: "5", falling: "true" }).waterHeight).toBeCloseTo(
      0.875,
      10,
    );

    let previous = Infinity;
    for (let level = 1; level <= 8; level++) {
      const model = getBlockShapeModel("water", { level: String(level) });
      expect(model.waterHeight).toBeDefined();
      expect(model.waterHeight!).toBeLessThan(previous);
      expect(model.waterHeight!).toBeGreaterThan(0);
      expect(model.boxes[0]!.max[1]).toBeCloseTo(model.waterHeight!, 10);
      expect(model.boxes[0]!.max[1]).toBeLessThanOrEqual(0.875);
      expectWellFormed(model);
      previous = model.waterHeight!;
    }
    expect(getBlockShapeModel("water", { level: "8" }).waterHeight!).toBeLessThan(0.001 + 1e-9);
    // Clamping: out-of-range and invalid values default safely.
    expect(getBlockShapeModel("water", { level: "99" })).toEqual(
      getBlockShapeModel("water", { level: "8" }),
    );
    expect(getBlockShapeModel("water", { level: "-4" })).toEqual(source);
    expect(getBlockShapeModel("water", { level: "abc" })).toEqual(source);
  });
});

describe("representative shapes stay well-formed", () => {
  it("every box is inside [0,1]^3 and non-degenerate", () => {
    const neighborAllSolid: NeighborQuery = () => ({ blockId: "stone" });
    const cases: Array<[string, Record<string, string> | undefined]> = [
      ["stone", undefined],
      ["oak_slab", { type: "bottom" }],
      ["oak_slab", { type: "top" }],
      ["oak_slab", { type: "double" }],
      ...(["north", "south", "east", "west"] as const).flatMap(
        (facing): Array<[string, Record<string, string>]> =>
          (["bottom", "top"] as const).flatMap((half) =>
            (
              ["straight", "inner_left", "inner_right", "outer_left", "outer_right"] as const
            ).map((shape) => ["minecraft:oak_stairs", { facing, half, shape }] as [string, Record<string, string>]),
          ),
      ),
      ["oak_fence", undefined],
      ["nether_brick_fence", undefined],
      ["cobblestone_wall", undefined],
      ["oak_door", { facing: "south", half: "lower", open: "false", hinge: "left" }],
      ["oak_door", { facing: "east", half: "upper", open: "true", hinge: "right" }],
      ["oak_trapdoor", { half: "top", open: "false", facing: "west" }],
      ["oak_trapdoor", { half: "bottom", open: "true", facing: "north" }],
      ["torch", undefined],
      ["wall_torch", { facing: "south" }],
      ["lantern", undefined],
      ["soul_lantern", { hanging: "true" }],
      ["short_grass", undefined],
      ["oak_log", { axis: "z" }],
      ["furnace", { facing: "west" }],
      ["water", undefined],
      ["water", { level: "8" }],
    ];

    for (const [id, props] of cases) {
      const isolated = getBlockShapeModel(id, props);
      expectWellFormed(isolated);
      if (getBlockShapeKind(id) === "fence" || getBlockShapeKind(id) === "wall") {
        expectWellFormed(getBlockShapeModel(id, props, neighborAllSolid));
      }
    }
  });
});
