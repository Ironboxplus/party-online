/**
 * 「大屏竞技扫雷（Mega Minesweeper）」服务端权威状态机与防作弊投影引擎。
 *
 * 核心保障：
 * 1. 严格零透视：权威 `mines: Uint8Array`、`neighborCounts: Uint8Array` 与 `seed` 仅存于服务端内部，
 *    `projectSnapshot` 与 `plugin_event` 对未翻开格仅输出 `{ s: 'H' }`，绝不携带雷位信息；
 *    结算阶段（RESULT）才通过 `revealedMineIndices` 统一公开复盘；
 * 2. 阵地战模式（territory）：全员共享大雷区，首击强制 3×3 安全区 + BFS 零格泛洪 + 和弦快开，
 *    精准插旗 +5 分锁定、误标安全格 -2 分清连击并自动撤旗、踩雷 -8 分并眩晕 5 秒；
 *    实时光标按成员 60ms 节流广播，绝不触发全量快照；
 * 3. 极速竞速模式（race）：全员使用同一随机种子生成完全一致的雷盘，各自独立进度互不干扰；
 *    对对手仅推送 `minesweeper_race_progress` 进度与榜单，严禁泄露任何格子坐标或邻雷数；
 *    踩雷 -5 分并眩晕 3 秒，率先 100% 翻完安全格或倒计时结束领先者夺冠；
 * 4. 完整生命周期清理：`destroy()` / `returnToLobby()` / `enterResult()` 彻底释放全部定时器。
 */

import crypto from 'node:crypto';
import {
  ERROR_MESSAGES,
  MEGA_MINESWEEPER_CURSOR_THROTTLE_MS,
  MEGA_MINESWEEPER_GAME_ID,
  MEGA_MINESWEEPER_MAX_PLAYERS,
  MEGA_MINESWEEPER_MIN_PLAYERS,
  MEGA_MINESWEEPER_RACE_MINE_PENALTY,
  MEGA_MINESWEEPER_RACE_STUN_MS,
  MEGA_MINESWEEPER_SCORE_CORRECT_FLAG,
  MEGA_MINESWEEPER_SCORE_WRONG_FLAG,
  MEGA_MINESWEEPER_TERRITORY_MINE_PENALTY,
  MEGA_MINESWEEPER_TERRITORY_STUN_MS,
  computeComboMultiplier,
  computeSafeRevealPoints,
  createMediaPolicy,
  fromMinesweeperCellIndex,
  resolveMegaMinesweeperConfig,
  toMinesweeperCellIndex,
  type MediaPolicy,
  type MegaMinesweeperBoardProgress,
  type MegaMinesweeperBoardSnapshot,
  type MegaMinesweeperCellDelta,
  type MegaMinesweeperCellView,
  type MegaMinesweeperConfig,
  type MegaMinesweeperConfigureGamePayload,
  type MegaMinesweeperCursorView,
  type MegaMinesweeperDeltaAction,
  type MegaMinesweeperEndReason,
  type MegaMinesweeperExplosionEffect,
  type MegaMinesweeperMode,
  type MegaMinesweeperPhase,
  type MegaMinesweeperPlayerView,
  type MegaMinesweeperSnapshot,
  type MegaMinesweeperStartRoundPayload,
  type MegaMinesweeperWrongFlagEffect,
} from '@online/shared';
import type {
  GamePluginCommandOutcome,
  GamePluginHost,
} from '../../platform/GamePlugin.js';

const HIDDEN_CELL: MegaMinesweeperCellView = Object.freeze({ s: 'H' });

export interface AuthoritativeMinefield {
  readonly rows: number;
  readonly cols: number;
  readonly mineCount: number;
  readonly mines: Uint8Array;
  readonly neighborCounts: Uint8Array;
}

export interface GenerateMinefieldOptions {
  readonly rows: number;
  readonly cols: number;
  readonly mineCount: number;
  readonly rng: () => number;
  /** 若提供，则以该格为中心的 3×3 区域严格禁止布雷（首击安全区保障）。 */
  readonly safeCenter?: { readonly row: number; readonly col: number };
  /** 测试注入用固定雷位扁平索引列表。 */
  readonly fixedMineIndices?: readonly number[];
}

/**
 * 确定性 Mulberry32 PRNG（用于同种子竞速模式生成完全一致的公平雷盘）。
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isInBounds(
  row: number,
  col: number,
  rows: number,
  cols: number,
): boolean {
  return row >= 0 && row < rows && col >= 0 && col < cols;
}

function collectNeighborIndices(
  row: number,
  col: number,
  rows: number,
  cols: number,
): number[] {
  const result: number[] = [];
  for (let dr = -1; dr <= 1; dr++) {
    const nr = row + dr;
    if (nr < 0 || nr >= rows) continue;
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nc = col + dc;
      if (nc < 0 || nc >= cols) continue;
      result.push(nr * cols + nc);
    }
  }
  return result;
}

/**
 * 生成服务端权威雷盘与每个格子的 8 邻域雷数矩阵。
 */
