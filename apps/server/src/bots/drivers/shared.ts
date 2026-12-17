import zlib from 'node:zlib';
import type { BotDifficulty, BotThoughtEntry, DrawStroke, GenericRoomSnapshot, RoomChatMessage } from '@online/shared';
import type { BotMemberInfo } from '../types.js';

export type ReactiveDecisionKind = 'silent' | 'speak' | 'act' | 'speak_and_act';

export interface ReactiveDecision {
  readonly thought: string;
  readonly decision: ReactiveDecisionKind;
  readonly chat: string;
  readonly raw: Record<string, unknown>;
}

export function difficultyPromptZh(difficulty: BotDifficulty): string {
  if (difficulty === 'rookie') {
    return '你的水平定位是「迷糊萌新」：思考简单直接、凭第一印象说话，偶尔会站错边、跟风投票或不小心露怯，语气可爱轻松。';
  }
  if (difficulty === 'master') {
    return '你的水平定位是「高配高手」：密切注意发言漏洞、票型站边与行为逻辑，好人会清晰归票，反派会精准伪装与煽动。';
  }
  return '你的水平定位是「常规玩伴」：逻辑自然、有基本推理能力，像真实朋友打字玩桌游一样简短口语化。';
}

export function personaHeaderZh(bot: BotMemberInfo): string {
  return `你是「${bot.nickname}」（风格：${bot.persona.labelZh}——${bot.persona.styleZh}）。${difficultyPromptZh(bot.difficulty)} 严禁透露自己是机器人或模型，必须严格遵守本局规则、板子配置与真实座位号，绝不编造本局不存在的角色、技能或他人发言；公屏发言简短自然（12~50字），像真实桌游玩家一样有理有据。`;
}

/** 格式化当前对局的全部公屏聊天记录（禁止截断，完整保留当局每一条发言）。 */
export function formatFullRoundChat(
  messages: readonly RoomChatMessage[],
  selfPlayerId?: string,
  seatLabelByPlayerId?: ReadonlyMap<string, string>,
): string {
  if (messages.length === 0) return '（本局公屏暂无发言）';
  return messages
    .map((m) => {
      const seatPrefix = seatLabelByPlayerId?.get(m.playerId);
      const speaker = seatPrefix ? `${seatPrefix}「${m.nickname}」` : m.nickname;
      return `${speaker}${selfPlayerId && m.playerId === selfPlayerId ? '（你自己）' : ''}: ${m.content}`;
    })
    .join('\n');
}

export function formatRecentChat(
  snapshot: GenericRoomSnapshot,
  minSentAt = 0,
  selfPlayerId?: string,
  seatLabelByPlayerId?: ReadonlyMap<string, string>,
  roundMessages?: readonly RoomChatMessage[],
): string {
  const msgs = roundMessages ?? snapshot.room.chatMessages.filter((m) => m.sentAt >= minSentAt);
  return formatFullRoundChat(msgs, selfPlayerId, seatLabelByPlayerId);
}

/** 汇总该陪玩在本局公屏已说过的全部话（当局不截断），防止模型忘记自己前面跳过的身份或前后自相矛盾。 */
export function formatOwnRoundHistory(
  snapshot: GenericRoomSnapshot,
  botPlayerId: string,
  minSentAt = 0,
  roundMessages?: readonly RoomChatMessage[],
): string {
  const source = roundMessages ?? snapshot.room.chatMessages.filter((m) => m.sentAt >= minSentAt);
  const own = source.filter((m) => m.playerId === botPlayerId);
  if (own.length === 0) return '';
  return `\n你本局自己说过的全部发言（标有「你自己」的都是你本人，务必保持立场前后一致、不要和自己打架）：\n${own.map((m) => `- ${m.content}`).join('\n')}`;
}

/** 汇总该陪玩自己本局记录过的全部内心思考轨迹（严格按本人隔离，当局不截断）。 */
export function formatOwnRoundThoughts(thoughts: readonly BotThoughtEntry[]): string {
  if (thoughts.length === 0) return '';
  return `\n你本局此前的全部内心推理记录（仅你本人可见，保持推理连贯）：\n${thoughts.map((t) => `- [${t.phase}] ${t.thought}`).join('\n')}`;
}

export function isBotMember(snapshot: GenericRoomSnapshot, playerId: string): boolean {
  return Boolean(snapshot.room.members.find((m) => m.playerId === playerId)?.isBot);
}

