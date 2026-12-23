// packages/renderer-three/tests/features.test.ts
import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import {
  ATMOSPHERE_PRESETS,
  ATMOSPHERE_PRESET_LIST,
  applyAtmosphere,
  createCelestialMesh,
} from "../src/atmosphere.js";
import {
  CHARACTER_SKIN_LIST,
  createCharacterSkinTexture,
  generateCharacterSkinPixels,
} from "../src/characterSkins.js";
import {
  FACE_EXPRESSION_LIST,
  HELD_ITEM_LIST,
  createExpressionOverlayTexture,
  createHeldItemGroup,
  disposeHeldItemGroup,
} from "../src/steveProps.js";
import {
  createSteveGroup,
  disposeSteveGroup,
  setSteveExpression,
  setSteveHeldItem,
  setSteveSkinPreset,
} from "../src/steve.js";
import { STEVE_SKIN_SIZE } from "../src/steveSkin.js";

describe("World atmosphere presets", () => {
  it("applies day, sunset, night, and studio presets cleanly", () => {
    const scene = new THREE.Scene();
    const ambient = new THREE.AmbientLight();
    const dir = new THREE.DirectionalLight();
    const grid = new THREE.GridHelper(10, 10);
    const celestial = createCelestialMesh();

    for (const preset of ATMOSPHERE_PRESET_LIST) {
      applyAtmosphere(preset, scene, ambient, dir, grid, celestial);
      const cfg = ATMOSPHERE_PRESETS[preset];
      expect((scene.background as THREE.Color).getHex()).toBe(cfg.backgroundHex);
      expect(grid.visible).toBe(cfg.showGrid);
      expect(celestial.visible).toBe(cfg.celestialColorHex !== null);
      if (cfg.fogHex !== null) {
        expect(scene.fog).toBeInstanceOf(THREE.Fog);
      } else {
        expect(scene.fog).toBeNull();
      }
    }
  });
});

describe("Character skins, expressions, and held items", () => {
  it("generates distinct 64x64 RGBA skins for Steve, Alex, Zombie, Skeleton, and Creeper", () => {
    const hashes = new Set<string>();
    for (const preset of CHARACTER_SKIN_LIST) {
      const px = generateCharacterSkinPixels(preset);
      expect(px.byteLength).toBe(STEVE_SKIN_SIZE * STEVE_SKIN_SIZE * 4);
      hashes.add(Buffer.from(px).toString("base64").slice(0, 128));
      const tex = createCharacterSkinTexture(preset);
      expect(tex.magFilter).toBe(THREE.NearestFilter);
      tex.dispose();
    }
    expect(hashes.size).toBeGreaterThanOrEqual(4);
  });

  it("creates face expression overlays and held items cleanly", () => {
    expect(createExpressionOverlayTexture("normal")).toBeNull();
    for (const expr of FACE_EXPRESSION_LIST) {
      const tex = createExpressionOverlayTexture(expr);
      if (expr !== "normal") {
        expect(tex).toBeInstanceOf(THREE.DataTexture);
        tex?.dispose();
      }
    }

    expect(createHeldItemGroup("none")).toBeNull();
    for (const item of HELD_ITEM_LIST) {
      const grp = createHeldItemGroup(item);
      if (item !== "none") {
        expect(grp).toBeInstanceOf(THREE.Group);
        expect(grp!.children.length).toBeGreaterThan(0);
        disposeHeldItemGroup(grp);
        expect(grp!.children.length).toBe(0);
      }
    }
  });

  it("swaps skin, expression, and held item on Steve and disposes resources cleanly", () => {
    const group = createSteveGroup();
    const initialSkin = group.userData["skinTexture"] as THREE.Texture;
    const initialDispose = vi.spyOn(initialSkin, "dispose");

    setSteveSkinPreset(group, "zombie");
    expect(initialDispose).toHaveBeenCalledTimes(1);

    setSteveExpression(group, "happy");
    const exprMesh = group.userData["expressionMesh"] as THREE.Mesh;
    expect(exprMesh.visible).toBe(true);

    setSteveExpression(group, "normal");
    expect(exprMesh.visible).toBe(false);

    setSteveHeldItem(group, "diamond_sword");
    expect(group.userData["heldItemGroup"]).toBeInstanceOf(THREE.Group);

    setSteveHeldItem(group, "torch");
    expect(group.userData["heldItemGroup"]).toBeInstanceOf(THREE.Group);

    disposeSteveGroup(group);
    expect(group.children.length).toBe(0);
    expect(group.userData["heldItemGroup"]).toBeUndefined();
    expect(group.userData["expressionMesh"]).toBeUndefined();
  });
});
