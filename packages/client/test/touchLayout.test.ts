import { describe, expect, it } from 'vitest';
import {
  adjustTouchLayoutScale, defaultTouchLayout, keepTouchLayoutVisible, loadTouchLayout, resetTouchLayoutMode,
  saveTouchLayout, TOUCH_LAYOUT_KEY, TOUCH_LAYOUT_MODES, TOUCH_LAYOUT_SCALE_MAX, TOUCH_LAYOUT_SCALE_MIN,
  TOUCH_LAYOUT_SCALE_STEP, TOUCH_LAYOUT_STYLE_VARS, touchLayoutMode, updateTouchLayoutValue,
} from '../src/touchLayout';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

describe('触屏界面自定义布局', () => {
  it('默认布局在横屏包含摇杆、战斗键和底部操作栏，普通模式只有底部操作栏', () => {
    const state = defaultTouchLayout();
    expect(Object.keys(state.compact)).toEqual(['stick', 'actions', 'dock']);
    expect(TOUCH_LAYOUT_MODES.compact).toEqual(['stick', 'actions', 'dock']);
    expect(TOUCH_LAYOUT_MODES.touch).toEqual(['dock']);
    for (const group of ['stick', 'actions', 'dock'] as const) {
      expect(state.compact[group]).toEqual({ x: 0, y: 0, scale: 1 });
      expect(state.touch[group]).toEqual({ x: 0, y: 0, scale: 1 });
      expect(TOUCH_LAYOUT_STYLE_VARS[group]).toMatch(/^--touch-[\w-]+-transform$/);
    }
    expect(touchLayoutMode(true)).toBe('compact');
    expect(touchLayoutMode(false)).toBe('touch');
  });

  it('读取旧档或损坏数据时回退默认值，并限制范围', () => {
    const storage = memoryStorage({
      [TOUCH_LAYOUT_KEY]: JSON.stringify({
        compact: {
          stick: { x: 2, y: -3, scale: 9 },
          actions: { x: 'bad', y: null, scale: 0.01 },
          dock: { x: 0.25, y: -0.5, scale: 1.2 },
        },
        touch: { dock: { x: 0.4 } },
      }),
    });
    const state = loadTouchLayout(storage);
    expect(state.compact.stick).toEqual({ x: 1, y: -1, scale: TOUCH_LAYOUT_SCALE_MAX });
    expect(state.compact.actions).toEqual({ x: 0, y: 0, scale: TOUCH_LAYOUT_SCALE_MIN });
    expect(state.compact.dock).toEqual({ x: 0.25, y: -0.5, scale: 1.2 });
    expect(state.touch.dock).toEqual({ x: 0.4, y: 0, scale: 1 });

    for (const raw of ['{bad', 'null', '[]', JSON.stringify({ compact: 'bad', touch: 5 })]) {
      expect(loadTouchLayout(memoryStorage({ [TOUCH_LAYOUT_KEY]: raw }))).toEqual(defaultTouchLayout());
    }
    const blocked = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };
    expect(loadTouchLayout(blocked)).toEqual(defaultTouchLayout());
    expect(() => saveTouchLayout(defaultTouchLayout(), blocked)).not.toThrow();
  });

  it('保存并读回不同方向的布局，互不覆盖', () => {
    const storage = memoryStorage();
    let state = updateTouchLayoutValue(defaultTouchLayout(), 'compact', 'stick', { x: 0.1, y: -0.2, scale: 1.2 });
    state = updateTouchLayoutValue(state, 'touch', 'dock', { x: -0.15, y: 0.05, scale: 0.9 });
    saveTouchLayout(state, storage);
    expect(JSON.parse(storage.data.get(TOUCH_LAYOUT_KEY)!)).toEqual(state);
    expect(loadTouchLayout(storage)).toEqual(state);
  });

  it('缩放按 10% 步进并限制在 70% 到 150%', () => {
    let value = { x: 0.1, y: 0.2, scale: 1 };
    value = adjustTouchLayoutScale(value, TOUCH_LAYOUT_SCALE_STEP);
    expect(value).toEqual({ x: 0.1, y: 0.2, scale: 1.1 });
    value = adjustTouchLayoutScale({ ...value, scale: TOUCH_LAYOUT_SCALE_MAX }, TOUCH_LAYOUT_SCALE_STEP);
    expect(value.scale).toBe(TOUCH_LAYOUT_SCALE_MAX);
    value = adjustTouchLayoutScale({ ...value, scale: TOUCH_LAYOUT_SCALE_MIN }, -TOUCH_LAYOUT_SCALE_STEP);
    expect(value.scale).toBe(TOUCH_LAYOUT_SCALE_MIN);
  });

  it('恢复默认只重置当前方向，另一方向保留', () => {
    let state = updateTouchLayoutValue(defaultTouchLayout(), 'compact', 'actions', { x: 0.2, y: 0.3, scale: 1.4 });
    state = updateTouchLayoutValue(state, 'touch', 'dock', { x: -0.2, y: 0.1, scale: 0.8 });
    const compactReset = resetTouchLayoutMode(state, 'compact');
    expect(compactReset.compact).toEqual(defaultTouchLayout().compact);
    expect(compactReset.touch.dock).toEqual({ x: -0.2, y: 0.1, scale: 0.8 });
    const touchReset = resetTouchLayoutMode(state, 'touch');
    expect(touchReset.touch.dock).toEqual({ x: 0, y: 0, scale: 1 });
    expect(touchReset.compact.actions).toEqual({ x: 0.2, y: 0.3, scale: 1.4 });
  });

  it('移出视口时只修正位置到边缘，保留缩放', () => {
    const value = { x: 0.2, y: -0.1, scale: 1.2 };
    expect(keepTouchLayoutVisible(value, { left: 20, top: 30, width: 120, height: 80 }, 844, 390, 4)).toEqual(value);
    const left = keepTouchLayoutVisible(value, { left: -30, top: 10, width: 120, height: 80 }, 844, 390, 4);
    expect(left.scale).toBe(1.2);
    expect(left.x).toBeCloseTo(value.x + 34 / 844, 4);
    const bottom = keepTouchLayoutVisible(value, { left: 100, top: 340, width: 120, height: 100 }, 844, 390, 4);
    expect(bottom.y).toBeCloseTo(value.y - 54 / 390, 4);
  });

  it('放大到超过视口时保持控件覆盖整个可用区间', () => {
    const wide = { x: 0, y: 0, scale: 1.5 };
    const cover = keepTouchLayoutVisible(wide, { left: 100, top: 0, width: 500, height: 100 }, 390, 844, 4);
    expect(cover.x).toBeCloseTo(-96 / 390, 4);
    const coverOther = keepTouchLayoutVisible(wide, { left: -200, top: 0, width: 500, height: 100 }, 390, 844, 4);
    expect(coverOther.x).toBeCloseTo(86 / 390, 4);
    const inside = keepTouchLayoutVisible(wide, { left: -60, top: 0, width: 500, height: 100 }, 390, 844, 4);
    expect(inside.x).toBe(0);
  });
});