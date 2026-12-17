import type { RoomChatMessage, SpyfallSnapshot } from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import {
  ChatEngagementGate,
  RoomActionLedger,
  buildReactiveSystemPrompt,
  formatOwnRoundHistory,
  formatOwnRoundThoughts,
  formatRecentChat,
  isBotMember,
  parseReactiveDecision,
  personaHeaderZh,
  phaseDeadlineTimeoutMs,
  pickRandom,
  randInt,
  resolvePlayerId,
  shuffleCopy,
} from './shared.js';

function asSpyfall(game: Record<string, unknown>): SpyfallSnapshot | null {
  return typeof game.phase === 'string' && Array.isArray(game.candidateLocations)
    ? (game as unknown as SpyfallSnapshot)
    : null;
}

function spyfallRulesManual(playerCount: number): string {
  const passRule = playerCount <= 3 ? '3人局需其余2人全同意' : '4人以上需非被指认者严格过半同意';
  return [
    `【谁是间谍规则】本局共 ${playerCount} 人，其中1名间谍、其余全为平民。`,
    '秘密信息：所有平民共享同一个秘密地点和各自职业；间谍不知道真实地点，但能看到全部候选地点列表。',
    '问答守则：大家轮流互相提问与回答；平民既要证明自己懂这个地点，又**绝不能直接说出地点名或过于直白的词**让间谍听出来；间谍要自然伪装并从对话中反推地点。',
    `指认与胜负：审讯期每人限发起1次指认（${passRule}）；**指认错好人或终局投票平票，间谍直接获胜！**抓中真间谍后，间谍还有最后一次猜地点反杀机会（猜中则间谍逆转胜，猜错好人胜）。`,
  ].join('\n');
}

export class SpyfallBotDriver implements GameBotDriver {
  readonly gameId = 'spyfall' as const;
  private readonly ledger = new RoomActionLedger();
  private readonly gate = new ChatEngagementGate();

