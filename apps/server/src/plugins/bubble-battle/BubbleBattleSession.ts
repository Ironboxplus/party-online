/**
 * 「火拼泡泡龙（Bubble Battle）」单房间权威对局状态机（2–4 人实时特效对战）。
 *
 * 核心保障：
 * 1. 全员同种子公平开局：共享确定性 PRNG 生成一致初始盘面与一致节奏的特殊泡泡掉落；
 * 2. 服务端使用 `@online/shared` 同一套纯函数物理引擎（`resolveBubbleShot` / `applyGarbageRows`）
 *    权威结算每一次发射，杜绝外挂与前后端轨迹漂移；
 * 3. 防脚本发射冷却（正常 280ms，被冰冻泡泡击中后 6 秒内延长至 1100ms）；
 * 4. 经典攻防抵消反击：收到的攻击顶行先进入 `pendingGarbage` 预警队列，发射 2 次（休闲模式 3 次）
 *    未抵消即压入盘面；期间若自身触发消除可优先抵消待落攻击行，余量反打对手；
 * 5. 高频 `update_aim` 与单发 `bubble_shot_fx` / `bubble_pressure_wave` 走轻量 `plugin_event` 实时广播；
 * 6. 渐速自然压顶定时器防僵局，`destroy()` 彻底释放全部定时器与句柄。
 */

import crypto from 'node:crypto';
import {
  BUBBLE_BATTLE_GAME_ID,
  BUBBLE_BATTLE_META,
  BUBBLE_DIFFICULTY_CONFIGS,
  BUBBLE_FREEZE_DURATION_MS,
  BUBBLE_FROZEN_FIRE_COOLDOWN_MS,
  BUBBLE_MAX_PENDING_GARBAGE,
  BUBBLE_NORMAL_FIRE_COOLDOWN_MS,
  ERROR_MESSAGES,
  applyGarbageRows,
  clampBubbleAimAngle,
  cloneBubbleGrid,
  createEmptyBubbleGrid,
  createInitialBubbleGrid,
  createMediaPolicy,
  createSeededRng,
  drawNextBubble,
  getActiveBubbleColors,
  resolveBubbleShot,
  type BubbleBattleDifficulty,
  type BubbleBattlePhase,
  type BubbleBattlePlayerView,
  type BubbleBattleRankingEntry,
  type BubbleBattleSnapshot,
  type BubbleDifficultyConfig,
  type BubbleGrid,
  type BubbleKind,
  type MediaPolicy,
} from '@online/shared';
import type {
  GamePluginCommandOutcome,
  GamePluginHost,
} from '../../platform/GamePlugin.js';

export interface BubbleBattleSessionOptions {
  readonly defaultDifficulty?: BubbleBattleDifficulty;
  readonly fireCooldownMs?: number;
  readonly frozenFireCooldownMs?: number;
  readonly swapCooldownMs?: number;
  readonly aimThrottleMs?: number;
  readonly freezeDurationMs?: number;
  /** 覆盖自然压顶初始周期（ms）；传 0 关闭自然压顶（测试确定性对局用）。 */
  readonly pressureIntervalMs?: number;
  readonly minPressureIntervalMs?: number;
  readonly seedProvider?: () => number;
  readonly now?: () => number;
  /** 测试注入：按顺序覆盖每位玩家的发泡队列，耗尽后平滑回退至确定性随机队列。 */
  readonly forcedBubbleQueueProvider?: () => readonly BubbleKind[] | undefined;
  /** 测试注入：覆盖所有玩家的开局盘面（所有玩家获得各自深拷贝）。 */
  readonly fixedInitialGridProvider?: () => BubbleGrid | undefined;
}

