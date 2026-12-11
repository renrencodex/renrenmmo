import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { Obstacle } from '@mmo/shared';

/** 建筑占地由 shared 的障碍物决定；模型只负责显示和距离等级。 */
export class VillageBuildings {
  readonly group = new THREE.Group();
  private readonly houses: { obstacle: Obstacle; low: THREE.Group; high?: THREE.Object3D }[];
  private models: THREE.Object3D[] | null = null;
  private failed = false;
  private disposed = false;
  private readonly wallGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly roofGeometry = new THREE.ConeGeometry(1, 1, 4);
  private readonly wallMaterial = new THREE.MeshStandardMaterial({ color: 0x9b8d72, roughness: .95 });
  private readonly roofMaterial = new THREE.MeshStandardMaterial({ color: 0x6f4d3c, roughness: .88 });

  constructor(obstacles: readonly Obstacle[]) {
    this.houses = obstacles.filter(o => o.kind === 'house').map(obstacle => {
      const low = new THREE.Group();
      low.position.set(obstacle.x + obstacle.w / 2, 0, obstacle.z + obstacle.d / 2);
      const walls = new THREE.Mesh(this.wallGeometry, this.wallMaterial);
      walls.scale.set(obstacle.w * .9, 2.5, obstacle.d * .9); walls.position.y = 1.25;
      const roof = new THREE.Mesh(this.roofGeometry, this.roofMaterial);
      roof.rotation.y = Math.PI / 4;
      roof.scale.set(Math.max(obstacle.w, obstacle.d) * .8, 1.5, Math.max(obstacle.w, obstacle.d) * .8);
      roof.position.y = 3.1;
      low.add(walls, roof); this.group.add(low);
      return { obstacle, low };
    });
    if (!this.houses.length) return;
    void new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/village/buildings.glb`).then(gltf => {
      this.models = ['house_plaster', 'house_wood', 'house_stone']
        .map(name => gltf.scene.getObjectByName(name)).filter((model): model is THREE.Object3D => !!model);
      if (this.disposed) { this.disposeModels(); return; }
      if (!this.models.length) this.failed = true;
    }).catch(() => { this.failed = true; });
  }

  update(camera: THREE.Camera): void {
    if (this.disposed) return;
    let created = 0;
    for (const [index, house] of this.houses.entries()) {
      const { obstacle, low } = house;
      const distance = Math.hypot(camera.position.x - low.position.x, camera.position.z - low.position.z);
      const near = distance < 85 && !!this.models?.length && !this.failed;
      if (near && !house.high && created < 2) {
        const model = this.models![index % this.models!.length].clone(true);
        model.position.copy(low.position);
        model.scale.set(obstacle.w / 6, obstacle.h / 4.7, obstacle.d / 4);
        model.traverse(child => { if (child instanceof THREE.Mesh) { child.castShadow = true; child.receiveShadow = true; } });
        house.high = model; this.group.add(model); created++;
      }
      if (house.high) house.high.visible = near;
      low.visible = !near || !house.high;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.group.removeFromParent(); this.group.clear();
    this.wallGeometry.dispose(); this.roofGeometry.dispose();
    this.wallMaterial.dispose(); this.roofMaterial.dispose();
    this.disposeModels();
  }

  private disposeModels(): void {
    const geometry = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
    for (const model of this.models ?? []) model.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      geometry.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        materials.add(material);
        if ((material as THREE.MeshStandardMaterial).map) textures.add((material as THREE.MeshStandardMaterial).map!);
      }
    });
    for (const value of geometry) value.dispose();
    for (const value of materials) value.dispose();
    for (const value of textures) value.dispose();
    this.models = null;
  }
}
