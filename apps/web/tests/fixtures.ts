// 单测公共夹具：按 @online/shared 契约构造房间 / 快照（字段缺省值与服务端初始状态一致）。
import {
  AVALON_TEAM_SIZES,
  CENTER_SEAT_IDS,
  DEFAULT_AVALON_CONFIG,
  PLAYER_SEAT_IDS,
  createEmptyBubbleGrid,
  resolveMegaMinesweeperConfig,
  type AvalonPlayerPublicView,
  type AvalonSnapshot,
  type BubbleBattlePlayerView,
  type BubbleBattleSnapshot,
  type ClassicPlayerPublicView,
  type ClassicWerewolfSnapshot,
  type DrawGuessSnapshot,
  type MediaPolicy,
  type MegaMinesweeperBoardProgress,
  type MegaMinesweeperCellView,
  type MegaMinesweeperPlayerView,
  type MegaMinesweeperSnapshot,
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
    lastWordsPlayerId: null,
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

// ------------------------------------------------------------------ 阿瓦隆

export function avalonPlayers(n: number, extra: (i: number) => Partial<AvalonPlayerPublicView> = () => ({})): AvalonPlayerPublicView[] {
  return Array.from({ length: n }, (_, i) => ({
    playerId: pid(i),
    nickname: nick(i),
    seatIndex: i,
    colorIndex: i,
    isConnected: true,
    isLeader: false,
    isOnProposedTeam: false,
    isLadyHolder: false,
    hasHeldLady: false,
    hasBeenLadyChecked: false,
    ...extra(i),
  }));
}

/** 阿瓦隆快照：缺省为 5 人大厅（注意服务端快照不带 myPlayerId，本人身份由舞台参数传入）。 */
export function avalonSnapshot(extra: Partial<AvalonSnapshot> = {}): AvalonSnapshot {
  const players = extra.players ?? avalonPlayers(5);
  return {
    phase: 'LOBBY',
    roundId: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    config: DEFAULT_AVALON_CONFIG,
    plannedRoles: [],
    players,
    currentQuestNumber: 1,
    teamSizeRequired: AVALON_TEAM_SIZES[players.length]?.[0] ?? 2,
    twoFailsRequired: false,
    questTeamSizes: AVALON_TEAM_SIZES[players.length] ?? [2, 3, 2, 3, 3],
    leaderPlayerId: null,
    rejectedCount: 0,
    proposedTeam: [],
    teamVoteSubmittedIds: [],
    myTeamVote: null,
    questVoteSubmittedIds: [],
    myQuestVote: null,
    questHistory: [],
    voteHistory: [],
    ladyHolderPlayerId: null,
    ladyHistory: [],
    ladyCheckedPlayerIds: [],
    ladyIneligiblePlayerIds: [],
    goodWins: 0,
    evilWins: 0,
    myRole: null,
    myAlignment: null,
    knownPlayers: [],
    myLadyFindings: [],
    canIMakeDecision: false,
    gameOver: null,
    ...extra,
  };
}

// ------------------------------------------------------------------ 火拼泡泡龙

export function bubblePlayer(i: number, extra: Partial<BubbleBattlePlayerView> = {}): BubbleBattlePlayerView {
  return {
    playerId: pid(i),
    nickname: nick(i),
    colorIndex: i,
    alive: true,
    score: 0,
    combo: 0,
    maxCombo: 0,
    poppedTotal: 0,
    droppedTotal: 0,
    pendingGarbage: 0,
    pendingGarbageCountdown: 0,
    frozenUntil: 0,
    currentBubble: 'crimson',
    nextBubble: 'azure',
    aimAngleRad: 0,
    grid: createEmptyBubbleGrid(),
    ...extra,
  };
}

/** 火拼泡泡龙快照：缺省为 2 人大厅、本人是第 0 位。 */
export function bubbleSnapshot(extra: Partial<BubbleBattleSnapshot> = {}): BubbleBattleSnapshot {
  return {
    phase: 'LOBBY',
    roundId: null,
    difficulty: 'classic',
    startedAt: null,
    endedAt: null,
    nextPressureAt: null,
    pressureLevel: 0,
    fireCooldownMs: 280,
    frozenFireCooldownMs: 1100,
    players: [bubblePlayer(0), bubblePlayer(1)],
    myPlayerId: P0,
    winnerPlayerId: null,
    rankings: [],
    ...extra,
  };
}

// ------------------------------------------------------------------ 大屏竞技扫雷

export function minesweeperPlayer(i: number, extra: Partial<MegaMinesweeperPlayerView> = {}): MegaMinesweeperPlayerView {
  return {
    rank: i + 1,
    playerId: pid(i),
    nickname: nick(i),
    colorIndex: i,
    score: 0,
    combo: 0,
    comboMultiplier: 1,
    safeCellsClaimed: 0,
    flagsCorrect: 0,
    wrongFlags: 0,
    minesHit: 0,
    progressPercent: 0,
    stunnedUntil: null,
    finishedAt: null,
    ...extra,
  };
}

export function minesweeperProgress(extra: Partial<MegaMinesweeperBoardProgress> = {}): MegaMinesweeperBoardProgress {
  return {
    totalCells: 16,
    totalSafeCells: 13,
    mineCount: 3,
    revealedSafeCount: 0,
    flaggedMineCount: 0,
    explodedMineCount: 0,
    remainingMines: 3,
    progressPercent: 0,
    ...extra,
  };
}

/** 大屏扫雷快照：缺省为 4×4、全部未翻开的阵地战对局（roundId 'r1'），本人是第 0 位。 */
export function minesweeperSnapshot(extra: Partial<MegaMinesweeperSnapshot> = {}, cells?: readonly MegaMinesweeperCellView[]): MegaMinesweeperSnapshot {
  const config = { ...resolveMegaMinesweeperConfig({ mode: 'territory' }), cols: 4, rows: 4, mineCount: 3 };
  return {
    phase: 'PLAYING',
    roundId: 'r1',
    config,
    phaseStartedAt: 0,
    phaseEndsAt: 180_000,
    myPlayerId: P0,
    board: {
      cols: 4,
      rows: 4,
      mineCount: 3,
      minesGenerated: false,
      recommendedStartCell: null,
      cells: cells ?? Array.from({ length: 16 }, (): MegaMinesweeperCellView => ({ s: 'H' })),
      progress: minesweeperProgress(),
    },
    players: [minesweeperPlayer(0), minesweeperPlayer(1)],
    cursors: [],
    revealedMineIndices: [],
    endReason: null,
    winnerPlayerId: null,
    winnerPlayerIds: [],
    ...extra,
  };
}
