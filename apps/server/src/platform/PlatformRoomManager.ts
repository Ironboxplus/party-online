/**
 * 联机平台公共房间与成员管理层（完全插件化、高内聚低耦合）。
 *
 * 严格解耦设计：
 * - 零引用具体游戏引擎（如狼人杀），全部通过 GamePluginRegistry + GamePlugin SPI 驱动；
 * - 房间人数上限、阶段判断、命令处理、快照投影与实时音视频权限策略均由插件元信息与会话实例决定；
 * - 同名不可接管离线座位，重连强制验证 roomCode + playerId + recoveryToken；
 * - 单连接顶替先摘旧索引再 close(4001)，handleDisconnect 校验 exact socket 引用消除离线竞态；
 * - 房主断线不暂停对局，超时顺延房主；
 * - 完整 GC 与 close() 清理全部定时器，零句柄泄漏。
 */

import crypto from 'node:crypto';
import WebSocket from 'ws';
import {
  ERROR_MESSAGES,
  clientEventSchema,
  type ClientEvent,
  type ErrorCode,
  type GenericRoomSnapshot,
  type MediaPolicy,
  type PlatformServerEvent,
  type PublicMemberView,
  type PublicRoomMeta,
} from '@online/shared';
import { resolveTimingConfig, type ServerTimingConfig } from '../config.js';
import type { LiveKitVoiceService } from '../voice/LiveKitVoiceService.js';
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
const MAX_COMMAND_CACHE_PER_ROOM = 512;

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
  stateVersion: number;
  readonly createdAt: number;
  lastActivityAt: number;
  mediaPolicy: MediaPolicy;
  readonly commandAcks: Map<string, CachedCommandResult>;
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

