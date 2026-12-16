/**
 * 「同游」权威 WebSocket 控制面客户端（与 React 无关，便于单测）。
 *
 * - 同源 /ws 连接（?ws= 覆盖仅开发构建或同源时生效），断线按 500ms → 1s → 2s → 4s → 8s 指数退避重连；
 * - 连上后若 sessionStorage 存有凭证，自动 reconnect_room 恢复完整权威快照；
 * - 收到 session_replaced / 4001 关闭时停止重连；恢复凭证失效（ROOM_NOT_FOUND / RECONNECT_TOKEN_MISMATCH）时清理凭证回大厅；
 * - 每条命令生成唯一 commandId，追踪 inFlightCommandId 与 command_ack / command_error 回执；
 * - 所有入站帧用 @online/shared 的 platformServerEventSchema 校验；
 * - ping/pong 估算服务端时钟偏移；
 * - 房间公屏聊天：快照 room.chatMessages 是历史，room_chat_message 是增量，二者按 id 去重保序合并到
 *   chatMessages（断线重连后由新快照补齐历史）；离房 / 换房时清空。
 * - plugin_event 记录「自最近一次房间快照以来」的积压（有上限）：舞台懒加载挂载晚于快照时，
 *   可按「当前快照 + 积压增量」还原状态（例如扫雷对局中只发增量、不重推快照）。
 * - 高频可丢的实时信号（瞄准角度、光标）走 gameSignal：不占用命令在途状态，回执与拒绝都静默丢弃。
 */
import {
  normalizeUserText,
  platformServerEventSchema,
  type BotDifficulty,
  type ClientEvent,
  type GenericRoomSnapshot,
  type MediaPolicy,
  type PlatformServerEvent,
  type RoomChatMessage,
} from '@online/shared';
import { createCommandId } from '../lib/command-id';
import { mergeById } from '../lib/merge-by-id';
import {
  clearSession,
  loadSession,
  saveSession,
  type KeyValueStorage,
  type StoredSession,
} from './credentials';
import { presentServerError } from './server-text';

export type WsStatus = 'connecting' | 'open' | 'reconnecting' | 'replaced';

export type PluginEvent = Extract<PlatformServerEvent, { event: 'plugin_event' }>;

export interface ClientNotice {
  readonly id: number;
  readonly tone: 'info' | 'error';
  readonly text: string;
}

export interface PlatformState {
  readonly status: WsStatus;
  readonly session: StoredSession | null;
  readonly snapshot: GenericRoomSnapshot | null;
  readonly voicePolicy: MediaPolicy | null;
  readonly clockOffsetMs: number;
  readonly inFlightCommandId: string | null;
  /** 正在进行的建房 / 加入 / 恢复请求（大厅据此显示等待态）。 */
  readonly entryPending: 'create' | 'join' | 'reconnect' | null;
  readonly notice: ClientNotice | null;
  /** 当前房间公屏聊天（快照历史 + 实时增量，按 id 去重、按发送时间排序）。 */
  readonly chatMessages: readonly RoomChatMessage[];
}

/** 客户端保留的公屏消息上限（服务端同样只保留最近若干条）。 */
export const ROOM_CHAT_CLIENT_CAP = 200;
/** 公屏单条消息长度上限，与服务端 send_room_chat 校验一致。 */
export const ROOM_CHAT_MAX_LENGTH = 240;

type CommandBody = ClientEvent extends infer E
  ? E extends { commandId: string }
    ? Omit<E, 'commandId'>
    : never
  : never;

export const RECONNECT_BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000] as const;
/** 快照之后积压的 plugin_event 上限；超出后积压作废（不能再保证「快照 + 积压」完整）。 */
export const PLUGIN_BACKLOG_CAP = 1_024;

export interface PluginEventSubscribeOptions {
  /** 订阅时先同步回放自最近一次房间快照以来收到的 plugin_event（积压溢出时不回放）。 */
  readonly replaySinceSnapshot?: boolean;
}
const PING_INTERVAL_MS = 10_000;
const SESSION_REPLACED_CLOSE_CODE = 4001;

