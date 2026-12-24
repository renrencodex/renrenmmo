import {
  ALLIANCE_CAP_LEVEL1, ALLIANCE_CREATE_COST, ALLIANCE_CREATE_LEVEL, ALLIANCE_PENDING_LIMIT,
  ALLIANCE_WAR_COST, ALLIANCE_WAR_MS,
  BOUNTY_DURATION_MS, BOUNTY_KILL_COOLDOWN_MS, ITEMS, MAIL_DAILY_LIMIT, MAIL_DURATION_MS,
  MAIL_GOLD_FEE_PERCENT, MAIL_ITEM_FEE,
  MARKET_DURATION_MS, MARKET_FEE_PERCENT, MARKET_TAX_PERCENT,
  bagTotals, buyProblem, clonePlatformStack, cloneSlots, mailGoldFee, mailGoldNet,
  marketSellerIncome, marketTotalCost, platformSystemGoods, putInBag, readPlatformStack,
  validAllianceName, validAllianceTag, validPlatformPrice,
} from '@mmo/shared';
import type {
  AllianceChatView, AllianceJoinMode, AllianceMemberView, AlliancePendingView, AllianceRole, AllianceState,
  AllianceSummary, AllianceWarView, BagSlots, BagStack, BountyState, BountyView, MailState, MailView,
  MarketListingView, MarketOfferView, MarketState, MarketThreadView, MyMarketListingView, PlatformClientMsg,
  PlatformErrorReason, PlatformFeature,
} from '@mmo/shared';
import type { ItemId } from '@mmo/shared';
import type { Player } from './entity';

/** 平台变化后持久化用的可序列化快照。数据库只保存这一份 JSON。 */
export interface PlatformSnapshot {
  version: 1 | 2;
  nextIds: PlatformIds;
  alliances: StoredAlliance[];
  listings: StoredListing[];
  offers: StoredOffer[];
  bounties: StoredBounty[];
  wars: StoredWar[];
  mail?: StoredMail[];
  /** 旧版 v1 快照里的平台钱包，只在恢复时迁移为系统邮件。 */
  wallets?: [number, StoredWallet][];
  killCooldowns: [string, number][];
}

interface PlatformIds {
  listing: number;
  offer: number;
  bounty: number;
  alliance: number;
  war: number;
  chat: number;
  mail: number;
}

interface StoredMember {
  characterId: number;
  name: string;
  level: number;
  role: AllianceRole;
  joinedAt: number;
  contributed: number;
}

interface StoredApplication {
  characterId: number;
  name: string;
  level: number;
  createdAt: number;
}

interface StoredAlliance {
  id: number;
  name: string;
  tag: string;
  motto: string;
  leaderCharId: number;
  level: number;
  funds: number;
  createdAt: number;
  joinMode: AllianceJoinMode;
  members: StoredMember[];
  applications: StoredApplication[];
  chat: AllianceChatView[];
}

interface StoredListing {
  id: number;
  sellerCharId: number;
  sellerName: string;
  stack: BagStack;
  price: number;
  createdAt: number;
  expiresAt: number;
  status: 'active' | 'sold' | 'cancelled' | 'expired';
  buyerCharId?: number;
  buyerName?: string;
  soldAt?: number;
}

interface StoredOffer {
  id: number;
  listingId: number;
  buyerCharId: number;
  buyerName: string;
  by: 'buyer' | 'seller';
  price: number;
  escrow: number;
  createdAt: number;
  status: 'open' | 'accepted' | 'declined' | 'countered';
}

interface StoredBounty {
  id: number;
  kind: 'kill' | 'collect';
  title: string;
  description: string;
  creatorCharId: number;
  creatorName: string;
  targetName?: string;
  item?: string;
  required?: number;
  rewardGold: number;
  rewardItem?: BagStack;
  createdAt: number;
  expiresAt: number;
  status: 'open' | 'accepted' | 'completed' | 'cancelled' | 'expired';
  acceptorCharId?: number;
  acceptorName?: string;
  acceptedAt?: number;
  completedBy?: string;
  completedAt?: number;
  refunded?: boolean;
  paidOut?: boolean;
}

interface StoredMail {
  id: number;
  fromCharId: number;
  fromName: string;
  toCharId?: number;
  toName: string;
  toNameKey: string;
  text: string;
  gold: number;
  netGold: number;
  fee: number;
  items: BagStack[];
  createdAt: number;
  expiresAt?: number;
  claimed?: boolean;
  expired?: boolean;
  read?: boolean;
}

interface StoredWallet {
  gold: number;
  items: BagStack[];
}

interface StoredWar {
  id: number;
  attackerId: number;
  defenderId: number;
  attackerScore: number;
  defenderScore: number;
  startedAt: number;
  endsAt: number;
  pot: number;
  ended: boolean;
  winner?: 'attacker' | 'defender' | 'draw';
}

export interface PlatformHost {
  now(): number;
  playerByCharacter(characterId: number): Player | undefined;
  onlinePlayers(): Player[];
  commitInventory(p: Player): void;
  sameParty(a: number, b: number): boolean;
  inSafeZone(x: number, z: number): boolean;
  persist(snapshot: PlatformSnapshot): void;
}

class PlatformsImpl {
  private readonly subscribers = new Set<number>();
  private nextIds: PlatformIds = { listing: 1, offer: 1, bounty: 1, alliance: 1, war: 1, chat: 1, mail: 1 };
  private readonly alliances = new Map<number, StoredAlliance>();
  private readonly wars = new Map<number, StoredWar>();
  private readonly memberships = new Map<number, number>();
  private readonly listings = new Map<number, StoredListing>();
  private readonly offers = new Map<number, StoredOffer>();
  private readonly bounties = new Map<number, StoredBounty>();
  private readonly mails = new Map<number, StoredMail>();
  private readonly killCooldowns = new Map<string, number>();

  constructor(private readonly host: PlatformHost) {}

  restore(snapshot: PlatformSnapshot | null | undefined): void {
    this.subscribers.clear();
    this.alliances.clear(); this.wars.clear(); this.memberships.clear();
    this.listings.clear(); this.offers.clear(); this.bounties.clear();
    this.mails.clear(); this.killCooldowns.clear();
    this.nextIds = { listing: 1, offer: 1, bounty: 1, alliance: 1, war: 1, chat: 1, mail: 1 };
    if (!snapshot || (snapshot.version !== 1 && snapshot.version !== 2)) return;
    this.nextIds = {
      listing: snapshot.nextIds?.listing ?? 1, offer: snapshot.nextIds?.offer ?? 1,
      bounty: snapshot.nextIds?.bounty ?? 1, alliance: snapshot.nextIds?.alliance ?? 1,
      war: snapshot.nextIds?.war ?? 1, chat: snapshot.nextIds?.chat ?? 1,
      mail: snapshot.nextIds?.mail ?? 1,
    };
    for (const raw of snapshot.alliances ?? []) {
      if (!raw || typeof raw.id !== 'number' || !validAllianceName(raw.name) || !validAllianceTag(raw.tag)) continue;
      const members: StoredMember[] = [];
      for (const m of raw.members ?? []) {
        if (m && Number.isSafeInteger(m.characterId) && typeof m.name === 'string') {
          members.push({ ...m, role: m.role === 'leader' || m.role === 'officer' ? m.role : 'member' });
        }
      }
      if (!members.some(m => m.role === 'leader' && m.characterId === raw.leaderCharId)) continue;
      const applications: StoredApplication[] = [];
      for (const app of raw.applications ?? []) {
        if (app && Number.isSafeInteger(app.characterId) && typeof app.name === 'string')
          applications.push({ characterId: app.characterId, name: app.name, level: app.level ?? 1, createdAt: app.createdAt ?? 0 });
      }
      const alliance: StoredAlliance = {
        id: raw.id, name: raw.name, tag: raw.tag, motto: typeof raw.motto === 'string' ? raw.motto : '',
        leaderCharId: raw.leaderCharId, level: 1, funds: Math.max(0, Math.floor(raw.funds ?? 0)),
        createdAt: raw.createdAt ?? 0,
        joinMode: raw.joinMode === 'approval' ? 'approval' : 'open',
        members, applications,
        chat: Array.isArray(raw.chat) ? raw.chat.slice(-80).filter(c => c && typeof c.text === 'string') : [],
      };
      this.alliances.set(alliance.id, alliance);
      for (const m of alliance.members) this.memberships.set(m.characterId, alliance.id);
      this.nextIds.alliance = Math.max(this.nextIds.alliance, alliance.id + 1);
      for (const c of alliance.chat) this.nextIds.chat = Math.max(this.nextIds.chat, (c.id ?? 0) + 1);
    }
    for (const raw of snapshot.wars ?? []) {
      if (!raw || !this.alliances.has(raw.attackerId) || !this.alliances.has(raw.defenderId)) continue;
      this.wars.set(raw.id, { ...raw });
      this.nextIds.war = Math.max(this.nextIds.war, raw.id + 1);
    }
    for (const raw of snapshot.listings ?? []) {
      const stack = readPlatformStack(raw.stack);
      if (!raw || !stack || !validPlatformPrice(raw.price)) continue;
      const listing: StoredListing = {
        id: raw.id, sellerCharId: raw.sellerCharId, sellerName: String(raw.sellerName ?? ''),
        stack, price: raw.price, createdAt: raw.createdAt, expiresAt: raw.expiresAt,
        status: raw.status === 'sold' || raw.status === 'cancelled' || raw.status === 'expired' ? raw.status : 'active',
        ...(raw.buyerCharId !== undefined ? { buyerCharId: raw.buyerCharId } : {}),
        ...(raw.buyerName ? { buyerName: raw.buyerName } : {}),
        ...(raw.soldAt !== undefined ? { soldAt: raw.soldAt } : {}),
      };
      this.listings.set(listing.id, listing);
      this.nextIds.listing = Math.max(this.nextIds.listing, listing.id + 1);
    }
    for (const raw of snapshot.offers ?? []) {
      if (!raw || !this.listings.has(raw.listingId)) continue;
      this.offers.set(raw.id, { ...raw, status: ['open', 'accepted', 'declined', 'countered'].includes(raw.status) ? raw.status : 'declined' });
      this.nextIds.offer = Math.max(this.nextIds.offer, raw.id + 1);
    }
    for (const raw of snapshot.bounties ?? []) {
      if (!raw || typeof raw.id !== 'number' || typeof raw.title !== 'string') continue;
      const rewardItem = raw.rewardItem ? readPlatformStack(raw.rewardItem) ?? undefined : undefined;
      this.bounties.set(raw.id, {
        ...raw,
        kind: raw.kind === 'collect' ? 'collect' : 'kill',
        item: raw.item && typeof raw.item === 'string' ? raw.item : undefined,
        ...(rewardItem ? { rewardItem } : {}),
        status: ['open', 'accepted', 'completed', 'cancelled', 'expired'].includes(raw.status) ? raw.status : 'expired',
      });
      this.nextIds.bounty = Math.max(this.nextIds.bounty, raw.id + 1);
    }
    for (const raw of snapshot.mail ?? []) {
      if (!raw || !Number.isSafeInteger(raw.id) || raw.id <= 0 || typeof raw.toName !== 'string' ||
          typeof raw.fromName !== 'string' || typeof raw.text !== 'string') continue;
      const items = Array.isArray(raw.items)
        ? raw.items.map(readPlatformStack).filter((s): s is BagStack => s !== null)
        : [];
      const toName = raw.toName || '冒险者';
      const toNameKey = typeof raw.toNameKey === 'string' && raw.toNameKey ? raw.toNameKey : toName.toLowerCase();
      const gold = Math.max(0, Math.floor(raw.gold ?? 0));
      const netGold = Math.max(0, Math.floor(raw.netGold ?? gold));
      const mail: StoredMail = {
        id: raw.id, fromCharId: Number.isSafeInteger(raw.fromCharId) ? raw.fromCharId as number : 0,
        fromName: raw.fromName || '系统',
        ...(Number.isSafeInteger(raw.toCharId) ? { toCharId: raw.toCharId as number } : {}),
        toName, toNameKey, text: raw.text,
        gold, netGold, fee: Math.max(0, Math.floor(raw.fee ?? 0)), items,
        createdAt: raw.createdAt ?? 0,
        ...(raw.expiresAt !== undefined ? { expiresAt: raw.expiresAt } : {}),
        claimed: raw.claimed === true, expired: raw.expired === true, read: raw.read === true,
      };
      this.mails.set(mail.id, mail);
      this.nextIds.mail = Math.max(this.nextIds.mail, mail.id + 1);
    }
    // 旧版平台钱包余额一次性转入系统邮件，避免升级后丢失。
    let migrated = false;
    for (const [charId, raw] of snapshot.wallets ?? []) {
      if (!Number.isSafeInteger(charId) || !raw) continue;
      const items = Array.isArray(raw.items) ? raw.items.map(readPlatformStack).filter((s): s is BagStack => s !== null) : [];
      const gold = Math.max(0, Math.floor(raw.gold ?? 0));
      if (gold > 0 || items.length) {
        this.createSystemMail(charId, '冒险者', '旧平台钱包余额已转入邮箱，请领取。', gold, items);
        migrated = true;
      }
    }
    for (const [key, until] of snapshot.killCooldowns ?? []) if (typeof until === 'number') this.killCooldowns.set(key, until);
    if (migrated) this.host.persist(this.toSnapshot());
  }