interface PlayerRoundState {
  readonly playerId: string;
  readonly seatIndex: number;
  nickname: string;
  colorIndex: number;
  alive: boolean;
  eliminatedAt: number | null;
  eliminationOrder: number;
  score: number;
  combo: number;
  maxCombo: number;
  poppedTotal: number;
  droppedTotal: number;
  pendingGarbage: number;
  pendingGarbageCountdown: number;
  frozenUntil: number;
  lastFiredAt: number | null;
  lastSwappedAt: number | null;
  lastAimBroadcastAt: number | null;
  aimAngleRad: number;
  currentBubble: BubbleKind;
  nextBubble: BubbleKind;
  drawIndex: number;
  attackCursor: number;
  forcedQueue: BubbleKind[];
  grid: BubbleGrid;
}

interface BubbleBattleRoundState {
  readonly roundId: string;
  readonly roundSeed: number;
  readonly difficulty: BubbleBattleDifficulty;
  readonly diffConfig: BubbleDifficultyConfig;
  phase: Exclude<BubbleBattlePhase, 'LOBBY'>;
  readonly startedAt: number;
  endedAt: number | null;
  nextPressureAt: number | null;
  pressureLevel: number;
  currentPressureIntervalMs: number;
  garbageSeedSeq: number;
  eliminationSeq: number;
  readonly playerOrder: readonly string[];
  readonly players: Map<string, PlayerRoundState>;
  winnerPlayerId: string | null;
  rankings: BubbleBattleRankingEntry[];
}

export class BubbleBattleSession {
  private readonly host: GamePluginHost;
  private readonly fireCooldownMs: number;
  private readonly frozenFireCooldownMs: number;
  private readonly swapCooldownMs: number;
  private readonly aimThrottleMs: number;
  private readonly freezeDurationMs: number;
  private readonly pressureIntervalOverrideMs: number | undefined;
  private readonly minPressureIntervalOverrideMs: number | undefined;
  private readonly seedProvider: () => number;
  private readonly now: () => number;
  private readonly forcedBubbleQueueProvider?: () =>
    | readonly BubbleKind[]
    | undefined;
  private readonly fixedInitialGridProvider?: () => BubbleGrid | undefined;

  private difficulty: BubbleBattleDifficulty;
  private roundState: BubbleBattleRoundState | null = null;
  private pressureTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly mediaPolicy: MediaPolicy;
  private destroyed = false;

  constructor(
    host: GamePluginHost,
    options: BubbleBattleSessionOptions = {},
  ) {
    this.host = host;
    this.difficulty = options.defaultDifficulty ?? 'classic';
    this.fireCooldownMs = Math.max(
      0,
      options.fireCooldownMs ?? BUBBLE_NORMAL_FIRE_COOLDOWN_MS,
    );
    this.frozenFireCooldownMs = Math.max(
      this.fireCooldownMs,
      options.frozenFireCooldownMs ?? BUBBLE_FROZEN_FIRE_COOLDOWN_MS,
    );
    this.swapCooldownMs = Math.max(
      0,
      options.swapCooldownMs ?? (this.fireCooldownMs > 0 ? 150 : 0),
    );
    this.aimThrottleMs = Math.max(0, options.aimThrottleMs ?? 55);
    this.freezeDurationMs = Math.max(
      500,
      options.freezeDurationMs ?? BUBBLE_FREEZE_DURATION_MS,
    );
    this.pressureIntervalOverrideMs = options.pressureIntervalMs;
    this.minPressureIntervalOverrideMs = options.minPressureIntervalMs;
    this.seedProvider =
      options.seedProvider ?? (() => crypto.randomInt(1, 0x7fffffff));
    this.now = options.now ?? (() => Date.now());
    this.forcedBubbleQueueProvider = options.forcedBubbleQueueProvider;
    this.fixedInitialGridProvider = options.fixedInitialGridProvider;

    this.mediaPolicy = createMediaPolicy({
      canPublishAudio: true,
      reason: 'OPEN_MIC',
      updatedAt: this.now(),
    });
  }

  getPhase(): BubbleBattlePhase {
    return this.roundState?.phase ?? 'LOBBY';
  }

  isRoundActive(): boolean {
    return this.roundState !== null && this.roundState.phase !== 'RESULT';
  }