export interface WebSocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface PlatformClientOptions {
  readonly url: string;
  readonly storage: KeyValueStorage;
  readonly createSocket?: (url: string) => WebSocketLike;
  readonly now?: () => number;
}

const OPEN = 1;

export interface ResolveWsUrlOptions {
  /** 是否允许 ?ws= 指向其它源（仅开发构建放开，生产构建传 false）。 */
  readonly allowCrossOrigin: boolean;
}

/**
 * 计算控制面 WebSocket 地址：默认同源 /ws。
 * ?ws= 覆盖只接受 ws/wss 协议；生产构建下还必须与当前页面同源（https↔wss、http↔ws 且主机端口一致），
 * 防止钓鱼链接把连接导向第三方服务器，进而截获 sessionStorage 中的恢复凭证。
 */
export function resolveWsUrl(
  loc: Pick<Location, 'protocol' | 'host' | 'search'>,
  options: ResolveWsUrlOptions,
): string {
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  const sameOrigin = `${proto}//${loc.host}/ws`;
  const override = new URLSearchParams(loc.search).get('ws');
  if (!override) return sameOrigin;
  let target: URL;
  try {
    target = new URL(override, sameOrigin);
  } catch {
    return sameOrigin;
  }
  if (target.protocol !== 'ws:' && target.protocol !== 'wss:') return sameOrigin;
  if (!options.allowCrossOrigin && (target.protocol !== proto || target.host !== loc.host)) return sameOrigin;
  return target.href;
}

function latestPolicy(a: MediaPolicy | null, b: MediaPolicy | null): MediaPolicy | null {
  if (!a) return b;
  if (!b) return a;
  return b.updatedAt >= a.updatedAt ? b : a;
}

/** 纯瞬态实时信号不进入增量积压队列，避免 12 人高频光标撑爆 PLUGIN_BACKLOG_CAP 导致盘面增量丢弃。 */
const TRANSIENT_PLUGIN_EVENT_KINDS = new Set(['minesweeper_cursor', 'bubble_aim_updated']);

export class PlatformClient {
  private state: PlatformState;
  private readonly listeners = new Set<() => void>();
  private readonly pluginListeners = new Set<(e: PluginEvent) => void>();
  private readonly settledListeners = new Set<(commandId: string, ok: boolean) => void>();
  /** 自最近一次房间快照以来收到的状态增量 plugin_event；null 表示已溢出作废。 */
  private pluginBacklog: PluginEvent[] | null = [];
  /** 已发出、尚未收到回执的普通命令号（断线时统一结算为失败，防发射冷却等状态永久卡死）。 */
  private readonly pendingCommandIds = new Set<string>();
  /** 已发出、尚未收到回执的 gameSignal 命令号（回执静默消化）。 */
  private readonly signalIds = new Set<string>();
  private socket: WebSocketLike | null = null;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private noticeSeq = 0;
  private reconnectCommandId: string | null = null;
  private entryCommandId: string | null = null;
  private pendingNickname = '';
  private bestRttMs = Number.POSITIVE_INFINITY;
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly now: () => number;

  constructor(private readonly options: PlatformClientOptions) {
    this.createSocket =
      options.createSocket ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
    this.now = options.now ?? (() => Date.now());
    this.state = {
      status: 'connecting',
      session: loadSession(options.storage),
      snapshot: null,
      voicePolicy: null,
      clockOffsetMs: 0,
      inFlightCommandId: null,
      entryPending: null,
      notice: null,
      chatMessages: [],
    };
  }

  // ------------------------------------------------------------ 订阅

  getState = (): PlatformState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  onPluginEvent(fn: (e: PluginEvent) => void, options: PluginEventSubscribeOptions = {}): () => void {
    if (options.replaySinceSnapshot && this.pluginBacklog) {
      for (const e of [...this.pluginBacklog]) fn(e);
    }
    this.pluginListeners.add(fn);
    return () => this.pluginListeners.delete(fn);
  }

  /** 命令收到回执（ok=true）或被拒绝（ok=false）时通知；gameSignal 不在此列。 */
  onCommandSettled(fn: (commandId: string, ok: boolean) => void): () => void {
    this.settledListeners.add(fn);
    return () => this.settledListeners.delete(fn);
  }

