/**
 * Express + 同源 WebSocket (/ws) 应用工厂函数。
 *
 * 支持：
 * - 插件化 GamePluginRegistry（默认注册官方三人一夜狼人杀插件，支持额外插件零耦合接入）；
 * - GET /api/health
 * - GET /api/games（自动聚合已注册插件与规划清单）
 * - POST /api/rooms/:roomCode/voice-token（按房间当前 MediaPolicy 签发短 TTL LiveKit JWT）
 * - 同源 WebSocket /ws 与可配置协议级 ping/pong 心跳死链清理
 * - 可选静态前端目录托管（生产与 CI E2E 使用）
 * - start() 支持端口 0 随机分配，close() 彻底释放全部监听、连接与定时器。
 */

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
} from '@online/shared';
import type { ServerTimingConfig } from './config.js';
import type { GamePlugin } from './platform/GamePlugin.js';
import { GamePluginRegistry } from './platform/GamePluginRegistry.js';
import { PlatformRoomManager } from './platform/PlatformRoomManager.js';
import { createDrawGuessPlugin } from './plugins/draw-guess/DrawGuessPlugin.js';
import type { DrawGuessSessionOptions } from './plugins/draw-guess/DrawGuessSession.js';
import { createOneNightWerewolfPlugin } from './plugins/one-night-werewolf/OneNightWerewolfPlugin.js';
import { createSpyfallPlugin } from './plugins/spyfall/SpyfallPlugin.js';
import type { SpyfallSessionOptions } from './plugins/spyfall/SpyfallSession.js';
import {
  LiveKitVoiceService,
  loadVoiceConfigFromEnv,
  type LiveKitVoiceConfig,
} from './voice/LiveKitVoiceService.js';

export const DEFAULT_WS_HEARTBEAT_INTERVAL_MS = 15_000;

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
  readonly voiceConfig?: LiveKitVoiceConfig;
  readonly voiceService?: LiveKitVoiceService;
  /** WS 协议级 ping/pong 心跳间隔（ms）；传 0 关闭心跳。默认 15000ms。 */
  readonly heartbeatIntervalMs?: number;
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
  readonly extraPlugins?: readonly GamePlugin[];
}): GamePluginRegistry {
  const registry = new GamePluginRegistry();
  registry.register(
    createOneNightWerewolfPlugin({
      rng: options?.rng,
      fixedDealProvider: options?.fixedDealProvider,
    }),
  );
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
      extraPlugins: options.extraPlugins,
    });

  const voiceService =
    options.voiceService ??
    new LiveKitVoiceService(options.voiceConfig ?? loadVoiceConfigFromEnv());

  const roomManager = new PlatformRoomManager({
    pluginRegistry,
    timing: options.timing,
    voiceService,
  });

  const app = express();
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
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  const aliveSockets = new WeakMap<WebSocket, boolean>();
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? DEFAULT_WS_HEARTBEAT_INTERVAL_MS;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  wss.on('connection', (ws: WebSocket) => {
    aliveSockets.set(ws, true);

    ws.on('pong', () => {
      aliveSockets.set(ws, true);
    });

    ws.on('message', (data) => {
      aliveSockets.set(ws, true);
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
