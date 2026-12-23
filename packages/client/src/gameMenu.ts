import { AVATAR_HAIRSTYLES, BODY_TYPE_NAMES, FACTION_NAMES, MODEL_NAMES, PVP_DISCONNECT_MS, SKIN_TONES, skinToneFor, VILLAGE_NAMES } from '@mmo/shared';
import type { CharacterProfile } from '@mmo/shared';
import type { CameraRig } from './camera';
import { DEFAULT_SETTINGS, VOLUME_KEYS, VOLUME_LABELS } from './settings';
import type { ControlMode, GameSettings, HudScale, QualityMode, SpaceAction } from './settings';
import { factionCrest, uiIcon } from './ui';
import { setPortraitImage } from './portraits';
import { PasswordForm } from './passwordForm';
import { KeybindingPanel } from './keybindingPanel';
import { defaultKeyBindings, displayKey, normalizeKeyBindings } from './keyBindings';
import type { KeyBindings } from './keyBindings';

const CAMERA_STEP = 5;
const ZOOM_STEP_METRES = 2;
type MenuPage = 'account' | 'system' | 'about' | 'confirm' | 'password' | 'keys';

export class GameMenu {
  private camera: CameraRig | null = null;
  private readonly zoom: HTMLInputElement;
  private readonly near: HTMLButtonElement;
  private readonly far: HTMLButtonElement;
  private readonly distance: HTMLOutputElement;
  private readonly pitch: HTMLElement;
  onClose?: () => void;
  onLogout?: () => void;
  onEditAppearance?: () => void;
  onEditTouchLayout?: () => void;
  onDefaults?: () => void;
  onChange?: (change: Partial<GameSettings>) => void;
  onKeyBindingsChange?: (bindings: KeyBindings) => void;
  readonly password: PasswordForm;
  private readonly keyPanel: KeybindingPanel;
  private readonly holdInteractNote: HTMLElement;
  private readonly autoAttackNote: HTMLElement;
  private keyBindings: KeyBindings = defaultKeyBindings();
  private settings: GameSettings = DEFAULT_SETTINGS;
  private currentPage: MenuPage = 'account';
  private readonly sfxEnabled: HTMLInputElement;
  private readonly musicEnabled: HTMLInputElement;
  private readonly volumes: ((settings: GameSettings) => void)[];
  private readonly showStats: HTMLInputElement;
  private readonly combatFeedback: HTMLInputElement;
  private readonly holdInteract: HTMLInputElement;
  private readonly autoAttack: HTMLInputElement;
  private readonly quality: NodeListOf<HTMLInputElement>;
  private readonly scales: NodeListOf<HTMLInputElement>;
  private readonly spaceActions: NodeListOf<HTMLInputElement>;
  private readonly controlModes: NodeListOf<HTMLInputElement>;
  private readonly controlHint: HTMLElement;

