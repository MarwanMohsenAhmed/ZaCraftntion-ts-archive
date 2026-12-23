// packages/renderer-three/tests/mobRigs.test.ts
import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import {
  ENTITY_KINDS,
  createDefaultSceneV2,
  createEntityRig,
  evaluateSceneV2,
  type EntityKind,
  type SceneV2,
} from "@minecraft-animation-engine/core";
import {
  MOB_KIND_LIST,
  STEVE_MESH_PART_IDS,
  createEntityGroup,
  disposeEntityGroup,
  isEntityKind,
  isMobKind,
  updateEntityGroupFromEvaluated,
} from "../src/index.js";

function expectMatrixElementsClose(
  matrix: THREE.Matrix4,
  elements: readonly number[],
  digits = 6,
): void {
  expect(Array.from(matrix.elements)).toHaveLength(elements.length);
  for (let i = 0; i < elements.length; i++) {
    expect(matrix.elements[i]).toBeCloseTo(elements[i]!, digits);
  }
}

function makeEntityScene(
  id: string,
  kind: EntityKind,
  targetPath: string,
): SceneV2 {
  return createDefaultSceneV2({
    entities: [
      {
        id,
        kind,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        rig: createEntityRig(kind),
        tracks: [
          {
            targetPath,
            valueType: "vec3",
            keyframes: [
              { frame: 0, value: [0, 0, 0], easing: "linear" },
              { frame: 10, value: [30, 45, 0], easing: "linear" },
            ],
          },
        ],
      },
    ],
  });
}

describe("Mob kind guards", () => {
  it("recognises mobs and all entity kinds", () => {
    for (const kind of MOB_KIND_LIST) {
      expect(isMobKind(kind)).toBe(true);
      expect(isEntityKind(kind)).toBe(true);
    }
    expect(isMobKind("steve")).toBe(false);
    expect(isMobKind("alex")).toBe(false);
    expect(isEntityKind("steve")).toBe(true);
    expect(isEntityKind("alex")).toBe(true);
    for (const kind of ENTITY_KINDS) {
      expect(isEntityKind(kind)).toBe(true);
    }
    for (const bad of ["zombie", "skeleton", "", null, undefined, 42, {}]) {
      expect(isMobKind(bad)).toBe(false);
      expect(isEntityKind(bad)).toBe(false);
    }
  });
});

