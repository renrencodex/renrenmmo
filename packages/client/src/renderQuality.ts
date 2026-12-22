import type { QualityMode } from './settings';

const WARMUP_MS = 1800;
const WINDOW_MS = 1600;
const DEFAULT_FRAME_MS = 1000 / 60;
// 60Hz 屏幕满帧约 16.7ms；超过目标帧间隔约 0.4ms（约 58 帧以下）就降档，稳定在目标帧率附近才尝试升档。
const SLOW_MARGIN_MS = 0.4;
const SLOW_WINDOWS = 3;
const FAST_MARGIN_MS = 0.2;
const FAST_WINDOWS = 5;
const UPGRADE_TRIAL_MS = 10_000;
const UPGRADE_RETRY_MS = 60_000;
const SUSPENDED_MS = 3000;
// 精细和自动档在弱显卡上仍动态缩放内部渲染分辨率，先快速兜底操作延迟，再逐级恢复；不影响阴影和特效档位。
const HIGH_SCALES = [1, 0.86, 0.74, 0.64] as const;
const RES_WARMUP_MS = 700;
const RES_WINDOW_MS = 700;
const RES_SLOW_FRAME_MS = 17.4;
const RES_FAST_FRAME_MS = 16.85;
const RES_SLOW_WINDOWS = 2;
const RES_FAST_WINDOWS = 8;
const RES_UPGRADE_TRIAL_MS = 8000;
const RES_UPGRADE_RETRY_MS = 45_000;
// 地图第一步只降低阴影和特效预算，后续才逐档降低画布分辨率。
// 电脑端最后保留 0.85 倍兜底，让很弱的集成显卡也能保住 60 帧。
const TOUCH_AUTO = [2.5, 2.5, 2, 1.5] as const;
const DESKTOP_AUTO = [2, 1.5, 1.25, 1, 0.85] as const;
const TOUCH_LAST = TOUCH_AUTO.length - 1;
const DESKTOP_LAST = DESKTOP_AUTO.length - 1;
const MAX_LEVEL = Math.max(TOUCH_LAST, DESKTOP_LAST);
const touchScreen = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// 高刷新率手机把渲染限制到刷新率的整数分之一（上限 60 帧）：120Hz → 60、90Hz → 45、144Hz → 48；
// 触屏静止时上限降到 30 帧。只跳过多余的 rAF 回调，每帧画面和分辨率不变；60Hz 屏幕和桌面端在活动时原样放行。
const MAX_TOUCH_FPS = 60;
const IDLE_TOUCH_FPS = 30;
const MIN_CAPPED_REFRESH = 65;
const REFRESH_SAMPLES = 24;
const STALE_TICK_MS = 50;

/** 按显示器实际刷新率给触屏设备限帧。跳帧时整帧都不执行，网络消息仍由各自的回调处理。 */
export class FramePacer {
  // 每帧查询 matchMedia 会反复创建查询对象，设备指针类型在会话内固定，只读一次。
  private readonly touch = touchScreen();
  private lastTick = -Infinity;
  private readonly deltas: number[] = [];
  private target = DEFAULT_FRAME_MS;
  private refresh = 60;
  private divisor = 1;
  private skip = 0;
  private idle = false;

  /** 目标帧间隔，供画质和阴影采样按实际帧率判断快慢。 */
  get frameMs(): number { return this.target; }
  get active(): boolean { return this.divisor > 1; }
  /** 是否处于触屏静止省电限帧（上限 30 帧）。 */
  get resting(): boolean { return this.idle; }

  /** 触屏设备在无移动、战斗和镜头变化时把上限降到 30 帧；任意活动立即恢复。 */
  setIdle(idle: boolean): void {
    if (!this.touch || this.idle === idle) return;
    this.idle = idle;
    this.apply();
  }

