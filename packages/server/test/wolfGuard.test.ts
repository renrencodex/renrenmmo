import { describe, expect, it } from 'vitest';
import {
  ARMOR_SERIES, DROP_PICKUP_DELAY_MS, ITEMS, ARMOR_SLOTS, WOLF_GUARD, canEquip, defaultAppearance,
  emptyMap, isWolfGuard, rollWolfGuard, totalXpForLevel,
} from '@mmo/shared';
import { World } from '../src/world';

describe('银狼卫战士锁甲', () => {
  it('只给 15 至 19 级的战士战利品增加独立判定，七个部位各占七分之一', () => {
    const none = () => { throw Error('不符合条件时不应抽取'); };
    for (const role of ['mage','knight','archer',undefined] as const) {
      expect(rollWolfGuard(15, true, role, none)).toBeNull();
    }
    for (const level of [14,20]) expect(rollWolfGuard(level, false, 'adventurer', none)).toBeNull();
    for (const elite of [false,true]) {
      const chance = elite ? .05 : .02;
      expect(rollWolfGuard(15, elite, 'adventurer', () => chance)).toBeNull();
      ARMOR_SLOTS.forEach((slot,i) => {
        const rolls = [chance - .00001, (i + .5) / ARMOR_SLOTS.length];
        const item = WOLF_GUARD[slot];
        expect(rollWolfGuard(19, elite, 'adventurer', () => rolls.shift()!)).toBe(item);
        expect(canEquip('adventurer',14,item)).toBe(false);
        expect(canEquip('adventurer',15,item)).toBe(true);
        expect(canEquip('knight',30,item)).toBe(false);
        const source = slot === 'shoulders' || slot === 'belt' ? `mail_${slot}_4` as const : ARMOR_SERIES.breaker.items[slot];
        const { tier, quality, armor, regen, sellPrice } = ITEMS[source];
        expect(ITEMS[item]).toMatchObject({ slot, material:'mail', tier, quality, armor, regen, sellPrice });
        expect(ITEMS[item].set).toBeUndefined();
      });
    }
  });

  it.each([false,true])('战士从怪物掉落中拾取七件，逐件穿戴和卸下（精锐 %s）', elite => {
    const rolls = ARMOR_SLOTS.flatMap((_,i) => [0, (i + .5) / ARMOR_SLOTS.length, 0]);
    const world = new World(emptyMap(256), () => .99, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      () => rolls.shift() ?? 1);
    const id = world.join('试穿战士', {send(){}}, 0, {x:40,z:41}, undefined, {}, null, {
      characterId:55, faction:'stonewatch', appearance:defaultAppearance('male'),
      classId:'adventurer', xp:totalXpForLevel(15),
    });
    const p = world['players'].get(id)!;
    for (const [i,slot] of ARMOR_SLOTS.entries()) {
      const now = 1000 * (i+1);
      const m = world['monstersById'].get(world.spawnMonster(p.x,p.z,'demon',15,undefined,elite))!;
      world['recordMonsterHit'](m,p,300,now-10);
      world['dropLoot'](m,now);
      const drops = [...world['drops'].values()].filter(d => isWolfGuard(d.item));
      const item = WOLF_GUARD[slot];
      expect(drops).toHaveLength(1);
      expect(drops[0]).toMatchObject({ item, count:1 });
      expect(drops[0]!.reservedFor?.characterId).toBe(elite ? 55 : undefined);
      p.x = drops[0]!.x;
      p.z = drops[0]!.z;
      world['pickUpNearby'](p,now+DROP_PICKUP_DELAY_MS+1);
      expect(world.equip(id,item,p.bag.slots.findIndex(s => s?.item === item),i+1)).toBe(true);
    }
    expect(p.equipment).toMatchObject(WOLF_GUARD);
    for (const slot of ARMOR_SLOTS) expect(world.unequip(id,slot)).toBe(true);
    for (const item of Object.values(WOLF_GUARD)) expect(p.bag.slots.some(s => s?.item === item)).toBe(true);
    expect(rolls).toEqual([]);
  });
});
