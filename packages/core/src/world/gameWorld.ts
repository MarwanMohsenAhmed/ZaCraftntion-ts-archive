// packages/core/src/world/gameWorld.ts
// Authoritative GameWorld + 20 TPS stepWorldTick + live reversible .zcrep
// delta recorder skeleton + seed/modified-sections save/load snapshot.
// Pure TypeScript, zero DOM/Three.js/Node dependencies.

import { BlockRegistry, createDefaultBlockRegistry } from "./blockRegistry.js";
import {
  ChunkStore,
  SECTION_COUNT,
  SECTION_SIZE,
  WORLD_MIN_Y,
  localIndex,
  worldToChunkCoord,
  worldToLocalCoord,
} from "./chunk.js";
import { ChunkLightEngine } from "./lighting.js";
import { CREATIVE_REACH, pickChunkVoxel } from "./picker.js";
import {
  PLAYER_EYE_SNEAKING,
  PLAYER_EYE_STANDING,
  createPlayerState,
  stepPlayerController,
  type PlayerRuntimeState,
} from "./playerController.js";
import {
  ZCREP_CHECKPOINT_INTERVAL,
  ZCREP_FORMAT_VERSION,
  ZCREP_MAGIC,
  encodeAngleByte,
  quantizePos,
  type ZcrepCheckpoint,
  type ZcrepHeader,
  type ZcrepReversibleBlockDiff,
  type ZcrepTickDelta,
} from "./replayContract.js";
import { createWorldRngStreams, type WorldRngStreams } from "./rng.js";
import {
  CosmeticEventBuffer,
  DAY_CYCLE_TICKS,
  ScheduledTickQueue,
  computeWorldStateHash,
  type InputFrame,
} from "./tickContract.js";

export interface ReplayRecorder {
  recording: boolean;
  startTick: number;
  blockDiffCursor: number;
  readonly deltas: ZcrepTickDelta[];
  readonly checkpoints: ZcrepCheckpoint[];
  readonly allBlockDiffs: ZcrepReversibleBlockDiff[];
}

export function createReplayRecorder(): ReplayRecorder {
  return {
    recording: false,
    startTick: 0,
    blockDiffCursor: 0,
    deltas: [],
    checkpoints: [],
    allBlockDiffs: [],
  };
}

export interface WorldSaveSnapshot {
  readonly version: 1;
  readonly seed: number;
  readonly minY: number;
  readonly sectionCount: number;
  readonly tick: number;
  readonly dayTime: number;
  readonly weather: "clear" | "rain" | "snow";
  readonly palette: string[];
  readonly player: PlayerRuntimeState;
  readonly modifiedSections: Array<{
    cx: number;
    cz: number;
    sy: number;
    blocks: number[];
  }>;
}

export class GameWorld {
  readonly seed: number;
  readonly registry: BlockRegistry;
  readonly store: ChunkStore;
  readonly lighting: ChunkLightEngine;
  readonly scheduledTicks: ScheduledTickQueue;
  readonly cosmeticBuffer: CosmeticEventBuffer;
  readonly rng: WorldRngStreams;
  readonly recorder: ReplayRecorder;

  player: PlayerRuntimeState;
  hotbar: number[] = [];
  tick = 0;
  dayTime = 6000;
  weather: "clear" | "rain" | "snow" = "clear";
  creative = true;

  private pendingBlockDiffs: ZcrepReversibleBlockDiff[] = [];

