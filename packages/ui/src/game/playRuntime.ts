// packages/ui/src/game/playRuntime.ts
// Headless-testable Play runtime controller connecting all core systems:
//   - GameWorld + ChunkStreamer (initial spawn generation, streaming, unload)
//   - Dirty section remesh queue & callback hooks for GPU/worker manager
//   - Survival inventory, crafting (2x2 & 3x3), Chest & Furnace, vitals/respawn
//   - Live fluids, redstone/pistons/TNT, falling blocks
//   - Mobs (6a/6b/6c), spatial hash grid, combat/drops/XP
//   - ProceduralAudioEngine, GameSettings, StorageBackend, .zcrep recording

import {
  CREATIVE_REACH,
  ChestState,
  ChunkStreamer,
  FurnaceState,
  GameWorld,
  Inventory,
  LIVE_TNT_FUSE_TICKS,
  PLAYER_EYE_SNEAKING,
  PLAYER_EYE_STANDING,
  SECTION_SIZE,
  SeededRng,
  SpatialHashGrid,
  collectNearbyItems,
  computeBreakTicks,
  craftRecipe,
  createMob,
  createSurvivalVitals,
  damageMob,
  encodeZcrep,
  getBlockDrop,
  pickChunkVoxel,
  respawnVitals,
  spawnOrMergeDroppedItem,
  stepFallingBlocks,
  stepFluidWave,
  stepMobs,
  stepPrimedTnt,
  stepSurvivalVitals,
  triggerPiston,
  worldToChunkCoord,
  type DroppedItem,
  type FallingBlockEntity,
  type InputFrame,
  type MobEntity,
  type MobKind,
  type PrimedTntEntity,
  type ProjectileEntity,
  type SurvivalVitals,
  type ZcrepArchive,
} from "@minecraft-animation-engine/core";
import { ProceduralAudioEngine } from "./audioEngine.js";
import { InventoryUiModel, applyArmorDamageReduction } from "./inventoryUiModel.js";
import {
  clampSettings,
  createDefaultSettings,
  rebindKey,
  type GameAction,
  type GameSettings,
} from "./gameSettings.js";
import { createDefaultStorageBackend, type StorageBackend } from "./worldStorage.js";

export interface TargetBlockState {
  readonly wx: number;
  readonly wy: number;
  readonly wz: number;
  readonly adjX: number;
  readonly adjY: number;
  readonly adjZ: number;
  readonly stateId: number;
  readonly blockKey: string;
}

export interface PlayRuntimeCallbacks {
  onChunkMeshDirty?: (cx: number, cz: number, isPlayerEdit: boolean) => void;
  onChunkUnloaded?: (cx: number, cz: number) => void;
  onReplaySaved?: (bytes: Uint8Array, archive: ZcrepArchive) => void;
}

export class PlayRuntime {
  readonly world: GameWorld;
  readonly streamer: ChunkStreamer;
  readonly inventory = new Inventory(36);
  readonly chest = new ChestState();
  readonly furnace = new FurnaceState();
  readonly uiState: InventoryUiModel;
  readonly vitals: SurvivalVitals = createSurvivalVitals();
  readonly audio = new ProceduralAudioEngine();
  readonly storage: StorageBackend;
  readonly mobGrid = new SpatialHashGrid(8);
  readonly mobs: MobEntity[] = [];
  readonly projectiles: ProjectileEntity[] = [];
  readonly droppedItems: DroppedItem[] = [];
  readonly fluidMap = new Map<string, { kind: "water" | "lava"; level: number }>();
  readonly fallingBlocks: FallingBlockEntity[] = [];
  readonly primedTnts: PrimedTntEntity[] = [];

  settings: GameSettings = createDefaultSettings();
  xp = 0;
  lastTarget: TargetBlockState | null = null;
  breakingProgress = 0; // 0..1
  private breakingTicks = 0;
  private breakingKey = "";
  private nextEntityId = 100;
  private readonly nextProjId = { value: 1 };
  private readonly rng: SeededRng;
  private readonly dirtyChunks = new Set<string>();
  private readonly callbacks: PlayRuntimeCallbacks;
  private lastSavedReplayBytes: Uint8Array | null = null;

