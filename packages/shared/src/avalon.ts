/**
 * 「阿瓦隆（Avalon）」5–10 人圆桌推理游戏共享协议、官方人数配置表、角色词典与 Zod Schema。
 *
 * 规则严格对齐 The Resistance: Avalon 官方 5–10 人规则：
 * - 蓝方（亚瑟阵营）：梅林、派西维尔、亚瑟忠臣；
 * - 红方（莫德雷德阵营）：刺客、莫甘娜、莫德雷德、奥伯伦、莫德雷德爪牙；
 * - 5 轮任务先胜 3 轮；7–10 人第 4 轮需 2 张任务失败票才算失败；
 * - 连续 5 次组队被否决红方直接获胜；蓝方先胜 3 轮后刺客可刺杀梅林反杀；
 * - 7–10 人可选开启「湖中仙女」机制（第 2、3、4 轮任务后查验 1 名玩家阵营并移交令牌）。
 */

import { z } from 'zod';
import type { GamePluginMetadata } from './plugin.js';

export const AVALON_GAME_ID = 'avalon' as const;

export const AVALON_META: GamePluginMetadata = {
  id: AVALON_GAME_ID,
  name: '阿瓦隆',
  subtitle: '5–10 人 · 圆桌组队 · 语音逻辑博弈',
  description:
    '5 至 10 名玩家扮演亚瑟圆桌骑士与莫德雷德爪牙，围绕五轮任务展开组队、公开投票与暗投执行，完整支持梅林、派西维尔、刺客、莫甘娜、莫德雷德、奥伯伦与湖中仙女查验机制。',
  status: 'available',
  integrationMode: 'web-native',
  minPlayers: 5,
  maxPlayers: 10,
  recommendedPlayers: 7,
  estimatedMinutes: 18,
  supportsVoice: true,
  mediaCapabilities: {
    audio: true,
    video: false,
    screenShare: false,
    dataChannel: false,
  },
};

export const AVALON_MIN_PLAYERS = 5;
export const AVALON_MAX_PLAYERS = 10;
export const AVALON_TOTAL_QUESTS = 5;
export const AVALON_QUEST_WIN_THRESHOLD = 3;
export const AVALON_MAX_CONSECUTIVE_REJECTIONS = 5;

export const AVALON_ALIGNMENTS = ['good', 'evil'] as const;
export type AvalonAlignment = (typeof AVALON_ALIGNMENTS)[number];

export const AVALON_ROLE_IDS = [
  'MERLIN',
  'PERCIVAL',
  'LOYAL_SERVANT',
  'ASSASSIN',
  'MORGANA',
  'MORDRED',
  'OBERON',
  'MINION',
] as const;
export type AvalonRoleId = (typeof AVALON_ROLE_IDS)[number];

export interface AvalonRoleDefinition {
  readonly id: AvalonRoleId;
  readonly nameZh: string;
  readonly alignment: AvalonAlignment;
  readonly campLabelZh: string;
  readonly summaryZh: string;
  readonly visionHintZh: string;
}

