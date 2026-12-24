import {
  ALLIANCE_CAP_LEVEL1, ALLIANCE_CREATE_COST, ALLIANCE_CREATE_LEVEL, ALLIANCE_WAR_COST, ALLIANCE_WAR_MS,
  BOUNTY_DURATION_MS, BOUNTY_KILL_COOLDOWN_MS, ITEMS, MARKET_DURATION_MS, MARKET_FEE_PERCENT, MARKET_TAX_PERCENT,
  bagTotals, buyProblem, clonePlatformStack, cloneSlots, marketSellerIncome, marketTotalCost, platformSystemGoods,
  putInBag, readPlatformStack, validAllianceName, validAllianceTag, validPlatformPrice,
} from '@mmo/shared';
import type {
  AllianceChatView, AllianceMemberView, AllianceRole, AllianceState, AllianceSummary, AllianceWarView,
  BagSlots, BagStack, BountyState, BountyView, MarketListingView, MarketOfferView, MarketState,
  MyMarketListingView, PlatformClientMsg, PlatformErrorReason, PlatformWalletView,
} from '@mmo/shared';
import type { ItemId } from '@mmo/shared';
import type { Player } from './entity';

/** 平台变化后持久化用的可序列化快照。数据库只保存这一份 JSON。 */
export interface PlatformSnapshot {
  version: 1;
  nextIds: PlatformIds;
  alliances: StoredAlliance[];
  listings: StoredListing[];
  offers: StoredOffer[];
  bounties: StoredBounty[];
  wars: StoredWar[];
  wallets: [number, StoredWallet][];
  killCooldowns: [string, number][];
}

interface PlatformIds {
  listing: number;
  offer: number;
  bounty: number;
  alliance: number;
  war: number;
  chat: number;
}

interface StoredMember {
  characterId: number;
  name: string;
  level: number;
  role: AllianceRole;
  joinedAt: number;
  contributed: number;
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
  members: StoredMember[];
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
  private nextIds: PlatformIds = { listing: 1, offer: 1, bounty: 1, alliance: 1, war: 1, chat: 1 };
  private readonly alliances = new Map<number, StoredAlliance>();
  private readonly wars = new Map<number, StoredWar>();
  private readonly memberships = new Map<number, number>();
  private readonly listings = new Map<number, StoredListing>();
  private readonly offers = new Map<number, StoredOffer>();
  private readonly bounties = new Map<number, StoredBounty>();
  private readonly wallets = new Map<number, StoredWallet>();
  private readonly killCooldowns = new Map<string, number>();

  constructor(private readonly host: PlatformHost) {}