/** 返回存活（或全体）已连线真人中是否至少有一人。 */
export function hasAliveHuman(snapshot: GenericRoomSnapshot, alivePlayerIds?: readonly string[]): boolean {
  const aliveSet = alivePlayerIds ? new Set(alivePlayerIds) : null;
  return snapshot.room.members.some((m) => !m.isBot && m.isConnected && (!aliveSet || aliveSet.has(m.playerId)));
}

/**
 * 仅当所有存活（若提供 alivePlayerIds）且在线的真人都已点击准备时返回 true；
 * 若当前已无存活真人（例如真人已出局观战），返回 true 防止陪玩卡死讨论倒计时。
 */
export function hasHumanReady(
  snapshot: GenericRoomSnapshot,
  readyIds: readonly string[],
  alivePlayerIds?: readonly string[],
): boolean {
  const readySet = new Set(readyIds);
  const aliveSet = alivePlayerIds ? new Set(alivePlayerIds) : null;
  const humans = snapshot.room.members.filter((m) => !m.isBot && m.isConnected && (!aliveSet || aliveSet.has(m.playerId)));
  if (humans.length === 0) return true;
  return humans.every((h) => readySet.has(h.playerId));
}

/** 计算当前陪玩在房间内所有陪玩中的确定性错峰序号（0, 1, 2...），避免所有陪玩同秒扎堆发言或投票。 */
export function botStaggerIndex(snapshot: GenericRoomSnapshot, botPlayerId: string): number {
  const bots = snapshot.room.members.filter((m) => m.isBot);
  const idx = bots.findIndex((m) => m.playerId === botPlayerId);
  return idx >= 0 ? idx : 0;
}

function normalizeChatText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s，。！？、,.!?~～…“”"':：；;（）()【】\[\]\-—·]+/g, '');
}

/** 基于字符二元组（2-gram）Dice 系数计算两句中文口语相似度（0~1）。 */
export function textSimilarity(a: string, b: string): number {
  const na = normalizeChatText(a);
  const nb = normalizeChatText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.length <= 2 || nb.length <= 2) return na === nb ? 1 : 0;
  const gramsA = new Map<string, number>();
  for (let i = 0; i < na.length - 1; i += 1) {
    const g = na.slice(i, i + 2);
    gramsA.set(g, (gramsA.get(g) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < nb.length - 1; i += 1) {
    const g = nb.slice(i, i + 2);
    const cnt = gramsA.get(g) ?? 0;
    if (cnt > 0) {
      overlap += 1;
      gramsA.set(g, cnt - 1);
    }
  }
  return (2 * overlap) / (na.length - 1 + (nb.length - 1));
}

/** 拦截车轱辘复读：与自己近期发言高度相似（>=0.48）或与公屏最近几条雷同（>=0.62）即判为复读。 */
export function isRepetitiveChat(
  candidate: string,
  snapshot: GenericRoomSnapshot,
  botPlayerId: string,
  minSentAt = 0,
): boolean {
  const norm = normalizeChatText(candidate);
  if (norm.length < 2) return true;
  const recent = snapshot.room.chatMessages.filter((m) => m.sentAt >= minSentAt);
  const ownRecent = recent.filter((m) => m.playerId === botPlayerId).slice(-3);
  for (const prev of ownRecent) {
    const prevNorm = normalizeChatText(prev.content);
    if (!prevNorm) continue;
    if (
      prevNorm === norm ||
      (Math.min(norm.length, prevNorm.length) >= 5 && (prevNorm.includes(norm) || norm.includes(prevNorm))) ||
      textSimilarity(norm, prevNorm) >= 0.48
    ) {
      return true;
    }
  }
  const roomRecent = recent.slice(-5);
  for (const prev of roomRecent) {
    if (textSimilarity(norm, prev.content) >= 0.62) {
      return true;
    }
  }
  return false;
}

export function parseReactiveDecision(obj: Record<string, unknown> | null): ReactiveDecision | null {
  if (!obj) return null;
  const thought = typeof obj.thought === 'string' ? obj.thought.trim().slice(0, 180) : '';
  const chat = typeof obj.chat === 'string' ? obj.chat.trim().slice(0, 120) : '';
  const d = typeof obj.decision === 'string' ? obj.decision.trim().toLowerCase() : '';
  let decision: ReactiveDecisionKind;
  if (d === 'silent' || d === 'speak' || d === 'act' || d === 'speak_and_act') {
    decision = d;
  } else if (chat && (obj.targetPlayerId || obj.targetSeatId || obj.approve !== undefined || obj.readyToVote || obj.guess)) {
    decision = 'speak_and_act';
  } else if (chat) {
    decision = 'speak';
  } else if (obj.targetPlayerId || obj.targetSeatId || obj.approve !== undefined || obj.readyToVote || obj.guess) {
    decision = 'act';
  } else {
    decision = 'silent';
  }
  return { thought, decision, chat, raw: obj };
}

export function randInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * Math.max(1, max - min + 1));
}

