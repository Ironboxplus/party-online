/**
 * 「经典多夜狼人杀（6–12 人）」权威服务端状态机。
 *
 * 完整实现：
 * - LOBBY -> NIGHT（守卫禁连守 + 狼队选刀 & wolf_chat 狼队私聊 + 预言家验人 + 女巫解药/毒药同夜禁双开 & 同守同救奶穿）
 *   -> SHERIFF_ELECTION（首日可选上警/投票/1.5 票警徽）
 *   -> DAWN_ANNOUNCE -> HUNTER_SHOOT / SHERIFF_TRANSFER
 *   -> DAY_DISCUSS（存活开麦，死者按人 DEAD_SPECTATOR_MUTE 禁麦禁公屏）
 *   -> DAY_VOTE（警长 1.5 票，平票进 1 轮 PK_VOTE，再平平安入夜）
 *   -> HUNTER_SHOOT / SHERIFF_TRANSFER -> 屠边制实时胜负判定 -> 下一夜或 GAME_OVER；
 * - 严格零泄露投影：狼人仅见同伴与狼聊、预言家仅见阵营、女巫仅在有解药时见刀口、死者在 GAME_OVER 前绝不见暗牌；
 * - 全部定时器由 destroy() 彻底清理，零句柄泄漏。
 */

import crypto from 'node:crypto';
import {
  CLASSIC_ROLE_DICTIONARY,
  CLASSIC_WEREWOLF_GAME_ID,
  ERROR_MESSAGES,
  createMediaPolicy,
  getRecommendedClassicDeck,
  validateClassicDeckConfig,
  type ClassicDeathCause,
  type ClassicFinalRoleReveal,
  type ClassicNightStep,
  type ClassicPhase,
  type ClassicPlayerPublicView,
  type ClassicRoleId,
  type ClassicSeerCheckRecord,
  type ClassicSheriffStep,
  type ClassicTimelineEvent,
  type ClassicWerewolfSnapshot,
  type ClassicWinner,
  type ClassicWitchPrivateView,
  type ClassicWolfChatMessage,
  type MediaPolicy,
} from '@online/shared';
import type {
  GamePluginCommandOutcome,
  GamePluginHost,
} from '../../platform/GamePlugin.js';

export interface ClassicWerewolfTimingConfig {
  readonly nightStepDurationMs: number;
  readonly sheriffSignupDurationMs: number;
  readonly sheriffVoteDurationMs: number;
  readonly dawnDurationMs: number;
  readonly hunterShootDurationMs: number;
  readonly sheriffTransferDurationMs: number;
  readonly dayDiscussDurationMs: number;
  readonly dayVoteDurationMs: number;
  readonly pkVoteDurationMs: number;
  /** 公投结算结果公示缓冲时长（避免投票一完成就 0ms 切入黑夜，让玩家看清票型与放逐结果）。 */
  readonly voteResultDurationMs: number;
  /** 公投放逐后的遗言环节时长（ms，默认 45 秒，出局者可提前点击「结束遗言」推进）。 */
  readonly lastWordsDurationMs: number;
}

export const DEFAULT_CLASSIC_WEREWOLF_TIMING: ClassicWerewolfTimingConfig = {
  nightStepDurationMs: 35_000,
  sheriffSignupDurationMs: 30_000,
  sheriffVoteDurationMs: 45_000,
  dawnDurationMs: 5_500,
  hunterShootDurationMs: 30_000,
  sheriffTransferDurationMs: 30_000,
  dayDiscussDurationMs: 300_000,
  dayVoteDurationMs: 60_000,
  pkVoteDurationMs: 60_000,
  voteResultDurationMs: 5_500,
  lastWordsDurationMs: 45_000,
};

export interface ClassicWerewolfSessionOptions {
  readonly timing?: Partial<ClassicWerewolfTimingConfig>;
  readonly rng?: () => number;
  /** 测试专用确定性发牌顺序（长度需等于当前房间人数 6–12）。 */
  readonly fixedDealProvider?: () => readonly ClassicRoleId[] | undefined;
  readonly defaultEnableSheriff?: boolean;
}

interface ClassicPlayerInternal {
  readonly playerId: string;
  readonly seatIndex: number;
  readonly roleId: ClassicRoleId;
  alive: boolean;
  deathDay: number | null;
  deathCause: ClassicDeathCause | null;
}

interface PendingNightDeath {
  readonly playerId: string;
  readonly cause: ClassicDeathCause;
}

interface ClassicRoundState {
  readonly roundId: string;
  phase: Exclude<ClassicPhase, 'LOBBY'>;
  dayNumber: number;
  nightStep: ClassicNightStep;
  sheriffStep: ClassicSheriffStep;
  phaseStartedAt: number | null;
  phaseEndsAt: number | null;
  readonly enableSheriff: boolean;
  readonly deck: readonly ClassicRoleId[];
  readonly deckHasGods: boolean;
  readonly deckHasVillagers: boolean;
  readonly players: Map<string, ClassicPlayerInternal>;
  readonly playerOrder: readonly string[];

  // 夜晚临时状态
  readonly wolfKillVotes: Map<string, string | null>;
  readonly wolfChatMessages: ClassicWolfChatMessage[];
  readonly wolfChatTimestampsByPlayer: Map<string, number[]>;
  tonightWolfTargetId: string | null;
  guardLastProtectedId: string | null;
  tonightGuardTargetId: string | null;
  guardActedTonight: boolean;
  seerActedTonight: boolean;
  nightStepOneGraceScheduled: boolean;
  readonly seerChecks: ClassicSeerCheckRecord[];
  witchHasAntidote: boolean;
  witchHasPoison: boolean;
  witchActedTonight: boolean;
  tonightWitchSaved: boolean;
  tonightWitchPoisonTargetId: string | null;
  pendingNightDeaths: PendingNightDeath[];

  // 警长与白天状态
  sheriffPlayerId: string | null;
  readonly sheriffSignupDecisions: Map<string, boolean>;
  sheriffCandidateIds: string[];
  readonly sheriffVotes: Map<string, string | null>;
  dawnDeadPlayerIds: string[];
  dawnSummaryZh: string | null;

  // 死后中断队列（猎人开枪 / 警徽移交）
  readonly pendingHunterIds: string[];
  pendingSheriffTransferFromId: string | null;
  lastWordsPlayerId: string | null;
  nextPhaseAfterInterrupts: 'DAY_DISCUSS' | 'NIGHT';

  // 白天讨论、投票与 PK
  readonly readyToVotePlayerIds: Set<string>;
  readonly votes: Map<string, string | null>;
  pkCandidateIds: string[];
  lastVoteSummaryZh: string | null;

  // 公共时间线与结算
  readonly publicTimeline: ClassicTimelineEvent[];
  gameOver: {
    readonly winner: ClassicWinner;
    readonly winReasonZh: string;
  } | null;
}

const MAX_WOLF_CHAT_MESSAGES = 500;
const WOLF_CHAT_RATE_WINDOW_MS = 3_000;
const WOLF_CHAT_RATE_MAX_MESSAGES = 5;
const WOLF_EMPTY_KILL_SENTINEL = '__EMPTY__';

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

export class ClassicWerewolfSession {
  private readonly host: GamePluginHost;
  private readonly timing: ClassicWerewolfTimingConfig;
  private readonly rng: () => number;
  private readonly fixedDealProvider?: () =>
    | readonly ClassicRoleId[]
    | undefined;

