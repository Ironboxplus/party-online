// 第一层离线预烘焙音频目录：102 条 AI 神经中文法官台词（悬疑男声 + 派对女声双声线）+ 26 个真实 CC0 Foley 音效。
// 所有音频按需从 /audio/ 懒加载，零增加主 JS 分包体积，首播延迟 < 20ms。
import type { ClassicRoleId, NightPhaseId, PlayableGameId } from '@online/shared';
import type { CueId } from './game-audio';

export type VoicePersona = 'suspense' | 'party';

export const VOICE_CLIP_IDS = [
  // 通用 / 试听 / 胜负
  'preview',
  'game_over',
  'win_self',
  'win_other',
  'draw_game',
  // 一夜狼人杀
  'onw_night_fall',
  'onw_dawn',
  'onw_voting',
  'onw_resolution_default',
  'onw_hunter_shot',
  'onw_win_village',
  'onw_win_werewolf',
  'onw_win_tanner',
  'onw_win_none',
  'onw_wake_werewolves',
  'onw_close_werewolves',
  'onw_wake_minion',
  'onw_close_minion',
  'onw_wake_mason',
  'onw_close_mason',
  'onw_wake_seer',
  'onw_close_seer',
  'onw_wake_robber',
  'onw_close_robber',
  'onw_wake_troublemaker',
  'onw_close_troublemaker',
  'onw_wake_drunk',
  'onw_close_drunk',
  'onw_wake_insomniac',
  'onw_close_insomniac',
  // 经典多夜狼人杀
  'cw_night_1',
  'cw_night_2',
  'cw_night_3',
  'cw_night_4',
  'cw_night_5',
  'cw_night_6',
  'cw_wake_wg',
  'cw_wake_ws',
  'cw_wake_wgs',
  'cw_close_wg',
  'cw_close_ws',
  'cw_close_wgs',
  'cw_wake_witch',
  'cw_sheriff_signup',
  'cw_sheriff_vote',
  'cw_dawn_peace',
  'cw_dawn_dead',
  'cw_day_1',
  'cw_day_2',
  'cw_day_3',
  'cw_day_4',
  'cw_day_5',
  'cw_day_6',
  'cw_day_generic',
  'cw_day_vote',
  'cw_vote_result',
  'cw_pk_full',
  'cw_pk_short',
  'cw_hunter_wake',
  'cw_hunter_shot',
  'cw_sheriff_transfer',
  // 阿瓦隆
  'av_vote_approved',
  'av_vote_rejected',
  'av_vote_rejected_end',
  'av_quest_ok_1',
  'av_quest_ok_2',
  'av_quest_ok_3',
  'av_quest_ok_4',
  'av_quest_ok_5',
  'av_quest_fail_1',
  'av_quest_fail_2',
  'av_quest_fail_3',
  'av_quest_fail_4',
  'av_quest_fail_5',
  'av_propose_1',
  'av_propose_2',
  'av_propose_3',
  'av_propose_4',
  'av_propose_5',
  'av_team_vote',
  'av_quest_vote',
  'av_lady',
  'av_assassinate',
  'av_assassin_hit',
  'av_assassin_miss',
  'av_win_good',
  'av_win_evil',
  // 谁是间谍
  'sp_start',
  'sp_accuse',
  'sp_accuse_reject',
  'sp_final_vote',
  'sp_last_guess',
  'sp_win_civilian',
  'sp_win_spy',
  // 派对竞技（火拼泡泡龙 / 大屏扫雷 / 你画我猜）
  'bb_start',
  'bb_eliminated',
  'ms_start',
  'ms_mine_exploded',
  'dg_choose_me',
  'dg_choose_other',
  'dg_draw_me',
  'dg_draw_other',
  'dg_reveal',
] as const;

export type VoiceClipId = (typeof VOICE_CLIP_IDS)[number];

export const voiceClipUrl = (id: VoiceClipId): string => `/audio/voice/${id}.mp3`;
export const sfxCueUrl = (id: CueId): string => `/audio/sfx/${id}.mp3`;

const ONW_PHASE_SUFFIX: Record<NightPhaseId, string> = {
  PHASE_WEREWOLVES: 'werewolves',
  PHASE_MINION: 'minion',
  PHASE_MASON: 'mason',
  PHASE_SEER: 'seer',
  PHASE_ROBBER: 'robber',
  PHASE_TROUBLEMAKER: 'troublemaker',
  PHASE_DRUNK: 'drunk',
  PHASE_INSOMNIAC: 'insomniac',
};

