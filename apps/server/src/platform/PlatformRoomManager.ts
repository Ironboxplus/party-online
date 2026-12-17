/**
 * 联机平台公共房间与成员管理层（完全插件化、高内聚低耦合、进程级容错）。
 *
 * 严格安全与解耦设计：
 * - 零引用具体游戏引擎，全部通过 GamePluginRegistry + GamePlugin SPI 驱动；
 * - 按接收方成员独立递增 `member.stateVersion`，彻底杜绝共享版本号侧信道泄露夜晚行动；
 * - 统一 `attachSocket` 入口：切换房间/角色前必走完整旧连接下线，彻底消除幽灵成员与跨房串流；
 * - 幂等缓存按 `playerId` 分桶（每人 128 条），防止高频画板笔迹挤出其他玩家的幂等记录；
 * - 昵称经 `normalizeUserText` / `normalizeComparableKey` 清洗，免疫零宽与 BiDi 控制符绕过；
 * - `maxRooms` 房间容量上限（默认 500）防内存 DoS；
 * - 全量 `try/catch` 进程级异常隔离：单个故障插件返回中文 `INTERNAL_ERROR`，绝不拖垮其他房间与进程；
 * - 暴露 `getRoomMediaPolicyForParticipant` 供 LiveKit Webhook 在 `participant_joined` 补齐禁言。
 */

import crypto from 'node:crypto';
import WebSocket from 'ws';
import {
  ERROR_MESSAGES,
  clientEventSchema,
  normalizeComparableKey,
  normalizeUserText,
  type BotDifficulty,
  type BotThoughtEntry,
  type ClientEvent,
  type ErrorCode,
  type GenericRoomSnapshot,
  type MediaPolicy,
  type PlatformServerEvent,
  type PublicMemberView,
  type RoomChatMessage,
  type WebrtcDashboardMember,
} from '@online/shared';
import type { BotManager } from '../bots/BotManager.js';
import { pickUnusedBotPersona, type BotPersona } from '../bots/personas.js';
import type { BotMemberInfo } from '../bots/types.js';
import { resolveTimingConfig, type ServerTimingConfig } from '../config.js';
import {
  formatLiveKitRoomName,
  type LiveKitVoiceService,
} from '../voice/LiveKitVoiceService.js';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
  PlatformMemberSnapshot,
} from './GamePlugin.js';
import type { GamePluginRegistry } from './GamePluginRegistry.js';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_MAX_ROOMS = 500;
const MAX_COMMAND_CACHE_PER_PLAYER = 128;
const MAX_ROOM_CHAT_MESSAGES = 500;
const MAX_BOT_THOUGHTS_PER_ROUND = 500;
const CHAT_RATE_WINDOW_MS = 3_000;
const CHAT_RATE_MAX_MESSAGES = 5;
const TERMINAL_PHASES = new Set(['GAME_OVER', 'RESOLUTION', 'RESULT']);

interface PublicMember {
  readonly playerId: string;
  readonly nickname: string;
  readonly normalizedNickname: string;
  readonly recoveryToken: string;
  isHost: boolean;
  isConnected: boolean;
  isReady: boolean;
  readonly joinedAt: number;
  voiceMutedByUser: boolean;
  readonly colorIndex: number;
  /** 按接收方成员各自单调递增的快照版本号，彻底消除夜晚私发快照引发的版本号侧信道泄露。 */
  stateVersion: number;
  readonly isBot?: boolean;
  readonly botDifficulty?: BotDifficulty;
  readonly botPersona?: BotPersona;
}

type CachedCommandResult =
  | { readonly ok: true; readonly messageZh?: string }
  | { readonly ok: false; readonly code: ErrorCode; readonly messageZh: string };

interface PublicRoom {
  readonly roomCode: string;
  readonly gameId: string;
  readonly plugin: GamePlugin;
  hostPlayerId: string;
  readonly members: Map<string, PublicMember>;
  readonly createdAt: number;
  lastActivityAt: number;
  /** 仅由真人玩家操作更新的活跃时间戳，防止孤儿房陪玩自循环永远不回收。 */
  lastHumanActivityAt: number;
  mediaPolicy: MediaPolicy;
  /** 房间公共文字聊天环形缓冲（最近 500 条），断线重连自动恢复。 */
  readonly chatMessages: RoomChatMessage[];
  /** 当前对局完整公屏聊天记录（供智能陪玩读取当局全部上下文，绝不截断，再开新局时清空）。 */
  readonly roundChatMessages: RoomChatMessage[];
  /** 本局智能陪玩私有内心独白（局内严格保密，仅在终局阶段公开用于赛后复盘）。 */
  readonly botThoughts: BotThoughtEntry[];
  /** 当前对局开局时间戳（毫秒），用于跨局彻底隔离公屏上下文，避免旧局发言污染新局。 */
  roundStartedAt: number;
  /** 是否已完成过至少一局，用于再开新局时清空旧局公屏聊天。 */
  hasCompletedRound: boolean;
  lastObservedPhase: string;
  /** 按成员 playerId 隔离的公屏发言滑动窗口时间戳（3 秒最多 5 条）。 */
  readonly chatTimestampsByPlayer: Map<string, number[]>;
  /** 按成员 playerId 分桶的命令幂等缓存，避免高频画手把其他玩家的 commandId 挤出缓存。 */
  readonly commandAcksByPlayer: Map<string, Map<string, CachedCommandResult>>;
  hostDisconnectTimer: ReturnType<typeof setTimeout> | null;
  readonly session: GamePluginSession;
}

interface ConnectionRef {
  readonly roomCode: string;
  readonly playerId: string;
}

export interface PlatformRoomManagerOptions {
  readonly pluginRegistry: GamePluginRegistry;
  readonly timing?: Partial<ServerTimingConfig>;
  readonly voiceService?: LiveKitVoiceService;
  readonly botManager?: BotManager;
  /** 单进程允许同时存在的最大房间数（默认 500），超限返回 SERVER_BUSY。 */
  readonly maxRooms?: number;
}

export interface DashboardRoomSummary {
  readonly roomCode: string;
  readonly gameId: string;
  readonly gameNameZh: string;
  readonly phase: string;
  readonly memberCount: number;
  readonly connectedMemberCount: number;
  readonly mediaPolicy: MediaPolicy;
  readonly livekitRoomName: string;
  readonly members: WebrtcDashboardMember[];
}

export type VoiceCredentialVerificationResult =
  | {
      readonly ok: true;
      readonly roomCode: string;
      readonly playerId: string;
      readonly nickname: string;
      readonly canPublish: boolean;
      readonly mediaPolicy: MediaPolicy;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: ErrorCode;
      readonly messageZh: string;
    };

function generateRecoveryToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function constantTimeTokenMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * 将已通过 Zod 校验的客户端游戏命令事件归一化为统一插件命令对象。
 */
function toPluginCommand(
  msg: Exclude<
    ClientEvent,
    {
      event:
        | 'ping'
        | 'create_room'
        | 'join_room'
        | 'reconnect_room'
        | 'leave_room'
        | 'toggle_ready'
        | 'set_voice_mute_preference'
        | 'send_room_chat'
        | 'invite_bot'
        | 'fill_bots'
        | 'remove_bot'
        | 'clear_bots';
    }
  >,
  isHost: boolean,
): GamePluginCommand {
  if (msg.event === 'game_command') {
    return {
      action: msg.action,
      payload: msg.payload,
      isHost,
    };
  }
  const { event, commandId: _ignored, ...rest } = msg;
  return {
    action: event,
    payload: rest as Record<string, unknown>,
    isHost,
  };
}