  /** 记录一次 rAF 回调，返回本帧是否执行更新与绘制。 */
  tick(now: number): boolean {
    if (!this.touch) return true;
    const gap = now - this.lastTick;
    this.lastTick = now;
    if (gap > 0 && gap <= STALE_TICK_MS) {
      this.deltas.push(gap);
      if (this.deltas.length > REFRESH_SAMPLES) this.deltas.shift();
      if (this.deltas.length === REFRESH_SAMPLES) this.measure();
    } else if (gap > STALE_TICK_MS) {
      // 切后台或长卡顿不是刷新间隔，回来后重新采样。
      this.deltas.length = 0;
    }
    if (this.divisor <= 1) return true;
    // 按回调次数整除跳帧，避免 vsync 抖动让某次时间窗偏短而多跳一帧。
    if (this.skip > 0) {
      this.skip--;
      return false;
    }
    this.skip = this.divisor - 1;
    return true;
  }

  private measure(): void {
    const sorted = [...this.deltas].sort((a, b) => a - b);
    // 先取整到整数刷新率，避免浮点误差把 120Hz 算成略高于 120 而多跳一帧。
    this.refresh = Math.round(1000 / sorted[sorted.length >> 1]!);
    this.apply();
  }

  private apply(): void {
    if (!this.touch) { this.setDivisor(1); return; }
    if (this.idle) {
      this.setDivisor(Math.max(1, Math.ceil(this.refresh / IDLE_TOUCH_FPS)));
      return;
    }
    if (this.refresh < MIN_CAPPED_REFRESH) { this.setDivisor(1); return; }
    this.setDivisor(Math.max(1, Math.ceil(this.refresh / MAX_TOUCH_FPS)));
  }

  private setDivisor(divisor: number): void {
    if (divisor !== this.divisor) this.skip = 0;
    this.divisor = divisor;
    this.target = divisor > 1 ? (1000 * divisor) / this.refresh : DEFAULT_FRAME_MS;
  }

  /** 暂停（切后台或锁屏）后重置计时，恢复时立即允许第一帧并重新估算刷新率。 */
  reset(): void {
    this.lastTick = -Infinity;
    this.skip = 0;
    this.deltas.length = 0;
    this.idle = false;
    this.apply();
  }
}

/** 地图和人物预览各自采样。恢复的帧率要求更高、等待更久，避免反复升降。 */
export class RenderQuality {
  private last = -Infinity;
  private started = 0;
  private windowStart = 0;
  private frames = 0;
  private slow = 0;
  private fast = 0;
  private level = 0;
  private upgradedAt = -Infinity;
  private readonly retryAfter = Array.from({ length: MAX_LEVEL + 1 }, () => 0);
  private mode: QualityMode = 'auto';
  private initialLevel = 0;
  private resolution = 0;
  private resLast = -Infinity;
  private resStarted = 0;
  private resWindowStart = 0;
  private resFrames = 0;
  private resSlow = 0;
  private resFast = 0;
  private resUpgradedAt = -Infinity;
  private resRetryAfter = 0;

  private get lastLevel(): number {
    return touchScreen() ? TOUCH_LAST : DESKTOP_LAST;
  }

  constructor(private readonly target: 'scene' | 'preview' = 'scene') {}

  get lowDetail(): boolean {
    return this.level > 0;
  }

  /** 手动选择的超清档：使用设备原始像素比、4K 阴影图和更多同屏精细角色。 */
  get ultra(): boolean {
    return this.mode === 'ultra';
  }

  pixelRatio(dpr: number): number {
    if (this.mode === 'ultra') return this.target === 'preview' ? Math.max(1.5, Math.min(dpr, 4)) : Math.min(dpr, 4);
    if (touchScreen()) return Math.min(dpr, this.mode === 'high' ? 3 : TOUCH_AUTO[this.level]);
    if (this.target === 'preview') {
      return this.lowDetail ? Math.min(dpr, 1.25) : Math.max(1.5, Math.min(dpr, 2));
    }
    if (this.mode === 'low') return Math.min(dpr, 1);
    const scale = this.mode === 'high' || this.mode === 'auto' ? HIGH_SCALES[this.resolution]! : 1;
    return Math.min(dpr, DESKTOP_AUTO[this.level]) * scale;
  }

