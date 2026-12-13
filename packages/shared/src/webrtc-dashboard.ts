/**
 * 双视角 WebRTC 实时连接状况监控大盘（服务端 SFU 全局总览 + SSE 推流）共享 Zod v4 Schema。
 *
 * 严守零泄露边界：
 * - 所有监控数据结构仅包含公共房间/成员与 SFU 连接/轨道/发言权限状态；
 * - 严禁包含 recoveryToken、JWT、LIVEKIT_API_SECRET 或任何游戏秘密（狼人杀底牌/间谍地点/词库答案）。
 */

import { z } from 'zod';
import {
  gameIdSchema,
  mediaPolicySchema,
  playerIdSchema,
  roomCodeSchema,
} from './protocol.js';

export const sfuParticipantOverviewSchema = z.object({
  identity: z.string().min(1),
  nickname: z.string(),
  isConnected: z.boolean(),
  state: z.string().min(1),
  canPublish: z.boolean(),
  canPublishSources: z.array(z.string()),
  trackCount: z.number().int().min(0),
  activeAudioTracks: z.number().int().min(0),
  mutedAudioTracks: z.number().int().min(0),
  joinedAt: z.number().int().min(0),
});

export type SfuParticipantOverview = z.infer<
  typeof sfuParticipantOverviewSchema
>;

export const webrtcDashboardMemberSchema = z.object({
  playerId: playerIdSchema,
  nickname: z.string(),
  isConnected: z.boolean(),
  isHost: z.boolean(),
  voiceMutedByUser: z.boolean(),
  colorIndex: z.number().int().min(0),
});

export type WebrtcDashboardMember = z.infer<typeof webrtcDashboardMemberSchema>;

export const webrtcDashboardRoomSchema = z.object({
  roomCode: roomCodeSchema,
  gameId: gameIdSchema,
  gameNameZh: z.string().min(1),
  phase: z.string().min(1),
  memberCount: z.number().int().min(0),
  connectedMemberCount: z.number().int().min(0),
  mediaPolicy: mediaPolicySchema,
  livekitRoomName: z.string().min(1),
  sfuActive: z.boolean(),
  members: z.array(webrtcDashboardMemberSchema),
  sfuParticipants: z.array(sfuParticipantOverviewSchema),
});

export type WebrtcDashboardRoom = z.infer<typeof webrtcDashboardRoomSchema>;

export const webrtcDashboardEventKindSchema = z.enum([
  'policy_enforced',
  'webhook_backstop',
  'token_issued',
  'policy_error',
]);

export type WebrtcDashboardEventKind = z.infer<
  typeof webrtcDashboardEventKindSchema
>;

export const webrtcDashboardEventSchema = z.object({
  id: z.string().min(1),
  at: z.number(),
  roomCode: z.string().min(1),
  kind: webrtcDashboardEventKindSchema,
  summaryZh: z.string().min(1),
  canPublish: z.boolean(),
  affectedCount: z.number().int().min(0),
});

export type WebrtcDashboardEvent = z.infer<typeof webrtcDashboardEventSchema>;

export const webrtcDashboardOverviewSchema = z.object({
  timestamp: z.number(),
  serverUptimeSec: z.number().int().min(0),
  voiceEnabled: z.boolean(),
  authRequired: z.boolean(),
  activeGameRooms: z.number().int().min(0),
  totalConnectedPlayers: z.number().int().min(0),
  sfuReachable: z.boolean(),
  sfuRoomsCount: z.number().int().min(0),
  sfuTotalParticipants: z.number().int().min(0),
  sfuTotalPublishedTracks: z.number().int().min(0),
  webhookBackstopCount: z.number().int().min(0),
  policyEnforcementCount: z.number().int().min(0),
  rooms: z.array(webrtcDashboardRoomSchema),
  recentEvents: z.array(webrtcDashboardEventSchema),
});

export type WebrtcDashboardOverview = z.infer<
  typeof webrtcDashboardOverviewSchema
>;
