import { Matrix4, Vector3 } from 'three';
import type { Camera, Object3D, Scene, WebGLRenderer } from 'three';
import type { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

interface LabelState {
  display: string;
  hasPosition: boolean;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  angle: number;
  zIndex: number;
  distance: number;
}

const states = new WeakMap<HTMLElement, LabelState>();
const _vector = new Vector3();
const _viewMatrix = new Matrix4();
const _viewProjectionMatrix = new Matrix4();

function isLabel(object: Object3D): object is CSS2DObject {
  return (object as CSS2DObject & { isCSS2DObject?: boolean }).isCSS2DObject === true;
}

function stateOf(element: HTMLElement): LabelState {
  let state = states.get(element);
  if (!state) {
    state = { display: '?', hasPosition: false, cx: 0, cy: 0, tx: 0, ty: 0, angle: 0, zIndex: -1, distance: 0 };
    states.set(element, state);
  }
  return state;
}

function compareZOrder(a: CSS2DObject, b: CSS2DObject): number {
  if (a.renderOrder !== b.renderOrder) return b.renderOrder - a.renderOrder;
  return states.get(a.element)!.distance - states.get(b.element)!.distance;
}

/**
 * 替代 three 的 CSS2DRenderer：同样把 CSS2DObject 投影到屏幕，但缓存每个标签上一次写入的
 * display、transform 与 zIndex，只在变化时写 DOM；一次遍历同时收集可见标签用于层级排序。
 */
export class LabelRenderer {
  readonly domElement = document.createElement('div');
  sortObjects = true;
  private width = 0;
  private height = 0;
  private widthHalf = 0;
  private heightHalf = 0;
  private readonly visible: CSS2DObject[] = [];

  constructor() {
    this.domElement.style.overflow = 'hidden';
  }

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.widthHalf = width / 2;
    this.heightHalf = height / 2;
    this.domElement.style.width = width + 'px';
    this.domElement.style.height = height + 'px';
  }

  render(scene: Object3D, camera: Camera, updateMatrices = true): void {
    if (updateMatrices) {
      if (scene.matrixWorldAutoUpdate === true) scene.updateMatrixWorld();
      if (camera.parent === null && camera.matrixWorldAutoUpdate === true) camera.updateMatrixWorld();
    }

    _viewMatrix.copy(camera.matrixWorldInverse);
    _viewProjectionMatrix.multiplyMatrices(camera.projectionMatrix, _viewMatrix);

    const visible = this.visible;
    visible.length = 0;
    this.renderObject(scene, scene, camera, visible);
    if (!this.sortObjects || visible.length === 0) return;
    if (visible.length > 1) visible.sort(compareZOrder);
    const count = visible.length;
    for (let i = 0; i < count; i++) {
      const element = visible[i]!.element;
      const state = states.get(element)!;
      const zIndex = count - i;
      if (state.zIndex !== zIndex) {
        state.zIndex = zIndex;
        element.style.zIndex = String(zIndex);
      }
    }
  }

  private renderObject(object: Object3D, scene: Object3D, camera: Camera, visible: CSS2DObject[]): void {
    // 模型、骨骼和实例批次子树不包含标签，跳过整棵子树避免每帧遍历上万个节点。
    if ((object.userData as { noLabels?: boolean } | undefined)?.noLabels) return;
    if (object.visible === false) {
      this.hideObject(object);
      return;
    }
    if (isLabel(object)) {
      const label = object;
      const element = label.element;
      const state = stateOf(element);
      const world = object.matrixWorld.elements;
      _vector.set(world[12]!, world[13]!, world[14]!).applyMatrix4(_viewProjectionMatrix);
      const shown = _vector.z >= -1 && _vector.z <= 1 && object.layers.test(camera.layers);
      const tx = _vector.x * this.widthHalf + this.widthHalf;
      const ty = -_vector.y * this.heightHalf + this.heightHalf;
      // 画面外的标签直接隐藏，减少浏览器合成和布局开销，重新入画时恢复。
      const onScreen = tx >= -160 && tx <= this.width + 160 && ty >= -160 && ty <= this.height + 160;
      const display = shown && onScreen ? '' : 'none';
      if (state.display !== display) {
        state.display = display;
        element.style.display = display;
      }
      if (shown && onScreen) {
        label.onBeforeRender(this as unknown as WebGLRenderer, scene as Scene, camera);
        const cx = 100 * label.center.x;
        const cy = 100 * label.center.y;
        const angle = -label.rotation2D;
        const originChanged = !state.hasPosition || state.cx !== cx || state.cy !== cy;
        if (originChanged) {
          state.hasPosition = true;
          state.cx = cx; state.cy = cy;
          element.style.transformOrigin = `${cx}% ${cy}%`;
        }
        if (originChanged || state.angle !== angle || state.tx !== tx || state.ty !== ty) {
          state.angle = angle; state.tx = tx; state.ty = ty;
          element.style.transform = `translate(${-cx}%, ${-cy}%) translate(${tx}px, ${ty}px) rotate(${angle}rad)`;
        }
        if (element.parentNode !== this.domElement) this.domElement.appendChild(element);
        label.onAfterRender(this as unknown as WebGLRenderer, scene as Scene, camera);
        const cameraWorld = camera.matrixWorld.elements;
        const dx = world[12]! - cameraWorld[12]!;
        const dy = world[13]! - cameraWorld[13]!;
        const dz = world[14]! - cameraWorld[14]!;
        state.distance = dx * dx + dy * dy + dz * dz;
        visible.push(label);
      }
    }
    const children = object.children;
    for (let i = 0, length = children.length; i < length; i++) this.renderObject(children[i]!, scene, camera, visible);
  }

  private hideObject(object: Object3D): void {
    if ((object.userData as { noLabels?: boolean } | undefined)?.noLabels) return;
    if (isLabel(object)) {
      const element = object.element;
      const state = stateOf(element);
      if (state.display !== 'none') {
        state.display = 'none';
        element.style.display = 'none';
      }
    }
    const children = object.children;
    for (let i = 0, length = children.length; i < length; i++) this.hideObject(children[i]!);
  }
}
