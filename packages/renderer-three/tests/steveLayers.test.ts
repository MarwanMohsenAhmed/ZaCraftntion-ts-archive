// packages/renderer-three/tests/steveLayers.test.ts
import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import {
  CHARACTER_SKIN_LIST,
  STEVE_MESH_PART_IDS,
  STEVE_SKIN_FACE_RECTS,
  STEVE_SKIN_OVERLAY_FACE_RECTS,
  STEVE_SKIN_SIZE,
  applySteveSkinUVs,
  createSteveGroup,
  detectLegacySkin,
  disposeSteveGroup,
  generateCharacterSkinPixels,
  generateDefaultSteveSkinPixels,
  isSlimSkinPreset,
  setSteveCapeMode,
  setSteveHeldItem,
  setSteveSkinPreset,
  setSteveSkinTexture,
  setSteveVariant,
  updateSteveCapeSway,
  upgradeLegacySkinPixels,
  type SteveSkinPartId,
} from "../src/index.js";

const OVERLAY_INFLATE = 0.0625;

function imagePixelOffset(width: number, height: number, x: number, y: number): number {
  // Bottom-up WebGL layout: image y=0 is at data row height-1.
  const dataY = height - 1 - y;
  return (dataY * width + x) * 4;
}

function setImagePixel(
  pixels: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  rgba: readonly [number, number, number, number],
): void {
  const o = imagePixelOffset(width, height, x, y);
  pixels[o] = rgba[0];
  pixels[o + 1] = rgba[1];
  pixels[o + 2] = rgba[2];
  pixels[o + 3] = rgba[3];
}

function readImagePixel(
  pixels: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const o = imagePixelOffset(width, height, x, y);
  return [pixels[o]!, pixels[o + 1]!, pixels[o + 2]!, pixels[o + 3]!];
}