  constructor(options: {
    seed?: number;
    minY?: number;
    sectionCount?: number;
    registry?: BlockRegistry;
    creative?: boolean;
  } = {}) {
    this.seed = (options.seed ?? 42) >>> 0;
    this.registry = options.registry ?? createDefaultBlockRegistry();
    this.store = new ChunkStore(
      options.minY ?? WORLD_MIN_Y,
      options.sectionCount ?? SECTION_COUNT,
    );
    this.lighting = new ChunkLightEngine(this.store, this.registry);
    this.scheduledTicks = new ScheduledTickQueue();
    this.cosmeticBuffer = new CosmeticEventBuffer();
    this.rng = createWorldRngStreams(this.seed);
    this.recorder = createReplayRecorder();
    this.player = createPlayerState(0, 4, 0, 0);
    this.creative = options.creative ?? true;

    this.hotbar = [
      this.registry.getStateId("minecraft:grass_block"),
      this.registry.getStateId("minecraft:stone"),
      this.registry.getStateId("minecraft:cobblestone"),
      this.registry.getStateId("minecraft:oak_planks"),
      this.registry.getStateId("minecraft:oak_log"),
      this.registry.getStateId("minecraft:glass"),
      this.registry.getStateId("minecraft:torch"),
      this.registry.getStateId("minecraft:oak_slab"),
      this.registry.getStateId("minecraft:water"),
    ];
  }

  /** Authoritative block mutation path: updates chunks, lighting, and replay diff log. */
  setBlock(wx: number, wy: number, wz: number, stateId: number, queueLight = true): boolean {
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const existed = this.store.getChunk(cx, cz) !== undefined;
    const edit = this.store.setBlock(wx, wy, wz, stateId, true);
    if (!edit) return false;
    if (!existed && queueLight) {
      const newCol = this.store.getChunk(cx, cz);
      if (newCol) this.lighting.initializeChunk(newCol);
    }
    const sy = Math.floor((wy - this.store.minY) / SECTION_SIZE);
    const ly = wy - this.store.minY - sy * SECTION_SIZE;
    const diff: ZcrepReversibleBlockDiff = {
      cx,
      cz,
      sy,
      localIdx: localIndex(worldToLocalCoord(wx), ly, worldToLocalCoord(wz)),
      oldStateId: edit.oldStateId,
      newStateId: edit.newStateId,
    };
    this.pendingBlockDiffs.push(diff);

    if (queueLight) {
      this.lighting.onBlockChanged(wx, wy, wz, edit.oldStateId, edit.newStateId);
    }
    return true;
  }

  startRecording(): void {
    this.recorder.recording = true;
    this.recorder.startTick = this.tick;
    this.recorder.blockDiffCursor = 0;
    this.recorder.deltas.length = 0;
    this.recorder.checkpoints.length = 0;
    this.recorder.allBlockDiffs.length = 0;
    // Always record an initial checkpoint so replay reconstruction knows the
    // exact starting player position, time, and weather even for short/mid-session takes.
    this.recorder.checkpoints.push({
      tick: this.tick,
      dayTime: this.dayTime,
      weather: this.weather,
      blockDiffCursor: 0,
      entities: [
        {
          entityId: 1,
          kind: "player",
          x: this.player.x,
          y: this.player.y,
          z: this.player.z,
          yawDeg: this.player.yawDeg,
          pitchDeg: this.player.pitchDeg,
          headYawDeg: this.player.yawDeg,
          health: this.player.health,
          poseFlags:
            (this.player.sneaking ? 1 : 0) |
            (this.player.sprinting ? 2 : 0) |
            (this.player.flying ? 4 : 0),
        },
      ],
    });
  }

  stopRecording(): ZcrepHeader {
    this.recorder.recording = false;
    return {
      magic: ZCREP_MAGIC,
      formatVersion: ZCREP_FORMAT_VERSION,
      engineSemver: "0.2.0",
      worldSeed: this.seed,
      minY: this.store.minY,
      sectionCount: this.store.sectionCount,
      blockRegistryHash: this.registry.computeRegistryHash(),
      palette: this.registry.getPaletteKeys(),
      totalTicks: this.recorder.deltas.length,
    };
  }

