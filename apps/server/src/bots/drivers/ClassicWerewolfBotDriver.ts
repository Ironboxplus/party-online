import type { ClassicWerewolfSnapshot, RoomChatMessage } from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import {
  ChatEngagementGate,
  RoomActionLedger,
  buildReactiveSystemPrompt,
  formatRecentChat,
  hasHumanReady,
  parseReactiveDecision,
  personaHeaderZh,
  pickRandom,
  randInt,
  resolvePlayerId,
  shuffleCopy,
} from './shared.js';

function asClassic(game: Record<string, unknown>): ClassicWerewolfSnapshot | null {
  return typeof game.phase === 'string' && Array.isArray(game.players)
    ? (game as unknown as ClassicWerewolfSnapshot)
    : null;
}

export class ClassicWerewolfBotDriver implements GameBotDriver {
  readonly gameId = 'classic-werewolf' as const;
  private readonly ledger = new RoomActionLedger();
  private readonly wolfChatSeen = new Map<string, number>();
  private readonly gate = new ChatEngagementGate();

  private hasActed(roomCode: string, key: string): boolean {
    return this.ledger.has(roomCode, key);
  }

  private markActed(roomCode: string, key: string): void {
    this.ledger.claim(roomCode, key);
  }

  onSnapshot(ctx: BotDriverContext): void {
    const g = asClassic(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase === 'LOBBY') return;
    if (g.phase === 'GAME_OVER') {
      const overKey = `over:${g.roundId}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, overKey)) {
        this.markActed(ctx.roomCode, overKey);
        ctx.schedule(ctx.roomCode, overKey, randInt(1200, 3400), async () => {
          const latest = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
          const lg = latest ? asClassic(latest.game) : null;
          if (!lg || lg.phase !== 'GAME_OVER') return;
          if (Math.random() > 0.55) return;
          const res = await ctx.llm.completeJson({
            difficulty: ctx.bot.difficulty,
            systemPrompt: `${personaHeaderZh(ctx.bot)} 对局刚结束，发一句简短有趣的赛后感言（18字内）。输出 JSON：{"chat":"感言"}`,
            userPrompt: `胜方：${lg.gameOver?.winner ?? ''}，我的身份：${lg.myRole ?? ''}`,
          });
          const line = typeof res?.chat === 'string' ? res.chat.trim() : '';
          if (line) ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, line);
        });
      }
      return;
    }

    const phaseKey = `${g.roundId}:${g.dayNumber}:${g.phase}:${g.nightStep ?? ''}:${g.sheriffStep ?? ''}`;
    this.gate.resetPhase(ctx.roomCode, phaseKey);

    // 狼队私聊事件检测：若真人狼队友在夜里发了狼聊，强触发狼陪玩回应/调整刀口
    if (g.phase === 'NIGHT' && g.nightStep === 'WOLF_GUARD_SEER' && g.myRole === 'WEREWOLF' && g.myAlive) {
      const seenKey = `${ctx.roomCode}:${g.roundId}:${ctx.bot.playerId}`;
      const prevCount = this.wolfChatSeen.get(seenKey) ?? 0;
      if (g.wolfChatMessages.length > prevCount) {
        this.wolfChatSeen.set(seenKey, g.wolfChatMessages.length);
        const lastMsg = g.wolfChatMessages[g.wolfChatMessages.length - 1];
        if (lastMsg && lastMsg.playerId !== ctx.bot.playerId) {
          ctx.schedule(ctx.roomCode, `wolfchat:${ctx.bot.playerId}`, randInt(900, 2200), () =>
            this.handleWolfNight(ctx, g.roundId!, true),
          );
        }
      }
    }

    // 猎人开枪 / 警徽移交（死亡触发，不看 myAlive）
    if (g.phase === 'HUNTER_SHOOT' && g.activeHunterPlayerId === ctx.bot.playerId) {
      const k = `hunter:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(1200, 2600), () => this.handleHunterShoot(ctx, g.roundId!));
      }
      return;
    }
    if (g.phase === 'SHERIFF_TRANSFER' && g.activeSheriffTransferPlayerId === ctx.bot.playerId) {
      const k = `transfer:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(1200, 2600), () => this.handleSheriffTransfer(ctx, g.roundId!));
      }
      return;
    }

    if (!g.myAlive) return;

    if (g.phase === 'NIGHT' && g.nightStep === 'WOLF_GUARD_SEER') {
      const k = `night1:${phaseKey}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        if (g.myRole === 'WEREWOLF') {
          ctx.schedule(ctx.roomCode, k, randInt(1200, 3200), () => this.handleWolfNight(ctx, g.roundId!, false));
        } else if (g.myRole === 'SEER' && !g.seerActedTonight) {
          ctx.schedule(ctx.roomCode, k, randInt(1200, 3000), () => this.handleSeerNight(ctx, g.roundId!));
        } else if (g.myRole === 'GUARD' && !g.guardActedTonight) {
          ctx.schedule(ctx.roomCode, k, randInt(1200, 3000), () => this.handleGuardNight(ctx, g.roundId!));
        }
      }
      return;
    }

    if (g.phase === 'NIGHT' && g.nightStep === 'WITCH' && g.myRole === 'WITCH' && g.witchInfo && !g.witchInfo.actedTonight) {
      const k = `witch:${phaseKey}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(1400, 3200), () => this.handleWitchNight(ctx, g.roundId!));
      }
      return;
    }

    if (g.phase === 'SHERIFF_ELECTION' && g.sheriffStep === 'SIGNUP') {
      const k = `sheriff_signup:${g.roundId}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(1000, 2800), () => {
          const wantRun =
            g.myRole === 'SEER' ||
            ctx.bot.persona.id === 'afei' ||
            ctx.bot.persona.id === 'laok' ||
            (g.myRole === 'WEREWOLF' && Math.random() < 0.35);
          ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'sheriff_signup', {
            roundId: g.roundId,
            run: wantRun,
          });
        });
      }
      return;
    }

    if (g.phase === 'SHERIFF_ELECTION' && g.sheriffStep === 'VOTE') {
      const k = `sheriff_vote:${g.roundId}:${ctx.bot.playerId}`;
      const isCandidate = g.sheriffCandidateIds.includes(ctx.bot.playerId);
      if (!isCandidate && !g.sheriffVotedPlayerIds.includes(ctx.bot.playerId) && !this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(1200, 3400), () => this.handleSheriffVote(ctx, g.roundId!));
      }
      return;
    }

    if (g.phase === 'DAY_DISCUSS') {
      // 1) 白天错峰开场发言（每位存活陪玩进白天后说一句，但不刷屏）
      const openKey = `day_open:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, openKey)) {
        this.markActed(ctx.roomCode, openKey);
        ctx.schedule(ctx.roomCode, openKey, randInt(2200, 7500), () => this.handleDayDiscussTurn(ctx, g.roundId!, null));
      }
      // 2) 若真人已经点了准备投票，陪玩们跟进点准备投票（绝不抢在真人之前切走讨论）
      if (hasHumanReady(ctx.snapshot, g.readyToVotePlayerIds) && !g.readyToVotePlayerIds.includes(ctx.bot.playerId)) {
        const rtvKey = `rtv:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
        if (!this.hasActed(ctx.roomCode, rtvKey)) {
          this.markActed(ctx.roomCode, rtvKey);
          ctx.schedule(ctx.roomCode, rtvKey, randInt(1000, 2600), () => {
            ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'ready_to_vote', {
              roundId: g.roundId,
              ready: true,
            });
          });
        }
      }
      return;
    }

    if (g.phase === 'DAY_VOTE' || g.phase === 'PK_VOTE') {
      const ineligiblePk = g.phase === 'PK_VOTE' && g.pkCandidateIds.includes(ctx.bot.playerId);
      const k = `vote:${g.roundId}:${g.dayNumber}:${g.phase}:${ctx.bot.playerId}`;
      if (!ineligiblePk && !g.votedPlayerIds.includes(ctx.bot.playerId) && !this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(1500, 4200), () => this.handleVote(ctx, g.roundId!, false));
      }
    }
  }

  onChat(ctx: BotDriverContext, message: RoomChatMessage): void {
    const g = asClassic(ctx.snapshot.game);
    if (!g || !g.roundId || !g.myAlive) return;
    if (g.phase !== 'DAY_DISCUSS' && g.phase !== 'DAY_VOTE' && g.phase !== 'PK_VOTE' && g.phase !== 'SHERIFF_ELECTION') return;

    const phaseKey = `${g.roundId}:${g.dayNumber}:${g.phase}:${g.nightStep ?? ''}:${g.sheriffStep ?? ''}`;
    const check = this.gate.shouldTriggerOnChat(ctx.roomCode, phaseKey, ctx.snapshot, ctx.bot, message);
    if (!check.trigger) return;

    const delay = check.mentionedMe ? randInt(900, 1900) : randInt(1400, 3600);
    const key = `react:${ctx.bot.playerId}`;
    // 真人发言强覆盖刷新；陪玩互聊不覆盖尚未执行的真人回应定时
    if (check.isHumanSpeaker) {
      ctx.schedule(ctx.roomCode, key, delay, () => this.handleDayDiscussTurn(ctx, g.roundId!, message));
    } else {
      ctx.scheduleIfIdle(ctx.roomCode, key, delay, () => this.handleDayDiscussTurn(ctx, g.roundId!, message));
    }
  }

  onPluginEvent(ctx: BotDriverContext, kind: string): void {
    if (kind !== 'wolf_chat') return;
    const g = asClassic(ctx.snapshot.game);
    if (!g || !g.roundId || g.phase !== 'NIGHT' || g.nightStep !== 'WOLF_GUARD_SEER' || g.myRole !== 'WEREWOLF' || !g.myAlive) return;
    const seenKey = `${ctx.roomCode}:${g.roundId}:${ctx.bot.playerId}`;
    const prevCount = this.wolfChatSeen.get(seenKey) ?? 0;
    if (g.wolfChatMessages.length <= prevCount) return;
    this.wolfChatSeen.set(seenKey, g.wolfChatMessages.length);
    const lastMsg = g.wolfChatMessages[g.wolfChatMessages.length - 1];
    if (!lastMsg || lastMsg.playerId === ctx.bot.playerId) return;
    ctx.schedule(ctx.roomCode, `wolfchat:${ctx.bot.playerId}`, randInt(900, 2000), () =>
      this.handleWolfNight(ctx, g.roundId!, true),
    );
  }

  onRoomCleanup(roomCode: string): void {
    this.ledger.clear(roomCode);
    for (const k of [...this.wolfChatSeen.keys()]) {
      if (k.startsWith(`${roomCode}:`)) this.wolfChatSeen.delete(k);
    }
    this.gate.cleanup(roomCode);
  }

  private async handleWolfNight(ctx: BotDriverContext, roundId: string, isReaction: boolean): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'NIGHT' || g.nightStep !== 'WOLF_GUARD_SEER' || !g.myAlive) return;
    const targets = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId && !g.wolfAllyIds.includes(p.playerId));
    if (targets.length === 0) return;

    const wolfLog = g.wolfChatMessages.slice(-6).map((w) => `${w.nickname}: ${w.content}`).join('\n') || '（暂无狼聊）';
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 你是狼人，正在夜晚与队友商量刀人。可选择 silent(不说话)/speak(狼聊)/act(直接定刀口或改刀口)/speak_and_act(边说边定刀口)。只输出 JSON：{"thought":"内心想法","decision":"speak_and_act","wolfChat":"简短狼聊(15字内)","targetNickname":"目标昵称"}`,
      userPrompt: `第${g.dayNumber}夜，可选刀人目标：${targets.map((t) => t.nickname).join('、')}。\n狼队私聊：\n${wolfLog}\n${isReaction ? '队友刚发了狼聊，请决定是否回应或改刀口。' : '请商量并选择今晚刀谁。'}`,
    });
    const parsed = parseReactiveDecision(res);
    if (parsed?.thought) ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${g.dayNumber}夜`, parsed.thought);
    const wolfChat = typeof res?.wolfChat === 'string' ? res.wolfChat.trim() : parsed?.chat ?? '';
    if (wolfChat && (parsed?.decision === 'speak' || parsed?.decision === 'speak_and_act' || !isReaction)) {
      ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'wolf_chat', { roundId, content: wolfChat.slice(0, 60) });
    }
    const chosenId = resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, targets) ?? pickRandom(targets)!.playerId;
    if (!isReaction || parsed?.decision === 'act' || parsed?.decision === 'speak_and_act') {
      ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'wolf_kill', { roundId, targetPlayerId: chosenId });
    }
  }

  private async handleSeerNight(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'NIGHT' || g.seerActedTonight) return;
    const checked = new Set(g.seerChecks.map((c) => c.targetPlayerId));
    const candidates = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId && !checked.has(p.playerId));
    const pool = candidates.length > 0 ? candidates : g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId);
    if (pool.length === 0) return;

    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 你是预言家，请选一名最想查验的玩家。只输出 JSON：{"thought":"原因","targetNickname":"昵称"}`,
      userPrompt: `第${g.dayNumber}夜，可查验：${pool.map((p) => p.nickname).join('、')}。\n公屏历史：\n${formatRecentChat(snap!, 8)}`,
    });
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${g.dayNumber}夜`, res.thought);
    const targetId = resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, pool) ?? pickRandom(pool)!.playerId;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'seer_check', { roundId, targetPlayerId: targetId });
  }

  private async handleGuardNight(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'NIGHT' || g.guardActedTonight) return;
    const pool = g.players.filter((p) => p.alive && p.playerId !== g.guardLastProtectedId);
    const targetId = pickRandom(pool)?.playerId ?? null;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'guard_protect', { roundId, targetPlayerId: targetId });
  }

  private async handleWitchNight(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'NIGHT' || g.nightStep !== 'WITCH' || !g.witchInfo || g.witchInfo.actedTonight) return;
    const info = g.witchInfo;
    const aliveOthers = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId);

    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 你是女巫，同夜不可双开。首夜通常倾向救人。只输出 JSON：{"thought":"想法","useAntidote":true或false,"poisonNickname":null或"昵称"}`,
      userPrompt: `第${g.dayNumber}夜。解药可用：${info.hasAntidote}，今晚被刀：${info.tonightWolfTargetNickname ?? '未知'}；毒药可用：${info.hasPoison}，存活他人：${aliveOthers.map((p) => p.nickname).join('、')}。\n公屏：\n${formatRecentChat(snap!, 8)}`,
    });
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${g.dayNumber}夜`, res.thought);

    let useAntidote = false;
    let poisonTargetId: string | null = null;
    if (res) {
      if (res.useAntidote === true && info.hasAntidote && info.tonightWolfTargetId) {
        useAntidote = true;
      } else if (info.hasPoison && res.poisonNickname) {
        poisonTargetId = resolvePlayerId(res.poisonNickname, aliveOthers);
      }
    } else if (g.dayNumber === 1 && info.hasAntidote && info.tonightWolfTargetId) {
      useAntidote = true;
    }

    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'witch_action', {
      roundId,
      useAntidote,
      poisonTargetId: useAntidote ? null : poisonTargetId,
    });
  }

  private async handleSheriffVote(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'SHERIFF_ELECTION' || g.sheriffStep !== 'VOTE') return;
    const cands = g.players.filter((p) => g.sheriffCandidateIds.includes(p.playerId));
    if (cands.length === 0) return;
    const target = pickRandom(cands);
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'sheriff_vote', {
      roundId,
      candidatePlayerId: target?.playerId ?? null,
    });
  }

  private async handleHunterShoot(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'HUNTER_SHOOT') return;
    const alive = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 你是出局的猎人，可以开枪带走一名疑似狼人。只输出 JSON：{"thought":"理由","targetNickname":"昵称"}`,
      userPrompt: `存活玩家：${alive.map((p) => p.nickname).join('、')}。\n公屏：\n${formatRecentChat(snap!, 10)}`,
    });
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '猎人开枪', res.thought);
    const targetId = resolvePlayerId(res?.targetNickname, alive) ?? pickRandom(alive)?.playerId ?? null;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'hunter_shoot', { roundId, targetPlayerId: targetId });
  }

  private async handleSheriffTransfer(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'SHERIFF_TRANSFER') return;
    const alive = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId);
    // 狼警长优先交给存活狼队友
    const wolfAlly = g.myRole === 'WEREWOLF' ? alive.find((p) => g.wolfAllyIds.includes(p.playerId)) : undefined;
    const targetId = wolfAlly?.playerId ?? pickRandom(alive)?.playerId ?? null;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'transfer_sheriff', { roundId, targetPlayerId: targetId });
  }

  private async handleDayDiscussTurn(ctx: BotDriverContext, roundId: string, triggerMsg: RoomChatMessage | null): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || !g.myAlive) return;
    if (g.phase !== 'DAY_DISCUSS' && g.phase !== 'DAY_VOTE' && g.phase !== 'PK_VOTE' && g.phase !== 'SHERIFF_ELECTION') return;

    const alive = g.players.filter((p) => p.alive);
    const votePool = g.phase === 'PK_VOTE' ? alive.filter((p) => g.pkCandidateIds.includes(p.playerId)) : alive;
    const privateNote = [
      `我的身份：${g.myRole ?? '未知'}`,
      g.wolfAllyIds.length > 0 ? `狼队友：${g.players.filter((p) => g.wolfAllyIds.includes(p.playerId)).map((p) => p.nickname).join('、')}` : '',
      g.seerChecks.length > 0 ? `我的查验：${g.seerChecks.map((c) => c.summaryZh).join('；')}` : '',
      g.dawnSummaryZh ? `天亮公告：${g.dawnSummaryZh}` : '',
      g.lastVoteSummaryZh ? `上次投票：${g.lastVoteSummaryZh}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const canChangeVote = g.phase === 'DAY_VOTE' || g.phase === 'PK_VOTE';
    const roleStrategy =
      g.myRole === 'WEREWOLF'
        ? '你是狼人：要伪装好人、制造怀疑或借战略沉默避开焦点，保护狼队友。'
        : g.myRole === 'SEER' || g.myRole === 'WITCH' || g.myRole === 'GUARD'
          ? '你是好人神职：权衡亮身份带队与低调藏身，抓发言矛盾。'
          : '你是好人平民：紧盯可疑发言、票型站边和异常沉默的人。';
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: buildReactiveSystemPrompt(
        ctx.bot,
        `你在玩经典多夜狼人杀。${roleStrategy}`,
        canChangeVote ? '投票或改票 targetNickname' : '若聊够且有人催投票可 readyToVote:true',
        ',"targetNickname":null或"投票目标昵称","readyToVote":false',
      ),
      userPrompt:
        `阶段：${g.phase}（第${g.dayNumber}天）\n存活玩家：${shuffleCopy(alive).map((p) => p.nickname).join('、')}\n${privateNote}\n近期公屏：\n${formatRecentChat(snap!, 12)}\n` +
        (triggerMsg
          ? `刚刚「${triggerMsg.nickname}」说：“${triggerMsg.content}”。请决定你的反应（可回话、反驳、附和、改选项，也可故意沉默不理）。`
          : '刚进入白天讨论，请结合场上局势发表一句简短开场观点（或选择沉默观察）。'),
    });

    const parsed = parseReactiveDecision(res);
    // 二次校验：防止 LLM 返回期间切阶段或重开新局导致跨阶段误发言/跨局独白污染
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== g.phase || ag.dayNumber !== g.dayNumber || !ag.myAlive) return;

    if (!parsed) {
      // 无 LLM 或限流兜底：仅开场或被点名时发一句轻简短语
      if (!triggerMsg || triggerMsg.content.includes(ctx.bot.nickname)) {
        const fallback = triggerMsg ? '嗯我在听，先看看大家怎么盘。' : '昨晚信息不多，我先听听前面发言。';
        ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, fallback);
      }
      return;
    }

    if (parsed.thought) {
      ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}天`, parsed.thought);
    }
    if ((parsed.decision === 'speak' || parsed.decision === 'speak_and_act') && parsed.chat) {
      ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, parsed.chat);
    }
    if (parsed.decision === 'act' || parsed.decision === 'speak_and_act') {
      if (canChangeVote && !ag.votedPlayerIds.includes(ctx.bot.playerId)) {
        const safePool = votePool.filter((p) => p.playerId !== ctx.bot.playerId);
        const tid = resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, safePool);
        if (tid) {
          ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_vote', { roundId, targetPlayerId: tid });
        }
      } else if (ag.phase === 'DAY_DISCUSS' && res?.readyToVote === true && hasHumanReady(afterSnap!, ag.readyToVotePlayerIds)) {
        ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'ready_to_vote', { roundId, ready: true });
      }
    }
  }

  private async handleVote(ctx: BotDriverContext, roundId: string, _isChange: boolean): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || !g.myAlive) return;
    if (g.phase !== 'DAY_VOTE' && g.phase !== 'PK_VOTE') return;
    if (g.votedPlayerIds.includes(ctx.bot.playerId)) return;
    if (g.phase === 'PK_VOTE' && g.pkCandidateIds.includes(ctx.bot.playerId)) return;
    const alive = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId);
    const pool = g.phase === 'PK_VOTE' ? alive.filter((p) => g.pkCandidateIds.includes(p.playerId)) : alive;
    if (pool.length === 0) return;

    const shuffledPool = shuffleCopy(pool);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: `${personaHeaderZh(ctx.bot)} 现在进入公投，请选择放逐目标（狼人尽量别投队友）。只输出 JSON：{"thought":"投票理由(18字内)","targetNickname":"目标昵称"}`,
      userPrompt: `我的身份：${g.myRole}。候选人：${shuffledPool.map((p) => p.nickname).join('、')}。\n公屏：\n${formatRecentChat(snap!, 12)}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== g.phase || ag.votedPlayerIds.includes(ctx.bot.playerId)) return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}天投票`, res.thought);
    const fallbackPool = g.myRole === 'WEREWOLF' ? pool.filter((p) => !g.wolfAllyIds.includes(p.playerId)) : pool;
    const targetId =
      resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, pool) ??
      pickRandom(fallbackPool.length > 0 ? fallbackPool : pool)!.playerId;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_vote', { roundId, targetPlayerId: targetId });
  }
}
