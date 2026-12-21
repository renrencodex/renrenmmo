import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { outfitTargetBoneName } from './equipmentModels';

export interface EquipmentBinding { original: THREE.SkinnedMesh; bones: THREE.Bone[] }

// 身体更换时会创建新的模型根。只索引绑定时已存在的骨架，换装增加的挂件不能覆盖同名关节。
const rigs = new WeakMap<THREE.Object3D, Map<string, THREE.Bone | null>>();
const jointNames = new WeakMap<THREE.Skeleton, string[]>();

interface Palette { geometry: THREE.BufferGeometry; joints: number[] }
const palettes = new WeakMap<THREE.BufferGeometry, Palette | null>();

/** 保留每个顶点的四个索引（包括零权重项），只缩小绘制时上传的矩阵表。 */
function compactPalette(source: THREE.BufferGeometry, count: number): Palette | null {
  const attr = source.attributes.skinIndex;
  if (count > 256 || attr.normalized || attr.itemSize !== 4 || attr.count !== source.attributes.position.count ||
      Object.keys(source.morphAttributes).length) return null;
  const indices = new Uint8Array(attr.count * 4);
  const slots = new Int16Array(count).fill(-1), joints: number[] = [];
  for (let i = 0; i < attr.count; i++) for (let c = 0; c < 4; c++) {
    const id = attr.getComponent(i, c);
    if (!Number.isInteger(id) || id < 0 || id >= count) return null;
    if (slots[id] < 0) {
      slots[id] = joints.length;
      joints.push(id);
    }
    indices[i * 4 + c] = slots[id];
  }
  if (!joints.length || joints.length === count) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.attributes = { ...source.attributes, skinIndex: new THREE.BufferAttribute(indices, 4) };
  geometry.setIndex(source.index);
  geometry.groups = source.groups;
  geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
  function release(): void {
    source.removeEventListener('dispose', release);
    palettes.delete(source);
    geometry.attributes = { skinIndex: geometry.attributes.skinIndex };
    geometry.setIndex(null);
    geometry.dispose();
  }
  source.addEventListener('dispose', release);
  return { geometry, joints };
}

/** 全套装备校验通过后再压缩。即使复用索引，每个部件仍使用自己的逆绑定矩阵和角色骨骼。 */
export function equipmentSkin({ original, bones }: EquipmentBinding) {
  const source = original.geometry;
  let palette = palettes.get(source);
  if (palette === undefined) {
    palette = compactPalette(source, bones.length);
    palettes.set(source, palette);
  }
  const inverses = original.skeleton.boneInverses;
  if (palette && palette.joints.every(i => i < bones.length)) {
    return {
      geometry: palette.geometry,
      skeleton: new THREE.Skeleton(palette.joints.map(i => bones[i]), palette.joints.map(i => inverses[i].clone())),
    };
  }
  return { geometry: source, skeleton: new THREE.Skeleton(bones, inverses.map(m => m.clone())) };
}

function bodyNodes(target: THREE.Object3D): Map<string, THREE.Bone | null> {
  const cached = rigs.get(target);
  if (cached) return cached;
  const index = new Map<string, THREE.Bone | null>();
  target.traverse(node => {
    // 保留 getObjectByName 的首个命中规则，但不持有可被卸下的发型、背包等对象。
    if (node.name && !index.has(node.name)) index.set(node.name, node instanceof THREE.Bone ? node : null);
  });
  rigs.set(target, index);
  return index;
}

