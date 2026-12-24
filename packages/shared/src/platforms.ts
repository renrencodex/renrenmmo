import { readBag } from './bag';
import type { BagStack } from './bag';
import { ITEM_IDS, ITEMS, isItemId } from './items';
import type { ItemId } from './items';

export const ALLIANCE_CREATE_LEVEL = 10;
export const ALLIANCE_CREATE_COST = 500;
export const ALLIANCE_CAP_LEVEL1 = 30;
export const ALLIANCE_WAR_COST = 300;
export const ALLIANCE_WAR_MS = 24 * 60 * 60 * 1000;
export const ALLIANCE_NAME_MAX = 12;
export const ALLIANCE_TAG_MAX = 4;
export const ALLIANCE_MOTTO_MAX = 60;
export const ALLIANCE_CHAT_MAX = 80;
export const MARKET_FEE_PERCENT = 5;
export const MARKET_TAX_PERCENT = 2;
export const MARKET_DURATION_MS = 48 * 60 * 60 * 1000;
export const MARKET_MAX_PRICE = 9_999_999;
export const BOUNTY_DURATION_MS = 72 * 60 * 60 * 1000;
export const BOUNTY_MAX_GOLD = 9_999_999;
export const BOUNTY_TITLE_MAX = 24;
export const BOUNTY_DESC_MAX = 80;
export const BOUNTY_KILL_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const PLATFORM_WALLET_ITEM_LIMIT = 80;
export const BOUNTY_KINDS = ['kill', 'collect'] as const;
export type BountyKind = (typeof BOUNTY_KINDS)[number];

export type PlatformErrorReason =
  | 'dead' | 'busy' | 'invalid' | 'gold' | 'full' | 'missing' | 'notFound' | 'self' | 'owned'
  | 'price' | 'expired' | 'sold' | 'exists' | 'sameAlliance' | 'sameParty' | 'noAlliance'
  | 'permission' | 'level' | 'cap' | 'funds' | 'war' | 'cooldown' | 'limit';

export const PLATFORM_ERRORS: Record<PlatformErrorReason, string> = {
  dead: '需要存活才能使用平台。',
  busy: '正在保存上一笔操作，请稍后再试。',
  invalid: '输入内容不合法。',
  gold: '金币不足。',
  full: '背包放不下了。',
  missing: '背包里没有足够的物品。',
  notFound: '该条目已经不存在。',
  self: '不能对自己发起这项操作。',
  owned: '你已经有联盟了。',
  price: '价格不在允许范围内。',
  expired: '该条目已过期。',
  sold: '该商品已经成交或下架。',
  exists: '已经有相同的条目。',
  sameAlliance: '联盟成员之间不能互相攻击或领取悬赏。',
  sameParty: '同队成员之间不能领取这项击杀悬赏。',
  noAlliance: '你还没有加入联盟。',
  permission: '只有盟主或副盟主可以执行这个操作。',
  level: '角色等级不够。',
  cap: '联盟人数已满。',
  funds: '联盟资金不足。',
  war: '这两个联盟之间已经有进行中的宣战。',
  cooldown: '同一对玩家的击杀悬赏还在冷却中。',
  limit: '同时进行的数量已达上限。',
};

export interface PlatformWalletView {
  gold: number;
  items: BagStack[];
}

export interface MarketListingView {
  id: number;
  sellerName: string;
  stack: BagStack;
  price: number;
  buyerPays: number;
  sellerGets: number;
  createdAt: number;
  expiresAt: number;
  mine: boolean;
}

export interface MarketOfferView {
  id: number;
  listingId: number;
  item: ItemId;
  count: number;
  price: number;
  by: 'buyer' | 'seller';
  otherName: string;
  createdAt: number;
}

export interface MyMarketListingView extends Omit<MarketListingView, 'mine'> {
  active: boolean;
  offers: MarketOfferView[];
}

export interface MarketState {
  listings: MarketListingView[];
  myListings: MyMarketListingView[];
  offers: MarketOfferView[];
  wallet: PlatformWalletView;
  systemGoods: { id: ItemId; price: number }[];
  feePercent: number;
  taxPercent: number;
  serverNow: number;
}

export interface BountyView {
  id: number;
  kind: BountyKind;
  title: string;
  description: string;
  creatorName: string;
  mine: boolean;
  targetName?: string;
  item?: ItemId;
  required?: number;
  rewardGold: number;
  rewardItem?: BagStack;
  createdAt: number;
  expiresAt: number;
  status: 'open' | 'accepted' | 'completed' | 'cancelled' | 'expired';
  acceptorName?: string;
  acceptedByMe: boolean;
  canAccept: boolean;
  canCancel: boolean;
  canAbandon: boolean;
  canSubmit: boolean;
  completedBy?: string;
  completedAt?: number;
}

export interface BountyState {
  bounties: BountyView[];
  mine: BountyView[];
  accepted: BountyView[];
  history: BountyView[];
  wallet: PlatformWalletView;
  serverNow: number;
}

export type AllianceRole = 'leader' | 'officer' | 'member';

