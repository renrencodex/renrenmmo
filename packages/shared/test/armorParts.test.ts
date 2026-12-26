import { describe, expect, it } from 'vitest';
import {
  ARMOR_CLASS, ARMOR_SLOTS, BAG_SIZE, EQUIPMENT_DROP_POOLS, EQUIPMENT_DROP_TIERS, EQUIP_SLOTS, HIGH_ARMOR_DROPS,
  ARMOR_SERIES, CHARACTER_CLASSES, CLASS_SERIES, DRAGON_LEGENDARIES, ITEMS, SEPARATE_ARMOR_SLOTS,
  SET_PIECE_SLOTS, SHOP_GOODS, canEquip, canEquipClass, chestRewards,
  combatStats, decodeClientMsg, equipFromBag, equipmentDrop, readEquipment, readRuneTarget,
  runeSockets, setEffects, unequipToBag,
} from '../src/index';
import type { AffixMap, Bag, EnhanceMap, Equipment } from '../src/index';

describe('独立护肩和腰带', () => {
  it('四职业普通护肩与腰带各六档，1 级可以购买，普通掉落限定职业，银狼卫走专属掉落', () => {
    expect(new Set(EQUIP_SLOTS).size).toBe(9);
    expect(new Set(ARMOR_SLOTS).size).toBe(7);
    expect(SET_PIECE_SLOTS).toEqual(['head','chest','hands','legs','feet']);
    for (const material of ['mail','plate','leather','cloth'] as const) {
      const role = ARMOR_CLASS[material];
      for (const [tier,level] of [[1,1],[2,5],[4,15],[5,20],[6,25],[7,30]] as const) {
        const high = HIGH_ARMOR_DROPS.find(b => b.tier === tier);
        const pool = (high?.items ?? EQUIPMENT_DROP_POOLS[tier]).filter(id => canEquipClass(role,id));
        const offset = EQUIPMENT_DROP_TIERS.filter(b => (high || b.tier < tier) && level >= b.minLevel && level <= b.maxLevel)
          .reduce((sum,b) => sum + b.chance, 0);
        for (const slot of SEPARATE_ARMOR_SLOTS) {
          const id = `${material}_${slot}_${tier}` as const;
          expect(ITEMS[id]).toMatchObject({ slot, material, tier, requiredLevel:level, classOnly:role });
          expect(SHOP_GOODS.includes(id)).toBe(tier === 1);
          if (tier === 1) expect(ITEMS[id].buyPrice).toBe(20);
          for (const other of Object.values(ARMOR_CLASS)) expect(canEquip(other,level,id)).toBe(other === role);
          expect(canEquip(role,level-1,id)).toBe(false);
          expect(runeSockets(id)).toBe(2);
          expect(pool).toContain(id);
          const rolls = [offset + .001, (pool.indexOf(id)+.5) / pool.length];
          expect(equipmentDrop(level,()=>rolls.shift()!,()=>1,role)).toBe(id);
        }
      }
    }
    for (const slot of SEPARATE_ARMOR_SLOTS) {
      expect(EQUIPMENT_DROP_POOLS[4]).not.toContain(`wolf_guard_${slot}`);
    }
  });

  it('六阶职业散件七个部位均能在对应区间抽到，原武器池保留', () => {
    for (const role of CHARACTER_CLASSES) for (const key of CLASS_SERIES[role]) {
      const { items, levelRange, dropChance } = ARMOR_SERIES[key];
      for (const level of levelRange) {
        for (const [index, slot] of ARMOR_SLOTS.entries()) {
          const rolls = [dropChance - 1e-8, (index + .5) / ARMOR_SLOTS.length];
          const result = equipmentDrop(level, () => { throw Error('散件命中后不能再抽普通装备'); }, () => rolls.shift()!, role);
          expect(result).toBe(items[slot]);
          expect(ITEMS[result!]).toMatchObject({ slot, series: key, classOnly: role, requiredLevel: levelRange[0] });
        }
      }
    }
    for (let level = 20; level <= 30; level++) {
      const end = EQUIPMENT_DROP_TIERS.filter(b => level >= b.minLevel && level <= b.maxLevel)
        .reduce((sum, b) => sum + b.chance, 0);
      const high = HIGH_ARMOR_DROPS.find(b => level >= b.minLevel && level <= b.maxLevel)!;
      expect(ITEMS[equipmentDrop(level, () => end - 1e-8)!].slot).toBe('mainHand');
      expect(equipmentDrop(level, () => end + 1e-8)).toBe(`mail_shoulders_${high.tier}`);
      expect(equipmentDrop(level, () => end + high.chance + 1e-8)).toBeNull();
    }
  });

  it('珍藏箱可开出二、三阶护肩与腰带，四种材质的传奇款仍为巨龙专属', () => {
    const rolls = [0, 0, .9, .9, 0, 0, 5.5/7, 0, .9, 6.5/7];
    expect(chestRewards('treasure', () => rolls.shift()!)).toEqual(expect.arrayContaining([
      { item: 'garrison_shoulders', count: 1 }, { item: 'windstalker_belt', count: 1 },
    ]));
    expect(DRAGON_LEGENDARIES).toHaveLength(20);
    for (const material of ['mail','plate','leather','cloth'] as const) for (const slot of SEPARATE_ARMOR_SLOTS) {
      const item = `dragon_${material}_${slot}` as const;
      expect(DRAGON_LEGENDARIES).toContain(item);
      expect(ITEMS[item]).toMatchObject({ slot, requiredLevel: 30, quality: 'legendary', classOnly: ARMOR_CLASS[material] });
      expect(ITEMS[item].armor).toBeGreaterThan(ITEMS[`${material}_${slot}_7`].armor!);
      expect(runeSockets(item)).toBe(2);
    }
  });

  it('穿脱协议、存档和符文操作都拒绝错误部位', () => {
    const gear = { shoulders:'wolf_guard_shoulders', belt:'mail_belt_4' } as const;
    expect(readEquipment({ ...gear, legs:gear.belt, chest:gear.shoulders })).toEqual(gear);
    for (const slot of SEPARATE_ARMOR_SLOTS) {
      const item = gear[slot];
      for (const target of [...EQUIP_SLOTS,'shoulder','waist']) {
        const msg = { t:'unequip', slot:target, item };
        expect(decodeClientMsg(JSON.stringify(msg))).toEqual(target === slot ? msg : null);
        expect(readRuneTarget({ slot:target, item })).toEqual(target === slot ? { slot,item } : null);
      }
    }
  });

  it('满包能在原格替换，强化和符文随装备迁移，胸甲、腿甲及另一格保留', () => {
    const bag: Bag = { gold:0, slots:Array.from({length:BAG_SIZE},()=>({ item:'blade_1', count:1 })) };
    const suit = { chest:'wolf_guard_chest', legs:'wolf_guard_legs' } as const;
    const gear: Equipment = { ...suit, shoulders:'mail_shoulders_1', belt:'wolf_guard_belt' };
    const enhance: EnhanceMap = { chest:8, legs:6, shoulders:4, belt:3 };
    const affixes: AffixMap = { shoulders:[{ kind:'thorns', tier:1 }], belt:[{ kind:'lifesteal', tier:2 }] };
    const before = { item:'wolf_guard_shoulders', count:1, enhance:7, affixes:[{kind:'critRate',tier:2}] } as const;
    bag.slots[1] = { ...before, affixes:[...before.affixes] };
    expect(equipFromBag(bag,gear,affixes,before.item,1,enhance)).toBe(true);
    expect(bag.slots[1]).toEqual({ item:'mail_shoulders_1', count:1, enhance:4, affixes:[{kind:'thorns',tier:1}] });
    expect(gear).toEqual({ ...suit, shoulders:before.item, belt:'wolf_guard_belt' });
    expect(enhance).toEqual({ chest:8, legs:6, shoulders:7, belt:3 });
    expect(affixes).toEqual({ shoulders:before.affixes, belt:[{kind:'lifesteal',tier:2}] });
    const full = combatStats(gear,affixes,enhance);
    expect(setEffects(gear)).toEqual(setEffects(suit));
    expect(unequipToBag(bag,gear,affixes,'shoulders',before.item,enhance)).toBe(false);
    bag.slots[2] = null;
    expect(unequipToBag(bag,gear,affixes,'shoulders',before.item,enhance)).toBe(true);
    expect(bag.slots[2]).toEqual(before);
    const belt = combatStats(gear,affixes,enhance);
    expect(belt.armor).toBeLessThan(full.armor);
    expect(belt.critRate).toBeLessThan(full.critRate);
    expect(belt.lifesteal).toBe(full.lifesteal);
    bag.slots[3] = null;
    expect(unequipToBag(bag,gear,affixes,'belt',gear.belt,enhance)).toBe(true);
    expect(bag.slots[3]).toEqual({item:'wolf_guard_belt',count:1,enhance:3,affixes:[{kind:'lifesteal',tier:2}]});
    expect(gear).toEqual(suit);
    expect(enhance).toEqual({chest:8,legs:6});
    expect(affixes).toEqual({});
    expect(combatStats(gear,affixes,enhance).armor).toBeLessThan(belt.armor);
  });
});
