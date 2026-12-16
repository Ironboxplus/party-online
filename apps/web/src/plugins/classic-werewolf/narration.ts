// 经典多夜狼人杀的法官播报与舞台特效：快照前后对比 → StageBeat[]（纯函数）。
// 只用全员可见的公开字段（阶段、夜晚步骤、身份池、天亮公布、投票小结、存活名单与终局复盘），不泄露任何私有信息。
import type { ClassicWerewolfSnapshot } from '@online/shared';
import type { CueId } from '../../lib/game-audio';
import { verdictBeat, type StageBeat } from '../../lib/stage-fx';
import {
  classicDayClip,
  classicFirstStepCloseClip,
  classicFirstStepWakeClip,
  classicNightClip,
} from '../../lib/voice-catalog';
import { presentServerText } from '../../net/server-text';
import { WINNER_ZH, myOutcome, type ClassicActionKind } from './view-model';

const FIRST_WAKE_DELAY_MS = 1400;

const nameOf = (s: ClassicWerewolfSnapshot, pid: string | null) => s.players.find((p) => p.playerId === pid)?.nickname ?? '';

/** 上一快照存活、这一快照出局的玩家昵称。 */
function newlyDead(prev: ClassicWerewolfSnapshot, next: ClassicWerewolfSnapshot): string[] {
  const aliveBefore = new Set(prev.players.filter((p) => p.alive).map((p) => p.playerId));
  return next.players.filter((p) => !p.alive && aliveBefore.has(p.playerId)).map((p) => p.nickname);
}

/** 狼人、守卫、预言家同时行动的那一步：按身份池里实际有的神职点名。 */
function firstStepRoles(s: ClassicWerewolfSnapshot): string {
  const roles = ['狼人'];
  if (s.deck.includes('GUARD')) roles.push('守卫');
  if (s.deck.includes('SEER')) roles.push('预言家');
  return roles.join('、');
}

function dawnBeat(s: ClassicWerewolfSnapshot): StageBeat {
  const dead = s.dawnDeadPlayerIds.map((pid) => nameOf(s, pid)).filter(Boolean);
  const subtitle = dead.length === 0 ? '昨晚是平安夜' : `昨晚 ${dead.join('、')} 出局`;
  const summary = s.dawnSummaryZh ? presentServerText(s.dawnSummaryZh).trim() : '';
  const speak = summary ? (summary.startsWith('天亮') ? summary : `天亮了，${summary}`) : `天亮了，${subtitle}`;
  return {
    speak,
    clips: [dead.length === 0 ? 'cw_dawn_peace' : 'cw_dawn_dead'],
    dynamic: dead.length > 0,
    interrupt: true,
    tone: 'dawn',
    cue: 'dawn_break',
    banner: { theme: 'dawn', title: '天亮了', subtitle },
  };
}