export function generateAuthoritativeMinefield(
  options: GenerateMinefieldOptions,
): AuthoritativeMinefield {
  const { rows, cols, mineCount, rng, safeCenter, fixedMineIndices } = options;
  const totalCells = rows * cols;
  const mines = new Uint8Array(totalCells);
  const excluded = new Set<number>();

  if (safeCenter) {
    for (let dr = -1; dr <= 1; dr++) {
      const nr = safeCenter.row + dr;
      if (nr < 0 || nr >= rows) continue;
      for (let dc = -1; dc <= 1; dc++) {
        const nc = safeCenter.col + dc;
        if (nc < 0 || nc >= cols) continue;
        excluded.add(nr * cols + nc);
      }
    }
  }

  let actualMineCount = 0;

  if (fixedMineIndices) {
    for (const rawIdx of fixedMineIndices) {
      if (
        Number.isInteger(rawIdx) &&
        rawIdx >= 0 &&
        rawIdx < totalCells &&
        !excluded.has(rawIdx) &&
        mines[rawIdx] === 0
      ) {
        mines[rawIdx] = 1;
        actualMineCount += 1;
      }
    }
  } else {
    const candidates: number[] = [];
    for (let i = 0; i < totalCells; i++) {
      if (!excluded.has(i)) {
        candidates.push(i);
      }
    }
    const targetMines = Math.max(0, Math.min(mineCount, candidates.length));
    for (let i = 0; i < targetMines; i++) {
      const sample = Math.max(0, Math.min(0.999999999, rng()));
      const j = i + Math.floor(sample * (candidates.length - i));
      const tmp = candidates[i]!;
      candidates[i] = candidates[j]!;
      candidates[j] = tmp;
      const mineIdx = candidates[i]!;
      mines[mineIdx] = 1;
      actualMineCount += 1;
    }
  }

  const neighborCounts = new Uint8Array(totalCells);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (mines[idx] !== 1) continue;
      for (let dr = -1; dr <= 1; dr++) {
        const nr = r + dr;
        if (nr < 0 || nr >= rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nc = c + dc;
          if (nc < 0 || nc >= cols) continue;
          const nIdx = nr * cols + nc;
          neighborCounts[nIdx] = (neighborCounts[nIdx] ?? 0) + 1;
        }
      }
    }
  }

  return {
    rows,
    cols,
    mineCount: actualMineCount,
    mines,
    neighborCounts,
  };
}

function collectMineIndices(mines: Uint8Array): number[] {
  const result: number[] = [];
  for (let i = 0; i < mines.length; i++) {
    if (mines[i] === 1) {
      result.push(i);
    }
  }
  return result;
}

export interface MegaMinesweeperBoardOverride {
  readonly rows: number;
  readonly cols: number;
  readonly mineCount: number;
}

export interface MegaMinesweeperFixedMineContext {
  readonly mode: MegaMinesweeperMode;
  readonly rows: number;
  readonly cols: number;
  readonly mineCount: number;
  readonly safeCenter?: { readonly row: number; readonly col: number };
}

export interface MegaMinesweeperSessionOptions {
  /** 测试或确定性控制用随机数生成器。 */
  readonly rng?: () => number;
  /** 测试用时钟注入。 */
  readonly now?: () => number;
  /** 测试用覆盖单局总时长（ms）。 */
  readonly durationMsOverride?: number;
  /** 测试用覆盖踩雷眩晕时长（ms）。 */
  readonly stunDurationMsOverride?: number;
  /** 阵地模式光标广播节流间隔（ms，默认 60ms）。 */
  readonly cursorThrottleMs?: number;
  /** 测试用覆盖雷盘尺寸与雷数。 */
  readonly boardOverride?: MegaMinesweeperBoardOverride;
  /** 测试用注入固定雷位扁平索引。 */
  readonly fixedMineIndicesProvider?: (
    context: MegaMinesweeperFixedMineContext,
  ) => readonly number[] | undefined;
  /** 测试用注入固定种子。 */
  readonly fixedSeedProvider?: () => number | undefined;
}

interface BoardRuntimeState {
  readonly rows: number;
  readonly cols: number;
  mineCount: number;
  totalSafeCells: number;
  minesGenerated: boolean;
  mines: Uint8Array;
  neighborCounts: Uint8Array;
  readonly cells: MegaMinesweeperCellView[];
  revealedSafeCount: number;
  flaggedMineCount: number;
  explodedMineCount: number;
}

interface PlayerRuntimeState {
  readonly playerId: string;
  readonly orderIndex: number;
  nickname: string;
  colorIndex: number;
  score: number;
  combo: number;
  safeCellsClaimed: number;
  flagsCorrect: number;
  wrongFlags: number;
  minesHit: number;
  stunnedUntil: number | null;
  finishedAt: number | null;
  cursor: { row: number; col: number; timestamp: number } | null;
  lastCursorBroadcastAt: number | null;
}

interface MegaMinesweeperRoundState {
  readonly roundId: string;
  phase: Exclude<MegaMinesweeperPhase, 'LOBBY'>;
  readonly config: MegaMinesweeperConfig;
  readonly seed: number;
  readonly participantIds: readonly string[];
  readonly players: Map<string, PlayerRuntimeState>;
  /** territory 模式唯一共享雷盘；race 模式下为 null。 */
  readonly sharedBoard: BoardRuntimeState | null;
  /** race 模式各玩家独立雷盘视图（底层共享同一份 authoritative mines）。 */
  readonly raceBoards: Map<string, BoardRuntimeState>;
  /** race 模式全员共享的权威雷阵（绝不发往客户端，仅 RESULT 阶段转成 revealedMineIndices）。 */
  readonly raceAuthoritativeMines: Uint8Array | null;
  readonly recommendedStartCell: {
    readonly row: number;
    readonly col: number;
  } | null;
  phaseStartedAt: number;
  phaseEndsAt: number | null;
  endReason: MegaMinesweeperEndReason | null;
}

function roundPercent(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.min(100, Math.round((numerator / denominator) * 1000) / 10);
}

function buildBoardProgress(
  board: BoardRuntimeState,
): MegaMinesweeperBoardProgress {
  const totalCells = board.rows * board.cols;
  const resolvedMines = board.flaggedMineCount + board.explodedMineCount;
  const remainingMines = Math.max(0, board.mineCount - resolvedMines);
  return {
    totalCells,
    totalSafeCells: board.totalSafeCells,
    mineCount: board.mineCount,
    revealedSafeCount: board.revealedSafeCount,
    flaggedMineCount: board.flaggedMineCount,
    explodedMineCount: board.explodedMineCount,
    remainingMines,
    progressPercent: roundPercent(
      board.revealedSafeCount,
      board.totalSafeCells,
    ),
  };
}

