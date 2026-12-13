/**
 * LiveKit 实时音视频控制面服务（基于 livekit-server-sdk v2）。
 *
 * 职责：
 * 1. 房间名遵循平台通用前缀 `room-${roomCode}`，不绑定特定游戏；
 * 2. 鉴权后按房间当前 `MediaPolicy` 签发 10 分钟短 TTL LiveKit JWT，
 *    同时设置 `canPublish` 与精确 `canPublishSources`（麦克风/摄像头/屏幕共享）；
 * 3. 当策略变更（如入夜禁言 `canPublishAudio: false` 或串流权限切换）时：
 *    - 并行调用 `RoomServiceClient.updateParticipant` 更新原子权限与 `canPublishSources`；
 *    - 检查返回的已发布轨道，对被禁用的未静音轨道追加调用 `mutePublishedTrack(..., true)`，
 *      从服务端彻底防止客户端滞后漏音或漏画；
 * 4. 可选结合 `@online/webrtc/turn-rest` 签发外接 Coturn 短期 TURN 凭证并经 `ice-validation` 校验；
 * 5. 控制面与媒体面彻底解耦：LiveKit 异常或 `not_found` 绝不中断游戏 WebSocket 状态推进。
 */

import crypto from 'node:crypto';
import {
  AccessToken,
  RoomServiceClient,
  TrackSource,
  TrackType,
} from 'livekit-server-sdk';
import {
  createMediaPolicy,
  type IceServerDto,
  type MediaPolicy,
  type VoiceTokenResponse,
} from '@online/shared';
import { validateIceServers } from '@online/webrtc';
import { issueTurnIceServer } from '@online/webrtc/turn-rest';

export interface LiveKitVoiceConfig {
  readonly livekitUrl?: string;
  readonly livekitApiHost?: string;
  readonly apiKey?: string;
  readonly apiSecret?: string;
  readonly tokenTtlSeconds?: number;
  readonly stunUrls?: readonly string[];
  readonly turnUrls?: readonly string[];
  readonly turnSecret?: string;
  readonly turnSecretFile?: string;
  readonly turnTtlSeconds?: number;
}

export interface VoicePolicyParticipantResult {
  readonly participantId: string;
  readonly status: 'updated' | 'not_in_room' | 'error';
  readonly mutedTrackSids?: readonly string[];
  readonly detail?: string;
}

export interface VoicePolicyEnforcementReport {
  readonly applied: boolean;
  readonly roomName: string;
  readonly canPublish: boolean;
  readonly policy: MediaPolicy;
  readonly results: readonly VoicePolicyParticipantResult[];
}

export function formatLiveKitRoomName(roomCode: string): string {
  return `room-${roomCode.trim().toLowerCase()}`;
}

