import { windMaterial } from './ecology';
import { fadeOccluder } from './relief';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { awningMesh, canopyValance, gableMesh, roofShell } from './architectureMesh';
import { rockMaterial, rockMesh, rockSurface } from './rockMeshes';
import type { RockShape } from './rockMeshes';
import { paintBark, paintFoliage, paintPlaster, paintRoofTiles } from './scenePaint';
import { barkTrunk, broadleafCrown, pineBough } from './treeMeshes';
import type { NatureAssets, NatureVariant } from './natureAssets';

// 更大的合批区块能明显减少每帧绘制调用，实例仍按单个包围盒裁剪，画面不变。
const CHUNK_SIZE = 32;
const WIND_MARGIN = .16;
const SHADOW_MARGIN = .5;
// 低角度光线下，边缘实例的过滤阴影也可能落进画面。整批和单个实例取同一余量。
function clipMargin(mesh: THREE.InstancedMesh) {
  return WIND_MARGIN + (mesh.castShadow ? SHADOW_MARGIN : 0);
}
/** 无昼夜参数的旧场景按原来的投影方向裁剪。 */
export const DEFAULT_SUN = { x: -35 / 60, z: 25 / 60 };
export type LightSlope = Readonly<typeof DEFAULT_SUN>;

/** 对每个视锥面同时检查物件和它沿光线落到地面的影子。光源会转动，不能烘焙一个固定方向的包围盒。 */
export function inView(frustum: THREE.Frustum, bounds: THREE.Box3, sun?: LightSlope) {
  if (!sun) return frustum.intersectsBox(bounds);
  const { min, max } = bounds;
  const floor = Math.min(-.05, min.y);
  const height = max.y - floor;
  for (const plane of frustum.planes) {
    const { x, y, z } = plane.normal;
    const atFloor = x * (x > 0 ? max.x : min.x) + z * (z > 0 ? max.z : min.z) + floor * y + plane.constant;
    if (atFloor + height * Math.max(0, y, -x * sun.x - z * sun.z) < 0) return false;
  }
  return true;
}

/** 日月的正交投影比当前屏幕宽。只给这张阴影图增加主相机检查，保留画外投到屏内的影子。 */
export function clipShadowFrustum(shadow: THREE.Frustum, view: THREE.Frustum, sun: LightSlope): void {
  const insideLight = shadow.intersectsSphere.bind(shadow);
  const bounds = new THREE.Box3();
  // Three.js 每帧就地刷新光源视锥的平面，intersectsObject 传到这里的是当帧世界包围球。
  shadow.intersectsSphere = sphere => {
    if (!insideLight(sphere)) return false;
    if (view.intersectsSphere(sphere)) return true;
    sphere.getBoundingBox(bounds).expandByScalar(WIND_MARGIN + SHADOW_MARGIN);
    return inView(view, bounds, sun);
  };
}

/** 整个包围盒都在视锥内时无需逐个实例裁剪。 */
function insideFrustum(frustum: THREE.Frustum, bounds: THREE.Box3): boolean {
  const { min, max } = bounds;
  for (const plane of frustum.planes) {
    const { x, y, z } = plane.normal;
    const nearest = x * (x > 0 ? min.x : max.x) + y * (y > 0 ? min.y : max.y) + z * (z > 0 ? min.z : max.z) + plane.constant;
    if (nearest < 0) return false;
  }
  return true;
}

/** 与 Scenery.build 保持一致：只有会投影的物件进入阴影通道，其余草花、碎石和装饰不投影。 */
function shapeCastsShadow(shape: Shape, detail: boolean): boolean {
  const plant = shape === 'grass' || shape === 'fern' || shape === 'bloom';
  return shape !== 'contact' && shape !== 'glass' && shape !== 'gable' && shape !== 'valance'
    && shape !== 'pebble' && !plant && !detail;
}

type Vec3 = [number, number, number];
type Shape = 'box' | 'wood' | 'stone' | 'plaster' | 'gable' | 'roof' | 'awning' | 'valance' | 'glass'
  | 'trunk' | 'bark' | 'pine' | 'leaves' | 'produce' | 'grass' | 'fern' | 'bloom' | 'contact' | RockShape;

