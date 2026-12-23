// packages/ui/src/editor/playController.ts
// Real-time Minecraft-style player controller built directly on @minecraft-animation-engine/core's
// deterministic 20 TPS physics engine (gravity, swept AABB collision, step-up, water buoyancy).
// Pure TypeScript with zero DOM/Three.js dependencies.

import {
  PHYSICS_DT,
  createPhysicsWorld,
  stepPhysics,
  type NonBatchOperation,
  type Operation,
  type PhysicsEvent,
  type PhysicsWorld,
  type PlayerState,
  type Scene,
  type Vec3,
} from "@minecraft-animation-engine/core";

export type PlayCameraView = "firstPerson" | "thirdPerson";

export interface LiveInputState {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  jump: boolean;
  sneak: boolean;
  sprint: boolean;
}

export interface LivePlayerPose {
  pos: Vec3;
  yawDeg: number;
  pitchDeg: number;
  eyeHeight: number;
  view: PlayCameraView;
  legSwingDeg: number;
  armSwingDeg: number;
  headPitchDeg: number;
  onGround: boolean;
  inWater: boolean;
  sneaking: boolean;
}

export interface RecordedPlaySample {
  timeSeconds: number;
  pos: Vec3;
  yawDeg: number;
  headPitchDeg: number;
  legSwingDeg: number;
  armSwingDeg: number;
}

export interface PlayStepOutput {
  pose: LivePlayerPose;
  events: PhysicsEvent[];
}

export const EYE_HEIGHT_STANDING = 1.62;
export const EYE_HEIGHT_SNEAKING = 1.44;
const PITCH_LIMIT_DEG = 88;
const MAX_FRAME_DT = 0.1;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function createEmptyInput(): LiveInputState {
  return {
    forward: false,
    backward: false,
    left: false,
    right: false,
    jump: false,
    sneak: false,
    sprint: false,
  };
}

/**
 * Stateful 20 TPS player simulation driven by keyboard & mouse input.
 */
export class LivePlayController {
  private world: PhysicsWorld;
  private state: PlayerState;
  private pitchDeg = 0;
  private view: PlayCameraView = "thirdPerson";
  private accumulator = 0;
  private walkPhase = 0;
  private recording = false;
  private recordedTime = 0;
  private lastSampleTime = -1;
  private samples: RecordedPlaySample[] = [];

  constructor(scene: Scene, startPos: Vec3 = [0, 0.01, 2], startYawDeg = 0) {
    this.world = createPhysicsWorld(scene);
    this.state = {
      pos: [startPos[0], startPos[1], startPos[2]],
      vel: [0, 0, 0],
      onGround: false,
      inWater: false,
      yawDeg: startYawDeg,
    };
  }

  public updateScene(scene: Scene): void {
    this.world = createPhysicsWorld(scene);
  }

  public getView(): PlayCameraView {
    return this.view;
  }

  public setView(view: PlayCameraView): void {
    this.view = view;
  }

  public toggleView(): PlayCameraView {
    this.view = this.view === "firstPerson" ? "thirdPerson" : "firstPerson";
    return this.view;
  }

  public getState(): PlayerState {
    return {
      pos: [this.state.pos[0], this.state.pos[1], this.state.pos[2]],
      vel: [this.state.vel[0], this.state.vel[1], this.state.vel[2]],
      onGround: this.state.onGround,
      inWater: this.state.inWater,
      yawDeg: this.state.yawDeg,
    };
  }

  public applyLookDelta(deltaX: number, deltaY: number, sensitivity = 0.22): void {
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    // Moving mouse right turns right (decreases yaw in right-handed Y-up +Z forward space)
    this.state.yawDeg -= deltaX * sensitivity;
    this.pitchDeg = clamp(this.pitchDeg - deltaY * sensitivity, -PITCH_LIMIT_DEG, PITCH_LIMIT_DEG);
  }

  public startRecording(): void {
    this.recording = true;
    this.recordedTime = 0;
    this.lastSampleTime = -1;
    this.samples = [];
  }

  public isRecording(): boolean {
    return this.recording;
  }

  public getSampleCount(): number {
    return this.samples.length;
  }

