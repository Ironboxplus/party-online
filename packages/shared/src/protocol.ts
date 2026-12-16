/**
 * 全平台 WebSocket 与 HTTP 协议 Zod v4 运行时校验 Schema。
 *
 * 纪律：
 * - 所有修改类客户端命令必带 commandId（幂等键）；
 * - 所有对局内命令必带 roundId，夜晚行动另必带 phaseId；
 * - 平台协议支持任意已注册 GamePlugin（通过通用 game_command 与可扩展快照）以及狼人杀强类型协议；
 * - 所有服务端公开广播消息严格剥离私密字段与 actingPlayerId。
 */

import { z } from 'zod';
import { ERROR_CODES } from './errors.js';
import { MEDIA_POLICY_REASONS } from './plugin.js';
import { normalizeUserText } from './text.js';
import {
  ALL_SEAT_IDS,
  GAME_PHASES,
  NIGHT_ACTION_TYPES,
  PUBLIC_NIGHT_PHASE_ORDER,
  V1_ROLE_IDS,
} from './werewolf.js';

export const commandIdSchema = z.string().trim().min(1).max(128);
export const roundIdSchema = z.string().trim().min(1).max(128);
export const playerIdSchema = z.string().trim().min(1).max(128);
export const recoveryTokenSchema = z.string().trim().min(16).max(256);

export const gameIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-_]*$/);

export const roomCodeSchema = z
  .string()
  .transform((value) => value.trim().toUpperCase())
  .pipe(z.string().regex(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/));

export const nicknameSchema = z
  .string()
  .transform((value) => normalizeUserText(value))
  .pipe(z.string().min(1).max(16));

export const errorCodeSchema = z.enum(ERROR_CODES);
export const roleIdSchema = z.enum(V1_ROLE_IDS);
export const gamePhaseSchema = z.enum(GAME_PHASES);
export const nightPhaseIdSchema = z.enum(PUBLIC_NIGHT_PHASE_ORDER);
export const nightActionTypeSchema = z.enum(NIGHT_ACTION_TYPES);
export const seatIdSchema = z.enum(ALL_SEAT_IDS);
export const mediaPolicyReasonSchema = z.enum(MEDIA_POLICY_REASONS);
export const voicePolicyReasonSchema = mediaPolicyReasonSchema;

// ============================================================
// Night Action Payloads (Client -> Server)
// ============================================================

export const nightActionPayloadSchema = z.discriminatedUnion('actionType', [
  z.object({
    actionType: z.literal('VIEW_FELLOW_WOLVES'),
  }),
  z.object({
    actionType: z.literal('LONE_WOLF_PEEK'),
    targetSeatId: seatIdSchema,
  }),
  z.object({
    actionType: z.literal('VIEW_WOLVES_AS_MINION'),
  }),
  z.object({
    actionType: z.literal('VIEW_FELLOW_MASONS'),
  }),
  z.object({
    actionType: z.literal('VIEW_PLAYER_CARD'),
    targetSeatId: seatIdSchema,
  }),
  z.object({
    actionType: z.literal('VIEW_TWO_CENTER_CARDS'),
    targetSeatId1: seatIdSchema,
    targetSeatId2: seatIdSchema,
  }),
  z.object({
    actionType: z.literal('SWAP_WITH_PLAYER_THEN_PEEK'),
    targetSeatId: seatIdSchema,
  }),
  z.object({
    actionType: z.literal('SWAP_TWO_OTHER_PLAYERS'),
    targetSeatId1: seatIdSchema,
    targetSeatId2: seatIdSchema,
  }),
  z.object({
    actionType: z.literal('SWAP_WITH_CENTER_BLIND'),
    targetSeatId: seatIdSchema,
  }),
  z.object({
    actionType: z.literal('PEEK_OWN_CARD'),
  }),
  z.object({
    actionType: z.literal('SKIP_ACTION'),
  }),
]);

export type NightActionPayload = z.infer<typeof nightActionPayloadSchema>;

export const botDifficultySchema = z.enum(['rookie', 'normal', 'master']);
export type BotDifficulty = z.infer<typeof botDifficultySchema>;

export const BOT_DIFFICULTY_LABELS: Record<BotDifficulty, string> = {
  rookie: '迷糊萌新',
  normal: '常规玩伴',
  master: '高配高手',
};

export const botThoughtEntrySchema = z.object({
  id: z.string().min(1),
  playerId: playerIdSchema,
  nickname: z.string().min(1),
  phase: z.string().min(1),
  thought: z.string().min(1).max(240),
  at: z.number(),
});

export type BotThoughtEntry = z.infer<typeof botThoughtEntrySchema>;