interface Placement {
  yaw?: number;
  pitch?: number;
  roll?: number;
  detail?: boolean;
}

interface Part extends Placement {
  position: Vec3;
  size: Vec3;
  color: number;
}

type NatureLayer = 'tree' | 'rock' | 'plant' | 'gravel';

interface NaturePlacement {
  position: Vec3;
  size: Vec3;
  yaw: number;
}

/** 同一张地图的区块共用静态几何和材质，卸载区块时只释放实例。 */
export class SceneryResources {
  private readonly parts = new Map<Shape, { geometry: THREE.BufferGeometry; material: THREE.Material }>();
  readonly focus = new THREE.Vector3();
  private readonly occluders = new Map<THREE.Material, THREE.Material>();
  readonly windTime = { value: 0 };
  readonly windDetail = { value: 1 };
  private readonly crowns = new Map<THREE.Material, THREE.Material>();
  private readonly blades = new Map<THREE.Material, THREE.Material>();

  swaying(source: THREE.Material, tree: boolean): THREE.Material {
    const materials = tree ? this.crowns : this.blades;
    let material = materials.get(source);
    if (!material) {
      material = windMaterial(source, this.windTime, this.windDetail, tree);
      materials.set(source, material);
    }
    return material;
  }

  private mountain?: THREE.Material;
  get relief(): THREE.Material {
    return this.mountain ??= fadeOccluder(rockMaterial(this.mineral ??= rockSurface(), false), this.focus, true);
  }

  occluder(source: THREE.Material): THREE.Material {
    let material = this.occluders.get(source);
    if (!material) {
      material = fadeOccluder(source, this.focus);
      if (material !== source) this.occluders.set(source, material);
    }
    return material;
  }

  private plaster?: THREE.Texture;
  private mineral?: THREE.Texture;

  constructor(private readonly wood: THREE.Texture, private readonly dust: THREE.Texture) {}

  part(shape: Shape) {
    let part = this.parts.get(shape);
    if (!part) {
      part = { geometry: partGeometry(shape), material: this.material(shape) };
      this.parts.set(shape, part);
    }
    return part;
  }

  private material(shape: Shape): THREE.Material {
    switch (shape) {
      case 'box':
      case 'produce': return new THREE.MeshStandardMaterial({ roughness: 0.89 });
      case 'wood':
      case 'trunk': return new THREE.MeshStandardMaterial({ map: this.wood, roughness: 0.91 });
      case 'stone': return masonryMaterial(this.dust);
      case 'plaster':
      case 'gable': return new THREE.MeshStandardMaterial({ map: this.plaster ??= paintPlaster(), roughness: 0.97 });
      case 'awning':
      case 'valance': return new THREE.MeshStandardMaterial({ map: this.plaster ??= paintPlaster(), roughness: 1, side: THREE.DoubleSide });
      case 'rock':
      case 'slab':
      case 'pebble': return rockMaterial(this.mineral ??= rockSurface(), shape === 'pebble');
      case 'roof': return new THREE.MeshStandardMaterial({ map: paintRoofTiles(), roughness: 0.80 });
      case 'glass': return new THREE.MeshStandardMaterial({ roughness: 0.44, emissive: 0x9a581d, emissiveIntensity: 0.42 });
      case 'bark': return new THREE.MeshStandardMaterial({ map: paintBark(), roughness: 0.95 });
      case 'pine':
      case 'leaves': return new THREE.MeshStandardMaterial({
        map: paintFoliage(shape === 'pine'), roughness: 0.93, vertexColors: true, emissive: 0x101b10, side: THREE.DoubleSide,
      });
      case 'grass':
      case 'fern':
      case 'bloom': return new THREE.MeshStandardMaterial({ roughness: 1, side: THREE.DoubleSide, vertexColors: true });
      case 'contact': return new THREE.MeshBasicMaterial({ map: contactTexture(), transparent: true, depthWrite: false });
    }
  }

