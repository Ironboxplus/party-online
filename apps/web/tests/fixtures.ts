// 单测公共夹具：按 @online/shared 契约构造房间 / 快照（字段缺省值与服务端初始状态一致）。
import {
  CENTER_SEAT_IDS,
  PLAYER_SEAT_IDS,
  type ClassicPlayerPublicView,
  type ClassicWerewolfSnapshot,
  type DrawGuessSnapshot,
  type MediaPolicy,
  type PublicMemberView,
  type PublicRoomMeta,
  type SpyfallSnapshot,
  type WerewolfSnapshot,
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

/** 第 i 位玩家（0 起）的 ID 与昵称：前三位沿用甲乙丙，便于与三人夹具混用。 */
export const pid = (i: number) => `player-${i}`;
const NICKS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸', '子', '丑'] as const;
export const nick = (i: number) => NICKS[i] ?? `玩家${i + 1}`;

/** n 人房间（房主为第 0 位）。 */
export function roomOf(gameId: string, n: number, extra: Partial<PublicRoomMeta> = {}): PublicRoomMeta {
  return room(gameId, { members: Array.from({ length: n }, (_, i) => member(pid(i), nick(i), i)), ...extra });
}

/** n 人一夜狼人杀桌面：玩家席 SEAT_0…SEAT_{n-1} 依次坐第 0…n-1 位，另有三个中央席。 */
export function werewolfTable(n: number, extra: Partial<WerewolfSnapshot> = {}): WerewolfSnapshot {
  return werewolfSnapshot({
    seats: [
      ...PLAYER_SEAT_IDS.slice(0, n).map((seatId, i) => ({ seatId, isCenter: false, occupantPlayerId: pid(i), occupantNickname: nick(i), colorIndex: i })),
      ...CENTER_SEAT_IDS.map((seatId) => ({ seatId, isCenter: true, occupantPlayerId: null, occupantNickname: null, colorIndex: null })),
    ],
    ...extra,
  });
}

export function classicPlayers(n: number, dead: readonly number[] = []): ClassicPlayerPublicView[] {
  return Array.from({ length: n }, (_, i) => ({
    playerId: pid(i),
    nickname: nick(i),
    seatIndex: i,
    colorIndex: i,
    alive: !dead.includes(i),
    isSheriff: false,
    deathDay: dead.includes(i) ? 1 : null,
  }));
}

/** 经典狼人杀快照：缺省为 6 人大厅、本人是第 0 位（字段缺省值与服务端初始投影一致）。 */
export function classicSnapshot(extra: Partial<ClassicWerewolfSnapshot> = {}): ClassicWerewolfSnapshot {
  return {
    phase: 'LOBBY',
    roundId: null,
    dayNumber: 0,
    nightStep: null,
    sheriffStep: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    enableSheriff: false,
    deck: ['WEREWOLF', 'WEREWOLF', 'SEER', 'WITCH', 'HUNTER', 'VILLAGER'],
    players: classicPlayers(6),
    sheriffPlayerId: null,
    sheriffCandidateIds: [],
    sheriffVotedPlayerIds: [],
    dawnDeadPlayerIds: [],
    dawnSummaryZh: null,
    activeHunterPlayerId: null,
    activeSheriffTransferPlayerId: null,
    readyToVotePlayerIds: [],
    pkCandidateIds: [],
    votedPlayerIds: [],
    lastVoteSummaryZh: null,
    publicTimeline: [],
    myPlayerId: P0,
    myAlive: true,
    myRole: null,
    wolfAllyIds: [],
    wolfKillVotes: {},
    wolfChatMessages: [],
    seerChecks: [],
    seerActedTonight: false,
    witchInfo: null,
    guardLastProtectedId: null,
    guardActedTonight: false,
    myVoteTargetId: null,
    gameOver: null,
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
