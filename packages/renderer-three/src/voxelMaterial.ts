// packages/renderer-three/src/voxelMaterial.ts
// Three.js voxel shader material + chunk geometry adapter. Pure data setup
// (no WebGL/GL context required) so it is testable in Node.js.

import * as THREE from "three";
import type { BlockRenderLayer } from "./blockAtlas.js";
import { getLightmapRgb, type LightPreset } from "./voxelLighting.js";
import type { ChunkMeshData } from "./voxelMesher.js";

export interface VoxelMaterialUniforms {
  uAtlas: { value: THREE.Texture | null };
  uSkyColor: { value: THREE.Color };
  uBlockColor: { value: THREE.Color };
  uDayFactor: { value: number };
  uAmbient: { value: number };
  uFogColor: { value: THREE.Color };
  uFogNear: { value: number };
  uFogFar: { value: number };
  uTime: { value: number };
  uWaterRipple: { value: number };
}

const VERTEX_SHADER = `
attribute vec2 aLight;
attribute float aShade;
attribute vec3 aTint;

varying vec2 vUv;
varying vec2 vLight;
varying float vShade;
varying vec3 vTint;
varying vec3 vNormal;
varying vec3 vWorldPos;
varying float vFogDistance;
varying float vViewDepth;

void main() {
  vUv = uv;
  vLight = aLight;
  vShade = aShade;
  vTint = aTint;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPosition.xyz;
  vec4 mvPosition = viewMatrix * worldPosition;
  vFogDistance = -mvPosition.z;
  vViewDepth = length(mvPosition.xyz);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const FRAGMENT_SHADER = `
uniform sampler2D uAtlas;
uniform vec3 uSkyColor;
uniform vec3 uBlockColor;
uniform float uDayFactor;
uniform float uAmbient;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uTime;
uniform float uWaterRipple;

varying vec2 vUv;
varying vec2 vLight;
varying float vShade;
varying vec3 vTint;
varying vec3 vNormal;
varying vec3 vWorldPos;
varying float vFogDistance;
varying float vViewDepth;

