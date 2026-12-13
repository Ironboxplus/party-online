/**
 * 三人一夜狼人杀（首版 6 牌）共享规则常量、中文角色词典与纯校验函数。
 */

import type { ErrorCode } from './errors.js';
import { ERROR_MESSAGES } from './errors.js';

export const V1_ROLE_IDS = [
  'WEREWOLF',
  'SEER',
  'ROBBER',
  'TROUBLEMAKER',
  'VILLAGER',
] as const;

export type RoleId = (typeof V1_ROLE_IDS)[number];

export type Team = 'VILLAGE' | 'WEREWOLF';

export type WinStrategy = 'STRAT_VILLAGE' | 'STRAT_WEREWOLF';

export const GAME_PHASES = [
  'LOBBY',
  'NIGHT',
  'DAY',
  'VOTING',
  'RESOLUTION',
] as const;

export type GamePhase = (typeof GAME_PHASES)[number];

/**
 * 固定公开夜晚日程顺序。
 * 无论实际发牌后某角色是否全在中央牌，只要配置牌组中包含该角色，就按此顺序固定公开执行。
 */
export const PUBLIC_NIGHT_PHASE_ORDER = [
  'PHASE_WEREWOLVES',
  'PHASE_SEER',
  'PHASE_ROBBER',
  'PHASE_TROUBLEMAKER',
] as const;

export type NightPhaseId = (typeof PUBLIC_NIGHT_PHASE_ORDER)[number];

export const NIGHT_ACTION_TYPES = [
  'VIEW_FELLOW_WOLVES',
  'LONE_WOLF_PEEK',
  'VIEW_PLAYER_CARD',
  'VIEW_TWO_CENTER_CARDS',
  'SWAP_WITH_PLAYER_THEN_PEEK',
  'SWAP_TWO_OTHER_PLAYERS',
  'SKIP_ACTION',
] as const;

export type NightActionType = (typeof NIGHT_ACTION_TYPES)[number];

export const PLAYER_SEAT_IDS = ['SEAT_0', 'SEAT_1', 'SEAT_2'] as const;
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

export const SEAT_LABELS_ZH: Record<SeatId, string> = {
  SEAT_0: '一号位',
  SEAT_1: '二号位',
  SEAT_2: '三号位',
  CENTER_0: '中央左牌',
  CENTER_1: '中央中牌',
  CENTER_2: '中央右牌',
};

/**
 * 首版标准三人 6 牌配置（3 名玩家 + 3 张中央底牌）。
 */
export const STANDARD_THREE_PLAYER_DECK: readonly RoleId[] = [
  'WEREWOLF',
  'WEREWOLF',
  'SEER',
  'ROBBER',
  'TROUBLEMAKER',
  'VILLAGER',
] as const;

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
    nightInstructionZh: '选择 1 名其他玩家交换身份牌并查看换得的新身份。',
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
  PHASE_SEER: '预言家回合',
  PHASE_ROBBER: '强盗回合',
  PHASE_TROUBLEMAKER: '捣蛋鬼回合',
};

export const NIGHT_PHASE_TO_ROLE: Record<NightPhaseId, RoleId> = {
  PHASE_WEREWOLVES: 'WEREWOLF',
  PHASE_SEER: 'SEER',
  PHASE_ROBBER: 'ROBBER',
  PHASE_TROUBLEMAKER: 'TROUBLEMAKER',
};

export const TEAM_LABELS: Record<WinStrategy, string> = {
  STRAT_VILLAGE: '好人阵营',
  STRAT_WEREWOLF: '狼人阵营',
};

export interface DeckValidationResult {
  readonly valid: boolean;
  readonly errorCode: ErrorCode | null;
  readonly errorMessage: string | null;
}

/**
 * 校验首版 6 牌配置合法性：仅允许 5 种基础角色，总数必须等于 playerCount + 3，且至少含 1 张狼人。
 */
export function validateDeckConfig(
  roleIds: readonly RoleId[],
  playerCount: number,
): DeckValidationResult {
  if (playerCount !== 3) {
    return {
      valid: false,
      errorCode: 'INVALID_PLAYER_COUNT',
      errorMessage: ERROR_MESSAGES.INVALID_PLAYER_COUNT,
    };
  }

  const expectedCards = playerCount + 3;
  if (roleIds.length !== expectedCards) {
    return {
      valid: false,
      errorCode: 'INVALID_ROLE_CONFIG',
      errorMessage: `三人局必须恰好配置 ${expectedCards} 张角色牌（当前 ${roleIds.length} 张）`,
    };
  }

  const counts: Record<RoleId, number> = {
    WEREWOLF: 0,
    SEER: 0,
    ROBBER: 0,
    TROUBLEMAKER: 0,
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
      errorMessage: '牌组中至少需要包含 1 张「狼人」',
    };
  }

  return { valid: true, errorCode: null, errorMessage: null };
}

/**
 * 仅根据配置牌组生成固定公开夜晚日程（绝对不看实际发到玩家手上的牌）。
 * 对标准 6 牌恒定返回 ['PHASE_WEREWOLVES', 'PHASE_SEER', 'PHASE_ROBBER', 'PHASE_TROUBLEMAKER']。
 */
export function derivePublicNightSchedule(deck: readonly RoleId[]): NightPhaseId[] {
  const deckSet = new Set<RoleId>(deck);
  return PUBLIC_NIGHT_PHASE_ORDER.filter((phaseId) =>
    deckSet.has(NIGHT_PHASE_TO_ROLE[phaseId]),
  );
}
