import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyMap } from '@mmo/shared';
import { Game } from '../src/game';
import { HOLD_INTERACT_MS } from '../src/interactionHold';
import { LocalPlayer } from '../src/localPlayer';

function setup(holdInteract = true) {
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('HTMLElement', class {});
  const local = new LocalPlayer(emptyMap());
  local.place(100.5, 100.5);
  const messages: unknown[] = [];
  const floating = { spawn: vi.fn() };
  const onMoveInput = vi.fn();
  const interactions = {
    panel: { hidden: true }, busy: false,
    targets: [{ pickId: 77, object: { name: '富铁矿', x: 110, z: 100.5, mine: true, kind: 'mine' }, marker: { visible: true, position: { y: 1.2 } } }],
    select: vi.fn(() => true), close: vi.fn(), cancelApproach: vi.fn(),
  };
  const relics = {
    panel: { mode: null }, crates: new Map(), level: 1,
    select: vi.fn(() => false), interrupt: vi.fn(),
  };
  const quest = { dialog: { open: false }, landmarks: [], interrupt: vi.fn(), select: vi.fn(() => false) };
  const hud = {
    panelOpen: false, mapOpen: false, menuOpen: false, editingActions: false,
    setInteractHold: vi.fn(), setInteractTarget: vi.fn(),
    mouseAction: vi.fn(() => ({ kind: 'skill', id: 'dodge' })),
    touch: { cancelAttack: vi.fn() },
  };
  const game: Game = Object.create(Game.prototype);
  Object.assign(game, {
    holdInteract, coarsePointer: false, pendingScenePick: null, interactHold: null, interactHintAt: -Infinity,
    local, selfView: { root: { rotation: { y: 0 } } }, selfDead: false, selfName: '测试', selfId: 1,
    equipment: { mainHand: 'pistol_1' }, firearm: { rounds: 8, reloadUntil: null },
    drops: new Map([[55, { x: 101.5, z: 100.5, item: 'iron_ore', count: 1, height: 0.5 }]]),
    merchants: [], warehouses: [], remotes: new Map(),
    interactions, relics, quest, hud, floating, onMoveInput,
    keyboard: { active: false, press: vi.fn(() => false), release: vi.fn(() => false) },
    joystickDirection: null, selectedId: 0, targeting: { targetId: 0 }, mouseAttackSlot: null,
    autoAttack: { active: false, nearestMonster: vi.fn(() => 0) },
    renderer: { domElement: { clientWidth: 0, clientHeight: 0 } },
    rig: { camera: {} },
    net: { send: (msg: unknown) => { messages.push(msg); return true; } },
    input: { cancelAttack: vi.fn(), cancelNavigation: vi.fn() },
  });
  const call = (method: string, ...args: unknown[]) => Reflect.get(game, method).apply(game, args);
  const key = (type: 'keydown' | 'keyup', keyName: string, code: string) => {
    const ev = Object.assign(new Event(type, { cancelable: true }), {
      key: keyName, code, repeat: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false,
    });
    if (type === 'keydown') call('handleKeyDown', ev);
    else call('handleKeyUp', ev);
    return ev;
  };
  return { game, local, messages, floating, hud, interactions, relics, quest, onMoveInput, call, key };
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

describe('长按交互防误触', () => {
  it('点击矿脉只记录候选并提示，不自动前往；长按 F 满 450 毫秒才确认', () => {
    const s = setup();
    expect(s.call('handleScenePick', 77)).toBe(true);
    expect(s.interactions.select).not.toHaveBeenCalled();
    expect(Reflect.get(s.game, 'pendingScenePick')).toBe(77);
    expect(s.hud.setInteractTarget).toHaveBeenLastCalledWith('富铁矿');
    expect(s.floating.spawn).toHaveBeenLastCalledWith(100.5, 2.1, 100.5, '长按 F / R确认：富铁矿', 'loot-text');

    s.key('keydown', 'f', 'KeyF');
    expect(s.hud.setInteractHold).toHaveBeenCalledWith('继续按住，确认交互…');
    vi.advanceTimersByTime(HOLD_INTERACT_MS - 1);
    expect(s.interactions.select).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(s.interactions.select).toHaveBeenCalledWith(77);
    expect(s.hud.setInteractHold).toHaveBeenLastCalledWith(null);
    expect(Reflect.get(s.game, 'pendingScenePick')).toBeNull();
    expect(s.hud.setInteractTarget).toHaveBeenLastCalledWith(null);

    s.key('keyup', 'f', 'KeyF');
    expect(s.interactions.select).toHaveBeenCalledOnce();
    expect(s.floating.spawn).toHaveBeenCalledOnce();
  });

  it('短按 F 只提示长按，不触发交互；没有待确认目标时长按会选附近目标', () => {
    const s = setup();
    s.key('keydown', 'f', 'KeyF');
    s.key('keyup', 'f', 'KeyF');
    expect(s.interactions.select).not.toHaveBeenCalled();
    expect(s.onMoveInput).not.toHaveBeenCalled();
    expect(s.floating.spawn).toHaveBeenLastCalledWith(100.5, 2.1, 100.5, '长按 F / R交互', 'loot-text');

    s.key('keydown', 'f', 'KeyF');
    vi.advanceTimersByTime(HOLD_INTERACT_MS);
    expect(s.onMoveInput).toHaveBeenCalledWith(101.5, 100.5);
    expect(s.interactions.select).not.toHaveBeenCalled();
  });

  it('R 短按保持手枪换弹，长按 R 只确认交互且松开后不补换弹', () => {
    const s = setup();
    s.call('handleScenePick', 77);
    s.key('keydown', 'r', 'KeyR');
    expect(s.messages).toEqual([]);
    s.key('keyup', 'r', 'KeyR');
    expect(s.messages).toEqual([{ t: 'reload' }]);
    expect(s.interactions.select).not.toHaveBeenCalled();

    s.key('keydown', 'r', 'KeyR');
    vi.advanceTimersByTime(HOLD_INTERACT_MS);
    expect(s.interactions.select).toHaveBeenCalledWith(77);
    s.key('keyup', 'r', 'KeyR');
    expect(s.messages).toEqual([{ t: 'reload' }]);
  });

  it('点击掉落物不自动拾取，长按确认后按原逻辑走近拾取', () => {
    const s = setup();
    expect(s.call('handleScenePick', 55)).toBe(true);
    expect(s.onMoveInput).not.toHaveBeenCalled();
    expect(Reflect.get(s.game, 'pendingScenePick')).toBe(55);
    s.key('keydown', 'f', 'KeyF');
    vi.advanceTimersByTime(HOLD_INTERACT_MS);
    expect(s.onMoveInput).toHaveBeenCalledWith(101.5, 100.5);
  });

  it('战斗点中矿脉不抢占普通攻击，也不记录待确认目标', () => {
    const s = setup();
    Object.assign(s.game, { pickAt: () => 77, equipment: {} });
    expect(s.call('onAttackPick', 0, 0, 0)).toBe(true);
    expect(s.interactions.select).not.toHaveBeenCalled();
    expect(Reflect.get(s.game, 'pendingScenePick')).toBeNull();
    expect(s.floating.spawn).toHaveBeenLastCalledWith(100.5, 2.1, 100.5, '长按 F / R确认：富铁矿', 'loot-text');
    expect(Reflect.get(s.game, 'attackDirection')).toEqual({ x: 0, z: 1 });

    Object.assign(s.game, { useSkill: vi.fn() });
    s.call('onMouseSkill', 0, 0, 0);
    expect(Reflect.get(s.game, 'useSkill')).toHaveBeenCalledWith('dodge');
    expect(s.interactions.select).not.toHaveBeenCalled();
  });

  it('关闭防误触后恢复点击直接前往和立即交互，切换设置会清掉待确认目标', () => {
    const s = setup();
    s.call('handleScenePick', 77);
    s.call('setHoldInteract', false);
    expect(Reflect.get(s.game, 'pendingScenePick')).toBeNull();
    expect(s.hud.setInteractTarget).toHaveBeenLastCalledWith(null);

    expect(s.call('handleScenePick', 77)).toBe(true);
    expect(s.interactions.select).toHaveBeenCalledWith(77);

    s.key('keydown', 'r', 'KeyR');
    expect(s.messages).toEqual([{ t: 'reload' }]);

    Object.assign(s.game, { pickAt: () => 77, controlMode: 'wasd' });
    s.interactions.select.mockClear();
    expect(s.call('onAttackPick', 0, 0, 0)).toBe(false);
    expect(s.interactions.select).toHaveBeenCalledWith(77);
  });
});