void main() {
  vec2 uv = vUv;
  vec3 normal = normalize(vNormal);

#ifdef VOXEL_TRANSLUCENT
  // Small animated ripple on water/translucent surfaces.
  uv += vec2(
    sin(uTime * 1.7 + vWorldPos.x * 2.3 + vWorldPos.z * 1.9),
    sin(uTime * 1.3 + vWorldPos.y * 2.7 + vWorldPos.z * 2.1)
  ) * uWaterRipple;
#endif

  vec4 tex = texture2D(uAtlas, uv);

#ifdef VOXEL_CUTOUT
  if (tex.a < 0.5) discard;
#endif

  vec3 light = vec3(uAmbient)
    + uSkyColor * (vLight.x * uDayFactor)
    + uBlockColor * vLight.y;
#ifdef VOXEL_EMISSIVE
  light = max(light, vec3(0.9));
#endif
  vec3 color = tex.rgb * vTint * vShade * light;
#ifdef VOXEL_EMISSIVE
  color = max(color, tex.rgb * 0.85);
#endif

#ifdef VOXEL_TRANSLUCENT
  // Subtle animated ripple normal perturbation for water/translucent surfaces.
  normal = normalize(
    normal + vec3(
      sin(uTime * 2.1 + vWorldPos.x * 3.1),
      0.0,
      cos(uTime * 1.9 + vWorldPos.z * 3.3)
    ) * uWaterRipple * 4.0
  );

  // Depth tint: shallow turquoise (#4ea8de) to deep blue (#1b4f9c) based on
  // view-space distance from the camera (no extra uniform required).
  float depthFactor = clamp((vViewDepth - 2.0) / 24.0, 0.0, 1.0);
  vec3 shallowWater = vec3(0.306, 0.659, 0.871);
  vec3 deepWater = vec3(0.106, 0.310, 0.612);
  vec3 depthTint = mix(shallowWater, deepWater, depthFactor);
  color = mix(color, color * depthTint * 1.35, 0.72);

  // Fresnel sky reflection: grazing angles pick up the sky color.
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float fresnel = pow(1.0 - clamp(dot(normal, viewDir), 0.0, 1.0), 3.0);
  vec3 skyReflection = mix(depthTint, uSkyColor, 0.65) * vec3(0.82, 0.92, 1.0);
  color = mix(color, skyReflection, clamp(fresnel * 0.55, 0.0, 0.65));
#endif

  float fogFactor = smoothstep(uFogNear, uFogFar, vFogDistance);
  color = mix(color, uFogColor, fogFactor);

  float alpha = 1.0;
#ifdef VOXEL_TRANSLUCENT
  float baseAlpha = clamp(max(tex.a, 0.5), 0.0, 1.0);
  alpha = clamp(
    baseAlpha * (0.88 + fresnel * 0.16 + (1.0 - depthFactor) * 0.04),
    0.0,
    1.0
  );
#endif

  gl_FragColor = vec4(color, alpha);
#include <tonemapping_fragment>
#include <colorspace_fragment>
}
`;

function createUniforms(atlasTexture: THREE.Texture): VoxelMaterialUniforms {
  return {
    uAtlas: { value: atlasTexture },
    uSkyColor: { value: new THREE.Color(0.95, 0.95, 0.95) },
    uBlockColor: { value: new THREE.Color(0.95, 0.63, 0.29) },
    uDayFactor: { value: 1 },
    uAmbient: { value: 0.05 },
    uFogColor: { value: new THREE.Color(0xaad4ff) },
    uFogNear: { value: 28 },
    uFogFar: { value: 95 },
    uTime: { value: 0 },
    uWaterRipple: { value: 0.004 },
  };
}

/**
 * Creates the shared voxel render material for one block render layer. The
 * caller owns the atlas texture and the material; all chunk meshes of a layer
 * share this material instance.
 */
export function createVoxelMaterial(options: {
  layer: BlockRenderLayer;
  atlasTexture: THREE.Texture;
}): THREE.ShaderMaterial {
  const { layer, atlasTexture } = options;
  const uniforms = createUniforms(atlasTexture);
  const material = new THREE.ShaderMaterial({
    name: `voxel_${layer}`,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    vertexColors: false,
    fog: false,
    transparent: layer === "translucent",
    depthWrite: layer !== "translucent",
    side: layer === "cutout" ? THREE.DoubleSide : THREE.FrontSide,
    alphaTest: layer === "cutout" ? 0.5 : 0,
  });
  material.defines = {};
  if (layer === "cutout") material.defines["VOXEL_CUTOUT"] = 1;
  if (layer === "emissive") material.defines["VOXEL_EMISSIVE"] = 1;
  if (layer === "translucent") material.defines["VOXEL_TRANSLUCENT"] = 1;
  material.userData["voxelUniforms"] = uniforms;
  material.userData["voxelLayer"] = layer;
  return material;
}

/**
 * Retrieves the typed voxel uniform record attached to a material created by
 * `createVoxelMaterial`.
 */
export function getVoxelMaterialUniforms(
  material: THREE.ShaderMaterial,
): VoxelMaterialUniforms {
  const stored = material.userData?.["voxelUniforms"];
  if (stored !== undefined && stored !== null) {
    return stored as VoxelMaterialUniforms;
  }
  return material.uniforms as unknown as VoxelMaterialUniforms;
}

/**
 * Uploads chunk mesh arrays into a BufferGeometry (no WebGL calls; safe in
 * Node.js). Owns the attribute buffers passed in `data`.
 */
export function createChunkGeometry(data: ChunkMeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.name = `chunk_${data.chunkKey}_${data.layer}`;
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(data.positions, 3),
  );
  geometry.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(data.uvs, 2));
  geometry.setAttribute("aLight", new THREE.BufferAttribute(data.lights, 2));
  geometry.setAttribute("aShade", new THREE.BufferAttribute(data.shades, 1));
  geometry.setAttribute("aTint", new THREE.BufferAttribute(data.tints, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

function subtractAmbient(rgb: readonly [number, number, number], ambient: number): [number, number, number] {
  return [
    Math.max(0, rgb[0] - ambient),
    Math.max(0, rgb[1] - ambient),
    Math.max(0, rgb[2] - ambient),
  ];
}

/**
 * Applies the lightmap preset colors to a voxel material so the shader's
 * light equation matches `getLightmapRgb`: day sunlit, sunset warm, night cool
 * blue, studio neutral, with warm amber block light in every preset.
 */
export function applyLightmapToMaterial(
  material: THREE.ShaderMaterial,
  preset: LightPreset,
): void {
  const uniforms = getVoxelMaterialUniforms(material);
  const ambientRgb = getLightmapRgb(0, 0, preset);
  const ambient = ambientRgb[0] ?? 0.05;
  const fullSky = getLightmapRgb(15, 0, preset);
  const fullBlock = getLightmapRgb(0, 15, preset);
  const sky = subtractAmbient(fullSky, ambient);
  const block = subtractAmbient(fullBlock, ambient);
  uniforms.uAmbient.value = ambient;
  uniforms.uDayFactor.value = 1;
  uniforms.uSkyColor.value.setRGB(sky[0], sky[1], sky[2]);
  uniforms.uBlockColor.value.setRGB(block[0], block[1], block[2]);
}
