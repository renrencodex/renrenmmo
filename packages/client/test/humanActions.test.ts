import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { AnimationMixer, Quaternion, Texture } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import { defaultAppearance } from '@mmo/shared';
import { CharacterAssets } from '../src/entities';
import { humanActions, motionLibrary } from '../src/humanActions';

const parse = (url: URL) => new GLTFLoader().register(parser => {
  parser.loadTextureImage = async () => new Texture();
  return { name: 'rig-only' };
}).parseAsync(Uint8Array.from(readFileSync(url)).buffer, '');
const load = (url: string) => parse(new URL('../src/assets/human-actions/' + basename(url.split('?')[0]), import.meta.url));
const body = (name: string) => parse(new URL('../public/models/characters-v2/human_' + name + '.glb', import.meta.url));

it('250 段动作共用五个分包，男女六种身体均能绑定且根骨不改变角色位置', async () => {
  expect(new Set(humanActions.map(a => a.name)).size).toBe(250);
  expect(humanActions).toHaveLength(250);
  const fetched: string[] = [];
  const read = motionLibrary(url => { fetched.push(url); return load(url); });
  expect(fetched).toHaveLength(0);
  const q = new Quaternion();
  for (const gender of ['male', 'female'] as const) {
    for (const suffix of ['', '_regular', '_teen']) {
      const { scene } = await body(gender + suffix);
      const mixer = new AnimationMixer(scene);
      const skeleton = new Set<string>();
      scene.traverse(node => { if (node.type === 'Bone') skeleton.add(node.name); });
      for (const entry of humanActions) {
        const clip = await read(entry, scene, gender);
        expect(clip.name).toBe(entry.name);
        expect(clip.duration).toBeCloseTo(entry.duration, 4);
        const names = new Set(clip.tracks.map(t => t.name));
        expect(names.size).toBe(66);
        expect(names.has('pelvis.position') && !names.has('root.position')).toBe(true);
        let valid = true;
        for (const track of clip.tracks) {
          valid &&= skeleton.has(track.name.split('.')[0]) && track.values.every(Number.isFinite);
          if (track.name.endsWith('.quaternion')) {
            for (let i = 0; i < track.values.length; i += 4)
              valid &&= Math.abs(q.fromArray(track.values, i).lengthSq() - 1) < 1e-5;
          }
        }
        expect(valid, entry.name).toBe(true);
        const action = mixer.clipAction(clip).play();
        mixer.update(clip.duration / 2);
        expect(scene.getObjectByName('Head')!.quaternion.lengthSq()).toBeCloseTo(1, 4);
        action.stop();
        mixer.uncacheClip(clip);
      }
    }
  }
  expect(fetched).toHaveLength(5);
  expect(new Set(fetched).size).toBe(5);
}, 30000);

it('玩法按 ID 取得角色动作，未指定有效动作时不下载分包，读取时不改变骨架', async () => {
  const assets = new CharacterAssets();
  const appearance = defaultAppearance('female', 'regular');
  const model = await body('female_regular');
  const head = model.scene.getObjectByName('Head')!;
  const before = head.quaternion.clone();
  const outfit = vi.spyOn(assets, 'load').mockResolvedValue({
    model: { scene: model.scene, animations: model.animations, height: 1.8 }, hair: null, anchor: 'female',
  });
  const download = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(url => load(url));
  try {
    expect(await assets.loadHumanAction(appearance, 'unknown')).toBeNull();
    expect(download).not.toHaveBeenCalled();
    expect(outfit).not.toHaveBeenCalled();
    const clip = await assets.loadHumanAction(appearance, 'Human_Greeting');
    expect(clip?.name).toBe('Human_Greeting');
    expect(outfit).toHaveBeenCalledWith(appearance, true);
    expect(download).toHaveBeenCalledTimes(1);
    expect(head.quaternion.toArray()).toEqual(before.toArray());
  } finally {
    download.mockRestore();
    outfit.mockRestore();
  }
});

it('失败分包可以重试，同一包的并发请求只加载一次，播放轨道彼此独立', async () => {
  const { scene } = await body('female_regular');
  const entry = humanActions.find(a => a.name === 'Human_Jog')!;
  let count = 0;
  const read = motionLibrary(async url => {
    if (++count === 1) throw Error('offline');
    return load(url);
  });
  await expect(read(entry, scene, 'female')).rejects.toThrow('offline');
  const [one, two] = await Promise.all([read(entry, scene, 'female'), read(entry, scene, 'female')]);
  expect(count).toBe(2);
  expect(one.tracks[0].values).not.toBe(two.tracks[0].values);
  expect(one.tracks[0].values).toEqual(two.tracks[0].values);
});