// ============================================================
// Client -> Server WebSocket Messages
// ============================================================

export const clientEventSchema = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('create_room'),
    commandId: commandIdSchema,
    gameId: gameIdSchema.default('one-night-werewolf'),
    nickname: nicknameSchema,
  }),
  z.object({
    event: z.literal('join_room'),
    commandId: commandIdSchema,
    roomCode: roomCodeSchema,
    nickname: nicknameSchema,
  }),
  z.object({
    event: z.literal('reconnect_room'),
    commandId: commandIdSchema,
    roomCode: roomCodeSchema,
    playerId: playerIdSchema,
    recoveryToken: recoveryTokenSchema,
  }),
  z.object({
    event: z.literal('toggle_ready'),
    commandId: commandIdSchema,
    ready: z.boolean().optional(),
  }),
  z.object({
    event: z.literal('leave_room'),
    commandId: commandIdSchema,
  }),
  z.object({
    event: z.literal('set_voice_mute_preference'),
    commandId: commandIdSchema,
    muted: z.boolean(),
  }),
  z.object({
    event: z.literal('send_room_chat'),
    commandId: commandIdSchema,
    content: z
      .string()
      .transform((value) => normalizeUserText(value))
      .pipe(z.string().min(1).max(240)),
  }),
  /** 房主在大厅邀请智能陪玩玩家（单邀 / 一键补齐 / 请出 / 清空）。 */
  z.object({
    event: z.literal('invite_bot'),
    commandId: commandIdSchema,
    difficulty: botDifficultySchema.default('normal'),
  }),
  z.object({
    event: z.literal('fill_bots'),
    commandId: commandIdSchema,
    difficulty: botDifficultySchema.default('normal'),
    targetCount: z.number().int().min(2).max(12).optional(),
  }),
  z.object({
    event: z.literal('remove_bot'),
    commandId: commandIdSchema,
    playerId: playerIdSchema,
  }),
  z.object({
    event: z.literal('clear_bots'),
    commandId: commandIdSchema,
  }),
  /**
   * 平台通用游戏插件命令通道：任意新游戏插件均可直接复用此通道，无需修改平台核心协议。
   */
  z.object({
    event: z.literal('game_command'),
    commandId: commandIdSchema,
    action: z.string().trim().min(1).max(64),
    payload: z.record(z.string(), z.unknown()).default({}),
  }),
  // 以下保留狼人杀既有语义命令直通（由平台统一路由给插件处理）
  z.object({
    event: z.literal('update_role_config'),
    commandId: commandIdSchema,
    roleIds: z.array(roleIdSchema).min(6).max(13),
  }),
  z.object({
    event: z.literal('start_game'),
    commandId: commandIdSchema,
  }),
  z.object({
    event: z.literal('submit_night_action'),
    commandId: commandIdSchema,
    roundId: roundIdSchema,
    phaseId: nightPhaseIdSchema,
    action: nightActionPayloadSchema,
  }),
  z.object({
    event: z.literal('ready_to_vote'),
    commandId: commandIdSchema,
    roundId: roundIdSchema,
    ready: z.boolean().optional(),
  }),
  z.object({
    event: z.literal('submit_vote'),
    commandId: commandIdSchema,
    roundId: roundIdSchema,
    targetSeatId: seatIdSchema,
  }),
  z.object({
    event: z.literal('return_to_lobby'),
    commandId: commandIdSchema,
    roundId: roundIdSchema,
  }),
  z.object({
    event: z.literal('ping'),
    clientTime: z.number().finite(),
  }),
]);

export type ClientEvent = z.infer<typeof clientEventSchema>;

// ============================================================
// Server -> Client Shared View Schemas
// ============================================================

export const mediaPolicySchema = z.object({
  canPublish: z.boolean(),
  canPublishAudio: z.boolean(),
  canPublishVideo: z.boolean(),
  canPublishScreen: z.boolean(),
  canSubscribe: z.boolean(),
  reason: mediaPolicyReasonSchema,
  updatedAt: z.number(),
});

export const voicePolicyStateSchema = mediaPolicySchema;

export const publicMemberViewSchema = z.object({
  playerId: playerIdSchema,
  nickname: z.string(),
  isHost: z.boolean(),
  isConnected: z.boolean(),
  isReady: z.boolean(),
  joinedAt: z.number(),
  voiceMutedByUser: z.boolean(),
  colorIndex: z.number().int().min(0),
  isBot: z.boolean().optional(),
  botDifficulty: botDifficultySchema.optional(),
  botPersonaLabel: z.string().optional(),
});

