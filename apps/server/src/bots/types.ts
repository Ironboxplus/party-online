import type { BotDifficulty, BotThoughtEntry, GenericRoomSnapshot, PlayableGameId, RoomChatMessage } from '@online/shared';
import type { GamePluginCommandOutcome } from '../platform/GamePlugin.js';
import type { FreeGlmClient } from './FreeGlmClient.js';
import type { BotPersona } from './personas.js';

export interface BotMemberInfo {
  readonly playerId: string;
  readonly nickname: string;
  readonly difficulty: BotDifficulty;
  readonly persona: BotPersona;
}

/** PlatformRoomManager 向 BotManager 暴露的最小受控桥接接口（与真人走完全一致的权限与快照投影）。 */
export interface BotRoomBridge {
  getPrivateSnapshot(roomCode: string, botPlayerId: string): GenericRoomSnapshot | null;
  getRoomBots(roomCode: string): readonly BotMemberInfo[];
  hasConnectedHuman(roomCode: string): boolean;
  getRoundStartedAt(roomCode: string): number;
  /** 获取当前对局自开局以来的全部公屏聊天记录（当局绝不截断）。 */
  getRoundChatMessages(roomCode: string): readonly RoomChatMessage[];
  /** 获取当前对局该陪玩自己的全部历史内心独白（严格按 botPlayerId 隔离，不泄露他人）。 */
  getOwnBotThoughts(roomCode: string, botPlayerId: string): readonly BotThoughtEntry[];
  executeBotGameCommand(
    roomCode: string,
    botPlayerId: string,
    action: string,
    payload: Record<string, unknown>,
  ): GamePluginCommandOutcome;
  executeBotChat(roomCode: string, botPlayerId: string, content: string): GamePluginCommandOutcome;
  recordBotThought(roomCode: string, botPlayerId: string, phase: string, thought: string): void;
}

export interface BotDriverContext {
  readonly roomCode: string;
  readonly gameId: PlayableGameId;
  readonly bot: BotMemberInfo;
  readonly snapshot: GenericRoomSnapshot;
  readonly bridge: BotRoomBridge;
  readonly llm: FreeGlmClient;
  readonly schedule: (roomCode: string, key: string, delayMs: number, fn: () => void | Promise<void>) => void;
  readonly scheduleIfIdle: (roomCode: string, key: string, delayMs: number, fn: () => void | Promise<void>) => void;
  readonly hasScheduled: (roomCode: string, key: string) => boolean;
  readonly clearRoomTimers: (roomCode: string, prefix?: string) => void;
}

export interface GameBotDriver {
  readonly gameId: PlayableGameId;
  onSnapshot(ctx: BotDriverContext): void;
  onChat?(ctx: BotDriverContext, message: RoomChatMessage): void;
  onPluginEvent?(ctx: BotDriverContext, kind: string): void;
  onRoomCleanup?(roomCode: string): void;
}
