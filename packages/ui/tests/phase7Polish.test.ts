import { describe, expect, it } from "vitest";
import { computeDistanceAttenuation, ProceduralAudioEngine } from "../src/game/audioEngine.js";
import { clampSettings, createDefaultSettings, rebindKey } from "../src/game/gameSettings.js";
import { MemoryStorageBackend } from "../src/game/worldStorage.js";

describe("Phase 7 — Persistence, Audio & Settings", () => {
  it("stores, lists, retrieves, and deletes world & replay records", async () => {
    const store = new MemoryStorageBackend();
    await store.put("w1", "world", "Survival 1", new Uint8Array([1, 2, 3]));
    await store.put("r1", "replay", "Clip 1", new Uint8Array([9, 8]));

    expect((await store.list()).length).toBe(2);
    expect((await store.list("world")).length).toBe(1);
    expect(Array.from((await store.get("w1"))!)).toEqual([1, 2, 3]);
    expect(await store.delete("w1")).toBe(true);
    expect(await store.get("w1")).toBeNull();
  });

  it("attenuates procedural audio by distance and supports mute", () => {
    expect(computeDistanceAttenuation([0, 0, 0], [0, 0, 0], 24)).toBe(1);
    expect(computeDistanceAttenuation([0, 0, 0], [12, 0, 0], 24)).toBeCloseTo(0.5);
    expect(computeDistanceAttenuation([0, 0, 0], [30, 0, 0], 24)).toBe(0);

    const audio = new ProceduralAudioEngine();
    audio.masterVolume = 0.8;
    expect(audio.play("place", [0, 0, 0], [0, 0, 0])).toBeCloseTo(0.8);
    audio.muted = true;
    expect(audio.play("place", [0, 0, 0], [0, 0, 0])).toBe(0);
  });

  it("rebinds keys and clamps render distance / FOV / volume", () => {
    const s = createDefaultSettings();
    const s2 = rebindKey(s, "jump", "KeyJ");
    expect(s2.keybinds.jump).toBe("KeyJ");
    expect(s.keybinds.jump).toBe("Space");

    const clamped = clampSettings({ ...s2, renderDistance: 6, fov: 999, masterVolume: -5 });
    expect(clamped.fov).toBe(110);
    expect(clamped.masterVolume).toBe(0);
    expect(clamped.renderDistance).toBe(6);
  });
});
