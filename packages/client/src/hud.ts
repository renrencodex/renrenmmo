import type { ThreatMeter } from './threatMeter';
import type { AttributeState, CharacterClass, CharacterInfo, MageCast } from '@mmo/shared';
import { isMageSpell, isPistol, SPARK_MAX_STACKS } from '@mmo/shared';
import { ActionBar } from './actionBar';
import { TouchControls } from './touchControls';
import { HOLD_INTERACT_MS } from './interactionHold';
import {
  adjustTouchLayoutScale, defaultTouchLayout, isDefaultTouchLayoutValue, keepTouchLayoutVisible, loadTouchLayout,
  resetTouchLayoutMode, saveTouchLayout, TOUCH_LAYOUT_GROUPS, TOUCH_LAYOUT_LABELS, TOUCH_LAYOUT_MODES,
  TOUCH_LAYOUT_SCALE_MAX, TOUCH_LAYOUT_SCALE_MIN, TOUCH_LAYOUT_SCALE_STEP, TOUCH_LAYOUT_STYLE_VARS, touchLayoutMode,
  updateTouchLayoutValue,
} from './touchLayout';
import type { TouchLayoutGroupId, TouchLayoutMode, TouchLayoutState, TouchLayoutValue } from './touchLayout';
import { MouseSkillBar } from './mouseSkills';
import type { MouseAction, MouseSlot } from './mouseSkills';
import { defaultKeyBindings, displayKey, hotbarKeyLabels, normalizeKeyBindings } from './keyBindings';
import type { KeyBindings } from './keyBindings';
import {
  attackDamage, bagTotals, canEquip, FACTION_NAMES, GAME_VERSION, ITEM_IDS, ITEMS, levelDamage, PLAYER_MAX_HP,
  totalXpForLevel, xpForNextLevel,
} from '@mmo/shared';
import type {
  AffixMap, AvatarModel, Bag, CharacterProfile, EnhanceMap, Equipment, EquipSlot, Faction, FirearmState, GameMap, Inventory, ItemId, MonsterKind, SkillId, SkillState,
  PartyRecruitApplicant, PartyRecruitPost, PartyState,
} from '@mmo/shared';
import type { CharacterAssets } from './entities';
import type { ItemAssets } from './drops';
import { BagPanel } from './bag';
import { ChatPanel } from './chatPanel';
import { TargetMenu } from './targetMenu';
import { DuelPanel } from './duelPanel';
import { PartyPanel } from './partyPanel';
import { PartyLayout } from './partyLayout';
import type { PartyRequest } from './partyPanel';
import type { DuelRequest } from '@mmo/shared';
import type { CameraRig } from './camera';
import type { GameMenu } from './gameMenu';
import { setPortraitImage } from './portraits';
import { type OwnRank, setOwnRank } from './militaryBadge';
import type { GameSettings } from './settings';
import { ItemTooltip } from './itemTooltip';
import { Minimap } from './minimap';
import { WorldMapPanel } from './worldMap';
import type { QuestMarker } from './minimap';
import { QuestTrackerLayout } from './questLayout';
import type { Affix, DiscardRequest, DiscardReceipt, DiscardErrorReason, EquipErrorReason, RuneErrorReason, RunePouch, RuneTarget } from '@mmo/shared';
import { ShopPanel } from './shop';
import { SetStatusPanel } from './setStatus';
import type { SetStateView } from './setStatus';
import type { SetFxKind } from '@mmo/shared';
import { factionCrest, itemIcon, uiIcon, uiText, updateDisabled, updateHidden, updateMeterFill, updateText } from './ui';

export interface HudData {
  rtt: number;
  /** 视野内的玩家数（包括自己）和怪物数。 */
  players: number;
  monsters: number;
  x: number;
  z: number;
  yaw: number;
  dayPhase?: number;
  /** 本地预测被服务端纠正的次数。 */
  corrections: number;
  /** 与快照同一个时钟的服务器时间，用来显示套装持续时间。 */
  serverNow?: number;
}

const UPDATE_MS = 500;
const BANNER_NOTICE_MS = 4000;

export type TargetIdentity = { kind: 'monster'; monsterKind?: MonsterKind }
  | { kind: 'player'; id: number; portrait: AvatarModel; faction?: Faction; hostile: boolean; duelling?: boolean };

/** 自己和当前目标共用血条结构，生命值由快照决定。 */
class UnitFrame {
  readonly element = document.createElement('section');
  readonly portrait = document.createElement('div');
  readonly name = uiText('unit-name', '');
  readonly details = document.createElement('div');
  private readonly bar = document.createElement('div');
  private readonly fill = document.createElement('span');
  private readonly value = uiText('unit-health-value', '');
  private hp = -1;
  private maxHp = -1;

  constructor(kind: 'player' | 'target', label: string, rank?: HTMLElement) {
    this.element.className = `unit-frame unit-${kind}`;
    this.element.setAttribute('aria-label', label);
    this.portrait.className = 'unit-portrait';
    this.portrait.setAttribute('aria-hidden', 'true');
    this.details.className = 'unit-details';
    this.bar.className = 'unit-health';
    this.bar.setAttribute('role', 'meter');
    this.bar.setAttribute('aria-label', '生命值');
    this.bar.setAttribute('aria-valuemin', '0');
    this.fill.className = 'unit-health-fill';
    this.bar.append(this.fill, this.value);
    this.details.append(this.name, this.bar);
    if (rank) {
      const identity = document.createElement('div');
      identity.className = 'unit-identity';
      identity.append(this.portrait, rank);
      this.element.append(identity, this.details);
    } else {
      this.element.append(this.portrait, this.details);
    }
  }

  setHp(hp: number, maxHp: number): void {
    if (hp === this.hp && maxHp === this.maxHp) return;
    this.hp = hp;
    this.maxHp = maxHp;
    const ratio = maxHp > 0 ? Math.min(1, Math.max(0, hp / maxHp)) : 0;
    updateMeterFill(this.fill, Math.round(ratio * 100) / 100);
    updateText(this.value, `${hp} / ${maxHp}`);
    this.bar.setAttribute('aria-valuenow', String(Math.min(maxHp, Math.max(0, hp))));
    this.bar.setAttribute('aria-valuemax', String(maxHp));
    this.element.classList.toggle('critical', ratio <= 0.25);
  }
}

/** 状态框、动作栏、小地图和窗口；输入仍由 Game 处理。 */
export class Hud {
  private classId: CharacterClass = 'adventurer';
  private readonly rankLabel = uiText('own-rank', '');
  private rank: OwnRank = null;
  get militaryRank(): number | undefined { return this.rank ?? undefined; }
  setRank(rank: OwnRank): void {
    if (this.rank === rank) return;
    this.rank = rank;
    setOwnRank(this.rankLabel, rank);
    this.bag.setRank(rank);
    this.itemTooltip.setRank(this.militaryRank);
  }

