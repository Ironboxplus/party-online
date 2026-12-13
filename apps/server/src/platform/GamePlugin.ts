/**
 * 服务端游戏插件标准 SPI（Service Provider Interface）。
 *
 * 严格高内聚低耦合边界：
 * - PlatformRoomManager 仅依赖本文件定义的抽象契约，绝不 import 任何具体游戏引擎；
 * - 任何新游戏（web-native / external-mod / stream-input）只需实现 GamePlugin + GamePluginSession
 *   并注册到 GamePluginRegistry，即可零修改复用房间管理、身份恢复凭证、幂等去重、WS 心跳与实时音视频控制面。
 */

import type {
  ErrorCode,
  GamePluginMetadata,
  GenericPluginSnapshot,
  MediaPolicy,
  NightPhaseId,
  PlatformServerEvent,
} from '@online/shared';
import type { ServerTimingConfig } from '../config.js';

export interface PlatformMemberSnapshot {
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly isConnected: boolean;
  readonly isHost: boolean;
  readonly isReady: boolean;
}

export interface GamePluginCommand {
  readonly action: string;
  readonly payload: Record<string, unknown>;
  readonly isHost: boolean;
}

export type GamePluginCommandOutcome =
  | {
      readonly ok: true;
      readonly messageZh?: string;
      /** 若为 true，平台将自动把非房主成员的大厅准备态复位为 false。 */
      readonly resetLobbyReadiness?: boolean;
    }
  | {
      readonly ok: false;
      readonly code: ErrorCode;
      readonly messageZh: string;
    };

export interface PublicPhaseBroadcast {
  readonly roundId: string;
  readonly phase: string;
  readonly nightPhaseId?: NightPhaseId | null;
  readonly nightPhaseIndex?: number | null;
  readonly phaseStartedAt: number | null;
  readonly phaseEndsAt: number | null;
}

/**
 * 平台向单个房间内的游戏插件会话注入的宿主能力接口。
 */
export interface GamePluginHost {
  readonly roomCode: string;
  readonly gameId: string;
  getMembers(): readonly PlatformMemberSnapshot[];
  broadcastPublicPhaseChanged(info: PublicPhaseBroadcast): void;
  applyMediaPolicy(policy: MediaPolicy): void;
  /** 按插件 getMemberMediaPolicy 重新向每位成员与 LiveKit SFU 同步差异化语音权限。 */
  syncMemberMediaPolicies(): void;
  sendToPlayer(playerId: string, event: PlatformServerEvent): void;
  broadcastEvent(event: PlatformServerEvent): void;
  sendSnapshotToPlayer(playerId: string): void;
  broadcastSnapshots(): void;
}

export interface GamePluginSessionOptions {
  readonly timing: ServerTimingConfig;
}

/**
 * 单房间内的游戏会话实例契约。
 */
export interface GamePluginSession {
  /** 返回当前阶段名（大厅准备态约定返回 'LOBBY'）。 */
  getPhase(): string;
  /** 是否处于不允许新玩家直接加入的对局进行中状态。 */
  isRoundActive(): boolean;
  /** 处理来自客户端的游戏领域命令（经过平台鉴权与幂等去重后路由至此）。 */
  handleGameCommand(
    playerId: string,
    command: GamePluginCommand,
  ): GamePluginCommandOutcome;
  /** 按玩家身份过滤投影本游戏的权威状态快照。 */
  projectSnapshot(forPlayerId: string): GenericPluginSnapshot;
  /** 返回该游戏当前房间级实时音视频策略（供建房初始化与语音令牌签发读取）。 */
  getMediaPolicy(): MediaPolicy;
  /** 可选钩子：返回指定成员的独立实时音视频策略（如经典狼人杀死者 DEAD_SPECTATOR_MUTE）；缺省回退至房间策略。 */
  getMemberMediaPolicy?(playerId: string): MediaPolicy;
  /** 可选钩子：过滤/清洗或拦截房间公屏文字聊天（如你画我猜防剧透自动打码）。 */
  sanitizeRoomChat?(
    playerId: string,
    content: string,
  ):
    | { readonly allow: true; readonly content: string }
    | { readonly allow: false; readonly code: ErrorCode; readonly messageZh: string };
  /** 可选钩子：新成员在大厅加入后通知插件。 */
  onMemberJoined?(playerId: string): void;
  /** 可选钩子：成员离开房间后通知插件。 */
  onMemberLeft?(playerId: string): void;
  /** 房间销毁或服务端关闭时清理全部内部定时器与句柄。 */
  destroy(): void;
}

/**
 * 可注册的游戏插件定义。
 */
export interface GamePlugin {
  readonly meta: GamePluginMetadata;
  createSession(
    host: GamePluginHost,
    options: GamePluginSessionOptions,
  ): GamePluginSession;
}
