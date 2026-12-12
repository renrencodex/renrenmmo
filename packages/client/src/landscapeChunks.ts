import * as THREE from 'three';
import type { CellRect, Point } from '@mmo/shared';
import type { Scenery } from './scenery';

export const OUTER_CHUNK_SIZE = 64;

interface Chunk {
  x: number;
  z: number;
  bounds: THREE.Box3;
  scenery?: Scenery;
}

/** 优先构建镜头照到的外围区块，另预取角色周围一圈，转身时复用已加载的邻区。 */
export class LandscapeChunks {
  private readonly chunks: Chunk[] = [];

  constructor(size: number, core: CellRect | undefined, private readonly load: (x: number, z: number) => Scenery) {
    if (!core) return;
    const side = OUTER_CHUNK_SIZE;
    for (let x = 0; x < size; x += side) for (let z = 0; z < size; z += side) {
      if (x >= core.x && x + side <= core.x + core.w && z >= core.z && z + side <= core.z + core.d) continue;
      // 留出树冠、跨区块的墙和镜头移动的余量，不能只检查中心点或地面。
      const bounds = new THREE.Box3(new THREE.Vector3(x - 8, -1, z - 8), new THREE.Vector3(x + side + 8, 12, z + side + 8));
      this.chunks.push({ x: x / side, z: z / side, bounds });
    }
  }

  update(frustum: THREE.Frustum, local: Point): void {
    const x = local.x / OUTER_CHUNK_SIZE, z = local.z / OUTER_CHUNK_SIZE;
    let next: Chunk | undefined;
    let nextVisible = false;
    let nearest = Infinity;
    for (const chunk of this.chunks) {
      const dx = chunk.x + .5 - x, dz = chunk.z + .5 - z;
      const range = Math.max(Math.abs(dx), Math.abs(dz));
      const visible = frustum.intersectsBox(chunk.bounds);
      if (chunk.scenery) {
        if (!visible && range > 2.5) {
          chunk.scenery.dispose();
          chunk.scenery = undefined;
        } else chunk.scenery.update(frustum);
        continue;
      }
      if (!visible && range > 1.5) continue;
      const distance = dx * dx + dz * dz;
      if (visible !== nextVisible ? visible : distance < nearest) {
        next = chunk;
        nextVisible = visible;
        nearest = distance;
      }
    }
    // 保留每帧最多构建一个新区块的预算。
    if (next) {
      next.scenery = this.load(next.x, next.z);
      next.scenery.update(frustum);
    }
  }

  dispose(): void {
    for (const chunk of this.chunks) chunk.scenery?.dispose();
    this.chunks.length = 0;
  }
}
