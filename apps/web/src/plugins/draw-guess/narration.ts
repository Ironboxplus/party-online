// 你画我猜的法官播报与舞台特效：快照前后对比 → StageBeat[]（纯函数）。
// 绝不播报题目：答案只在本轮揭晓（TURN_REVEAL，服务端已向全员公开 revealedWord）之后才读出。
import type { DrawGuessSnapshot } from '@online/shared';
import { championBeat, type StageBeat } from '../../lib/stage-fx';

const nickOf = (s: DrawGuessSnapshot, pid: string) => s.scores.find((x) => x.playerId === pid)?.nickname ?? '有人';

export function drawGuessBeats(prev: DrawGuessSnapshot, next: DrawGuessSnapshot): StageBeat[] {
  const beats: StageBeat[] = [];
  const newRound = prev.roundId !== next.roundId;
  const turnChanged = newRound || prev.turnIndex !== next.turnIndex;
  const phaseChanged = turnChanged || prev.phase !== next.phase;

  // 本轮有人猜中（包含最后一名猜中者直接切入 TURN_REVEAL 的瞬间，避免二人局猜中无反馈）
  if (!turnChanged && (next.phase === 'DRAWING' || next.phase === 'TURN_REVEAL')) {
    const before = new Set(prev.guessedPlayerIds);
    const fresh = next.guessedPlayerIds.filter((pid) => !before.has(pid));
    if (fresh.length > 0) {
      const mine = fresh.includes(next.myPlayerId);
      const names = fresh.map((pid) => nickOf(next, pid)).join('、');
      beats.push({ cue: 'guess_hit', impact: { tone: 'gold' }, pop: { text: mine ? '你猜中了！' : `${names} 猜中了！`, tone: 'gold' } });
    }
  }

  if (phaseChanged) {
    switch (next.phase) {
      case 'CHOOSING_WORD':
        beats.push({
          speak: next.isMyTurnToDraw ? '新一轮开始，轮到你作画，请选词' : `新一轮开始，请${next.currentDrawerNickname ?? '画手'}选词`,
          clips: [next.isMyTurnToDraw ? 'dg_choose_me' : 'dg_choose_other'],
          dynamic: !next.isMyTurnToDraw,
          persona: 'party',
          interrupt: true,
          cue: 'role_wake',
        });
        break;
      case 'DRAWING':
        beats.push({
          speak: next.isMyTurnToDraw ? '开始作画' : '开始猜词',
          clips: [next.isMyTurnToDraw ? 'dg_draw_me' : 'dg_draw_other'],
          persona: 'party',
          cue: 'ui_confirm',
        });
        break;
      case 'TURN_REVEAL':
        beats.push({
          speak: next.revealedWord ? `本轮答案是${next.revealedWord.text}` : '本轮结束',
          clips: ['dg_reveal'],
          dynamic: Boolean(next.revealedWord),
          persona: 'party',
          interrupt: true,
          cue: 'ui_confirm',
          banner: {
            theme: 'quest_ok',
            title: next.revealedWord ? `本轮答案：${next.revealedWord.text}` : '本轮揭晓',
            subtitle: '即将进入下一轮',
          },
        });
        break;
      case 'GAME_OVER': {
        const top = next.scores.filter((x) => x.rank === 1);
        beats.push(championBeat(top, next.myPlayerId));
        break;
      }
      case 'LOBBY':
        break;
    }
  }
  return beats;
}