/** 先校验整个部件再创建副本，不能只挂上一片肩甲就宣布整件衣服已经遮住身体。 */
export function equipmentBindings(target: THREE.Object3D, source: THREE.Object3D, parts: readonly string[]): EquipmentBinding[] | null {
  const result: EquipmentBinding[] = [];
  const nodes = bodyNodes(target);
  for (const part of parts) {
    const wrapper = source.getObjectByName(part);
    if (!wrapper) return null;
    const meshes: THREE.Mesh[] = [];
    wrapper.traverse(child => { if (child instanceof THREE.Mesh) meshes.push(child); });
    if (!meshes.length) return null;
    for (const original of meshes) {
      if (!(original instanceof THREE.SkinnedMesh)) return null;
      const skeleton = original.skeleton;
      if (!skeleton?.bones.length || skeleton.bones.length !== skeleton.boneInverses.length ||
        !original.geometry.getAttribute('position') || !original.geometry.getAttribute('skinIndex') ||
        !original.geometry.getAttribute('skinWeight')) return null;
      const materials = Array.isArray(original.material) ? original.material : [original.material];
      if (!materials.length || materials.some(material => !(material instanceof THREE.MeshStandardMaterial))) return null;
      let names = jointNames.get(skeleton);
      if (!names) {
        const root = skeleton.bones[0].name;
        names = skeleton.bones.map(bone => outfitTargetBoneName(bone.name, root));
        jointNames.set(skeleton, names);
      }
      const bones: THREE.Bone[] = [];
      for (const name of names) {
        const targetBone = nodes.get(name);
        if (!targetBone) return null;
        bones.push(targetBone);
      }
      result.push({ original, bones });
    }
  }
  return result.length ? result : null;
}

/** 只释放实例在渲染时创建的骨骼纹理，共享的几何体和材质由各自所有者管理。 */
export function disposeSkeletons(root: THREE.Object3D): void {
  const skeletons = skeletonsIn(root);
  for (const skeleton of skeletons) skeleton.dispose();
}

/** 纯骨骼分支没有物体可绘制。Three.js 仍逐帧更新隐藏骨骼的世界矩阵和蒙皮。 */
export function skipBareBones(root: THREE.Object3D): () => void {
  const skipped = new Set<THREE.Object3D>();
  // 异步挂载物可能加到任意关节，只恢复通往这个关节的分支。
  function reveal({ target }: { target: THREE.Object3D }): void {
    for (let node: THREE.Object3D | null = target; node && skipped.delete(node); node = node.parent) {
      node.visible = true;
      node.removeEventListener('childadded', reveal);
    }
  }

  function visit(node: THREE.Object3D): boolean {
    let bare = node instanceof THREE.Bone && node.visible;
    for (const child of node.children) if (!visit(child)) bare = false;
    if (bare) {
      skipped.add(node);
      node.visible = false;
      node.addEventListener('childadded', reveal);
    }
    return bare;
  }
  visit(root);
  return () => {
    for (const node of skipped) {
      node.visible = true;
      node.removeEventListener('childadded', reveal);
    }
    skipped.clear();
  };
}

/** 收集一棵子树里所有蒙皮网格引用的骨架。 */
export function skeletonsIn(root: THREE.Object3D): Set<THREE.Skeleton> {
  const skeletons = new Set<THREE.Skeleton>();
  root.traverse(child => { if (child instanceof THREE.SkinnedMesh) skeletons.add(child.skeleton); });
  return skeletons;
}

/**
 * 移除一件装备后只释放已经没有网格使用的骨架；同一角色上共享的骨架留给仍在使用它的网格。
 */
export function disposeUnusedSkeletons(skeletons: Iterable<THREE.Skeleton>, root: THREE.Object3D): void {
  const used = skeletonsIn(root);
  for (const skeleton of skeletons) if (!used.has(skeleton)) skeleton.dispose();
}

/**
 * 骨骼顺序和逆绑定矩阵都一致时可以直接共用同一个骨架：每帧只计算并上传一次骨骼贴图，
 * 避免同一角色身上多件服装各自重复更新完全相同的骨骼矩阵。
 */
export function matchingSkeleton(target: THREE.Object3D, bones: readonly THREE.Bone[],
  boneInverses: readonly THREE.Matrix4[]): THREE.Skeleton | null {
  for (const skeleton of skeletonsIn(target)) {
    if (skeleton.bones.length !== bones.length || skeleton.boneInverses.length !== boneInverses.length) continue;
    let same = true;
    for (let i = 0; i < bones.length; i++) if (skeleton.bones[i] !== bones[i]) { same = false; break; }
    if (!same) continue;
    for (let i = 0; i < boneInverses.length && same; i++) {
      const a = skeleton.boneInverses[i]!.elements, b = boneInverses[i]!.elements;
      for (let k = 0; k < 16; k++) if (Math.abs(a[k]! - b[k]!) > 1e-4) { same = false; break; }
    }
    if (same) return skeleton;
  }
  return null;
}

