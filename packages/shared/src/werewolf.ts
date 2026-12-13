/**
 * 一夜终极狼人杀（3–10 人全角色版）共享规则常量、中文角色词典、推荐板子与纯校验函数。
 *
 * 向后兼容保证：
 * - 3 人默认板子 STANDARD_THREE_PLAYER_DECK 与既有 6 牌规则/夜序 100% 保持一致；
 * - 扩展支持 3–10 人座位（SEAT_0..SEAT_9 + CENTER_0..CENTER_2）及 11 种经典一夜角色。
 */

import type { ErrorCode } from './errors.js';
import { ERROR_MESSAGES } from './errors.js';

export const V1_ROLE_IDS = [
  'WEREWOLF',
  'MINION',
  'MASON',
  'SEER',
  'ROBBER',
  'TROUBLEMAKER',
  'DRUNK',
  'INSOMNIAC',
  'TANNER',
  'HUNTER',
  'VILLAGER',
] as const;

export const ONE_NIGHT_ROLE_IDS = V1_ROLE_IDS;

export type RoleId = (typeof V1_ROLE_IDS)[number];

export type Team = 'VILLAGE' | 'WEREWOLF' | 'TANNER';

export type WinStrategy = 'STRAT_VILLAGE' | 'STRAT_WEREWOLF' | 'STRAT_TANNER';

export const GAME_PHASES = [
  'LOBBY',
  'NIGHT',
  'DAY',
  'VOTING',
  'RESOLUTION',
] as const;

export type GamePhase = (typeof GAME_PHASES)[number];

/**
 * 严格固定公开夜晚日程顺序（仅调度当前配置牌堆 deck 中含有的角色阶段，绝不窥探玩家手牌）。
 */
export const PUBLIC_NIGHT_PHASE_ORDER = [
  'PHASE_WEREWOLVES',
  'PHASE_MINION',
  'PHASE_MASON',
  'PHASE_SEER',
  'PHASE_ROBBER',
  'PHASE_TROUBLEMAKER',
  'PHASE_DRUNK',
  'PHASE_INSOMNIAC',
] as const;

export type NightPhaseId = (typeof PUBLIC_NIGHT_PHASE_ORDER)[number];

export const NIGHT_ACTION_TYPES = [
  'VIEW_FELLOW_WOLVES',
  'LONE_WOLF_PEEK',
  'VIEW_WOLVES_AS_MINION',
  'VIEW_FELLOW_MASONS',
  'VIEW_PLAYER_CARD',
  'VIEW_TWO_CENTER_CARDS',
  'SWAP_WITH_PLAYER_THEN_PEEK',
  'SWAP_TWO_OTHER_PLAYERS',
  'SWAP_WITH_CENTER_BLIND',
  'PEEK_OWN_CARD',
  'SKIP_ACTION',
] as const;

export type NightActionType = (typeof NIGHT_ACTION_TYPES)[number];

export const PLAYER_SEAT_IDS = [
  'SEAT_0',
  'SEAT_1',
  'SEAT_2',
  'SEAT_3',
  'SEAT_4',
  'SEAT_5',
  'SEAT_6',
  'SEAT_7',
  'SEAT_8',
  'SEAT_9',
] as const;
export type PlayerSeatId = (typeof PLAYER_SEAT_IDS)[number];

export const CENTER_SEAT_IDS = ['CENTER_0', 'CENTER_1', 'CENTER_2'] as const;
export type CenterSeatId = (typeof CENTER_SEAT_IDS)[number];

export const ALL_SEAT_IDS = [...PLAYER_SEAT_IDS, ...CENTER_SEAT_IDS] as const;
export type SeatId = (typeof ALL_SEAT_IDS)[number];

export function isPlayerSeatId(seatId: string): seatId is PlayerSeatId {
  return (PLAYER_SEAT_IDS as readonly string[]).includes(seatId);
}

export function isCenterSeatId(seatId: string): seatId is CenterSeatId {
  return (CENTER_SEAT_IDS as readonly string[]).includes(seatId);
}

export function getActivePlayerSeatIds(playerCount: number): PlayerSeatId[] {
  const clamped = Math.max(0, Math.min(PLAYER_SEAT_IDS.length, Math.trunc(playerCount)));
  return PLAYER_SEAT_IDS.slice(0, clamped);
}

