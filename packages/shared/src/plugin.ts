/**
 * 综合联机平台多形态游戏插件 SPI 共享元数据与实时音视频权限策略契约。
 *
 * 支持三类游戏接入形态：
 * - web-native：网页原生游戏（如三人一夜狼人杀、你画我猜）；
 * - external-mod：外部联机 Mod 协同（如 Noita 联机 Mod，由平台提供房间/身份/语音/房间状态同步）；
 * - stream-input：远程同屏串流与输入共享（由平台提供房间、实时音视频与控制权交接）。
 */

export const GAME_INTEGRATION_MODES = [
  'web-native',
  'external-mod',
  'stream-input',
] as const;

export type GameIntegrationMode = (typeof GAME_INTEGRATION_MODES)[number];

export const GAME_INTEGRATION_MODE_LABELS_ZH: Record<
  GameIntegrationMode,
  string
> = {
  'web-native': '网页原生游戏',
  'external-mod': '外部联机 Mod',
  'stream-input': '远程串流同屏',
};

export interface MediaCapabilities {
  readonly audio: boolean;
  readonly video: boolean;
  readonly screenShare: boolean;
  readonly dataChannel: boolean;
}

export const MEDIA_POLICY_REASONS = [
  'OPEN_MIC',
  'NIGHT_MUTE',
  'DEAD_SPECTATOR_MUTE',
  'STREAM_HOST_ONLY',
  'CUSTOM',
] as const;

export type MediaPolicyReason = (typeof MEDIA_POLICY_REASONS)[number];

/**
 * 房间级实时音视频发布与订阅策略。
 * 保留 `canPublish` 聚合布尔字段以兼容既有语音调用方，同时细化音频/视频/屏幕共享三路发布权限。
 */
export interface MediaPolicy {
  readonly canPublish: boolean;
  readonly canPublishAudio: boolean;
  readonly canPublishVideo: boolean;
  readonly canPublishScreen: boolean;
  readonly canSubscribe: boolean;
  readonly reason: MediaPolicyReason;
  readonly updatedAt: number;
}

export interface CreateMediaPolicyInput {
  readonly canPublishAudio: boolean;
  readonly canPublishVideo?: boolean;
  readonly canPublishScreen?: boolean;
  readonly canSubscribe?: boolean;
  readonly reason: MediaPolicyReason;
  readonly updatedAt?: number;
}

export function createMediaPolicy(input: CreateMediaPolicyInput): MediaPolicy {
  const canPublishAudio = Boolean(input.canPublishAudio);
  const canPublishVideo = Boolean(input.canPublishVideo ?? false);
  const canPublishScreen = Boolean(input.canPublishScreen ?? false);
  const canSubscribe = Boolean(input.canSubscribe ?? true);

  return {
    canPublish: canPublishAudio || canPublishVideo || canPublishScreen,
    canPublishAudio,
    canPublishVideo,
    canPublishScreen,
    canSubscribe,
    reason: input.reason,
    updatedAt: input.updatedAt ?? Date.now(),
  };
}

export type GameCatalogStatus = 'available' | 'planned';

export interface GamePluginMetadata {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly description: string;
  readonly status: GameCatalogStatus;
  readonly integrationMode: GameIntegrationMode;
  readonly minPlayers: number;
  readonly maxPlayers: number;
  readonly recommendedPlayers: number;
  readonly estimatedMinutes: number;
  readonly supportsVoice: boolean;
  readonly mediaCapabilities: MediaCapabilities;
}

export interface GenericPluginSnapshot {
  readonly phase: string;
  readonly [key: string]: unknown;
}