export const AVALON_ROLE_DICTIONARY: Record<AvalonRoleId, AvalonRoleDefinition> = {
  MERLIN: {
    id: 'MERLIN',
    nameZh: '梅林',
    alignment: 'good',
    campLabelZh: '蓝方 · 亚瑟阵营',
    summaryZh: '洞察多数红方身份的大魔法师，需暗中引导蓝方完成任务同时隐藏自身行踪。',
    visionHintZh: '开局可见除莫德雷德外的全部红方成员。',
  },
  PERCIVAL: {
    id: 'PERCIVAL',
    nameZh: '派西维尔',
    alignment: 'good',
    campLabelZh: '蓝方 · 亚瑟阵营',
    summaryZh: '能够感应两位神秘人影的护卫骑士，需辨别真正的梅林并保护其不被刺杀。',
    visionHintZh: '开局同时看到梅林与莫甘娜两位模糊人影（无法直接区分）。',
  },
  LOYAL_SERVANT: {
    id: 'LOYAL_SERVANT',
    nameZh: '亚瑟忠臣',
    alignment: 'good',
    campLabelZh: '蓝方 · 亚瑟阵营',
    summaryZh: '忠诚的圆桌骑士，凭借投票记录与发言逻辑找出潜伏红方。',
    visionHintZh: '开局无额外视野信息，依靠公开投票矩阵与推理取胜。',
  },
  ASSASSIN: {
    id: 'ASSASSIN',
    nameZh: '刺客',
    alignment: 'evil',
    campLabelZh: '红方 · 莫德雷德阵营',
    summaryZh: '潜伏于圆桌的致命杀手，即使蓝方连赢三轮任务，仍可在终局刺杀梅林逆转获胜。',
    visionHintZh: '开局与除奥伯伦外的红方同伴互认。',
  },
  MORGANA: {
    id: 'MORGANA',
    nameZh: '莫甘娜',
    alignment: 'evil',
    campLabelZh: '红方 · 莫德雷德阵营',
    summaryZh: '伪装成梅林迷惑派西维尔的女巫，善于以假乱真破坏蓝方信任链。',
    visionHintZh: '开局与除奥伯伦外的红方同伴互认，并会出现在派西维尔视野中。',
  },
  MORDRED: {
    id: 'MORDRED',
    nameZh: '莫德雷德',
    alignment: 'evil',
    campLabelZh: '红方 · 莫德雷德阵营',
    summaryZh: '深藏暗影的红方首领，连梅林也无法察觉其真实立场。',
    visionHintZh: '对梅林隐身；与除奥伯伦外的红方同伴互认。',
  },
  OBERON: {
    id: 'OBERON',
    nameZh: '奥伯伦',
    alignment: 'evil',
    campLabelZh: '红方 · 莫德雷德阵营',
    summaryZh: '孤身行动的神秘红方成员，既看不到红方同伴，也不被红方同伴知晓。',
    visionHintZh: '开局无红方同伴视野（梅林仍能看到奥伯伦）。',
  },
  MINION: {
    id: 'MINION',
    nameZh: '莫德雷德爪牙',
    alignment: 'evil',
    campLabelZh: '红方 · 莫德雷德阵营',
    summaryZh: '协助红方破坏任务或制造连续五次否决的潜伏成员。',
    visionHintZh: '开局与除奥伯伦外的红方同伴互认。',
  },
};

export const AVALON_PHASES = [
  'LOBBY',
  'TEAM_PROPOSE',
  'TEAM_VOTE',
  'QUEST_VOTE',
  'LADY_CHECK',
  'ASSASSINATE',
  'GAME_OVER',
] as const;
export type AvalonPhase = (typeof AVALON_PHASES)[number];

export const AVALON_PHASE_LABELS_ZH: Record<AvalonPhase, string> = {
  LOBBY: '准备大厅',
  TEAM_PROPOSE: '队长组队',
  TEAM_VOTE: '圆桌表决',
  QUEST_VOTE: '执行任务',
  LADY_CHECK: '湖中仙女查验',
  ASSASSINATE: '终局刺杀梅林',
  GAME_OVER: '对局结算',
};

export const AVALON_WIN_REASONS = [
  'THREE_QUESTS_EVIL',
  'FIVE_REJECTIONS',
  'ASSASSIN_HIT_MERLIN',
  'ASSASSIN_MISSED',
] as const;
export type AvalonWinReason = (typeof AVALON_WIN_REASONS)[number];

export const AVALON_WIN_REASON_LABELS_ZH: Record<AvalonWinReason, string> = {
  THREE_QUESTS_EVIL: '红方率先破坏 3 轮任务获胜',
  FIVE_REJECTIONS: '连续 5 次组队被否决，红方直接获胜',
  ASSASSIN_HIT_MERLIN: '刺客终局精准刺杀梅林，红方反杀获胜',
  ASSASSIN_MISSED: '蓝方完成 3 轮任务且刺客刺杀落空，蓝方获胜',
};

/**
 * 官方 5–10 人每轮任务出车人数表（索引 0..4 对应第 1..5 轮）。
 */
export const AVALON_TEAM_SIZES: Record<
  number,
  readonly [number, number, number, number, number]
> = {
  5: [2, 3, 2, 3, 3],
  6: [2, 3, 4, 3, 4],
  7: [2, 3, 3, 4, 4],
  8: [3, 4, 4, 5, 5],
  9: [3, 4, 4, 5, 5],
  10: [3, 4, 4, 5, 5],
};

/**
 * 官方 5–10 人每轮任务判定失败所需的最少失败票数表（7 人及以上第 4 轮需 2 票失败才算失败）。
 */
export const AVALON_QUEST_FAILS_REQUIRED: Record<
  number,
  readonly [number, number, number, number, number]
> = {
  5: [1, 1, 1, 1, 1],
  6: [1, 1, 1, 1, 1],
  7: [1, 1, 1, 2, 1],
  8: [1, 1, 1, 2, 1],
  9: [1, 1, 1, 2, 1],
  10: [1, 1, 1, 2, 1],
};