export const SEAT_LABELS_ZH: Record<SeatId, string> = {
  SEAT_0: '一号位',
  SEAT_1: '二号位',
  SEAT_2: '三号位',
  SEAT_3: '四号位',
  SEAT_4: '五号位',
  SEAT_5: '六号位',
  SEAT_6: '七号位',
  SEAT_7: '八号位',
  SEAT_8: '九号位',
  SEAT_9: '十号位',
  CENTER_0: '中央左牌',
  CENTER_1: '中央中牌',
  CENTER_2: '中央右牌',
};

/**
 * 标准三人 6 牌配置（3 名玩家 + 3 张中央底牌）。
 */
export const STANDARD_THREE_PLAYER_DECK: readonly RoleId[] = [
  'WEREWOLF',
  'WEREWOLF',
  'SEER',
  'ROBBER',
  'TROUBLEMAKER',
  'VILLAGER',
] as const;

/**
 * 3–10 人一夜终极狼人杀推荐板子预设（每项恰好为 N + 3 张牌）。
 */
export const ONE_NIGHT_PRESETS: Record<number, readonly RoleId[]> = {
  3: STANDARD_THREE_PLAYER_DECK,
  4: [
    'WEREWOLF',
    'WEREWOLF',
    'SEER',
    'ROBBER',
    'TROUBLEMAKER',
    'DRUNK',
    'INSOMNIAC',
  ],
  5: [
    'WEREWOLF',
    'WEREWOLF',
    'MINION',
    'SEER',
    'ROBBER',
    'TROUBLEMAKER',
    'DRUNK',
    'INSOMNIAC',
  ],
  6: [
    'WEREWOLF',
    'WEREWOLF',
    'MINION',
    'MASON',
    'MASON',
    'SEER',
    'ROBBER',
    'TROUBLEMAKER',
    'INSOMNIAC',
  ],
  7: [
    'WEREWOLF',
    'WEREWOLF',
    'MINION',
    'MASON',
    'MASON',
    'SEER',
    'ROBBER',
    'TROUBLEMAKER',
    'DRUNK',
    'INSOMNIAC',
  ],
  8: [
    'WEREWOLF',
    'WEREWOLF',
    'MINION',
    'MASON',
    'MASON',
    'SEER',
    'ROBBER',
    'TROUBLEMAKER',
    'DRUNK',
    'INSOMNIAC',
    'TANNER',
  ],
  9: [
    'WEREWOLF',
    'WEREWOLF',
    'MINION',
    'MASON',
    'MASON',
    'SEER',
    'ROBBER',
    'TROUBLEMAKER',
    'DRUNK',
    'INSOMNIAC',
    'TANNER',
    'HUNTER',
  ],
  10: [
    'WEREWOLF',
    'WEREWOLF',
    'MINION',
    'MASON',
    'MASON',
    'SEER',
    'ROBBER',
    'TROUBLEMAKER',
    'DRUNK',
    'INSOMNIAC',
    'TANNER',
    'HUNTER',
    'VILLAGER',
  ],
};

export function getRecommendedOneNightDeck(playerCount: number): RoleId[] {
  const clamped = Math.max(3, Math.min(10, Math.trunc(playerCount)));
  return [...(ONE_NIGHT_PRESETS[clamped] ?? STANDARD_THREE_PLAYER_DECK)];
}

export interface RoleDefinition {
  readonly id: RoleId;
  readonly nameZh: string;
  readonly team: Team;
  readonly teamNameZh: string;
  readonly winStrategy: WinStrategy;
  readonly maxCopies: number;
  readonly nightPhaseId: NightPhaseId | null;
  readonly summaryZh: string;
  readonly nightInstructionZh: string;
}

