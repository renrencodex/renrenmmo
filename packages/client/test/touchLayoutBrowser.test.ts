import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hud } from '../src/hud';
import type { TouchLayoutState } from '../src/touchLayout';
import { setupHud } from './hudFixture';

const chromiumPath = process.env.MMO_AUTH_TEST_CHROMIUM;

describe.skipIf(!chromiumPath)('手机界面布局自定义', () => {
  let fixture: Awaited<ReturnType<typeof setupHud>>;
  beforeAll(async () => { fixture = await setupHud(chromiumPath!); }, 30_000);
  afterAll(async () => { await fixture?.browser.close(); });

  it('横屏拖动和缩放控件，旋转后保留各自布局并可恢复默认', async () => {
    const { page, handle } = await fixture.open(844, 390, true);
    try {
      await handle.evaluate((hud: Hud) => {
        hud.enterPlayer({ name: '游侠', classId: 'archer', level: 30 }, 'male');
        hud.setHp(90, 100);
        hud.chat.start('游侠', () => true);
        hud.openTouchLayoutEditor();
      });
      const read = () => handle.evaluate((hud: Hud) => {
        const box = (selector: string) => {
          const rect = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
          return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
        };
        const style = document.getElementById('hud')!.style;
        return {
          editing: hud.touchLayoutEditing,
          state: Reflect.get(hud, 'touchLayoutState') as TouchLayoutState,
          targets: [...document.querySelectorAll<HTMLElement>('.touch-layout-target')].map(el => el.dataset.touchLabel),
          selected: [...document.querySelectorAll<HTMLElement>('.touch-layout-target.selected')].map(el => el.dataset.touchLabel),
          current: document.querySelector('.touch-layout-current')!.textContent,
          size: document.querySelector('.touch-layout-size')!.textContent,
          editorHidden: document.querySelector<HTMLElement>('.touch-layout-editor')!.hidden,
          stick: box('.touch-stick'),
          actions: box('.touch-actions'),
          dock: box('.hud-dock'),
          transforms: {
            stick: style.getPropertyValue('--touch-stick-transform'),
            actions: style.getPropertyValue('--touch-actions-transform'),
            dock: style.getPropertyValue('--touch-dock-transform'),
          },
        };
      });

      const initial = await read();
      expect(initial.editing).toBe(true);
      expect(initial.editorHidden).toBe(false);
      expect(initial.targets).toEqual(['底部操作栏', '摇杆', '战斗键']);
      expect(initial.selected).toEqual(['底部操作栏']);
      expect(initial.current).toBe('已选：底部操作栏');
      expect(initial.size).toBe('100%');

      const client = await page.context().newCDPSession(page);
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) =>
        client.send('Input.dispatchTouchEvent', {
          type, touchPoints: x === undefined || y === undefined ? [] : [{ x, y, id: 1 }],
        });
      const drag = async (selector: string, dx: number, dy: number) => {
        const rect = await page.locator(selector).boundingBox();
        const x = rect!.x + rect!.width / 2;
        const y = rect!.y + rect!.height / 2;
        await touch('touchStart', x, y);
        await page.waitForTimeout(20);
        await touch('touchMove', x + dx / 2, y + dy / 2);
        await page.waitForTimeout(20);
        await touch('touchMove', x + dx, y + dy);
        await page.waitForTimeout(20);
        await touch('touchEnd');
        await page.waitForTimeout(30);
      };

      await drag('.touch-stick', 60, -30);
      const moved = await read();
      expect(moved.state.compact.stick.x).toBeCloseTo(60 / 844, 3);
      expect(moved.state.compact.stick.y).toBeCloseTo(-30 / 390, 3);
      expect(moved.stick.left - initial.stick.left).toBeCloseTo(60, 0);
      expect(moved.stick.top - initial.stick.top).toBeCloseTo(-30, 0);
      expect(moved.selected).toEqual(['摇杆']);
      expect(moved.transforms.stick).not.toBe('');

      await page.locator('.hud-dock').tap();
      await page.locator('.touch-layout-grow').tap();
      await page.waitForTimeout(30);
      const grown = await read();
      expect(grown.selected).toEqual(['底部操作栏']);
      expect(grown.size).toBe('110%');
      expect(grown.state.compact.dock.scale).toBe(1.1);
      expect(grown.dock.width / initial.dock.width).toBeCloseTo(1.1, 2);
      expect(grown.transforms.dock).not.toBe('');

      await page.locator('.touch-layout-done').tap();
      const closed = await read();
      expect(closed.editing).toBe(false);
      expect(closed.editorHidden).toBe(true);
      expect(closed.targets).toEqual([]);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(150);
      const portrait = await read();
      expect(portrait.transforms.stick).toBe('');
      expect(portrait.transforms.actions).toBe('');
      expect(portrait.transforms.dock).toBe('');

      await handle.evaluate((hud: Hud) => hud.openTouchLayoutEditor());
      const portraitEditor = await read();
      expect(portraitEditor.targets).toEqual(['底部操作栏']);
      expect(portraitEditor.current).toBe('已选：底部操作栏');
      expect(portraitEditor.size).toBe('100%');
      await page.locator('.touch-layout-grow').tap();
      await page.locator('.touch-layout-grow').tap();
      await page.waitForTimeout(30);
      const portraitGrown = await read();
      expect(portraitGrown.size).toBe('120%');
      expect(portraitGrown.state.touch.dock.scale).toBe(1.2);
      expect(portraitGrown.state.compact.dock.scale).toBe(1.1);
      await page.locator('.touch-layout-done').tap();

      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(120);
      const restored = await read();
      expect(restored.transforms.stick).not.toBe('');
      expect(restored.transforms.dock).not.toBe('');
      expect(restored.stick.left).toBeCloseTo(moved.stick.left, 0);
      expect(restored.dock.width).toBeCloseTo(grown.dock.width, 0);

      await handle.evaluate((hud: Hud) => hud.openTouchLayoutEditor());
      await page.locator('.touch-layout-reset').tap();
      const reset = await read();
      expect(reset.transforms.stick).toBe('');
      expect(reset.transforms.actions).toBe('');
      expect(reset.transforms.dock).toBe('');
      expect(reset.state.compact.stick).toEqual({ x: 0, y: 0, scale: 1 });
      expect(reset.size).toBe('100%');
      expect(reset.state.touch.dock.scale).toBe(1.2);
    } finally { await page.close(); }
  }, 30_000);
});