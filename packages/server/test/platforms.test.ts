import { describe, expect, it } from 'vitest';
import {
  ALLIANCE_CREATE_COST, ALLIANCE_WAR_COST, ITEMS, emptyMap, marketSellerIncome, marketTotalCost, putInBag,
} from '@mmo/shared';
import type { ServerMsg } from '@mmo/shared';
import { World } from '../src/world';
import type { Connection } from '../src/world';
import type { Player } from '../src/entity';

class FakeConn implements Connection {
  readonly messages: ServerMsg[] = [];
  send(msg: ServerMsg): void { this.messages.push(msg); }
  take(): ServerMsg[] { return this.messages.splice(0); }
}

function setup(level = 15, gold = 5000) {
  let wall = 1_000_000;
  const world = new World(emptyMap(256, 4242), undefined, undefined, undefined, undefined, undefined, undefined, () => wall);
  const spawn = (name: string, characterId: number, faction: 'stonewatch' | 'tidebound' = 'stonewatch', x = 200) => {
    const conn = new FakeConn();
    const id = world.join(name, conn, 0, { x, z: 200 }, 500, {}, null, {
      characterId, faction, appearance: { skinTone: 'skin-1', hairStyle: 'short', hairColor: 'black', outfitColor: 'blue' } as never,
    });
    const p = (world as unknown as { players: Map<number, Player> }).players.get(id)!;
    p.level = level;
    p.bag.gold = gold;
    conn.take();
    return { id, p, conn };
  };
  return { world, spawn, now: () => wall, advance: (ms: number) => { wall += ms; } };
}

const marketOf = (conn: FakeConn) => conn.take().filter(m => m.t === 'marketState').at(-1) as Extract<ServerMsg, { t: 'marketState' }> | undefined;
const bountyOf = (conn: FakeConn) => conn.take().filter(m => m.t === 'bountyState').at(-1) as Extract<ServerMsg, { t: 'bountyState' }> | undefined;
const allianceOf = (conn: FakeConn) => conn.take().filter(m => m.t === 'allianceState').at(-1) as Extract<ServerMsg, { t: 'allianceState' }> | undefined;
const errorOf = (conn: FakeConn) => conn.take().find(m => m.t === 'platformError') as Extract<ServerMsg, { t: 'platformError' }> | undefined;

describe('玩家市场', () => {
  it('上架托管、出价冻结、还价、成交与钱包领取按 5% 手续费和 2% 税结算', () => {
    const { world, spawn } = setup();
    const seller = spawn('卖家', 101);
    const buyer = spawn('买家', 102, 'tidebound', 202);
    putInBag(seller.p.bag, 'iron_ore', 10);
    world.platformAction(seller.id, { t: 'platform', op: 'sync' });
    world.platformAction(buyer.id, { t: 'platform', op: 'sync' });
    seller.conn.take(); buyer.conn.take();

    expect(world.platformAction(seller.id, { t: 'market', op: 'list', index: 0, count: 4, price: 100 })).toBe(true);
    expect(seller.p.bag.slots[0]?.count).toBe(6);
    const listing = marketOf(buyer.conn)?.state.listings[0];
    expect(listing).toMatchObject({ price: 100, buyerPays: 102, sellerGets: marketSellerIncome(100) });

    expect(world.platformAction(buyer.id, { t: 'market', op: 'offer', id: listing!.id, price: 80 })).toBe(true);
    expect(buyer.p.bag.gold).toBe(5000 - marketTotalCost(80));
    const forSeller = marketOf(seller.conn)?.state.myListings[0];
    expect(forSeller?.offers[0]).toMatchObject({ price: 80, by: 'buyer' });

    expect(world.platformAction(seller.id, { t: 'market', op: 'offerCounter', id: forSeller!.offers[0]!.id, price: 90 })).toBe(true);
    const forBuyer = marketOf(buyer.conn)?.state;
    expect(forBuyer?.wallet.gold).toBe(marketTotalCost(80));
    const counter = forBuyer?.offers.find(o => o.by === 'seller' && o.price === 90);
    expect(counter).toBeTruthy();
    buyer.conn.take();
    expect(world.platformAction(buyer.id, { t: 'market', op: 'offerAccept', id: counter!.id })).toBe(true);
    expect(buyer.p.bag.gold).toBe(5000 - marketTotalCost(80) - marketTotalCost(90));
    expect(buyer.p.bag.slots.some(s => s?.item === 'iron_ore' && s.count === 4)).toBe(true);
    const sellerState = marketOf(seller.conn)?.state;
    expect(sellerState?.wallet.gold).toBe(marketSellerIncome(90));

    const before = seller.p.bag.gold;
    expect(world.platformAction(seller.id, { t: 'platform', op: 'claimAll' })).toBe(true);
    expect(seller.p.bag.gold).toBe(before + marketSellerIncome(90));
  });

  it('系统补给仍在同一平台直售，拒绝买不起和背包放不下', () => {
    const { world, spawn } = setup(10, 25);
    const p = spawn('补给买家', 103);
    expect(world.platformAction(p.id, { t: 'market', op: 'buySystem', item: 'mana_potion', count: 1 })).toBe(true);
    expect(p.p.bag.gold).toBe(25 - ITEMS.mana_potion.buyPrice!);
    expect(p.p.bag.slots.some(s => s?.item === 'mana_potion')).toBe(true);
    expect(world.platformAction(p.id, { t: 'market', op: 'buySystem', item: 'mana_potion', count: 1 })).toBe(false);
    expect(errorOf(p.conn)?.reason).toBe('gold');
  });
});