/** 按阶段倒计时动态收紧必做动作的推理超时，确保在阶段结束前至少留出安全缓冲完成提交。 */
export function phaseDeadlineTimeoutMs(
  phaseEndsAt: number | null | undefined,
  maxMs: number,
  reserveMs = 6_000,
): number {
  if (typeof phaseEndsAt !== 'number' || !Number.isFinite(phaseEndsAt)) return maxMs;
  const msLeft = phaseEndsAt - Date.now();
  if (msLeft <= 2_000) return 1_000;
  const budget = msLeft - Math.min(reserveMs, Math.floor(msLeft * 0.4));
  return Math.max(1_500, Math.min(maxMs, budget));
}

export function pickRandom<T>(items: readonly T[]): T | null {
  if (items.length === 0) return null;
  return items[Math.floor(Math.random() * items.length)] ?? null;
}

/** 复用 google/werewolf_arena 防位置偏置策略：把候选名单洗牌后再喂给模型，避免总是选第一位或最后一位。 */
export function shuffleCopy<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

/** 公共房间动作去重账本（消除各游戏 Driver 重复维护 acted Map 的样板代码）。 */
export class RoomActionLedger {
  private readonly rooms = new Map<string, Set<string>>();

  has(roomCode: string, key: string): boolean {
    return this.rooms.get(roomCode)?.has(key) ?? false;
  }

  claim(roomCode: string, key: string): boolean {
    let set = this.rooms.get(roomCode);
    if (!set) {
      set = new Set();
      this.rooms.set(roomCode, set);
    }
    if (set.has(key)) return false;
    set.add(key);
    return true;
  }

  clear(roomCode: string): void {
    this.rooms.delete(roomCode);
  }
}

/** 复用 google/werewolf_arena 战略沉默与竞价发言思想，构造统一的反应式自主决策系统提示词。 */
export function buildReactiveSystemPrompt(
  bot: BotMemberInfo,
  gameRoleHint: string,
  actionHint: string,
  extraJsonFields: string,
): string {
  return (
    `${personaHeaderZh(bot)} ${gameRoleHint}\n` +
    `你拥有完全自主权，每次被发言或阶段事件触发时，从以下 4 种策略中择一：\n` +
    `- silent：战略沉默/冷眼观察（仅当你刚发过类似观点、或刻意隐藏立场时选择；若有人向你提问、质疑或需要推进讨论，应积极回应，并在 thought 中写明理由）；\n` +
    `- speak：公屏说一句有新角度、简短自然的口语（10~38字，不要原话复读）；\n` +
    `- act：不发言，直接执行或修改选项（${actionHint}）；\n` +
    `- speak_and_act：边发言边执行或修改选项。\n` +
    `只输出合法 JSON（不要 markdown 代码块）：{"thought":"简短内心独白(20字内)","decision":"silent|speak|act|speak_and_act","chat":"发言内容(沉默留空)"${extraJsonFields}}`
  );
}

/** 根据玩家昵称或 playerId 宽容匹配目标（模型有时会回昵称而非 UUID）。 */
export function resolvePlayerId(
  raw: unknown,
  candidates: readonly { readonly playerId: string; readonly nickname: string; readonly seatIndex?: number }[],
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const exactId = candidates.find((c) => c.playerId === trimmed);
  if (exactId) return exactId.playerId;
  const byName = candidates.find((c) => c.nickname === trimmed || trimmed.includes(c.nickname));
  if (byName) return byName.playerId;
  const seatMatch = /^(\d+)号?$/.exec(trimmed);
  if (seatMatch) {
    const idx = Number(seatMatch[1]) - 1;
    const bySeat = candidates.find((c) => c.seatIndex === idx);
    if (bySeat) return bySeat.playerId;
  }
  return null;
}

interface RoomGateEntry {
  phaseKey: string;
  botStreak: number;
  humanTurns: number;
  lastHumanMsgId: string;
  lastBotMsgId: string;
  lastBotSpeakAt: number;
  spokenCountByBot: Map<string, number>;
  spokenLinesByBot: Map<string, string[]>;
}

