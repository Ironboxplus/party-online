import type { AvalonSnapshot, RoomChatMessage } from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import {
  ChatEngagementGate,
  RoomActionLedger,
  buildReactiveSystemPrompt,
  formatOwnRoundHistory,
  formatRecentChat,
  isBotMember,
  parseReactiveDecision,
  personaHeaderZh,
  pickRandom,
  randInt,
  resolvePlayerId,
  shuffleCopy,
} from './shared.js';

function asAvalon(game: Record<string, unknown>): AvalonSnapshot | null {
  return typeof game.phase === 'string' && Array.isArray(game.players) && typeof game.currentQuestNumber === 'number'
    ? (game as unknown as AvalonSnapshot)
    : null;
}

export class AvalonBotDriver implements GameBotDriver {
  readonly gameId = 'avalon' as const;
  private readonly ledger = new RoomActionLedger();
  private readonly gate = new ChatEngagementGate();

  private mark(roomCode: string, key: string): boolean {
    return this.ledger.claim(roomCode, key);
  }

  onSnapshot(ctx: BotDriverContext): void {
    const g = asAvalon(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase === 'LOBBY' || g.phase === 'GAME_OVER') return;
    const phaseKey = `${g.roundId}:${g.currentQuestNumber}:${g.rejectedCount}:${g.phase}`;
    this.gate.resetPhase(ctx.roomCode, phaseKey);

    if (g.phase === 'TEAM_PROPOSE' && g.leaderPlayerId === ctx.bot.playerId) {
      const k = `propose:${phaseKey}:${ctx.bot.playerId}`;
      if (this.mark(ctx.roomCode, k)) {
        ctx.schedule(ctx.roomCode, k, randInt(4200, 7200), () => this.handlePropose(ctx, g.roundId!));
      }
      return;
    }

    if (g.phase === 'TEAM_VOTE' && !g.teamVoteSubmittedIds.includes(ctx.bot.playerId)) {
      const k = `teamvote:${phaseKey}:${ctx.bot.playerId}`;
      if (this.mark(ctx.roomCode, k)) {
        ctx.schedule(ctx.roomCode, k, this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 4400, 7400, 1200), () =>
          this.handleTeamVote(ctx, g.roundId!),
        );
      }
      return;
    }