export const roomChatMessageSchema = z.object({
  id: z.string().min(1),
  playerId: playerIdSchema,
  nickname: z.string().min(1),
  colorIndex: z.number().int().min(0),
  content: z.string().min(1).max(240),
  sentAt: z.number(),
});

export type RoomChatMessage = z.infer<typeof roomChatMessageSchema>;

export const publicRoomMetaSchema = z.object({
  roomCode: roomCodeSchema,
  gameId: gameIdSchema,
  hostPlayerId: playerIdSchema,
  members: z.array(publicMemberViewSchema),
  voicePolicy: mediaPolicySchema,
  chatMessages: z.array(roomChatMessageSchema).default([]),
  /** 仅在终局阶段（GAME_OVER / RESOLUTION / RESULT）向全员公开，局内严格为空数组。 */
  botThoughts: z.array(botThoughtEntrySchema).default([]),
});

export const publicSeatViewSchema = z.object({
  seatId: seatIdSchema,
  isCenter: z.boolean(),
  occupantPlayerId: playerIdSchema.nullable(),
  occupantNickname: z.string().nullable(),
  colorIndex: z.number().int().min(0).nullable(),
});

export type PublicSeatView = z.infer<typeof publicSeatViewSchema>;

export const knowledgeRecordKindSchema = z.enum([
  'WOLF_ALLIES',
  'LONE_WOLF_PEEK',
  'MINION_WOLVES',
  'MASON_ALLIES',
  'SEER_PLAYER_PEEK',
  'SEER_CENTER_PEEK',
  'ROBBER_SWAP',
  'TROUBLEMAKER_SWAP',
  'DRUNK_SWAP',
  'INSOMNIAC_PEEK',
  'SKIPPED',
]);

export type KnowledgeRecordKind = z.infer<typeof knowledgeRecordKindSchema>;

export const knowledgeRecordSchema = z.object({
  id: z.string().min(1),
  roundId: roundIdSchema,
  phaseId: nightPhaseIdSchema,
  kind: knowledgeRecordKindSchema,
  summaryZh: z.string().min(1),
  observedCards: z.array(
    z.object({
      seatId: seatIdSchema,
      roleId: roleIdSchema,
    }),
  ),
  swappedSeats: z.tuple([seatIdSchema, seatIdSchema]).optional(),
  timestamp: z.number(),
});

export type KnowledgeRecord = z.infer<typeof knowledgeRecordSchema>;

export const nightActionWindowSchema = z.object({
  roundId: roundIdSchema,
  phaseId: nightPhaseIdSchema,
  endsAt: z.number(),
  allowedActionTypes: z.array(nightActionTypeSchema).min(1),
  isLoneWolf: z.boolean().optional(),
  fellowWolfPlayerIds: z.array(playerIdSchema).optional(),
  promptZh: z.string().min(1),
});

export type NightActionWindow = z.infer<typeof nightActionWindowSchema>;

export const finalBoardSeatSchema = z.object({
  seatId: seatIdSchema,
  isCenter: z.boolean(),
  occupantPlayerId: playerIdSchema.nullable(),
  occupantNickname: z.string().nullable(),
  initialRoleId: roleIdSchema,
  finalRoleId: roleIdSchema,
});

export type FinalBoardSeat = z.infer<typeof finalBoardSeatSchema>;

export const swapHistoryEntrySchema = z.object({
  order: z.number().int().min(1),
  actorPlayerId: playerIdSchema,
  actorNickname: z.string(),
  actorInitialRole: z.enum(['ROBBER', 'TROUBLEMAKER', 'DRUNK']),
  fromSeatId: seatIdSchema,
  toSeatId: seatIdSchema,
  descriptionZh: z.string().min(1),
});

export type SwapHistoryEntry = z.infer<typeof swapHistoryEntrySchema>;

export const hunterKillChainEntrySchema = z.object({
  hunterPlayerId: playerIdSchema,
  hunterNickname: z.string(),
  targetPlayerId: playerIdSchema,
  targetNickname: z.string(),
  targetSeatId: seatIdSchema,
});

export type HunterKillChainEntry = z.infer<typeof hunterKillChainEntrySchema>;

export const voteBreakdownEntrySchema = z.object({
  voterPlayerId: playerIdSchema,
  voterNickname: z.string(),
  targetSeatId: seatIdSchema.nullable(),
  targetPlayerId: playerIdSchema.nullable(),
  targetNickname: z.string().nullable(),
  abstained: z.boolean(),
});

export type VoteBreakdownEntry = z.infer<typeof voteBreakdownEntrySchema>;