  constructor(readonly element: HTMLDialogElement) {
    this.password = new PasswordForm(element.querySelector<HTMLFormElement>('#password-form')!);
    this.keyPanel = new KeybindingPanel(element.querySelector<HTMLElement>('#menu-keys')!);
    element.addEventListener('close', () => {
      if (!element.open) { this.password.reset(); this.keyPanel.close(); }
    });
    element.querySelector('#menu-title')!.prepend(uiIcon('settings'));
    const close = element.querySelector<HTMLButtonElement>('.panel-close')!;
    close.append(uiIcon('close'));
    close.onclick = () => this.onClose?.();
    element.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      if (this.keyPanel.recording) { this.keyPanel.cancelCapture(); return; }
      if (this.currentPage === 'keys') { this.backToSystem(); return; }
      this.onClose?.();
    });
    const tabs = [...element.querySelectorAll<HTMLButtonElement>('.menu-tabs button')];
    for (const tab of tabs) {
      const page = tab.getAttribute('aria-controls')!.slice('menu-'.length) as MenuPage;
      tab.onclick = () => this.page(page);
    }
    element.querySelector<HTMLElement>('.menu-tabs')!.onkeydown = (ev) => {
      const current = tabs.indexOf(ev.target as HTMLButtonElement);
      if (current < 0) return;
      let next: number;
      if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = tabs.length - 1;
      else if (ev.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
      else if (ev.key === 'ArrowRight') next = (current + 1) % tabs.length;
      else return;
      ev.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    };
    this.button('#menu-switch').onclick = () => {
      this.page('confirm');
      this.button('#menu-cancel').focus();
    };
    const touchLayoutField = element.querySelector<HTMLElement>('#touch-layout-field');
    if (touchLayoutField) touchLayoutField.hidden = !(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
    this.button('#menu-touch-layout').onclick = () => this.onEditTouchLayout?.();
    const keybindingsField = element.querySelector<HTMLElement>('#keybindings-field');
    if (keybindingsField) keybindingsField.hidden = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.button('#menu-keybindings').onclick = () => this.openKeybindings();
    this.keyPanel.onChange = bindings => {
      this.keyBindings = normalizeKeyBindings(bindings);
      this.updateKeyTexts();
      this.onKeyBindingsChange?.(this.keyBindings);
    };
    this.keyPanel.onBack = () => this.backToSystem();
    this.button('#menu-cancel').onclick = () => {
      this.page('account');
      this.button('#menu-switch').focus();
    };
    this.button('#menu-logout').onclick = () => this.onLogout?.();
    this.button('#menu-appearance').onclick = () => this.onEditAppearance?.();
    this.button('#menu-change-password').onclick = () => {
      this.page('password');
      this.password.focus();
    };
    this.button('#password-back').onclick = () => {
      this.page('account');
      this.button('#menu-change-password').focus();
    };
    element.querySelector('#menu-pvp-note')!.textContent =
      `PvP 交战后退出，角色最多仍会在场上停留 ${PVP_DISCONNECT_MS / 1000} 秒。`;

    this.sfxEnabled = element.querySelector('input[name="sfxEnabled"]')!;
    this.musicEnabled = element.querySelector('input[name="musicEnabled"]')!;
    this.sfxEnabled.onchange = () => this.onChange?.({ sfxEnabled: this.sfxEnabled.checked });
    this.musicEnabled.onchange = () => this.onChange?.({ musicEnabled: this.musicEnabled.checked });
    const levels = element.querySelector('#audio-levels')!;
    this.volumes = VOLUME_KEYS.map(key => {
      const row = document.createElement('div');
      row.className = 'menu-volume';
      const label = document.createElement('label');
      label.textContent = VOLUME_LABELS[key];
      const input = document.createElement('input');
      input.type = 'range';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      input.name = key;
      input.id = label.htmlFor = 'menu-' + key;
      const percent = document.createElement('output');
      percent.htmlFor.add(input.id);
      row.append(label, input, percent);
      levels.append(row);
      input.oninput = () => this.onChange?.({ [key]: input.valueAsNumber });
      return (settings: GameSettings) => {
        input.disabled = key === 'musicVolume' ? !settings.musicEnabled : key !== 'volume' && !settings.sfxEnabled;
        input.valueAsNumber = settings[key];
        percent.value = settings[key] + '%';
        input.setAttribute('aria-valuetext', percent.value);
        input.style.setProperty('--range-fill', percent.value);
      };
    });
    this.showStats = element.querySelector('input[name="showStats"]')!;
    this.combatFeedback = element.querySelector('input[name="combatFeedback"]')!;
    this.combatFeedback.onchange = () => this.onChange?.({ combatFeedback: this.combatFeedback.checked });
    this.holdInteract = element.querySelector('input[name="holdInteract"]')!;
    this.holdInteract.onchange = () => this.onChange?.({ holdInteract: this.holdInteract.checked });
    this.autoAttack = element.querySelector('input[name="autoAttack"]')!;
    this.quality = element.querySelectorAll('input[name="quality"]');
    this.scales = element.querySelectorAll('input[name="hudScale"]');
    this.spaceActions = element.querySelectorAll('input[name="spaceAction"]');
    this.controlModes = element.querySelectorAll('input[name="controlMode"]');
    this.controlHint = element.querySelector('#control-mode-hint')!;
    this.holdInteractNote = element.querySelector('#hold-interact-note')!;
    this.autoAttackNote = element.querySelector('#auto-attack-note')!;
    this.showStats.onchange = () => this.onChange?.({ showStats: this.showStats.checked });
    this.autoAttack.onchange = () => this.onChange?.({ autoAttack: this.autoAttack.checked });
    for (const radio of this.quality) radio.onchange = () => this.onChange?.({ quality: radio.value as QualityMode });
    for (const radio of this.scales) radio.onchange = () => this.onChange?.({ hudScale: Number(radio.value) as HudScale });
    for (const radio of this.spaceActions) radio.onchange = () => this.onChange?.({ spaceAction: radio.value as SpaceAction });
    for (const radio of this.controlModes) radio.onchange = () => this.onChange?.({ controlMode: radio.value as ControlMode });
    this.button('#camera-left').onclick = () => this.camera?.rotateBy(-CAMERA_STEP, 0);
    this.button('#camera-right').onclick = () => this.camera?.rotateBy(CAMERA_STEP, 0);
    this.button('#camera-up').onclick = () => this.camera?.rotateBy(0, CAMERA_STEP);
    this.button('#camera-down').onclick = () => this.camera?.rotateBy(0, -CAMERA_STEP);
    this.button('#camera-reset').onclick = () => this.camera?.resetAngles();
    this.zoom = element.querySelector('#camera-zoom')!;
    this.distance = element.querySelector('#camera-distance')!;
    this.pitch = element.querySelector('#camera-pitch')!;
    this.near = this.button('#camera-near');
    this.far = this.button('#camera-far');
    this.near.onclick = () => this.camera?.zoomTo(this.camera.zoomRange.value - ZOOM_STEP_METRES);
    this.far.onclick = () => this.camera?.zoomTo(this.camera.zoomRange.value + ZOOM_STEP_METRES);
    this.zoom.oninput = () => this.camera?.zoomTo(this.zoom.valueAsNumber);
    this.button('#menu-defaults').onclick = () => {
      this.onChange?.(DEFAULT_SETTINGS);
      this.setKeyBindings(defaultKeyBindings());
      this.onKeyBindingsChange?.(this.keyBindings);
      this.onDefaults?.();
      this.keyPanel.close();
    };
    this.updateKeyTexts();
  }

  setCamera(camera: CameraRig | null): void {
    if (this.camera) this.camera.onViewChange = undefined;
    this.camera = camera;
    if (camera) camera.onViewChange = () => {
      if (this.element.open && !this.element.querySelector<HTMLElement>('#menu-system')!.hidden) this.updateCamera();
    };
  }

  private updateCamera(): void {
    if (!this.camera) return;
    const { min, max, value } = this.camera.zoomRange;
    const metres = Number(value.toFixed(1)) + ' 米';
    this.pitch.textContent = `俯角 ${Math.round(this.camera.pitchDegrees)}°`;
    this.distance.value = '距离 ' + metres;
    this.zoom.min = String(min);
    this.zoom.max = String(max);
    this.zoom.valueAsNumber = value;
    this.zoom.setAttribute('aria-valuetext', metres);
    this.zoom.style.setProperty('--range-fill', (max > min ? (value - min) / (max - min) * 100 : 0) + '%');
    this.zoom.disabled = max <= min;
    this.near.disabled = value <= min + 1e-6;
    this.far.disabled = value >= max - 1e-6;
  }

  setCharacter(name: string, { faction, appearance }: CharacterProfile): void {
    const { model, body, hair } = appearance;
    this.element.querySelector('#menu-name')!.textContent = name;
    this.password.setUsername(name);
    this.element.querySelector<HTMLElement>('.unit-portrait')!.dataset.portrait = model;
    this.element.querySelector('#menu-faction')!.replaceChildren(factionCrest(faction), FACTION_NAMES[faction]);
    this.element.querySelector('#menu-village')!.textContent = VILLAGE_NAMES[faction];
    this.element.querySelector('#menu-body')!.textContent = `${MODEL_NAMES[model]} · ${BODY_TYPE_NAMES[body]}`;
    const styles: Readonly<Record<string, string>> = AVATAR_HAIRSTYLES;
    this.element.querySelector('#menu-hair')!.textContent = Object.hasOwn(styles, hair) ? styles[hair] : '旧版发型';
    this.element.querySelector('#menu-skin')!.textContent = SKIN_TONES[skinToneFor(name, appearance)].name;
  }

  setPortrait(image: string | null): void {
    setPortraitImage(this.element.querySelector<HTMLElement>('.unit-portrait')!, image);
  }

  setAppearanceAvailability(available: boolean, note: string): void {
    const button = this.button('#menu-appearance');
    if (button.disabled === available) button.disabled = !available;
    const message = this.element.querySelector('#menu-appearance-note')!;
    if (message.textContent !== note) message.textContent = note;
  }

  setSettings(settings: GameSettings): void {
    this.settings = settings;
    this.sfxEnabled.checked = settings.sfxEnabled;
    this.musicEnabled.checked = settings.musicEnabled;
    for (const update of this.volumes) update(settings);
    this.showStats.checked = settings.showStats;
    this.combatFeedback.checked = settings.combatFeedback;
    this.holdInteract.checked = settings.holdInteract;
    this.autoAttack.checked = settings.autoAttack;
    for (const radio of this.quality) radio.checked = radio.value === settings.quality;
    for (const radio of this.scales) radio.checked = Number(radio.value) === settings.hudScale;
    for (const radio of this.spaceActions) radio.checked = radio.value === settings.spaceAction;
    for (const radio of this.controlModes) radio.checked = radio.value === settings.controlMode;
    this.updateKeyTexts();
  }

  /** 正在录制某个功能的新按键；此时 Tab 等按键交给设置页捕获。 */
  get keybindingsRecording(): boolean {
    return this.keyPanel?.recording ?? false;
  }

  get recordingKeyBindings(): boolean {
    return this.keybindingsRecording;
  }

  /** 更新按键页与操作说明中的键名；不触发保存或菜单重绘。 */
  setKeyBindings(bindings: KeyBindings): void {
    this.keyBindings = normalizeKeyBindings(bindings);
    this.keyPanel.setBindings(this.keyBindings);
    this.updateKeyTexts();
  }

  private updateKeyTexts(): void {
    const settings = this.settings;
    const bindings = this.keyBindings;
    const interact = displayKey(bindings.interact);
    const reload = displayKey(bindings.reload);
    const action = displayKey(bindings.action);
    const target = displayKey(bindings.target);
    const cancel = displayKey(bindings.cancel);
    const move = displayKey(bindings.moveForward) + displayKey(bindings.moveLeft) + displayKey(bindings.moveBackward) + displayKey(bindings.moveRight);
    const spaceAction = settings.spaceAction === 'jump' ? '跳跃' : '闪避';
    const interactHint = settings.holdInteract ? `长按 ${interact} / ${reload} 交互` : `${interact} 交互`;
    this.controlHint.textContent = settings.controlMode === 'wasd'
      ? `${move} 走位 · 鼠标左右键释放动作栏「鼠标键」中的技能，默认都是普通攻击 · ${interactHint} · ${action} ${spaceAction}`
      : `鼠标走位 · 右键点或按住地面移动 · 左键攻击 · 快捷栏按键放技能和喝药 · ${settings.holdInteract ? `长按 ${interact} / ${reload} 交互 · ` : ''}${action} ${spaceAction}`;
    this.holdInteractNote.textContent =
      `默认关闭：点击矿脉、树木、宝箱、商人、仓库和掉落物会直接前往并交互。开启后，点击只提示并记录目标，需电脑长按 ${interact} 或 ${reload}、触屏长按交互按钮确认后才开始交互，适合减少战斗中不小心点到。`;
    this.autoAttackNote.textContent =
      `站定且没有目标时，自动攻击射程内最近且无遮挡的怪物。打开背包或聊天仍有效。此开关只控制空闲索敌。用左键普攻点中敌人或按 ${target} 锁定后，进入射程就会自动攻击。按 ${target} 或 ${cancel} 可取消锁定。`;
  }

  private openKeybindings(): void {
    this.keyPanel.close();
    this.page('keys');
    this.keyPanel.open();
    this.keyPanel.focusFirst();
  }

  private backToSystem(): void {
    this.keyPanel.close();
    this.page('system');
    this.button('#menu-keybindings').focus({ preventScroll: true });
  }

  show(): void {
    this.keyPanel.close();
    this.page('account');
    this.element.showModal();
    this.button('#menu-account-tab').focus({ preventScroll: true });
  }

  hide(): void {
    // close 事件异步派发；离开面板的当下就移除密码，避免残留到下一帧。
    this.keyPanel.close();
    this.password.reset();
    this.element.close();
  }

  private page(page: MenuPage): void {
    this.currentPage = page;
    this.password.reset();
    if (page !== 'keys') this.keyPanel.close();
    if (page === 'system') this.updateCamera();
    const id = 'menu-' + page;
    for (const section of this.element.querySelectorAll('section')) section.hidden = section.id !== id;
    this.element.querySelector<HTMLElement>('.menu-tabs')!.hidden = page === 'confirm' || page === 'password' || page === 'keys';
    for (const tab of this.element.querySelectorAll<HTMLButtonElement>('.menu-tabs button')) {
      const selected = tab.getAttribute('aria-controls') === id;
      tab.ariaSelected = String(selected);
      tab.tabIndex = selected ? 0 : -1;
    }
    this.element.querySelector('.menu-pages')!.scrollTop = 0;
  }

  private button(selector: string): HTMLButtonElement {
    return this.element.querySelector<HTMLButtonElement>(selector)!;
  }
}