/**
 * 官方 5–10 人阵营人数表（蓝方人数 / 红方人数）。
 */
export const AVALON_CAMP_COUNTS: Record<number, { readonly good: number; readonly evil: number }> = {
  5: { good: 3, evil: 2 },
  6: { good: 4, evil: 2 },
  7: { good: 4, evil: 3 },
  8: { good: 5, evil: 3 },
  9: { good: 6, evil: 3 },
  10: { good: 6, evil: 4 },
};

const AVALON_BASE_DISTRIBUTION: Record<number, readonly AvalonRoleId[]> = {
  5: ['MERLIN', 'LOYAL_SERVANT', 'LOYAL_SERVANT', 'ASSASSIN', 'MINION'],
  6: [
    'MERLIN',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'ASSASSIN',
    'MINION',
  ],
  7: [
    'MERLIN',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'ASSASSIN',
    'MINION',
    'MINION',
  ],
  8: [
    'MERLIN',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'ASSASSIN',
    'MINION',
    'MINION',
  ],
  9: [
    'MERLIN',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'ASSASSIN',
    'MINION',
    'MINION',
  ],
  10: [
    'MERLIN',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'LOYAL_SERVANT',
    'ASSASSIN',
    'MINION',
    'MINION',
    'MINION',
  ],
};

export interface AvalonRoomConfig {
  readonly usePercivalMorgana: boolean;
  readonly useMordred: boolean;
  readonly useOberon: boolean;
  readonly enableLadyOfLake: boolean;
}

export const DEFAULT_AVALON_CONFIG: AvalonRoomConfig = {
  usePercivalMorgana: true,
  useMordred: false,
  useOberon: false,
  enableLadyOfLake: false,
};

/**
 * 5–10 人官方推荐配置预设。
 */
export const AVALON_RECOMMENDED_CONFIGS: Record<number, AvalonRoomConfig> = {
  5: {
    usePercivalMorgana: true,
    useMordred: false,
    useOberon: false,
    enableLadyOfLake: false,
  },
  6: {
    usePercivalMorgana: true,
    useMordred: false,
    useOberon: false,
    enableLadyOfLake: false,
  },
  7: {
    usePercivalMorgana: true,
    useMordred: false,
    useOberon: true,
    enableLadyOfLake: true,
  },
  8: {
    usePercivalMorgana: true,
    useMordred: true,
    useOberon: false,
    enableLadyOfLake: true,
  },
  9: {
    usePercivalMorgana: true,
    useMordred: true,
    useOberon: false,
    enableLadyOfLake: true,
  },
  10: {
    usePercivalMorgana: true,
    useMordred: true,
    useOberon: true,
    enableLadyOfLake: true,
  },
};

export function avalonQuestTeamSize(playerCount: number, questNumber: number): number {
  const sizes = AVALON_TEAM_SIZES[playerCount];
  if (!sizes) {
    throw new Error(`阿瓦隆仅支持 5 至 10 人，收到 ${playerCount}`);
  }
  const size = sizes[questNumber - 1];
  if (size === undefined) {
    throw new Error(`无效的任务轮次：${questNumber}`);
  }
  return size;
}

/**
 * 返回指定人数与轮次判定任务失败所需的最少失败票数（7–10 人第 4 轮为 2，其余均为 1）。
 */
export function avalonFailsRequired(
  playerCount: number,
  questNumber: number,
): number {
  const row = AVALON_QUEST_FAILS_REQUIRED[playerCount];
  if (!row) {
    throw new Error(`阿瓦隆仅支持 5 至 10 人，收到 ${playerCount}`);
  }
  const required = row[questNumber - 1];
  if (required === undefined) {
    throw new Error(`无效的任务轮次：${questNumber}`);
  }
  return required;
}

/**
 * 官方规则：7–10 人局第 4 轮任务必须收到至少 2 张失败票才算任务失败。
 */
export function avalonTwoFailsRequired(
  playerCount: number,
  questNumber: number,
): boolean {
  const row = AVALON_QUEST_FAILS_REQUIRED[playerCount];
  if (!row) return false;
  return (row[questNumber - 1] ?? 1) >= 2;
}

/**
 * 湖中仙女查验时机：7 人及以上且开启湖中仙女时，在第 2、3、4 轮任务结束后触发。
 */
export function avalonLadyActiveAfterQuest(
  playerCount: number,
  completedQuestNumber: number,
  config: AvalonRoomConfig,
): boolean {
  return (
    config.enableLadyOfLake &&
    playerCount >= 7 &&
    completedQuestNumber >= 2 &&
    completedQuestNumber <= 4
  );
}