describe("Steve outer 3D skin layer", () => {
  it("exposes standard 64x64 overlay rects separate from the base rects", () => {
    expect(STEVE_SKIN_OVERLAY_FACE_RECTS.head).toEqual([
      { x: 48, y: 8, w: 8, h: 8 },
      { x: 32, y: 8, w: 8, h: 8 },
      { x: 40, y: 0, w: 8, h: 8 },
      { x: 48, y: 0, w: 8, h: 8 },
      { x: 40, y: 8, w: 8, h: 8 },
      { x: 56, y: 8, w: 8, h: 8 },
    ]);
    for (const partId of STEVE_MESH_PART_IDS) {
      for (let f = 0; f < 6; f++) {
        const base = STEVE_SKIN_FACE_RECTS[partId][f]!;
        const overlay = STEVE_SKIN_OVERLAY_FACE_RECTS[partId][f]!;
        expect(overlay).not.toEqual(base);
      }
    }
  });

  it("maps overlay UVs with applySteveSkinUVs and leaves base UVs unchanged", () => {
    const baseGeo = new THREE.BoxGeometry(0.5, 0.75, 0.25);
    const overlayGeo = new THREE.BoxGeometry(0.5625, 0.8125, 0.3125);
    applySteveSkinUVs(baseGeo, "torso");
    applySteveSkinUVs(overlayGeo, "torso", "overlay");

    const baseUv = baseGeo.getAttribute("uv") as THREE.BufferAttribute;
    const overlayUv = overlayGeo.getAttribute("uv") as THREE.BufferAttribute;
    expect(overlayUv.getY(0)).not.toBe(baseUv.getY(0));

    // Face 0 (+X) overlay rect is { x: 28, y: 36, w: 4, h: 12 }
    const inv = 1 / STEVE_SKIN_SIZE;
    const halfTexel = 0.25 * inv;
    expect(overlayUv.getX(0)).toBeCloseTo(28 * inv + halfTexel);
    expect(overlayUv.getX(1)).toBeCloseTo(32 * inv - halfTexel);
    expect(overlayUv.getY(0)).toBeCloseTo((STEVE_SKIN_SIZE - 36) * inv - halfTexel);
    expect(overlayUv.getY(2)).toBeCloseTo((STEVE_SKIN_SIZE - 48) * inv + halfTexel);
  });

  it("creates an inflated overlay mesh per part sharing the skin texture", () => {
    const group = createSteveGroup();
    const skinTexture = group.userData["skinTexture"] as THREE.Texture;
    const overlays = group.userData["overlayMeshes"] as THREE.Mesh[];
    expect(overlays).toHaveLength(6);

    for (const partId of STEVE_MESH_PART_IDS) {
      const base = group.getObjectByName(partId) as THREE.Mesh;
      const overlay = base.getObjectByName(`${partId}_overlay`) as THREE.Mesh;
      expect(overlay).toBeInstanceOf(THREE.Mesh);
      expect(overlay.parent).toBe(base);
      expect(overlay.userData).toEqual({ partId, isSkinOverlay: true });
      expect(overlays).toContain(overlay);

      const baseGeo = base.geometry as THREE.BoxGeometry;
      const overlayGeo = overlay.geometry as THREE.BoxGeometry;
      baseGeo.computeBoundingBox();
      overlayGeo.computeBoundingBox();
      const baseSize = new THREE.Vector3();
      const overlaySize = new THREE.Vector3();
      baseGeo.boundingBox!.getSize(baseSize);
      overlayGeo.boundingBox!.getSize(overlaySize);
      expect(overlaySize.x).toBeCloseTo(baseSize.x + OVERLAY_INFLATE);
      expect(overlaySize.y).toBeCloseTo(baseSize.y + OVERLAY_INFLATE);
      expect(overlaySize.z).toBeCloseTo(baseSize.z + OVERLAY_INFLATE);

      const mat = overlay.material as THREE.MeshStandardMaterial;
      expect(mat.map).toBe(skinTexture);
      expect(mat.alphaTest).toBe(0.5);
      expect(mat.transparent).toBe(false);
    }
  });

  it("paints non-empty overlay pixels for default Steve and every skin preset", () => {
    const checkOverlay = (pixels: Uint8Array, label: string): void => {
      for (const partId of STEVE_MESH_PART_IDS as readonly SteveSkinPartId[]) {
        for (const rect of STEVE_SKIN_OVERLAY_FACE_RECTS[partId]) {
          let opaque = 0;
          for (let dy = 0; dy < rect.h; dy++) {
            for (let dx = 0; dx < rect.w; dx++) {
              if (readImagePixel(pixels, 64, 64, rect.x + dx, rect.y + dy)[3] === 255) opaque++;
            }
          }
          expect(opaque, `${label}:${partId}`).toBeGreaterThan(0);
        }
      }
    };
    checkOverlay(generateDefaultSteveSkinPixels(), "default");
    for (const preset of CHARACTER_SKIN_LIST) {
      const px = generateCharacterSkinPixels(preset);
      checkOverlay(px, preset);
      // Base regions remain opaque as before.
      const baseRect = STEVE_SKIN_FACE_RECTS.head[4]!;
      expect(readImagePixel(px, 64, 64, baseRect.x, baseRect.y)[3]).toBe(255);
    }
  });

  it("updates skin map on base and overlay materials and disposes everything cleanly", () => {
    const group = createSteveGroup();
    const overlays = group.userData["overlayMeshes"] as THREE.Mesh[];
    const oldTexture = group.userData["skinTexture"] as THREE.Texture;
    const oldDispose = vi.spyOn(oldTexture, "dispose");

    const newTexture = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    setSteveSkinTexture(group, newTexture);
    expect(oldDispose).toHaveBeenCalledTimes(1);
    for (const overlay of overlays) {
      expect((overlay.material as THREE.MeshStandardMaterial).map).toBe(newTexture);
    }
    const torso = group.getObjectByName("torso") as THREE.Mesh;
    expect((torso.material as THREE.MeshStandardMaterial).map).toBe(newTexture);

    const overlayGeoSpies = overlays.map((o) => vi.spyOn(o.geometry, "dispose"));
    const overlayMatSpies = overlays.map((o) => vi.spyOn(o.material as THREE.Material, "dispose"));
    const skinSpy = vi.spyOn(newTexture, "dispose");

    disposeSteveGroup(group);
    expect(group.children.length).toBe(0);
    expect(group.userData["overlayMeshes"]).toBeUndefined();
    expect(group.userData["skinTexture"]).toBeUndefined();
    expect(skinSpy).toHaveBeenCalledTimes(1);
    for (let i = 0; i < overlays.length; i++) {
      expect(overlayGeoSpies[i]).toHaveBeenCalledTimes(1);
      expect(overlayMatSpies[i]).toHaveBeenCalledTimes(1);
    }
    newTexture.dispose();
  });
});