export interface AllianceSummary {
  id: number;
  name: string;
  tag: string;
  level: number;
  motto: string;
  leaderName: string;
  memberCount: number;
  cap: number;
  funds: number;
  createdAt: number;
  atWar: boolean;
}

export interface AllianceMemberView {
  characterId: number;
  name: string;
  level: number;
  role: AllianceRole;
  online: boolean;
  contributed: number;
  joinedAt: number;
}

export interface AllianceChatView {
  id: number;
  characterId: number;
  name: string;
  text: string;
  at: number;
}

export interface AllianceWarView {
  id: number;
  attackerId: number;
  attackerName: string;
  attackerTag: string;
  defenderId: number;
  defenderName: string;
  defenderTag: string;
  attackerScore: number;
  defenderScore: number;
  startedAt: number;
  endsAt: number;
  pot: number;
  ended: boolean;
  winner?: 'attacker' | 'defender' | 'draw';
}

export interface AllianceState {
  my: {
    id: number;
    name: string;
    tag: string;
    level: number;
    motto: string;
    leaderName: string;
    funds: number;
    cap: number;
    role: AllianceRole;
    members: AllianceMemberView[];
    chat: AllianceChatView[];
    wars: AllianceWarView[];
  } | null;
  list: AllianceSummary[];
  wars: AllianceWarView[];
  costs: { create: number; war: number; minLevel: number; cap: number };
  serverNow: number;
}

export type PlatformClientMsg =
  | { t: 'platform'; op: 'sync' | 'close' | 'claimAll' }
  | { t: 'platform'; op: 'claimItem'; index: number }
  | { t: 'market'; op: 'list'; index: number; count: number; price: number }
  | { t: 'market'; op: 'cancel'; id: number }
  | { t: 'market'; op: 'buy'; id: number }
  | { t: 'market'; op: 'buySystem'; item: ItemId; count: number }
  | { t: 'market'; op: 'offer'; id: number; price: number }
  | { t: 'market'; op: 'offerAccept'; id: number }
  | { t: 'market'; op: 'offerDecline'; id: number }
  | { t: 'market'; op: 'offerCounter'; id: number; price: number }
  | { t: 'bounty'; op: 'create'; kind: BountyKind; title: string; description: string;
      targetName?: string; item?: ItemId; required?: number; rewardGold: number; rewardItemIndex?: number }
  | { t: 'bounty'; op: 'accept' | 'abandon' | 'submit' | 'cancel'; id: number }
  | { t: 'alliance'; op: 'create'; name: string; tag: string; motto?: string }
  | { t: 'alliance'; op: 'join'; id: number }
  | { t: 'alliance'; op: 'leave' | 'disband' }
  | { t: 'alliance'; op: 'kick'; characterId: number }
  | { t: 'alliance'; op: 'appoint'; characterId: number; role: 'officer' | 'member' }
  | { t: 'alliance'; op: 'donate'; amount: number }
  | { t: 'alliance'; op: 'chat'; text: string }
  | { t: 'alliance'; op: 'war'; targetId: number };

export function marketTotalCost(price: number): number {
  return price + Math.ceil((price * MARKET_TAX_PERCENT) / 100);
}

export function marketSellerIncome(price: number): number {
  return price - Math.ceil((price * MARKET_FEE_PERCENT) / 100);
}

export function validPlatformPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MARKET_MAX_PRICE;
}

/** 读取交易行、悬赏和钱包里的一份物品堆，严格限制数量、装备附加信息和符文掉落物。 */
export function readPlatformStack(raw: unknown): BagStack | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const stack = raw as Partial<BagStack>;
  if (!isItemId(stack.item) || stack.item === 'gold' || ITEMS[stack.item].runeDrop) return null;
  if (!Number.isSafeInteger(stack.count) || (stack.count as number) < 1 || (stack.count as number) > ITEMS[stack.item].stackSize) return null;
  if (ITEMS[stack.item].slot && stack.count !== 1) return null;
  return readBag({}, [stack], 1).slots[0] ?? null;
}

export function clonePlatformStack(stack: BagStack): BagStack {
  return {
    item: stack.item,
    count: stack.count,
    ...(stack.gem ? { gem: stack.gem } : {}),
    ...(stack.affixes?.length ? { affixes: stack.affixes.map(affix => ({ ...affix })) } : {}),
    ...(stack.enhance ? { enhance: stack.enhance } : {}),
  };
}

export function cleanPlatformText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ');
  if (!text || /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(text)) return null;
  if (Array.from(text).length > max) return null;
  return text;
}

export function validAllianceName(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (Array.from(text).length < 2 || Array.from(text).length > ALLIANCE_NAME_MAX) return false;
  return /^[\p{Script=Han}A-Za-z0-9]+$/u.test(text);
}

export function validAllianceTag(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (Array.from(text).length < 1 || Array.from(text).length > ALLIANCE_TAG_MAX) return false;
  return /^[\p{Script=Han}A-Za-z0-9]+$/u.test(text);
}

export function platformSystemGoods(): { id: ItemId; price: number }[] {
  return ITEM_IDS.filter((id) => ITEMS[id].buyPrice !== undefined)
    .map((id) => ({ id, price: ITEMS[id].buyPrice as number }));
}
