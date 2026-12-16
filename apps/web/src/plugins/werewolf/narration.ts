// 一夜狼人杀的法官播报与舞台特效：快照前后对比 → StageBeat[]（纯函数）。
// 只使用本人快照里已公开或本人可见的信息：夜晚日程与当前阶段对全员公开，结算结果在结算时对全员公开。
import { NIGHT_PHASE_TO_ROLE, ROLE_DICTIONARY, TEAM_LABELS, type NightPhaseId, type WerewolfSnapshot } from '@online/shared';
import { verdictBeat, type StageBeat } from '../../lib/stage-fx';
import { oneNightCloseClip, oneNightWakeClip, type VoiceClipId } from '../../lib/voice-catalog';

const roleOf = (id: NightPhaseId) => ROLE_DICTIONARY[NIGHT_PHASE_TO_ROLE[id]].nameZh;

/** 入夜钟声之后再唤醒第一个角色，避免两句台词与钟声挤在一起。 */
const FIRST_WAKE_DELAY_MS = 1400;

export function werewolfVerdictTitle(s: WerewolfSnapshot): string {
  const r = s.resolutionResult;
  if (!r || r.winningTeams.length === 0) return '无人获胜';
  if (r.winningTeams.length === 1 && r.winningTeams[0] === 'STRAT_TANNER') return '皮匠独自获胜！';
  return `${r.winningTeams.map((t) => TEAM_LABELS[t]).join('与')}获胜！`;
}

function werewolfWinnerClips(s: WerewolfSnapshot): VoiceClipId[] {
  const teams = s.resolutionResult?.winningTeams ?? [];
  if (teams.length === 0) return ['onw_win_none'];
  if (teams.length === 1) {
    if (teams[0] === 'STRAT_TANNER') return ['onw_win_tanner'];
    if (teams[0] === 'STRAT_WEREWOLF') return ['onw_win_werewolf'];
    if (teams[0] === 'STRAT_VILLAGE') return ['onw_win_village'];
  }
  return ['onw_resolution_default'];
}

function resolutionBeats(s: WerewolfSnapshot): StageBeat[] {
  const r = s.resolutionResult;
  if (!r) return [{ speak: '天亮结算，真相揭晓', clips: ['onw_resolution_default'], interrupt: true, cue: 'ui_confirm' }];
  const title = werewolfVerdictTitle(s);
  const winClips = werewolfWinnerClips(s);
  const won = s.mySeatId ? r.winnerPlayerIds.includes(s.myPlayerId) : null;
  const verdict = verdictBeat({
    title,
    speak: title,
    clips: winClips,
    dynamic: r.winningTeams.length > 1,
    won,
  });
  if ((r.hunterKillChain?.length ?? 0) === 0) return [verdict];
  // 猎人连带出局：先枪响与屏震，揭晓幕布稍后落下
  const { speak: _speak, interrupt: _interrupt, clips: _clips, ...reveal } = verdict;
  return [
    {
      cue: 'gunshot',
      impact: { tone: 'red', shake: true },
      speak: `猎人开枪带走一人。${title}`,
      clips: ['onw_hunter_shot', ...winClips],
      dynamic: r.winningTeams.length > 1,
      interrupt: true,
      tone: 'danger',
    },
    { ...reveal, delayMs: 650 },
  ];
}

export function werewolfBeats(prev: WerewolfSnapshot, next: WerewolfSnapshot): StageBeat[] {
  const beats: StageBeat[] = [];
  const phaseChanged = prev.roundId !== next.roundId || prev.phase !== next.phase;

  if (phaseChanged) {
    switch (next.phase) {
      case 'NIGHT':
        beats.push({
          speak: '天黑请闭眼',
          clips: ['onw_night_fall'],
          interrupt: true,
          tone: 'night',
          cue: 'night_fall',
          banner: { theme: 'night', title: '天黑请闭眼', subtitle: '夜晚行动开始，听到身份再睁眼' },
        });
        break;
      case 'DAY': {
        const lastNightStep = prev.phase === 'NIGHT' ? prev.currentNightPhaseId : null;
        beats.push({
          speak: '天亮了，请睁眼，开始自由讨论',
          clips: lastNightStep ? [oneNightCloseClip(lastNightStep), 'onw_dawn'] : ['onw_dawn'],
          interrupt: true,
          tone: 'dawn',
          cue: 'dawn_break',
          banner: { theme: 'dawn', title: '天亮了', subtitle: '请睁眼，开始自由讨论' },
        });
        break;
      }
      case 'VOTING':
        beats.push({
          speak: '请投出你怀疑的对象',
          clips: ['onw_voting'],
          interrupt: true,
          cue: 'vote_lock',
          banner: { theme: 'vote', title: '进入公投放逐', subtitle: '请投出你怀疑的对象' },
        });
        break;
      case 'RESOLUTION':
        beats.push(...resolutionBeats(next));
        break;
      case 'LOBBY':
        break;
    }
  }

  // 夜晚公开日程推进：「上一个角色请闭眼。下一个角色请睁眼」，狼人回合配狼啸
  const step = next.phase === 'NIGHT' ? next.currentNightPhaseId : null;
  if (step && (phaseChanged || prev.currentNightPhaseId !== step)) {
    const before = !phaseChanged && prev.phase === 'NIGHT' ? prev.currentNightPhaseId : null;
    beats.push({
      speak: before ? `${roleOf(before)}请闭眼。${roleOf(step)}请睁眼` : `${roleOf(step)}请睁眼`,
      clips: before ? [oneNightCloseClip(before), oneNightWakeClip(step)] : [oneNightWakeClip(step)],
      tone: 'night',
      cue: step === 'PHASE_WEREWOLVES' ? 'wolf_howl' : 'role_wake',
      ...(phaseChanged ? { delayMs: FIRST_WAKE_DELAY_MS } : {}),
    });
  }
  return beats;
}