export interface AvalonConfigValidation {
  readonly valid: boolean;
  readonly messageZh: string | null;
}

export function validateAvalonConfig(
  playerCount: number,
  config: AvalonRoomConfig,
): AvalonConfigValidation {
  const base = AVALON_BASE_DISTRIBUTION[playerCount];
  if (!base) {
    return {
      valid: false,
      messageZh: '阿瓦隆仅支持 5 至 10 名玩家开局',
    };
  }
  if (config.enableLadyOfLake && playerCount < 7) {
    return {
      valid: false,
      messageZh: '湖中仙女机制需要 7 名及以上玩家才能开启',
    };
  }
  const minionSlots = base.filter((r) => r === 'MINION').length;
  const neededMinionSlots =
    (config.usePercivalMorgana ? 1 : 0) +
    (config.useMordred ? 1 : 0) +
    (config.useOberon ? 1 : 0);
  if (neededMinionSlots > minionSlots) {
    return {
      valid: false,
      messageZh: `当前 ${playerCount} 人局仅有 ${minionSlots} 个额外红方特殊角色席位，无法同时启用所选全部特殊角色`,
    };
  }
  const loyalSlots = base.filter((r) => r === 'LOYAL_SERVANT').length;
  if (config.usePercivalMorgana && loyalSlots < 1) {
    return {
      valid: false,
      messageZh: '当前人数配置不足以加入派西维尔',
    };
  }
  return { valid: true, messageZh: null };
}

function replaceFirstRole(
  pool: AvalonRoleId[],
  from: AvalonRoleId,
  to: AvalonRoleId,
): void {
  const idx = pool.indexOf(from);
  if (idx === -1) {
    throw new Error(`角色池中缺少可替换的 ${from}`);
  }
  pool[idx] = to;
}

/**
 * 依据人数与特殊角色配置生成本局完整身份列表。
 */
export function buildAvalonRolePool(
  playerCount: number,
  config: AvalonRoomConfig,
): AvalonRoleId[] {
  const check = validateAvalonConfig(playerCount, config);
  if (!check.valid) {
    throw new Error(check.messageZh ?? '阿瓦隆配置无效');
  }
  const pool: AvalonRoleId[] = [...AVALON_BASE_DISTRIBUTION[playerCount]!];
  if (config.usePercivalMorgana) {
    replaceFirstRole(pool, 'LOYAL_SERVANT', 'PERCIVAL');
    replaceFirstRole(pool, 'MINION', 'MORGANA');
  }
  if (config.useMordred) {
    replaceFirstRole(pool, 'MINION', 'MORDRED');
  }
  if (config.useOberon) {
    replaceFirstRole(pool, 'MINION', 'OBERON');
  }
  return pool;
}

// ---------- 共享快照数据结构 ----------

export type AvalonKnownRelation = 'evil' | 'merlin_or_morgana';

export interface AvalonKnownPlayerView {
  readonly playerId: string;
  readonly nickname: string;
  readonly seatIndex: number;
  readonly relation: AvalonKnownRelation;
  readonly labelZh: string;
}

export interface AvalonPlayerPublicView {
  readonly playerId: string;
  readonly nickname: string;
  readonly seatIndex: number;
  readonly colorIndex: number;
  readonly isConnected: boolean;
  readonly isLeader: boolean;
  readonly isOnProposedTeam: boolean;
  readonly isLadyHolder: boolean;
  readonly hasHeldLady: boolean;
  readonly hasBeenLadyChecked: boolean;
}

export interface AvalonVoteRecord {
  readonly questNumber: number;
  readonly attemptNumber: number;
  readonly leaderPlayerId: string;
  readonly leaderNickname: string;
  readonly teamPlayerIds: readonly string[];
  readonly votes: Record<string, boolean>;
  readonly approveCount: number;
  readonly rejectCount: number;
  readonly approved: boolean;
}

export interface AvalonQuestRecord {
  readonly questNumber: number;
  readonly teamSize: number;
  readonly leaderPlayerId: string;
  readonly teamPlayerIds: readonly string[];
  readonly successCount: number;
  readonly failCount: number;
  readonly outcome: 'success' | 'fail';
  readonly twoFailsRequired: boolean;
}

export interface AvalonLadyPublicRecord {
  readonly questNumber: number;
  readonly inspectorPlayerId: string;
  readonly inspectorNickname: string;
  readonly targetPlayerId: string;
  readonly targetNickname: string;
}

