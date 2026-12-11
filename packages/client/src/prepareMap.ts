import { generateMap } from '@mmo/shared';
import type { GameMap } from '@mmo/shared';
import { terrainLayers } from './terrain';
import type { TerrainLayerData } from './terrain';

export interface PreparedMap { map: GameMap; atlas: HTMLCanvasElement | null; terrainData: TerrainLayerData }
let cached: { seed: number; promise: Promise<PreparedMap> } | null = null;

export function prepareMap(seed: number): Promise<PreparedMap> {
  if (cached?.seed === seed) return cached.promise;
  const promise = new Promise<PreparedMap>((resolve) => {
    let finished = false;
    const finish = (value: PreparedMap) => { if (!finished) { finished = true; resolve(value); } };
    const fallback = () => {
      if (finished) return;
      const map = generateMap(seed);
      finish({ map, atlas: null, terrainData: terrainLayers(map) });
    };
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
      fallback(); return;
    }
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL('./mapWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<{ map: GameMap; bitmap: ImageBitmap; terrainData: TerrainLayerData }>) => {
        worker?.terminate();
        const { map, bitmap, terrainData } = event.data;
        const atlas = document.createElement('canvas');
        atlas.width = bitmap.width; atlas.height = bitmap.height;
        const ctx = atlas.getContext('2d');
        let copied = false;
        try { if (ctx) { ctx.drawImage(bitmap, 0, 0); copied = true; } }
        catch { /* 无法复制时由小地图回退到本机绘制。 */ }
        finally { bitmap.close(); }
        finish({ map, atlas: copied ? atlas : null, terrainData });
      };
      worker.onerror = worker.onmessageerror = () => {
        worker?.terminate(); fallback();
      };
      worker.postMessage(seed);
    } catch {
      worker?.terminate(); fallback();
    }
  });
  cached = { seed, promise };
  return promise;
}
