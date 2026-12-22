import * as THREE from 'three';
import { WindowLights } from './valleyLight';
import { freezeTransforms } from './staticObject';
import type { SurfaceDetails } from './surfaceDetails';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { houseDoorCells, houseRoom } from '@mmo/shared';
import type { CellRect, HouseObstacle, HouseSide, Obstacle, Point } from '@mmo/shared';

const SIDES: readonly HouseSide[] = ['north', 'east', 'south', 'west'];
const INTERIOR_LOAD_DISTANCE = 20;
const INTERIOR_SHOW_DISTANCE = 12;

interface Fadable {
  group: THREE.Object3D;
  meshes: THREE.Mesh[];
  materials: { material: THREE.Material; opacity: number; transparent: boolean; depthWrite: boolean }[];
  opacity: number;
}

interface HouseView {
  obstacle: HouseObstacle;
  bounds: THREE.Box3;
  room: CellRect;
  doors: readonly Point[];
  low: THREE.Group;
  lowRoof: THREE.Group;
  lowWalls: Partial<Record<HouseSide, THREE.Group>>;
  high?: THREE.Object3D;
  interior?: THREE.Object3D;
  roofFade?: Fadable;
  wallFades?: Partial<Record<HouseSide, Fadable>>;
  /** 屋外视角合并后的外壳（墙、屋顶与外部细节按材质合批），进屋后隐藏以显示剖面。 */
  shell?: THREE.Object3D;
  /** 原始外部细节：屋外已并入外壳，进屋后单独显示。 */
  details?: THREE.Object3D;
}

/** 房屋阻挡来自 shared；外观按视野分帧装配，进屋后单独处理遮挡。 */
export class VillageBuildings {
  readonly group = new THREE.Group();
  private readonly houses: HouseView[];
  private readonly windows = new WindowLights();
  private readonly exteriorModels = new Map<string, THREE.Object3D>();
  private readonly interiorModels = new Map<string, THREE.Object3D>();
  private readonly ownedMaterials = new Set<THREE.Material>();
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private interiorRequested = false;
  private disposed = false;
  private readonly box = new THREE.BoxGeometry(1, 1, 1);
  private readonly floorPlane = new THREE.PlaneGeometry(1, 1);
  private readonly floorTexture = makeFloorTexture();
  private readonly plankMaterial = new THREE.MeshStandardMaterial({ map: this.floorTexture, roughness: .93, side: THREE.DoubleSide });
  private readonly wallMaterials = {
    plaster: new THREE.MeshStandardMaterial({ color: 0xb6a283, roughness: .94 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x8d7860, roughness: .93 }),
    stone: new THREE.MeshStandardMaterial({ color: 0x918c7b, roughness: .96 }),
  };
  private readonly roofMaterials = {
    plaster: new THREE.MeshStandardMaterial({ color: 0x855944, roughness: .9 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x6d5144, roughness: .9 }),
    stone: new THREE.MeshStandardMaterial({ color: 0x766557, roughness: .9 }),
  };
  private readonly floorMaterial = new THREE.MeshStandardMaterial({ color: 0x745d47, roughness: .95 });