  constructor(options: {
    seed?: number;
    creative?: boolean;
    renderDistance?: 2 | 4 | 6;
    storage?: StorageBackend;
    callbacks?: PlayRuntimeCallbacks;
  } = {}) {
    const seed = options.seed ?? 42;
    this.rng = new SeededRng((seed ^ 0x9e3779b9) >>> 0);
    this.callbacks = options.callbacks ?? {};
    this.storage = options.storage ?? createDefaultStorageBackend();
    this.world = new GameWorld({ seed, creative: options.creative ?? true });
    this.settings = clampSettings({
      ...this.settings,
      renderDistance: options.renderDistance ?? 2,
    });
    this.streamer = new ChunkStreamer(
      this.world.store,
      this.world.registry,
      this.world.lighting,
      seed,
      { renderDistance: this.settings.renderDistance, maxGenPerTick: 4, maxUnloadPerTick: 4 },
    );

    this.uiState = new InventoryUiModel(this.inventory, this.chest.inv, this.furnace);
    // Starter survival supplies so players can test crafting/smelting/placing right away
    this.inventory.addItem("minecraft:oak_log", 8);
    this.inventory.addItem("minecraft:cobblestone", 12);
    this.inventory.addItem("minecraft:coal", 4);
    this.inventory.addItem("minecraft:iron_ore", 4);
    this.inventory.addItem("minecraft:stick", 4);
    this.syncHotbarFromInventory();

    // Generate immediate spawn neighborhood synchronously so first frame is never empty sky
    this.bootstrapSpawn();
  }

  /** Synchronously generates chunks around spawn, places player on surface, and queues meshes. */
  bootstrapSpawn(): void {
    const rd = Math.min(2, this.settings.renderDistance);
    const needed = (rd * 2 + 1) * (rd * 2 + 1);
    let safety = 0;
    while (this.world.store.columns.size < needed && safety++ < 25) {
      const res = this.streamer.update(0, 0);
      for (const k of res.loaded) {
        const [cx, cz] = k.split(",").map(Number) as [number, number];
        this.callbacks.onChunkMeshDirty?.(cx, cz, false);
        this.dirtyChunks.add(k);
      }
      if (res.loaded.length === 0) break;
    }
    this.world.lighting.flush();

    // Place player cleanly above spawn surface
    let spawnY = 66;
    for (let y = this.world.store.maxY; y >= this.world.store.minY; y--) {
      const id = this.world.store.getBlock(0, y, 0);
      if (id !== 0 && !this.world.registry.isFluid(id)) {
        spawnY = y + 1.05;
        break;
      }
    }
    this.world.player.x = 0.5;
    this.world.player.y = spawnY;
    this.world.player.z = 0.5;
    this.world.player.prevX = 0.5;
    this.world.player.prevY = spawnY;
    this.world.player.prevZ = 0.5;

    // Seed a small mix of initial mobs near spawn for immediate life
    this.spawnMob("pig", 4.5, spawnY, 3.5);
    this.spawnMob("cow", -5.5, spawnY, 4.5);
    this.spawnMob("chicken", 3.5, spawnY, -4.5);
    this.spawnMob("zombie", 11.5, spawnY, 9.5);
  }

  getLastReplayBytes(): Uint8Array | null {
    return this.lastSavedReplayBytes;
  }

  setGameMode(creative: boolean): void {
    this.world.creative = creative;
  }

  /** Bridges Inventory slots 0..8 into world.hotbar state IDs so HUD & block placement stay in sync. */
  syncHotbarFromInventory(): void {
    for (let i = 0; i < 9; i++) {
      const stack = this.inventory.slots[i];
      if (!stack) {
        if (!this.world.creative) this.world.hotbar[i] = 0;
        continue;
      }
      const sid = this.world.registry.getStateIdByKey(stack.id);
      if (sid > 0) this.world.hotbar[i] = sid;
    }
  }

  /** Assigns a block/item ID to the currently selected hotbar slot (Creative replaces; Survival adds stack). */
  assignPaletteItem(id: string): void {
    const slot = Math.max(0, Math.min(8, this.world.player.selectedSlot));
    const fullId = id.includes(":") ? id : `minecraft:${id}`;
    if (this.world.creative) {
      const sid = this.world.registry.getStateIdByKey(fullId);
      if (sid > 0) this.world.hotbar[slot] = sid;
      this.inventory.slots[slot] = { id: fullId, count: 1 };
    } else {
      this.inventory.addItem(fullId, 1);
      this.syncHotbarFromInventory();
    }
  }