describe("createEntityGroup mob rigs", () => {
  it("builds one textured mesh per non-root rig part with valid rest matrices", () => {
    const textureHashes = new Set<string>();

    for (const kind of MOB_KIND_LIST) {
      const group = createEntityGroup(kind);
      expect(group).toBeInstanceOf(THREE.Group);
      expect(group.name).toBe(`entity_${kind}`);
      expect(group.userData["entityKind"]).toBe(kind);
      expect(group.userData["isEntityGroup"]).toBe(true);

      const rig = createEntityRig(kind);
      const nonRootParts = rig.parts.filter((part) => part.parentId !== null);
      expect(group.children).toHaveLength(nonRootParts.length);

      const texture = group.userData["texture"];
      expect(texture).toBeInstanceOf(THREE.DataTexture);
      const dataTexture = texture as THREE.DataTexture;
      expect(dataTexture.magFilter).toBe(THREE.NearestFilter);
      expect(dataTexture.minFilter).toBe(THREE.NearestFilter);
      expect(dataTexture.flipY).toBe(false);
      expect(dataTexture.colorSpace).toBe(THREE.SRGBColorSpace);
      const pixels = dataTexture.image.data as Uint8Array;
      expect(pixels.byteLength).toBe(16 * 16 * 4);
      // Procedural, not a flat single-color texture.
      const colors = new Set<string>();
      for (let i = 0; i < pixels.length; i += 4) {
        colors.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`);
      }
      expect(colors.size).toBeGreaterThan(1);
      textureHashes.add(Buffer.from(pixels).toString("base64"));

      const seenPartIds = new Set<string>();
      for (const part of nonRootParts) {
        const mesh = group.getObjectByName(part.id);
        expect(mesh).toBeInstanceOf(THREE.Mesh);
        const meshObj = mesh as THREE.Mesh;
        expect(meshObj.parent).toBe(group);
        expect(meshObj.userData["partId"]).toBe(part.id);
        expect(meshObj.matrixAutoUpdate).toBe(false);
        expect(meshObj.castShadow).toBe(false);
        expect(meshObj.receiveShadow).toBe(false);
        expect(meshObj.geometry).toBeInstanceOf(THREE.BoxGeometry);

        meshObj.geometry.computeBoundingBox();
        const box = meshObj.geometry.boundingBox;
        expect(box).not.toBeNull();
        expect(box!.max.x - box!.min.x).toBeCloseTo(part.size[0], 5);
        expect(box!.max.y - box!.min.y).toBeCloseTo(part.size[1], 5);
        expect(box!.max.z - box!.min.z).toBeCloseTo(part.size[2], 5);

        const material = meshObj.material as THREE.MeshStandardMaterial;
        expect(material).toBeInstanceOf(THREE.MeshStandardMaterial);
        expect(material.map).toBe(dataTexture);
        expect(material.map).toBe(group.userData["material"].map);

        for (const value of meshObj.matrix.elements) {
          expect(Number.isFinite(value)).toBe(true);
        }
        // Rest pose matrices carry real translation/rotation, never zero matrices.
        expect(Math.abs(meshObj.matrix.determinant())).toBeCloseTo(1, 5);
        seenPartIds.add(part.id);
      }
      expect(seenPartIds.size).toBe(nonRootParts.length);
      // The virtual root part never gets a mesh.
      expect(group.getObjectByName("root")).toBeUndefined();

      // All meshes share one material to keep material count low.
      const materials = new Set(
        (group.children as THREE.Mesh[]).map((child) => child.material),
      );
      expect(materials.size).toBe(1);
    }

    expect(textureHashes.size).toBe(MOB_KIND_LIST.length);
  });

  it("places face details only on the front face of the head", () => {
    const group = createEntityGroup("creeper");
    const head = group.getObjectByName("head") as THREE.Mesh;
    const body = group.getObjectByName("body") as THREE.Mesh;
    const headUv = head.geometry.getAttribute("uv") as THREE.BufferAttribute;
    const bodyUv = body.geometry.getAttribute("uv") as THREE.BufferAttribute;
    // Front face (+z) is BoxGeometry face index 4 (4 UVs starting at index 16).
    for (let i = 16; i < 20; i++) {
      expect(headUv.getX(i)).toBeGreaterThanOrEqual(0.5);
      expect(headUv.getY(i)).toBeLessThanOrEqual(0.5);
      expect(bodyUv.getX(i)).toBeLessThanOrEqual(0.5);
      expect(bodyUv.getY(i)).toBeLessThanOrEqual(0.5);
    }
  });
});

describe("createEntityGroup Steve and Alex", () => {
  it("delegates to layered Steve groups with base meshes, overlays, and options", () => {
    const expectations: Array<{
      kind: "steve" | "alex";
      variant: "classic" | "slim";
    }> = [
      { kind: "steve", variant: "classic" },
      { kind: "alex", variant: "slim" },
    ];
    for (const { kind, variant } of expectations) {
      const group = createEntityGroup(kind);
      expect(group).toBeInstanceOf(THREE.Group);
      expect(group.userData["entityKind"]).toBe(kind);
      expect(group.userData["variant"]).toBe(variant);
      for (const partId of STEVE_MESH_PART_IDS) {
        const part = group.getObjectByName(partId);
        expect(part).toBeInstanceOf(THREE.Mesh);
        expect((part as THREE.Mesh).getObjectByName(`${partId}_overlay`)).toBeInstanceOf(
          THREE.Mesh,
        );
      }
    }

    const styled = createEntityGroup("steve", {
      skin: "alex",
      expression: "happy",
      heldItem: "diamond_sword",
      variant: "slim",
    });
    expect(styled.userData["variant"]).toBe("slim");
    const expr = styled.getObjectByName("expressionOverlay") as THREE.Mesh;
    expect(expr.visible).toBe(true);
    expect(styled.userData["heldItemGroup"]).toBeInstanceOf(THREE.Group);
    disposeEntityGroup(styled);
  });
});

describe("updateEntityGroupFromEvaluated", () => {
  it("updates mob part matrices from evaluated v2 rig data", () => {
    const group = createEntityGroup("creeper");
    const head = group.getObjectByName("head") as THREE.Mesh;
    const before = head.matrix.clone();

    const scene = makeEntityScene("entity", "creeper", "entities.entity.head.rot");
    const evaluated = evaluateSceneV2(scene, 10);
    const rig = evaluated.entities["entity"]!.rig;
    updateEntityGroupFromEvaluated(group, rig);

    expect(head.matrix.equals(before)).toBe(false);
    expectMatrixElementsClose(head.matrix, rig.head!.meshWorldMatrix);
    expect(head.matrixWorldNeedsUpdate).toBe(true);

    const body = group.getObjectByName("body") as THREE.Mesh;
    expectMatrixElementsClose(body.matrix, rig.body!.meshWorldMatrix);
  });

  it("still updates Steve arm matrices", () => {
    const group = createEntityGroup("steve");
    const arm = group.getObjectByName("rightArm") as THREE.Mesh;
    const before = arm.matrix.clone();

    const scene = makeEntityScene(
      "steve",
      "steve",
      "entities.steve.rightArm.rot",
    );
    const evaluated = evaluateSceneV2(scene, 10);
    updateEntityGroupFromEvaluated(group, evaluated.entities["steve"]!.rig);

    expect(arm.matrix.equals(before)).toBe(false);
    expectMatrixElementsClose(
      arm.matrix,
      evaluated.entities["steve"]!.rig.rightArm!.meshWorldMatrix,
    );
  });
});

describe("disposeEntityGroup", () => {
  it("disposes mob geometries, shared material, and procedural texture", () => {
    const group = createEntityGroup("pig");
    const meshes = group.children as THREE.Mesh[];
    const geometrySpies = meshes.map((mesh) => vi.spyOn(mesh.geometry, "dispose"));
    const material = meshes[0]!.material as THREE.Material;
    const materialSpy = vi.spyOn(material, "dispose");
    const texture = group.userData["texture"] as THREE.DataTexture;
    const textureSpy = vi.spyOn(texture, "dispose");

    disposeEntityGroup(group);

    expect(group.children).toHaveLength(0);
    for (const spy of geometrySpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(materialSpy).toHaveBeenCalledTimes(1);
    expect(textureSpy).toHaveBeenCalledTimes(1);
    expect(group.userData["texture"]).toBeUndefined();
    expect(group.userData["material"]).toBeUndefined();
  });

  it("delegates Steve groups to disposeSteveGroup", () => {
    const group = createEntityGroup("steve");
    const torso = group.getObjectByName("torso") as THREE.Mesh;
    const geometrySpy = vi.spyOn(torso.geometry, "dispose");
    const skinTexture = group.userData["skinTexture"] as THREE.Texture;
    const textureSpy = vi.spyOn(skinTexture, "dispose");

    disposeEntityGroup(group);

    expect(group.children).toHaveLength(0);
    expect(geometrySpy).toHaveBeenCalled();
    expect(textureSpy).toHaveBeenCalledTimes(1);
    expect(group.userData["skinTexture"]).toBeUndefined();
  });
});