/**
 * 房间级发言互动节流与防复读守卫：
 * - 真人每次发言：清零 botOnlyStreak 与房间冷却并增加互动配额，强制触发在场陪玩进入模型决策，杜绝“聊几句就哑火”；
 * - 陪玩发言：严格限流互聊，避免多陪玩无限互捧或车轱辘复读；
 * - 统一管理房间级错峰发言间隔、动态互动配额与文本相似度去重。
 */
export class ChatEngagementGate {
  private readonly roomStreak = new Map<string, RoomGateEntry>();

  private getOrCreate(roomCode: string, phaseKey: string): RoomGateEntry {
    const cur = this.roomStreak.get(roomCode);
    if (!cur || cur.phaseKey !== phaseKey) {
      const fresh: RoomGateEntry = {
        phaseKey,
        botStreak: 0,
        humanTurns: 0,
        lastHumanMsgId: '',
        lastBotMsgId: '',
        lastBotSpeakAt: 0,
        spokenCountByBot: new Map(),
        spokenLinesByBot: new Map(),
      };
      this.roomStreak.set(roomCode, fresh);
      return fresh;
    }
    return cur;
  }

  resetPhase(roomCode: string, phaseKey: string): void {
    this.getOrCreate(roomCode, phaseKey);
  }

  /** 阶段开场发言错峰延迟（按陪玩序号阶梯错开，模拟真人轮流开麦）。 */
  openingDelayMs(snapshot: GenericRoomSnapshot, botPlayerId: string): number {
    const idx = botStaggerIndex(snapshot, botPlayerId);
    return 3200 + idx * 3800 + randInt(0, 1400);
  }

  /** 收到公屏发言后的错峰思考延迟（被点名更快回应，其余按序号梯次错开，防止同秒刷屏）。 */
  reactionDelayMs(snapshot: GenericRoomSnapshot, botPlayerId: string, mentionedMe: boolean): number {
    if (mentionedMe) return randInt(1400, 2600);
    const idx = botStaggerIndex(snapshot, botPlayerId);
    return 2200 + idx * 2400 + randInt(0, 900);
  }

  /** 动作决策（投票/上警/夜晚操作等）错峰思考延迟，避免全员不假思索秒点。 */
  actionDelayMs(
    snapshot: GenericRoomSnapshot,
    botPlayerId: string,
    baseMinMs: number,
    baseMaxMs: number,
    stepMs = 1300,
  ): number {
    const idx = botStaggerIndex(snapshot, botPlayerId);
    return randInt(baseMinMs, baseMaxMs) + idx * stepMs;
  }

  /** 提示模型自己在本阶段已说过的全部话，避免原话复读。 */
  formatOwnSpokenHint(roomCode: string, phaseKey: string, botPlayerId: string): string {
    const cur = this.roomStreak.get(roomCode);
    if (!cur || cur.phaseKey !== phaseKey) return '';
    const lines = cur.spokenLinesByBot.get(botPlayerId);
    if (!lines || lines.length === 0) return '';
    return `\n你本阶段已经说过：「${lines.join('」/「')}」。请换新角度推进讨论，避免原话复读。`;
  }

  shouldTriggerOnChat(
    roomCode: string,
    phaseKey: string,
    snapshot: GenericRoomSnapshot,
    bot: BotMemberInfo,
    message: RoomChatMessage,
  ): { readonly trigger: boolean; readonly isHumanSpeaker: boolean; readonly mentionedMe: boolean } {
    const entry = this.getOrCreate(roomCode, phaseKey);
    const fromBot = isBotMember(snapshot, message.playerId);
    const mentionedMe = message.content.includes(bot.nickname);

    if (!fromBot) {
      if (entry.lastHumanMsgId !== message.id) {
        entry.lastHumanMsgId = message.id;
        entry.botStreak = 0;
        entry.humanTurns += 1;
        // 真人发新消息后立刻清零上一轮陪玩冷却，确保首位回应真人的陪玩不被前一条发言间隔吞掉
        entry.lastBotSpeakAt = 0;
      }
      return { trigger: true, isHumanSpeaker: true, mentionedMe };
    }

    if (entry.lastBotMsgId !== message.id) {
      entry.lastBotMsgId = message.id;
      entry.botStreak += 1;
    }
    if (mentionedMe && entry.botStreak <= 2) {
      return { trigger: true, isHumanSpeaker: false, mentionedMe: true };
    }
    if (entry.botStreak <= 1 && Math.random() < 0.25) {
      return { trigger: true, isHumanSpeaker: false, mentionedMe: false };
    }
    return { trigger: false, isHumanSpeaker: false, mentionedMe: false };
  }