  onSnapshot(ctx: BotDriverContext): void {
    const g = asSpyfall(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase === 'LOBBY' || g.phase === 'RESOLUTION') return;
    const accKey = g.activeAccusation
      ? `${g.activeAccusation.accuserPlayerId}:${g.activeAccusation.targetPlayerId}:${g.activeAccusation.endsAt}`
      : '';
    const phaseKey = `${g.roundId}:${g.phase}:${accKey}`;
    this.gate.resetPhase(ctx.roomCode, phaseKey);

    if (g.phase === 'DISCUSSING') {
      const openKey = `open:${g.roundId}:${ctx.bot.playerId}`;
      if (this.ledger.claim(ctx.roomCode, openKey)) {
        ctx.schedule(ctx.roomCode, openKey, this.gate.openingDelayMs(ctx.snapshot, ctx.bot.playerId), () =>
          this.handleDiscussOrReact(ctx, g.roundId!, null),
        );
      }
      return;
    }

    if (g.phase === 'ACCUSING' && g.activeAccusation) {
      const acc = g.activeAccusation;
      const alreadyVoted =
        acc.agreedPlayerIds.includes(ctx.bot.playerId) || acc.disagreedPlayerIds.includes(ctx.bot.playerId);
      if (
        acc.targetPlayerId !== ctx.bot.playerId &&
        !alreadyVoted &&
        this.ledger.claim(ctx.roomCode, `accvote:${phaseKey}:${ctx.bot.playerId}`)
      ) {
        const accusedIsHuman = !isBotMember(ctx.snapshot, acc.targetPlayerId);
        const delay = accusedIsHuman
          ? this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 10000, 14000, 1200)
          : this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 4400, 7200, 1100);
        ctx.schedule(ctx.roomCode, `accvote:${ctx.bot.playerId}`, delay, () =>
          this.handleAccusationVote(ctx, g.roundId!),
        );
      }
      return;
    }

    if (g.phase === 'FINAL_VOTE' && !g.myFinalVoteTargetId) {
      if (this.ledger.claim(ctx.roomCode, `final:${g.roundId}:${ctx.bot.playerId}`)) {
        ctx.schedule(
          ctx.roomCode,
          `final:${ctx.bot.playerId}`,
          this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 4800, 8000, 1300),
          () => this.handleFinalVote(ctx, g.roundId!),
        );
      }
      return;
    }

    if (g.phase === 'SPY_LAST_GUESS' && g.myRole === 'SPY') {
      if (this.ledger.claim(ctx.roomCode, `guess:${g.roundId}:${ctx.bot.playerId}`)) {
        ctx.schedule(ctx.roomCode, `guess:${ctx.bot.playerId}`, randInt(5200, 8400), () =>
          this.handleSpyLastGuess(ctx, g.roundId!),
        );
      }
    }
  }

  onChat(ctx: BotDriverContext, message: RoomChatMessage): void {
    const g = asSpyfall(ctx.snapshot.game);
    if (!g || !g.roundId || (g.phase !== 'DISCUSSING' && g.phase !== 'ACCUSING' && g.phase !== 'FINAL_VOTE')) return;
    const accKey = g.activeAccusation
      ? `${g.activeAccusation.accuserPlayerId}:${g.activeAccusation.targetPlayerId}:${g.activeAccusation.endsAt}`
      : '';
    const phaseKey = `${g.roundId}:${g.phase}:${accKey}`;
    const check = this.gate.shouldTriggerOnChat(ctx.roomCode, phaseKey, ctx.snapshot, ctx.bot, message);
    if (!check.trigger) return;

    const delay = this.gate.reactionDelayMs(ctx.snapshot, ctx.bot.playerId, check.mentionedMe);
    const key = `react:${ctx.bot.playerId}`;
    if (check.isHumanSpeaker) {
      ctx.schedule(ctx.roomCode, key, delay, () => this.handleDiscussOrReact(ctx, g.roundId!, message));
    } else {
      ctx.scheduleIfIdle(ctx.roomCode, key, delay, () => this.handleDiscussOrReact(ctx, g.roundId!, message));
    }
  }

  onRoomCleanup(roomCode: string): void {
    this.ledger.clear(roomCode);
    this.gate.cleanup(roomCode);
  }

  private async handleDiscussOrReact(ctx: BotDriverContext, roundId: string, triggerMsg: RoomChatMessage | null): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asSpyfall(snap.game) : null;
    if (!g || g.roundId !== roundId || (g.phase !== 'DISCUSSING' && g.phase !== 'ACCUSING' && g.phase !== 'FINAL_VOTE')) return;

    const others = shuffleCopy(snap!.room.members.filter((m) => m.playerId !== ctx.bot.playerId));
    const rules = spyfallRulesManual(snap!.room.members.length);
    const roleHint =
      g.myRole === 'SPY'
        ? `你是间谍（不知道真实地点，候选地点包括：${g.candidateLocations.map((l) => l.nameZh).join('、')}）。回答要含糊合理，从别人话里套出真实地点，绝不暴露自己是间谍！`
        : `你是平民，真实地点是「${g.myLocation?.nameZh ?? ''}」，你的职业是「${g.myOccupationZh ?? ''}」。提问和回答既要证明自己懂场景，又绝不能直接说出地点名让间谍猜到！`;

    const actionHint =
      g.phase === 'DISCUSSING' && !g.myAccusationUsed
        ? '仅当你非常确定某人是间谍（记住指认错好人间谍会直接胜！）才填 accuseNickname 发起指认，平时留 null'
        : g.phase === 'FINAL_VOTE'
          ? '可投票或改投 targetNickname'
          : '无额外选项';

    const accKey = g.activeAccusation
      ? `${g.activeAccusation.accuserPlayerId}:${g.activeAccusation.targetPlayerId}:${g.activeAccusation.endsAt}`
      : '';
    const phaseKey = `${g.roundId}:${g.phase}:${accKey}`;
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const ownHint =
      formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs) ||
      this.gate.formatOwnSpokenHint(ctx.roomCode, phaseKey, ctx.bot.playerId);
    const accInfo = g.activeAccusation
      ? `\n当前紧急指认：「${g.activeAccusation.accuserNickname}」指认「${g.activeAccusation.targetNickname}」（当前赞成${g.activeAccusation.agreedPlayerIds.length}票/反对${g.activeAccusation.disagreedPlayerIds.length}票）。`
      : '';

    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: buildReactiveSystemPrompt(
        ctx.bot,
        `${rules}\n${roleHint}`,
        actionHint,
        ',"accuseNickname":null或"指认昵称","targetNickname":null或"终局投票昵称"',
      ),
      userPrompt:
        `阶段：${g.phase === 'DISCUSSING' ? '自由审讯' : g.phase === 'ACCUSING' ? '紧急指认表决' : '终局投票'}，其他玩家：${others.map((m) => m.nickname).join('、')}。${accInfo}\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, undefined, roundMsgs)}${ownHint}${ownThoughts}\n` +
        (triggerMsg
          ? `刚刚「${triggerMsg.nickname}」说：“${triggerMsg.content}”。请自主决定回答、反问、发起指认或沉默观察。`
          : '刚进入审讯，请挑一位玩家问一个巧妙的问题，或选择先沉默听别人说。'),
    });

    const parsed = parseReactiveDecision(res);
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asSpyfall(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || (ag.phase !== 'DISCUSSING' && ag.phase !== 'ACCUSING' && ag.phase !== 'FINAL_VOTE')) return;

    const mentionedMe = Boolean(triggerMsg?.content.includes(ctx.bot.nickname));
    const isHumanTriggered = Boolean(triggerMsg && !isBotMember(afterSnap!, triggerMsg.playerId));
    const phaseZh = ag.phase === 'DISCUSSING' ? '自由审讯' : ag.phase === 'ACCUSING' ? '指认表决' : '终局指认';
    if (!parsed) {
      if (!triggerMsg) {
        const who = pickRandom(others)?.nickname ?? '大家';
        const line = `${who}，你平时来这儿一般待多久呀？`;
        if (this.gate.tryConsumeSpeech(ctx.roomCode, phaseKey, afterSnap!, ctx.bot.playerId, line, { minSentAt: roundStart })) {
          ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, line);
        }
      }
      return;
    }
    if (parsed.thought) ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, phaseZh, parsed.thought);
    if ((parsed.decision === 'speak' || parsed.decision === 'speak_and_act') && parsed.chat) {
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
    if (parsed.decision === 'act' || parsed.decision === 'speak_and_act') {
      if (ag.phase === 'DISCUSSING' && !ag.myAccusationUsed && res?.accuseNickname) {
        const tid = resolvePlayerId(res.accuseNickname, others);
        if (tid) {
          ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'start_accusation', { roundId, targetPlayerId: tid });
        }
      } else if (ag.phase === 'FINAL_VOTE' && !ag.myFinalVoteTargetId && res?.targetNickname) {
        const tid = resolvePlayerId(res.targetNickname, others);
        if (tid) {
          ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_final_vote', { roundId, targetPlayerId: tid });
        }
      }
    }
  }

  private async handleAccusationVote(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asSpyfall(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'ACCUSING' || !g.activeAccusation) return;
    const acc = g.activeAccusation;
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const rules = spyfallRulesManual(snap!.room.members.length);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(acc.endsAt, 20_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${rules}\n「${acc.accuserNickname}」指认「${acc.targetNickname}」是间谍，你是否赞成？（注意：指认错好人间谍会直接获胜；如果你是间谍且被指认者是好人，通常应投赞成嫁祸！）只输出 JSON：{"thought":"理由","agree":true或false}`,
      userPrompt: `我的身份：${g.myRole === 'SPY' ? '间谍' : `平民（地点:${g.myLocation?.nameZh ?? ''}，职业:${g.myOccupationZh ?? ''}）`}。本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, undefined, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asSpyfall(afterSnap.game) : null;
    if (
      !ag ||
      ag.roundId !== roundId ||
      ag.phase !== 'ACCUSING' ||
      !ag.activeAccusation ||
      ag.activeAccusation.accuserPlayerId !== acc.accuserPlayerId ||
      ag.activeAccusation.targetPlayerId !== acc.targetPlayerId ||
      ag.activeAccusation.endsAt !== acc.endsAt
    ) {
      return;
    }
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '指认表决', res.thought);
    const agree = typeof res?.agree === 'boolean' ? res.agree : g.myRole === 'SPY' ? true : Math.random() < 0.5;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'cast_accusation_vote', { roundId, agree });
  }

  private async handleFinalVote(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asSpyfall(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'FINAL_VOTE') return;
    const others = shuffleCopy(snap!.room.members.filter((m) => m.playerId !== ctx.bot.playerId));
    if (others.length === 0) return;

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const rules = spyfallRulesManual(snap!.room.members.length);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${rules}\n谁是间谍终局投票（平票或投错好人都会让间谍获胜），请选择你认为最像间谍的人。只输出 JSON：{"thought":"理由","targetNickname":"昵称"}`,
      userPrompt: `我的身份：${g.myRole === 'SPY' ? '间谍' : `平民（地点:${g.myLocation?.nameZh ?? ''}，职业:${g.myOccupationZh ?? ''}）`}。候选人：${others.map((m) => m.nickname).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, undefined, roundMsgs)}${formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asSpyfall(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'FINAL_VOTE' || ag.myFinalVoteTargetId) return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '终局指认', res.thought);
    const tid = resolvePlayerId(res?.targetNickname, others) ?? pickRandom(others)!.playerId;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_final_vote', { roundId, targetPlayerId: tid });
  }

  private async handleSpyLastGuess(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asSpyfall(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'SPY_LAST_GUESS' || g.myRole !== 'SPY') return;
    const locs = shuffleCopy(g.candidateLocations);
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const rules = spyfallRulesManual(snap!.room.members.length);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${rules}\n你是被揪出的间谍，现在是最后一次猜地点反杀机会：猜中真实地点你立刻逆转获胜，猜错则好人胜！请仔细分析全部公屏问答选出最匹配的候选地点。只输出 JSON：{"thought":"推理","locationName":"地点中文名"}`,
      userPrompt: `全部候选地点：${locs.map((l) => l.nameZh).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, undefined, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asSpyfall(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'SPY_LAST_GUESS' || ag.myRole !== 'SPY') return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '间谍反猜', res.thought);
    const name = typeof res?.locationName === 'string' ? res.locationName.trim() : '';
    const picked = locs.find((l) => l.nameZh === name || (name && name.includes(l.nameZh))) ?? pickRandom(locs)!;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'spy_guess_location', {
      roundId,
      locationId: picked.id,
    });
  }
}
