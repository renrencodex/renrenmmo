export type TouchLayoutGroupId = 'stick' | 'actions' | 'dock';
export type TouchLayoutMode = 'compact' | 'touch';

export interface TouchLayoutValue {
  /** 相对视口宽度的位移比例，1 表示一整屏宽。 */
  x: number;
  /** 相对视口高度的位移比例，1 表示一整屏高。 */
  y: number;
  scale: number;
}

export type TouchLayoutGroupValues = Record<TouchLayoutGroupId, TouchLayoutValue>;
export type TouchLayoutState = Record<TouchLayoutMode, TouchLayoutGroupValues>;

export const TOUCH_LAYOUT_KEY = 'mmo25d.touchLayout.v1';
export const TOUCH_LAYOUT_SCALE_MIN = 0.7;
export const TOUCH_LAYOUT_SCALE_MAX = 1.5;
export const TOUCH_LAYOUT_SCALE_STEP = 0.1;
export const TOUCH_LAYOUT_DEFAULT_VALUE: Readonly<TouchLayoutValue> = { x: 0, y: 0, scale: 1 };

export const TOUCH_LAYOUT_GROUPS = ['stick', 'actions', 'dock'] as const;
export const TOUCH_LAYOUT_MODES: Readonly<Record<TouchLayoutMode, readonly TouchLayoutGroupId[]>> = {
  compact: ['stick', 'actions', 'dock'],
  touch: ['dock'],
};
export const TOUCH_LAYOUT_LABELS: Readonly<Record<TouchLayoutGroupId, string>> = {
  stick: '摇杆',
  actions: '战斗键',
  dock: '底部操作栏',
};
export const TOUCH_LAYOUT_STYLE_VARS: Readonly<Record<TouchLayoutGroupId, string>> = {
  stick: '--touch-stick-transform',
  actions: '--touch-actions-transform',
  dock: '--touch-dock-transform',
};

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits: number): number {
  const power = 10 ** digits;
  return Math.round(value * power) / power;
}

export function sanitizeTouchLayoutValue(raw: unknown): TouchLayoutValue {
  const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return {
    x: round(clamp(finite(source.x, 0), -1, 1), 4),
    y: round(clamp(finite(source.y, 0), -1, 1), 4),
    scale: round(clamp(finite(source.scale, 1), TOUCH_LAYOUT_SCALE_MIN, TOUCH_LAYOUT_SCALE_MAX), 2),
  };
}

export function isDefaultTouchLayoutValue(value: TouchLayoutValue): boolean {
  return value.x === 0 && value.y === 0 && value.scale === 1;
}

export function defaultTouchLayout(): TouchLayoutState {
  const values = (): TouchLayoutGroupValues => ({
    stick: { ...TOUCH_LAYOUT_DEFAULT_VALUE },
    actions: { ...TOUCH_LAYOUT_DEFAULT_VALUE },
    dock: { ...TOUCH_LAYOUT_DEFAULT_VALUE },
  });
  return { compact: values(), touch: values() };
}

export function loadTouchLayout(storage?: Pick<Storage, 'getItem'>): TouchLayoutState {
  const state = defaultTouchLayout();
  try {
    const source = storage ?? localStorage;
    const raw = source.getItem(TOUCH_LAYOUT_KEY);
    if (!raw) return state;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return state;
    const record = parsed as Record<string, unknown>;
    for (const mode of ['compact', 'touch'] as const) {
      const savedMode = record[mode];
      if (!savedMode || typeof savedMode !== 'object') continue;
      for (const id of TOUCH_LAYOUT_GROUPS) {
        const saved = (savedMode as Record<string, unknown>)[id];
        if (saved && typeof saved === 'object') state[mode][id] = sanitizeTouchLayoutValue(saved);
      }
    }
  } catch {
    // 浏览器禁用存储或内容损坏时沿用默认布局。
  }
  return state;
}

export function saveTouchLayout(state: TouchLayoutState, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const target = storage ?? localStorage;
    target.setItem(TOUCH_LAYOUT_KEY, JSON.stringify(state));
  } catch {
    // 本次会话继续使用内存里的布局。
  }
}

export function touchLayoutMode(compact: boolean): TouchLayoutMode {
  return compact ? 'compact' : 'touch';
}

export function updateTouchLayoutValue(
  state: TouchLayoutState,
  mode: TouchLayoutMode,
  id: TouchLayoutGroupId,
  value: TouchLayoutValue,
): TouchLayoutState {
  return {
    ...state,
    [mode]: {
      ...state[mode],
      [id]: sanitizeTouchLayoutValue(value),
    },
  };
}

export function adjustTouchLayoutScale(value: TouchLayoutValue, delta: number): TouchLayoutValue {
  const scale = clamp(
    round((value.scale + delta) * 10, 0) / 10,
    TOUCH_LAYOUT_SCALE_MIN,
    TOUCH_LAYOUT_SCALE_MAX,
  );
  return sanitizeTouchLayoutValue({ ...value, scale });
}

export function resetTouchLayoutMode(state: TouchLayoutState, mode: TouchLayoutMode): TouchLayoutState {
  const next = defaultTouchLayout();
  return {
    compact: mode === 'compact' ? next.compact : {
      stick: { ...state.compact.stick },
      actions: { ...state.compact.actions },
      dock: { ...state.compact.dock },
    },
    touch: mode === 'touch' ? next.touch : {
      stick: { ...state.touch.stick },
      actions: { ...state.touch.actions },
      dock: { ...state.touch.dock },
    },
  };
}

export interface TouchLayoutRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function axisDelta(start: number, size: number, limit: number, margin: number): number {
  const min = margin;
  const max = limit - margin;
  if (max <= min) return 0;
  if (size <= max - min) {
    if (start < min) return min - start;
    if (start + size > max) return max - (start + size);
    return 0;
  }
  if (start > min) return min - start;
  if (start + size < max) return max - (start + size);
  return 0;
}

/** 平移后把控件拉回视口；放大到超过视口时保持它覆盖整个可用区间。 */
export function keepTouchLayoutVisible(
  value: TouchLayoutValue,
  rect: TouchLayoutRect,
  viewportWidth: number,
  viewportHeight: number,
  margin = 4,
): TouchLayoutValue {
  if (viewportWidth <= 0 || viewportHeight <= 0 || rect.width <= 0 || rect.height <= 0) {
    return sanitizeTouchLayoutValue(value);
  }
  const dx = axisDelta(rect.left, rect.width, viewportWidth, margin);
  const dy = axisDelta(rect.top, rect.height, viewportHeight, margin);
  return sanitizeTouchLayoutValue({
    ...value,
    x: value.x + dx / viewportWidth,
    y: value.y + dy / viewportHeight,
  });
}