  dispose(): void {
    const textures = new Set<THREE.Texture>();
    for (const { geometry, material } of this.parts.values()) {
      const texture = (material as THREE.MeshStandardMaterial).map;
      if (texture && texture !== this.wood && texture !== this.dust) textures.add(texture);
      geometry.dispose();
      material.dispose();
    }
    for (const texture of textures) texture.dispose();
    this.mountain?.dispose();
    for (const materials of [this.crowns, this.blades, this.occluders])
      for (const material of materials.values()) material.dispose();
    this.occluders.clear();
    this.mineral?.dispose();
    this.parts.clear();
  }
}

// 只收纳已烘焙的地形和静态实例。风和逐实例裁剪只改着色器或实例缓冲。
class SceneryGroup extends THREE.Group {
  private readonly world = new THREE.Matrix4();
  private dirty = true;

  constructor() {
    super();
    this.addEventListener('childadded', () => { this.dirty = true; });
  }

  override updateMatrixWorld(_force?: boolean): void {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.parent) this.world.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    else this.world.copy(this.matrix);
    if (!this.dirty && this.world.equals(this.matrixWorld)) {
      this.matrixWorldNeedsUpdate = false;
      return;
    }
    this.dirty = false;
    super.updateMatrixWorld(true);
  }
}

/** 每个物件只建一套精细实例，实例变换已在世界坐标系下。 */
export class Scenery {
  readonly group = new SceneryGroup();
  private relief?: THREE.Mesh;
  addRelief(geometry: THREE.BufferGeometry, resources: SceneryResources): void {
    this.relief = new THREE.Mesh(geometry, resources.relief);
    this.relief.castShadow = this.relief.receiveShadow = true;
    this.group.add(this.relief);
  }

  private readonly batches: { mesh: THREE.InstancedMesh; bounds: THREE.Box3; clip?: InstanceClip; castShadow: boolean }[] = [];
  private readonly parts = new Map<string, { shape: Shape; detail: boolean; entries: Part[] }>();
  private readonly natureBatches = new Map<string, { layer: NatureLayer; variant: NatureVariant; entries: NaturePlacement[] }>();

  constructor(private readonly nature: NatureAssets | null = null, private readonly batchSize = CHUNK_SIZE) {
    this.group.userData.noLabels = true;
    // 实例使用世界坐标，容器本身固定在原点，不需要每帧更新变换。
    this.group.updateMatrix();
    this.group.matrixAutoUpdate = false;
  }

  /** 区块整体离开视野时直接隐藏，省掉逐批次的视锥裁剪。 */
  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  add(shape: Shape, position: Vec3, size: Vec3, color: number, placement: Placement = {}): void {
    const { detail = false } = placement;
    // 同一批景物按所属区块大小合并：主地图 32 米，外围 64 米整块合成一批，实例仍逐个按包围盒裁剪，画面不变。
    const cell = this.batchSize;
    const key = `${shape}:${Math.floor(position[0] / cell)}:${Math.floor(position[2] / cell)}:${detail}`;
    const part = { position, size, color, ...placement };
    const group = this.parts.get(key);
    if (group) group.entries.push(part);
    else this.parts.set(key, { shape, detail, entries: [part] });
  }

  /** 仅在指定的素材缺失时，由调用方为该物件放置备用模型。 */
  addNature(layer: NatureLayer, name: string, position: Vec3, size: Vec3, yaw: number): boolean {
    const variant = this.natureVariant(layer, name);
    if (!variant?.parts.length) return false;
    const cell = this.batchSize;
    const key = `${layer}:${Math.floor(position[0] / cell)}:${Math.floor(position[2] / cell)}:${name}`;
    const entry = { position, size, yaw };
    const batch = this.natureBatches.get(key);
    if (batch) batch.entries.push(entry);
    else this.natureBatches.set(key, { layer, variant, entries: [entry] });
    return true;
  }

