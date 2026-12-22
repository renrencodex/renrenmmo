import * as THREE from 'three';
import { merchantPosition, warehousePosition, SAFE_ZONE_RADIUS, villagePositions, valleySky, VALLEY_NOON_MS } from '@mmo/shared';
import type { GameMap, Point } from '@mmo/shared';
import { GameScene } from './worldLabels';
import { Footprints } from './footprints';
import { CrowdShadows, PLAYER_SHADOW_LAYER } from './crowdShadows';
import { createLandscape } from './landscape';
import { clipShadowFrustum } from './scenery';
import type { LandscapeTextures, TerrainLayerData } from './terrain';
import type { NatureAssets } from './natureAssets';
import { WorldReflections } from './daylight';
import { ValleyLight } from './valleyLight';
import { freezeTransforms } from './staticObject';

/** 雾从离镜头这么远的地方开始，到这么远时完全盖住。按宽屏下镜头的默认远近定的。 */
const FOG_NEAR = 37;
const FOG_FAR = 155;
/** 阴影覆盖玩家周围这么大的范围，跟着玩家移动；雾从 37 米开始，30 米外的影子本来就很难看清。 */
const SHADOW_RANGE = 30;
const ULTRA_SHADOW_RANGE = 45;
const MERCHANT_RUG_RADIUS = 1.3;
/** 静止时 10 Hz，移动或附近有动作时 30 Hz（触屏 20 Hz 省电）；不再为移动逐帧重绘整张阴影图。 */
const SHADOW_IDLE_INTERVAL = 1 / 10;
const SHADOW_ACTIVE_INTERVAL = 1 / 30;
const SHADOW_ACTIVE_INTERVAL_TOUCH = 1 / 20;

/** 3D 场景：地面、障碍物、安全区边界、商人的地毯、光照和雾。 */
export class WorldScene {
  readonly scene = new GameScene();
  readonly reflections: WorldReflections;
  readonly footprints: Footprints;
  readonly crowdShadows = new CrowdShadows();
  private reduced = false;
  private ultra = false;
  private high = true;
  private readonly light = new ValleyLight();
  private lastPhase = -Infinity;
  private readonly landscape: ReturnType<typeof createLandscape>;
  private readonly fog = new THREE.Fog(0, FOG_NEAR, FOG_FAR);
  private shadowDirty = true;
  private shadowAmbient = false;
  private shadowFast = true;
  private lastShadowAt = -Infinity;
  /** 触屏设备移动时阴影按 20 Hz 刷新，少画 1/3 次阴影通道；桌面保持 30 Hz。 */
  private readonly shadowActiveInterval = (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches)
    ? SHADOW_ACTIVE_INTERVAL_TOUCH : SHADOW_ACTIVE_INTERVAL;
  /** 场景自带的地毯、安全区圆环和外圈地面，离开世界时一并释放。 */
  private readonly extras: THREE.Mesh[] = [];

