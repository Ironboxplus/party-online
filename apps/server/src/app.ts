/**
 * Express + 同源 WebSocket (/ws) 应用工厂函数。
 *
 * 支持：
 * - 插件化 GamePluginRegistry（默认注册官方三款插件，支持额外插件零耦合接入）；
 * - GET /api/health
 * - GET /api/games（自动聚合已注册插件与规划清单）
 * - POST /api/rooms/:roomCode/voice-token（按房间当前 MediaPolicy 签发短 TTL LiveKit JWT）
 * - POST /api/voice/livekit-webhook（使用 WebhookReceiver 验签并在 participant_joined 时立即补齐夜晚禁言）
 * - 同源 WebSocket /ws：64 KiB maxPayload 上限、单连接令牌桶限频（防 DoS）与可配置协议级 ping/pong 心跳死链清理
 * - 可选静态前端目录托管（生产与 CI E2E 使用）
 * - start() 支持端口 0 随机分配，close() 彻底释放全部监听、连接与定时器。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import express from 'express';
import WebSocket, { WebSocketServer } from 'ws';
import {
  ERROR_MESSAGES,
  voiceTokenRequestSchema,
  type RoleId,
  type WebrtcDashboardOverview,
  type WebrtcDashboardRoom,
} from '@online/shared';
import { createDefaultBotManager, type BotManager } from './bots/index.js';
import type { ServerTimingConfig } from './config.js';
import type { GamePlugin } from './platform/GamePlugin.js';
import { GamePluginRegistry } from './platform/GamePluginRegistry.js';
import { PlatformRoomManager } from './platform/PlatformRoomManager.js';
import { createAvalonPlugin } from './plugins/avalon/AvalonPlugin.js';
import type { AvalonSessionOptions } from './plugins/avalon/AvalonSession.js';
import { createBubbleBattlePlugin } from './plugins/bubble-battle/BubbleBattlePlugin.js';
import type { BubbleBattleSessionOptions } from './plugins/bubble-battle/BubbleBattleSession.js';
import { createClassicWerewolfPlugin } from './plugins/classic-werewolf/ClassicWerewolfPlugin.js';
import type { ClassicWerewolfSessionOptions } from './plugins/classic-werewolf/ClassicWerewolfSession.js';
import { createDrawGuessPlugin } from './plugins/draw-guess/DrawGuessPlugin.js';
import type { DrawGuessSessionOptions } from './plugins/draw-guess/DrawGuessSession.js';
import { createMegaMinesweeperPlugin } from './plugins/mega-minesweeper/MegaMinesweeperPlugin.js';
import type { MegaMinesweeperSessionOptions } from './plugins/mega-minesweeper/MegaMinesweeperSession.js';
import { createOneNightWerewolfPlugin } from './plugins/one-night-werewolf/OneNightWerewolfPlugin.js';
import { createSpyfallPlugin } from './plugins/spyfall/SpyfallPlugin.js';
import type { SpyfallSessionOptions } from './plugins/spyfall/SpyfallSession.js';
import {
  LiveKitVoiceService,
  loadVoiceConfigFromEnv,
  parseRoomCodeFromLiveKitRoomName,
  type LiveKitVoiceConfig,
} from './voice/LiveKitVoiceService.js';

export const DEFAULT_WS_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_WS_MAX_PAYLOAD_BYTES = 64 * 1024;
export const DEFAULT_DASHBOARD_SSE_INTERVAL_MS = 1_500;
export const DEFAULT_WS_RATE_LIMIT = {
  refillPerSecond: 40,
  burst: 80,
} as const;

export interface WsRateLimitConfig {
  readonly refillPerSecond: number;
  readonly burst: number;
}

export interface AppServerOptions {
  readonly port?: number;
  readonly host?: string;
  readonly timing?: Partial<ServerTimingConfig>;
  readonly pluginRegistry?: GamePluginRegistry;
  /** 便捷扩展：在默认插件基础上额外注册自定义游戏插件。 */
  readonly extraPlugins?: readonly GamePlugin[];
  /** 兼容测试注入：传递给默认内置插件的确定性钩子或短时长配置。 */
  readonly rng?: () => number;
  readonly fixedDealProvider?: () => readonly RoleId[] | undefined;
  readonly spyfallOptions?: SpyfallSessionOptions;
  readonly drawGuessOptions?: DrawGuessSessionOptions;
  readonly classicWerewolfOptions?: ClassicWerewolfSessionOptions;
  readonly avalonOptions?: AvalonSessionOptions;
  readonly bubbleBattleOptions?: BubbleBattleSessionOptions;
  readonly megaMinesweeperOptions?: MegaMinesweeperSessionOptions;
  readonly voiceConfig?: LiveKitVoiceConfig;
  readonly voiceService?: LiveKitVoiceService;
  readonly botManager?: BotManager;
  /** WS 协议级 ping/pong 心跳间隔（ms）；传 0 关闭心跳。默认 15000ms。 */
  readonly heartbeatIntervalMs?: number;
  /** 单条 WS 消息字节上限，默认 64 KiB（防超大帧 DoS）。 */
  readonly maxWsPayloadBytes?: number;
  /** 单连接 WS 令牌桶限频配置（默认每秒 40 令牌、突发上限 80；传 false 关闭）。 */
  readonly wsRateLimit?: WsRateLimitConfig | false;
  /** 平台同时允许的活跃房间上限，默认 500。 */
  readonly maxRooms?: number;
  /** 可选 WebRTC 全局监控面板访问口令（默认读 process.env.DASHBOARD_TOKEN）。 */
  readonly dashboardToken?: string;
  /** SSE /api/webrtc/stream 推送周期（ms），默认 1500ms。 */
  readonly dashboardSseIntervalMs?: number;
  readonly staticWebDir?: string;
}