export function classicBeats(prev: ClassicWerewolfSnapshot, next: ClassicWerewolfSnapshot): StageBeat[] {
  const beats: StageBeat[] = [];
  const newRound = prev.roundId !== next.roundId;
  const phaseChanged = newRound || prev.phase !== next.phase || (next.phase === 'NIGHT' && prev.dayNumber !== next.dayNumber);

  // 先报上一阶段的结果（投票小结、猎人枪响），再报新阶段——同批第一句打断旧台词，其余顺序排队
  if (!newRound && next.lastVoteSummaryZh && next.lastVoteSummaryZh !== prev.lastVoteSummaryZh) {
    beats.push({
      speak: presentServerText(next.lastVoteSummaryZh),
      clips: ['cw_vote_result'],
      dynamic: true,
      interrupt: true,
      cue: 'vote_lock',
    });
  }
  if (!newRound && prev.phase === 'HUNTER_SHOOT' && next.phase !== 'HUNTER_SHOOT') {
    const shot = newlyDead(prev, next);
    if (shot.length > 0) {
      beats.push({
        cue: 'gunshot',
        impact: { tone: 'red', shake: true },
        speak: `枪声响起，${shot.join('、')}被猎人带走`,
        clips: ['cw_hunter_shot'],
        dynamic: true,
        interrupt: true,
        tone: 'danger',
      });
    }
  }

  if (!newRound && prev.phase === 'SHERIFF_ELECTION' && next.phase !== 'SHERIFF_ELECTION' && !prev.sheriffPlayerId && next.sheriffPlayerId) {
    const sheriffName = nameOf(next, next.sheriffPlayerId);
    if (sheriffName) {
      beats.push({
        cue: 'ui_confirm',
        impact: { tone: 'gold' },
        pop: { text: `${sheriffName} 当选警长`, tone: 'gold' },
      });
    }
  }

  if (phaseChanged) {
    switch (next.phase) {
      case 'NIGHT':
        beats.push({
          speak: `第${next.dayNumber}夜，天黑请闭眼`,
          clips: [classicNightClip(next.dayNumber)],
          interrupt: true,
          tone: 'night',
          cue: 'night_fall',
          banner: { theme: 'night', title: '天黑请闭眼', subtitle: `第 ${next.dayNumber} 夜 · 血月升起` },
        });
        break;
      case 'SHERIFF_ELECTION':
        beats.push({
          speak: '天亮了，警长竞选开始，想当警长的玩家请上警',
          clips: ['cw_sheriff_signup'],
          interrupt: true,
          cue: 'ui_confirm',
          banner: { theme: 'vote', title: '警长竞选', subtitle: '天亮了 · 报名上警，竞选发言' },
        });
        break;
      case 'DAWN_ANNOUNCE':
        beats.push(dawnBeat(next));
        break;
      case 'HUNTER_SHOOT':
        beats.push({
          speak: '猎人亮明身份，请开枪带走一名玩家',
          clips: ['cw_hunter_wake'],
          interrupt: true,
          tone: 'danger',
          cue: 'spy_alert',
          impact: { tone: 'red' },
          banner: { theme: 'danger', title: '猎人开枪', subtitle: `${nameOf(next, next.activeHunterPlayerId) || '猎人'} 亮明身份` },
        });
        break;
      case 'SHERIFF_TRANSFER':
        beats.push({
          speak: '警长请移交警徽',
          clips: ['cw_sheriff_transfer'],
          interrupt: true,
          cue: 'vote_lock',
          banner: { theme: 'vote', title: '警徽移交', subtitle: `${nameOf(next, next.activeSheriffTransferPlayerId) || '警长'} 正在决定` },
        });
        break;
      case 'DAY_DISCUSS':
        beats.push({
          speak: `第${next.dayNumber}天，请依次发言`,
          clips: [classicDayClip(next.dayNumber)],
          interrupt: true,
          cue: 'ui_confirm',
        });
        break;
      case 'DAY_VOTE':
        beats.push({
          speak: '发言结束，请投票放逐你怀疑的玩家',
          clips: ['cw_day_vote'],
          interrupt: true,
          cue: 'vote_lock',
          banner: { theme: 'vote', title: '进入公投放逐', subtitle: '请投出你怀疑的玩家' },
        });
        break;
      case 'PK_VOTE': {
        const alreadyAnnounced = !newRound && Boolean(next.lastVoteSummaryZh && next.lastVoteSummaryZh !== prev.lastVoteSummaryZh);
        beats.push({
          speak: alreadyAnnounced ? '请再次投票' : '出现平票，进入平票对决，请再次投票',
          clips: [alreadyAnnounced ? 'cw_pk_short' : 'cw_pk_full'],
          interrupt: true,
          cue: 'vote_lock',
          banner: { theme: 'vote', title: '平票对决', subtitle: '只能在平票玩家之间投票' },
        });
        break;
      }
      case 'VOTE_RESULT': {
        const summary = next.lastVoteSummaryZh ? presentServerText(next.lastVoteSummaryZh) : '公投结果已揭晓';
        // 若上一条已由 lastVoteSummaryZh 触发了播报，则仅补全剧场公示横幅，避免重复播报同一句
        const alreadySpoke = !newRound && Boolean(next.lastVoteSummaryZh && next.lastVoteSummaryZh !== prev.lastVoteSummaryZh);
        beats.push({
          ...(alreadySpoke ? {} : { speak: summary, clips: ['cw_vote_result'] as const, dynamic: true, interrupt: true, cue: 'vote_lock' as const }),
          banner: { theme: 'vote', title: '公投结果', subtitle: summary },
        });
        break;
      }
      case 'LAST_WORDS': {
        const speaker = nameOf(next, next.lastWordsPlayerId) || '被放逐玩家';
        beats.push({
          speak: `请${speaker}发表遗言`,
          dynamic: true,
          interrupt: true,
          cue: 'ui_confirm',
          banner: { theme: 'vote', title: '遗言环节', subtitle: `请 ${speaker} 发表遗言` },
        });
        break;
      }
      case 'GAME_OVER': {
        const over = next.gameOver;
        const title = over ? `${WINNER_ZH[over.winner]}！` : '对局结束';
        beats.push(
          verdictBeat({
            title,
            speak: title,
            clips: [over ? (over.winner === 'GOOD' ? 'onw_win_village' : 'onw_win_werewolf') : 'game_over'],
            subtitle: over ? presentServerText(over.winReasonZh) : null,
            won: myOutcome(next),
          }),
        );
        break;
      }
      case 'LOBBY':
        break;
    }
  }

  // 夜晚子步骤（对全员公开）
  if (next.phase === 'NIGHT' && next.nightStep && (phaseChanged || prev.nightStep !== next.nightStep)) {
    if (next.nightStep === 'WOLF_GUARD_SEER') {
      beats.push({
        speak: `${firstStepRoles(next)}请睁眼`,
        clips: [classicFirstStepWakeClip(next.deck)],
        tone: 'night',
        cue: 'wolf_howl',
        ...(phaseChanged ? { delayMs: FIRST_WAKE_DELAY_MS } : {}),
      });
    } else {
      const hasClose = !phaseChanged && prev.nightStep === 'WOLF_GUARD_SEER';
      const closing = hasClose ? `${firstStepRoles(next)}请闭眼。` : '';
      beats.push({
        speak: `${closing}女巫请睁眼`,
        clips: hasClose ? [classicFirstStepCloseClip(next.deck), 'cw_wake_witch'] : ['cw_wake_witch'],
        tone: 'night',
        cue: 'potion_bubble',
        ...(phaseChanged ? { delayMs: FIRST_WAKE_DELAY_MS } : {}),
      });
    }
  }

  // 警长竞选进入投票步
  if (next.phase === 'SHERIFF_ELECTION' && next.sheriffStep === 'VOTE' && (phaseChanged || prev.sheriffStep !== 'VOTE')) {
    beats.push({ speak: '请投票选出警长', clips: ['cw_sheriff_vote'], cue: 'vote_lock' });
  }
  return beats;
}

/** 本人提交技能 / 投票时的即时音效反馈。 */
export const CLASSIC_SUBMIT_CUE: Partial<Record<ClassicActionKind, CueId>> = {
  wolf_kill: 'vote_lock',
  guard_protect: 'shield_clang',
  seer_check: 'role_wake',
  witch: 'potion_bubble',
  sheriff_vote: 'vote_lock',
  hunter_shoot: 'ui_confirm',
  transfer_sheriff: 'vote_lock',
  day_vote: 'vote_lock',
};
