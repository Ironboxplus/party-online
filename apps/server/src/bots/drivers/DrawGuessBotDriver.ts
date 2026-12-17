import crypto from 'node:crypto';
import type { DrawGuessSnapshot, DrawStroke, RoomChatMessage } from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import {
  RoomActionLedger,
  formatRecentChat,
  personaHeaderZh,
  pickRandom,
  randInt,
  renderDrawStrokesToPngDataUrl,
} from './shared.js';

function asDrawGuess(game: Record<string, unknown>): DrawGuessSnapshot | null {
  return typeof game.phase === 'string' && Array.isArray(game.strokes) && typeof game.turnIndex === 'number'
    ? (game as unknown as DrawGuessSnapshot)
    : null;
}

/** 根据词类生成简单可辨识的多笔画简笔画（后续也可让模型输出多段归一化点集）。 */
function buildFallbackSketch(wordText: string, category: string): Array<{ color: string; width: number; points: Array<{ x: number; y: number }> }> {
  const circle = (cx: number, cy: number, rx: number, ry: number, steps = 16) =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const a = (i / steps) * Math.PI * 2;
      return { x: Math.min(0.95, Math.max(0.05, cx + Math.cos(a) * rx)), y: Math.min(0.95, Math.max(0.05, cy + Math.sin(a) * ry)) };
    });

  if (category === '动物' || /猫|狗|兔|熊|企鹅|龙|马/.test(wordText)) {
    return [
      { color: '#2b2d42', width: 5, points: circle(0.5, 0.56, 0.19, 0.21) },
      { color: '#2b2d42', width: 5, points: [{ x: 0.35, y: 0.39 }, { x: 0.31, y: 0.2 }, { x: 0.44, y: 0.35 }] },
      { color: '#2b2d42', width: 5, points: [{ x: 0.65, y: 0.39 }, { x: 0.69, y: 0.2 }, { x: 0.56, y: 0.35 }] },
      { color: '#111827', width: 6, points: [{ x: 0.43, y: 0.52 }, { x: 0.435, y: 0.525 }] },
      { color: '#111827', width: 6, points: [{ x: 0.57, y: 0.52 }, { x: 0.575, y: 0.525 }] },
      { color: '#e63946', width: 4, points: [{ x: 0.46, y: 0.63 }, { x: 0.5, y: 0.67 }, { x: 0.54, y: 0.63 }] },
    ];
  }
  if (category === '美食' || /锅|面|杯|茶|堡|糕|瓜/.test(wordText)) {
    return [
      { color: '#d97706', width: 6, points: [{ x: 0.24, y: 0.55 }, { x: 0.3, y: 0.78 }, { x: 0.7, y: 0.78 }, { x: 0.76, y: 0.55 }, { x: 0.24, y: 0.55 }] },
      { color: '#ef4444', width: 5, points: circle(0.5, 0.52, 0.22, 0.08) },
      { color: '#6b7280', width: 4, points: [{ x: 0.38, y: 0.38 }, { x: 0.42, y: 0.26 }, { x: 0.38, y: 0.16 }] },
      { color: '#6b7280', width: 4, points: [{ x: 0.58, y: 0.38 }, { x: 0.62, y: 0.26 }, { x: 0.58, y: 0.16 }] },
    ];
  }
  // 通用建筑/物体/场景轮廓
  return [
    { color: '#1d3557', width: 5, points: [{ x: 0.25, y: 0.78 }, { x: 0.25, y: 0.45 }, { x: 0.75, y: 0.45 }, { x: 0.75, y: 0.78 }, { x: 0.25, y: 0.78 }] },
    { color: '#e63946', width: 5, points: [{ x: 0.2, y: 0.45 }, { x: 0.5, y: 0.18 }, { x: 0.8, y: 0.45 }] },
    { color: '#f59e0b', width: 5, points: circle(0.82, 0.2, 0.07, 0.09, 12) },
  ];
}

export class DrawGuessBotDriver implements GameBotDriver {
  readonly gameId = 'draw-guess' as const;
  private readonly ledger = new RoomActionLedger();
  private readonly lastVisionStrokeCount = new Map<string, number>();

