/**
 * LiveKit 实时音视频控制面服务（基于 livekit-server-sdk v2）。
 *
 * 职责：
 * 1. 房间名遵循平台通用前缀 `room-${roomCode}`，不绑定特定游戏；
 * 2. 鉴权后按房间当前 `MediaPolicy` 签发 10 分钟短 TTL LiveKit JWT，
 *    同时设置 `canPublish` 与精确 `canPublishSources`（麦克风/摄像头/屏幕共享）；
 * 3. 按房间串行队列保序执行权限策略，自动丢弃过期/已被更新策略取代的旧策略，杜绝并发乱序覆盖；
 * 4. 收回发布权时主动对已发布但未静音的违规轨道下发服务端 `mutePublishedTrack(..., true)`；
 * 5. 提供 `WebhookReceiver` 签名校验，供 `POST /api/voice/livekit-webhook` 在 `participant_joined`
 *    时立即补齐当前阶段禁言策略，根治旧白天令牌跨入夜晚重连的安全缺口；
 * 6. 控制面与媒体面彻底解耦：LiveKit 异常或 `not_found` 绝不中断游戏 WebSocket 状态推进。
 */

import crypto from 'node:crypto';
import {
  AccessToken,
  ParticipantInfo_State,
  RoomServiceClient,
  TrackSource,
  TrackType,
  WebhookReceiver,
  trackSourceToString,
  type WebhookEvent,
} from 'livekit-server-sdk';
import {
  createMediaPolicy,
  type IceServerDto,
  type MediaPolicy,
  type SfuParticipantOverview,
  type VoiceTokenResponse,
  type WebrtcDashboardEvent,
  type WebrtcDashboardEventKind,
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

export interface ParticipantMediaPolicyEntry {
  readonly participantId: string;
  readonly policy: MediaPolicy;
}

export interface VoicePolicyParticipantResult {
  readonly participantId: string;
  readonly status: 'updated' | 'not_in_room' | 'error';
  readonly mutedTrackSids?: readonly string[];
  readonly detail?: string;
}

export interface VoicePolicyEnforcementReport {
  readonly applied: boolean;
  readonly stale?: boolean;
  readonly superseded?: boolean;
  readonly roomName: string;
  readonly canPublish: boolean;
  readonly policy: MediaPolicy;
  readonly results: readonly VoicePolicyParticipantResult[];
}

export interface SfuOverviewSnapshot {
  readonly sfuReachable: boolean;
  readonly sfuRoomsCount: number;
  readonly sfuTotalParticipants: number;
  readonly sfuTotalPublishedTracks: number;
  readonly activeLiveKitRoomNames: ReadonlySet<string>;
  readonly participantsByLiveKitRoom: ReadonlyMap<
    string,
    readonly SfuParticipantOverview[]
  >;
}

export interface VoiceDashboardTelemetry {
  readonly policyEnforcementCount: number;
  readonly webhookBackstopCount: number;
  readonly recentEvents: WebrtcDashboardEvent[];
}

const MAX_DASHBOARD_EVENTS = 60;
const SFU_QUERY_TIMEOUT_MS = 3_000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`SFU query timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function safeTrackSourceLabel(source: TrackSource): string {
  try {
    return trackSourceToString(source);
  } catch {
    return String(source);
  }
}

interface RoomPolicyWatermark {
  readonly updatedAt: number;
  readonly seq: number;
}

export function formatLiveKitRoomName(roomCode: string): string {
  return `room-${roomCode.trim().toLowerCase()}`;
}

export function parseRoomCodeFromLiveKitRoomName(roomName: string): string | null {
  const match = /^room-([a-z0-9]{4})$/i.exec(roomName.trim());
  return match ? match[1]!.toUpperCase() : null;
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
      tokenTtlRaw && Number.isFinite(tokenTtlRaw) ? tokenTtlRaw : 3600,
    stunUrls: splitCsvEnv(env.STUN_URLS),
    turnUrls: splitCsvEnv(env.TURN_URLS),
    turnSecret: env.TURN_SECRET?.trim() || undefined,
    turnSecretFile: env.TURN_SECRET_FILE?.trim() || undefined,
    turnTtlSeconds:
      turnTtlRaw && Number.isFinite(turnTtlRaw) ? turnTtlRaw : 3600,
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
  private readonly webhookReceiver: WebhookReceiver | null;
  private readonly roomPolicyQueues = new Map<string, Promise<unknown>>();
  private readonly roomPolicyWatermarks = new Map<string, RoomPolicyWatermark>();
  private readonly recentEvents: WebrtcDashboardEvent[] = [];
  private policyEnforcementCount = 0;
  private webhookBackstopCount = 0;
  private policySequence = 0;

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
      this.webhookReceiver = new WebhookReceiver(
        config.apiKey!,
        config.apiSecret!,
      );
    } else {
      this.roomService = null;
      this.webhookReceiver = null;
    }
  }

  isEnabled(): boolean {
    return Boolean(
      this.config.livekitUrl && this.config.apiKey && this.config.apiSecret,
    );
  }

  /**
   * 校验 LiveKit Webhook 的 JWT 签名与请求体 SHA-256 摘要。
   */
  async verifyWebhook(
    rawBody: string,
    authHeader: string | undefined,
  ): Promise<WebhookEvent> {
    if (!this.webhookReceiver) {
      throw new Error('VOICE_NOT_CONFIGURED');
    }
    const token = authHeader?.trim().replace(/^Bearer\s+/i, '');
    return this.webhookReceiver.receive(rawBody, token);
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

    this.recordDashboardEvent({
      roomCode: params.roomCode.trim().toUpperCase(),
      kind: 'token_issued',
      summaryZh: `已为「${params.nickname}」签发实时语音令牌（${canPublish ? '允许发言' : '夜晚禁言态'}）`,
      canPublish,
      affectedCount: 1,
    });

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
   * 服务端按细粒度 MediaPolicy 串行保序同步房间内所有成员的音视频发布权限：
   * - 按房间串行排队执行，防止并发调用导致旧策略覆盖新策略；
   * - 执行前校验 updatedAt 与序号，自动丢弃已过期或被更新策略取代的旧策略；
   * - 收回发布权时主动对已发布但未静音的违规轨道下发服务端 mutePublishedTrack；
   * - 绝不向外抛异常，避免媒体面故障影响游戏控制面。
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

    // 乱序过期检查：若已有更新时间戳的策略落盘，立即丢弃旧策略
    const currentWatermark = this.roomPolicyWatermarks.get(roomName);
    if (currentWatermark && policy.updatedAt < currentWatermark.updatedAt) {
      return {
        applied: false,
        stale: true,
        roomName,
        canPublish,
        policy,
        results: [],
      };
    }

    const mySeq = ++this.policySequence;
    this.roomPolicyWatermarks.set(roomName, {
      updatedAt: policy.updatedAt,
      seq: mySeq,
    });

    const participantsCopy = [...participantIds];

    return this.enqueueRoomTask(roomName, async () => {
      // 排队期间若有更新策略到达，跳过已被取代的旧策略，零浪费 RPC 且不倒退权限
      const latest = this.roomPolicyWatermarks.get(roomName);
      if (latest && latest.seq !== mySeq) {
        return {
          applied: false,
          superseded: true,
          roomName,
          canPublish,
          policy,
          results: [],
        };
      }

      const results = await Promise.all(
        participantsCopy.map((pid) =>
          this.applyParticipantPermissionNow(
            roomName,
            pid,
            policy,
            canPublish,
            canPublishSources,
          ),
        ),
      );

      this.policyEnforcementCount += 1;
      const normalizedRoomCode = roomCode.trim().toUpperCase();
      const hasError = results.some((r) => r.status === 'error');
      const updatedCount = results.filter((r) => r.status === 'updated').length;
      this.recordDashboardEvent({
        roomCode: normalizedRoomCode,
        kind: hasError ? 'policy_error' : 'policy_enforced',
        summaryZh: hasError
          ? `房间语音策略同步部分失败（${canPublish ? '恢复开麦' : '夜晚禁言'}，成功 ${updatedCount}/${results.length}）`
          : `已同步房间语音策略：${canPublish ? '恢复允许发言' : '服务端强制禁言'}（生效 ${updatedCount}/${results.length} 人）`,
        canPublish,
        affectedCount: results.length,
      });

      return {
        applied: true,
        roomName,
        canPublish,
        policy,
        results,
      };
    });
  }

  /**
   * 按成员粒度串行保序同步房间内每位参与者的实时音视频权限
   * （支持同一房间内部分成员允许开麦、部分出局亡灵强制 DEAD_SPECTATOR_MUTE 禁言与静轨）。
   */
  async enforceRoomParticipantPolicies(
    roomCode: string,
    entries: readonly ParticipantMediaPolicyEntry[],
  ): Promise<VoicePolicyEnforcementReport> {
    const roomName = formatLiveKitRoomName(roomCode);
    const firstPolicy =
      entries[0]?.policy ??
      createMediaPolicy({ canPublishAudio: true, reason: 'OPEN_MIC' });
    const anyCanPublish = entries.some(
      (e) => mediaPolicyToPublishSources(e.policy).length > 0,
    );

    if (!this.roomService || entries.length === 0) {
      return {
        applied: false,
        roomName,
        canPublish: anyCanPublish,
        policy: firstPolicy,
        results: [],
      };
    }

    const batchUpdatedAt = entries.reduce(
      (max, entry) => Math.max(max, entry.policy.updatedAt),
      0,
    );
    const currentWatermark = this.roomPolicyWatermarks.get(roomName);
    if (currentWatermark && batchUpdatedAt < currentWatermark.updatedAt) {
      return {
        applied: false,
        stale: true,
        roomName,
        canPublish: anyCanPublish,
        policy: firstPolicy,
        results: [],
      };
    }

    const mySeq = ++this.policySequence;
    this.roomPolicyWatermarks.set(roomName, {
      updatedAt: batchUpdatedAt,
      seq: mySeq,
    });

    const entriesCopy = entries.map((e) => ({
      participantId: e.participantId,
      policy: { ...e.policy },
    }));

    return this.enqueueRoomTask(roomName, async () => {
      const latest = this.roomPolicyWatermarks.get(roomName);
      if (latest && latest.seq !== mySeq) {
        return {
          applied: false,
          superseded: true,
          roomName,
          canPublish: anyCanPublish,
          policy: firstPolicy,
          results: [],
        };
      }

      const results = await Promise.all(
        entriesCopy.map((entry) => {
          const sources = mediaPolicyToPublishSources(entry.policy);
          return this.applyParticipantPermissionNow(
            roomName,
            entry.participantId,
            entry.policy,
            sources.length > 0,
            sources,
          );
        }),
      );

      this.policyEnforcementCount += 1;
      const normalizedRoomCode = roomCode.trim().toUpperCase();
      const hasError = results.some((r) => r.status === 'error');
      const allowedCount = entriesCopy.filter(
        (e) => mediaPolicyToPublishSources(e.policy).length > 0,
      ).length;
      const mutedCount = entriesCopy.length - allowedCount;
      this.recordDashboardEvent({
        roomCode: normalizedRoomCode,
        kind: hasError ? 'policy_error' : 'policy_enforced',
        summaryZh:
          mutedCount === 0
            ? `已同步房间语音策略：全员允许发言（${allowedCount} 人）`
            : allowedCount === 0
              ? `已同步房间语音策略：服务端全员禁言（${mutedCount} 人）`
              : `已按成员同步语音策略：存活开麦 ${allowedCount} 人，出局禁言 ${mutedCount} 人`,
        canPublish: anyCanPublish,
        affectedCount: results.length,
      });

      return {
        applied: true,
        roomName,
        canPublish: anyCanPublish,
        policy: firstPolicy,
        results,
      };
    });
  }

  /**
   * 针对单个参与者补齐实时音视频权限（供 LiveKit participant_joined Webhook 调用）。
   * 复用同一房间串行队列，避免与全房阶段切换竞态。
   */
  async enforceParticipantMediaPolicy(
    roomCode: string,
    participantId: string,
    policy: MediaPolicy,
    options?: { readonly source?: 'webhook' | 'manual' },
  ): Promise<VoicePolicyEnforcementReport> {
    const roomName = formatLiveKitRoomName(roomCode);
    const canPublishSources = mediaPolicyToPublishSources(policy);
    const canPublish = canPublishSources.length > 0;

    if (!this.roomService) {
      return {
        applied: false,
        roomName,
        canPublish,
        policy,
        results: [],
      };
    }

    return this.enqueueRoomTask(roomName, async () => {
      const latest = this.roomPolicyWatermarks.get(roomName);
      if (latest && policy.updatedAt < latest.updatedAt) {
        return {
          applied: false,
          stale: true,
          roomName,
          canPublish,
          policy,
          results: [],
        };
      }

      const result = await this.applyParticipantPermissionNow(
        roomName,
        participantId,
        policy,
        canPublish,
        canPublishSources,
      );

      const normalizedRoomCode = roomCode.trim().toUpperCase();
      if (options?.source === 'webhook') {
        this.webhookBackstopCount += 1;
        this.recordDashboardEvent({
          roomCode: normalizedRoomCode,
          kind: result.status === 'error' ? 'policy_error' : 'webhook_backstop',
          summaryZh: `Webhook 补齐入房语音权限（${canPublish ? '允许发言' : '夜晚禁言'}）`,
          canPublish,
          affectedCount: 1,
        });
      } else {
        this.policyEnforcementCount += 1;
        this.recordDashboardEvent({
          roomCode: normalizedRoomCode,
          kind: result.status === 'error' ? 'policy_error' : 'policy_enforced',
          summaryZh: `单人语音权限已同步（${canPublish ? '允许发言' : '夜晚禁言'}）`,
          canPublish,
          affectedCount: 1,
        });
      }

      return {
        applied: true,
        roomName,
        canPublish,
        policy,
        results: [result],
      };
    });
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

  /**
   * 获取服务端内存环形事件日志与策略执行统计（绝不含任何密钥或令牌）。
   */
  getDashboardTelemetry(): VoiceDashboardTelemetry {
    return {
      policyEnforcementCount: this.policyEnforcementCount,
      webhookBackstopCount: this.webhookBackstopCount,
      recentEvents: [...this.recentEvents],
    };
  }

  /**
   * 实时采集 LiveKit SFU 全局活跃房间、参与者与已发布音轨状态。
   * 单次 RPC 带 3 秒超时与完整异常兜底，绝不抛异常影响游戏主服务。
   */
  async collectSfuOverview(): Promise<SfuOverviewSnapshot> {
    const emptySnapshot: SfuOverviewSnapshot = {
      sfuReachable: false,
      sfuRoomsCount: 0,
      sfuTotalParticipants: 0,
      sfuTotalPublishedTracks: 0,
      activeLiveKitRoomNames: new Set<string>(),
      participantsByLiveKitRoom: new Map<string, readonly SfuParticipantOverview[]>(),
    };

    if (!this.roomService) {
      return emptySnapshot;
    }

    try {
      const rooms = await withTimeout(
        this.roomService.listRooms(),
        SFU_QUERY_TIMEOUT_MS,
      );

      const activeLiveKitRoomNames = new Set<string>();
      const participantsByLiveKitRoom = new Map<
        string,
        readonly SfuParticipantOverview[]
      >();
      let sfuTotalParticipants = 0;
      let sfuTotalPublishedTracks = 0;

      const participantResults = await Promise.allSettled(
        rooms.map(async (room) => {
          const list = await withTimeout(
            this.roomService!.listParticipants(room.name),
            SFU_QUERY_TIMEOUT_MS,
          );
          return { roomName: room.name, participants: list };
        }),
      );

      for (const room of rooms) {
        activeLiveKitRoomNames.add(room.name);
      }

      for (const settled of participantResults) {
        if (settled.status !== 'fulfilled') continue;
        const { roomName, participants } = settled.value;
        const mapped: SfuParticipantOverview[] = participants.map((p) => {
          const tracks = p.tracks ?? [];
          let activeAudioTracks = 0;
          let mutedAudioTracks = 0;
          for (const t of tracks) {
            if (t.type === TrackType.AUDIO) {
              if (t.muted) mutedAudioTracks += 1;
              else activeAudioTracks += 1;
            }
          }
          sfuTotalPublishedTracks += tracks.length;

          const rawJoined = Number(p.joinedAt ?? 0);
          const joinedAt =
            Number.isFinite(rawJoined) && rawJoined > 0
              ? rawJoined > 1_000_000_000_000
                ? Math.trunc(rawJoined)
                : Math.trunc(rawJoined * 1_000)
              : 0;

          const stateLabel =
            ParticipantInfo_State[p.state] ?? String(p.state ?? 'UNKNOWN');
          const isConnected =
            p.state === ParticipantInfo_State.ACTIVE ||
            p.state === ParticipantInfo_State.JOINED;

          return {
            identity: p.identity,
            nickname: p.name || p.identity,
            isConnected,
            state: stateLabel,
            canPublish: Boolean(p.permission?.canPublish),
            canPublishSources: (p.permission?.canPublishSources ?? []).map(
              safeTrackSourceLabel,
            ),
            trackCount: tracks.length,
            activeAudioTracks,
            mutedAudioTracks,
            joinedAt,
          };
        });

        sfuTotalParticipants += mapped.length;
        participantsByLiveKitRoom.set(roomName, mapped);
      }

      return {
        sfuReachable: true,
        sfuRoomsCount: rooms.length,
        sfuTotalParticipants,
        sfuTotalPublishedTracks,
        activeLiveKitRoomNames,
        participantsByLiveKitRoom,
      };
    } catch {
      return emptySnapshot;
    }
  }

  /**
   * 房间销毁时清理内存中的策略水位线与串行任务队列引用，防止长期运行内存泄漏。
   */
  clearRoomState(roomCode: string): void {
    const roomName = formatLiveKitRoomName(roomCode);
    this.roomPolicyWatermarks.delete(roomName);
    this.roomPolicyQueues.delete(roomName);
  }

  private recordDashboardEvent(input: {
    readonly roomCode: string;
    readonly kind: WebrtcDashboardEventKind;
    readonly summaryZh: string;
    readonly canPublish: boolean;
    readonly affectedCount: number;
  }): void {
    this.recentEvents.unshift({
      id: crypto.randomUUID(),
      at: Date.now(),
      roomCode: input.roomCode,
      kind: input.kind,
      summaryZh: input.summaryZh,
      canPublish: input.canPublish,
      affectedCount: input.affectedCount,
    });
    if (this.recentEvents.length > MAX_DASHBOARD_EVENTS) {
      this.recentEvents.length = MAX_DASHBOARD_EVENTS;
    }
  }

  private enqueueRoomTask<T>(roomName: string, task: () => Promise<T>): Promise<T> {
    const previous = this.roomPolicyQueues.get(roomName) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.finally(() => {
      if (this.roomPolicyQueues.get(roomName) === tail) {
        this.roomPolicyQueues.delete(roomName);
      }
    });
    this.roomPolicyQueues.set(roomName, tail);
    return run;
  }

  private async applyParticipantPermissionNow(
    roomName: string,
    participantId: string,
    policy: MediaPolicy,
    canPublish: boolean,
    canPublishSources: TrackSource[],
  ): Promise<VoicePolicyParticipantResult> {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const updatedParticipant = await withTimeout(
          this.roomService!.updateParticipant(roomName, participantId, {
            permission: {
              canPublish,
              canPublishSources,
              canSubscribe: policy.canSubscribe,
              canPublishData: false,
            },
          }),
          SFU_QUERY_TIMEOUT_MS,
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
              await withTimeout(
                this.roomService!.mutePublishedTrack(
                  roomName,
                  participantId,
                  track.sid,
                  true,
                ),
                SFU_QUERY_TIMEOUT_MS,
              );
              mutedTrackSids.push(track.sid);
            } catch {
              // 轨道不存在、超时或已卸载时静默忽略，绝不拖垮游戏控制面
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
        lastErr = err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
        }
      }
    }
    return {
      participantId,
      status: 'error',
      detail: lastErr instanceof Error ? lastErr.message : String(lastErr),
    };
  }
}
