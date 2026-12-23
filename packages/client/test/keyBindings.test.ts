import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyMap } from '@mmo/shared';
import { Game } from '../src/game';
import { HOLD_INTERACT_MS } from '../src/interactionHold';
import {
  assignKeyBinding, defaultKeyBindings, displayKey, eventKeyCode, hotbarKeyLabels, KEY_ACTIONS,
  KEY_BINDINGS_KEY, loadKeyBindings, normalizeKeyBindings, saveKeyBindings, slotActionIndex,
} from '../src/keyBindings';
import { LocalPlayer } from '../src/localPlayer';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

describe('电脑按键自定义数据', () => {
  it('默认键位覆盖所有功能且互不重复，显示名称保持紧凑', () => {
    const keys = defaultKeyBindings();
    expect(new Set(Object.values(keys)).size).toBe(KEY_ACTIONS.length);
    expect(keys).toMatchObject({
      moveForward: 'KeyW', moveBackward: 'KeyS', moveLeft: 'KeyA', moveRight: 'KeyD',
      moveForwardLeft: 'KeyQ', moveForwardRight: 'KeyE', slot1: 'Digit1', slot10: 'Digit0',
      action: 'Space', interact: 'KeyF', reload: 'KeyR', cameraReset: 'AltLeft',
      bag: 'KeyB', map: 'KeyM', chat: 'Enter', target: 'Tab', cancel: 'Escape',
    });
    expect(displayKey('Space')).toBe('空格');
    expect(displayKey('KeyF')).toBe('F');
    expect(displayKey('Digit7')).toBe('7');
    expect(displayKey('ArrowUp')).toBe('方向上');
    expect(displayKey('AltLeft')).toBe('Alt');
    expect(eventKeyCode({ code: 'KeyQ', key: 'q' })).toBe('KeyQ');
    expect(eventKeyCode({ key: 'q' })).toBe('KeyQ');
    expect(eventKeyCode({ key: ' ' })).toBe('Space');
    expect(hotbarKeyLabels(keys)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);
    expect(slotActionIndex('slot1')).toBe(0);
    expect(slotActionIndex('slot10')).toBe(9);
    expect(slotActionIndex('interact')).toBeNull();
  });

  it('损坏、重复、缺失或越权键位恢复为唯一合法按键', () => {
    const normalized = normalizeKeyBindings({
      moveForward: 'KeyI',
      moveBackward: 'KeyI',
      interact: 'AltLeft',
      cameraReset: 'KeyJ',
      slot1: 42,
    });
    expect(normalized.moveForward).toBe('KeyI');
    expect(normalized.moveBackward).not.toBe('KeyI');
    expect(normalized.cameraReset).toBe('KeyJ');
    expect(normalized.interact).not.toBe('AltLeft');
    expect(normalized.slot1).toBe('Digit1');
    expect(new Set(Object.values(normalized)).size).toBe(KEY_ACTIONS.length);
    expect(normalizeKeyBindings(null)).toEqual(defaultKeyBindings());
  });

  it('相同按键自动交换两个功能，镜头回正不能夺走无法回退的 Alt 以外的冲突键', () => {
    const swapped = assignKeyBinding(defaultKeyBindings(), 'bag', 'KeyF');
    expect(swapped?.swappedWith).toBe('interact');
    expect(swapped?.bindings.bag).toBe('KeyF');
    expect(swapped?.bindings.interact).toBe('KeyB');

    expect(assignKeyBinding(defaultKeyBindings(), 'moveForward', 'AltLeft')).toBeNull();
    const conflict = assignKeyBinding(defaultKeyBindings(), 'cameraReset', 'KeyW');
    expect(conflict?.conflictWith).toBe('moveForward');
    expect(conflict?.bindings).toEqual(defaultKeyBindings());
    expect(assignKeyBinding(defaultKeyBindings(), 'cameraReset', 'AltRight')?.bindings.cameraReset).toBe('AltRight');
  });

  it('保存与读回键位，存储损坏或被阻止时回退默认值', () => {
    const storage = memoryStorage();
    const custom = { ...defaultKeyBindings(), moveForward: 'KeyI', interact: 'KeyG' };
    saveKeyBindings(custom, storage);
    expect(JSON.parse(storage.data.get(KEY_BINDINGS_KEY)!)).toMatchObject({ moveForward: 'KeyI', interact: 'KeyG' });
    expect(loadKeyBindings(storage)).toEqual(custom);
    expect(loadKeyBindings(memoryStorage({ [KEY_BINDINGS_KEY]: '{bad' }))).toEqual(defaultKeyBindings());
    const blocked = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };
    expect(loadKeyBindings(blocked)).toEqual(defaultKeyBindings());
    expect(() => saveKeyBindings(custom, blocked)).not.toThrow();
  });
});

