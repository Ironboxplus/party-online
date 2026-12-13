/**
 * 一夜狼人杀对局状态工厂：实现三层身份严格分离与可注入确定性洗牌 RNG。
 */

import crypto from 'node:crypto';
import {
  CENTER_SEAT_IDS,
  NIGHT_PHASE_TO_ROLE,
  PLAYER_SEAT_IDS,
  derivePublicNightSchedule,
  type KnowledgeRecord,
  type PlayerSeatId,
  type RoleId,
  type SeatId,
} from '@online/shared';
import type { ServerTimingConfig } from '../../config.js';
import type {
  GameSessionMemberInfo,
  InternalSeat,
  NightPhaseRuntimeEntry,
  WerewolfRoundState,
} from './types.js';

export function shuffleWithRng<T>(
  items: readonly T[],
  rng: () => number,
): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

export interface CreateWerewolfRoundParams {
  readonly members: readonly GameSessionMemberInfo[];
  readonly deck: readonly RoleId[];
  readonly timing: ServerTimingConfig;
  readonly rng?: () => number;
  /** 测试专用确定性发牌顺序：[SEAT_0, SEAT_1, SEAT_2, CENTER_0, CENTER_1, CENTER_2]。 */
  readonly fixedDeal?: readonly RoleId[];
  readonly roundId?: string;
}

export function createWerewolfRoundState(
  params: CreateWerewolfRoundParams,
): WerewolfRoundState {
  const { members, deck, timing } = params;
  if (members.length !== 3) {
    throw new Error(`三人一夜狼人杀需要 3 位玩家，当前为 ${members.length}`);
  }
  if (deck.length !== 6) {
    throw new Error(`三人一夜狼人杀需要 6 张角色牌，当前为 ${deck.length}`);
  }

  const dealtCards: RoleId[] = params.fixedDeal
    ? [...params.fixedDeal]
    : shuffleWithRng(deck, params.rng ?? Math.random);

  if (dealtCards.length !== 6) {
    throw new Error('发牌结果必须恰好为 6 张牌');
  }

  const initialRolesMutable = new Map<SeatId, RoleId>();
  const seats = new Map<SeatId, InternalSeat>();
  const playerSeatMapMutable = new Map<string, PlayerSeatId>();
  const privateKnowledge = new Map<string, KnowledgeRecord[]>();

  // 分配 3 名玩家座位 SEAT_0..2
  for (let i = 0; i < PLAYER_SEAT_IDS.length; i++) {
    const seatId = PLAYER_SEAT_IDS[i]!;
    const member = members[i]!;
    const roleId = dealtCards[i]!;

    initialRolesMutable.set(seatId, roleId);
    seats.set(seatId, {
      seatId,
      isCenter: false,
      occupantPlayerId: member.playerId,
      currentRoleId: roleId,
    });
    playerSeatMapMutable.set(member.playerId, seatId);
    privateKnowledge.set(member.playerId, []);
  }

  // 分配 3 张中央底牌 CENTER_0..2
  for (let i = 0; i < CENTER_SEAT_IDS.length; i++) {
    const seatId = CENTER_SEAT_IDS[i]!;
    const roleId = dealtCards[PLAYER_SEAT_IDS.length + i]!;
    initialRolesMutable.set(seatId, roleId);
    seats.set(seatId, {
      seatId,
      isCenter: true,
      occupantPlayerId: null,
      currentRoleId: roleId,
    });
  }

  // 公开夜晚日程仅由配置牌组 deck 决定，绝不窥探实际发到玩家手上的牌
  const publicNightSchedule = derivePublicNightSchedule(deck);

  const nightEntries: NightPhaseRuntimeEntry[] = publicNightSchedule.map(
    (phaseId) => {
      const targetRole = NIGHT_PHASE_TO_ROLE[phaseId];
      const eligiblePlayerIds: string[] = [];
      for (const seatId of PLAYER_SEAT_IDS) {
        const seat = seats.get(seatId)!;
        const initialRole = initialRolesMutable.get(seatId)!;
        if (seat.occupantPlayerId && initialRole === targetRole) {
          eligiblePlayerIds.push(seat.occupantPlayerId);
        }
      }
      return {
        phaseId,
        eligiblePlayerIds,
        submittedPlayerIds: new Set<string>(),
        durationMs: timing.nightPhaseDurationMs,
      };
    },
  );

  return {
    roundId: params.roundId ?? crypto.randomUUID(),
    phase: 'NIGHT',
    deck: [...deck],
    initialRoles: initialRolesMutable,
    seats,
    playerSeatMap: playerSeatMapMutable,
    privateKnowledge,
    publicNightSchedule,
    nightEntries,
    currentNightPhaseIndex: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    swapHistory: [],
    readyToVotePlayerIds: new Set<string>(),
    votes: new Map<string, PlayerSeatId>(),
    resolutionResult: null,
  };
}