  constructor(map: GameMap, textures: LandscapeTextures, private readonly renderer: THREE.WebGLRenderer, nature: NatureAssets | null = null,
    prepared?: TerrainLayerData) {
    this.reflections = new WorldReflections(renderer.extensions, renderer.capabilities.getMaxAnisotropy());
    const scene = this.scene;
    // 场景根节点从不移动；关闭自动更新后，静态子树的矩阵不再被每帧强制重算。
    scene.matrixAutoUpdate = false;
    scene.background = this.light.horizon;
    scene.fog = this.fog;
    freezeTransforms(this.light.ambient);
    scene.add(this.light.ambient);
    this.setDayPhase(VALLEY_NOON_MS);
    const sun = this.light.sun;
    sun.castShadow = true;
    sun.shadow.camera.layers.enable(PLAYER_SHADOW_LAYER);
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -SHADOW_RANGE;
    sun.shadow.camera.right = SHADOW_RANGE;
    sun.shadow.camera.top = SHADOW_RANGE;
    sun.shadow.camera.bottom = -SHADOW_RANGE;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 200;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.03;
    sun.shadow.radius = 1.65;
    scene.add(sun, sun.target, this.crowdShadows.mesh);

    this.landscape = createLandscape(map, textures, nature, prepared, this.reflections.surfaces);
    clipShadowFrustum(sun.shadow.getFrustum(), this.landscape.frustum, this.light.slope);
    this.footprints = new Footprints(map, this.landscape.layers, this.landscape.reserved, textures.soles);
    const surroundings = createSurroundings(map.size);
    freezeTransforms(surroundings);
    freezeTransforms(this.footprints.mesh);
    scene.add(this.landscape.group, surroundings, this.footprints.mesh);
    this.extras.push(surroundings);
    for (const village of villagePositions(map.size)) {
      const ring = createSafeZoneRing(village);
      const merchantRug = createMerchantRug(merchantPosition(map.size, village.faction));
      const warehouseRug = createMerchantRug(warehousePosition(map.size, village.faction), 0x2f6b5e);
      freezeTransforms(ring); freezeTransforms(merchantRug); freezeTransforms(warehouseRug);
      scene.add(ring, merchantRug);
      scene.add(warehouseRug);
      this.extras.push(ring, ...merchantRug.children as THREE.Mesh[], ...warehouseRug.children as THREE.Mesh[]);
    }
    this.followSun(map.size / 2, map.size / 2);
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
  }

  setDayPhase(phase: number) {
    if (Math.abs(phase - this.lastPhase) < 100) return;
    this.lastPhase = phase;
    this.light.apply(valleySky(phase));
    this.fog.color.copy(this.light.horizon);
    this.reflections.setSun(this.light.reflection, this.light.yaw);
  }

  get lamps() { return this.light.lamps; }

  /** 立即重绘阴影图：用于初始化、昼夜跳变、阴影分辨率或画质切换等离散事件。 */
  markShadowDirty(): void {
    this.shadowDirty = true;
  }

  /** 玩家移动或附近有角色动作时把阴影刷新提高到 30 Hz；帧耗时偏高时由 fast 回退到 10 Hz。 */
  setShadowAmbient(active: boolean, fast = true): void {
    this.shadowAmbient = active;
    this.shadowFast = fast;
  }

  /** 当前太阳在地面上的投影方向，供裁剪角色是否可能投影进画面。 */
  get sunSlope() {
    return this.light.slope;
  }