function sameMatrix(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  const x = a.elements, y = b.elements;
  for (let k = 0; k < 16; k++) {
    const scale = Math.max(1, Math.abs(x[k]!), Math.abs(y[k]!));
    if (Math.abs(x[k]! - y[k]!) > 1e-4 * scale) return false;
  }
  return true;
}

/** 只接受等比缩放 + 旋转 + 平移，保证烘焙后的法线与原骨骼蒙皮结果完全一致。 */
function isSimilarity(matrix: THREE.Matrix4): boolean {
  const e = matrix.elements;
  const x = [e[0]!, e[1]!, e[2]!], y = [e[4]!, e[5]!, e[6]!], z = [e[8]!, e[9]!, e[10]!];
  const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const lx = Math.hypot(...x), ly = Math.hypot(...y), lz = Math.hypot(...z);
  if (!(lx > 1e-6) || Math.abs(lx - ly) > 1e-3 * lx || Math.abs(lx - lz) > 1e-3 * lx) return false;
  if (Math.abs(dot(x, y)) > 1e-3 * lx * ly || Math.abs(dot(x, z)) > 1e-3 * lx * lz || Math.abs(dot(y, z)) > 1e-3 * ly * lz) return false;
  return dot(x, [y[1]! * z[2]! - y[2]! * z[1]!, y[2]! * z[0]! - y[0]! * z[2]!, y[0]! * z[1]! - y[1]! * z[0]!]) > 0;
}

function bakedGeometry(source: THREE.BufferGeometry, transform: THREE.Matrix4): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  if (source.index) geometry.setIndex(source.index.clone());
  geometry.groups = source.groups;
  const linear = new THREE.Matrix3().setFromMatrix4(transform);
  const point = new THREE.Vector3();
  for (const [name, attribute] of Object.entries(source.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'tangent') {
      geometry.setAttribute(name, attribute);
      continue;
    }
    const values = new Float32Array(attribute.count * attribute.itemSize);
    for (let i = 0; i < attribute.count; i++) {
      point.set(attribute.getX(i), attribute.getY(i), attribute.getZ(i));
      if (name === 'position') point.applyMatrix4(transform);
      else point.applyMatrix3(linear).normalize();
      const at = i * attribute.itemSize;
      values[at] = point.x; values[at + 1] = point.y; values[at + 2] = point.z;
      if (attribute.itemSize === 4) values[at + 3] = attribute.getW(i);
    }
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, attribute.itemSize));
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * 克隆模型后 SkeletonUtils 会为每个蒙皮网格单独复制一份骨架；骨骼对象和逆绑定矩阵完全相同的网格共用一个骨架，
 * 每帧只更新一次骨骼贴图。只应在刚克隆出的实例上调用，不要动共享的源模型。
 */
export function shareSkeletons(root: THREE.Object3D): void {
  const kept: THREE.Skeleton[] = [];
  root.traverse(child => {
    const mesh = child as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const skeleton = mesh.skeleton;
    for (const candidate of kept) {
      if (candidate === skeleton || candidate.bones.length !== skeleton.bones.length ||
        candidate.boneInverses.length !== skeleton.boneInverses.length) continue;
      let same = true;
      for (let i = 0; i < skeleton.bones.length; i++) if (candidate.bones[i] !== skeleton.bones[i]) { same = false; break; }
      for (let i = 0; i < skeleton.boneInverses.length && same; i++) {
        const a = candidate.boneInverses[i]!.elements, b = skeleton.boneInverses[i]!.elements;
        for (let k = 0; k < 16; k++) if (Math.abs(a[k]! - b[k]!) > 1e-4) { same = false; break; }
      }
      if (!same) continue;
      skeleton.dispose();
      mesh.skeleton = candidate;
      return;
    }
    kept.push(skeleton);
  });
}

const PLAIN_ATTRIBUTES = new Set(['position', 'normal', 'tangent', 'uv', 'uv1', 'uv2', 'color', 'skinIndex', 'skinWeight']);

const plainCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry | null>();

/**
 * 把量化或交错存储的蒙皮几何体转成非交错 Float32 属性，便于把同一材质的多个分区合并成一个网格。
 * 结果按源几何体缓存并只读共享，调用方不要修改或释放返回的几何体；无法转换时返回 null。
 */