  /** Runs one authoritative 20 TPS tick following FINAL-PLAN-V2 Section 5.1 order. */
  stepTick(input: InputFrame): void {
    this.tick++;
    this.dayTime = (this.dayTime + 1) % DAY_CYCLE_TICKS;

    // Step 3: Player physics & movement
    stepPlayerController(this.store, this.registry, this.player, input, {
      allowFlight: this.creative,
      creative: this.creative,
    });

    // Step 4: Creative break/place interactions
    if (this.creative && (input.attack || input.use)) {
      const yawRad = (this.player.yawDeg * Math.PI) / 180;
      const pitchRad = (this.player.pitchDeg * Math.PI) / 180;
      const cosP = Math.cos(pitchRad);
      const dx = Math.sin(yawRad) * cosP;
      const dy = Math.sin(pitchRad);
      const dz = -Math.cos(yawRad) * cosP;
      const eyeY = this.player.y + (this.player.sneaking ? PLAYER_EYE_SNEAKING : PLAYER_EYE_STANDING);
      const hit = pickChunkVoxel(
        this.store,
        this.registry,
        this.player.x,
        eyeY,
        this.player.z,
        dx,
        dy,
        dz,
        CREATIVE_REACH,
      );
      if (hit) {
        if (input.attack) {
          this.setBlock(hit.wx, hit.wy, hit.wz, 0, true);
          this.cosmeticBuffer.push({ kind: "particle", tag: "break", x: hit.wx + 0.5, y: hit.wy + 0.5, z: hit.wz + 0.5, data: hit.stateId });
        } else if (input.use) {
          const placeId = this.hotbar[this.player.selectedSlot] ?? 1;
          if (placeId !== 0) {
            this.setBlock(hit.adjX, hit.adjY, hit.adjZ, placeId, true);
            this.cosmeticBuffer.push({ kind: "audio", tag: "place", x: hit.adjX + 0.5, y: hit.adjY + 0.5, z: hit.adjZ + 0.5, data: placeId });
          }
        }
      }
    }

    // Step 5: Scheduled ticks hook (expanded in Phase 5)
    this.scheduledTicks.popDue(this.tick);

    // Step 10: Flush incremental lighting
    this.lighting.flush();

    // Step 11: Drain cosmetic cues separately from authoritative state
    const cues = this.cosmeticBuffer.drain();
    const blockDiffs = this.pendingBlockDiffs;
    this.pendingBlockDiffs = [];

    // Step 12: Replay recorder commit
    if (this.recorder.recording) {
      const moved =
        Math.abs(this.player.x - this.player.prevX) > 1e-6 ||
        Math.abs(this.player.y - this.player.prevY) > 1e-6 ||
        Math.abs(this.player.z - this.player.prevZ) > 1e-6;

      const entityDeltas = moved
        ? [
            {
              entityId: 1,
              dx: quantizePos(this.player.x - this.player.prevX),
              dy: quantizePos(this.player.y - this.player.prevY),
              dz: quantizePos(this.player.z - this.player.prevZ),
              yawByte: encodeAngleByte(this.player.yawDeg),
              pitchByte: encodeAngleByte(this.player.pitchDeg),
              headYawByte: encodeAngleByte(this.player.yawDeg),
              poseFlags:
                (this.player.sneaking ? 1 : 0) |
                (this.player.sprinting ? 2 : 0) |
                (this.player.flying ? 4 : 0),
            },
          ]
        : [];

      for (const d of blockDiffs) {
        this.recorder.allBlockDiffs.push(d);
      }

      this.recorder.deltas.push({
        tick: this.tick,
        entityDeltas,
        blockDiffs,
        stateEvents: [],
        cosmeticEvents: cues.map((c) => ({ tick: this.tick, ...c })),
      });

      if (this.tick % ZCREP_CHECKPOINT_INTERVAL === 0) {
        this.recorder.checkpoints.push({
          tick: this.tick,
          dayTime: this.dayTime,
          weather: this.weather,
          blockDiffCursor: this.recorder.allBlockDiffs.length,
          entities: [
            {
              entityId: 1,
              kind: "player",
              x: this.player.x,
              y: this.player.y,
              z: this.player.z,
              yawDeg: this.player.yawDeg,
              pitchDeg: this.player.pitchDeg,
              headYawDeg: this.player.yawDeg,
              health: this.player.health,
              poseFlags:
                (this.player.sneaking ? 1 : 0) |
                (this.player.sprinting ? 2 : 0) |
                (this.player.flying ? 4 : 0),
            },
          ],
        });
      }
    }
  }

