import type { Object3D } from 'three';

/**
 * 把不会再移动的物体及其子树固定在当前变换：计算一次局部矩阵后关闭自动更新，
 * 每帧的场景遍历只检查标记，不再合成矩阵或向下强制更新世界矩阵。
 */
export function freezeTransforms(object: Object3D): void {
  object.updateMatrix();
  object.matrixAutoUpdate = false;
  for (const child of object.children) freezeTransforms(child);
}
