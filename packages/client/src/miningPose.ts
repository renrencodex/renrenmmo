import { MathUtils, Matrix4, Object3D, Quaternion, Vector3, type SkinnedMesh } from 'three';

import workMotion from './workMotion.json' with { type:'json' };

function sample(keys:number[], phase:number) {
  const frame = phase*(keys.length-1);
  const i = Math.min(keys.length-2,Math.floor(frame));
  return MathUtils.lerp(keys[i],keys[i+1],frame-i);
}

const v = (x=0,y=0,z=0) => new Vector3(x,y,z);
const smooth = (x:number) => MathUtils.smoothstep(x,0,1);
const pos = (joint:Object3D) => joint.getWorldPosition(v());
const rot = (joint:Object3D) => joint.getWorldQuaternion(new Quaternion());
const turn = (axis:Vector3, angle:number) => new Quaternion().setFromAxisAngle(axis,angle);

// 从绑定姿势预计算握拳，避免把上一个动作（如拉弓）的手指弯曲叠加到握柄上。
function gripFingers(model:Object3D) {
  const mesh = model.getObjectByProperty('isSkinnedMesh',true) as SkinnedMesh | undefined;
  const closed: {bone:Object3D; pose:Quaternion; saved:Quaternion}[] = [];
  if (!mesh) return closed;
  const {bones,boneInverses} = mesh.skeleton;
  const inverses = new Map<Object3D,Matrix4>(bones.map((bone,i)=>[bone,boneInverses[i]]));
  const curls = {index:[48,78,54],middle:[50,80,54],ring:[51,80,54],pinky:[53,80,52],thumb:[0,32,32]};
  for (const side of ['l','r']) for (const [finger,angles] of Object.entries(curls)) {
    angles.forEach((angle,index) => {
      const bone = mesh.skeleton.getBoneByName(finger+'_0'+(index+1)+'_'+side);
      if (!bone?.parent) return;
      const parent = inverses.get(bone.parent);
      const bind = inverses.get(bone);
      if (!bind || !parent) return;
      const local = parent.clone().multiply(bind.clone().invert());
      const pose = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(local));
      if (finger==='thumb' && index===0 && bone.children.length) {
        const axis = bone.children[0].position.clone().normalize().applyQuaternion(pose);
        const target = v(side==='l' ? .72 : -.72,1,.36).normalize();
        pose.premultiply(new Quaternion().setFromUnitVectors(axis,target));
      } else pose.multiply(turn(v(1),MathUtils.degToRad(angle)));
      closed.push({bone,pose,saved:new Quaternion()});
    });
  }
  return closed;
}

// 把掌长计入前臂，先估算自然肘位。手指沿掌骨 +Y、指根横排沿 +Z；
// 两手独立绕柄转动，拇指朝工具头。再用实际握点反推腕位，交给双骨 IK。
function gripPalm(arm:Object3D[], grip:Vector3, pole:Vector3, offset:Vector3, frame:Quaternion, side:number) {
  const origin = pos(arm[0]), elbow = pos(arm[1]);
  const a = origin.distanceTo(elbow), b = elbow.distanceTo(pos(arm[2]))+offset.y;
  const dir = grip.clone().sub(origin);
  const d = Math.max(.001,dir.length());
  dir.normalize();
  const along = (a*a-b*b+d*d)/(2*d);
  const bend = pole.clone().addScaledVector(dir,-pole.dot(dir)).normalize();
  const forward = dir.multiplyScalar(d-along).addScaledVector(bend,-Math.sqrt(Math.max(0,a*a-along*along)))
    .applyQuaternion(frame.clone().invert());
  const transverse = Math.hypot(forward.x,forward.y);
  const twist = Math.atan2(Math.max(.04,side*forward.x),forward.y)-Math.atan2(Math.abs(offset.x),transverse);
  const tilt = MathUtils.clamp(Math.atan2(forward.z,transverse),-.12,.69);
  return frame.clone().multiply(turn(v(0,0,1),-side*twist)).multiply(turn(v(1),tilt));
}