  getMediaPolicy(): MediaPolicy {
    return this.mediaPolicy;
  }

  configureGame(difficulty: BubbleBattleDifficulty): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: '对局进行中无法修改难度预设，请返回大厅后再调整',
      };
    }
    this.difficulty = difficulty;
    const cfg = BUBBLE_DIFFICULTY_CONFIGS[difficulty];
    this.host.broadcastSnapshots();
    return {
      ok: true,
      messageZh: `已切换难度为「${cfg.labelZh}」`,
    };
  }

  startRound(
    overrideDifficulty?: BubbleBattleDifficulty,
  ): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    const members = this.host.getMembers();
    if (
      members.length < BUBBLE_BATTLE_META.minPlayers ||
      members.length > BUBBLE_BATTLE_META.maxPlayers
    ) {
      return {
        ok: false,
        code: 'INVALID_PLAYER_COUNT',
        messageZh: `火拼泡泡龙需要 ${BUBBLE_BATTLE_META.minPlayers} 至 ${BUBBLE_BATTLE_META.maxPlayers} 位玩家才能开始对局`,
      };
    }

    if (overrideDifficulty !== undefined) {
      this.difficulty = overrideDifficulty;
    }

    this.clearTimers();

    const diffConfig = BUBBLE_DIFFICULTY_CONFIGS[this.difficulty];
    const roundId = crypto.randomUUID();
    const roundSeed = (this.seedProvider() >>> 0) || 1;
    const startedAt = this.now();

    const fixedGrid = this.fixedInitialGridProvider?.();
    const baseGrid = fixedGrid
      ? cloneBubbleGrid(fixedGrid)
      : createInitialBubbleGrid(roundSeed, diffConfig.initialRows);
    const forcedQueueTemplate = this.forcedBubbleQueueProvider?.() ?? [];

    const playerOrder: string[] = [];
    const players = new Map<string, PlayerRoundState>();

    for (let i = 0; i < members.length; i++) {
      const m = members[i]!;
      const grid = cloneBubbleGrid(baseGrid);
      const forcedQueue = [...forcedQueueTemplate];
      let drawIndex = 0;

      const drawInitial = (): BubbleKind => {
        const queued = forcedQueue.shift();
        if (queued !== undefined) {
          drawIndex += 1;
          return queued;
        }
        const drawn = this.drawDeterministicBubble(
          roundSeed,
          drawIndex,
          grid,
          diffConfig.specialChance,
        );
        drawIndex += 1;
        return drawn;
      };

      const currentBubble = drawInitial();
      const nextBubble = drawInitial();

      playerOrder.push(m.playerId);
      players.set(m.playerId, {
        playerId: m.playerId,
        seatIndex: i,
        nickname: m.nickname,
        colorIndex: m.colorIndex,
        alive: true,
        eliminatedAt: null,
        eliminationOrder: 0,
        score: 0,
        combo: 0,
        maxCombo: 0,
        poppedTotal: 0,
        droppedTotal: 0,
        pendingGarbage: 0,
        pendingGarbageCountdown: 0,
        frozenUntil: 0,
        lastFiredAt: null,
        lastSwappedAt: null,
        lastAimBroadcastAt: null,
        aimAngleRad: 0,
        currentBubble,
        nextBubble,
        drawIndex,
        attackCursor: 0,
        forcedQueue,
        grid,
      });
    }

    const initialPressureIntervalMs =
      this.pressureIntervalOverrideMs !== undefined
        ? Math.max(0, this.pressureIntervalOverrideMs)
        : diffConfig.pressureIntervalMs;

    this.roundState = {
      roundId,
      roundSeed,
      difficulty: this.difficulty,
      diffConfig,
      phase: 'PLAYING',
      startedAt,
      endedAt: null,
      nextPressureAt:
        initialPressureIntervalMs > 0
          ? startedAt + initialPressureIntervalMs
          : null,
      pressureLevel: 0,
      currentPressureIntervalMs: initialPressureIntervalMs,
      garbageSeedSeq: 1,
      eliminationSeq: 0,
      playerOrder,
      players,
      winnerPlayerId: null,
      rankings: [],
    };

    if (initialPressureIntervalMs > 0) {
      this.schedulePressureTimer(initialPressureIntervalMs);
    }

    this.host.broadcastPublicPhaseChanged({
      roundId,
      phase: 'PLAYING',
      phaseStartedAt: startedAt,
      phaseEndsAt: null,
    });
    this.host.broadcastSnapshots();

    return {
      ok: true,
      messageZh: `火拼泡泡龙已开始（${diffConfig.labelZh}）！`,
    };
  }

  updateAim(
    playerId: string,
    roundId: string,
    angleRad: number,
  ): GamePluginCommandOutcome {
    const validated = this.validateAlivePlayer(playerId, roundId);
    if (!validated.ok) return validated.outcome;

    const { state, player } = validated;
    const clampedAngle = clampBubbleAimAngle(angleRad);
    player.aimAngleRad = clampedAngle;

    const now = this.now();
    if (
      this.aimThrottleMs > 0 &&
      player.lastAimBroadcastAt !== null &&
      now - player.lastAimBroadcastAt < this.aimThrottleMs
    ) {
      return { ok: true };
    }
    player.lastAimBroadcastAt = now;

    // 轻量瞄准角度同步：仅广播 plugin_event，绝不触发全盘大快照刷新
    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: BUBBLE_BATTLE_GAME_ID,
      kind: 'bubble_aim_updated',
      payload: {
        roundId: state.roundId,
        playerId,
        angleRad: clampedAngle,
      },
    });

    return { ok: true };
  }

  swapBubble(playerId: string, roundId: string): GamePluginCommandOutcome {
    const validated = this.validateAlivePlayer(playerId, roundId);
    if (!validated.ok) return validated.outcome;

    const { state, player } = validated;
    const now = this.now();
    if (
      this.swapCooldownMs > 0 &&
      player.lastSwappedAt !== null &&
      now - player.lastSwappedAt < this.swapCooldownMs
    ) {
      return {
        ok: false,
        code: 'RATE_LIMITED',
        messageZh: ERROR_MESSAGES.RATE_LIMITED,
      };
    }
    player.lastSwappedAt = now;

    const prevCurrent = player.currentBubble;
    player.currentBubble = player.nextBubble;
    player.nextBubble = prevCurrent;

    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: BUBBLE_BATTLE_GAME_ID,
      kind: 'bubble_swapped',
      payload: {
        roundId: state.roundId,
        playerId,
        currentBubble: player.currentBubble,
        nextBubble: player.nextBubble,
      },
    });
    this.host.broadcastSnapshots();

    return { ok: true };
  }

  fireBubble(
    playerId: string,
    roundId: string,
    angleRad: number,
    swapHeld = false,
  ): GamePluginCommandOutcome {
    const validated = this.validateAlivePlayer(playerId, roundId);
    if (!validated.ok) return validated.outcome;

    const { state, player } = validated;
    const now = this.now();
    const isFrozen = now < player.frozenUntil;
    const requiredCooldownMs = isFrozen
      ? this.frozenFireCooldownMs
      : this.fireCooldownMs;

    if (
      player.lastFiredAt !== null &&
      now - player.lastFiredAt < requiredCooldownMs
    ) {
      return {
        ok: false,
        code: 'RATE_LIMITED',
        messageZh: isFrozen
          ? '你正处于冰霜减速状态，发射冷却延长中，请稍候'
          : '发射频率过快，请稍候再试',
      };
    }

    if (swapHeld) {
      const tmp = player.currentBubble;
      player.currentBubble = player.nextBubble;
      player.nextBubble = tmp;
    }

    const clampedAngle = clampBubbleAimAngle(angleRad);
    player.aimAngleRad = clampedAngle;
    player.lastFiredAt = now;

    const firedBubble = player.currentBubble;
    const resolution = resolveBubbleShot(player.grid, {
      angleRad: clampedAngle,
      bubble: firedBubble,
      currentCombo: player.combo,
    });

    player.grid = resolution.nextGrid;
    player.score += resolution.scoreDelta;
    player.combo = resolution.nextCombo;
    if (resolution.nextCombo > player.maxCombo) {
      player.maxCombo = resolution.nextCombo;
    }
    player.poppedTotal += resolution.poppedCells.length;
    player.droppedTotal += resolution.droppedCells.length;

    // 装填下一发泡泡
    player.currentBubble = player.nextBubble;
    player.nextBubble = this.drawNextForPlayer(state, player);

    const cleared =
      resolution.poppedCells.length > 0 || resolution.droppedCells.length > 0;
    let offsetCount = 0;
    let outgoingGarbage = resolution.garbageProduced;

    // 经典火拼泡泡龙攻防抵消：优先用自身消除抵消待落预警顶行，余量反击对手
    if (player.pendingGarbage > 0) {
      if (cleared) {
        const cancelPower = Math.max(1, resolution.garbageProduced);
        offsetCount = Math.min(player.pendingGarbage, cancelPower);
        player.pendingGarbage -= offsetCount;
        outgoingGarbage = Math.max(0, resolution.garbageProduced - offsetCount);
        if (player.pendingGarbage === 0) {
          player.pendingGarbageCountdown = 0;
        } else {
          player.pendingGarbageCountdown = Math.max(
            0,
            player.pendingGarbageCountdown - 1,
          );
        }
      } else {
        player.pendingGarbageCountdown = Math.max(
          0,
          player.pendingGarbageCountdown - 1,
        );
      }
    }

    let playerOverflowed = resolution.overflowed;
    let garbageDroppedSelf = 0;

    // 若预警倒计时归零且仍未抵消完毕，立即压入待落攻击顶行
    if (
      !playerOverflowed &&
      player.pendingGarbage > 0 &&
      player.pendingGarbageCountdown <= 0
    ) {
      const dropCount = player.pendingGarbage;
      const dropSeed = this.nextGarbageSeed(state);
      const applied = applyGarbageRows(player.grid, dropCount, dropSeed);
      player.grid = applied.nextGrid;
      player.pendingGarbage = 0;
      player.pendingGarbageCountdown = 0;
      garbageDroppedSelf = dropCount;
      if (applied.overflowed) {
        playerOverflowed = true;
      }
    }

    // 选择存活对手分发攻击顶行与冰冻减速
    let attackTarget: PlayerRoundState | null = null;
    const freezeAppliedMs =
      resolution.freezeTargetMs > 0 ? this.freezeDurationMs : 0;

    if (outgoingGarbage > 0 || freezeAppliedMs > 0) {
      attackTarget = this.pickNextAliveOpponent(state, player);
      if (attackTarget) {
        if (outgoingGarbage > 0) {
          const wasEmpty = attackTarget.pendingGarbage === 0;
          attackTarget.pendingGarbage = Math.min(
            BUBBLE_MAX_PENDING_GARBAGE,
            attackTarget.pendingGarbage + outgoingGarbage,
          );
          if (wasEmpty) {
            attackTarget.pendingGarbageCountdown =
              state.diffConfig.garbageTriggerShots;
          }
        }
        if (freezeAppliedMs > 0) {
          attackTarget.frozenUntil = Math.max(
            attackTarget.frozenUntil,
            now + freezeAppliedMs,
          );
        }
      }
    }

    if (playerOverflowed) {
      player.alive = false;
      player.eliminatedAt = now;
      state.eliminationSeq += 1;
      player.eliminationOrder = state.eliminationSeq;
    }

    // 实时轻量特效事件广播：驱动前端 60fps 飞行、爆裂、塌方坠落、屏震与冰霜飞弹动画
    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: BUBBLE_BATTLE_GAME_ID,
      kind: 'bubble_shot_fx',
      payload: {
        roundId: state.roundId,
        playerId,
        firedBubble,
        trajectoryPoints: resolution.trajectory.points,
        landingCell: resolution.landingCell,
        landingPos: resolution.trajectory.landingPos,
        poppedCells: resolution.poppedCells,
        droppedCells: resolution.droppedCells,
        specialTriggered: resolution.specialTriggered,
        combo: resolution.nextCombo,
        scoreDelta: resolution.scoreDelta,
        offsetCount,
        attackTargetId: attackTarget?.playerId ?? null,
        attackCount: attackTarget ? outgoingGarbage : 0,
        freezeAppliedMs: attackTarget ? freezeAppliedMs : 0,
        garbageDroppedSelf,
        eliminated: !player.alive,
        timestamp: now,
      },
    });

    if (this.countAlivePlayers(state) <= 1) {
      this.enterResult(now);
    } else {
      this.host.broadcastSnapshots();
    }

    return { ok: true };
  }

  returnToLobby(roundId: string): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'RESULT') {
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
    this.host.broadcastSnapshots();

    return {
      ok: true,
      messageZh: '已返回准备大厅，可以开始新一局火拼泡泡龙',
      resetLobbyReadiness: true,
    };
  }

  projectSnapshot(forPlayerId: string): BubbleBattleSnapshot {
    const state = this.roundState;
    if (!state) {
      const lobbyPlayers: BubbleBattlePlayerView[] = this.host
        .getMembers()
        .map((m) => ({
          playerId: m.playerId,
          nickname: m.nickname,
          colorIndex: m.colorIndex,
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
        }));

      return {
        phase: 'LOBBY',
        roundId: null,
        difficulty: this.difficulty,
        startedAt: null,
        endedAt: null,
        nextPressureAt: null,
        pressureLevel: 0,
        fireCooldownMs: this.fireCooldownMs,
        frozenFireCooldownMs: this.frozenFireCooldownMs,
        players: lobbyPlayers,
        myPlayerId: forPlayerId,
        winnerPlayerId: null,
        rankings: [],
      };
    }

    // 同步成员最新昵称与色标（支持改名或断线重连后一致展示）
    const memberMap = new Map(
      this.host.getMembers().map((m) => [m.playerId, m]),
    );
    const players: BubbleBattlePlayerView[] = state.playerOrder.map((pid) => {
      const p = state.players.get(pid)!;
      const liveMember = memberMap.get(pid);
      if (liveMember) {
        p.nickname = liveMember.nickname;
        p.colorIndex = liveMember.colorIndex;
      }
      return {
        playerId: p.playerId,
        nickname: p.nickname,
        colorIndex: p.colorIndex,
        alive: p.alive,
        score: p.score,
        combo: p.combo,
        maxCombo: p.maxCombo,
        poppedTotal: p.poppedTotal,
        droppedTotal: p.droppedTotal,
        pendingGarbage: p.pendingGarbage,
        pendingGarbageCountdown: p.pendingGarbageCountdown,
        frozenUntil: p.frozenUntil,
        currentBubble: p.currentBubble,
        nextBubble: p.nextBubble,
        aimAngleRad: p.aimAngleRad,
        grid: cloneBubbleGrid(p.grid),
      };
    });

    return {
      phase: state.phase,
      roundId: state.roundId,
      difficulty: state.difficulty,
      startedAt: state.startedAt,
      endedAt: state.endedAt,
      nextPressureAt: state.nextPressureAt,
      pressureLevel: state.pressureLevel,
      fireCooldownMs: this.fireCooldownMs,
      frozenFireCooldownMs: this.frozenFireCooldownMs,
      players,
      myPlayerId: forPlayerId,
      winnerPlayerId: state.winnerPlayerId,
      rankings: state.rankings.map((entry) => ({ ...entry })),
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
  }

  // ============================================================
  // 内部辅助：校验、抽泡、对手轮询、自然压顶与终局排名
  // ============================================================

  private validateAlivePlayer(
    playerId: string,
    roundId: string,
  ):
    | {
        readonly ok: true;
        readonly state: BubbleBattleRoundState;
        readonly player: PlayerRoundState;
      }
    | { readonly ok: false; readonly outcome: GamePluginCommandOutcome } {
    const state = this.roundState;
    if (!state || state.phase !== 'PLAYING') {
      return {
        ok: false,
        outcome: {
          ok: false,
          code: 'INVALID_PHASE',
          messageZh: ERROR_MESSAGES.INVALID_PHASE,
        },
      };
    }
    if (state.roundId !== roundId) {
      return {
        ok: false,
        outcome: {
          ok: false,
          code: 'STALE_ROUND',
          messageZh: ERROR_MESSAGES.STALE_ROUND,
        },
      };
    }
    const player = state.players.get(playerId);
    if (!player) {
      return {
        ok: false,
        outcome: {
          ok: false,
          code: 'NOT_IN_ROOM',
          messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
        },
      };
    }
    if (!player.alive) {
      return {
        ok: false,
        outcome: {
          ok: false,
          code: 'FORBIDDEN',
          messageZh: '你已在本局淘汰，请观战等待本轮结算',
        },
      };
    }
    return { ok: true, state, player };
  }

  private drawDeterministicBubble(
    roundSeed: number,
    stepIndex: number,
    grid: BubbleGrid,
    specialChance: number,
  ): BubbleKind {
    const stepSeed =
      ((roundSeed ^ Math.imul(stepIndex + 1, 0x45d9f3b)) >>> 0) || 1;
    const activeColors = getActiveBubbleColors(grid);
    return drawNextBubble(
      createSeededRng(stepSeed),
      activeColors,
      specialChance,
    );
  }

  private drawNextForPlayer(
    state: BubbleBattleRoundState,
    player: PlayerRoundState,
  ): BubbleKind {
    const queued = player.forcedQueue.shift();
    if (queued !== undefined) {
      player.drawIndex += 1;
      return queued;
    }
    const drawn = this.drawDeterministicBubble(
      state.roundSeed,
      player.drawIndex,
      player.grid,
      state.diffConfig.specialChance,
    );
    player.drawIndex += 1;
    return drawn;
  }

  private nextGarbageSeed(state: BubbleBattleRoundState): number {
    const seq = state.garbageSeedSeq;
    state.garbageSeedSeq += 1;
    return ((state.roundSeed ^ Math.imul(seq, 0x27d4eb2d)) >>> 0) || 1;
  }

  private pickNextAliveOpponent(
    state: BubbleBattleRoundState,
    attacker: PlayerRoundState,
  ): PlayerRoundState | null {
    const opponents: PlayerRoundState[] = [];
    for (const pid of state.playerOrder) {
      if (pid === attacker.playerId) continue;
      const p = state.players.get(pid);
      if (p && p.alive) {
        opponents.push(p);
      }
    }
    if (opponents.length === 0) return null;
    const picked = opponents[attacker.attackCursor % opponents.length]!;
    attacker.attackCursor += 1;
    return picked;
  }

  private countAlivePlayers(state: BubbleBattleRoundState): number {
    let count = 0;
    for (const p of state.players.values()) {
      if (p.alive) count += 1;
    }
    return count;
  }

  private schedulePressureTimer(delayMs: number): void {
    this.clearTimers();
    if (this.destroyed || delayMs <= 0) return;
    this.pressureTimer = setTimeout(() => {
      this.pressureTimer = null;
      this.handleNaturalPressureTick();
    }, delayMs);
  }

  private handleNaturalPressureTick(): void {
    const state = this.roundState;
    if (this.destroyed || !state || state.phase !== 'PLAYING') return;

    const now = this.now();
    state.pressureLevel += 1;
    const sharedSeed = this.nextGarbageSeed(state);

    const affectedPlayerIds: string[] = [];
    const eliminatedPlayerIds: string[] = [];
    const newlyEliminated: PlayerRoundState[] = [];

    for (const pid of state.playerOrder) {
      const p = state.players.get(pid)!;
      if (!p.alive) continue;
      affectedPlayerIds.push(pid);
      const applied = applyGarbageRows(p.grid, 1, sharedSeed);
      p.grid = applied.nextGrid;
      if (applied.overflowed) {
        p.alive = false;
        p.eliminatedAt = now;
        newlyEliminated.push(p);
        eliminatedPlayerIds.push(pid);
      }
    }

    // 同一波自然压顶同时淘汰的玩家共享同一淘汰顺位，交由总分公平分胜负
    if (newlyEliminated.length > 0) {
      state.eliminationSeq += 1;
      for (const p of newlyEliminated) {
        p.eliminationOrder = state.eliminationSeq;
      }
    }

    const aliveCount = this.countAlivePlayers(state);
    if (aliveCount <= 1) {
      this.host.broadcastEvent({
        event: 'plugin_event',
        gameId: BUBBLE_BATTLE_GAME_ID,
        kind: 'bubble_pressure_wave',
        payload: {
          roundId: state.roundId,
          pressureLevel: state.pressureLevel,
          affectedPlayerIds,
          eliminatedPlayerIds,
          nextPressureAt: null,
        },
      });
      this.enterResult(now);
      return;
    }

    const minIntervalMs =
      this.minPressureIntervalOverrideMs !== undefined
        ? Math.max(50, this.minPressureIntervalOverrideMs)
        : Math.min(
            state.currentPressureIntervalMs,
            state.diffConfig.minPressureIntervalMs,
          );
    const nextIntervalMs = Math.max(
      minIntervalMs,
      state.currentPressureIntervalMs - state.diffConfig.pressureStepAccelMs,
    );
    state.currentPressureIntervalMs = nextIntervalMs;
    state.nextPressureAt = now + nextIntervalMs;
    this.schedulePressureTimer(nextIntervalMs);

    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: BUBBLE_BATTLE_GAME_ID,
      kind: 'bubble_pressure_wave',
      payload: {
        roundId: state.roundId,
        pressureLevel: state.pressureLevel,
        affectedPlayerIds,
        eliminatedPlayerIds,
        nextPressureAt: state.nextPressureAt,
      },
    });
    this.host.broadcastSnapshots();
  }

  private enterResult(endedAt: number): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimers();
    state.phase = 'RESULT';
    state.endedAt = endedAt;
    state.nextPressureAt = null;

    const sorted = [...state.players.values()].sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      if (a.eliminationOrder !== b.eliminationOrder) {
        return b.eliminationOrder - a.eliminationOrder;
      }
      if (a.score !== b.score) return b.score - a.score;
      const aCleared = a.poppedTotal + a.droppedTotal;
      const bCleared = b.poppedTotal + b.droppedTotal;
      if (aCleared !== bCleared) return bCleared - aCleared;
      if (a.maxCombo !== b.maxCombo) return b.maxCombo - a.maxCombo;
      return a.seatIndex - b.seatIndex;
    });

    state.rankings = sorted.map((p, idx) => ({
      rank: idx + 1,
      playerId: p.playerId,
      nickname: p.nickname,
      colorIndex: p.colorIndex,
      alive: p.alive,
      score: p.score,
      maxCombo: p.maxCombo,
      poppedTotal: p.poppedTotal,
      droppedTotal: p.droppedTotal,
    }));
    state.winnerPlayerId = state.rankings[0]?.playerId ?? null;

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'RESULT',
      phaseStartedAt: endedAt,
      phaseEndsAt: null,
    });
    this.host.broadcastSnapshots();
  }

  private clearTimers(): void {
    if (this.pressureTimer !== null) {
      clearTimeout(this.pressureTimer);
      this.pressureTimer = null;
    }
  }
}