export interface StartedAppServerInfo {
  readonly host: string;
  readonly port: number;
  readonly baseUrl: string;
  readonly wsUrl: string;
}

export interface AppServerInstance {
  readonly app: express.Express;
  readonly httpServer: http.Server;
  readonly wss: WebSocketServer;
  readonly pluginRegistry: GamePluginRegistry;
  readonly roomManager: PlatformRoomManager;
  readonly voiceService: LiveKitVoiceService;
  start(): Promise<StartedAppServerInfo>;
  close(): Promise<void>;
}

export function createDefaultPluginRegistry(options?: {
  readonly rng?: () => number;
  readonly fixedDealProvider?: () => readonly RoleId[] | undefined;
  readonly spyfallOptions?: SpyfallSessionOptions;
  readonly drawGuessOptions?: DrawGuessSessionOptions;
  readonly classicWerewolfOptions?: ClassicWerewolfSessionOptions;
  readonly avalonOptions?: AvalonSessionOptions;
  readonly bubbleBattleOptions?: BubbleBattleSessionOptions;
  readonly megaMinesweeperOptions?: MegaMinesweeperSessionOptions;
  readonly extraPlugins?: readonly GamePlugin[];
}): GamePluginRegistry {
  const registry = new GamePluginRegistry();
  registry.register(
    createOneNightWerewolfPlugin({
      rng: options?.rng,
      fixedDealProvider: options?.fixedDealProvider,
    }),
  );
  registry.register(createClassicWerewolfPlugin(options?.classicWerewolfOptions));
  registry.register(createAvalonPlugin(options?.avalonOptions));
  registry.register(createBubbleBattlePlugin(options?.bubbleBattleOptions));
  registry.register(createMegaMinesweeperPlugin(options?.megaMinesweeperOptions));
  registry.register(createSpyfallPlugin(options?.spyfallOptions));
  registry.register(createDrawGuessPlugin(options?.drawGuessOptions));
  if (options?.extraPlugins) {
    for (const plugin of options.extraPlugins) {
      registry.register(plugin, { replace: true });
    }
  }
  return registry;
}

