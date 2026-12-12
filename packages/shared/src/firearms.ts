/** 本次世界会话的弹匣，不是物品存档；只能从可靠消息更新，不能从 hit 推算。 */
export interface FirearmState {
  rounds: number;
  /** 服务器时钟；null 表示没有装填。 */
  reloadUntil: number | null;
  /** 魔铳星火 0–3；法杖和普通枪始终为 0。 */
  charge?: number;
  /** 最后一层星火何时熄灭，使用服务器时钟；没有星火时省略。 */
  chargeUntil?: number | null;
}