export class MegaMinesweeperSession {
  private readonly host: GamePluginHost;
  private readonly customRng?: () => number;
  private readonly nowFn: () => number;
  private readonly durationMsOverride?: number;
  private readonly stunDurationMsOverride?: number;
  private readonly cursorThrottleMs: number;
  private readonly boardOverride?: MegaMinesweeperBoardOverride;
  private readonly fixedMineIndicesProvider?: (
    context: MegaMinesweeperFixedMineContext,
  ) => readonly number[] | undefined;
  private readonly fixedSeedProvider?: () => number | undefined;

  private config: MegaMinesweeperConfig;
  private roundState: MegaMinesweeperRoundState | null = null;
  private roundTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private readonly mediaPolicy: MediaPolicy;

  constructor(
    host: GamePluginHost,
    options: MegaMinesweeperSessionOptions = {},
  ) {
    this.host = host;
    this.customRng = options.rng;
    this.nowFn = options.now ?? (() => Date.now());
    this.durationMsOverride = options.durationMsOverride;
    this.stunDurationMsOverride = options.stunDurationMsOverride;
    this.cursorThrottleMs =
      options.cursorThrottleMs ?? MEGA_MINESWEEPER_CURSOR_THROTTLE_MS;
    this.boardOverride = options.boardOverride;
    this.fixedMineIndicesProvider = options.fixedMineIndicesProvider;
    this.fixedSeedProvider = options.fixedSeedProvider;

    this.config = this.applyBoardOverride(
      resolveMegaMinesweeperConfig({ mode: 'territory' }),
    );
    this.mediaPolicy = createMediaPolicy({
      canPublishAudio: true,
      canPublishVideo: false,
      canPublishScreen: false,
      canSubscribe: true,
      reason: 'OPEN_MIC',
    });
  }

  getPhase(): MegaMinesweeperPhase {
    return this.roundState?.phase ?? 'LOBBY';
  }

  isRoundActive(): boolean {
    return this.roundState !== null && this.roundState.phase === 'PLAYING';
  }

  getMediaPolicy(): MediaPolicy {
    return this.mediaPolicy;
  }

  configureGame(
    input: MegaMinesweeperConfigureGamePayload,
  ): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    this.config = this.applyBoardOverride(
      resolveMegaMinesweeperConfig({
        mode: input.mode,
        boardPreset: input.boardPreset,
        durationSec: input.durationSec,
      }),
    );

