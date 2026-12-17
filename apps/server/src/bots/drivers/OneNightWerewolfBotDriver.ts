import {
  NIGHT_PHASE_TO_ROLE,
  ROLE_DICTIONARY,
  type NightPhaseId,
  type RoleId,
  type RoomChatMessage,
  type WerewolfSnapshot,
} from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import {
  ChatEngagementGate,
  RoomActionLedger,
  buildReactiveSystemPrompt,
  formatOwnRoundHistory,
  formatOwnRoundThoughts,
  formatRecentChat,
  hasHumanReady,
  isBotMember,
  parseReactiveDecision,
  personaHeaderZh,
  phaseDeadlineTimeoutMs,
  pickRandom,
  randInt,
  shuffleCopy,
} from './shared.js';

function asOnw(game: Record<string, unknown>): WerewolfSnapshot | null {
  return typeof game.phase === 'string' && Array.isArray(game.seats) ? (game as unknown as WerewolfSnapshot) : null;
}

function onwSeatMap(g: WerewolfSnapshot): Map<string, string> {
  const m = new Map<string, string>();
  let num = 0;
  for (const s of g.seats) {
    if (!s.isCenter && s.occupantPlayerId) {
      num += 1;
      m.set(s.occupantPlayerId, `${num}号`);
    }
  }
  return m;
}

function onwRulesManual(g: WerewolfSnapshot): string {
  const counts = new Map<RoleId, number>();
  for (const r of g.deck) counts.set(r, (counts.get(r) ?? 0) + 1);
  const deckText = [...counts.entries()].map(([r, n]) => `${ROLE_DICTIONARY[r].nameZh}×${n}`).join('、');
  const orderText = g.publicNightSchedule
    .map((p) => ROLE_DICTIONARY[NIGHT_PHASE_TO_ROLE[p]].nameZh)
    .join(' → ');
  const playerCount = g.seats.filter((s) => !s.isCenter && s.occupantPlayerId).length;
  return [
    `【一夜终极狼人杀规则】本局 ${playerCount} 名玩家 + 3 张未发出的中央底牌，总身份池：${deckText}。`,
    '核心区别：整局只有唯一一个夜晚和唯一一轮白天公投，**没有狼人刀人，夜里无人死亡**！',
    `夜晚公开行动顺序（严格按此先后发生）：${orderText || '无夜晚行动'}。注意先后顺序会影响换位结果（例如强盗在捣蛋鬼之前行动，被换后的身份仍可能再被后面的角色换走）。`,
    '胜负按【天亮后各席位最终身份】而非初始身份判定：最高票且≥2票者出局（并列最高且≥2票全部出局；每人各1票则无人出局）；只要有任意狼人出局则好人胜；若场上有狼且无狼出局、且皮匠未出局，则狼人/爪牙胜；若场上玩家手里完全没有狼（狼全在中央底牌），则无人出局时好人胜，若有非爪牙/非皮匠出局且爪牙存活则爪牙胜！',
    g.deck.includes('TANNER')
      ? '皮匠：独行阵营，自己被投出局即获胜（若与狼人同时出局则与好人共享胜利；若独自出局则狼人也输，好人不要误投皮匠）。'
      : '',
    g.deck.includes('HUNTER') ? '猎人：若最终身份是猎人且被投出局，他所投票的目标也会连带出局。' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function onwBoardContext(g: WerewolfSnapshot, myPlayerId: string): string {
  const playerSeats = g.seats.filter((s) => !s.isCenter && s.occupantPlayerId);
  const seatRows = playerSeats
    .map((s, idx) => `${idx + 1}号「${s.occupantNickname ?? ''}」${s.occupantPlayerId === myPlayerId ? '（你自己）' : ''}`)
    .join('，');
  const myIdx = playerSeats.findIndex((s) => s.occupantPlayerId === myPlayerId);
  const initDef = g.myInitialRole ? ROLE_DICTIONARY[g.myInitialRole] : null;
  const knowledge = g.myPrivateKnowledge.map((k) => k.summaryZh).join('；') || '无额外夜晚情报';
  return [
    `当前阶段：${g.phase === 'VOTING' ? '最终投票' : '白天自由讨论'}`,
    `全场座位：${seatRows}`,
    `你的座位与初始身份：你是 ${myIdx >= 0 ? `${myIdx + 1}号` : ''}，初始身份是「${initDef?.nameZh ?? '未知'}」（${initDef?.teamNameZh ?? '未知'}）。技能：${initDef?.summaryZh ?? '无'}`,
    `【仅你可见的夜晚行动记录】${knowledge}`,
  ].join('\n');
}

function resolveOnwSeat(
  raw: unknown,
  others: readonly WerewolfSnapshot['seats'][number][],
  seatMap: ReadonlyMap<string, string>,
): WerewolfSnapshot['seats'][number] | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const byName = others.find(
    (s) => s.occupantNickname === trimmed || (s.occupantNickname && trimmed.includes(s.occupantNickname)),
  );
  if (byName) return byName;
  const seatMatch = /(\d+)号?/.exec(trimmed);
  if (seatMatch) {
    const label = `${Number(seatMatch[1])}号`;
    return others.find((s) => s.occupantPlayerId && seatMap.get(s.occupantPlayerId) === label);
  }
  return undefined;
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
    const canVote = g.phase === 'VOTING';

    const phaseKey = `${g.roundId}:${g.phase}:`;
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = onwSeatMap(g);
    const ownHint =
      formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs) ||
      this.gate.formatOwnSpokenHint(ctx.roomCode, phaseKey, ctx.bot.playerId);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: buildReactiveSystemPrompt(
        ctx.bot,
        `${onwRulesManual(g)}\n策略：狼人/爪牙要编造合理好人身份与假行动；皮匠可适当装狼引票；好人要核对换位先后顺序找出天亮后的真狼人（切勿把已换走狼牌的人错投成狼）。`,
        canVote ? '投票或改票 targetNickname' : '无额外选项',
        ',"targetNickname":null或"目标昵称"',
      ),
      userPrompt:
        `${onwBoardContext(g, ctx.bot.playerId)}\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownHint}${ownThoughts}\n` +
        (triggerMsg ? `刚刚「${seatMap.get(triggerMsg.playerId) ?? ''}${triggerMsg.nickname}」说：“${triggerMsg.content}”。请决定你的反应。` : '天亮了，请报出你的声明或试探别人。'),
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
      const seat = resolveOnwSeat(res?.targetNickname, others, seatMap);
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
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = onwSeatMap(g);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${onwRulesManual(g)}\n一夜狼人杀进入最终投票，请结合换位顺序与公屏发言选出最该投出的人（若你是狼人请投好人掩护自己，若好人怀疑场上无狼可分散投票避免有人≥2票）。只输出 JSON：{"thought":"理由","targetNickname":"昵称"}`,
      userPrompt: `${onwBoardContext(g, ctx.bot.playerId)}\n可选投票目标：${shuffleCopy(others).map((s) => `${seatMap.get(s.occupantPlayerId ?? '') ?? ''}「${s.occupantNickname ?? ''}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asOnw(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'VOTING' || ag.myVoteTargetSeatId) return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '投票阶段', res.thought);
    const seat = resolveOnwSeat(res?.targetNickname, others, seatMap) ?? pickRandom(others)!;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_vote', {
      roundId,
      targetSeatId: seat.seatId,
    });
  }
}
