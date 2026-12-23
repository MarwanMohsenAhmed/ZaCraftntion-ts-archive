// packages/renderer-three/src/cinematic.ts
// Optional BSL/Complementary-inspired Minecraft shader & post-processing pipeline:
// ACESFilmic tone mapping, soft PCF shadows, hemisphere + rim lighting, selective bloom
// (lava, glowstone, torches, sun), and a custom GLSL color-grading + vignette pass.
// Zero extra npm dependencies — built purely on Three.js bundled postprocessing.

import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

export type RenderQualityMode = "fast" | "cinematic";

export interface CinematicGradeUniforms {
  tDiffuse: { value: THREE.Texture | null };
  uSaturation: { value: number };
  uContrast: { value: number };
  uVignette: { value: number };
  uWarmth: { value: number };
}

/**
 * Lightweight custom GLSL color-grading & soft vignette shader pass.
 * Tuned to give Minecraft scenes rich sunlit warmth, punchy foliage, and cool shadows
 * without washing out crisp pixel-art textures.
 */
export const MINECRAFT_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSaturation: { value: 1.14 },
    uContrast: { value: 1.07 },
    uVignette: { value: 0.2 },
    uWarmth: { value: 0.03 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uSaturation;
    uniform float uContrast;
    uniform float uVignette;
    uniform float uWarmth;
    varying vec2 vUv;

    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 col = texel.rgb;

      // Subtle contrast pivot around mid-gray
      col = (col - 0.5) * uContrast + 0.5;

      // Gentle saturation / vibrance boost
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);

      // Subtle warm-highlights / cool-shadows split tone
      vec3 warm = vec3(1.0 + uWarmth, 1.0 + uWarmth * 0.35, 1.0 - uWarmth * 0.6);
      vec3 cool = vec3(1.0 - uWarmth * 0.5, 1.0, 1.0 + uWarmth * 0.7);
      col *= mix(cool, warm, smoothstep(0.15, 0.85, luma));

      // Soft cinematic vignette
      vec2 centered = vUv - 0.5;
      float vig = 1.0 - dot(centered, centered) * uVignette * 2.2;
      col *= clamp(vig, 0.62, 1.0);

      gl_FragColor = vec4(max(col, 0.0), texel.a);
    }
  `,
};

export interface CinematicPipeline {
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  setSize(width: number, height: number): void;
  updateShadowFocus(focus: THREE.Vector3, cameraPosition: THREE.Vector3): void;
  render(): void;
  dispose(): void;
}

export const SHADOW_FOCUS_SPAN_MIN = 14;
export const SHADOW_FOCUS_SPAN_MAX = 28;

/**
 * Computes the directional shadow camera half-extent from the camera-to-focus
 * distance, clamped to [14, 28] so shadows stay tight without clipping.
 */
export function computeShadowFocusSpan(cameraDistance: number): number {
  if (!Number.isFinite(cameraDistance)) {
    return cameraDistance === Infinity
      ? SHADOW_FOCUS_SPAN_MAX
      : SHADOW_FOCUS_SPAN_MIN;
  }
  const span = cameraDistance * 0.75 + 6;
  return Math.min(SHADOW_FOCUS_SPAN_MAX, Math.max(SHADOW_FOCUS_SPAN_MIN, span));
}

export function createCinematicPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  getActiveCamera: () => THREE.PerspectiveCamera,
  directionalLight: THREE.DirectionalLight,
  width: number,
  height: number,
): CinematicPipeline {
  let enabled = false;
  let disposed = false;

  // Hemisphere sky/ground bounce light (only visible in cinematic mode)
  const hemiLight = new THREE.HemisphereLight(0xaad6ff, 0x5c6b42, 0.6);
  hemiLight.visible = false;
  scene.add(hemiLight);

  // Subtle cool rim light separating character & roofs from background
  const rimLight = new THREE.DirectionalLight(0x9ec5ff, 0.48);
  rimLight.position.set(-16, 14, -18);
  rimLight.castShadow = false;
  rimLight.visible = false;
  scene.add(rimLight);

  // Configure directional sun shadow camera once (tuned 1024x1024 for Vega iGPU)
  directionalLight.shadow.mapSize.set(1024, 1024);
  directionalLight.shadow.camera.near = 2;
  directionalLight.shadow.camera.far = 90;
  const shadowSpan = 22;
  directionalLight.shadow.camera.left = -shadowSpan;
  directionalLight.shadow.camera.right = shadowSpan;
  directionalLight.shadow.camera.top = shadowSpan;
  directionalLight.shadow.camera.bottom = -shadowSpan;
  directionalLight.shadow.bias = -0.0005;
  directionalLight.shadow.normalBias = 0.03;

  // The directional target must be in the scene graph for its world matrix to update.
  scene.add(directionalLight.target);
  const sunDirection = directionalLight.position.clone();
  if (sunDirection.lengthSq() === 0) {
    sunDirection.set(0.4, 0.8, 0.45);
  }
  sunDirection.normalize();

  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, getActiveCamera());
  composer.addPass(renderPass);

  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, width), Math.max(1, height)),
    0.26, // selective subtle glow (lava, glowstone, torch, sun)
    0.42,
    0.9,
  );
  composer.addPass(bloomPass);

  const gradePass = new ShaderPass(MINECRAFT_GRADE_SHADER);
  composer.addPass(gradePass);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  function setEnabled(next: boolean): void {
    enabled = next;
    hemiLight.visible = next;
    rimLight.visible = next;
    directionalLight.castShadow = next;
    renderer.shadowMap.enabled = next;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = next ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    renderer.toneMappingExposure = next ? 1.06 : 1.0;
    renderer.shadowMap.needsUpdate = next;
  }

  function isEnabled(): boolean {
    return enabled;
  }

  function setSize(w: number, h: number): void {
    if (disposed) return;
    const safeW = Math.max(1, w);
    const safeH = Math.max(1, h);
    composer.setSize(safeW, safeH);
    bloomPass.resolution.set(safeW, safeH);
  }

  function updateShadowFocus(
    focus: THREE.Vector3,
    cameraPosition: THREE.Vector3,
  ): void {
    if (disposed) return;
    const span = computeShadowFocusSpan(focus.distanceTo(cameraPosition));
    const shadowCamera = directionalLight.shadow.camera;
    shadowCamera.left = -span;
    shadowCamera.right = span;
    shadowCamera.top = span;
    shadowCamera.bottom = -span;
    shadowCamera.near = 2;
    shadowCamera.far = 90;
    shadowCamera.updateProjectionMatrix();
    shadowCamera.updateMatrixWorld();

    directionalLight.target.position.copy(focus);
    directionalLight.target.updateMatrixWorld();

    directionalLight.position
      .copy(focus)
      .addScaledVector(sunDirection, 42);
    directionalLight.updateMatrixWorld();
    directionalLight.shadow.needsUpdate = true;
  }

  function render(): void {
    if (disposed) return;
    renderPass.camera = getActiveCamera();
    composer.render();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    hemiLight.parent?.remove(hemiLight);
    rimLight.parent?.remove(rimLight);
    directionalLight.target.parent?.remove(directionalLight.target);
    bloomPass.dispose();
    composer.dispose();
  }

  return { setEnabled, isEnabled, setSize, updateShadowFocus, render, dispose };
}
