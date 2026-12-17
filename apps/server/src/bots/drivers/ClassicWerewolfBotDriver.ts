import { CLASSIC_ROLE_DICTIONARY, type ClassicRoleId, type ClassicWerewolfSnapshot, type RoomChatMessage } from '@online/shared';
import type { BotDriverContext, GameBotDriver } from '../types.js';
import {
  ChatEngagementGate,
  RoomActionLedger,
  buildReactiveSystemPrompt,
  formatOwnRoundHistory,
  formatOwnRoundThoughts,
  formatRecentChat,
  hasAliveHuman,
  hasHumanReady,
  isBotMember,
  parseReactiveDecision,
  personaHeaderZh,
  phaseDeadlineTimeoutMs,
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

function classicSeatMap(g: ClassicWerewolfSnapshot): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of g.players) m.set(p.playerId, `${p.seatIndex + 1}号`);
  return m;
}

function classicSeatLabel(g: ClassicWerewolfSnapshot, playerId: string | null): string {
  if (!playerId) return '无人';
  const p = g.players.find((x) => x.playerId === playerId);
  return p ? `${p.seatIndex + 1}号「${p.nickname}」` : '未知玩家';
}

function classicDeckSummary(g: ClassicWerewolfSnapshot): string {
  const counts = new Map<ClassicRoleId, number>();
  for (const r of g.deck) counts.set(r, (counts.get(r) ?? 0) + 1);
  return [...counts.entries()].map(([r, n]) => `${CLASSIC_ROLE_DICTIONARY[r].nameZh}×${n}`).join('、');
}

function classicRulesManual(g: ClassicWerewolfSnapshot): string {
  const hasGuard = g.deck.includes('GUARD');
  const hasSeer = g.deck.includes('SEER');
  const hasWitch = g.deck.includes('WITCH');
  const hasHunter = g.deck.includes('HUNTER');
  const parts = [
    `【经典多夜狼人杀规则】本局共 ${g.players.length} 人，板子配置：${classicDeckSummary(g)}（${g.enableSheriff ? '开启首日警长竞选' : '不设警长'}）。`,
    '胜负（屠边）：好人放逐全部狼人胜；狼人杀光全部神职（屠神）或杀光全部平民（屠民）或存活狼数≥存活好人数即胜。',
    '夜晚流程：狼人夜晚互认并合谋刀1人（可空刀）' +
      (hasGuard ? '；守卫每晚守1人（可守自己/空守，不可连续两晚守同一人）' : '') +
      (hasSeer ? '；预言家每晚查验1人得知好人或狼人' : '') +
      (hasWitch ? '；随后女巫得知狼刀目标，有1解药1毒药且同夜不可双开' : '') +
      (hasGuard && hasWitch ? '，注意：守卫守护与女巫解药同晚作用于同一人会「同守同救=奶穿」导致目标仍死亡' : '') +
      '。',
  ];
  if (hasHunter) {
    parts.push('猎人被狼刀或白天放逐可开枪带走1人，但被女巫毒死不能开枪。');
  }
  if (g.enableSheriff) {
    parts.push('首日先进行警长竞选（此时尚未公布昨晚死讯），再公布死讯；警长投票计1.5票，警长出局可移交或撕毁警徽。');
  }
  parts.push('白天讨论后公投：最高票出局并发表遗言；平票进入1轮平票PK（PK台上的人不投票），再平则平安入夜。');
  return parts.join('\n');
}

function classicPhaseLabelZh(g: ClassicWerewolfSnapshot): string {
  switch (g.phase) {
    case 'NIGHT':
      return g.nightStep === 'WITCH' ? `第${g.dayNumber}夜·女巫行动` : `第${g.dayNumber}夜·狼人/守卫/预言家行动`;
    case 'SHERIFF_ELECTION':
      return g.sheriffStep === 'VOTE'
        ? '第1天·警长竞选发言与投票（尚未公布昨晚死讯）'
        : '第1天·警长竞选上警报名（尚未公布昨晚死讯）';
    case 'DAWN_ANNOUNCE':
      return `第${g.dayNumber}天·天亮公布死讯`;
    case 'HUNTER_SHOOT':
      return `第${g.dayNumber}天·猎人开枪`;
    case 'SHERIFF_TRANSFER':
      return `第${g.dayNumber}天·警徽移交`;
    case 'DAY_DISCUSS':
      return `第${g.dayNumber}天·白天自由讨论`;
    case 'DAY_VOTE':
      return `第${g.dayNumber}天·公投放逐投票`;
    case 'PK_VOTE':
      return `第${g.dayNumber}天·平票PK辩护与复投`;
    case 'VOTE_RESULT':
      return `第${g.dayNumber}天·公投结果公示`;
    case 'LAST_WORDS':
      return `第${g.dayNumber}天·被放逐者遗言环节`;
    default:
      return g.phase;
  }
}

