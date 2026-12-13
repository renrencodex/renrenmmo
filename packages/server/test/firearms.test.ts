import { describe, expect, it } from 'vitest';
import { defaultAppearance, emptyMap } from '@mmo/shared';
import type { Equipment, Inventory, Point, ServerMsg } from '@mmo/shared';
import { World } from '../src/world';

function player(world: World, gear: Equipment = { mainHand: 'pistol_1' }, at: Point = { x: 80.5, z: 80.5 },
  faction: 'stonewatch' | 'tidebound' = 'stonewatch', items: Inventory = {}, hp = 100) {
  const messages: ServerMsg[] = [];
  const conn = { send: (message: ServerMsg) => messages.push(message) };
  const id = world.join(faction, conn, 0, at, hp, items, null,
    { characterId: faction === 'stonewatch' ? 1 : 2, faction, appearance: defaultAppearance('male'), equipment: gear });
  return { id, messages, conn };
}
function hits(messages: ServerMsg[], from: number) {
  return messages.filter(m => m.t === 'hit' && m.from === from);
}

describe('枪械无需换弹的权威战斗', () => {
  it('连续射击超过旧弹匣容量也不会停火，且不发送任何换弹状态', () => {
    const world = new World(emptyMap(256), () => .9, undefined, undefined, Math.random, () => 0, () => 1);
    const gunner = player(world);
    const monster = world.spawnMonster(85.5, 80.5, 'demon', 30);
    const m = world['monstersById'].get(monster)!;
    m.maxHp = m.hp = 1_000_000;
    const p = world['players'].get(gunner.id)!;
    p.maxHp = p.hp = 1_000_000;
    world.setTarget(gunner.id, monster, 1);
    gunner.messages.length = 0;
    for (let t = 0; t <= 10_000; t += 100) world.tick(t);
    expect(world.stats.pistolShots).toBeGreaterThan(8);
    expect(hits(gunner.messages, gunner.id).length).toBeGreaterThan(8);
    expect(gunner.messages.some(message => message.t === 'firearmState')).toBe(false);
  });

  it('安全区内的空射只播放扣扳机动作，不计射击也不改变枪械状态', () => {
    const world = new World(emptyMap(256), () => .9, undefined, undefined, Math.random, () => 0, () => 1);
    const gunner = player(world, { mainHand: 'pistol_1' }, { x: 128.5, z: 128.5 });
    world.tick(0);
    gunner.messages.length = 0;
    world.attackInput(gunner.id, true, 0, { x: 1, z: 0 });
    expect(gunner.messages).toContainEqual({
      t: 'attackMiss', id: gunner.id, direction: { x: 1, z: 0 }, shot: { interval: 800, dry: true },
    });
    expect(world.stats.pistolShots).toBe(0);
    expect(gunner.messages.some(message => message.t === 'firearmState')).toBe(false);
  });

  it('使用药水后只有短暂动作硬直，硬直结束即可继续射击，不再等待装填', () => {
    const world = new World(emptyMap(256), () => .9, undefined, undefined, Math.random, () => 0, () => 1);
    const gunner = player(world, { mainHand: 'pistol_1' }, { x: 80.5, z: 80.5 }, 'stonewatch', { potion: 1 }, 50);
    const p = world['players'].get(gunner.id)!;
    world.tick(0);
    p.nextPotionAt = 0;
    expect(world.useItem(gunner.id, 'potion', 0)).toBe(true);
    gunner.messages.length = 0;
    p.nextAttackAt = 0;
    world['playerMissAttack'](p, 100);
    expect(gunner.messages).toHaveLength(0);
    world['playerMissAttack'](p, 900);
    expect(gunner.messages).toContainEqual({
      t: 'attackMiss', id: gunner.id, direction: { x: 0, z: 1 }, shot: { interval: 800 },
    });
    expect(gunner.messages.some(message => message.t === 'firearmState')).toBe(false);
  });
});
