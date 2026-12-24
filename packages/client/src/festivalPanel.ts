import {
  ACHIEVEMENTS, DAILY_CHEST_REWARDS, DAILY_GOALS, DAILY_STREAK_MILESTONES, FESTIVAL_ERRORS,
  IMPRINT_MILESTONES, MONTHLY_GOAL_WEEKS, NEWYEAR_DATE_RANGE, NEWYEAR_DAILY_POINTS, NEWYEAR_DAYS, NEWYEAR_END,
  NEWYEAR_FORTUNES, NEWYEAR_SHOP, NEWYEAR_SIGN_REWARDS, NEWYEAR_TASKS, NEWYEAR_WORLD_TIERS, TITLE_NAMES, WEEKLY_BONUS_THRESHOLDS,
  achievementTierReady, achievementValue, dailyChestReady, imprintMilestoneReady, imprintPoints, milestoneAvailable,
  newYearDailyClaimedPoints, newYearFortuneIndex, newYearReadyTaskIndexes, newYearReadyTaskPoints, newYearSignDay,
  newYearTaskProgress, newYearTaskReady, newyearActive, newyearEndsAt, newyearDay,
} from '@mmo/shared';
import type { FestivalErrorReason, FestivalOp, FestivalReward, QuestSnapshot, TitleId } from '@mmo/shared';
import type { Hud } from './hud';
import { itemIcon, uiIcon } from './ui';

type PanelHud = Pick<Hud, 'onBeforePanelOpen' | 'hideItemTooltip' | 'closePanels' | 'setExternalPanel'>;
export type FestivalRequest = { t: 'festival'; op: FestivalOp; a?: number; b?: number };
type Page = 'daily' | 'newyear' | 'imprint' | 'weekly';

const TABS: Record<Page, string> = { daily: '晨钟', newyear: '新岁', imprint: '印记', weekly: '悬赏' };

function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}

function textReward(reward: FestivalReward | undefined): HTMLElement {
  const row = node('div', 'festival-reward');
  if (!reward) return row;
  if (reward.gold) {
    const span = node('span', 'festival-reward-item');
    span.append(itemIcon('gold'), document.createTextNode(`${reward.gold}`));
    row.append(span);
  }
  if (reward.sigils) {
    const span = node('span', 'festival-reward-item');
    span.append(itemIcon('battle_sigil'), document.createTextNode(`×${reward.sigils}`));
    row.append(span);
  }
  if (reward.embers) {
    const span = node('span', 'festival-reward-item');
    span.append(itemIcon('dragon_ember'), document.createTextNode(`×${reward.embers}`));
    row.append(span);
  }
  for (const item of reward.items ?? []) {
    const span = node('span', 'festival-reward-item');
    span.append(itemIcon(item.id), document.createTextNode(`×${item.count}`));
    row.append(span);
  }
  if (reward.sparks) row.append(node('span', 'festival-reward-spark', `积分 +${reward.sparks}`));
  return row;
}

function button(text: string, action: () => void, cls = 'festival-btn'): HTMLButtonElement {
  const el = node('button', cls, text);
  el.type = 'button';
  el.onclick = action;
  return el;
}

function titleName(id: TitleId): string {
  return TITLE_NAMES[id];
}

