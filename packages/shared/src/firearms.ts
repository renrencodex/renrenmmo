/** 枪械不再有弹匣和装填；这里只保留法师魔铳的星火，不能从 hit 推算。 */
export interface FirearmState {
  /** 魔铳星火 0–3；法杖和普通枪始终为 0。 */
  charge?: number;
  /** 最后一层星火何时熄灭，使用服务器时钟；没有星火时省略。 */
  chargeUntil?: number | null;
}
