import type { ChestState } from '@mmo/shared';

/** 初次同步、重连和重复广播均不重放领取特效。 */
export function chestOpened(before: ChestState | undefined, after: ChestState): boolean {
  return !!before && after.phase === 'cooldown' && after.generation > before.generation;
}