function normalizeNickname(nickname: string): string {
  return nickname.trim().toLowerCase();
}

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
        | 'set_voice_mute_preference';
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
  private gcTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: PlatformRoomManagerOptions) {
    this.pluginRegistry = options.pluginRegistry;
    this.timing = resolveTimingConfig(options.timing);
    this.voiceService = options.voiceService;

    if (this.timing.gcIntervalMs > 0) {
      this.gcTimer = setInterval(() => {
        this.collectIdleRooms();
      }, this.timing.gcIntervalMs);
      this.gcTimer.unref();
    }
  }

  /**
   * 处理单条原始 WebSocket 文本消息（严格 Zod 运行时校验，绝不强转类型）。
   */
  handleRawMessage(ws: WebSocket, raw: string): void {
    if (this.closed) return;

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
    const rawCommandId =
      typeof rawObj?.commandId === 'string' && rawObj.commandId.trim().length > 0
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
  }

  /**
   * 处理 WebSocket 断开：仅当断开的是该玩家当前注册的 exact socket 引用时才标离线。
   */
  handleDisconnect(ws: WebSocket): void {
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
    this.bumpVersionAndBroadcast(room);

    // 房主断线绝不暂停对局，仅在超过宽限期后顺延房主给最早入房的在线成员
    if (member.isHost && room.members.size > 1) {
      this.scheduleHostPromotion(room, member.playerId);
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

    return {
      ok: true,
      roomCode: room.roomCode,
      playerId: member.playerId,
      nickname: member.nickname,
      canPublish: room.mediaPolicy.canPublish,
      mediaPolicy: { ...room.mediaPolicy },
    };
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  /**
   * 干净关闭房间管理器，释放全部定时器与会话句柄。
   */
  close(): void {
    this.closed = true;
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

  private handleCreateRoom(
    ws: WebSocket,
    commandId: string,
    gameId: string,
    nickname: string,
  ): void {
    // 同一连接重复提交相同 commandId 幂等返回
    const existingRef = this.socketIndex.get(ws);
    if (existingRef) {
      const existingRoom = this.rooms.get(existingRef.roomCode);
      const existingMember = existingRoom?.members.get(existingRef.playerId);
      const cacheKey = `${existingRef.playerId}:${commandId}`;
      if (existingRoom && existingMember && existingRoom.commandAcks.has(cacheKey)) {
        this.sendEvent(ws, {
          event: 'room_joined',
          commandId,
          roomCode: existingRoom.roomCode,
          playerId: existingMember.playerId,
          recoveryToken: existingMember.recoveryToken,
          snapshot: this.projectRoomSnapshot(existingRoom, existingMember.playerId),
        });
        return;
      }
      this.detachSocketSilently(ws);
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

    const now = Date.now();
    const roomCode = this.allocateRoomCode();
    const playerId = crypto.randomUUID();
    const recoveryToken = generateRecoveryToken();

    const hostMember: PublicMember = {
      playerId,
      nickname,
      normalizedNickname: normalizeNickname(nickname),
      recoveryToken,
      isHost: true,
      isConnected: true,
      isReady: true,
      joinedAt: now,
      voiceMutedByUser: false,
      colorIndex: 0,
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
      sendToPlayer: (targetPlayerId, event) => {
        this.sendToPlayer(targetPlayerId, event);
      },
      broadcastEvent: (event) => {
        this.broadcastToRoom(roomRef, event);
      },
      sendSnapshotToPlayer: (targetPlayerId) => {
        roomRef.stateVersion += 1;
        this.sendSnapshotToPlayer(roomRef, targetPlayerId);
      },
      broadcastSnapshots: () => {
        this.bumpVersionAndBroadcast(roomRef);
      },
    };

    const session = plugin.createSession(hostBridge, { timing: this.timing });

    roomRef = {
      roomCode,
      gameId: plugin.meta.id,
      plugin,
      hostPlayerId: playerId,
      members,
      stateVersion: 1,
      createdAt: now,
      lastActivityAt: now,
      mediaPolicy: { ...session.getMediaPolicy() },
      commandAcks: new Map<string, CachedCommandResult>(),
      hostDisconnectTimer: null,
      session,
    };

    this.rooms.set(roomCode, roomRef);
    this.bindSocket(roomCode, playerId, ws);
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
    nickname: string,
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

    const existingRef = this.socketIndex.get(ws);
    if (existingRef && existingRef.roomCode === roomCode) {
      const existingMember = room.members.get(existingRef.playerId);
      if (
        existingMember &&
        room.commandAcks.has(`${existingRef.playerId}:${commandId}`)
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

    // 严格禁止同名接管（无论该昵称对应玩家当前在线还是离线）
    const norm = normalizeNickname(nickname);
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
    };

    room.members.set(playerId, member);
    room.lastActivityAt = now;
    room.stateVersion += 1;

    this.bindSocket(roomCode, playerId, ws);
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

    // 单连接顶替：先摘除旧 socket 索引再关闭，彻底杜绝旧 socket 延迟断线误标离线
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

    this.bindSocket(roomCode, playerId, ws);
    member.isConnected = true;
    room.lastActivityAt = Date.now();
    room.stateVersion += 1;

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
      room.session.onMemberLeft?.(ref.playerId);

      this.sendEvent(ws, {
        event: 'left_room',
        commandId,
        roomCode: room.roomCode,
      });

      if (room.members.size === 0) {
        this.destroyRoomResources(room);
        this.rooms.delete(room.roomCode);
        return;
      }

      if (wasHost) {
        this.promoteNewHostImmediately(room);
      }
      this.bumpVersionAndBroadcast(room);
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
    this.bumpVersionAndBroadcast(room);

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

    // 幂等检查：相同 playerId + commandId 重复到达时返回原结果，绝不重复执行
    const cacheKey = `${member.playerId}:${msg.commandId}`;
    const cached = room.commandAcks.get(cacheKey);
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
        this.bumpVersionAndBroadcast(room);
        outcome = {
          ok: true,
          messageZh: member.isReady ? '已准备就绪' : '已取消准备',
        };
      }
    } else if (msg.event === 'set_voice_mute_preference') {
      member.voiceMutedByUser = msg.muted;
      this.bumpVersionAndBroadcast(room);
      outcome = {
        ok: true,
        messageZh: msg.muted ? '已设为闭麦' : '已设为开麦',
      };
    } else {
      // 所有具体游戏命令统一通过插件 SPI 路由，平台层保持零业务耦合
      const pluginCmd = toPluginCommand(msg, member.isHost);
      outcome = room.session.handleGameCommand(member.playerId, pluginCmd);
      if (outcome.ok && outcome.resetLobbyReadiness) {
        for (const m of room.members.values()) {
          m.isReady = m.isHost;
        }
        this.bumpVersionAndBroadcast(room);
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

  private applyMediaPolicy(room: PublicRoom, policy: MediaPolicy): void {
    const normalizedPolicy: MediaPolicy = {
      ...policy,
      updatedAt: policy.updatedAt || Date.now(),
    };
    room.mediaPolicy = normalizedPolicy;

    this.broadcastToRoom(room, {
      event: 'voice_policy_updated',
      roomCode: room.roomCode,
      canPublish: normalizedPolicy.canPublish,
      canPublishAudio: normalizedPolicy.canPublishAudio,
      canPublishVideo: normalizedPolicy.canPublishVideo,
      canPublishScreen: normalizedPolicy.canPublishScreen,
      canSubscribe: normalizedPolicy.canSubscribe,
      reason: normalizedPolicy.reason,
      updatedAt: normalizedPolicy.updatedAt,
    });

    // 异步通知 LiveKit 服务端强制同步音视频权限，异常绝不阻断游戏控制面
    if (this.voiceService?.isEnabled()) {
      const memberIds = [...room.members.keys()];
      void this.voiceService
        .enforceRoomMediaPolicy(room.roomCode, memberIds, normalizedPolicy)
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
      room.hostDisconnectTimer = null;
      const currentHost = room.members.get(disconnectedHostId);
      if (!currentHost || !currentHost.isHost || currentHost.isConnected) {
        return;
      }
      this.promoteNewHostImmediately(room);
      this.bumpVersionAndBroadcast(room);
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
      candidates.find((m) => m.isConnected && !m.isHost) ??
      candidates.find((m) => m.isConnected) ??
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
  ): GenericRoomSnapshot {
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
      }));

    const roomMeta: PublicRoomMeta = {
      roomCode: room.roomCode,
      gameId: room.gameId,
      hostPlayerId: room.hostPlayerId,
      members,
      voicePolicy: { ...room.mediaPolicy },
    };

    return {
      stateVersion: room.stateVersion,
      serverTime: Date.now(),
      room: roomMeta,
      game: room.session.projectSnapshot(forPlayerId),
    };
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

  private bumpVersionAndBroadcast(room: PublicRoom): void {
    room.stateVersion += 1;
    for (const member of room.members.values()) {
      if (member.isConnected) {
        this.sendSnapshotToPlayer(room, member.playerId);
      }
    }
  }

  private sendSnapshotToPlayer(room: PublicRoom, playerId: string): void {
    const snapshot = this.projectRoomSnapshot(room, playerId);
    this.sendToPlayer(playerId, {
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

  private bindSocket(roomCode: string, playerId: string, ws: WebSocket): void {
    this.memberSockets.set(playerId, ws);
    this.socketIndex.set(ws, { roomCode, playerId });
  }

  private detachSocketSilently(ws: WebSocket): void {
    const ref = this.socketIndex.get(ws);
    if (!ref) return;
    this.socketIndex.delete(ws);
    if (this.memberSockets.get(ref.playerId) === ws) {
      this.memberSockets.delete(ref.playerId);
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

  private cacheCommandResult(
    room: PublicRoom,
    playerId: string,
    commandId: string,
    result: CachedCommandResult,
  ): void {
    const key = `${playerId}:${commandId}`;
    room.commandAcks.set(key, result);
    if (room.commandAcks.size > MAX_COMMAND_CACHE_PER_ROOM) {
      const oldestKey = room.commandAcks.keys().next().value;
      if (oldestKey !== undefined) {
        room.commandAcks.delete(oldestKey);
      }
    }
  }

  private collectIdleRooms(): void {
    const now = Date.now();
    for (const [roomCode, room] of this.rooms.entries()) {
      const anyConnected = [...room.members.values()].some((m) => m.isConnected);
      if (!anyConnected && now - room.lastActivityAt > this.timing.roomIdleTtlMs) {
        this.destroyRoomResources(room);
        this.rooms.delete(roomCode);
      }
    }
  }

  private destroyRoomResources(room: PublicRoom): void {
    if (room.hostDisconnectTimer !== null) {
      clearTimeout(room.hostDisconnectTimer);
      room.hostDisconnectTimer = null;
    }
    room.session.destroy();
    for (const memberId of room.members.keys()) {
      const ws = this.memberSockets.get(memberId);
      if (ws) {
        this.socketIndex.delete(ws);
        this.memberSockets.delete(memberId);
      }
    }
  }
}