  onSnapshot(ctx: BotDriverContext): void {
    const g = asDrawGuess(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase === 'LOBBY' || g.phase === 'GAME_OVER') return;
    const turnKey = `${g.roundId}:${g.turnIndex}`;

    // 1. 陪玩当画手：选词
    if (g.phase === 'CHOOSING_WORD' && g.isMyTurnToDraw && g.candidateWords.length > 0) {
      if (this.ledger.claim(ctx.roomCode, `choose:${turnKey}:${ctx.bot.playerId}`)) {
        ctx.schedule(ctx.roomCode, `choose:${ctx.bot.playerId}`, randInt(2600, 4400), () => {
          const picked = pickRandom(g.candidateWords)!;
          ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'choose_word', {
            roundId: g.roundId,
            turnIndex: g.turnIndex,
            wordId: picked.id,
          });
        });
      }
      return;
    }

    // 2. 陪玩当画手：逐笔画出简笔画（优先让免费 GLM 生成折线草图，失败回退分类简笔画）
    if (g.phase === 'DRAWING' && g.isMyTurnToDraw && g.mySecretWord) {
      if (this.ledger.claim(ctx.roomCode, `draw:${turnKey}:${ctx.bot.playerId}`)) {
        const secret = g.mySecretWord;
        ctx.schedule(ctx.roomCode, `draw:${ctx.bot.playerId}`, 1800, () =>
          this.drawSketch(ctx, g.roundId!, g.turnIndex, secret.text, secret.category),
        );
      }
      return;
    }

