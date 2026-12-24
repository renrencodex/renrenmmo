import {
  ALLIANCE_MOTTO_MAX, ALLIANCE_NAME_MAX, ALLIANCE_TAG_MAX, BOUNTY_DESC_MAX, BOUNTY_TITLE_MAX, ITEMS,
  MARKET_MAX_PRICE, PLATFORM_ERRORS, enhanceName, marketSellerIncome, marketTotalCost,
} from '@mmo/shared';
import type {
  AllianceRole, AllianceState, AllianceWarView, Bag, BagSlots, BagStack, BountyKind, BountyState, BountyView, ItemId,
  MarketState, PlatformClientMsg, PlatformErrorReason, PlatformWalletView,
} from '@mmo/shared';
import type { Hud } from './hud';
import { itemIcon, itemNote, uiIcon, uiText } from './ui';

type PanelHud = Pick<Hud, 'onBeforePanelOpen' | 'hideItemTooltip' | 'closePanels' | 'setExternalPanel'>;
export type PlatformPage = 'bounty' | 'market' | 'alliance';
type BountyTab = 'board' | 'post' | 'accepted' | 'mine';
type MarketTab = 'browse' | 'sell' | 'mine' | 'supply';
type AllianceTab = 'home' | 'hall' | 'wars';

const PAGE_TABS: Record<PlatformPage, string> = { bounty: '悬赏', market: '市场', alliance: '联盟' };
const BOUNTY_TABS: Record<BountyTab, string> = { board: '悬赏大厅', post: '发布悬赏', accepted: '我的领取', mine: '我的发布' };
const MARKET_TABS: Record<MarketTab, string> = { browse: '逛市场', sell: '上架', mine: '我的交易', supply: '系统补给' };
const ALLIANCE_TABS: Record<AllianceTab, string> = { home: '我的联盟', hall: '联盟大厅', wars: '宣战' };
const ROLE_NAMES: Record<AllianceRole, string> = { leader: '盟主', officer: '副盟主', member: '成员' };

function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}

function button(text: string, action: () => void, cls = 'platform-btn'): HTMLButtonElement {
  const el = node('button', cls, text);
  el.type = 'button';
  el.onclick = action;
  return el;
}