export interface AvalonLadyPrivateFinding {
  readonly questNumber: number;
  readonly targetPlayerId: string;
  readonly targetNickname: string;
  readonly alignment: AvalonAlignment;
  readonly alignmentLabelZh: string;
}

export interface AvalonGameOverSummary {
  readonly winner: AvalonAlignment;
  readonly winnerLabelZh: string;
  readonly winReason: AvalonWinReason;
  readonly summaryZh: string;
  readonly assassinPlayerId: string | null;
  readonly assassinTargetPlayerId: string | null;
  readonly revealedRoles: Record<string, AvalonRoleId>;
}

export interface AvalonSnapshot {
  readonly phase: AvalonPhase;
  readonly roundId: string | null;
  readonly phaseStartedAt: number | null;
  readonly phaseEndsAt: number | null;
  readonly config: AvalonRoomConfig;
  readonly plannedRoles: readonly AvalonRoleId[];
  readonly players: readonly AvalonPlayerPublicView[];
  readonly currentQuestNumber: number;
  readonly teamSizeRequired: number;
  readonly twoFailsRequired: boolean;
  readonly questTeamSizes: readonly number[];
  readonly leaderPlayerId: string | null;
  readonly rejectedCount: number;
  readonly proposedTeam: readonly string[];
  readonly teamVoteSubmittedIds: readonly string[];
  readonly myTeamVote: boolean | null;
  readonly questVoteSubmittedIds: readonly string[];
  readonly myQuestVote: boolean | null;
  readonly questHistory: readonly AvalonQuestRecord[];
  readonly voteHistory: readonly AvalonVoteRecord[];
  readonly ladyHolderPlayerId: string | null;
  readonly ladyHistory: readonly AvalonLadyPublicRecord[];
  readonly ladyCheckedPlayerIds: readonly string[];
  readonly ladyIneligiblePlayerIds: readonly string[];
  readonly goodWins: number;
  readonly evilWins: number;
  readonly myRole: AvalonRoleId | null;
  readonly myAlignment: AvalonAlignment | null;
  readonly knownPlayers: readonly AvalonKnownPlayerView[];
  readonly myLadyFindings: readonly AvalonLadyPrivateFinding[];
  readonly canIMakeDecision: boolean;
  readonly gameOver: AvalonGameOverSummary | null;
  readonly [key: string]: unknown;
}

// ---------- 命令载荷 Zod Schema ----------

export const avalonConfigSchema = z.object({
  usePercivalMorgana: z.boolean().optional(),
  useMordred: z.boolean().optional(),
  useOberon: z.boolean().optional(),
  enableLadyOfLake: z.boolean().optional(),
});

export const avalonConfigureGamePayloadSchema = z.object({
  usePercivalMorgana: z.boolean().optional(),
  useMordred: z.boolean().optional(),
  useOberon: z.boolean().optional(),
  enableLadyOfLake: z.boolean().optional(),
  useRecommendedPreset: z.boolean().optional(),
  config: avalonConfigSchema.optional(),
});
export type AvalonConfigureGamePayload = z.infer<
  typeof avalonConfigureGamePayloadSchema
>;

export const avalonStartRoundPayloadSchema = z.object({
  config: avalonConfigSchema.optional(),
});
export type AvalonStartRoundPayload = z.infer<
  typeof avalonStartRoundPayloadSchema
>;

export const avalonProposeTeamPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  teamPlayerIds: z
    .array(z.string().trim().min(1).max(128))
    .min(1)
    .max(10),
});
export type AvalonProposeTeamPayload = z.infer<
  typeof avalonProposeTeamPayloadSchema
>;

export const avalonVoteTeamPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  approve: z.boolean(),
});
export type AvalonVoteTeamPayload = z.infer<typeof avalonVoteTeamPayloadSchema>;

export const avalonVoteQuestPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  success: z.boolean(),
});
export type AvalonVoteQuestPayload = z.infer<
  typeof avalonVoteQuestPayloadSchema
>;

export const avalonLadyCheckPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128),
});
export type AvalonLadyCheckPayload = z.infer<
  typeof avalonLadyCheckPayloadSchema
>;

export const avalonAssassinatePayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128),
});
export type AvalonAssassinatePayload = z.infer<
  typeof avalonAssassinatePayloadSchema
>;

export const avalonReturnToLobbyPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128).optional(),
});
export type AvalonReturnToLobbyPayload = z.infer<
  typeof avalonReturnToLobbyPayloadSchema
>;
