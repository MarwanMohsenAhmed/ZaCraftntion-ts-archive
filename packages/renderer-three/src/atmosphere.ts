// packages/renderer-three/src/atmosphere.ts
// Lightweight Minecraft-style sky, fog, sun/moon, and lighting presets for Vega iGPU headroom.

import * as THREE from "three";

export type AtmospherePreset = "day" | "sunset" | "night" | "studio";

export interface AtmosphereConfig {
  readonly id: AtmospherePreset;
  readonly label: string;
  readonly backgroundHex: number;
  readonly fogHex: number | null;
  readonly fogNear: number;
  readonly fogFar: number;
  readonly ambientColorHex: number;
  readonly ambientIntensity: number;
  readonly dirColorHex: number;
  readonly dirIntensity: number;
  readonly dirPosition: readonly [number, number, number];
  readonly celestialColorHex: number | null;
  readonly showGrid: boolean;
}

export const ATMOSPHERE_PRESETS: Readonly<Record<AtmospherePreset, AtmosphereConfig>> = {
  day: {
    id: "day",
    label: "Day",
    backgroundHex: 0x7cb4f8,
    fogHex: 0xaad4ff,
    fogNear: 28,
    fogFar: 95,
    ambientColorHex: 0xdceeff,
    ambientIntensity: 0.78,
    dirColorHex: 0xfff8e2,
    dirIntensity: 1.15,
    dirPosition: [18, 28, 16],
    celestialColorHex: 0xfff2a8,
    showGrid: false,
  },
  sunset: {
    id: "sunset",
    label: "Sunset",
    backgroundHex: 0xd97b59,
    fogHex: 0xe6956c,
    fogNear: 22,
    fogFar: 82,
    ambientColorHex: 0xffd2b8,
    ambientIntensity: 0.56,
    dirColorHex: 0xff9e54,
    dirIntensity: 1.15,
    dirPosition: [-26, 9, -14],
    celestialColorHex: 0xffd166,
    showGrid: false,
  },
  night: {
    id: "night",
    label: "Night",
    backgroundHex: 0x0b1224,
    fogHex: 0x0e1830,
    fogNear: 18,
    fogFar: 70,
    ambientColorHex: 0x4b6396,
    ambientIntensity: 0.36,
    dirColorHex: 0x9ab8ff,
    dirIntensity: 0.6,
    dirPosition: [-16, 24, -12],
    celestialColorHex: 0xe6efff,
    showGrid: false,
  },
  studio: {
    id: "studio",
    label: "Studio",
    backgroundHex: 0x1b222c,
    fogHex: null,
    fogNear: 40,
    fogFar: 120,
    ambientColorHex: 0xffffff,
    ambientIntensity: 0.72,
    dirColorHex: 0xfff4e0,
    dirIntensity: 0.9,
    dirPosition: [12, 24, 14],
    celestialColorHex: null,
    showGrid: true,
  },
};

export const ATMOSPHERE_PRESET_LIST: readonly AtmospherePreset[] = [
  "day",
  "sunset",
  "night",
  "studio",
];

/**
 * Creates a lightweight square Minecraft-style sun/moon mesh for the sky.
 */
export function createCelestialMesh(): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(8, 8);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xfff2a8,
    side: THREE.DoubleSide,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "celestialBody";
  mesh.visible = false;
  return mesh;
}

export function applyAtmosphere(
  preset: AtmospherePreset,
  scene: THREE.Scene,
  ambientLight: THREE.AmbientLight,
  directionalLight: THREE.DirectionalLight,
  gridHelper: THREE.GridHelper,
  celestialMesh: THREE.Mesh,
): void {
  const cfg = ATMOSPHERE_PRESETS[preset];

  if (scene.background instanceof THREE.Color) {
    scene.background.setHex(cfg.backgroundHex);
  } else {
    scene.background = new THREE.Color(cfg.backgroundHex);
  }

  if (cfg.fogHex !== null) {
    scene.fog = new THREE.Fog(cfg.fogHex, cfg.fogNear, cfg.fogFar);
  } else {
    scene.fog = null;
  }

  ambientLight.color.setHex(cfg.ambientColorHex);
  ambientLight.intensity = cfg.ambientIntensity;

  directionalLight.color.setHex(cfg.dirColorHex);
  directionalLight.intensity = cfg.dirIntensity;
  directionalLight.position.set(
    cfg.dirPosition[0],
    cfg.dirPosition[1],
    cfg.dirPosition[2],
  );

  gridHelper.visible = cfg.showGrid;

  if (cfg.celestialColorHex !== null) {
    celestialMesh.visible = true;
    if (celestialMesh.material instanceof THREE.MeshBasicMaterial) {
      celestialMesh.material.color.setHex(cfg.celestialColorHex);
    }
    const len = Math.hypot(cfg.dirPosition[0], cfg.dirPosition[1], cfg.dirPosition[2]) || 1;
    const dist = 85;
    celestialMesh.position.set(
      (cfg.dirPosition[0] / len) * dist,
      (cfg.dirPosition[1] / len) * dist,
      (cfg.dirPosition[2] / len) * dist,
    );
    celestialMesh.lookAt(0, 0, 0);
  } else {
    celestialMesh.visible = false;
  }
}
