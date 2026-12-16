/**
 * 「经典多夜狼人杀（6–12 人）」独立插件共享领域模型、预设板子、中文词典与命令 Zod Schema。
 *
 * 完整支持：
 * - 6 / 9 / 12 人经典预设与自定义配置（WEREWOLF / SEER / WITCH / HUNTER / GUARD / VILLAGER）；
 * - 多夜循环、守卫禁连守、同守同救=奶穿、狼队私聊、女巫双药不可同夜、首日可选警长竞选（1.5 票 + 警徽移交/撕毁）；
 * - 昼夜投票、平票 1 轮 PK、屠边制胜负判定；
 * - 死后按成员粒度强制 DEAD_SPECTATOR_MUTE 禁言与零泄露快照投影。
 */

import { z } from 'zod';
import type { ErrorCode } from './errors.js';
import type { GamePluginMetadata } from './plugin.js';
import { normalizeUserText } from './text.js';

export const CLASSIC_WEREWOLF_GAME_ID = 'classic-werewolf' as const;

export const CLASSIC_WEREWOLF_META: GamePluginMetadata = {
  id: CLASSIC_WEREWOLF_GAME_ID,
  name: '经典多夜狼人杀',
  subtitle: '6–12 人 · 多夜博弈 · 警长与亡灵禁言',
  description:
    '经典多夜屠边制狼人杀，支持 6/9/12 人预女猎守标准板子、狼队私聊、同守同救奶穿、警长 1.5 票与出局亡灵服务端强制禁言。',
  status: 'available',
  integrationMode: 'web-native',
  minPlayers: 6,
  maxPlayers: 12,
  recommendedPlayers: 9,
  estimatedMinutes: 20,
  supportsVoice: true,
  mediaCapabilities: {
    audio: true,
    video: false,
    screenShare: false,
    dataChannel: false,
  },
};

export const CLASSIC_ROLE_IDS = [
  'WEREWOLF',
  'SEER',
  'WITCH',
  'HUNTER',
  'GUARD',
  'VILLAGER',
] as const;

export type ClassicRoleId = (typeof CLASSIC_ROLE_IDS)[number];

export type ClassicRoleCategory = 'WEREWOLF' | 'GOD' | 'VILLAGER';
export type ClassicWinner = 'GOOD' | 'WEREWOLF';

export interface ClassicRoleDefinition {
  readonly id: ClassicRoleId;
  readonly nameZh: string;
  readonly category: ClassicRoleCategory;
  readonly campZh: string;
  readonly maxCopies: number;
  readonly summaryZh: string;
}

export const CLASSIC_ROLE_DICTIONARY: Record<
  ClassicRoleId,
  ClassicRoleDefinition
> = {
  WEREWOLF: {
    id: 'WEREWOLF',
    nameZh: '狼人',
    category: 'WEREWOLF',
    campZh: '狼人阵营',
    maxCopies: 4,
    summaryZh: '夜晚与狼队友通过狼队私聊商议并共同选择击杀目标。',
  },
  SEER: {
    id: 'SEER',
    nameZh: '预言家',
    category: 'GOD',
    campZh: '神职（好人阵营）',
    maxCopies: 1,
    summaryZh: '每晚可查验 1 名存活玩家的阵营（好人或狼人）。',
  },
  WITCH: {
    id: 'WITCH',
    nameZh: '女巫',
    category: 'GOD',
    campZh: '神职（好人阵营）',
    maxCopies: 1,
    summaryZh: '拥有解药与毒药各 1 瓶，同夜不可双开；被毒杀的猎人无法开枪；同守同救触发奶穿。',
  },
  HUNTER: {
    id: 'HUNTER',
    nameZh: '猎人',
    category: 'GOD',
    campZh: '神职（好人阵营）',
    maxCopies: 1,
    summaryZh: '被狼刀或白天放逐出局时可开枪带走 1 名存活玩家；被女巫毒杀不可开枪。',
  },
  GUARD: {
    id: 'GUARD',
    nameZh: '守卫',
    category: 'GOD',
    campZh: '神职（好人阵营）',
    maxCopies: 1,
    summaryZh: '每晚可守护 1 名存活玩家免受狼刀，不可连续两晚守护同一人；与女巫解药重叠会奶穿。',
  },
  VILLAGER: {
    id: 'VILLAGER',
    nameZh: '平民',
    category: 'VILLAGER',
    campZh: '平民（好人阵营）',
    maxCopies: 6,
    summaryZh: '夜晚无特殊技能，白天通过逻辑发言与投票放逐狼人。',
  },
};

