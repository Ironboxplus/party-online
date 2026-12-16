import type { NightPhaseId, RoomChatMessage, WerewolfSnapshot } from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import {
  ChatEngagementGate,
  RoomActionLedger,
  buildReactiveSystemPrompt,
  formatOwnRoundHistory,
  formatRecentChat,
  hasHumanReady,
  isBotMember,
  parseReactiveDecision,
  personaHeaderZh,
  pickRandom,
  randInt,
  shuffleCopy,
} from './shared.js';

function asOnw(game: Record<string, unknown>): WerewolfSnapshot | null {
  return typeof game.phase === 'string' && Array.isArray(game.seats) ? (game as unknown as WerewolfSnapshot) : null;
}

export class OneNightWerewolfBotDriver implements GameBotDriver {
  readonly gameId = 'one-night-werewolf' as const;
  private readonly ledger = new RoomActionLedger();
  private readonly gate = new ChatEngagementGate();

  private mark(roomCode: string, key: string): boolean {
    return this.ledger.claim(roomCode, key);
  }

  onSnapshot(ctx: BotDriverContext): void {
    const g = asOnw(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase === 'LOBBY') return;
    const phaseKey = `${g.roundId}:${g.phase}:${g.currentNightPhaseId ?? ''}`;
    this.gate.resetPhase(ctx.roomCode, phaseKey);

    if (g.phase === 'NIGHT' && g.currentNightPhaseId && g.myActionWindow && g.myActionWindow.phaseId === g.currentNightPhaseId) {
      const k = `night:${phaseKey}:${ctx.bot.playerId}`;
      if (this.mark(ctx.roomCode, k)) {
        const phaseId = g.currentNightPhaseId;
        ctx.schedule(ctx.roomCode, k, randInt(3200, 5600), () => this.performNightAction(ctx, g.roundId!, phaseId));
      }
      return;
    }

    if (g.phase === 'DAY') {
      const openKey = `day:${g.roundId}:${ctx.bot.playerId}`;
      if (this.mark(ctx.roomCode, openKey)) {
        ctx.schedule(ctx.roomCode, openKey, this.gate.openingDelayMs(ctx.snapshot, ctx.bot.playerId), () =>
          this.handleDiscussOrReact(ctx, g.roundId!, null),
        );
      }
      if (hasHumanReady(ctx.snapshot, g.readyToVotePlayerIds) && !g.readyToVotePlayerIds.includes(ctx.bot.playerId)) {
        const rtvKey = `rtv:${g.roundId}:${ctx.bot.playerId}`;
        if (this.mark(ctx.roomCode, rtvKey)) {
          ctx.schedule(ctx.roomCode, rtvKey, this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 1800, 3400, 500), () => {
            ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'ready_to_vote', {
              roundId: g.roundId,
              ready: true,
            });
          });
        }
      }
      return;
    }

    if (g.phase === 'VOTING') {
      const k = `vote:${g.roundId}:${ctx.bot.playerId}`;
      if (!g.myVoteTargetSeatId && this.mark(ctx.roomCode, k)) {
        ctx.schedule(ctx.roomCode, k, this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 5000, 8200, 1400), () =>
          this.handleVote(ctx, g.roundId!),
        );
      }
    }
  }

  onChat(ctx: BotDriverContext, message: RoomChatMessage): void {
    const g = asOnw(ctx.snapshot.game);
    if (!g || !g.roundId || (g.phase !== 'DAY' && g.phase !== 'VOTING')) return;
    const phaseKey = `${g.roundId}:${g.phase}:`;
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

  private performNightAction(ctx: BotDriverContext, roundId: string, phaseId: NightPhaseId): void {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asOnw(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'NIGHT' || g.currentNightPhaseId !== phaseId || !g.myActionWindow) return;

    const otherPlayers = g.seats.filter((s) => !s.isCenter && s.occupantPlayerId !== ctx.bot.playerId);
    const centers = g.seats.filter((s) => s.isCenter);
    const allowed = new Set(g.myActionWindow.allowedActionTypes);

    let action: Record<string, unknown> | null = null;
    if (phaseId === 'PHASE_WEREWOLVES') {
      if (allowed.has('LONE_WOLF_PEEK') && centers.length > 0) {
        action = { actionType: 'LONE_WOLF_PEEK', targetSeatId: pickRandom(centers)!.seatId };
      } else if (allowed.has('VIEW_FELLOW_WOLVES')) {
        action = { actionType: 'VIEW_FELLOW_WOLVES' };
      }
    } else if (phaseId === 'PHASE_MINION' && allowed.has('VIEW_WOLVES_AS_MINION')) {
      action = { actionType: 'VIEW_WOLVES_AS_MINION' };
    } else if (phaseId === 'PHASE_MASON' && allowed.has('VIEW_FELLOW_MASONS')) {
      action = { actionType: 'VIEW_FELLOW_MASONS' };
    } else if (phaseId === 'PHASE_SEER') {
      if (allowed.has('VIEW_PLAYER_CARD') && otherPlayers.length > 0 && Math.random() < 0.7) {
        action = { actionType: 'VIEW_PLAYER_CARD', targetSeatId: pickRandom(otherPlayers)!.seatId };
      } else if (allowed.has('VIEW_TWO_CENTER_CARDS') && centers.length >= 2) {
        const picked = shuffleCopy(centers);
        action = { actionType: 'VIEW_TWO_CENTER_CARDS', targetSeatId1: picked[0]!.seatId, targetSeatId2: picked[1]!.seatId };
      }
    } else if (phaseId === 'PHASE_ROBBER') {
      const target = pickRandom(otherPlayers);
      action =
        allowed.has('SWAP_WITH_PLAYER_THEN_PEEK') && target
          ? { actionType: 'SWAP_WITH_PLAYER_THEN_PEEK', targetSeatId: target.seatId }
          : { actionType: 'SKIP_ACTION' };
    } else if (phaseId === 'PHASE_TROUBLEMAKER') {
      if (allowed.has('SWAP_TWO_OTHER_PLAYERS') && otherPlayers.length >= 2) {
        const picked = shuffleCopy(otherPlayers);
        action = { actionType: 'SWAP_TWO_OTHER_PLAYERS', targetSeatId1: picked[0]!.seatId, targetSeatId2: picked[1]!.seatId };
      } else {
        action = { actionType: 'SKIP_ACTION' };
      }
    } else if (phaseId === 'PHASE_DRUNK' && allowed.has('SWAP_WITH_CENTER_BLIND') && centers.length > 0) {
      action = { actionType: 'SWAP_WITH_CENTER_BLIND', targetSeatId: pickRandom(centers)!.seatId };
    } else if (phaseId === 'PHASE_INSOMNIAC' && allowed.has('PEEK_OWN_CARD')) {
      action = { actionType: 'PEEK_OWN_CARD' };
    }

    if (!action && allowed.has('SKIP_ACTION')) {
      action = { actionType: 'SKIP_ACTION' };
    }
    if (!action) return;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_night_action', {
      roundId,
      phaseId,
      action,
    });
  }

  private async handleDiscussOrReact(ctx: BotDriverContext, roundId: string, triggerMsg: RoomChatMessage | null): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asOnw(snap.game) : null;
    if (!g || g.roundId !== roundId || (g.phase !== 'DAY' && g.phase !== 'VOTING')) return;

    const others = g.seats.filter((s) => !s.isCenter && s.occupantPlayerId !== ctx.bot.playerId);
    const knowledge = g.myPrivateKnowledge.map((k) => k.summaryZh).join('；') || '无额外夜晚情报';
    const canVote = g.phase === 'VOTING';

    const phaseKey = `${g.roundId}:${g.phase}:`;
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const ownHint =
      formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart) ||
      this.gate.formatOwnSpokenHint(ctx.roomCode, phaseKey, ctx.bot.playerId);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: buildReactiveSystemPrompt(
        ctx.bot,
        '你在玩一夜终极狼人杀。狼人/爪牙要伪装好人，皮匠可以故意装狼求被投，好人要核对换位信息找出狼人。',
        canVote ? '投票或改票 targetNickname' : '无额外选项',
        ',"targetNickname":null或"目标昵称"',
      ),
      userPrompt:
        `阶段：${g.phase}。我的初始角色：${g.myInitialRole ?? '未知'}。夜晚记录：${knowledge}。其他玩家：${shuffleCopy(others).map((s) => s.occupantNickname ?? '').join('、')}。\n公屏：\n${formatRecentChat(snap!, 10, roundStart, ctx.bot.playerId)}${ownHint}\n` +
        (triggerMsg ? `刚刚「${triggerMsg.nickname}」说：“${triggerMsg.content}”。请决定你的反应。` : '天亮了，请报出你的声明或试探别人。'),
    });

    const parsed = parseReactiveDecision(res);
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asOnw(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== g.phase) return;

    const mentionedMe = Boolean(triggerMsg?.content.includes(ctx.bot.nickname));
    const isHumanTriggered = Boolean(triggerMsg && !isBotMember(afterSnap!, triggerMsg.playerId));

    if (!parsed) {
      if (!triggerMsg) {
        const line = '我先听听大家报什么身份。';
        if (this.gate.tryConsumeSpeech(ctx.roomCode, phaseKey, afterSnap!, ctx.bot.playerId, line, { minSentAt: roundStart })) {
          ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, line);
        }
      }
      return;
    }
    if (parsed.thought) {
      ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, ag.phase === 'VOTING' ? '投票阶段' : '白天讨论', parsed.thought);
    }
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
    if ((parsed.decision === 'act' || parsed.decision === 'speak_and_act') && ag.phase === 'VOTING' && !ag.myVoteTargetSeatId) {
      const targetName = typeof res?.targetNickname === 'string' ? res.targetNickname.trim() : '';
      const seat = others.find((s) => s.occupantNickname === targetName || (targetName && s.occupantNickname && targetName.includes(s.occupantNickname)));
      if (seat) {
        ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_vote', {
          roundId,
          targetSeatId: seat.seatId,
        });
      }
    }
  }

  private async handleVote(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asOnw(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'VOTING' || g.myVoteTargetSeatId) return;
    const others = g.seats.filter((s) => !s.isCenter && s.occupantPlayerId !== ctx.bot.playerId);
    if (others.length === 0) return;

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const knowledge = g.myPrivateKnowledge.map((k) => k.summaryZh).join('；') || '无额外夜晚情报';
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 一夜狼人杀进入投票，请选择要投出的玩家。只输出 JSON：{"thought":"理由","targetNickname":"昵称"}`,
      userPrompt: `我的初始角色：${g.myInitialRole}。夜晚情报：${knowledge}。可选目标：${shuffleCopy(others).map((s) => s.occupantNickname ?? '').join('、')}。\n公屏：\n${formatRecentChat(snap!, 10, roundStart, ctx.bot.playerId)}${formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart)}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asOnw(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'VOTING' || ag.myVoteTargetSeatId) return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '投票阶段', res.thought);
    const targetName = typeof res?.targetNickname === 'string' ? res.targetNickname.trim() : '';
    const seat =
      others.find((s) => s.occupantNickname === targetName || (targetName && s.occupantNickname && targetName.includes(s.occupantNickname))) ??
      pickRandom(others)!;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_vote', {
      roundId,
      targetSeatId: seat.seatId,
    });
  }
}