export const ROLE_DICTIONARY: Record<RoleId, RoleDefinition> = {
  WEREWOLF: {
    id: 'WEREWOLF',
    nameZh: '狼人',
    team: 'WEREWOLF',
    teamNameZh: '狼人阵营',
    winStrategy: 'STRAT_WEREWOLF',
    maxCopies: 2,
    nightPhaseId: 'PHASE_WEREWOLVES',
    summaryZh: '夜晚与狼队友互认；若场上仅你一名狼人，可查看 1 张中央底牌。',
    nightInstructionZh: '确认同伴身份，或作为孤狼查看 1 张中央底牌。',
  },
  MINION: {
    id: 'MINION',
    nameZh: '爪牙',
    team: 'WEREWOLF',
    teamNameZh: '狼人阵营',
    winStrategy: 'STRAT_WEREWOLF',
    maxCopies: 1,
    nightPhaseId: 'PHASE_MINION',
    summaryZh: '属于狼人阵营，夜晚能看到所有在场狼人（狼人看不到你），掩护狼人存活即胜。',
    nightInstructionZh: '查看场上所有狼人身份，记住并掩护他们。',
  },
  MASON: {
    id: 'MASON',
    nameZh: '守夜人',
    team: 'VILLAGE',
    teamNameZh: '好人阵营',
    winStrategy: 'STRAT_VILLAGE',
    maxCopies: 2,
    nightPhaseId: 'PHASE_MASON',
    summaryZh: '成对出现的好人角色，夜晚与另一名守夜人互相确认身份。',
    nightInstructionZh: '确认另一名守夜人是否在场。',
  },
  SEER: {
    id: 'SEER',
    nameZh: '预言家',
    team: 'VILLAGE',
    teamNameZh: '好人阵营',
    winStrategy: 'STRAT_VILLAGE',
    maxCopies: 1,
    nightPhaseId: 'PHASE_SEER',
    summaryZh: '夜晚可查看 1 名其他玩家的底牌，或同时查看 2 张中央底牌。',
    nightInstructionZh: '选择查看 1 名其他玩家底牌，或查看 2 张中央底牌。',
  },
  ROBBER: {
    id: 'ROBBER',
    nameZh: '强盗',
    team: 'VILLAGE',
    teamNameZh: '好人阵营',
    winStrategy: 'STRAT_VILLAGE',
    maxCopies: 1,
    nightPhaseId: 'PHASE_ROBBER',
    summaryZh: '夜晚可与 1 名其他玩家交换底牌，并立即查看自己换得的新牌。',
    nightInstructionZh: '选择 1 名其他玩家交换身份并查看换得的新身份。',
  },
  TROUBLEMAKER: {
    id: 'TROUBLEMAKER',
    nameZh: '捣蛋鬼',
    team: 'VILLAGE',
    teamNameZh: '好人阵营',
    winStrategy: 'STRAT_VILLAGE',
    maxCopies: 1,
    nightPhaseId: 'PHASE_TROUBLEMAKER',
    summaryZh: '夜晚可秘密交换另外 2 名玩家的底牌（不查看牌面）。',
    nightInstructionZh: '选择另外 2 名玩家秘密互换他们的底牌。',
  },
  DRUNK: {
    id: 'DRUNK',
    nameZh: '酒鬼',
    team: 'VILLAGE',
    teamNameZh: '好人阵营',
    winStrategy: 'STRAT_VILLAGE',
    maxCopies: 1,
    nightPhaseId: 'PHASE_DRUNK',
    summaryZh: '夜晚必须与 1 张中央底牌秘密互换，但不能查看自己换得的新身份。',
    nightInstructionZh: '选择 1 张中央底牌与自己盲换（不查看新身份）。',
  },
  INSOMNIAC: {
    id: 'INSOMNIAC',
    nameZh: '失眠者',
    team: 'VILLAGE',
    teamNameZh: '好人阵营',
    winStrategy: 'STRAT_VILLAGE',
    maxCopies: 1,
    nightPhaseId: 'PHASE_INSOMNIAC',
    summaryZh: '夜晚最后醒来查看自己当前席位的真实身份，确认是否被他人调换。',
    nightInstructionZh: '查看自己当前席位的最终身份。',
  },
  TANNER: {
    id: 'TANNER',
    nameZh: '皮匠',
    team: 'TANNER',
    teamNameZh: '皮匠独立阵营',
    winStrategy: 'STRAT_TANNER',
    maxCopies: 1,
    nightPhaseId: null,
    summaryZh: '独立阵营，厌世求死：只有自己被投票出局才能获胜（若与狼同死则与好人同胜）。',
    nightInstructionZh: '夜晚静待天亮，白天想办法让自己成为公投焦点。',
  },
  HUNTER: {
    id: 'HUNTER',
    nameZh: '猎人',
    team: 'VILLAGE',
    teamNameZh: '好人阵营',
    winStrategy: 'STRAT_VILLAGE',
    maxCopies: 1,
    nightPhaseId: null,
    summaryZh: '若自己在公投中出局，你投票指向的玩家会随你一同出局并重新结算胜负。',
    nightInstructionZh: '夜晚静待天亮，投票时慎重瞄准最可疑的目标。',
  },
  VILLAGER: {
    id: 'VILLAGER',
    nameZh: '村民',
    team: 'VILLAGE',
    teamNameZh: '好人阵营',
    winStrategy: 'STRAT_VILLAGE',
    maxCopies: 3,
    nightPhaseId: null,
    summaryZh: '夜晚无行动技能，白天通过发言与推理找出狼人。',
    nightInstructionZh: '夜晚静待天亮，注意倾听白天的线索。',
  },
};