// 工具的局部 +Y 沿柄，+X 朝刃尖。击中和抬手共用同一套轴，避免接近落点时突变。
function toolAxes(facing:Quaternion, bank:number, tilt:number, lean:number) {
  const plane = bank ? facing.clone().multiply(turn(v(0,0,1),bank)) : facing;
  return {
    shaft: v(lean,Math.cos(tilt),Math.sin(tilt)).normalize().applyQuaternion(plane),
    edge: v(0,-Math.sin(tilt),Math.cos(tilt)).applyQuaternion(plane),
  };
}

// 斧柄有弧度。按 logging_axe.glb 在 Y=-.245 和 .005 处的截面中心校准左右手。
const AXE_GRIP_X = [-.036,.003] as const;
// 刃尖坐标来自成品 GLB，在游戏测试中与真实顶点比对。
export const PICK_TIP = new Vector3(.403,.484,0);
export const AXE_TIP = new Vector3(.294,.522,0);
// 手持和场景中的采集工具共用显示比例，模型、图标和战斗武器保留原尺寸。
export const WORK_TOOL_SCALE = .9;
export const STRIKE_TIME = .82;
export type Contact = { x:number; y:number; z:number; chop?:boolean };

/** 跳帧时只响最近的一击。重连或重进视野以当前节拍为初值。 */
export function strikeNumber(seconds:number) {
  return Math.max(0,Math.floor(seconds+1-STRIKE_TIME+1e-6));
}