function setupGame() {
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { visibilityState: 'visible', activeElement: null });
  const local = new LocalPlayer(emptyMap());
  local.place(100.5, 100.5);
  const floating = { spawn: vi.fn() };
  const interactions = {
    panel: { hidden: true }, busy: false, targets: [],
    select: vi.fn(() => true), close: vi.fn(), cancelApproach: vi.fn(),
  };
  const relics = { panel: { mode: null }, crates: new Map(), level: 1, select: vi.fn(() => false), interrupt: vi.fn() };
  const quest = { dialog: { open: false }, landmarks: [], interrupt: vi.fn(), select: vi.fn(() => false) };
  const hud = {
    panelOpen: false, mapOpen: false, menuOpen: false, editingActions: false, touchLayoutEditing: false,
    keybindingsRecording: false, setInteractHold: vi.fn(), setInteractTarget: vi.fn(),
    toggleBag: vi.fn(), toggleMap: vi.fn(), closeMap: vi.fn(), closePanels: vi.fn(), activateSlot: vi.fn(),
    mouseAction: vi.fn(() => ({ kind: 'skill', id: 'dodge' })),
    touch: { cancelAttack: vi.fn() }, chat: { collapse: vi.fn(), focusFromGame: vi.fn(() => true) },
  };
  const messages: unknown[] = [];
  const game: Game = Object.create(Game.prototype);
  const selectNearestTarget = vi.fn();
  const targeting = { targetId: 0 };
  Object.assign(game, {
    holdInteract: true, coarsePointer: false, pendingScenePick: null, interactHold: null, interactHintAt: -Infinity,
    local, selfView: { root: { rotation: { y: 0 } } }, selfDead: false, selfName: '测试', selfId: 1,
    equipment: { mainHand: 'pistol_1' }, firearm: { rounds: 8, reloadUntil: null },
    drops: new Map(), merchants: [], warehouses: [], remotes: new Map(),
    interactions, relics, quest, hud, floating, keyboard: {
      active: false, clear: vi.fn(), press: vi.fn(() => false), release: vi.fn(() => false),
    },
    joystickDirection: null, selectedId: 0, targeting, mouseAttackSlot: null,
    renderer: { domElement: { clientWidth: 0, clientHeight: 0 } },
    rig: { camera: {} },
    net: { send: (msg: unknown) => { messages.push(msg); return true; } },
    input: { cancelAttack: vi.fn(), cancelNavigation: vi.fn(), setCameraResetKeys: vi.fn() },
    selectNearestTarget,
  });
  Reflect.set(game, 'interactNearby', vi.fn());
  Reflect.set(game, 'reload', vi.fn());
  const key = (type: 'keydown' | 'keyup', keyName: string, code: string) => {
    const ev = Object.assign(new Event(type, { cancelable: true }), {
      key: keyName, code, repeat: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false,
      keyCode: 0,
    });
    if (type === 'keydown') Reflect.get(game, 'handleKeyDown').call(game, ev);
    else Reflect.get(game, 'handleKeyUp').call(game, ev);
    return ev;
  };
  return { game, hud, messages, key, interactions, selectNearestTarget, floating, targeting };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockReturnValue(10000);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('电脑按键自定义游戏输入', () => {
  it('自定义移动、背包、目标、取消与镜头回正键即时生效，旧按键不再触发', () => {
    const s = setupGame();
    s.game.setKeyBindings({
      ...defaultKeyBindings(), moveForward: 'KeyI', bag: 'KeyO', target: 'KeyU', cancel: 'KeyX', cameraReset: 'KeyC',
    });
    expect(s.game['input'].setCameraResetKeys).toHaveBeenLastCalledWith(['KeyC']);
    expect(s.game['movementKeyFor']('KeyI')).toBe('KeyW');
    expect(s.game['movementKeyFor']('KeyW')).toBeNull();

    s.key('keydown', 'b', 'KeyB');
    expect(s.hud.toggleBag).not.toHaveBeenCalled();
    s.key('keydown', 'o', 'KeyO');
    expect(s.hud.toggleBag).toHaveBeenCalledOnce();

    s.key('keydown', 'u', 'KeyU');
    expect(s.selectNearestTarget).toHaveBeenCalledOnce();

    s.game['selectedId'] = 55;
    Reflect.set(s.game, 'cancelSelectedTarget', vi.fn());
    s.key('keydown', 'x', 'KeyX');
    expect(s.hud.closePanels).toHaveBeenCalledOnce();
    expect(s.messages).toContainEqual({ t: 'cancelInteraction' });

    s.game.setKeyBindings(defaultKeyBindings());
    expect(s.game['input'].setCameraResetKeys).toHaveBeenLastCalledWith(['AltLeft', 'AltRight']);
  });

  it('自定义交互键与换弹键保留长按确认，短按换弹与旧键失效', () => {
    const s = setupGame();
    s.game.setKeyBindings({ ...defaultKeyBindings(), interact: 'KeyG', reload: 'KeyT' });

    s.key('keydown', 'f', 'KeyF');
    expect(s.hud.setInteractHold).not.toHaveBeenCalled();
    s.key('keydown', 'g', 'KeyG');
    expect(s.hud.setInteractHold).toHaveBeenCalledWith('继续按住，确认交互…');
    vi.advanceTimersByTime(HOLD_INTERACT_MS);
    expect(s.game['interactNearby']).toHaveBeenCalledOnce();

    s.key('keydown', 't', 'KeyT');
    expect(s.hud.setInteractHold).toHaveBeenLastCalledWith('继续按住，确认交互…');
    s.key('keyup', 't', 'KeyT');
    expect(s.game['reload']).toHaveBeenCalledOnce();
  });

  it('Tab 改绑其他功能时不抢焦点处理，目标键改到其他按键仍可锁定与取消', () => {
    const s = setupGame();
    s.game.setKeyBindings({ ...defaultKeyBindings(), bag: 'Tab', target: 'KeyU' });
    const tab = Object.assign(new Event('keydown', { cancelable: true }), {
      key: 'Tab', code: 'Tab', repeat: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 0,
    });
    const stop = vi.spyOn(tab, 'stopPropagation');
    Reflect.get(s.game, 'handleTabKeyDown').call(s.game, tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    Reflect.get(s.game, 'handleKeyDown').call(s.game, tab);
    expect(s.hud.toggleBag).toHaveBeenCalledOnce();

    s.game['selectedId'] = 12;
    s.targeting.targetId = 12;
    Reflect.set(s.game, 'cancelSelectedTarget', vi.fn());
    s.key('keydown', 'u', 'KeyU');
    expect(s.game['cancelSelectedTarget']).toHaveBeenCalledOnce();
    expect(Reflect.get(s.game, 'tabClearedTarget')).toBe(true);
  });
});