  get characterLevel(): number { return this.level; }
  get characterClass(): CharacterClass { return this.classId; }
  private mana = 0; private maxMana = 0; private spellReadyAt = 0;
  private mageCast: MageCast | null = null;
  private readonly manaBar = document.createElement('div');
  private readonly manaFill = document.createElement('span');
  private readonly manaText = uiText('mage-mana-text', '');
  private readonly castBar = document.createElement('div');
  private readonly castFill = document.createElement('span');
  private readonly castText = uiText('mage-cast-text', '');
  onCancelCast: (() => void) | null = null;
  setMana(mana: number, max: number): void {
    this.mana = mana; this.maxMana = max;
    updateHidden(this.manaBar, max <= 0);
    this.manaFill.style.width = `${max ? mana / max * 100 : 0}%`;
    this.manaFill.style.backgroundColor = this.classId === 'archer' ? '#57b688' : '';
    const text = `${this.classId === 'archer' ? '专注' : '法力'} ${Number(mana.toFixed(2))} / ${max}`;
    if (this.manaText.textContent !== text) {
      updateText(this.manaText, text);
      this.manaBar.setAttribute('aria-label', text);
    }
    this.updateCooldown(performance.now());
  }
  setCast(cast: MageCast | null): void { this.mageCast = cast; this.castBar.hidden = !cast; }
  updateCast(now: number): void {
    const cast = this.mageCast; if (!cast) return;
    const left = Math.max(0, cast.until - now);
    this.castFill.style.width = `${Math.min(100, Math.max(0, (now - cast.start) / (cast.until - cast.start) * 100))}%`;
    updateText(this.castText, `${cast.skill === 'starfall' ? '星辰陨落' : '奥术爆破'} · ${(left / 1000).toFixed(1)}秒`);
  }
  readonly duel: DuelPanel;
  onDuel: ((msg: DuelRequest) => boolean) | null = null;
  duelAvailability: ((id: number) => string | null | undefined) | null = null;
  readonly chat = new ChatPanel();
  readonly party = new PartyPanel();
  onPartyAction: ((msg: PartyRequest) => void) | null = null;
  onPartySync: (() => void) | null = null;
  partyAvailability: ((id: number) => string | null | undefined) | null = null;
  readonly quest = document.createElement('section');
  readonly interactionPrompt = document.createElement('section');
  private readonly interactHold = document.createElement('div');
  private readonly interactButton = document.createElement('button');
  private interactButtonPointer: number | null = null;
  private interactButtonTimer: ReturnType<typeof setTimeout> | null = null;
  private interactButtonFired = false;
  onHoldInteract: (() => void) | null = null;
  onHoldInteractHint: (() => void) | null = null;
  onUsePotion: ((item?: ItemId, index?: number) => void) | null = null;
  onSkill: ((skill: SkillId) => void) | null = null;
  onMouseAttack: ((slot: MouseSlot) => void) | null = null;
  onReload: (() => void) | null = null;
  onEquip: ((item: ItemId, index: number, requestId: number) => boolean) | null = null;
  onSort: (() => void) | null = null;
  onSwap: ((from: number, to: number) => void) | null = null;
  onDiscard: ((request: DiscardRequest) => boolean) | null = null;
  onUnequip: ((slot: EquipSlot, item: ItemId) => void) | null = null;
  onRuneSocket: ((target: RuneTarget, rune: Affix) => void) | null = null;
  onRuneUnsocket: ((target: RuneTarget, rune: Affix) => void) | null = null;
  onBuy: ((item: ItemId, count: number) => void) | null = null;
  onSell: ((item: ItemId, count: number, index?: number, expectedEnhance?: number) => void) | null = null;
  onToggleSound: (() => void) | null = null;
  onPanelSound: (() => void) | null = null;
  onPanelVisibility: ((open: boolean) => void) | null = null;
  onEditAppearance: (() => void) | null = null;
  onBeforePanelOpen: (() => void) | null = null;
  private readonly player = new UnitFrame('player', '角色状态', this.rankLabel);
  private readonly attributeButton = document.createElement('button');
  private readonly target = new UnitFrame('target', '当前目标');
  private readonly targetMenu: TargetMenu;
  private selfName = '';
  private readonly targetFaction = uiText('target-faction', '');
  private readonly targetAutoAttack = uiText('target-auto-attack', '自动攻击 · 地面移动可取消');
  /** 目标怪物正在打谁。 */
  private readonly targetAttacker = uiText('target-attacker', '');
  /** 自己在目标怪物仇恨里的占比条。 */
  private readonly threatBar = document.createElement('div');
  private readonly threatFill = document.createElement('span');
  private readonly threatValue = uiText('target-threat-value', '');
  private readonly minimap = new Minimap();
  readonly worldMap = new WorldMapPanel();
  private readonly setStatus = new SetStatusPanel();
  readonly itemTooltip = new ItemTooltip();
  private readonly bag = new BagPanel(this.itemTooltip);
  private readonly shop = new ShopPanel(this.itemTooltip);
  private readonly statusValues = [
    uiText('stat-value', '—'),
    uiText('stat-value', '—'),
    uiText('stat-value', '—'),
    uiText('stat-value', '—'),
    uiText('stat-value', '—'),
    uiText('stat-value', GAME_VERSION),
  ];
  private readonly gold = uiText('hud-gold-count', '0');
  private readonly weaponIcon = document.createElement('span');
  private readonly weaponName = uiText('hud-weapon-name', '');
  private readonly weaponPower = uiText('hud-weapon-power', '');
  private readonly sparkLabel = uiText('hud-spark-label', '星火');
  private readonly chargePips = document.createElement('span');
  private firearm: FirearmState = { rounds: 0, reloadUntil: null };
  private readonly firearmPanel = document.createElement('div');
  private readonly ammo = uiText('hud-ammo', '');
  private readonly reloadHint = uiText('hud-reload-hint', '');
  private readonly reloadFill = document.createElement('span');
  private readonly reloadButton = document.createElement('button');
  private readonly xpFill = document.createElement('span');
  private readonly xpText = uiText('unit-xp-value', 'Lv.1');
  private readonly actionBar = new ActionBar();
  readonly touch = new TouchControls(this.actionBar.element);
  private readonly mouseSkills = new MouseSkillBar();
  private readonly dock: HTMLElement;
  private readonly touchLayoutEditor = document.createElement('div');
  private readonly touchLayoutTip = uiText('touch-layout-tip', '');
  private readonly touchLayoutCurrent = uiText('touch-layout-current', '');
  private readonly touchLayoutSize = document.createElement('output');
  private readonly touchLayoutShrink = document.createElement('button');
  private readonly touchLayoutGrow = document.createElement('button');
  private readonly touchLayoutReset = document.createElement('button');
  private readonly touchLayoutDone = document.createElement('button');
  private touchLayoutState: TouchLayoutState = loadTouchLayout();
  private touchLayoutOpen = false;
  private touchLayoutActive: TouchLayoutGroupId = 'dock';
  private touchLayoutDrag: { pointerId: number; id: TouchLayoutGroupId; startX: number; startY: number; start: TouchLayoutValue } | null = null;
  private touchLayoutFrame = 0;
  private currentItems: Inventory = {};
  private keyBindings: KeyBindings = defaultKeyBindings();
  private readonly cancelCastButton = document.createElement('button');
  private readonly bagKey = keyHint('B');
  private readonly reloadKey = keyHint('R');
  private readonly bagButton = document.createElement('button');
  private readonly menuButton = document.createElement('button');
  private readonly status = document.createElement('div');
  private readonly soundButton = document.createElement('button');
  private readonly bannerIcon = uiIcon('skull');
  private readonly bannerText = uiText('banner-text', '');
  private bannerTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly boss = document.createElement('section');
  private readonly bossName = uiText('boss-status-name', '');
  private readonly bossText = uiText('boss-status-text', '');
  private frames = 0;
  private lastUpdate = 0;
  private currentHp = 0;
  private maxHp = PLAYER_MAX_HP;
  private goldCount = 0;
  private level = 1;
  private currentWeapon: ItemId | null = null;
  private currentEnhances: EnhanceMap = {};
  private skillCooldowns: Partial<Record<SkillId, number>> = {};
  private hasIdleWeapon = false;
  private potionReadyAt = 0;
  private externalPanel = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly banner: HTMLElement,
    private readonly menu: GameMenu,
  ) {
    this.targetMenu = new TargetMenu(this.target.portrait,
      name => !this.el.hidden && !this.panelOpen && this.chat.canWhisper(name),
      (name, mode) => { this.chat.openWhisper(name, mode); }, {
        availability: id => !this.el.hidden && !this.panelOpen ? this.duelAvailability?.(id) : undefined,
        invite: targetId => this.onDuel?.({ t: 'duelInvite', targetId }),
      }, {
        availability: id => !this.el.hidden && !this.panelOpen ? this.partyAvailability?.(id) : undefined,
        invite: targetId => this.onPartyAction?.({ t: 'partyInvite', targetId }),
      });
    this.duel = new DuelPanel(msg => this.onDuel?.(msg) ?? false,
      () => !this.el.hidden && !this.panelOpen && !this.editingActions, open => this.setExternalPanel(open));
    this.party.onOpen = () => { this.onPartySync?.(); this.onPanelSound?.(); };
    this.party.onClose = () => { this.onPanelSound?.(); };
    this.party.onAction = msg => this.onPartyAction?.(msg);
    const gold = document.createElement('div');
    gold.className = 'hud-gold';
    gold.setAttribute('aria-label', ITEMS.gold.name);
    gold.append(itemIcon('gold'), this.gold);
    this.itemTooltip.bind(gold, () => ({ item: 'gold', count: this.goldCount }));
    this.manaBar.className = 'mage-mana'; this.manaBar.hidden = true;
    this.manaBar.append(this.manaFill, this.manaText);
    this.player.details.append(this.manaBar, gold);
    this.castBar.className = 'mage-cast'; this.castBar.hidden = true;
    const cancelCast = this.cancelCastButton; cancelCast.type = 'button';
    cancelCast.textContent = '取消'; cancelCast.title = '取消施法（Esc）'; cancelCast.onclick = () => this.onCancelCast?.();
    this.castBar.append(this.castFill, this.castText, cancelCast);
    const xp = document.createElement('div');
    xp.className = 'unit-xp';
    this.xpFill.className = 'unit-xp-fill';
    xp.append(this.xpFill, this.xpText);
    this.player.details.append(xp);
    this.target.portrait.dataset.portrait = 'monster';
    this.targetAutoAttack.hidden = true;
    this.targetAttacker.hidden = true;
    this.threatBar.className = 'target-threat';
    this.threatBar.hidden = true;
    this.threatBar.setAttribute('role', 'meter');
    this.threatBar.setAttribute('aria-label', '普攻仇恨危险度');
    this.threatBar.setAttribute('aria-valuemin', '0');
    this.threatBar.setAttribute('aria-valuemax', '100');
    this.threatFill.className = 'target-threat-fill';
    this.threatBar.append(this.threatFill, this.threatValue);
    this.target.details.append(this.targetFaction, this.targetHonor, this.targetAutoAttack, this.targetAttacker);
    this.target.element.append(this.threatBar);
    this.target.element.hidden = true;
    const frames = document.createElement('div');
    frames.className = 'hud-units';
    const add = this.attributeButton;
    add.type = 'button';
    add.className = 'attribute-shortcut';
    add.textContent = '+';
    add.hidden = true;
    add.setAttribute('aria-controls', 'bag-panel');
    add.onclick = () => {
      if (this.menuOpen) return;
      if (!this.bag.open) this.toggleBag();
      this.bag.showAttributes();
    };
    this.player.portrait.parentElement!.append(add);
    frames.append(this.player.element, this.target.element);
    this.boss.className = 'boss-status';
    this.boss.hidden = true;
    this.boss.append(this.bossName, this.bossText);
    // 军衔、法力条和目标信息会改变头像区大小，首领和单挑提示都按实际高度避让。
    new ResizeObserver(([entry]) => {
      el.style.setProperty('--unit-frames-height', `${entry.contentRect.height}px`);
      this.boss.style.setProperty('--unit-frames-width', `${entry.contentRect.width}px`);
    }).observe(frames);

    const dock = document.createElement('div');
    dock.className = 'hud-dock';
    this.dock = dock;
    new ResizeObserver(() => {
      // 交互窗避让整个动作栏，含五列换行、功能键换行、边框和触屏安全区。
      el.style.setProperty('--dock-height', `${dock.offsetHeight}px`);
      el.style.setProperty('--dock-width', `${dock.offsetWidth}px`);
    }).observe(dock);
    const weapon = document.createElement('div');
    weapon.className = 'hud-weapon';
    this.weaponIcon.className = 'hud-weapon-icon';
    const weaponInfo = document.createElement('div');
    weaponInfo.className = 'hud-weapon-info';
    this.chargePips.className = 'hud-charge-pips';
    this.chargePips.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < SPARK_MAX_STACKS; i++) this.chargePips.append(document.createElement('span'));
    weaponInfo.append(this.weaponName, this.weaponPower);
    weapon.append(this.weaponIcon, weaponInfo);
    this.itemTooltip.bind(weapon, () => this.currentWeapon
      ? { item: this.currentWeapon, equipped: true, ...(this.currentEnhances.mainHand ? { enhance: this.currentEnhances.mainHand } : {}) }
      : null);

    const actions = document.createElement('div');
    actions.className = 'hud-actions action-utilities';
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', '快捷操作');

    this.actionBar.onActivate = binding => {
      if (binding.kind === 'skill') this.onSkill?.(binding.id);
      else this.onUsePotion?.(binding.id);
    };
    this.touch.onSkill = id => this.onSkill?.(id);
    this.mouseSkills.onActivate = (slot, action) => {
      if (action.kind === 'skill') this.onSkill?.(action.id);
      else this.onMouseAttack?.(slot);
    };
    this.actionBar.element.querySelectorAll<HTMLButtonElement>('button').forEach((button, index) => {
      this.itemTooltip.bind(button, () => {
        const item = this.actionBar.itemAt(index);
        return item ? { item, count: this.currentItems[item] ?? 0 } : null;
      });
    });

    this.bagButton.type = 'button';
    this.bagButton.className = 'hud-button hud-bag';
    this.bagButton.title = '打开或关上背包（B）';
    this.bagButton.setAttribute('aria-controls', 'bag-panel');
    this.bagButton.setAttribute('aria-keyshortcuts', 'B');
    this.bagButton.append(uiIcon('bag'), this.bagKey, uiText('hud-action-label', '背包'));
    this.bagButton.addEventListener('click', () => this.toggleBag());


    this.menuButton.type = 'button';
    this.menuButton.className = 'hud-button hud-menu';
    this.menuButton.title = '打开游戏菜单';
    this.menuButton.setAttribute('aria-haspopup', 'dialog');
    this.menuButton.setAttribute('aria-controls', this.menu.element.id);
    this.menuButton.append(uiIcon('settings'), uiText('hud-action-label', '菜单'));
    this.menuButton.onclick = () => this.openMenu();
    this.menu.onClose = () => this.closeMenu();
    this.menu.onEditAppearance = () => this.onEditAppearance?.();
    this.menu.onEditTouchLayout = () => { this.closeMenu(); this.openTouchLayoutEditor(); };
    this.menu.onDefaults = () => this.resetTouchLayout();

    this.soundButton.type = 'button';
    this.soundButton.className = 'hud-button hud-sound';
    this.soundButton.append(
      uiIcon('sound', 'sound-on-icon'),
      uiIcon('mute', 'sound-off-icon'),
      uiText('hud-action-label', '音效'),
    );
    this.soundButton.addEventListener('click', () => this.toggleSound());
    this.setSoundOn(true);
    this.worldMap.element.id = 'world-map';
    this.worldMap.onClose = () => this.closeMap();
    this.minimap.element.setAttribute('aria-keyshortcuts', 'M');
    this.minimap.element.setAttribute('aria-controls', 'world-map');
    this.minimap.element.addEventListener('click', event => {
      if (event.button === 0) this.toggleMap();
    });
    this.minimap.element.addEventListener('keydown', event => {
      if (event.code === 'Space' || event.key === 'Enter') event.stopPropagation();
    });
    this.touch.extras.append(this.menuButton, this.soundButton, this.actionBar.edit);
    actions.append(this.bagButton, this.touch.more, this.touch.extras);
    dock.append(weapon, this.actionBar.element, this.touch.page, this.mouseSkills.element, actions);
    this.firearmPanel.className = 'hud-firearm';
    this.firearmPanel.hidden = true;
    const ammunition = document.createElement('div');
    ammunition.className = 'hud-ammunition';
    const progress = document.createElement('div');
    progress.className = 'hud-reload-progress';
    progress.append(this.reloadFill);
    const counters = document.createElement('div');
    counters.className = 'hud-ammo-counters';
    counters.append(this.ammo, this.sparkLabel, this.chargePips);
    ammunition.append(counters, this.reloadHint, progress);
    this.reloadButton.type = 'button';
    this.reloadButton.className = 'hud-reload-button';
    this.reloadButton.setAttribute('aria-keyshortcuts', 'R');
    this.reloadButton.append(uiText('hud-reload-label', '换弹'), this.reloadKey);
    this.reloadButton.onclick = () => this.onReload?.();
    this.firearmPanel.append(ammunition, this.reloadButton);
    dock.append(this.firearmPanel);

    const status = this.status;
    status.className = 'hud-status';
    const statLabels = ['延迟', '视野', '坐标', '纠正', 'FPS', '版本'];
    for (const [index, label] of statLabels.entries()) {
      const stat = document.createElement('span');
      stat.className = 'hud-stat';
      stat.append(uiText('stat-label', label), this.statusValues[index]);
      status.append(stat);
    }

    this.bag.onShortcut = item => this.actionBar.assignItem({ kind: 'item', id: item });
    this.bag.onUse = (item, index) => this.onUsePotion?.(item, index);
    this.bag.onEquip = (item, index, requestId) => this.onEquip?.(item, index, requestId) ?? false;
    this.bag.onUnequip = (slot, item) => this.onUnequip?.(slot, item);
    this.bag.onSocket = (target, rune) => this.onRuneSocket?.(target, rune);
    this.bag.onUnsocket = (target, rune) => this.onRuneUnsocket?.(target, rune);
    this.bag.onSell = (item, index) => this.shop.requestSale(item, 1, index);
    this.bag.onSwap = (from, to) => this.onSwap?.(from, to);
    this.bag.onDiscard = request => this.onDiscard?.(request) ?? false;
    this.bag.onSort = () => this.onSort?.();
    this.bag.onClose = () => this.closeBag();
    this.shop.onBuy = (item, count) => this.onBuy?.(item, count);
    this.shop.onSell = (item, count, index, expectedEnhance) => this.onSell?.(item, count, index, expectedEnhance);
    this.shop.onClose = () => this.closeShop();

    const panelLayer = document.createElement('div');
    panelLayer.className = 'hud-panel-layer';
    const panels = document.createElement('div');
    panels.className = 'hud-panels';
    panels.append(this.shop.element, this.bag.element, this.worldMap.element);
    panelLayer.append(panels);

    this.banner.setAttribute('role', 'status');
    this.banner.append(this.bannerIcon, this.bannerText);
    this.quest.className = 'quest-tracker';
    this.quest.setAttribute('aria-label', '冒险日志');
    this.quest.hidden = true;
    const bottom = document.createElement('div');
    bottom.className = 'hud-bottom';
    dock.append(this.castBar);
    this.touch.bindButtons(dock);
    this.touch.bindButtons(this.chat.element.querySelector<HTMLButtonElement>('.chat-open')!);
    bottom.append(this.chat.element, status, dock, this.touch.stick, this.touch.actions);
    // 动作栏不参与 Tab 导航。等浏览器处理完按下再释放焦点，避免打断原生拖拽的初始化。
    for (const control of dock.querySelectorAll<HTMLElement>('button, [tabindex]')) control.tabIndex = -1;
    const releaseFocus = (event: FocusEvent): void => {
      const control = event.target;
      if (control instanceof HTMLElement) setTimeout(() => control.blur(), 0);
    };
    dock.addEventListener('focusin', releaseFocus);
    this.touch.actions.addEventListener('focusin', releaseFocus);
    const releaseDockFocus = (): void => {
      const control = document.activeElement;
      if (control instanceof HTMLElement && dock.contains(control)) control.blur();
    };
    // 在打开窗口前释放入口焦点，防止 dialog 关闭时将它恢复到动作栏。
    for (const type of ['click', 'contextmenu']) dock.addEventListener(type, releaseDockFocus, true);
    // 操作条与日志共用 HUD 的生命周期，重进世界时只替换条内的控件。
    this.interactionPrompt.className = 'world-interaction';
    this.interactionPrompt.hidden = true;
    this.interactHold.className = 'interact-hold';
    this.interactHold.hidden = true;
    this.interactHold.setAttribute('role', 'status');
    this.interactButton.type = 'button';
    this.interactButton.className = 'interact-hold-button';
    this.interactButton.hidden = true;
    this.interactButton.textContent = '按住交互';
    this.interactButton.addEventListener('pointerdown', event => this.pressInteractButton(event));
    this.interactButton.addEventListener('pointerup', event => this.releaseInteractButton(event, true));
    this.interactButton.addEventListener('pointercancel', event => this.releaseInteractButton(event, false));
    this.interactButton.addEventListener('lostpointercapture', event => {
      if (this.interactButtonPointer === event.pointerId) this.clearInteractButton();
    });
    this.buildTouchLayoutEditor();
    el.replaceChildren(frames, this.party.element, this.boss, this.duel.element, this.setStatus.element, this.minimap.element,
      this.quest, panelLayer, bottom, this.actionBar.editor, this.mouseSkills.editor, this.interactionPrompt, this.interactHold,
      this.interactButton, this.touchLayoutEditor);
    new PartyLayout(el, this.party.element);
    new QuestTrackerLayout(el, this.quest, this.interactionPrompt);
    this.bindTouchLayoutTarget(this.dock, 'dock');
    this.bindTouchLayoutTarget(this.touch.stick, 'stick');
    this.bindTouchLayoutTarget(this.touch.actions, 'actions');
    window.addEventListener('resize', this.onTouchLayoutViewportChange);
    this.touch.media.addEventListener('change', this.onTouchLayoutViewportChange);
    this.applyTouchLayout();
    this.setPlayer('冒险者', 'male');
    this.setHp(0, PLAYER_MAX_HP);
    this.setInventory({ gold: 0, slots: [] }, {});
  }

  /** 窗口开着时由 HUD 拦住点偏的触摸，避免角色跑开。 */
  private syncPanels(): void {
    const open = this.panelOpen;
    if (open) { this.targetMenu.close(); this.touch.cancel(); this.clearInteractButton(); }
    this.bag.setTrading(this.shop.open);
    this.chat.setHudVisible(!open && !this.el.hidden);
    this.party.setVisible(!open && !this.el.hidden);
    this.el.classList.toggle('panel-open', open);
    this.menuButton.classList.toggle('open', this.menuOpen);
    this.minimap.element.setAttribute('aria-expanded', String(this.worldMap.open));
    this.menuButton.setAttribute('aria-expanded', String(this.menuOpen));
    this.bagButton.classList.toggle('open', this.bag.open);
    this.bagButton.classList.toggle('notice', this.hasIdleWeapon && !this.bag.open);
    this.bagButton.setAttribute('aria-expanded', String(this.bag.open));
    this.onPanelVisibility?.(open);
  }

  get panelOpen(): boolean {
    return this.bag.open || this.shop.open || this.menuOpen || this.worldMap.open || this.externalPanel;
  }

  get touchLayoutEditing(): boolean {
    return this.touchLayoutOpen;
  }

  get keybindingsRecording(): boolean {
    return !!this.menu.recordingKeyBindings;
  }

  /** 更新电脑按键键帽、提示文案和菜单内的说明，默认键位保持不变。 */
  setKeyBindings(bindings: KeyBindings): void {
    this.keyBindings = normalizeKeyBindings(bindings);
    const current = this.keyBindings;
    const bagKey = displayKey(current.bag);
    const reloadKey = displayKey(current.reload);
    updateText(this.bagKey, bagKey);
    this.bagButton.title = `打开或关上背包（${bagKey}）`;
    this.bagButton.setAttribute('aria-keyshortcuts', bagKey);
    updateText(this.reloadKey, reloadKey);
    this.reloadButton.setAttribute('aria-keyshortcuts', reloadKey);
    this.minimap.element.setAttribute('aria-keyshortcuts', displayKey(current.map));
    this.cancelCastButton.title = `取消施法（${displayKey(current.cancel)}）`;
    this.actionBar.setKeyLabels(hotbarKeyLabels(current));
    this.menu.setKeyBindings?.(this.keyBindings);
  }

  /** 由独立 dialog（例如修改造型）接入统一的输入拦截。 */
  setExternalPanel(open: boolean): void {
    if (this.externalPanel === open) return;
    this.externalPanel = open;
    this.syncPanels();
  }

  setCamera(camera: CameraRig | null): void {
    this.menu.setCamera(camera);
  }

  // 独立弹窗和快捷菜单挂在 body 下。只取消浏览器默认行为，保留各控件的右键处理和输入框的复制粘贴。
  private readonly onContextMenu = (event: MouseEvent): void => {
    if (event.target instanceof Element && event.target.matches(':read-write')) return;
    event.preventDefault();
  };

  show(): void {
    this.el.hidden = false;
    this.applyTouchLayout();
    this.el.ownerDocument.addEventListener('contextmenu', this.onContextMenu, true);
    this.chat.setHudVisible(!this.panelOpen);
    this.party.setVisible(!this.panelOpen);
  }

  hide(): void {
    this.closeTouchLayoutEditor(false);
    this.touch.cancel();
    this.touch.changePage(false);
    this.el.ownerDocument.removeEventListener('contextmenu', this.onContextMenu, true);
    // 下一次登录的等级可能先于本人入场到达，不能用来校验本次的绑定。
    this.mouseSkills.clearCharacter();
    this.classId = 'adventurer';
    this.setRank(null);
    this.spellReadyAt = 0;
    this.setCast(null);
    this.setMana(0, 0);
    this.duel.reset();
    this.party.reset();
    this.actionBar.editor.close();
    this.targetMenu.close();
    this.itemTooltip.hide();
    this.setStatus.reset();
    this.worldMap.hide();
    this.el.hidden = true;
    this.chat.setHudVisible(false);
  }

  set onMilitary(fn: (() => void) | undefined) { this.bag.onMilitary = fn; }
  setOwnHonor(text: string): void { this.bag.setHonor(text); }
  setSetState(view: SetStateView, serverNow: number): void {
    this.setStatus.setState(view);
    this.setStatus.update(performance.now(), serverNow);
  }
  flashSetFx(effect: SetFxKind, amount?: number): void { this.setStatus.flash(effect, amount); }
  setTargetHonor(text: string): void { this.targetHonor.textContent = text; this.targetHonor.hidden = !text; }
  private readonly targetHonor = uiText('target-honor', '');
  setCarrierMarkers(markers: import('@mmo/shared').CarrierMarker[]): void { this.minimap.setCarriers(markers); }

  setMap(map: GameMap, atlases?: import('./prepareMap').MapAtlases): void {
    this.minimap.setMap(map, atlases?.mini);
    this.worldMap.setMap(map, atlases?.world ?? null);
  }

  setQuestMarkers(markers: readonly QuestMarker[]): void {
    this.minimap.setQuestMarkers(markers);
    this.worldMap.setQuestMarkers(markers);
  }

  setTreasureHint(x: number, z: number, until: number): void {
    this.minimap.setTreasureHint({ x, z }, until);
  }

  enterPlayer(info: Pick<CharacterInfo, 'name' | 'classId' | 'level'>, portrait: AvatarModel): void {
    if (this.selfName !== info.name || this.classId !== info.classId) this.touch.changePage(false);
    this.classId = info.classId ?? 'adventurer';
    this.setLevel(info.level);
    this.setPlayer(info.name, portrait);
    this.mouseSkills.setCharacter(info.name, this.classId, info.level);
  }

  setPlayer(name: string, portrait: AvatarModel): void {
    this.selfName = name;
    this.actionBar.setCharacter(name, this.classId);
    this.player.name.textContent = name;
    this.player.portrait.dataset.portrait = portrait;
  }

  setPlayerPortrait(image: string | null): void {
    setPortraitImage(this.player.portrait, image);
    this.menu.setPortrait(image);
  }

  setTargetPortrait(image: string | null): void {
    setPortraitImage(this.target.portrait, image);
  }

  setHp(hp: number, maxHp: number): void {
    if (hp <= 0 && this.currentHp > 0) this.touch.cancel();
    this.currentHp = hp;
    if (this.touch.actions.hidden !== (hp <= 0)) this.touch.actions.hidden = hp <= 0;
    this.maxHp = maxHp;
    this.player.setHp(hp, maxHp);
  }

  private setLevel(level: number): void {
    const changed = this.level !== level;
    this.level = level;
    this.itemTooltip.setPlayer(level, this.classId);
    this.shop.setPlayer(level, this.classId);
    // 背包和等级可能先于本人入场到达，同等级换角色也需要按职业重算。
    this.updateWeaponPower();
    if (changed) {
      this.bag.setLevel(level);
      this.updateIdleWeapon();
      this.syncPanels();
    }
  }

  setProgression(level: number, xp: number): void {
    this.setLevel(level);
    const base = totalXpForLevel(level);
    const needed = xpForNextLevel(level);
    const current = Math.max(0, xp - base);
    this.xpFill.style.width = `${needed ? Math.min(100, Math.round(current / needed * 100)) : 100}%`;
    updateText(this.xpText, needed ? `Lv.${level} · ${current}/${needed}` : `Lv.${level} · 满级`);
    this.updateCooldown(performance.now());
  }

  setSkillState(state: SkillState): void {
    this.skillCooldowns = { ...state.cooldowns };
    this.spellReadyAt = state.spellReadyAt ?? 0;
    this.updateCooldown(performance.now());
  }

  skillReadyAt(skill: SkillId): number { return Math.max(this.skillCooldowns[skill] ?? 0, isMageSpell(skill) ? this.spellReadyAt : 0); }

  showTarget(name: string, hp: number, maxHp: number, identity: TargetIdentity, automatic = false): void {
    const player = identity.kind === 'player' ? identity : undefined;
    this.targetMenu.setTarget(player && name !== this.selfName ? name : null, player?.id);
    this.target.name.textContent = name;
    this.target.portrait.dataset.portrait = player?.portrait ?? 'monster';
    if (identity.kind === 'monster' && identity.monsterKind) this.target.portrait.dataset.monsterKind = identity.monsterKind;
    else delete this.target.portrait.dataset.monsterKind;
    this.target.element.classList.toggle('pvp-target', player?.hostile === true);
    this.target.element.classList.toggle('friendly', player?.hostile === false && !player.duelling);
    this.target.element.classList.toggle('duel-target', player?.duelling === true);
    this.targetFaction.hidden = !player?.faction;
    this.targetAutoAttack.hidden = !automatic;
    if (player?.faction) this.targetFaction.replaceChildren(factionCrest(player.faction),
      `${player.duelling ? '单挑' : player.hostile ? '敌对' : '友方'} · ${FACTION_NAMES[player.faction]}`);
    this.setTargetHp(hp, maxHp);
    this.target.element.hidden = false;
  }

  setTargetHp(hp: number, maxHp: number): void {
    this.target.setHp(hp, maxHp);
  }

  /** 目标怪物正在打谁；null 表示它没有目标或者当前看的不是怪物。 */
  setTargetAttacker(text: string | null): void {
    updateText(this.targetAttacker, text ?? '');
    updateHidden(this.targetAttacker, text === null);
  }

  setThreat(meter: ThreatMeter | null): void {
    updateHidden(this.threatBar, !meter);
    if (!meter) return;
    if (this.threatBar.dataset.level !== meter.level) this.threatBar.dataset.level = meter.level;
    if (this.threatValue.textContent === meter.text && this.threatBar.getAttribute('aria-valuenow') === String(meter.percent)) return;
    updateMeterFill(this.threatFill, meter.percent / 100);
    updateText(this.threatValue, meter.text);
    this.threatBar.setAttribute('aria-valuenow', String(meter.percent));
    this.threatBar.setAttribute('aria-valuetext', meter.text);
  }

  hideTarget(): void {
    this.targetMenu.setTarget(null);
    this.target.element.hidden = true;
    this.targetAutoAttack.hidden = true;
    this.setTargetAttacker(null);
    this.setThreat(null);
    this.setTargetPortrait(null);
    delete this.target.portrait.dataset.monsterKind;
  }

  setCharacter(name: string, profile: CharacterProfile, assets: CharacterAssets, items: ItemAssets): void {
    this.classId = profile.classId ?? 'adventurer';
    // 资源消息可能先于形象加载抵达，按本次职业刷新已经收到的数值、标签及颜色。
    if (this.classId === 'mage' || this.classId === 'archer') this.setMana(this.mana, this.maxMana);
    else this.setMana(0, 0);
    this.actionBar.setCharacter(name, this.classId);
    this.bag.setCharacter(name, profile, assets, items);
    this.menu.setCharacter(name, profile);
  }

  setAppearanceAvailability(available: boolean, note: string): void {
    this.menu.setAppearanceAvailability(available, note);
  }

  discardError(requestId: string, reason: DiscardErrorReason): void { this.bag.discardError(requestId, reason); }

  runeError(reason: RuneErrorReason): void { this.bag.runeError(reason); }

  finishEquip(requestId: number, reason?: EquipErrorReason): void { this.bag.finishEquip(requestId, reason); }

  get attributes() { return this.bag.attributes; }
  setAttributes(state: AttributeState): void {
    this.bag.setAttributes(state);
    this.attributeButton.hidden = state.remaining <= 0;
    this.attributeButton.title = this.attributeButton.ariaLabel = `分配属性点，剩余 ${state.remaining} 点`;
  }
  resetBagRequests(): void {
    this.attributeButton.hidden = true;
    this.bag.resetBagRequests();
  }

  setInventory(bag: Bag, gear: Equipment, discarded?: DiscardReceipt, affixes: AffixMap = {}, runes: RunePouch = {}, enhances: EnhanceMap = {}, gem?: import('@mmo/shared').GemId): void {
    const items = bagTotals(bag), weapon = gear.mainHand ?? null;
    this.currentWeapon = weapon;
    const pistol = isPistol(gear);
    this.actionBar.setPistol(pistol);
    this.mouseSkills.setPistol(pistol);
    this.currentEnhances = enhances;
    this.goldCount = items.gold ?? 0;
    this.gold.textContent = String(this.goldCount);
    this.currentItems = items;
    this.weaponIcon.replaceChildren(weapon ? itemIcon(weapon) : uiIcon('fist'));
    this.weaponName.textContent = weapon ? `${ITEMS[weapon].name}${enhances.mainHand ? ` +${enhances.mainHand}` : ''}` : '空手';
    this.updateWeaponPower();
    this.firearmPanel.hidden = !pistol;
    this.sparkLabel.hidden = this.chargePips.hidden = !weapon || !ITEMS[weapon].sparkBonus;
    this.bag.setInventory(bag, gear, discarded, affixes, runes, enhances, gem);
    this.shop.setInventory(items, bag.slots);
    this.updateIdleWeapon();
    this.syncPanels();
    this.updateCooldown(performance.now());
  }

  private updateIdleWeapon(): void {
    this.hasIdleWeapon = !this.currentWeapon && ITEM_IDS.some(id => ITEMS[id].weapon &&
      (this.currentItems[id] ?? 0) > 0 && canEquip(this.classId, this.level, id, this.militaryRank));
  }

  setPartyState(state: PartyState | null): void { this.party.setState(state); }
  setPartyError(): void { this.party.error(); }
  setPartyRecruit(posts: PartyRecruitPost[]): void { this.party.setRecruit(posts); }
  setPartyApplications(postId: number, applicants: PartyRecruitApplicant[]): void { this.party.setApplications(postId, applicants); }
  setPartyInvite(invitation: import('@mmo/shared').PartyInvitation): void { this.party.showInvitation(invitation); }

  toggleBag(): void {
    if (this.menuOpen) return;
    if (this.worldMap.open) this.closeMap();
    if (this.bag.open) {
      this.closeBag();
      return;
    }
    this.onBeforePanelOpen?.();
    this.bag.show();
    this.syncPanels();
    this.bag.revealCharacter();
    this.onPanelSound?.();
  }

  openForgeBag(item: ItemId | undefined, onReturn: () => void): void {
    this.closePanels();
    this.bag.setForgeReturn(onReturn);
    if (item) this.bag.showForgeEquipment(item);
    else this.bag.show();
    this.syncPanels();
    this.onPanelSound?.();
  }

  clearForgeReturn(): void {
    this.bag.setForgeReturn(null);
  }

  closeBag(): void {
    if (!this.bag.open) return;
    this.bag.hide();
    this.syncPanels();
    this.onPanelSound?.();
  }

  get shopOpen(): boolean {
    return this.shop.open;
  }

  openShop(): void {
    if (this.shop.open || this.menuOpen) return;
    if (this.worldMap.open) this.closeMap();
    this.onBeforePanelOpen?.();
    this.shop.show();
    this.syncPanels();
    this.shop.element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.onPanelSound?.();
  }

  closeShop(): void {
    if (!this.shop.open) return;
    this.shop.hide();
    this.syncPanels();
    this.onPanelSound?.();
  }

  get menuOpen(): boolean {
    return this.menu.element.open;
  }

  private openMenu(): void {
    if (this.menuOpen) return;
    if (this.worldMap.open) this.closeMap();
    this.onBeforePanelOpen?.();
    this.itemTooltip.hide();
    if (this.bag.open) this.bag.hide();
    if (this.shop.open) this.shop.hide();
    this.menu.show();
    this.syncPanels();
    this.onPanelSound?.();
  }

  private closeMenu(): void {
    this.menu.hide();
    this.syncPanels();
    this.onPanelSound?.();
  }

  closePanels(): void {
    this.mouseSkills.editor.close();
    if (this.worldMap.open) this.closeMap();
    if (this.menuOpen) {
      this.closeMenu();
      return;
    }
    if (!this.bag.open && !this.shop.open) return;
    this.bag.hide();
    this.shop.hide();
    this.syncPanels();
    this.onPanelSound?.();
  }

  toggleSound(): void {
    this.onToggleSound?.();
  }

  get mapOpen(): boolean { return this.worldMap.open; }

  toggleMap(): void {
    if (this.worldMap.open) { this.closeMap(); return; }
    if (this.menuOpen || this.externalPanel) return;
    this.onBeforePanelOpen?.();
    if (this.bag.open) this.bag.hide();
    if (this.shop.open) this.shop.hide();
    this.worldMap.show();
    this.syncPanels();
    this.onPanelSound?.();
  }

  closeMap(): void {
    if (!this.worldMap.open) return;
    this.worldMap.hide();
    this.syncPanels();
    this.onPanelSound?.();
  }

  setSettings(settings: GameSettings): void {
    this.menu.setSettings(settings);
    this.mouseSkills.setControlMode(settings.controlMode);
    this.touch.setHoldInteract(settings.holdInteract);
    if (!settings.holdInteract) { this.setInteractHold(null); this.setInteractTarget(null); }
    this.status.hidden = !settings.showStats;
    this.el.style.setProperty('--hud-scale', String(settings.hudScale / 100));
    this.el.dataset.hudScale = String(settings.hudScale);
    this.applyTouchLayout();
    this.setSoundOn(settings.sfxEnabled);
  }

  private buildTouchLayoutEditor(): void {
    const editor = this.touchLayoutEditor;
    editor.className = 'touch-layout-editor';
    editor.hidden = true;
    editor.setAttribute('role', 'dialog');
    editor.setAttribute('aria-modal', 'true');
    editor.setAttribute('aria-label', '界面布局');
    const panel = document.createElement('div');
    panel.className = 'touch-layout-panel';
    const head = document.createElement('div');
    head.className = 'touch-layout-head';
    const title = document.createElement('strong');
    title.textContent = '界面布局';
    head.append(title, this.touchLayoutTip);
    const controls = document.createElement('div');
    controls.className = 'touch-layout-controls';
    this.touchLayoutSize.className = 'touch-layout-size';
    this.touchLayoutSize.setAttribute('aria-label', '当前大小');
    const configure = (button: HTMLButtonElement, className: string, label: string, text: string, action: () => void) => {
      button.type = 'button';
      button.className = `touch-layout-button ${className}`;
      button.setAttribute('aria-label', label);
      button.title = label;
      button.textContent = text;
      button.onclick = action;
      return button;
    };
    configure(this.touchLayoutShrink, 'touch-layout-shrink', '缩小所选控件', '-', () => this.scaleTouchLayout(-TOUCH_LAYOUT_SCALE_STEP));
    configure(this.touchLayoutGrow, 'touch-layout-grow', '放大所选控件', '+', () => this.scaleTouchLayout(TOUCH_LAYOUT_SCALE_STEP));
    configure(this.touchLayoutReset, 'touch-layout-reset', '恢复默认布局', '恢复默认', () => this.resetCurrentTouchLayout());
    configure(this.touchLayoutDone, 'touch-layout-done primary', '完成调整', '完成', () => this.closeTouchLayoutEditor());
    controls.append(this.touchLayoutCurrent, this.touchLayoutShrink, this.touchLayoutSize,
      this.touchLayoutGrow, this.touchLayoutReset, this.touchLayoutDone);
    panel.append(head, controls);
    editor.append(panel);
  }

  private touchLayoutCoarse(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
  }

  private currentTouchLayoutMode(): TouchLayoutMode {
    return touchLayoutMode(this.touch.media.matches);
  }

  private touchLayoutElement(id: TouchLayoutGroupId): HTMLElement {
    if (id === 'stick') return this.touch.stick;
    if (id === 'actions') return this.touch.actions;
    return this.dock;
  }

  private currentTouchLayoutValue(id: TouchLayoutGroupId): TouchLayoutValue {
    return this.touchLayoutState[this.currentTouchLayoutMode()][id];
  }

  private hudBottomScale(): number {
    const bottom = this.dock.parentElement;
    if (!bottom || typeof getComputedStyle !== 'function') return 1;
    const transform = getComputedStyle(bottom).transform;
    if (!transform || transform === 'none') return 1;
    const match = /^matrix\(([^,]+),/.exec(transform);
    const scale = match ? Number(match[1]) : 1;
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  }

  private writeTouchGroupStyle(id: TouchLayoutGroupId, mode: TouchLayoutMode): void {
    const property = TOUCH_LAYOUT_STYLE_VARS[id];
    if (!TOUCH_LAYOUT_MODES[mode].includes(id)) {
      this.el.style.removeProperty(property);
      return;
    }
    const value = this.touchLayoutState[mode][id];
    if (isDefaultTouchLayoutValue(value)) {
      this.el.style.removeProperty(property);
      return;
    }
    const scale = this.hudBottomScale();
    const x = Math.round(value.x * window.innerWidth / scale * 100) / 100;
    const y = Math.round(value.y * window.innerHeight / scale * 100) / 100;
    this.el.style.setProperty(property, `translate(${x}px, ${y}px) scale(${value.scale})`);
  }

  private clampTouchLayoutGroup(id: TouchLayoutGroupId): boolean {
    const element = this.touchLayoutElement(id);
    if (element.getClientRects().length === 0) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const mode = this.currentTouchLayoutMode();
    const current = this.touchLayoutState[mode][id];
    const next = keepTouchLayoutVisible(current, rect, window.innerWidth, window.innerHeight);
    if (Math.abs(next.x - current.x) < 1e-6 && Math.abs(next.y - current.y) < 1e-6 &&
      Math.abs(next.scale - current.scale) < 1e-6) return false;
    this.touchLayoutState = updateTouchLayoutValue(this.touchLayoutState, mode, id, next);
    this.writeTouchGroupStyle(id, mode);
    return true;
  }

  private applyTouchLayout(clamp = true): void {
    if (!this.touchLayoutCoarse()) return;
    const mode = this.currentTouchLayoutMode();
    for (const id of TOUCH_LAYOUT_GROUPS) this.writeTouchGroupStyle(id, mode);
    if (!clamp || this.el.hidden) return;
    let changed = false;
    for (const id of TOUCH_LAYOUT_MODES[mode]) changed = this.clampTouchLayoutGroup(id) || changed;
    if (changed) saveTouchLayout(this.touchLayoutState);
    if (this.touchLayoutOpen) this.updateTouchLayoutControls();
  }

  private readonly onTouchLayoutViewportChange = (): void => {
    const refresh = (): void => {
      this.applyTouchLayout();
      if (this.touchLayoutOpen) this.syncTouchLayoutEditor();
    };
    refresh();
    if (this.touchLayoutFrame) cancelAnimationFrame(this.touchLayoutFrame);
    // 旋转时 resize 可能早于媒体查询更新，下一帧再按新方向应用一次。
    if (typeof requestAnimationFrame === 'function') {
      this.touchLayoutFrame = requestAnimationFrame(() => {
        this.touchLayoutFrame = 0;
        refresh();
      });
    }
  };

  private readonly onTouchLayoutKeyDown = (event: KeyboardEvent): void => {
    if (!this.touchLayoutOpen || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.closeTouchLayoutEditor();
  };

  private bindTouchLayoutTarget(element: HTMLElement, id: TouchLayoutGroupId): void {
    element.addEventListener('pointerdown', event => this.startTouchLayoutDrag(event, element, id));
    element.addEventListener('pointermove', event => this.moveTouchLayoutDrag(event));
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      element.addEventListener(type, event => this.endTouchLayoutDrag(event));
    }
  }

  private startTouchLayoutDrag(event: PointerEvent, element: HTMLElement, id: TouchLayoutGroupId): void {
    if (!this.touchLayoutOpen || event.button !== 0 || this.touchLayoutDrag ||
      !TOUCH_LAYOUT_MODES[this.currentTouchLayoutMode()].includes(id)) return;
    event.preventDefault();
    event.stopPropagation();
    this.selectTouchLayoutGroup(id);
    const start = this.currentTouchLayoutValue(id);
    this.touchLayoutDrag = {
      pointerId: event.pointerId, id, startX: event.clientX, startY: event.clientY, start: { ...start },
    };
    element.classList.add('dragging');
    try { element.setPointerCapture(event.pointerId); } catch {}
  }

  private moveTouchLayoutDrag(event: PointerEvent): void {
    const drag = this.touchLayoutDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    const mode = this.currentTouchLayoutMode();
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const next = {
      x: drag.start.x + (event.clientX - drag.startX) / width,
      y: drag.start.y + (event.clientY - drag.startY) / height,
      scale: drag.start.scale,
    };
    this.touchLayoutState = updateTouchLayoutValue(this.touchLayoutState, mode, drag.id, next);
    this.writeTouchGroupStyle(drag.id, mode);
    this.clampTouchLayoutGroup(drag.id);
  }

  private endTouchLayoutDrag(event?: PointerEvent): void {
    const drag = this.touchLayoutDrag;
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    this.touchLayoutDrag = null;
    const element = this.touchLayoutElement(drag.id);
    element.classList.remove('dragging');
    try {
      if (element.hasPointerCapture(drag.pointerId)) element.releasePointerCapture(drag.pointerId);
    } catch {}
    saveTouchLayout(this.touchLayoutState);
  }

  private selectTouchLayoutGroup(id: TouchLayoutGroupId): void {
    if (!this.touchLayoutOpen) return;
    this.touchLayoutActive = id;
    for (const group of TOUCH_LAYOUT_GROUPS) {
      this.touchLayoutElement(group).classList.toggle('selected', group === id);
    }
    this.updateTouchLayoutControls();
  }

  private updateTouchLayoutControls(): void {
    const value = this.currentTouchLayoutValue(this.touchLayoutActive);
    this.touchLayoutCurrent.textContent = `已选：${TOUCH_LAYOUT_LABELS[this.touchLayoutActive]}`;
    this.touchLayoutSize.value = `${Math.round(value.scale * 100)}%`;
    this.touchLayoutSize.textContent = this.touchLayoutSize.value;
    this.touchLayoutShrink.disabled = value.scale <= TOUCH_LAYOUT_SCALE_MIN + 1e-6;
    this.touchLayoutGrow.disabled = value.scale >= TOUCH_LAYOUT_SCALE_MAX - 1e-6;
  }

  private scaleTouchLayout(delta: number): void {
    if (!this.touchLayoutOpen) return;
    const id = this.touchLayoutActive;
    const current = this.currentTouchLayoutValue(id);
    const next = adjustTouchLayoutScale(current, delta);
    if (Math.abs(next.scale - current.scale) < 1e-6) return;
    const mode = this.currentTouchLayoutMode();
    this.touchLayoutState = updateTouchLayoutValue(this.touchLayoutState, mode, id, next);
    this.writeTouchGroupStyle(id, mode);
    this.clampTouchLayoutGroup(id);
    saveTouchLayout(this.touchLayoutState);
    this.updateTouchLayoutControls();
  }

  private resetCurrentTouchLayout(): void {
    const mode = this.currentTouchLayoutMode();
    this.touchLayoutState = resetTouchLayoutMode(this.touchLayoutState, mode);
    saveTouchLayout(this.touchLayoutState);
    this.applyTouchLayout();
    this.updateTouchLayoutControls();
  }

  resetTouchLayout(): void {
    this.touchLayoutState = defaultTouchLayout();
    saveTouchLayout(this.touchLayoutState);
    this.applyTouchLayout();
    if (this.touchLayoutOpen) {
      this.touchLayoutActive = 'dock';
      this.syncTouchLayoutEditor();
    }
  }

  private syncTouchLayoutEditor(): void {
    const allowed = TOUCH_LAYOUT_MODES[this.currentTouchLayoutMode()];
    if (!allowed.includes(this.touchLayoutActive)) this.touchLayoutActive = 'dock';
    for (const id of TOUCH_LAYOUT_GROUPS) {
      const element = this.touchLayoutElement(id);
      const target = this.touchLayoutOpen && allowed.includes(id);
      element.classList.toggle('touch-layout-target', target);
      element.classList.toggle('selected', target && id === this.touchLayoutActive);
      if (target) element.dataset.touchLabel = TOUCH_LAYOUT_LABELS[id];
      else delete element.dataset.touchLabel;
    }
    this.touchLayoutTip.textContent = allowed.length > 1
      ? '拖动控件调整位置，点选后可放大或缩小'
      : '拖动底部操作栏调整位置，点选后可放大或缩小';
    this.updateTouchLayoutControls();
  }

  openTouchLayoutEditor(): void {
    if (this.touchLayoutOpen || this.panelOpen || !this.touchLayoutCoarse()) return;
    this.onBeforePanelOpen?.();
    this.touch.cancel();
    this.touchLayoutOpen = true;
    this.touchLayoutActive = 'dock';
    this.el.classList.add('touch-layout-editing');
    this.touchLayoutEditor.hidden = false;
    this.applyTouchLayout();
    this.syncTouchLayoutEditor();
    document.addEventListener('keydown', this.onTouchLayoutKeyDown, true);
    this.onPanelSound?.();
  }

  closeTouchLayoutEditor(sound = true): void {
    if (!this.touchLayoutOpen) return;
    this.endTouchLayoutDrag();
    this.touchLayoutOpen = false;
    this.el.classList.remove('touch-layout-editing');
    this.touchLayoutEditor.hidden = true;
    document.removeEventListener('keydown', this.onTouchLayoutKeyDown, true);
    for (const id of TOUCH_LAYOUT_GROUPS) {
      const element = this.touchLayoutElement(id);
      element.classList.remove('touch-layout-target', 'selected', 'dragging');
      delete element.dataset.touchLabel;
    }
    saveTouchLayout(this.touchLayoutState);
    if (sound) this.onPanelSound?.();
  }

  setInteractHold(text: string | null): void {
    if (!text) { this.interactHold.hidden = true; return; }
    if (this.interactHold.textContent !== text) this.interactHold.textContent = text;
    this.interactHold.hidden = false;
  }

  setInteractTarget(name: string | null): void {
    if (!name) { this.clearInteractButton(); this.interactButton.hidden = true; return; }
    this.interactButton.title = name;
    this.interactButton.setAttribute('aria-label', `按住交互：${name}`);
    this.interactButton.hidden = false;
  }

  private pressInteractButton(event: PointerEvent): void {
    if (event.button !== 0 || this.interactButtonPointer !== null) return;
    const pointerId = event.pointerId;
    this.interactButtonPointer = pointerId;
    this.interactButtonFired = false;
    try { this.interactButton.setPointerCapture(pointerId); } catch {}
    this.interactButton.classList.add('holding');
    this.setInteractHold('继续按住，确认交互…');
    this.interactButtonTimer = setTimeout(() => {
      if (this.interactButtonPointer !== pointerId) return;
      this.interactButtonTimer = null;
      this.interactButtonFired = true;
      this.interactButton.classList.remove('holding');
      this.setInteractHold(null);
      this.onHoldInteract?.();
    }, HOLD_INTERACT_MS);
  }

  private releaseInteractButton(event: PointerEvent, tapHint: boolean): void {
    if (this.interactButtonPointer !== event.pointerId) return;
    const fired = this.interactButtonFired;
    const inside = !tapHint || !document.elementFromPoint ||
      this.interactButton.contains(document.elementFromPoint(event.clientX, event.clientY));
    this.clearInteractButton();
    if (!fired && inside) this.onHoldInteractHint?.();
  }

  private clearInteractButton(): void {
    if (this.interactButtonTimer !== null) { clearTimeout(this.interactButtonTimer); this.interactButtonTimer = null; }
    const pointerId = this.interactButtonPointer;
    this.interactButtonPointer = null;
    this.interactButtonFired = false;
    this.interactButton.classList.remove('holding');
    if (pointerId !== null) {
      try { if (this.interactButton.hasPointerCapture(pointerId)) this.interactButton.releasePointerCapture(pointerId); } catch {}
    }
    if (!this.interactHold.hidden) this.setInteractHold(null);
  }

  private setSoundOn(on: boolean): void {
    this.soundButton.classList.toggle('off', !on);
    this.soundButton.title = on ? '关闭音效' : '开启音效';
    this.soundButton.setAttribute('aria-label', '音效');
    this.soundButton.setAttribute('aria-pressed', String(on));
  }

  setPotionCooldown(readyAt: number): void {
    this.potionReadyAt = readyAt;
    this.updateCooldown(performance.now());
  }

  private setSparkCharge(charge: number): void {
    const label = charge >= SPARK_MAX_STACKS ? '过载' : '星火';
    if (this.sparkLabel.textContent !== label) this.sparkLabel.textContent = label;
    const aria = `${label} ${charge} / ${SPARK_MAX_STACKS}`;
    if (this.sparkLabel.getAttribute('aria-label') !== aria) this.sparkLabel.setAttribute('aria-label', aria);
    for (let index = 0; index < SPARK_MAX_STACKS; index++)
      this.chargePips.children[index]?.classList.toggle('active', index < charge);
  }

  setFirearm(state: FirearmState, now: number): void {
    const def = this.currentWeapon ? ITEMS[this.currentWeapon] : undefined;
    const weapon = def?.weapon;
    if (this.firearm !== state) {
      this.firearm = state;
      if (weapon?.kind === 'pistol') this.updateCooldown(performance.now());
    }
    if (weapon?.kind !== 'pistol') return;
    if (def?.sparkBonus) this.setSparkCharge(state.charge ?? 0);
    const magazineSize = weapon.magazineSize!;
    const reloadMs = weapon.reloadMs!;
    const reloading = state.reloadUntil !== null;
    const left = reloading ? Math.max(0, state.reloadUntil! - now) : 0;
    const text = `${state.rounds} / ${magazineSize} · 备用 ∞`;
    const hint = this.currentHp <= 0 ? '倒地后需要重新装填'
      : reloading ? `换弹中 ${(left / 1000).toFixed(1)} 秒` : state.rounds === 0 ? '等待自动换弹' : `移动可射击与换弹 · 跑射伤害 -${this.level >= 25 ? 10 : 20}%`;
    this.reloadFill.style.width = reloading ? `${Math.round((1 - left / reloadMs) * 100)}%` : '0%';
    updateDisabled(this.reloadButton, this.currentHp <= 0 || reloading || state.rounds >= magazineSize);
    if (this.ammo.textContent === text && this.reloadHint.textContent === hint) return;
    updateText(this.ammo, text);
    updateText(this.reloadHint, hint);
    this.reloadButton.setAttribute('aria-label', `手枪换弹，${text}，${hint}`);
  }

  private updateCooldown(now: number): void {
    const alive = this.currentHp > 0;
    const canHeal = this.currentHp < this.maxHp && now >= this.potionReadyAt;
    const reason = this.currentHp >= this.maxHp ? '生命已满' : now < this.potionReadyAt ? '补给仍在冷却' : '当前无法使用';
    this.bag.setUsability(alive, canHeal, reason, now >= this.potionReadyAt,
      this.classId === 'mage' && this.mana < this.maxMana);
    const state = {
      classId: this.classId, mana: this.mana, maxMana: this.maxMana, spellReadyAt: this.spellReadyAt,
      casting: !!this.mageCast, hp: this.currentHp, maxHp: this.maxHp, level: this.level, items: this.currentItems,
      cooldowns: this.skillCooldowns, potionReadyAt: this.potionReadyAt,
      firearm: this.currentWeapon && ITEMS[this.currentWeapon].weapon?.kind === 'pistol' ? this.firearm : undefined,
    };
    this.actionBar.update(state, now);
    this.touch.update(state, now);
    this.mouseSkills?.update(state, now);
  }

  activateSlot(index: number): void { this.actionBar.activate(index); }
  get editingActions(): boolean { return this.actionBar.editor.open || !!this.mouseSkills?.editor.open; }
  mouseAction(slot: MouseSlot): MouseAction { return this.mouseSkills.actionAt(slot); }

  private updateWeaponPower(): void {
    const damage = attackDamage(this.currentWeapon, this.currentEnhances.mainHand, this.classId);
    this.weaponPower.textContent = `攻击力 ${levelDamage(damage, this.level)}`;
  }

  setBanner(text: string | null, kind: 'notice' | 'death' = 'notice'): void {
    if (this.bannerTimer !== null) clearTimeout(this.bannerTimer);
    this.bannerTimer = null;
    const next = text ?? '';
    updateText(this.bannerText, next);
    updateHidden(this.banner, !next);
    this.bannerIcon.style.display = kind === 'death' ? '' : 'none';
    if (next && kind === 'notice') {
      this.bannerTimer = setTimeout(() => this.setBanner(null), BANNER_NOTICE_MS);
    }
  }

  showDropTooltip(id: number, item: ItemId, count: number, x: number, y: number, info?: import('@mmo/shared').DropInfo): void {
    this.itemTooltip.hover(id, { item, count, gem: info?.gem, enhance: info?.enhance, affixes: info?.affixes }, x, y);
  }

  hideItemTooltip(owner?: number): void {
    this.itemTooltip.hide(owner);
  }

  setBossStatus(text: string | null, title = '', alive = false, enraged = false): void {
    if (this.bossName.textContent !== title) this.bossName.textContent = title;
    if (this.bossText.textContent !== (text ?? '')) this.bossText.textContent = text ?? '';
    const hidden = !text;
    if (this.boss.hidden !== hidden) this.boss.hidden = hidden;
    this.boss.classList.toggle('alive', alive);
    this.boss.classList.toggle('enraged', enraged);
  }

  /** 地图自己节流重绘，诊断文字每半秒更新。 */
  frame(now: number, data: HudData): void {
    this.targetMenu.update();
    this.setStatus.update(now, data.serverNow ?? now);
    this.party.update(data.serverNow ?? now);
    this.updateCooldown(now);
    this.minimap.update(now, data.x, data.z, data.yaw, data.dayPhase);
    this.worldMap.setPlayer(data.x, data.z, data.yaw);
    this.frames++;
    const elapsed = now - this.lastUpdate;
    if (elapsed < UPDATE_MS) return;
    const fps = Math.round((this.frames * 1000) / elapsed);
    this.frames = 0;
    this.lastUpdate = now;
    const values = [
      `${Math.round(data.rtt)} ms`,
      `${data.players} 人 ${data.monsters} 怪`,
      `${data.x.toFixed(1)}, ${data.z.toFixed(1)}`,
      String(data.corrections),
      String(fps),
    ];
    for (const [index, value] of values.entries()) updateText(this.statusValues[index], value);
  }
}

function keyHint(key: string): HTMLElement {
  const hint = uiText('hud-key', key);
  hint.setAttribute('aria-hidden', 'true');
  return hint;
}