export function oneNightWakeClip(phase: NightPhaseId): VoiceClipId {
  return `onw_wake_${ONW_PHASE_SUFFIX[phase]}` as VoiceClipId;
}

export function oneNightCloseClip(phase: NightPhaseId): VoiceClipId {
  return `onw_close_${ONW_PHASE_SUFFIX[phase]}` as VoiceClipId;
}

export function classicNightClip(dayNumber: number): VoiceClipId {
  if (dayNumber >= 1 && dayNumber <= 6) return `cw_night_${dayNumber}` as VoiceClipId;
  return 'onw_night_fall';
}

export function classicDayClip(dayNumber: number): VoiceClipId {
  if (dayNumber >= 1 && dayNumber <= 6) return `cw_day_${dayNumber}` as VoiceClipId;
  return 'cw_day_generic';
}

export function classicFirstStepWakeClip(deck: readonly ClassicRoleId[]): VoiceClipId {
  const hasGuard = deck.includes('GUARD');
  const hasSeer = deck.includes('SEER');
  if (hasGuard && hasSeer) return 'cw_wake_wgs';
  if (hasGuard) return 'cw_wake_wg';
  if (hasSeer) return 'cw_wake_ws';
  return 'onw_wake_werewolves';
}

export function classicFirstStepCloseClip(deck: readonly ClassicRoleId[]): VoiceClipId {
  const hasGuard = deck.includes('GUARD');
  const hasSeer = deck.includes('SEER');
  if (hasGuard && hasSeer) return 'cw_close_wgs';
  if (hasGuard) return 'cw_close_wg';
  if (hasSeer) return 'cw_close_ws';
  return 'onw_close_werewolves';
}

export function avalonQuestClip(questNumber: number, success: boolean): VoiceClipId {
  const n = Math.min(5, Math.max(1, Math.trunc(questNumber)));
  return (success ? `av_quest_ok_${n}` : `av_quest_fail_${n}`) as VoiceClipId;
}

export function avalonProposeClip(questNumber: number): VoiceClipId {
  const n = Math.min(5, Math.max(1, Math.trunc(questNumber)));
  return `av_propose_${n}` as VoiceClipId;
}

/** 每款游戏进入房间后优先预热的少量高频音效与开场语音（其余播放时再懒拉取）。 */
export const GAME_PRELOAD_MAP: Record<
  PlayableGameId,
  { readonly sfx: readonly CueId[]; readonly voice: readonly VoiceClipId[] }
> = {
  'one-night-werewolf': {
    sfx: ['ui_tap', 'ui_confirm', 'night_fall', 'wolf_howl', 'role_wake', 'dawn_break', 'vote_lock', 'gunshot', 'victory_fanfare', 'defeat_toll'],
    voice: ['onw_night_fall', 'onw_dawn', 'onw_voting'],
  },
  'classic-werewolf': {
    sfx: ['ui_tap', 'ui_confirm', 'night_fall', 'wolf_howl', 'potion_bubble', 'shield_clang', 'dawn_break', 'vote_lock', 'gunshot', 'spy_alert', 'victory_fanfare', 'defeat_toll'],
    voice: ['cw_night_1', 'cw_wake_ws', 'cw_wake_witch', 'cw_dawn_peace', 'cw_dawn_dead'],
  },
  avalon: {
    sfx: ['ui_tap', 'ui_confirm', 'roundtable_bell', 'sword_vote', 'quest_success', 'quest_fail', 'assassin_blade', 'victory_fanfare', 'defeat_toll'],
    voice: ['av_propose_1', 'av_team_vote', 'av_quest_vote'],
  },
  'bubble-battle': {
    sfx: ['ui_tap', 'ui_confirm', 'victory_fanfare', 'defeat_toll'],
    voice: ['bb_start', 'bb_eliminated'],
  },
  'mega-minesweeper': {
    sfx: ['mine_reveal', 'mine_cascade', 'mine_flag', 'mine_wrong_flag', 'mine_explode', 'victory_fanfare'],
    voice: ['ms_start', 'ms_mine_exploded'],
  },
  spyfall: {
    sfx: ['ui_tap', 'ui_confirm', 'role_wake', 'spy_alert', 'vote_lock', 'victory_fanfare', 'defeat_toll'],
    voice: ['sp_start', 'sp_accuse', 'sp_final_vote'],
  },
  'draw-guess': {
    sfx: ['ui_tap', 'ui_confirm', 'role_wake', 'guess_hit', 'victory_fanfare'],
    voice: ['dg_choose_me', 'dg_choose_other', 'dg_draw_me', 'dg_draw_other', 'dg_reveal'],
  },
};