export function deriveLiveKitApiHost(livekitUrl: string): string {
  if (/^wss:\/\//i.test(livekitUrl)) {
    return livekitUrl.replace(/^wss:\/\//i, 'https://');
  }
  if (/^ws:\/\//i.test(livekitUrl)) {
    return livekitUrl.replace(/^ws:\/\//i, 'http://');
  }
  return livekitUrl;
}

/**
 * 将平台细粒度 MediaPolicy 映射为 LiveKit TrackSource 发布白名单。
 */
export function mediaPolicyToPublishSources(policy: MediaPolicy): TrackSource[] {
  const sources: TrackSource[] = [];
  if (policy.canPublishAudio) {
    sources.push(TrackSource.MICROPHONE);
  }
  if (policy.canPublishVideo) {
    sources.push(TrackSource.CAMERA);
  }
  if (policy.canPublishScreen) {
    sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  }
  return sources;
}

function isTrackDisallowedByPolicy(
  track: { source?: TrackSource; type?: TrackType },
  policy: MediaPolicy,
): boolean {
  if (track.source === TrackSource.MICROPHONE) {
    return !policy.canPublishAudio;
  }
  if (track.source === TrackSource.CAMERA) {
    return !policy.canPublishVideo;
  }
  if (
    track.source === TrackSource.SCREEN_SHARE ||
    track.source === TrackSource.SCREEN_SHARE_AUDIO
  ) {
    return !policy.canPublishScreen;
  }
  // 兜底按 TrackType 判断
  if (track.type === TrackType.AUDIO) {
    return !policy.canPublishAudio;
  }
  if (track.type === TrackType.VIDEO) {
    return !policy.canPublishVideo && !policy.canPublishScreen;
  }
  return false;
}

function splitCsvEnv(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.length > 0 ? parts : undefined;
}

export function loadVoiceConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): LiveKitVoiceConfig {
  const tokenTtlRaw = env.LIVEKIT_TOKEN_TTL_SECONDS
    ? Number.parseInt(env.LIVEKIT_TOKEN_TTL_SECONDS, 10)
    : undefined;
  const turnTtlRaw = env.TURN_TTL_SECONDS
    ? Number.parseInt(env.TURN_TTL_SECONDS, 10)
    : undefined;

  return {
    livekitUrl: env.LIVEKIT_URL?.trim() || undefined,
    livekitApiHost: env.LIVEKIT_API_HOST?.trim() || undefined,
    apiKey: env.LIVEKIT_API_KEY?.trim() || undefined,
    apiSecret: env.LIVEKIT_API_SECRET?.trim() || undefined,
    tokenTtlSeconds:
      tokenTtlRaw && Number.isFinite(tokenTtlRaw) ? tokenTtlRaw : 600,
    stunUrls: splitCsvEnv(env.STUN_URLS),
    turnUrls: splitCsvEnv(env.TURN_URLS),
    turnSecret: env.TURN_SECRET?.trim() || undefined,
    turnSecretFile: env.TURN_SECRET_FILE?.trim() || undefined,
    turnTtlSeconds:
      turnTtlRaw && Number.isFinite(turnTtlRaw) ? turnTtlRaw : 600,
  };
}

function isNotFoundLiveKitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number; code?: string | number })?.status;
  const code = (err as { code?: string | number })?.code;
  return (
    status === 404 ||
    code === 'not_found' ||
    /not[\s_-]?found|does not exist|404/i.test(msg)
  );
}

export class LiveKitVoiceService {
  private readonly config: LiveKitVoiceConfig;
  private readonly roomService: RoomServiceClient | null;

  constructor(config: LiveKitVoiceConfig = {}) {
    this.config = config;
    if (this.isEnabled()) {
      const apiHost =
        config.livekitApiHost ?? deriveLiveKitApiHost(config.livekitUrl!);
      this.roomService = new RoomServiceClient(
        apiHost,
        config.apiKey!,
        config.apiSecret!,
      );
    } else {
      this.roomService = null;
    }
  }

  isEnabled(): boolean {
    return Boolean(
      this.config.livekitUrl && this.config.apiKey && this.config.apiSecret,
    );
  }

  private buildIceServers(): IceServerDto[] {
    const rawServers: IceServerDto[] = [];

    if (this.config.stunUrls && this.config.stunUrls.length > 0) {
      rawServers.push({ urls: [...this.config.stunUrls] });
    }

    if (
      this.config.turnUrls &&
      this.config.turnUrls.length > 0 &&
      (this.config.turnSecret || this.config.turnSecretFile)
    ) {
      const turnServer = issueTurnIceServer({
        urls: [...this.config.turnUrls],
        secret: this.config.turnSecret,
        secretFile: this.config.turnSecretFile,
        ttlSeconds: this.config.turnTtlSeconds ?? 600,
        sessionId: crypto.randomUUID(),
        usernamePrefix: 'voice',
      });
      rawServers.push(turnServer);
    }

    if (rawServers.length === 0) return [];
    return validateIceServers(rawServers);
  }

