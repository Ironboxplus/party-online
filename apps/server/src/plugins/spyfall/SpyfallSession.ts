/**
 * 「谁是间谍（Spyfall）」单房间对局状态机。
 *
 * 隐私与规则保障：
 * 1. 好人仅见真实地点、本人职业与 24 个候选地点；间谍恒见 myLocation = null，绝不收到真实地点字段；
 * 2. 结算前任何好人快照与广播均绝不泄露 spyPlayerId；
 * 3. 支持自由语音（OPEN_MIC）、讨论中发起指认表决、倒计时终局投票、间谍随时猜地反杀及被抓后最后猜地机会；
 * 4. 完整 roundId 轮次隔离与 destroy() 全量定时器释放。
 */

import crypto from 'node:crypto';
import {
  ERROR_MESSAGES,
  SPYFALL_LOCATIONS,
  SPYFALL_LOCATION_SUMMARIES,
  createMediaPolicy,
  findSpyfallLocation,
  type MediaPolicy,
  type SpyfallAccusationView,
  type SpyfallLocation,
  type SpyfallPhase,
  type SpyfallResolution,
  type SpyfallSnapshot,
  type SpyfallWinner,
} from '@online/shared';
import type {
  GamePluginCommandOutcome,
  GamePluginHost,
} from '../../platform/GamePlugin.js';

export interface SpyfallTimingConfig {
  readonly discussionDurationMs: number;
  readonly accusationDurationMs: number;
  readonly finalVoteDurationMs: number;
  readonly spyLastGuessDurationMs: number;
}

export const DEFAULT_SPYFALL_TIMING: SpyfallTimingConfig = {
  discussionDurationMs: 300_000,
  accusationDurationMs: 25_000,
  finalVoteDurationMs: 30_000,
  spyLastGuessDurationMs: 25_000,
};

export interface SpyfallFixedSelection {
  readonly locationId?: string;
  readonly spyPlayerIndex?: number;
}

export interface SpyfallSessionOptions {
  readonly timing?: Partial<SpyfallTimingConfig>;
  readonly rng?: () => number;
  readonly fixedSelectionProvider?: () => SpyfallFixedSelection | undefined;
}

interface ActiveAccusationState {
  readonly accuserPlayerId: string;
  readonly targetPlayerId: string;
  readonly eligibleVoterIds: readonly string[];
  readonly votes: Map<string, boolean>;
  readonly startedAt: number;
  readonly endsAt: number;
}

interface SpyfallRoundState {
  readonly roundId: string;
  phase: Exclude<SpyfallPhase, 'LOBBY'>;
  readonly participantIds: readonly string[];
  readonly location: SpyfallLocation;
  readonly spyPlayerId: string;
  readonly occupationsByPlayerId: ReadonlyMap<string, string>;
  phaseStartedAt: number | null;
  phaseEndsAt: number | null;
  discussionRemainingMs: number;
  readonly accusationInitiatedBy: Set<string>;
  activeAccusation: ActiveAccusationState | null;
  readonly finalVotes: Map<string, string>;
  accusedSpyPlayerId: string | null;
  resolution: SpyfallResolution | null;
}

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

export class SpyfallSession {
  private readonly host: GamePluginHost;
  private readonly timing: SpyfallTimingConfig;
  private readonly rng: () => number;
  private readonly fixedSelectionProvider?: () =>
    | SpyfallFixedSelection
    | undefined;
  private readonly mediaPolicy: MediaPolicy;

  private roundState: SpyfallRoundState | null = null;
  private activeTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(host: GamePluginHost, options: SpyfallSessionOptions = {}) {
    this.host = host;
    this.timing = {
      ...DEFAULT_SPYFALL_TIMING,
      ...options.timing,
    };
    this.rng = options.rng ?? Math.random;
    this.fixedSelectionProvider = options.fixedSelectionProvider;
    this.mediaPolicy = createMediaPolicy({
      canPublishAudio: true,
      canPublishVideo: false,
      canPublishScreen: false,
      canSubscribe: true,
      reason: 'OPEN_MIC',
    });
  }