  private settle(commandId: string | undefined, ok: boolean): void {
    if (commandId === undefined) return;
    this.pendingCommandIds.delete(commandId);
    for (const fn of this.settledListeners) fn(commandId, ok);
  }

  /** 新快照即新的状态基线：此前积压的增量已包含在快照里。 */
  private resetPluginBacklog(): void {
    this.pluginBacklog = [];
  }

  private set(patch: Partial<PlatformState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  private notify(text: string, tone: 'info' | 'error' = 'info'): void {
    this.noticeSeq += 1;
    this.set({ notice: { id: this.noticeSeq, tone, text } });
  }

  // ------------------------------------------------------------ 连接生命周期

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onclose = null;
      s.onmessage = null;
      s.onerror = null;
      s.onopen = null;
      s.close();
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.reconnectTimer = null;
    this.pingTimer = null;
  }

  private open(): void {
    if (this.stopped) return;
    let ws: WebSocketLike;
    try {
      ws = this.createSocket(this.options.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = ws;
    ws.onopen = () => this.handleOpen(ws);
    ws.onmessage = (ev) => this.handleRaw(ev.data);
    ws.onerror = () => {
      /* 错误随后一定伴随 close，由 onclose 统一处理 */
    };
    ws.onclose = (ev) => this.handleClose(ws, ev.code);
  }

  private handleOpen(ws: WebSocketLike): void {
    if (ws !== this.socket) return;
    this.attempt = 0;
    this.set({ status: 'open' });
    this.sendPing();
    this.pingTimer = setInterval(() => this.sendPing(), PING_INTERVAL_MS);
    const session = this.state.session;
    if (session) {
      const commandId = createCommandId();
      this.reconnectCommandId = commandId;
      this.set({ entryPending: 'reconnect' });
      this.rawSend({
        event: 'reconnect_room',
        commandId,
        roomCode: session.roomCode,
        playerId: session.playerId,
        recoveryToken: session.recoveryToken,
      });
    }
  }

  private handleClose(ws: WebSocketLike, code: number): void {
    if (ws !== this.socket) return;
    this.socket = null;
    this.clearTimers();
    this.entryCommandId = null;
    this.reconnectCommandId = null;
    this.signalIds.clear();
    if (this.pendingCommandIds.size > 0) {
      for (const id of [...this.pendingCommandIds]) this.settle(id, false);
    }
    this.set({ inFlightCommandId: null, entryPending: null });
    if (code === SESSION_REPLACED_CLOSE_CODE || this.state.status === 'replaced') {
      this.set({ status: 'replaced' });
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay =
      RECONNECT_BACKOFF_MS[Math.min(this.attempt, RECONNECT_BACKOFF_MS.length - 1)] ?? 8_000;
    this.attempt += 1;
    this.set({ status: 'reconnecting' });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  /** 被另一处连接顶替后，用户主动选择在本标签页重新接管。 */
  retakeSession(): void {
    if (this.state.status !== 'replaced') return;
    this.attempt = 0;
    this.set({ status: 'connecting' });
    this.open();
  }

  private rawSend(msg: ClientEvent): boolean {
    const ws = this.socket;
    if (!ws || ws.readyState !== OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  private sendPing(): void {
    this.rawSend({ event: 'ping', clientTime: this.now() });
  }

  // ------------------------------------------------------------ 入站

  private handleRaw(data: unknown): void {
    if (typeof data !== 'string') return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = platformServerEventSchema.safeParse(json);
    if (!parsed.success) return;
    this.handleEvent(parsed.data);
  }

  handleEvent(msg: PlatformServerEvent): void {
    switch (msg.event) {
      case 'room_joined': {
        const session: StoredSession = {
          roomCode: msg.roomCode,
          playerId: msg.playerId,
          recoveryToken: msg.recoveryToken,
          nickname:
            msg.snapshot.room.members.find((m) => m.playerId === msg.playerId)?.nickname ??
            this.pendingNickname,
        };
        saveSession(this.options.storage, session);
        if (msg.commandId === this.entryCommandId) this.entryCommandId = null;
        if (msg.commandId === this.reconnectCommandId) this.reconnectCommandId = null;
        const sameRoom = this.state.snapshot?.room.roomCode === msg.roomCode;
        this.resetPluginBacklog();
        this.set({
          session,
          snapshot: msg.snapshot as GenericRoomSnapshot,
          chatMessages: mergeById(sameRoom ? this.state.chatMessages : [], msg.snapshot.room.chatMessages, ROOM_CHAT_CLIENT_CAP),
          voicePolicy: latestPolicy(null, msg.snapshot.room.voicePolicy),
          entryPending: null,
          inFlightCommandId:
            this.state.inFlightCommandId === msg.commandId ? null : this.state.inFlightCommandId,
        });
        return;
      }
      case 'room_snapshot': {
        const cur = this.state.snapshot;
        const next = msg.snapshot as GenericRoomSnapshot;
        if (!this.state.session) return;
        if (next.room.roomCode !== this.state.session.roomCode) return;
        if (cur && cur.room.roomCode === next.room.roomCode && next.stateVersion < cur.stateVersion) return;
        this.resetPluginBacklog();
        this.set({
          snapshot: next,
          chatMessages: mergeById(this.state.chatMessages, next.room.chatMessages, ROOM_CHAT_CLIENT_CAP),
          voicePolicy: latestPolicy(this.state.voicePolicy, next.room.voicePolicy),
        });
        return;
      }
      case 'room_chat_message': {
        // 只合并当前房间的消息：离房 / 换房后迟到的旧房间消息直接丢弃
        if (!this.state.session || msg.roomCode !== this.state.session.roomCode) return;
        this.set({ chatMessages: mergeById(this.state.chatMessages, [msg.message], ROOM_CHAT_CLIENT_CAP) });
        return;
      }
      case 'voice_policy_updated': {
        // 只接受当前房间的策略：离房 / 换房后迟到的旧房间事件不得改写本房发言权
        if (!this.state.session || msg.roomCode !== this.state.session.roomCode) return;
        const { event: _e, roomCode: _r, ...policy } = msg;
        this.set({ voicePolicy: latestPolicy(this.state.voicePolicy, policy) });
        return;
      }
      case 'command_ack': {
        if (this.signalIds.delete(msg.commandId)) return;
        if (this.state.inFlightCommandId === msg.commandId) this.set({ inFlightCommandId: null });
        this.settle(msg.commandId, true);
        return;
      }
      case 'command_error': {
        // 实时信号可丢：过期的光标 / 瞄准被拒绝不打扰玩家
        if (msg.commandId !== undefined && this.signalIds.delete(msg.commandId)) return;
        this.settle(msg.commandId, false);
        const text = presentServerError(msg.code, msg.messageZh);
        const isReconnect = msg.commandId !== undefined && msg.commandId === this.reconnectCommandId;
        const isEntry = msg.commandId !== undefined && msg.commandId === this.entryCommandId;
        if (isReconnect) {
          this.reconnectCommandId = null;
          if (msg.code === 'ROOM_NOT_FOUND' || msg.code === 'RECONNECT_TOKEN_MISMATCH' || msg.code === 'UNAUTHORIZED') {
            clearSession(this.options.storage);
            this.set({ session: null, snapshot: null, voicePolicy: null, entryPending: null, chatMessages: [] });
            this.notify('原房间已失效，已返回大厅', 'error');
            return;
          }
          this.set({ entryPending: null });
        }
        if (isEntry) {
          this.entryCommandId = null;
          this.set({ entryPending: null });
        }
        if (msg.commandId !== undefined && this.state.inFlightCommandId === msg.commandId) {
          this.set({ inFlightCommandId: null });
        }
        this.notify(text, 'error');
        return;
      }
      case 'plugin_event': {
        if (this.pluginBacklog && !TRANSIENT_PLUGIN_EVENT_KINDS.has(msg.kind)) {
          if (this.pluginBacklog.length < PLUGIN_BACKLOG_CAP) this.pluginBacklog.push(msg);
          else this.pluginBacklog = null;
        }
        for (const fn of this.pluginListeners) fn(msg);
        return;
      }
      case 'session_replaced': {
        this.set({ status: 'replaced' });
        this.notify('账号已在另一处恢复连接', 'error');
        return;
      }
      case 'left_room': {
        clearSession(this.options.storage);
        this.set({ session: null, snapshot: null, voicePolicy: null, inFlightCommandId: null, chatMessages: [] });
        return;
      }
      case 'pong': {
        const t = this.now();
        const rtt = t - msg.clientTime;
        if (rtt < 0) return;
        // 取往返最短的一次样本作为偏移估计（排队延迟最小，最接近真实单程对称）
        if (rtt <= this.bestRttMs * 1.5 || this.state.clockOffsetMs === 0) {
          this.bestRttMs = Math.min(this.bestRttMs, rtt);
          const offset = Math.round(msg.serverTime - (msg.clientTime + rtt / 2));
          this.set({ clockOffsetMs: offset });
        }
        return;
      }
      case 'knowledge_update':
      case 'public_phase_changed':
        // 两者之后服务端都会推送对应的个人快照；界面只以快照为准
        return;
    }
  }

  // ------------------------------------------------------------ 出站

  /** 发送带幂等 commandId 的命令；连接未就绪时返回 null 并提示。 */
  send(body: CommandBody): string | null {
    const commandId = createCommandId();
    const ok = this.rawSend({ ...body, commandId } as ClientEvent);
    if (!ok) {
      this.notify('与服务器的连接尚未就绪，请稍候再试', 'error');
      return null;
    }
    this.pendingCommandIds.add(commandId);
    this.set({ inFlightCommandId: commandId });
    return commandId;
  }

  createRoom(gameId: string, nickname: string): void {
    this.pendingNickname = nickname;
    const id = this.send({ event: 'create_room', gameId, nickname });
    if (id) {
      this.entryCommandId = id;
      this.set({ entryPending: 'create' });
    }
  }

  joinRoom(roomCode: string, nickname: string): void {
    this.pendingNickname = nickname;
    const id = this.send({ event: 'join_room', roomCode, nickname });
    if (id) {
      this.entryCommandId = id;
      this.set({ entryPending: 'join' });
    }
  }

  leaveRoom(): void {
    const sent = this.send({ event: 'leave_room' });
    if (!sent) {
      // 离线时也允许回到大厅：本地凭证作废，服务端成员随断线宽限回收
      clearSession(this.options.storage);
      this.set({ session: null, snapshot: null, voicePolicy: null, chatMessages: [] });
    }
  }

  gameCommand(action: string, payload: Record<string, unknown>): string | null {
    return this.send({ event: 'game_command', action, payload });
  }

  /**
   * 高频、可丢的实时信号（瞄准角度、光标位置）：仍带幂等 commandId，但不占用 inFlightCommandId
   * （不会让界面进入「命令在途」），连接未就绪时静默丢弃，服务端的回执与拒绝也都静默消化。
   */
  gameSignal(action: string, payload: Record<string, unknown>): boolean {
    const commandId = createCommandId();
    const ok = this.rawSend({ event: 'game_command', commandId, action, payload });
    if (ok) this.signalIds.add(commandId);
    return ok;
  }

  /**
   * 发送房间公屏消息：先按服务端同一规则规范化（去控制 / 零宽字符、合并空白），空消息不发送。
   * 夜晚禁言或出局亡灵时服务端会以 CHAT_MUTED 拒绝，界面也会提前禁用输入框。
   */
  sendRoomChat(content: string): string | null {
    const text = normalizeUserText(content).slice(0, ROOM_CHAT_MAX_LENGTH);
    if (text.length === 0) return null;
    return this.send({ event: 'send_room_chat', content: text });
  }

  inviteBot(difficulty: BotDifficulty = 'normal'): string | null {
    return this.send({ event: 'invite_bot', difficulty });
  }

  fillBots(difficulty: BotDifficulty = 'normal', targetCount?: number): string | null {
    return this.send({ event: 'fill_bots', difficulty, ...(targetCount !== undefined ? { targetCount } : {}) });
  }

  removeBot(playerId: string): string | null {
    return this.send({ event: 'remove_bot', playerId });
  }

  clearBots(): string | null {
    return this.send({ event: 'clear_bots' });
  }

  dismissNotice(id: number): void {
    if (this.state.notice?.id === id) this.set({ notice: null });
  }
}