/** 判断当前是否有可领取的盼头或活动奖励，用于入口红点。 */
export function festivalRewardReady(state: QuestSnapshot | null, worldSparks: number, now = Date.now()): boolean {
  if (!state) return false;
  const { meta, newyear, weekly } = state;
  if (DAILY_GOALS.some((goal, i) => (meta.daily.progress[i] ?? 0) >= goal.target && !meta.daily.claimedGoals.includes(i))) return true;
  if (DAILY_CHEST_REWARDS.some((_, i) => dailyChestReady(meta.daily, i))) return true;
  if (DAILY_STREAK_MILESTONES.some((m) => milestoneAvailable(meta.streak, meta.streakClaimed, m.day))) return true;
  if (ACHIEVEMENTS.some((def) => def.tiers.some((_, tier) => achievementTierReady(meta, def.id, tier)))) return true;
  if (IMPRINT_MILESTONES.some((_, i) => imprintMilestoneReady(meta, i))) return true;
  if (meta.monthly.weeks.length >= MONTHLY_GOAL_WEEKS && !meta.monthly.claimed) return true;
  if (WEEKLY_BONUS_THRESHOLDS.some((threshold) => weekly.delivered.length >= threshold && !weekly.bonusClaimed.includes(threshold))) return true;
  if (newyearActive(now)) {
    const day = newYearSignDay(now);
    if (day >= 0 && !newyear.signDays.includes(day)) return true;
    const fortuneDay = newYearFortuneIndex(now);
    if (fortuneDay >= 0 && !newyear.fortuneDays.includes(fortuneDay)) return true;
    if (NEWYEAR_TASKS.some((_, i) => newYearTaskReady(newyear, i))) return true;
    if (NEWYEAR_WORLD_TIERS.some((tier, i) => worldSparks >= tier.need && !newyear.worldClaimed.includes(i))) return true;
  }
  return false;
}

/** 「盼头」总面板：每日晨钟、元旦「岁启新元」、河谷印记与周常回馈。 */
export class FestivalPanel {
  private readonly dialog = node('dialog', 'game-panel story-dialog festival-panel');
  private readonly content = node('div', 'festival-content');
  private readonly nav = node('nav', 'festival-tabs');
  private readonly message = node('div', 'festival-message');
  private tab: Page = 'daily';
  private state: QuestSnapshot | null = null;
  private worldSparks = 0;
  private messageTimer?: number;
  onBadge?: (ready: boolean) => void;