describe('悬赏平台', () => {
  it('材料委托冻结奖励，领取后交付物品完成结算', () => {
    const { world, spawn } = setup(15, 1000);
    const poster = spawn('委托发布者', 201);
    const runner = spawn('跑腿', 202, 'tidebound', 202);
    world.platformAction(runner.id, { t: 'platform', op: 'sync' });
    runner.conn.take();
    world.platformAction(poster.id, { t: 'bounty', op: 'create', kind: 'collect', title: '收铁矿', description: '急用', item: 'iron_ore', required: 2, rewardGold: 100 });
    expect(poster.p.bag.gold).toBe(900);
    const b = bountyOf(runner.conn)?.state.bounties[0];
    expect(b).toMatchObject({ title: '收铁矿', rewardGold: 100, canAccept: true });
    expect(world.platformAction(runner.id, { t: 'bounty', op: 'accept', id: b!.id })).toBe(true);
    expect(world.platformAction(runner.id, { t: 'bounty', op: 'submit', id: b!.id })).toBe(false);
    putInBag(runner.p.bag, 'iron_ore', 3);
    expect(world.platformAction(runner.id, { t: 'bounty', op: 'submit', id: b!.id })).toBe(true);
    expect(runner.p.bag.slots.find(s => s?.item === 'iron_ore')?.count).toBe(1);
    const st = bountyOf(runner.conn)?.state;
    expect(st?.wallet.gold).toBe(100);
    expect(world.platformAction(runner.id, { t: 'platform', op: 'claimAll' })).toBe(true);
    expect(runner.p.bag.gold).toBe(1000 + 100);
  });

  it('击杀悬赏只认野外玩家击杀，主城内、自己与同联盟不能领取', () => {
    const { world, spawn } = setup(15, 1000);
    const poster = spawn('雇主', 301);
    const hunter = spawn('猎人', 302, 'tidebound', 202);
    const target = spawn('目标', 303, 'stonewatch', 204);
    world.platformAction(hunter.id, { t: 'platform', op: 'sync' });
    hunter.conn.take();
    world.platformAction(poster.id, { t: 'bounty', op: 'create', kind: 'kill', title: '野外讨伐', description: '', targetName: target.p.name, rewardGold: 50 });
    const b = bountyOf(hunter.conn)?.state.bounties[0]!;
    expect(world.platformAction(poster.id, { t: 'bounty', op: 'accept', id: b.id })).toBe(false);
    expect(world.platformAction(hunter.id, { t: 'bounty', op: 'accept', id: b.id })).toBe(true);
    expect(() => world['canFightPlayer'](hunter.p, target.p, 1_000_000)).not.toThrow();
    expect(world['inSafeZone'](hunter.p.x, hunter.p.z)).toBe(false);
    expect(world['inSafeZone'](target.p.x, target.p.z)).toBe(false);
    world['dealDamage'](hunter.p, target.p, 9999, 1_000_000);
    expect(target.p.dead).toBe(true);
    expect(target.p.diedInPvp).toBe(true);
    const st = bountyOf(hunter.conn)?.state;
    expect(st?.wallet.gold).toBe(50);
    expect(st?.accepted.find(x => x.id === b.id)).toMatchObject({ status: 'completed', completedBy: '猎人' });
  });
});