    this.host.broadcastSnapshots();
    return {
      ok: true,
      messageZh:
        this.config.mode === 'territory'
          ? `已切换为阵地争夺战（${this.config.cols}×${this.config.rows} · ${this.config.mineCount} 雷）`
          : `已切换为同种子极速竞速（${this.config.cols}×${this.config.rows} · ${this.config.mineCount} 雷）`,
    };
  }

  startRound(
    input: MegaMinesweeperStartRoundPayload = {},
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
      members.length < MEGA_MINESWEEPER_MIN_PLAYERS ||
      members.length > MEGA_MINESWEEPER_MAX_PLAYERS
    ) {
      return {
        ok: false,
        code: 'INVALID_PLAYER_COUNT',
        messageZh: `大屏竞技扫雷需要 ${MEGA_MINESWEEPER_MIN_PLAYERS} 至 ${MEGA_MINESWEEPER_MAX_PLAYERS} 位玩家才能开始对局`,
      };
    }

    if (
      input.mode !== undefined ||
      input.boardPreset !== undefined ||
      input.durationSec !== undefined
    ) {
      const nextMode = input.mode ?? this.config.mode;
      const nextPreset =
        input.boardPreset ??
        (nextMode === this.config.mode ? this.config.boardPreset : undefined);
      const nextDuration =
        input.durationSec ??
        (nextMode === this.config.mode &&
        nextPreset === this.config.boardPreset
          ? this.config.durationSec
          : undefined);
      this.config = this.applyBoardOverride(
        resolveMegaMinesweeperConfig({
          mode: nextMode,
          boardPreset: nextPreset,
          durationSec: nextDuration,
        }),
      );
    }

    this.clearTimers();

    const now = this.nowFn();
    const roundConfig: MegaMinesweeperConfig = { ...this.config };
    const totalCells = roundConfig.rows * roundConfig.cols;
    const seed = this.allocateSeed();
    const participantIds = members.map((m) => m.playerId);

    const players = new Map<string, PlayerRuntimeState>();
    members.forEach((m, index) => {
      players.set(m.playerId, {
        playerId: m.playerId,
        orderIndex: index,
        nickname: m.nickname,
        colorIndex: m.colorIndex,
        score: 0,
        combo: 0,
        safeCellsClaimed: 0,
        flagsCorrect: 0,
        wrongFlags: 0,
        minesHit: 0,
        stunnedUntil: null,
        finishedAt: null,
        cursor: null,
        lastCursorBroadcastAt: null,
      });
    });

    let sharedBoard: BoardRuntimeState | null = null;
    const raceBoards = new Map<string, BoardRuntimeState>();
    let raceAuthoritativeMines: Uint8Array | null = null;
    let recommendedStartCell: {
      readonly row: number;
      readonly col: number;
    } | null = null;

    if (roundConfig.mode === 'territory') {
      sharedBoard = {
        rows: roundConfig.rows,
        cols: roundConfig.cols,
        mineCount: roundConfig.mineCount,
        totalSafeCells: Math.max(0, totalCells - roundConfig.mineCount),
        minesGenerated: false,
        mines: new Uint8Array(totalCells),
        neighborCounts: new Uint8Array(totalCells),
        cells: Array.from({ length: totalCells }, () => HIDDEN_CELL),
        revealedSafeCount: 0,
        flaggedMineCount: 0,
        explodedMineCount: 0,
      };
    } else {
      const centerCell = {
        row: Math.floor(roundConfig.rows / 2),
        col: Math.floor(roundConfig.cols / 2),
      };
      recommendedStartCell = centerCell;

      const fixedIndices = this.fixedMineIndicesProvider?.({
        mode: 'race',
        rows: roundConfig.rows,
        cols: roundConfig.cols,
        mineCount: roundConfig.mineCount,
      });

      const field = generateAuthoritativeMinefield({
        rows: roundConfig.rows,
        cols: roundConfig.cols,
        mineCount: roundConfig.mineCount,
        rng: createSeededRng(seed),
        safeCenter: fixedIndices ? undefined : centerCell,
        fixedMineIndices: fixedIndices,
      });

      raceAuthoritativeMines = field.mines;
      const effectiveMineCount = field.mineCount;
      const effectiveSafeCells = Math.max(0, totalCells - effectiveMineCount);

      for (const pid of participantIds) {
        raceBoards.set(pid, {
          rows: roundConfig.rows,
          cols: roundConfig.cols,
          mineCount: effectiveMineCount,
          totalSafeCells: effectiveSafeCells,
          minesGenerated: true,
          mines: field.mines,
          neighborCounts: field.neighborCounts,
          cells: Array.from({ length: totalCells }, () => HIDDEN_CELL),
          revealedSafeCount: 0,
          flaggedMineCount: 0,
          explodedMineCount: 0,
        });
      }
    }

    const effectiveDurationMs =
      this.durationMsOverride ?? roundConfig.durationSec * 1_000;
    const roundId = crypto.randomUUID();

    this.roundState = {
      roundId,
      phase: 'PLAYING',
      config: roundConfig,
      seed,
      participantIds,
      players,
      sharedBoard,
      raceBoards,
      raceAuthoritativeMines,
      recommendedStartCell,
      phaseStartedAt: now,
      phaseEndsAt: now + effectiveDurationMs,
      endReason: null,
    };

    this.roundTimer = setTimeout(() => {
      this.roundTimer = null;
      if (
        !this.destroyed &&
        this.roundState &&
        this.roundState.phase === 'PLAYING' &&
        this.roundState.roundId === roundId
      ) {
        this.enterResult('timeout', this.nowFn());
      }
    }, effectiveDurationMs);

    this.host.broadcastPublicPhaseChanged({
      roundId,
      phase: 'PLAYING',
      phaseStartedAt: now,
      phaseEndsAt: now + effectiveDurationMs,
    });
    this.host.broadcastSnapshots();

    return {
      ok: true,
      messageZh:
        roundConfig.mode === 'territory'
          ? '大屏阵地扫雷开战！抢占安全格并精准排雷夺冠'
          : '同种子极速竞速开战！全员同图，率先清盘夺冠',
    };
  }

  revealCell(
    playerId: string,
    roundId: string,
    row: number,
    col: number,
  ): GamePluginCommandOutcome {
    const now = this.nowFn();
    const guard = this.validateActiveBoardAction(
      playerId,
      roundId,
      row,
      col,
      now,
      true,
    );
    if (!guard.ok) return guard;
    const { state, board, player } = guard;

    const idx = toMinesweeperCellIndex(row, col, board.cols);

    // 阵地战首次翻格时才生成雷区，严格保证首击 3×3 零雷安全区
    if (state.config.mode === 'territory' && !board.minesGenerated) {
      this.initializeTerritoryMines(state, board, { row, col });
    }

    const currentCell = board.cells[idx];
    if (!currentCell || currentCell.s !== 'H') {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '该格已翻开或已标记，请选择未翻开的格子',
      };
    }

    if (board.mines[idx] === 1) {
      return this.applyMineExplosion(state, board, player, idx, now);
    }

    const changedCells = this.bfsRevealFromSeeds(board, [idx], playerId);
    board.revealedSafeCount += changedCells.length;
    player.safeCellsClaimed += changedCells.length;
    player.combo += 1;

    const pointsDelta = computeSafeRevealPoints(
      changedCells.length,
      player.combo,
    );
    player.score += pointsDelta;

    const clearedAllSafe = board.revealedSafeCount >= board.totalSafeCells;
    if (state.config.mode === 'race' && clearedAllSafe) {
      player.finishedAt = now;
    }

    this.emitDelta(
      state,
      board,
      player,
      'reveal',
      pointsDelta,
      changedCells,
      null,
      null,
      now,
    );

    if (clearedAllSafe) {
      this.enterResult(
        state.config.mode === 'race' ? 'race_finished' : 'all_safe_cleared',
        now,
      );
    }

    return { ok: true };
  }

  toggleFlag(
    playerId: string,
    roundId: string,
    row: number,
    col: number,
  ): GamePluginCommandOutcome {
    const now = this.nowFn();
    const guard = this.validateActiveBoardAction(
      playerId,
      roundId,
      row,
      col,
      now,
      true,
    );
    if (!guard.ok) return guard;
    const { state, board, player } = guard;

    if (!board.minesGenerated) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        messageZh: '首步请先翻开安全区以展开雷盘，再进行插旗排雷',
      };
    }

    const idx = toMinesweeperCellIndex(row, col, board.cols);
    const currentCell = board.cells[idx];
    if (!currentCell || currentCell.s !== 'H') {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '该格已翻开或已锁定，无法插旗',
      };
    }

    if (board.mines[idx] === 1) {
      const flaggedCell: MegaMinesweeperCellView = { s: 'F', o: playerId };
      board.cells[idx] = flaggedCell;
      board.flaggedMineCount += 1;
      player.flagsCorrect += 1;

      const pointsDelta = MEGA_MINESWEEPER_SCORE_CORRECT_FLAG;
      player.score += pointsDelta;

      this.emitDelta(
        state,
        board,
        player,
        'flag_correct',
        pointsDelta,
        [{ idx, cell: flaggedCell }],
        null,
        null,
        now,
      );

      if (
        state.config.mode === 'territory' &&
        board.flaggedMineCount + board.explodedMineCount >= board.mineCount
      ) {
        this.enterResult('all_mines_resolved', now);
      }

      return {
        ok: true,
        messageZh: `精准排雷！+${MEGA_MINESWEEPER_SCORE_CORRECT_FLAG} 分`,
      };
    }

    // 误标安全格：不留假旗（格子仍保持 { s: 'H' }），立刻扣分并清空连击
    const pointsDelta = MEGA_MINESWEEPER_SCORE_WRONG_FLAG;
    player.score += pointsDelta;
    player.combo = 0;
    player.wrongFlags += 1;

    const wrongFlag: MegaMinesweeperWrongFlagEffect = {
      idx,
      row,
      col,
      playerId,
    };

    this.emitDelta(
      state,
      board,
      player,
      'flag_wrong',
      pointsDelta,
      [],
      null,
      wrongFlag,
      now,
    );

    return {
      ok: true,
      messageZh: '误标安全格，已自动撤旗并清空连击（-2 分）',
    };
  }

  chordReveal(
    playerId: string,
    roundId: string,
    row: number,
    col: number,
  ): GamePluginCommandOutcome {
    const now = this.nowFn();
    const guard = this.validateActiveBoardAction(
      playerId,
      roundId,
      row,
      col,
      now,
      true,
    );
    if (!guard.ok) return guard;
    const { state, board, player } = guard;

    if (!board.minesGenerated) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '雷区尚未展开，无法执行和弦快开',
      };
    }

    const idx = toMinesweeperCellIndex(row, col, board.cols);
    const centerCell = board.cells[idx];
    if (!centerCell || centerCell.s !== 'R' || centerCell.n <= 0) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '仅可对已翻开的数字格执行和弦快开',
      };
    }

    const neighbors = collectNeighborIndices(row, col, board.rows, board.cols);
    let confirmedMines = 0;
    const hiddenNeighbors: number[] = [];

    for (const nIdx of neighbors) {
      const nCell = board.cells[nIdx];
      if (!nCell) continue;
      if (nCell.s === 'F' || nCell.s === 'X') {
        confirmedMines += 1;
      } else if (nCell.s === 'H') {
        hiddenNeighbors.push(nIdx);
      }
    }

    if (confirmedMines !== centerCell.n) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '周围已确认雷旗数尚未达到该格数字，无法和弦快开',
      };
    }

    if (hiddenNeighbors.length === 0) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '周围已无未翻开的格子',
      };
    }

    // 防御性检查：若存在未标雷则按踩雷结算
    for (const nIdx of hiddenNeighbors) {
      if (board.mines[nIdx] === 1) {
        return this.applyMineExplosion(state, board, player, nIdx, now);
      }
    }

    const changedCells = this.bfsRevealFromSeeds(
      board,
      hiddenNeighbors,
      playerId,
    );
    board.revealedSafeCount += changedCells.length;
    player.safeCellsClaimed += changedCells.length;
    player.combo += 1;

    const pointsDelta = computeSafeRevealPoints(
      changedCells.length,
      player.combo,
    );
    player.score += pointsDelta;

    const clearedAllSafe = board.revealedSafeCount >= board.totalSafeCells;
    if (state.config.mode === 'race' && clearedAllSafe) {
      player.finishedAt = now;
    }

    this.emitDelta(
      state,
      board,
      player,
      'chord',
      pointsDelta,
      changedCells,
      null,
      null,
      now,
    );

    if (clearedAllSafe) {
      this.enterResult(
        state.config.mode === 'race' ? 'race_finished' : 'all_safe_cleared',
        now,
      );
    }

    return { ok: true };
  }

  moveCursor(
    playerId: string,
    roundId: string,
    row: number,
    col: number,
  ): GamePluginCommandOutcome {
    const now = this.nowFn();
    const guard = this.validateActiveBoardAction(
      playerId,
      roundId,
      row,
      col,
      now,
      false,
    );
    if (!guard.ok) return guard;
    const { state, player } = guard;

    if (state.config.mode !== 'territory') {
      return { ok: true };
    }

    player.cursor = { row, col, timestamp: now };

    if (
      player.lastCursorBroadcastAt !== null &&
      now - player.lastCursorBroadcastAt < this.cursorThrottleMs
    ) {
      return { ok: true };
    }

    player.lastCursorBroadcastAt = now;

    // 仅发轻量 plugin_event，绝不触发全量快照广播
    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: MEGA_MINESWEEPER_GAME_ID,
      kind: 'minesweeper_cursor',
      payload: {
        roundId: state.roundId,
        playerId,
        nickname: this.memberNickname(playerId, player.nickname),
        colorIndex: this.memberColorIndex(playerId, player.colorIndex),
        row,
        col,
        timestamp: now,
      },
    });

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
      messageZh: '已返回准备大厅，可调整模式或开启新一局扫雷',
      resetLobbyReadiness: true,
    };
  }

  /**
   * 严格零透视快照投影：
   * - PLAYING 阶段仅输出公开格子数组 `{ s: 'H' } | { s: 'R', n, o } | { s: 'F', o } | { s: 'X', o }`；
   * - `revealedMineIndices` 在 LOBBY 与 PLAYING 阶段恒为 `[]`，仅 RESULT 阶段公开全部地雷扁平索引；
   * - 竞速模式下仅返回 `forPlayerId` 自己的独立雷盘，绝不暴露对手任何格子状态。
   */
  projectSnapshot(forPlayerId: string): MegaMinesweeperSnapshot {
    const state = this.roundState;
    const now = this.nowFn();

    if (!state) {
      const lobbyPlayers: MegaMinesweeperPlayerView[] = this.host
        .getMembers()
        .map((m, idx) => ({
          rank: idx + 1,
          playerId: m.playerId,
          nickname: m.nickname,
          colorIndex: m.colorIndex,
          score: 0,
          combo: 0,
          comboMultiplier: 1.0,
          safeCellsClaimed: 0,
          flagsCorrect: 0,
          wrongFlags: 0,
          minesHit: 0,
          progressPercent: 0,
          stunnedUntil: null,
          finishedAt: null,
        }));

      return {
        phase: 'LOBBY',
        roundId: null,
        config: { ...this.config },
        phaseStartedAt: null,
        phaseEndsAt: null,
        myPlayerId: forPlayerId,
        board: null,
        players: lobbyPlayers,
        cursors: [],
        revealedMineIndices: [],
        endReason: null,
        winnerPlayerId: null,
        winnerPlayerIds: [],
      };
    }

    const board = this.resolveBoardForPlayer(state, forPlayerId);
    const boardSnapshot: MegaMinesweeperBoardSnapshot | null = board
      ? {
          cols: board.cols,
          rows: board.rows,
          mineCount: board.mineCount,
          minesGenerated: board.minesGenerated,
          recommendedStartCell: state.recommendedStartCell
            ? { ...state.recommendedStartCell }
            : null,
          cells: board.cells.map((cell) =>
            cell.s === 'H' ? HIDDEN_CELL : { ...cell },
          ),
          progress: buildBoardProgress(board),
        }
      : null;

    const players = this.buildLeaderboard(state, now);
    const cursors: MegaMinesweeperCursorView[] = [];
    if (state.config.mode === 'territory') {
      for (const p of state.players.values()) {
        if (!p.cursor) continue;
        cursors.push({
          playerId: p.playerId,
          nickname: this.memberNickname(p.playerId, p.nickname),
          colorIndex: this.memberColorIndex(p.playerId, p.colorIndex),
          row: p.cursor.row,
          col: p.cursor.col,
          timestamp: p.cursor.timestamp,
        });
      }
    }

    let revealedMineIndices: number[] = [];
    if (state.phase === 'RESULT') {
      if (state.config.mode === 'territory') {
        if (state.sharedBoard?.minesGenerated) {
          revealedMineIndices = collectMineIndices(state.sharedBoard.mines);
        }
      } else if (state.raceAuthoritativeMines) {
        revealedMineIndices = collectMineIndices(state.raceAuthoritativeMines);
      }
    }

    const winnerPlayerIds =
      state.phase === 'RESULT' ? this.resolveWinnerIds(state, players) : [];

    return {
      phase: state.phase,
      roundId: state.roundId,
      config: { ...state.config },
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
      myPlayerId: forPlayerId,
      board: boardSnapshot,
      players,
      cursors,
      revealedMineIndices,
      endReason: state.endReason,
      winnerPlayerId: winnerPlayerIds[0] ?? null,
      winnerPlayerIds,
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
  }

  // ============================================================
  // 内部辅助方法
  // ============================================================

  private applyBoardOverride(
    base: MegaMinesweeperConfig,
  ): MegaMinesweeperConfig {
    if (!this.boardOverride) return base;
    return {
      ...base,
      rows: this.boardOverride.rows,
      cols: this.boardOverride.cols,
      mineCount: this.boardOverride.mineCount,
    };
  }

  private allocateSeed(): number {
    const fixed = this.fixedSeedProvider?.();
    if (fixed !== undefined) {
      return fixed >>> 0;
    }
    if (this.customRng) {
      return Math.floor(Math.max(0, this.customRng()) * 0xffffffff) >>> 0;
    }
    return crypto.randomBytes(4).readUInt32BE(0);
  }

  private initializeTerritoryMines(
    state: MegaMinesweeperRoundState,
    board: BoardRuntimeState,
    safeCenter: { readonly row: number; readonly col: number },
  ): void {
    const fixedIndices = this.fixedMineIndicesProvider?.({
      mode: 'territory',
      rows: board.rows,
      cols: board.cols,
      mineCount: board.mineCount,
      safeCenter,
    });

    const field = generateAuthoritativeMinefield({
      rows: board.rows,
      cols: board.cols,
      mineCount: board.mineCount,
      rng: this.customRng ?? createSeededRng(state.seed),
      safeCenter,
      fixedMineIndices: fixedIndices,
    });

    board.mines = field.mines;
    board.neighborCounts = field.neighborCounts;
    board.mineCount = field.mineCount;
    board.totalSafeCells = Math.max(0, board.rows * board.cols - field.mineCount);
    board.minesGenerated = true;
  }

  private validateActiveBoardAction(
    playerId: string,
    roundId: string,
    row: number,
    col: number,
    now: number,
    blockWhenStunned: boolean,
  ):
    | {
        readonly ok: true;
        readonly state: MegaMinesweeperRoundState;
        readonly board: BoardRuntimeState;
        readonly player: PlayerRuntimeState;
      }
    | {
        readonly ok: false;
        readonly code:
          | 'INVALID_PHASE'
          | 'STALE_ROUND'
          | 'FORBIDDEN'
          | 'INVALID_TARGET';
        readonly messageZh: string;
      } {
    const state = this.roundState;
    if (!state || state.phase !== 'PLAYING') {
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

    const player = state.players.get(playerId);
    if (!player) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        messageZh: ERROR_MESSAGES.FORBIDDEN,
      };
    }

    if (
      blockWhenStunned &&
      player.stunnedUntil !== null &&
      now < player.stunnedUntil
    ) {
      const remainSec = Math.max(
        1,
        Math.ceil((player.stunnedUntil - now) / 1000),
      );
      return {
        ok: false,
        code: 'FORBIDDEN',
        messageZh: `你正处于踩雷眩晕中，请等待 ${remainSec} 秒后继续操作`,
      };
    }

    const board = this.resolveBoardForPlayer(state, playerId);
    if (!board || !isInBounds(row, col, board.rows, board.cols)) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: ERROR_MESSAGES.INVALID_TARGET,
      };
    }

    return { ok: true, state, board, player };
  }

  private resolveBoardForPlayer(
    state: MegaMinesweeperRoundState,
    playerId: string,
  ): BoardRuntimeState | null {
    if (state.config.mode === 'territory') {
      return state.sharedBoard;
    }
    return state.raceBoards.get(playerId) ?? null;
  }

  private bfsRevealFromSeeds(
    board: BoardRuntimeState,
    seedIndices: readonly number[],
    ownerPlayerId: string,
  ): MegaMinesweeperCellDelta[] {
    const changed: MegaMinesweeperCellDelta[] = [];
    const queue: number[] = [];

    for (const seedIdx of seedIndices) {
      const cell = board.cells[seedIdx];
      if (!cell || cell.s !== 'H' || board.mines[seedIdx] === 1) continue;
      const n = board.neighborCounts[seedIdx] ?? 0;
      const revealed: MegaMinesweeperCellView = { s: 'R', n, o: ownerPlayerId };
      board.cells[seedIdx] = revealed;
      changed.push({ idx: seedIdx, cell: revealed });
      queue.push(seedIdx);
    }

    let head = 0;
    while (head < queue.length) {
      const currIdx = queue[head++]!;
      const currCount = board.neighborCounts[currIdx] ?? 0;
      if (currCount !== 0) continue;

      const { row, col } = fromMinesweeperCellIndex(currIdx, board.cols);
      for (let dr = -1; dr <= 1; dr++) {
        const nr = row + dr;
        if (nr < 0 || nr >= board.rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nc = col + dc;
          if (nc < 0 || nc >= board.cols) continue;
          const nIdx = nr * board.cols + nc;
          const nCell = board.cells[nIdx];
          if (!nCell || nCell.s !== 'H' || board.mines[nIdx] === 1) continue;
          const nCount = board.neighborCounts[nIdx] ?? 0;
          const revealed: MegaMinesweeperCellView = {
            s: 'R',
            n: nCount,
            o: ownerPlayerId,
          };
          board.cells[nIdx] = revealed;
          changed.push({ idx: nIdx, cell: revealed });
          if (nCount === 0) {
            queue.push(nIdx);
          }
        }
      }
    }

    return changed;
  }

  private applyMineExplosion(
    state: MegaMinesweeperRoundState,
    board: BoardRuntimeState,
    player: PlayerRuntimeState,
    mineIdx: number,
    now: number,
  ): GamePluginCommandOutcome {
    const explodedCell: MegaMinesweeperCellView = {
      s: 'X',
      o: player.playerId,
    };
    board.cells[mineIdx] = explodedCell;
    board.explodedMineCount += 1;

    const isTerritory = state.config.mode === 'territory';
    const penalty = isTerritory
      ? MEGA_MINESWEEPER_TERRITORY_MINE_PENALTY
      : MEGA_MINESWEEPER_RACE_MINE_PENALTY;
    const stunMs =
      this.stunDurationMsOverride ??
      (isTerritory
        ? MEGA_MINESWEEPER_TERRITORY_STUN_MS
        : MEGA_MINESWEEPER_RACE_STUN_MS);

    player.score += penalty;
    player.combo = 0;
    player.minesHit += 1;
    player.stunnedUntil = now + stunMs;

    const { row, col } = fromMinesweeperCellIndex(mineIdx, board.cols);
    const explosion: MegaMinesweeperExplosionEffect = {
      idx: mineIdx,
      row,
      col,
      playerId: player.playerId,
      stunnedUntil: player.stunnedUntil,
    };

    this.emitDelta(
      state,
      board,
      player,
      'mine_exploded',
      penalty,
      [{ idx: mineIdx, cell: explodedCell }],
      explosion,
      null,
      now,
    );

    if (
      isTerritory &&
      board.flaggedMineCount + board.explodedMineCount >= board.mineCount
    ) {
      this.enterResult('all_mines_resolved', now);
    }

    const stunSec = Math.max(1, Math.round(stunMs / 1000));
    return {
      ok: true,
      messageZh: `触发地雷！${penalty} 分并眩晕 ${stunSec} 秒`,
    };
  }

  private emitDelta(
    state: MegaMinesweeperRoundState,
    board: BoardRuntimeState,
    actor: PlayerRuntimeState,
    action: MegaMinesweeperDeltaAction,
    pointsDelta: number,
    changedCells: readonly MegaMinesweeperCellDelta[],
    explosion: MegaMinesweeperExplosionEffect | null,
    wrongFlag: MegaMinesweeperWrongFlagEffect | null,
    now: number,
  ): void {
    const players = this.buildLeaderboard(state, now);
    const boardProgress = buildBoardProgress(board);
    const actorNickname = this.memberNickname(actor.playerId, actor.nickname);
    const actorColorIndex = this.memberColorIndex(
      actor.playerId,
      actor.colorIndex,
    );

    const deltaPayload: Record<string, unknown> = {
      roundId: state.roundId,
      mode: state.config.mode,
      action,
      actorPlayerId: actor.playerId,
      actorNickname,
      actorColorIndex,
      pointsDelta,
      changedCells,
      explosion,
      wrongFlag,
      boardProgress,
      players,
      timestamp: now,
    };

    if (state.config.mode === 'territory') {
      this.host.broadcastEvent({
        event: 'plugin_event',
        gameId: MEGA_MINESWEEPER_GAME_ID,
        kind: 'minesweeper_delta',
        payload: deltaPayload,
      });
      return;
    }

    // 竞速模式：仅给操作者本人发局部格子 delta，给其余对手仅发进度榜（杜绝跨玩家透视）
    this.host.sendToPlayer(actor.playerId, {
      event: 'plugin_event',
      gameId: MEGA_MINESWEEPER_GAME_ID,
      kind: 'minesweeper_delta',
      payload: deltaPayload,
    });

    const raceProgressPayload: Record<string, unknown> = {
      roundId: state.roundId,
      actorPlayerId: actor.playerId,
      action,
      pointsDelta,
      players,
      timestamp: now,
    };

    for (const pid of state.participantIds) {
      if (pid === actor.playerId) continue;
      this.host.sendToPlayer(pid, {
        event: 'plugin_event',
        gameId: MEGA_MINESWEEPER_GAME_ID,
        kind: 'minesweeper_race_progress',
        payload: raceProgressPayload,
      });
    }
  }

  private enterResult(reason: MegaMinesweeperEndReason, now: number): void {
    const state = this.roundState;
    if (!state || state.phase === 'RESULT') return;

    this.clearTimers();
    state.phase = 'RESULT';
    state.phaseStartedAt = now;
    state.phaseEndsAt = null;
    state.endReason = reason;

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'RESULT',
      phaseStartedAt: now,
      phaseEndsAt: null,
    });
    this.host.broadcastSnapshots();
  }

  private buildLeaderboard(
    state: MegaMinesweeperRoundState,
    now: number,
  ): MegaMinesweeperPlayerView[] {
    const entries = [...state.players.values()].map((p) => {
      let progressPercent = 0;
      let revealedSafeForRank = p.safeCellsClaimed;

      if (state.config.mode === 'territory') {
        const denom = state.sharedBoard?.totalSafeCells ?? 0;
        progressPercent = roundPercent(p.safeCellsClaimed, denom);
      } else {
        const raceBoard = state.raceBoards.get(p.playerId);
        revealedSafeForRank = raceBoard?.revealedSafeCount ?? 0;
        progressPercent = roundPercent(
          revealedSafeForRank,
          raceBoard?.totalSafeCells ?? 0,
        );
      }

      return {
        player: p,
        revealedSafeForRank,
        progressPercent,
      };
    });

    entries.sort((a, b) => {
      if (state.config.mode === 'race') {
        const aDone = a.player.finishedAt !== null;
        const bDone = b.player.finishedAt !== null;
        if (aDone !== bDone) return aDone ? -1 : 1;
        if (aDone && bDone && a.player.finishedAt !== b.player.finishedAt) {
          return (a.player.finishedAt ?? 0) - (b.player.finishedAt ?? 0);
        }
        if (b.revealedSafeForRank !== a.revealedSafeForRank) {
          return b.revealedSafeForRank - a.revealedSafeForRank;
        }
        if (b.player.score !== a.player.score) {
          return b.player.score - a.player.score;
        }
      } else {
        if (b.player.score !== a.player.score) {
          return b.player.score - a.player.score;
        }
        if (b.player.safeCellsClaimed !== a.player.safeCellsClaimed) {
          return b.player.safeCellsClaimed - a.player.safeCellsClaimed;
        }
      }

      if (b.player.flagsCorrect !== a.player.flagsCorrect) {
        return b.player.flagsCorrect - a.player.flagsCorrect;
      }
      if (a.player.minesHit !== b.player.minesHit) {
        return a.player.minesHit - b.player.minesHit;
      }
      return a.player.orderIndex - b.player.orderIndex;
    });

    return entries.map((entry, idx) => {
      const p = entry.player;
      const activeStunnedUntil =
        p.stunnedUntil !== null && p.stunnedUntil > now ? p.stunnedUntil : null;
      return {
        rank: idx + 1,
        playerId: p.playerId,
        nickname: this.memberNickname(p.playerId, p.nickname),
        colorIndex: this.memberColorIndex(p.playerId, p.colorIndex),
        score: p.score,
        combo: p.combo,
        comboMultiplier: computeComboMultiplier(p.combo),
        safeCellsClaimed: p.safeCellsClaimed,
        flagsCorrect: p.flagsCorrect,
        wrongFlags: p.wrongFlags,
        minesHit: p.minesHit,
        progressPercent: entry.progressPercent,
        stunnedUntil: activeStunnedUntil,
        finishedAt: p.finishedAt,
      };
    });
  }

  private resolveWinnerIds(
    state: MegaMinesweeperRoundState,
    ranked: readonly MegaMinesweeperPlayerView[],
  ): string[] {
    const top = ranked[0];
    if (!top) return [];

    if (state.config.mode === 'race') {
      return ranked
        .filter(
          (p) =>
            p.finishedAt === top.finishedAt &&
            p.progressPercent === top.progressPercent &&
            p.score === top.score &&
            p.flagsCorrect === top.flagsCorrect &&
            p.minesHit === top.minesHit,
        )
        .map((p) => p.playerId);
    }

    return ranked
      .filter(
        (p) =>
          p.score === top.score &&
          p.safeCellsClaimed === top.safeCellsClaimed &&
          p.flagsCorrect === top.flagsCorrect &&
          p.minesHit === top.minesHit,
      )
      .map((p) => p.playerId);
  }

  private clearTimers(): void {
    if (this.roundTimer !== null) {
      clearTimeout(this.roundTimer);
      this.roundTimer = null;
    }
  }

  private memberNickname(playerId: string, fallback: string): string {
    const member = this.host
      .getMembers()
      .find((m) => m.playerId === playerId);
    return member?.nickname ?? fallback;
  }

  private memberColorIndex(playerId: string, fallback: number): number {
    const member = this.host
      .getMembers()
      .find((m) => m.playerId === playerId);
    return member?.colorIndex ?? fallback;
  }
}