  getPhase(): SpyfallPhase {
    return this.roundState?.phase ?? 'LOBBY';
  }

  isRoundActive(): boolean {
    return this.roundState !== null && this.roundState.phase !== 'RESOLUTION';
  }

  getMediaPolicy(): MediaPolicy {
    return this.mediaPolicy;
  }

  startRound(overrideDiscussionMs?: number): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    const members = this.host.getMembers();
    if (members.length < 3 || members.length > 8) {
      return {
        ok: false,
        code: 'INVALID_PLAYER_COUNT',
        messageZh: '谁是间谍需要 3 至 8 位玩家才能开始对局',
      };
    }

    this.clearTimer();

    const fixed = this.fixedSelectionProvider?.();
    const location =
      (fixed?.locationId ? findSpyfallLocation(fixed.locationId) : undefined) ??
      SPYFALL_LOCATIONS[Math.floor(this.rng() * SPYFALL_LOCATIONS.length)]!;

    const spyIndex =
      fixed?.spyPlayerIndex !== undefined &&
      fixed.spyPlayerIndex >= 0 &&
      fixed.spyPlayerIndex < members.length
        ? fixed.spyPlayerIndex
        : Math.floor(this.rng() * members.length);

    const spyPlayerId = members[spyIndex]!.playerId;
    const shuffledRoles = shuffleWithRng(location.rolesZh, this.rng);
    const occupationsByPlayerId = new Map<string, string>();
    let roleCursor = 0;
    for (const member of members) {
      if (member.playerId === spyPlayerId) {
        occupationsByPlayerId.set(member.playerId, '秘密间谍');
      } else {
        occupationsByPlayerId.set(
          member.playerId,
          shuffledRoles[roleCursor % shuffledRoles.length]!,
        );
        roleCursor += 1;
      }
    }

    const discussionDurationMs =
      overrideDiscussionMs ?? this.timing.discussionDurationMs;
    const now = Date.now();
    const endsAt = now + discussionDurationMs;
    const roundId = crypto.randomUUID();

    this.roundState = {
      roundId,
      phase: 'DISCUSSING',
      participantIds: members.map((m) => m.playerId),
      location,
      spyPlayerId,
      occupationsByPlayerId,
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
      discussionRemainingMs: discussionDurationMs,
      accusationInitiatedBy: new Set<string>(),
      activeAccusation: null,
      finalVotes: new Map<string, string>(),
      accusedSpyPlayerId: null,
      resolution: null,
    };

    // 全程保持自由语音开麦
    this.host.applyMediaPolicy(
      createMediaPolicy({
        canPublishAudio: true,
        canPublishVideo: false,
        canPublishScreen: false,
        canSubscribe: true,
        reason: 'OPEN_MIC',
      }),
    );