  build(resources: SceneryResources): void {
    const transform = new THREE.Object3D();
    const color = new THREE.Color();
    for (const { shape, detail, entries } of this.parts.values()) {
      const plant = shape === 'grass' || shape === 'fern' || shape === 'bloom';
      const { geometry, material } = resources.part(shape);
      const mesh = new THREE.InstancedMesh(geometry, plant ? resources.swaying(material, false) : material, entries.length);
      mesh.castShadow = shapeCastsShadow(shape, detail);
      // 草叶与花丛不接收阴影，省去大面积透明贴图上的阴影采样。
      mesh.receiveShadow = shape !== 'contact' && shape !== 'glass' && !plant;
      entries.forEach(({ position, size, color: tone, yaw = 0, pitch = 0, roll = 0 }, index) => {
        transform.position.set(...position);
        transform.scale.set(...size);
        transform.rotation.set(pitch, yaw, roll, 'YXZ');
        transform.updateMatrix();
        mesh.setMatrixAt(index, transform.matrix);
        mesh.setColorAt(index, color.setHex(tone));
      });
      this.addBatch(mesh);
    }
    for (const { layer, variant, entries } of this.natureBatches.values()) {
      for (const part of variant.parts) {
        const small = layer === 'plant' || layer === 'gravel';
        const adapt = (m: THREE.Material) => {
          if (layer === 'plant') return resources.swaying(m, false);
          if (small) return m;
          const occluding = resources.occluder(m);
          return layer === 'tree' ? resources.swaying(occluding, true) : occluding;
        };
        const material = Array.isArray(part.material) ? part.material.map(adapt) : adapt(part.material);
        const mesh = new THREE.InstancedMesh(part.geometry, material, entries.length);
        mesh.castShadow = part.castsShadow && !small;
        mesh.receiveShadow = layer !== 'plant';
        entries.forEach((entry, index) => {
          transform.position.set(...entry.position);
          transform.scale.set(...entry.size);
          transform.rotation.set(0, entry.yaw, 0);
          transform.updateMatrix();
          mesh.setMatrixAt(index, transform.matrix);
        });
        this.addBatch(mesh);
      }
    }
    this.parts.clear();
    this.natureBatches.clear();
  }

  private addBatch(mesh: THREE.InstancedMesh): void {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    // 实例包围盒与整批范围在同一次遍历里算完，省掉 three 再逐实例求包围球和包围盒的两遍循环。
    const box = new THREE.Box3();
    const clip = mesh.count >= 3 ? new InstanceClip(mesh, box) : undefined;
    if (clip) {
      mesh.boundingBox = box;
      const sphere = new THREE.Sphere();
      box.getBoundingSphere(sphere);
      // 渲染器仍按主相机和阴影通道分别检查包围球，只需留出随风摇动的距离。
      sphere.radius += WIND_MARGIN;
      mesh.boundingSphere = sphere;
    } else {
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      mesh.boundingSphere!.radius += WIND_MARGIN;
    }
    const bounds = mesh.boundingBox!.clone().expandByScalar(clipMargin(mesh));
    if (clip) {
      // 移动镜头时只有少量边界实例进出视野，动态缓冲配合局部更新范围，避免每帧整批重新上传。
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
    }
    this.batches.push({ mesh, bounds, clip, castShadow: mesh.castShadow });
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
  }

  /** 离玩家超过阴影相机覆盖范围的整批实例关闭投影，主画面仍正常显示。 */
  update(frustum: THREE.Frustum, sun: LightSlope = DEFAULT_SUN, shadow?: { x: number; z: number; range: number }): void {
    for (const { mesh, bounds, clip, castShadow } of this.batches) {
      let casts = castShadow;
      if (casts && shadow) {
        const dx = shadow.x < bounds.min.x ? bounds.min.x - shadow.x : shadow.x > bounds.max.x ? shadow.x - bounds.max.x : 0;
        const dz = shadow.z < bounds.min.z ? bounds.min.z - shadow.z : shadow.z > bounds.max.z ? shadow.z - bounds.max.z : 0;
        const height = bounds.max.y - Math.min(-.05, bounds.min.y);
        const reach = shadow.range + 2 + height * Math.max(Math.abs(sun.x), Math.abs(sun.z));
        casts = dx * dx + dz * dz <= reach * reach;
      }
      mesh.castShadow = casts;
      const slope = casts ? sun : undefined;
      const full = clip ? insideFrustum(frustum, bounds) : false;
      if (!full && !inView(frustum, bounds, slope)) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = !clip || clip.select(frustum, mesh, slope, full);
    }
  }

