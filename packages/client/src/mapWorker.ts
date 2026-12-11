import { generateMap, Terrain, villagePositions, SAFE_ZONE_RADIUS } from '@mmo/shared';
import { terrainLayers } from './terrain';

const colors: Record<number, string> = {
  [Terrain.Grass]: '#596744', [Terrain.Forest]: '#3d5641', [Terrain.Meadow]: '#7f874e',
  [Terrain.Village]: '#857753', [Terrain.Stone]: '#77796b', [Terrain.Bank]: '#a19260',
  [Terrain.Water]: '#386f80', [Terrain.Road]: '#b39563', [Terrain.Bridge]: '#d1ab6d',
};
const obstacleColors = { tree: '#263c2d', rock: '#8a8a75', wall: '#bbb5a2',
  house: '#b28161', fence: '#554332', stall: '#a87353' } as const;
const worker = self as unknown as { postMessage: (message: unknown, transfer: Transferable[]) => void };

self.addEventListener('message', (event: MessageEvent<number>) => {
  const map = generateMap(event.data);
  const terrainData = terrainLayers(map);
  const canvas = new OffscreenCanvas(map.size, map.size);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法绘制世界地图');
  for (let z = 0; z < map.size; z++) for (let x = 0; x < map.size;) {
    const surface = map.terrain[z * map.size + x];
    let end = x + 1;
    while (end < map.size && map.terrain[z * map.size + end] === surface) end++;
    ctx.fillStyle = colors[surface]; ctx.fillRect(x, z, end - x, 1); x = end;
  }
  for (const obstacle of map.obstacles) {
    ctx.fillStyle = obstacleColors[obstacle.kind];
    ctx.fillRect(obstacle.x, obstacle.z, obstacle.w, obstacle.d);
  }
  for (const village of villagePositions(map.size)) {
    ctx.beginPath(); ctx.arc(village.x, village.z, SAFE_ZONE_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = '#62cfa32c'; ctx.strokeStyle = '#9cdac69e'; ctx.lineWidth = .55;
    ctx.fill(); ctx.stroke();
  }
  for (const landmark of map.landmarks) {
    ctx.beginPath(); ctx.arc(landmark.x, landmark.z, 1.12, 0, Math.PI * 2);
    ctx.fillStyle = '#eddbb2'; ctx.strokeStyle = '#3a3024'; ctx.lineWidth = .45;
    ctx.fill(); ctx.stroke();
  }
  const bitmap = canvas.transferToImageBitmap();
  worker.postMessage({ map, bitmap, terrainData }, [map.blocked.buffer, map.terrain.buffer,
    map.expansion!.riverCenters.buffer, terrainData.layers.buffer, terrainData.tint.buffer, bitmap]);
});