    this.host.broadcastPublicPhaseChanged({
      roundId,
      phase: 'DISCUSSING',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(discussionDurationMs, () => {
      this.enterFinalVote();
    });

    return { ok: true, messageZh: '对局已开始，请通过语音互相试探找出间谍' };
  }

  startAccusation(
    playerId: string,
    roundId: string,
    targetPlayerId: string,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'DISCUSSING') {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }
    if (state.roundId !== roundId) {
      return {
        ok: false,
        code: 'STALE_ROUND',
        messageZh: ERROR_MESSAGES.STALE_ROUND,
      };
    }
    if (!state.participantIds.includes(playerId)) {
      return {
        ok: false,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      };
    }
    if (targetPlayerId === playerId) {
      return {
        ok: false,
        code: 'CANNOT_TARGET_SELF',
        messageZh: '不能指认自己为间谍',
      };
    }
    if (!state.participantIds.includes(targetPlayerId)) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: ERROR_MESSAGES.INVALID_TARGET,
      };
    }
    if (state.accusationInitiatedBy.has(playerId)) {
      return {
        ok: false,
        code: 'ACTION_ALREADY_SUBMITTED',
        messageZh: '本局你已发起过一次指认，不能重复发起',
      };
    }

    // 暂停讨论计时并保留剩余讨论时间
    const now = Date.now();
    state.discussionRemainingMs = Math.max(
      500,
      (state.phaseEndsAt ?? now) - now,
    );
    this.clearTimer();

    state.accusationInitiatedBy.add(playerId);
    const eligibleVoterIds = state.participantIds.filter(
      (id) => id !== targetPlayerId,
    );
    const votes = new Map<string, boolean>([[playerId, true]]);
    const endsAt = now + this.timing.accusationDurationMs;

    state.phase = 'ACCUSING';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.activeAccusation = {
      accuserPlayerId: playerId,
      targetPlayerId,
      eligibleVoterIds,
      votes,
      startedAt: now,
      endsAt,
    };

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'ACCUSING',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.accusationDurationMs, () => {
      this.finalizeAccusation();
    });

    return {
      ok: true,
      messageZh: `已发起指认「${this.memberNickname(targetPlayerId)}」，等待其余玩家表决`,
    };
  }

  castAccusationVote(
    playerId: string,
    roundId: string,
    agree: boolean,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'ACCUSING' || !state.activeAccusation) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }
    if (state.roundId !== roundId) {
      return {
        ok: false,
        code: 'STALE_ROUND',
        messageZh: ERROR_MESSAGES.STALE_ROUND,
      };
    }
    const acc = state.activeAccusation;
    if (!acc.eligibleVoterIds.includes(playerId)) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '被指认者本人不能参与本次表决',
      };
    }
    if (acc.votes.has(playerId)) {
      return {
        ok: false,
        code: 'VOTE_ALREADY_SUBMITTED',
        messageZh: '你已完成本次指认表决',
      };
    }

    acc.votes.set(playerId, agree);

    // 若全部合法表决者均已投票则立即结算本次指认
    if (acc.votes.size >= acc.eligibleVoterIds.length) {
      this.clearTimer();
      this.finalizeAccusation();
      return { ok: true, messageZh: '已完成表决，正在公布指认结果' };
    }

    this.host.broadcastSnapshots();
    return { ok: true, messageZh: agree ? '已投同意票' : '已投反对票' };
  }

  private finalizeAccusation(): void {
    const state = this.roundState;
    if (
      this.destroyed ||
      !state ||
      state.phase !== 'ACCUSING' ||
      !state.activeAccusation
    ) {
      return;
    }

    const acc = state.activeAccusation;
    let agreeCount = 0;
    let disagreeCount = 0;
    for (const v of acc.votes.values()) {
      if (v) agreeCount += 1;
      else disagreeCount += 1;
    }

    // 3 人局（2 位表决者）需全票 2/2 同意；4+ 人局需严格过半且同意数大于反对数
    const requiredAgrees =
      acc.eligibleVoterIds.length <= 2
        ? acc.eligibleVoterIds.length
        : Math.floor(acc.eligibleVoterIds.length / 2) + 1;
    const passed = agreeCount >= requiredAgrees && agreeCount > disagreeCount;

    const targetId = acc.targetPlayerId;
    state.activeAccusation = null;

    if (!passed) {
      // 指认未通过 -> 恢复剩余自由讨论时间
      const now = Date.now();
      const endsAt = now + state.discussionRemainingMs;
      state.phase = 'DISCUSSING';
      state.phaseStartedAt = now;
      state.phaseEndsAt = endsAt;

      this.host.broadcastPublicPhaseChanged({
        roundId: state.roundId,
        phase: 'DISCUSSING',
        phaseStartedAt: now,
        phaseEndsAt: endsAt,
      });
      this.host.broadcastSnapshots();

      this.scheduleTimer(state.discussionRemainingMs, () => {
        this.enterFinalVote();
      });
      return;
    }

    // 指认通过：核对是否抓中真间谍
    state.accusedSpyPlayerId = targetId;
    if (targetId === state.spyPlayerId) {
      this.enterSpyLastGuess();
    } else {
      this.enterResolution(
        'SPY',
        `全员指认错了好人「${this.memberNickname(targetId)}」，间谍「${this.memberNickname(state.spyPlayerId)}」轻松获胜！`,
        null,
      );
    }
  }

  private enterFinalVote(): void {
    const state = this.roundState;
    if (this.destroyed || !state || state.phase !== 'DISCUSSING') return;

    this.clearTimer();
    const now = Date.now();
    const endsAt = now + this.timing.finalVoteDurationMs;
    state.phase = 'FINAL_VOTE';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.discussionRemainingMs = 0;
    state.finalVotes.clear();

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'FINAL_VOTE',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.finalVoteDurationMs, () => {
      this.finalizeFinalVote();
    });
  }

  submitFinalVote(
    playerId: string,
    roundId: string,
    targetPlayerId: string,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'FINAL_VOTE') {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }
    if (state.roundId !== roundId) {
      return {
        ok: false,
        code: 'STALE_ROUND',
        messageZh: ERROR_MESSAGES.STALE_ROUND,
      };
    }
    if (!state.participantIds.includes(playerId)) {
      return {
        ok: false,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      };
    }
    if (state.finalVotes.has(playerId)) {
      return {
        ok: false,
        code: 'VOTE_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.VOTE_ALREADY_SUBMITTED,
      };
    }
    if (targetPlayerId === playerId) {
      return {
        ok: false,
        code: 'CANNOT_VOTE_SELF',
        messageZh: ERROR_MESSAGES.CANNOT_VOTE_SELF,
      };
    }
    if (!state.participantIds.includes(targetPlayerId)) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: ERROR_MESSAGES.INVALID_TARGET,
      };
    }

    state.finalVotes.set(playerId, targetPlayerId);

    if (state.finalVotes.size >= state.participantIds.length) {
      this.clearTimer();
      this.finalizeFinalVote();
      return { ok: true, messageZh: '全员终局投票完成' };
    }

    this.host.broadcastSnapshots();
    return { ok: true, messageZh: '已锁定终局投票' };
  }

  private finalizeFinalVote(): void {
    const state = this.roundState;
    if (this.destroyed || !state || state.phase !== 'FINAL_VOTE') return;

    const counts = new Map<string, number>();
    for (const targetId of state.finalVotes.values()) {
      counts.set(targetId, (counts.get(targetId) ?? 0) + 1);
    }

    let maxVotes = 0;
    const topTargets: string[] = [];
    for (const [pid, count] of counts.entries()) {
      if (count > maxVotes) {
        maxVotes = count;
        topTargets.length = 0;
        topTargets.push(pid);
      } else if (count === maxVotes) {
        topTargets.push(pid);
      }
    }

    // 平票或无人投票 -> 间谍成功潜伏获胜
    if (maxVotes === 0 || topTargets.length !== 1) {
      this.enterResolution(
        'SPY',
        `终局指认出现平票未能锁定真凶，间谍「${this.memberNickname(state.spyPlayerId)}」潜伏获胜！`,
        null,
      );
      return;
    }

    const suspectId = topTargets[0]!;
    state.accusedSpyPlayerId = suspectId;

    if (suspectId === state.spyPlayerId) {
      this.enterSpyLastGuess();
    } else {
      this.enterResolution(
        'SPY',
        `终局投票误指了好人「${this.memberNickname(suspectId)}」，间谍「${this.memberNickname(state.spyPlayerId)}」成功脱身！`,
        null,
      );
    }
  }

  private enterSpyLastGuess(): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimer();
    const now = Date.now();
    const endsAt = now + this.timing.spyLastGuessDurationMs;
    state.phase = 'SPY_LAST_GUESS';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'SPY_LAST_GUESS',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.spyLastGuessDurationMs, () => {
      if (this.roundState?.phase === 'SPY_LAST_GUESS') {
        this.enterResolution(
          'CIVILIANS',
          `真间谍「${this.memberNickname(state.spyPlayerId)}」被抓出且超时未能猜出真实地点，好人阵营获胜！`,
          null,
        );
      }
    });
  }

  spyGuessLocation(
    playerId: string,
    roundId: string,
    locationId: string,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (
      !state ||
      (state.phase !== 'DISCUSSING' &&
        state.phase !== 'ACCUSING' &&
        state.phase !== 'FINAL_VOTE' &&
        state.phase !== 'SPY_LAST_GUESS')
    ) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }
    if (state.roundId !== roundId) {
      return {
        ok: false,
        code: 'STALE_ROUND',
        messageZh: ERROR_MESSAGES.STALE_ROUND,
      };
    }
    if (playerId !== state.spyPlayerId) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有秘密间谍可以发动猜地点反杀',
      };
    }

    const guessed = findSpyfallLocation(locationId);
    if (!guessed) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '所选候选地点不存在，请重新选择',
      };
    }

    this.clearTimer();
    if (guessed.id === state.location.id) {
      this.enterResolution(
        'SPY',
        `间谍「${this.memberNickname(state.spyPlayerId)}」精准猜中真实地点「${state.location.nameZh}」，完成反杀获胜！`,
        guessed.id,
      );
      return { ok: true, messageZh: `猜中真实地点「${guessed.nameZh}」，间谍获胜` };
    }

    this.enterResolution(
      'CIVILIANS',
      `间谍「${this.memberNickname(state.spyPlayerId)}」错猜地点为「${guessed.nameZh}」（真实地点：${state.location.nameZh}），好人阵营获胜！`,
      guessed.id,
    );
    return { ok: true, messageZh: `猜错了地点「${guessed.nameZh}」，好人阵营获胜` };
  }

  private enterResolution(
    winner: SpyfallWinner,
    winReasonZh: string,
    guessedLocationId: string | null,
  ): void {
    const state = this.roundState;
    if (this.destroyed || !state || state.phase === 'RESOLUTION') return;

    this.clearTimer();
    const guessedLoc = guessedLocationId
      ? findSpyfallLocation(guessedLocationId)
      : undefined;

    const allRoles = state.participantIds.map((pid) => ({
      playerId: pid,
      nickname: this.memberNickname(pid),
      isSpy: pid === state.spyPlayerId,
      occupationZh: state.occupationsByPlayerId.get(pid) ?? '神秘访客',
    }));

    const resolution: SpyfallResolution = {
      roundId: state.roundId,
      winner,
      winReasonZh,
      realLocation: {
        id: state.location.id,
        nameZh: state.location.nameZh,
      },
      spyPlayerId: state.spyPlayerId,
      spyNickname: this.memberNickname(state.spyPlayerId),
      guessedLocation: guessedLoc
        ? { id: guessedLoc.id, nameZh: guessedLoc.nameZh }
        : null,
      accusedPlayerId: state.accusedSpyPlayerId,
      allRoles,
    };

    const now = Date.now();
    state.phase = 'RESOLUTION';
    state.phaseStartedAt = now;
    state.phaseEndsAt = null;
    state.activeAccusation = null;
    state.resolution = resolution;

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'RESOLUTION',
      phaseStartedAt: now,
      phaseEndsAt: null,
    });
    this.host.broadcastSnapshots();
  }

  returnToLobby(roundId: string): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'RESOLUTION') {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }
    if (state.roundId !== roundId) {
      return {
        ok: false,
        code: 'STALE_ROUND',
        messageZh: ERROR_MESSAGES.STALE_ROUND,
      };
    }

    this.clearTimer();
    this.roundState = null;
    this.host.broadcastSnapshots();
    return {
      ok: true,
      messageZh: '已返回准备大厅，可以开始新一局谁是间谍',
      resetLobbyReadiness: true,
    };
  }

  /**
   * 严格按玩家过滤投影快照：
   * - 间谍的 myLocation 恒为 null，绝不包含真实场景 ID 或名称；
   * - 好人的快照在 RESOLUTION 前绝不包含 spyPlayerId。
   */
  projectSnapshot(forPlayerId: string): SpyfallSnapshot {
    const state = this.roundState;
    if (!state) {
      return {
        phase: 'LOBBY',
        roundId: null,
        phaseStartedAt: null,
        phaseEndsAt: null,
        discussionRemainingMs: null,
        candidateLocations: SPYFALL_LOCATION_SUMMARIES,
        myPlayerId: forPlayerId,
        myRole: null,
        myLocation: null,
        myOccupationZh: null,
        myAccusationUsed: false,
        activeAccusation: null,
        finalVoteLockedPlayerIds: [],
        myFinalVoteTargetId: null,
        resolution: null,
      };
    }

    const isSpy = forPlayerId === state.spyPlayerId;
    const isParticipant = state.participantIds.includes(forPlayerId);

    const activeAccusation: SpyfallAccusationView | null = state.activeAccusation
      ? {
          accuserPlayerId: state.activeAccusation.accuserPlayerId,
          accuserNickname: this.memberNickname(
            state.activeAccusation.accuserPlayerId,
          ),
          targetPlayerId: state.activeAccusation.targetPlayerId,
          targetNickname: this.memberNickname(
            state.activeAccusation.targetPlayerId,
          ),
          eligibleVoterIds: [...state.activeAccusation.eligibleVoterIds],
          agreedPlayerIds: [...state.activeAccusation.votes.entries()]
            .filter(([, agree]) => agree)
            .map(([pid]) => pid),
          disagreedPlayerIds: [...state.activeAccusation.votes.entries()]
            .filter(([, agree]) => !agree)
            .map(([pid]) => pid),
          endsAt: state.activeAccusation.endsAt,
        }
      : null;

    const finalVoteLockedPlayerIds = state.participantIds.filter((pid) =>
      state.finalVotes.has(pid),
    );

    const now = Date.now();
    const liveDiscussionRemaining =
      state.phase === 'DISCUSSING' && state.phaseEndsAt !== null
        ? Math.max(0, state.phaseEndsAt - now)
        : state.discussionRemainingMs;

    return {
      phase: state.phase,
      roundId: state.roundId,
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
      discussionRemainingMs: liveDiscussionRemaining,
      candidateLocations: SPYFALL_LOCATION_SUMMARIES,
      myPlayerId: forPlayerId,
      myRole: !isParticipant ? null : isSpy ? 'SPY' : 'CIVILIAN',
      // 间谍严禁收到真实地点！
      myLocation:
        !isParticipant || isSpy
          ? null
          : { id: state.location.id, nameZh: state.location.nameZh },
      myOccupationZh: !isParticipant
        ? null
        : isSpy
          ? '秘密间谍'
          : (state.occupationsByPlayerId.get(forPlayerId) ?? '神秘访客'),
      myAccusationUsed: state.accusationInitiatedBy.has(forPlayerId),
      activeAccusation,
      finalVoteLockedPlayerIds,
      myFinalVoteTargetId: state.finalVotes.get(forPlayerId) ?? null,
      resolution: state.phase === 'RESOLUTION' ? state.resolution : null,
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimer();
  }

  private scheduleTimer(ms: number, fn: () => void): void {
    this.clearTimer();
    this.activeTimer = setTimeout(() => {
      this.activeTimer = null;
      fn();
    }, ms);
  }

  private clearTimer(): void {
    if (this.activeTimer !== null) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
  }

  private memberNickname(playerId: string): string {
    return (
      this.host.getMembers().find((m) => m.playerId === playerId)?.nickname ??
      '未知玩家'
    );
  }
}
