import {
  assignKeyBinding, defaultKeyBindings, displayKey, eventKeyCode, isAssignableCode, KEY_ACTIONS,
  KEY_GROUPS, keyActionLabel, normalizeKeyBindings,
} from './keyBindings';
import type { KeyActionId, KeyActionInfo, KeyBindings } from './keyBindings';

interface Row {
  button: HTMLButtonElement;
  key: HTMLElement;
  info: KeyActionInfo;
}

/** 系统设置里的电脑按键页：点击功能后按新键，同键交换，Esc 取消录制。 */
export class KeybindingPanel {
  private bindings: KeyBindings = defaultKeyBindings();
  private capturing: KeyActionId | null = null;
  private readonly rows = new Map<KeyActionId, Row>();
  private readonly status: HTMLElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly backButton: HTMLButtonElement;
  onChange?: (bindings: KeyBindings) => void;
  onBack?: () => void;

  constructor(root: HTMLElement) {
    root.classList.add('keybinding-panel');
    const head = document.createElement('header');
    head.className = 'keybinding-head';
    const title = document.createElement('h3');
    title.id = 'menu-keys-title';
    title.textContent = '电脑按键';
    const intro = document.createElement('p');
    intro.className = 'keybinding-intro';
    intro.textContent = '点击任意功能后按下新按键。相同按键会自动交换两个功能；录制时按 Esc 取消。';
    head.append(title, intro);

    this.status = document.createElement('p');
    this.status.className = 'keybinding-status';
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');

    const groups = document.createElement('div');
    groups.className = 'keybinding-groups';
    for (const group of KEY_GROUPS) {
      const section = document.createElement('div');
      section.className = 'keybinding-group';
      const heading = document.createElement('h4');
      heading.textContent = group.label;
      const grid = document.createElement('div');
      grid.className = 'keybinding-grid';
      for (const action of group.actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'keybinding-row';
        button.dataset.action = action.id;
        button.title = action.hint;
        const name = document.createElement('span');
        name.className = 'keybinding-name';
        name.textContent = action.label;
        const key = document.createElement('kbd');
        button.append(name, key);
        button.addEventListener('click', () => this.startCapture(action.id));
        this.rows.set(action.id, { button, key, info: action });
        grid.append(button);
      }
      section.append(heading, grid);
      groups.append(section);
    }

    const footer = document.createElement('footer');
    footer.className = 'menu-footer keybinding-footer';
    this.resetButton = document.createElement('button');
    this.resetButton.type = 'button';
    this.resetButton.className = 'menu-action';
    this.resetButton.textContent = '恢复默认按键';
    this.resetButton.onclick = () => this.resetToDefaults();
    this.backButton = document.createElement('button');
    this.backButton.type = 'button';
    this.backButton.className = 'menu-action primary';
    this.backButton.textContent = '返回设置';
    this.backButton.onclick = () => { this.close(); this.onBack?.(); };
    footer.append(this.resetButton, this.backButton);

    root.append(head, this.status, groups, footer);
    this.render();
  }

  get recording(): boolean {
    return this.capturing !== null;
  }

  setBindings(bindings: KeyBindings): void {
    const next = normalizeKeyBindings(bindings);
    const same = KEY_ACTIONS.every(action => this.bindings[action.id] === next[action.id]);
    if (same) return;
    this.stopCapture();
    this.bindings = next;
    this.setStatus('');
    this.render();
  }

  open(): void {
    this.stopCapture();
    this.render();
    this.setStatus('点击任意功能后按下新按键。');
  }

  close(): void {
    this.stopCapture();
  }

  focusFirst(): void {
    const first = this.rows.values().next().value as Row | undefined;
    first?.button.focus({ preventScroll: true });
  }

  cancelCapture(): void {
    const id = this.capturing;
    if (!id) return;
    this.stopCapture();
    this.render();
    this.setStatus('已取消。');
    this.rows.get(id)?.button.focus({ preventScroll: true });
  }

  private startCapture(id: KeyActionId): void {
    if (this.capturing === id) {
      this.cancelCapture();
      return;
    }
    this.stopCapture();
    this.capturing = id;
    document.addEventListener('keydown', this.onKeyDown, true);
    this.render();
    this.setStatus(`正在设置「${keyActionLabel(id)}」：请按下新按键，Esc 取消。`);
    this.rows.get(id)?.button.focus({ preventScroll: true });
  }

  private stopCapture(): void {
    if (this.capturing) this.rows.get(this.capturing)?.button.classList.remove('recording');
    this.capturing = null;
    document.removeEventListener('keydown', this.onKeyDown, true);
  }

  private setStatus(text: string): void {
    this.status.textContent = text;
  }

  private render(): void {
    for (const [id, row] of this.rows) {
      const recording = this.capturing === id;
      const code = this.bindings[id];
      row.button.classList.toggle('recording', recording);
      row.button.setAttribute('aria-pressed', String(recording));
      row.key.textContent = recording ? '请按键' : displayKey(code);
      row.button.setAttribute(
        'aria-label',
        recording ? `${row.info.label}：请按下新按键` : `${row.info.label}：${displayKey(code)}，点击修改`,
      );
    }
  }

  private resetToDefaults(): void {
    this.stopCapture();
    this.bindings = defaultKeyBindings();
    this.setStatus('已恢复默认按键。');
    this.render();
    this.focusFirst();
    this.onChange?.({ ...this.bindings });
  }

  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    const id = this.capturing;
    if (!id) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.repeat || ev.isComposing || ev.keyCode === 229) return;
    const code = eventKeyCode(ev);
    if (code === 'Escape' && id !== 'cancel') {
      this.cancelCapture();
      return;
    }
    if (!isAssignableCode(id, code)) {
      this.setStatus('这个按键不能用于此功能，请按其他按键。');
      return;
    }
    const result = assignKeyBinding(this.bindings, id, code);
    if (!result) return;
    if (result.conflictWith) {
      this.setStatus(`「${displayKey(code)}」已用于「${keyActionLabel(result.conflictWith)}」，请先更改该功能。`);
      return;
    }
    this.bindings = result.bindings;
    const swapped = result.swappedWith;
    this.capturing = null;
    document.removeEventListener('keydown', this.onKeyDown, true);
    this.render();
    const label = keyActionLabel(id);
    if (swapped) {
      this.setStatus(`「${label}」改为 ${displayKey(code)}，「${keyActionLabel(swapped)}」改为 ${displayKey(this.bindings[swapped])}。`);
    } else {
      this.setStatus(`「${label}」已改为 ${displayKey(code)}。`);
    }
    this.rows.get(id)?.button.focus({ preventScroll: true });
    this.onChange?.({ ...this.bindings });
  };
}