// 统一由图鉴维护。形态键顺序见 scripts/wolf-guard.mjs，只有披风参与变形。
import type { Object3D, SkinnedMesh } from 'three';

function smooth(start: number, end: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

// 游戏跳跃的 800 毫秒中，起跳、腾空、落地各占 100、550、150 毫秒。跨片段保持相位连续。
function jumpPhase(clip: string, phase: number): number {
  switch (clip) {
    case 'Axe_2H_JumpChop': return phase;
    case 'Jump_Start': return .125 * phase;
    case 'Jump_Loop': return .125 + .6875 * phase;
    case 'Jump_Land': return .8125 + .1875 * phase;
    default: return -1;
  }
}

export class WolfMantle {
  private amount?: number;
  private phase = 0;
  private readonly weights: number[];
  private jumping = false;
  private blend = 1;
  private readonly previous = [0, 0, 0, 0];

  private constructor(weights: number[]) {
    this.weights = weights;
  }

  static bind(group: Object3D): WolfMantle | undefined {
    const mesh = group.getObjectByName('WolfGuard_Mantle') as SkinnedMesh | undefined;
    const weights = mesh?.morphTargetInfluences;
    return weights?.length === 4 ? new WolfMantle(weights) : undefined;
  }

  private pose(lift: number, wave: number, angle: number, sway: number): void {
    this.weights[0] = lift;
    this.weights[1] = wave * Math.sin(angle);
    this.weights[2] = wave * Math.cos(angle);
    this.weights[3] = sway;
  }

  // 按动作的绝对进度采样，拖动时间轴或倒放都不依赖上一帧。
  sample(phase: number, amount: number, turn = 0, clip = ''): void {
    const jump = jumpPhase(clip, phase);
    if (jump >= 0) {
      if (clip === 'Axe_2H_JumpChop') {
        // 原动作共 50 帧。第 10 帧离地之前开始后扬，收腿时展开，27 帧命中、28 帧着地后缓落。
        const f = jump * 50;
        const lift = 1.24 * smooth(5, 17, f) * (1 - .52 * smooth(20, 32, f)) * (1 - smooth(31, 47, f));
        const angle = (f - 1) * .073 * Math.PI;
        this.pose(lift, lift * .68, angle, lift * .32 * Math.sin(angle / 2));
      } else {
        const lift = .98 * smooth(0, .21, jump) * (1 - smooth(.69, 1, jump));
        this.pose(lift, lift * .62, jump * 2 * Math.PI, 0);
      }
      return;
    }
    const angle = phase * 2 * Math.PI;
    // 斜跑时骨盆相对上身转动，外侧靴尖更靠近披风。只加大后扬，保持波纹幅度。
    const cross = Math.min(1, Math.abs(turn) / (Math.PI / 4));
    this.pose(amount * (1 + .28 * cross), amount, 2 * angle, amount * Math.sin(angle));
  }

  // 跑动起停、跳跃中断和跑跳切换都从当前布面过渡，跳跃的各段之间保持同步。
  update(dt: number, running: boolean, phase: number, turn: number, clip = ''): void {
    const jumping = jumpPhase(clip, phase) >= 0;
    if (this.jumping !== jumping) {
      this.jumping = jumping;
      this.blend = this.amount === undefined || this.weights[0] === 0 ? 1 : 0;
      for (let i = 0; i < 4; i++) this.previous[i] = this.weights[i]!;
    }
    this.amount ??= running ? 1 : 0;
    if (!running && !jumping && this.amount === 0 && this.blend === 1) return;
    this.amount = running ? Math.min(1, this.amount + dt / .075) : Math.max(0, this.amount - dt / .24);
    this.phase = running || jumping ? phase : this.phase + dt;
    this.sample(this.phase, smooth(0, 1, this.amount), turn, clip);
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / .08);
      const mix = smooth(0, 1, this.blend);
      for (let i = 0; i < 4; i++) this.weights[i] = this.previous[i]! * (1 - mix) + this.weights[i]! * mix;
    }
  }
}
