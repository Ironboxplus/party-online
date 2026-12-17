/**
 * 「阿瓦隆（Avalon）」5–10 人圆桌推理单房间权威状态机。
 *
 * 严格零泄露安全边界：
 * 1. 所有玩家视角均经由 projectSnapshot(forPlayerId) 独立裁剪，绝不下发他人真实身份；
 * 2. 梅林可见除莫德雷德外的红方、派西维尔按座位序可见梅林+莫甘娜两道同等标签人影、
 *    红方互认排除奥伯伦、奥伯伦与忠臣无额外视野；
 * 3. 组队表决未全员投毕前绝不暴露他人赞成/反对倾向；任务暗投全流程仅公开成功/失败总票数；
 * 4. 湖中仙女查验阵营仅写入查验者私有记录，公共区仅记录谁查验了谁与令牌移交；
 * 5. 仅在 GAME_OVER 结算阶段向全房公开所有角色身份；
 * 6. 每个进行中阶段均配防卡死超时自动推进（零秘密泄露且支持断线重连恢复）。
 */

import crypto from 'node:crypto';
import {
  AVALON_MAX_CONSECUTIVE_REJECTIONS,
  AVALON_MAX_PLAYERS,
  AVALON_MIN_PLAYERS,
  AVALON_QUEST_WIN_THRESHOLD,
  AVALON_RECOMMENDED_CONFIGS,
  AVALON_ROLE_DICTIONARY,
  AVALON_ROLE_IDS,
  DEFAULT_AVALON_CONFIG,
  ERROR_MESSAGES,
  avalonFailsRequired,
  avalonLadyActiveAfterQuest,
  avalonQuestTeamSize,
  avalonTwoFailsRequired,
  buildAvalonRolePool,
  createMediaPolicy,
  validateAvalonConfig,
  type AvalonAlignment,
  type AvalonConfigureGamePayload,
  type AvalonGameOverSummary,
  type AvalonKnownPlayerView,
  type AvalonLadyPrivateFinding,
  type AvalonLadyPublicRecord,
  type AvalonPhase,
  type AvalonPlayerPublicView,
  type AvalonQuestRecord,
  type AvalonRoleId,
  type AvalonRoomConfig,
  type AvalonSnapshot,
  type AvalonVoteRecord,
  type AvalonWinReason,
  type MediaPolicy,
} from '@online/shared';
import type {
  GamePluginCommandOutcome,
  GamePluginHost,
} from '../../platform/GamePlugin.js';

export interface AvalonTimingConfig {
  /** 队长提名出车车队倒计时（ms），<=0 表示不自动超时。 */
  readonly teamProposeDurationMs: number;
  /** 圆桌全员表决倒计时（ms），超时未投票者默认反对。 */
  readonly teamVoteDurationMs: number;
  /** 出车任务暗投倒计时（ms），超时未投票者默认成功（零阵营泄露）。 */
  readonly questVoteDurationMs: number;
  /** 任务暗投全员提交后的密封洗牌缓冲（ms），避免最后点击者立刻暴露（<=0 表示立即结算）。 */
  readonly questVoteRevealDelayMs: number;
  /** 湖中仙女查验倒计时（ms），超时跳过查验进入下一轮。 */
  readonly ladyCheckDurationMs: number;
  /** 刺客终局刺杀梅林倒计时（ms），超时视为刺杀落空蓝方胜。 */
  readonly assassinateDurationMs: number;
}

export const DEFAULT_AVALON_TIMING: AvalonTimingConfig = {
  teamProposeDurationMs: 180_000,
  teamVoteDurationMs: 75_000,
  questVoteDurationMs: 45_000,
  questVoteRevealDelayMs: 2_600,
  ladyCheckDurationMs: 60_000,
  assassinateDurationMs: 120_000,
};

export interface AvalonSessionOptions {
  readonly timing?: Partial<AvalonTimingConfig>;
  readonly rng?: () => number;
  /** 测试专用确定性身份分配钩子（返回长度为 playerCount 的角色数组）。 */
  readonly fixedRoleProvider?: (
    playerCount: number,
    config: AvalonRoomConfig,
  ) => readonly AvalonRoleId[] | undefined;
  /** 测试专用确定性首任队长座位索引。 */
  readonly fixedInitialLeaderIndex?: number;
}

interface AvalonPlayerState {
  readonly playerId: string;
  readonly initialNickname: string;
  readonly seatIndex: number;
  readonly role: AvalonRoleId;
}

interface AvalonRoundState {
  readonly roundId: string;
  readonly config: AvalonRoomConfig;
  readonly playerOrder: readonly string[];
  readonly players: Map<string, AvalonPlayerState>;
  /** 按规范角色词典顺序排序的本局身份池（绝不与座位顺序相关）。 */
  readonly rolePool: readonly AvalonRoleId[];
  readonly questTeamSizes: readonly number[];
  phase: AvalonPhase;
  phaseStartedAt: number | null;
  phaseEndsAt: number | null;
  currentQuestNumber: number;
  leaderIndex: number;
  rejectedCount: number;
  proposedTeam: string[];
  pendingTeamVotes: Map<string, boolean>;
  pendingQuestVotes: Map<string, boolean>;
  readonly questHistory: AvalonQuestRecord[];
  readonly voteHistory: AvalonVoteRecord[];
  ladyHolderPlayerId: string | null;
  /** 曾持有或已被湖中仙女查验的玩家 ID 列表（不可再被查验）。 */
  readonly ladyHistoryHolderIds: string[];
  readonly ladyHistory: AvalonLadyPublicRecord[];
  readonly ladyFindingsByInspector: Map<string, AvalonLadyPrivateFinding[]>;
  gameOver: AvalonGameOverSummary | null;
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

function alignmentLabelZh(alignment: AvalonAlignment): string {
  return alignment === 'good' ? '蓝方 · 亚瑟阵营' : '红方 · 莫德雷德阵营';
}

function canonicalRolePool(roles: readonly AvalonRoleId[]): AvalonRoleId[] {
  return [...roles].sort(
    (a, b) => AVALON_ROLE_IDS.indexOf(a) - AVALON_ROLE_IDS.indexOf(b),
  );
}

export class AvalonSession {
  private readonly host: GamePluginHost;
  private readonly timing: AvalonTimingConfig;
  private readonly rng: () => number;
  private readonly fixedRoleProvider?: AvalonSessionOptions['fixedRoleProvider'];
  private readonly fixedInitialLeaderIndex?: number;
  private readonly openMicPolicy: MediaPolicy;

