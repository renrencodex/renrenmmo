import { describe, expect, it } from 'vitest';
import { BufferGeometry, Float32BufferAttribute, Group, SkinnedMesh } from 'three';
import { WolfMantle } from '../src/wolfMantle';

function outfit() {
  const group = new Group();
  const geometry = new BufferGeometry();
  geometry.morphAttributes.position = Array.from({length:4}, () => new Float32BufferAttribute([0,0,0],3));
  const mesh = new SkinnedMesh(geometry);
  mesh.name = 'WolfGuard_Mantle';
  group.add(mesh);
  return { motion: WolfMantle.bind(group)!, weights: mesh.morphTargetInfluences! };
}

describe('银狼卫跑动披风', () => {
  it('起跑展开、换向不断拍，停下后收回，未装备时不创建控制器', () => {
    expect(WolfMantle.bind(new Group())).toBeUndefined();
    const { motion,weights } = outfit();
    motion.update(0,false,0,0);
    motion.update(.035,true,.1,0);
    expect(weights[0]).toBeGreaterThan(0);
    expect(weights[0]).toBeLessThan(1);
    motion.update(.05,true,.25,0);
    expect(weights[0]).toBe(1);
    expect(weights[3]).toBeCloseTo(1);
    motion.update(.01,true,.26,-Math.PI/4);
    expect(weights[0]).toBeGreaterThan(1);
    motion.update(.08,false,0,0);
    expect(weights[0]).toBeGreaterThan(0);
    expect(weights[0]).toBeLessThan(1);
    motion.update(.2,false,0,0);
    expect(weights.every(w=>w===0)).toBe(true);
  });

  it('跑动中换装立即跟上步态，相位跨越循环边界时连续，人物间互不影响', () => {
    const a = outfit(), b = outfit();
    a.motion.update(0,true,1,0);
    b.motion.update(0,true,0,0);
    expect(a.weights[0]).toBe(1);
    a.weights.forEach((w,i)=>expect(w).toBeCloseTo(b.weights[i]!));
    a.motion.update(.1,true,.25,Math.PI/4);
    expect(a.weights[0]).toBeGreaterThan(b.weights[0]!);
    expect(b.weights[3]).toBeCloseTo(0);
  });
});

describe('银狼卫跳跃披风', () => {
  it('跳劈随动作进度展开，落地后回位，反复跳转到最高点时姿势一致', () => {
    const { motion, weights } = outfit();
    const sample = (frame: number) => {
      motion.sample(frame / 50, 0, 0, 'Axe_2H_JumpChop');
      return [...weights];
    };
    expect(sample(10)[0]).toBeGreaterThan(0);
    const peak = sample(19);
    expect(peak[0]).toBeGreaterThan(1);
    expect(sample(28)[0]).toBeLessThan(peak[0]!);
    expect(sample(32)[0]).toBeGreaterThan(0);
    expect(sample(50).every(w=>w===0)).toBe(true);
    expect(sample(19)).toEqual(peak);
  });

  it('三段跳跃衔接处不重置，跑跳和落地中断时从当前布面过渡', () => {
    const { motion, weights } = outfit();
    motion.update(0,true,.25,0);
    const run = [...weights];
    motion.update(0,false,0,0,'Jump_Start');
    expect(weights).toEqual(run);
    motion.update(.1,false,1,0,'Jump_Start');
    const takeoff = [...weights];
    motion.update(0,false,0,0,'Jump_Loop');
    expect(weights).toEqual(takeoff);
    motion.update(.275,false,.5,0,'Jump_Loop');
    expect(weights[0]).toBeGreaterThan(takeoff[0]!);
    motion.update(.275,false,1,0,'Jump_Loop');
    const descend = [...weights];
    motion.update(0,false,0,0,'Jump_Land');
    expect(weights).toEqual(descend);
    motion.update(0,false,0,0,'Roll');
    expect(weights).toEqual(descend);
    motion.update(.1,false,0,0,'Roll');
    expect(weights.every(w=>w===0)).toBe(true);
  });
});
