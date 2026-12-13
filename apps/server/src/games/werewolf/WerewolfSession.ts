/**
 * 一夜狼人杀单房间对局会话控制器。
 *
 * 完整管理 LOBBY -> NIGHT -> DAY -> VOTING -> RESOLUTION -> LOBBY 生命周期，
 * 通过明确回调与 PlatformRoomManager 解耦，不持有任何 WebSocket 或房间认证细节。
 */

import {
  ERROR_MESSAGES,
  STANDARD_THREE_PLAYER_DECK,
  getRecommendedOneNightDeck,
  isCenterSeatId,
  isPlayerSeatId,
  validateDeckConfig,
  type GamePhase,
  type KnowledgeRecord,
  type NightActionPayload,
  type NightPhaseId,
  type RoleId,
  type SeatId,
  type WerewolfSnapshot,
} from '@online/shared';
import type { ServerTimingConfig } from '../../config.js';
import { createWerewolfRoundState } from './GameStateFactory.js';
import { NightPhaseEngine } from './NightPhaseEngine.js';
import { projectWerewolfSnapshot } from './PlayerViewProjector.js';
import { resolveWerewolfRound } from './ResolutionEngine.js';
import type {
  GameCommandOutcome,
  GameSessionMemberInfo,
  WerewolfRoundState,
} from './types.js';

export interface WerewolfSessionCallbacks {
  readonly getMembers: () => readonly GameSessionMemberInfo[];
  readonly onPublicPhaseChanged: (info: {
    roundId: string;
    phase: GamePhase;
    nightPhaseId: NightPhaseId | null;
    nightPhaseIndex: number | null;
    phaseStartedAt: number | null;
    phaseEndsAt: number | null;
  }) => void;
  readonly onVoicePolicyRequired: (canPublish: boolean, reason: 'OPEN_MIC' | 'NIGHT_MUTE') => void;
  readonly onKnowledgeRecorded: (
    playerId: string,
    roundId: string,
    record: KnowledgeRecord,
  ) => void;
  readonly onSendSnapshotToPlayer: (playerId: string) => void;
  readonly onBroadcastSnapshots: () => void;
}

export interface WerewolfSessionOptions {
  readonly timing: ServerTimingConfig;
  readonly rng?: () => number;
  readonly fixedDealProvider?: () => readonly RoleId[] | undefined;
}

export class WerewolfSession {
  private deck: RoleId[] = [...STANDARD_THREE_PLAYER_DECK];
  private deckCustomized = false;
  private roundState: WerewolfRoundState | null = null;
  private nightEngine: NightPhaseEngine | null = null;
  private dayTimer: ReturnType<typeof setTimeout> | null = null;
  private votingTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  private readonly callbacks: WerewolfSessionCallbacks;
  private readonly options: WerewolfSessionOptions;

  constructor(
    callbacks: WerewolfSessionCallbacks,
    options: WerewolfSessionOptions,
  ) {
    this.callbacks = callbacks;
    this.options = options;
  }

  getPhase(): GamePhase {
    return this.roundState?.phase ?? 'LOBBY';
  }

  getRoundId(): string | null {
    return this.roundState?.roundId ?? null;
  }

  isRoundActive(): boolean {
    return this.roundState !== null && this.roundState.phase !== 'RESOLUTION';
  }

  /**
   * 大厅人数变化时，若房主尚未自定义牌堆，自动同步为对应人数的推荐预设板子（3–10 人）。
   */
  syncDefaultDeckForMemberCount(): void {
    if (this.roundState !== null || this.deckCustomized) return;
    const count = this.callbacks.getMembers().length;
    const targetCount = Math.max(3, Math.min(10, count));
    this.deck = getRecommendedOneNightDeck(targetCount);
  }

  updateDeck(roleIds: readonly RoleId[]): GameCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    const impliedPlayers = roleIds.length - 3;
    const validation = validateDeckConfig(roleIds, impliedPlayers);
    if (!validation.valid) {
      return {
        ok: false,
        code: validation.errorCode ?? 'INVALID_ROLE_CONFIG',
        messageZh:
          validation.errorMessage ?? ERROR_MESSAGES.INVALID_ROLE_CONFIG,
      };
    }