  async issueVoiceToken(params: {
    roomCode: string;
    playerId: string;
    nickname: string;
    policy?: MediaPolicy;
    canPublish?: boolean;
  }): Promise<VoiceTokenResponse> {
    if (!this.isEnabled()) {
      throw new Error('VOICE_NOT_CONFIGURED');
    }

    const policy: MediaPolicy =
      params.policy ??
      createMediaPolicy({
        canPublishAudio: params.canPublish ?? true,
        canPublishVideo: false,
        canPublishScreen: false,
        canSubscribe: true,
        reason: params.canPublish === false ? 'NIGHT_MUTE' : 'OPEN_MIC',
      });

    const ttlSeconds = this.config.tokenTtlSeconds ?? 600;
    const roomName = formatLiveKitRoomName(params.roomCode);
    const canPublishSources = mediaPolicyToPublishSources(policy);
    const canPublish = canPublishSources.length > 0;

    const token = new AccessToken(this.config.apiKey!, this.config.apiSecret!, {
      identity: params.playerId,
      name: params.nickname,
      ttl: ttlSeconds,
    });

    token.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish,
      canPublishSources,
      canSubscribe: policy.canSubscribe,
      canPublishData: false,
    });

    const jwt = await token.toJwt();
    const iceServers = this.buildIceServers();

    return {
      url: this.config.livekitUrl!,
      token: jwt,
      roomName,
      identity: params.playerId,
      expiresAt: Date.now() + ttlSeconds * 1_000,
      canPublish,
      mediaPolicy: policy,
      iceServers,
    };
  }

  /**
   * 服务端按细粒度 MediaPolicy 强制同步房间内所有成员的音视频发布权限，
   * 并在收回发布权时主动对已发布但未静音的违规轨道下发服务端 mutePublishedTrack。
   * 绝不向外抛异常，避免媒体面故障影响游戏控制面。
   */
  async enforceRoomMediaPolicy(
    roomCode: string,
    participantIds: readonly string[],
    policy: MediaPolicy,
  ): Promise<VoicePolicyEnforcementReport> {
    const roomName = formatLiveKitRoomName(roomCode);
    const canPublishSources = mediaPolicyToPublishSources(policy);
    const canPublish = canPublishSources.length > 0;

    if (!this.roomService || participantIds.length === 0) {
      return {
        applied: false,
        roomName,
        canPublish,
        policy,
        results: [],
      };
    }

    const settled = await Promise.all(
      participantIds.map(
        async (participantId): Promise<VoicePolicyParticipantResult> => {
          try {
            const updatedParticipant = await this.roomService!.updateParticipant(
              roomName,
              participantId,
              {
                permission: {
                  canPublish,
                  canPublishSources,
                  canSubscribe: policy.canSubscribe,
                  canPublishData: false,
                },
              },
            );

            // 若当前策略禁用了某类媒体源，同步服务端强制静音其已发布的活动轨道，防客户端滞后漏音
            const mutedTrackSids: string[] = [];
            const tracks = updatedParticipant?.tracks ?? [];
            for (const track of tracks) {
              if (
                track.sid &&
                !track.muted &&
                isTrackDisallowedByPolicy(track, policy)
              ) {
                try {
                  await this.roomService!.mutePublishedTrack(
                    roomName,
                    participantId,
                    track.sid,
                    true,
                  );
                  mutedTrackSids.push(track.sid);
                } catch {
                  // 轨道不存在或已卸载时静默忽略，绝不拖垮游戏控制面
                }
              }
            }

            return {
              participantId,
              status: 'updated',
              mutedTrackSids,
            };
          } catch (err) {
            if (isNotFoundLiveKitError(err)) {
              return {
                participantId,
                status: 'not_in_room',
                detail: err instanceof Error ? err.message : String(err),
              };
            }
            return {
              participantId,
              status: 'error',
              detail: err instanceof Error ? err.message : String(err),
            };
          }
        },
      ),
    );

    return {
      applied: true,
      roomName,
      canPublish,
      policy,
      results: settled,
    };
  }

  /**
   * 兼容快捷入口：按布尔 canPublish 开关语音发布权限。
   */
  async enforceRoomVoicePolicy(
    roomCode: string,
    participantIds: readonly string[],
    canPublish: boolean,
  ): Promise<VoicePolicyEnforcementReport> {
    const policy = createMediaPolicy({
      canPublishAudio: canPublish,
      canPublishVideo: false,
      canPublishScreen: false,
      canSubscribe: true,
      reason: canPublish ? 'OPEN_MIC' : 'NIGHT_MUTE',
    });
    return this.enforceRoomMediaPolicy(roomCode, participantIds, policy);
  }

  /**
   * 可选预建 LiveKit 房间（用于集成测试或房间初始化），异常静默返回 false。
   */
  async ensureRoomExists(roomCode: string): Promise<boolean> {
    if (!this.roomService) return false;
    try {
      await this.roomService.createRoom({
        name: formatLiveKitRoomName(roomCode),
        emptyTimeout: 600,
        maxParticipants: 16,
      });
      return true;
    } catch {
      return false;
    }
  }
}
