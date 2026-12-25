import type { AnimationClip, Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { bindPose, humanPoses, retargetClip } from './humanRetarget';
import catalog from './assets/human-actions/catalog.json';
import player from './assets/human-actions/player.glb?url';
import movement from './assets/human-actions/movement.glb?url';
import weapons from './assets/human-actions/weapons.glb?url';
import combat from './assets/human-actions/combat.glb?url';
import daily from './assets/human-actions/daily.glb?url';

export const humanActions = catalog;
export type HumanAction = typeof catalog[number];
const urls = new Map(Object.entries({ player, movement, weapons, combat, daily }));

// 只缓存动作源。人物的实际骨长、装备和播放时间始终属于各自的实例。
export function motionLibrary(load = (url: string) => new GLTFLoader().loadAsync(url)) {
  async function readPack(url: string) {
    const { scene, animations } = await load(url);
    return { poses: humanPoses(scene), clips: new Map(animations.map(clip => [clip.name, clip])) };
  }
  const packs = new Map<string, ReturnType<typeof readPack>>();
  return async (entry: HumanAction, model: Object3D, gender: 'male' | 'female'): Promise<AnimationClip> => {
    const url = urls.get(entry.pack);
    if (!url) throw Error('未知动作分包');
    let request = packs.get(url);
    if (!request) {
      request = readPack(url).catch(error => { packs.delete(url); throw error; });
      packs.set(url,request);
    }
    const { poses, clips } = await request;
    const source = clips.get(entry.name);
    if (!source) throw Error('动作分包中缺少 '+entry.name);
    const clip = retargetClip(source, gender === 'male' ? poses.Male : poses.Female, bindPose(model));
    if (clip.tracks.length !== source.tracks.length) throw Error('角色骨架与动作不匹配');
    // 角色坐标由游戏逻辑驱动，只保留骨盆等相对位移。
    clip.tracks = clip.tracks.filter(track => track.name !== 'root.position');
    return clip;
  };
}

export const loadHumanAction = motionLibrary();
