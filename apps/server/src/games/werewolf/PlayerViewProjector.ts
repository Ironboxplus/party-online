/**
 * 一夜终极狼人杀（3–10 人）统一按玩家身份过滤的权威视图投影器。
 */

import {
  CENTER_SEAT_IDS,
  derivePublicNightSchedule,
  getActivePlayerSeatIds,
  type NightActionWindow,
  type PublicSeatView,
  type RoleId,
  type SeatId,
  type WerewolfSnapshot,
} from '@online/shared';
import type {
  GameSessionMemberInfo,
  NightPhaseRuntimeEntry,
  WerewolfRoundState,
} from './types.js';

function buildActionWindowForPlayer(
  state: WerewolfRoundState,
  entry: NightPhaseRuntimeEntry,
  forPlayerId: string,
): NightActionWindow | null {
  if (state.phase !== 'NIGHT' || state.phaseEndsAt === null) return null;
  if (!entry.eligiblePlayerIds.includes(forPlayerId)) return null;
  if (entry.submittedPlayerIds.has(forPlayerId)) return null;

  switch (entry.phaseId) {
    case 'PHASE_WEREWOLVES': {
      const wolvesInPlay = entry.eligiblePlayerIds.length;
      if (wolvesInPlay === 1) {
        return {
          roundId: state.roundId,
          phaseId: entry.phaseId,
          endsAt: state.phaseEndsAt,
          allowedActionTypes: ['LONE_WOLF_PEEK', 'SKIP_ACTION'],
          isLoneWolf: true,
          fellowWolfPlayerIds: [],
          promptZh:
            '你是本局唯一在场的狼人（孤狼），可选择 1 张中央底牌查验，或跳过。',
        };
      }
      const fellowWolfPlayerIds = entry.eligiblePlayerIds.filter(
        (id) => id !== forPlayerId,
      );
      return {
        roundId: state.roundId,
        phaseId: entry.phaseId,
        endsAt: state.phaseEndsAt,
        allowedActionTypes: ['VIEW_FELLOW_WOLVES', 'SKIP_ACTION'],
        isLoneWolf: false,
        fellowWolfPlayerIds,
        promptZh: '已为你标出狼队友，可点击确认或静待本回合结束。',
      };
    }
    case 'PHASE_MINION':
      return {
        roundId: state.roundId,
        phaseId: entry.phaseId,
        endsAt: state.phaseEndsAt,
        allowedActionTypes: ['VIEW_WOLVES_AS_MINION', 'SKIP_ACTION'],
        promptZh: '已为你标出本局所有在场狼人，请记住并掩护他们。',
      };
    case 'PHASE_MASON':
      return {
        roundId: state.roundId,
        phaseId: entry.phaseId,
        endsAt: state.phaseEndsAt,
        allowedActionTypes: ['VIEW_FELLOW_MASONS', 'SKIP_ACTION'],
        promptZh: '已为你标出另一名守夜人同伴（若在场）。',
      };
    case 'PHASE_SEER':
      return {
        roundId: state.roundId,
        phaseId: entry.phaseId,
        endsAt: state.phaseEndsAt,
        allowedActionTypes: [
          'VIEW_PLAYER_CARD',
          'VIEW_TWO_CENTER_CARDS',
          'SKIP_ACTION',
        ],
        promptZh: '选择查看 1 名其他玩家的底牌，或同时查看 2 张中央底牌。',
      };
    case 'PHASE_ROBBER':
      return {
        roundId: state.roundId,
        phaseId: entry.phaseId,
        endsAt: state.phaseEndsAt,
        allowedActionTypes: ['SWAP_WITH_PLAYER_THEN_PEEK', 'SKIP_ACTION'],
        promptZh: '选择 1 名其他玩家交换底牌，并立即查看换得的新身份。',
      };
    case 'PHASE_TROUBLEMAKER':
      return {
        roundId: state.roundId,
        phaseId: entry.phaseId,
        endsAt: state.phaseEndsAt,
        allowedActionTypes: ['SWAP_TWO_OTHER_PLAYERS', 'SKIP_ACTION'],
        promptZh: '选择另外 2 名玩家秘密互换他们的底牌（不查看牌面）。',
      };
    case 'PHASE_DRUNK':
      return {
        roundId: state.roundId,
        phaseId: entry.phaseId,
        endsAt: state.phaseEndsAt,
        // 酒鬼按规则必须与 1 张中央底牌盲换，不能跳过
        allowedActionTypes: ['SWAP_WITH_CENTER_BLIND'],
        promptZh: '必须选择 1 张中央底牌与自己盲换（不查看换得的新身份，超时将随机盲换）。',
      };
    case 'PHASE_INSOMNIAC':
      return {
        roundId: state.roundId,
        phaseId: entry.phaseId,
        endsAt: state.phaseEndsAt,
        allowedActionTypes: ['PEEK_OWN_CARD', 'SKIP_ACTION'],
        promptZh: '点击查看自己当前席位的最终身份，确认是否被他人调换。',
      };
  }
}