export const GAME_PHASE_LABELS: Record<GamePhase, string> = {
  LOBBY: '准备大厅',
  NIGHT: '入夜行动',
  DAY: '白天讨论',
  VOTING: '匿名投票',
  RESOLUTION: '真相结算',
};

export const NIGHT_PHASE_LABELS: Record<NightPhaseId, string> = {
  PHASE_WEREWOLVES: '狼人回合',
  PHASE_MINION: '爪牙回合',
  PHASE_MASON: '守夜人回合',
  PHASE_SEER: '预言家回合',
  PHASE_ROBBER: '强盗回合',
  PHASE_TROUBLEMAKER: '捣蛋鬼回合',
  PHASE_DRUNK: '酒鬼回合',
  PHASE_INSOMNIAC: '失眠者回合',
};

export const NIGHT_PHASE_TO_ROLE: Record<NightPhaseId, RoleId> = {
  PHASE_WEREWOLVES: 'WEREWOLF',
  PHASE_MINION: 'MINION',
  PHASE_MASON: 'MASON',
  PHASE_SEER: 'SEER',
  PHASE_ROBBER: 'ROBBER',
  PHASE_TROUBLEMAKER: 'TROUBLEMAKER',
  PHASE_DRUNK: 'DRUNK',
  PHASE_INSOMNIAC: 'INSOMNIAC',
};

export const TEAM_LABELS: Record<WinStrategy, string> = {
  STRAT_VILLAGE: '好人阵营',
  STRAT_WEREWOLF: '狼人阵营',
  STRAT_TANNER: '皮匠阵营',
};

export interface DeckValidationResult {
  readonly valid: boolean;
  readonly errorCode: ErrorCode | null;
  readonly errorMessage: string | null;
}

/**
 * 校验 3–10 人一夜终极狼人杀牌组配置合法性：
 * 总数必须等于 playerCount + 3，且每种角色不超过上限，并至少含 1 张狼人。
 */
export function validateDeckConfig(
  roleIds: readonly RoleId[],
  playerCount: number,
): DeckValidationResult {
  if (!Number.isInteger(playerCount) || playerCount < 3 || playerCount > 10) {
    return {
      valid: false,
      errorCode: 'INVALID_PLAYER_COUNT',
      errorMessage: '一夜终极狼人杀需要 3 至 10 位玩家才能开始对局',
    };
  }

  const expectedCards = playerCount + 3;
  if (roleIds.length !== expectedCards) {
    return {
      valid: false,
      errorCode: 'INVALID_ROLE_CONFIG',
      errorMessage: `${playerCount} 人局必须恰好配置 ${expectedCards} 个角色（当前 ${roleIds.length} 个）`,
    };
  }

  const counts: Record<RoleId, number> = {
    WEREWOLF: 0,
    MINION: 0,
    MASON: 0,
    SEER: 0,
    ROBBER: 0,
    TROUBLEMAKER: 0,
    DRUNK: 0,
    INSOMNIAC: 0,
    TANNER: 0,
    HUNTER: 0,
    VILLAGER: 0,
  };

  for (const roleId of roleIds) {
    if (!(roleId in ROLE_DICTIONARY)) {
      return {
        valid: false,
        errorCode: 'INVALID_ROLE_CONFIG',
        errorMessage: ERROR_MESSAGES.INVALID_ROLE_CONFIG,
      };
    }
    counts[roleId] += 1;
    const def = ROLE_DICTIONARY[roleId];
    if (counts[roleId] > def.maxCopies) {
      return {
        valid: false,
        errorCode: 'INVALID_ROLE_CONFIG',
        errorMessage: `角色「${def.nameZh}」最多只能配置 ${def.maxCopies} 张`,
      };
    }
  }

  if (counts.WEREWOLF < 1) {
    return {
      valid: false,
      errorCode: 'INVALID_ROLE_CONFIG',
      errorMessage: '配置中至少需要包含 1 张「狼人」',
    };
  }

  return { valid: true, errorCode: null, errorMessage: null };
}

/**
 * 仅根据配置牌组生成固定公开夜晚日程（绝对不窥探实际发到玩家手上的牌）。
 */
export function derivePublicNightSchedule(deck: readonly RoleId[]): NightPhaseId[] {
  const deckSet = new Set<RoleId>(deck);
  return PUBLIC_NIGHT_PHASE_ORDER.filter((phaseId) =>
    deckSet.has(NIGHT_PHASE_TO_ROLE[phaseId]),
  );
}
