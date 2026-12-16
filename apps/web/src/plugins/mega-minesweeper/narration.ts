// 大屏竞技扫雷的法官播报与音效：阶段快照对比 + 本人 minesweeper_delta 增量 → StageBeat[]（纯函数）。
import type { MegaMinesweeperDeltaEventPayload, MegaMinesweeperSnapshot } from '@online/shared';
import { championBeat, type StageBeat } from '../../lib/stage-fx';
import { MINESWEEPER_MODE_SHORT_ZH } from './view-model';

/** 一次翻开至少这么多格视为「大片泛洪」，改放阶梯琶音。 */
export const CASCADE_MIN_CELLS = 5;

export function minesweeperBeats(prev: MegaMinesweeperSnapshot, next: MegaMinesweeperSnapshot): StageBeat[] {
  if (prev.roundId === next.roundId && prev.phase === next.phase) return [];
  switch (next.phase) {
    case 'PLAYING':
      return [
        {
          speak: '扫雷竞技开始！',
          clips: ['ms_start'],
          persona: 'party',
          interrupt: true,
          cue: 'ui_confirm',
          banner: { theme: 'quest_ok', title: '扫雷竞技开始', subtitle: MINESWEEPER_MODE_SHORT_ZH[next.config.mode] },
        },
      ];
    case 'RESULT': {
      const winners = next.players.filter((p) => next.winnerPlayerIds.includes(p.playerId));
      return [championBeat(winners, next.myPlayerId)];
    }
    case 'LOBBY':
      return [];
  }
}

/** 只对本人的操作出声：别人的翻格 / 插旗不打扰（阵地战里会非常密集）。 */
export function minesweeperDeltaBeats(p: MegaMinesweeperDeltaEventPayload, myPlayerId: string): StageBeat[] {
  if (p.actorPlayerId !== myPlayerId) return [];
  switch (p.action) {
    case 'reveal':
    case 'chord':
      return p.changedCells.length >= CASCADE_MIN_CELLS ? [{ cue: 'mine_cascade', cueStrength: p.changedCells.length }] : [{ cue: 'mine_reveal' }];
    case 'flag_correct':
      return [{ cue: 'mine_flag' }];
    case 'flag_wrong':
      return [{ cue: 'mine_wrong_flag' }];
    case 'mine_exploded': {
      const seconds = p.explosion ? Math.max(1, Math.round((p.explosion.stunnedUntil - p.timestamp) / 1000)) : null;
      return [
        {
          cue: 'mine_explode',
          impact: { tone: 'red', shake: true },
          speak: seconds ? `踩到地雷，眩晕${seconds}秒` : '踩到地雷',
          clips: ['ms_mine_exploded'],
          dynamic: true,
          persona: 'party',
          interrupt: true,
          tone: 'danger',
        },
      ];
    }
  }
}
