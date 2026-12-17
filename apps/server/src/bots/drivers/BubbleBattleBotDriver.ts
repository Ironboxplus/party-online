/**
 * 火拼泡泡龙陪玩驱动：100% 复用 @online/shared 的精确物理弹道引擎（resolveBubbleShot / cloneBubbleGrid），
 * 零 API 费用、毫秒级瞄准发射；真人公屏聊天时偶尔幽默接话。
 */
import {
  BUBBLE_MAX_AIM_ANGLE_RAD,
  BUBBLE_MIN_AIM_ANGLE_RAD,
  cloneBubbleGrid,
  resolveBubbleShot,
  type BubbleBattleSnapshot,
  type RoomChatMessage,
} from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import { formatOwnRoundThoughts, formatRecentChat, personaHeaderZh, randInt } from './shared.js';

function asBubble(game: Record<string, unknown>): BubbleBattleSnapshot | null {
  return typeof game.phase === 'string' && Array.isArray(game.players) && 'difficulty' in game
    ? (game as unknown as BubbleBattleSnapshot)
    : null;
}

export class BubbleBattleBotDriver implements GameBotDriver {
  readonly gameId = 'bubble-battle' as const;

  onSnapshot(ctx: BotDriverContext): void {
    const g = asBubble(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase !== 'PLAYING') {
      ctx.clearRoomTimers(ctx.roomCode, `bb:${ctx.bot.playerId}`);
      return;
    }
    const me = g.players.find((p) => p.playerId === ctx.bot.playerId);
    if (!me || !me.alive) {
      ctx.clearRoomTimers(ctx.roomCode, `bb:${ctx.bot.playerId}`);
      return;
    }

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const openingGrace = roundStart > 0 ? Math.max(0, 2400 - (Date.now() - roundStart)) : 0;
    const cadence = Math.max(this.nextCadence(ctx.bot.difficulty, me.frozenUntil), openingGrace);
    // 用 scheduleIfIdle 防止其他玩家高频开炮快照反复重置本陪玩定时导致饿死
    ctx.scheduleIfIdle(ctx.roomCode, `bb:${ctx.bot.playerId}`, cadence, () => this.fireBestShot(ctx, g.roundId!));
  }

  private nextCadence(difficulty: BotDriverContext['bot']['difficulty'], frozenUntil: number | null | undefined): number {
    const base =
      difficulty === 'master'
        ? randInt(820, 1180)
        : difficulty === 'rookie'
          ? randInt(1900, 2700)
          : randInt(1250, 1750);
    // 冰冻期服务端冷却为 1100ms，留出余量防触发 RATE_LIMITED 停摆
    return frozenUntil && frozenUntil > Date.now() ? Math.max(base, 1250) : base;
  }

  onChat(ctx: BotDriverContext, message: RoomChatMessage): void {
    const g = asBubble(ctx.snapshot.game);
    if (!g || g.phase !== 'PLAYING') return;
    if (ctx.snapshot.room.members.find((m) => m.playerId === message.playerId)?.isBot) return;
    if (!message.content.includes(ctx.bot.nickname) && Math.random() > 0.35) return;

    const roundId = g.roundId;
    ctx.schedule(ctx.roomCode, `bb_chat:${ctx.bot.playerId}`, randInt(1100, 2600), async () => {
      const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
      const cg = snap ? asBubble(snap.game) : null;
      if (!cg || cg.roundId !== roundId || cg.phase !== 'PLAYING') return;
      const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
      const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
      const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
      const standings = cg.players.map((p) => `${p.nickname}(${p.alive ? `${p.score}分` : '已出局'})`).join('、');
      const res = await ctx.llm.completeJson({
        difficulty: ctx.bot.difficulty,
        systemPrompt: `${personaHeaderZh(ctx.bot)} 你们正在激战火拼泡泡龙（同色3消并向对手发攻击行，最后存活获胜），真人刚在公屏说了话。可选择 silent(专心打不理) 或 speak(简短回一句20字内)。输出 JSON：{"thought":"想法","decision":"silent|speak","chat":"回复"}`,
        userPrompt: `当前战况：${standings}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, undefined, roundMsgs)}${ownThoughts}\n刚刚「${message.nickname}」说：“${message.content}”`,
      });
      const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
      const ag = afterSnap ? asBubble(afterSnap.game) : null;
      if (!ag || ag.roundId !== roundId || ag.phase !== 'PLAYING') return;
      if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '泡泡龙', res.thought);
      if (res?.decision === 'speak' && typeof res.chat === 'string' && res.chat.trim()) {
        ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, res.chat.trim());
      }
    });
  }

  private fireBestShot(ctx: BotDriverContext, roundId: string): void {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asBubble(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'PLAYING') return;
    const me = g.players.find((p) => p.playerId === ctx.bot.playerId);
    if (!me || !me.alive) return;

    const samples = ctx.bot.difficulty === 'master' ? 23 : ctx.bot.difficulty === 'rookie' ? 9 : 15;
    let bestAngle = 0;
    let bestSwap = false;
    let bestScore = -1e9;

    const evalKind = (kind: typeof me.currentBubble, swap: boolean) => {
      for (let i = 0; i < samples; i += 1) {
        const ratio = i / (samples - 1);
        const angle = BUBBLE_MIN_AIM_ANGLE_RAD + ratio * (BUBBLE_MAX_AIM_ANGLE_RAD - BUBBLE_MIN_AIM_ANGLE_RAD);
        try {
          const outcome = resolveBubbleShot(cloneBubbleGrid(me.grid), {
            angleRad: angle,
            bubble: kind,
            currentCombo: me.combo,
          });
          const score =
            outcome.poppedCells.length * 4 +
            outcome.droppedCells.length * 7 -
            outcome.landingCell.row * 0.45 -
            (outcome.overflowed ? 100 : 0) +
            Math.random() * (ctx.bot.difficulty === 'rookie' ? 8 : 0.6);
          if (score > bestScore) {
            bestScore = score;
            bestAngle = angle;
            bestSwap = swap;
          }
        } catch {
          /* 忽略极端角 */
        }
      }
    };

    evalKind(me.currentBubble, false);
    if (ctx.bot.difficulty !== 'rookie' && me.nextBubble !== me.currentBubble) {
      evalKind(me.nextBubble, true);
    }

    const jitter = ctx.bot.difficulty === 'rookie' ? (Math.random() - 0.5) * 0.18 : (Math.random() - 0.5) * 0.03;
    const finalAngle = Math.min(BUBBLE_MAX_AIM_ANGLE_RAD, Math.max(BUBBLE_MIN_AIM_ANGLE_RAD, bestAngle + jitter));

    // 原生使用 swapHeld 原子换球发射，避免额外触发 swap_bubble 冷却
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'fire_bubble', {
      roundId,
      angleRad: finalAngle,
      swapHeld: bestSwap,
    });

    // 自续约下一炮，确保即便被冰冻限频拒绝也能持续出炮
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asBubble(afterSnap.game) : null;
    const am = ag?.players.find((p) => p.playerId === ctx.bot.playerId);
    if (ag && ag.roundId === roundId && ag.phase === 'PLAYING' && am?.alive) {
      ctx.scheduleIfIdle(ctx.roomCode, `bb:${ctx.bot.playerId}`, this.nextCadence(ctx.bot.difficulty, am.frozenUntil), () =>
        this.fireBestShot(ctx, roundId),
      );
    }
  }
}