  private deck: ClassicRoleId[] = getRecommendedClassicDeck(6);
  private deckCustomized = false;
  private enableSheriff: boolean;
  private roundState: ClassicRoundState | null = null;
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(
    host: GamePluginHost,
    options: ClassicWerewolfSessionOptions = {},
  ) {
    this.host = host;
    const merged = {
      ...DEFAULT_CLASSIC_WEREWOLF_TIMING,
      ...options.timing,
    };
    this.timing = {
      ...merged,
      // 单测注入短 dawnDurationMs 且未显式传 voteResultDurationMs / lastWordsDurationMs 时自动缩短/跳过，保持单测快速稳定
      voteResultDurationMs:
        options.timing?.voteResultDurationMs ??
        (options.timing?.dawnDurationMs !== undefined
          ? Math.min(DEFAULT_CLASSIC_WEREWOLF_TIMING.voteResultDurationMs, options.timing.dawnDurationMs)
          : DEFAULT_CLASSIC_WEREWOLF_TIMING.voteResultDurationMs),
      lastWordsDurationMs:
        options.timing?.lastWordsDurationMs ??
        (options.timing?.dawnDurationMs !== undefined && options.timing.dawnDurationMs < 500
          ? 0
          : DEFAULT_CLASSIC_WEREWOLF_TIMING.lastWordsDurationMs),
    };
    this.rng = options.rng ?? Math.random;
    this.fixedDealProvider = options.fixedDealProvider;
    this.enableSheriff = options.defaultEnableSheriff ?? true;
  }

  getPhase(): ClassicPhase {
    return this.roundState?.phase ?? 'LOBBY';
  }

  isRoundActive(): boolean {
    return this.roundState !== null && this.roundState.phase !== 'GAME_OVER';
  }

  getMediaPolicy(): MediaPolicy {
    if (!this.roundState || this.roundState.phase === 'GAME_OVER') {
      return createMediaPolicy({
        canPublishAudio: true,
        reason: 'OPEN_MIC',
      });
    }
    if (this.roundState.phase === 'NIGHT') {
      return createMediaPolicy({
        canPublishAudio: false,
        reason: 'NIGHT_MUTE',
      });
    }
    return createMediaPolicy({
      canPublishAudio: true,
      reason: 'OPEN_MIC',
    });
  }

  /**
   * 按成员粒度语音权限：
   * - LOBBY / GAME_OVER：全员 OPEN_MIC；
   * - NIGHT：全员 NIGHT_MUTE；
   * - 白天/投票/PK/中断阶段：存活者 OPEN_MIC，已出局玩家强制 DEAD_SPECTATOR_MUTE（禁麦+禁公屏聊天，仅可收听）。
   */
  getMemberMediaPolicy(playerId: string): MediaPolicy {
    const state = this.roundState;
    if (!state || state.phase === 'GAME_OVER') {
      return createMediaPolicy({
        canPublishAudio: true,
        canSubscribe: true,
        reason: 'OPEN_MIC',
      });
    }
    if (state.phase === 'NIGHT') {
      return createMediaPolicy({
        canPublishAudio: false,
        canSubscribe: true,
        reason: 'NIGHT_MUTE',
      });
    }
    const p = state.players.get(playerId);
    // 遗言环节：允许刚被放逐的玩家开麦与公屏发遗言，遗言结束即恢复亡灵禁言
    if (state.phase === 'LAST_WORDS' && state.lastWordsPlayerId === playerId) {
      return createMediaPolicy({
        canPublishAudio: true,
        canSubscribe: true,
        reason: 'OPEN_MIC',
      });
    }
    if (!p || !p.alive) {
      return createMediaPolicy({
        canPublishAudio: false,
        canSubscribe: true,
        reason: 'DEAD_SPECTATOR_MUTE',
      });
    }
    return createMediaPolicy({
      canPublishAudio: true,
      canSubscribe: true,
      reason: 'OPEN_MIC',
    });
  }

  syncDefaultDeckForMemberCount(): void {
    if (this.roundState !== null || this.deckCustomized) return;
    const count = this.host.getMembers().length;
    this.deck = getRecommendedClassicDeck(Math.max(6, Math.min(12, count)));
  }

  updateConfig(params: {
    readonly roleIds?: readonly ClassicRoleId[];
    readonly enableSheriff?: boolean;
  }): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    if (params.roleIds) {
      const validation = validateClassicDeckConfig(
        params.roleIds,
        params.roleIds.length,
      );
      if (!validation.valid) {
        return {
          ok: false,
          code: validation.errorCode ?? 'INVALID_ROLE_CONFIG',
          messageZh:
            validation.errorMessage ?? ERROR_MESSAGES.INVALID_ROLE_CONFIG,
        };
      }
      this.deck = [...params.roleIds];
      this.deckCustomized = true;
    }

    if (params.enableSheriff !== undefined) {
      this.enableSheriff = params.enableSheriff;
    }

