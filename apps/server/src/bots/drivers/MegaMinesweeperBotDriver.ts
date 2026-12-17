/**
 * 大屏多人竞技扫雷陪玩驱动：纯算法经典约束传播求解（零透视，仅读公开格子 H/R/F），
 * 复用 @online/shared 坐标索引函数，零 API 费用，按难度控制操作节奏与失误率。
 */
import {
  fromMinesweeperCellIndex,
  toMinesweeperCellIndex,
  type MegaMinesweeperSnapshot,
  type RoomChatMessage,
} from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import { formatOwnRoundThoughts, formatRecentChat, personaHeaderZh, pickRandom, randInt } from './shared.js';

function asMine(game: Record<string, unknown>): MegaMinesweeperSnapshot | null {
  return typeof game.phase === 'string' && typeof game.board === 'object' && game.board !== null && Array.isArray(game.players)
    ? (game as unknown as MegaMinesweeperSnapshot)
    : null;
}

const DIRS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
] as const;

export class MegaMinesweeperBotDriver implements GameBotDriver {
  readonly gameId = 'mega-minesweeper' as const;

  onSnapshot(ctx: BotDriverContext): void {
    const g = asMine(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase !== 'PLAYING') {
      ctx.clearRoomTimers(ctx.roomCode, `ms:${ctx.bot.playerId}`);
      return;
    }
    const me = g.players.find((p) => p.playerId === ctx.bot.playerId);
    if (!me) return;

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const openingGrace = roundStart > 0 ? Math.max(0, 2400 - (Date.now() - roundStart)) : 0;
    const delay = Math.max(this.nextDelay(ctx.bot.difficulty, me.stunnedUntil), openingGrace);
    // 扫雷 PLAYING 期只推增量事件不推快照，由 scheduleIfIdle + takeStep 末尾自续约持续扫雷
    ctx.scheduleIfIdle(ctx.roomCode, `ms:${ctx.bot.playerId}`, delay, () => this.takeStep(ctx, g.roundId!));
  }

  private nextDelay(difficulty: BotDriverContext['bot']['difficulty'], stunnedUntil: number | null): number {
    const now = Date.now();
    const stunWait = stunnedUntil && stunnedUntil > now ? stunnedUntil - now + 200 : 0;
    const stepMs =
      difficulty === 'master'
        ? randInt(420, 680)
        : difficulty === 'rookie'
          ? randInt(1250, 1850)
          : randInt(750, 1150);
    return Math.max(stepMs, stunWait);
  }

  onChat(ctx: BotDriverContext, message: RoomChatMessage): void {
    const g = asMine(ctx.snapshot.game);
    if (!g || g.phase !== 'PLAYING') return;
    if (ctx.snapshot.room.members.find((m) => m.playerId === message.playerId)?.isBot) return;
    if (!message.content.includes(ctx.bot.nickname) && Math.random() > 0.35) return;

    const roundId = g.roundId;
    ctx.schedule(ctx.roomCode, `ms_chat:${ctx.bot.playerId}`, randInt(1000, 2400), async () => {
      const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
      const cg = snap ? asMine(snap.game) : null;
      if (!cg || cg.roundId !== roundId || cg.phase !== 'PLAYING') return;
      const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
      const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
      const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
      const standings = cg.players.map((p) => `${p.nickname}(${p.score}分)`).join('、');
      const res = await ctx.llm.completeJson({
        difficulty: ctx.bot.difficulty,
        systemPrompt: `${personaHeaderZh(ctx.bot)} 你们正在玩大屏多人竞技扫雷，真人刚发了言。可选择 silent(专心扫雷不理) 或 speak(简短回一句20字内)。输出 JSON：{"thought":"想法","decision":"silent|speak","chat":"回复"}`,
        userPrompt: `当前比分：${standings}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, undefined, roundMsgs)}${ownThoughts}\n刚刚「${message.nickname}」说：“${message.content}”`,
      });
      const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
      const ag = afterSnap ? asMine(afterSnap.game) : null;
      if (!ag || ag.roundId !== roundId || ag.phase !== 'PLAYING') return;
      if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '扫雷', res.thought);
      if (res?.decision === 'speak' && typeof res.chat === 'string' && res.chat.trim()) {
        ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, res.chat.trim());
      }
    });
  }

  private takeStep(ctx: BotDriverContext, roundId: string): void {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asMine(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'PLAYING') return;
    const me = g.players.find((p) => p.playerId === ctx.bot.playerId);
    if (!me || !g.board) return;
    if (me.stunnedUntil !== null && me.stunnedUntil > Date.now()) {
      ctx.scheduleIfIdle(ctx.roomCode, `ms:${ctx.bot.playerId}`, this.nextDelay(ctx.bot.difficulty, me.stunnedUntil), () =>
        this.takeStep(ctx, roundId),
      );
      return;
    }

    const { rows, cols, cells } = g.board;
    const safeReveal: number[] = [];
    const certainMines: number[] = [];
    const hiddenCells: number[] = [];

    for (let idx = 0; idx < cells.length; idx += 1) {
      const cell = cells[idx]!;
      if (cell.s === 'H') {
        hiddenCells.push(idx);
        continue;
      }
      if (cell.s !== 'R' || cell.n <= 0) continue;
      const { row, col } = fromMinesweeperCellIndex(idx, cols);
      const hiddenNeighbors: number[] = [];
      let flaggedCount = 0;
      for (const [dr, dc] of DIRS) {
        const nr = row + dr;
        const nc = col + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nIdx = toMinesweeperCellIndex(nr, nc, cols);
        const nb = cells[nIdx]!;
        if (nb.s === 'H') hiddenNeighbors.push(nIdx);
        else if (nb.s === 'F' || nb.s === 'X') flaggedCount += 1;
      }
      if (hiddenNeighbors.length === 0) continue;
      if (flaggedCount === cell.n) {
        for (const h of hiddenNeighbors) safeReveal.push(h);
      } else if (flaggedCount + hiddenNeighbors.length === cell.n) {
        for (const h of hiddenNeighbors) certainMines.push(h);
      }
    }

    if (hiddenCells.length === 0) return;

    const useSmart = ctx.bot.difficulty !== 'rookie' || Math.random() < 0.55;
    let action: 'reveal_cell' | 'toggle_flag' = 'reveal_cell';
    let targetIdx: number;

    if (useSmart && safeReveal.length > 0) {
      action = 'reveal_cell';
      targetIdx = pickRandom(safeReveal)!;
    } else if (useSmart && certainMines.length > 0 && Math.random() < 0.7) {
      action = 'toggle_flag';
      targetIdx = pickRandom(certainMines)!;
    } else {
      action = 'reveal_cell';
      targetIdx = pickRandom(hiddenCells)!;
    }

    const { row, col } = fromMinesweeperCellIndex(targetIdx, cols);
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'move_cursor', { roundId, row, col });
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, action, { roundId, row, col });

    // 自续约下一步扫雷动作，直到本局结束
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asMine(afterSnap.game) : null;
    const am = ag?.players.find((p) => p.playerId === ctx.bot.playerId);
    if (ag && ag.roundId === roundId && ag.phase === 'PLAYING' && am) {
      ctx.scheduleIfIdle(ctx.roomCode, `ms:${ctx.bot.playerId}`, this.nextDelay(ctx.bot.difficulty, am.stunnedUntil), () =>
        this.takeStep(ctx, roundId),
      );
    }
  }
}
