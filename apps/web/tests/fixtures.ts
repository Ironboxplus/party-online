// 单测公共夹具：按 @online/shared 契约构造房间 / 快照（字段缺省值与服务端初始状态一致）。
import type {
  DrawGuessSnapshot,
  MediaPolicy,
  PublicMemberView,
  PublicRoomMeta,
  SpyfallSnapshot,
  WerewolfSnapshot,
} from '@online/shared';

export const P0 = 'player-0';
export const P1 = 'player-1';
export const P2 = 'player-2';

export const OPEN_POLICY: MediaPolicy = {
  canPublish: true,
  canPublishAudio: true,
  canPublishVideo: false,
  canPublishScreen: false,
  canSubscribe: true,
  reason: 'OPEN_MIC',
  updatedAt: 1,
};

export function member(playerId: string, nickname: string, colorIndex: number, extra: Partial<PublicMemberView> = {}): PublicMemberView {
  return {
    playerId,
    nickname,
    isHost: playerId === P0,
    isConnected: true,
    isReady: false,
    joinedAt: colorIndex,
    voiceMutedByUser: false,
    colorIndex,
    ...extra,
  };
}

export function room(gameId: string, extra: Partial<PublicRoomMeta> = {}): PublicRoomMeta {
  return {
    roomCode: 'AB23',
    gameId,
    hostPlayerId: P0,
    members: [member(P0, '甲', 0), member(P1, '乙', 1), member(P2, '丙', 2)],
    voicePolicy: OPEN_POLICY,
    ...extra,
  };
}

export function werewolfSnapshot(extra: Partial<WerewolfSnapshot> = {}): WerewolfSnapshot {
  return {
    phase: 'LOBBY',
    roundId: null,
    deck: ['WEREWOLF', 'WEREWOLF', 'SEER', 'ROBBER', 'TROUBLEMAKER', 'VILLAGER'],
    publicNightSchedule: ['PHASE_WEREWOLVES', 'PHASE_SEER', 'PHASE_ROBBER', 'PHASE_TROUBLEMAKER'],
    currentNightPhaseId: null,
    currentNightPhaseIndex: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    seats: [
      { seatId: 'SEAT_0', isCenter: false, occupantPlayerId: P0, occupantNickname: '甲', colorIndex: 0 },
      { seatId: 'SEAT_1', isCenter: false, occupantPlayerId: P1, occupantNickname: '乙', colorIndex: 1 },
      { seatId: 'SEAT_2', isCenter: false, occupantPlayerId: P2, occupantNickname: '丙', colorIndex: 2 },
      { seatId: 'CENTER_0', isCenter: true, occupantPlayerId: null, occupantNickname: null, colorIndex: null },
      { seatId: 'CENTER_1', isCenter: true, occupantPlayerId: null, occupantNickname: null, colorIndex: null },
      { seatId: 'CENTER_2', isCenter: true, occupantPlayerId: null, occupantNickname: null, colorIndex: null },
    ],
    readyToVotePlayerIds: [],
    votedPlayerIds: [],
    myPlayerId: P0,
    mySeatId: 'SEAT_0',
    myInitialRole: null,
    myPrivateKnowledge: [],
    myActionWindow: null,
    myVoteTargetSeatId: null,
    resolutionResult: null,
    ...extra,
  };
}

export function spyfallSnapshot(extra: Partial<SpyfallSnapshot> = {}): SpyfallSnapshot {
  return {
    phase: 'LOBBY',
    roundId: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    discussionRemainingMs: null,
    candidateLocations: [],
    myPlayerId: P0,
    myRole: null,
    myLocation: null,
    myOccupationZh: null,
    myAccusationUsed: false,
    activeAccusation: null,
    finalVoteLockedPlayerIds: [],
    myFinalVoteTargetId: null,
    resolution: null,
    ...extra,
  };
}

export function drawGuessSnapshot(extra: Partial<DrawGuessSnapshot> = {}): DrawGuessSnapshot {
  return {
    phase: 'LOBBY',
    roundId: null,
    turnIndex: 0,
    totalTurns: 0,
    currentDrawerId: null,
    currentDrawerNickname: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    myPlayerId: P0,
    isMyTurnToDraw: false,
    candidateWords: [],
    mySecretWord: null,
    revealedWord: null,
    hintRevealed: false,
    wordLengthHint: null,
    wordCategoryHint: null,
    strokes: [],
    guessedPlayerIds: [],
    recentGuesses: [],
    scores: [],
    ...extra,
  };
}