    this.host.broadcastSnapshots();
    return { ok: true, messageZh: '已更新经典狼人杀房间配置' };
  }

  startRound(overrideEnableSheriff?: boolean): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    const members = this.host.getMembers();
    if (!this.deckCustomized && members.length >= 6 && members.length <= 12) {
      this.deck = getRecommendedClassicDeck(members.length);
    }

    const fixedDeal = this.fixedDealProvider?.();
    const effectiveDeck =
      fixedDeal && fixedDeal.length === members.length ? fixedDeal : this.deck;

    const validation = validateClassicDeckConfig(effectiveDeck, members.length);
    if (!validation.valid) {
      return {
        ok: false,
        code: validation.errorCode ?? 'INVALID_PLAYER_COUNT',
        messageZh:
          validation.errorMessage ?? ERROR_MESSAGES.INVALID_PLAYER_COUNT,
      };
    }

    this.clearTimer();
    const dealtRoles = fixedDeal
      ? [...fixedDeal]
      : shuffleWithRng(effectiveDeck, this.rng);

    const players = new Map<string, ClassicPlayerInternal>();
    const playerOrder: string[] = [];
    for (let i = 0; i < members.length; i++) {
      const m = members[i]!;
      const roleId = dealtRoles[i]!;
      players.set(m.playerId, {
        playerId: m.playerId,
        seatIndex: i,
        roleId,
        alive: true,
        deathDay: null,
        deathCause: null,
      });
      playerOrder.push(m.playerId);
    }

    const deckHasGods = effectiveDeck.some(
      (r) => CLASSIC_ROLE_DICTIONARY[r].category === 'GOD',
    );
    const deckHasVillagers = effectiveDeck.some(
      (r) => CLASSIC_ROLE_DICTIONARY[r].category === 'VILLAGER',
    );

    const enableSheriff = overrideEnableSheriff ?? this.enableSheriff;

    this.roundState = {
      roundId: crypto.randomUUID(),
      phase: 'NIGHT',
      dayNumber: 1,
      nightStep: 'WOLF_GUARD_SEER',
      sheriffStep: null,
      phaseStartedAt: null,
      phaseEndsAt: null,
      enableSheriff,
      deck: [...effectiveDeck],
      deckHasGods,
      deckHasVillagers,
      players,
      playerOrder,
      wolfKillVotes: new Map(),
      wolfChatMessages: [],
      wolfChatTimestampsByPlayer: new Map(),
      tonightWolfTargetId: null,
      guardLastProtectedId: null,
      tonightGuardTargetId: null,
      guardActedTonight: false,
      seerActedTonight: false,
      nightStepOneGraceScheduled: false,
      seerChecks: [],
      witchHasAntidote: effectiveDeck.includes('WITCH'),
      witchHasPoison: effectiveDeck.includes('WITCH'),
      witchActedTonight: false,
      tonightWitchSaved: false,
      tonightWitchPoisonTargetId: null,
      pendingNightDeaths: [],
      sheriffPlayerId: null,
      sheriffSignupDecisions: new Map(),
      sheriffCandidateIds: [],
      sheriffVotes: new Map(),
      dawnDeadPlayerIds: [],
      dawnSummaryZh: null,
      pendingHunterIds: [],
      pendingSheriffTransferFromId: null,
      lastWordsPlayerId: null,
      nextPhaseAfterInterrupts: 'DAY_DISCUSS',
      readyToVotePlayerIds: new Set(),
      votes: new Map(),
      pkCandidateIds: [],
      lastVoteSummaryZh: null,
      publicTimeline: [],
      gameOver: null,
    };

    this.enterNight(1);
    return { ok: true, messageZh: '经典多夜狼人杀已开始，第 1 夜降临' };
  }

  private enterNight(dayNumber: number): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimer();
    const now = Date.now();
    const endsAt = now + this.timing.nightStepDurationMs;

    state.dayNumber = dayNumber;
    state.phase = 'NIGHT';
    state.nightStep = 'WOLF_GUARD_SEER';
    state.sheriffStep = null;
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.wolfKillVotes.clear();
    state.tonightWolfTargetId = null;
    state.tonightGuardTargetId = null;
    state.guardActedTonight = false;
    state.seerActedTonight = false;
    state.nightStepOneGraceScheduled = false;
    state.witchActedTonight = false;
    state.tonightWitchSaved = false;
    state.tonightWitchPoisonTargetId = null;
    state.pendingNightDeaths = [];
    state.dawnDeadPlayerIds = [];
    state.dawnSummaryZh = null;
    state.readyToVotePlayerIds.clear();
    state.votes.clear();
    state.pkCandidateIds = [];

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'NIGHT',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.nightStepDurationMs, () => {
      this.finishNightStepOne();
    });
  }

  wolfChat(
    playerId: string,
    roundId: string,
    content: string,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, ['NIGHT']);
    if (!check.ok) return check;
    const state = this.roundState!;
    const player = state.players.get(playerId)!;

    if (player.roleId !== 'WEREWOLF') {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有狼人可以使用狼队私聊频道',
      };
    }

    // 狼队私聊独立滑动窗口限频（3 秒最多 5 条）
    const now = Date.now();
    const cutoff = now - WOLF_CHAT_RATE_WINDOW_MS;
    const recent = (state.wolfChatTimestampsByPlayer.get(playerId) ?? []).filter(
      (ts) => ts > cutoff,
    );
    if (recent.length >= WOLF_CHAT_RATE_MAX_MESSAGES) {
      state.wolfChatTimestampsByPlayer.set(playerId, recent);
      return {
        ok: false,
        code: 'RATE_LIMITED',
        messageZh: ERROR_MESSAGES.RATE_LIMITED,
      };
    }
    recent.push(now);
    state.wolfChatTimestampsByPlayer.set(playerId, recent);

    const msg: ClassicWolfChatMessage = {
      id: crypto.randomUUID(),
      playerId,
      nickname: this.memberNickname(playerId),
      content,
      sentAt: now,
    };
    state.wolfChatMessages.push(msg);
    if (state.wolfChatMessages.length > MAX_WOLF_CHAT_MESSAGES) {
      state.wolfChatMessages.shift();
    }

    for (const p of state.players.values()) {
      if (p.roleId === 'WEREWOLF') {
        this.host.sendToPlayer(p.playerId, {
          event: 'plugin_event',
          gameId: CLASSIC_WEREWOLF_GAME_ID,
          kind: 'wolf_chat',
          payload: { roundId: state.roundId, message: msg },
        });
      }
    }
    return { ok: true };
  }

  wolfKill(
    playerId: string,
    roundId: string,
    targetPlayerId: string | null,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, ['NIGHT']);
    if (!check.ok) return check;
    const state = this.roundState!;
    if (state.nightStep !== 'WOLF_GUARD_SEER') {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }
    const player = state.players.get(playerId)!;
    if (player.roleId !== 'WEREWOLF') {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有狼人可以选择击杀目标',
      };
    }

    if (targetPlayerId !== null) {
      const target = state.players.get(targetPlayerId);
      if (!target || !target.alive) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '击杀目标必须是存活玩家',
        };
      }
    }

    state.wolfKillVotes.set(playerId, targetPlayerId);
    for (const p of state.players.values()) {
      if (p.roleId === 'WEREWOLF') {
        this.host.sendSnapshotToPlayer(p.playerId);
      }
    }

    this.maybeAdvanceNightStepOne();
    return {
      ok: true,
      messageZh: targetPlayerId
        ? `已锁定刀口目标「${this.memberNickname(targetPlayerId)}」`
        : '已选择今晚空刀',
    };
  }

  guardProtect(
    playerId: string,
    roundId: string,
    targetPlayerId: string | null,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, ['NIGHT']);
    if (!check.ok) return check;
    const state = this.roundState!;
    if (state.nightStep !== 'WOLF_GUARD_SEER') {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }
    const player = state.players.get(playerId)!;
    if (player.roleId !== 'GUARD') {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有守卫可以发动守护技能',
      };
    }
    if (state.guardActedTonight) {
      return {
        ok: false,
        code: 'ACTION_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.ACTION_ALREADY_SUBMITTED,
      };
    }

    if (targetPlayerId !== null) {
      const target = state.players.get(targetPlayerId);
      if (!target || !target.alive) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '守护目标必须是存活玩家',
        };
      }
      if (state.guardLastProtectedId === targetPlayerId) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '守卫不能连续两晚守护同一名玩家，请更换目标或选择空守',
        };
      }
    }

    state.tonightGuardTargetId = targetPlayerId;
    state.guardActedTonight = true;
    this.host.sendSnapshotToPlayer(playerId);

    this.maybeAdvanceNightStepOne();
    return {
      ok: true,
      messageZh: targetPlayerId
        ? `今晚已守护「${this.memberNickname(targetPlayerId)}」`
        : '今晚已选择空守',
    };
  }

  seerCheck(
    playerId: string,
    roundId: string,
    targetPlayerId: string,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, ['NIGHT']);
    if (!check.ok) return check;
    const state = this.roundState!;
    if (state.nightStep !== 'WOLF_GUARD_SEER') {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }
    const player = state.players.get(playerId)!;
    if (player.roleId !== 'SEER') {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有预言家可以发动验人技能',
      };
    }
    if (state.seerActedTonight) {
      return {
        ok: false,
        code: 'ACTION_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.ACTION_ALREADY_SUBMITTED,
      };
    }
    if (targetPlayerId === playerId) {
      return {
        ok: false,
        code: 'CANNOT_TARGET_SELF',
        messageZh: '预言家不能查验自己',
      };
    }
    const target = state.players.get(targetPlayerId);
    if (!target || !target.alive) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '查验目标必须是存活玩家',
      };
    }

    const camp: 'WEREWOLF' | 'GOOD' =
      target.roleId === 'WEREWOLF' ? 'WEREWOLF' : 'GOOD';
    const targetNickname = this.memberNickname(targetPlayerId);
    const record: ClassicSeerCheckRecord = {
      nightNumber: state.dayNumber,
      targetPlayerId,
      targetNickname,
      camp,
      summaryZh: `第 ${state.dayNumber} 夜查验：「${targetNickname}」属于${camp === 'WEREWOLF' ? '狼人阵营' : '好人阵营'}。`,
    };
    state.seerChecks.push(record);
    state.seerActedTonight = true;
    this.host.sendSnapshotToPlayer(playerId);

    this.maybeAdvanceNightStepOne();
    return {
      ok: true,
      messageZh: `查验结果：「${targetNickname}」为${camp === 'WEREWOLF' ? '狼人' : '好人'}`,
    };
  }

  private maybeAdvanceNightStepOne(): void {
    const state = this.roundState;
    if (
      !state ||
      state.phase !== 'NIGHT' ||
      state.nightStep !== 'WOLF_GUARD_SEER'
    ) {
      return;
    }

    const aliveWolves = this.getAlivePlayersByRole('WEREWOLF');
    const allWolvesVoted = aliveWolves.every((w) =>
      state.wolfKillVotes.has(w.playerId),
    );
    const aliveGuard = this.getAlivePlayersByRole('GUARD')[0];
    const guardDone = !aliveGuard || state.guardActedTonight;
    const aliveSeer = this.getAlivePlayersByRole('SEER')[0];
    const seerDone = !aliveSeer || state.seerActedTonight;

    if (allWolvesVoted && guardDone && seerDone) {
      if (state.nightStepOneGraceScheduled) return;
      state.nightStepOneGraceScheduled = true;
      this.clearTimer();
      // 给预言家与守卫留出至多 2.5 秒阅读验人/守护结果缓冲（绝不超出原阶段截止时间，且狼人反复改刀不可无限续期）；单测注入短 dawnDurationMs 时 0ms 立即推进
      const now = Date.now();
      const remainingMs = state.phaseEndsAt !== null ? Math.max(0, state.phaseEndsAt - now) : 2_500;
      const stepGraceMs = this.timing.dawnDurationMs < 500 ? 0 : Math.min(2_500, remainingMs);
      if (stepGraceMs <= 0) {
        this.finishNightStepOne();
      } else {
        this.scheduleTimer(stepGraceMs, () => this.finishNightStepOne());
      }
    }
  }

  private finishNightStepOne(): void {
    const state = this.roundState;
    if (
      this.destroyed ||
      !state ||
      state.phase !== 'NIGHT' ||
      state.nightStep !== 'WOLF_GUARD_SEER'
    ) {
      return;
    }

    // P1-6：将空刀（null）纳入同一票池参与多数竞争；多个并列最高票用 rng 随机破平
    const tally = new Map<string, number>();
    for (const target of state.wolfKillVotes.values()) {
      const key = target ?? WOLF_EMPTY_KILL_SENTINEL;
      tally.set(key, (tally.get(key) ?? 0) + 1);
    }

    let bestCount = 0;
    const topKeys: string[] = [];
    for (const [key, count] of tally.entries()) {
      if (count > bestCount) {
        bestCount = count;
        topKeys.length = 0;
        topKeys.push(key);
      } else if (count === bestCount) {
        topKeys.push(key);
      }
    }

    const chosenKey =
      topKeys.length === 0
        ? WOLF_EMPTY_KILL_SENTINEL
        : topKeys.length === 1
          ? topKeys[0]!
          : topKeys[Math.floor(this.rng() * topKeys.length)]!;
    state.tonightWolfTargetId =
      chosenKey === WOLF_EMPTY_KILL_SENTINEL ? null : chosenKey;

    // P1-5：只要本局板子包含女巫，即便女巫已出局也照常走女巫等待步，消除“瞬切天亮暴露女巫已死”侧信道
    if (!state.deck.includes('WITCH')) {
      this.resolveNightOutcomes();
      return;
    }

    const now = Date.now();
    const endsAt = now + this.timing.nightStepDurationMs;
    state.nightStep = 'WITCH';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;

    this.host.broadcastSnapshots();
    this.scheduleTimer(this.timing.nightStepDurationMs, () => {
      this.resolveNightOutcomes();
    });
  }

  witchAction(
    playerId: string,
    roundId: string,
    useAntidote: boolean,
    poisonTargetId: string | null,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, ['NIGHT']);
    if (!check.ok) return check;
    const state = this.roundState!;
    if (state.nightStep !== 'WITCH') {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }
    const player = state.players.get(playerId)!;
    if (player.roleId !== 'WITCH') {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有女巫可以使用解药或毒药',
      };
    }
    if (state.witchActedTonight) {
      return {
        ok: false,
        code: 'ACTION_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.ACTION_ALREADY_SUBMITTED,
      };
    }

    if (useAntidote && poisonTargetId !== null) {
      return {
        ok: false,
        code: 'INVALID_MESSAGE',
        messageZh: '女巫同一晚不能同时使用解药和毒药',
      };
    }

    if (useAntidote) {
      if (!state.witchHasAntidote) {
        return {
          ok: false,
          code: 'INVALID_MESSAGE',
          messageZh: '你的解药已经用完',
        };
      }
      if (!state.tonightWolfTargetId) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '今晚无人遇袭，无需使用解药',
        };
      }
      state.witchHasAntidote = false;
      state.tonightWitchSaved = true;
    }

    if (poisonTargetId !== null) {
      if (!state.witchHasPoison) {
        return {
          ok: false,
          code: 'INVALID_MESSAGE',
          messageZh: '你的毒药已经用完',
        };
      }
      const target = state.players.get(poisonTargetId);
      if (!target || !target.alive) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '毒药目标必须是存活玩家',
        };
      }
      state.witchHasPoison = false;
      state.tonightWitchPoisonTargetId = poisonTargetId;
    }

    state.witchActedTonight = true;
    this.clearTimer();
    this.resolveNightOutcomes();

    return {
      ok: true,
      messageZh: useAntidote
        ? '已使用解药救人'
        : poisonTargetId
          ? `已对「${this.memberNickname(poisonTargetId)}」使用毒药`
          : '本夜选择不使用药水',
    };
  }

  private resolveNightOutcomes(): void {
    const state = this.roundState;
    if (this.destroyed || !state || state.phase !== 'NIGHT') return;

    this.clearTimer();
    state.guardLastProtectedId = state.tonightGuardTargetId;

    const deaths = new Map<string, ClassicDeathCause>();
    const wolfTarget = state.tonightWolfTargetId;
    const guardTarget = state.tonightGuardTargetId;
    const witchSaved = state.tonightWitchSaved;
    const poisonTarget = state.tonightWitchPoisonTargetId;

    if (wolfTarget) {
      const guarded = guardTarget === wolfTarget;
      if (guarded && witchSaved) {
        deaths.set(wolfTarget, 'MILK_PIERCE');
      } else if (!guarded && !witchSaved) {
        deaths.set(wolfTarget, 'WOLF_KILL');
      }
    }

    if (poisonTarget) {
      deaths.set(poisonTarget, 'WITCH_POISON');
    }

    state.pendingNightDeaths = [...deaths.entries()].map(
      ([playerId, cause]) => ({ playerId, cause }),
    );
    state.nightStep = null;

    if (state.dayNumber === 1 && state.enableSheriff) {
      this.enterSheriffElection();
      return;
    }

    this.enterDawnAnnounce();
  }

  private enterSheriffElection(): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimer();
    const now = Date.now();
    const endsAt = now + this.timing.sheriffSignupDurationMs;

    state.phase = 'SHERIFF_ELECTION';
    state.sheriffStep = 'SIGNUP';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.sheriffSignupDecisions.clear();
    state.sheriffCandidateIds = [];
    state.sheriffVotes.clear();

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'SHERIFF_ELECTION',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.sheriffSignupDurationMs, () => {
      this.finishSheriffSignup();
    });
  }

  sheriffSignup(
    playerId: string,
    roundId: string,
    run: boolean,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, [
      'SHERIFF_ELECTION',
    ]);
    if (!check.ok) return check;
    const state = this.roundState!;
    if (state.sheriffStep !== 'SIGNUP') {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }

    state.sheriffSignupDecisions.set(playerId, run);
    state.sheriffCandidateIds = state.playerOrder.filter(
      (pid) => state.sheriffSignupDecisions.get(pid) === true,
    );

    const aliveCount = this.getAlivePlayers().length;
    if (state.sheriffSignupDecisions.size >= aliveCount) {
      this.clearTimer();
      this.finishSheriffSignup();
      return { ok: true, messageZh: run ? '已报名上警' : '已选择不上警' };
    }

    this.host.broadcastSnapshots();
    return { ok: true, messageZh: run ? '已报名上警' : '已选择不上警' };
  }

  private finishSheriffSignup(): void {
    const state = this.roundState;
    if (
      this.destroyed ||
      !state ||
      state.phase !== 'SHERIFF_ELECTION' ||
      state.sheriffStep !== 'SIGNUP'
    ) {
      return;
    }

    const candidates = state.playerOrder.filter(
      (pid) => state.sheriffSignupDecisions.get(pid) === true,
    );
    state.sheriffCandidateIds = candidates;
    const aliveIds = this.getAlivePlayers().map((p) => p.playerId);

    if (candidates.length === 0 || candidates.length >= aliveIds.length) {
      this.pushTimeline(
        state,
        candidates.length === 0
          ? '本局无人上警，警徽流失。'
          : '全员上警无人投票，警徽流失。',
      );
      state.sheriffStep = null;
      this.enterDawnAnnounce();
      return;
    }

    if (candidates.length === 1) {
      state.sheriffPlayerId = candidates[0]!;
      this.pushTimeline(
        state,
        `「${this.memberNickname(state.sheriffPlayerId)}」唯一上警，直接当选警长（投票权重 1.5 票）。`,
      );
      state.sheriffStep = null;
      this.enterDawnAnnounce();
      return;
    }

    const now = Date.now();
    const endsAt = now + this.timing.sheriffVoteDurationMs;
    state.sheriffStep = 'VOTE';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.sheriffVotes.clear();

    this.host.broadcastSnapshots();
    this.scheduleTimer(this.timing.sheriffVoteDurationMs, () => {
      this.finishSheriffVote();
    });
  }

  sheriffVote(
    playerId: string,
    roundId: string,
    candidatePlayerId: string | null,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, [
      'SHERIFF_ELECTION',
    ]);
    if (!check.ok) return check;
    const state = this.roundState!;
    if (state.sheriffStep !== 'VOTE') {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }
    if (state.sheriffCandidateIds.includes(playerId)) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '上警候选人不能参与警长投票',
      };
    }
    if (state.sheriffVotes.has(playerId)) {
      return {
        ok: false,
        code: 'VOTE_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.VOTE_ALREADY_SUBMITTED,
      };
    }
    if (
      candidatePlayerId !== null &&
      !state.sheriffCandidateIds.includes(candidatePlayerId)
    ) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '只能投票给已上警的候选人',
      };
    }

    state.sheriffVotes.set(playerId, candidatePlayerId);

    const eligibleVoters = this.getAlivePlayers().filter(
      (p) => !state.sheriffCandidateIds.includes(p.playerId),
    );
    if (state.sheriffVotes.size >= eligibleVoters.length) {
      this.clearTimer();
      this.finishSheriffVote();
      return { ok: true, messageZh: '警长投票完成' };
    }

    this.host.broadcastSnapshots();
    return { ok: true, messageZh: '已提交警长选票' };
  }

  private finishSheriffVote(): void {
    const state = this.roundState;
    if (
      this.destroyed ||
      !state ||
      state.phase !== 'SHERIFF_ELECTION' ||
      state.sheriffStep !== 'VOTE'
    ) {
      return;
    }

    const tally = new Map<string, number>();
    for (const target of state.sheriffVotes.values()) {
      if (target !== null) {
        tally.set(target, (tally.get(target) ?? 0) + 1);
      }
    }

    let maxVotes = 0;
    const winners: string[] = [];
    for (const [cid, count] of tally.entries()) {
      if (count > maxVotes) {
        maxVotes = count;
        winners.length = 0;
        winners.push(cid);
      } else if (count === maxVotes) {
        winners.push(cid);
      }
    }

    if (maxVotes > 0 && winners.length === 1) {
      state.sheriffPlayerId = winners[0]!;
      this.pushTimeline(
        state,
        `「${this.memberNickname(state.sheriffPlayerId)}」当选警长（得 ${maxVotes} 票，投票权重 1.5 票）。`,
      );
    } else {
      state.sheriffPlayerId = null;
      this.pushTimeline(state, '警长竞选平票或无人投票，警徽流失。');
    }

    state.sheriffStep = null;
    this.enterDawnAnnounce();
  }

  private enterDawnAnnounce(): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimer();
    const deadIds: string[] = [];
    state.pendingHunterIds.length = 0;
    state.pendingSheriffTransferFromId = null;

    for (const { playerId, cause } of state.pendingNightDeaths) {
      const p = state.players.get(playerId);
      if (!p || !p.alive) continue;
      p.alive = false;
      p.deathDay = state.dayNumber;
      p.deathCause = cause;
      deadIds.push(playerId);

      if (p.roleId === 'HUNTER' && cause !== 'WITCH_POISON') {
        state.pendingHunterIds.push(playerId);
      }
      if (state.sheriffPlayerId === playerId) {
        state.pendingSheriffTransferFromId = playerId;
      }
    }
    state.pendingNightDeaths = [];

    deadIds.sort(
      (a, b) =>
        (state.players.get(a)?.seatIndex ?? 0) -
        (state.players.get(b)?.seatIndex ?? 0),
    );
    state.dawnDeadPlayerIds = deadIds;

    const summary =
      deadIds.length === 0
        ? `第 ${state.dayNumber} 天天亮：昨夜是平安夜，无人出局。`
        : `第 ${state.dayNumber} 天天亮：昨夜出局的玩家是${deadIds.map((id) => `「${this.memberNickname(id)}」`).join('、')}。`;
    state.dawnSummaryZh = summary;
    this.pushTimeline(state, summary);

    const now = Date.now();
    const endsAt = now + this.timing.dawnDurationMs;
    state.phase = 'DAWN_ANNOUNCE';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.nextPhaseAfterInterrupts = 'DAY_DISCUSS';

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'DAWN_ANNOUNCE',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.dawnDurationMs, () => {
      this.processDeathInterruptsOrContinue();
    });
  }

  private processDeathInterruptsOrContinue(): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimer();

    const nextHunterId = state.pendingHunterIds.shift();
    if (nextHunterId) {
      const now = Date.now();
      const endsAt = now + this.timing.hunterShootDurationMs;
      state.phase = 'HUNTER_SHOOT';
      state.phaseStartedAt = now;
      state.phaseEndsAt = endsAt;
      state.pendingHunterIds.unshift(nextHunterId);

      this.host.syncMemberMediaPolicies();
      this.host.broadcastPublicPhaseChanged({
        roundId: state.roundId,
        phase: 'HUNTER_SHOOT',
        phaseStartedAt: now,
        phaseEndsAt: endsAt,
      });
      this.host.broadcastSnapshots();

      this.scheduleTimer(this.timing.hunterShootDurationMs, () => {
        if (this.roundState?.phase === 'HUNTER_SHOOT') {
          this.roundState.pendingHunterIds.shift();
          this.pushTimeline(
            this.roundState,
            `猎人「${this.memberNickname(nextHunterId)}」超时放弃开枪。`,
          );
          this.processDeathInterruptsOrContinue();
        }
      });
      return;
    }

    // P1-8：处理完猎人开枪后、进入警徽移交前先判定胜负；若胜负已定直接终局，避免无意义移交警徽
    const earlyWinCheck = this.evaluateWinCondition(state);
    if (earlyWinCheck) {
      state.pendingSheriffTransferFromId = null;
      this.enterGameOver(earlyWinCheck.winner, earlyWinCheck.reasonZh);
      return;
    }

    if (state.pendingSheriffTransferFromId) {
      const dyingSheriffId = state.pendingSheriffTransferFromId;
      const now = Date.now();
      const endsAt = now + this.timing.sheriffTransferDurationMs;
      state.phase = 'SHERIFF_TRANSFER';
      state.phaseStartedAt = now;
      state.phaseEndsAt = endsAt;

      this.host.syncMemberMediaPolicies();
      this.host.broadcastPublicPhaseChanged({
        roundId: state.roundId,
        phase: 'SHERIFF_TRANSFER',
        phaseStartedAt: now,
        phaseEndsAt: endsAt,
      });
      this.host.broadcastSnapshots();

      this.scheduleTimer(this.timing.sheriffTransferDurationMs, () => {
        if (this.roundState?.phase === 'SHERIFF_TRANSFER') {
          this.roundState.pendingSheriffTransferFromId = null;
          this.roundState.sheriffPlayerId = null;
          this.pushTimeline(
            this.roundState,
            `警长「${this.memberNickname(dyingSheriffId)}」超时未移交，警徽撕毁。`,
          );
          this.processDeathInterruptsOrContinue();
        }
      });
      return;
    }

    const winCheck = this.evaluateWinCondition(state);
    if (winCheck) {
      this.enterGameOver(winCheck.winner, winCheck.reasonZh);
      return;
    }

    if (state.nextPhaseAfterInterrupts === 'DAY_DISCUSS') {
      this.enterDayDiscuss();
    } else {
      this.enterNight(state.dayNumber + 1);
    }
  }

  hunterShoot(
    playerId: string,
    roundId: string,
    targetPlayerId: string | null,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'HUNTER_SHOOT') {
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
    const activeHunterId = state.pendingHunterIds[0];
    if (activeHunterId !== playerId) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '当前只有刚出局的猎人可以开枪',
      };
    }

    if (targetPlayerId !== null) {
      if (targetPlayerId === playerId) {
        return {
          ok: false,
          code: 'CANNOT_TARGET_SELF',
          messageZh: '猎人不能朝自己开枪',
        };
      }
      const target = state.players.get(targetPlayerId);
      if (!target || !target.alive) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '只能开枪带走一名存活玩家',
        };
      }

      target.alive = false;
      target.deathDay = state.dayNumber;
      target.deathCause = 'HUNTER_SHOT';
      if (state.sheriffPlayerId === targetPlayerId) {
        state.pendingSheriffTransferFromId = targetPlayerId;
      }
      this.pushTimeline(
        state,
        `猎人「${this.memberNickname(playerId)}」亮牌开枪，带走了「${this.memberNickname(targetPlayerId)}」！`,
      );
    } else {
      this.pushTimeline(
        state,
        `猎人「${this.memberNickname(playerId)}」选择压枪不开枪。`,
      );
    }

    state.pendingHunterIds.shift();
    this.clearTimer();
    this.host.syncMemberMediaPolicies();
    this.processDeathInterruptsOrContinue();

    return {
      ok: true,
      messageZh: targetPlayerId
        ? `已开枪带走「${this.memberNickname(targetPlayerId)}」`
        : '已放弃开枪',
    };
  }

  transferSheriff(
    playerId: string,
    roundId: string,
    targetPlayerId: string | null,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'SHERIFF_TRANSFER') {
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
    if (state.pendingSheriffTransferFromId !== playerId) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有刚出局的警长可以移交或撕毁警徽',
      };
    }

    if (targetPlayerId !== null) {
      const target = state.players.get(targetPlayerId);
      if (!target || !target.alive) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '警徽只能移交给存活玩家',
        };
      }
      state.sheriffPlayerId = targetPlayerId;
      this.pushTimeline(
        state,
        `原警长「${this.memberNickname(playerId)}」将警徽移交给了「${this.memberNickname(targetPlayerId)}」。`,
      );
    } else {
      state.sheriffPlayerId = null;
      this.pushTimeline(
        state,
        `原警长「${this.memberNickname(playerId)}」选择撕毁警徽，本局不再设有警长。`,
      );
    }

    state.pendingSheriffTransferFromId = null;
    this.clearTimer();
    this.processDeathInterruptsOrContinue();
    return {
      ok: true,
      messageZh: targetPlayerId
        ? `已将警徽移交给「${this.memberNickname(targetPlayerId)}」`
        : '已撕毁警徽',
    };
  }

  private enterDayDiscuss(): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimer();
    const now = Date.now();
    const endsAt = now + this.timing.dayDiscussDurationMs;
    state.phase = 'DAY_DISCUSS';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.readyToVotePlayerIds.clear();

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'DAY_DISCUSS',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.dayDiscussDurationMs, () => {
      this.enterDayVote();
    });
  }

  readyToVote(
    playerId: string,
    roundId: string,
    ready?: boolean,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, [
      'DAY_DISCUSS',
    ]);
    if (!check.ok) return check;
    const state = this.roundState!;

    const next = ready ?? !state.readyToVotePlayerIds.has(playerId);
    if (next) state.readyToVotePlayerIds.add(playerId);
    else state.readyToVotePlayerIds.delete(playerId);

    const aliveCount = this.getAlivePlayers().length;
    const threshold = Math.max(2, Math.floor(aliveCount / 2) + 1);
    if (state.readyToVotePlayerIds.size >= threshold) {
      this.clearTimer();
      this.enterDayVote();
      return { ok: true, messageZh: '多数存活玩家已就绪，进入公投放逐投票' };
    }

    this.host.broadcastSnapshots();
    return { ok: true, messageZh: next ? '已标记准备投票' : '已取消准备投票' };
  }

  private enterDayVote(): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimer();
    const now = Date.now();
    const endsAt = now + this.timing.dayVoteDurationMs;
    state.phase = 'DAY_VOTE';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.votes.clear();
    state.pkCandidateIds = [];

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'DAY_VOTE',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.dayVoteDurationMs, () => {
      this.finalizeDayOrPkVote(false);
    });
  }

  private enterPkVote(tiedCandidateIds: string[]): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    const eligibleVoters = this.getAlivePlayers().filter(
      (p) => !tiedCandidateIds.includes(p.playerId),
    );
    if (eligibleVoters.length === 0) {
      const msg = '全员平票无法 PK，本日平安无人出局，即将进入黑夜。';
      state.lastVoteSummaryZh = msg;
      this.pushTimeline(state, msg);
      this.enterVoteResultPause(() => this.enterNight(state.dayNumber + 1));
      return;
    }

    this.clearTimer();
    const now = Date.now();
    const endsAt = now + this.timing.pkVoteDurationMs;
    state.phase = 'PK_VOTE';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.votes.clear();
    state.pkCandidateIds = [...tiedCandidateIds];

    const pkNames = tiedCandidateIds
      .map((id) => `「${this.memberNickname(id)}」`)
      .join('、');
    const summary = `公投出现平票！${pkNames}进入 1 轮 PK 投票。`;
    state.lastVoteSummaryZh = summary;
    this.pushTimeline(state, summary);

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'PK_VOTE',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(this.timing.pkVoteDurationMs, () => {
      this.finalizeDayOrPkVote(true);
    });
  }

  submitVote(
    playerId: string,
    roundId: string,
    targetPlayerId: string | null,
  ): GamePluginCommandOutcome {
    const check = this.requireAlivePlayerInPhase(playerId, roundId, [
      'DAY_VOTE',
      'PK_VOTE',
    ]);
    if (!check.ok) return check;
    const state = this.roundState!;
    const isPk = state.phase === 'PK_VOTE';

    if (isPk && state.pkCandidateIds.includes(playerId)) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: 'PK 候选人本轮不能参与投票',
      };
    }

    if (state.votes.has(playerId)) {
      return {
        ok: false,
        code: 'VOTE_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.VOTE_ALREADY_SUBMITTED,
      };
    }

    if (targetPlayerId !== null) {
      if (targetPlayerId === playerId) {
        return {
          ok: false,
          code: 'CANNOT_VOTE_SELF',
          messageZh: ERROR_MESSAGES.CANNOT_VOTE_SELF,
        };
      }
      const target = state.players.get(targetPlayerId);
      if (!target || !target.alive) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '只能投票给存活玩家',
        };
      }
      if (isPk && !state.pkCandidateIds.includes(targetPlayerId)) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: 'PK 投票只能选择进入 PK 的平票候选人',
        };
      }
    }

    state.votes.set(playerId, targetPlayerId);

    const eligibleVoters = isPk
      ? this.getAlivePlayers().filter(
          (p) => !state.pkCandidateIds.includes(p.playerId),
        )
      : this.getAlivePlayers();

    if (state.votes.size >= eligibleVoters.length) {
      this.clearTimer();
      this.finalizeDayOrPkVote(isPk);
      return { ok: true, messageZh: '全员投票完成' };
    }

    this.host.broadcastSnapshots();
    return {
      ok: true,
      messageZh: targetPlayerId ? '已锁定放逐选票' : '已选择弃票',
    };
  }

  private finalizeDayOrPkVote(isPk: boolean): void {
    const state = this.roundState;
    if (
      this.destroyed ||
      !state ||
      (state.phase !== 'DAY_VOTE' && state.phase !== 'PK_VOTE')
    ) {
      return;
    }

    const weightedHalfVotes = new Map<string, number>();
    for (const [voterId, targetId] of state.votes.entries()) {
      if (targetId === null) continue;
      const weightX2 = state.sheriffPlayerId === voterId ? 3 : 2;
      weightedHalfVotes.set(
        targetId,
        (weightedHalfVotes.get(targetId) ?? 0) + weightX2,
      );
    }

    let maxHalf = 0;
    const topIds: string[] = [];
    for (const [tid, scoreX2] of weightedHalfVotes.entries()) {
      if (scoreX2 > maxHalf) {
        maxHalf = scoreX2;
        topIds.length = 0;
        topIds.push(tid);
      } else if (scoreX2 === maxHalf) {
        topIds.push(tid);
      }
    }

    if (maxHalf === 0) {
      const msg = `第 ${state.dayNumber} 天全员弃票，无人被放逐，即将进入黑夜。`;
      state.lastVoteSummaryZh = msg;
      this.pushTimeline(state, msg);
      this.enterVoteResultPause(() => this.enterNight(state.dayNumber + 1));
      return;
    }

    if (topIds.length > 1) {
      if (!isPk) {
        const pkNames = topIds.map((id) => `「${this.memberNickname(id)}」`).join('、');
        const tieMsg = `第 ${state.dayNumber} 天公投平票！${pkNames}并列最高票，即将进入 PK 投票。`;
        state.lastVoteSummaryZh = tieMsg;
        this.pushTimeline(state, tieMsg);
        this.enterVoteResultPause(() => this.enterPkVote(topIds));
        return;
      }
      const msg = `第 ${state.dayNumber} 天 PK 再次平票，本日无人出局，平安进入黑夜。`;
      state.lastVoteSummaryZh = msg;
      this.pushTimeline(state, msg);
      this.enterVoteResultPause(() => this.enterNight(state.dayNumber + 1));
      return;
    }

    const exiledId = topIds[0]!;
    const exiledPlayer = state.players.get(exiledId)!;
    exiledPlayer.alive = false;
    exiledPlayer.deathDay = state.dayNumber;
    exiledPlayer.deathCause = 'DAY_VOTE';

    const voteScoreDisplay = (maxHalf / 2).toFixed(maxHalf % 2 === 0 ? 0 : 1);
    const msg = `第 ${state.dayNumber} 天公投结果：「${this.memberNickname(exiledId)}」以 ${voteScoreDisplay} 票被放逐出局。`;
    state.lastVoteSummaryZh = msg;
    this.pushTimeline(state, msg);

    state.pendingHunterIds.length = 0;
    state.pendingSheriffTransferFromId = null;
    if (exiledPlayer.roleId === 'HUNTER') {
      state.pendingHunterIds.push(exiledId);
    }
    if (state.sheriffPlayerId === exiledId) {
      state.pendingSheriffTransferFromId = exiledId;
    }
    state.nextPhaseAfterInterrupts = 'NIGHT';

    this.host.syncMemberMediaPolicies();
    // 若放逐后已满足胜负条件且无猎人开枪中断，直接进入终局复盘；否则先公示结果再进入遗言环节
    if (state.pendingHunterIds.length === 0 && this.evaluateWinCondition(state) !== null) {
      this.processDeathInterruptsOrContinue();
      return;
    }
    this.enterVoteResultPause(() => this.enterLastWords(exiledId));
  }

  /** 公投放逐后的遗言环节：为被放逐者临时开放麦与公屏聊天发表遗言（其他亡灵仍保持禁言），可随时提前结束。 */
  private enterLastWords(exiledPlayerId: string): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    const duration = Math.max(0, this.timing.lastWordsDurationMs);
    if (duration === 0) {
      state.lastWordsPlayerId = null;
      this.processDeathInterruptsOrContinue();
      return;
    }

    this.clearTimer();
    const now = Date.now();
    const endsAt = now + duration;
    state.phase = 'LAST_WORDS';
    state.lastWordsPlayerId = exiledPlayerId;
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'LAST_WORDS',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(duration, () => {
      if (this.roundState?.phase === 'LAST_WORDS') {
        this.roundState.lastWordsPlayerId = null;
        this.host.syncMemberMediaPolicies();
        this.processDeathInterruptsOrContinue();
      }
    });
  }

  finishLastWords(playerId: string, roundId: string): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'LAST_WORDS') {
      return { ok: false, code: 'INVALID_PHASE', messageZh: ERROR_MESSAGES.INVALID_PHASE };
    }
    if (state.roundId !== roundId) {
      return { ok: false, code: 'STALE_ROUND', messageZh: ERROR_MESSAGES.STALE_ROUND };
    }
    if (state.lastWordsPlayerId !== playerId) {
      return { ok: false, code: 'NOT_ELIGIBLE_ACTOR', messageZh: '仅当前发表遗言的玩家可结束遗言' };
    }

    this.clearTimer();
    state.lastWordsPlayerId = null;
    this.host.syncMemberMediaPolicies();
    this.processDeathInterruptsOrContinue();
    return { ok: true, messageZh: '遗言发表完毕' };
  }

  /** 公投结算结果公示阶段（默认 5.5 秒），确保玩家看清放逐结果与票数再进入猎人开枪 / 警徽移交 / 下一夜。 */
  private enterVoteResultPause(onContinue: () => void): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimer();
    const now = Date.now();
    const duration = Math.max(0, this.timing.voteResultDurationMs);
    if (duration === 0) {
      onContinue();
      return;
    }
    const endsAt = now + duration;
    state.phase = 'VOTE_RESULT';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'VOTE_RESULT',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.scheduleTimer(duration, () => {
      if (this.roundState?.phase === 'VOTE_RESULT') {
        onContinue();
      }
    });
  }

  private evaluateWinCondition(
    state: ClassicRoundState,
  ): { readonly winner: ClassicWinner; readonly reasonZh: string } | null {
    const alive = this.getAlivePlayers();
    let aliveWolves = 0;
    let aliveGods = 0;
    let aliveVillagers = 0;

    for (const p of alive) {
      const cat = CLASSIC_ROLE_DICTIONARY[p.roleId].category;
      if (cat === 'WEREWOLF') aliveWolves += 1;
      else if (cat === 'GOD') aliveGods += 1;
      else aliveVillagers += 1;
    }

    if (aliveWolves === 0) {
      return {
        winner: 'GOOD',
        reasonZh: '好人阵营获胜！所有狼人已全部出局。',
      };
    }
    if (state.deckHasGods && aliveGods === 0) {
      return {
        winner: 'WEREWOLF',
        reasonZh: '狼人阵营获胜！所有神职玩家已全部出局（屠神达成）。',
      };
    }
    if (state.deckHasVillagers && aliveVillagers === 0) {
      return {
        winner: 'WEREWOLF',
        reasonZh: '狼人阵营获胜！所有平民玩家已全部出局（屠民达成）。',
      };
    }
    if (aliveWolves >= aliveGods + aliveVillagers) {
      return {
        winner: 'WEREWOLF',
        reasonZh: '狼人阵营获胜！存活狼人数已不少于存活好人数。',
      };
    }
    return null;
  }

  private enterGameOver(winner: ClassicWinner, winReasonZh: string): void {
    const state = this.roundState;
    if (this.destroyed || !state || state.phase === 'GAME_OVER') return;

    this.clearTimer();
    const now = Date.now();
    state.phase = 'GAME_OVER';
    state.nightStep = null;
    state.sheriffStep = null;
    state.phaseStartedAt = now;
    state.phaseEndsAt = null;
    state.gameOver = { winner, winReasonZh };
    this.pushTimeline(state, winReasonZh);

    this.host.syncMemberMediaPolicies();
    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'GAME_OVER',
      phaseStartedAt: now,
      phaseEndsAt: null,
    });
    this.host.broadcastSnapshots();
  }

  returnToLobby(roundId: string): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'GAME_OVER') {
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
    this.host.syncMemberMediaPolicies();
    this.host.broadcastSnapshots();
    return {
      ok: true,
      messageZh: '已返回准备大厅，可以开启新一局经典狼人杀',
      resetLobbyReadiness: true,
    };
  }

  projectSnapshot(forPlayerId: string): ClassicWerewolfSnapshot {
    const state = this.roundState;
    const members = this.host.getMembers();
    const memberById = new Map(members.map((m) => [m.playerId, m]));

    if (!state) {
      const lobbyPlayers: ClassicPlayerPublicView[] = members.map((m, idx) => ({
        playerId: m.playerId,
        nickname: m.nickname,
        seatIndex: idx,
        colorIndex: m.colorIndex,
        alive: true,
        isSheriff: false,
        deathDay: null,
      }));
      return {
        phase: 'LOBBY',
        roundId: null,
        dayNumber: 0,
        nightStep: null,
        sheriffStep: null,
        phaseStartedAt: null,
        phaseEndsAt: null,
        enableSheriff: this.enableSheriff,
        deck: [...this.deck],
        players: lobbyPlayers,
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
        myPlayerId: forPlayerId,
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
      };
    }

    const me = state.players.get(forPlayerId) ?? null;
    const myRole = me?.roleId ?? null;
    const isWolf = myRole === 'WEREWOLF';
    const isSeer = myRole === 'SEER';
    const isWitch = myRole === 'WITCH';
    const isGuard = myRole === 'GUARD';

    const players: ClassicPlayerPublicView[] = state.playerOrder.map((pid) => {
      const p = state.players.get(pid)!;
      const m = memberById.get(pid);
      return {
        playerId: pid,
        nickname: m?.nickname ?? '未知玩家',
        seatIndex: p.seatIndex,
        colorIndex: m?.colorIndex ?? p.seatIndex,
        alive: p.alive,
        isSheriff: state.sheriffPlayerId === pid,
        deathDay: p.deathDay,
      };
    });

    const wolfAllyIds = isWolf
      ? state.playerOrder.filter(
          (pid) =>
            pid !== forPlayerId && state.players.get(pid)?.roleId === 'WEREWOLF',
        )
      : [];

    const wolfKillVotes: Record<string, string | null> = {};
    // P2-2：仅存活狼人在夜晚可见实时刀口投票，已出局狼人不再获得死后新增暗信息
    if (isWolf && me?.alive === true && state.phase === 'NIGHT') {
      for (const [wid, target] of state.wolfKillVotes.entries()) {
        wolfKillVotes[wid] = target;
      }
    }

    let witchInfo: ClassicWitchPrivateView | null = null;
    if (isWitch) {
      const canSeeWolfTarget =
        state.phase === 'NIGHT' &&
        state.nightStep === 'WITCH' &&
        state.witchHasAntidote &&
        me?.alive === true;
      const seenTargetId = canSeeWolfTarget ? state.tonightWolfTargetId : null;
      witchInfo = {
        hasAntidote: state.witchHasAntidote,
        hasPoison: state.witchHasPoison,
        tonightWolfTargetId: seenTargetId,
        tonightWolfTargetNickname: seenTargetId
          ? this.memberNickname(seenTargetId)
          : null,
        actedTonight: state.witchActedTonight,
      };
    }

    const gameOver =
      state.phase === 'GAME_OVER' && state.gameOver
        ? {
            roundId: state.roundId,
            winner: state.gameOver.winner,
            winReasonZh: state.gameOver.winReasonZh,
            finalRoles: state.playerOrder.map(
              (pid): ClassicFinalRoleReveal => {
                const p = state.players.get(pid)!;
                return {
                  playerId: pid,
                  nickname: this.memberNickname(pid),
                  seatIndex: p.seatIndex,
                  roleId: p.roleId,
                  roleNameZh: CLASSIC_ROLE_DICTIONARY[p.roleId].nameZh,
                  alive: p.alive,
                  deathDay: p.deathDay,
                  deathCause: p.deathCause,
                };
              },
            ),
            timeline: [...state.publicTimeline],
          }
        : null;

    return {
      phase: state.phase,
      roundId: state.roundId,
      dayNumber: state.dayNumber,
      nightStep: state.nightStep,
      sheriffStep: state.sheriffStep,
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
      enableSheriff: state.enableSheriff,
      deck: [...state.deck],
      players,
      sheriffPlayerId: state.sheriffPlayerId,
      sheriffCandidateIds: [...state.sheriffCandidateIds],
      sheriffVotedPlayerIds: state.playerOrder.filter((pid) =>
        state.sheriffVotes.has(pid),
      ),
      dawnDeadPlayerIds: [...state.dawnDeadPlayerIds],
      dawnSummaryZh: state.dawnSummaryZh,
      activeHunterPlayerId:
        state.phase === 'HUNTER_SHOOT'
          ? (state.pendingHunterIds[0] ?? null)
          : null,
      activeSheriffTransferPlayerId:
        state.phase === 'SHERIFF_TRANSFER'
          ? state.pendingSheriffTransferFromId
          : null,
      lastWordsPlayerId:
        state.phase === 'LAST_WORDS' ? state.lastWordsPlayerId : null,
      readyToVotePlayerIds: state.playerOrder.filter((pid) =>
        state.readyToVotePlayerIds.has(pid),
      ),
      pkCandidateIds: [...state.pkCandidateIds],
      votedPlayerIds: state.playerOrder.filter((pid) => state.votes.has(pid)),
      lastVoteSummaryZh: state.lastVoteSummaryZh,
      publicTimeline: [...state.publicTimeline],
      myPlayerId: forPlayerId,
      myAlive: me?.alive ?? false,
      myRole,
      wolfAllyIds,
      wolfKillVotes,
      wolfChatMessages: isWolf ? [...state.wolfChatMessages] : [],
      seerChecks: isSeer ? [...state.seerChecks] : [],
      seerActedTonight: isSeer ? state.seerActedTonight : false,
      witchInfo,
      guardLastProtectedId: isGuard ? state.guardLastProtectedId : null,
      guardActedTonight: isGuard ? state.guardActedTonight : false,
      myVoteTargetId: state.votes.get(forPlayerId) ?? null,
      gameOver,
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimer();
  }

  private requireAlivePlayerInPhase(
    playerId: string,
    roundId: string,
    allowedPhases: readonly ClassicPhase[],
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || !allowedPhases.includes(state.phase)) {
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
    const p = state.players.get(playerId);
    if (!p) {
      return {
        ok: false,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      };
    }
    if (!p.alive) {
      return {
        ok: false,
        code: 'PLAYER_DEAD',
        messageZh: ERROR_MESSAGES.PLAYER_DEAD,
      };
    }
    return { ok: true };
  }

  private getAlivePlayers(): ClassicPlayerInternal[] {
    if (!this.roundState) return [];
    const list: ClassicPlayerInternal[] = [];
    for (const pid of this.roundState.playerOrder) {
      const p = this.roundState.players.get(pid);
      if (p?.alive) list.push(p);
    }
    return list;
  }

  private getAlivePlayersByRole(roleId: ClassicRoleId): ClassicPlayerInternal[] {
    return this.getAlivePlayers().filter((p) => p.roleId === roleId);
  }

  private pushTimeline(state: ClassicRoundState, summaryZh: string): void {
    state.publicTimeline.push({
      id: crypto.randomUUID(),
      dayNumber: state.dayNumber,
      phase: state.phase,
      summaryZh,
      at: Date.now(),
    });
  }

  private scheduleTimer(ms: number, fn: () => void): void {
    this.clearTimer();
    this.phaseTimer = setTimeout(() => {
      this.phaseTimer = null;
      try {
        fn();
      } catch {
        // 隔离定时回调异常，绝不拖垮主进程
      }
    }, ms);
  }

  private clearTimer(): void {
    if (this.phaseTimer !== null) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
  }

  private memberNickname(playerId: string): string {
    return (
      this.host.getMembers().find((m) => m.playerId === playerId)?.nickname ??
      '未知玩家'
    );
  }
}