  /** 触屏自动档先控制贴图显存；仍然可以在设置中主动选择精细或超清。 */
  detailedSurfaces(touch = touchScreen()): boolean {
    return !this.lowDetail && (!touch || this.mode === 'high' || this.mode === 'ultra');
  }

  /** 仅切换模式时重置采样，调整音量等设置不能重置自动档。 */
  setMode(mode: QualityMode): boolean {
    if (this.mode === mode) return false;
    this.mode = mode;
    this.last = -Infinity;
    this.retryAfter.fill(0);
    this.level = mode === 'low' ? this.lastLevel : mode === 'auto' ? (this.initialLevel ?? 0) : 0;
    this.resolution = 0;
    this.resLast = -Infinity;
    this.resStarted = this.resWindowStart = 0;
    this.resFrames = this.resSlow = this.resFast = 0;
    this.resUpgradedAt = -Infinity;
    this.resRetryAfter = 0;
    return true;
  }

  /**
   * 精细和自动档的分辨率兜底：帧耗时连续偏高时降低内部像素比，恢复稳定后再逐级升回。
   * 只缩放画布分辨率，不改变阴影、贴图与特效档位；超清、流畅、预览和触屏不参与。
   */
  updateResolution(now: number, visible: boolean): boolean {
    if ((this.mode !== 'high' && this.mode !== 'auto') || this.target === 'preview' || touchScreen()) return false;
    const gap = now - this.resLast;
    this.resLast = visible ? now : -Infinity;
    // 被遮挡或切到后台时 rAF 会被降频到 1 秒一帧，这不能算作慢帧，否则会误降分辨率。
    if (!visible || gap > 250) {
      this.resStarted = this.resWindowStart = now;
      this.resFrames = this.resSlow = this.resFast = 0;
      this.resUpgradedAt = -Infinity;
      return false;
    }
    if (now - this.resStarted < RES_WARMUP_MS) {
      this.resWindowStart = now;
      return false;
    }
    this.resFrames++;
    const elapsed = now - this.resWindowStart;
    if (elapsed < RES_WINDOW_MS) return false;
    const average = elapsed / this.resFrames;
    this.resSlow = this.resolution < HIGH_SCALES.length - 1 && average > RES_SLOW_FRAME_MS ? this.resSlow + 1 : 0;
    this.resFast = this.resolution > 0 && average < RES_FAST_FRAME_MS ? this.resFast + 1 : 0;
    this.resFrames = 0;
    this.resWindowStart = now;
    if (this.resSlow < RES_SLOW_WINDOWS && this.resFast < RES_FAST_WINDOWS) return false;
    const step = this.resSlow >= RES_SLOW_WINDOWS ? 1 : -1;
    this.resSlow = this.resFast = 0;
    if (step < 0) {
      if (now < this.resRetryAfter) return false;
      this.resUpgradedAt = now;
    } else {
      if (now - this.resUpgradedAt < RES_UPGRADE_TRIAL_MS) this.resRetryAfter = now + RES_UPGRADE_RETRY_MS;
      this.resUpgradedAt = -Infinity;
    }
    this.resolution = Math.max(0, Math.min(HIGH_SCALES.length - 1, this.resolution + step));
    return true;
  }

  /** 集成显卡在自动档从第一档起步（只降阴影与特效），避免开局卡顿，之后照常升档。 */
  beginAuto(level: number): void {
    this.initialLevel = Math.max(0, Math.min(this.lastLevel, level));
    if (this.mode === 'auto') this.level = this.initialLevel;
  }

  private nextLevel(direction: 1 | -1): number {
    if (!touchScreen() && this.target === 'preview') return direction > 0 ? DESKTOP_LAST : 0;
    const dpr = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
      ? window.devicePixelRatio : typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
    const caps = touchScreen() ? TOUCH_AUTO : DESKTOP_AUTO;
    const current = Math.min(dpr, caps[this.level]);
    for (let next = this.level + direction; next >= 0 && next <= this.lastLevel; next += direction) {
      const ratio = Math.min(dpr, caps[next]);
      // 触屏预览已用轻量灯光。恢复到设备可用的最高分辨率时直接回到初始档。
      if (this.target === 'preview' && next > 0 && ratio === Math.min(dpr, caps[0])) continue;
      const effectsChanged = this.target === 'scene' && (next === 0 || this.level === 0);
      if (!effectsChanged && current === ratio) continue;
      return next;
    }
    return this.level;
  }