  private natureVariant(layer: NatureLayer, name: string): NatureVariant | undefined {
    if (layer === 'tree') return this.nature?.trees.get(name);
    if (layer === 'rock' || layer === 'gravel') return this.nature?.rocks.get(name);
    return this.nature?.plants.get(name);
  }

  dispose(): void {
    for (const { mesh } of this.batches) mesh.dispose();
    this.relief?.geometry.dispose();
    this.batches.length = 0;
    this.group.removeFromParent();
    this.group.clear();
  }
}

/** 仅在可见名单改变时上传数据。按原先顺序压紧颜色与矩阵，始终从完整副本恢复。 */
/** 扁平数组里的单个实例包围盒是否进入视锥，与 inView 判定一致。 */
function boxVisible(planes: THREE.Plane[], boxes: Float32Array, o: number, sun?: LightSlope): boolean {
  if (!sun) {
    for (let p = 0; p < planes.length; p++) {
      const plane = planes[p]!, n = plane.normal;
      const x = n.x > 0 ? boxes[o + 3]! : boxes[o]!;
      const y = n.y > 0 ? boxes[o + 4]! : boxes[o + 1]!;
      const z = n.z > 0 ? boxes[o + 5]! : boxes[o + 2]!;
      if (n.x * x + n.y * y + n.z * z + plane.constant < 0) return false;
    }
    return true;
  }
  const floor = Math.min(-.05, boxes[o + 1]!);
  const height = boxes[o + 4]! - floor;
  for (let p = 0; p < planes.length; p++) {
    const plane = planes[p]!, n = plane.normal;
    const x = n.x > 0 ? boxes[o + 3]! : boxes[o]!;
    const z = n.z > 0 ? boxes[o + 5]! : boxes[o + 2]!;
    const atFloor = n.x * x + n.z * z + floor * n.y + plane.constant;
    if (atFloor + height * Math.max(0, n.y, -n.x * sun.x - n.z * sun.z) < 0) return false;
  }
  return true;
}

class InstanceClip {
  private readonly transforms: Float32Array;
  private readonly colors?: Float32Array;
  /** 每个实例 6 个浮点数：minX, minY, minZ, maxX, maxY, maxZ。 */
  private readonly boxes: Float32Array;
  private readonly count: number;
  private readonly visible: Int32Array;
  private clipped = false;

  constructor(mesh: THREE.InstancedMesh, union?: THREE.Box3) {
    const source = mesh.instanceMatrix.array;
    this.transforms = new Float32Array(source);
    if (mesh.instanceColor) this.colors = new Float32Array(mesh.instanceColor.array);
    this.count = mesh.count;
    this.visible = new Int32Array(this.count);
    this.boxes = new Float32Array(this.count * 6);
    const margin = clipMargin(mesh);
    const local = mesh.geometry.boundingBox!;
    // 直接按矩阵元素变换局部包围盒的中心与半尺寸，结果与 Box3.applyMatrix4 一致，省去逐角点和临时对象。
    const cx = (local.min.x + local.max.x) * .5, cy = (local.min.y + local.max.y) * .5, cz = (local.min.z + local.max.z) * .5;
    const hx = (local.max.x - local.min.x) * .5, hy = (local.max.y - local.min.y) * .5, hz = (local.max.z - local.min.z) * .5;
    for (let i=0; i<this.count; i++) {
      this.visible[i]=i;
      const m = i * 16, o = i * 6;
      const x = source[m]!, y = source[m + 1]!, z = source[m + 2]!;
      const u = source[m + 4]!, v = source[m + 5]!, w = source[m + 6]!;
      const p = source[m + 8]!, q = source[m + 9]!, r = source[m + 10]!;
      const wx = x * cx + u * cy + p * cz + source[m + 12]!;
      const wy = y * cx + v * cy + q * cz + source[m + 13]!;
      const wz = z * cx + w * cy + r * cz + source[m + 14]!;
      const ex0 = Math.abs(x) * hx + Math.abs(u) * hy + Math.abs(p) * hz;
      const ey0 = Math.abs(y) * hx + Math.abs(v) * hy + Math.abs(q) * hz;
      const ez0 = Math.abs(z) * hx + Math.abs(w) * hy + Math.abs(r) * hz;
      if (union) {
        if (wx - ex0 < union.min.x) union.min.x = wx - ex0;
        if (wy - ey0 < union.min.y) union.min.y = wy - ey0;
        if (wz - ez0 < union.min.z) union.min.z = wz - ez0;
        if (wx + ex0 > union.max.x) union.max.x = wx + ex0;
        if (wy + ey0 > union.max.y) union.max.y = wy + ey0;
        if (wz + ez0 > union.max.z) union.max.z = wz + ez0;
      }
      const ex = ex0 + margin, ey = ey0 + margin, ez = ez0 + margin;
      this.boxes[o] = wx - ex; this.boxes[o + 1] = wy - ey; this.boxes[o + 2] = wz - ez;
      this.boxes[o + 3] = wx + ex; this.boxes[o + 4] = wy + ey; this.boxes[o + 5] = wz + ez;
    }
  }

