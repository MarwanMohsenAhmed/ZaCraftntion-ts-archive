// packages/ui/src/game/meshWorker.ts
// Dedicated Web Worker running stateless meshSection() with transferable buffers.

import { createDefaultBlockRegistry, type SectionMeshInput } from "@minecraft-animation-engine/core";
import { meshSection } from "@minecraft-animation-engine/renderer-three";

interface MeshWorkerRequest {
  readonly input: SectionMeshInput;
  readonly palette: string[];
}

const workerRegistry = createDefaultBlockRegistry();

self.onmessage = (ev: MessageEvent<MeshWorkerRequest>) => {
  const { input, palette } = ev.data;
  for (let i = 1; i < palette.length; i++) {
    const key = palette[i];
    if (key) workerRegistry.getStateIdByKey(key);
  }
  const output = meshSection(input, workerRegistry);
  (self as unknown as Worker).postMessage(
    {
      cx: output.cx,
      cz: output.cz,
      sy: output.sy,
      meshVersion: output.meshVersion,
      layers: output.layers,
    },
    output.transferables,
  );
};