  constructor(
    private readonly hud: PanelHud,
    private readonly send: (msg: FestivalRequest) => boolean,
    private readonly getState: () => QuestSnapshot | null,
    private readonly getWorldSparks: () => number,
  ) {
    const header = node('header', 'panel-header');
    const title = node('h2', 'panel-title', '新岁盼头');
    title.id = 'festival-title';
    this.dialog.setAttribute('aria-labelledby', title.id);
    const close = button('', () => this.close(), 'panel-close');
    close.ariaLabel = '关闭新岁盼头';
    close.append(uiIcon('close'));
    header.append(title, close);
    for (const key of Object.keys(TABS) as Page[]) {
      const tab = button(TABS[key], () => this.select(key), 'festival-tab');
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

  show(tab: Page = this.tab): void {
    this.hud.onBeforePanelOpen?.();
    this.hud.hideItemTooltip();
    this.hud.closePanels();
    this.state = this.getState();
    this.worldSparks = this.getWorldSparks();
    this.tab = tab;
    this.message.textContent = '';
    this.content.scrollTop = 0;
    this.dialog.showModal();
    this.hud.setExternalPanel(true);
    this.render();
  }

  close(): void {
    if (!this.open) return;
    this.dialog.close();
    this.hud.setExternalPanel(false);
    this.onBadge?.(festivalRewardReady(this.getState(), this.getWorldSparks()));
  }

  dispose(): void {
    if (this.messageTimer !== undefined) window.clearTimeout(this.messageTimer);
    this.messageTimer = undefined;
    this.close();
    this.dialog.remove();
  }

  setState(state: QuestSnapshot): void {
    this.state = state;
    this.worldSparks = this.getWorldSparks();
    this.onBadge?.(festivalRewardReady(state, this.worldSparks));
    if (this.open) this.render();
  }

  setWorld(sparks: number): void {
    this.worldSparks = sparks;
    this.onBadge?.(festivalRewardReady(this.state ?? this.getState(), sparks));
    if (this.open && this.tab === 'newyear') this.render();
  }

  error(reason: FestivalErrorReason): void {
    this.showMessage(FESTIVAL_ERRORS[reason] ?? '操作没有成功，请稍后再试。');
  }

  private showMessage(text: string): void {
    this.message.textContent = text;
    if (this.messageTimer !== undefined) window.clearTimeout(this.messageTimer);
    this.messageTimer = window.setTimeout(() => { this.message.textContent = ''; this.messageTimer = undefined; }, 4200);
  }

  private select(tab: Page): void {
    this.tab = tab;
    this.message.textContent = '';
    this.content.scrollTop = 0;
    this.render();
  }

  private act(op: FestivalOp, a?: number, b?: number): void {
    const sent = this.send({ t: 'festival', op, ...(a === undefined ? {} : { a }), ...(b === undefined ? {} : { b }) });
    if (!sent) this.showMessage('当前无法发送请求，请稍后再试。');
  }

  private render(): void {
    const state = this.state ?? this.getState();
    if (!state) {
      this.content.replaceChildren(node('p', 'festival-empty', '正在读取新岁进度…'));
      return;
    }
    this.dialog.dataset.section = this.tab;
    for (const tab of this.nav.querySelectorAll<HTMLButtonElement>('button')) {
      tab.setAttribute('aria-pressed', String(tab.dataset.page === this.tab));
    }
    const scroll = this.content.scrollTop;
    const body = this.tab === 'daily' ? this.renderDaily(state)
      : this.tab === 'newyear' ? this.renderNewYear(state)
        : this.tab === 'imprint' ? this.renderImprint(state) : this.renderWeekly(state);
    this.content.replaceChildren(body);
    this.content.scrollTop = scroll;
  }

  private sectionHead(title: string, note: string): HTMLElement {
    const head = node('div', 'festival-head');
    head.append(node('h3', 'festival-heading', title), node('p', 'festival-note', note));
    return head;
  }

  private progress(value: number, max: number): HTMLElement {
    const bar = node('div', 'festival-progress');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(max));
    bar.setAttribute('aria-valuenow', String(value));
    const fill = node('div', 'festival-progress-fill');
    fill.style.width = `${max <= 0 ? 0 : Math.min(100, Math.round(value / max * 100))}%`;
    bar.append(fill);
    return bar;
  }

  private card(cls: string): HTMLElement {
    const card = node('article', `festival-card ${cls}`);
    return card;
  }

  private renderDaily(state: QuestSnapshot): HTMLElement {
    const meta = state.meta;
    const root = node('div', 'festival-page');
    root.append(this.sectionHead('每日晨钟', `今日完成 ${DAILY_GOALS.filter((goal, i) => (meta.daily.progress[i] ?? 0) >= goal.target).length} / ${DAILY_GOALS.length} 项 · 连续活跃 ${meta.streak} 天（累计 ${meta.activeDays} 天）`));
    const goals = node('div', 'festival-list');
    DAILY_GOALS.forEach((goal, index) => {
      const progress = meta.daily.progress[index] ?? 0;
      const claimed = meta.daily.claimedGoals.includes(index);
      const card = this.card('festival-goal');
      const info = node('div', 'festival-card-main');
      info.append(node('strong', 'festival-card-title', goal.name), node('span', 'festival-card-desc', goal.desc));
      info.append(this.progress(progress, goal.target));
      const label = node('span', 'festival-progress-text', `${progress} / ${goal.target}`);
      info.append(label, textReward(goal.reward));
      const action = button(claimed ? '已领取' : progress >= goal.target ? '领取' : '未完成',
        () => this.act('dailyGoal', index), 'festival-btn');
      action.disabled = claimed || progress < goal.target;
      card.append(info, action);
      goals.append(card);
    });
    root.append(goals);

    const chest = node('div', 'festival-row');
    DAILY_CHEST_REWARDS.forEach((entry, index) => {
      const claimed = meta.daily.claimedChests.includes(index);
      const ready = dailyChestReady(meta.daily, index);
      const card = this.card('festival-mini');
      card.append(node('strong', 'festival-card-title', `晨钟宝箱 · ${entry.need} 项完成`));
      card.append(textReward(entry.reward));
      const action = button(claimed ? '已领取' : ready ? '开启宝箱' : `差 ${Math.max(0, entry.need - DAILY_GOALS.filter((goal, i) => (meta.daily.progress[i] ?? 0) >= goal.target).length)} 项`,
        () => this.act('dailyChest', index));
      action.disabled = claimed || !ready;
      card.append(action);
      chest.append(card);
    });
    root.append(chest);

    const streak = node('div', 'festival-row');
    DAILY_STREAK_MILESTONES.forEach((entry, index) => {
      const claimed = meta.streakClaimed.includes(entry.day);
      const ready = milestoneAvailable(meta.streak, meta.streakClaimed, entry.day);
      const card = this.card('festival-mini');
      card.append(node('strong', 'festival-card-title', `连续活跃 ${entry.day} 天`));
      card.append(this.progress(meta.streak, entry.day), textReward(entry.reward));
      const action = button(claimed ? '已领取' : ready ? '领取' : `连续 ${meta.streak} / ${entry.day} 天`, () => this.act('dailyStreak', index));
      action.disabled = claimed || !ready;
      card.append(action);
      streak.append(card);
    });
    root.append(streak);

    const monthly = this.card('festival-monthly');
    const monthlyInfo = node('div', 'festival-card-main');
    monthlyInfo.append(node('strong', 'festival-card-title', '月度全清大礼'),
      node('span', 'festival-card-desc', `本月完成 ${MONTHLY_GOAL_WEEKS} 次周常全清（每周交付 6 条悬赏）即可领取。本月已记 ${meta.monthly.weeks.length} / ${MONTHLY_GOAL_WEEKS} 周。`));
    monthlyInfo.append(this.progress(meta.monthly.weeks.length, MONTHLY_GOAL_WEEKS), textReward({ gold: 888, sigils: 8, embers: 2, items: [{ id: 'gold_key', count: 1 }, { id: 'forge_ingot', count: 3 }] }));
    const monthlyBtn = button(meta.monthly.claimed ? '本月已领取' : '领取月度大礼', () => this.act('monthly'));
    monthlyBtn.disabled = meta.monthly.claimed || meta.monthly.weeks.length < MONTHLY_GOAL_WEEKS;
    monthly.append(monthlyInfo, monthlyBtn);
    root.append(monthly);
    return root;
  }

  private renderNewYear(state: QuestSnapshot): HTMLElement {
    const now = Date.now();
    const active = newyearActive(now);
    const day = newyearDay(now);
    const signDay = newYearSignDay(now);
    const fortuneDay = newYearFortuneIndex(now);
    const fortune = fortuneDay >= 0 ? NEWYEAR_FORTUNES[fortuneDay] : undefined;
    const ny = state.newyear;
    const root = node('div', 'festival-page');
    const claimedPoints = newYearDailyClaimedPoints(ny);
    const readyTasks = active ? newYearReadyTaskIndexes(ny) : [];
    const readyPoints = active ? newYearReadyTaskPoints(ny) : 0;
    const worldReady = active
      ? NEWYEAR_WORLD_TIERS.filter((tier, index) => this.worldSparks >= tier.need && !ny.worldClaimed.includes(index)).length
      : 0;
    const signReady = active && signDay >= 0 && !ny.signDays.includes(signDay);
    const fortuneReady = active && !!fortune && !ny.fortuneDays.includes(fortuneDay);
    const banner = node('div', 'festival-banner');
    banner.append(node('strong', 'festival-banner-title', '岁启新元 · 元旦限定'),
      node('span', 'festival-banner-sub', active ? `元旦三天活动 · 第 ${day + 1} / ${NEWYEAR_DAYS} 天 · 我的积分 ${ny.sparks}` : `活动时间 ${NEWYEAR_DATE_RANGE} · 我的积分 ${ny.sparks}`),
      node('span', 'festival-banner-note', active ? `今日任务已领 ${claimedPoints} / ${NEWYEAR_DAILY_POINTS} 积分 · 每日签到与瑞签可领 · 距结束还有 ${Math.max(0, Math.ceil((newyearEndsAt() - now) / 3600_000))} 小时` : now < NEWYEAR_END ? '2027 年 1 月 1 日 00:00 开启，做满一天可兑头像框和称号，三天做完兑换坐骑。' : '活动结束后仍可佩戴已获得的头像框、称号与坐骑。'));
    root.append(banner);

    const jumps = node('nav', 'festival-jumps');
    jumps.setAttribute('aria-label', '新岁页面分区');
    const jump = (label: string, targetId: string, marker?: 'dot' | number) => {
      const el = button(label, () => {
        this.content.querySelector<HTMLElement>(`#${targetId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 'festival-jump');
      el.dataset.jump = targetId;
      if (marker === 'dot') {
        el.append(node('span', 'festival-jump-dot'));
        el.setAttribute('aria-label', `${label}，今日可领`);
      } else if (typeof marker === 'number' && marker > 0) {
        el.append(node('span', 'festival-jump-count', String(marker)));
        el.setAttribute('aria-label', `${label}，${marker} 项可领`);
      }
      return el;
    };
    jumps.append(
      jump('签到', 'festival-sign', signReady ? 'dot' : undefined),
      jump('瑞签', 'festival-fortune', fortuneReady ? 'dot' : undefined),
      jump('任务', 'festival-tasks', readyTasks.length),
      jump('兑换', 'festival-shop'),
      jump('全服', 'festival-world', worldReady),
    );
    root.append(jumps);

    const dailyGrid = node('div', 'festival-daily');
    const signWrap = this.card('festival-sign');
    signWrap.id = 'festival-sign';
    signWrap.append(node('strong', 'festival-card-title', '三日签到'));
    const signGrid = node('div', 'festival-sign-grid');
    NEWYEAR_SIGN_REWARDS.forEach((reward, index) => {
      const signed = ny.signDays.includes(index);
      const today = active && signDay === index;
      const cell = node('div', `festival-sign-day${signed ? ' signed' : ''}${today ? ' today' : ''}`);
      cell.append(node('span', 'festival-sign-day-label', `第 ${index + 1} 天`));
      cell.append(textReward(reward));
      if (today && !signed) cell.append(button('签到领取', () => this.act('newyearSign')));
      else cell.append(node('span', 'festival-sign-state', signed ? '已签到' : !active ? (now < NEWYEAR_END ? '未开始' : '已结束') : signDay > index ? '已错过' : '未到日期'));
      signGrid.append(cell);
    });
    signWrap.append(signGrid);

    const fortuneClaimed = fortuneDay >= 0 && ny.fortuneDays.includes(fortuneDay);
    const fortuneCard = this.card(`festival-fortune${fortuneClaimed ? ' is-claimed' : ''}${fortuneReady ? ' is-ready' : ''}`);
    fortuneCard.id = 'festival-fortune';
    const fortuneHead = node('div', 'festival-fortune-head');
    fortuneHead.append(node('span', 'festival-fortune-seal', '签'));
    const fortuneInfo = node('div', 'festival-card-main');
    fortuneInfo.append(node('strong', 'festival-card-title', '今日瑞签'));
    if (fortune) fortuneInfo.append(node('span', 'festival-fortune-title', fortune.title));
    else fortuneInfo.append(node('span', 'festival-card-desc', active ? '今日已解签。' : now < NEWYEAR_END ? '活动开启后每日可解一次。' : '活动已结束。'));
    fortuneHead.append(fortuneInfo);
    fortuneCard.append(fortuneHead);
    if (fortune) {
      fortuneCard.append(node('p', 'festival-fortune-line', `“${fortune.line}”`), textReward(fortune.reward));
      if (active) {
        const fortuneBtn = button(fortuneClaimed ? '已解签' : '解签领礼', () => this.act('newyearFortune'), 'festival-btn');
        fortuneBtn.disabled = fortuneClaimed;
        fortuneCard.append(fortuneBtn);
      } else {
        fortuneCard.append(node('span', 'festival-sign-state', fortuneClaimed ? '已解签' : '已结束'));
      }
    }
    dailyGrid.append(signWrap, fortuneCard);
    root.append(dailyGrid);

    const taskSummary = this.card('festival-tasks-summary');
    const summaryHead = node('div', 'festival-summary-head');
    const summaryInfo = node('div', 'festival-card-main');
    summaryInfo.append(
      node('strong', 'festival-card-title', `今日活动任务 · 已领 ${claimedPoints} / ${NEWYEAR_DAILY_POINTS} 积分`),
      node('p', 'festival-card-desc', '每日 0 点重置，每项每天可完成一次。做满一天共 100 积分，可兑换头像框「岁启金环」和称号「岁启新元」；坐骑「岁焰瑞牛」需要 210 积分，三天全部做完才够兑换。'));
    const claimAll = button(
      !active ? (now < NEWYEAR_END ? '未开始' : '已结束') : readyTasks.length ? `一键领取 +${readyPoints} 积分` : ny.taskClaimed.length >= NEWYEAR_TASKS.length ? '今日已领完' : '暂无可领',
      () => this.act('newyearClaimAll'), 'festival-btn festival-claim-all');
    claimAll.disabled = !active || readyTasks.length === 0;
    summaryHead.append(summaryInfo, claimAll);
    taskSummary.append(summaryHead, this.progress(claimedPoints, NEWYEAR_DAILY_POINTS));
    const lanternRow = node('div', 'festival-lantern-row');
    const litCount = Math.min(NEWYEAR_TASKS.length, ny.taskClaimed.length);
    lanternRow.append(node('span', 'festival-lantern-label', `今日彩灯 ${litCount} / ${NEWYEAR_TASKS.length}`));
    const lanterns = node('div', 'festival-lanterns');
    lanterns.setAttribute('aria-label', `今日彩灯 ${litCount} / ${NEWYEAR_TASKS.length} 已点亮`);
    NEWYEAR_TASKS.forEach((task, index) => {
      const claimed = ny.taskClaimed.includes(index);
      const ready = readyTasks.includes(index);
      const lantern = node('span', `festival-lantern${claimed ? ' lit' : ready ? ' is-ready' : ''}`);
      lantern.title = task.name;
      lanterns.append(lantern);
    });
    lanternRow.append(lanterns);
    taskSummary.append(lanternRow);

    const taskBlock = node('div', 'festival-block');
    taskBlock.id = 'festival-tasks';
    taskBlock.append(this.sectionHead('今日活动任务', '击杀、拾取、开箱、悬赏、委托与强化都会自动累计进度；每日 0 点重置，完成后点击领取，或一键领走今天已完成的积分。'));
    taskBlock.append(taskSummary);
    const tasks = node('div', 'festival-list');
    NEWYEAR_TASKS.forEach((task, index) => {
      const progress = newYearTaskProgress(ny, index);
      const claimed = ny.taskClaimed.includes(index);
      const ready = active && newYearTaskReady(ny, index);
      const card = this.card(`festival-task${ready ? ' is-ready' : ''}${claimed ? ' is-claimed' : ''}`);
      const info = node('div', 'festival-card-main');
      info.append(node('strong', 'festival-card-title', task.name), node('span', 'festival-card-desc', task.desc));
      info.append(this.progress(progress, task.target));
      info.append(node('span', 'festival-progress-text', claimed ? `${task.target} / ${task.target} · 已领取` : `${progress} / ${task.target}`));
      info.append(textReward({ sparks: task.sparks }));
      const action = button(claimed ? '已领取' : ready ? `领取 +${task.sparks} 积分` : active ? '进行中' : now < NEWYEAR_END ? '未开始' : '已结束', () => this.act('newyearTask', index));
      action.disabled = claimed || !ready;
      card.append(info, action);
      tasks.append(card);
    });
    taskBlock.append(tasks);
    root.append(taskBlock);

    const mountOwned = ny.shopBought.includes('mount');
    const mountHint = mountOwned ? '已拥有坐骑'
      : !active ? ''
        : ny.sparks >= 210 ? '已可兑换坐骑「岁焰瑞牛」' : `距离坐骑「岁焰瑞牛」还差 ${210 - ny.sparks} 积分`;
    const shop = node('div', 'festival-shop');
    NEWYEAR_SHOP.forEach((item, index) => {
      const owned = item.unique && ny.shopBought.includes(item.id);
      const affordable = active && ny.sparks >= item.cost && !owned;
      const card = this.card('festival-shop-card');
      const icon = node('span', 'festival-shop-icon', item.icon);
      const info = node('div', 'festival-card-main');
      info.append(node('strong', 'festival-card-title', item.name), node('span', 'festival-card-desc', item.desc));
      if (item.reward) info.append(textReward(item.reward));
      const action = button(owned ? '已拥有' : `${item.cost} 积分兑换`, () => this.act('newyearShop', index));
      action.disabled = !affordable;
      card.append(icon, info, action);
      shop.append(card);
    });
    const shopBlock = node('div', 'festival-block');
    shopBlock.id = 'festival-shop';
    shopBlock.append(this.sectionHead('积分兑换', `我的积分 ${ny.sparks}${mountHint ? ` · ${mountHint}` : ''} · 限定外观永不过期，高级材料可重复兑换。兑换的外观请到游戏菜单「账号」页佩戴或骑乘。`));
    shopBlock.append(shop);
    root.append(shopBlock);

    const world = this.card('festival-world');
    world.append(node('strong', 'festival-card-title', `全服积分 · ${this.worldSparks}`),
      node('p', 'festival-card-desc', '活动期间所有玩家获得的积分都会点亮全服进度，达标后每人都能领一份嘉奖。'));
    world.append(this.progress(this.worldSparks, NEWYEAR_WORLD_TIERS[NEWYEAR_WORLD_TIERS.length - 1]!.need));
    const worldRow = node('div', 'festival-row');
    NEWYEAR_WORLD_TIERS.forEach((tier, index) => {
      const claimed = ny.worldClaimed.includes(index);
      const ready = active && this.worldSparks >= tier.need && !claimed;
      const cell = this.card('festival-mini');
      cell.append(node('strong', 'festival-card-title', `${tier.label} · ${tier.need}`), textReward(tier.reward));
      const action = button(claimed ? '已领取' : ready ? '领取' : `${this.worldSparks} / ${tier.need}`, () => this.act('newyearWorld', index));
      action.disabled = claimed || !ready;
      cell.append(action);
      worldRow.append(cell);
    });
    world.append(worldRow);
    const worldBlock = node('div', 'festival-block');
    worldBlock.id = 'festival-world';
    worldBlock.append(this.sectionHead('全服共庆', '所有人的活动积分都会推进全服进度；达到档位后在这里领取嘉奖。'), world);
    root.append(worldBlock);
    return root;
  }

  private renderImprint(state: QuestSnapshot): HTMLElement {
    const meta = state.meta;
    const points = imprintPoints(meta);
    const root = node('div', 'festival-page');
    root.append(this.sectionHead('河谷印记', `印记点 ${points} · 六类长期成就随日常游玩自然累积，领取成就后获得印记点。`));
    const pointHead = node('div', 'festival-points');
    pointHead.append(node('strong', 'festival-points-value', `${points}`), node('span', 'festival-points-label', '印记点'));
    const milestones = node('div', 'festival-row');
    IMPRINT_MILESTONES.forEach((milestone, index) => {
      const claimed = meta.imprintClaimed.includes(milestone.points);
      const ready = imprintMilestoneReady(meta, index);
      const card = this.card('festival-mini');
      card.append(node('strong', 'festival-card-title', `${milestone.points} 分里程碑`), textReward(milestone.reward));
      if (milestone.unlockTitle) card.append(node('span', 'festival-card-desc', `解锁称号「${titleName(milestone.unlockTitle)}」`));
      const action = button(claimed ? '已领取' : ready ? '领取' : `${points} / ${milestone.points} 分`, () => this.act('imprint', index));
      action.disabled = claimed || !ready;
      card.append(action);
      milestones.append(card);
    });
    root.append(pointHead, milestones);

    const list = node('div', 'festival-list');
    ACHIEVEMENTS.forEach((def, defIndex) => {
      const value = achievementValue(meta, def.id);
      const card = this.card('festival-achievement');
      const head = node('div', 'festival-card-main');
      head.append(node('strong', 'festival-card-title', `${def.icon} ${def.name}`), node('span', 'festival-card-desc', `${def.desc} · 当前 ${value}`));
      card.append(head);
      const tiers = node('div', 'festival-tiers');
      def.tiers.forEach((tier, tierIndex) => {
        const claimed = meta.achievements.includes(`${def.id}:${tierIndex}`);
        const ready = achievementTierReady(meta, def.id, tierIndex);
        const row = node('div', 'festival-tier');
        row.append(node('span', 'festival-tier-progress', `${Math.min(value, tier.target)} / ${tier.target} · ${tier.points} 印记`), textReward(tier.reward));
        const action = button(claimed ? '已领' : ready ? '领取' : '未达成', () => this.act('achieve', defIndex, tierIndex), 'festival-btn small');
        action.disabled = claimed || !ready;
        row.append(action);
        tiers.append(row);
      });
      card.append(tiers);
      list.append(card);
    });
    root.append(list);
    return root;
  }

  private renderWeekly(state: QuestSnapshot): HTMLElement {
    const weekly = state.weekly;
    const meta = state.meta;
    const delivered = weekly.delivered.length;
    const root = node('div', 'festival-page');
    root.append(this.sectionHead('周常回馈', `本周已交付 ${delivered} / 6 条悬赏。在悬赏官处交付后，回到这里领取追加奖励。`));
    root.append(this.progress(delivered, 6));
    const row = node('div', 'festival-row');
    WEEKLY_BONUS_THRESHOLDS.forEach((threshold) => {
      const claimed = weekly.bonusClaimed.includes(threshold);
      const ready = delivered >= threshold && !claimed;
      const reward: FestivalReward = threshold === 3
        ? { gold: 140 + (state.weekly.levels[0] ?? 1) * 6, sigils: 3 }
        : { gold: 260 + (state.weekly.levels[0] ?? 1) * 10, sigils: 5, embers: 1 };
      const card = this.card('festival-mini');
      card.append(node('strong', 'festival-card-title', `交付 ${threshold} 单`), textReward(reward));
      const action = button(claimed ? '已领取' : ready ? '领取追加奖励' : `${delivered} / ${threshold} 单`, () => this.act('weeklyBonus', threshold));
      action.disabled = claimed || !ready;
      card.append(action);
      row.append(card);
    });
    root.append(row);
    const monthly = this.card('festival-monthly');
    monthly.append(node('strong', 'festival-card-title', '月度全清进度'),
      node('span', 'festival-card-desc', `交付满 6 单记为一次全清，本月 ${meta.monthly.weeks.length} / ${MONTHLY_GOAL_WEEKS} 周。月度大礼在「晨钟」页领取。`));
    root.append(monthly);
    return root;
  }
}