/** 采矿、伐木和劈柴共用每秒一次的节拍，按肩宽和臂长适配六种身体。 */
export class MiningSwing {
  private readonly legs: Object3D[][];
  private readonly pelvis: Object3D;
  private readonly restHip = v();
  private readonly neck: Object3D;
  private readonly waist: Object3D;
  private readonly spine: Object3D;
  private readonly arms: Object3D[][];
  private readonly joints: {bone: Object3D; q: Quaternion}[];
  private readonly fingers: ReturnType<typeof gripFingers>;
  private applied = false;
  constructor(model: Object3D) {
    this.fingers = gripFingers(model);
    this.pelvis = model.getObjectByName('pelvis')!;
    this.legs = ['l','r'].map(side => ['thigh','calf','foot'].map(id => model.getObjectByName(id+'_'+side)!));
    this.neck = model.getObjectByName('neck_01')!;
    this.waist = model.getObjectByName('spine_01')!;
    this.spine = model.getObjectByName('spine_02')!;
    this.arms = ['l','r'].map(side => ['upperarm','lowerarm','hand'].map(id => model.getObjectByName(id+'_'+side)!));
    this.joints = [this.waist,this.spine,...this.arms.flat(),this.neck,...this.legs.flat()].filter(Boolean).map(bone => ({bone,q:new Quaternion()}));
  }
  restore() {
    if (!this.applied) return;
    for (const {bone,q} of this.joints) bone.quaternion.copy(q);
    for (const {bone,saved} of this.fingers) bone.quaternion.copy(saved);
    this.pelvis.position.copy(this.restHip);
    this.applied = false;
  }
  private aim(bone:Object3D, from:Vector3, to:Vector3) {
    const parent = rot(bone.parent!).invert();
    const delta = new Quaternion().setFromUnitVectors(from.applyQuaternion(parent).normalize(),to.applyQuaternion(parent).normalize());
    bone.quaternion.premultiply(delta);
  }
  private solve(chain:Object3D[], targetPoint:Vector3, rotation:Quaternion, pole:Vector3, arm:boolean) {
    const [upper,lower,end] = chain;
    const start = pos(upper), middle = pos(lower);
    const a = start.distanceTo(middle), b = middle.distanceTo(pos(end));
    const target = targetPoint.sub(start);
    const d = MathUtils.clamp(target.length(),Math.abs(a-b)+.001,(a+b)*(arm ? .998 : 1));
    const axis = target.normalize();
    const along = (a*a-b*b+d*d)/(2*d);
    const bend = pole.addScaledVector(axis,-pole.dot(axis)).normalize().multiplyScalar(Math.sqrt(Math.max(0,a*a-along*along)));
    this.aim(upper,middle.sub(start),bend.addScaledVector(axis,along));
    const pivot = pos(lower);
    this.aim(lower,pos(end).sub(pivot),axis.multiplyScalar(d).add(start).sub(pivot));
    end.quaternion.copy(rot(lower).invert().multiply(rotation));
    if (arm) this.rollForearm(lower,end);
  }
  private rollForearm(lower:Object3D, hand:Object3D) {
    // 前臂沿肘到腕的骨轴分担旋前/旋后，腕位和世界空间的握姿保持不变。
    const forearm = hand.position.clone().normalize();
    const {x,y,z,w} = hand.quaternion;
    forearm.multiplyScalar(forearm.dot(v(x,y,z)));
    const twist = new Quaternion(forearm.x,forearm.y,forearm.z,w).normalize();
    const roll = new Quaternion().slerp(twist,.62);
    lower.quaternion.multiply(roll);
    hand.quaternion.premultiply(roll.invert());
  }
  apply(root:Object3D, tool:Object3D, seconds:number, contact?: Contact, axe=false) {
    if (!this.pelvis || this.joints.length !== 15) return;
    this.restHip.copy(this.pelvis.position);
    for (const {bone,q} of this.joints) q.copy(bone.quaternion);
    for (const {bone,pose,saved} of this.fingers) {
      saved.copy(bone.quaternion);
      bone.quaternion.copy(pose);
    }
    this.applied = true;
    const chop = axe && contact?.chop;
    const facing = rot(root);
    const origin = pos(root);
    const distance = contact ? Math.hypot(contact.x-origin.x,contact.z-origin.z) : .875;
    const far = MathUtils.clamp((distance-.875)/.1,-1,1);
    // 以触碰为周期起点，让回收跨过整秒。肩胯先于工具约 70 毫秒开始下沉。
    const t = (Math.max(0,seconds)+1-STRIKE_TIME)%1;
    const apex = chop ? .66 : axe ? .71 : .68;
    const drop = Math.max(0,(t-apex)/(1-apex));
    // 抬手、髋高和胸椎旋转分别采样。源片段的触碰和蓄力帧对齐到游戏的固定节拍。
    const keys = chop ? workMotion.Chop_Tree : axe ? workMotion.Chop_Wood : workMotion.Mining;
    const phase = .5*(t < apex ? t/apex : 1+drop);
    const arcLift = t < apex ? smooth((t-.034)/(apex-.034)) : 1-drop*drop*(1.85-.85*drop);
    const lift = MathUtils.lerp(arcLift,sample(keys.lift,phase),.48);
    const follow = smooth((t-.05)/(apex-.12)) * (1-smooth((t-apex+.07)/(1-apex+.07)));
    const load = 1-MathUtils.lerp(follow,sample(keys.rise,phase),.55);
    const turn = MathUtils.lerp(follow,sample(keys.turn,phase),.62);
    const bounce = (chop ? .06 : axe ? .052 : .078)*Math.sin(Math.PI*smooth(t/.17));
    // 保留底层动画中双脚的位置和朝向，让膝盖吸收重心变化。
    const feet = this.legs.map(([,,foot]) => ({at:pos(foot),rotation:rot(foot)}));
    const shift = v((chop ? .032 : .015)*(1-2*follow),-.008-(chop ? .038 : .057)*load,.058*load);
    const hip = pos(this.pelvis).add(shift.applyQuaternion(facing));
    this.pelvis.position.copy(this.pelvis.parent!.worldToLocal(hip));
    for (const [i,foot] of feet.entries()) {
      const pole = v(i ? -.58 : .16,0,1).applyQuaternion(facing);
      this.solve(this.legs[i],foot.at,foot.rotation,pole,false);
    }
    const lean = (chop ? .29 : axe ? .47 : .51)+.14*far;
    const yaw = chop ? .48-.75*turn : .36-.38*turn;
    this.waist.rotateX(lean*.6*(1-turn));
    this.spine.rotateX(lean*.4*(1-turn)-.08*turn);
    this.spine.rotateY(yaw);
    this.neck.rotateY(-yaw*.75+.12);
    this.neck.rotateX((chop ? .04 : .14)*follow-.14*load);
    const [upper, lower, hand] = this.arms[0];
    const shoulder = pos(upper), elbow = pos(lower);
    const length = shoulder.distanceTo(elbow) + elbow.distanceTo(pos(hand));
    const reach = MathUtils.smoothstep(length,.41,.49);
    const raised = chop ? v(-.31*lift,-.22+.60*lift,.81)
      : v(.12-.10*lift,-.45+(1.06-.10*reach)*lift,.68+.07*lift);
    const center = shoulder.lerp(pos(this.arms[1][0]),.5).add(raised.multiplyScalar(length).applyQuaternion(facing));

    // 用臂长适配少年和成人，避免待机起伏或地面高度改变斧柄角度与尺寸。
    const impact = chop ? 1 : axe ? 1.35+.07*reach : 1.32;
    const sideLean = chop ? .05-.16*reach : -.14-.13*reach;
    const scale = (axe && !chop ? .99+.02*reach : .96) * WORK_TOOL_SCALE;
    const bank = chop ? 1.35 : 0;
    const arc = 4*lift*(1-lift);
    const sweep = lift + arc*(t < apex ? -.035 : .06);
    const tilt = MathUtils.lerp(impact,chop ? .08 : axe ? -.21 : -.10,sweep)-bounce;
    const lateral = MathUtils.lerp(sideLean,-.03,smooth((lift-.45)/.55));
    const {shaft,edge} = toolAxes(facing,chop ? bank-.91*lift : 0,tilt,lateral);
    const normal = edge.clone().cross(shaft).normalize();
    const orientation = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(edge,shaft,normal));

