import {
  ARMOR_SERIES, CHARACTER_CLASSES, CLASS_NAMES, CLASS_SERIES, CLASS_SETS, EMPTY_ALLOCATION,
  EQUIPMENT_SETS, ITEMS, MAX_LEVEL, SET_PIECE_SLOTS, attributeStats, combatStats, equipmentAttributes,
  monsterHitPercent, readAffixMap, runeSockets, threatRuneBonus,
} from '@mmo/shared';
import type { AffixKind, CharacterClass, Equipment } from '@mmo/shared';

/** 每次命中等概率选一个部位。只过滤重复件时，收齐概率不受过滤影响。 */
export function collectionChance(kills: number, chance: number, pieces: number) {
  const counts = Array<number>(pieces + 1).fill(0);
  counts[0] = 1;
  for (let i = 0; i < kills; i++) {
    for (let n = pieces - 1; n >= 0; n--) {
      const gain = counts[n]! * chance * (pieces - n) / pieces;
      counts[n + 1] = counts[n + 1]! + gain;
      counts[n] = counts[n]! - gain;
    }
  }
  return counts[pieces]!;
}

/** 固定头胸手腿足，比较两个独立部位。从相同的五件开始，避免把套装效果误算成护肩收益。 */
export function armorChoices(role: CharacterClass) {
  const series = ARMOR_SERIES[CLASS_SERIES[role][5]].items;
  const military = EQUIPMENT_SETS[CLASS_SETS[role][6]!].items;
  const material = ITEMS[series.chest].material!;
  const core: Equipment = Object.fromEntries(SET_PIECE_SLOTS.map(slot => [slot, series[slot]]));
  return {
    五件散件: core,
    配十五级: { ...core, shoulders: `${material}_shoulders_4`, belt: `${material}_belt_4` },
    六阶七件: series,
    配三十级: { ...core, shoulders: `${material}_shoulders_7`, belt: `${material}_belt_7` },
    配传奇: { ...core, shoulders: `dragon_${material}_shoulders`, belt: `dragon_${material}_belt` },
    军装五件: Object.fromEntries(SET_PIECE_SLOTS.map(slot => [slot, military[slot]])),
    军装七件: military,
  } satisfies Record<string, Equipment>;
}

export function armorTrial(role: CharacterClass, gear: Equipment) {
  const slots = Object.keys(gear);
  const attributes = attributeStats(role, MAX_LEVEL, EMPTY_ALLOCATION, equipmentAttributes(role, EMPTY_ALLOCATION, gear));
  const stats = combatStats(gear, {}, {}, role, MAX_LEVEL);
  const enhanced = combatStats(gear, {}, Object.fromEntries(slots.map(slot => [slot, 10])), role, MAX_LEVEL);
  // 每种符文独立测上限。不能把在不同方案下测得的上限同时加给一套装备。
  const runes = (kind: AffixKind) => readAffixMap(Object.fromEntries(slots.map(slot => [slot, [{ kind, tier: 3 }]])), gear);
  const peak = (kind: Exclude<AffixKind, 'threat'>) => combatStats(gear, runes(kind), {}, role, MAX_LEVEL)[kind];
  return {
    armor: stats.armor, enhanced: enhanced.armor, hp: attributes.maxHp, mana: attributes.maxMana,
    effectiveHp: attributes.maxHp * (1 + stats.armor / 100), regen: stats.campHealBonus,
    dexterity: attributes.total.dexterity, intelligence: attributes.total.intelligence,
    dragonHit: monsterHitPercent(attributes.accuracy, MAX_LEVEL, 'dragon'),
    sockets: Object.values(gear).reduce((n, item) => n + runeSockets(item), 0),
    critRate: peak('critRate'), critDamage: peak('critDamage'), lifesteal: peak('lifesteal'),
    thorns: peak('thorns'), threat: threatRuneBonus(runes('threat')),
  };
}

export function printArmorBalance() {
  console.log('30 级只穿防具，不分配属性。前五组使用六阶散件，后两组使用大元帅军装。每种三级符文单独镶满，百分比各自独立。');
  const percent = (value: number) => Math.round(value * 100);
  console.table(CHARACTER_CLASSES.flatMap(role => Object.entries(armorChoices(role)).map(([name, gear]) => {
    const t = armorTrial(role, gear);
    return { 职业: CLASS_NAMES[role], 组合: name, 护甲: t.armor, 满强: t.enhanced, 理论承伤: +t.effectiveHp.toFixed(2),
      敏捷: t.dexterity, 巨龙命中: t.dragonHit, 智慧: t.intelligence, 法力: t.mana, 孔: t.sockets,
      暴击: percent(t.critRate), 暴伤: percent(t.critDamage), 吸血: percent(t.lifesteal), 反甲: percent(t.thorns), 仇恨: percent(t.threat) };
  })));
}