  /** 仅在预算发生变化时通知渲染器。frameMs 是目标帧间隔，高刷新率限帧后按新的帧预算判断快慢。 */
  update(now: number, visible: boolean, frameMs = DEFAULT_FRAME_MS): boolean {
    if (this.mode !== 'auto') return false;
    const gap = now - this.last;
    this.last = visible ? now : -Infinity;
    if (!visible || gap > SUSPENDED_MS) {
      this.started = this.windowStart = now;
      this.frames = this.slow = this.fast = 0;
      this.upgradedAt = -Infinity;
      return false;
    }
    if (now - this.started < WARMUP_MS) {
      this.windowStart = now;
      return false;
    }
    this.frames++;
    const elapsed = now - this.windowStart;
    if (elapsed < WINDOW_MS) return false;
    const average = elapsed / this.frames;
    this.slow = this.level < this.lastLevel && average > frameMs + SLOW_MARGIN_MS ? this.slow + 1 : 0;
    this.fast = this.level > 0 && average < frameMs + FAST_MARGIN_MS ? this.fast + 1 : 0;
    this.frames = 0;
    this.windowStart = now;
    if (this.slow < SLOW_WINDOWS && this.fast < FAST_WINDOWS) return false;
    const next = this.nextLevel(this.slow >= SLOW_WINDOWS ? 1 : -1);
    this.slow = this.fast = 0;
    if (next === this.level) return false;
    if (next < this.level) {
      if (now < this.retryAfter[next]) return false;
      this.upgradedAt = now;
    } else {
      // 降档后帧率变好不代表能承受上一档。短时间内退回时，只延后重试刚才的档位。
      if (now - this.upgradedAt < UPGRADE_TRIAL_MS) this.retryAfter[this.level] = now + UPGRADE_RETRY_MS;
      this.upgradedAt = -Infinity;
    }
    this.level = next;
    return true;
  }
}

// 60Hz 屏幕满帧约 16.7ms；移动时若平均帧耗时超过目标约 1.5ms（约 55 帧以下）就回退阴影刷新频率。
const SHADOW_SLOW_MARGIN_MS = 1.5;
const SHADOW_FAST_MARGIN_MS = 0.2;
const SHADOW_RETRY_MS = 8000;
const SHADOW_RETRY_MAX_MS = 120_000;
const SHADOW_RETRY_HOLD_MS = 5000;

/**
 * 移动或附近有动作时，阴影从静止的 10 Hz 提升到 30 Hz；如果帧耗时持续偏高，
 * 回退到 10 Hz 保住操作流畅度，等帧率稳定后再按退避间隔重试 30 Hz。
 * 后台节流和偶发尖峰不参与判定。
 */
export class ShadowPacing {
  private average = 16.7;
  private fast = true;
  private fastSince = -Infinity;
  private retryAt = 0;
  private retryDelay = SHADOW_RETRY_MS;
  get active(): boolean { return this.fast; }
  sample(now: number, frameMs: number, visible: boolean, targetMs = DEFAULT_FRAME_MS): void {
    if (!visible || !(frameMs > 0) || frameMs > 250) return;
    this.average += (Math.min(80, frameMs) - this.average) * 0.08;
    if (this.fast) {
      if (this.average >= targetMs + SHADOW_SLOW_MARGIN_MS) {
        this.fast = false;
        this.retryDelay = now - this.fastSince > SHADOW_RETRY_HOLD_MS
          ? SHADOW_RETRY_MS : Math.min(SHADOW_RETRY_MAX_MS, this.retryDelay * 2);
        this.retryAt = now + this.retryDelay;
      }
    } else if (now >= this.retryAt && this.average <= targetMs + SHADOW_FAST_MARGIN_MS) {
      this.fast = true;
      this.fastSince = now;
    }
  }
}