  /**
   * 发言落地前的最终节流与防复读守卫：
   * - 过滤空文本或与自己/公屏近期高度雷同的复读句；
   * - 限制单陪玩单阶段发言条数（被真人点名时放宽上限，保证有问必答）；
   * - 限制房间内任意两名陪玩连续发言的最小间隔（非点名 >= 3.8s，点名 >= 1.4s），彻底消除刷屏。
   */
  tryConsumeSpeech(
    roomCode: string,
    phaseKey: string,
    snapshot: GenericRoomSnapshot,
    botPlayerId: string,
    text: string,
    options: {
      readonly mentionedMe?: boolean;
      readonly isHumanTriggered?: boolean;
      readonly minSentAt?: number;
      readonly maxPerPhase?: number;
    } = {},
  ): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const entry = this.getOrCreate(roomCode, phaseKey);
    const mentionedMe = options.mentionedMe === true;
    const minSentAt = options.minSentAt ?? 0;

    if (isRepetitiveChat(trimmed, snapshot, botPlayerId, minSentAt)) {
      return false;
    }

    const baseCap = options.maxPerPhase ?? 3;
    // 真人每发言一轮即动态增加互动配额，杜绝 5 分钟长讨论后半程陪玩集体哑火
    const cap = baseCap + entry.humanTurns + (mentionedMe ? 3 : 0);
    const used = entry.spokenCountByBot.get(botPlayerId) ?? 0;
    if (used >= cap) {
      return false;
    }

    const now = Date.now();
    const minGapMs = mentionedMe ? 1200 : options.isHumanTriggered ? 2400 : 4000;
    if (entry.lastBotSpeakAt > 0 && now - entry.lastBotSpeakAt < minGapMs) {
      return false;
    }

    entry.lastBotSpeakAt = now;
    entry.spokenCountByBot.set(botPlayerId, used + 1);
    const lines = entry.spokenLinesByBot.get(botPlayerId) ?? [];
    lines.push(trimmed);
    entry.spokenLinesByBot.set(botPlayerId, lines);
    return true;
  }

  recordBotSpoke(_roomCode: string, _phaseKey: string): void {
    // 计数已由 tryConsumeSpeech 与 shouldTriggerOnChat 统一维护
  }

  cleanup(roomCode: string): void {
    this.roomStreak.delete(roomCode);
  }
}

// ============================================================
// 零依赖纯 Node 矢量笔迹光栅化 -> PNG DataURL（供 glm-4v-flash 看图猜词）
// ============================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length === 6) {
    const n = Number.parseInt(clean, 16);
    if (Number.isFinite(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  return [20, 20, 24];
}

export function renderDrawStrokesToPngDataUrl(strokes: readonly DrawStroke[], width = 256, height = 160): string {
  const rgb = Buffer.alloc(width * height * 3, 255);

  const plotDisc = (cx: number, cy: number, radius: number, r: number, g: number, b: number) => {
    const rr = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(width - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(height - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y += 1) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x += 1) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= rr) {
          const idx = (y * width + x) * 3;
          rgb[idx] = r;
          rgb[idx + 1] = g;
          rgb[idx + 2] = b;
        }
      }
    }
  };

  for (const s of strokes) {
    const [r, g, b] = s.tool === 'eraser' ? [255, 255, 255] : parseHexColor(s.color);
    const radius = Math.max(1.5, Math.min(8, (s.width / 2) * 0.45));
    const pts = s.points;
    for (let i = 0; i < pts.length; i += 1) {
      const p0 = pts[i]!;
      const x0 = p0.x * (width - 1);
      const y0 = p0.y * (height - 1);
      plotDisc(x0, y0, radius, r, g, b);
      if (i > 0) {
        const prev = pts[i - 1]!;
        const px = prev.x * (width - 1);
        const py = prev.y * (height - 1);
        const dist = Math.hypot(x0 - px, y0 - py);
        const steps = Math.max(1, Math.ceil(dist / 1.5));
        for (let k = 1; k < steps; k += 1) {
          const t = k / steps;
          plotDisc(px + (x0 - px) * t, py + (y0 - py) * t, radius, r, g, b);
        }
      }
    }
  }

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    rgb.copy(raw, y * stride + 1, y * width * 3, (y + 1) * width * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = zlib.deflateSync(raw, { level: 6 });
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}