  update(camera: THREE.Camera, seconds: number, local: Point, dt: number,
    sites?: ReadonlyMap<THREE.Object3D, THREE.Box3>): void {
    this.followSun(local.x, local.z);
    const interval = this.shadowAmbient && this.shadowFast ? this.shadowActiveInterval : SHADOW_IDLE_INTERVAL;
    if (this.shadowDirty || seconds - this.lastShadowAt >= interval) {
      this.shadowDirty = false;
      this.lastShadowAt = seconds;
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.landscape.update(camera, seconds, local, dt, this.light, sites, this.ultra ? ULTRA_SHADOW_RANGE : SHADOW_RANGE);
  }

  dispose(): void {
    this.crowdShadows.dispose();
    this.light.sun.shadow.dispose();
    for (const mesh of this.extras) {
      mesh.geometry.dispose();
      (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(material => material.dispose());
      mesh.removeFromParent();
    }
    this.extras.length = 0;
    this.footprints.dispose();
    this.landscape.dispose();
    this.reflections.dispose();
  }

  setSurfaceDetail(high: boolean): void {
    this.high = high;
    this.reflections.surfaces.setHigh(high);
    this.landscape.setReducedDetail(this.reduced, high);
    this.footprints.setQuality(this.reduced, high);
  }

  setReducedDetail(reduced: boolean): void {
    this.reduced = reduced;
    this.landscape.setReducedDetail(reduced, this.high);
    this.footprints.setQuality(reduced, this.high);
    this.applyShadowSize();
  }

  /** 超清档把阴影图提升到 4096 并扩大覆盖范围；精细档使用 1024 覆盖 30 米，自动降档再降到 512。 */
  setUltraDetail(ultra: boolean): void {
    if (this.ultra === ultra) return;
    this.ultra = ultra;
    this.applyShadowSize();
  }

  private applyShadowSize(): void {
    const shadow = this.light.sun.shadow;
    const size = this.reduced ? 512 : this.ultra ? 4096 : 1024;
    const range = this.ultra ? ULTRA_SHADOW_RANGE : SHADOW_RANGE;
    let changed = false;
    if (shadow.mapSize.x !== size) {
      shadow.map?.dispose();
      shadow.map = null;
      shadow.mapSize.set(size, size);
      changed = true;
    }
    const camera = shadow.camera;
    if (camera.right !== range) {
      camera.left = -range; camera.right = range; camera.top = range; camera.bottom = -range;
      camera.updateProjectionMatrix();
      changed = true;
    }
    if (changed) this.markShadowDirty();
  }

  /**
   * 竖屏时镜头会按比例拉远（CameraRig.viewScale），雾也要跟着变远，
   * 不然镜头一拉远，整个画面就都罩在雾里了。
   */
  setViewScale(scale: number): void {
    this.fog.near = FOG_NEAR * scale;
    this.fog.far = FOG_FAR * scale;
  }

  /** 雾完全遮住物体的距离；远裁剪面可以收在这里，画质不变。 */
  get fogFar(): number {
    return this.fog.far;
  }

  /** 让平行光和它的阴影范围跟着玩家走。 */
  followSun(x: number, z: number): void {
    this.light.focus(x,z);
  }
}

/** 地图外面一圈深色的地面，让地图边界看得出来。 */
function createSurroundings(size: number): THREE.Mesh {
  const outer = new THREE.Mesh(
    new THREE.PlaneGeometry(size * 4, size * 4),
    new THREE.MeshStandardMaterial({ color: 0x33472b, roughness: 1, metalness: 0 }),
  );
  // 外圈低于整张地图。放在水面和地表之后，依靠深度测试跳过屏内已经覆盖的像素。
  outer.renderOrder = 3;
  outer.rotation.x = -Math.PI / 2;
  outer.position.set(size / 2, -0.05, size / 2);
  return outer;
}

/** 出生点周围安全区的边界：地上的一圈浅色线，怪物不会越过它。 */
function createSafeZoneRing(village: Point): THREE.Mesh {
  const geometry = new THREE.RingGeometry(SAFE_ZONE_RADIUS - 0.12, SAFE_ZONE_RADIUS + 0.12, 128);
  geometry.rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({ color: 0xd8f6ff, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  ring.position.set(village.x, 0.03, village.z);
  return ring;
}

/**
 * 商人脚下的地毯：一块深红色的圆垫子，外面一圈金边。
 * 仓库管理员用同一块垫子换成青绿色，玩家老远也能区分两个固定 NPC。
 */
function createMerchantRug(at: Point, color = 0x8a2a3a): THREE.Group {
  const rug = new THREE.Group();
  const mat = new THREE.Mesh(
    new THREE.CircleGeometry(MERCHANT_RUG_RADIUS, 48),
    new THREE.MeshStandardMaterial({ color, roughness: 1, metalness: 0 }),
  );
  mat.receiveShadow = true;
  const trim = new THREE.Mesh(
    new THREE.RingGeometry(MERCHANT_RUG_RADIUS - 0.12, MERCHANT_RUG_RADIUS, 48),
    new THREE.MeshStandardMaterial({ color: 0xe8c060, roughness: 0.8, metalness: 0 }),
  );
  trim.position.z = 0.01;
  trim.receiveShadow = true;
  rug.add(mat, trim);
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(at.x, 0.02, at.z);
  return rug;
}