export const winStrategySchema = z.enum([
  'STRAT_VILLAGE',
  'STRAT_WEREWOLF',
  'STRAT_TANNER',
]);

export const resolutionResultSchema = z.object({
  roundId: roundIdSchema,
  finalBoard: z.array(finalBoardSeatSchema).min(6).max(13),
  swapHistory: z.array(swapHistoryEntrySchema),
  hunterKillChain: z.array(hunterKillChainEntrySchema).optional(),
  voteBreakdown: z.array(voteBreakdownEntrySchema),
  voteTallies: z.record(z.string(), z.number().int().min(0)),
  deadPlayerIds: z.array(playerIdSchema),
  deadSeatIds: z.array(seatIdSchema),
  winningTeams: z.array(winStrategySchema),
  winnerPlayerIds: z.array(playerIdSchema),
  summaryZh: z.string().min(1),
});

export type ResolutionResult = z.infer<typeof resolutionResultSchema>;

export const werewolfSnapshotSchema = z.object({
  phase: gamePhaseSchema,
  roundId: roundIdSchema.nullable(),
  deck: z.array(roleIdSchema).min(6).max(13),
  publicNightSchedule: z.array(nightPhaseIdSchema),
  currentNightPhaseId: nightPhaseIdSchema.nullable(),
  currentNightPhaseIndex: z.number().int().min(0).nullable(),
  phaseStartedAt: z.number().nullable(),
  phaseEndsAt: z.number().nullable(),
  seats: z.array(publicSeatViewSchema),
  readyToVotePlayerIds: z.array(playerIdSchema),
  votedPlayerIds: z.array(playerIdSchema),
  myPlayerId: playerIdSchema,
  mySeatId: seatIdSchema.nullable(),
  myInitialRole: roleIdSchema.nullable(),
  myPrivateKnowledge: z.array(knowledgeRecordSchema),
  myActionWindow: nightActionWindowSchema.nullable(),
  myVoteTargetSeatId: seatIdSchema.nullable(),
  resolutionResult: resolutionResultSchema.nullable(),
});

export type WerewolfSnapshot = z.infer<typeof werewolfSnapshotSchema>;

export const genericPluginSnapshotSchema = z.looseObject({
  phase: z.string().min(1),
});

export const roomSnapshotSchema = z.object({
  stateVersion: z.number().int().min(1),
  serverTime: z.number(),
  room: publicRoomMetaSchema,
  game: werewolfSnapshotSchema,
});

export const genericRoomSnapshotSchema = z.object({
  stateVersion: z.number().int().min(1),
  serverTime: z.number(),
  room: publicRoomMetaSchema,
  game: z.union([werewolfSnapshotSchema, genericPluginSnapshotSchema]),
});

export type RoomSnapshot = z.infer<typeof roomSnapshotSchema>;

export interface GenericRoomSnapshot<
  TGame extends { readonly phase: string } = {
    readonly phase: string;
    readonly [key: string]: unknown;
  },
> {
  readonly stateVersion: number;
  readonly serverTime: number;
  readonly room: z.infer<typeof publicRoomMetaSchema>;
  readonly game: TGame;
}

// ============================================================
// Server -> Client WebSocket Messages
// ============================================================

export const serverEventSchema = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('room_joined'),
    commandId: commandIdSchema,
    roomCode: roomCodeSchema,
    playerId: playerIdSchema,
    recoveryToken: recoveryTokenSchema,
    snapshot: roomSnapshotSchema,
  }),
  z.object({
    event: z.literal('room_snapshot'),
    snapshot: roomSnapshotSchema,
  }),
  z.object({
    event: z.literal('command_ack'),
    commandId: commandIdSchema,
    ok: z.literal(true),
    deduplicated: z.boolean(),
    messageZh: z.string().optional(),
  }),
  z.object({
    event: z.literal('command_error'),
    commandId: commandIdSchema.optional(),
    code: errorCodeSchema,
    messageZh: z.string().min(1),
  }),
  z.object({
    event: z.literal('knowledge_update'),
    roundId: roundIdSchema,
    record: knowledgeRecordSchema,
  }),
  z.object({
    event: z.literal('public_phase_changed'),
    roundId: roundIdSchema,
    phase: z.string().min(1),
    nightPhaseId: nightPhaseIdSchema.nullable(),
    nightPhaseIndex: z.number().int().min(0).nullable(),
    phaseStartedAt: z.number().nullable(),
    phaseEndsAt: z.number().nullable(),
  }),
  z.object({
    event: z.literal('voice_policy_updated'),
    roomCode: roomCodeSchema,
    canPublish: z.boolean(),
    canPublishAudio: z.boolean(),
    canPublishVideo: z.boolean(),
    canPublishScreen: z.boolean(),
    canSubscribe: z.boolean(),
    reason: mediaPolicyReasonSchema,
    updatedAt: z.number(),
  }),
  z.object({
    event: z.literal('room_chat_message'),
    roomCode: roomCodeSchema,
    message: roomChatMessageSchema,
  }),
  z.object({
    event: z.literal('plugin_event'),
    gameId: gameIdSchema,
    kind: z.string().min(1),
    payload: z.record(z.string(), z.unknown()),
  }),
  z.object({
    event: z.literal('session_replaced'),
    messageZh: z.string().min(1),
  }),
  z.object({
    event: z.literal('left_room'),
    commandId: commandIdSchema,
    roomCode: roomCodeSchema,
  }),
  z.object({
    event: z.literal('pong'),
    clientTime: z.number(),
    serverTime: z.number(),
  }),
]);