export function plainGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const cached = plainCache.get(source);
  if (cached !== undefined) return cached;
  const result = buildPlainGeometry(source);
  plainCache.set(source, result);
  return result;
}

function buildPlainGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry | null {
  if (Object.keys(source.morphAttributes).length > 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.name = source.name;
  if (source.index) geometry.setIndex(source.index.clone());
  for (const [name, attribute] of Object.entries(source.attributes)) {
    if (!PLAIN_ATTRIBUTES.has(name)) return null;
    const itemSize = attribute.itemSize;
    const values = new Float32Array(attribute.count * itemSize);
    for (let i = 0; i < attribute.count; i++) {
      const at = i * itemSize;
      values[at] = attribute.getX(i);
      if (itemSize > 1) values[at + 1] = attribute.getY(i);
      if (itemSize > 2) values[at + 2] = attribute.getZ(i);
      if (itemSize > 3) values[at + 3] = attribute.getW(i);
    }
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, itemSize));
  }
  return geometry;
}

/** 合并属性布局一致的多个蒙皮几何体；布局不一致时返回 null，由调用方保留独立网格。 */
export function mergeSkinnedGeometry(geometries: readonly THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geometries.length < 2) return null;
  const first = geometries[0]!;
  const layout = Object.keys(first.attributes).sort().join(',');
  const indexed = first.index !== null;
  for (const geometry of geometries) {
    if ((geometry.index !== null) !== indexed || Object.keys(geometry.attributes).sort().join(',') !== layout) return null;
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      const reference = first.attributes[name]!;
      if (attribute.itemSize !== reference.itemSize || attribute.normalized !== reference.normalized ||
        attribute.array.constructor !== reference.array.constructor) return null;
    }
  }
  return mergeGeometries(geometries as THREE.BufferGeometry[], false);
}

/** 统一的绑定空间：同一性别所有服装包都换算到这组逆绑定矩阵和骨骼顺序。 */
export interface SkinCanonical {
  inverses: THREE.Matrix4[];
  names: string[];
}

/**
 * 服装包内各分区、乃至同一性别的不同服装包之间，逆绑定矩阵只相差一个整体变换。
 * 把几何体预先烘焙到统一的绑定空间并统一逆绑定矩阵后，同一角色身上的全部服装分区可以共用一个骨架，
 * 每帧只计算并上传一次骨骼贴图，画面与逐分区各自更新完全一致。无法确认一致的分区保持原样。
 */
export function canonicalizeSkins(root: THREE.Object3D, reference?: SkinCanonical): SkinCanonical | null {
  const meshes: THREE.SkinnedMesh[] = [];
  root.traverse(child => { if (child instanceof THREE.SkinnedMesh) meshes.push(child); });
  if (!meshes.length) return null;
  let target = reference;
  if (!target) {
    const first = meshes[0]!.skeleton;
    if (!first?.bones.length || first.bones.length !== first.boneInverses.length) return null;
    const rootName = first.bones[0]!.name;
    target = { inverses: first.boneInverses, names: first.bones.map(bone => outfitTargetBoneName(bone.name, rootName)) };
  }
  const { inverses, names } = target;
  const referenceInverse = new THREE.Matrix4().copy(inverses[0]!).invert();
  const check = new THREE.Matrix4();
  for (const mesh of meshes) {
    const source = mesh.skeleton;
    if (!source || source.bones.length !== inverses.length || source.boneInverses.length !== inverses.length) continue;
    const sourceRoot = source.bones[0]!.name;
    let match = true;
    for (let i = 0; i < inverses.length; i++)
      if (outfitTargetBoneName(source.bones[i]!.name, sourceRoot) !== names[i]) { match = false; break; }
    if (!match) continue;
    const transform = new THREE.Matrix4().multiplyMatrices(referenceInverse, source.boneInverses[0]!);
    if (!isSimilarity(transform)) continue;
    for (let i = 1; i < inverses.length; i++) {
      check.multiplyMatrices(inverses[i]!, transform);
      if (!sameMatrix(check, source.boneInverses[i]!)) { match = false; break; }
    }
    if (!match) continue;
    if (!sameMatrix(transform, new THREE.Matrix4())) mesh.geometry = bakedGeometry(mesh.geometry, transform);
    source.boneInverses = inverses;
  }
  return target;
}