export class PlatformRoomManager {
  private readonly rooms = new Map<string, PublicRoom>();
  private readonly memberSockets = new Map<string, WebSocket>();
  private readonly socketIndex = new Map<WebSocket, ConnectionRef>();
  private readonly pluginRegistry: GamePluginRegistry;
  private readonly timing: ServerTimingConfig;
  private readonly voiceService?: LiveKitVoiceService;
  private readonly botManager?: BotManager;
  private readonly maxRooms: number;
  private gcTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: PlatformRoomManagerOptions) {
    this.pluginRegistry = options.pluginRegistry;
    this.timing = resolveTimingConfig(options.timing);
    this.voiceService = options.voiceService;
    this.botManager = options.botManager;
    this.maxRooms =
      options.maxRooms !== undefined && options.maxRooms >= 1
        ? Math.trunc(options.maxRooms)
        : DEFAULT_MAX_ROOMS;

    if (this.botManager) {
      this.botManager.attachBridge({
        getPrivateSnapshot: (roomCode, botPlayerId) => {
          const room = this.rooms.get(roomCode);
          if (!room || !room.members.has(botPlayerId)) return null;
          return this.projectRoomSnapshot(room, botPlayerId, false);
        },
        getRoomBots: (roomCode) => {
          const room = this.rooms.get(roomCode);
          if (!room) return [];
          const list: BotMemberInfo[] = [];
          for (const m of room.members.values()) {
            if (m.isBot && m.botDifficulty && m.botPersona) {
              list.push({
                playerId: m.playerId,
                nickname: m.nickname,
                difficulty: m.botDifficulty,
                persona: m.botPersona,
              });
            }
          }
          return list;
        },
        hasConnectedHuman: (roomCode) => {
          const room = this.rooms.get(roomCode);
          if (!room) return false;
          return [...room.members.values()].some((m) => !m.isBot && m.isConnected);
        },
        getRoundStartedAt: (roomCode) => this.rooms.get(roomCode)?.roundStartedAt ?? 0,
        getRoundChatMessages: (roomCode) => {
          const room = this.rooms.get(roomCode);
          return room ? [...room.roundChatMessages] : [];
        },
        getOwnBotThoughts: (roomCode, botPlayerId) => {
          const room = this.rooms.get(roomCode);
          if (!room) return [];
          return room.botThoughts.filter((t) => t.playerId === botPlayerId);
        },
        executeBotGameCommand: (roomCode, botPlayerId, action, payload) =>
          this.executeBotGameCommand(roomCode, botPlayerId, action, payload),
        executeBotChat: (roomCode, botPlayerId, content) =>
          this.executeBotChat(roomCode, botPlayerId, content),
        recordBotThought: (roomCode, botPlayerId, phase, thought) =>
          this.recordBotThought(roomCode, botPlayerId, phase, thought),
      });
    }

    if (this.timing.gcIntervalMs > 0) {
      this.gcTimer = setInterval(() => {
        try {
          this.collectIdleRooms();
        } catch {
          // 隔离后台定时 GC 异常，绝不拖垮主进程
        }
      }, this.timing.gcIntervalMs);
      this.gcTimer.unref();
    }
  }

  /**
   * 处理单条原始 WebSocket 文本消息（严格 Zod 运行时校验 + 进程级异常隔离）。
   */
  handleRawMessage(ws: WebSocket, raw: string): void {
    if (this.closed) return;

    let rawCommandId: string | undefined;
    try {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw);
      } catch {
        this.sendEvent(ws, {
          event: 'command_error',
          code: 'INVALID_MESSAGE',
          messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
        });
        return;
      }

      const rawObj =
        typeof parsedJson === 'object' && parsedJson !== null
          ? (parsedJson as Record<string, unknown>)
          : null;
      rawCommandId =
        typeof rawObj?.commandId === 'string' &&
        rawObj.commandId.trim().length > 0
          ? rawObj.commandId.trim()
          : undefined;

      const validated = clientEventSchema.safeParse(parsedJson);
      if (!validated.success) {
        const hasNicknameIssue = validated.error.issues.some((i) =>
          i.path.includes('nickname'),
        );
        const code: ErrorCode = hasNicknameIssue
          ? 'NICKNAME_INVALID'
          : 'INVALID_MESSAGE';
        this.sendEvent(ws, {
          event: 'command_error',
          commandId: rawCommandId,
          code,
          messageZh: ERROR_MESSAGES[code],
        });
        return;
      }

      this.dispatchEvent(ws, validated.data);
    } catch {
      // 进程级异常隔离：任意插件或运行时异常仅向当前连接返回中文 INTERNAL_ERROR
      this.sendEvent(ws, {
        event: 'command_error',
        commandId: rawCommandId,
        code: 'INTERNAL_ERROR',
        messageZh: ERROR_MESSAGES.INTERNAL_ERROR,
      });
    }
  }

  /**
   * 处理 WebSocket 断开：仅当断开的是该玩家当前注册的 exact socket 引用时才标离线。
   */
  handleDisconnect(ws: WebSocket): void {
    try {
      const ref = this.socketIndex.get(ws);
      if (!ref) return;
      this.socketIndex.delete(ws);

      if (this.memberSockets.get(ref.playerId) !== ws) {
        return;
      }
      this.memberSockets.delete(ref.playerId);

      const room = this.rooms.get(ref.roomCode);
      if (!room) return;

      const member = room.members.get(ref.playerId);
      if (!member) return;

      member.isConnected = false;
      room.lastActivityAt = Date.now();
      room.lastHumanActivityAt = room.lastActivityAt;
      this.broadcastSnapshotsToRoom(room);

      // 房主断线绝不暂停对局，仅在超过宽限期后顺延房主给最早入房的在线成员
      if (member.isHost && room.members.size > 1) {
        this.scheduleHostPromotion(room, member.playerId);
      }
    } catch {
      // 隔离断线清理异常，确保连接关闭流程不影响其他房间
    }
  }

  /**
   * 校验 HTTP 音视频令牌接口提交的 roomCode + playerId + recoveryToken。
   */
  verifyMemberCredential(
    rawRoomCode: string,
    playerId: string,
    recoveryToken: string,
  ): VoiceCredentialVerificationResult {
    const roomCode = rawRoomCode.trim().toUpperCase();
    const room = this.rooms.get(roomCode);
    if (!room) {
      return {
        ok: false,
        status: 404,
        code: 'ROOM_NOT_FOUND',
        messageZh: ERROR_MESSAGES.ROOM_NOT_FOUND,
      };
    }

    const member = room.members.get(playerId);
    if (!member || !constantTimeTokenMatch(member.recoveryToken, recoveryToken)) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        messageZh: ERROR_MESSAGES.UNAUTHORIZED,
      };
    }

    const effectivePolicy = this.resolveMemberMediaPolicy(room, member.playerId);
    return {
      ok: true,
      roomCode: room.roomCode,
      playerId: member.playerId,
      nickname: member.nickname,
      canPublish: effectivePolicy.canPublish,
      mediaPolicy: { ...effectivePolicy },
    };
  }

  /**
   * 供 LiveKit Webhook (`participant_joined`) 反查房间与最新权威媒体策略，
   * 确保携带旧白天令牌在夜晚或出局后入房的参与者立刻被服务端强制补齐禁言。
   */
  getRoomMediaPolicyForParticipant(
    rawRoomCode: string,
    playerId: string,
  ): { readonly roomCode: string; readonly mediaPolicy: MediaPolicy } | null {
    const roomCode = rawRoomCode.trim().toUpperCase();
    const room = this.rooms.get(roomCode);
    if (!room || !room.members.has(playerId)) {
      return null;
    }
    return {
      roomCode: room.roomCode,
      mediaPolicy: { ...this.resolveMemberMediaPolicy(room, playerId) },
    };
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  /**
   * 仅供 WebRTC 监控大盘读取的公共房间与成员摘要。
   * 严格剥离 recoveryToken 与全部游戏私有状态（绝不泄露底牌/间谍地点/词库答案）。
   */
  getDashboardRoomSummaries(): DashboardRoomSummary[] {
    return [...this.rooms.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((room) => {
        const members: WebrtcDashboardMember[] = [...room.members.values()]
          .sort((a, b) => a.joinedAt - b.joinedAt)
          .map((m) => ({
            playerId: m.playerId,
            nickname: m.nickname,
            isConnected: m.isConnected,
            isHost: m.isHost,
            voiceMutedByUser: m.voiceMutedByUser,
            colorIndex: m.colorIndex,
          }));
        const connectedMemberCount = members.filter((m) => m.isConnected).length;
        return {
          roomCode: room.roomCode,
          gameId: room.gameId,
          gameNameZh: room.plugin.meta.name,
          phase: room.session.getPhase(),
          memberCount: members.length,
          connectedMemberCount,
          mediaPolicy: { ...room.mediaPolicy },
          livekitRoomName: formatLiveKitRoomName(room.roomCode),
          members,
        };
      });
  }

  /**
   * 干净关闭房间管理器，释放全部定时器与会话句柄。
   */
  close(): void {
    this.closed = true;
    this.botManager?.close();
    if (this.gcTimer !== null) {
      clearInterval(this.gcTimer);
      this.gcTimer = null;
    }
    for (const room of this.rooms.values()) {
      this.destroyRoomResources(room);
    }
    this.rooms.clear();
    this.memberSockets.clear();
    this.socketIndex.clear();
  }

  private dispatchEvent(ws: WebSocket, msg: ClientEvent): void {
    switch (msg.event) {
      case 'ping':
        this.sendEvent(ws, {
          event: 'pong',
          clientTime: msg.clientTime,
          serverTime: Date.now(),
        });
        return;

      case 'create_room':
        this.handleCreateRoom(ws, msg.commandId, msg.gameId, msg.nickname);
        return;

      case 'join_room':
        this.handleJoinRoom(ws, msg.commandId, msg.roomCode, msg.nickname);
        return;

      case 'reconnect_room':
        this.handleReconnectRoom(
          ws,
          msg.commandId,
          msg.roomCode,
          msg.playerId,
          msg.recoveryToken,
        );
        return;

      case 'leave_room':
        this.handleLeaveRoom(ws, msg.commandId);
        return;

      default:
        this.handleInRoomCommand(ws, msg);
    }
  }

  /**
   * 统一连接归属入口：
   * 1. 若当前 ws 已绑定至其他房间或其他成员，先完整执行 handleDisconnect(ws)（标旧成员离线、触发房主顺延、清理旧映射），杜绝幽灵成员与跨房串流；
   * 2. 若目标 playerId 已有旧连接，先摘旧 socket 索引再发送 session_replaced 并 close(4001)。
   */
  private attachSocket(
    ws: WebSocket,
    roomCode: string,
    playerId: string,
  ): void {
    const existingRef = this.socketIndex.get(ws);
    if (
      existingRef &&
      (existingRef.roomCode !== roomCode || existingRef.playerId !== playerId)
    ) {
      this.handleDisconnect(ws);
    }

    const oldWs = this.memberSockets.get(playerId);
    if (oldWs && oldWs !== ws) {
      this.socketIndex.delete(oldWs);
      this.sendEvent(oldWs, {
        event: 'session_replaced',
        messageZh: '你的账号已在另一处连接恢复，当前旧连接已断开',
      });
      try {
        oldWs.close(4001, 'REPLACED_BY_NEW_SESSION');
      } catch {
        // ignore close errors on already-closing sockets
      }
    }

    this.memberSockets.set(playerId, ws);
    this.socketIndex.set(ws, { roomCode, playerId });
  }

  private handleCreateRoom(
    ws: WebSocket,
    commandId: string,
    gameId: string,
    rawNickname: string,
  ): void {
    const nickname = normalizeUserText(rawNickname);
    if (nickname.length === 0 || nickname.length > 16) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'NICKNAME_INVALID',
        messageZh: ERROR_MESSAGES.NICKNAME_INVALID,
      });
      return;
    }

    // 同一连接重复提交相同 commandId 幂等返回
    const existingRef = this.socketIndex.get(ws);
    if (existingRef) {
      const existingRoom = this.rooms.get(existingRef.roomCode);
      const existingMember = existingRoom?.members.get(existingRef.playerId);
      if (
        existingRoom &&
        existingMember &&
        this.getCachedCommandResult(existingRoom, existingRef.playerId, commandId)
      ) {
        this.sendEvent(ws, {
          event: 'room_joined',
          commandId,
          roomCode: existingRoom.roomCode,
          playerId: existingMember.playerId,
          recoveryToken: existingMember.recoveryToken,
          snapshot: this.projectRoomSnapshot(
            existingRoom,
            existingMember.playerId,
          ),
        });
        return;
      }
    }

    const plugin = this.pluginRegistry.get(gameId);
    if (!plugin || plugin.meta.status !== 'available') {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'GAME_NOT_AVAILABLE',
        messageZh: ERROR_MESSAGES.GAME_NOT_AVAILABLE,
      });
      return;
    }

    if (this.rooms.size >= this.maxRooms) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'SERVER_BUSY',
        messageZh: ERROR_MESSAGES.SERVER_BUSY,
      });
      return;
    }

    const now = Date.now();
    const roomCode = this.allocateRoomCode();
    const playerId = crypto.randomUUID();
    const recoveryToken = generateRecoveryToken();

    const hostMember: PublicMember = {
      playerId,
      nickname,
      normalizedNickname: normalizeComparableKey(nickname),
      recoveryToken,
      isHost: true,
      isConnected: true,
      isReady: true,
      joinedAt: now,
      voiceMutedByUser: false,
      colorIndex: 0,
      stateVersion: 0,
    };

    const members = new Map<string, PublicMember>([[playerId, hostMember]]);

    let roomRef!: PublicRoom;
    const hostBridge: GamePluginHost = {
      roomCode,
      gameId: plugin.meta.id,
      getMembers: () => this.toPluginMembers(roomRef),
      broadcastPublicPhaseChanged: (info) => {
        roomRef.lastActivityAt = Date.now();
        this.broadcastToRoom(roomRef, {
          event: 'public_phase_changed',
          roundId: info.roundId,
          phase: info.phase,
          nightPhaseId: info.nightPhaseId ?? null,
          nightPhaseIndex: info.nightPhaseIndex ?? null,
          phaseStartedAt: info.phaseStartedAt,
          phaseEndsAt: info.phaseEndsAt,
        });
      },
      applyMediaPolicy: (policy) => {
        this.applyMediaPolicy(roomRef, policy);
      },
      syncMemberMediaPolicies: () => {
        this.applyMediaPolicy(roomRef, {
          ...roomRef.session.getMediaPolicy(),
          updatedAt: Date.now(),
        });
      },
      sendToPlayer: (targetPlayerId, event) => {
        this.sendToPlayer(targetPlayerId, event);
        if (event.event === 'plugin_event') {
          this.botManager?.onPluginEvent(roomRef.roomCode, roomRef.gameId, event.kind, targetPlayerId);
        }
      },
      broadcastEvent: (event) => {
        this.broadcastToRoom(roomRef, event);
        if (event.event === 'plugin_event') {
          this.botManager?.onPluginEvent(roomRef.roomCode, roomRef.gameId, event.kind);
        }
      },
      sendSnapshotToPlayer: (targetPlayerId) => {
        // 仅递增并推送给目标接收者，绝不触动房间其他成员的 stateVersion
        this.sendSnapshotToPlayer(roomRef, targetPlayerId);
      },
      broadcastSnapshots: () => {
        this.broadcastSnapshotsToRoom(roomRef);
      },
    };

    const session = plugin.createSession(hostBridge, { timing: this.timing });

    roomRef = {
      roomCode,
      gameId: plugin.meta.id,
      plugin,
      hostPlayerId: playerId,
      members,
      createdAt: now,
      lastActivityAt: now,
      lastHumanActivityAt: now,
      mediaPolicy: { ...session.getMediaPolicy() },
      chatMessages: [],
      roundChatMessages: [],
      botThoughts: [],
      roundStartedAt: 0,
      hasCompletedRound: false,
      lastObservedPhase: session.getPhase(),
      chatTimestampsByPlayer: new Map<string, number[]>(),
      commandAcksByPlayer: new Map<string, Map<string, CachedCommandResult>>(),
      hostDisconnectTimer: null,
      session,
    };

    // 通过统一 attachSocket 自动先断开旧房连接再绑定新房，根治幽灵成员与跨房串流
    this.attachSocket(ws, roomCode, playerId);
    this.rooms.set(roomCode, roomRef);
    this.cacheCommandResult(roomRef, playerId, commandId, { ok: true });

    this.sendEvent(ws, {
      event: 'room_joined',
      commandId,
      roomCode,
      playerId,
      recoveryToken,
      snapshot: this.projectRoomSnapshot(roomRef, playerId),
    });
  }

  private handleJoinRoom(
    ws: WebSocket,
    commandId: string,
    roomCode: string,
    rawNickname: string,
  ): void {
    const nickname = normalizeUserText(rawNickname);
    if (nickname.length === 0 || nickname.length > 16) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'NICKNAME_INVALID',
        messageZh: ERROR_MESSAGES.NICKNAME_INVALID,
      });
      return;
    }

    const room = this.rooms.get(roomCode);
    if (!room) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'ROOM_NOT_FOUND',
        messageZh: ERROR_MESSAGES.ROOM_NOT_FOUND,
      });
      return;
    }

    const existingRef = this.socketIndex.get(ws);
    if (existingRef && existingRef.roomCode === roomCode) {
      const existingMember = room.members.get(existingRef.playerId);
      if (
        existingMember &&
        this.getCachedCommandResult(room, existingRef.playerId, commandId)
      ) {
        this.sendEvent(ws, {
          event: 'room_joined',
          commandId,
          roomCode: room.roomCode,
          playerId: existingMember.playerId,
          recoveryToken: existingMember.recoveryToken,
          snapshot: this.projectRoomSnapshot(room, existingMember.playerId),
        });
        return;
      }
    }

    // 严格禁止同名接管（免疫零宽/BiDi 隐形字符伪装，且无论原玩家在线或离线）
    const norm = normalizeComparableKey(nickname);
    for (const member of room.members.values()) {
      if (member.normalizedNickname === norm) {
        this.sendEvent(ws, {
          event: 'command_error',
          commandId,
          code: 'NICKNAME_TAKEN',
          messageZh: ERROR_MESSAGES.NICKNAME_TAKEN,
        });
        return;
      }
    }

    if (room.session.getPhase() !== 'LOBBY') {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'GAME_ALREADY_STARTED',
        messageZh: ERROR_MESSAGES.GAME_ALREADY_STARTED,
      });
      return;
    }

    if (room.members.size >= room.plugin.meta.maxPlayers) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'ROOM_FULL',
        messageZh: ERROR_MESSAGES.ROOM_FULL,
      });
      return;
    }

    const now = Date.now();
    const playerId = crypto.randomUUID();
    const recoveryToken = generateRecoveryToken();
    const colorIndex = this.allocateColorIndex(room);

    const member: PublicMember = {
      playerId,
      nickname,
      normalizedNickname: norm,
      recoveryToken,
      isHost: false,
      isConnected: true,
      isReady: false,
      joinedAt: now,
      voiceMutedByUser: false,
      colorIndex,
      stateVersion: 0,
    };

    // 通过统一 attachSocket 自动先断开该 ws 可能绑定的旧房连接，再绑定新房成员
    this.attachSocket(ws, roomCode, playerId);
    room.members.set(playerId, member);
    room.lastActivityAt = now;

    this.cacheCommandResult(room, playerId, commandId, { ok: true });
    room.session.onMemberJoined?.(playerId);

    this.sendEvent(ws, {
      event: 'room_joined',
      commandId,
      roomCode,
      playerId,
      recoveryToken,
      snapshot: this.projectRoomSnapshot(room, playerId),
    });

    for (const other of room.members.values()) {
      if (other.playerId !== playerId && other.isConnected) {
        this.sendSnapshotToPlayer(room, other.playerId);
      }
    }
  }

  private handleReconnectRoom(
    ws: WebSocket,
    commandId: string,
    roomCode: string,
    playerId: string,
    recoveryToken: string,
  ): void {
    const room = this.rooms.get(roomCode);
    if (!room) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'ROOM_NOT_FOUND',
        messageZh: ERROR_MESSAGES.ROOM_NOT_FOUND,
      });
      return;
    }

    const member = room.members.get(playerId);
    if (!member || !constantTimeTokenMatch(member.recoveryToken, recoveryToken)) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'RECONNECT_TOKEN_MISMATCH',
        messageZh: ERROR_MESSAGES.RECONNECT_TOKEN_MISMATCH,
      });
      return;
    }

    // 统一 attachSocket：若 ws 来自旧房先干净下线；若 playerId 存在旧连接先摘索引再 close(4001)
    this.attachSocket(ws, roomCode, playerId);
    member.isConnected = true;
    room.lastActivityAt = Date.now();

    if (member.isHost && room.hostDisconnectTimer !== null) {
      clearTimeout(room.hostDisconnectTimer);
      room.hostDisconnectTimer = null;
    }

    this.sendEvent(ws, {
      event: 'room_joined',
      commandId,
      roomCode: room.roomCode,
      playerId: member.playerId,
      recoveryToken: member.recoveryToken,
      snapshot: this.projectRoomSnapshot(room, member.playerId),
    });

    for (const other of room.members.values()) {
      if (other.playerId !== playerId && other.isConnected) {
        this.sendSnapshotToPlayer(room, other.playerId);
      }
    }
  }

  private handleLeaveRoom(ws: WebSocket, commandId: string): void {
    const ref = this.socketIndex.get(ws);
    if (!ref) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      });
      return;
    }

    const room = this.rooms.get(ref.roomCode);
    this.socketIndex.delete(ws);
    if (this.memberSockets.get(ref.playerId) === ws) {
      this.memberSockets.delete(ref.playerId);
    }

    if (!room) {
      this.sendEvent(ws, {
        event: 'left_room',
        commandId,
        roomCode: ref.roomCode,
      });
      return;
    }

    const member = room.members.get(ref.playerId);
    if (!member) {
      this.sendEvent(ws, {
        event: 'left_room',
        commandId,
        roomCode: room.roomCode,
      });
      return;
    }

    const phase = room.session.getPhase();
    room.lastActivityAt = Date.now();

    if (phase === 'LOBBY') {
      const wasHost = member.isHost;
      room.members.delete(ref.playerId);
      room.commandAcksByPlayer.delete(ref.playerId);
      room.chatTimestampsByPlayer.delete(ref.playerId);
      room.session.onMemberLeft?.(ref.playerId);

      this.sendEvent(ws, {
        event: 'left_room',
        commandId,
        roomCode: room.roomCode,
      });

      const remainingHumans = [...room.members.values()].some((m) => !m.isBot);
      if (room.members.size === 0 || !remainingHumans) {
        this.destroyRoomResources(room);
        this.rooms.delete(room.roomCode);
        return;
      }

      if (wasHost) {
        this.promoteNewHostImmediately(room);
      }
      this.broadcastSnapshotsToRoom(room);
      return;
    }

    // 对局进行中主动离开：等同主动断线，保留座位以便凭 recoveryToken 重连
    member.isConnected = false;
    room.session.onMemberLeft?.(ref.playerId);
    this.sendEvent(ws, {
      event: 'left_room',
      commandId,
      roomCode: room.roomCode,
    });
    this.broadcastSnapshotsToRoom(room);

    if (member.isHost && room.members.size > 1) {
      this.scheduleHostPromotion(room, member.playerId);
    }
  }

  private handleInRoomCommand(
    ws: WebSocket,
    msg: Exclude<
      ClientEvent,
      {
        event:
          | 'ping'
          | 'create_room'
          | 'join_room'
          | 'reconnect_room'
          | 'leave_room';
      }
    >,
  ): void {
    const ref = this.socketIndex.get(ws);
    if (!ref) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId: msg.commandId,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      });
      return;
    }

    const room = this.rooms.get(ref.roomCode);
    const member = room?.members.get(ref.playerId);
    if (!room || !member) {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId: msg.commandId,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      });
      return;
    }

    // 按成员分桶幂等检查：相同 playerId + commandId 重复到达时返回原结果，绝不重复执行
    const cached = this.getCachedCommandResult(
      room,
      member.playerId,
      msg.commandId,
    );
    if (cached) {
      if (cached.ok) {
        this.sendEvent(ws, {
          event: 'command_ack',
          commandId: msg.commandId,
          ok: true,
          deduplicated: true,
          messageZh: cached.messageZh,
        });
        this.sendSnapshotToPlayer(room, member.playerId);
      } else {
        this.sendEvent(ws, {
          event: 'command_error',
          commandId: msg.commandId,
          code: cached.code,
          messageZh: cached.messageZh,
        });
      }
      return;
    }

    room.lastActivityAt = Date.now();
    room.lastHumanActivityAt = room.lastActivityAt;

    let outcome: GamePluginCommandOutcome;
    if (msg.event === 'toggle_ready') {
      if (room.session.getPhase() !== 'LOBBY') {
        outcome = {
          ok: false,
          code: 'INVALID_PHASE',
          messageZh: ERROR_MESSAGES.INVALID_PHASE,
        };
      } else {
        member.isReady = msg.ready ?? !member.isReady;
        this.broadcastSnapshotsToRoom(room);
        outcome = {
          ok: true,
          messageZh: member.isReady ? '已准备就绪' : '已取消准备',
        };
      }
    } else if (msg.event === 'set_voice_mute_preference') {
      member.voiceMutedByUser = msg.muted;
      this.broadcastSnapshotsToRoom(room);
      outcome = {
        ok: true,
        messageZh: msg.muted ? '已设为闭麦' : '已设为开麦',
      };
    } else if (msg.event === 'send_room_chat') {
      // 1) 强安全联动：夜晚禁言或已出局亡灵（canPublishAudio === false）禁止公屏发消息，防场外报点
      const effectivePolicy = this.resolveMemberMediaPolicy(
        room,
        member.playerId,
      );
      if (!effectivePolicy.canPublishAudio) {
        outcome = {
          ok: false,
          code: 'CHAT_MUTED',
          messageZh: ERROR_MESSAGES.CHAT_MUTED,
        };
      } else if (!this.consumeChatRateSlot(room, member.playerId)) {
        // 2) 独立滑动窗口限频（3 秒最多 5 条）防公屏刷屏
        outcome = {
          ok: false,
          code: 'RATE_LIMITED',
          messageZh: ERROR_MESSAGES.RATE_LIMITED,
        };
      } else {
        // 3) 可选插件级内容清洗/防剧透（如你画我猜绘图期公屏自动打码答案词）
        const sanitized = room.session.sanitizeRoomChat
          ? room.session.sanitizeRoomChat(member.playerId, msg.content)
          : { allow: true as const, content: msg.content };

        if (!sanitized.allow) {
          outcome = {
            ok: false,
            code: sanitized.code,
            messageZh: sanitized.messageZh,
          };
        } else {
          const chatMsg: RoomChatMessage = {
            id: crypto.randomUUID(),
            playerId: member.playerId,
            nickname: member.nickname,
            colorIndex: member.colorIndex,
            content: sanitized.content,
            sentAt: Date.now(),
          };
          room.chatMessages.push(chatMsg);
          if (room.chatMessages.length > MAX_ROOM_CHAT_MESSAGES) {
            room.chatMessages.shift();
          }
          if (room.session.getPhase() !== 'LOBBY') {
            room.roundChatMessages.push(chatMsg);
          }
          this.broadcastToRoom(room, {
            event: 'room_chat_message',
            roomCode: room.roomCode,
            message: chatMsg,
          });
          this.botManager?.onRoomChat(room.roomCode, room.gameId, chatMsg);
          outcome = { ok: true };
        }
      }
    } else if (msg.event === 'invite_bot') {
      outcome = this.handleInviteBot(room, member, msg.difficulty);
    } else if (msg.event === 'fill_bots') {
      outcome = this.handleFillBots(room, member, msg.difficulty, msg.targetCount);
    } else if (msg.event === 'remove_bot') {
      outcome = this.handleRemoveBot(room, member, msg.playerId);
    } else if (msg.event === 'clear_bots') {
      outcome = this.handleClearBots(room, member);
    } else {
      // 所有具体游戏命令统一通过插件 SPI 路由，异常由外层 try/catch 隔离为中文 INTERNAL_ERROR
      const pluginCmd = toPluginCommand(msg, member.isHost);
      outcome = room.session.handleGameCommand(member.playerId, pluginCmd);
      if (outcome.ok && outcome.resetLobbyReadiness) {
        for (const m of room.members.values()) {
          m.isReady = m.isHost || Boolean(m.isBot);
        }
        this.broadcastSnapshotsToRoom(room);
      }
    }

    this.cacheCommandResult(room, member.playerId, msg.commandId, outcome);

    if (outcome.ok) {
      this.sendEvent(ws, {
        event: 'command_ack',
        commandId: msg.commandId,
        ok: true,
        deduplicated: false,
        messageZh: outcome.messageZh,
      });
    } else {
      this.sendEvent(ws, {
        event: 'command_error',
        commandId: msg.commandId,
        code: outcome.code,
        messageZh: outcome.messageZh,
      });
    }
  }

  private consumeChatRateSlot(room: PublicRoom, playerId: string): boolean {
    const now = Date.now();
    const cutoff = now - CHAT_RATE_WINDOW_MS;
    const recent = (room.chatTimestampsByPlayer.get(playerId) ?? []).filter(
      (ts) => ts > cutoff,
    );
    if (recent.length >= CHAT_RATE_MAX_MESSAGES) {
      room.chatTimestampsByPlayer.set(playerId, recent);
      return false;
    }
    recent.push(now);
    room.chatTimestampsByPlayer.set(playerId, recent);
    return true;
  }

  private resolveMemberMediaPolicy(
    room: PublicRoom,
    playerId: string,
  ): MediaPolicy {
    const perMember = room.session.getMemberMediaPolicy?.(playerId);
    if (!perMember) {
      return room.mediaPolicy;
    }
    // 统一对齐至房间策略权威单调 updatedAt，杜绝同毫秒读取/Webhook 策略倒写
    return {
      ...perMember,
      updatedAt: room.mediaPolicy.updatedAt,
    };
  }

  private applyMediaPolicy(room: PublicRoom, policy: MediaPolicy): void {
    // 强制 updatedAt 严格单调递增（至少 +1），彻底消除同毫秒并发策略倒序覆盖
    const normalizedPolicy: MediaPolicy = {
      ...policy,
      updatedAt: Math.max(
        policy.updatedAt || Date.now(),
        room.mediaPolicy.updatedAt + 1,
      ),
    };
    room.mediaPolicy = normalizedPolicy;

    const participantPolicies: Array<{
      readonly participantId: string;
      readonly policy: MediaPolicy;
    }> = [];

    for (const member of room.members.values()) {
      if (member.isBot) continue;
      const effectivePolicy = this.resolveMemberMediaPolicy(
        room,
        member.playerId,
      );
      participantPolicies.push({
        participantId: member.playerId,
        policy: effectivePolicy,
      });
      if (member.isConnected) {
        this.sendToPlayer(member.playerId, {
          event: 'voice_policy_updated',
          roomCode: room.roomCode,
          canPublish: effectivePolicy.canPublish,
          canPublishAudio: effectivePolicy.canPublishAudio,
          canPublishVideo: effectivePolicy.canPublishVideo,
          canPublishScreen: effectivePolicy.canPublishScreen,
          canSubscribe: effectivePolicy.canSubscribe,
          reason: effectivePolicy.reason,
          updatedAt: effectivePolicy.updatedAt,
        });
      }
    }

    // 异步通知 LiveKit 服务端按房间串行保序 + 按成员粒度同步音视频权限，异常绝不阻断游戏控制面
    if (this.voiceService?.isEnabled()) {
      void this.voiceService
        .enforceRoomParticipantPolicies(room.roomCode, participantPolicies)
        .catch(() => {
          // 媒体面异常与游戏控制面完全隔离
        });
    }
  }

  private scheduleHostPromotion(room: PublicRoom, disconnectedHostId: string): void {
    if (room.hostDisconnectTimer !== null) {
      clearTimeout(room.hostDisconnectTimer);
    }
    room.hostDisconnectTimer = setTimeout(() => {
      try {
        room.hostDisconnectTimer = null;
        const currentHost = room.members.get(disconnectedHostId);
        if (!currentHost || !currentHost.isHost || currentHost.isConnected) {
          return;
        }
        this.promoteNewHostImmediately(room);
        this.broadcastSnapshotsToRoom(room);
      } catch {
        // 隔离房主顺延定时器异常，绝不拖垮主进程
      }
    }, this.timing.hostDisconnectTimeoutMs);
  }

  private promoteNewHostImmediately(room: PublicRoom): void {
    if (room.hostDisconnectTimer !== null) {
      clearTimeout(room.hostDisconnectTimer);
      room.hostDisconnectTimer = null;
    }

    const candidates = [...room.members.values()].sort(
      (a, b) => a.joinedAt - b.joinedAt,
    );
    const nextHost =
      candidates.find((m) => !m.isBot && m.isConnected && !m.isHost) ??
      candidates.find((m) => !m.isBot && m.isConnected) ??
      candidates.find((m) => !m.isBot) ??
      candidates.find((m) => m.isConnected && !m.isHost) ??
      candidates[0];
    if (!nextHost) return;

    for (const m of room.members.values()) {
      m.isHost = m.playerId === nextHost.playerId;
    }
    room.hostPlayerId = nextHost.playerId;
  }

  private projectRoomSnapshot(
    room: PublicRoom,
    forPlayerId: string,
    bumpVersion = true,
  ): GenericRoomSnapshot {
    const targetMember = room.members.get(forPlayerId);
    const nextVersion = targetMember
      ? bumpVersion
        ? ++targetMember.stateVersion
        : Math.max(1, targetMember.stateVersion)
      : 1;

    const members: PublicMemberView[] = [...room.members.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((m) => ({
        playerId: m.playerId,
        nickname: m.nickname,
        isHost: m.isHost,
        isConnected: m.isConnected,
        isReady: m.isReady,
        joinedAt: m.joinedAt,
        voiceMutedByUser: m.voiceMutedByUser,
        colorIndex: m.colorIndex,
        ...(m.isBot
          ? {
              isBot: true,
              botDifficulty: m.botDifficulty,
              botPersonaLabel: m.botPersona?.labelZh,
            }
          : {}),
      }));

    const effectiveVoicePolicy = this.resolveMemberMediaPolicy(
      room,
      forPlayerId,
    );
    const revealThoughts = TERMINAL_PHASES.has(room.session.getPhase());

    const roomMeta = {
      roomCode: room.roomCode,
      gameId: room.gameId,
      hostPlayerId: room.hostPlayerId,
      members,
      voicePolicy: { ...effectiveVoicePolicy },
      chatMessages: [...room.chatMessages],
      botThoughts: revealThoughts ? [...room.botThoughts] : [],
    };

    return {
      stateVersion: nextVersion,
      serverTime: Date.now(),
      room: roomMeta,
      game: room.session.projectSnapshot(forPlayerId),
    };
  }

  private handleInviteBot(
    room: PublicRoom,
    actor: PublicMember,
    difficulty: BotDifficulty,
  ): GamePluginCommandOutcome {
    if (!actor.isHost) {
      return { ok: false, code: 'HOST_ONLY', messageZh: ERROR_MESSAGES.HOST_ONLY };
    }
    if (room.session.getPhase() !== 'LOBBY') {
      return { ok: false, code: 'INVALID_PHASE', messageZh: '仅可在准备大厅邀请智能陪玩' };
    }
    if (room.members.size >= room.plugin.meta.maxPlayers) {
      return { ok: false, code: 'ROOM_FULL', messageZh: ERROR_MESSAGES.ROOM_FULL };
    }
    const created = this.addSingleBotMember(room, difficulty);
    this.broadcastSnapshotsToRoom(room);
    return { ok: true, messageZh: `已邀请智能陪玩「${created.nickname}」入房` };
  }

  private handleFillBots(
    room: PublicRoom,
    actor: PublicMember,
    difficulty: BotDifficulty,
    targetCount?: number,
  ): GamePluginCommandOutcome {
    if (!actor.isHost) {
      return { ok: false, code: 'HOST_ONLY', messageZh: ERROR_MESSAGES.HOST_ONLY };
    }
    if (room.session.getPhase() !== 'LOBBY') {
      return { ok: false, code: 'INVALID_PHASE', messageZh: '仅可在准备大厅补齐智能陪玩' };
    }
    const desired = Math.min(
      room.plugin.meta.maxPlayers,
      Math.max(room.plugin.meta.minPlayers, targetCount ?? room.plugin.meta.minPlayers),
    );
    const needed = Math.max(0, desired - room.members.size);
    if (needed === 0) {
      return { ok: true, messageZh: '当前人数已满足开局要求' };
    }
    for (let i = 0; i < needed; i += 1) {
      if (room.members.size >= room.plugin.meta.maxPlayers) break;
      this.addSingleBotMember(room, difficulty);
    }
    this.broadcastSnapshotsToRoom(room);
    return { ok: true, messageZh: `已补齐 ${needed} 位智能陪玩，可随时开始对局` };
  }

  private handleRemoveBot(
    room: PublicRoom,
    actor: PublicMember,
    targetPlayerId: string,
  ): GamePluginCommandOutcome {
    if (!actor.isHost) {
      return { ok: false, code: 'HOST_ONLY', messageZh: ERROR_MESSAGES.HOST_ONLY };
    }
    if (room.session.getPhase() !== 'LOBBY') {
      return { ok: false, code: 'INVALID_PHASE', messageZh: '仅可在准备大厅请出智能陪玩' };
    }
    const target = room.members.get(targetPlayerId);
    if (!target || !target.isBot) {
      return { ok: false, code: 'INVALID_TARGET', messageZh: '只能请出房内的智能陪玩玩家' };
    }
    room.members.delete(targetPlayerId);
    room.commandAcksByPlayer.delete(targetPlayerId);
    room.chatTimestampsByPlayer.delete(targetPlayerId);
    room.session.onMemberLeft?.(targetPlayerId);
    this.broadcastSnapshotsToRoom(room);
    return { ok: true, messageZh: `已请出智能陪玩「${target.nickname}」` };
  }

  private handleClearBots(room: PublicRoom, actor: PublicMember): GamePluginCommandOutcome {
    if (!actor.isHost) {
      return { ok: false, code: 'HOST_ONLY', messageZh: ERROR_MESSAGES.HOST_ONLY };
    }
    if (room.session.getPhase() !== 'LOBBY') {
      return { ok: false, code: 'INVALID_PHASE', messageZh: '仅可在准备大厅清空智能陪玩' };
    }
    let removed = 0;
    for (const m of [...room.members.values()]) {
      if (!m.isBot) continue;
      room.members.delete(m.playerId);
      room.commandAcksByPlayer.delete(m.playerId);
      room.chatTimestampsByPlayer.delete(m.playerId);
      room.session.onMemberLeft?.(m.playerId);
      removed += 1;
    }
    if (removed > 0) this.broadcastSnapshotsToRoom(room);
    return { ok: true, messageZh: removed > 0 ? `已请出全部 ${removed} 位智能陪玩` : '房内当前没有智能陪玩' };
  }

  private addSingleBotMember(room: PublicRoom, difficulty: BotDifficulty): PublicMember {
    const usedNorms = new Set<string>();
    for (const m of room.members.values()) usedNorms.add(m.normalizedNickname);
    const { persona, nickname } = pickUnusedBotPersona(usedNorms);
    const playerId = `bot-${crypto.randomUUID()}`;
    const member: PublicMember = {
      playerId,
      nickname,
      normalizedNickname: normalizeComparableKey(nickname),
      recoveryToken: generateRecoveryToken(),
      isHost: false,
      isConnected: true,
      isReady: true,
      joinedAt: Date.now() + room.members.size,
      voiceMutedByUser: false,
      colorIndex: this.allocateColorIndex(room),
      stateVersion: 0,
      isBot: true,
      botDifficulty: difficulty,
      botPersona: persona,
    };
    room.members.set(playerId, member);
    room.session.onMemberJoined?.(playerId);
    return member;
  }

  private executeBotGameCommand(
    roomCode: string,
    botPlayerId: string,
    action: string,
    payload: Record<string, unknown>,
  ): GamePluginCommandOutcome {
    if (this.closed) {
      return { ok: false, code: 'INTERNAL_ERROR', messageZh: ERROR_MESSAGES.INTERNAL_ERROR };
    }
    const room = this.rooms.get(roomCode);
    const member = room?.members.get(botPlayerId);
    if (!room || !member || !member.isBot) {
      return { ok: false, code: 'NOT_IN_ROOM', messageZh: ERROR_MESSAGES.NOT_IN_ROOM };
    }
    room.lastActivityAt = Date.now();
    try {
      const outcome = room.session.handleGameCommand(botPlayerId, {
        action,
        payload,
        isHost: false,
      });
      if (outcome.ok && outcome.resetLobbyReadiness) {
        for (const m of room.members.values()) {
          m.isReady = m.isHost || Boolean(m.isBot);
        }
        this.broadcastSnapshotsToRoom(room);
      }
      return outcome;
    } catch {
      return { ok: false, code: 'INTERNAL_ERROR', messageZh: ERROR_MESSAGES.INTERNAL_ERROR };
    }
  }

  private executeBotChat(
    roomCode: string,
    botPlayerId: string,
    rawContent: string,
  ): GamePluginCommandOutcome {
    if (this.closed) {
      return { ok: false, code: 'INTERNAL_ERROR', messageZh: ERROR_MESSAGES.INTERNAL_ERROR };
    }
    const room = this.rooms.get(roomCode);
    const member = room?.members.get(botPlayerId);
    if (!room || !member || !member.isBot) {
      return { ok: false, code: 'NOT_IN_ROOM', messageZh: ERROR_MESSAGES.NOT_IN_ROOM };
    }
    const content = normalizeUserText(rawContent).slice(0, 200);
    if (!content) {
      return { ok: false, code: 'INVALID_MESSAGE', messageZh: ERROR_MESSAGES.INVALID_MESSAGE };
    }
    const effectivePolicy = this.resolveMemberMediaPolicy(room, member.playerId);
    if (!effectivePolicy.canPublishAudio) {
      return { ok: false, code: 'CHAT_MUTED', messageZh: ERROR_MESSAGES.CHAT_MUTED };
    }
    if (!this.consumeChatRateSlot(room, member.playerId)) {
      return { ok: false, code: 'RATE_LIMITED', messageZh: ERROR_MESSAGES.RATE_LIMITED };
    }
    const sanitized = room.session.sanitizeRoomChat
      ? room.session.sanitizeRoomChat(member.playerId, content)
      : { allow: true as const, content };
    if (!sanitized.allow) {
      return { ok: false, code: sanitized.code, messageZh: sanitized.messageZh };
    }
    room.lastActivityAt = Date.now();
    const chatMsg: RoomChatMessage = {
      id: crypto.randomUUID(),
      playerId: member.playerId,
      nickname: member.nickname,
      colorIndex: member.colorIndex,
      content: sanitized.content,
      sentAt: Date.now(),
    };
    room.chatMessages.push(chatMsg);
    if (room.chatMessages.length > MAX_ROOM_CHAT_MESSAGES) {
      room.chatMessages.shift();
    }
    if (room.session.getPhase() !== 'LOBBY') {
      room.roundChatMessages.push(chatMsg);
    }
    this.broadcastToRoom(room, {
      event: 'room_chat_message',
      roomCode: room.roomCode,
      message: chatMsg,
    });
    this.botManager?.onRoomChat(room.roomCode, room.gameId, chatMsg);
    return { ok: true };
  }

  private recordBotThought(
    roomCode: string,
    botPlayerId: string,
    phase: string,
    rawThought: string,
  ): void {
    const room = this.rooms.get(roomCode);
    const member = room?.members.get(botPlayerId);
    if (!room || !member || !member.isBot) return;
    const thought = normalizeUserText(rawThought).slice(0, 220);
    if (!thought) return;
    room.botThoughts.push({
      id: crypto.randomUUID(),
      playerId: member.playerId,
      nickname: member.nickname,
      phase,
      thought,
      at: Date.now(),
    });
    if (room.botThoughts.length > MAX_BOT_THOUGHTS_PER_ROUND) {
      room.botThoughts.shift();
    }
  }

  private toPluginMembers(room: PublicRoom): PlatformMemberSnapshot[] {
    return [...room.members.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((m) => ({
        playerId: m.playerId,
        nickname: m.nickname,
        colorIndex: m.colorIndex,
        isConnected: m.isConnected,
        isHost: m.isHost,
        isReady: m.isReady,
      }));
  }

  private broadcastSnapshotsToRoom(room: PublicRoom): void {
    const currentPhase = room.session.getPhase();
    const prevPhase = room.lastObservedPhase;
    const enteringActive =
      (prevPhase === 'LOBBY' || TERMINAL_PHASES.has(prevPhase)) &&
      currentPhase !== 'LOBBY' &&
      !TERMINAL_PHASES.has(currentPhase);
    const enteringLobbyFromGame = prevPhase !== 'LOBBY' && currentPhase === 'LOBBY';

    if (TERMINAL_PHASES.has(currentPhase) || enteringLobbyFromGame) {
      room.hasCompletedRound = true;
    }
    if (enteringLobbyFromGame) {
      this.botManager?.onNewRound(room.roomCode);
    }
    if (enteringActive) {
      room.roundStartedAt = Date.now();
      room.roundChatMessages.length = 0;
      room.botThoughts.length = 0;
      if (room.hasCompletedRound) {
        // 再开新局时彻底清空上一局公屏聊天，杜绝旧局复盘与角色信息污染新一局
        room.chatMessages.length = 0;
      }
      this.botManager?.onNewRound(room.roomCode);
    }
    room.lastObservedPhase = currentPhase;
    for (const member of room.members.values()) {
      if (member.isConnected && !member.isBot) {
        this.sendSnapshotToPlayer(room, member.playerId);
      }
    }
    this.botManager?.onRoomSnapshot(room.roomCode, room.gameId);
  }

  private sendSnapshotToPlayer(room: PublicRoom, playerId: string): void {
    const ws = this.memberSockets.get(playerId);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const snapshot = this.projectRoomSnapshot(room, playerId);
    this.sendEvent(ws, {
      event: 'room_snapshot',
      snapshot,
    });
  }

  private broadcastToRoom(room: PublicRoom, event: PlatformServerEvent): void {
    for (const member of room.members.values()) {
      if (member.isConnected) {
        this.sendToPlayer(member.playerId, event);
      }
    }
  }

  private sendToPlayer(playerId: string, event: PlatformServerEvent): void {
    const ws = this.memberSockets.get(playerId);
    if (ws) {
      this.sendEvent(ws, event);
    }
  }

  private sendEvent(ws: WebSocket, event: PlatformServerEvent): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // ignore send errors on closing sockets
    }
  }

  private allocateRoomCode(): string {
    for (let attempt = 0; attempt < 64; attempt++) {
      const bytes = crypto.randomBytes(4);
      let code = '';
      for (let i = 0; i < 4; i++) {
        code += ROOM_CODE_ALPHABET[bytes[i]! % ROOM_CODE_ALPHABET.length]!;
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('无法分配唯一房间码');
  }

  private allocateColorIndex(room: PublicRoom): number {
    const maxPlayers = Math.max(1, room.plugin.meta.maxPlayers);
    const used = new Set<number>();
    for (const m of room.members.values()) {
      used.add(m.colorIndex);
    }
    for (let i = 0; i < maxPlayers; i++) {
      if (!used.has(i)) return i;
    }
    return room.members.size;
  }

  private getCachedCommandResult(
    room: PublicRoom,
    playerId: string,
    commandId: string,
  ): CachedCommandResult | undefined {
    return room.commandAcksByPlayer.get(playerId)?.get(commandId);
  }

  private cacheCommandResult(
    room: PublicRoom,
    playerId: string,
    commandId: string,
    result: CachedCommandResult,
  ): void {
    let bucket = room.commandAcksByPlayer.get(playerId);
    if (!bucket) {
      bucket = new Map<string, CachedCommandResult>();
      room.commandAcksByPlayer.set(playerId, bucket);
    }
    bucket.set(commandId, result);
    if (bucket.size > MAX_COMMAND_CACHE_PER_PLAYER) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey !== undefined) {
        bucket.delete(oldestKey);
      }
    }
  }

  private collectIdleRooms(): void {
    const now = Date.now();
    for (const [roomCode, room] of this.rooms.entries()) {
      const anyConnectedHuman = [...room.members.values()].some(
        (m) => m.isConnected && !m.isBot,
      );
      if (
        !anyConnectedHuman &&
        now - room.lastHumanActivityAt > this.timing.roomIdleTtlMs
      ) {
        this.destroyRoomResources(room);
        this.rooms.delete(roomCode);
      }
    }
  }

  private destroyRoomResources(room: PublicRoom): void {
    this.botManager?.onRoomDestroyed(room.roomCode);
    if (room.hostDisconnectTimer !== null) {
      clearTimeout(room.hostDisconnectTimer);
      room.hostDisconnectTimer = null;
    }
    try {
      room.session.destroy();
    } catch {
      // 隔离插件销毁异常，确保资源表完整释放
    }
    this.voiceService?.clearRoomState(room.roomCode);
    room.chatTimestampsByPlayer.clear();
    for (const memberId of room.members.keys()) {
      const ws = this.memberSockets.get(memberId);
      if (ws) {
        this.socketIndex.delete(ws);
        this.memberSockets.delete(memberId);
      }
    }
  }
}
