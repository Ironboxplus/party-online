// 火拼泡泡龙的法官播报与舞台特效：阶段快照对比 + 本人连击 → StageBeat[]（纯函数）。
// 发射、消除、塌方、炸弹等逐发音效仍由 sound.ts（经全局音景引擎合成）在特效引擎里触发。
import type { BubbleBattleSnapshot } from '@online/shared';
import { championBeat, type StageBeat } from '../../lib/stage-fx';

/** 连击达到这个数才点亮剧场连击光晕。 */
export const COMBO_GLOW_MIN = 3;

export function bubbleBeats(prev: BubbleBattleSnapshot, next: BubbleBattleSnapshot): StageBeat[] {
  const phaseChanged = prev.roundId !== next.roundId || prev.phase !== next.phase;
  if (phaseChanged) {
    switch (next.phase) {
      case 'PLAYING':
        return [
          {
            speak: '火拼泡泡龙开始',
            clips: ['bb_start'],
            persona: 'party',
            interrupt: true,
            cue: 'ui_confirm',
            banner: { theme: 'quest_ok', title: '火拼泡泡龙', subtitle: '开战！' },
          },
        ];
      case 'RESULT': {
        const winner = next.winnerPlayerId ? next.rankings.find((r) => r.playerId === next.winnerPlayerId) : undefined;
        const beforeMe = prev.players.find((p) => p.playerId === prev.myPlayerId);
        const nowMe = next.players.find((p) => p.playerId === next.myPlayerId);
        const out: StageBeat[] = [championBeat(winner ? [winner] : [], next.myPlayerId)];
        if (beforeMe?.alive && nowMe && !nowMe.alive) {
          out.push({ impact: { tone: 'red', shake: true }, pop: { text: '出局', tone: 'red' } });
        }
        return out;
      }
      case 'LOBBY':
        return [];
    }
  }
  // 本人在对局中被淘汰
  const before = prev.players.find((p) => p.playerId === prev.myPlayerId);
  const now = next.players.find((p) => p.playerId === next.myPlayerId);
  if (next.phase === 'PLAYING' && before?.alive && now && !now.alive) {
    return [
      {
        speak: '你的盘面被压满，已出局',
        clips: ['bb_eliminated'],
        persona: 'party',
        interrupt: true,
        tone: 'danger',
        cue: 'defeat_toll',
        impact: { tone: 'red', shake: true },
        pop: { text: '出局', tone: 'red' },
      },
    ];
  }
  return [];
}

export function bubbleComboBeats(combo: number): StageBeat[] {
  return combo >= COMBO_GLOW_MIN ? [{ pop: { text: `${combo} 连击！`, tone: 'gold' }, impact: { tone: 'gold' } }] : [];
}
