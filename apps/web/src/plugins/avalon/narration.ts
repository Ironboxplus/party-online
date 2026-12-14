// 阿瓦隆的法官播报与舞台特效：快照前后对比 → StageBeat[]（纯函数）。
// 只用公开信息：阶段、队长、车队人数、表决记录（公开票型）、任务结果（只公开失败票数）、湖中仙女持有者与终局复盘。
import type { AvalonSnapshot } from '@online/shared';
import { verdictBeat, type StageBeat } from '../../lib/stage-fx';
import { AVALON_WIN_REASON_ZH, CAMP_ZH, didIWin, nicknameOf } from './view-model';

export function avalonBeats(prev: AvalonSnapshot, next: AvalonSnapshot): StageBeat[] {
  const beats: StageBeat[] = [];
  const newRound = prev.roundId !== next.roundId;
  const phaseChanged = newRound || prev.phase !== next.phase;

  // 圆桌表决结果
  if (!newRound && next.voteHistory.length > prev.voteHistory.length) {
    const v = next.voteHistory[next.voteHistory.length - 1];
    if (v) {
      beats.push(
        v.approved
          ? { speak: `表决通过，${v.approveCount}票赞成`, interrupt: true, cue: 'ui_confirm', impact: { tone: 'gold' } }
          : {
              speak: `表决否决，${v.rejectCount}票反对${next.phase === 'TEAM_PROPOSE' ? '，队长顺延' : ''}`,
              interrupt: true,
              cue: 'vote_lock',
              impact: { tone: 'red' },
            },
      );
    }
  }

  // 任务结果
  if (!newRound && next.questHistory.length > prev.questHistory.length) {
    const q = next.questHistory[next.questHistory.length - 1];
    if (q) {
      const score = `蓝方 ${next.goodWins} : ${next.evilWins} 红方`;
      beats.push(
        q.outcome === 'success'
          ? {
              speak: `第${q.questNumber}轮任务成功！`,
              interrupt: true,
              tone: 'victory',
              cue: 'quest_success',
              impact: { tone: 'blue' },
              banner: { theme: 'quest_ok', title: `第 ${q.questNumber} 轮任务成功`, subtitle: score },
            }
          : {
              speak: `第${q.questNumber}轮任务遭到破坏！出现${q.failCount}张失败票`,
              interrupt: true,
              tone: 'danger',
              cue: 'quest_fail',
              impact: { tone: 'red', shake: true },
              banner: { theme: 'danger', title: `第 ${q.questNumber} 轮任务遭到破坏`, subtitle: `${q.failCount} 张失败票 · ${score}` },
            },
      );
    }
  }

  const newProposal =
    next.phase === 'TEAM_PROPOSE' &&
    (phaseChanged ||
      prev.currentQuestNumber !== next.currentQuestNumber ||
      prev.rejectedCount !== next.rejectedCount ||
      prev.leaderPlayerId !== next.leaderPlayerId);

  if (phaseChanged || newProposal) {
    switch (next.phase) {
      case 'TEAM_PROPOSE':
        beats.push({
          speak: `第${next.currentQuestNumber}轮任务，请队长${nicknameOf(next, next.leaderPlayerId)}提名${next.teamSizeRequired}人车队`,
          interrupt: true,
          cue: 'roundtable_bell',
        });
        break;
      case 'TEAM_VOTE':
        beats.push({ speak: '请表决是否同意这支车队出发', interrupt: true, cue: 'sword_vote' });
        break;
      case 'QUEST_VOTE':
        beats.push({ speak: '车队出发，请队员秘密执行任务', interrupt: true, cue: 'role_wake' });
        break;
      case 'LADY_CHECK':
        beats.push({
          speak: `湖中仙女降临，请${nicknameOf(next, next.ladyHolderPlayerId)}查验一名玩家`,
          interrupt: true,
          cue: 'role_wake',
          banner: { theme: 'quest_ok', title: '湖中仙女降临', subtitle: '持有者查验一名玩家的阵营' },
        });
        break;
      case 'ASSASSINATE':
        beats.push({
          speak: '蓝方连胜三轮，刺客请现身刺杀梅林！',
          interrupt: true,
          tone: 'danger',
          cue: 'assassin_blade',
          impact: { tone: 'red' },
          banner: { theme: 'danger', title: '刺客现身', subtitle: '蓝方连胜三轮，刺客请刺杀梅林' },
        });
        break;
      case 'GAME_OVER':
        beats.push(...gameOverBeats(next));
        break;
      case 'LOBBY':
        break;
    }
  }
  return beats;
}

function gameOverBeats(s: AvalonSnapshot): StageBeat[] {
  const over = s.gameOver;
  if (!over) return [{ speak: '对局结束', interrupt: true, cue: 'ui_confirm' }];
  const title = `${CAMP_ZH[over.winner]}获胜！`;
  const verdict = verdictBeat({ title, speak: title, subtitle: AVALON_WIN_REASON_ZH[over.winReason], won: didIWin(s) });
  if (over.winReason === 'ASSASSIN_HIT_MERLIN') {
    const { speak: _speak, interrupt: _interrupt, ...reveal } = verdict;
    return [
      { speak: `刺客一击命中梅林！${title}`, interrupt: true, tone: 'danger', cue: 'assassin_blade', impact: { tone: 'red', shake: true } },
      { ...reveal, delayMs: 700 },
    ];
  }
  if (over.winReason === 'ASSASSIN_MISSED') return [{ ...verdict, speak: `刺客失手，梅林安然无恙。${title}` }];
  return [verdict];
}