  /** Consumes 1 from the selected hotbar slot in Survival; Creative remains infinite. */
  consumeSelectedBlockIfSurvival(): boolean {
    if (this.world.creative) return true;
    const slot = Math.max(0, Math.min(8, this.world.player.selectedSlot));
    const stack = this.inventory.slots[slot];
    if (!stack || stack.count <= 0) return false;
    stack.count -= 1;
    if (stack.count <= 0) {
      this.inventory.slots[slot] = null;
      this.world.hotbar[slot] = 0;
    }
    return true;
  }

  updateSettings(partial: Partial<GameSettings>): GameSettings {
    this.settings = clampSettings({ ...this.settings, ...partial });
    this.streamer.setRenderDistance(this.settings.renderDistance);
    this.audio.masterVolume = this.settings.masterVolume;
    this.audio.muted = this.settings.muted;
    return this.settings;
  }

  rebind(action: GameAction, code: string): GameSettings {
    this.settings = rebindKey(this.settings, action, code);
    return this.settings;
  }

  spawnMob(kind: MobKind, x: number, y: number, z: number): MobEntity {
    const m = createMob(this.nextEntityId++, kind, x, y, z);
    this.mobs.push(m);
    return m;
  }

  igniteTnt(wx: number, wy: number, wz: number): void {
    this.primedTnts.push({
      id: this.nextEntityId++,
      x: wx + 0.5,
      y: wy + 0.5,
      z: wz + 0.5,
      fuseTicks: LIVE_TNT_FUSE_TICKS,
      power: 2.5,
    });
    this.audio.play("click", [this.world.player.x, this.world.player.y, this.world.player.z], [wx, wy, wz]);
  }

  dropFallingSand(wx: number, wy: number, wz: number): void {
    const sandId = this.world.registry.getStateIdByKey("minecraft:sand") || 1;
    this.fallingBlocks.push({
      id: this.nextEntityId++,
      stateId: sandId,
      x: wx + 0.5,
      y: wy + 0.5,
      z: wz + 0.5,
      vy: 0,
    });
  }

  pulsePiston(wx: number, wy: number, wz: number, dx: number, dy: number, dz: number, sticky = false): boolean {
    const res = triggerPiston(this.world.store, this.world.registry, wx, wy, wz, dx, dy, dz, true, sticky);
    if (res.ok && res.moved > 0) {
      this.markBlockDirty(wx + dx, wy + dy, wz + dz);
      this.audio.play("click");
    }
    return res.ok;
  }

  craft(recipeId: string, hasTable = true): boolean {
    const ok = craftRecipe(this.inventory, recipeId, hasTable);
    if (ok) this.audio.play("click");
    return ok;
  }

  loadFurnaceAndSmelt(): void {
    if (!this.furnace.input) this.furnace.input = { id: "minecraft:iron_ore", count: 1 };
    if (!this.furnace.fuel) this.furnace.fuel = { id: "minecraft:coal", count: 1 };
  }

  respawn(): void {
    respawnVitals(this.vitals);
    this.world.player.x = 0.5;
    this.world.player.y = 70;
    this.world.player.z = 0.5;
    this.world.player.health = this.vitals.maxHealth;
    this.world.player.vy = 0;
  }

  markBlockDirty(wx: number, wy: number, wz: number): void {
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    this.streamer.markModified(cx, cz);
    const k = `${cx},${cz}`;
    this.dirtyChunks.add(k);
    this.callbacks.onChunkMeshDirty?.(cx, cz, true);
    // Neighbor borders when editing on chunk edge
    const lx = ((wx % SECTION_SIZE) + SECTION_SIZE) % SECTION_SIZE;
    const lz = ((wz % SECTION_SIZE) + SECTION_SIZE) % SECTION_SIZE;
    if (lx === 0) this.callbacks.onChunkMeshDirty?.(cx - 1, cz, true);
    if (lx === 15) this.callbacks.onChunkMeshDirty?.(cx + 1, cz, true);
    if (lz === 0) this.callbacks.onChunkMeshDirty?.(cx, cz - 1, true);
    if (lz === 15) this.callbacks.onChunkMeshDirty?.(cx, cz + 1, true);
    void wy;
  }

  consumeDirtyChunks(): string[] {
    const out = [...this.dirtyChunks];
    this.dirtyChunks.clear();
    return out;
  }

