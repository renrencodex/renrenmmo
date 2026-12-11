import type { GameMap, Point } from '@mmo/shared';
import type { QuestMarker } from './minimap';

const SIDE = 720;

/** 全图只绘制已有地形底图；移动和寻路仍由游戏画面发起。 */
export class WorldMapPanel {
  readonly element = document.createElement('section');
  readonly canvas = document.createElement('canvas');
  onClose: (() => void) | null = null;
  private map: GameMap | null = null;
  private atlas: HTMLCanvasElement | ImageBitmap | null = null;
  private readonly ctx = this.canvas.getContext('2d');
  private questMarkers: readonly QuestMarker[] = [];
  private player: Point = { x: 512, z: 512 };
  private yaw = 0;
  private lastPlayerPaint = 0;
  private center: Point = { x: 512, z: 512 };
  private scale = 1;
  private readonly pointers = new Map<number, Point>();
  private lastPinch = 0;
  private lastMid: Point | null = null;

  constructor() {
    this.element.className = 'world-map game-panel';
    this.element.hidden = true;
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-label', '世界地图');
    const header = document.createElement('div');
    header.className = 'world-map-header';
    const title = document.createElement('strong'); title.textContent = '人人大陆 · 世界地图';
    const close = document.createElement('button'); close.type = 'button'; close.textContent = '关闭';
    close.setAttribute('aria-label', '关闭世界地图'); close.onclick = () => this.onClose?.();
    header.append(title, close);
    this.canvas.width = this.canvas.height = SIDE;
    this.canvas.setAttribute('aria-label', '可拖动查看世界地图，滚轮或双指缩放');
    const note = document.createElement('p');
    note.className = 'world-map-note';
    note.textContent = '中央方框是新手区域：河西为石溪，河东为晨渡；桥梁可以通行。';
    const controls = document.createElement('div'); controls.className = 'world-map-controls';
    for (const [label, action] of [
      ['◀', () => this.pan(-96, 0)], ['▲', () => this.pan(0, -96)],
      ['▼', () => this.pan(0, 96)], ['▶', () => this.pan(96, 0)],
      ['－', () => this.zoom(.8)], ['＋', () => this.zoom(1.25)],
      ['定位', () => { this.center = { ...this.player }; this.clamp(); this.draw(); }],
    ] as const) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
      button.setAttribute('aria-label', label === '＋' ? '放大地图' : label === '－' ? '缩小地图' : label === '定位' ? '定位本人' : `地图${label}移动`);
      button.onclick = action; controls.append(button);
    }
    this.element.append(header, this.canvas, note, controls);
    this.canvas.addEventListener('pointerdown', event => {
      event.preventDefault(); this.canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, this.pointer(event));
      this.lastPinch = 0; this.lastMid = null;
    });
    this.canvas.addEventListener('pointermove', event => {
      const previous = this.pointers.get(event.pointerId);
      if (!previous) return;
      const current = this.pointer(event);
      this.pointers.set(event.pointerId, current);
      if (this.pointers.size === 1) {
        this.center.x -= (current.x - previous.x) / this.scale;
        this.center.z -= (current.z - previous.z) / this.scale;
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const distance = Math.hypot(a.x - b.x, a.z - b.z);
        const midpoint = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
        if (this.lastPinch) this.zoom(distance / this.lastPinch, midpoint);
        if (this.lastMid) {
          this.center.x -= (midpoint.x - this.lastMid.x) / this.scale;
          this.center.z -= (midpoint.z - this.lastMid.z) / this.scale;
        }
        this.lastPinch = distance; this.lastMid = midpoint;
      }
      this.clamp(); this.draw();
    });
    const end = (event: PointerEvent) => { this.pointers.delete(event.pointerId); this.lastPinch = 0; this.lastMid = null; };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
    this.canvas.addEventListener('wheel', event => {
      event.preventDefault(); this.zoom(Math.exp(-event.deltaY * .001), this.pointer(event));
    }, { passive: false });
  }

  get open(): boolean { return !this.element.hidden; }

  setMap(map: GameMap, atlas: HTMLCanvasElement | ImageBitmap | null): void {
    this.map = map; this.atlas = atlas;
    this.center = { x: map.size / 2, z: map.size / 2 };
    this.scale = SIDE / map.size;
    this.draw();
  }

  setQuestMarkers(markers: readonly QuestMarker[]): void { this.questMarkers = markers; if (this.open) this.draw(); }

  setPlayer(x: number, z: number, yaw: number): void {
    if (x === this.player.x && z === this.player.z && yaw === this.yaw) return;
    this.player = { x, z }; this.yaw = yaw;
    if (!this.open) return;
    const now = performance.now();
    if (now - this.lastPlayerPaint >= 100) { this.lastPlayerPaint = now; this.draw(); }
  }

  show(): void {
    if (!this.map || !this.atlas) return;
    this.element.hidden = false;
    this.center = { x: this.map.size / 2, z: this.map.size / 2 };
    this.scale = SIDE / this.map.size;
    this.draw();
  }

  hide(): void { this.element.hidden = true; this.pointers.clear(); }

  private pointer(event: MouseEvent): Point {
    const box = this.canvas.getBoundingClientRect();
    return { x: (event.clientX - box.left) * SIDE / box.width,
      z: (event.clientY - box.top) * SIDE / box.height };
  }

  private pan(x: number, z: number): void { this.center.x += x; this.center.z += z; this.clamp(); this.draw(); }

  private zoom(factor: number, focus: Point = { x: SIDE / 2, z: SIDE / 2 }): void {
    if (!this.map) return;
    const beforeX = this.center.x + (focus.x - SIDE / 2) / this.scale;
    const beforeZ = this.center.z + (focus.z - SIDE / 2) / this.scale;
    this.scale = Math.max(SIDE / this.map.size, Math.min(SIDE * 8 / this.map.size, this.scale * factor));
    this.center.x = beforeX - (focus.x - SIDE / 2) / this.scale;
    this.center.z = beforeZ - (focus.z - SIDE / 2) / this.scale;
    this.clamp(); this.draw();
  }

  private clamp(): void {
    if (!this.map) return;
    const half = SIDE / (2 * this.scale);
    this.center.x = Math.max(half, Math.min(this.map.size - half, this.center.x));
    this.center.z = Math.max(half, Math.min(this.map.size - half, this.center.z));
  }

  private draw(): void {
    const { ctx, map, atlas } = this;
    if (!this.open || !ctx || !map || !atlas) return;
    const sx = (x: number) => SIDE / 2 + (x - this.center.x) * this.scale;
    const sz = (z: number) => SIDE / 2 + (z - this.center.z) * this.scale;
    ctx.clearRect(0, 0, SIDE, SIDE);
    ctx.fillStyle = '#15201b'; ctx.fillRect(0, 0, SIDE, SIDE);
    ctx.drawImage(atlas, sx(0), sz(0), map.size * this.scale, map.size * this.scale);
    const expansion = map.expansion;
    if (expansion) {
      const { core, riverCenters } = expansion;
      for (let z = core.z; z < core.z + core.d; z++) {
        const boundary = riverCenters[z];
        ctx.fillStyle = '#69bfa02b';
        ctx.fillRect(sx(core.x), sz(z), (boundary - core.x) * this.scale, Math.max(1, this.scale));
        ctx.fillStyle = '#72a9d12b';
        ctx.fillRect(sx(boundary), sz(z), (core.x + core.w - boundary) * this.scale, Math.max(1, this.scale));
      }
      ctx.strokeStyle = '#eed89e'; ctx.lineWidth = 2;
      ctx.strokeRect(sx(core.x), sz(core.z), core.w * this.scale, core.d * this.scale);
      ctx.fillStyle = '#fff3cb'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('石溪新手区', sx(470), sz(520));
      ctx.fillText('晨渡新手区', sx(605), sz(520));
      for (const [point, name] of [[expansion.relic, '北境桥'], [expansion.dragon, '南境桥']] as const) {
        ctx.fillStyle = '#f7cf79'; ctx.beginPath(); ctx.arc(sx(point.x), sz(point.z), 4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff2cc'; ctx.font = '12px sans-serif'; ctx.fillText(name, sx(point.x), sz(point.z) - 8);
      }
    }
    for (const marker of this.questMarkers) {
      ctx.fillStyle = marker.home ? '#91f3cf' : '#ffb86c';
      ctx.beginPath(); ctx.arc(sx(marker.x), sz(marker.z), 4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.save(); ctx.translate(sx(this.player.x), sz(this.player.z)); ctx.rotate(Math.PI - this.yaw);
    ctx.fillStyle = '#fff8dd'; ctx.strokeStyle = '#25291e'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(7, 7); ctx.lineTo(0, 3); ctx.lineTo(-7, 7); ctx.closePath();
    ctx.fill(); ctx.stroke(); ctx.restore();
  }
}