  toSnapshot(): PlatformSnapshot {
    return {
      version: 2,
      nextIds: { ...this.nextIds },
      alliances: [...this.alliances.values()].map(a => ({
        ...a,
        members: a.members.map(m => ({ ...m })),
        applications: a.applications.map(app => ({ ...app })),
        chat: a.chat.map(c => ({ ...c })),
      })),
      wars: [...this.wars.values()].map(w => ({ ...w })),
      listings: [...this.listings.values()].map(l => ({ ...l, stack: clonePlatformStack(l.stack) })),
      offers: [...this.offers.values()].map(o => ({ ...o })),
      bounties: [...this.bounties.values()].map(b => ({ ...b, ...(b.rewardItem ? { rewardItem: clonePlatformStack(b.rewardItem) } : {}) })),
      mail: [...this.mails.values()].map(m => ({
        ...m,
        ...(m.toCharId !== undefined ? { toCharId: m.toCharId } : {}),
        items: m.items.map(clonePlatformStack),
      })),
      killCooldowns: [...this.killCooldowns.entries()],
    };
  }

  private save(): void {
    this.host.persist(this.toSnapshot());
  }

  private get now(): number { return this.host.now(); }

  private sendError(p: Player, feature: PlatformFeature, reason: PlatformErrorReason): false {
    p.conn.send({ t: 'platformError', feature, reason });
    return false;
  }

  private notify(p: Player, text: string): void {
    p.conn.send({ t: 'platformNotice', text });
  }

  private refuse(p: Player, feature: PlatformFeature, reason: PlatformErrorReason): false {
    return this.sendError(p, feature, reason);
  }

  // ---- 背包与守卫 ----

  private fitsInBag(p: Player, stack: BagStack): boolean {
    const copy = { gold: p.bag.gold, slots: cloneSlots(p.bag.slots), ...(p.bag.capacity ? { capacity: p.bag.capacity } : {}) };
    return putInBag(copy, stack.item, stack.count, stack.affixes, stack.enhance ?? 0, stack.gem) === stack.count;
  }

  private fitsAttachments(p: Player, gold: number, items: BagStack[]): boolean {
    if (gold > 0 && p.bag.gold + gold > ITEMS.gold.maxCount) return false;
    const copy = { gold: p.bag.gold + Math.max(0, gold), slots: cloneSlots(p.bag.slots), ...(p.bag.capacity ? { capacity: p.bag.capacity } : {}) };
    for (const stack of items) {
      const placed = putInBag(copy, stack.item, stack.count, stack.affixes, stack.enhance ?? 0, stack.gem);
      if (placed !== stack.count) return false;
    }
    return true;
  }

  private giveAttachments(p: Player, gold: number, items: BagStack[]): void {
    if (gold > 0) p.bag.gold += gold;
    for (const stack of items) {
      putInBag(p.bag, stack.item, stack.count, stack.affixes, stack.enhance ?? 0, stack.gem);
    }
  }

  private takeSlot(p: Player, index: number, count: number): BagStack | null {
    const stack = p.bag.slots[index];
    if (!stack || !Number.isSafeInteger(count) || count < 1 || count > stack.count) return null;
    if (count < stack.count && (stack.gem || stack.affixes?.length || (stack.enhance ?? 0) > 0)) return null;
    const taken: BagStack = {
      item: stack.item, count,
      ...(stack.gem ? { gem: stack.gem } : {}),
      ...(stack.affixes?.length ? { affixes: stack.affixes.map(a => ({ ...a })) } : {}),
      ...(stack.enhance ? { enhance: stack.enhance } : {}),
    };
    stack.count -= count;
    if (stack.count <= 0) p.bag.slots[index] = null;
    return taken;
  }

  private guard(p: Player, feature: PlatformFeature): boolean {
    if (p.dead) return this.refuse(p, feature, 'dead');
    if (p.lootWrites > 0) return this.refuse(p, feature, 'busy');
    return true;
  }

  // ---- 邮箱 ----

  private createSystemMail(toCharId: number, toName: string, text: string, gold: number, items: BagStack[]): StoredMail {
    const name = toName || '冒险者';
    const now = this.now;
    const mail: StoredMail = {
      id: this.nextIds.mail++, fromCharId: 0, fromName: '系统', toCharId,
      toName: name, toNameKey: name.toLowerCase(), text,
      gold: Math.max(0, gold), netGold: Math.max(0, gold), fee: 0,
      items: items.map(clonePlatformStack),
      createdAt: now, claimed: false, expired: false, read: false,
    };
    this.mails.set(mail.id, mail);
    return mail;
  }

  private onlineByName(name: string): Player | undefined {
    const key = name.toLowerCase();
    return this.host.onlinePlayers().find(p => p.name.toLowerCase() === key);
  }

  private mailMatchesRecipient(mail: StoredMail, p: Player): boolean {
    return mail.toCharId === p.characterId || (mail.toCharId === undefined && mail.toNameKey === p.name.toLowerCase());
  }

  private deliverSystemMail(toCharId: number, toName: string, text: string, gold = 0, items: BagStack[] = []): StoredMail | null {
    if (gold <= 0 && items.length === 0) return null;
    const mail = this.createSystemMail(toCharId, toName, text, gold, items);
    const target = this.host.playerByCharacter(toCharId);
    if (target) this.pushMailState(target);
    return mail;
  }

  private pushMailState(p: Player): void {
    p.conn.send({ t: 'mailState', state: this.mailStateFor(p, this.now) });
  }

  private pushMailStateByChar(charId: number): void {
    const p = this.host.playerByCharacter(charId);
    if (p) this.pushMailState(p);
  }

  private mailView(mail: StoredMail, outbox: boolean): MailView {
    return {
      id: mail.id,
      system: mail.fromCharId === 0,
      fromName: mail.fromName,
      toName: mail.toName,
      text: mail.text,
      gold: outbox ? mail.gold : mail.netGold,
      netGold: mail.netGold,
      fee: outbox ? mail.fee : 0,
      items: mail.items.map(clonePlatformStack),
      createdAt: mail.createdAt,
      ...(mail.expiresAt !== undefined ? { expiresAt: mail.expiresAt } : {}),
      claimed: mail.claimed === true,
      expired: mail.expired === true,
      read: mail.read === true,
    };
  }