function positiveInt(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function stackName(stack: BagStack): string {
  return enhanceName(ITEMS[stack.item].name, stack.enhance ?? 0);
}

function stackSummary(stack: BagStack): string {
  const extra = [
    stack.enhance ? `+${stack.enhance}` : '',
    stack.gem ? '已镶宝石' : '',
    stack.affixes?.length ? `${stack.affixes.length} 条符文` : '',
  ].filter(Boolean).join(' · ');
  const count = stack.count > 1 ? `×${stack.count}` : '';
  return `${ITEMS[stack.item].name}${count}${extra ? `（${extra}）` : ''}`;
}

function rewardLine(rewardGold: number, rewardItem?: BagStack): HTMLElement {
  const row = node('div', 'platform-reward');
  if (rewardGold > 0) {
    const gold = node('span', 'platform-reward-item');
    gold.append(itemIcon('gold'), document.createTextNode(`${rewardGold}`));
    row.append(gold);
  }
  if (rewardItem) {
    const item = node('span', 'platform-reward-item');
    item.append(itemIcon(rewardItem.item), document.createTextNode(stackSummary(rewardItem)));
    row.append(item);
  }
  if (!row.childElementCount) row.append(node('span', 'platform-muted', '无奖励'));
  return row;
}

function timeLeft(until: number, now: number): string {
  const left = until - now;
  if (left <= 0) return '已到期';
  const minutes = Math.ceil(left / 60000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function clockTime(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 冒险者平台：悬赏、玩家市场与联盟共用一个入口，旧周常悬赏仍从悬赏页进入。 */
export class PlatformPanel {
  private readonly dialog = node('dialog', 'game-panel story-dialog platform-panel');
  private readonly content = node('div', 'platform-content');
  private readonly nav = node('nav', 'platform-tabs');
  private readonly message = node('div', 'platform-message');
  private page: PlatformPage = 'market';
  private bountyTab: BountyTab = 'board';
  private marketTab: MarketTab = 'browse';
  private allianceTab: AllianceTab = 'home';
  private market: MarketState | null = null;
  private bounty: BountyState | null = null;
  private alliance: AllianceState | null = null;
  private messageTimer?: number;

  private bountyKind: BountyKind = 'collect';
  private bountyDraft = { title: '', description: '', targetName: '', item: '', required: '1', rewardGold: '', rewardItemIndex: '' };
  private sellDraft = { slot: null as number | null, count: '1', price: '' };
  private offerDrafts = new Map<string, string>();
  private allianceDraft = { name: '', tag: '', motto: '', donate: '', chat: '', target: '' };

  constructor(
    private readonly hud: PanelHud,
    private readonly send: (msg: PlatformClientMsg) => boolean,
    private readonly getBag: () => Bag | null,
    private readonly onOpenWeekly: () => void,
  ) {
    this.dialog.id = 'platform-panel';
    this.dialog.setAttribute('aria-labelledby', 'platform-title');
    const header = node('header', 'panel-header platform-header');
    const title = node('h2', 'panel-title', '冒险者平台');
    title.id = 'platform-title';
    const close = button('', () => this.close(), 'panel-close');
    close.ariaLabel = '关闭冒险者平台';
    close.append(uiIcon('close'));
    header.append(title, close);
    for (const key of Object.keys(PAGE_TABS) as PlatformPage[]) {
      const tab = button(PAGE_TABS[key], () => this.selectPage(key), 'platform-tab');
      tab.dataset.page = key;
      this.nav.append(tab);
    }
    this.message.setAttribute('role', 'status');
    this.dialog.append(header, this.nav, this.content, this.message);
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.close(); });
    this.dialog.addEventListener('keydown', event => event.stopPropagation());
    document.body.append(this.dialog);
  }

  get open(): boolean { return this.dialog.open; }

  show(page: PlatformPage = this.page): void {
    if (this.open) {
      this.selectPage(page);
      this.request({ t: 'platform', op: 'sync' });
      return;
    }
    this.hud.onBeforePanelOpen?.();
    this.hud.hideItemTooltip();
    this.hud.closePanels();
    this.page = page;
    this.message.textContent = '';
    this.message.classList.remove('error');
    this.content.scrollTop = 0;
    this.dialog.showModal();
    this.hud.setExternalPanel(true);
    this.syncTabs();
    this.render();
    this.request({ t: 'platform', op: 'sync' });
  }

  close(): void {
    if (!this.open) return;
    this.request({ t: 'platform', op: 'close' });
    this.dialog.close();
    this.hud.setExternalPanel(false);
  }

  dispose(): void {
    if (this.messageTimer !== undefined) window.clearTimeout(this.messageTimer);
    this.messageTimer = undefined;
    if (this.open) {
      this.request({ t: 'platform', op: 'close' });
      this.dialog.close();
    }
    this.dialog.remove();
  }

  setMarket(state: MarketState): void {
    this.market = state;
    if (this.open && this.page === 'market') this.render();
  }

  setBounty(state: BountyState): void {
    this.bounty = state;
    if (this.open && this.page === 'bounty') this.render();
  }

  setAlliance(state: AllianceState): void {
    this.alliance = state;
    if (this.open && this.page === 'alliance') this.render();
  }

  inventoryChanged(): void {
    if (!this.open) return;
    if ((this.page === 'market' && this.marketTab === 'sell') || (this.page === 'bounty' && this.bountyTab === 'post')) this.render();
  }

  error(reason: PlatformErrorReason): void {
    this.showMessage(PLATFORM_ERRORS[reason] ?? '操作没有成功。', true);
  }

  notice(text: string): void {
    this.showMessage(text, false);
  }

  private request(msg: PlatformClientMsg): boolean {
    if (this.send(msg)) return true;
    this.showMessage('连接已断开，请重新进入。', true);
    return false;
  }

  private showMessage(text: string, error: boolean): void {
    this.message.textContent = text;
    this.message.classList.toggle('error', error);
    if (this.messageTimer !== undefined) window.clearTimeout(this.messageTimer);
    this.messageTimer = window.setTimeout(() => {
      this.message.textContent = '';
      this.messageTimer = undefined;
    }, 4600);
  }

  private selectPage(page: PlatformPage): void {
    this.page = page;
    this.message.textContent = '';
    this.content.scrollTop = 0;
    this.syncTabs();
    this.render();
  }

  private syncTabs(): void {
    for (const b of this.nav.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-pressed', String(b.dataset.page === this.page));
    }
    this.dialog.dataset.page = this.page;
  }

  private selectBountyTab(tab: BountyTab): void {
    this.bountyTab = tab;
    this.content.scrollTop = 0;
    this.render();
  }

  private selectMarketTab(tab: MarketTab): void {
    this.marketTab = tab;
    this.content.scrollTop = 0;
    this.render();
  }

  private selectAllianceTab(tab: AllianceTab): void {
    this.allianceTab = tab;
    this.content.scrollTop = 0;
    this.render();
  }

  private captureFocus(): { key: string; start: number | null; end: number | null } | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement)) return null;
    const key = active.dataset.draft;
    if (!key || !this.content.contains(active)) return null;
    return {
      key,
      start: active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionStart : null,
      end: active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionEnd : null,
    };
  }

  private restoreFocus(saved: { key: string; start: number | null; end: number | null } | null): void {
    if (!saved) return;
    const el = this.content.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[data-draft="${saved.key}"]`);
    if (!el) return;
    el.focus();
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (saved.start !== null && saved.end !== null) el.setSelectionRange(saved.start, saved.end);
    }
  }

  private draftInput(key: string, value: string, onInput: (value: string) => void, placeholder: string, type = 'text'): HTMLInputElement {
    const el = node('input', 'platform-input');
    el.type = type;
    el.value = value;
    el.placeholder = placeholder;
    el.dataset.draft = key;
    if (type === 'number') el.min = '1';
    el.oninput = () => onInput(el.value);
    return el;
  }

  private draftArea(key: string, value: string, onInput: (value: string) => void, placeholder: string, maxLength: number): HTMLTextAreaElement {
    const el = node('textarea', 'platform-input platform-textarea');
    el.value = value;
    el.placeholder = placeholder;
    el.maxLength = maxLength;
    el.dataset.draft = key;
    el.oninput = () => onInput(el.value);
    return el;
  }

  private subTabs<T extends string>(defs: Record<T, string>, current: T, select: (tab: T) => void): HTMLElement {
    const nav = node('nav', 'platform-subtabs');
    for (const key of Object.keys(defs) as T[]) {
      const b = button(defs[key], () => select(key), 'platform-subtab');
      b.dataset.tab = key;
      b.setAttribute('aria-pressed', String(key === current));
      nav.append(b);
    }
    return nav;
  }

  private walletBar(wallet: PlatformWalletView | undefined): HTMLElement {
    const bar = node('section', 'platform-wallet');
    if (!wallet) {
      bar.append(node('span', 'platform-muted', '平台钱包载入中…'));
      return bar;
    }
    const main = node('div', 'platform-wallet-main');
    const title = node('span', 'platform-wallet-title', '平台钱包');
    const gold = node('span', 'platform-wallet-gold');
    gold.append(itemIcon('gold'), document.createTextNode(`${wallet.gold}`));
    main.append(title, gold);
    for (let i = 0; i < wallet.items.length; i++) {
      const stack = wallet.items[i]!;
      const chip = node('button', 'platform-wallet-item');
      chip.type = 'button';
      chip.title = '领取到背包';
      chip.append(itemIcon(stack.item), document.createTextNode(stackSummary(stack)));
      chip.onclick = () => this.request({ t: 'platform', op: 'claimItem', index: i });
      main.append(chip);
    }
    const actions = node('div', 'platform-wallet-actions');
    if (wallet.gold > 0 || wallet.items.length > 0) {
      actions.append(button('一键领取', () => this.request({ t: 'platform', op: 'claimAll' }), 'platform-btn small'));
    } else {
      actions.append(node('span', 'platform-muted', '暂无可领取'));
    }
    bar.append(main, actions);
    return bar;
  }

  private render(): void {
    const saved = this.captureFocus();
    const scroll = this.content.scrollTop;
    this.content.replaceChildren();
    if (this.page === 'market') this.renderMarket();
    else if (this.page === 'bounty') this.renderBounty();
    else this.renderAlliance();
    this.content.scrollTop = scroll;
    this.restoreFocus(saved);
  }

  // ───────────────────────────── 市场 ─────────────────────────────

  private renderMarket(): void {
    const state = this.market;
    const page = node('div', 'platform-page');
    page.append(this.walletBar(state?.wallet));
    page.append(this.subTabs(MARKET_TABS, this.marketTab, tab => this.selectMarketTab(tab)));
    const body = node('div', 'platform-body');
    if (!state) {
      body.append(node('p', 'platform-empty', '正在载入市场行情…'));
    } else {
      if (this.marketTab === 'browse') this.renderMarketBrowse(body, state);
      else if (this.marketTab === 'sell') this.renderMarketSell(body, state);
      else if (this.marketTab === 'mine') this.renderMarketMine(body, state);
      else this.renderMarketSupply(body, state);
    }
    page.append(body);
    this.content.append(page);
  }

  private renderMarketBrowse(body: HTMLElement, state: MarketState): void {
    const head = node('div', 'platform-section-head');
    const titles = node('div', 'platform-head-text');
    titles.append(node('h3', 'platform-heading', '玩家交易行'), node('p', 'platform-note', `卖家手续费 ${state.feePercent}% · 买家成交税 ${state.taxPercent}%。上架免费，标价可砍价，成交后货款进入卖家平台钱包。`));
    head.append(titles);
    body.append(head);
    if (!state.listings.length) {
      body.append(node('p', 'platform-empty', '交易行暂时没有玩家上架的商品，去「上架」挂出第一件吧。'));
      return;
    }
    const list = node('div', 'platform-list');
    for (const listing of state.listings) {
      const card = node('article', 'platform-card');
      const top = node('div', 'platform-card-top');
      const icon = node('span', 'platform-item-icon');
      icon.append(itemIcon(listing.stack.item));
      const info = node('div', 'platform-card-main');
      const title = node('div', 'platform-card-title');
      title.append(document.createTextNode(stackName(listing.stack)), node('span', 'platform-count', `×${listing.stack.count}`));
      if (listing.mine) title.append(node('span', 'platform-tag mine', '我的'));
      const meta = node('div', 'platform-card-meta');
      meta.append(document.createTextNode(`卖家 ${listing.sellerName} · 剩余 ${timeLeft(listing.expiresAt, state.serverNow)}`));
      info.append(title, meta);
      top.append(icon, info);
      const priceRow = node('div', 'platform-price-row');
      const price = node('span', 'platform-price');
      price.append(itemIcon('gold'), document.createTextNode(`${listing.price}`));
      const detail = node('span', 'platform-price-detail', `买家付 ${listing.buyerPays} · 卖家得 ${listing.sellerGets}`);
      priceRow.append(price, detail);
      const actions = node('div', 'platform-card-actions');
      if (listing.mine) {
        actions.append(node('span', 'platform-muted', '这是你上架的商品，可在「我的交易」里管理或下架。'));
      } else {
        actions.append(button('直接购买', () => this.request({ t: 'market', op: 'buy', id: listing.id }), 'platform-btn primary'));
        const offerRow = node('div', 'platform-inline');
        const key = `market-offer-${listing.id}`;
        const offerInput = this.draftInput(key, this.offerDrafts.get(key) ?? '', value => this.offerDrafts.set(key, value), '出价金币', 'number');
        offerRow.append(offerInput, button('出价', () => {
          const priceOffer = positiveInt(this.offerDrafts.get(key) ?? '');
          if (priceOffer === null || priceOffer > MARKET_MAX_PRICE) return this.showMessage('请输入有效金币数。', true);
          if (this.request({ t: 'market', op: 'offer', id: listing.id, price: priceOffer })) this.offerDrafts.delete(key);
        }, 'platform-btn'));
        actions.append(offerRow);
      }
      card.append(top, priceRow, actions);
      list.append(card);
    }
    body.append(list);
  }

  private renderMarketSell(body: HTMLElement, state: MarketState): void {
    body.append(node('h3', 'platform-heading', '上架物品'));
    body.append(node('p', 'platform-note', '从行囊选择要出售的物品，上架免费，物品先由平台托管；成交后扣除卖家手续费，货款进入平台钱包。上架 48 小时，可随时下架取回。'));
    const bag = this.getBag();
    const slots = bag?.slots ?? [];
    const owned = slots.map((stack, index) => ({ stack, index })).filter((entry): entry is { stack: BagStack; index: number } => entry.stack !== null && entry.stack !== undefined);
    if (this.sellDraft.slot !== null && !slots[this.sellDraft.slot]) this.sellDraft.slot = null;
    if (!owned.length) {
      body.append(node('p', 'platform-empty', '行囊里没有可以上架的东西。'));
      return;
    }
    const grid = node('div', 'platform-bag-grid');
    for (const { stack, index } of owned) {
      const b = node('button', `platform-bag-slot${this.sellDraft.slot === index ? ' selected' : ''}`);
      b.type = 'button';
      const selected = this.sellDraft.slot === index;
      b.setAttribute('aria-pressed', String(selected));
      b.append(itemIcon(stack.item));
      const label = node('span', 'platform-bag-label', stackName(stack));
      const count = node('span', 'platform-bag-count', `×${stack.count}`);
      b.append(label, count);
      b.onclick = () => {
        this.sellDraft.slot = index;
        this.sellDraft.count = '1';
        this.render();
      };
      grid.append(b);
    }
    body.append(grid);
    const chosen = this.sellDraft.slot !== null ? slots[this.sellDraft.slot] : null;
    if (!chosen || this.sellDraft.slot === null) {
      body.append(node('p', 'platform-muted', '先点选一件要出售的物品。'));
      return;
    }
    const form = node('div', 'platform-form');
    const row = node('div', 'platform-form-row');
    const countLabel = node('label', 'platform-field', '数量');
    const special = Boolean(chosen.gem || chosen.affixes?.length || (chosen.enhance ?? 0) > 0);
    const countInput = this.draftInput('market-sell-count', this.sellDraft.count, v => this.sellDraft.count = v, '数量', 'number');
    countInput.max = String(chosen.count);
    countInput.disabled = special || chosen.count <= 1;
    countLabel.append(countInput);
    const priceLabel = node('label', 'platform-field', '标价（金币）');
    const priceInput = this.draftInput('market-sell-price', this.sellDraft.price, v => this.sellDraft.price = v, '1 - 9999999', 'number');
    priceLabel.append(priceInput);
    row.append(countLabel, priceLabel);
    form.append(row);
    const priceValue = positiveInt(this.sellDraft.price);
    const preview = node('p', 'platform-note');
    if (priceValue !== null) {
      preview.textContent = `买家需付 ${marketTotalCost(priceValue)} 金币（含 ${state.taxPercent}% 成交税），你成交后到手 ${marketSellerIncome(priceValue)} 金币（扣 ${state.feePercent}% 手续费）。`;
    } else {
      preview.textContent = `成交税 ${state.taxPercent}% 由买家承担，手续费 ${state.feePercent}% 从卖家货款中扣除。`;
    }
    form.append(preview);
    const submit = button('上架出售', () => {
      if (this.sellDraft.slot === null) return;
      const count = special || chosen.count <= 1 ? (special ? chosen.count : 1) : positiveInt(this.sellDraft.count);
      const price = positiveInt(this.sellDraft.price);
      if (count === null || count < 1 || count > chosen.count) return this.showMessage('出售数量不合法。', true);
      if (price === null || price > MARKET_MAX_PRICE) return this.showMessage('标价需要在 1 到 9999999 金币之间。', true);
      if (this.request({ t: 'market', op: 'list', index: this.sellDraft.slot, count, price })) {
        this.sellDraft = { slot: null, count: '1', price: '' };
      }
    }, 'platform-btn primary');
    form.append(submit);
    body.append(form);
  }

  private renderMarketMine(body: HTMLElement, state: MarketState): void {
    body.append(node('h3', 'platform-heading', '我的上架'));
    if (!state.myListings.length) {
      body.append(node('p', 'platform-empty', '你还没有上架过商品。'));
    } else {
      const list = node('div', 'platform-list');
      for (const listing of state.myListings) {
        const card = node('article', 'platform-card');
        const top = node('div', 'platform-card-top');
        const icon = node('span', 'platform-item-icon');
        icon.append(itemIcon(listing.stack.item));
        const info = node('div', 'platform-card-main');
        const title = node('div', 'platform-card-title');
        title.append(document.createTextNode(stackName(listing.stack)), node('span', 'platform-count', `×${listing.stack.count}`));
        if (listing.active) title.append(node('span', 'platform-tag', '在售'));
        else if (listing.expiresAt <= state.serverNow) title.append(node('span', 'platform-tag muted', '已过期'));
        else title.append(node('span', 'platform-tag muted', '已成交 / 下架'));
        const meta = node('div', 'platform-card-meta');
        meta.textContent = `标价 ${listing.price} 金币 · 到手 ${listing.sellerGets} · ${listing.active ? `剩余 ${timeLeft(listing.expiresAt, state.serverNow)}` : '已结束'}`;
        info.append(title, meta);
        top.append(icon, info);
        const actions = node('div', 'platform-card-actions');
        if (listing.active) {
          actions.append(button('下架并取回', () => this.request({ t: 'market', op: 'cancel', id: listing.id }), 'platform-btn small'));
        } else if (listing.expiresAt <= state.serverNow) {
          actions.append(button('取回物品', () => this.request({ t: 'market', op: 'cancel', id: listing.id }), 'platform-btn small'));
        }
        card.append(top, actions);
        const offerBox = node('div', 'platform-offers');
        if (!listing.offers.length) {
          offerBox.append(node('span', 'platform-muted', '暂无进行中的出价。'));
        } else {
          for (const offer of listing.offers) {
            const row = node('div', 'platform-offer-row');
            const text = node('span', 'platform-offer-text', offer.by === 'buyer'
              ? `买家 ${offer.otherName} 出价 ${offer.price} 金币`
              : `你已还价 ${offer.price} 金币，等待买家回应`);
            row.append(text);
            if (listing.active && offer.by === 'buyer') {
              const ops = node('div', 'platform-inline');
              ops.append(
                button('接受', () => this.request({ t: 'market', op: 'offerAccept', id: offer.id }), 'platform-btn small primary'),
                button('拒绝', () => this.request({ t: 'market', op: 'offerDecline', id: offer.id }), 'platform-btn small'),
              );
              const key = `market-counter-${offer.id}`;
              const counterInput = this.draftInput(key, this.offerDrafts.get(key) ?? '', v => this.offerDrafts.set(key, v), '还价', 'number');
              ops.append(counterInput, button('还价', () => {
                const price = positiveInt(this.offerDrafts.get(key) ?? '');
                if (price === null || price > MARKET_MAX_PRICE) return this.showMessage('请输入有效还价。', true);
                if (this.request({ t: 'market', op: 'offerCounter', id: offer.id, price })) this.offerDrafts.delete(key);
              }, 'platform-btn small'));
              row.append(ops);
            }
            offerBox.append(row);
          }
        }
        card.append(offerBox);
        list.append(card);
      }
      body.append(list);
    }

    body.append(node('h3', 'platform-heading', '我的砍价'));
    if (!state.offers.length) {
      body.append(node('p', 'platform-empty', '你没有进行中的出价。'));
      return;
    }
    const list = node('div', 'platform-list');
    for (const offer of state.offers) {
      const card = node('article', 'platform-card compact');
      const top = node('div', 'platform-card-top');
      const icon = node('span', 'platform-item-icon');
      icon.append(itemIcon(offer.item));
      const info = node('div', 'platform-card-main');
      const title = node('div', 'platform-card-title');
      title.append(document.createTextNode(`${ITEMS[offer.item].name} ×${offer.count}`), node('span', `platform-tag ${offer.by === 'seller' ? 'primary' : ''}`, offer.by === 'seller' ? '卖家还价' : '已出价'));
      const meta = node('div', 'platform-card-meta', `卖家 ${offer.otherName} · ${offer.by === 'seller' ? `还价 ${offer.price} 金币` : `等待卖家回应，出价 ${offer.price} 金币`}`);
      info.append(title, meta);
      top.append(icon, info);
      const actions = node('div', 'platform-card-actions');
      if (offer.by === 'seller') {
        actions.append(
          button('接受还价', () => this.request({ t: 'market', op: 'offerAccept', id: offer.id }), 'platform-btn small primary'),
          button('拒绝', () => this.request({ t: 'market', op: 'offerDecline', id: offer.id }), 'platform-btn small'),
        );
        const key = `market-recounter-${offer.id}`;
        const input = this.draftInput(key, this.offerDrafts.get(key) ?? '', v => this.offerDrafts.set(key, v), '继续砍价', 'number');
        actions.append(input, button('再出价', () => {
          const price = positiveInt(this.offerDrafts.get(key) ?? '');
          if (price === null || price > MARKET_MAX_PRICE) return this.showMessage('请输入有效出价。', true);
          if (this.request({ t: 'market', op: 'offerCounter', id: offer.id, price })) this.offerDrafts.delete(key);
        }, 'platform-btn small'));
      } else {
        actions.append(button('撤回出价', () => this.request({ t: 'market', op: 'offerDecline', id: offer.id }), 'platform-btn small'));
      }
      card.append(top, actions);
      list.append(card);
    }
    body.append(list);
  }

  private renderMarketSupply(body: HTMLElement, state: MarketState): void {
    body.append(node('h3', 'platform-heading', '系统补给'));
    body.append(node('p', 'platform-note', '保留基础补给，固定价格，直接向系统购买，不参与玩家砍价与手续费。'));
    const grid = node('div', 'platform-supply-grid');
    for (const good of state.systemGoods) {
      const card = node('article', 'platform-card supply');
      const top = node('div', 'platform-card-top');
      const icon = node('span', 'platform-item-icon');
      icon.append(itemIcon(good.id));
      const info = node('div', 'platform-card-main');
      info.append(node('div', 'platform-card-title', ITEMS[good.id].name), node('div', 'platform-card-meta', itemNote(good.id)));
      top.append(icon, info);
      const actions = node('div', 'platform-card-actions');
      const price = node('span', 'platform-price');
      price.append(itemIcon('gold'), document.createTextNode(`${good.price}`));
      actions.append(price,
        button('买 1', () => this.request({ t: 'market', op: 'buySystem', item: good.id, count: 1 }), 'platform-btn small primary'),
        button('买 5', () => this.request({ t: 'market', op: 'buySystem', item: good.id, count: 5 }), 'platform-btn small'),
      );
      card.append(top, actions);
      grid.append(card);
    }
    body.append(grid);
  }

  // ───────────────────────────── 悬赏 ─────────────────────────────

  private renderBounty(): void {
    const state = this.bounty;
    const page = node('div', 'platform-page');
    page.append(this.walletBar(state?.wallet));
    page.append(this.subTabs(BOUNTY_TABS, this.bountyTab, tab => this.selectBountyTab(tab)));
    const body = node('div', 'platform-body');
    if (!state) {
      body.append(node('p', 'platform-empty', '正在载入悬赏合约…'));
    } else if (this.bountyTab === 'board') this.renderBountyBoard(body, state);
    else if (this.bountyTab === 'post') this.renderBountyPost(body, state);
    else if (this.bountyTab === 'accepted') this.renderBountyAccepted(body, state);
    else this.renderBountyMine(body, state);
    page.append(body);
    this.content.append(page);
  }

  private bountyCard(b: BountyView, now: number, mode: 'board' | 'accepted' | 'mine'): HTMLElement {
    const card = node('article', 'platform-card');
    const top = node('div', 'platform-card-top');
    const icon = node('span', 'platform-item-icon');
    icon.append(b.kind === 'kill' ? uiText('platform-glyph', '杀') : itemIcon(b.item ?? 'gold'));
    const info = node('div', 'platform-card-main');
    const title = node('div', 'platform-card-title');
    title.append(document.createTextNode(b.title), node('span', `platform-tag ${b.kind === 'kill' ? 'danger' : ''}`, b.kind === 'kill' ? '击杀悬赏' : '材料委托'));
    if (b.mine) title.append(node('span', 'platform-tag mine', '我的'));
    if (b.status === 'completed') title.append(node('span', 'platform-tag good', '已完成'));
    if (b.status === 'cancelled') title.append(node('span', 'platform-tag muted', '已取消'));
    if (b.status === 'expired') title.append(node('span', 'platform-tag muted', '已过期'));
    if (b.status === 'accepted') title.append(node('span', 'platform-tag primary', '进行中'));
    const meta = node('div', 'platform-card-meta');
    const who = mode === 'mine' ? `发布者 ${b.creatorName}` : mode === 'accepted' ? `发布者 ${b.creatorName}` : `发布者 ${b.creatorName}`;
    meta.textContent = `${who} · ${timeLeft(b.expiresAt, now)}`;
    info.append(title, meta);
    top.append(icon, info);
    card.append(top);
    const goal = node('div', 'platform-goal');
    if (b.kind === 'kill') goal.append(uiText('platform-goal-text', `目标：在野外击败玩家「${b.targetName ?? '未知'}」`));
    else goal.append(uiText('platform-goal-text', `需要：${ITEMS[b.item ?? 'gold'].name} ×${b.required ?? 1}`));
    if (b.description) goal.append(uiText('platform-goal-desc', b.description));
    goal.append(rewardLine(b.rewardGold, b.rewardItem));
    if (b.acceptorName) goal.append(uiText('platform-card-meta', `接取者：${b.acceptorName}${b.completedBy ? ` · 完成者 ${b.completedBy}` : ''}`));
    card.append(goal);
    const actions = node('div', 'platform-card-actions');
    if (mode === 'board') {
      if (b.mine) actions.append(node('span', 'platform-muted', '这是你发布的悬赏。'));
      else if (b.acceptedByMe) {
        if (b.kind === 'collect' && b.canSubmit) actions.append(button('交付物品', () => this.request({ t: 'bounty', op: 'submit', id: b.id }), 'platform-btn primary'));
        else if (b.kind === 'kill') actions.append(node('span', 'platform-muted', '已经接取，在野外击杀目标后自动结算。'));
        else actions.append(node('span', 'platform-muted', '背包材料不够，备齐后再来交付。'));
      } else if (b.canAccept) {
        actions.append(button('接取悬赏', () => this.request({ t: 'bounty', op: 'accept', id: b.id }), 'platform-btn primary'));
      } else if (b.status === 'open') {
        actions.append(node('span', 'platform-muted', '当前不可接取（同队、同联盟、冷却或数量已达上限）。'));
      }
    } else if (mode === 'accepted' && b.status === 'accepted') {
      if (b.kind === 'collect') {
        if (b.canSubmit) actions.append(button('交付物品', () => this.request({ t: 'bounty', op: 'submit', id: b.id }), 'platform-btn primary'));
        else actions.append(node('span', 'platform-muted', '背包里还没有备齐委托材料。'));
      } else {
        actions.append(node('span', 'platform-muted', '目标必须在主城外野外被实际击败；击杀后奖励会进入平台钱包。'));
      }
      if (b.canAbandon) actions.append(button('放弃领取', () => this.request({ t: 'bounty', op: 'abandon', id: b.id }), 'platform-btn small'));
    } else if (mode === 'mine') {
      if (b.canCancel) actions.append(button('取消并退回奖励', () => this.request({ t: 'bounty', op: 'cancel', id: b.id }), 'platform-btn small'));
      else if (b.status === 'accepted') actions.append(node('span', 'platform-muted', `已被 ${b.acceptorName ?? '其他玩家'} 接取，等待完成。`));
      else if (b.status === 'cancelled' || b.status === 'expired') actions.append(node('span', 'platform-muted', '冻结的奖励已退回平台钱包。'));
      else if (b.status === 'completed') actions.append(node('span', 'platform-muted', '悬赏已完成，奖励已支付给完成者。'));
    }
    card.append(actions);
    return card;
  }

  private renderBountyBoard(body: HTMLElement, state: BountyState): void {
    const banner = node('section', 'platform-weekly-banner');
    const text = node('div', 'platform-head-text');
    text.append(node('h3', 'platform-heading', '周常悬赏 · 合约板'), node('p', 'platform-note', '旧周常悬赏已并入冒险者平台，每周目标、奖励与积分进度在同一个入口查看。'));
    banner.append(text, button('打开周常悬赏', () => this.onOpenWeekly(), 'platform-btn small'));
    body.append(banner);
    const head = node('div', 'platform-section-head');
    head.append(node('h3', 'platform-heading', '悬赏大厅'), node('span', 'platform-muted', `${state.bounties.length} 条进行中`));
    body.append(head);
    if (!state.bounties.length) {
      body.append(node('p', 'platform-empty', '大厅里暂时没有进行中的悬赏，去「发布悬赏」发一条吧。'));
      return;
    }
    const list = node('div', 'platform-list');
    for (const b of state.bounties) list.append(this.bountyCard(b, state.serverNow, 'board'));
    body.append(list);
  }

  private eligibleCollectStacks(slots: BagSlots): { item: ItemId; label: string }[] {
    const counts = new Map<string, number>();
    for (const stack of slots) {
      if (stack && stack.item !== 'gold') counts.set(stack.item, (counts.get(stack.item) ?? 0) + 1);
    }
    const seen = new Set<string>();
    const options: { item: ItemId; label: string }[] = [];
    for (const stack of slots) {
      if (!stack || stack.item === 'gold' || ITEMS[stack.item].runeDrop || seen.has(stack.item)) continue;
      // 装备委托按同名物品校验，同名只有一件时才允许选择，避免扣错强化或词条。
      if (ITEMS[stack.item].slot && counts.get(stack.item) !== 1) continue;
      seen.add(stack.item);
      options.push({ item: stack.item, label: stackSummary(stack) });
    }
    return options;
  }

  private renderBountyPost(body: HTMLElement, state: BountyState): void {
    body.append(node('h3', 'platform-heading', '发布悬赏'));
    body.append(node('p', 'platform-note', '发布时立即冻结金币与可选奖励物品，完成或过期会结算给完成者或退回平台钱包。发布者不能接取自己的悬赏。'));
    const kinds = node('div', 'platform-segmented');
    kinds.append(
      button('材料 / 装备委托', () => { this.bountyKind = 'collect'; this.render(); }, `platform-seg${this.bountyKind === 'collect' ? ' active' : ''}`),
      button('击杀玩家', () => { this.bountyKind = 'kill'; this.render(); }, `platform-seg${this.bountyKind === 'kill' ? ' active' : ''}`),
    );
    body.append(kinds);
    const form = node('div', 'platform-form');
    const titleField = node('label', 'platform-field', '标题');
    titleField.append(this.draftInput('bounty-title', this.bountyDraft.title, v => this.bountyDraft.title = v, `不超过 ${BOUNTY_TITLE_MAX} 字`));
    form.append(titleField);
    const descField = node('label', 'platform-field', '说明（可选）');
    descField.append(this.draftArea('bounty-desc', this.bountyDraft.description, v => this.bountyDraft.description = v, `不超过 ${BOUNTY_DESC_MAX} 字`, BOUNTY_DESC_MAX));
    form.append(descField);

    const bag = this.getBag();
    const slots = bag?.slots ?? [];
    if (this.bountyKind === 'kill') {
      const targetField = node('label', 'platform-field', '目标玩家名');
      targetField.append(this.draftInput('bounty-target', this.bountyDraft.targetName, v => this.bountyDraft.targetName = v, '输入目标角色名'));
      form.append(targetField);
      const hint = node('p', 'platform-note', '目标必须在主城外野外被玩家实际击败才结算；安全区、单挑与同联盟互殴不计入。同一对玩家 6 小时内不能重复完成击杀悬赏。');
      form.append(hint);
    } else {
      const options = this.eligibleCollectStacks(slots);
      if (!this.bountyDraft.item || !options.some(o => o.item === this.bountyDraft.item)) this.bountyDraft.item = options[0]?.item ?? '';
      const itemField = node('label', 'platform-field', '委托物品');
      const select = node('select', 'platform-input');
      select.dataset.draft = 'bounty-item';
      if (!options.length) {
        const opt = node('option', '', '行囊里没有可委托的物品');
        opt.value = '';
        select.append(opt);
        select.disabled = true;
      } else {
        for (const opt of options) {
          const option = node('option', '', opt.label);
          option.value = opt.item;
          option.selected = opt.item === this.bountyDraft.item;
          select.append(option);
        }
      }
      select.onchange = () => { this.bountyDraft.item = select.value; };
      itemField.append(select);
      const reqField = node('label', 'platform-field', '需求数量');
      reqField.append(this.draftInput('bounty-required', this.bountyDraft.required, v => this.bountyDraft.required = v, '1', 'number'));
      const row = node('div', 'platform-form-row');
      row.append(itemField, reqField);
      form.append(row);
      if (!options.length) form.append(node('p', 'platform-empty', '背包里没有可委托的物品，先去冒险或购买材料。'));
    }

    const rewardRow = node('div', 'platform-form-row');
    const goldField = node('label', 'platform-field', '悬赏金币（可填 0）');
    goldField.append(this.draftInput('bounty-gold', this.bountyDraft.rewardGold, v => this.bountyDraft.rewardGold = v, '0', 'number'));
    const itemField = node('label', 'platform-field', '附加奖励物品（可选）');
    const rewardSelect = node('select', 'platform-input');
    rewardSelect.dataset.draft = 'bounty-reward-item';
    const none = node('option', '', '不附加物品');
    none.value = '';
    rewardSelect.append(none);
    slots.forEach((stack, index) => {
      if (!stack || stack.item === 'gold' || ITEMS[stack.item].runeDrop) return;
      const option = node('option', '', `第 ${index + 1} 格 · ${stackSummary(stack)}`);
      option.value = String(index);
      option.selected = String(index) === this.bountyDraft.rewardItemIndex;
      rewardSelect.append(option);
    });
    rewardSelect.onchange = () => { this.bountyDraft.rewardItemIndex = rewardSelect.value; };
    itemField.append(rewardSelect);
    rewardRow.append(goldField, itemField);
    form.append(rewardRow);
    form.append(node('p', 'platform-note', `悬赏有效期 72 小时；每位冒险者最多同时进行 5 条悬赏。当前平台钱包可用金币：${state.wallet.gold}（背包内金币可查看角色状态）。`));

    const submit = button('发布悬赏', () => {
      const title = this.bountyDraft.title.trim();
      if (!title || Array.from(title).length > BOUNTY_TITLE_MAX) return this.showMessage(`标题需要 1-${BOUNTY_TITLE_MAX} 字。`, true);
      const description = this.bountyDraft.description.trim();
      if (Array.from(description).length > BOUNTY_DESC_MAX) return this.showMessage('说明内容过长。', true);
      const rewardGold = this.bountyDraft.rewardGold.trim() === '' ? 0 : positiveInt(this.bountyDraft.rewardGold);
      if (rewardGold === null) return this.showMessage('悬赏金币需要是 0 或正整数。', true);
      const rewardItemIndex = this.bountyDraft.rewardItemIndex === '' ? undefined : Number(this.bountyDraft.rewardItemIndex);
      if (rewardItemIndex !== undefined && (!Number.isSafeInteger(rewardItemIndex) || !slots[rewardItemIndex])) return this.showMessage('附加奖励物品不在背包里。', true);
      if (this.bountyKind === 'kill') {
        const targetName = this.bountyDraft.targetName.trim();
        if (!targetName) return this.showMessage('请填写要击杀的玩家名。', true);
        if (this.request({ t: 'bounty', op: 'create', kind: 'kill', title, description, targetName, rewardGold, ...(rewardItemIndex !== undefined ? { rewardItemIndex } : {}) })) {
          this.bountyDraft = { title: '', description: '', targetName: '', item: '', required: '1', rewardGold: '', rewardItemIndex: '' };
          this.bountyTab = 'mine';
        }
      } else {
        const item = this.bountyDraft.item as ItemId;
        if (!item || !ITEMS[item]) return this.showMessage('请选择要委托的物品。', true);
        const required = positiveInt(this.bountyDraft.required);
        if (required === null) return this.showMessage('需求数量需要是正整数。', true);
        if (this.request({ t: 'bounty', op: 'create', kind: 'collect', title, description, item, required, rewardGold, ...(rewardItemIndex !== undefined ? { rewardItemIndex } : {}) })) {
          this.bountyDraft = { title: '', description: '', targetName: '', item: '', required: '1', rewardGold: '', rewardItemIndex: '' };
          this.bountyTab = 'mine';
        }
      }
      this.render();
    }, 'platform-btn primary');
    form.append(submit);
    body.append(form);
  }

  private renderBountyAccepted(body: HTMLElement, state: BountyState): void {
    body.append(node('h3', 'platform-heading', '我接取的悬赏'));
    body.append(node('p', 'platform-note', '材料委托需要备齐物品后手动交付；击杀悬赏会在野外实际击败目标时自动结算到平台钱包。'));
    if (!state.accepted.length) {
      body.append(node('p', 'platform-empty', '还没有接取悬赏。到「悬赏大厅」看看有没有合适的委托。'));
      return;
    }
    const list = node('div', 'platform-list');
    for (const b of state.accepted) list.append(this.bountyCard(b, state.serverNow, 'accepted'));
    body.append(list);
  }

  private renderBountyMine(body: HTMLElement, state: BountyState): void {
    body.append(node('h3', 'platform-heading', '我发布的悬赏'));
    const seen = new Set<number>();
    const rows = [...state.mine, ...state.history.filter(b => !state.mine.some(m => m.id === b.id))];
    if (!rows.length) {
      body.append(node('p', 'platform-empty', '你还没有发布过悬赏。'));
      return;
    }
    const list = node('div', 'platform-list');
    for (const b of rows) {
      if (seen.has(b.id)) continue;
      seen.add(b.id);
      list.append(this.bountyCard(b, state.serverNow, 'mine'));
    }
    body.append(list);
  }

  // ───────────────────────────── 联盟 ─────────────────────────────

  private renderAlliance(): void {
    const state = this.alliance;
    const page = node('div', 'platform-page');
    page.append(this.subTabs(ALLIANCE_TABS, this.allianceTab, tab => this.selectAllianceTab(tab)));
    const body = node('div', 'platform-body');
    if (!state) {
      body.append(node('p', 'platform-empty', '正在载入联盟信息…'));
    } else if (this.allianceTab === 'home') this.renderAllianceHome(body, state);
    else if (this.allianceTab === 'hall') this.renderAllianceHall(body, state);
    else this.renderAllianceWars(body, state);
    page.append(body);
    this.content.append(page);
  }

  private allianceCreateForm(state: AllianceState): HTMLElement {
    const costs = state.costs;
    const card = node('section', 'platform-card alliance-create');
    card.append(node('h3', 'platform-heading', '创建联盟'));
    card.append(node('p', 'platform-note', `角色达到 ${costs.minLevel} 级并支付 ${costs.create} 金币即可创建 1 级联盟，1 级最多 ${costs.cap} 人。名称和简称都不能与其他联盟重复。`));
    const row = node('div', 'platform-form-row');
    const nameField = node('label', 'platform-field', `联盟名称（2-${ALLIANCE_NAME_MAX} 字）`);
    nameField.append(this.draftInput('alliance-name', this.allianceDraft.name, v => this.allianceDraft.name = v, '例如：长夜守望'));
    const tagField = node('label', 'platform-field', `简称（1-${ALLIANCE_TAG_MAX} 字）`);
    tagField.append(this.draftInput('alliance-tag', this.allianceDraft.tag, v => this.allianceDraft.tag = v, '例如：长夜'));
    row.append(nameField, tagField);
    const mottoField = node('label', 'platform-field', `宣言（可选，${ALLIANCE_MOTTO_MAX} 字内）`);
    mottoField.append(this.draftInput('alliance-motto', this.allianceDraft.motto, v => this.allianceDraft.motto = v, '一句联盟宣言'));
    card.append(row, mottoField);
    card.append(button(`创建联盟（${costs.create} 金币）`, () => {
      const name = this.allianceDraft.name.trim();
      const tag = this.allianceDraft.tag.trim();
      if (!name || !tag) return this.showMessage('请填写联盟名称与简称。', true);
      const motto = this.allianceDraft.motto.trim();
      if (this.request({ t: 'alliance', op: 'create', name, tag, ...(motto ? { motto } : {}) })) {
        this.allianceDraft.name = ''; this.allianceDraft.tag = ''; this.allianceDraft.motto = '';
      }
      this.render();
    }, 'platform-btn primary'));
    return card;
  }

  private renderAllianceHome(body: HTMLElement, state: AllianceState): void {
    const my = state.my;
    if (!my) {
      body.append(this.allianceCreateForm(state));
      body.append(node('p', 'platform-empty', '还没有加入联盟？也可以在「联盟大厅」直接申请加入已有联盟。'));
      return;
    }
    const card = node('section', 'platform-card alliance-overview');
    const top = node('div', 'platform-card-top');
    const badge = node('span', 'platform-alliance-badge', my.tag);
    const info = node('div', 'platform-card-main');
    const title = node('div', 'platform-card-title');
    title.append(document.createTextNode(my.name), node('span', 'platform-tag', `1 级联盟`), node('span', 'platform-tag primary', ROLE_NAMES[my.role]));
    const meta = node('div', 'platform-card-meta', `盟主 ${my.leaderName} · 成员 ${my.members.length}/${my.cap} · 盟库 ${my.funds} 金币`);
    info.append(title, meta, ...(my.motto ? [node('div', 'platform-goal-desc', my.motto)] : []));
    top.append(badge, info);
    card.append(top);

    const donateRow = node('div', 'platform-inline');
    const donateInput = this.draftInput('alliance-donate', this.allianceDraft.donate, v => this.allianceDraft.donate = v, '捐赠金币', 'number');
    donateRow.append(donateInput, button('捐赠', () => {
      const amount = positiveInt(this.allianceDraft.donate);
      if (amount === null) return this.showMessage('请输入有效捐赠金币数。', true);
      if (this.request({ t: 'alliance', op: 'donate', amount })) this.allianceDraft.donate = '';
      this.render();
    }, 'platform-btn primary'));
    donateRow.append(button('捐 100', () => this.request({ t: 'alliance', op: 'donate', amount: 100 }), 'platform-btn small'));
    card.append(donateRow);
    card.append(node('p', 'platform-note', `联盟资金用于宣战（每次 ${state.costs.war} 金币）与后续升级。成员之间不能互相攻击，也不能领取针对盟友的击杀悬赏。`));

    const ops = node('div', 'platform-card-actions');
    if (my.role === 'leader') {
      ops.append(button('解散联盟', () => {
        if (typeof window.confirm === 'function' && !window.confirm(`确定解散联盟「${my.name}」吗？`)) return;
        this.request({ t: 'alliance', op: 'disband' });
      }, 'platform-btn small danger'));
    } else {
      ops.append(button('退出联盟', () => this.request({ t: 'alliance', op: 'leave' }), 'platform-btn small danger'));
    }
    card.append(ops);

    const members = node('section', 'platform-alliance-section');
    members.append(node('h3', 'platform-heading', '成员'));
    const mlist = node('div', 'platform-member-list');
    for (const m of my.members) {
      const row = node('div', 'platform-member-row');
      const name = node('div', 'platform-member-name');
      const dot = node('span', `platform-online${m.online ? ' on' : ''}`);
      name.append(dot, document.createTextNode(`${m.name} · Lv.${m.level}`), node('span', 'platform-tag muted', ROLE_NAMES[m.role]));
      const stat = node('span', 'platform-muted', `贡献 ${m.contributed}`);
      row.append(name, stat);
      const mops = node('div', 'platform-inline');
      if (my.role === 'leader' && m.role !== 'leader') {
        mops.append(button(m.role === 'member' ? '任命副盟主' : '降为成员', () => {
          this.request({ t: 'alliance', op: 'appoint', characterId: m.characterId, role: m.role === 'member' ? 'officer' : 'member' });
        }, 'platform-btn small'));
      }
      if ((my.role === 'leader' || my.role === 'officer') && m.role !== 'leader' && m.role !== 'officer') {
        mops.append(button('请离', () => this.request({ t: 'alliance', op: 'kick', characterId: m.characterId }), 'platform-btn small danger'));
      }
      if (mops.childElementCount) row.append(mops);
      mlist.append(row);
    }
    members.append(mlist);
    body.append(card, members);

    const chat = node('section', 'platform-alliance-section platform-alliance-chat');
    chat.append(node('h3', 'platform-heading', '联盟频道'));
    const log = node('div', 'platform-chat-log');
    if (!my.chat.length) log.append(node('span', 'platform-muted', '还没有消息，和盟友打个招呼吧。'));
    for (const msg of my.chat) {
      const line = node('div', `platform-chat-line${msg.characterId === 0 ? ' system' : ''}`);
      line.append(node('span', 'platform-chat-time', clockTime(msg.at)), node('span', 'platform-chat-name', msg.characterId === 0 ? '系统' : msg.name), node('span', 'platform-chat-text', msg.text));
      log.append(line);
    }
    chat.append(log);
    const chatRow = node('div', 'platform-inline platform-chat-form');
    const chatInput = this.draftInput('alliance-chat', this.allianceDraft.chat, v => this.allianceDraft.chat = v, '输入联盟消息');
    const sendChat = (): void => {
      const text = this.allianceDraft.chat.trim();
      if (!text) return;
      if (this.request({ t: 'alliance', op: 'chat', text })) this.allianceDraft.chat = '';
      this.render();
    };
    chatInput.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); sendChat(); } };
    chatRow.append(chatInput, button('发送', sendChat, 'platform-btn primary'));
    chat.append(chatRow);
    body.append(chat);
  }

  private renderAllianceHall(body: HTMLElement, state: AllianceState): void {
    if (!state.my) body.append(this.allianceCreateForm(state));
    else body.append(node('p', 'platform-note', `你已在「${state.my.name}」中；退出或解散后才能加入其他联盟。`));
    const head = node('div', 'platform-section-head');
    head.append(node('h3', 'platform-heading', '联盟大厅'), node('span', 'platform-muted', `${state.list.length} 个联盟`));
    body.append(head);
    if (!state.list.length) {
      body.append(node('p', 'platform-empty', '还没有联盟，创建第一个吧。'));
      return;
    }
    const list = node('div', 'platform-list');
    for (const a of state.list) {
      const card = node('article', `platform-card${state.my?.id === a.id ? ' mine' : ''}`);
      const top = node('div', 'platform-card-top');
      const badge = node('span', 'platform-alliance-badge', a.tag);
      const info = node('div', 'platform-card-main');
      const title = node('div', 'platform-card-title');
      title.append(document.createTextNode(a.name), node('span', 'platform-tag', `${a.level} 级`));
      if (a.atWar) title.append(node('span', 'platform-tag danger', '宣战中'));
      if (state.my?.id === a.id) title.append(node('span', 'platform-tag mine', '我的联盟'));
      const meta = node('div', 'platform-card-meta', `盟主 ${a.leaderName} · 成员 ${a.memberCount}/${a.cap} · 盟库 ${a.funds} 金币`);
      info.append(title, meta);
      if (a.motto) info.append(node('div', 'platform-goal-desc', a.motto));
      top.append(badge, info);
      const actions = node('div', 'platform-card-actions');
      if (!state.my) {
        actions.append(button('加入联盟', () => this.request({ t: 'alliance', op: 'join', id: a.id }), 'platform-btn primary'));
        if (a.memberCount >= a.cap) actions.append(node('span', 'platform-muted', '人数已满'));
      }
      card.append(top, actions);
      list.append(card);
    }
    body.append(list);
  }

  private warCard(w: AllianceWarView, now: number, myId?: number): HTMLElement {
    const card = node('article', `platform-card war${!w.ended && (myId === w.attackerId || myId === w.defenderId) ? ' mine' : ''}`);
    const title = node('div', 'platform-card-title');
    title.append(document.createTextNode(`${w.attackerName} [${w.attackerTag}]  VS  ${w.defenderName} [${w.defenderTag}]`));
    const status = w.ended ? (w.winner === 'draw' ? '平局' : w.winner === 'attacker' ? `${w.attackerName} 胜` : `${w.defenderName} 胜`) : `进行中 · 剩余 ${timeLeft(w.endsAt, now)}`;
    title.append(node('span', `platform-tag ${w.ended ? 'muted' : 'danger'}`, status));
    const score = node('div', 'platform-war-score');
    score.append(
      node('span', 'platform-war-side', w.attackerName),
      node('strong', 'platform-war-numbers', `${w.attackerScore} : ${w.defenderScore}`),
      node('span', 'platform-war-side', w.defenderName),
    );
    const meta = node('div', 'platform-card-meta', `奖池 ${w.pot} 金币 · 野外击杀敌方联盟成员获得 1 点战功，24 小时后战功高者获得奖池${w.ended ? '' : '；平局退回进攻方'}`);
    card.append(title, score, meta);
    return card;
  }

  private renderAllianceWars(body: HTMLElement, state: AllianceState): void {
    const my = state.my;
    if (my && (my.role === 'leader' || my.role === 'officer')) {
      const card = node('section', 'platform-card alliance-war-declare');
      card.append(node('h3', 'platform-heading', '发起宣战'));
      card.append(node('p', 'platform-note', `从联盟资金扣除 ${state.costs.war} 金币进入奖池，持续 24 小时。宣战期间双方联盟成员在安全区外可以互相攻击并累计战功，进攻方战功更高则取走奖池，平局退回进攻方。当前盟库 ${my.funds} 金币。`));
      const targets = state.list.filter(a => a.id !== my.id);
      const row = node('div', 'platform-inline');
      const select = node('select', 'platform-input');
      select.dataset.draft = 'alliance-war-target';
      if (!targets.length) {
        const opt = node('option', '', '暂无其他联盟可以宣战');
        opt.value = '';
        select.append(opt);
        select.disabled = true;
      } else {
        if (!this.allianceDraft.target || !targets.some(t => String(t.id) === this.allianceDraft.target)) this.allianceDraft.target = String(targets[0]!.id);
        for (const target of targets) {
          const opt = node('option', '', `${target.name} [${target.tag}] · ${target.memberCount}/${target.cap} 人`);
          opt.value = String(target.id);
          opt.selected = String(target.id) === this.allianceDraft.target;
          select.append(opt);
        }
      }
      select.onchange = () => { this.allianceDraft.target = select.value; };
      const declare = button(`宣战（${state.costs.war} 金币）`, () => {
        const targetId = Number(this.allianceDraft.target);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) return this.showMessage('请选择宣战目标。', true);
        this.request({ t: 'alliance', op: 'war', targetId });
      }, 'platform-btn primary');
      declare.disabled = !targets.length || my.funds < state.costs.war;
      row.append(select, declare);
      card.append(row);
      if (!targets.length) card.append(node('p', 'platform-empty', '目前没有其他联盟可以宣战。'));
      else if (my.funds < state.costs.war) card.append(node('p', 'platform-note', `盟库还差 ${state.costs.war - my.funds} 金币，先回「我的联盟」捐赠。`));
      body.append(card);
    } else if (my) {
      body.append(node('p', 'platform-note', '只有盟主或副盟主可以发起宣战，普通成员可以查看战况并参加野外战斗。'));
    } else {
      body.append(node('p', 'platform-note', '还没有加入联盟，加入后可以参与联盟宣战。'));
    }
    const head = node('div', 'platform-section-head');
    head.append(node('h3', 'platform-heading', '宣战记录'));
    body.append(head);
    if (!state.wars.length) {
      body.append(node('p', 'platform-empty', '还没有联盟宣战记录。'));
      return;
    }
    const list = node('div', 'platform-list');
    const sorted = [...state.wars].sort((a, b) => Number(a.ended) - Number(b.ended) || b.startedAt - a.startedAt);
    for (const w of sorted) list.append(this.warCard(w, state.serverNow, my?.id));
    body.append(list);
  }
}