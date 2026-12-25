// 统一由图鉴维护。形态键顺序见 scripts/wolf-guard.mjs，只有披风参与变形。
import type { Object3D, SkinnedMesh } from 'three';

export class WolfMantle {
  private amount?: number;
  private phase = 0;
  private readonly weights: number[];

  private constructor(weights: number[]) {
    this.weights = weights;
  }

  static bind(group: Object3D): WolfMantle | undefined {
    const mesh = group.getObjectByName('WolfGuard_Mantle') as SkinnedMesh | undefined;
    const weights = mesh?.morphTargetInfluences;
    return weights?.length === 4 ? new WolfMantle(weights) : undefined;
  }

  // 图鉴按当前步态的绝对相位采样，拖动进度或倒放都不依赖上一帧。
  sample(phase: number, amount: number, turn = 0): void {
    const angle = phase * 2 * Math.PI;
    // 斜跑时骨盆相对上身转动，外侧靴尖更靠近披风。只加大后扬，保持波纹幅度。
    const cross = Math.min(1, Math.abs(turn) / (Math.PI / 4));
    this.weights[0] = amount * (1 + .28 * cross);
    this.weights[1] = amount * Math.sin(2 * angle);
    this.weights[2] = amount * Math.cos(2 * angle);
    this.weights[3] = amount * Math.sin(angle);
  }

  // 游戏按角色动作的实际时间推进，换向不断拍。急停时下摆稍晚于双腿落下。
  update(dt: number, running: boolean, phase: number, turn: number): void {
    this.amount ??= running ? 1 : 0;
    if (!running && this.amount === 0) return;
    this.amount = running ? Math.min(1, this.amount + dt / .075) : Math.max(0, this.amount - dt / .24);
    this.phase = running ? phase : this.phase + dt;
    this.sample(this.phase, this.amount * this.amount * (3 - 2 * this.amount), turn);
  }
}