export const CLASSIC_WEREWOLF_PRESETS: Record<number, readonly ClassicRoleId[]> = {
  // 6 人经典预设：2 狼 2 神 2 民，避免首夜刀唯一平民直接零发言终局
  6: ['WEREWOLF', 'WEREWOLF', 'SEER', 'WITCH', 'VILLAGER', 'VILLAGER'],
  7: [
    'WEREWOLF',
    'WEREWOLF',
    'SEER',
    'WITCH',
    'HUNTER',
    'VILLAGER',
    'VILLAGER',
  ],
  8: [
    'WEREWOLF',
    'WEREWOLF',
    'WEREWOLF',
    'SEER',
    'WITCH',
    'HUNTER',
    'VILLAGER',
    'VILLAGER',
  ],
  9: [
    'WEREWOLF',
    'WEREWOLF',
    'WEREWOLF',
    'SEER',
    'WITCH',
    'HUNTER',
    'VILLAGER',
    'VILLAGER',
    'VILLAGER',
  ],
  10: [
    'WEREWOLF',
    'WEREWOLF',
    'WEREWOLF',
    'SEER',
    'WITCH',
    'HUNTER',
    'GUARD',
    'VILLAGER',
    'VILLAGER',
    'VILLAGER',
  ],
  11: [
    'WEREWOLF',
    'WEREWOLF',
    'WEREWOLF',
    'SEER',
    'WITCH',
    'HUNTER',
    'GUARD',
    'VILLAGER',
    'VILLAGER',
    'VILLAGER',
    'VILLAGER',
  ],
  12: [
    'WEREWOLF',
    'WEREWOLF',
    'WEREWOLF',
    'WEREWOLF',
    'SEER',
    'WITCH',
    'HUNTER',
    'GUARD',
    'VILLAGER',
    'VILLAGER',
    'VILLAGER',
    'VILLAGER',
  ],
};

export function getRecommendedClassicDeck(playerCount: number): ClassicRoleId[] {
  const clamped = Math.max(6, Math.min(12, Math.trunc(playerCount)));
  return [...(CLASSIC_WEREWOLF_PRESETS[clamped] ?? CLASSIC_WEREWOLF_PRESETS[6]!)];
}

export interface ClassicDeckValidationResult {
  readonly valid: boolean;
  readonly errorCode: ErrorCode | null;
  readonly errorMessage: string | null;
}

export function validateClassicDeckConfig(
  roleIds: readonly ClassicRoleId[],
  playerCount: number,
): ClassicDeckValidationResult {
  if (!Number.isInteger(playerCount) || playerCount < 6 || playerCount > 12) {
    return {
      valid: false,
      errorCode: 'INVALID_PLAYER_COUNT',
      errorMessage: '经典多夜狼人杀需要 6 至 12 位玩家才能开始对局',
    };
  }
  if (roleIds.length !== playerCount) {
    return {
      valid: false,
      errorCode: 'INVALID_ROLE_CONFIG',
      errorMessage: `${playerCount} 人局必须恰好配置 ${playerCount} 张角色（当前 ${roleIds.length} 张）`,
    };
  }

  const counts: Record<ClassicRoleId, number> = {
    WEREWOLF: 0,
    SEER: 0,
    WITCH: 0,
    HUNTER: 0,
    GUARD: 0,
    VILLAGER: 0,
  };
  for (const r of roleIds) {
    if (!(r in CLASSIC_ROLE_DICTIONARY)) {
      return {
        valid: false,
        errorCode: 'INVALID_ROLE_CONFIG',
        errorMessage: '包含未知的经典狼人杀角色',
      };
    }
    counts[r] += 1;
    const def = CLASSIC_ROLE_DICTIONARY[r];
    if (counts[r] > def.maxCopies) {
      return {
        valid: false,
        errorCode: 'INVALID_ROLE_CONFIG',
        errorMessage: `角色「${def.nameZh}」最多只能配置 ${def.maxCopies} 张`,
      };
    }
  }

  const goodCount = playerCount - counts.WEREWOLF;
  if (counts.WEREWOLF < 1) {
    return {
      valid: false,
      errorCode: 'INVALID_ROLE_CONFIG',
      errorMessage: '配置中至少需要包含 1 名狼人',
    };
  }
  if (counts.WEREWOLF >= goodCount) {
    return {
      valid: false,
      errorCode: 'INVALID_ROLE_CONFIG',
      errorMessage: '狼人人数必须严格少于好人人数',
    };
  }

  return { valid: true, errorCode: null, errorMessage: null };
}

