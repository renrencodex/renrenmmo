import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ITEM_IDS, ITEMS } from '@mmo/shared';
import type { DropInfo } from '@mmo/shared';
import { WorldReflections } from '../src/daylight';
import { DropView, loadItemModel, pickupHint } from '../src/drops';
import type { ItemAssets } from '../src/drops';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const base: DropInfo = { id: 1, kind: 'drop', item: 'cloth_legs_1', count: 1, x: 513.5, z: 460.5 };

describe('掉落模型', () => {
  it('每种真实 GLB 首次加载和缓存命中都在掉落点显示，骨骼由每个掉落实例独立持有', async () => {
    // Node 里只替代图片解码和标签、光晕用的 DOM。解析实际 GLB 的顶点、骨骼和变换。
    const parser = new GLTFLoader().register(gltf => {
      gltf.loadTextureImage = async () => new THREE.Texture();
      return { name: 'test-texture' };
    });
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async url => {
      const file = new URL('../public/models/' + url.split('models/').at(-1), import.meta.url);
      return parser.parseAsync(Uint8Array.from(readFileSync(file)).buffer, '');
    });
    vi.stubGlobal('document', { createElement: () => ({
      style: {}, dataset: {}, setAttribute() {}, remove() {},
      getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }),
    }) });
    const assets: ItemAssets = {}, light = new WorldReflections({ has: () => false });
    for (const item of ITEM_IDS) {
      const first = new DropView({ ...base, item }, assets, light);
      const model = await loadItemModel(assets, item);
      expect(model, item).not.toBeNull();
      const cached = new DropView({ ...base, item, id: 2, x: base.x + 4 }, assets, light);
      for (const drop of [first, cached]) {
        drop.update(1, 1000);
        drop.root.updateMatrixWorld(true);
        const body = drop.root.children[0]!;
        const center = new THREE.Box3().setFromObject(body, true).getCenter(new THREE.Vector3());
        expect(Math.hypot(center.x - drop.x, center.z - drop.z), item).toBeLessThan(1);
        const skinned: THREE.SkinnedMesh[] = [];
        body.traverse(node => { if (node instanceof THREE.SkinnedMesh) skinned.push(node); });
        expect(skinned.length > 0, item).toBe(!!ITEMS[item].material);
        for (const mesh of skinned) {
          expect(mesh.skeleton.bones.every(bone => body.getObjectById(bone.id) === bone), item).toBe(true);
          mesh.skeleton.computeBoneTexture();
        }
        drop.dispose();
        for (const mesh of skinned) expect(mesh.skeleton.boneTexture).toBeNull();
      }
    }
  }, 20_000);
});

describe('拾取保护提示', () => {
  const reservedFor = { characterId: 8, until: 10_000 };
  const party = { ...base, reservedFor, partyPublicAt: 30_000 };
  it('按个人资格切换独占、达标者优先和公开三个阶段，最后一毫秒仍显示一秒', () => {
    const owner = { ...party, pickupPriority: 'owner' as const };
    const member = { ...party, pickupPriority: 'eligible' as const };
    expect(pickupHint(owner, 1)).toBe('你独享 10秒');
    expect(pickupHint(member, 9999)).toBe('归属人独享 1秒');
    expect(pickupHint(party, 1000)).toBe('归属人独享 · 29秒后公开');
    for (const info of [owner, member]) expect(pickupHint(info, 10_000)).toBe('你可优先拾取 20秒');
    expect(pickupHint(party, 10_000)).toBe('达标者优先 · 20秒后公开');
    for (const info of [owner, member, party]) expect(pickupHint(info, 30_000)).toBe('');
  });

  it('全员拾取、巨龙持久掉落、法师专属、PvP、宝箱和私有溢出分别按各自的截止时间显示', () => {
    expect(pickupHint({ ...party, reservedFor: undefined }, 0)).toBe('达标者优先 · 30秒后公开');
    expect(pickupHint({ ...party, publicAt: 10_000 }, 15_000)).toBe('达标者优先 · 15秒后公开');
    expect(pickupHint({ ...base, reservedFor }, 10_000)).toBe('');
    expect(pickupHint({ ...base, publicAt: 30_000 }, 14_500)).toBe('归属人优先拾取 16秒');
    expect(pickupHint({ ...base, publicAt: 30_000, pickupPriority: 'owner' }, 0)).toBe('你优先拾取 30秒');
    expect(pickupHint({ ...base, ownerOnly: true }, 1)).toBe('仅你可拾取');
    expect(pickupHint(base, 1)).toBe('');
  });
});