  toggleRecording(): { recording: boolean; bytes?: Uint8Array } {
    if (!this.world.recorder.recording) {
      this.world.startRecording();
      this.audio.play("click");
      return { recording: true };
    }
    const header = this.world.stopRecording();
    const archive: ZcrepArchive = {
      header,
      checkpoints: this.world.recorder.checkpoints,
      deltas: this.world.recorder.deltas,
    };
    const bytes = encodeZcrep(archive);
    this.lastSavedReplayBytes = bytes;
    this.callbacks.onReplaySaved?.(bytes, archive);
    this.audio.play("click");
    return { recording: false, bytes };
  }

  async saveWorldToStorage(id = "default-world", name = "Default World"): Promise<number> {
    const snap = this.world.saveSnapshot();
    const bytes = new TextEncoder().encode(JSON.stringify(snap));
    await this.storage.put(id, "world", name, bytes);
    return bytes.byteLength;
  }

  async loadWorldFromStorage(id = "default-world"): Promise<boolean> {
    const bytes = await this.storage.get(id);
    if (!bytes) return false;
    const snap = JSON.parse(new TextDecoder().decode(bytes));
    const loaded = GameWorld.loadSnapshot(snap);
    this.world.tick = loaded.tick;
    this.world.dayTime = loaded.dayTime;
    this.world.weather = loaded.weather;
    this.world.player = { ...loaded.player };
    for (const col of this.world.store.columns.values()) {
      this.callbacks.onChunkMeshDirty?.(col.cx, col.cz, true);
    }
    return true;
  }

  async saveReplayToStorage(id = "latest-replay", name = "Latest Take"): Promise<boolean> {
    if (!this.lastSavedReplayBytes) return false;
    await this.storage.put(id, "replay", name, this.lastSavedReplayBytes);
    return true;
  }