  private mailStateFor(p: Player, now: number): MailState {
    const inbox: MailView[] = [];
    const sent: MailView[] = [];
    for (const mail of this.mails.values()) {
      if (this.mailMatchesRecipient(mail, p) && !mail.expired) inbox.push(this.mailView(mail, false));
      if (mail.fromCharId === p.characterId && mail.fromCharId !== 0) sent.push(this.mailView(mail, true));
    }
    inbox.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    sent.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    const unread = inbox.filter(m => !m.read && !m.expired).length;
    const unclaimed = inbox.filter(m => !m.claimed && !m.expired && (m.netGold > 0 || m.items.length > 0)).length;
    const dailyUsed = [...this.mails.values()].filter(m => m.fromCharId === p.characterId && m.fromCharId !== 0 && m.createdAt > now - 24 * 60 * 60 * 1000).length;
    return {
      inbox: inbox.slice(0, 80), sent: sent.slice(0, 80),
      unread, unclaimed, dailyLimit: MAIL_DAILY_LIMIT, dailyUsed,
      goldFeePercent: MAIL_GOLD_FEE_PERCENT, itemFee: MAIL_ITEM_FEE, serverNow: now,
    };
  }

  private expireMails(now: number): boolean {
    let changed = false;
    for (const mail of this.mails.values()) {
      if (mail.fromCharId === 0 || mail.expiresAt === undefined || mail.expired || mail.claimed || now < mail.expiresAt) continue;
      mail.expired = true;
      mail.claimed = true;
      changed = true;
      if (mail.netGold > 0 || mail.items.length > 0) {
        const returned = this.createSystemMail(
          mail.fromCharId, mail.fromName,
          `你寄给「${mail.toName}」的邮件已过期，附件已退回（手续费不退）。`,
          mail.netGold, mail.items,
        );
        void returned;
        this.pushMailStateByChar(mail.fromCharId);
      }
    }
    if (changed) this.expiredChanged = true;
    return changed;
  }

  private mailSync(p: Player): boolean {
    this.expireMails(this.now);
    this.pushMailState(p);
    if (this.expiredChanged) { this.expiredChanged = false; this.save(); }
    return true;
  }

  private mailRead(p: Player): boolean {
    let changed = false;
    for (const mail of this.mails.values()) {
      if (!this.mailMatchesRecipient(mail, p) || mail.expired || mail.read) continue;
      mail.read = true;
      changed = true;
    }
    if (changed) {
      this.pushMailState(p);
      this.save();
    }
    return true;
  }

  private mailClaim(p: Player, id: number): boolean {
    this.expireMails(this.now);
    const mail = this.mails.get(id);
    if (!mail || !this.mailMatchesRecipient(mail, p) || mail.expired) return this.refuse(p, 'mail', 'notFound');
    if (mail.claimed) return this.refuse(p, 'mail', 'invalid');
    if (mail.netGold <= 0 && mail.items.length === 0) return this.refuse(p, 'mail', 'invalid');
    if (!this.fitsAttachments(p, mail.netGold, mail.items)) return this.refuse(p, 'mail', 'full');
    this.giveAttachments(p, mail.netGold, mail.items);
    mail.claimed = true;
    mail.read = true;
    this.host.commitInventory(p);
    this.pushMailState(p);
    if (mail.fromCharId > 0) this.pushMailStateByChar(mail.fromCharId);
    this.save();
    return true;
  }

  private mailClaimAll(p: Player): boolean {
    this.expireMails(this.now);
    const claimable = [...this.mails.values()]
      .filter(m => this.mailMatchesRecipient(m, p) && !m.expired && !m.claimed && (m.netGold > 0 || m.items.length > 0))
      .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
    let changed = false;
    for (const mail of claimable) {
      if (!this.fitsAttachments(p, mail.netGold, mail.items)) continue;
      this.giveAttachments(p, mail.netGold, mail.items);
      mail.claimed = true;
      mail.read = true;
      changed = true;
      if (mail.fromCharId > 0) this.pushMailStateByChar(mail.fromCharId);
    }
    if (!changed) return this.refuse(p, 'mail', claimable.length ? 'full' : 'notFound');
    this.host.commitInventory(p);
    this.pushMailState(p);
    this.save();
    return true;
  }

