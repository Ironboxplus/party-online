import zlib from 'node:zlib';
import type { BotDifficulty, DrawStroke, GenericRoomSnapshot, RoomChatMessage } from '@online/shared';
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
  return `你是「${bot.nickname}」（风格：${bot.persona.labelZh}——${bot.persona.styleZh}）。${difficultyPromptZh(bot.difficulty)} 严禁透露自己是机器人或模型，公屏发言必须简短自然（10~42字以内），不要长篇大论。`;
}

export function formatRecentChat(snapshot: GenericRoomSnapshot, limit = 12): string {
  const msgs = snapshot.room.chatMessages.slice(-limit);
  if (msgs.length === 0) return '（公屏暂无发言）';
  return msgs.map((m) => `${m.nickname}: ${m.content}`).join('\n');
}

export function isBotMember(snapshot: GenericRoomSnapshot, playerId: string): boolean {
  return Boolean(snapshot.room.members.find((m) => m.playerId === playerId)?.isBot);
}

export function hasHumanReady(snapshot: GenericRoomSnapshot, readyIds: readonly string[]): boolean {
  const readySet = new Set(readyIds);
  const humans = snapshot.room.members.filter((m) => !m.isBot && m.isConnected);
  if (humans.length === 0) return true;
  return humans.some((h) => readySet.has(h.playerId));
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
    `- silent：战略沉默/冷眼观察/故意不理对方（避免话多露馅或无话硬说，但必须在 thought 中写明理由）；\n` +
    `- speak：公屏说一句简短自然、不复读前人的口语（10~40字）；\n` +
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

/**
 * 房间级发言互动节流器：
 * - 真人每次发言：清零 botOnlyStreak，返回 true，强制触发在场陪玩进入模型决策；
 * - 陪玩发言：若点名了当前陪玩或 botOnlyStreak <= 2 允许适度互动；超过上限则暂停互聊直至真人发言或切阶段。
 */
export class ChatEngagementGate {
  private readonly roomStreak = new Map<string, { phaseKey: string; botStreak: number; lastHumanMsgId: string; lastBotMsgId: string }>();

  resetPhase(roomCode: string, phaseKey: string): void {
    const cur = this.roomStreak.get(roomCode);
    if (!cur || cur.phaseKey !== phaseKey) {
      this.roomStreak.set(roomCode, { phaseKey, botStreak: 0, lastHumanMsgId: '', lastBotMsgId: '' });
    }
  }

  shouldTriggerOnChat(
    roomCode: string,
    phaseKey: string,
    snapshot: GenericRoomSnapshot,
    bot: BotMemberInfo,
    message: RoomChatMessage,
  ): { readonly trigger: boolean; readonly isHumanSpeaker: boolean; readonly mentionedMe: boolean } {
    this.resetPhase(roomCode, phaseKey);
    const entry = this.roomStreak.get(roomCode)!;
    const fromBot = isBotMember(snapshot, message.playerId);
    const mentionedMe = message.content.includes(bot.nickname);

    if (!fromBot) {
      if (entry.lastHumanMsgId !== message.id) {
        entry.lastHumanMsgId = message.id;
        entry.botStreak = 0;
      }
      return { trigger: true, isHumanSpeaker: true, mentionedMe };
    }

    if (entry.lastBotMsgId !== message.id) {
      entry.lastBotMsgId = message.id;
      entry.botStreak += 1;
    }
    if (mentionedMe && entry.botStreak <= 3) {
      return { trigger: true, isHumanSpeaker: false, mentionedMe: true };
    }
    if (entry.botStreak <= 2 && Math.random() < 0.45) {
      return { trigger: true, isHumanSpeaker: false, mentionedMe: false };
    }
    return { trigger: false, isHumanSpeaker: false, mentionedMe: false };
  }

  recordBotSpoke(_roomCode: string, _phaseKey: string): void {
    // 计数已在 shouldTriggerOnChat 中同步递增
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