  select(frustum: THREE.Frustum, mesh: THREE.InstancedMesh, sun?: LightSlope, full = false) {
    // 整批都在画面内时直接恢复完整实例，省掉逐个包围盒的裁剪和拷贝。
    if (full) {
      if (this.clipped) {
        const matrix = mesh.instanceMatrix;
        matrix.array.set(this.transforms);
        matrix.clearUpdateRanges();
        matrix.needsUpdate = true;
        if (this.colors) {
          const color = mesh.instanceColor!;
          color.array.set(this.colors);
          color.clearUpdateRanges();
          color.needsUpdate = true;
        }
        for (let i=0;i<this.count;i++) this.visible[i]=i;
        this.clipped = false;
      }
      mesh.count = this.count;
      return true;
    }
    const planes = frustum.planes;
    let count=0, first=this.count, last=-1;
    const target = mesh.instanceMatrix.array;
    const targetColor = mesh.instanceColor?.array;
    for (let i=0, o=0; i<this.count; i++, o+=6) {
      if (!boxVisible(planes, this.boxes, o, sun)) continue;
      if (this.visible[count] !== i) {
        this.visible[count] = i;
        const from = 16 * i, to = 16 * count;
        for (let k = 0; k < 16; k++) target[to + k] = this.transforms[from + k]!;
        if (targetColor && this.colors) {
          const cf = 3 * i, ct = 3 * count;
          targetColor[ct] = this.colors[cf]!; targetColor[ct + 1] = this.colors[cf + 1]!; targetColor[ct + 2] = this.colors[cf + 2]!;
        }
        if (count < first) first = count;
        if (count > last) last = count;
      }
      count++;
    }
    if (last >= first) {
      // 只上传发生变化的实例区间，镜头移动时通常只有边界上的少量实例。
      const matrix = mesh.instanceMatrix;
      matrix.addUpdateRange(first * 16, (last - first + 1) * 16);
      matrix.needsUpdate = true;
      if (this.colors) {
        const color = mesh.instanceColor!;
        color.addUpdateRange(first * 3, (last - first + 1) * 3);
        color.needsUpdate = true;
      }
      this.clipped = true;
    } else if (count !== this.count) {
      this.clipped = true;
    }
    mesh.count = count;
    return count > 0;
  }
}

function partGeometry(shape: Shape): THREE.BufferGeometry {
  switch (shape) {
    case 'box':
    case 'wood':
    case 'glass':
    case 'plaster': return new THREE.BoxGeometry(1, 1, 1);
    case 'stone': return new RoundedBoxGeometry(1, 1, 1, 1, 0.055);
    case 'trunk': return new THREE.CylinderGeometry(0.3, 0.5, 1, 7);
    case 'bark': return barkTrunk(false);
    case 'pine': return pineBough(false);
    case 'leaves': return broadleafCrown(false);
    case 'rock':
    case 'slab':
    case 'pebble': return rockMesh(shape, false);
    case 'produce': return new THREE.DodecahedronGeometry(0.5, 0);
    case 'grass': return bladeGeometry(0.075);
    case 'fern': return bladeGeometry(0.18);
    case 'bloom': return bloomGeometry();
    case 'contact': return new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    case 'roof': return roofShell(false);
    case 'gable': return gableMesh();
    case 'awning': return awningMesh();
    case 'valance': return canopyValance();
  }
}

