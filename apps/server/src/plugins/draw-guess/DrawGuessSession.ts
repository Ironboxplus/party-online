/**
 * 「你画我猜（Draw & Guess）」单房间对局状态机。
 *
 * 隐私、防剧透与实时画板保障：
 * 1. CHOOSING_WORD 仅向画手私发 3 个候选词，非画手恒为 []；
 * 2. DRAWING 仅向画手私发当前答案词，非画手恒为 null；过半时间才公开字数与类别提示；
 * 3. 画手提交 draw_stroke / undo_stroke / clear_canvas 通过 plugin_event 实时增量广播，
 *    同时完整保存在回合状态中，保证断线重连 100% 恢复画布；
 * 4. submit_guess 命中后按剩余时间比例给猜词者 30–100 分、画手加鼓励分，全房仅广播「猜中了」绝不泄露答案；
 *    未命中但包含答案子串时自动打码为星号防剧透；
 * 5. 除画手外全员猜中或超时进 TURN_REVEAL，全部轮次结束后进 GAME_OVER 排行榜，destroy() 释放全部定时器。
 */

import crypto from 'node:crypto';
import {
  DRAW_GUESS_GAME_ID,
  DRAW_GUESS_WORDS,
  DRAW_MAX_STROKES_PER_TURN,
  ERROR_MESSAGES,
  createMediaPolicy,
  findDrawGuessWord,
  normalizeCompactAnswer,
  normalizeUserText,
  type DrawGuessFeedEntry,
  type DrawGuessPhase,
  type DrawGuessScoreEntry,
  type DrawGuessSnapshot,
  type DrawGuessWord,
  type DrawStroke,
  type MediaPolicy,
} from '@online/shared';
import type {
  GamePluginCommandOutcome,
  GamePluginHost,
} from '../../platform/GamePlugin.js';

export interface DrawGuessTimingConfig {
  readonly chooseWordDurationMs: number;
  readonly drawDurationMs: number;
  readonly turnRevealDurationMs: number;
}

export const DEFAULT_DRAW_GUESS_TIMING: DrawGuessTimingConfig = {
  chooseWordDurationMs: 15_000,
  drawDurationMs: 60_000,
  turnRevealDurationMs: 5_000,
};

export interface DrawGuessSessionOptions {
  readonly timing?: Partial<DrawGuessTimingConfig>;
  readonly rng?: () => number;
  /** 测试专用：按顺序提供候选词 ID 序列（每回合消耗 3 个）。 */
  readonly fixedWordSequenceProvider?: () => readonly string[] | undefined;
}

const MAX_RECENT_GUESSES = 40;
const DRAWER_BONUS_PER_CORRECT_GUESS = 20;

interface PlayerScoreState {
  score: number;
  guessedCount: number;
}

interface DrawGuessRoundState {
  readonly roundId: string;
  phase: Exclude<DrawGuessPhase, 'LOBBY'>;
  readonly participantIds: readonly string[];
  readonly turnOrder: readonly string[];
  turnIndex: number;
  phaseStartedAt: number | null;
  phaseEndsAt: number | null;
  candidateWords: DrawGuessWord[];
  currentWord: DrawGuessWord | null;
  hintRevealed: boolean;
  strokes: DrawStroke[];
  readonly guessedPlayerIds: Set<string>;
  readonly recentGuesses: DrawGuessFeedEntry[];
  readonly scores: Map<string, PlayerScoreState>;
  readonly usedWordIds: Set<string>;
  readonly fixedWordQueue: string[];
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 防剧透过滤：先用 normalizeUserText 剥离零宽字符与 BiDi 控制符，
 * 若未命中的猜测文本包含答案词（含去空格/去隐形字符后包含），自动替换为星号。
 */
function sanitizeGuessAgainstSecret(
  rawText: string,
  secretWord: string,
): { text: string; masked: boolean } {
  const cleanedText = normalizeUserText(rawText);
  const cleanedSecret = normalizeUserText(secretWord);
  const normSecret = normalizeCompactAnswer(secretWord);
  if (!normSecret) return { text: cleanedText, masked: false };

  const mask = '＊'.repeat(cleanedSecret.length);
  const directPattern = new RegExp(escapeRegExp(cleanedSecret), 'gi');
  if (directPattern.test(cleanedText)) {
    return {
      text: cleanedText.replace(directPattern, mask),
      masked: true,
    };
  }

  // 若玩家在答案字之间插入空格或隐形字符（如「大 熊 猫」「大\u200B熊猫」）试图绕过过滤，直接打码
  if (normalizeCompactAnswer(cleanedText).includes(normSecret)) {
    return {
      text: mask,
      masked: true,
    };
  }

  return { text: cleanedText, masked: false };
}

export class DrawGuessSession {
  private readonly host: GamePluginHost;
  private readonly timing: DrawGuessTimingConfig;
  private readonly rng: () => number;
  private readonly fixedWordSequenceProvider?: () =>
    | readonly string[]
    | undefined;
  private readonly mediaPolicy: MediaPolicy;