    // 3. 陪玩当猜手：画布笔迹变化时，用免费 glm-4v-flash 看图猜词！
    if (g.phase === 'DRAWING' && !g.isMyTurnToDraw && !g.guessedPlayerIds.includes(ctx.bot.playerId)) {
      this.maybeScheduleVisionGuess(ctx, g, turnKey);
    }
  }

  onPluginEvent(ctx: BotDriverContext, kind: string): void {
    if (kind !== 'canvas_stroke') return;
    const g = asDrawGuess(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase !== 'DRAWING' || g.isMyTurnToDraw || g.guessedPlayerIds.includes(ctx.bot.playerId)) return;
    this.maybeScheduleVisionGuess(ctx, g, `${g.roundId}:${g.turnIndex}`);
  }

  private maybeScheduleVisionGuess(ctx: BotDriverContext, g: DrawGuessSnapshot, turnKey: string): void {
    const strokeCount = g.strokes.length;
    if (strokeCount < 2) return;
    const seenKey = `${ctx.roomCode}:${turnKey}:${ctx.bot.playerId}`;
    const lastSeen = this.lastVisionStrokeCount.get(seenKey) ?? 0;
    if (strokeCount - lastSeen < 2 && !(g.hintRevealed && lastSeen < 1000)) return;
    this.lastVisionStrokeCount.set(seenKey, g.hintRevealed ? Math.max(strokeCount, 1000) : strokeCount);

    ctx.scheduleIfIdle(ctx.roomCode, `guess:${ctx.bot.playerId}`, randInt(1600, 3600), () =>
      this.visionGuess(ctx, g.roundId!, g.turnIndex),
    );
  }

  onChat(ctx: BotDriverContext, message: RoomChatMessage): void {
    const g = asDrawGuess(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase !== 'DRAWING') return;
    if (g.isMyTurnToDraw || g.guessedPlayerIds.includes(ctx.bot.playerId)) return;
    // 真人在公屏给提示或吐槽画作时，立刻触发一次猜词/反应
    if (ctx.snapshot.room.members.find((m) => m.playerId === message.playerId)?.isBot) return;
    ctx.schedule(ctx.roomCode, `guess:${ctx.bot.playerId}`, randInt(1100, 2400), () =>
      this.visionGuess(ctx, g.roundId!, g.turnIndex, message.content),
    );
  }

  onRoomCleanup(roomCode: string): void {
    this.ledger.clear(roomCode);
    for (const k of [...this.lastVisionStrokeCount.keys()]) {
      if (k.startsWith(`${roomCode}:`)) this.lastVisionStrokeCount.delete(k);
    }
  }

  private async drawSketch(
    ctx: BotDriverContext,
    roundId: string,
    turnIndex: number,
    wordText: string,
    category: string,
  ): Promise<void> {
    let strokes = buildFallbackSketch(wordText, category);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt:
        '你是你画我猜画手。请把给定词语拆成 4~6 条简单折线笔画，坐标归一化到 0.1~0.9。只输出 JSON：{"thought":"怎么画","strokes":[{"color":"#222222","points":[{"x":0.3,"y":0.3},{"x":0.7,"y":0.7}]}]}',
      userPrompt: `请画「${wordText}」（类别：${category}），简洁传神即可。`,
      timeoutMs: 6500,
    });
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `作画:${wordText}`, res.thought);
    if (Array.isArray(res?.strokes)) {
      const parsed: typeof strokes = [];
      for (const s of res.strokes.slice(0, 8)) {
        if (!s || typeof s !== 'object') continue;
        const rec = s as { color?: unknown; points?: unknown };
        if (!Array.isArray(rec.points) || rec.points.length < 2) continue;
        const pts = rec.points
          .filter((p): p is { x: number; y: number } => Boolean(p && typeof (p as { x?: unknown }).x === 'number' && typeof (p as { y?: unknown }).y === 'number'))
          .slice(0, 24)
          .map((p) => ({ x: Math.min(0.95, Math.max(0.05, p.x)), y: Math.min(0.95, Math.max(0.05, p.y)) }));
        if (pts.length >= 2) {
          const color = typeof rec.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(rec.color) ? rec.color : '#1f2937';
          parsed.push({ color, width: 5, points: pts });
        }
      }
      if (parsed.length >= 2) strokes = parsed;
    }

    strokes.forEach((st, idx) => {
      ctx.schedule(ctx.roomCode, `stroke:${ctx.bot.playerId}:${idx}`, idx * 850, () => {
        const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
        const g = snap ? asDrawGuess(snap.game) : null;
        if (!g || g.roundId !== roundId || g.turnIndex !== turnIndex || g.phase !== 'DRAWING') return;
        const stroke: DrawStroke = {
          id: `bs-${crypto.randomBytes(4).toString('hex')}`,
          tool: 'pen',
          color: st.color,
          width: st.width,
          points: st.points,
        };
        ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'draw_stroke', {
          roundId,
          turnIndex,
          stroke,
        });
      });
    });
  }

  private async visionGuess(ctx: BotDriverContext, roundId: string, turnIndex: number, extraHint?: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asDrawGuess(snap.game) : null;
    if (!g || g.roundId !== roundId || g.turnIndex !== turnIndex || g.phase !== 'DRAWING') return;
    if (g.isMyTurnToDraw || g.guessedPlayerIds.includes(ctx.bot.playerId) || g.strokes.length === 0) return;

    const png = renderDrawStrokesToPngDataUrl(g.strokes);
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const wrongGuesses = g.recentGuesses
      .filter((x) => x.kind === 'guess')
      .map((x) => `${x.nickname ?? '有人'}:${x.text}`)
      .join('、');
    const hintParts = [
      g.wordLengthHint ? `字数：${g.wordLengthHint}个字` : '',
      g.wordCategoryHint ? `类别：${g.wordCategoryHint}` : '',
      wrongGuesses ? `已猜错的词（不要重复猜）：${wrongGuesses}` : '',
      extraHint ? `刚刚玩家提示：“${extraHint}”` : '',
    ]
      .filter(Boolean)
      .join('；');
    const fullChat = roundMsgs.length > 0 ? `\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, undefined, roundMsgs)}` : '';

    const rawGuess = await ctx.llm.guessImage({
      pngDataUrl: png,
      prompt: `${personaHeaderZh(ctx.bot)} 你在玩你画我猜，看这幅简笔画猜一个中文词语。${hintParts ? `线索：${hintParts}。` : ''}${fullChat}\n直接输出你猜的 2~5 字中文词，不要解释也不要标点。`,
    });
    if (!rawGuess) return;
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asDrawGuess(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.turnIndex !== turnIndex || ag.phase !== 'DRAWING' || ag.guessedPlayerIds.includes(ctx.bot.playerId)) return;
    const cleaned = rawGuess.replace(/[。，！？、.!?\s"“”'‘’《》【】]/g, '').slice(0, 12);
    if (!cleaned) return;
    ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '看图猜词', `看画风感觉像是「${cleaned}」`);
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_guess', {
      roundId,
      turnIndex,
      text: cleaned,
    });
  }
}