  public stopRecordingAndBuildOp(scene: Scene, startFrame: number): Operation | null {
    this.recording = false;
    const captured = this.samples;
    this.samples = [];
    if (captured.length < 2) return null;

    const fps = scene.meta.fps;
    const maxFrame = scene.meta.durationFrames;
    const ops: NonBatchOperation[] = [];
    const usedFrames = new Set<number>();

    for (const sample of captured) {
      const frame = Math.min(maxFrame, Math.max(0, Math.round(startFrame + sample.timeSeconds * fps)));
      if (usedFrames.has(frame)) continue;
      usedFrames.add(frame);

      ops.push(
        {
          type: "kf.set",
          targetPath: "steve.root.pos",
          frame,
          value: [round3(sample.pos[0]), round3(sample.pos[1]), round3(sample.pos[2])],
          easing: "linear",
        },
        {
          type: "kf.set",
          targetPath: "steve.root.rot",
          frame,
          value: [0, round1(sample.yawDeg), 0],
          easing: "linear",
        },
        {
          type: "kf.set",
          targetPath: "steve.head.rot",
          frame,
          value: [round1(sample.headPitchDeg), 0, 0],
          easing: "linear",
        },
        {
          type: "kf.set",
          targetPath: "steve.leftLeg.rot",
          frame,
          value: [round1(sample.legSwingDeg), 0, 0],
          easing: "linear",
        },
        {
          type: "kf.set",
          targetPath: "steve.rightLeg.rot",
          frame,
          value: [round1(-sample.legSwingDeg), 0, 0],
          easing: "linear",
        },
        {
          type: "kf.set",
          targetPath: "steve.leftArm.rot",
          frame,
          value: [round1(-sample.armSwingDeg), 0, 0],
          easing: "linear",
        },
        {
          type: "kf.set",
          targetPath: "steve.rightArm.rot",
          frame,
          value: [round1(sample.armSwingDeg), 0, 0],
          easing: "linear",
        },
      );
    }

    if (ops.length === 0) return null;
    return { type: "batch", ops };
  }

  public getPose(sneaking = false): LivePlayerPose {
    const horizSpeed = Math.hypot(this.state.vel[0], this.state.vel[2]);
    const movingFactor = clamp(horizSpeed / 4.3, 0, 1.35);
    const swing = this.state.onGround || this.state.inWater
      ? Math.sin(this.walkPhase) * 34 * movingFactor
      : Math.sin(this.walkPhase) * 14;
    const armSwing = swing * 0.85;

    return {
      pos: [this.state.pos[0], this.state.pos[1], this.state.pos[2]],
      yawDeg: this.state.yawDeg,
      pitchDeg: this.pitchDeg,
      eyeHeight: sneaking ? EYE_HEIGHT_SNEAKING : EYE_HEIGHT_STANDING,
      view: this.view,
      legSwingDeg: swing,
      armSwingDeg: armSwing,
      headPitchDeg: clamp(-this.pitchDeg * 0.65, -45, 45),
      onGround: this.state.onGround,
      inWater: this.state.inWater,
      sneaking,
    };
  }

  public step(dtSeconds: number, input: LiveInputState): PlayStepOutput {
    const clampedDt = clamp(Number.isFinite(dtSeconds) ? dtSeconds : 0, 0, MAX_FRAME_DT);
    this.accumulator += clampedDt;

    // Convert WASD input relative to player yaw (+Z forward at yaw = 0)
    const fwdAxis = (input.forward ? 1 : 0) - (input.backward ? 1 : 0);
    const strafeAxis = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const yawRad = (this.state.yawDeg * Math.PI) / 180;
    const sinY = Math.sin(yawRad);
    const cosY = Math.cos(yawRad);
    // Forward = (sinY, cosY); Right = (-cosY, sinY); Left = (cosY, -sinY)
    const moveX = fwdAxis * sinY + strafeAxis * cosY;
    const moveZ = fwdAxis * cosY - strafeAxis * sinY;

    const events: PhysicsEvent[] = [];
    while (this.accumulator >= PHYSICS_DT) {
      const result = stepPhysics(this.world, this.state, {
        moveX,
        moveZ,
        jump: input.jump,
        sneak: input.sneak,
        sprint: input.sprint,
      });
      this.state = result.state;
      events.push(...result.events);

      // Guard against falling infinitely into the void
      if (this.state.pos[1] < -20) {
        this.state.pos = [0, 3, 2];
        this.state.vel = [0, 0, 0];
      }

      const horizSpeed = Math.hypot(this.state.vel[0], this.state.vel[2]);
      if (horizSpeed > 0.1) {
        this.walkPhase += PHYSICS_DT * horizSpeed * 2.2;
      } else {
        // Gently settle limbs back toward standing neutral
        this.walkPhase *= 0.85;
      }

      this.accumulator -= PHYSICS_DT;
      if (this.recording) {
        this.recordedTime += PHYSICS_DT;
      }
    }

    const pose = this.getPose(input.sneak);

    if (this.recording && this.recordedTime - this.lastSampleTime >= 0.095) {
      this.lastSampleTime = this.recordedTime;
      this.samples.push({
        timeSeconds: this.recordedTime,
        pos: [pose.pos[0], pose.pos[1], pose.pos[2]],
        yawDeg: pose.yawDeg,
        headPitchDeg: pose.headPitchDeg,
        legSwingDeg: pose.legSwingDeg,
        armSwingDeg: pose.armSwingDeg,
      });
    }

    return { pose, events };
  }
}
