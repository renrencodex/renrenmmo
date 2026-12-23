/**
 * 电脑端可自定义按键：默认值、持久化、冲突交换与显示文案都在这里维护。
 * 游戏输入只认 KeyboardEvent.code，界面按键帽统一通过 displayKey 转换。
 */
export type SlotActionId =
  | 'slot1' | 'slot2' | 'slot3' | 'slot4' | 'slot5'
  | 'slot6' | 'slot7' | 'slot8' | 'slot9' | 'slot10';

export type KeyActionId =
  | 'moveForward' | 'moveBackward' | 'moveLeft' | 'moveRight' | 'moveForwardLeft' | 'moveForwardRight'
  | SlotActionId
  | 'action' | 'interact' | 'reload' | 'cameraReset'
  | 'bag' | 'map' | 'chat' | 'target' | 'cancel';

export type KeyBindings = Record<KeyActionId, string>;

export interface KeyActionInfo {
  id: KeyActionId;
  label: string;
  defaultCode: string;
  hint: string;
}

export interface KeyGroupInfo {
  id: string;
  label: string;
  actions: KeyActionInfo[];
}

export interface KeyAssignment {
  bindings: KeyBindings;
  swappedWith?: KeyActionId;
  conflictWith?: KeyActionId;
}

export const KEY_BINDINGS_KEY = 'mmo25d.keyBindings.v1';

const MOVE_ACTIONS: KeyActionInfo[] = [
  { id: 'moveForward', label: '向前', defaultCode: 'KeyW', hint: '朝镜头前方移动' },
  { id: 'moveBackward', label: '向后', defaultCode: 'KeyS', hint: '朝镜头后方移动' },
  { id: 'moveLeft', label: '向左', defaultCode: 'KeyA', hint: '朝镜头左侧移动' },
  { id: 'moveRight', label: '向右', defaultCode: 'KeyD', hint: '朝镜头右侧移动' },
  { id: 'moveForwardLeft', label: '左前斜向', defaultCode: 'KeyQ', hint: '等同向前和向左同时按下' },
  { id: 'moveForwardRight', label: '右前斜向', defaultCode: 'KeyE', hint: '等同向前和向右同时按下' },
];

const SLOT_ACTIONS: KeyActionInfo[] = Array.from({ length: 10 }, (_, index) => {
  const slot = index + 1;
  return {
    id: `slot${slot}` as SlotActionId,
    label: `快捷栏 ${slot}`,
    defaultCode: slot === 10 ? 'Digit0' : `Digit${slot}`,
    hint: `使用快捷栏第 ${slot} 格`,
  };
});

const COMBAT_ACTIONS: KeyActionInfo[] = [
  { id: 'action', label: '闪避/跳跃', defaultCode: 'Space', hint: '释放动作键功能中选择的闪避或跳跃' },
  { id: 'interact', label: '交互', defaultCode: 'KeyF', hint: '长按可确认附近目标' },
  { id: 'reload', label: '换弹', defaultCode: 'KeyR', hint: '手枪换弹，长按也可确认附近目标' },
  { id: 'cameraReset', label: '镜头回正', defaultCode: 'AltLeft', hint: '双击恢复默认镜头朝向' },
];

const UI_ACTIONS: KeyActionInfo[] = [
  { id: 'bag', label: '打开背包', defaultCode: 'KeyB', hint: '打开或关闭背包' },
  { id: 'map', label: '打开地图', defaultCode: 'KeyM', hint: '打开或关闭世界地图' },
  { id: 'chat', label: '打开聊天', defaultCode: 'Enter', hint: '开始输入聊天内容' },
  { id: 'target', label: '锁定最近目标', defaultCode: 'Tab', hint: '锁定或取消最近的可交战目标' },
  { id: 'cancel', label: '取消与关闭', defaultCode: 'Escape', hint: '取消目标、施法或关闭当前交互' },
];

export const KEY_GROUPS: readonly KeyGroupInfo[] = [
  { id: 'move', label: '移动', actions: MOVE_ACTIONS },
  { id: 'slots', label: '快捷栏', actions: SLOT_ACTIONS },
  { id: 'combat', label: '战斗与交互', actions: COMBAT_ACTIONS },
  { id: 'ui', label: '界面操作', actions: UI_ACTIONS },
];

export const KEY_ACTIONS: readonly KeyActionInfo[] = KEY_GROUPS.flatMap(group => group.actions);

export const DEFAULT_KEY_BINDINGS: Readonly<KeyBindings> = Object.freeze(
  Object.fromEntries(KEY_ACTIONS.map(action => [action.id, action.defaultCode])) as KeyBindings,
);

const NAMED_CODES = new Set([
  'Space', 'Enter', 'NumpadEnter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Insert', 'Home', 'End',
  'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period',
  'Slash', 'Backquote', 'IntlBackslash', 'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide',
  'NumpadDecimal',
]);