export const CLASSIC_PHASES = [
  'LOBBY',
  'NIGHT',
  'SHERIFF_ELECTION',
  'DAWN_ANNOUNCE',
  'HUNTER_SHOOT',
  'SHERIFF_TRANSFER',
  'DAY_DISCUSS',
  'DAY_VOTE',
  'PK_VOTE',
  'VOTE_RESULT',
  'LAST_WORDS',
  'GAME_OVER',
] as const;

export type ClassicPhase = (typeof CLASSIC_PHASES)[number];

export const CLASSIC_PHASE_LABELS: Record<ClassicPhase, string> = {
  LOBBY: '准备大厅',
  NIGHT: '黑夜降临',
  SHERIFF_ELECTION: '警长竞选',
  DAWN_ANNOUNCE: '天亮公布',
  HUNTER_SHOOT: '猎人开枪',
  SHERIFF_TRANSFER: '警徽移交',
  DAY_DISCUSS: '自由发言',
  DAY_VOTE: '公投放逐',
  PK_VOTE: '平票 PK',
  VOTE_RESULT: '公投结果',
  LAST_WORDS: '发表遗言',
  GAME_OVER: '对局复盘',
};

export type ClassicNightStep = 'WOLF_GUARD_SEER' | 'WITCH' | null;
export type ClassicSheriffStep = 'SIGNUP' | 'VOTE' | null;

export type ClassicDeathCause =
  | 'WOLF_KILL'
  | 'MILK_PIERCE'
  | 'WITCH_POISON'
  | 'DAY_VOTE'
  | 'HUNTER_SHOT';

export interface ClassicPlayerPublicView {
  readonly playerId: string;
  readonly nickname: string;
  readonly seatIndex: number;
  readonly colorIndex: number;
  readonly alive: boolean;
  readonly isSheriff: boolean;
  readonly deathDay: number | null;
}

export interface ClassicWolfChatMessage {
  readonly id: string;
  readonly playerId: string;
  readonly nickname: string;
  readonly content: string;
  readonly sentAt: number;
}

export interface ClassicSeerCheckRecord {
  readonly nightNumber: number;
  readonly targetPlayerId: string;
  readonly targetNickname: string;
  readonly camp: 'WEREWOLF' | 'GOOD';
  readonly summaryZh: string;
}

export interface ClassicWitchPrivateView {
  readonly hasAntidote: boolean;
  readonly hasPoison: boolean;
  /** 仅当女巫尚有解药且处于 NIGHT/WITCH 步骤时可见今晚被刀目标 */
  readonly tonightWolfTargetId: string | null;
  readonly tonightWolfTargetNickname: string | null;
  readonly actedTonight: boolean;
}

export interface ClassicTimelineEvent {
  readonly id: string;
  readonly dayNumber: number;
  readonly phase: ClassicPhase;
  readonly summaryZh: string;
  readonly at: number;
}