  private lobbyConfig: AvalonRoomConfig = { ...DEFAULT_AVALON_CONFIG };
  private configCustomized = false;
  private roundState: AvalonRoundState | null = null;
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private questRevealTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(host: GamePluginHost, options: AvalonSessionOptions = {}) {
    this.host = host;
    this.timing = {
      ...DEFAULT_AVALON_TIMING,
      ...options.timing,
    };
    this.rng =
      options.rng ??
      (() => crypto.randomInt(0, 0x1_0000_0000) / 0x1_0000_0000);
    this.fixedRoleProvider = options.fixedRoleProvider;
    this.fixedInitialLeaderIndex = options.fixedInitialLeaderIndex;
    this.openMicPolicy = createMediaPolicy({
      canPublishAudio: true,
      canPublishVideo: false,
      canPublishScreen: false,
      canSubscribe: true,
      reason: 'OPEN_MIC',
    });
  }

  getPhase(): AvalonPhase {
    return this.roundState?.phase ?? 'LOBBY';
  }

  isRoundActive(): boolean {
    return this.roundState !== null && this.roundState.phase !== 'GAME_OVER';
  }

  getMediaPolicy(): MediaPolicy {
    return this.openMicPolicy;
  }

  onMemberJoined(): void {
    this.syncLobbyDefaultConfigIfUnset();
  }

  onMemberLeft(): void {
    this.syncLobbyDefaultConfigIfUnset();
    if (
      this.roundState === null &&
      this.configCustomized &&
      this.host.getMembers().length < 7 &&
      this.lobbyConfig.enableLadyOfLake
    ) {
      this.lobbyConfig = { ...this.lobbyConfig, enableLadyOfLake: false };
      this.host.broadcastSnapshots();
    }
  }

  private clearPhaseTimer(): void {
    if (this.phaseTimer !== null) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
    if (this.questRevealTimer !== null) {
      clearTimeout(this.questRevealTimer);
      this.questRevealTimer = null;
    }
  }

  private schedulePhaseTimer(
    state: AvalonRoundState,
    expectedPhase: AvalonPhase,
    durationMs: number,
    onTimeout: () => void,
  ): void {
    this.clearPhaseTimer();
    if (this.destroyed || durationMs <= 0) {
      state.phaseEndsAt = null;
      return;
    }
    const baseTime = state.phaseStartedAt ?? Date.now();
    state.phaseEndsAt = baseTime + durationMs;
    this.phaseTimer = setTimeout(() => {
      this.phaseTimer = null;
      if (
        this.destroyed ||
        this.roundState !== state ||
        state.phase !== expectedPhase
      ) {
        return;
      }
      onTimeout();
    }, durationMs);
  }

  private syncLobbyDefaultConfigIfUnset(): void {
    if (this.roundState !== null || this.configCustomized) return;
    const count = this.host.getMembers().length;
    const preset = AVALON_RECOMMENDED_CONFIGS[count];
    if (preset) {
      this.lobbyConfig = { ...preset };
    }
  }

  private memberNickname(playerId: string): string {
    const live = this.host
      .getMembers()
      .find((m) => m.playerId === playerId)?.nickname;
    if (live) return live;
    return this.roundState?.players.get(playerId)?.initialNickname ?? '未知骑士';
  }