function shadeLeaves(geometry: THREE.BufferGeometry, bottom: number): THREE.BufferGeometry {
  const positions = geometry.getAttribute('position');
  const colors = new Float32Array(positions.count * 3);
  for (let i = 0; i < positions.count; i++) {
    const tint = THREE.MathUtils.lerp(bottom, 1.15, THREE.MathUtils.clamp(positions.getY(i) + 0.5, 0, 1));
    colors.set([tint * 0.98, tint, tint * 0.94], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function bladeGeometry(breadth: number): THREE.BufferGeometry {
  const vertices: number[] = [];
  for (let i = 0; i < 7; i++) {
    const angle = i * 2.39996;
    const x = Math.cos(angle);
    const z = Math.sin(angle);
    const span = 0.24 + (i % 3) * 0.12;
    const h = 0.57 + (i % 4) * 0.13;
    const blade = (at: number, y: number, edge: number): Vec3 => [x * at - z * edge, y, z * at + x * edge];
    const left = blade(0.04, 0, breadth * 0.42);
    const right = blade(0.04, 0, -breadth * 0.42);
    const tip = blade(span, h, 0);
    const bendLeft = blade(span * 0.36, h * 0.65, breadth * 0.60);
    const bendRight = blade(span * 0.36, h * 0.65, -breadth * 0.60);
    vertices.push(...left, ...right, ...bendLeft, ...bendLeft, ...right, ...bendRight, ...bendLeft, ...bendRight, ...tip);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  return shadeLeaves(geometry.translate(0, -0.35, 0), 0.68).translate(0, 0.35, 0);
}

function bloomGeometry(): THREE.BufferGeometry {
  const vertices: number[] = [];
  const colors: number[] = [];
  for (let petal = 0; petal < 5; petal++) {
    const a = (petal / 5) * Math.PI * 2;
    const x = Math.cos(a);
    const z = Math.sin(a);
    vertices.push(0, 0, 0, x * 0.36 - z * 0.24, 0.11, z * 0.36 + x * 0.24,
      x * 0.55, 0.18, z * 0.55, 0, 0, 0, x * 0.55, 0.18, z * 0.55,
      x * 0.36 + z * 0.24, 0.13, z * 0.36 - x * 0.24);
    colors.push(0.78, 0.68, 0.32, 0.98, 0.95, 0.82, 1.2, 1.17, 1.17,
      0.78, 0.68, 0.32, 1.2, 1.17, 1.17, 0.97, 0.91, 0.84);
  }
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  mesh.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  mesh.computeVertexNormals();
  return mesh;
}

function masonryMaterial(dust: THREE.Texture): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.98 });
  material.customProgramCacheKey = () => 'weathered-masonry';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uStoneGrain = { value: dust };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
      varying vec3 vBlock;
      varying float vBlockTop;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBlock = (instanceMatrix * vec4(position, 1.0)).xyz;
        vBlockTop = max(0.0, normal.y);
      `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vBlock;
      varying float vBlockTop;
      uniform sampler2D uStoneGrain;`)
      .replace('#include <map_fragment>', `
        vec2 grainUV = mix(vec2(vBlock.x + vBlock.z * 0.79, vBlock.y * 1.18), vBlock.xz, vBlockTop);
        float grit = texture2D(uStoneGrain, grainUV * 0.74).r;
        float weather = mix(0.72, 1.23, smoothstep(0.25, 0.46, grit));
        float damp = 1.0 - smoothstep(0.15, 1.36, vBlock.y);
        float moss = smoothstep(0.36, 0.445, grit) * (0.10 + vBlockTop * 0.63 + damp * 0.19);
        diffuseColor.rgb = mix(diffuseColor.rgb * weather, vec3(0.131, 0.174, 0.079), moss);
      `);
  };
  return material;
}

function contactTexture(): THREE.DataTexture {
  const side = 32;
  const data = new Uint8Array(side ** 2 * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const d = Math.hypot(x + 0.5 - side / 2, y + 0.5 - side / 2) / (side / 2);
      data[(y * side + x) * 4 + 3] = Math.round(61 * Math.max(0, 1 - d ** 2) ** 2);
    }
  }
  const texture = new THREE.DataTexture(data, side, side);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