    if (
      g.phase === 'QUEST_VOTE' &&
      g.proposedTeam.includes(ctx.bot.playerId) &&
      !g.questVoteSubmittedIds.includes(ctx.bot.playerId)
    ) {
      const k = `questvote:${phaseKey}:${ctx.bot.playerId}`;
      if (this.mark(ctx.roomCode, k)) {
        ctx.schedule(ctx.roomCode, k, this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 3600, 6200, 900), () =>
          this.handleQuestVote(ctx, g.roundId!),
        );
      }
      return;
    }

    if (g.phase === 'LADY_CHECK' && g.ladyHolderPlayerId === ctx.bot.playerId) {
      const k = `lady:${phaseKey}:${ctx.bot.playerId}`;
      if (this.mark(ctx.roomCode, k)) {
        ctx.schedule(ctx.roomCode, k, randInt(4000, 6800), () => this.handleLadyCheck(ctx, g.roundId!));
      }
      return;
    }

    if (g.phase === 'ASSASSINATE' && g.myRole === 'ASSASSIN') {
      const k = `assassinate:${g.roundId}:${ctx.bot.playerId}`;
      if (this.mark(ctx.roomCode, k)) {
        ctx.schedule(ctx.roomCode, k, randInt(5200, 8600), () => this.handleAssassinate(ctx, g.roundId!));
      }
    }
  }

  onChat(ctx: BotDriverContext, message: RoomChatMessage): void {
    const g = asAvalon(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase === 'LOBBY' || g.phase === 'GAME_OVER') return;
    const phaseKey = `${g.roundId}:${g.currentQuestNumber}:${g.rejectedCount}:${g.phase}`;
    const check = this.gate.shouldTriggerOnChat(ctx.roomCode, phaseKey, ctx.snapshot, ctx.bot, message);
    if (!check.trigger) return;

    const delay = this.gate.reactionDelayMs(ctx.snapshot, ctx.bot.playerId, check.mentionedMe);
    const key = `react:${ctx.bot.playerId}`;
    if (check.isHumanSpeaker) {
      ctx.schedule(ctx.roomCode, key, delay, () => this.handleChatReaction(ctx, g.roundId!, message));
    } else {
      ctx.scheduleIfIdle(ctx.roomCode, key, delay, () => this.handleChatReaction(ctx, g.roundId!, message));
    }
  }

  onRoomCleanup(roomCode: string): void {
    this.ledger.clear(roomCode);
    this.gate.cleanup(roomCode);
  }

  private async handlePropose(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'TEAM_PROPOSE' || g.leaderPlayerId !== ctx.bot.playerId) return;

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const size = g.teamSizeRequired;
    const knownSummary = g.knownPlayers.map((k) => `${k.nickname}(${k.relation === 'evil' ? '红方' : '疑似梅林'})`).join('、') || '无';
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 你是阿瓦隆队长，需要提名 ${size} 人车队。只输出 JSON：{"thought":"考量","chat":"提名说明(28字内)","teamNicknames":["昵称1",...]}`,
      userPrompt: `第${g.currentQuestNumber}轮（需${size}人），我的身份：${g.myRole}（${g.myAlignment}），视野已知：${knownSummary}。玩家：${shuffleCopy(g.players).map((p) => p.nickname).join('、')}。\n公屏：\n${formatRecentChat(snap!, 10, roundStart, ctx.bot.playerId)}${formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart)}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asAvalon(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'TEAM_PROPOSE' || ag.leaderPlayerId !== ctx.bot.playerId) return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.currentQuestNumber}轮提名`, res.thought);
    if (typeof res?.chat === 'string' && res.chat.trim()) {
      ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, res.chat.trim());
    }

    const picked = new Set<string>([ctx.bot.playerId]);
    if (Array.isArray(res?.teamNicknames)) {
      for (const n of res.teamNicknames) {
        const pid = resolvePlayerId(n, g.players);
        if (pid && picked.size < size) picked.add(pid);
      }
    }
    const rest = [...g.players].sort(() => Math.random() - 0.5);
    for (const p of rest) {
      if (picked.size >= size) break;
      picked.add(p.playerId);
    }
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'propose_team', {
      roundId,
      teamPlayerIds: [...picked].slice(0, size),
    });
  }

  private async handleTeamVote(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'TEAM_VOTE' || g.teamVoteSubmittedIds.includes(ctx.bot.playerId)) return;
    const teamNames = g.players.filter((p) => g.proposedTeam.includes(p.playerId)).map((p) => p.nickname);
    const knownSummary = g.knownPlayers.map((k) => `${k.nickname}(${k.relation === 'evil' ? '红方' : '疑似梅林'})`).join('、') || '无';

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    let approve = g.rejectedCount >= 4 || g.proposedTeam.includes(ctx.bot.playerId) || Math.random() < 0.6;
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 阿瓦隆圆桌表决（连续5次否决红方直接胜）。只输出 JSON：{"thought":"想法","approve":true或false}`,
      userPrompt: `第${g.currentQuestNumber}轮（已连续否决${g.rejectedCount}次），我的身份：${g.myRole}（${g.myAlignment}），视野已知：${knownSummary}，提议车队：${teamNames.join('、')}。\n公屏：\n${formatRecentChat(snap!, 10, roundStart, ctx.bot.playerId)}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asAvalon(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'TEAM_VOTE' || ag.teamVoteSubmittedIds.includes(ctx.bot.playerId)) return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.currentQuestNumber}轮表决`, res.thought);
    if (typeof res?.approve === 'boolean') approve = res.approve;

    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'vote_team', { roundId, approve });
  }

  private async handleQuestVote(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'QUEST_VOTE') return;
    // 好人恒投成功；红方视情况投失败或潜伏
    const success = g.myAlignment === 'good' ? true : g.currentQuestNumber === 1 && Math.random() < 0.35;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'vote_quest', { roundId, success });
  }

  private async handleLadyCheck(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'LADY_CHECK') return;
    // 直接排除服务端给出的全部不可查验名单（含初始持有人与历史持有人）
    const ineligible = new Set(g.ladyIneligiblePlayerIds);
    const pool = g.players.filter((p) => p.playerId !== ctx.bot.playerId && !ineligible.has(p.playerId));
    const target = pickRandom(pool);
    if (!target) return;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'lady_check', {
      roundId,
      targetPlayerId: target.playerId,
    });
  }

  private async handleAssassinate(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'ASSASSINATE') return;
    const evilIds = new Set(g.knownPlayers.filter((kp) => kp.relation === 'evil').map((kp) => kp.playerId));
    const pool = g.players.filter((p) => p.playerId !== ctx.bot.playerId && !evilIds.has(p.playerId));
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 你是阿瓦隆刺客，蓝方三胜，请根据发言找出梅林刺杀！只输出 JSON：{"thought":"推理","chat":"刺杀宣言(20字内)","targetNickname":"梅林嫌疑人昵称"}`,
      userPrompt: `候选好人：${pool.map((p) => p.nickname).join('、')}。\n公屏：\n${formatRecentChat(snap!, 14, roundStart, ctx.bot.playerId)}`,
    });
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '刺杀梅林', res.thought);
    if (typeof res?.chat === 'string' && res.chat.trim()) ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, res.chat.trim());
    const targetId = resolvePlayerId(res?.targetNickname, pool) ?? pickRandom(pool)!.playerId;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'assassinate', { roundId, targetPlayerId: targetId });
  }

  private async handleChatReaction(ctx: BotDriverContext, roundId: string, message: RoomChatMessage): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase === 'LOBBY' || g.phase === 'GAME_OVER') return;

    const phaseKey = `${g.roundId}:${g.currentQuestNumber}:${g.rejectedCount}:${g.phase}`;
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const ownHint =
      formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart) ||
      this.gate.formatOwnSpokenHint(ctx.roomCode, phaseKey, ctx.bot.playerId);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: buildReactiveSystemPrompt(
        ctx.bot,
        '你在玩阿瓦隆。绝不直接暴露梅林或红方身份！',
        g.phase === 'TEAM_VOTE' ? '在表决期同意或反对 approve:true|false' : '无额外选项',
        ',"approve":null或true或false',
      ),
      userPrompt: `阶段：${g.phase}（第${g.currentQuestNumber}轮），我的身份：${g.myRole}（${g.myAlignment}），场上玩家：${shuffleCopy(g.players).map((p) => p.nickname).join('、')}。刚刚「${message.nickname}」说：“${message.content}”。\n近期公屏：\n${formatRecentChat(snap!, 10, roundStart, ctx.bot.playerId)}${ownHint}`,
    });
    const parsed = parseReactiveDecision(res);
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asAvalon(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase === 'LOBBY' || ag.phase === 'GAME_OVER') return;
    if (!parsed) return;
    if (parsed.thought) ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.currentQuestNumber}轮`, parsed.thought);
    if ((parsed.decision === 'speak' || parsed.decision === 'speak_and_act') && parsed.chat) {
      const mentionedMe = message.content.includes(ctx.bot.nickname);
      const isHumanTriggered = !isBotMember(afterSnap!, message.playerId);
      if (
        this.gate.tryConsumeSpeech(ctx.roomCode, phaseKey, afterSnap!, ctx.bot.playerId, parsed.chat, {
          mentionedMe,
          isHumanTriggered,
          minSentAt: roundStart,
        })
      ) {
        ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, parsed.chat);
      }
    }
    if (
      (parsed.decision === 'act' || parsed.decision === 'speak_and_act') &&
      ag.phase === 'TEAM_VOTE' &&
      !ag.teamVoteSubmittedIds.includes(ctx.bot.playerId) &&
      typeof res?.approve === 'boolean'
    ) {
      ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'vote_team', { roundId, approve: res.approve });
    }
  }
}