  restore(snapshot: PlatformSnapshot | null | undefined): void {
    this.subscribers.clear();
    this.alliances.clear(); this.wars.clear(); this.memberships.clear();
    this.listings.clear(); this.offers.clear(); this.bounties.clear();
    this.wallets.clear(); this.killCooldowns.clear();
    this.nextIds = { listing: 1, offer: 1, bounty: 1, alliance: 1, war: 1, chat: 1 };
    if (!snapshot || snapshot.version !== 1) return;
    this.nextIds = { ...this.nextIds, ...snapshot.nextIds };
    for (const raw of snapshot.alliances ?? []) {
      if (!raw || typeof raw.id !== 'number' || !validAllianceName(raw.name) || !validAllianceTag(raw.tag)) continue;
      const members: StoredMember[] = [];
      for (const m of raw.members ?? []) {
        if (m && Number.isSafeInteger(m.characterId) && typeof m.name === 'string') {
          members.push({ ...m, role: m.role === 'leader' || m.role === 'officer' ? m.role : 'member' });
        }
      }
      if (!members.some(m => m.role === 'leader' && m.characterId === raw.leaderCharId)) continue;
      const alliance: StoredAlliance = {
        id: raw.id, name: raw.name, tag: raw.tag, motto: typeof raw.motto === 'string' ? raw.motto : '',
        leaderCharId: raw.leaderCharId, level: 1, funds: Math.max(0, Math.floor(raw.funds ?? 0)),
        createdAt: raw.createdAt ?? 0, members,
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
    for (const [charId, raw] of snapshot.wallets ?? []) {
      const items = Array.isArray(raw?.items) ? raw.items.map(readPlatformStack).filter((s): s is BagStack => s !== null) : [];
      this.wallets.set(charId, { gold: Math.max(0, Math.floor(raw?.gold ?? 0)), items });
    }
    for (const [key, until] of snapshot.killCooldowns ?? []) if (typeof until === 'number') this.killCooldowns.set(key, until);
  }

  toSnapshot(): PlatformSnapshot {
    return {
      version: 1,
      nextIds: { ...this.nextIds },
      alliances: [...this.alliances.values()].map(a => ({
        ...a, members: [...a.members.values()].map(m => ({ ...m })), chat: a.chat.map(c => ({ ...c })),
      })),
      wars: [...this.wars.values()].map(w => ({ ...w })),
      listings: [...this.listings.values()].map(l => ({ ...l, stack: clonePlatformStack(l.stack) })),
      offers: [...this.offers.values()].map(o => ({ ...o })),
      bounties: [...this.bounties.values()].map(b => ({ ...b, ...(b.rewardItem ? { rewardItem: clonePlatformStack(b.rewardItem) } : {}) })),
      wallets: [...this.wallets.entries()].map(([id, w]): [number, StoredWallet] => [id, { gold: w.gold, items: w.items.map(clonePlatformStack) }]),
      killCooldowns: [...this.killCooldowns.entries()],
    };
  }

  private save(): void {
    this.host.persist(this.toSnapshot());
  }

  private get now(): number { return this.host.now(); }

  private sendError(p: Player, feature: 'market' | 'bounty' | 'alliance', reason: PlatformErrorReason): false {
    p.conn.send({ t: 'platformError', feature, reason });
    return false;
  }

  private notify(p: Player, text: string): void {
    p.conn.send({ t: 'platformNotice', text });
  }

  private refuse(p: Player, feature: 'market' | 'bounty' | 'alliance', reason: PlatformErrorReason): false {
    return this.sendError(p, feature, reason);
  }

  // ---- 钱包与物品 ----

  private wallet(charId: number): StoredWallet {
    let wallet = this.wallets.get(charId);
    if (!wallet) { wallet = { gold: 0, items: [] }; this.wallets.set(charId, wallet); }
    return wallet;
  }

  private creditWallet(charId: number, gold: number, item?: BagStack): void {
    if (gold <= 0 && !item) return;
    const wallet = this.wallet(charId);
    if (gold > 0) wallet.gold += gold;
    if (item) wallet.items.push(clonePlatformStack(item));
  }

  private walletView(charId: number): PlatformWalletView {
    const wallet = this.wallets.get(charId);
    return { gold: wallet?.gold ?? 0, items: (wallet?.items ?? []).map(clonePlatformStack) };
  }

  private fitsInBag(p: Player, stack: BagStack): boolean {
    const copy = { gold: p.bag.gold, slots: cloneSlots(p.bag.slots), ...(p.bag.capacity ? { capacity: p.bag.capacity } : {}) };
    return putInBag(copy, stack.item, stack.count, stack.affixes, stack.enhance ?? 0, stack.gem) === stack.count;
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

  private guard(p: Player, feature: 'market' | 'bounty' | 'alliance'): boolean {
    if (p.dead) return this.refuse(p, feature, 'dead');
    if (p.lootWrites > 0) return this.refuse(p, feature, 'busy');
    return true;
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
      if (!this.guard(p, 'market')) return false;
      if (msg.op === 'claimItem') return this.claimItem(p, msg.index);
      return this.claimAll(p);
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
    const changed = this.expireMarket(now) || this.expireBounties(now) || this.settleWars(now);
    if (changed) this.expiredChanged = true;
    return changed;
  }

  private sendAll(p: Player): void {
    const now = this.now;
    this.expireAll(now);
    p.conn.send({ t: 'marketState', state: this.marketStateFor(p, now) });
    p.conn.send({ t: 'bountyState', state: this.bountyStateFor(p, now) });
    p.conn.send({ t: 'allianceState', state: this.allianceStateFor(p, now) });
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
      for (const offer of this.offers.values()) {
        if (offer.listingId !== listing.id || offer.status !== 'open') continue;
        if (offer.escrow > 0) this.creditWallet(offer.buyerCharId, offer.escrow);
        offer.escrow = 0;
        offer.status = 'declined';
      }
    }
    return changed;
  }

  private closeOffers(listingId: number, keepId?: number, refund = true): void {
    for (const offer of this.offers.values()) {
      if (offer.listingId !== listingId || offer.status !== 'open' || offer.id === keepId) continue;
      if (refund && offer.escrow > 0) this.creditWallet(offer.buyerCharId, offer.escrow);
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
    if (listing.status === 'sold') return this.refuse(p, 'market', 'sold');
    if (listing.status === 'cancelled') return this.refuse(p, 'market', 'sold');
    this.closeOffers(listing.id);
    const stack = listing.stack;
    let bagChanged = false;
    if (this.fitsInBag(p, stack)) {
      putInBag(p.bag, stack.item, stack.count, stack.affixes, stack.enhance ?? 0, stack.gem);
      bagChanged = true;
    } else {
      this.creditWallet(p.characterId, 0, stack);
      this.notify(p, '背包已满，取回的物品放进了平台钱包。');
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
    this.creditWallet(listing.sellerCharId, marketSellerIncome(listing.price));
    listing.status = 'sold';
    listing.buyerCharId = p.characterId;
    listing.buyerName = p.name;
    listing.soldAt = this.now;
    this.closeOffers(listing.id);
    this.host.commitInventory(p);
    const seller = this.host.playerByCharacter(listing.sellerCharId);
    if (seller) this.notify(seller, `你上架的「${ITEMS[listing.stack.item].name}」已成交，货款已进入平台钱包。`);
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
    if (seller) this.notify(seller, `${p.name} 对你的「${ITEMS[listing.stack.item].name}」出价 ${price} 金币。`);
    this.broadcast();
    return true;
  }

  private completeSale(listing: StoredListing, offer: StoredOffer, buyer: Player | undefined, now: number): boolean {
    const buyerCharId = offer.buyerCharId;
    if (buyer) {
      if (this.fitsInBag(buyer, listing.stack)) {
        putInBag(buyer.bag, listing.stack.item, listing.stack.count, listing.stack.affixes, listing.stack.enhance ?? 0, listing.stack.gem);
        this.host.commitInventory(buyer);
      } else {
        this.creditWallet(buyerCharId, 0, listing.stack);
        this.notify(buyer, '背包已满，成交物品放进了平台钱包。');
      }
    } else {
      this.creditWallet(buyerCharId, 0, listing.stack);
    }
    this.creditWallet(listing.sellerCharId, marketSellerIncome(offer.price));
    listing.status = 'sold';
    listing.buyerCharId = buyerCharId;
    listing.buyerName = offer.buyerName;
    listing.soldAt = now;
    offer.status = 'accepted';
    this.closeOffers(listing.id, offer.id);
    const seller = this.host.playerByCharacter(listing.sellerCharId);
    if (seller) this.notify(seller, `你上架的「${ITEMS[listing.stack.item].name}」以 ${offer.price} 金币成交，货款已进入平台钱包。`);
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
    const offer = this.offers.get(offerId);
    if (!offer || offer.status !== 'open') return this.refuse(p, 'market', 'notFound');
    const listing = this.listings.get(offer.listingId);
    if (!listing) return this.refuse(p, 'market', 'notFound');
    if (p.characterId !== offer.buyerCharId && p.characterId !== listing.sellerCharId) return this.refuse(p, 'market', 'permission');
    if (offer.escrow > 0) this.creditWallet(offer.buyerCharId, offer.escrow);
    offer.escrow = 0;
    offer.status = 'declined';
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
    if (offer.by === 'buyer') {
      if (listing.sellerCharId !== p.characterId) return this.refuse(p, 'market', 'permission');
      if (offer.escrow > 0) this.creditWallet(offer.buyerCharId, offer.escrow);
      offer.escrow = 0;
      offer.status = 'countered';
      this.offers.set(this.nextIds.offer++, {
        id: this.nextIds.offer - 1, listingId: listing.id, buyerCharId: offer.buyerCharId, buyerName: offer.buyerName,
        by: 'seller', price, escrow: 0, createdAt: this.now, status: 'open',
      });
      const buyer = this.host.playerByCharacter(offer.buyerCharId);
      if (buyer) this.notify(buyer, `卖家对你的出价还价为 ${price} 金币，可以到市场「我的出价」里接受或拒绝。`);
      this.broadcast();
      return true;
    }
    if (offer.buyerCharId !== p.characterId) return this.refuse(p, 'market', 'permission');
    if (price > listing.price) return this.refuse(p, 'market', 'price');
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
      if (l.sellerCharId === mine && (l.status === 'active' || l.status === 'expired' || l.status === 'sold')) {
        const offers: MarketOfferView[] = [];
        for (const o of this.offers.values()) {
          if (o.listingId !== l.id || o.status !== 'open') continue;
          offers.push({
            id: o.id, listingId: l.id, item: l.stack.item, count: l.stack.count, price: o.price,
            by: o.by, otherName: o.buyerName, createdAt: o.createdAt,
          });
        }
        myListings.push({ ...viewBase, active: l.status === 'active', offers });
      }
    }
    const offers: MarketOfferView[] = [];
    for (const o of [...this.offers.values()].sort((a, b) => b.createdAt - a.createdAt)) {
      if (o.status !== 'open' || o.buyerCharId !== mine) continue;
      const l = this.listings.get(o.listingId);
      if (!l || l.status !== 'active') continue;
      offers.push({
        id: o.id, listingId: l.id, item: l.stack.item, count: l.stack.count, price: o.price,
        by: o.by, otherName: l.sellerName, createdAt: o.createdAt,
      });
    }
    return {
      listings, myListings, offers, wallet: this.walletView(mine),
      systemGoods: platformSystemGoods(), feePercent: MARKET_FEE_PERCENT, taxPercent: MARKET_TAX_PERCENT, serverNow: now,
    };
  }

  private claimAll(p: Player): boolean {
    const wallet = this.wallet(p.characterId);
    let changed = false;
    const room = Math.max(0, ITEMS.gold.maxCount - p.bag.gold);
    if (wallet.gold > 0 && room > 0) {
      const add = Math.min(room, wallet.gold);
      p.bag.gold += add;
      wallet.gold -= add;
      changed = true;
    }
    for (let i = 0; i < wallet.items.length;) {
      const stack = wallet.items[i]!;
      if (this.fitsInBag(p, stack)) {
        putInBag(p.bag, stack.item, stack.count, stack.affixes, stack.enhance ?? 0, stack.gem);
        wallet.items.splice(i, 1);
        changed = true;
      } else i++;
    }
    if (!changed) return this.refuse(p, 'market', 'full');
    this.host.commitInventory(p);
    this.notify(p, '已将平台钱包里的收益领取到背包。');
    this.broadcast();
    return true;
  }

  private claimItem(p: Player, index: number): boolean {
    const wallet = this.wallet(p.characterId);
    const stack = wallet.items[index];
    if (!stack) return this.refuse(p, 'market', 'missing');
    if (!this.fitsInBag(p, stack)) return this.refuse(p, 'market', 'full');
    putInBag(p.bag, stack.item, stack.count, stack.affixes, stack.enhance ?? 0, stack.gem);
    wallet.items.splice(index, 1);
    this.host.commitInventory(p);
    this.broadcast();
    return true;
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
    this.creditWallet(b.creatorCharId, b.rewardGold, b.rewardItem);
  }

  private payBounty(b: StoredBounty, charId: number): void {
    if (b.paidOut) return;
    b.paidOut = true;
    this.creditWallet(charId, b.rewardGold, b.rewardItem);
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
    // 所有检查通过后再扣冻结奖励。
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
    // 使用带副本的背包校验，避免扣了物品后出现异常状态。
    const copy = { gold: p.bag.gold, slots: cloneSlots(p.bag.slots), ...(p.bag.capacity ? { capacity: p.bag.capacity } : {}) };
    if (!takeFromBagCopy(copy, b.item as ItemId, b.required)) return this.refuse(p, 'bounty', 'missing');
    p.bag.slots = copy.slots;
    b.status = 'completed';
    b.completedBy = p.name;
    b.completedAt = this.now;
    this.payBounty(b, p.characterId);
    this.host.commitInventory(p);
    this.notify(p, `委托「${b.title}」已交付，奖励已进入平台钱包。`);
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
    for (const b of [...this.bounties.values()].sort((a, b) => b.createdAt - a.createdAt)) {
      const relevant = b.creatorCharId === mine || b.acceptorCharId === mine;
      if (b.status === 'open' || b.status === 'accepted') active.push(this.bountyView(b, p, now));
      if (b.creatorCharId === mine) my.push(this.bountyView(b, p, now));
      if (b.acceptorCharId === mine && (b.status === 'accepted' || b.status === 'completed')) accepted.push(this.bountyView(b, p, now));
      if (relevant && (b.status === 'completed' || b.status === 'cancelled' || b.status === 'expired') && history.length < 30)
        history.push(this.bountyView(b, p, now));
    }
    return { bounties: active.slice(0, 100), mine: my.slice(0, 40), accepted: accepted.slice(0, 20), history, wallet: this.walletView(mine), serverNow: now };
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
      this.payBounty(b, killer.characterId);
      this.killCooldowns.set(`${killer.characterId}:${victim.name.toLowerCase()}`, now + BOUNTY_KILL_COOLDOWN_MS);
      changed = true;
      const kp = this.host.playerByCharacter(killer.characterId);
      if (kp) this.notify(kp, `击杀悬赏「${b.title}」已完成，奖励已进入平台钱包。`);
    }
    if (changed) this.broadcast();
  }

  // ---- 联盟 ----

  private handleAlliance(p: Player, msg: Extract<PlatformClientMsg, { t: 'alliance' }>): boolean {
    switch (msg.op) {
      case 'create': return this.allianceCreate(p, msg.name, msg.tag, msg.motto ?? '');
      case 'join': return this.allianceJoin(p, msg.id);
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

  private allianceCreate(p: Player, rawName: string, rawTag: string, motto: string): boolean {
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
    const alliance: StoredAlliance = {
      id: this.nextIds.alliance++, name, tag, motto, leaderCharId: p.characterId, level: 1, funds: 0,
      createdAt: now,
      members: [{ characterId: p.characterId, name: p.name, level: p.level, role: 'leader', joinedAt: now, contributed: 0 }],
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
    alliance.members.push({ characterId: p.characterId, name: p.name, level: p.level, role: 'member', joinedAt: now, contributed: 0 });
    this.memberships.set(p.characterId, alliance.id);
    this.pushAllianceSystem(alliance, `${p.name} 加入了联盟。`, now);
    this.notify(p, `已加入联盟「${alliance.name}」。`);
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
        my = {
          id: myAlliance.id, name: myAlliance.name, tag: myAlliance.tag, level: myAlliance.level, motto: myAlliance.motto,
          leaderName: myAlliance.members.find(m => m.characterId === myAlliance.leaderCharId)?.name ?? '',
          funds: myAlliance.funds, cap: ALLIANCE_CAP_LEVEL1, role: me.role, members,
          chat: myAlliance.chat.slice(-80).map(c => ({ ...c })),
          wars: allWars.filter(w => w.attackerId === myAlliance.id || w.defenderId === myAlliance.id).slice(0, 20).map(w => this.warView(w)),
        };
      }
    }
    return {
      my,
      list: [...this.alliances.values()].map(summary).sort((a, b) => Number(b.atWar) - Number(a.atWar) || b.memberCount - a.memberCount || a.id - b.id),
      wars: allWars.slice(0, 30).map(w => this.warView(w)),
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