const KEY_NAMES: Record<string, string> = {
  Space: '空格', Enter: '回车', NumpadEnter: '回车', Tab: 'Tab', Escape: 'Esc', Backspace: 'Backspace',
  Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: '方向上', ArrowDown: '方向下', ArrowLeft: '方向左', ArrowRight: '方向右',
  AltLeft: 'Alt', AltRight: 'Alt', ShiftLeft: 'Shift', ShiftRight: 'Shift',
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', MetaLeft: 'Meta', MetaRight: 'Meta',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';',
  Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`', IntlBackslash: '\\',
  NumpadAdd: '+', NumpadSubtract: '-', NumpadMultiply: '*', NumpadDivide: '/', NumpadDecimal: '.',
};

const FALLBACK_CODES: string[] = [
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyF', 'KeyR', 'KeyB', 'KeyM',
  'Space', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(letter => `Key${letter}`),
  ...'0123456789'.split('').map(digit => `Digit${digit}`),
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
  ...Array.from({ length: 10 }, (_, index) => `Numpad${index}`),
  ...NAMED_CODES,
];

export function isBindableCode(code: string): boolean {
  return /^Key[A-Z]$/.test(code) || /^Digit[0-9]$/.test(code) || /^Numpad[0-9]$/.test(code) ||
    /^F([1-9]|1[0-9]|2[0-4])$/.test(code) || NAMED_CODES.has(code);
}

export function isAssignableCode(actionId: KeyActionId, code: string): boolean {
  if (isBindableCode(code)) return true;
  return actionId === 'cameraReset' && (code === 'AltLeft' || code === 'AltRight');
}

export function defaultKeyBindings(): KeyBindings {
  return { ...DEFAULT_KEY_BINDINGS };
}

export function keyActionInfo(actionId: KeyActionId): KeyActionInfo {
  return KEY_ACTIONS.find(action => action.id === actionId) ?? KEY_ACTIONS[0];
}

export function keyActionLabel(actionId: KeyActionId): string {
  return keyActionInfo(actionId).label;
}

export function displayKey(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Numpad ${code.slice(6)}`;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return KEY_NAMES[code] ?? code;
}

export function eventKeyCode(event: { code?: string; key?: string }): string {
  if (event.code) return event.code;
  const key = event.key ?? '';
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  const aliases: Record<string, string> = {
    ' ': 'Space', Enter: 'Enter', Tab: 'Tab', Escape: 'Escape', Backspace: 'Backspace', Delete: 'Delete',
    ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
  };
  return aliases[key] ?? key;
}

export function keyActionForCode(code: string, bindings: KeyBindings = DEFAULT_KEY_BINDINGS): KeyActionId | null {
  for (const action of KEY_ACTIONS) {
    if (bindings[action.id] === code) return action.id;
  }
  return null;
}

export function slotActionIndex(actionId: KeyActionId): number | null {
  const match = /^slot(1[0]|[1-9])$/.exec(actionId);
  return match ? Number(match[1]) - 1 : null;
}

export function hotbarKeyLabels(bindings: KeyBindings): string[] {
  return Array.from({ length: 10 }, (_, index) => displayKey(bindings[`slot${index + 1}` as SlotActionId]));
}

export function normalizeKeyBindings(raw: unknown): KeyBindings {
  const result = {} as KeyBindings;
  const used = new Set<string>();
  const pending: KeyActionInfo[] = [];
  const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  for (const action of KEY_ACTIONS) {
    const candidate = source[action.id];
    if (typeof candidate === 'string' && isAssignableCode(action.id, candidate) && !used.has(candidate)) {
      result[action.id] = candidate;
      used.add(candidate);
    } else {
      pending.push(action);
    }
  }
  for (const action of pending) {
    if (isAssignableCode(action.id, action.defaultCode) && !used.has(action.defaultCode)) {
      result[action.id] = action.defaultCode;
      used.add(action.defaultCode);
      continue;
    }
    const fallback = FALLBACK_CODES.find(code => isAssignableCode(action.id, code) && !used.has(code));
    result[action.id] = fallback ?? action.defaultCode;
    used.add(result[action.id]);
  }
  return result;
}

export function assignKeyBinding(bindings: KeyBindings, actionId: KeyActionId, code: string): KeyAssignment | null {
  if (!isAssignableCode(actionId, code)) return null;
  const current = normalizeKeyBindings(bindings);
  if (current[actionId] === code) return { bindings: current };
  const owner = keyActionForCode(code, current);
  if (!owner) return { bindings: { ...current, [actionId]: code } };
  const oldCode = current[actionId];
  if (!isAssignableCode(owner, oldCode)) return { bindings: current, conflictWith: owner };
  return {
    bindings: { ...current, [actionId]: code, [owner]: oldCode },
    swappedWith: owner,
  };
}

type KeyStorage = Pick<Storage, 'getItem' | 'setItem'>;

function resolveStorage(storage?: KeyStorage | null): KeyStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadKeyBindings(storage?: KeyStorage | null): KeyBindings {
  const store = resolveStorage(storage);
  if (!store) return defaultKeyBindings();
  try {
    const raw = store.getItem(KEY_BINDINGS_KEY);
    return raw ? normalizeKeyBindings(JSON.parse(raw)) : defaultKeyBindings();
  } catch {
    return defaultKeyBindings();
  }
}

export function saveKeyBindings(bindings: KeyBindings, storage?: KeyStorage | null): KeyBindings {
  const normalized = normalizeKeyBindings(bindings);
  const store = resolveStorage(storage);
  if (!store) return normalized;
  try {
    store.setItem(KEY_BINDINGS_KEY, JSON.stringify(normalized));
  } catch {
    // 隐身模式或存储满时仍保留本次会话内的键位。
  }
  return normalized;
}