export type ServerEvent = z.infer<typeof serverEventSchema>;

/**
 * 面向多形态插件的通用服务端 WS 帧校验 Schema（兼容狼人杀与任意外部插件快照）。
 */
export const platformServerEventSchema = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('room_joined'),
    commandId: commandIdSchema,
    roomCode: roomCodeSchema,
    playerId: playerIdSchema,
    recoveryToken: recoveryTokenSchema,
    snapshot: genericRoomSnapshotSchema,
  }),
  z.object({
    event: z.literal('room_snapshot'),
    snapshot: genericRoomSnapshotSchema,
  }),
  z.object({
    event: z.literal('command_ack'),
    commandId: commandIdSchema,
    ok: z.literal(true),
    deduplicated: z.boolean(),
    messageZh: z.string().optional(),
  }),
  z.object({
    event: z.literal('command_error'),
    commandId: commandIdSchema.optional(),
    code: errorCodeSchema,
    messageZh: z.string().min(1),
  }),
  z.object({
    event: z.literal('knowledge_update'),
    roundId: roundIdSchema,
    record: knowledgeRecordSchema,
  }),
  z.object({
    event: z.literal('public_phase_changed'),
    roundId: roundIdSchema,
    phase: z.string().min(1),
    nightPhaseId: nightPhaseIdSchema.nullable(),
    nightPhaseIndex: z.number().int().min(0).nullable(),
    phaseStartedAt: z.number().nullable(),
    phaseEndsAt: z.number().nullable(),
  }),
  z.object({
    event: z.literal('voice_policy_updated'),
    roomCode: roomCodeSchema,
    canPublish: z.boolean(),
    canPublishAudio: z.boolean(),
    canPublishVideo: z.boolean(),
    canPublishScreen: z.boolean(),
    canSubscribe: z.boolean(),
    reason: mediaPolicyReasonSchema,
    updatedAt: z.number(),
  }),
  z.object({
    event: z.literal('room_chat_message'),
    roomCode: roomCodeSchema,
    message: roomChatMessageSchema,
  }),
  z.object({
    event: z.literal('plugin_event'),
    gameId: gameIdSchema,
    kind: z.string().min(1),
    payload: z.record(z.string(), z.unknown()),
  }),
  z.object({
    event: z.literal('session_replaced'),
    messageZh: z.string().min(1),
  }),
  z.object({
    event: z.literal('left_room'),
    commandId: commandIdSchema,
    roomCode: roomCodeSchema,
  }),
  z.object({
    event: z.literal('pong'),
    clientTime: z.number(),
    serverTime: z.number(),
  }),
]);

export type PlatformServerEvent = z.infer<typeof platformServerEventSchema>;

// ============================================================
// Voice / Media Token HTTP API Schemas
// ============================================================

export const iceServerDtoSchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  username: z.string().min(1).optional(),
  credential: z.string().min(1).optional(),
  credentialType: z.literal('password').optional(),
});

export type IceServerDto = z.infer<typeof iceServerDtoSchema>;

export const voiceTokenRequestSchema = z.object({
  playerId: playerIdSchema,
  recoveryToken: recoveryTokenSchema,
});

export type VoiceTokenRequest = z.infer<typeof voiceTokenRequestSchema>;

export const voiceTokenResponseSchema = z.object({
  url: z.string().min(1),
  token: z.string().min(1),
  roomName: z.string().min(1),
  identity: playerIdSchema,
  expiresAt: z.number(),
  canPublish: z.boolean(),
  mediaPolicy: mediaPolicySchema.optional(),
  iceServers: z.array(iceServerDtoSchema),
});

export type VoiceTokenResponse = z.infer<typeof voiceTokenResponseSchema>;