  /** Executes 1 authoritative 20 TPS tick across all wired game systems. */
  stepTick(input: InputFrame): void {
    // Track target voxel before edits for outline/crack feedback
    const p = this.world.player;
    const yawRad = (input.yawDeg * Math.PI) / 180;
    const pitchRad = (input.pitchDeg * Math.PI) / 180;
    const cosP = Math.cos(pitchRad);
    const dx = Math.sin(yawRad) * cosP;
    const dy = Math.sin(pitchRad);
    const dz = -Math.cos(yawRad) * cosP;
    const eyeY = p.y + (input.sneak ? PLAYER_EYE_SNEAKING : PLAYER_EYE_STANDING);

    const hit = pickChunkVoxel(
      this.world.store,
      this.world.registry,
      p.x,
      eyeY,
      p.z,
      dx,
      dy,
      dz,
      CREATIVE_REACH,
    );
    if (hit) {
      const key = this.world.registry.getPaletteKeys()[hit.stateId] ?? "minecraft:stone";
      this.lastTarget = {
        wx: hit.wx,
        wy: hit.wy,
        wz: hit.wz,
        adjX: hit.adjX,
        adjY: hit.adjY,
        adjZ: hit.adjZ,
        stateId: hit.stateId,
        blockKey: key,
      };
    } else {
      this.lastTarget = null;
    }

    // Handle survival progressive breaking vs creative instant break
    if (!this.world.creative && input.attack && this.lastTarget) {
      const tKey = `${this.lastTarget.wx},${this.lastTarget.wy},${this.lastTarget.wz}`;
      if (this.breakingKey !== tKey) {
        this.breakingKey = tKey;
        this.breakingTicks = 0;
      }
      this.breakingTicks++;
      const total = computeBreakTicks(this.lastTarget.blockKey, null);
      this.breakingProgress = Math.min(1, this.breakingTicks / total);
      if (this.breakingTicks >= total) {
        const drop = getBlockDrop(this.lastTarget.blockKey, null);
        if (drop) {
          this.nextEntityId = spawnOrMergeDroppedItem(
            this.droppedItems,
            this.nextEntityId,
            drop,
            1,
            this.lastTarget.wx + 0.5,
            this.lastTarget.wy + 0.5,
            this.lastTarget.wz + 0.5,
          );
        }
        this.world.setBlock(this.lastTarget.wx, this.lastTarget.wy, this.lastTarget.wz, 0, true);
        this.markBlockDirty(this.lastTarget.wx, this.lastTarget.wy, this.lastTarget.wz);
        this.audio.play("break");
        this.breakingTicks = 0;
        this.breakingProgress = 0;
        this.breakingKey = "";
      }
      this.world.stepTick({ ...input, attack: false });
    } else {
      this.breakingTicks = 0;
      this.breakingProgress = 0;
      this.breakingKey = "";
      // Combat hit check against nearby mobs on attack
      if (input.attack) {
        const near = this.mobGrid.queryRadius(p.x + dx * 2, p.z + dz * 2, 2.5);
        if (near.length > 0) {
          const res = damageMob(near[0]!, 5, p.x, p.z, this.rng);
          this.audio.play("hurt");
          if (res.killed) {
            this.xp += res.xp;
            if (res.drop) {
              this.nextEntityId = spawnOrMergeDroppedItem(
                this.droppedItems,
                this.nextEntityId,
                res.drop,
                1,
                near[0]!.x,
                near[0]!.y,
                near[0]!.z,
              );
            }
          }
        }
      }

      const prevHit = this.lastTarget;
      this.world.stepTick(input);
      if (prevHit && (input.attack || input.use)) {
        if (this.world.creative) {
          if (input.attack) {
            this.markBlockDirty(prevHit.wx, prevHit.wy, prevHit.wz);
            this.audio.play("break");
          } else {
            this.markBlockDirty(prevHit.adjX, prevHit.adjY, prevHit.adjZ);
            this.audio.play("place");
          }
        } else if (input.use) {
          const sid = this.world.hotbar[p.selectedSlot] ?? 0;
          if (sid > 0 && this.consumeSelectedBlockIfSurvival()) {
            this.world.setBlock(prevHit.adjX, prevHit.adjY, prevHit.adjZ, sid, true);
            this.markBlockDirty(prevHit.adjX, prevHit.adjY, prevHit.adjZ);
            this.audio.play("place");
          }
        }
      }
    }

    // Collect nearby dropped items
    collectNearbyItems(this.droppedItems, this.inventory, p.x, p.y, p.z, 1.8);

    // Step chunk streaming & unload distant chunks
    const stream = this.streamer.update(p.x, p.z);
    for (const k of stream.loaded) {
      const [cx, cz] = k.split(",").map(Number) as [number, number];
      this.callbacks.onChunkMeshDirty?.(cx, cz, false);
    }
    for (const k of stream.unloaded) {
      const [cx, cz] = k.split(",").map(Number) as [number, number];
      this.callbacks.onChunkUnloaded?.(cx, cz);
    }

    // Step furnace & survival vitals
    this.furnace.step();
    if (!this.world.creative) {
      stepSurvivalVitals(this.vitals, p.inWater, this.world.tick);
      if (this.vitals.dead) p.health = 0;
    }

    // Step live fluids every 5 ticks, falling blocks & TNT every tick
    if (this.world.tick % 5 === 0 && this.fluidMap.size > 0) {
      stepFluidWave(this.world.store, this.world.registry, this.fluidMap);
    }
    if (this.fallingBlocks.length > 0) {
      stepFallingBlocks(this.world.store, this.world.registry, this.fallingBlocks);
    }
    if (this.primedTnts.length > 0) {
      const destroyed = stepPrimedTnt(this.world.store, this.world.registry, this.primedTnts);
      if (destroyed > 0) {
        this.audio.play("explode");
        this.markBlockDirty(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      }
    }

    // Rebuild spatial hash grid & step mobs
    this.mobGrid.clear();
    for (const m of this.mobs) this.mobGrid.insert(m);
    const isDay = this.world.dayTime < 12000;
    const mobRes = stepMobs(
      this.mobs,
      this.projectiles,
      p.x,
      p.y,
      p.z,
      isDay,
      isDay ? 15 : 4,
      this.rng,
      this.nextProjId,
    );
    if (!this.world.creative && mobRes.playerDamage > 0) {
      const reduced = applyArmorDamageReduction(mobRes.playerDamage, this.uiState.armorPoints);
      this.vitals.health = Math.max(0, this.vitals.health - reduced);
      p.health = this.vitals.health;
      if (this.vitals.health <= 0) this.vitals.dead = true;
      this.audio.play("hurt");
    }
    if (mobRes.creeperExplosions.length > 0) {
      this.audio.play("explode");
      for (const ex of mobRes.creeperExplosions) {
        this.markBlockDirty(Math.floor(ex.x), Math.floor(ex.y), Math.floor(ex.z));
      }
    }
  }
}