  /** Computes deterministic world + player state hash. */
  computeStateHash(includeLighting = true): string {
    return computeWorldStateHash(this.store, {
      tick: this.tick,
      dayTime: this.dayTime,
      playerPos: [this.player.x, this.player.y, this.player.z],
      playerVel: [this.player.vx, this.player.vy, this.player.vz],
      includeLighting,
    });
  }

  /** Serializes seed + modified sections + palette for save/reload. */
  saveSnapshot(): WorldSaveSnapshot {
    const modifiedSections: WorldSaveSnapshot["modifiedSections"] = [];
    for (const col of this.store.columns.values()) {
      for (let sy = 0; sy < col.sectionCount; sy++) {
        const sec = col.sections[sy];
        if (!sec || sec.isEmpty()) continue;
        modifiedSections.push({
          cx: col.cx,
          cz: col.cz,
          sy,
          blocks: Array.from(sec.blocks),
        });
      }
    }
    return {
      version: 1,
      seed: this.seed,
      minY: this.store.minY,
      sectionCount: this.store.sectionCount,
      tick: this.tick,
      dayTime: this.dayTime,
      weather: this.weather,
      palette: this.registry.getPaletteKeys(),
      player: { ...this.player },
      modifiedSections,
    };
  }

  /** Restores a WorldSaveSnapshot cleanly with palette string remapping. */
  static loadSnapshot(snap: WorldSaveSnapshot): GameWorld {
    const world = new GameWorld({
      seed: snap.seed,
      minY: snap.minY,
      sectionCount: snap.sectionCount,
    });
    world.tick = snap.tick;
    world.dayTime = snap.dayTime;
    world.weather = snap.weather;
    world.player = { ...snap.player };

    const remap = new Uint16Array(snap.palette.length);
    for (let i = 1; i < snap.palette.length; i++) {
      remap[i] = world.registry.getStateIdByKey(snap.palette[i]!);
    }

    for (const ms of snap.modifiedSections) {
      for (let i = 0; i < ms.blocks.length; i++) {
        const sid = remap[ms.blocks[i]!] ?? 0;
        if (sid !== 0) {
          const lx = i & 15;
          const lz = (i >>> 4) & 15;
          const ly = (i >>> 8) & 15;
          const wx = ms.cx * SECTION_SIZE + lx;
          const wz = ms.cz * SECTION_SIZE + lz;
          const wy = world.store.minY + ms.sy * SECTION_SIZE + ly;
          world.store.setBlock(wx, wy, wz, sid, true);
        }
      }
    }
    for (const col of world.store.columns.values()) {
      world.lighting.initializeChunk(col);
    }
    world.lighting.flush();
    return world;
  }
}

/** Replays recorded reversible block diffs + entity deltas forward onto a clone. */
export function applyReplayDeltas(
  target: GameWorld,
  deltas: readonly ZcrepTickDelta[],
): void {
  for (const d of deltas) {
    target.tick = d.tick;
    target.dayTime = (target.dayTime + 1) % DAY_CYCLE_TICKS;
    for (const b of d.blockDiffs) {
      const wx = b.cx * SECTION_SIZE + (b.localIdx & 15);
      const wz = b.cz * SECTION_SIZE + ((b.localIdx >>> 4) & 15);
      const wy = target.store.minY + b.sy * SECTION_SIZE + ((b.localIdx >>> 8) & 15);
      target.setBlock(wx, wy, wz, b.newStateId, true);
    }
    for (const e of d.entityDeltas) {
      if (e.entityId === 1) {
        target.player.prevX = target.player.x;
        target.player.prevY = target.player.y;
        target.player.prevZ = target.player.z;
        target.player.x += e.dx / 4096;
        target.player.y += e.dy / 4096;
        target.player.z += e.dz / 4096;
        target.player.yawDeg = (e.yawByte / 256) * 360;
        target.player.pitchDeg = (e.pitchByte / 256) * 360;
        target.player.sneaking = (e.poseFlags & 1) !== 0;
        target.player.sprinting = (e.poseFlags & 2) !== 0;
        target.player.flying = (e.poseFlags & 4) !== 0;
      }
    }
    target.lighting.flush();
  }
}