export interface ClassicFinalRoleReveal {
  readonly playerId: string;
  readonly nickname: string;
  readonly seatIndex: number;
  readonly roleId: ClassicRoleId;
  readonly roleNameZh: string;
  readonly alive: boolean;
  readonly deathDay: number | null;
  readonly deathCause: ClassicDeathCause | null;
}

export interface ClassicGameOverSummary {
  readonly roundId: string;
  readonly winner: ClassicWinner;
  readonly winReasonZh: string;
  readonly finalRoles: readonly ClassicFinalRoleReveal[];
  readonly timeline: readonly ClassicTimelineEvent[];
}

export interface ClassicWerewolfSnapshot {
  readonly phase: ClassicPhase;
  readonly roundId: string | null;
  readonly dayNumber: number;
  readonly nightStep: ClassicNightStep;
  readonly sheriffStep: ClassicSheriffStep;
  readonly phaseStartedAt: number | null;
  readonly phaseEndsAt: number | null;
  readonly enableSheriff: boolean;
  readonly deck: readonly ClassicRoleId[];
  readonly players: readonly ClassicPlayerPublicView[];
  readonly sheriffPlayerId: string | null;
  readonly sheriffCandidateIds: readonly string[];
  readonly sheriffVotedPlayerIds: readonly string[];
  readonly dawnDeadPlayerIds: readonly string[];
  readonly dawnSummaryZh: string | null;
  readonly activeHunterPlayerId: string | null;
  readonly activeSheriffTransferPlayerId: string | null;
  /** 正在发表遗言的被放逐玩家 ID（仅 LAST_WORDS 阶段非空）。 */
  readonly lastWordsPlayerId: string | null;
  readonly readyToVotePlayerIds: readonly string[];
  readonly pkCandidateIds: readonly string[];
  readonly votedPlayerIds: readonly string[];
  readonly lastVoteSummaryZh: string | null;
  readonly publicTimeline: readonly ClassicTimelineEvent[];
  // 严格按接收玩家过滤的私有字段
  readonly myPlayerId: string;
  readonly myAlive: boolean;
  readonly myRole: ClassicRoleId | null;
  readonly wolfAllyIds: readonly string[];
  readonly wolfKillVotes: Record<string, string | null>;
  readonly wolfChatMessages: readonly ClassicWolfChatMessage[];
  readonly seerChecks: readonly ClassicSeerCheckRecord[];
  readonly seerActedTonight: boolean;
  readonly witchInfo: ClassicWitchPrivateView | null;
  readonly guardLastProtectedId: string | null;
  readonly guardActedTonight: boolean;
  readonly myVoteTargetId: string | null;
  readonly gameOver: ClassicGameOverSummary | null;
  readonly [key: string]: unknown;
}

// ============================================================
// Classic Werewolf 命令载荷 Zod Schema
// ============================================================

export const classicRoleIdSchema = z.enum(CLASSIC_ROLE_IDS);

export const classicUpdateConfigPayloadSchema = z.object({
  roleIds: z.array(classicRoleIdSchema).min(6).max(12).optional(),
  enableSheriff: z.boolean().optional(),
});

export const classicStartRoundPayloadSchema = z.object({
  enableSheriff: z.boolean().optional(),
});

export const classicWolfKillPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128).nullable(),
});

export const classicWolfChatPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  content: z
    .string()
    .transform((v) => normalizeUserText(v))
    .pipe(z.string().min(1).max(200)),
});

export const classicGuardProtectPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128).nullable(),
});

export const classicSeerCheckPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128),
});

export const classicWitchActionPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  useAntidote: z.boolean().default(false),
  poisonTargetId: z.string().trim().min(1).max(128).nullable().default(null),
});

export const classicSheriffSignupPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  run: z.boolean(),
});

export const classicSheriffVotePayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  candidatePlayerId: z.string().trim().min(1).max(128).nullable(),
});

export const classicHunterShootPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128).nullable(),
});

export const classicSheriffTransferPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128).nullable(),
});

export const classicReadyToVotePayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  ready: z.boolean().optional(),
});

export const classicSubmitVotePayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128).nullable(),
});

export const classicFinishLastWordsPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
});

export const classicReturnToLobbyPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
});