export function projectWerewolfSnapshot(params: {
  readonly deck: readonly RoleId[];
  readonly roundState: WerewolfRoundState | null;
  readonly members: readonly GameSessionMemberInfo[];
  readonly forPlayerId: string;
}): WerewolfSnapshot {
  const { deck, roundState, members, forPlayerId } = params;
  const membersById = new Map(members.map((m) => [m.playerId, m]));

  // 大厅态（尚未发牌）：动态展示 max(3, members.length) 个玩家席位 + 3 个中央席位
  if (!roundState) {
    const lobbySlotCount = Math.max(3, Math.min(10, members.length));
    const activeLobbySeats = getActivePlayerSeatIds(lobbySlotCount);
    const lobbySeats: PublicSeatView[] = [];
    let mySeatId: SeatId | null = null;
    for (let i = 0; i < activeLobbySeats.length; i++) {
      const seatId = activeLobbySeats[i]!;
      const member = members[i] ?? null;
      if (member?.playerId === forPlayerId) {
        mySeatId = seatId;
      }
      lobbySeats.push({
        seatId,
        isCenter: false,
        occupantPlayerId: member?.playerId ?? null,
        occupantNickname: member?.nickname ?? null,
        colorIndex: member?.colorIndex ?? null,
      });
    }
    for (const centerId of CENTER_SEAT_IDS) {
      lobbySeats.push({
        seatId: centerId,
        isCenter: true,
        occupantPlayerId: null,
        occupantNickname: null,
        colorIndex: null,
      });
    }

    return {
      phase: 'LOBBY',
      roundId: null,
      deck: [...deck],
      publicNightSchedule: derivePublicNightSchedule(deck),
      currentNightPhaseId: null,
      currentNightPhaseIndex: null,
      phaseStartedAt: null,
      phaseEndsAt: null,
      seats: lobbySeats,
      readyToVotePlayerIds: [],
      votedPlayerIds: [],
      myPlayerId: forPlayerId,
      mySeatId,
      myInitialRole: null,
      myPrivateKnowledge: [],
      myActionWindow: null,
      myVoteTargetSeatId: null,
      resolutionResult: null,
    };
  }

  // 对局中（NIGHT / DAY / VOTING / RESOLUTION）
  const orderedSeatIds: SeatId[] = [
    ...roundState.activePlayerSeatIds,
    ...CENTER_SEAT_IDS,
  ];
  const seats: PublicSeatView[] = orderedSeatIds.map((seatId) => {
    const seat = roundState.seats.get(seatId)!;
    const member = seat.occupantPlayerId
      ? membersById.get(seat.occupantPlayerId)
      : undefined;
    return {
      seatId,
      isCenter: seat.isCenter,
      occupantPlayerId: seat.occupantPlayerId,
      occupantNickname: member?.nickname ?? null,
      colorIndex: member?.colorIndex ?? null,
    };
  });

  const currentEntry =
    roundState.currentNightPhaseIndex !== null
      ? (roundState.nightEntries[roundState.currentNightPhaseIndex] ?? null)
      : null;

  const mySeatId = roundState.playerSeatMap.get(forPlayerId) ?? null;
  const myInitialRole = mySeatId
    ? (roundState.initialRoles.get(mySeatId) ?? null)
    : null;
  const myPrivateKnowledge = [
    ...(roundState.privateKnowledge.get(forPlayerId) ?? []),
  ];
  const myActionWindow = currentEntry
    ? buildActionWindowForPlayer(roundState, currentEntry, forPlayerId)
    : null;
  const myVoteTargetSeatId = roundState.votes.get(forPlayerId) ?? null;

  // 按固定座位顺序输出已就绪/已锁票玩家 ID，避免暴露提交先后时序
  const readyToVotePlayerIds: string[] = [];
  const votedPlayerIds: string[] = [];
  for (const seatId of roundState.activePlayerSeatIds) {
    const pid = roundState.seats.get(seatId)?.occupantPlayerId;
    if (!pid) continue;
    if (roundState.readyToVotePlayerIds.has(pid)) {
      readyToVotePlayerIds.push(pid);
    }
    if (roundState.votes.has(pid)) {
      votedPlayerIds.push(pid);
    }
  }

  return {
    phase: roundState.phase,
    roundId: roundState.roundId,
    deck: [...roundState.deck],
    publicNightSchedule: [...roundState.publicNightSchedule],
    currentNightPhaseId: currentEntry?.phaseId ?? null,
    currentNightPhaseIndex: roundState.currentNightPhaseIndex,
    phaseStartedAt: roundState.phaseStartedAt,
    phaseEndsAt: roundState.phaseEndsAt,
    seats,
    readyToVotePlayerIds,
    votedPlayerIds,
    myPlayerId: forPlayerId,
    mySeatId,
    myInitialRole,
    myPrivateKnowledge,
    myActionWindow,
    myVoteTargetSeatId,
    resolutionResult:
      roundState.phase === 'RESOLUTION' ? roundState.resolutionResult : null,
  };
}