  private mailSend(p: Player, toNameRaw: string, text: string, gold: number, itemIndexes: number[]): boolean {
    const now = this.now;
    const toName = toNameRaw.trim();
    if (!toName) return this.refuse(p, 'mail', 'invalid');
    if (toName.toLowerCase() === p.name.toLowerCase()) return this.refuse(p, 'mail', 'self');
    if (itemIndexes.length > 3 || new Set(itemIndexes).size !== itemIndexes.length) return this.refuse(p, 'mail', 'invalid');
    const recent = [...this.mails.values()].filter(m => m.fromCharId === p.characterId && m.fromCharId !== 0 && m.createdAt > now - 24 * 60 * 60 * 1000).length;
    if (recent >= MAIL_DAILY_LIMIT) return this.refuse(p, 'mail', 'dailyLimit');
    const items: BagStack[] = [];
    for (const index of itemIndexes) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= p.bag.slots.length) return this.refuse(p, 'mail', 'invalid');
      const stack = p.bag.slots[index];
      if (!stack) return this.refuse(p, 'mail', 'missing');
      items.push(clonePlatformStack(stack));
    }
    if (!text && gold <= 0 && items.length === 0) return this.refuse(p, 'mail', 'invalid');
    const goldFee = mailGoldFee(gold);
    const netGold = mailGoldNet(gold);
    if (gold > 0 && netGold <= 0) return this.refuse(p, 'mail', 'invalid');
    const itemFee = items.length > 0 ? MAIL_ITEM_FEE : 0;
    const totalGold = gold + itemFee;
    if (p.bag.gold < totalGold) return this.refuse(p, 'mail', 'gold');
    p.bag.gold -= totalGold;
    for (const index of itemIndexes) p.bag.slots[index] = null;
    const recipient = this.onlineByName(toName);
    const toNameFinal = recipient?.name ?? toName;
    const mail: StoredMail = {
      id: this.nextIds.mail++, fromCharId: p.characterId, fromName: p.name,
      ...(recipient ? { toCharId: recipient.characterId } : {}),
      toName: toNameFinal, toNameKey: toNameFinal.toLowerCase(), text,
      gold, netGold, fee: goldFee + itemFee, items,
      createdAt: now, expiresAt: now + MAIL_DURATION_MS, claimed: false, expired: false, read: false,
    };
    this.mails.set(mail.id, mail);
    this.host.commitInventory(p);
    this.pushMailState(p);
    if (recipient) this.pushMailState(recipient);
    this.save();
    this.notify(p, '邮件已寄出。');
    return true;
  }

  private handleMail(p: Player, msg: Extract<PlatformClientMsg, { t: 'mail' }>): boolean {
    switch (msg.op) {
      case 'sync': return this.mailSync(p);
      case 'read': return this.mailRead(p);
      case 'close': return true;
      case 'claimAll': return this.mailClaimAll(p);
      case 'claim': return this.mailClaim(p, msg.id);
      case 'send': return this.mailSend(p, msg.toName, msg.text, msg.gold, msg.itemIndexes);
    }
  }

  // ---- 入口 ----

  handle(p: Player, msg: PlatformClientMsg): boolean {
    if (msg.t === 'platform') {
      if (msg.op === 'sync') {
        this.expireAll(this.now);
        this.subscribers.add(p.characterId);
        this.sendAll(p);
        return true;
      }
      if (msg.op === 'close') {
        this.subscribers.delete(p.characterId);
        return true;
      }
      return true;
    }
    if (msg.t === 'mail') {
      if (!this.guard(p, 'mail')) return false;
      return this.handleMail(p, msg);
    }
    if (msg.t === 'market') {
      if (!this.guard(p, 'market')) return false;
      return this.handleMarket(p, msg);
    }
    if (msg.t === 'bounty') {
      if (!this.guard(p, 'bounty')) return false;
      return this.handleBounty(p, msg);
    }
    if (!this.guard(p, 'alliance')) return false;
    return this.handleAlliance(p, msg);
  }

  private expiredChanged: boolean = false;

  private expireAll(now: number): boolean {
    const market = this.expireMarket(now);
    const bounties = this.expireBounties(now);
    const wars = this.settleWars(now);
    const mails = this.expireMails(now);
    const changed = market || bounties || wars || mails;
    if (changed) this.expiredChanged = true;
    return changed;
  }

  private sendAll(p: Player): void {
    const now = this.now;
    this.expireAll(now);
    p.conn.send({ t: 'marketState', state: this.marketStateFor(p, now) });
    p.conn.send({ t: 'bountyState', state: this.bountyStateFor(p, now) });
    p.conn.send({ t: 'allianceState', state: this.allianceStateFor(p, now) });
    p.conn.send({ t: 'mailState', state: this.mailStateFor(p, now) });
    if (this.expiredChanged) {
      this.expiredChanged = false;
      this.save();
    }
  }

  private broadcast(): void {
    const now = this.now;
    this.expireAll(now);
    for (const charId of [...this.subscribers]) {
      const p = this.host.playerByCharacter(charId);
      if (!p) { this.subscribers.delete(charId); continue; }
      p.conn.send({ t: 'marketState', state: this.marketStateFor(p, now) });
      p.conn.send({ t: 'bountyState', state: this.bountyStateFor(p, now) });
      p.conn.send({ t: 'allianceState', state: this.allianceStateFor(p, now) });
    }
    this.save();
  }

  /** 玩家上线或重连后推送一次邮箱状态，便于底栏显示未读/未领红点。 */
  playerJoined(p: Player): void {
    this.expireMails(this.now);
    this.pushMailState(p);
    if (this.expiredChanged) { this.expiredChanged = false; this.save(); }
  }

  // ---- 交易行 ----

  private handleMarket(p: Player, msg: Extract<PlatformClientMsg, { t: 'market' }>): boolean {
    switch (msg.op) {
      case 'list': return this.marketList(p, msg.index, msg.count, msg.price);
      case 'cancel': return this.marketCancel(p, msg.id);
      case 'buy': return this.marketBuy(p, msg.id);
      case 'buySystem': return this.marketBuySystem(p, msg.item, msg.count);
      case 'offer': return this.marketOffer(p, msg.id, msg.price);
      case 'offerAccept': return this.offerAccept(p, msg.id);
      case 'offerDecline': return this.offerDecline(p, msg.id);
      case 'offerCounter': return this.offerCounter(p, msg.id, msg.price);
    }
  }

  private expireMarket(now: number): boolean {
    let changed = false;
    for (const listing of this.listings.values()) {
      if (listing.status !== 'active' || now < listing.expiresAt) continue;
      listing.status = 'expired';
      changed = true;
      this.closeOffers(listing.id);
      this.deliverSystemMail(
        listing.sellerCharId, listing.sellerName,
        `你上架的「${ITEMS[listing.stack.item].name}」已到期，物品已通过邮箱退回。`,
        0, [clonePlatformStack(listing.stack)],
      );
      const seller = this.host.playerByCharacter(listing.sellerCharId);
      if (seller) this.notify(seller, '上架商品已到期，物品已通过邮箱退回。');
    }
    return changed;
  }

  private closeOffers(listingId: number, keepId?: number, refund = true): void {
    const listing = this.listings.get(listingId);
    const itemName = listing ? ITEMS[listing.stack.item].name : '商品';
    for (const offer of this.offers.values()) {
      if (offer.listingId !== listingId || offer.status !== 'open' || offer.id === keepId) continue;
      if (refund && offer.escrow > 0) {
        this.deliverSystemMail(
          offer.buyerCharId, offer.buyerName,
          `「${itemName}」的议价已结束，冻结的 ${offer.escrow} 金币已退回邮箱。`, offer.escrow,
        );
      }
      offer.escrow = 0;
      offer.status = 'declined';
    }
  }

  private marketList(p: Player, index: number, count: number, price: number): boolean {
    if (!validPlatformPrice(price)) return this.refuse(p, 'market', 'price');
    const stack = p.bag.slots[index];
    if (!stack) return this.refuse(p, 'market', 'missing');
    if (!Number.isSafeInteger(count) || count < 1 || count > stack.count) return this.refuse(p, 'market', 'invalid');
    if (count < stack.count && (stack.gem || stack.affixes?.length || (stack.enhance ?? 0) > 0))
      return this.refuse(p, 'market', 'invalid');
    if ([...this.listings.values()].filter(l => l.status === 'active').length >= 200)
      return this.refuse(p, 'market', 'limit');
    const taken = this.takeSlot(p, index, count);
    if (!taken) return this.refuse(p, 'market', 'missing');
    const now = this.now;
    const listing: StoredListing = {
      id: this.nextIds.listing++, sellerCharId: p.characterId, sellerName: p.name, stack: taken,
      price, createdAt: now, expiresAt: now + MARKET_DURATION_MS, status: 'active',
    };
    this.listings.set(listing.id, listing);
    this.host.commitInventory(p);
    this.broadcast();
    return true;
  }

  private marketCancel(p: Player, id: number): boolean {
    this.expireMarket(this.now);
    const listing = this.listings.get(id);
    if (!listing || listing.sellerCharId !== p.characterId) return this.refuse(p, 'market', 'notFound');
    if (listing.status === 'expired') return this.refuse(p, 'market', 'expired');
    if (listing.status !== 'active') return this.refuse(p, 'market', 'sold');
    this.closeOffers(listing.id);
    const stack = listing.stack;
    const name = ITEMS[stack.item].name;
    let bagChanged = false;
    if (this.fitsInBag(p, stack)) {
      putInBag(p.bag, stack.item, stack.count, stack.affixes, stack.enhance ?? 0, stack.gem);
      bagChanged = true;
    } else {
      this.deliverSystemMail(p.characterId, p.name, `背包已满，下架的「${name}」已通过邮箱退回。`, 0, [clonePlatformStack(stack)]);
      this.notify(p, '背包已满，下架的物品已通过邮箱退回。');
    }
    listing.status = 'cancelled';
    if (bagChanged) this.host.commitInventory(p);
    this.broadcast();
    return true;
  }

  private marketBuy(p: Player, id: number): boolean {
    this.expireMarket(this.now);
    const listing = this.listings.get(id);
    if (!listing || listing.status !== 'active') return this.refuse(p, 'market', listing ? 'sold' : 'notFound');
    if (listing.sellerCharId === p.characterId) return this.refuse(p, 'market', 'self');
    const total = marketTotalCost(listing.price);
    if (p.bag.gold < total) return this.refuse(p, 'market', 'gold');
    if (!this.fitsInBag(p, listing.stack)) return this.refuse(p, 'market', 'full');
    p.bag.gold -= total;
    putInBag(p.bag, listing.stack.item, listing.stack.count, listing.stack.affixes, listing.stack.enhance ?? 0, listing.stack.gem);
    const income = marketSellerIncome(listing.price);
    this.deliverSystemMail(
      listing.sellerCharId, listing.sellerName,
      `你上架的「${ITEMS[listing.stack.item].name}」已成交，扣除手续费后的货款 ${income} 金币已通过邮箱投递。`,
      income,
    );
    listing.status = 'sold';
    listing.buyerCharId = p.characterId;
    listing.buyerName = p.name;
    listing.soldAt = this.now;
    this.closeOffers(listing.id);
    this.host.commitInventory(p);
    const seller = this.host.playerByCharacter(listing.sellerCharId);
    if (seller) this.notify(seller, `你上架的「${ITEMS[listing.stack.item].name}」已成交，货款已通过邮箱投递。`);
    this.broadcast();
    return true;
  }

  private marketBuySystem(p: Player, item: Extract<PlatformClientMsg, { t: 'market'; op: 'buySystem' }>['item'], count: number): boolean {
    const problem = buyProblem(bagTotals(p.bag), item, count, p.bag.slots);
    if (problem) return this.refuse(p, 'market', problem === 'gold' ? 'gold' : problem === 'full' ? 'full' : 'invalid');
    const price = ITEMS[item].buyPrice as number;
    p.bag.gold -= price * count;
    putInBag(p.bag, item, count);
    this.host.commitInventory(p);
    this.broadcast();
    return true;
  }

  private marketOffer(p: Player, listingId: number, price: number): boolean {
    if (!validPlatformPrice(price)) return this.refuse(p, 'market', 'price');
    this.expireMarket(this.now);
    const listing = this.listings.get(listingId);
    if (!listing || listing.status !== 'active') return this.refuse(p, 'market', listing ? 'sold' : 'notFound');
    if (listing.sellerCharId === p.characterId) return this.refuse(p, 'market', 'self');
    if (price > listing.price) return this.refuse(p, 'market', 'price');
    if ([...this.offers.values()].some(o => o.listingId === listingId && o.buyerCharId === p.characterId && o.status === 'open'))
      return this.refuse(p, 'market', 'exists');
    const escrow = marketTotalCost(price);
    if (p.bag.gold < escrow) return this.refuse(p, 'market', 'gold');
    p.bag.gold -= escrow;
    this.offers.set(this.nextIds.offer++, {
      id: this.nextIds.offer - 1, listingId, buyerCharId: p.characterId, buyerName: p.name,
      by: 'buyer', price, escrow, createdAt: this.now, status: 'open',
    });
    this.host.commitInventory(p);
    const seller = this.host.playerByCharacter(listing.sellerCharId);
    if (seller) this.notify(seller, `${p.name} 对你的「${ITEMS[listing.stack.item].name}」出价 ${price} 金币，可到「我的交易」里处理。`);
    this.broadcast();
    return true;
  }

  private completeSale(listing: StoredListing, offer: StoredOffer, buyer: Player | undefined, now: number): boolean {
    const buyerCharId = offer.buyerCharId;
    const itemName = ITEMS[listing.stack.item].name;
    if (buyer && this.fitsInBag(buyer, listing.stack)) {
      putInBag(buyer.bag, listing.stack.item, listing.stack.count, listing.stack.affixes, listing.stack.enhance ?? 0, listing.stack.gem);
    } else {
      this.deliverSystemMail(
        buyerCharId, offer.buyerName,
        `你购买的「${itemName}」已成交，物品已通过邮箱投递。`, 0, [clonePlatformStack(listing.stack)],
      );
      if (buyer) this.notify(buyer, '背包已满，成交物品已通过邮箱投递。');
    }
    const income = marketSellerIncome(offer.price);
    this.deliverSystemMail(
      listing.sellerCharId, listing.sellerName,
      `你上架的「${itemName}」以 ${offer.price} 金币成交，扣除手续费后的货款 ${income} 金币已通过邮箱投递。`,
      income,
    );
    offer.escrow = 0;
    listing.status = 'sold';
    listing.buyerCharId = buyerCharId;
    listing.buyerName = offer.buyerName;
    listing.soldAt = now;
    offer.status = 'accepted';
    this.closeOffers(listing.id, offer.id);
    const seller = this.host.playerByCharacter(listing.sellerCharId);
    if (seller) this.notify(seller, `你上架的「${itemName}」以 ${offer.price} 金币成交，货款已通过邮箱投递。`);
    return true;
  }

  private offerAccept(p: Player, offerId: number): boolean {
    this.expireMarket(this.now);
    const offer = this.offers.get(offerId);
    if (!offer || offer.status !== 'open') return this.refuse(p, 'market', 'notFound');
    const listing = this.listings.get(offer.listingId);
    if (!listing || listing.status !== 'active') return this.refuse(p, 'market', 'sold');
    if (offer.by === 'buyer') {
      if (listing.sellerCharId !== p.characterId) return this.refuse(p, 'market', 'permission');
      this.completeSale(listing, offer, this.host.playerByCharacter(offer.buyerCharId), this.now);
      this.broadcast();
      return true;
    }
    if (offer.buyerCharId !== p.characterId) return this.refuse(p, 'market', 'permission');
    const total = marketTotalCost(offer.price);
    if (p.bag.gold < total) return this.refuse(p, 'market', 'gold');
    p.bag.gold -= total;
    offer.escrow = total;
    this.completeSale(listing, offer, p, this.now);
    this.host.commitInventory(p);
    this.broadcast();
    return true;
  }

  private offerDecline(p: Player, offerId: number): boolean {
    this.expireMarket(this.now);
    const offer = this.offers.get(offerId);
    if (!offer || offer.status !== 'open') return this.refuse(p, 'market', 'notFound');
    const listing = this.listings.get(offer.listingId);
    if (!listing) return this.refuse(p, 'market', 'notFound');
    if (p.characterId !== offer.buyerCharId && p.characterId !== listing.sellerCharId) return this.refuse(p, 'market', 'permission');
    const itemName = ITEMS[listing.stack.item].name;
    const sellerOrBuyer = p.characterId === listing.sellerCharId;
    if (offer.escrow > 0) {
      const text = !sellerOrBuyer && offer.by === 'buyer'
        ? `你已撤回报价，冻结的 ${offer.escrow} 金币已退回邮箱。`
        : sellerOrBuyer
        ? `卖家拒绝了你的出价，冻结的 ${offer.escrow} 金币已退回邮箱。`
        : `你拒绝了卖家的还价，冻结的 ${offer.escrow} 金币已退回邮箱。`;
      this.deliverSystemMail(offer.buyerCharId, offer.buyerName, text, offer.escrow);
    }
    offer.escrow = 0;
    offer.status = 'declined';
    if (sellerOrBuyer) {
      const buyer = this.host.playerByCharacter(offer.buyerCharId);
      if (buyer) this.notify(buyer, `卖家拒绝了「${itemName}」的出价，冻结金额已退回邮箱。`);
    } else if (offer.by === 'seller') {
      const seller = this.host.playerByCharacter(listing.sellerCharId);
      if (seller) this.notify(seller, `买家拒绝了「${itemName}」的还价。`);
    } else {
      const seller = this.host.playerByCharacter(listing.sellerCharId);
      if (seller) this.notify(seller, `${p.name} 撤回了对「${itemName}」的出价。`);
    }
    this.broadcast();
    return true;
  }

  private offerCounter(p: Player, offerId: number, price: number): boolean {
    if (!validPlatformPrice(price)) return this.refuse(p, 'market', 'price');
    this.expireMarket(this.now);
    const offer = this.offers.get(offerId);
    if (!offer || offer.status !== 'open') return this.refuse(p, 'market', 'notFound');
    const listing = this.listings.get(offer.listingId);
    if (!listing || listing.status !== 'active') return this.refuse(p, 'market', 'sold');
    if (price > listing.price) return this.refuse(p, 'market', 'price');
    if (offer.by === 'buyer') {
      if (listing.sellerCharId !== p.characterId) return this.refuse(p, 'market', 'permission');
      if (offer.escrow > 0) {
        this.deliverSystemMail(
          offer.buyerCharId, offer.buyerName,
          `卖家对「${ITEMS[listing.stack.item].name}」还价为 ${price} 金币，先前冻结的 ${offer.escrow} 金币已退回邮箱。`,
          offer.escrow,
        );
      }
      offer.escrow = 0;
      offer.status = 'countered';
      this.offers.set(this.nextIds.offer++, {
        id: this.nextIds.offer - 1, listingId: listing.id, buyerCharId: offer.buyerCharId, buyerName: offer.buyerName,
        by: 'seller', price, escrow: 0, createdAt: this.now, status: 'open',
      });
      const buyer = this.host.playerByCharacter(offer.buyerCharId);
      if (buyer) this.notify(buyer, `卖家对「${ITEMS[listing.stack.item].name}」还价为 ${price} 金币，可到「我的交易」里接受或继续还价。`);
      this.broadcast();
      return true;
    }
    if (offer.buyerCharId !== p.characterId) return this.refuse(p, 'market', 'permission');
    const escrow = marketTotalCost(price);
    if (p.bag.gold < escrow) return this.refuse(p, 'market', 'gold');
    p.bag.gold -= escrow;
    offer.escrow = 0;
    offer.status = 'countered';
    this.offers.set(this.nextIds.offer++, {
      id: this.nextIds.offer - 1, listingId: listing.id, buyerCharId: p.characterId, buyerName: p.name,
      by: 'buyer', price, escrow, createdAt: this.now, status: 'open',
    });
    this.host.commitInventory(p);
    const seller = this.host.playerByCharacter(listing.sellerCharId);
    if (seller) this.notify(seller, `${p.name} 对「${ITEMS[listing.stack.item].name}」还价为 ${price} 金币。`);
    this.broadcast();
    return true;
  }

  private marketStateFor(p: Player, now: number): MarketState {
    const mine = p.characterId;
    const listings: MarketListingView[] = [];
    const myListings: MyMarketListingView[] = [];
    for (const l of [...this.listings.values()].sort((a, b) => b.createdAt - a.createdAt)) {
      const viewBase = {
        id: l.id, sellerName: l.sellerName, stack: clonePlatformStack(l.stack), price: l.price,
        buyerPays: marketTotalCost(l.price), sellerGets: marketSellerIncome(l.price),
        createdAt: l.createdAt, expiresAt: l.expiresAt,
      };
      if (l.status === 'active') listings.push({ ...viewBase, mine: l.sellerCharId === mine });
      if (l.sellerCharId === mine && myListings.length < 40) {
        myListings.push({
          ...viewBase, active: l.status === 'active',
          status: l.status as MyMarketListingView['status'],
        });
      }
    }
    const grouped = new Map<string, { listing: StoredListing; buyerCharId: number; buyerName: string; offers: StoredOffer[]; lastAt: number }>();
    for (const o of this.offers.values()) {
      const listing = this.listings.get(o.listingId);
      if (!listing) continue;
      if (listing.sellerCharId !== mine && o.buyerCharId !== mine) continue;
      const key = `${o.listingId}:${o.buyerCharId}`;
      let group = grouped.get(key);
      if (!group) {
        group = { listing, buyerCharId: o.buyerCharId, buyerName: o.buyerName, offers: [], lastAt: 0 };
        grouped.set(key, group);
      }
      group.offers.push(o);
      group.lastAt = Math.max(group.lastAt, o.createdAt);
    }
    const threads: (MarketThreadView & { _lastAt: number })[] = [];
    for (const key of grouped.keys()) {
      const group = grouped.get(key)!;
      const offers = group.offers.slice().sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
      const last = offers[offers.length - 1];
      if (!last) continue;
      const myRole: MarketThreadView['myRole'] = group.listing.sellerCharId === mine ? 'seller' : 'buyer';
      const pendingForMe = group.listing.status === 'active' && last.status === 'open' &&
        ((myRole === 'seller' && last.by === 'buyer') || (myRole === 'buyer' && last.by === 'seller'));
      const offerViews: MarketOfferView[] = offers.map(o => ({
        id: o.id, listingId: group.listing.id, item: group.listing.stack.item, count: group.listing.stack.count,
        price: o.price, by: o.by, byName: o.by === 'buyer' ? group.buyerName : group.listing.sellerName,
        createdAt: o.createdAt, status: o.status,
      }));
      threads.push({
        id: key, listingId: group.listing.id, item: group.listing.stack.item, count: group.listing.stack.count,
        listingPrice: group.listing.price, sellerName: group.listing.sellerName, buyerName: group.buyerName,
        myRole, listingStatus: group.listing.status, pendingForMe, offers: offerViews,
        _lastAt: group.lastAt,
      });
    }
    threads.sort((a, b) => b._lastAt - a._lastAt);
    const threadViews: MarketThreadView[] = threads.slice(0, 40).map(({ _lastAt, ...view }) => view);
    return {
      listings, myListings, threads: threadViews,
      systemGoods: platformSystemGoods(), feePercent: MARKET_FEE_PERCENT, taxPercent: MARKET_TAX_PERCENT, serverNow: now,
    };
  }

  // ---- 悬赏平台 ----

  private handleBounty(p: Player, msg: Extract<PlatformClientMsg, { t: 'bounty' }>): boolean {
    switch (msg.op) {
      case 'create': return this.bountyCreate(p, msg);
      case 'accept': return this.bountyAccept(p, msg.id);
      case 'abandon': return this.bountyAbandon(p, msg.id);
      case 'submit': return this.bountySubmit(p, msg.id);
      case 'cancel': return this.bountyCancel(p, msg.id);
    }
  }

  private refundBounty(b: StoredBounty): void {
    if (b.refunded) return;
    b.refunded = true;
    const items = b.rewardItem ? [clonePlatformStack(b.rewardItem)] : [];
    this.deliverSystemMail(
      b.creatorCharId, b.creatorName,
      `悬赏「${b.title}」已退回，冻结的奖励已通过邮箱返还。`, b.rewardGold, items,
    );
  }

  private payBounty(b: StoredBounty, charId: number, toName: string): void {
    if (b.paidOut) return;
    b.paidOut = true;
    const items = b.rewardItem ? [clonePlatformStack(b.rewardItem)] : [];
    this.deliverSystemMail(
      charId, toName || '冒险者',
      `悬赏「${b.title}」已完成，奖励已通过邮箱投递。`, b.rewardGold, items,
    );
  }

  private expireBounties(now: number): boolean {
    let changed = false;
    for (const b of this.bounties.values()) {
      if ((b.status === 'open' || b.status === 'accepted') && now >= b.expiresAt) {
        b.status = 'expired';
        this.refundBounty(b);
        changed = true;
      }
    }
    for (const [key, until] of this.killCooldowns) if (until <= now) this.killCooldowns.delete(key);
    return changed;
  }

  private bountyCreate(p: Player, msg: Extract<PlatformClientMsg, { t: 'bounty'; op: 'create' }>): boolean {
    const now = this.now;
    const activeByCreator = [...this.bounties.values()].filter(b =>
      b.creatorCharId === p.characterId && (b.status === 'open' || b.status === 'accepted'));
    if (activeByCreator.length >= 5) return this.refuse(p, 'bounty', 'limit');
    if (msg.rewardGold > 0 && p.bag.gold < msg.rewardGold) return this.refuse(p, 'bounty', 'gold');
    let rewardItem: BagStack | undefined;
    if (msg.rewardItemIndex !== undefined) {
      const stack = p.bag.slots[msg.rewardItemIndex];
      if (!stack) return this.refuse(p, 'bounty', 'missing');
      rewardItem = clonePlatformStack(stack);
    }
    if (msg.kind === 'kill') {
      const target = msg.targetName?.trim() ?? '';
      if (!target || target.toLowerCase() === p.name.toLowerCase()) return this.refuse(p, 'bounty', 'self');
      if (activeByCreator.some(b => b.kind === 'kill' && b.targetName?.toLowerCase() === target.toLowerCase()))
        return this.refuse(p, 'bounty', 'exists');
    }
    if (msg.kind === 'collect' && (!msg.item || !msg.required)) return this.refuse(p, 'bounty', 'invalid');
    if (msg.rewardGold > 0) p.bag.gold -= msg.rewardGold;
    if (msg.rewardItemIndex !== undefined) p.bag.slots[msg.rewardItemIndex] = null;
    const bounty: StoredBounty = {
      id: this.nextIds.bounty++, kind: msg.kind, title: msg.title, description: msg.description,
      creatorCharId: p.characterId, creatorName: p.name,
      ...(msg.kind === 'kill' ? { targetName: msg.targetName!.trim() } : { item: msg.item, required: msg.required }),
      rewardGold: msg.rewardGold, ...(rewardItem ? { rewardItem } : {}),
      createdAt: now, expiresAt: now + BOUNTY_DURATION_MS, status: 'open',
    };
    this.bounties.set(bounty.id, bounty);
    this.host.commitInventory(p);
    this.broadcast();
    return true;
  }

  private canAccept(p: Player, b: StoredBounty, now: number): PlatformErrorReason | null {
    if (b.status !== 'open') return 'notFound';
    if (b.creatorCharId === p.characterId) return 'self';
    if (b.kind === 'kill') {
      if (b.targetName?.toLowerCase() === p.name.toLowerCase()) return 'self';
      if (this.sameAlliance(p.characterId, b.creatorCharId)) return 'sameAlliance';
      if (this.host.sameParty(p.characterId, b.creatorCharId)) return 'sameParty';
      const until = this.killCooldowns.get(`${p.characterId}:${b.targetName?.toLowerCase() ?? ''}`);
      if (until !== undefined && until > now) return 'cooldown';
      const acceptedKills = [...this.bounties.values()].filter(x => x.kind === 'kill' && x.status === 'accepted' && x.acceptorCharId === p.characterId).length;
      if (acceptedKills >= 3) return 'limit';
    } else {
      const acceptedCollect = [...this.bounties.values()].filter(x => x.kind === 'collect' && x.status === 'accepted' && x.acceptorCharId === p.characterId).length;
      if (acceptedCollect >= 5) return 'limit';
    }
    return null;
  }

  private bountyAccept(p: Player, id: number): boolean {
    this.expireBounties(this.now);
    const b = this.bounties.get(id);
    if (!b) return this.refuse(p, 'bounty', 'notFound');
    const problem = this.canAccept(p, b, this.now);
    if (problem) return this.refuse(p, 'bounty', problem);
    b.status = 'accepted';
    b.acceptorCharId = p.characterId;
    b.acceptorName = p.name;
    b.acceptedAt = this.now;
    this.broadcast();
    return true;
  }

  private bountyAbandon(p: Player, id: number): boolean {
    const b = this.bounties.get(id);
    if (!b || b.status !== 'accepted' || b.acceptorCharId !== p.characterId) return this.refuse(p, 'bounty', 'notFound');
    b.status = 'open';
    b.acceptorCharId = undefined; b.acceptorName = undefined; b.acceptedAt = undefined;
    this.broadcast();
    return true;
  }

  private bountySubmit(p: Player, id: number): boolean {
    const b = this.bounties.get(id);
    if (!b || b.status !== 'accepted' || b.acceptorCharId !== p.characterId || b.kind !== 'collect' || !b.item || !b.required)
      return this.refuse(p, 'bounty', 'notFound');
    const copy = { gold: p.bag.gold, slots: cloneSlots(p.bag.slots), ...(p.bag.capacity ? { capacity: p.bag.capacity } : {}) };
    if (!takeFromBagCopy(copy, b.item as ItemId, b.required)) return this.refuse(p, 'bounty', 'missing');
    p.bag.slots = copy.slots;
    b.status = 'completed';
    b.completedBy = p.name;
    b.completedAt = this.now;
    this.payBounty(b, p.characterId, p.name);
    this.host.commitInventory(p);
    this.notify(p, `委托「${b.title}」已交付，奖励已通过邮箱投递。`);
    this.broadcast();
    return true;
  }

  private bountyCancel(p: Player, id: number): boolean {
    const b = this.bounties.get(id);
    if (!b || b.creatorCharId !== p.characterId) return this.refuse(p, 'bounty', 'notFound');
    if (b.status !== 'open') return this.refuse(p, 'bounty', 'invalid');
    b.status = 'cancelled';
    this.refundBounty(b);
    this.broadcast();
    return true;
  }

  private bountyStateFor(p: Player, now: number): BountyState {
    const mine = p.characterId;
    const active: BountyView[] = [];
    const my: BountyView[] = [];
    const accepted: BountyView[] = [];
    const history: BountyView[] = [];
    for (const b of [...this.bounties.values()].sort((a, c) => c.createdAt - a.createdAt)) {
      const relevant = b.creatorCharId === mine || b.acceptorCharId === mine;
      if (b.status === 'open' || b.status === 'accepted') active.push(this.bountyView(b, p, now));
      if (b.creatorCharId === mine) my.push(this.bountyView(b, p, now));
      if (b.acceptorCharId === mine && (b.status === 'accepted' || b.status === 'completed')) accepted.push(this.bountyView(b, p, now));
      if (relevant && (b.status === 'completed' || b.status === 'cancelled' || b.status === 'expired') && history.length < 30)
        history.push(this.bountyView(b, p, now));
    }
    return { bounties: active.slice(0, 100), mine: my.slice(0, 40), accepted: accepted.slice(0, 20), history, serverNow: now };
  }

  private bountyView(b: StoredBounty, p: Player, now: number): BountyView {
    const acceptedByMe = b.status === 'accepted' && b.acceptorCharId === p.characterId;
    const problem = b.status === 'open' ? this.canAccept(p, b, now) : 'notFound';
    return {
      id: b.id, kind: b.kind, title: b.title, description: b.description, creatorName: b.creatorName,
      mine: b.creatorCharId === p.characterId,
      ...(b.targetName ? { targetName: b.targetName } : {}),
      ...(b.item ? { item: b.item as BountyView['item'] } : {}),
      ...(b.required !== undefined ? { required: b.required } : {}),
      rewardGold: b.rewardGold, ...(b.rewardItem ? { rewardItem: clonePlatformStack(b.rewardItem) } : {}),
      createdAt: b.createdAt, expiresAt: b.expiresAt, status: b.status,
      ...(b.acceptorName ? { acceptorName: b.acceptorName } : {}),
      acceptedByMe,
      canAccept: b.status === 'open' && problem === null,
      canCancel: b.status === 'open' && b.creatorCharId === p.characterId,
      canAbandon: acceptedByMe,
      canSubmit: acceptedByMe && b.kind === 'collect',
      ...(b.completedBy ? { completedBy: b.completedBy } : {}),
      ...(b.completedAt !== undefined ? { completedAt: b.completedAt } : {}),
    };
  }

  /** 玩家在野外被另一名玩家实际击杀时调用。主城/安全区、单挑和同联盟击杀不计。 */
  onPvpKill(killer: { characterId: number; name: string; x: number; z: number },
    victim: { characterId: number; name: string; x: number; z: number }, now: number): void {
    if (this.host.inSafeZone(killer.x, killer.z) || this.host.inSafeZone(victim.x, victim.z)) return;
    let changed = this.settleWars(now);
    const killerAlliance = this.memberships.get(killer.characterId);
    const victimAlliance = this.memberships.get(victim.characterId);
    if (killerAlliance !== undefined && victimAlliance !== undefined && killerAlliance !== victimAlliance) {
      for (const war of this.wars.values()) {
        if (war.ended || now < war.startedAt || now >= war.endsAt) continue;
        if (war.attackerId === killerAlliance && war.defenderId === victimAlliance) { war.attackerScore++; changed = true; }
        else if (war.defenderId === killerAlliance && war.attackerId === victimAlliance) { war.defenderScore++; changed = true; }
      }
    }
    for (const b of this.bounties.values()) {
      if (b.kind !== 'kill' || b.status !== 'accepted' || b.acceptorCharId !== killer.characterId) continue;
      if (b.targetName?.toLowerCase() !== victim.name.toLowerCase()) continue;
      if (b.creatorCharId === killer.characterId) continue;
      b.status = 'completed';
      b.completedBy = killer.name;
      b.completedAt = now;
      this.payBounty(b, killer.characterId, killer.name);
      this.killCooldowns.set(`${killer.characterId}:${victim.name.toLowerCase()}`, now + BOUNTY_KILL_COOLDOWN_MS);
      changed = true;
      const kp = this.host.playerByCharacter(killer.characterId);
      if (kp) this.notify(kp, `击杀悬赏「${b.title}」已完成，奖励已通过邮箱投递。`);
    }
    if (changed) this.broadcast();
  }

  // ---- 联盟 ----

  private handleAlliance(p: Player, msg: Extract<PlatformClientMsg, { t: 'alliance' }>): boolean {
    switch (msg.op) {
      case 'create': return this.allianceCreate(p, msg.name, msg.tag, msg.motto ?? '', msg.joinMode ?? 'open');
      case 'join': return this.allianceJoin(p, msg.id);
      case 'cancelJoin': return this.allianceCancelJoin(p, msg.id);
      case 'setJoinMode': return this.allianceSetJoinMode(p, msg.joinMode);
      case 'review': return this.allianceReview(p, msg.characterId, msg.accept);
      case 'leave': return this.allianceLeave(p);
      case 'disband': return this.allianceDisband(p);
      case 'kick': return this.allianceKick(p, msg.characterId);
      case 'appoint': return this.allianceAppoint(p, msg.characterId, msg.role);
      case 'donate': return this.allianceDonate(p, msg.amount);
      case 'chat': return this.allianceChat(p, msg.text);
      case 'war': return this.allianceWar(p, msg.targetId);
    }
  }

  private myAlliance(charId: number): StoredAlliance | undefined {
    const id = this.memberships.get(charId);
    return id === undefined ? undefined : this.alliances.get(id);
  }

  private removeApplicationsForChar(charId: number): void {
    for (const alliance of this.alliances.values()) {
      alliance.applications = alliance.applications.filter(app => app.characterId !== charId);
    }
  }

  private hasPendingApplication(charId: number): boolean {
    for (const alliance of this.alliances.values()) {
      if (alliance.applications.some(app => app.characterId === charId)) return true;
    }
    return false;
  }

  private allianceCreate(p: Player, rawName: string, rawTag: string, motto: string, joinMode: AllianceJoinMode): boolean {
    if (this.memberships.has(p.characterId)) return this.refuse(p, 'alliance', 'owned');
    if (p.level < ALLIANCE_CREATE_LEVEL) return this.refuse(p, 'alliance', 'level');
    if (p.bag.gold < ALLIANCE_CREATE_COST) return this.refuse(p, 'alliance', 'gold');
    if (!validAllianceName(rawName) || !validAllianceTag(rawTag)) return this.refuse(p, 'alliance', 'invalid');
    const name = rawName.trim(), tag = rawTag.trim();
    if ([...this.alliances.values()].some(a => a.name.toLowerCase() === name.toLowerCase() || a.tag.toLowerCase() === tag.toLowerCase()))
      return this.refuse(p, 'alliance', 'exists');
    if (this.alliances.size >= 100) return this.refuse(p, 'alliance', 'limit');
    p.bag.gold -= ALLIANCE_CREATE_COST;
    const now = this.now;
    this.removeApplicationsForChar(p.characterId);
    const alliance: StoredAlliance = {
      id: this.nextIds.alliance++, name, tag, motto, leaderCharId: p.characterId, level: 1, funds: 0,
      createdAt: now, joinMode: joinMode === 'approval' ? 'approval' : 'open',
      members: [{ characterId: p.characterId, name: p.name, level: p.level, role: 'leader', joinedAt: now, contributed: 0 }],
      applications: [],
      chat: [],
    };
    this.alliances.set(alliance.id, alliance);
    this.memberships.set(p.characterId, alliance.id);
    this.host.commitInventory(p);
    this.notify(p, `联盟「${name}」创建成功，先去联盟页捐一点资金就能宣战。`);
    this.broadcast();
    return true;
  }

  private allianceJoin(p: Player, id: number): boolean {
    if (this.memberships.has(p.characterId)) return this.refuse(p, 'alliance', 'owned');
    const alliance = this.alliances.get(id);
    if (!alliance) return this.refuse(p, 'alliance', 'notFound');
    if (alliance.members.length >= ALLIANCE_CAP_LEVEL1) return this.refuse(p, 'alliance', 'cap');
    const now = this.now;
    if (alliance.joinMode === 'approval') {
      if (alliance.applications.some(app => app.characterId === p.characterId) || this.hasPendingApplication(p.characterId))
        return this.refuse(p, 'alliance', 'pending');
      if (alliance.applications.length >= ALLIANCE_PENDING_LIMIT) return this.refuse(p, 'alliance', 'limit');
      alliance.applications.push({ characterId: p.characterId, name: p.name, level: p.level, createdAt: now });
      this.notify(p, `已向联盟「${alliance.name}」提交入盟申请，等待盟主或副盟主审核。`);
      this.broadcast();
      return true;
    }
    this.removeApplicationsForChar(p.characterId);
    alliance.members.push({ characterId: p.characterId, name: p.name, level: p.level, role: 'member', joinedAt: now, contributed: 0 });
    this.memberships.set(p.characterId, alliance.id);
    this.pushAllianceSystem(alliance, `${p.name} 加入了联盟。`, now);
    this.notify(p, `已加入联盟「${alliance.name}」。`);
    this.broadcast();
    return true;
  }

  private allianceCancelJoin(p: Player, id: number): boolean {
    const alliance = this.alliances.get(id);
    if (!alliance) return this.refuse(p, 'alliance', 'notFound');
    const before = alliance.applications.length;
    alliance.applications = alliance.applications.filter(app => app.characterId !== p.characterId);
    if (alliance.applications.length === before) return this.refuse(p, 'alliance', 'notFound');
    this.notify(p, `已取消对「${alliance.name}」的入盟申请。`);
    this.broadcast();
    return true;
  }

  private allianceSetJoinMode(p: Player, joinMode: AllianceJoinMode): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    if (alliance.leaderCharId !== p.characterId) return this.refuse(p, 'alliance', 'permission');
    const next: AllianceJoinMode = joinMode === 'approval' ? 'approval' : 'open';
    if (alliance.joinMode === next) return true;
    alliance.joinMode = next;
    this.pushAllianceSystem(alliance, `联盟加入方式已改为${next === 'open' ? '开放加入' : '需要审核'}。`, this.now);
    this.broadcast();
    return true;
  }

  private allianceReview(p: Player, characterId: number, accept: boolean): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    const me = alliance.members.find(m => m.characterId === p.characterId);
    if (!me || me.role === 'member') return this.refuse(p, 'alliance', 'permission');
    const app = alliance.applications.find(item => item.characterId === characterId);
    if (!app) return this.refuse(p, 'alliance', 'notFound');
    const now = this.now;
    if (accept) {
      if (this.memberships.has(characterId)) {
        alliance.applications = alliance.applications.filter(item => item.characterId !== characterId);
        this.broadcast();
        return true;
      }
      if (alliance.members.length >= ALLIANCE_CAP_LEVEL1) return this.refuse(p, 'alliance', 'cap');
      alliance.applications = alliance.applications.filter(item => item.characterId !== characterId);
      this.removeApplicationsForChar(characterId);
      alliance.members.push({ characterId, name: app.name, level: app.level, role: 'member', joinedAt: now, contributed: 0 });
      this.memberships.set(characterId, alliance.id);
      this.pushAllianceSystem(alliance, `${app.name} 通过了入盟申请。`, now);
      const applicant = this.host.playerByCharacter(characterId);
      if (applicant) this.notify(applicant, `你加入联盟「${alliance.name}」的申请已通过。`);
    } else {
      alliance.applications = alliance.applications.filter(item => item.characterId !== characterId);
      const applicant = this.host.playerByCharacter(characterId);
      if (applicant) this.notify(applicant, `你加入联盟「${alliance.name}」的申请未通过。`);
    }
    this.broadcast();
    return true;
  }

  private allianceLeave(p: Player): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    const member = alliance.members.find(m => m.characterId === p.characterId);
    if (!member) return this.refuse(p, 'alliance', 'noAlliance');
    if (member.role === 'leader') return this.refuse(p, 'alliance', 'permission');
    alliance.members = alliance.members.filter(m => m.characterId !== p.characterId);
    this.memberships.delete(p.characterId);
    this.pushAllianceSystem(alliance, `${p.name} 离开了联盟。`, this.now);
    this.broadcast();
    return true;
  }

  private allianceDisband(p: Player): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    if (alliance.leaderCharId !== p.characterId) return this.refuse(p, 'alliance', 'permission');
    for (const app of alliance.applications) {
      const applicant = this.host.playerByCharacter(app.characterId);
      if (applicant) this.notify(applicant, `联盟「${alliance.name}」已解散。`);
    }
    for (const m of alliance.members) this.memberships.delete(m.characterId);
    for (const war of this.wars.values()) {
      if (war.ended || (war.attackerId !== alliance.id && war.defenderId !== alliance.id)) continue;
      war.ended = true; war.winner = 'draw';
    }
    this.alliances.delete(alliance.id);
    this.broadcast();
    return true;
  }

  private allianceKick(p: Player, characterId: number): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    if (alliance.leaderCharId !== p.characterId) return this.refuse(p, 'alliance', 'permission');
    if (characterId === p.characterId) return this.refuse(p, 'alliance', 'self');
    const target = alliance.members.find(m => m.characterId === characterId);
    if (!target) return this.refuse(p, 'alliance', 'notFound');
    if (target.role === 'leader') return this.refuse(p, 'alliance', 'permission');
    alliance.members = alliance.members.filter(m => m.characterId !== characterId);
    this.memberships.delete(characterId);
    this.pushAllianceSystem(alliance, `${p.name} 将 ${target.name} 移出了联盟。`, this.now);
    this.broadcast();
    return true;
  }

  private allianceAppoint(p: Player, characterId: number, role: 'officer' | 'member'): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    if (alliance.leaderCharId !== p.characterId) return this.refuse(p, 'alliance', 'permission');
    if (characterId === p.characterId) return this.refuse(p, 'alliance', 'self');
    const target = alliance.members.find(m => m.characterId === characterId);
    if (!target) return this.refuse(p, 'alliance', 'notFound');
    if (target.role === 'leader') return this.refuse(p, 'alliance', 'permission');
    target.role = role;
    this.pushAllianceSystem(alliance, `${target.name} 被任命为${role === 'officer' ? '副盟主' : '成员'}。`, this.now);
    this.broadcast();
    return true;
  }

  private allianceDonate(p: Player, amount: number): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    if (p.bag.gold < amount) return this.refuse(p, 'alliance', 'gold');
    const member = alliance.members.find(m => m.characterId === p.characterId);
    if (!member) return this.refuse(p, 'alliance', 'noAlliance');
    p.bag.gold -= amount;
    alliance.funds += amount;
    member.contributed += amount;
    this.host.commitInventory(p);
    this.notify(p, `已向联盟捐赠 ${amount} 金币。`);
    this.broadcast();
    return true;
  }

  private pushAllianceSystem(alliance: StoredAlliance, text: string, now: number): void {
    alliance.chat.push({ id: this.nextIds.chat++, characterId: 0, name: '系统', text, at: now });
    if (alliance.chat.length > 80) alliance.chat.splice(0, alliance.chat.length - 80);
  }

  private allianceChat(p: Player, text: string): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    alliance.chat.push({ id: this.nextIds.chat++, characterId: p.characterId, name: p.name, text, at: this.now });
    if (alliance.chat.length > 80) alliance.chat.splice(0, alliance.chat.length - 80);
    this.broadcast();
    return true;
  }

  private allianceWar(p: Player, targetId: number): boolean {
    const alliance = this.myAlliance(p.characterId);
    if (!alliance) return this.refuse(p, 'alliance', 'noAlliance');
    const member = alliance.members.find(m => m.characterId === p.characterId);
    if (!member || member.role === 'member') return this.refuse(p, 'alliance', 'permission');
    if (targetId === alliance.id) return this.refuse(p, 'alliance', 'self');
    const target = this.alliances.get(targetId);
    if (!target) return this.refuse(p, 'alliance', 'notFound');
    if (alliance.funds < ALLIANCE_WAR_COST) return this.refuse(p, 'alliance', 'funds');
    for (const w of this.wars.values()) {
      if (w.ended) continue;
      const pair = (w.attackerId === alliance.id && w.defenderId === target.id) || (w.attackerId === target.id && w.defenderId === alliance.id);
      if (pair) return this.refuse(p, 'alliance', 'war');
    }
    const active = [...this.wars.values()].filter(w => !w.ended && (w.attackerId === alliance.id || w.defenderId === alliance.id)).length;
    if (active >= 2) return this.refuse(p, 'alliance', 'limit');
    const now = this.now;
    alliance.funds -= ALLIANCE_WAR_COST;
    const war: StoredWar = {
      id: this.nextIds.war++, attackerId: alliance.id, defenderId: target.id, attackerScore: 0, defenderScore: 0,
      startedAt: now, endsAt: now + ALLIANCE_WAR_MS, pot: ALLIANCE_WAR_COST, ended: false,
    };
    this.wars.set(war.id, war);
    const text = `联盟「${alliance.name}」向「${target.name}」宣战，24 小时内野外击杀决定胜负，奖池 ${ALLIANCE_WAR_COST} 金币。`;
    this.pushAllianceSystem(alliance, text, now);
    this.pushAllianceSystem(target, `联盟「${alliance.name}」向本盟宣战，野外击杀敌方成员可累积战功。`, now);
    this.broadcast();
    return true;
  }

  private settleWars(now: number): boolean {
    let changed = false;
    const systemMessages: { text: string; allianceId: number }[] = [];
    for (const war of this.wars.values()) {
      if (war.ended || now < war.endsAt) continue;
      war.ended = true;
      const attacker = this.alliances.get(war.attackerId);
      const defender = this.alliances.get(war.defenderId);
      if (war.attackerScore > war.defenderScore) {
        war.winner = 'attacker';
        if (attacker) attacker.funds += war.pot;
        systemMessages.push({ allianceId: war.attackerId, text: `对「${defender?.name ?? '对手'}」的宣战获胜，奖池 ${war.pot} 金币已入盟库。` });
        if (defender) systemMessages.push({ allianceId: war.defenderId, text: `对「${attacker?.name ?? '对手'}」的宣战落败。` });
      } else if (war.defenderScore > war.attackerScore) {
        war.winner = 'defender';
        if (defender) defender.funds += war.pot;
        systemMessages.push({ allianceId: war.defenderId, text: `击退「${attacker?.name ?? '对手'}」的宣战，奖池 ${war.pot} 金币已入盟库。` });
        if (attacker) systemMessages.push({ allianceId: war.attackerId, text: `对「${defender?.name ?? '对手'}」的宣战落败。` });
      } else {
        war.winner = 'draw';
        if (attacker) attacker.funds += war.pot;
        systemMessages.push({ allianceId: war.attackerId, text: `与「${defender?.name ?? '对手'}」的宣战平局，奖池 ${war.pot} 金币已退回。` });
      }
      changed = true;
    }
    if (changed) {
      for (const msg of systemMessages) {
        const alliance = this.alliances.get(msg.allianceId);
        if (alliance) this.pushAllianceSystem(alliance, msg.text, now);
      }
    }
    return changed;
  }

  private warView(w: StoredWar): AllianceWarView {
    const attacker = this.alliances.get(w.attackerId);
    const defender = this.alliances.get(w.defenderId);
    return {
      id: w.id,
      attackerId: w.attackerId, attackerName: attacker?.name ?? '已解散联盟', attackerTag: attacker?.tag ?? '—',
      defenderId: w.defenderId, defenderName: defender?.name ?? '已解散联盟', defenderTag: defender?.tag ?? '—',
      attackerScore: w.attackerScore, defenderScore: w.defenderScore,
      startedAt: w.startedAt, endsAt: w.endsAt, pot: w.pot, ended: w.ended,
      ...(w.winner ? { winner: w.winner } : {}),
    };
  }

  private allianceStateFor(p: Player, now: number): AllianceState {
    const mine = this.memberships.get(p.characterId);
    const myAlliance = mine === undefined ? undefined : this.alliances.get(mine);
    const allWars = [...this.wars.values()].sort((a, b) => Number(a.ended) - Number(b.ended) || b.startedAt - a.startedAt);
    const summary = (a: StoredAlliance): AllianceSummary => ({
      id: a.id, name: a.name, tag: a.tag, level: a.level, motto: a.motto,
      leaderName: a.members.find(m => m.characterId === a.leaderCharId)?.name ?? '',
      memberCount: a.members.length, cap: ALLIANCE_CAP_LEVEL1, funds: a.funds, createdAt: a.createdAt,
      atWar: allWars.some(w => !w.ended && (w.attackerId === a.id || w.defenderId === a.id)),
      joinMode: a.joinMode,
    });
    let my: AllianceState['my'] = null;
    if (myAlliance) {
      const me = myAlliance.members.find(m => m.characterId === p.characterId);
      if (me) {
        const members: AllianceMemberView[] = myAlliance.members.map(m => {
          const online = this.host.playerByCharacter(m.characterId);
          return {
            characterId: m.characterId, name: m.name, level: online?.level ?? m.level, role: m.role,
            online: online !== undefined && online.disconnectedUntil === null,
            contributed: m.contributed, joinedAt: m.joinedAt,
          };
        }).sort((a, b) => (a.role === b.role ? b.contributed - a.contributed : a.role === 'leader' ? -1 : b.role === 'leader' ? 1 : a.role === 'officer' ? -1 : 1));
        const pending: AlliancePendingView[] = me.role === 'member' ? [] : myAlliance.applications
          .slice().sort((a, b) => a.createdAt - b.createdAt)
          .map(app => ({ characterId: app.characterId, name: app.name, level: app.level, createdAt: app.createdAt }));
        my = {
          id: myAlliance.id, name: myAlliance.name, tag: myAlliance.tag, level: myAlliance.level, motto: myAlliance.motto,
          leaderName: myAlliance.members.find(m => m.characterId === myAlliance.leaderCharId)?.name ?? '',
          funds: myAlliance.funds, cap: ALLIANCE_CAP_LEVEL1, role: me.role, joinMode: myAlliance.joinMode, pending, members,
          chat: myAlliance.chat.slice(-80).map(c => ({ ...c })),
          wars: allWars.filter(w => w.attackerId === myAlliance.id || w.defenderId === myAlliance.id).slice(0, 20).map(w => this.warView(w)),
        };
      }
    }
    const pendingAllianceIds: number[] = [];
    for (const a of this.alliances.values()) {
      if (a.applications.some(app => app.characterId === p.characterId)) pendingAllianceIds.push(a.id);
    }
    return {
      my,
      list: [...this.alliances.values()].map(summary).sort((a, b) => Number(b.atWar) - Number(a.atWar) || b.memberCount - a.memberCount || a.id - b.id),
      wars: allWars.slice(0, 30).map(w => this.warView(w)),
      pendingAllianceIds,
      costs: { create: ALLIANCE_CREATE_COST, war: ALLIANCE_WAR_COST, minLevel: ALLIANCE_CREATE_LEVEL, cap: ALLIANCE_CAP_LEVEL1 },
      serverNow: now,
    };
  }

  // ---- 供 World 使用的关系判定 ----

  sameAlliance(aCharId: number, bCharId: number): boolean {
    if (aCharId === bCharId) return false;
    const a = this.memberships.get(aCharId), b = this.memberships.get(bCharId);
    return a !== undefined && b !== undefined && a === b;
  }

  atWar(aCharId: number, bCharId: number, now: number): boolean {
    if (aCharId === bCharId) return false;
    const a = this.memberships.get(aCharId), b = this.memberships.get(bCharId);
    if (a === undefined || b === undefined || a === b) return false;
    for (const w of this.wars.values()) {
      if (w.ended || now < w.startedAt || now >= w.endsAt) continue;
      if ((w.attackerId === a && w.defenderId === b) || (w.attackerId === b && w.defenderId === a)) return true;
    }
    return false;
  }

  leave(charId: number): void {
    this.subscribers.delete(charId);
  }
}

function takeFromBagCopy(bag: { gold: number; slots: BagSlots; capacity?: number }, item: ItemId, count: number): boolean {
  let left = count;
  for (let i = 0; i < bag.slots.length && left > 0; i++) {
    const stack = bag.slots[i];
    if (!stack || stack.item !== item) continue;
    const moved = Math.min(left, stack.count);
    stack.count -= moved;
    left -= moved;
    if (stack.count <= 0) bag.slots[i] = null;
  }
  return left === 0;
}

export { PlatformsImpl as Platforms };