describe("Steve slim/classic arm variants", () => {
  it("maps only Alex to slim arms", () => {
    expect(isSlimSkinPreset("alex")).toBe(true);
    for (const preset of CHARACTER_SKIN_LIST) {
      if (preset !== "alex") expect(isSlimSkinPreset(preset)).toBe(false);
    }
  });

  it("swaps arm geometry and overlay widths while keeping attachments", () => {
    const group = createSteveGroup();
    expect(group.userData["variant"]).toBe("classic");
    const leftArm = group.getObjectByName("leftArm") as THREE.Mesh;
    const leftOverlay = group.getObjectByName("leftArm_overlay") as THREE.Mesh;
    const rightArm = group.getObjectByName("rightArm") as THREE.Mesh;

    const widthOf = (mesh: THREE.Mesh): number => {
      const geo = mesh.geometry as THREE.BoxGeometry;
      geo.computeBoundingBox();
      return geo.boundingBox!.getSize(new THREE.Vector3()).x;
    };

    expect(widthOf(leftArm)).toBeCloseTo(0.25);
    expect(widthOf(leftOverlay)).toBeCloseTo(0.25 + OVERLAY_INFLATE);

    setSteveSkinPreset(group, "alex");
    expect(group.userData["variant"]).toBe("slim");
    expect(widthOf(leftArm)).toBeCloseTo(0.1875);
    expect(widthOf(rightArm)).toBeCloseTo(0.1875);
    expect(widthOf(leftOverlay)).toBeCloseTo(0.1875 + OVERLAY_INFLATE);

    // Slim arm UVs sample the first 3px of the 4px face.
    const uv = leftArm.geometry.getAttribute("uv") as THREE.BufferAttribute;
    const inv = 1 / STEVE_SKIN_SIZE;
    const halfTexel = 0.25 * inv;
    const rect = STEVE_SKIN_FACE_RECTS.leftArm[0]!;
    expect(uv.getX(0)).toBeCloseTo(rect.x * inv + halfTexel);
    expect(uv.getX(1)).toBeCloseTo((rect.x + 3) * inv - halfTexel);

    // Custom texture upload does not change the active variant.
    const customTex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    setSteveSkinTexture(group, customTex);
    expect(group.userData["variant"]).toBe("slim");
    expect(widthOf(leftArm)).toBeCloseTo(0.1875);

    // Non-slim presets restore classic arms.
    setSteveSkinPreset(group, "zombie");
    expect(group.userData["variant"]).toBe("classic");
    expect(widthOf(leftArm)).toBeCloseTo(0.25);
    expect(widthOf(leftOverlay)).toBeCloseTo(0.25 + OVERLAY_INFLATE);

    // Explicit variant switch and attachments still target base meshes.
    setSteveVariant(group, "slim");
    expect(widthOf(leftArm)).toBeCloseTo(0.1875);
    setSteveHeldItem(group, "diamond_sword");
    const held = group.userData["heldItemGroup"] as THREE.Group;
    expect(held.parent).toBe(rightArm);
    const expr = group.userData["expressionMesh"] as THREE.Mesh;
    expect(expr.parent).toBe(group.getObjectByName("head"));

    disposeSteveGroup(group);
  });

  it("supports createSteveGroup({ variant: 'slim' })", () => {
    const group = createSteveGroup({ variant: "slim" });
    expect(group.userData["variant"]).toBe("slim");
    const arm = group.getObjectByName("rightArm") as THREE.Mesh;
    const geo = arm.geometry as THREE.BoxGeometry;
    geo.computeBoundingBox();
    expect(geo.boundingBox!.getSize(new THREE.Vector3()).x).toBeCloseTo(0.1875);
    disposeSteveGroup(group);
  });
});