    // 从刃尖接触点反求低位，让收手和下挥的刃尖沿不同的弧线经过。
    const low = contact ? v(contact.x,contact.y,contact.z) : root.localToWorld(v(0,axe ? .86 : .826,.875));
    const strike = toolAxes(facing,bank,impact,sideLean);
    const tip = axe ? AXE_TIP : PICK_TIP;
    low.addScaledVector(strike.shaft,-(tip.y+.12)*scale).addScaledVector(strike.edge,-tip.x*scale);
    center.lerp(low,1-lift);
    // 横砍临近树干时稍收肘，竖劈和挥镐在半程为额头留出空间。
    const extension = chop ? -.067*(1-lift) : axe ? .015 : .04*reach;
    center.addScaledVector(v(0,0,1).applyQuaternion(facing),extension*arc);
    tool.position.copy(root.worldToLocal(center.clone().addScaledVector(shaft,.12*scale)));
    tool.quaternion.copy(facing.clone().invert().multiply(orientation));
    tool.scale.setScalar(scale / root.getWorldScale(v()).y);
    const frame = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(normal,edge,shaft));
    for (let i=0;i<2;i++) {
      const side = i===0 ? 1 : -1;
      const grip = center.clone().addScaledVector(shaft,-side*.125*scale);
      if (axe) grip.addScaledVector(edge,AXE_GRIP_X[i]*scale);
      const socket = this.arms[i][2].getObjectByName(i === 0 ? 'Shield_L' : 'Weapon_R');
      const offset = socket ? socket.position.clone().multiply(this.arms[i][2].getWorldScale(v())) :
        v(.034*side,.109,0).multiplyScalar(scale);
      const pole = (i===0 ? chop ? v(1,-.12,-.58) : v(1,-.70,-.72) : v(-1,-.75,-.38)).applyQuaternion(facing);
      const palm = gripPalm(this.arms[i],grip,pole,offset,frame,side);
      this.solve(this.arms[i],grip.sub(offset.applyQuaternion(palm)),palm,pole,true);
    }
  }
}
