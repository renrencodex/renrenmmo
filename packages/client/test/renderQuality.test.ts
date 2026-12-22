import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Game } from '../src/game';
import { FramePacer, RenderQuality, ShadowPacing } from '../src/renderQuality';

function play(quality: RenderQuality, start: number, duration: number, step: number): number {
  let changes = 0;
  for (let at = start; at < start + duration; at += step) if (quality.update(at, true)) changes++;
  return changes;
}

function touchDevice(dpr: number) {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('window', { devicePixelRatio: dpr });
  onTestFinished(() => { vi.unstubAllGlobals(); });
}

describe('RenderQuality', () => {
  it.each([2, 3])('触屏像素比 %i 切换自动和精细同步贴图，只有分辨率变化才重设画布', dpr => {
    touchDevice(dpr);
    const quality = new RenderQuality(), setSurfaceDetail = vi.fn(), setReducedDetail = vi.fn();
    let ratio = quality.pixelRatio(dpr);
    const setPixelRatio = vi.fn((value: number) => { ratio = value; });
    const game: Game = Object.assign(Object.create(Game.prototype), {
      quality, renderer: { setPixelRatio, getPixelRatio: () => ratio }, remotes: new Map(),
      world: { setReducedDetail, setSurfaceDetail },
    });
    game.setQuality('auto');
    expect(setSurfaceDetail).not.toHaveBeenCalled();
    game.setQuality('high');
    game.setQuality('high');
    game.setQuality('auto');
    expect(setSurfaceDetail.mock.calls).toEqual([[true], [false]]);
    expect(setPixelRatio.mock.calls).toEqual(dpr === 2 ? [] : [[3], [2.5]]);
    expect(setReducedDetail).not.toHaveBeenCalled();
    setPixelRatio.mockClear();
    game.setQuality('low');
    game.setQuality('low');
    expect(setPixelRatio.mock.calls).toEqual([[1.5]]);
    expect(setReducedDetail).toHaveBeenCalledWith(true);
    game.setQuality('auto');
    expect(setPixelRatio).toHaveBeenLastCalledWith(Math.min(dpr, 2.5));
    expect(setReducedDetail).toHaveBeenLastCalledWith(false);
    expect(setSurfaceDetail).toHaveBeenLastCalledWith(false);
  });

  it.each(['scene', 'preview'] as const)('触屏 %s 固定档不超过设备像素比，慢帧不会覆盖手动选择', target => {
    touchDevice(4);
    const quality = new RenderQuality(target);
    expect(quality.pixelRatio(4)).toBe(2.5);
    quality.setMode('high');
    expect(quality.pixelRatio(4)).toBe(3);
    expect(quality.pixelRatio(2.75)).toBe(2.75);
    expect(play(quality, 0, 20000, 50)).toBe(0);
    quality.setMode('low');
    expect(quality.pixelRatio(4)).toBe(1.5);
    expect(quality.pixelRatio(1)).toBe(1);
    expect(play(quality, 20000, 30000, 16)).toBe(0);
  });

  it.each([
    [3, [2.5, 2, 1.5], [2, 2.5, 2.5]],
    [2, [2, 1.5], [2, 2]],
    [1, [1], [1]],
  ] as const)('触屏像素比 %i 先减特效再降分辨率，稳定后逐档恢复，最后恢复特效', (dpr, down, up) => {
    touchDevice(dpr);
    const quality = new RenderQuality();
    const changes: number[] = [];
    for (let at = 0; at < 22000; at += 50) {
      if (quality.update(at, true)) {
        expect(quality.lowDetail).toBe(true);
        changes.push(quality.pixelRatio(dpr));
      }
    }
    expect(changes).toEqual(down);
    expect(quality.setMode('auto')).toBe(false);
    expect(play(quality, 22000, 10000, 32)).toBe(0);
    expect(play(quality, 32000, 4800, 16)).toBe(0);
    expect(quality.update(36800, false)).toBe(false);
    expect(play(quality, 37000, 8000, 16)).toBe(0);
    const restored: number[] = [];
    for (let at = 45000; at < 75000; at += 16) {
      if (quality.update(at, true)) {
        restored.push(quality.pixelRatio(dpr));
        expect(quality.lowDetail).toBe(restored.length < up.length);
      }
    }
    expect(restored).toEqual(up);
  });

  it.each([1, 1.5, 1.75, 2])('触屏预览在 %i 倍屏上跳过无效档位，恢复到初始状态', dpr => {
    touchDevice(dpr);
    const quality = new RenderQuality('preview');
    const steps = dpr > 1.5 ? 1 : 0;
    expect(play(quality, 0, 16000, 50)).toBe(steps);
    expect(quality.pixelRatio(dpr)).toBe(Math.min(1.5, dpr));
    expect(play(quality, 16000, 24000, 16)).toBe(steps);
    expect(quality.pixelRatio(dpr)).toBe(dpr);
    expect(quality.lowDetail).toBe(false);
  });

  it.each(['scene', 'preview'] as const)('触屏 %s 升档后马上变慢，暂缓重试该档，之后仍可恢复', target => {
    touchDevice(3);
    const quality = new RenderQuality(target);
    const changes: number[] = [];
    let at = 0;
    // 模拟只有最低分辨率能稳定保持快帧的设备。
    while (at < 80000) {
      const step = quality.pixelRatio(3) === 1.5 ? 16 : 40;
      if (quality.update(at, true)) changes.push(quality.pixelRatio(3));
      at += step;
    }
    expect(changes).toEqual(target === 'scene' ? [2.5, 2, 1.5, 2, 1.5] : [2, 1.5, 2, 1.5]);
    play(quality, at, 40000, 16);
    expect(quality.pixelRatio(3)).toBe(2.5);
    expect(quality.lowDetail).toBe(false);
  });

  it('升档失败只暂停该档，不影响更低档之间的恢复或手动切换', () => {
    touchDevice(3);
    const quality = new RenderQuality();
    expect(play(quality, 0, 9000, 50)).toBe(1);
    expect(play(quality, 9000, 10000, 16)).toBe(1);
    expect(play(quality, 19000, 17000, 50)).toBe(3);
    expect(play(quality, 36000, 27000, 16)).toBe(2);
    expect(quality.lowDetail).toBe(true);
    expect(quality.pixelRatio(3)).toBe(2.5);
    quality.setMode('high');
    expect(quality.pixelRatio(3)).toBe(3);
    quality.setMode('auto');
    expect(play(quality, 63000, 9000, 50)).toBe(1);
    expect(play(quality, 72000, 10000, 16)).toBe(1);
    expect(quality.lowDetail).toBe(false);
  });

  it('触摸设备自动档节省贴图显存，手动精细可开启，自动慢帧降档会关闭', () => {
    const quality = new RenderQuality();
    expect(quality.detailedSurfaces(true)).toBe(false);
    expect(quality.detailedSurfaces(false)).toBe(true);
    quality.setMode('high');
    expect(quality.detailedSurfaces(true)).toBe(true);
    quality.setMode('low');
    expect(quality.detailedSurfaces(false)).toBe(false);
    quality.setMode('auto');
    play(quality, 0, 12000, 65);
    expect(quality.detailedSurfaces(false)).toBe(false);
  });

  it('稳定帧率下保持全画质', () => {
    expect(play(new RenderQuality(), 0, 12000, 16)).toBe(0);
  });

  it('电脑保留原分辨率上限，持续慢帧先降阴影特效，再按 1.5、1.25、1 倍逐档降分辨率并逐档恢复', () => {
    vi.stubGlobal('window', { devicePixelRatio: 3 });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const quality = new RenderQuality();
    expect(quality.pixelRatio(3)).toBe(2);
    expect(play(quality, 0, 3600, 65)).toBe(0);
    const down: number[] = [];
    for (let at = 3600; at < 17000; at += 65) if (quality.update(at, true)) down.push(quality.pixelRatio(3));
    expect(down).toEqual([1.5, 1.25, 1]);
    expect(quality.lowDetail).toBe(true);
    expect(quality.detailedSurfaces(false)).toBe(false);
    const up: number[] = [];
    for (let at = 17000; at < 52000; at += 16) if (quality.update(at, true)) up.push(quality.pixelRatio(3));
    expect(up).toEqual([1.25, 1.5, 2]);
    expect(quality.lowDetail).toBe(false);
    expect(quality.detailedSurfaces(false)).toBe(true);
  });

  it('集成显卡自动档从只降阴影特效的一档起步，强机仍从精细起步', () => {
    vi.stubGlobal('window', { devicePixelRatio: 2 });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const weak = new RenderQuality();
    weak.beginAuto(1);
    expect(weak.lowDetail).toBe(true);
    expect(weak.pixelRatio(2)).toBe(1.5);
    weak.setMode('high');
    expect(weak.pixelRatio(2)).toBe(2);
    weak.setMode('auto');
    expect(weak.lowDetail).toBe(true);
    expect(weak.pixelRatio(2)).toBe(1.5);
    const strong = new RenderQuality();
    expect(strong.lowDetail).toBe(false);
    expect(strong.pixelRatio(2)).toBe(2);
  });

  it('电脑自动档避免反复加载增强贴图，稳定运行后遇到新负载仍正常恢复', () => {
    vi.stubGlobal('window', { devicePixelRatio: 3 });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const quality = new RenderQuality();
    expect(play(quality, 0, 9000, 50)).toBe(1);
    expect(quality.detailedSurfaces(false)).toBe(false);
    expect(play(quality, 9000, 10000, 16)).toBe(1);
    expect(quality.lowDetail).toBe(false);
    expect(quality.detailedSurfaces(false)).toBe(true);
    // 刚恢复精细又降档：60 秒重试等待内不会反复升回精细，避免增强贴图反复加载。
    expect(play(quality, 19000, 5000, 50)).toBeGreaterThanOrEqual(1);
    expect(quality.lowDetail).toBe(true);
    expect(play(quality, 24000, 60000, 16)).toBeGreaterThanOrEqual(0);
    expect(quality.lowDetail).toBe(true);
    // 等待结束后仍能回到精细并重新启用增强贴图。
    expect(play(quality, 84000, 30000, 16)).toBeGreaterThanOrEqual(1);
    expect(quality.lowDetail).toBe(false);
    expect(quality.detailedSurfaces(false)).toBe(true);
  });

  it('后台暂停会清掉此前正在累计的慢帧', () => {
    const quality = new RenderQuality();
    expect(play(quality, 0, 4900, 70)).toBe(0);
    expect(quality.update(4900, false)).toBe(false);
    expect(play(quality, 12900, 3200, 70)).toBe(0);
    expect(play(quality, 16100, 4900, 70)).toBe(1);
  });

  it('超清档使用设备原始像素比（最高 4 倍），开启增强贴图且不会被慢帧自动降档', () => {
    touchDevice(4);
    const quality = new RenderQuality();
    quality.setMode('ultra');
    expect(quality.lowDetail).toBe(false);
    expect(quality.ultra).toBe(true);
    expect(quality.detailedSurfaces(true)).toBe(true);
    expect(quality.pixelRatio(4)).toBe(4);
    expect(quality.pixelRatio(3)).toBe(3);
    expect(play(quality, 0, 30000, 65)).toBe(0);
    expect(quality.pixelRatio(4)).toBe(4);
    quality.setMode('high');
    expect(quality.ultra).toBe(false);
    expect(quality.pixelRatio(4)).toBe(3);
    const preview = new RenderQuality('preview');
    preview.setMode('ultra');
    expect(preview.pixelRatio(4)).toBe(4);
    expect(preview.pixelRatio(1)).toBe(1.5);
  });

  it('电脑超清档突破两倍像素比上限，自动和精细档保持原上限', () => {
    const quality = new RenderQuality();
    expect(quality.pixelRatio(3)).toBe(2);
    quality.setMode('ultra');
    expect(quality.pixelRatio(3)).toBe(3);
    expect(quality.pixelRatio(4)).toBe(4);
    expect(quality.detailedSurfaces(false)).toBe(true);
    expect(quality.lowDetail).toBe(false);
  });

  it('可从自动降档恢复精细，固定档位不会被慢帧覆盖', () => {
    const quality = new RenderQuality();
    expect(play(quality, 0, 12000, 65)).toBe(2);
    expect(quality.lowDetail).toBe(true);
    expect(quality.setMode('high')).toBe(true);
    expect(play(quality, 12000, 12000, 65)).toBe(0);
    expect(quality.lowDetail).toBe(false);
    expect(quality.setMode('low')).toBe(true);
    expect(quality.lowDetail).toBe(true);
    expect(quality.setMode('auto')).toBe(true);
    expect(quality.lowDetail).toBe(false);
    expect(play(quality, 24000, 3000, 65)).toBe(0);
    expect(play(quality, 27000, 9000, 65)).toBe(2);
    expect(quality.setMode('auto')).toBe(false);
    expect(quality.lowDetail).toBe(true);
  });

  it('电脑精细档慢帧时只降低内部像素比兜底，稳定后升回，后台降频不误判', () => {
    vi.stubGlobal('window', { devicePixelRatio: 2 });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const quality = new RenderQuality();
    quality.setMode('high');
    expect(quality.pixelRatio(2)).toBe(2);
    const down: number[] = [];
    for (let at = 0; at < 12000; at += 20) if (quality.updateResolution(at, true)) down.push(Number(quality.pixelRatio(2).toFixed(2)));
    expect(down).toEqual([1.72, 1.48, 1.28]);
    expect(quality.lowDetail).toBe(false);
    expect(quality.detailedSurfaces(false)).toBe(true);
    const held = quality.pixelRatio(2);
    for (let at = 12000; at < 20000; at += 1000) expect(quality.updateResolution(at, true)).toBe(false);
    expect(quality.pixelRatio(2)).toBe(held);
    const up: number[] = [];
    for (let at = 20000; at < 60000; at += 16) if (quality.updateResolution(at, true)) up.push(Number(quality.pixelRatio(2).toFixed(2)));
    expect(up).toEqual([1.48, 1.72, 2]);
    quality.setMode('auto');
    expect(quality.pixelRatio(2)).toBe(2);
    for (let at = 60000; at < 70000; at += 20) quality.updateResolution(at, true);
    expect(quality.pixelRatio(2)).toBe(1.28);
  });

  it.each([
    [120, 60], [90, 45], [144, 48], [60, 60],
  ] as const)('触屏 %i Hz 屏幕按刷新率整数分之一限帧，稳定在约 %i 帧', (hz, fps) => {
    touchDevice(3);
    const pacer = new FramePacer();
    const step = 1000 / hz;
    const renders: number[] = [];
    for (let i = 1; i <= 360; i++) if (pacer.tick(i * step)) renders.push(i * step);
    // 前 24 次回调用于采样刷新率，之后进入稳定限帧。
    const steady = renders.filter(at => at > 500);
    const gaps = steady.slice(1).map((at, i) => at - steady[i]!);
    const average = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    expect(1000 / average).toBeCloseTo(fps, 0);
    expect(pacer.active).toBe(hz > 60);
    expect(pacer.frameMs).toBeCloseTo(1000 / fps, 1);
    // 每帧画面都完整执行，只是跳过了多余的 rAF 回调。
    expect(gaps.every(gap => gap > 1000 / fps * 0.9)).toBe(true);
  });

  it('桌面端高刷新率屏幕不限帧', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const pacer = new FramePacer();
    let renders = 0;
    for (let i = 1; i <= 120; i++) if (pacer.tick(i * 1000 / 144)) renders++;
    expect(renders).toBe(120);
    expect(pacer.active).toBe(false);
    expect(pacer.frameMs).toBeCloseTo(1000 / 60, 1);
  });

  it('切后台后重置帧步调，恢复第一帧立即执行，长间隔不参与刷新率估算', () => {
    touchDevice(3);
    const pacer = new FramePacer();
    for (let i = 1; i <= 60; i++) pacer.tick(i * 1000 / 120);
    expect(pacer.active).toBe(true);
    pacer.reset();
    expect(pacer.tick(10016.7)).toBe(true);
    let renders = 0;
    for (let i = 1; i <= 120; i++) if (pacer.tick(10016.7 + i * 1000 / 120)) renders++;
    expect(pacer.active).toBe(true);
    expect(renders).toBeGreaterThan(40);
    expect(renders).toBeLessThan(80);
  });

  it('高刷新率限帧后按目标帧间隔判断快慢，不会把 45 帧误判成慢帧', () => {
    touchDevice(3);
    const step = 1000 / 45;
    const run = (quality: RenderQuality, frameMs: number) => {
      let changes = 0;
      for (let at = 0; at < 22000; at += step) if (quality.update(at, true, frameMs)) changes++;
      return changes;
    };
    const quality = new RenderQuality();
    expect(run(quality, step)).toBe(0);
    expect(quality.lowDetail).toBe(false);
    // 同样的帧间隔在 60 帧预算下仍会被视为慢帧。
    expect(run(new RenderQuality(), 1000 / 60)).toBeGreaterThan(0);
  });

  it('高刷新率限帧后的帧间隔不触发阴影回退，超过目标间隔才回退', () => {
    const target = 1000 / 45;
    const pacing = new ShadowPacing();
    let at = 0;
    for (let i = 0; i < 120; i++) pacing.sample(at += target, target, true, target);
    expect(pacing.active).toBe(true);
    for (let i = 0; i < 60; i++) pacing.sample(at += target + 4, target + 4, true, target);
    expect(pacing.active).toBe(false);
  });

  it.each([
    [60, 30], [90, 30], [120, 30], [144, 28.8],
  ] as const)('触屏 %i Hz 静止省电把上限降到 30 帧附近（约 %s 帧）', (hz, fps) => {
    touchDevice(3);
    const pacer = new FramePacer();
    const step = 1000 / hz;
    // 先采样刷新率，再进入静止省电。
    for (let i = 1; i <= 40; i++) pacer.tick(i * step);
    pacer.setIdle(true);
    expect(pacer.resting).toBe(true);
    const start = 40 * step;
    const renders: number[] = [];
    for (let i = 1; i <= 240; i++) if (pacer.tick(start + i * step)) renders.push(start + i * step);
    const gaps = renders.slice(1).map((at, i) => at - renders[i]!);
    const average = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    expect(1000 / average).toBeCloseTo(fps, 0);
    expect(pacer.frameMs).toBeCloseTo(1000 / fps, 1);
    expect(pacer.active).toBe(true);
  });

  it('静止省电后任意活动立即恢复 60 帧，重置后回到活动状态', () => {
    touchDevice(3);
    const pacer = new FramePacer();
    const step = 1000 / 120;
    for (let i = 1; i <= 40; i++) pacer.tick(i * step);
    pacer.setIdle(true);
    for (let i = 1; i <= 40; i++) pacer.tick(40 * step + i * step);
    pacer.setIdle(false);
    expect(pacer.resting).toBe(false);
    const start = 80 * step;
    let renders = 0;
    for (let i = 1; i <= 40; i++) if (pacer.tick(start + i * step)) renders++;
    expect(renders).toBeGreaterThanOrEqual(19);
    expect(pacer.frameMs).toBeCloseTo(1000 / 60, 1);
    pacer.setIdle(true);
    pacer.reset();
    expect(pacer.resting).toBe(false);
    expect(pacer.frameMs).toBeCloseTo(1000 / 60, 1);
  });

  it('桌面端不受静止省电影响', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const pacer = new FramePacer();
    pacer.setIdle(true);
    expect(pacer.resting).toBe(false);
    let renders = 0;
    for (let i = 1; i <= 60; i++) if (pacer.tick(i * 1000 / 60)) renders++;
    expect(renders).toBe(60);
    expect(pacer.frameMs).toBeCloseTo(1000 / 60, 1);
  });

  it('移动时慢帧把阴影刷新从 30 Hz 回退到 10 Hz，稳定后延迟重试，后台节流不参与判定', () => {
    const pacing = new ShadowPacing();
    let at = 0;
    for (let i = 0; i < 60; i++) pacing.sample(at += 16.7, 16.7, true);
    expect(pacing.active).toBe(true);
    // 后台被节流到每秒一帧，不能当作慢帧。
    for (let i = 0; i < 20; i++) pacing.sample(at += 1000, 1000, true);
    expect(pacing.active).toBe(true);
    // 持续约 20ms 的帧会把平均帧耗时推过阈值并回退。
    for (let i = 0; i < 40; i++) pacing.sample(at += 20, 20, true);
    expect(pacing.active).toBe(false);
    // 刚回退时即使帧率恢复，也要等退避时间结束再重试 30 Hz。
    for (let i = 0; i < 60; i++) pacing.sample(at += 16.7, 16.7, true);
    expect(pacing.active).toBe(false);
    const retryAt = at + 8000;
    while (at < retryAt + 100) pacing.sample(at += 16.7, 16.7, true);
    expect(pacing.active).toBe(true);
    // 重试后很快又变慢，下一次退避时间加倍。
    for (let i = 0; i < 20; i++) pacing.sample(at += 25, 25, true);
    expect(pacing.active).toBe(false);
    const early = at + 9000;
    while (at < early) pacing.sample(at += 16.7, 16.7, true);
    expect(pacing.active).toBe(false);
  });
});
