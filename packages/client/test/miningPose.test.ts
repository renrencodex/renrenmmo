import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { AnimationMixer, Box3, Group, InstancedMesh, Matrix4, Mesh, Quaternion, Texture, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { WORK_STANCE_RANGE } from '@mmo/shared';
import { exposedSeam } from '../src/isleOre';
import { HarvestFx } from '../src/harvestFx';
import { isleSupplies, splittingBlock, timberTree } from '../src/forestScene';
import { AXE_TIP, MiningSwing, STRIKE_TIME, PICK_TIP, strikeNumber } from '../src/miningPose';

const load = (file:string) => {
  const loader = new GLTFLoader().register(parser => {
    parser.loadTextureImage = async () => new Texture();
    return { name:'mining-rig' };
  });
  const body = readFileSync(new URL('../public/models/'+file+'.glb', import.meta.url));
  return loader.parseAsync(Uint8Array.from(body).buffer,'');
};
it.each(['male','female'].flatMap(sex=>['','_regular','_teen'].map(size=>sex+size)))(
  '采矿时双腕随前臂转动、手指扣柄，停止后恢复 %s 的手臂和手指', async name => {
    const {scene,animations} = await load('characters-v2/human_'+name);
    const root = new Group(), tool = (await load('pickaxe_steel')).scene;
    root.add(scene,tool);
    root.position.set(212,0,366);
    root.rotation.y = 1.32;
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(animations.find(a=>a.name==='Idle_Loop')!).play();
    const swing = new MiningSwing(scene);
    const waist = scene.getObjectByName('spine_01')!;
    const fingers = ['l','r'].flatMap(side=>['index','middle','ring','pinky','thumb']
      .flatMap(finger=>[1,2,3].map(j=>scene.getObjectByName(finger+'_0'+j+'_'+side)!)));
    const previous:Quaternion[] = [];
    let error=0;
    const height:number[]=[];
    for(let i=0;i<=100;i++) {
      mixer.setTime(i/100);
      const hand = scene.getObjectByName('hand_r')!;
      const before = hand.getWorldPosition(new Vector3());
      const restingWaist = waist.quaternion.clone();
      const relaxed = fingers.map(b=>b.quaternion.clone());
      swing.apply(root,tool,i/100);
      height.push(tool.localToWorld(new Vector3(0,.34,0)).y);
      for(const [index,joint] of ['Shield_L','Weapon_R'].entries()) {
        const grip=scene.getObjectByName(joint)!;
        const mounted=tool.worldToLocal(grip.getWorldPosition(new Vector3()));
        error=Math.max(error,mounted.distanceTo(new Vector3(0,index ? .005 : -.245,0)));
        const wrist = grip.parent!;
        const rotation = wrist.getWorldQuaternion(new Quaternion());
        if (previous[index]) expect(rotation.angleTo(previous[index])).toBeLessThan(.25);
        previous[index] = rotation;
        expect(wrist.quaternion.angleTo(new Quaternion())).toBeLessThan(1.1);
        const knuckle = wrist.getObjectByName(index ? 'middle_02_r' : 'middle_02_l')!;
        expect(knuckle.quaternion.angleTo(new Quaternion())).toBeGreaterThan(1.2);
      }
      swing.restore();
      expect(waist.quaternion.equals(restingWaist)).toBe(true);
      expect(fingers.every((b,j)=>b.quaternion.equals(relaxed[j]))).toBe(true);
      expect(hand.getWorldPosition(new Vector3()).distanceTo(before)).toBeLessThan(1e-6);
    }
    expect(error).toBeLessThan(.005);
    expect(Math.max(...height)-Math.min(...height)).toBeGreaterThan(.65);
  });

it.each([
  ['采矿',false,false,.826],
  ['伐木',true,true,1.06],
  ['木墩劈柴',true,false,.86],
] as const)('%s 屈膝时双脚不滑动，刃尖按节拍接触，收工后恢复站姿', async (_,axe,chop,y) => {
  const {scene,animations} = await load('characters-v2/human_female_teen');
  const root = new Group(), tool = new Group();
  root.add(scene,tool);
  root.position.set(32,.3,18);
  root.rotation.y = 1.2;
  const target = root.localToWorld(new Vector3(0,y,.875));
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(animations.find(a=>a.name==='Idle_Loop')!).play();
  const swing = new MiningSwing(scene);
  const hip = scene.getObjectByName('pelvis')!;
  const feet = ['foot_l','foot_r'].map(name=>scene.getObjectByName(name)!);
  const joints = ['neck_01','thigh_l','thigh_r','calf_l','calf_r'].map(name=>scene.getObjectByName(name)!).concat(feet);
  for (let i=0;i<=100;i++) {
    const time = i/100;
    mixer.setTime(time);
    const rest = hip.position.clone(), height = hip.getWorldPosition(new Vector3()).y;
    const rotations = joints.map(j=>j.quaternion.clone());
    const anchors = feet.map(f=>f.getWorldPosition(new Vector3()));
    const angles = feet.map(f=>f.getWorldQuaternion(new Quaternion()));
    swing.apply(root,tool,time,{x:target.x,y:target.y,z:target.z,chop},axe);
    for (const [j,foot] of feet.entries()) {
      expect(foot.getWorldPosition(new Vector3()).distanceTo(anchors[j])).toBeLessThan(1e-5);
      expect(foot.getWorldQuaternion(new Quaternion()).angleTo(angles[j])).toBeLessThan(1e-5);
    }
    const tip = tool.localToWorld((axe ? AXE_TIP : PICK_TIP).clone());
    const drop = height-hip.getWorldPosition(new Vector3()).y;
    if (time===.5) expect(drop).toBeLessThan(.015);
    if (time===STRIKE_TIME) {
      expect(tip.distanceTo(target)).toBeLessThan(1e-5);
      expect(drop).toBeGreaterThan(.04);
    } else {
      const localTip = root.worldToLocal(tip);
      expect(chop ? .875-localTip.z : localTip.y-y).toBeGreaterThan(0);
    }
    swing.restore();
    expect(hip.position.equals(rest)).toBe(true);
    expect(joints.every((j,k)=>j.quaternion.equals(rotations[k]))).toBe(true);
  }
});

function extreme(root:Group, axis:'x'|'y') {
  const best = new Vector3(-Infinity,-Infinity,-Infinity), v = new Vector3();
  root.updateMatrixWorld(true);
  root.traverse(obj => {
    if (!(obj instanceof Mesh)) return;
    const vertices = obj.geometry.getAttribute('position');
    for (let i=0;i<vertices.count;i++) {
      v.fromBufferAttribute(vertices,i).applyMatrix4(obj.matrixWorld);
      if (v[axis]>best[axis]) best.copy(v);
    }
  });
  return best;
}

it.each(['male','female'].flatMap(sex=>['','_regular','_teen'].map(size=>sex+size)))(
  '%s 在服务器准许的站位边缘也能双手握牢，两把镐的实际刃尖均对准矿晶顶点', async name => {
    const {scene,animations} = await load('characters-v2/human_'+name);
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(animations.find(a=>a.name==='Idle_Loop')!).play();
    const swing = new MiningSwing(scene);
    for (const [grade,ore,rockHeight] of [['steel','refined_iron',2.46],['bronze','iron_ore',1]] as const) {
      const {scene:tool} = await load('pickaxe_'+grade);
      const tip = extreme(tool,'x');
      expect(tip.distanceTo(PICK_TIP)).toBeLessThan(.001);
      const root = new Group().add(scene,tool);
      const site = {x:362,z:79.5,at:{x:362,z:82},rockHeight};
      const seam = exposedSeam((await load('item_'+ore)).scene,site);
      const vein = new Group().add(seam.root);
      vein.position.set(site.x,0,site.z);
      const top = extreme(vein,'y');
      expect(top.distanceTo(new Vector3().copy(seam.point))).toBeLessThan(.0001);
      for (const delta of [-WORK_STANCE_RANGE,0,WORK_STANCE_RANGE]) {
        root.position.set(site.at.x,0,site.at.z+delta);
        root.rotation.y = Math.PI;
        let worst = 0;
        for (let i=0;i<4;i++) for (const frame of [0,.12,.54,.65,.72,.78,STRIKE_TIME,.92]) {
          mixer.setTime(i+frame);
          swing.apply(root,tool,i+frame,seam.point);
          expect(tool.scale.distanceTo(new Vector3().setScalar(.96*.9))).toBeLessThan(1e-6);
          if (frame===STRIKE_TIME) expect(tool.localToWorld(tip.clone()).distanceTo(top)).toBeLessThan(.001);
          for (const [index,joint] of ['Shield_L','Weapon_R'].entries()) {
            const socket = scene.getObjectByName(joint)!;
            const hand = socket.getWorldPosition(new Vector3());
            const wrist = socket.parent!;
            const forearm = wrist.getWorldPosition(new Vector3()).sub(wrist.parent!.getWorldPosition(new Vector3()));
            const palm = new Vector3(0,1,0).applyQuaternion(wrist.getWorldQuaternion(new Quaternion()));
            expect(forearm.angleTo(palm)).toBeLessThan(Math.PI/4);
            worst=Math.max(worst,tool.worldToLocal(hand).distanceTo(new Vector3(0,index ? .005 : -.245,0)));
          }
          swing.restore();
        }
        expect(worst).toBeLessThan(.005);
      }
      seam.update(0,true);
      expect(extreme(vein,'y').y).toBeLessThan(top.y*.6);
      seam.update(1,false);
      expect(extreme(vein,'y').distanceTo(top)).toBeLessThan(.0001);
    }
  });

it('击打节拍按同一个起点采样，掉帧与重进视野不补旧声，碎屑有总量上限', () => {
  expect([0,.81,.82,1.04,1.82,2.42,2.82,3.82,4].map(strikeNumber)).toEqual([0,0,1,1,2,2,3,4,4]);
  const scene=new Group(), fx=new HarvestFx(scene);
  for (let i=0;i<100;i++) fx.hit({x:0,y:.8,z:0},'core',1,false);
  fx.update(50);
  expect(fx.points.geometry.drawRange.count).toBe(144);
  fx.update(100,true);
  expect(fx.points.geometry.drawRange.count).toBe(36);
  fx.update(890);
  expect(fx.points.visible).toBe(false);
  fx.dispose();
  expect(scene.children).toHaveLength(0);
});

// 与成品模型的三角面求交，避免用直柄假设或动作代码里的常量验证弯柄。
function handleCenter(tool:Group, height:number) {
  tool.updateMatrixWorld(true);
  const section=new Box3();
  tool.traverse(mesh=>{
    if (!(mesh instanceof Mesh)) return;
    const {index,attributes:{position}}=mesh.geometry;
    const vertex=(i:number)=>new Vector3().fromBufferAttribute(position,index ? index.getX(i) : i)
      .applyMatrix4(mesh.matrixWorld);
    for (let i=0;i<(index?.count ?? position.count);i+=3) {
      const triangle=[vertex(i),vertex(i+1),vertex(i+2)];
      for (let j=0;j<3;j++) {
        const a=triangle[j], b=triangle[(j+1)%3];
        if (a.y===b.y || (a.y-height)*(b.y-height)>0) continue;
        section.expandByPoint(a.clone().lerp(b,(height-a.y)/(b.y-a.y)));
      }
    }
  });
  expect(section.isEmpty()).toBe(false);
  return section.getCenter(new Vector3());
}

it.each(['male','female'].flatMap(sex=>['','_regular','_teen'].map(size=>sex+size)))(
  '%s 伐木和劈柴时扣住弯柄、手腕不反折，站位边缘也能击中', async name => {
    const {scene,animations}=await load('characters-v2/human_'+name);
    const mixer=new AnimationMixer(scene);
    mixer.clipAction(animations.find(a=>a.name==='Idle_Loop')!).play();
    const swing=new MiningSwing(scene);
    const {scene:tool}=await load('logging_axe');
    const centers=[handleCenter(tool,-.245),handleCenter(tool,.005)];
    const armLength=scene.getObjectByName('lowerarm_l')!.position.length()+scene.getObjectByName('hand_l')!.position.length();
    const size=Math.max(0,Math.min(1,(armLength-.41)/.08));
    const splitScale=.99+.02*size*size*(3-2*size);
    const fingers=['l','r'].map(side=>scene.getObjectByName('middle_02_'+side)!);
    const tip=extreme(tool,'x');
    expect(tip.distanceTo(AXE_TIP)).toBeLessThan(.001);
    const root=new Group().add(scene,tool);
    const log=(await load('item_wood_log')).scene, bundle=(await load('item_firewood')).scene;
    const tree={x:49,z:12,treeHeight:4,at:{x:50.13,z:12}};
    const fire={x:103,z:30,at:{x:102,z:31.25}};
    const block=splittingBlock(fire,log,bundle);
    const pine=timberTree(tree,new Group(),log);
    for (const [at,point,yaw] of [[fire.at,block.point,Math.PI],[tree.at,pine.point,-Math.PI/2]] as const) {
      const top=new Vector3().copy(point);
      for (const delta of [-WORK_STANCE_RANGE,0,WORK_STANCE_RANGE]) {
        root.position.set(at.x-delta*Math.sin(yaw),0,at.z-delta*Math.cos(yaw));
        root.rotation.y=yaw;
        let worst=0;
        for (let i=0;i<4;i++) for (const phase of [0,.31,.38,.54,.69,.72,.75,.79,STRIKE_TIME,.92]) {
          mixer.setTime(i+phase);
          const before=fingers.map(f=>f.quaternion.clone());
          swing.apply(root,tool,i+phase,point,true);
          const expectedScale=(point===pine.point ? .96 : splitScale)*.9;
          expect(tool.scale.distanceTo(new Vector3().setScalar(expectedScale))).toBeLessThan(1e-5);
          if (phase===STRIKE_TIME) {
            expect(tool.localToWorld(tip.clone()).distanceTo(top)).toBeLessThan(.001);
            const edge=new Vector3(1,0,0).applyQuaternion(tool.quaternion);
            if (point===pine.point) {
              expect(edge.x).toBeGreaterThan(.8);
              expect(edge.z).toBeGreaterThan(.4);
            } else {
              expect(edge.y).toBeLessThan(-.95);
            }
          }
          for (const [index,joint] of ['Shield_L','Weapon_R'].entries()) {
            const socket=scene.getObjectByName(joint)!;
            const wrist=socket.parent!;
            const forearm=wrist.getWorldPosition(new Vector3()).sub(wrist.parent!.getWorldPosition(new Vector3()));
            const palm=new Vector3(0,1,0).applyQuaternion(wrist.getWorldQuaternion(new Quaternion()));
            expect(forearm.angleTo(palm)).toBeLessThan(Math.PI/4);
            expect(fingers[index].quaternion.angleTo(new Quaternion())).toBeGreaterThan(1.2);
            const grip=tool.worldToLocal(socket.getWorldPosition(new Vector3()));
            worst=Math.max(worst,grip.distanceTo(centers[index]));
          }
          swing.restore();
          expect(fingers.every((f,j)=>f.quaternion.equals(before[j]))).toBe(true);
        }
        expect(worst).toBeLessThan(.001);
      }
    }
  });

it('新进入林场直接显示树桩，确认砍倒时树向远离玩家的一侧倒下，刷新后恢复原树', async ()=>{
  const log=(await load('item_wood_log')).scene;
  const tree=timberTree({x:10,z:10,treeHeight:4.5,at:{x:11.13,z:10}},new Group(),log);
  tree.update(100,true);
  expect(tree.pivot.visible).toBe(false);
  tree.update(200,false);
  tree.hit(220);
  tree.update(260,false);
  expect(tree.pivot.visible).toBe(true);
  tree.fell(300);
  tree.update(1500,true);
  expect(new Vector3(0,1,0).applyQuaternion(tree.pivot.quaternion).x).toBeLessThan(-.9);
  tree.update(3000,true);
  expect(tree.pivot.visible).toBe(false);
  tree.update(603000,false,true);
  expect(tree.pivot.visible).toBe(true);
  expect(tree.pivot.quaternion.w).toBe(1);
});

it('铁心洲木料按三堆合批，保留全部原木的树皮、切面与投影', async () => {
  const [log,bundle,pick] = await Promise.all(['item_wood_log','item_firewood','pickaxe_bronze'].map(load));
  const parts: Mesh[] = [];
  log.scene.traverse(o => { if (o instanceof Mesh) parts.push(o); });
  expect(parts).toHaveLength(2);
  const {quarry,camp} = isleSupplies(log.scene,bundle.scene,pick.scene);
  const row = new Matrix4(), expected = log.scene.clone();
  const pieces: Mesh[] = [];
  expected.traverse(o => { if (o instanceof Mesh) pieces.push(o); });
  for (const [site,count] of [[quarry,2],[camp,1]] as const) {
    const placed=site.children.at(-1)!;
    expect(placed.scale.distanceTo(new Vector3().setScalar(1.12*.9))).toBeLessThan(1e-6);
    expect(placed.localToWorld(PICK_TIP.clone()).y).toBeCloseTo(.61,5);
    const batches: InstancedMesh[] = [];
    site.traverse(o => { if (o instanceof InstancedMesh) batches.push(o); });
    expect(batches).toHaveLength(parts.length*count);
    for (const [i,batch] of batches.entries()) {
      const part = i % parts.length;
      expect(batch.geometry).toBe(parts[part].geometry);
      expect(batch.material).toBe(parts[part].material);
      expect(batch.count).toBe(6);
      expect(batch.castShadow && batch.receiveShadow).toBe(true);
      const length = site===camp ? 2.08 : i < parts.length ? 2.63 : 2.18;
      let index = 0;
      for (let tier=0;tier<=2;tier++) for (let j=0;j<3-tier;j++) {
        expected.rotation.z = Math.PI/2;
        expected.scale.set(.155/.105,(length+.07*Math.sin(tier+j))/.5,.155/.105);
        expected.position.set(length/2,.155+tier*.265,(j-1+tier*.5)*.316);
        expected.updateMatrixWorld(true);
        batch.getMatrixAt(index++,row);
        expect(row.elements).toEqual(pieces[part].matrixWorld.elements.map(Math.fround));
      }
      batch.dispose();
    }
  }
  expect(log.scene.parent).toBeNull();
  expect(log.scene.scale.toArray()).toEqual([1,1,1]);
});
