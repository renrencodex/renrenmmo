import { Color } from 'three';
import type { MeshStandardMaterial } from 'three';
import { militaryFabric } from './militaryFabric';
import { ITEMS, MILITARY_STYLES, type ItemId } from '@mmo/shared';
import { equipmentTint, isOutfitSkinMaterial } from './equipmentModels';

/**
 * 同一件源材质在不同槽位、不同装备上染色结果相同的判定键。
 * 军装按套系、档位以及胸甲/手套的专属花纹区分；其余按系列染色或肤色区分。
 */
export function outfitTintKey(material: MeshStandardMaterial, item?: ItemId, skinTint?: number): string {
  if (isOutfitSkinMaterial(material.name)) return `skin|${skinTint ?? 'keep'}`;
  if (item) {
    const def = ITEMS[item];
    if (def.set && def.set !== 'scavenger') return `fabric|${def.set}|${def.tier}|${def.slot}`;
    return `tint|${equipmentTint(item).join(',')}`;
  }
  return 'plain';
}

/** 穿戴和掉落共用原素材的 PBR 分区，不能把布料、皮带也变成整片金属。 */
export function tintOutfitMaterial(material: MeshStandardMaterial, item?: ItemId, skinTint?: number): void {
  if (isOutfitSkinMaterial(material.name)) {
    if (skinTint !== undefined) material.color.setHex(skinTint);
    material.roughness = Math.max(material.roughness, 0.5);
    material.metalness = 0;
  } else if (item) {
    const def = ITEMS[item];
    if (def.set && def.set !== 'scavenger') militaryFabric(material, MILITARY_STYLES[def.tier - 1]!, def.tier, def.slot!);
    else material.color.multiply(new Color().setRGB(...equipmentTint(item)));
  }
}
