import {
  AVALON_MAX_CONSECUTIVE_REJECTIONS,
  AVALON_QUEST_WIN_THRESHOLD,
  AVALON_ROLE_DICTIONARY,
  type AvalonRoleId,
  type AvalonSnapshot,
  type RoomChatMessage,
} from '@online/shared';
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

function asAvalon(game: Record<string, unknown>): AvalonSnapshot | null {
  return typeof game.phase === 'string' && Array.isArray(game.players) && typeof game.currentQuestNumber === 'number'
    ? (game as unknown as AvalonSnapshot)
    : null;
}

function avalonSeatMap(g: AvalonSnapshot): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of g.players) m.set(p.playerId, `${p.seatIndex + 1}号`);
  return m;
}

function avalonName(g: AvalonSnapshot, playerId: string | null): string {
  if (!playerId) return '无人';
  const p = g.players.find((x) => x.playerId === playerId);
  return p ? `${p.seatIndex + 1}号「${p.nickname}」` : '未知';
}

function avalonRulesManual(g: AvalonSnapshot): string {
  const roleCounts = new Map<AvalonRoleId, number>();
  for (const r of g.plannedRoles) roleCounts.set(r, (roleCounts.get(r) ?? 0) + 1);
  const rolesText = [...roleCounts.entries()]
    .map(([r, n]) => `${AVALON_ROLE_DICTIONARY[r].nameZh}×${n}`)
    .join('、');
  const questPlan = g.questTeamSizes
    .map((sz, i) => `第${i + 1}轮${sz}人${i === 3 && g.players.length >= 7 ? '(需2败)' : ''}`)
    .join(' / ');
  return [
    `【阿瓦隆规则】本局共 ${g.players.length} 人，角色配置：${rolesText}。任务人数：${questPlan}。`,
    `胜负规则：蓝方先成功 ${AVALON_QUEST_WIN_THRESHOLD} 轮任务后，红方刺客有一次终局刺杀梅林机会（刺中梅林红方逆转胜，落空则蓝方胜）；红方破坏 ${AVALON_QUEST_WIN_THRESHOLD} 轮任务或连续 ${AVALON_MAX_CONSECUTIVE_REJECTIONS} 次组队表决被否决，红方直接获胜。`,
    '流程细则：队长提名出征车队 → 全员公开表决（严格过半才通过，平票视为否决且队长顺延） → 车队成员暗投任务成败（蓝方只能投成功，红方可选成功潜伏或失败破坏）；通常1张失败票即失败，7人及以上第4轮需至少2张失败票才失败。',
    '核心身份：梅林开局知红方（不含莫德雷德）但绝不能暴露自己防被刺杀；派西维尔看到梅林与莫甘娜两位人影需自行分辨；奥伯伦孤立不知队友。',
    g.config.enableLadyOfLake
      ? '湖中仙女已启用：第2/3/4轮后持有者查验1人阵营（结果仅自己可见）并移交，曾持有者不可再被查。'
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function avalonBoardContext(g: AvalonSnapshot, myPlayerId: string): string {
  const me = g.players.find((p) => p.playerId === myPlayerId);
  const roleDef = g.myRole ? AVALON_ROLE_DICTIONARY[g.myRole] : null;
  const seatRows = g.players
    .map((p) => {
      const tags: string[] = [];
      if (p.playerId === myPlayerId) tags.push('你自己');
      if (p.isLeader) tags.push('队长');
      if (p.isOnProposedTeam) tags.push('车队内');
      if (p.isLadyHolder) tags.push('持湖中仙女');
      return `${p.seatIndex + 1}号「${p.nickname}」${tags.length ? `(${tags.join('/')})` : ''}`;
    })
    .join('，');

  const quests =
    g.questHistory.length > 0
      ? g.questHistory
          .map(
            (q) =>
              `- 第${q.questNumber}轮：车队[${q.teamPlayerIds.map((id) => avalonName(g, id)).join('、')}] → ${q.outcome === 'success' ? '成功' : '失败'}（成功${q.successCount}/失败${q.failCount}）`,
          )
          .join('\n')
      : '（暂无已完成任务）';

  const votes =
    g.voteHistory.length > 0
      ? g.voteHistory
          .map((v) => {
            const approvers = Object.entries(v.votes)
              .filter(([, ok]) => ok)
              .map(([pid]) => avalonName(g, pid));
            const rejecters = Object.entries(v.votes)
              .filter(([, ok]) => !ok)
              .map(([pid]) => avalonName(g, pid));
            return `- 第${v.questNumber}轮第${v.attemptNumber}次(队长${avalonName(g, v.leaderPlayerId)}) 提议[${v.teamPlayerIds.map((id) => avalonName(g, id)).join('、')}] → ${v.approved ? '通过' : '否决'}（赞成:${approvers.join('、') || '无'} | 反对:${rejecters.join('、') || '无'}）`;
          })
          .join('\n')
      : '（暂无表决记录）';

  const ladyPub =
    g.ladyHistory.length > 0
      ? `湖中仙女公开记录：${g.ladyHistory.map((l) => `第${l.questNumber}轮 ${l.inspectorNickname}查验了${l.targetNickname}`).join('；')}`
      : '';
  const ladyPriv =
    g.myLadyFindings.length > 0
      ? `你的湖中仙女私密查验结果：${g.myLadyFindings.map((f) => `${f.targetNickname}=${f.alignmentLabelZh}`).join('；')}`
      : '';
  const knownSummary =
    g.knownPlayers.length > 0
      ? g.knownPlayers.map((k) => `${avalonName(g, k.playerId)}(${k.relation === 'evil' ? '红方' : '梅林/莫甘娜之一'})`).join('、')
      : '无额外视野';

  return [
    `当前比分：蓝方 ${g.goodWins} : ${g.evilWins} 红方 | 第${g.currentQuestNumber}轮（需${g.teamSizeRequired}人，${g.twoFailsRequired ? '本轮需2败才失败' : '1败即失败'}）| 本轮已连续否决 ${g.rejectedCount}/${AVALON_MAX_CONSECUTIVE_REJECTIONS} 次`,
    `当前阶段：${g.phase} | 当前队长：${avalonName(g, g.leaderPlayerId)}` +
      (g.proposedTeam.length > 0 ? ` | 当前提议车队：${g.proposedTeam.map((id) => avalonName(g, id)).join('、')}` : ''),
    `全场座位：${seatRows}`,
    `历史任务：\n${quests}`,
    `近期表决票型：\n${votes}`,
    ladyPub,
    `【仅你可见的私密身份】你是 ${me ? `${me.seatIndex + 1}号「${me.nickname}」` : ''}，角色「${roleDef?.nameZh ?? '未知'}」（${g.myAlignment === 'evil' ? '红方' : '蓝方'}）。技能：${roleDef?.summaryZh ?? ''} 视野已知：${knownSummary}。${ladyPriv}`,
  ]
    .filter(Boolean)
    .join('\n');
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
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = avalonSeatMap(g);
    const size = g.teamSizeRequired;
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 28_000),
      systemPrompt:
        `${personaHeaderZh(ctx.bot)}\n${avalonRulesManual(g)}\n` +
        `你是本轮队长，需要提名 ${size} 人车队（结合历史任务成败与票型；蓝方尽量全选干净好人，红方至少塞进一名可控红方或装好人发车；梅林绝不可暴露身份）。只输出 JSON：{"thought":"考量","chat":"提名说明(36字内)","teamNicknames":["昵称1",...]}`,
      userPrompt: `${avalonBoardContext(g, ctx.bot.playerId)}\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asAvalon(afterSnap.game) : null;
    if (
      !ag ||
      ag.roundId !== roundId ||
      ag.phase !== 'TEAM_PROPOSE' ||
      ag.leaderPlayerId !== ctx.bot.playerId ||
      ag.currentQuestNumber !== g.currentQuestNumber ||
      ag.rejectedCount !== g.rejectedCount
    ) {
      return;
    }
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
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = avalonSeatMap(g);
    let approve = g.rejectedCount >= 4 || g.proposedTeam.includes(ctx.bot.playerId) || Math.random() < 0.6;
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 24_000),
      systemPrompt:
        `${personaHeaderZh(ctx.bot)}\n${avalonRulesManual(g)}\n` +
        `现在是阿瓦隆圆桌表决（连续5次否决红方直接胜，蓝方在第5次切忌再否决！）。请结合历史任务、车队成员与你的阵营决定是否赞成。只输出 JSON：{"thought":"想法","approve":true或false}`,
      userPrompt: `${avalonBoardContext(g, ctx.bot.playerId)}\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asAvalon(afterSnap.game) : null;
    if (
      !ag ||
      ag.roundId !== roundId ||
      ag.phase !== 'TEAM_VOTE' ||
      ag.currentQuestNumber !== g.currentQuestNumber ||
      ag.rejectedCount !== g.rejectedCount ||
      ag.teamVoteSubmittedIds.includes(ctx.bot.playerId)
    ) {
      return;
    }
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.currentQuestNumber}轮表决`, res.thought);
    if (typeof res?.approve === 'boolean') approve = res.approve;

    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'vote_team', { roundId, approve });
  }

  private async handleQuestVote(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'QUEST_VOTE') return;
    // 蓝方规则上只能投成功；红方若距离胜利仅差1轮或本轮需2败则必破坏，首轮可低概率潜伏
    let success = true;
    if (g.myAlignment === 'evil') {
      if (g.evilWins >= AVALON_QUEST_WIN_THRESHOLD - 1 || g.twoFailsRequired) {
        success = false;
      } else {
        success = g.currentQuestNumber === 1 && Math.random() < 0.3;
      }
    }
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'vote_quest', { roundId, success });
  }

  private async handleLadyCheck(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'LADY_CHECK') return;
    const ineligible = new Set(g.ladyIneligiblePlayerIds);
    const pool = g.players.filter((p) => p.playerId !== ctx.bot.playerId && !ineligible.has(p.playerId));
    if (pool.length === 0) return;

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = avalonSeatMap(g);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 24_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${avalonRulesManual(g)}\n你持有湖中仙女，请从合法目标中选1名你最想查验阵营的玩家（注意被查验者将接手湖中仙女）。只输出 JSON：{"thought":"理由","targetNickname":"昵称"}`,
      userPrompt: `${avalonBoardContext(g, ctx.bot.playerId)}\n可查验目标：${pool.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asAvalon(afterSnap.game) : null;
    if (
      !ag ||
      ag.roundId !== roundId ||
      ag.phase !== 'LADY_CHECK' ||
      ag.ladyHolderPlayerId !== ctx.bot.playerId ||
      ag.currentQuestNumber !== g.currentQuestNumber
    ) {
      return;
    }
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '湖中仙女', res.thought);
    const targetId = resolvePlayerId(res?.targetNickname, pool) ?? pickRandom(pool)!.playerId;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'lady_check', {
      roundId,
      targetPlayerId: targetId,
    });
  }

  private async handleAssassinate(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asAvalon(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'ASSASSINATE') return;
    const evilIds = new Set(g.knownPlayers.filter((kp) => kp.relation === 'evil').map((kp) => kp.playerId));
    const pool = g.players.filter((p) => p.playerId !== ctx.bot.playerId && !evilIds.has(p.playerId));
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = avalonSeatMap(g);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 28_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${avalonRulesManual(g)}\n你是阿瓦隆刺客，蓝方已成三轮任务，请结合全盘票型、带队指引与公屏发言找出真正暗中带队的梅林并刺杀！只输出 JSON：{"thought":"推理","chat":"刺杀宣言(28字内)","targetNickname":"梅林嫌疑人昵称"}`,
      userPrompt: `${avalonBoardContext(g, ctx.bot.playerId)}\n候选好人：${pool.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asAvalon(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'ASSASSINATE' || ag.myRole !== 'ASSASSIN') return;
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
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = avalonSeatMap(g);
    const ownHint =
      formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs) ||
      this.gate.formatOwnSpokenHint(ctx.roomCode, phaseKey, ctx.bot.playerId);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: buildReactiveSystemPrompt(
        ctx.bot,
        `${avalonRulesManual(g)}\n策略：蓝方结合任务失败车队与表决票型找红方（梅林切忌直白点破红方防被刺杀）；红方伪装好人搅浑水并暗中寻找梅林。`,
        g.phase === 'TEAM_VOTE' ? '在表决期同意或反对 approve:true|false' : '无额外选项',
        ',"approve":null或true或false',
      ),
      userPrompt: `${avalonBoardContext(g, ctx.bot.playerId)}\n刚刚「${seatMap.get(message.playerId) ?? ''}${message.nickname}」说：“${message.content}”。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownHint}${ownThoughts}`,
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
      g.phase === 'TEAM_VOTE' &&
      ag.phase === 'TEAM_VOTE' &&
      ag.currentQuestNumber === g.currentQuestNumber &&
      ag.rejectedCount === g.rejectedCount &&
      !ag.teamVoteSubmittedIds.includes(ctx.bot.playerId) &&
      typeof res?.approve === 'boolean'
    ) {
      ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'vote_team', { roundId, approve: res.approve });
    }
  }
}