    this.deck = [...roleIds];
    this.deckCustomized = true;
    this.callbacks.onBroadcastSnapshots();
    return { ok: true, messageZh: '已更新本局角色配置' };
  }

  startRound(): GameCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    const members = this.callbacks.getMembers();
    if (!this.deckCustomized && members.length >= 3 && members.length <= 10) {
      this.deck = getRecommendedOneNightDeck(members.length);
    }

    const fixedDeal = this.options.fixedDealProvider?.();
    const deckToValidate =
      fixedDeal && fixedDeal.length === members.length + 3
        ? fixedDeal
        : this.deck;

    const validation = validateDeckConfig(deckToValidate, members.length);
    if (!validation.valid) {
      return {
        ok: false,
        code: validation.errorCode ?? 'INVALID_PLAYER_COUNT',
        messageZh:
          validation.errorMessage ?? ERROR_MESSAGES.INVALID_PLAYER_COUNT,
      };
    }

    this.clearTimers();

    const state = createWerewolfRoundState({
      members,
      deck: deckToValidate,
      timing: this.options.timing,
      rng: this.options.rng,
      fixedDeal,
    });
    this.roundState = state;

    // 同步切换语音策略为夜晚全员禁言
    this.callbacks.onVoicePolicyRequired(false, 'NIGHT_MUTE');

    const engine = new NightPhaseEngine(
      state,
      {
        getMemberById: (playerId) =>
          this.callbacks.getMembers().find((m) => m.playerId === playerId),
        onPhaseOpened: (info) => {
          this.callbacks.onPublicPhaseChanged({
            roundId: info.roundId,
            phase: 'NIGHT',
            nightPhaseId: info.phaseId,
            nightPhaseIndex: info.phaseIndex,
            phaseStartedAt: info.startedAt,
            phaseEndsAt: info.endsAt,
          });
          this.callbacks.onBroadcastSnapshots();
        },
        onKnowledgeRecorded: (playerId, roundId, record) => {
          this.callbacks.onKnowledgeRecorded(playerId, roundId, record);
        },
        onActorStateUpdated: (playerId) => {
          this.callbacks.onSendSnapshotToPlayer(playerId);
        },
        onNightCompleted: () => {
          this.enterDayPhase();
        },
      },
      this.options.rng,
    );
    this.nightEngine = engine;
    engine.start();

    return { ok: true, messageZh: '对局已开始，进入入夜阶段' };
  }

  submitNightAction(
    playerId: string,
    roundId: string,
    phaseId: NightPhaseId,
    action: NightActionPayload,
  ): GameCommandOutcome {
    if (!this.roundState || !this.nightEngine) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }
    return this.nightEngine.submitAction(playerId, roundId, phaseId, action);
  }

  private enterDayPhase(): void {
    if (this.destroyed || !this.roundState) return;
    this.nightEngine?.destroy();
    this.nightEngine = null;

    const now = Date.now();
    const endsAt = now + this.options.timing.dayDurationMs;
    this.roundState.phase = 'DAY';
    this.roundState.currentNightPhaseIndex = null;
    this.roundState.phaseStartedAt = now;
    this.roundState.phaseEndsAt = endsAt;
    this.roundState.readyToVotePlayerIds.clear();

    // 天亮恢复语音发言权
    this.callbacks.onVoicePolicyRequired(true, 'OPEN_MIC');

    this.callbacks.onPublicPhaseChanged({
      roundId: this.roundState.roundId,
      phase: 'DAY',
      nightPhaseId: null,
      nightPhaseIndex: null,
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.callbacks.onBroadcastSnapshots();

    this.dayTimer = setTimeout(() => {
      this.dayTimer = null;
      this.enterVotingPhase();
    }, this.options.timing.dayDurationMs);
  }

  setReadyToVote(
    playerId: string,
    roundId: string,
    ready?: boolean,
  ): GameCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'DAY') {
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
    if (!state.playerSeatMap.has(playerId)) {
      return {
        ok: false,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      };
    }

    const nextReady = ready ?? !state.readyToVotePlayerIds.has(playerId);
    if (nextReady) {
      state.readyToVotePlayerIds.add(playerId);
    } else {
      state.readyToVotePlayerIds.delete(playerId);
    }

    // 达到多数玩家（3 人局为 2 人，N 人局为 ceil(2N/3)）即提前进入投票
    const readyThreshold = Math.max(
      2,
      Math.ceil((state.activePlayerSeatIds.length * 2) / 3),
    );
    if (state.readyToVotePlayerIds.size >= readyThreshold) {
      if (this.dayTimer !== null) {
        clearTimeout(this.dayTimer);
        this.dayTimer = null;
      }
      this.enterVotingPhase();
      return { ok: true, messageZh: '多数玩家已就绪，进入投票阶段' };
    }

    this.callbacks.onBroadcastSnapshots();
    return {
      ok: true,
      messageZh: nextReady ? '已标记准备投票' : '已取消准备投票',
    };
  }

  private enterVotingPhase(): void {
    if (this.destroyed || !this.roundState || this.roundState.phase === 'VOTING') {
      return;
    }

    const now = Date.now();
    const endsAt = now + this.options.timing.votingDurationMs;
    this.roundState.phase = 'VOTING';
    this.roundState.phaseStartedAt = now;
    this.roundState.phaseEndsAt = endsAt;
    this.roundState.votes.clear();

    this.callbacks.onPublicPhaseChanged({
      roundId: this.roundState.roundId,
      phase: 'VOTING',
      nightPhaseId: null,
      nightPhaseIndex: null,
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.callbacks.onBroadcastSnapshots();

    this.votingTimer = setTimeout(() => {
      this.votingTimer = null;
      this.enterResolutionPhase();
    }, this.options.timing.votingDurationMs);
  }

  submitVote(
    playerId: string,
    roundId: string,
    targetSeatId: SeatId,
  ): GameCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'VOTING') {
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

    const mySeatId = state.playerSeatMap.get(playerId);
    if (!mySeatId) {
      return {
        ok: false,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      };
    }

    if (state.votes.has(playerId)) {
      return {
        ok: false,
        code: 'VOTE_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.VOTE_ALREADY_SUBMITTED,
      };
    }

    // 严格拒绝投中央底牌与自投
    if (isCenterSeatId(targetSeatId)) {
      return {
        ok: false,
        code: 'CANNOT_VOTE_CENTER',
        messageZh: ERROR_MESSAGES.CANNOT_VOTE_CENTER,
      };
    }
    if (!isPlayerSeatId(targetSeatId) || !state.seats.has(targetSeatId)) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: ERROR_MESSAGES.INVALID_TARGET,
      };
    }
    if (targetSeatId === mySeatId) {
      return {
        ok: false,
        code: 'CANNOT_VOTE_SELF',
        messageZh: ERROR_MESSAGES.CANNOT_VOTE_SELF,
      };
    }

    state.votes.set(playerId, targetSeatId);

    // 全部玩家完成锁票后立即结算
    if (state.votes.size >= state.activePlayerSeatIds.length) {
      if (this.votingTimer !== null) {
        clearTimeout(this.votingTimer);
        this.votingTimer = null;
      }
      this.enterResolutionPhase();
      return { ok: true, messageZh: '已锁定投票，全员投票完成，进入真相结算' };
    }

    this.callbacks.onBroadcastSnapshots();
    return { ok: true, messageZh: '已锁定本局投票' };
  }

  private enterResolutionPhase(): void {
    if (
      this.destroyed ||
      !this.roundState ||
      this.roundState.phase === 'RESOLUTION'
    ) {
      return;
    }

    const membersById = new Map(
      this.callbacks.getMembers().map((m) => [m.playerId, m]),
    );
    const result = resolveWerewolfRound(this.roundState, membersById);

    this.roundState.phase = 'RESOLUTION';
    this.roundState.phaseStartedAt = Date.now();
    this.roundState.phaseEndsAt = null;
    this.roundState.resolutionResult = result;

    this.callbacks.onPublicPhaseChanged({
      roundId: this.roundState.roundId,
      phase: 'RESOLUTION',
      nightPhaseId: null,
      nightPhaseIndex: null,
      phaseStartedAt: this.roundState.phaseStartedAt,
      phaseEndsAt: null,
    });
    this.callbacks.onBroadcastSnapshots();
  }

  returnToLobby(roundId: string): GameCommandOutcome {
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

    this.clearTimers();
    this.roundState = null;

    this.callbacks.onVoicePolicyRequired(true, 'OPEN_MIC');
    this.callbacks.onBroadcastSnapshots();
    return { ok: true, messageZh: '已返回准备大厅，可以开始下一局' };
  }

  projectSnapshot(forPlayerId: string): WerewolfSnapshot {
    return projectWerewolfSnapshot({
      deck: this.deck,
      roundState: this.roundState,
      members: this.callbacks.getMembers(),
      forPlayerId,
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
  }

  private clearTimers(): void {
    if (this.nightEngine) {
      this.nightEngine.destroy();
      this.nightEngine = null;
    }
    if (this.dayTimer !== null) {
      clearTimeout(this.dayTimer);
      this.dayTimer = null;
    }
    if (this.votingTimer !== null) {
      clearTimeout(this.votingTimer);
      this.votingTimer = null;
    }
  }
}