  private roundState: DrawGuessRoundState | null = null;
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private hintTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(host: GamePluginHost, options: DrawGuessSessionOptions = {}) {
    this.host = host;
    this.timing = {
      ...DEFAULT_DRAW_GUESS_TIMING,
      ...options.timing,
    };
    this.rng = options.rng ?? Math.random;
    this.fixedWordSequenceProvider = options.fixedWordSequenceProvider;
    this.mediaPolicy = createMediaPolicy({
      canPublishAudio: true,
      canPublishVideo: false,
      canPublishScreen: false,
      canSubscribe: true,
      reason: 'OPEN_MIC',
    });
  }

  getPhase(): DrawGuessPhase {
    return this.roundState?.phase ?? 'LOBBY';
  }

  isRoundActive(): boolean {
    return this.roundState !== null && this.roundState.phase !== 'GAME_OVER';
  }

  getMediaPolicy(): MediaPolicy {
    return this.mediaPolicy;
  }

  /**
   * 绘画阶段对房间公屏文字聊天复用防剧透打码（覆盖画手、已猜中者与所有成员），
   * 彻底封堵通过房间公共聊天窗泄露答案词的渠道。
   */
  sanitizeRoomChat(
    _playerId: string,
    content: string,
  ): { readonly allow: true; readonly content: string } {
    const state = this.roundState;
    if (state && state.phase === 'DRAWING' && state.currentWord) {
      const safe = sanitizeGuessAgainstSecret(content, state.currentWord.text);
      return { allow: true, content: safe.text };
    }
    return { allow: true, content };
  }

  startRound(roundsPerPlayer = 1): GamePluginCommandOutcome {
    if (this.roundState !== null) {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    const members = this.host.getMembers();
    if (members.length < 2 || members.length > 8) {
      return {
        ok: false,
        code: 'INVALID_PLAYER_COUNT',
        messageZh: '你画我猜需要 2 至 8 位玩家才能开始对局',
      };
    }

    this.clearTimers();

    const participantIds = members.map((m) => m.playerId);
    const turnOrder: string[] = [];
    for (let cycle = 0; cycle < roundsPerPlayer; cycle++) {
      for (const pid of participantIds) {
        turnOrder.push(pid);
      }
    }

    const scores = new Map<string, PlayerScoreState>();
    for (const pid of participantIds) {
      scores.set(pid, { score: 0, guessedCount: 0 });
    }

    const fixedWordQueue = [
      ...(this.fixedWordSequenceProvider?.() ?? []),
    ];

    this.roundState = {
      roundId: crypto.randomUUID(),
      phase: 'CHOOSING_WORD',
      participantIds,
      turnOrder,
      turnIndex: 0,
      phaseStartedAt: null,
      phaseEndsAt: null,
      candidateWords: [],
      currentWord: null,
      hintRevealed: false,
      strokes: [],
      guessedPlayerIds: new Set<string>(),
      recentGuesses: [],
      scores,
      usedWordIds: new Set<string>(),
      fixedWordQueue,
    };

    this.host.applyMediaPolicy(
      createMediaPolicy({
        canPublishAudio: true,
        canPublishVideo: false,
        canPublishScreen: false,
        canSubscribe: true,
        reason: 'OPEN_MIC',
      }),
    );

    this.beginTurn(0);
    return { ok: true, messageZh: '你画我猜已开始，等待首轮画手选词' };
  }

  private beginTurn(turnIndex: number): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimers();

    if (turnIndex >= state.turnOrder.length) {
      this.enterGameOver();
      return;
    }

    const now = Date.now();
    const endsAt = now + this.timing.chooseWordDurationMs;
    state.turnIndex = turnIndex;
    state.phase = 'CHOOSING_WORD';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.candidateWords = this.drawThreeCandidateWords(state);
    state.currentWord = null;
    state.hintRevealed = false;
    state.strokes = [];
    state.guessedPlayerIds.clear();
    state.recentGuesses.length = 0;

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'CHOOSING_WORD',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.phaseTimer = setTimeout(() => {
      this.phaseTimer = null;
      if (
        this.roundState &&
        this.roundState.phase === 'CHOOSING_WORD' &&
        this.roundState.turnIndex === turnIndex
      ) {
        const autoWord = this.roundState.candidateWords[0];
        if (autoWord) {
          this.enterDrawingWithWord(autoWord);
        }
      }
    }, this.timing.chooseWordDurationMs);
  }