export function createAppServer(
  options: AppServerOptions = {},
): AppServerInstance {
  const pluginRegistry =
    options.pluginRegistry ??
    createDefaultPluginRegistry({
      rng: options.rng,
      fixedDealProvider: options.fixedDealProvider,
      spyfallOptions: options.spyfallOptions,
      drawGuessOptions: options.drawGuessOptions,
      classicWerewolfOptions: options.classicWerewolfOptions,
      avalonOptions: options.avalonOptions,
      bubbleBattleOptions: options.bubbleBattleOptions,
      megaMinesweeperOptions: options.megaMinesweeperOptions,
      extraPlugins: options.extraPlugins,
    });

  const voiceService =
    options.voiceService ??
    new LiveKitVoiceService(options.voiceConfig ?? loadVoiceConfigFromEnv());

  const botManager = options.botManager ?? createDefaultBotManager();

  const roomManager = new PlatformRoomManager({
    pluginRegistry,
    timing: options.timing,
    voiceService,
    botManager,
    maxRooms: options.maxRooms,
  });

  const serverCreatedAt = Date.now();
  const dashboardToken =
    options.dashboardToken !== undefined
      ? options.dashboardToken.trim() || undefined
      : process.env.DASHBOARD_TOKEN?.trim() || undefined;
  const dashboardSseIntervalMs = Math.max(
    100,
    options.dashboardSseIntervalMs ?? DEFAULT_DASHBOARD_SSE_INTERVAL_MS,
  );

  interface ActiveSseClient {
    readonly res: express.Response;
    readonly timer: ReturnType<typeof setInterval>;
    closed: boolean;
  }
  const activeSseClients = new Set<ActiveSseClient>();

  function constantTimeSecretEqual(expected: string, actual: string): boolean {
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(actual, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function isDashboardAuthorized(req: express.Request): boolean {
    if (!dashboardToken) return true;
    const authHeader = req.header('authorization')?.trim() ?? '';
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const queryToken =
      typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const candidate = bearerMatch ? bearerMatch[1]!.trim() : queryToken;
    if (!candidate) return false;
    return constantTimeSecretEqual(dashboardToken, candidate);
  }

  async function buildWebrtcDashboardOverview(): Promise<WebrtcDashboardOverview> {
    const roomSummaries = roomManager.getDashboardRoomSummaries();
    const sfu = await voiceService.collectSfuOverview();
    const telemetry = voiceService.getDashboardTelemetry();

    const rooms: WebrtcDashboardRoom[] = roomSummaries.map((summary) => {
      const sfuParticipants = [
        ...(sfu.participantsByLiveKitRoom.get(summary.livekitRoomName) ?? []),
      ];
      return {
        roomCode: summary.roomCode,
        gameId: summary.gameId,
        gameNameZh: summary.gameNameZh,
        phase: summary.phase,
        memberCount: summary.memberCount,
        connectedMemberCount: summary.connectedMemberCount,
        mediaPolicy: summary.mediaPolicy,
        livekitRoomName: summary.livekitRoomName,
        sfuActive:
          sfu.activeLiveKitRoomNames.has(summary.livekitRoomName) ||
          sfuParticipants.length > 0,
        members: summary.members,
        sfuParticipants,
      };
    });

    const totalConnectedPlayers = rooms.reduce(
      (sum, room) => sum + room.connectedMemberCount,
      0,
    );

    return {
      timestamp: Date.now(),
      serverUptimeSec: Math.max(
        0,
        Math.floor((Date.now() - serverCreatedAt) / 1_000),
      ),
      voiceEnabled: voiceService.isEnabled(),
      authRequired: Boolean(dashboardToken),
      activeGameRooms: rooms.length,
      totalConnectedPlayers,
      sfuReachable: sfu.sfuReachable,
      sfuRoomsCount: sfu.sfuRoomsCount,
      sfuTotalParticipants: sfu.sfuTotalParticipants,
      sfuTotalPublishedTracks: sfu.sfuTotalPublishedTracks,
      webhookBackstopCount: telemetry.webhookBackstopCount,
      policyEnforcementCount: telemetry.policyEnforcementCount,
      rooms,
      recentEvents: telemetry.recentEvents,
    };
  }

  const app = express();

  // LiveKit Webhook 端点必须保留原始 raw body 以校验 JWT + SHA-256 签名，故挂载于 express.json() 之前
  app.post(
    '/api/voice/livekit-webhook',
    express.raw({
      type: ['application/webhook+json', 'application/json', 'text/plain'],
      limit: '64kb',
    }),
    async (req, res) => {
      if (!voiceService.isEnabled()) {
        res.status(503).json({
          code: 'VOICE_NOT_CONFIGURED',
          messageZh: ERROR_MESSAGES.VOICE_NOT_CONFIGURED,
        });
        return;
      }

      const rawBody = Buffer.isBuffer(req.body)
        ? req.body.toString('utf8')
        : typeof req.body === 'string'
          ? req.body
          : '';
      const authHeader =
        req.header('authorization') ?? req.header('authorize') ?? undefined;

      let event;
      try {
        event = await voiceService.verifyWebhook(rawBody, authHeader);
      } catch {
        res.status(401).json({
          code: 'UNAUTHORIZED',
          messageZh: ERROR_MESSAGES.UNAUTHORIZED,
        });
        return;
      }

      let enforced = false;
      if (event.event === 'participant_joined' || event.event === 'track_published') {
        const roomName = event.room?.name ?? '';
        const participantId = event.participant?.identity ?? '';
        const roomCode = parseRoomCodeFromLiveKitRoomName(roomName);
        if (roomCode && participantId) {
          const target = roomManager.getRoomMediaPolicyForParticipant(
            roomCode,
            participantId,
          );
          if (target) {
            await voiceService.enforceParticipantMediaPolicy(
              target.roomCode,
              participantId,
              target.mediaPolicy,
              { source: 'webhook' },
            );
            enforced = true;
          }
        }
      }

      res.status(200).json({ ok: true, event: event.event, enforced });
    },
  );

  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'online-game-platform',
      voiceEnabled: voiceService.isEnabled(),
      registeredPlugins: pluginRegistry.listPlugins().map((p) => p.meta.id),
      activeRooms: roomManager.getRoomCount(),
      timestamp: Date.now(),
    });
  });

  app.get('/api/games', (_req, res) => {
    res.json({
      games: pluginRegistry.listCatalog(),
    });
  });

  // WebRTC 全局实时监控总览（REST 快照）
  app.get('/api/webrtc/overview', async (req, res) => {
    if (!isDashboardAuthorized(req)) {
      res.status(401).json({
        code: 'UNAUTHORIZED',
        messageZh: ERROR_MESSAGES.UNAUTHORIZED,
        authRequired: true,
      });
      return;
    }

    const overview = await buildWebrtcDashboardOverview();
    res.json(overview);
  });

  // WebRTC 全局实时监控推送流（标准 SSE，建链即推首帧，随后每 1500ms 刷新）
  app.get('/api/webrtc/stream', async (req, res) => {
    if (!isDashboardAuthorized(req)) {
      res.status(401).json({
        code: 'UNAUTHORIZED',
        messageZh: ERROR_MESSAGES.UNAUTHORIZED,
        authRequired: true,
      });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let inFlight = false;
    const writeOverview = async (clientRef: ActiveSseClient) => {
      if (clientRef.closed || inFlight || res.writableEnded) return;
      inFlight = true;
      try {
        const overview = await buildWebrtcDashboardOverview();
        if (!clientRef.closed && !res.writableEnded) {
          res.write(`event: overview\ndata: ${JSON.stringify(overview)}\n\n`);
        }
      } catch {
        // 监控推流异常隔离，绝不中断主服务
      } finally {
        inFlight = false;
      }
    };

    const clientRef: ActiveSseClient = {
      res,
      closed: false,
      timer: setInterval(() => {
        void writeOverview(clientRef);
      }, dashboardSseIntervalMs),
    };
    clientRef.timer.unref();
    activeSseClients.add(clientRef);

    const cleanup = () => {
      if (clientRef.closed) return;
      clientRef.closed = true;
      clearInterval(clientRef.timer);
      activeSseClients.delete(clientRef);
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    // 建立连接立即推送首帧
    await writeOverview(clientRef);
  });

  app.post('/api/rooms/:roomCode/voice-token', async (req, res) => {
    const parsed = voiceTokenRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'INVALID_MESSAGE',
        messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
      });
      return;
    }

    const auth = roomManager.verifyMemberCredential(
      req.params.roomCode ?? '',
      parsed.data.playerId,
      parsed.data.recoveryToken,
    );

    if (!auth.ok) {
      res.status(auth.status).json({
        code: auth.code,
        messageZh: auth.messageZh,
      });
      return;
    }

    if (!voiceService.isEnabled()) {
      res.status(503).json({
        code: 'VOICE_NOT_CONFIGURED',
        messageZh: ERROR_MESSAGES.VOICE_NOT_CONFIGURED,
      });
      return;
    }

    try {
      const payload = await voiceService.issueVoiceToken({
        roomCode: auth.roomCode,
        playerId: auth.playerId,
        nickname: auth.nickname,
        policy: auth.mediaPolicy,
      });
      res.json(payload);
    } catch {
      res.status(500).json({
        code: 'VOICE_TOKEN_FAILED',
        messageZh: ERROR_MESSAGES.VOICE_TOKEN_FAILED,
      });
    }
  });

  // 可选静态前端目录托管（当 apps/web 构建产物存在时自动生效）
  if (options.staticWebDir && fs.existsSync(options.staticWebDir)) {
    const resolvedDir = path.resolve(options.staticWebDir);
    const indexHtml = path.join(resolvedDir, 'index.html');
    app.use(express.static(resolvedDir));
    if (fs.existsSync(indexHtml)) {
      app.get(/^\/(?!api\/|ws(?:\/|$)).*/, (_req, res) => {
        res.sendFile(indexHtml);
      });
    }
  }

  // JSON 解析错误兜底：绝不暴露英文内部堆栈
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (err instanceof SyntaxError) {
        res.status(400).json({
          code: 'INVALID_MESSAGE',
          messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
        });
        return;
      }
      next(err);
    },
  );

  const httpServer = http.createServer(app);
  const maxPayload =
    options.maxWsPayloadBytes ?? DEFAULT_WS_MAX_PAYLOAD_BYTES;
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload,
  });

  const rateLimitCfg =
    options.wsRateLimit === false
      ? null
      : (options.wsRateLimit ?? DEFAULT_WS_RATE_LIMIT);
  const aliveSockets = new WeakMap<WebSocket, boolean>();
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? DEFAULT_WS_HEARTBEAT_INTERVAL_MS;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  wss.on('connection', (ws: WebSocket) => {
    aliveSockets.set(ws, true);
    let bucketTokens = rateLimitCfg ? rateLimitCfg.burst : Number.POSITIVE_INFINITY;
    let bucketLastRefill = Date.now();

    ws.on('pong', () => {
      aliveSockets.set(ws, true);
    });

    ws.on('message', (data) => {
      aliveSockets.set(ws, true);

      if (rateLimitCfg) {
        const now = Date.now();
        const elapsedSec = Math.max(0, (now - bucketLastRefill) / 1_000);
        bucketTokens = Math.min(
          rateLimitCfg.burst,
          bucketTokens + elapsedSec * rateLimitCfg.refillPerSecond,
        );
        bucketLastRefill = now;

        if (bucketTokens < 1) {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(
                JSON.stringify({
                  event: 'command_error',
                  code: 'RATE_LIMITED',
                  messageZh: ERROR_MESSAGES.RATE_LIMITED,
                }),
              );
            } catch {
              // ignore send errors
            }
          }
          try {
            ws.close(1008, 'RATE_LIMITED');
          } catch {
            // ignore close errors
          }
          return;
        }
        bucketTokens -= 1;
      }

      const raw =
        typeof data === 'string'
          ? data
          : Buffer.isBuffer(data)
            ? data.toString('utf8')
            : Array.isArray(data)
              ? Buffer.concat(data).toString('utf8')
              : Buffer.from(data).toString('utf8');
      roomManager.handleRawMessage(ws, raw);
    });

    ws.on('close', () => {
      roomManager.handleDisconnect(ws);
    });

    ws.on('error', () => {
      roomManager.handleDisconnect(ws);
    });
  });

  if (heartbeatIntervalMs > 0) {
    heartbeatTimer = setInterval(() => {
      for (const client of wss.clients) {
        if (aliveSockets.get(client) === false) {
          try {
            client.terminate();
          } catch {
            // ignore terminate errors
          }
          continue;
        }
        aliveSockets.set(client, false);
        try {
          if (client.readyState === WebSocket.OPEN) {
            client.ping();
          }
        } catch {
          // ignore ping errors on closing sockets
        }
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref();
  }

  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 0;

  let started = false;
  let closed = false;

  return {
    app,
    httpServer,
    wss,
    pluginRegistry,
    roomManager,
    voiceService,
    async start(): Promise<StartedAppServerInfo> {
      if (started) {
        const addr = httpServer.address() as AddressInfo;
        return {
          host,
          port: addr.port,
          baseUrl: `http://${host}:${addr.port}`,
          wsUrl: `ws://${host}:${addr.port}/ws`,
        };
      }
      await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(requestedPort, host, () => {
          httpServer.off('error', reject);
          started = true;
          resolve();
        });
      });
      const addr = httpServer.address() as AddressInfo;
      return {
        host,
        port: addr.port,
        baseUrl: `http://${host}:${addr.port}`,
        wsUrl: `ws://${host}:${addr.port}/ws`,
      };
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;

      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }

      // 主动关闭所有活跃 SSE 监控推送连接，确保 server.close() 零悬挂句柄
      for (const sseClient of activeSseClients) {
        sseClient.closed = true;
        clearInterval(sseClient.timer);
        try {
          if (!sseClient.res.writableEnded) {
            sseClient.res.end();
          }
        } catch {
          // ignore
        }
      }
      activeSseClients.clear();

      roomManager.close();

      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }

      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });

      if (started) {
        await new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        });
      }
    },
  };
}