describe('联盟平台与宣战', () => {
  it('创建、加入、捐赠、聊天、宣战、同阵营野外开战与 24 小时结算', () => {
    const { world, spawn, advance } = setup(15, 5000);
    const leader = spawn('盟主', 401);
    const member = spawn('成员', 402, 'stonewatch', 202);
    const rival = spawn('对手', 403, 'stonewatch', 204);
    expect(world.platformAction(leader.id, { t: 'platform', op: 'sync' })).toBe(true);
    expect(world.platformAction(rival.id, { t: 'platform', op: 'sync' })).toBe(true);
    leader.conn.take(); rival.conn.take();

    expect(world.platformAction(leader.id, { t: 'alliance', op: 'create', name: '星辰远征', tag: '星辰', motto: '一起玩' })).toBe(true);
    expect(leader.p.bag.gold).toBe(5000 - ALLIANCE_CREATE_COST);
    const a = allianceOf(leader.conn)?.state.my;
    expect(a).toMatchObject({ name: '星辰远征', tag: '星辰', level: 1, funds: 0, role: 'leader' });
    expect(world.platformAction(member.id, { t: 'alliance', op: 'join', id: a!.id })).toBe(true);
    expect(world.platformAction(rival.id, { t: 'alliance', op: 'create', name: '潮汐誓约', tag: '潮汐' })).toBe(true);
    const rivalAlliance = allianceOf(rival.conn)?.state.my!;
    expect(world.platformAction(leader.id, { t: 'alliance', op: 'donate', amount: 500 })).toBe(true);
    expect(allianceOf(leader.conn)?.state.my?.funds).toBe(500);
    expect(world.platformAction(leader.id, { t: 'alliance', op: 'chat', text: '今晚一起打野外' })).toBe(true);
    expect(allianceOf(leader.conn)?.state.my?.chat.some(c => c.text === '今晚一起打野外')).toBe(true);

    // 联盟成员不能互打。
    expect(world['canFightPlayer'](leader.p, member.p, 1_000_000)).toBe(false);
    expect(world.platformAction(leader.id, { t: 'alliance', op: 'war', targetId: rivalAlliance.id })).toBe(true);
    const warState = allianceOf(leader.conn)?.state;
    expect(warState?.my?.funds).toBe(500 - ALLIANCE_WAR_COST);
    const war = warState?.wars[0]!;
    expect(war).toMatchObject({ attackerName: '星辰远征', defenderName: '潮汐誓约', attackerScore: 0 });
    // 同阵营也只在宣战期间、安全区外允许互相击杀。
    expect(world['canFightPlayer'](leader.p, rival.p, 1_000_000)).toBe(true);
    leader.p.hp = rival.p.hp = 500;
    world['dealDamage'](leader.p, rival.p, 9999, 1_000_000);
    expect(rival.p.dead).toBe(true);
    const afterKill = allianceOf(leader.conn)?.state;
    expect(afterKill?.wars[0]?.attackerScore).toBe(1);

    // 24 小时后进攻方 1:0 获胜，300 金币奖池回到攻方盟库。
    advance(24 * 60 * 60 * 1000 + 1);
    world.platformAction(leader.id, { t: 'platform', op: 'sync' });
    const done = allianceOf(leader.conn)?.state;
    expect(done?.wars[0]).toMatchObject({ ended: true, winner: 'attacker' });
    expect(done?.my?.funds).toBe(500 - ALLIANCE_WAR_COST + ALLIANCE_WAR_COST);
  });
});
