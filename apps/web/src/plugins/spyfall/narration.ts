// 谁是间谍的法官播报与舞台特效：快照前后对比 → StageBeat[]（纯函数）。
// 绝不播报地点或职业：真实地点只在揭晓阶段由服务端公开，这里也只在揭晓时提胜负。
import type { SpyfallSnapshot } from '@online/shared';
import { verdictBeat, type StageBeat } from '../../lib/stage-fx';
import { presentServerText } from '../../net/server-text';
import { resolutionTitle } from './view-model';

export function spyfallBeats(prev: SpyfallSnapshot, next: SpyfallSnapshot): StageBeat[] {
  const beats: StageBeat[] = [];
  const newRound = prev.roundId !== next.roundId;
  const phaseChanged = newRound || prev.phase !== next.phase;

  // 发起指认 / 指认未通过（服务端表决未通过时将 phase 从 ACCUSING 切回 DISCUSSING 并清空 activeAccusation）
  const was = newRound ? null : prev.activeAccusation;
  const now = next.activeAccusation;
  const accusationRejected =
    !newRound && prev.phase === 'ACCUSING' && next.phase === 'DISCUSSING' && Boolean(was) && !now;
  if (now && (!was || was.accuserPlayerId !== now.accuserPlayerId || was.targetPlayerId !== now.targetPlayerId)) {
    beats.push({
      speak: `${now.accuserNickname}指认${now.targetNickname}是间谍，请表决`,
      clips: ['sp_accuse'],
      dynamic: true,
      interrupt: true,
      tone: 'danger',
      cue: 'spy_alert',
      impact: { tone: 'red' },
      banner: { theme: 'danger', title: '紧急指认', subtitle: `${now.accuserNickname} 指认 ${now.targetNickname}` },
    });
  } else if (accusationRejected) {
    beats.push({
      speak: '指认未通过，审讯继续',
      clips: ['sp_accuse_reject'],
      interrupt: true,
      cue: 'ui_tap',
      banner: { theme: 'quest_ok', title: '指认未通过', subtitle: '审讯继续' },
    });
  }

  if (phaseChanged) {
    switch (next.phase) {
      case 'DISCUSSING':
        if (newRound || prev.phase === 'LOBBY') {
          beats.push({
            speak: '谁是间谍开始，请查看自己的身份，轮流提问找出间谍',
            clips: ['sp_start'],
            interrupt: true,
            cue: 'role_wake',
            banner: { theme: 'quest_ok', title: '审讯开始', subtitle: '轮流提问，找出间谍' },
          });
        }
        break;
      case 'ACCUSING':
        break;
      case 'FINAL_VOTE':
        beats.push({
          speak: '审讯时间到，请指认你心中的间谍',
          clips: ['sp_final_vote'],
          interrupt: true,
          cue: 'vote_lock',
          banner: { theme: 'vote', title: '终局指认', subtitle: '指认你心中的间谍' },
        });
        break;
      case 'SPY_LAST_GUESS':
        beats.push({
          speak: '间谍现身！间谍请猜出真实地点进行反杀',
          clips: ['sp_last_guess'],
          interrupt: true,
          tone: 'danger',
          cue: 'spy_alert',
          impact: { tone: 'red' },
          banner: { theme: 'danger', title: '间谍反杀时刻', subtitle: '间谍正在猜测真实地点' },
        });
        break;
      case 'RESOLUTION': {
        const res = next.resolution;
        if (!res) break;
        const title = `${resolutionTitle(res.winner)}！`;
        const won = next.myRole ? (next.myRole === 'SPY') === (res.winner === 'SPY') : null;
        beats.push(
          verdictBeat({
            title,
            speak: res.winner === 'SPY' ? `间谍${res.spyNickname}获胜！` : `揪出间谍${res.spyNickname}，好人获胜！`,
            clips: [res.winner === 'SPY' ? 'sp_win_spy' : 'sp_win_civilian'],
            dynamic: true,
            subtitle: presentServerText(res.winReasonZh),
            won,
          }),
        );
        break;
      }
      case 'LOBBY':
        break;
    }
  }
  return beats;
}
