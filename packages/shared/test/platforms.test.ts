import { describe, expect, it } from 'vitest';
import {
  ALLIANCE_NAME_MAX, ALLIANCE_TAG_MAX, BOUNTY_DESC_MAX, BOUNTY_TITLE_MAX,
  cleanPlatformText, marketSellerIncome, marketTotalCost, readPlatformStack,
  validAllianceName, validAllianceTag, validPlatformPrice,
} from '../src/platforms';
import { decodeClientMsg } from '../src/protocol';

describe('平台共享规则', () => {
  it('交易行手续费和成交税分别由卖家与买家承担并向上取整', () => {
    expect(marketTotalCost(100)).toBe(102);
    expect(marketSellerIncome(100)).toBe(95);
    expect(marketTotalCost(1)).toBe(2);
    expect(marketSellerIncome(1)).toBe(0);
    expect(marketSellerIncome(99)).toBe(94);
  });

  it('联盟名称、简称和平台文本校验拒绝不可见字符与过长输入', () => {
    expect(validAllianceName('枢光远征')).toBe(true);
    expect(validAllianceName('a')).toBe(false);
    expect(validAllianceName('枢 光')).toBe(false);
    expect(Array.from('名'.repeat(ALLIANCE_NAME_MAX + 1)).length).toBeGreaterThan(ALLIANCE_NAME_MAX);
    expect(validAllianceName('名'.repeat(ALLIANCE_NAME_MAX + 1))).toBe(false);
    expect(validAllianceTag('星辰')).toBe(true);
    expect(validAllianceTag('星'.repeat(ALLIANCE_TAG_MAX + 1))).toBe(false);
    expect(validAllianceTag('A-1')).toBe(false);
    expect(cleanPlatformText('  你好\n世界  ', 20)).toBe('你好 世界');
    expect(cleanPlatformText('带\u202e方向符', 20)).toBeNull();
    expect(cleanPlatformText('', 20)).toBeNull();
    expect(validPlatformPrice(1)).toBe(true);
    expect(validPlatformPrice(0)).toBe(false);
    expect(validPlatformPrice(1.5)).toBe(false);
  });

  it('平台物品堆拒绝金币、符文掉落物和超量堆叠', () => {
    expect(readPlatformStack({ item: 'iron_ore', count: 10 })).toEqual({ item: 'iron_ore', count: 10 });
    expect(readPlatformStack({ item: 'gold', count: 1 })).toBeNull();
    expect(readPlatformStack({ item: 'iron_ore', count: 999 })).toBeNull();
    expect(readPlatformStack({ item: 'iron_ore', count: 1.5 })).toBeNull();
  });

  it('平台客户端消息严格校验字段与文本长度', () => {
    expect(decodeClientMsg(JSON.stringify({ t: 'market', op: 'list', index: 0, count: 1, price: 100 })))
      .toEqual({ t: 'market', op: 'list', index: 0, count: 1, price: 100 });
    expect(decodeClientMsg(JSON.stringify({ t: 'market', op: 'list', index: 0, count: 1, price: 0 }))).toBeNull();
    expect(decodeClientMsg(JSON.stringify({ t: 'market', op: 'buy', id: 2, extra: 1 }))).toBeNull();
    expect(decodeClientMsg(JSON.stringify({
      t: 'bounty', op: 'create', kind: 'kill', title: '讨伐', description: '', targetName: '对手', rewardGold: 50,
    }))?.t).toBe('bounty');
    expect(decodeClientMsg(JSON.stringify({
      t: 'bounty', op: 'create', kind: 'kill', title: '字'.repeat(BOUNTY_TITLE_MAX + 1), description: '', targetName: '对手', rewardGold: 50,
    }))).toBeNull();
    expect(decodeClientMsg(JSON.stringify({
      t: 'bounty', op: 'create', kind: 'collect', title: '收矿', description: '字'.repeat(BOUNTY_DESC_MAX + 1), item: 'iron_ore', required: 3, rewardGold: 50,
    }))).toBeNull();
    expect(decodeClientMsg(JSON.stringify({ t: 'alliance', op: 'join', id: 1 }))).toEqual({ t: 'alliance', op: 'join', id: 1 });
    expect(decodeClientMsg(JSON.stringify({ t: 'alliance', op: 'leave' }))).toEqual({ t: 'alliance', op: 'leave' });
    expect(decodeClientMsg(JSON.stringify({ t: 'alliance', op: 'chat', text: '' }))).toBeNull();
    expect(decodeClientMsg(JSON.stringify({ t: 'platform', op: 'claimItem', index: 79 }))).toEqual({ t: 'platform', op: 'claimItem', index: 79 });
    expect(decodeClientMsg(JSON.stringify({ t: 'platform', op: 'claimItem', index: 80 }))).toBeNull();
  });
});
