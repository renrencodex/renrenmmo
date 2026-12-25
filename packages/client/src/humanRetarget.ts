import { AnimationClip, Quaternion, type Object3D, type Bone } from 'three';

type Pose = Map<string, { length:number; parent:Quaternion; world:Quaternion }>;

// 必须在第一次播放前记录。暂停换衣或换动作时当前骨架已经不在绑定姿势。
export function bindPose(root:Object3D): Pose {
  const bones: Pose = new Map();
  root.updateMatrixWorld(true);
  root.traverse(node => {
    if (!node.parent || (!(node as Bone).isBone && !node.userData.femaleRotation)) return;
    bones.set(node.name, {
      length:node.position.length(),
      parent:node.parent.getWorldQuaternion(new Quaternion()).normalize(),
      world:node.getWorldQuaternion(new Quaternion()).normalize(),
    });
  });
  return bones;
}

// 无网格的动作包没有 skin，GLTFLoader 会把骨骼解析为普通节点。
// 只在载入时求两次绑定姿态，随后可以释放这棵临时骨架。
export function humanPoses(root:Object3D) {
  const Male = bindPose(root);
  root.traverse(node => {
    if (node.userData.femaleRotation) node.quaternion.fromArray(node.userData.femaleRotation);
  });
  return { Male, Female:bindPose(root) };
}

// 与游戏离线导出相同，保留关节相对绑定姿势的旋转，只有根骨和骨盆接收位移。
export function retargetClip(clip:AnimationClip, source:Pose, target:Pose) {
  const tracks = [];
  const q = new Quaternion();
  for (const track of clip.tracks) {
    const [name, property] = track.name.split('.');
    const from = source.get(name), to = target.get(name);
    if (!from || !to) continue;
    if (property === 'quaternion') {
      const left = to.parent.clone().invert().multiply(from.parent);
      const right = from.world.clone().invert().multiply(to.world);
      const copy = track.clone();
      for (let i = 0; i < copy.values.length; i += 4) {
        q.fromArray(track.values,i).premultiply(left).multiply(right).normalize().toArray(copy.values,i);
      }
      tracks.push(copy);
    } else if (property === 'position' && (name === 'root' || name === 'pelvis')) {
      const copy = track.clone();
      const ratio = from.length > 1e-6 ? to.length / from.length : 1;
      for (let i = 0; i < copy.values.length; i++) copy.values[i] *= ratio;
      tracks.push(copy);
    }
  }
  return new AnimationClip(clip.name, clip.duration, tracks);
}