describe("Legacy 64x32 skin upgrade", () => {
  it("detects legacy dimensions", () => {
    expect(detectLegacySkin(64, 32)).toBe(true);
    expect(detectLegacySkin(64, 64)).toBe(false);
    expect(detectLegacySkin(32, 64)).toBe(false);
    expect(detectLegacySkin(128, 64)).toBe(false);
  });

  it("rejects wrong legacy buffer lengths", () => {
    expect(() => upgradeLegacySkinPixels(new Uint8Array(10))).toThrow(RangeError);
    expect(() => upgradeLegacySkinPixels(new Uint8Array(64 * 64 * 4))).toThrow(RangeError);
  });

  it("upgrades head/torso and mirrors right limbs into left limb regions", () => {
    const legacy = new Uint8Array(64 * 32 * 4);
    // Fill the entire legacy skin with distinct opaque colors per pixel.
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 64; x++) {
        setImagePixel(legacy, 64, 32, x, y, [x * 3, y * 7, (x + y * 5) & 0xff, 255]);
      }
    }

    const upgraded = upgradeLegacySkinPixels(legacy);
    expect(upgraded.byteLength).toBe(64 * 64 * 4);

    // Head and torso pixels copy to the same image coordinates in the 64x64 layout.
    for (const [x, y] of [
      [8, 8],
      [23, 10],
      [20, 20],
      [35, 30],
    ] as const) {
      expect(readImagePixel(upgraded, 64, 64, x, y)).toEqual(readImagePixel(legacy, 64, 32, x, y));
    }

    // Right arm/leg copy verbatim into the modern right arm/leg slots.
    expect(readImagePixel(upgraded, 64, 64, 44, 20)).toEqual(readImagePixel(legacy, 64, 32, 44, 20));
    expect(readImagePixel(upgraded, 64, 64, 4, 20)).toEqual(readImagePixel(legacy, 64, 32, 4, 20));

    // Mirrored limbs: for each 16x16 block, source local x maps via face-wise mirror.
    const mirrorSourceX = (lx: number): number => (lx < 12 ? 11 - lx : 27 - lx);
    for (let ly = 0; ly < 16; ly++) {
      for (let lx = 0; lx < 16; lx++) {
        const sx = mirrorSourceX(lx);
        // Right arm (40,16) -> left arm (32,48)
        const armSrc = readImagePixel(legacy, 64, 32, 40 + sx, 16 + ly);
        const armDst = readImagePixel(upgraded, 64, 64, 32 + lx, 48 + ly);
        expect(armDst[3]).toBe(255);
        expect(armDst.slice(0, 3)).toEqual(armSrc.slice(0, 3));
        // Right leg (0,16) -> left leg (16,48)
        const legSrc = readImagePixel(legacy, 64, 32, 0 + sx, 16 + ly);
        const legDst = readImagePixel(upgraded, 64, 64, 16 + lx, 48 + ly);
        expect(legDst[3]).toBe(255);
        expect(legDst.slice(0, 3)).toEqual(legSrc.slice(0, 3));
      }
    }

    // Second-layer body rows (image y32..47) are unused and stay transparent.
    for (let y = 32; y < 48; y++) {
      for (let x = 0; x < 64; x++) {
        expect(readImagePixel(upgraded, 64, 64, x, y)).toEqual([0, 0, 0, 0]);
      }
    }
    // Left-limb row gaps are unused and stay transparent.
    for (const [x, y] of [
      [0, 50],
      [12, 60],
      [15, 50],
      [48, 50],
      [60, 60],
    ] as const) {
      expect(readImagePixel(upgraded, 64, 64, x, y)).toEqual([0, 0, 0, 0]);
    }
  });
});