  chooseWord(
    playerId: string,
    roundId: string,
    turnIndex: number,
    wordId: string,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'CHOOSING_WORD') {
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
    if (state.turnIndex !== turnIndex) {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }
    if (this.getCurrentDrawerId(state) !== playerId) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有本回合画手可以选择题目',
      };
    }

    const chosen = state.candidateWords.find((w) => w.id === wordId);
    if (!chosen) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: '请选择本轮提供的 3 个候选词之一',
      };
    }

    this.enterDrawingWithWord(chosen);
    return { ok: true, messageZh: `已选题「${chosen.text}」，请开始作画` };
  }

  private enterDrawingWithWord(word: DrawGuessWord): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimers();
    const now = Date.now();
    const endsAt = now + this.timing.drawDurationMs;
    const activeTurnIndex = state.turnIndex;

    state.phase = 'DRAWING';
    state.currentWord = word;
    state.candidateWords = [];
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;
    state.hintRevealed = false;
    state.strokes = [];
    state.guessedPlayerIds.clear();
    state.recentGuesses.length = 0;

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'DRAWING',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    // 过半时间自动向全房揭示字数与类别防剧透提示
    const hintDelayMs = Math.max(10, Math.floor(this.timing.drawDurationMs / 2));
    this.hintTimer = setTimeout(() => {
      this.hintTimer = null;
      if (
        !this.destroyed &&
        this.roundState &&
        this.roundState.phase === 'DRAWING' &&
        this.roundState.turnIndex === activeTurnIndex &&
        this.roundState.currentWord
      ) {
        this.roundState.hintRevealed = true;
        this.host.broadcastEvent({
          event: 'plugin_event',
          gameId: DRAW_GUESS_GAME_ID,
          kind: 'hint_revealed',
          payload: {
            roundId: this.roundState.roundId,
            turnIndex: activeTurnIndex,
            wordLength: this.roundState.currentWord.text.length,
            wordCategory: this.roundState.currentWord.category,
          },
        });
        this.host.broadcastSnapshots();
      }
    }, hintDelayMs);

    this.phaseTimer = setTimeout(() => {
      this.phaseTimer = null;
      if (
        !this.destroyed &&
        this.roundState &&
        this.roundState.phase === 'DRAWING' &&
        this.roundState.turnIndex === activeTurnIndex
      ) {
        this.enterTurnReveal('timeout');
      }
    }, this.timing.drawDurationMs);
  }

  drawStroke(
    playerId: string,
    roundId: string,
    turnIndex: number,
    stroke: DrawStroke,
  ): GamePluginCommandOutcome {
    const check = this.validateDrawerTurnAction(playerId, roundId, turnIndex);
    if (!check.ok) return check;
    const state = this.roundState!;

    // 按 stroke.id 幂等去重，防止重传导致重复压入画布与重复广播
    if (state.strokes.some((existing) => existing.id === stroke.id)) {
      return { ok: true };
    }

    if (state.strokes.length >= DRAW_MAX_STROKES_PER_TURN) {
      return {
        ok: false,
        code: 'INVALID_MESSAGE',
        messageZh: '当前画布笔迹数已达上限，请先撤销或清空画布',
      };
    }

    state.strokes.push(stroke);
    // 实时轻量增量广播笔迹，同时画布缓存在状态内以供断线重连 100% 恢复
    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: DRAW_GUESS_GAME_ID,
      kind: 'canvas_stroke',
      payload: {
        roundId: state.roundId,
        turnIndex: state.turnIndex,
        stroke,
      },
    });
    return { ok: true };
  }

  undoStroke(
    playerId: string,
    roundId: string,
    turnIndex: number,
  ): GamePluginCommandOutcome {
    const check = this.validateDrawerTurnAction(playerId, roundId, turnIndex);
    if (!check.ok) return check;
    const state = this.roundState!;

    const removed = state.strokes.pop() ?? null;
    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: DRAW_GUESS_GAME_ID,
      kind: 'canvas_undo',
      payload: {
        roundId: state.roundId,
        turnIndex: state.turnIndex,
        removedStrokeId: removed?.id ?? null,
      },
    });
    return { ok: true, messageZh: '已撤销上一笔' };
  }

  clearCanvas(
    playerId: string,
    roundId: string,
    turnIndex: number,
  ): GamePluginCommandOutcome {
    const check = this.validateDrawerTurnAction(playerId, roundId, turnIndex);
    if (!check.ok) return check;
    const state = this.roundState!;

    state.strokes = [];
    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: DRAW_GUESS_GAME_ID,
      kind: 'canvas_clear',
      payload: {
        roundId: state.roundId,
        turnIndex: state.turnIndex,
      },
    });
    return { ok: true, messageZh: '已清空画布' };
  }

  submitGuess(
    playerId: string,
    roundId: string,
    turnIndex: number,
    rawText: string,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'DRAWING' || !state.currentWord) {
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
    if (state.turnIndex !== turnIndex) {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }
    if (!state.participantIds.includes(playerId)) {
      return {
        ok: false,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      };
    }

    const drawerId = this.getCurrentDrawerId(state);
    if (playerId === drawerId) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '当前画手不能参与猜词',
      };
    }
    if (state.guessedPlayerIds.has(playerId)) {
      return {
        ok: false,
        code: 'ACTION_ALREADY_SUBMITTED',
        messageZh: '你本回合已经猜中答案，不能重复得分',
      };
    }

    const cleanedGuess = normalizeUserText(rawText);
    if (cleanedGuess.length === 0) {
      return {
        ok: false,
        code: 'INVALID_MESSAGE',
        messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
      };
    }

    const now = Date.now();
    const nickname = this.memberNickname(playerId);
    const isCorrect =
      normalizeCompactAnswer(cleanedGuess) ===
      normalizeCompactAnswer(state.currentWord.text);

    if (isCorrect) {
      const remainingMs = Math.max(0, (state.phaseEndsAt ?? now) - now);
      const ratio = Math.max(
        0,
        Math.min(1, remainingMs / Math.max(1, this.timing.drawDurationMs)),
      );
      // 剩余时间越多得分越高：30 ~ 100 分
      const pointsAwarded = Math.round(30 + 70 * ratio);

      state.guessedPlayerIds.add(playerId);
      const guesserScore = state.scores.get(playerId);
      if (guesserScore) {
        guesserScore.score += pointsAwarded;
        guesserScore.guessedCount += 1;
      }
      if (drawerId) {
        const drawerScore = state.scores.get(drawerId);
        if (drawerScore) {
          drawerScore.score += DRAWER_BONUS_PER_CORRECT_GUESS;
        }
      }

      // 绝不泄露答案文本！全房仅公告某某猜中了
      const entry: DrawGuessFeedEntry = {
        id: crypto.randomUUID(),
        kind: 'correct',
        playerId,
        nickname,
        text: `「${nickname}」猜中了答案！（+${pointsAwarded} 分）`,
        pointsAwarded,
        timestamp: now,
      };
      this.pushFeedEntry(state, entry);

      this.host.broadcastEvent({
        event: 'plugin_event',
        gameId: DRAW_GUESS_GAME_ID,
        kind: 'guess_correct',
        payload: {
          roundId: state.roundId,
          turnIndex: state.turnIndex,
          playerId,
          nickname,
          pointsAwarded,
        },
      });

      // 除画手外全员猜中 -> 提前进入揭晓
      const nonDrawerCount = state.participantIds.filter(
        (id) => id !== drawerId,
      ).length;
      if (state.guessedPlayerIds.size >= nonDrawerCount) {
        this.enterTurnReveal('all_guessed');
        return {
          ok: true,
          messageZh: `恭喜猜中（+${pointsAwarded} 分），全员已猜中！`,
        };
      }

      this.host.broadcastSnapshots();
      return { ok: true, messageZh: `恭喜猜中答案，获得 +${pointsAwarded} 分！` };
    }

    // 未命中：对含答案子串的猜测文本自动打码防剧透（仅增量广播 plugin_event，不重复放大重发全量 strokes 快照）
    const { text: safeText, masked } = sanitizeGuessAgainstSecret(
      cleanedGuess,
      state.currentWord.text,
    );
    const entry: DrawGuessFeedEntry = {
      id: crypto.randomUUID(),
      kind: 'guess',
      playerId,
      nickname,
      text: safeText,
      masked,
      timestamp: now,
    };
    this.pushFeedEntry(state, entry);

    this.host.broadcastEvent({
      event: 'plugin_event',
      gameId: DRAW_GUESS_GAME_ID,
      kind: 'guess_message',
      payload: {
        roundId: state.roundId,
        turnIndex: state.turnIndex,
        entry,
      },
    });

    return { ok: true, messageZh: masked ? '猜测包含敏感词已自动打码' : '已发送猜测' };
  }

  private enterTurnReveal(reason: 'all_guessed' | 'timeout'): void {
    const state = this.roundState;
    if (this.destroyed || !state || state.phase === 'TURN_REVEAL') return;

    this.clearTimers();
    const now = Date.now();
    const endsAt = now + this.timing.turnRevealDurationMs;
    const finishedTurnIndex = state.turnIndex;

    state.phase = 'TURN_REVEAL';
    state.phaseStartedAt = now;
    state.phaseEndsAt = endsAt;

    if (state.currentWord) {
      this.pushFeedEntry(state, {
        id: crypto.randomUUID(),
        kind: 'system',
        playerId: null,
        nickname: null,
        text:
          reason === 'all_guessed'
            ? `全员猜中！本轮答案是「${state.currentWord.text}」`
            : `时间到！本轮答案是「${state.currentWord.text}」`,
        timestamp: now,
      });
    }

    this.host.broadcastPublicPhaseChanged({
      roundId: state.roundId,
      phase: 'TURN_REVEAL',
      phaseStartedAt: now,
      phaseEndsAt: endsAt,
    });
    this.host.broadcastSnapshots();

    this.phaseTimer = setTimeout(() => {
      this.phaseTimer = null;
      this.beginTurn(finishedTurnIndex + 1);
    }, this.timing.turnRevealDurationMs);
  }

  private enterGameOver(): void {
    const state = this.roundState;
    if (this.destroyed || !state) return;

    this.clearTimers();
    const now = Date.now();
    state.phase = 'GAME_OVER';
    state.phaseStartedAt = now;
    state.phaseEndsAt = null;
    state.candidateWords = [];
    state.currentWord = null;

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

    this.clearTimers();
    this.roundState = null;
    this.host.broadcastSnapshots();
    return {
      ok: true,
      messageZh: '已返回准备大厅，可以开始新一轮你画我猜',
      resetLobbyReadiness: true,
    };
  }

  /**
   * 严格按玩家过滤投影快照：
   * - 非画手在 CHOOSING_WORD / DRAWING 阶段绝不收到 candidateWords 或 mySecretWord；
   * - 完整下发当前回合 strokes 供断线重连 100% 恢复画布。
   */
  projectSnapshot(forPlayerId: string): DrawGuessSnapshot {
    const state = this.roundState;
    if (!state) {
      const lobbyScores: DrawGuessScoreEntry[] = this.host
        .getMembers()
        .map((m, idx) => ({
          rank: idx + 1,
          playerId: m.playerId,
          nickname: m.nickname,
          score: 0,
          guessedCount: 0,
        }));
      return {
        phase: 'LOBBY',
        roundId: null,
        turnIndex: 0,
        totalTurns: 0,
        currentDrawerId: null,
        currentDrawerNickname: null,
        phaseStartedAt: null,
        phaseEndsAt: null,
        myPlayerId: forPlayerId,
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
        scores: lobbyScores,
      };
    }

    const drawerId = this.getCurrentDrawerId(state);
    const isDrawer = drawerId === forPlayerId;

    return {
      phase: state.phase,
      roundId: state.roundId,
      turnIndex: state.turnIndex,
      totalTurns: state.turnOrder.length,
      currentDrawerId: drawerId,
      currentDrawerNickname: drawerId ? this.memberNickname(drawerId) : null,
      phaseStartedAt: state.phaseStartedAt,
      phaseEndsAt: state.phaseEndsAt,
      myPlayerId: forPlayerId,
      isMyTurnToDraw: isDrawer,
      // 候选词仅对画手在选词阶段可见
      candidateWords:
        isDrawer && state.phase === 'CHOOSING_WORD'
          ? [...state.candidateWords]
          : [],
      // 当前答案词仅对画手在绘画阶段可见
      mySecretWord:
        isDrawer && state.phase === 'DRAWING' ? state.currentWord : null,
      // 答案仅在回合揭晓阶段公开
      revealedWord: state.phase === 'TURN_REVEAL' ? state.currentWord : null,
      hintRevealed: state.hintRevealed,
      wordLengthHint:
        state.hintRevealed && state.currentWord
          ? state.currentWord.text.length
          : null,
      wordCategoryHint:
        state.hintRevealed && state.currentWord
          ? state.currentWord.category
          : null,
      strokes: [...state.strokes],
      guessedPlayerIds: [...state.guessedPlayerIds],
      recentGuesses: [...state.recentGuesses],
      scores: this.buildLeaderboard(state),
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
  }

  private validateDrawerTurnAction(
    playerId: string,
    roundId: string,
    turnIndex: number,
  ): GamePluginCommandOutcome {
    const state = this.roundState;
    if (!state || state.phase !== 'DRAWING') {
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
    if (state.turnIndex !== turnIndex) {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }
    if (this.getCurrentDrawerId(state) !== playerId) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: '只有当前画手可以操作画板',
      };
    }
    return { ok: true };
  }

  private drawThreeCandidateWords(state: DrawGuessRoundState): DrawGuessWord[] {
    const picked: DrawGuessWord[] = [];

    // 优先使用测试注入的确定性词序
    while (picked.length < 3 && state.fixedWordQueue.length > 0) {
      const nextId = state.fixedWordQueue.shift()!;
      const word = findDrawGuessWord(nextId);
      if (word && !picked.some((p) => p.id === word.id)) {
        picked.push(word);
        state.usedWordIds.add(word.id);
      }
    }

    if (picked.length < 3) {
      let pool = DRAW_GUESS_WORDS.filter(
        (w) =>
          !state.usedWordIds.has(w.id) && !picked.some((p) => p.id === w.id),
      );
      if (pool.length < 3 - picked.length) {
        state.usedWordIds.clear();
        pool = DRAW_GUESS_WORDS.filter(
          (w) => !picked.some((p) => p.id === w.id),
        );
      }
      const mutablePool = [...pool];
      while (picked.length < 3 && mutablePool.length > 0) {
        const idx = Math.floor(this.rng() * mutablePool.length);
        const [word] = mutablePool.splice(idx, 1);
        if (word) {
          picked.push(word);
          state.usedWordIds.add(word.id);
        }
      }
    }

    return picked;
  }

  private buildLeaderboard(state: DrawGuessRoundState): DrawGuessScoreEntry[] {
    const sorted = [...state.participantIds]
      .map((pid, orderIdx) => {
        const st = state.scores.get(pid) ?? { score: 0, guessedCount: 0 };
        return {
          playerId: pid,
          nickname: this.memberNickname(pid),
          score: st.score,
          guessedCount: st.guessedCount,
          orderIdx,
        };
      })
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.guessedCount !== a.guessedCount) {
          return b.guessedCount - a.guessedCount;
        }
        return a.orderIdx - b.orderIdx;
      });

    return sorted.map((entry, idx) => ({
      rank: idx + 1,
      playerId: entry.playerId,
      nickname: entry.nickname,
      score: entry.score,
      guessedCount: entry.guessedCount,
    }));
  }

  private pushFeedEntry(
    state: DrawGuessRoundState,
    entry: DrawGuessFeedEntry,
  ): void {
    state.recentGuesses.push(entry);
    if (state.recentGuesses.length > MAX_RECENT_GUESSES) {
      state.recentGuesses.shift();
    }
  }

  private getCurrentDrawerId(state: DrawGuessRoundState): string | null {
    if (state.phase === 'GAME_OVER') return null;
    return state.turnOrder[state.turnIndex] ?? null;
  }

  private clearTimers(): void {
    if (this.phaseTimer !== null) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
    if (this.hintTimer !== null) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
  }

  private memberNickname(playerId: string): string {
    return (
      this.host.getMembers().find((m) => m.playerId === playerId)?.nickname ??
      '未知玩家'
    );
  }
}