  constructor(obstacles: readonly Obstacle[], private readonly surfaces?: SurfaceDetails) {
    this.group.userData.noLabels = true;
    this.group.updateMatrix();
    this.group.matrixAutoUpdate = false;
    this.houses = obstacles.filter((obstacle): obstacle is HouseObstacle => obstacle.kind === 'house')
      .map(obstacle => this.createPlaceholder(obstacle));
    if (!this.houses.length) return;
    void new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/village/exteriors.glb`).then(gltf => {
      if (!this.disposed) this.surfaces?.prepareScenery(gltf.scene);
      for (const house of this.houses) {
        const model = gltf.scene.getObjectByName(house.obstacle.houseId);
        if (model) this.exteriorModels.set(house.obstacle.houseId, model);
      }
      if (this.disposed) this.disposeModelMaps();
    }).catch(() => { /* 外观资源不可用时保留占位房屋和门洞。 */ });
  }

  private createPlaceholder(obstacle: HouseObstacle): HouseView {
    const low = new THREE.Group();
    low.position.set(obstacle.x + obstacle.w / 2, 0, obstacle.z + obstacle.d / 2);
    const room = houseRoom(obstacle), doors = houseDoorCells(obstacle);
    const lowWalls: Partial<Record<HouseSide, THREE.Group>> = {};
    const addWall = (parent: THREE.Group, width: number, depth: number, x: number, z: number): void => {
      if (width <= 0 || depth <= 0) return;
      const wall = new THREE.Mesh(this.box, this.wallMaterials[obstacle.style]);
      wall.position.set(x, 1.16, z);
      wall.scale.set(width, 2.32, depth);
      wall.castShadow = wall.receiveShadow = true;
      parent.add(wall);
    };
    for (const side of SIDES) {
      const group = new THREE.Group();
      lowWalls[side] = group;
      low.add(group);
      const length = side === 'north' || side === 'south' ? obstacle.w : obstacle.d;
      const fixed = side === 'north' ? -obstacle.d / 2 : side === 'south' ? obstacle.d / 2
        : side === 'east' ? obstacle.w / 2 : -obstacle.w / 2;
      const addSegment = (start: number, end: number): void => {
        const center = (start + end) / 2 - length / 2;
        if (side === 'north' || side === 'south') addWall(group, end - start, .18, center, fixed);
        else addWall(group, .18, end - start, fixed, center);
      };
      if (side === obstacle.door) {
        const start = Math.floor((length - 2) / 2);
        addSegment(0, start); addSegment(start + 2, length);
      } else addSegment(0, length);
    }
    const floor = new THREE.Mesh(this.box, this.floorMaterial);
    floor.scale.set(room.w, .05, room.d);
    floor.position.set(room.x + room.w / 2 - low.position.x, .025, room.z + room.d / 2 - low.position.z);
    floor.receiveShadow = true;
    low.add(floor);
    low.add(this.plankFloor(obstacle, low.position));
    const lowRoof = new THREE.Group();
    const rise = Math.max(.75, obstacle.h - 2.32);
    const slope = Math.hypot(obstacle.d / 2, rise);
    const pitch = Math.atan2(rise, obstacle.d / 2);
    for (const sign of [-1, 1]) {
      const panel = new THREE.Mesh(this.box, this.roofMaterials[obstacle.style]);
      panel.scale.set(obstacle.w + .8, .11, slope + .5);
      panel.rotation.x = sign * pitch;
      panel.position.set(0, 2.32 + rise / 2, sign * obstacle.d / 4);
      panel.castShadow = panel.receiveShadow = true;
      lowRoof.add(panel);
    }
    low.add(lowRoof);
    this.group.add(low);
    // 占位房屋的每面墙和两块屋顶各自合并成一批，减少外墙加载前的绘制调用；每面墙仍可独立隐藏。
    low.updateMatrixWorld(true);
    for (const side of SIDES) this.batchStatic(lowWalls[side]!);
    this.batchStatic(lowRoof);
    for (const side of SIDES) lowWalls[side]!.traverse(child => {
      if (child instanceof THREE.Mesh) child.castShadow = child.receiveShadow = true;
    });
    lowRoof.traverse(child => { if (child instanceof THREE.Mesh) child.castShadow = child.receiveShadow = true; });
    // 预留屋檐、烟囱和镜头转动的余量，在房屋进入画面前开始装配。
    const bounds = new THREE.Box3().setFromObject(low).expandByScalar(6);
    freezeTransforms(low);
    return { obstacle, bounds, room, doors, low, lowRoof, lowWalls };
  }

  private requestInterior(): void {
    if (this.interiorRequested) return;
    this.interiorRequested = true;
    void new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/village/interiors.glb`).then(gltf => {
      if (!this.disposed) this.surfaces?.prepareScenery(gltf.scene);
      for (const house of this.houses) {
        const model = gltf.scene.getObjectByName(house.obstacle.houseId);
        if (model) this.interiorModels.set(house.obstacle.houseId, model);
      }
      if (this.disposed) this.disposeModelMaps();
    }).catch(() => { /* 房屋仍可通行，保留简化室内。 */ });
  }

  update(camera: THREE.Camera, frustum: THREE.Frustum, local: Point, dt: number, lamps = 0): void {
    if (this.disposed) return;
    this.windows.update(lamps);
    let created = 0;
    const occupied = this.houses.find(house => this.inside(house, local));
    const visit = (house: HouseView): void => {
      const inside = house === occupied;
      if (!house.high && created < 2 && (inside || frustum.intersectsBox(house.bounds))) {
        const source = this.exteriorModels.get(house.obstacle.houseId);
        if (source) { this.createHigh(house, source); created++; }
      }
      house.low.visible = !house.high;
      if (house.low.visible) {
        house.lowRoof.visible = !inside;
        for (const side of SIDES) house.lowWalls[side]!.visible = !inside || side !== this.cameraSide(house, camera);
      }
      let doorDistance = Infinity;
      // 离房屋包围盒超过室内加载距离时，门洞距离一定更远，省掉逐个门洞的距离计算。
      const nearBoxX = local.x < house.bounds.min.x ? house.bounds.min.x - local.x : local.x > house.bounds.max.x ? local.x - house.bounds.max.x : 0;
      const nearBoxZ = local.z < house.bounds.min.z ? house.bounds.min.z - local.z : local.z > house.bounds.max.z ? local.z - house.bounds.max.z : 0;
      if (inside || nearBoxX * nearBoxX + nearBoxZ * nearBoxZ <= INTERIOR_LOAD_DISTANCE * INTERIOR_LOAD_DISTANCE) {
        for (const cell of house.doors) {
          const distance = Math.hypot(local.x - cell.x - .5, local.z - cell.z - .5);
          if (distance < doorDistance) doorDistance = distance;
        }
      }
      if (doorDistance < INTERIOR_LOAD_DISTANCE || inside) this.requestInterior();
      const showInterior = inside || doorDistance < INTERIOR_SHOW_DISTANCE;
      if (showInterior && !house.interior && created < 2) {
        const source = this.interiorModels.get(house.obstacle.houseId);
        if (source) { this.createInterior(house, source); created++; }
      }
      if (house.interior) house.interior.visible = showInterior;
      if (house.high) this.updateCutaway(house, camera, inside, dt);
    };
    if (occupied) visit(occupied);
    for (const house of this.houses) if (house !== occupied) visit(house);
  }

  private inside(house: HouseView, point: Point): boolean {
    const { room, doors } = house;
    if (point.x >= room.x && point.x < room.x + room.w && point.z >= room.z && point.z < room.z + room.d) return true;
    for (const cell of doors) {
      if (point.x >= cell.x && point.x < cell.x + 1 && point.z >= cell.z && point.z < cell.z + 1) return true;
    }
    return false;
  }

  private cameraSide(house: HouseView, camera: THREE.Camera): HouseSide {
    const dx = camera.position.x - house.low.position.x, dz = camera.position.z - house.low.position.z;
    return Math.abs(dx) > Math.abs(dz) ? dx > 0 ? 'east' : 'west' : dz > 0 ? 'south' : 'north';
  }

  private createHigh(house: HouseView, source: THREE.Object3D): void {
    const high = source.clone(true);
    high.position.copy(house.low.position);
    high.updateWorldMatrix(true, true);
    for (const name of [...SIDES.map(side => `wall_${side}`), 'roof', 'details']) {
      const section = this.section(high, name);
      if (section) this.batchStatic(section);
    }
    high.add(this.plankFloor(house.obstacle, house.low.position));
    // 屋外看到的外墙先按材质合并，再绑定夜间窗灯；随后把屋顶和外部细节也并入外墙，按材质合成一整组外壳。
    const wallExterior = new THREE.Group();
    wallExterior.name = 'wall_exterior';
    for (const side of SIDES) {
      const section = this.section(high, `wall_${side}`);
      if (section) wallExterior.add(section.clone(true));
    }
    high.add(wallExterior);
    high.updateWorldMatrix(true, true);
    this.batchStatic(wallExterior);
    this.windows.bind(wallExterior);
    for (const name of ['roof', 'details']) {
      const section = this.section(high, name);
      if (section) wallExterior.add(section.clone(true));
    }
    high.updateWorldMatrix(true, true);
    this.batchStatic(wallExterior);
    house.shell = wallExterior;
    house.details = this.section(high, 'details');
    high.traverse(child => {
      if (child instanceof THREE.Mesh) { child.castShadow = child.name !== 'floor'; child.receiveShadow = true; }
    });
    const roof = this.section(high, 'roof');
    const walls: Partial<Record<HouseSide, Fadable>> = {};
    if (roof) house.roofFade = this.prepareFade(roof);
    for (const side of SIDES) {
      const wall = this.section(high, `wall_${side}`);
      if (wall) walls[side] = this.prepareFade(wall);
    }
    house.wallFades = walls;
    house.high = high;
    this.group.add(high);
    freezeTransforms(high);
  }

  private plankFloor(room: CellRect, origin: THREE.Vector3): THREE.Mesh {
    const floor = new THREE.Mesh(this.floorPlane, this.plankMaterial);
    // 室内地板不参与投影，阴影通道里省掉每个房屋的一次绘制。
    floor.name = 'floor';
    floor.rotation.x = -Math.PI / 2;
    floor.scale.set(room.w, room.d, 1);
    floor.position.set(room.x + room.w / 2 - origin.x, .067, room.z + room.d / 2 - origin.z);
    floor.receiveShadow = true;
    return floor;
  }

  /** GLTFLoader 会给不同房屋里的同名节点加 _1、_2 后缀。 */
  private section(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
    return root.children.find(child => child.name === name || child.name.startsWith(`${name}_`));
  }

  /** 一个房屋的静态部件按材质合并；各面墙仍能独立淡出。 */
  private batchStatic(section: THREE.Object3D): void {
    const inverse = section.matrixWorld.clone().invert();
    const bins = new Map<string, { material: THREE.Material; meshes: THREE.Mesh[]; geometries: THREE.BufferGeometry[] }>();
    section.traverse(child => {
      if (child === section || child.children.length > 0 || !(child instanceof THREE.Mesh) || Array.isArray(child.material)
        || child.geometry.groups.length > 1) return;
      const attributes = Object.entries(child.geometry.attributes as Record<string, THREE.BufferAttribute>).map(([name, value]) =>
        `${name}:${value.itemSize}:${value.normalized}:${value.array.constructor.name}:${value.gpuType}`).sort().join('|');
      const key = `${child.material.uuid}:${child.geometry.index ? 'indexed' : 'plain'}:${attributes}`;
      let bin = bins.get(key);
      if (!bin) { bin = { material: child.material, meshes: [], geometries: [] }; bins.set(key, bin); }
      const geometry = child.geometry.clone();
      // GLB 的位置和法线使用归一化整数；直接写变换矩阵会把小数截成 0。
      for (const name of ['position', 'normal', 'tangent']) {
        const attribute = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
        if (!attribute || attribute.array instanceof Float32Array) continue;
        const values = new Float32Array(attribute.count * attribute.itemSize);
        for (let i = 0; i < attribute.count; i++) {
          const start = i * attribute.itemSize;
          values[start] = attribute.getX(i);
          if (attribute.itemSize > 1) values[start + 1] = attribute.getY(i);
          if (attribute.itemSize > 2) values[start + 2] = attribute.getZ(i);
          if (attribute.itemSize > 3) values[start + 3] = attribute.getW(i);
        }
        geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, attribute.itemSize));
      }
      geometry.applyMatrix4(inverse.clone().multiply(child.matrixWorld));
      bin.meshes.push(child);
      bin.geometries.push(geometry);
    });
    for (const bin of bins.values()) {
      if (bin.geometries.length < 2) { bin.geometries[0]?.dispose(); continue; }
      const merged = mergeGeometries(bin.geometries, false);
      for (const geometry of bin.geometries) geometry.dispose();
      if (!merged) continue;
      for (const mesh of bin.meshes) mesh.removeFromParent();
      this.ownedGeometries.add(merged);
      section.add(new THREE.Mesh(merged, bin.material));
    }
  }

  private createInterior(house: HouseView, source: THREE.Object3D): void {
    const interior = source.clone(true);
    interior.position.copy(house.low.position);
    interior.traverse(child => { if (child instanceof THREE.Mesh) child.receiveShadow = true; });
    house.interior = interior;
    this.group.add(interior);
    freezeTransforms(interior);
  }

  private prepareFade(group: THREE.Object3D): Fadable {
    const copies = new Map<THREE.Material, THREE.Material>();
    const meshes: THREE.Mesh[] = [];
    group.traverse(child => {
      if (!(child instanceof THREE.Mesh)) return;
      meshes.push(child);
      const copy = (material: THREE.Material): THREE.Material => {
        let value = copies.get(material);
        if (!value) { value = material.clone(); copies.set(material, value); this.ownedMaterials.add(value); }
        return value;
      };
      child.material = Array.isArray(child.material) ? child.material.map(copy) : copy(child.material);
    });
    return { group, meshes, materials: [...copies.values()].map(material => ({
      material, opacity: material.opacity, transparent: material.transparent, depthWrite: material.depthWrite,
    })), opacity: 1 };
  }

  private updateCutaway(house: HouseView, camera: THREE.Camera, inside: boolean, dt: number): void {
    const side = this.cameraSide(house, camera);
    if (house.roofFade) {
      this.fadeTo(house.roofFade, inside ? .03 : 1, dt);
      // 屋外由合并后的外壳绘制屋顶；进屋后外壳隐藏，才显示可淡出的原始屋顶。
      if (!inside) house.roofFade.group.visible = false;
    }
    if (house.shell) house.shell.visible = !inside;
    if (house.details) house.details.visible = inside;
    for (const entry of SIDES) {
      const wall = house.wallFades?.[entry];
      if (wall) {
        this.fadeTo(wall, inside && entry === side ? .06 : 1, dt);
        wall.group.visible = inside && wall.opacity > .045;
      }
    }
  }

  private fadeTo(item: Fadable, target: number, dt: number): void {
    if (item.opacity === target) return;
    const next = item.opacity + (target - item.opacity) * (1 - Math.exp(-Math.min(dt, .1) * 14));
    if (Math.abs(next - item.opacity) < .001 && Math.abs(target - next) > .001) return;
    item.opacity = Math.abs(next - target) < .005 ? target : next;
    item.group.visible = item.opacity > .045;
    for (const { material, opacity, transparent, depthWrite } of item.materials) {
      material.opacity = opacity * item.opacity;
      material.transparent = transparent || item.opacity < .995;
      material.depthWrite = depthWrite && item.opacity >= .995;
    }
    for (const mesh of item.meshes) mesh.castShadow = item.opacity >= .995;
  }

  dispose(): void {
    this.disposed = true;
    this.windows.dispose();
    this.group.removeFromParent(); this.group.clear();
    this.box.dispose();
    this.floorPlane.dispose();
    this.floorTexture.dispose();
    this.plankMaterial.dispose();
    for (const material of Object.values(this.wallMaterials)) material.dispose();
    for (const material of Object.values(this.roofMaterials)) material.dispose();
    this.floorMaterial.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    this.ownedMaterials.clear();
    for (const geometry of this.ownedGeometries) geometry.dispose();
    this.ownedGeometries.clear();
    this.disposeModelMaps();
  }

  private disposeModelMaps(): void {
    const geometry = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
    for (const model of [...this.exteriorModels.values(), ...this.interiorModels.values()]) model.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      geometry.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        materials.add(material);
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
      }
    });
    for (const value of geometry) value.dispose();
    for (const value of materials) value.dispose();
    for (const value of textures) value.dispose();
    this.exteriorModels.clear(); this.interiorModels.clear();
  }
}

function makeFloorTexture(): THREE.DataTexture {
  const side = 128;
  const pixels = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const board = Math.floor(y / 16);
    const seam = y % 16 < 2;
    const grain = Math.sin(x * .42 + board * 2.7) * 5 + Math.sin(x * .13 + y * .22) * 6;
    const fleck = ((x * 17 + y * 31 + board * 43) % 13) - 6;
    const value = seam ? -42 : grain + fleck * .6 + (board % 3 - 1) * 8;
    const at = (y * side + x) * 4;
    pixels[at] = Math.max(0, 125 + value);
    pixels[at + 1] = Math.max(0, 88 + value * .82);
    pixels[at + 2] = Math.max(0, 54 + value * .6);
    pixels[at + 3] = 255;
  }
  const texture = new THREE.DataTexture(pixels, side, side);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