describe("Steve capes and elytra", () => {
  it("creates, swaps, and removes cape/elytra resources cleanly", () => {
    const group = createSteveGroup();
    const torso = group.getObjectByName("torso") as THREE.Mesh;
    const hasCapeChild = (): boolean => torso.children.some((c) => c.userData["isCape"] === true);

    setSteveCapeMode(group, "none");
    expect(group.userData["capeMode"]).toBe("none");
    expect(group.userData["capeMesh"]).toBeUndefined();
    expect(hasCapeChild()).toBe(false);

    setSteveCapeMode(group, "cape");
    expect(group.userData["capeMode"]).toBe("cape");
    const cape = group.userData["capeMesh"] as THREE.Mesh;
    expect(cape).toBeInstanceOf(THREE.Mesh);
    expect(cape.parent).toBe(torso);
    expect(cape.position.z).toBeLessThan(-0.12);
    expect(cape.position.y).toBeCloseTo(0.375, 2);
    const capeMat = cape.material as THREE.MeshStandardMaterial;
    expect(capeMat.map).toBeInstanceOf(THREE.DataTexture);
    expect(capeMat.map!.magFilter).toBe(THREE.NearestFilter);
    cape.geometry.computeBoundingBox();
    const capeSize = cape.geometry.boundingBox!.getSize(new THREE.Vector3());
    expect(capeSize.x).toBeCloseTo(0.45);
    expect(capeSize.y).toBeCloseTo(0.65);

    const capeGeoSpy = vi.spyOn(cape.geometry, "dispose");
    const capeMatSpy = vi.spyOn(capeMat, "dispose");
    const capeTexSpy = vi.spyOn(capeMat.map!, "dispose");

    setSteveCapeMode(group, "elytra");
    expect(capeGeoSpy).toHaveBeenCalledTimes(1);
    expect(capeMatSpy).toHaveBeenCalledTimes(1);
    expect(capeTexSpy).toHaveBeenCalledTimes(1);
    expect(group.userData["capeMode"]).toBe("elytra");

    const elytra = group.userData["capeMesh"] as THREE.Mesh;
    expect(elytra).not.toBe(cape);
    expect(elytra.parent).toBe(torso);
    elytra.geometry.computeBoundingBox();
    const elytraSize = elytra.geometry.boundingBox!.getSize(new THREE.Vector3());
    expect(elytraSize.x).toBeGreaterThan(capeSize.x);
    expect(elytra.userData["capeMode"]).toBe("elytra");

    const elytraGeoSpy = vi.spyOn(elytra.geometry, "dispose");
    const elytraMat = elytra.material as THREE.MeshStandardMaterial;
    const elytraMatSpy = vi.spyOn(elytraMat, "dispose");
    const elytraTexSpy = vi.spyOn(elytraMat.map!, "dispose");

    setSteveCapeMode(group, "none");
    expect(elytraGeoSpy).toHaveBeenCalledTimes(1);
    expect(elytraMatSpy).toHaveBeenCalledTimes(1);
    expect(elytraTexSpy).toHaveBeenCalledTimes(1);
    expect(group.userData["capeMesh"]).toBeUndefined();
    expect(group.userData["capeMode"]).toBe("none");
    expect(hasCapeChild()).toBe(false);

    // Disposal removes an attached cape and cleans userData.
    setSteveCapeMode(group, "cape");
    const finalCape = group.userData["capeMesh"] as THREE.Mesh;
    const finalGeoSpy = vi.spyOn(finalCape.geometry, "dispose");
    const finalMat = finalCape.material as THREE.MeshStandardMaterial;
    const finalMatSpy = vi.spyOn(finalMat, "dispose");
    const finalTexSpy = vi.spyOn(finalMat.map!, "dispose");

    disposeSteveGroup(group);
    expect(finalGeoSpy).toHaveBeenCalledTimes(1);
    expect(finalMatSpy).toHaveBeenCalledTimes(1);
    expect(finalTexSpy).toHaveBeenCalledTimes(1);
    expect(group.children.length).toBe(0);
    expect(group.userData["capeMesh"]).toBeUndefined();
    expect(group.userData["capeMode"]).toBeUndefined();
  });

  it("sways deterministically with speed and relaxes back toward rest", () => {
    const group = createSteveGroup();
    // No attachment: sway is a safe no-op.
    expect(() => updateSteveCapeSway(group, { speed: 5, dtSeconds: 0.1 })).not.toThrow();

    setSteveCapeMode(group, "cape");
    const cape = group.userData["capeMesh"] as THREE.Mesh;
    expect(cape.rotation.x).toBe(0);
    expect(cape.rotation.z).toBe(0);

    // Zero speed at rest leaves the attachment at rest.
    updateSteveCapeSway(group, { speed: 0, verticalSpeed: 0, timeSeconds: 1, dtSeconds: 0.1 });
    expect(cape.rotation.x).toBe(0);
    expect(cape.rotation.z).toBe(0);

    // Speed produces a trailing sway angle.
    updateSteveCapeSway(group, { speed: 6, verticalSpeed: 1, timeSeconds: 0.2, dtSeconds: 0.1 });
    const movedX = cape.rotation.x;
    const movedZ = cape.rotation.z;
    expect(Math.abs(movedX)).toBeGreaterThan(0.01);
    expect(Math.abs(movedZ)).toBeGreaterThan(0.001);

    // Deterministic: an identical setup/frame yields identical angles.
    const other = createSteveGroup();
    setSteveCapeMode(other, "cape");
    const otherCape = other.userData["capeMesh"] as THREE.Mesh;
    updateSteveCapeSway(other, { speed: 6, verticalSpeed: 1, timeSeconds: 0.2, dtSeconds: 0.1 });
    expect(otherCape.rotation.x).toBe(movedX);
    expect(otherCape.rotation.z).toBe(movedZ);

    // Returning to zero speed relaxes the angle back toward rest.
    let prevX = movedX;
    for (let i = 0; i < 40; i++) {
      updateSteveCapeSway(group, { speed: 0, verticalSpeed: 0, timeSeconds: 1 + i * 0.016, dtSeconds: 0.1 });
      expect(Math.abs(cape.rotation.x)).toBeLessThanOrEqual(Math.abs(prevX) + 1e-9);
      prevX = cape.rotation.x;
    }
    expect(Math.abs(cape.rotation.x)).toBeLessThan(0.02);
    expect(Math.abs(cape.rotation.z)).toBeLessThan(0.02);

    disposeSteveGroup(group);
    disposeSteveGroup(other);
  });

  it("sways elytra as well as capes", () => {
    const group = createSteveGroup();
    setSteveCapeMode(group, "elytra");
    const elytra = group.userData["capeMesh"] as THREE.Mesh;
    updateSteveCapeSway(group, { speed: 4, dtSeconds: 0.1, timeSeconds: 0.5 });
    expect(Math.abs(elytra.rotation.x)).toBeGreaterThan(0.01);
    disposeSteveGroup(group);
  });
});