function classicBoardContext(g: ClassicWerewolfSnapshot, myPlayerId: string): string {
  const me = g.players.find((p) => p.playerId === myPlayerId);
  const roleDef = g.myRole ? CLASSIC_ROLE_DICTIONARY[g.myRole] : null;
  const seatRows = g.players
    .map((p) => {
      const tags: string[] = [];
      if (p.playerId === myPlayerId) tags.push('你自己');
      tags.push(p.alive ? '存活' : '已出局');
      if (g.sheriffPlayerId === p.playerId) tags.push('警长1.5票');
      if (g.phase === 'SHERIFF_ELECTION' && g.sheriffCandidateIds.includes(p.playerId)) tags.push('警上候选');
      if (g.phase === 'PK_VOTE' && g.pkCandidateIds.includes(p.playerId)) tags.push('PK台上');
      return `${p.seatIndex + 1}号「${p.nickname}」(${tags.join('/')})`;
    })
    .join('，');

  const timeline =
    g.publicTimeline.length > 0
      ? g.publicTimeline.map((e) => `- [第${e.dayNumber}天] ${e.summaryZh}`).join('\n')
      : '（暂无历史公告）';

  const privateLines: string[] = [
    `你的座位与身份：你是 ${me ? `${me.seatIndex + 1}号「${me.nickname}」` : '未知'}，真实身份是「${roleDef?.nameZh ?? '未知'}」（${roleDef?.campZh ?? '未知'}）。技能：${roleDef?.summaryZh ?? '无'}`,
  ];
  if (g.myRole === 'WEREWOLF') {
    const allies = g.wolfAllyIds.map((id) => classicSeatLabel(g, id));
    privateLines.push(`你的狼队友：${allies.length > 0 ? allies.join('、') : '无（你是独狼）'}`);
    if (g.wolfChatMessages.length > 0) {
      const seatMap = classicSeatMap(g);
      const allWolfLog = g.wolfChatMessages
        .map((w) => `- ${seatMap.get(w.playerId) ?? ''}「${w.nickname}」${w.playerId === myPlayerId ? '（你自己）' : ''}: ${w.content}`)
        .join('\n');
      privateLines.push(`本局狼队全部私聊记录（仅狼队可见）：\n${allWolfLog}`);
    }
  }
  if (g.seerChecks.length > 0) {
    privateLines.push(`你的预言家查验记录：${g.seerChecks.map((c) => c.summaryZh).join('；')}`);
  }
  if (g.witchInfo) {
    privateLines.push(
      `你的女巫药水：解药${g.witchInfo.hasAntidote ? '可用' : '已用完'}，毒药${g.witchInfo.hasPoison ? '可用' : '已用完'}` +
        (g.witchInfo.tonightWolfTargetNickname ? `；最近获知狼刀目标：${g.witchInfo.tonightWolfTargetNickname}` : ''),
    );
  }
  if (g.myRole === 'GUARD') {
    privateLines.push(
      `你的守卫限制：上一晚守护了 ${g.guardLastProtectedId ? classicSeatLabel(g, g.guardLastProtectedId) : '无人（空守）'}，今晚不能再守同一人。`,
    );
  }

  return [
    `当前阶段：${classicPhaseLabelZh(g)}`,
    `全场座位（严禁记错座位号）：${seatRows}`,
    g.sheriffPlayerId ? `现任警长：${classicSeatLabel(g, g.sheriffPlayerId)}` : '',
    g.dawnSummaryZh ? `最新天亮公告：${g.dawnSummaryZh}` : '',
    g.lastVoteSummaryZh ? `最近公投结果：${g.lastVoteSummaryZh}` : '',
    `公开时间线：\n${timeline}`,
    `【仅你可见的私密情报】\n${privateLines.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n');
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
          const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
          const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
          const seatMap = classicSeatMap(lg);
          const res = await ctx.llm.completeJson({
            difficulty: ctx.bot.difficulty,
            systemPrompt: `${personaHeaderZh(ctx.bot)} 对局刚结束，发一句简短有趣的赛后感言（24字内）。输出 JSON：{"chat":"感言"}`,
            userPrompt: `胜方：${lg.gameOver?.winner ?? ''}，原因：${lg.gameOver?.winReasonZh ?? ''}，我的身份：${lg.myRole ? CLASSIC_ROLE_DICTIONARY[lg.myRole].nameZh : ''}\n${classicBoardContext(lg, ctx.bot.playerId)}\n本局全部公屏：\n${formatRecentChat(latest!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}`,
          });
          // 二次校验：防止 LLM 返回期间已切回大厅或再开新局，避免上一局赛后感言泄露到下一局
          const afterOver = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
          const ag = afterOver ? asClassic(afterOver.game) : null;
          if (!ag || ag.phase !== 'GAME_OVER' || ag.roundId !== lg.roundId) return;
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

    // 猎人开枪 / 警徽移交 / 放逐留遗言（死亡触发，不看 myAlive）
    if (g.phase === 'LAST_WORDS' && g.lastWordsPlayerId === ctx.bot.playerId) {
      const k = `lastwords:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(2400, 3800), () => this.handleLastWords(ctx, g.roundId!));
      }
      return;
    }
    if (g.phase === 'HUNTER_SHOOT' && g.activeHunterPlayerId === ctx.bot.playerId) {
      const k = `hunter:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(3400, 5800), () => this.handleHunterShoot(ctx, g.roundId!));
      }
      return;
    }
    if (g.phase === 'SHERIFF_TRANSFER' && g.activeSheriffTransferPlayerId === ctx.bot.playerId) {
      const k = `transfer:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(3400, 5800), () => this.handleSheriffTransfer(ctx, g.roundId!));
      }
      return;
    }

    if (!g.myAlive) return;

    if (g.phase === 'NIGHT' && g.nightStep === 'WOLF_GUARD_SEER') {
      const k = `night1:${phaseKey}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        const delay = this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 4200, 6800, 900);
        if (g.myRole === 'WEREWOLF') {
          ctx.schedule(ctx.roomCode, k, delay, () => this.handleWolfNight(ctx, g.roundId!, false));
        } else if (g.myRole === 'SEER' && !g.seerActedTonight) {
          ctx.schedule(ctx.roomCode, k, delay, () => this.handleSeerNight(ctx, g.roundId!));
        } else if (g.myRole === 'GUARD' && !g.guardActedTonight) {
          ctx.schedule(ctx.roomCode, k, delay, () => this.handleGuardNight(ctx, g.roundId!));
        }
      }
      return;
    }

    if (g.phase === 'NIGHT' && g.nightStep === 'WITCH' && g.myRole === 'WITCH' && g.witchInfo && !g.witchInfo.actedTonight) {
      const k = `witch:${phaseKey}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        ctx.schedule(ctx.roomCode, k, randInt(4400, 7400), () => this.handleWitchNight(ctx, g.roundId!));
      }
      return;
    }

    if (g.phase === 'SHERIFF_ELECTION' && g.sheriffStep === 'SIGNUP') {
      const k = `sheriff_signup:${g.roundId}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        const delay = this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 3800, 6500, 900);
        ctx.schedule(ctx.roomCode, k, delay, () => {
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
      const isCandidate = g.sheriffCandidateIds.includes(ctx.bot.playerId);
      // 警上陪玩错峰发表一句竞选宣言，让警长竞选有来有回不冷场
      if (isCandidate) {
        const speechKey = `sheriff_speech:${g.roundId}:${ctx.bot.playerId}`;
        if (!this.hasActed(ctx.roomCode, speechKey)) {
          this.markActed(ctx.roomCode, speechKey);
          ctx.schedule(ctx.roomCode, speechKey, this.gate.openingDelayMs(ctx.snapshot, ctx.bot.playerId), () =>
            this.handleDayDiscussTurn(ctx, g.roundId!, null),
          );
        }
      }
      const k = `sheriff_vote:${g.roundId}:${ctx.bot.playerId}`;
      if (!isCandidate && !g.sheriffVotedPlayerIds.includes(ctx.bot.playerId) && !this.hasActed(ctx.roomCode, k)) {
        this.markActed(ctx.roomCode, k);
        const humanRunning = g.sheriffCandidateIds.some((id) => !isBotMember(ctx.snapshot, id));
        const delay = humanRunning
          ? this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 11000, 14500, 1200)
          : this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 5200, 8000, 1200);
        ctx.schedule(ctx.roomCode, k, delay, () => this.handleSheriffVote(ctx, g.roundId!));
      }
      return;
    }

    if (g.phase === 'DAY_DISCUSS') {
      // 1) 白天阶梯错峰开场发言（模拟轮流开麦，杜绝全员同秒刷屏）
      const openKey = `day_open:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
      if (!this.hasActed(ctx.roomCode, openKey)) {
        this.markActed(ctx.roomCode, openKey);
        ctx.schedule(ctx.roomCode, openKey, this.gate.openingDelayMs(ctx.snapshot, ctx.bot.playerId), () =>
          this.handleDayDiscussTurn(ctx, g.roundId!, null),
        );
      }
      // 2) 所有存活真人都点了准备投票后，陪玩错峰跟进；若存活真人为 0（观战模式）则讨论片刻后自动推进
      const aliveIds = g.players.filter((p) => p.alive).map((p) => p.playerId);
      if (hasHumanReady(ctx.snapshot, g.readyToVotePlayerIds, aliveIds) && !g.readyToVotePlayerIds.includes(ctx.bot.playerId)) {
        const rtvKey = `rtv:${g.roundId}:${g.dayNumber}:${ctx.bot.playerId}`;
        if (!this.hasActed(ctx.roomCode, rtvKey)) {
          this.markActed(ctx.roomCode, rtvKey);
          const delay = hasAliveHuman(ctx.snapshot, aliveIds)
            ? this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 1800, 3400, 500)
            : this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 12000, 16000, 1100);
          ctx.schedule(ctx.roomCode, rtvKey, delay, () => {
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
        const humanOnPk = g.phase === 'PK_VOTE' && g.pkCandidateIds.some((id) => !isBotMember(ctx.snapshot, id));
        const delay = humanOnPk
          ? this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 11500, 15000, 1300)
          : this.gate.actionDelayMs(ctx.snapshot, ctx.bot.playerId, 5000, 8200, 1500);
        ctx.schedule(ctx.roomCode, k, delay, () => this.handleVote(ctx, g.roundId!, false));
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

    const delay = this.gate.reactionDelayMs(ctx.snapshot, ctx.bot.playerId, check.mentionedMe);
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

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const wolfLog =
      g.wolfChatMessages.map((w) => `${seatMap.get(w.playerId) ?? ''}「${w.nickname}」${w.playerId === ctx.bot.playerId ? '（你自己）' : ''}: ${w.content}`).join('\n') ||
      '（暂无狼聊）';
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt:
        `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n` +
        `你是狼人，正在夜晚与队友商量刀人（优先刀疑似神职或带队好人，也可战术空刀）。可选择 silent(不说话)/speak(狼聊)/act(直接定刀口或改刀口)/speak_and_act(边说边定刀口)。只输出 JSON：{"thought":"内心想法","decision":"speak_and_act","wolfChat":"简短狼聊(24字内)","targetNickname":"目标昵称"}`,
      userPrompt:
        `${classicBoardContext(g, ctx.bot.playerId)}\n可选刀人目标：${targets.map((t) => `${t.seatIndex + 1}号「${t.nickname}」`).join('、')}。\n` +
        `本局全部狼队私聊：\n${wolfLog}\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs)}${ownThoughts}\n` +
        `${isReaction ? '队友刚发了狼聊，请决定是否回应或改刀口。' : '请商量并选择今晚刀谁。'}`,
    });
    const parsed = parseReactiveDecision(res);
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'NIGHT' || ag.nightStep !== 'WOLF_GUARD_SEER' || ag.dayNumber !== g.dayNumber || !ag.myAlive) {
      return;
    }
    if (parsed?.thought) ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}夜`, parsed.thought);
    const wolfChat = typeof res?.wolfChat === 'string' ? res.wolfChat.trim() : parsed?.chat ?? '';
    if (wolfChat && (parsed?.decision === 'speak' || parsed?.decision === 'speak_and_act' || !isReaction)) {
      ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'wolf_chat', { roundId, content: wolfChat.slice(0, 60) });
    }
    const chosenId =
      res && res.targetNickname === null
        ? null
        : resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, targets) ?? pickRandom(targets)!.playerId;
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

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n你是预言家，请结合场上发言与局势选一名最想查验的玩家。只输出 JSON：{"thought":"原因","targetNickname":"昵称"}`,
      userPrompt: `${classicBoardContext(g, ctx.bot.playerId)}\n可查验目标：${pool.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'NIGHT' || ag.nightStep !== 'WOLF_GUARD_SEER' || ag.dayNumber !== g.dayNumber || !ag.myAlive || ag.seerActedTonight) {
      return;
    }
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}夜`, res.thought);
    const targetId = resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, pool) ?? pickRandom(pool)!.playerId;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'seer_check', { roundId, targetPlayerId: targetId });
  }

  private async handleGuardNight(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'NIGHT' || g.guardActedTonight) return;
    const pool = g.players.filter((p) => p.alive && p.playerId !== g.guardLastProtectedId);
    let targetId: string | null = null;
    if (g.dayNumber > 1 && pool.length > 0) {
      const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
      const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
      const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
      const seatMap = classicSeatMap(g);
      const res = await ctx.llm.completeJson({
        difficulty: ctx.bot.difficulty,
        priority: 'high',
        timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
        systemPrompt: `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n你是守卫，每晚选1名存活玩家守护（不可连守同一人；若想空守防同守同救奶穿可填 null）。优先守护已跳出的真预言家或关键神职。只输出 JSON：{"thought":"理由","targetNickname":null或"昵称"}`,
        userPrompt: `${classicBoardContext(g, ctx.bot.playerId)}\n今晚合法守护目标（已自动排除昨晚守过的人）：${pool.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
      });
      const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
      const ag = afterSnap ? asClassic(afterSnap.game) : null;
      if (!ag || ag.roundId !== roundId || ag.phase !== 'NIGHT' || ag.nightStep !== 'WOLF_GUARD_SEER' || ag.dayNumber !== g.dayNumber || !ag.myAlive || ag.guardActedTonight) {
        return;
      }
      if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}夜`, res.thought);
      if (res && res.targetNickname === null) {
        targetId = null;
      } else {
        targetId = resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, pool) ?? pickRandom(pool)?.playerId ?? null;
      }
    } else {
      // 首夜常空守防与女巫解药同守同救奶穿，或随机守一人
      targetId = g.deck.includes('WITCH') && Math.random() < 0.55 ? null : pickRandom(pool)?.playerId ?? null;
    }
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'guard_protect', { roundId, targetPlayerId: targetId });
  }

  private async handleWitchNight(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'NIGHT' || g.nightStep !== 'WITCH' || !g.witchInfo || g.witchInfo.actedTonight) return;
    const info = g.witchInfo;
    const aliveOthers = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId);

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt:
        `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n` +
        `你是女巫：同夜不可同时开解药与毒药；首夜通常倾向救人（除非考虑同守同救风险）；毒药慎重使用（被你毒死的猎人无法开枪）。只输出 JSON：{"thought":"想法","useAntidote":true或false,"poisonNickname":null或"昵称"}`,
      userPrompt:
        `${classicBoardContext(g, ctx.bot.playerId)}\n今晚解药可用：${info.hasAntidote}，今晚狼刀目标：${info.tonightWolfTargetNickname ?? '无（空刀）'}；毒药可用：${info.hasPoison}，可毒目标：${aliveOthers.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'NIGHT' || ag.nightStep !== 'WITCH' || ag.dayNumber !== g.dayNumber || !ag.myAlive || !ag.witchInfo || ag.witchInfo.actedTonight) {
      return;
    }
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}夜`, res.thought);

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

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt:
        `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n` +
        `现在是首日警长投票：警长拥有1.5票。好人请把票投给发言最像真预言家/逻辑最好的警上候选人；狼人可酌情投给上警狼队友或混淆视听（也可填 null 弃票）。只输出 JSON：{"thought":"投票理由","candidateNickname":null或"候选人昵称"}`,
      userPrompt:
        `${classicBoardContext(g, ctx.bot.playerId)}\n警上候选人：${cands.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'SHERIFF_ELECTION' || ag.sheriffStep !== 'VOTE' || ag.sheriffVotedPlayerIds.includes(ctx.bot.playerId)) {
      return;
    }
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '警长投票', res.thought);
    const chosenId =
      res && res.candidateNickname === null
        ? null
        : resolvePlayerId(res?.candidateNickname ?? res?.targetNickname, cands) ?? pickRandom(cands)?.playerId ?? null;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'sheriff_vote', {
      roundId,
      candidatePlayerId: chosenId,
    });
  }

  private async handleHunterShoot(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'HUNTER_SHOOT') return;
    const alive = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId);
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n你是出局的猎人，可以开枪带走一名最可疑的狼人（如果担心误伤好人也可填 null 压枪不开枪）。只输出 JSON：{"thought":"理由","targetNickname":null或"昵称"}`,
      userPrompt: `${classicBoardContext(g, ctx.bot.playerId)}\n存活可选目标：${alive.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'HUNTER_SHOOT' || ag.activeHunterPlayerId !== ctx.bot.playerId) return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '猎人开枪', res.thought);
    const targetId =
      res && res.targetNickname === null
        ? null
        : resolvePlayerId(res?.targetNickname, alive) ?? pickRandom(alive)?.playerId ?? null;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'hunter_shoot', { roundId, targetPlayerId: targetId });
  }

  private async handleSheriffTransfer(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'SHERIFF_TRANSFER') return;
    const alive = g.players.filter((p) => p.alive && p.playerId !== ctx.bot.playerId);
    if (alive.length === 0) {
      ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'transfer_sheriff', { roundId, targetPlayerId: null });
      return;
    }
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 22_000),
      systemPrompt:
        `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n` +
        `你是即将出局的警长，需决定把警徽（1.5票）移交给哪位存活玩家，或填 null 撕毁警徽。好人优先交给确认的好人/金水，狼人优先交给狼队友。只输出 JSON：{"thought":"理由","targetNickname":null或"昵称"}`,
      userPrompt: `${classicBoardContext(g, ctx.bot.playerId)}\n存活可选玩家：${alive.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'SHERIFF_TRANSFER' || ag.activeSheriffTransferPlayerId !== ctx.bot.playerId) return;
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, '警徽移交', res.thought);
    const wolfAlly = g.myRole === 'WEREWOLF' ? alive.find((p) => g.wolfAllyIds.includes(p.playerId)) : undefined;
    const targetId =
      res && res.targetNickname === null
        ? null
        : resolvePlayerId(res?.targetNickname, alive) ?? wolfAlly?.playerId ?? pickRandom(alive)?.playerId ?? null;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'transfer_sheriff', { roundId, targetPlayerId: targetId });
  }

  private async handleLastWords(ctx: BotDriverContext, roundId: string): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || g.phase !== 'LAST_WORDS' || g.lastWordsPlayerId !== ctx.bot.playerId) return;

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const roleHint =
      g.myRole === 'WEREWOLF'
        ? '你是被放逐的狼人，遗言可以假装委屈好人或顺带给好人泼脏水，绝对不能暴露狼队友。'
        : '你是被放逐的好人，遗言请交代自己的真实身份、查验/药水信息与怀疑对象，帮好人指路。';

    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 24_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n你刚被白天公投放逐，现在是你的遗言环节。${roleHint} 发一句 15~55 字有情绪、有信息量的遗言。只输出 JSON：{"thought":"内心想法","chat":"遗言内容"}`,
      userPrompt: `${classicBoardContext(g, ctx.bot.playerId)}\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs)}${ownThoughts}`,
    });

    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== 'LAST_WORDS' || ag.lastWordsPlayerId !== ctx.bot.playerId) return;

    if (typeof res?.thought === 'string' && res.thought.trim()) {
      ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}天遗言`, res.thought.trim());
    }
    const line =
      typeof res?.chat === 'string' && res.chat.trim()
        ? res.chat.trim()
        : ag.myRole === 'WEREWOLF'
          ? '好吧你们投错人了，后面自己小心点吧。'
          : '我是好人被抗推了，大家回头重点看看刚才起哄归票的人！';
    ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, line);

    // 留出 3.8~5 秒让全场玩家看完遗言，再自动结束遗言进入下一环节
    ctx.schedule(ctx.roomCode, `finish_lw:${roundId}:${ag.dayNumber}:${ctx.bot.playerId}`, randInt(3800, 5000), () => {
      const checkSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
      const cg = checkSnap ? asClassic(checkSnap.game) : null;
      if (!cg || cg.roundId !== roundId || cg.phase !== 'LAST_WORDS' || cg.lastWordsPlayerId !== ctx.bot.playerId) return;
      ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'finish_last_words', { roundId });
    });
  }

  private async handleDayDiscussTurn(ctx: BotDriverContext, roundId: string, triggerMsg: RoomChatMessage | null): Promise<void> {
    const snap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const g = snap ? asClassic(snap.game) : null;
    if (!g || g.roundId !== roundId || !g.myAlive) return;
    if (g.phase !== 'DAY_DISCUSS' && g.phase !== 'DAY_VOTE' && g.phase !== 'PK_VOTE' && g.phase !== 'SHERIFF_ELECTION') return;

    const alive = g.players.filter((p) => p.alive);
    const votePool = g.phase === 'PK_VOTE' ? alive.filter((p) => g.pkCandidateIds.includes(p.playerId)) : alive;
    const canChangeVote = g.phase === 'DAY_VOTE' || g.phase === 'PK_VOTE';
    const roleStrategy =
      g.myRole === 'WEREWOLF'
        ? '你是狼人：要伪装好人、合理编造视角或悍跳、制造怀疑，保护狼队友，绝不承认自己是狼。'
        : g.myRole === 'SEER'
          ? '你是真预言家：适时起跳报出准确查验结果（金水/查杀）并带队归票，拆穿假预言家。'
          : g.myRole === 'WITCH' || g.myRole === 'GUARD' || g.myRole === 'HUNTER'
            ? '你是好人神职：权衡隐藏防被首刀与关键时刻亮身份带队，重点抓发言逻辑矛盾。'
            : '你是好人平民：紧盯谁在划水、谁在帮狼人转移焦点、以及查验与票型冲突。';

    const phaseKey = `${g.roundId}:${g.dayNumber}:${g.phase}:${g.nightStep ?? ''}:${g.sheriffStep ?? ''}`;
    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const ownHint =
      formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs) ||
      this.gate.formatOwnSpokenHint(ctx.roomCode, phaseKey, ctx.bot.playerId);

    const openInstruction =
      g.phase === 'SHERIFF_ELECTION'
        ? '你正在警上竞选警长（此时尚未公布昨晚死讯），请发表一句竞选宣言拉票（若你是预言家可直接报首夜查验）。'
        : g.phase === 'PK_VOTE'
          ? '现在进入平票对决，请简短拉票或表明你准备投谁。'
          : '刚进入白天讨论，请结合场上公开时间线与你的身份发表一句简短有信息量的开场观点（或选择沉默观察）。';

    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      systemPrompt: buildReactiveSystemPrompt(
        ctx.bot,
        `${classicRulesManual(g)}\n${roleStrategy}`,
        canChangeVote ? '投票或改票 targetNickname' : '若聊够且有人催投票可 readyToVote:true',
        ',"targetNickname":null或"投票目标昵称","readyToVote":false',
      ),
      userPrompt:
        `${classicBoardContext(g, ctx.bot.playerId)}\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${ownHint}${ownThoughts}\n` +
        (triggerMsg
          ? `刚刚「${seatMap.get(triggerMsg.playerId) ?? ''}${triggerMsg.nickname}」说：“${triggerMsg.content}”。请决定你的反应（可回话、反驳、附和、改选项，也可战略沉默）。`
          : openInstruction),
    });

    const parsed = parseReactiveDecision(res);
    // 二次校验：防止 LLM 返回期间切阶段或重开新局导致跨阶段误发言/跨局独白污染
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== g.phase || ag.dayNumber !== g.dayNumber || !ag.myAlive) return;

    const mentionedMe = Boolean(triggerMsg?.content.includes(ctx.bot.nickname));
    const isHumanTriggered = Boolean(triggerMsg && !isBotMember(afterSnap!, triggerMsg.playerId));

    if (!parsed) {
      // 无 LLM 或限流兜底：仅开场或被点名时发一句轻简短语，并经过防复读守卫
      if (!triggerMsg || mentionedMe) {
        const fallback = triggerMsg ? '嗯我在听，先看看大家怎么盘。' : '昨晚信息不多，我先听听前面发言。';
        if (
          this.gate.tryConsumeSpeech(ctx.roomCode, phaseKey, afterSnap!, ctx.bot.playerId, fallback, {
            mentionedMe,
            isHumanTriggered,
            minSentAt: roundStart,
          })
        ) {
          ctx.bridge.executeBotChat(ctx.roomCode, ctx.bot.playerId, fallback);
        }
      }
      return;
    }

    if (parsed.thought) {
      ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}天`, parsed.thought);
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
    if (parsed.decision === 'act' || parsed.decision === 'speak_and_act') {
      const afterAliveIds = ag.players.filter((p) => p.alive).map((p) => p.playerId);
      if (canChangeVote && !ag.votedPlayerIds.includes(ctx.bot.playerId)) {
        const safePool = votePool.filter((p) => p.playerId !== ctx.bot.playerId);
        const tid = resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, safePool);
        if (tid) {
          ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_vote', { roundId, targetPlayerId: tid });
        }
      } else if (
        ag.phase === 'DAY_DISCUSS' &&
        res?.readyToVote === true &&
        hasHumanReady(afterSnap!, ag.readyToVotePlayerIds, afterAliveIds)
      ) {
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

    const roundStart = ctx.bridge.getRoundStartedAt(ctx.roomCode);
    const roundMsgs = ctx.bridge.getRoundChatMessages(ctx.roomCode);
    const ownThoughts = formatOwnRoundThoughts(ctx.bridge.getOwnBotThoughts(ctx.roomCode, ctx.bot.playerId));
    const seatMap = classicSeatMap(g);
    const shuffledPool = shuffleCopy(pool);
    const res = await ctx.llm.completeJson({
      difficulty: ctx.bot.difficulty,
      priority: 'high',
      timeoutMs: phaseDeadlineTimeoutMs(g.phaseEndsAt, 24_000),
      systemPrompt: `${personaHeaderZh(ctx.bot)}\n${classicRulesManual(g)}\n现在进入${g.phase === 'PK_VOTE' ? '平票PK复投' : '白天公投'}，请结合场上局势与发言选择放逐目标（狼人尽量别投队友）。只输出 JSON：{"thought":"投票理由(20字内)","targetNickname":"目标昵称"}`,
      userPrompt: `${classicBoardContext(g, ctx.bot.playerId)}\n可选放逐候选人：${shuffledPool.map((p) => `${p.seatIndex + 1}号「${p.nickname}」`).join('、')}。\n本局全部公屏：\n${formatRecentChat(snap!, roundStart, ctx.bot.playerId, seatMap, roundMsgs)}${formatOwnRoundHistory(snap!, ctx.bot.playerId, roundStart, roundMsgs)}${ownThoughts}`,
    });
    const afterSnap = ctx.bridge.getPrivateSnapshot(ctx.roomCode, ctx.bot.playerId);
    const ag = afterSnap ? asClassic(afterSnap.game) : null;
    if (!ag || ag.roundId !== roundId || ag.phase !== g.phase || ag.dayNumber !== g.dayNumber || !ag.myAlive || ag.votedPlayerIds.includes(ctx.bot.playerId)) {
      return;
    }
    if (typeof res?.thought === 'string') ctx.bridge.recordBotThought(ctx.roomCode, ctx.bot.playerId, `第${ag.dayNumber}天投票`, res.thought);
    const fallbackPool = g.myRole === 'WEREWOLF' ? pool.filter((p) => !g.wolfAllyIds.includes(p.playerId)) : pool;
    const targetId =
      resolvePlayerId(res?.targetNickname ?? res?.targetPlayerId, pool) ??
      pickRandom(fallbackPool.length > 0 ? fallbackPool : pool)!.playerId;
    ctx.bridge.executeBotGameCommand(ctx.roomCode, ctx.bot.playerId, 'submit_vote', { roundId, targetPlayerId: targetId });
  }
}