  configureGame(
    input: AvalonConfigureGamePayload,
  ): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: '仅可在准备大厅修改阿瓦隆配置',
      };
    }

    const count = this.host.getMembers().length;
    if (input.useRecommendedPreset) {
      const preset = AVALON_RECOMMENDED_CONFIGS[count] ?? DEFAULT_AVALON_CONFIG;
      this.lobbyConfig = { ...preset };
      this.configCustomized = false;
      this.host.broadcastSnapshots();
      return { ok: true, messageZh: '已恢复当前人数的阿瓦隆官方推荐配置' };
    }

    const nested = input.config;
    const nextConfig: AvalonRoomConfig = {
      usePercivalMorgana:
        input.usePercivalMorgana ??
        nested?.usePercivalMorgana ??
        this.lobbyConfig.usePercivalMorgana,
      useMordred:
        input.useMordred ?? nested?.useMordred ?? this.lobbyConfig.useMordred,
      useOberon:
        input.useOberon ?? nested?.useOberon ?? this.lobbyConfig.useOberon,
      enableLadyOfLake:
        input.enableLadyOfLake ??
        nested?.enableLadyOfLake ??
        this.lobbyConfig.enableLadyOfLake,
    };

    if (count >= AVALON_MIN_PLAYERS && count <= AVALON_MAX_PLAYERS) {
      const check = validateAvalonConfig(count, nextConfig);
      const isRelaxingOnly =
        (!nextConfig.usePercivalMorgana || this.lobbyConfig.usePercivalMorgana) &&
        (!nextConfig.useMordred || this.lobbyConfig.useMordred) &&
        (!nextConfig.useOberon || this.lobbyConfig.useOberon) &&
        (!nextConfig.enableLadyOfLake || this.lobbyConfig.enableLadyOfLake);
      if (!check.valid && !isRelaxingOnly) {
        return {
          ok: false,
          code: 'INVALID_ROLE_CONFIG',
          messageZh: check.messageZh ?? ERROR_MESSAGES.INVALID_ROLE_CONFIG,
        };
      }
    }

    this.lobbyConfig = nextConfig;
    this.configCustomized = true;
    this.host.broadcastSnapshots();
    return { ok: true, messageZh: '已更新阿瓦隆角色配置' };
  }

  updateConfig(
    patch: Partial<AvalonRoomConfig>,
  ): GamePluginCommandOutcome {
    return this.configureGame(patch);
  }

  startRound(
    overrideConfig?: Partial<AvalonRoomConfig>,
  ): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'GAME_ALREADY_STARTED',
        messageZh: '当前阿瓦隆对局已在进行中',
      };
    }

    const members = this.host.getMembers();
    const count = members.length;
    if (count < AVALON_MIN_PLAYERS || count > AVALON_MAX_PLAYERS) {
      return {
        ok: false,
        code: 'INVALID_PLAYER_COUNT',
        messageZh: `阿瓦隆需要 ${AVALON_MIN_PLAYERS} 至 ${AVALON_MAX_PLAYERS} 名玩家，当前 ${count} 人`,
      };
    }

    this.syncLobbyDefaultConfigIfUnset();

    const effectiveConfig: AvalonRoomConfig = overrideConfig
      ? {
          usePercivalMorgana:
            overrideConfig.usePercivalMorgana ??
            this.lobbyConfig.usePercivalMorgana,
          useMordred: overrideConfig.useMordred ?? this.lobbyConfig.useMordred,
          useOberon: overrideConfig.useOberon ?? this.lobbyConfig.useOberon,
          enableLadyOfLake:
            overrideConfig.enableLadyOfLake ??
            this.lobbyConfig.enableLadyOfLake,
        }
      : { ...this.lobbyConfig };

    const validation = validateAvalonConfig(count, effectiveConfig);
    if (!validation.valid) {
      return {
        ok: false,
        code: 'INVALID_ROLE_CONFIG',
        messageZh: validation.messageZh ?? ERROR_MESSAGES.INVALID_ROLE_CONFIG,
      };
    }

    const fixedRoles = this.fixedRoleProvider?.(count, effectiveConfig);
    let assignedRoles: AvalonRoleId[];
    if (fixedRoles && fixedRoles.length === count) {
      assignedRoles = [...fixedRoles];
    } else {
      assignedRoles = shuffleWithRng(
        buildAvalonRolePool(count, effectiveConfig),
        this.rng,
      );
    }

    const playerOrder = members.map((m) => m.playerId);
    const players = new Map<string, AvalonPlayerState>();
    for (let i = 0; i < count; i++) {
      const member = members[i]!;
      players.set(member.playerId, {
        playerId: member.playerId,
        initialNickname: member.nickname,
        seatIndex: i,
        role: assignedRoles[i]!,
      });
    }

    const initialLeaderIndex =
      this.fixedInitialLeaderIndex !== undefined
        ? ((this.fixedInitialLeaderIndex % count) + count) % count
        : Math.floor(this.rng() * count);

    const initialLadyHolder = effectiveConfig.enableLadyOfLake
      ? playerOrder[(initialLeaderIndex - 1 + count) % count]!
      : null;

    const questTeamSizes = [1, 2, 3, 4, 5].map((q) =>
      avalonQuestTeamSize(count, q),
    );

    const roundId = crypto.randomUUID();
    const now = Date.now();
    this.lobbyConfig = effectiveConfig;
    const state: AvalonRoundState = {
      roundId,
      config: effectiveConfig,
      playerOrder,
      players,
      rolePool: canonicalRolePool(assignedRoles),
      questTeamSizes,
      phase: 'TEAM_PROPOSE',
      phaseStartedAt: now,
      phaseEndsAt: null,
      currentQuestNumber: 1,
      leaderIndex: initialLeaderIndex,
      rejectedCount: 0,
      proposedTeam: [],
      pendingTeamVotes: new Map(),
      pendingQuestVotes: new Map(),
      questHistory: [],
      voteHistory: [],
      ladyHolderPlayerId: initialLadyHolder,
      ladyHistoryHolderIds: initialLadyHolder ? [initialLadyHolder] : [],
      ladyHistory: [],
      ladyFindingsByInspector: new Map(),
      gameOver: null,
    };
    this.roundState = state;

    this.host.applyMediaPolicy({ ...this.openMicPolicy, updatedAt: now });
    this.enterTeamPropose(state, now);

    return { ok: true, messageZh: '阿瓦隆圆桌会议已开启，请队长提名任务车队' };
  }

  proposeTeam(
    playerId: string,
    roundId: string,
    teamPlayerIds: readonly string[],
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'TEAM_PROPOSE') {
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

    const leaderId = state.playerOrder[state.leaderIndex];
    if (playerId !== leaderId) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '当前只有本轮队长可以提名出车成员',
      };
    }

    const requiredSize = avalonQuestTeamSize(
      state.playerOrder.length,
      state.currentQuestNumber,
    );
    const uniqueTeam = [...new Set(teamPlayerIds)];
    if (uniqueTeam.length !== teamPlayerIds.length) {
      return {
        ok: false,
        code: 'TARGETS_MUST_BE_DISTINCT',
        messageZh: '出车车队成员不能重复选择',
      };
    }
    if (uniqueTeam.length !== requiredSize) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: `本轮任务需要选择恰好 ${requiredSize} 名圆桌成员`,
      };
    }

    for (const pid of uniqueTeam) {
      if (!state.players.has(pid)) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: '所选车队包含无效的房间成员',
        };
      }
    }

    this.enterTeamVote(state, uniqueTeam, Date.now());
    return { ok: true, messageZh: '车队提名已公布，请全员投票表决' };
  }

  voteTeam(
    playerId: string,
    roundId: string,
    approve: boolean,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'TEAM_VOTE') {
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
    if (!state.players.has(playerId)) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: ERROR_MESSAGES.NOT_ELIGIBLE_ACTOR,
      };
    }
    if (state.pendingTeamVotes.has(playerId)) {
      return {
        ok: false,
        code: 'VOTE_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.VOTE_ALREADY_SUBMITTED,
      };
    }

    state.pendingTeamVotes.set(playerId, approve);

    if (state.pendingTeamVotes.size < state.playerOrder.length) {
      this.host.broadcastSnapshots();
      return { ok: true, messageZh: approve ? '已投赞成票' : '已投反对票' };
    }

    const messageZh = this.finalizeTeamVote(state, Date.now());
    return { ok: true, messageZh };
  }

  voteQuest(
    playerId: string,
    roundId: string,
    success: boolean,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'QUEST_VOTE') {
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
    if (!state.proposedTeam.includes(playerId)) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '仅本轮出车成员可以执行任务投票',
      };
    }
    if (state.pendingQuestVotes.has(playerId)) {
      return {
        ok: false,
        code: 'VOTE_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.VOTE_ALREADY_SUBMITTED,
      };
    }

    const player = state.players.get(playerId)!;
    const alignment = AVALON_ROLE_DICTIONARY[player.role].alignment;
    if (alignment === 'good' && !success) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        messageZh: '蓝方骑士执行任务只能投出成功',
      };
    }

    state.pendingQuestVotes.set(playerId, success);

    if (state.pendingQuestVotes.size < state.proposedTeam.length) {
      this.host.broadcastSnapshots();
      return { ok: true, messageZh: '任务执行结果已密封提交' };
    }

    if (this.timing.questVoteRevealDelayMs <= 0) {
      const messageZh = this.finalizeQuestVote(state, Date.now());
      return { ok: true, messageZh };
    }

    // 统一密封洗牌缓冲（随机抖动），杜绝最后一名点击者瞬间弹出结果导致阵营暴露
    this.clearPhaseTimer();
    const revealDelayMs = Math.max(
      120,
      Math.round(this.timing.questVoteRevealDelayMs * (0.85 + this.rng() * 0.35)),
    );
    state.phaseEndsAt = Date.now() + revealDelayMs;
    this.questRevealTimer = setTimeout(() => {
      this.questRevealTimer = null;
      if (this.destroyed || this.roundState !== state || state.phase !== 'QUEST_VOTE') {
        return;
      }
      this.finalizeQuestVote(state, Date.now());
    }, revealDelayMs);
    this.host.broadcastSnapshots();
    return { ok: true, messageZh: '任务执行结果已密封提交，正在洗混任务牌...' };
  }

  ladyCheck(
    playerId: string,
    roundId: string,
    targetPlayerId: string,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'LADY_CHECK') {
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
    if (state.ladyHolderPlayerId !== playerId) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有当前持有湖中仙女令牌的玩家才能查验阵营',
      };
    }
    if (targetPlayerId === playerId) {
      return {
        ok: false,
        code: 'CANNOT_TARGET_SELF',
        messageZh: '湖中仙女不能查验自己',
      };
    }
    const target = state.players.get(targetPlayerId);
    if (!target) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '查验目标无效',
      };
    }
    if (state.ladyHistoryHolderIds.includes(targetPlayerId)) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '该玩家曾经持有或已被湖中仙女查验，请选择其他目标',
      };
    }

    const alignment = AVALON_ROLE_DICTIONARY[target.role].alignment;
    const finding: AvalonLadyPrivateFinding = {
      questNumber: state.currentQuestNumber,
      targetPlayerId,
      targetNickname: this.memberNickname(targetPlayerId),
      alignment,
      alignmentLabelZh: alignmentLabelZh(alignment),
    };
    const existing = state.ladyFindingsByInspector.get(playerId) ?? [];
    existing.push(finding);
    state.ladyFindingsByInspector.set(playerId, existing);

    state.ladyHistory.push({
      questNumber: state.currentQuestNumber,
      inspectorPlayerId: playerId,
      inspectorNickname: this.memberNickname(playerId),
      targetPlayerId,
      targetNickname: this.memberNickname(targetPlayerId),
    });
    state.ladyHistoryHolderIds.push(targetPlayerId);
    state.ladyHolderPlayerId = targetPlayerId;

    this.advanceToNextQuest(state, Date.now());
    return {
      ok: true,
      messageZh: `查验完成：「${finding.targetNickname}」属于${finding.alignmentLabelZh}（仅你可见）`,
    };
  }

  assassinate(
    playerId: string,
    roundId: string,
    targetPlayerId: string,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'ASSASSINATE') {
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

    const actor = state.players.get(playerId);
    if (!actor || actor.role !== 'ASSASSIN') {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有刺客可以执行终局刺杀',
      };
    }
    if (targetPlayerId === playerId) {
      return {
        ok: false,
        code: 'CANNOT_TARGET_SELF',
        messageZh: '刺客不能刺杀自己',
      };
    }
    const target = state.players.get(targetPlayerId);
    if (!target) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '刺杀目标无效',
      };
    }

    const targetNick = this.memberNickname(targetPlayerId);
    if (target.role === 'MERLIN') {
      this.finishGame(
        state,
        'evil',
        'ASSASSIN_HIT_MERLIN',
        `刺客精准命中梅林「${targetNick}」，红方反杀获胜！`,
        targetPlayerId,
      );
      return { ok: true, messageZh: '刺杀命中梅林，红方反杀获胜' };
    }

    const targetRoleName = AVALON_ROLE_DICTIONARY[target.role].nameZh;
    this.finishGame(
      state,
      'good',
      'ASSASSIN_MISSED',
      `刺客选择了「${targetNick}」（${targetRoleName}）未能命中梅林，蓝方守护圆桌获胜！`,
      targetPlayerId,
    );
    return { ok: true, messageZh: '刺杀落空，蓝方获胜' };
  }

  returnToLobby(roundId?: string): GamePluginCommandOutcome {
    if (!this.roundState || this.roundState.phase !== 'GAME_OVER') {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: '仅可在结算阶段返回准备大厅',
      };
    }
    if (roundId && this.roundState.roundId !== roundId) {
      return {
        ok: false,
        code: 'STALE_ROUND',
        messageZh: ERROR_MESSAGES.STALE_ROUND,
      };
    }

    this.clearPhaseTimer();
    const prevRoundId = this.roundState.roundId;
    this.roundState = null;
    this.syncLobbyDefaultConfigIfUnset();
    const now = Date.now();
    this.host.broadcastPublicPhaseChanged({
      roundId: prevRoundId,
      phase: 'LOBBY',
      phaseStartedAt: now,
      phaseEndsAt: null,
    });
    this.host.broadcastSnapshots();
    return {
      ok: true,
      messageZh: '已返回准备大厅，可重新配置开启下一局',
      resetLobbyReadiness: true,
    };
  }

  private enterTeamPropose(state: AvalonRoundState, now: number): void {
    state.proposedTeam = [];
    state.pendingTeamVotes.clear();
    state.pendingQuestVotes.clear();
    state.phase = 'TEAM_PROPOSE';
    state.phaseStartedAt = now;

    this.schedulePhaseTimer(
      state,
      'TEAM_PROPOSE',
      this.timing.teamProposeDurationMs,
      () => this.handleTeamProposeTimeout(state),
    );

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'TEAM_PROPOSE',
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
    });
    this.host.broadcastSnapshots();
  }

  private handleTeamProposeTimeout(state: AvalonRoundState): void {
    const requiredSize = avalonQuestTeamSize(
      state.playerOrder.length,
      state.currentQuestNumber,
    );
    const connectedIds = new Set(
      this.host
        .getMembers()
        .filter((m) => m.isConnected)
        .map((m) => m.playerId),
    );

    // 仅基于公开座位顺序与在线状态自动补选车队，绝不引入任何角色信息
    const orderedFromLeader: string[] = [];
    const total = state.playerOrder.length;
    for (let offset = 0; offset < total; offset++) {
      orderedFromLeader.push(
        state.playerOrder[(state.leaderIndex + offset) % total]!,
      );
    }

    const picked: string[] = [];
    for (const pid of orderedFromLeader) {
      if (picked.length >= requiredSize) break;
      if (connectedIds.has(pid)) picked.push(pid);
    }
    for (const pid of orderedFromLeader) {
      if (picked.length >= requiredSize) break;
      if (!picked.includes(pid)) picked.push(pid);
    }

    this.enterTeamVote(state, picked, Date.now());
  }

  private enterTeamVote(
    state: AvalonRoundState,
    teamPlayerIds: string[],
    now: number,
  ): void {
    state.proposedTeam = [...teamPlayerIds];
    state.pendingTeamVotes.clear();
    state.phase = 'TEAM_VOTE';
    state.phaseStartedAt = now;

    this.schedulePhaseTimer(
      state,
      'TEAM_VOTE',
      this.timing.teamVoteDurationMs,
      () => this.handleTeamVoteTimeout(state),
    );

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'TEAM_VOTE',
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
    });
    this.host.broadcastSnapshots();
  }

  private handleTeamVoteTimeout(state: AvalonRoundState): void {
    // 超时未表决的成员默认视为反对，防止断线卡死且零泄露
    for (const pid of state.playerOrder) {
      if (!state.pendingTeamVotes.has(pid)) {
        state.pendingTeamVotes.set(pid, false);
      }
    }
    this.finalizeTeamVote(state, Date.now());
  }

  private finalizeTeamVote(state: AvalonRoundState, now: number): string {
    this.clearPhaseTimer();

    // 全员表决完毕：严格过半（approveCount > floor(N/2)）通过，平票视为否决
    let approveCount = 0;
    let rejectCount = 0;
    const votesRecord: Record<string, boolean> = {};
    for (const pid of state.playerOrder) {
      const v = state.pendingTeamVotes.get(pid) === true;
      votesRecord[pid] = v;
      if (v) approveCount += 1;
      else rejectCount += 1;
    }

    const approved = approveCount > Math.floor(state.playerOrder.length / 2);
    const leaderId = state.playerOrder[state.leaderIndex]!;
    state.voteHistory.push({
      questNumber: state.currentQuestNumber,
      attemptNumber: state.rejectedCount + 1,
      leaderPlayerId: leaderId,
      leaderNickname: this.memberNickname(leaderId),
      teamPlayerIds: [...state.proposedTeam],
      votes: votesRecord,
      approveCount,
      rejectCount,
      approved,
    });
    state.pendingTeamVotes.clear();

    if (approved) {
      state.rejectedCount = 0;
      this.enterQuestVote(state, now);
      return '组队表决通过，车队出发执行任务';
    }

    state.rejectedCount += 1;
    if (state.rejectedCount >= AVALON_MAX_CONSECUTIVE_REJECTIONS) {
      this.finishGame(
        state,
        'evil',
        'FIVE_REJECTIONS',
        '连续 5 次圆桌组队遭到否决，局势陷入混乱，红方直接获胜！',
        null,
      );
      return '连续 5 次否决，红方获胜';
    }

    state.leaderIndex = (state.leaderIndex + 1) % state.playerOrder.length;
    this.enterTeamPropose(state, now);
    return '组队遭到否决，队长顺延至下一位圆桌成员';
  }

  private enterQuestVote(state: AvalonRoundState, now: number): void {
    state.pendingQuestVotes.clear();
    state.phase = 'QUEST_VOTE';
    state.phaseStartedAt = now;

    this.schedulePhaseTimer(
      state,
      'QUEST_VOTE',
      this.timing.questVoteDurationMs,
      () => this.handleQuestVoteTimeout(state),
    );

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'QUEST_VOTE',
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
    });
    this.host.broadcastSnapshots();
  }

  private handleQuestVoteTimeout(state: AvalonRoundState): void {
    // 蓝方和红方均可合法投「成功」，超时未投票者统一默认投成功，绝不泄露阵营
    for (const pid of state.proposedTeam) {
      if (!state.pendingQuestVotes.has(pid)) {
        state.pendingQuestVotes.set(pid, true);
      }
    }
    this.finalizeQuestVote(state, Date.now());
  }

  private finalizeQuestVote(state: AvalonRoundState, now: number): string {
    this.clearPhaseTimer();

    let successCount = 0;
    let failCount = 0;
    for (const pid of state.proposedTeam) {
      if (state.pendingQuestVotes.get(pid) === true) successCount += 1;
      else failCount += 1;
    }

    const failsRequired = avalonFailsRequired(
      state.playerOrder.length,
      state.currentQuestNumber,
    );
    const twoFails = failsRequired >= 2;
    const outcome: 'success' | 'fail' =
      failCount >= failsRequired ? 'fail' : 'success';

    const leaderId = state.playerOrder[state.leaderIndex]!;
    state.questHistory.push({
      questNumber: state.currentQuestNumber,
      teamSize: state.proposedTeam.length,
      leaderPlayerId: leaderId,
      teamPlayerIds: [...state.proposedTeam],
      successCount,
      failCount,
      outcome,
      twoFailsRequired: twoFails,
    });

    state.pendingQuestVotes.clear();

    const goodWins = state.questHistory.filter(
      (q) => q.outcome === 'success',
    ).length;
    const evilWins = state.questHistory.filter(
      (q) => q.outcome === 'fail',
    ).length;

    if (evilWins >= AVALON_QUEST_WIN_THRESHOLD) {
      this.finishGame(
        state,
        'evil',
        'THREE_QUESTS_EVIL',
        '红方成功破坏 3 轮任务，莫德雷德阵营获胜！',
        null,
      );
      return '任务结算完成，红方率先破坏 3 轮任务获胜';
    }

    if (goodWins >= AVALON_QUEST_WIN_THRESHOLD) {
      const hasAssassin = [...state.players.values()].some(
        (p) => p.role === 'ASSASSIN',
      );
      if (!hasAssassin) {
        this.finishGame(
          state,
          'good',
          'ASSASSIN_MISSED',
          '蓝方率先完成 3 轮任务，守护圆桌获胜！',
          null,
        );
        return '蓝方率先完成 3 轮任务获胜';
      }
      this.enterAssassinate(state, now);
      return '蓝方已完成 3 轮任务，进入刺客终局刺杀梅林阶段';
    }

    if (
      avalonLadyActiveAfterQuest(
        state.playerOrder.length,
        state.currentQuestNumber,
        state.config,
      ) &&
      state.ladyHolderPlayerId !== null &&
      this.hasEligibleLadyTarget(state)
    ) {
      this.enterLadyCheck(state, now);
      return '任务结算完成，请湖中仙女持有者选择查验目标';
    }

    this.advanceToNextQuest(state, now);
    return '任务结算完成，进入下一轮队长组队';
  }

  private enterLadyCheck(state: AvalonRoundState, now: number): void {
    state.phase = 'LADY_CHECK';
    state.phaseStartedAt = now;

    this.schedulePhaseTimer(
      state,
      'LADY_CHECK',
      this.timing.ladyCheckDurationMs,
      () => {
        this.advanceToNextQuest(state, Date.now());
      },
    );

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'LADY_CHECK',
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
    });
    this.host.broadcastSnapshots();
  }

  private enterAssassinate(state: AvalonRoundState, now: number): void {
    state.phase = 'ASSASSINATE';
    state.phaseStartedAt = now;

    this.schedulePhaseTimer(
      state,
      'ASSASSINATE',
      this.timing.assassinateDurationMs,
      () => {
        this.finishGame(
          state,
          'good',
          'ASSASSIN_MISSED',
          '刺客超时未作出刺杀决定，梅林成功隐匿，蓝方守护圆桌获胜！',
          null,
        );
      },
    );

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'ASSASSINATE',
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
    });
    this.host.broadcastSnapshots();
  }

  private hasEligibleLadyTarget(state: AvalonRoundState): boolean {
    return state.playerOrder.some(
      (pid) =>
        pid !== state.ladyHolderPlayerId &&
        !state.ladyHistoryHolderIds.includes(pid),
    );
  }

  private advanceToNextQuest(state: AvalonRoundState, now: number): void {
    state.currentQuestNumber += 1;
    state.leaderIndex = (state.leaderIndex + 1) % state.playerOrder.length;
    state.rejectedCount = 0;
    this.enterTeamPropose(state, now);
  }

  private finishGame(
    state: AvalonRoundState,
    winner: AvalonAlignment,
    winReason: AvalonWinReason,
    summaryZh: string,
    assassinTargetPlayerId: string | null,
  ): void {
    this.clearPhaseTimer();

    const revealedRoles: Record<string, AvalonRoleId> = {};
    let assassinPlayerId: string | null = null;
    for (const pid of state.playerOrder) {
      const p = state.players.get(pid)!;
      revealedRoles[pid] = p.role;
      if (p.role === 'ASSASSIN') {
        assassinPlayerId = pid;
      }
    }

    const now = Date.now();
    state.phase = 'GAME_OVER';
    state.phaseStartedAt = now;
    state.phaseEndsAt = null;
    state.gameOver = {
      winner,
      winnerLabelZh: alignmentLabelZh(winner),
      winReason,
      summaryZh,
      assassinPlayerId,
      assassinTargetPlayerId,
      revealedRoles,
    };

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'GAME_OVER',
      phaseStartedAt: now,
      phaseEndsAt: null,
    });
    this.host.broadcastSnapshots();
  }

  private computeKnownPlayers(
    state: AvalonRoundState,
    viewerId: string,
    viewerRole: AvalonRoleId,
  ): AvalonKnownPlayerView[] {
    const result: AvalonKnownPlayerView[] = [];
    // 严格按座位顺序遍历，避免派西维尔视野按角色排序泄露谁是梅林/莫甘娜
    for (const pid of state.playerOrder) {
      if (pid === viewerId) continue;
      const other = state.players.get(pid);
      if (!other) continue;
      const otherAlign = AVALON_ROLE_DICTIONARY[other.role].alignment;

      if (viewerRole === 'MERLIN') {
        if (otherAlign === 'evil' && other.role !== 'MORDRED') {
          result.push({
            playerId: pid,
            nickname: this.memberNickname(pid),
            seatIndex: other.seatIndex,
            relation: 'evil',
            labelZh: '红方潜伏者',
          });
        }
      } else if (viewerRole === 'PERCIVAL') {
        if (other.role === 'MERLIN' || other.role === 'MORGANA') {
          result.push({
            playerId: pid,
            nickname: this.memberNickname(pid),
            seatIndex: other.seatIndex,
            relation: 'merlin_or_morgana',
            labelZh: '梅林 / 莫甘娜人影',
          });
        }
      } else if (
        viewerRole === 'ASSASSIN' ||
        viewerRole === 'MORGANA' ||
        viewerRole === 'MORDRED' ||
        viewerRole === 'MINION'
      ) {
        if (otherAlign === 'evil' && other.role !== 'OBERON') {
          result.push({
            playerId: pid,
            nickname: this.memberNickname(pid),
            seatIndex: other.seatIndex,
            relation: 'evil',
            labelZh: '红方同伴',
          });
        }
      }
    }
    return result;
  }

  projectSnapshot(forPlayerId: string): AvalonSnapshot {
    const members = this.host.getMembers();
    const memberById = new Map(members.map((m) => [m.playerId, m]));
    const state = this.roundState;

    if (!state) {
      const count = members.length;
      const validation = validateAvalonConfig(count, this.lobbyConfig);
      const plannedRoles: AvalonRoleId[] =
        count >= AVALON_MIN_PLAYERS &&
        count <= AVALON_MAX_PLAYERS &&
        validation.valid
          ? canonicalRolePool(buildAvalonRolePool(count, this.lobbyConfig))
          : [];
      const questTeamSizes =
        count >= AVALON_MIN_PLAYERS && count <= AVALON_MAX_PLAYERS
          ? [1, 2, 3, 4, 5].map((q) => avalonQuestTeamSize(count, q))
          : [2, 3, 2, 3, 3];

      const players: AvalonPlayerPublicView[] = members.map((m, idx) => ({
        playerId: m.playerId,
        nickname: m.nickname,
        seatIndex: idx,
        colorIndex: m.colorIndex,
        isConnected: m.isConnected,
        isLeader: false,
        isOnProposedTeam: false,
        isLadyHolder: false,
        hasHeldLady: false,
        hasBeenLadyChecked: false,
      }));

      return {
        phase: 'LOBBY',
        roundId: null,
        phaseStartedAt: null,
        phaseEndsAt: null,
        config: { ...this.lobbyConfig },
        plannedRoles,
        players,
        currentQuestNumber: 1,
        teamSizeRequired: questTeamSizes[0] ?? 2,
        twoFailsRequired: false,
        questTeamSizes,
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
      };
    }

    const leaderPlayerId = state.playerOrder[state.leaderIndex] ?? null;
    const me = state.players.get(forPlayerId);
    const myRole = me?.role ?? null;
    const myAlignment = myRole ? AVALON_ROLE_DICTIONARY[myRole].alignment : null;
    const ladyCheckedSet = new Set(state.ladyHistory.map((l) => l.targetPlayerId));

    const players: AvalonPlayerPublicView[] = state.playerOrder.map((pid) => {
      const p = state.players.get(pid)!;
      const m = memberById.get(pid);
      return {
        playerId: pid,
        nickname: m?.nickname ?? p.initialNickname,
        seatIndex: p.seatIndex,
        colorIndex: m?.colorIndex ?? p.seatIndex,
        isConnected: m?.isConnected ?? false,
        isLeader: pid === leaderPlayerId,
        isOnProposedTeam: state.proposedTeam.includes(pid),
        isLadyHolder: state.ladyHolderPlayerId === pid,
        hasHeldLady: state.ladyHistoryHolderIds.includes(pid),
        hasBeenLadyChecked: ladyCheckedSet.has(pid),
      };
    });

    const teamVoteSubmittedIds =
      state.phase === 'TEAM_VOTE'
        ? state.playerOrder.filter((pid) => state.pendingTeamVotes.has(pid))
        : [];
    // 任务暗投阶段严格匿名化他人提交进度（仅保留本人 ID + 匿名占位符），防止通过“谁最后提交”反推谁投了破坏
    let questVoteSubmittedIds: string[] = [];
    if (state.phase === 'QUEST_VOTE') {
      const submittedCount = state.proposedTeam.filter((pid) =>
        state.pendingQuestVotes.has(pid),
      ).length;
      const selfSubmitted = state.pendingQuestVotes.has(forPlayerId);
      const othersCount = selfSubmitted
        ? Math.max(0, submittedCount - 1)
        : submittedCount;
      questVoteSubmittedIds = selfSubmitted ? [forPlayerId] : [];
      for (let i = 0; i < othersCount; i += 1) {
        questVoteSubmittedIds.push(`sealed:${i + 1}`);
      }
    }

    const goodWins = state.questHistory.filter(
      (q) => q.outcome === 'success',
    ).length;
    const evilWins = state.questHistory.filter(
      (q) => q.outcome === 'fail',
    ).length;

    const canIMakeDecision =
      (state.phase === 'TEAM_PROPOSE' && leaderPlayerId === forPlayerId) ||
      (state.phase === 'TEAM_VOTE' &&
        state.players.has(forPlayerId) &&
        !state.pendingTeamVotes.has(forPlayerId)) ||
      (state.phase === 'QUEST_VOTE' &&
        state.proposedTeam.includes(forPlayerId) &&
        !state.pendingQuestVotes.has(forPlayerId)) ||
      (state.phase === 'LADY_CHECK' &&
        state.ladyHolderPlayerId === forPlayerId) ||
      (state.phase === 'ASSASSINATE' && myRole === 'ASSASSIN');

    return {
      phase: state.phase,
      roundId: state.roundId,
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
      config: { ...state.config },
      plannedRoles: [...state.rolePool],
      players,
      currentQuestNumber: state.currentQuestNumber,
      teamSizeRequired:
        state.phase === 'GAME_OVER'
          ? 0
          : avalonQuestTeamSize(
              state.playerOrder.length,
              state.currentQuestNumber,
            ),
      twoFailsRequired: avalonTwoFailsRequired(
        state.playerOrder.length,
        state.currentQuestNumber,
      ),
      questTeamSizes: [...state.questTeamSizes],
      leaderPlayerId,
      rejectedCount: state.rejectedCount,
      proposedTeam: [...state.proposedTeam],
      teamVoteSubmittedIds,
      myTeamVote:
        state.phase === 'TEAM_VOTE'
          ? (state.pendingTeamVotes.get(forPlayerId) ?? null)
          : null,
      questVoteSubmittedIds,
      myQuestVote:
        state.phase === 'QUEST_VOTE'
          ? (state.pendingQuestVotes.get(forPlayerId) ?? null)
          : null,
      questHistory: state.questHistory.map((q) => ({
        ...q,
        teamPlayerIds: [...q.teamPlayerIds],
      })),
      voteHistory: state.voteHistory.map((v) => ({
        ...v,
        teamPlayerIds: [...v.teamPlayerIds],
        votes: { ...v.votes },
      })),
      ladyHolderPlayerId: state.ladyHolderPlayerId,
      ladyHistory: state.ladyHistory.map((l) => ({ ...l })),
      ladyCheckedPlayerIds: state.ladyHistory.map((l) => l.targetPlayerId),
      ladyIneligiblePlayerIds: [...state.ladyHistoryHolderIds],
      goodWins,
      evilWins,
      myRole,
      myAlignment,
      knownPlayers:
        myRole !== null
          ? this.computeKnownPlayers(state, forPlayerId, myRole)
          : [],
      myLadyFindings: (
        state.ladyFindingsByInspector.get(forPlayerId) ?? []
      ).map((f) => ({ ...f })),
      canIMakeDecision,
      gameOver: state.gameOver
        ? {
            ...state.gameOver,
            revealedRoles: { ...state.gameOver.revealedRoles },
          }
        : null,
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.clearPhaseTimer();
    this.roundState = null;
  }
}
