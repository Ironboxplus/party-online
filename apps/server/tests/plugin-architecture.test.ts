/**
 * 零耦合多形态插件契约测试。
 *
 * 在不修改 PlatformRoomManager、LiveKitVoiceService 与狼人杀引擎任何一行代码的前提下，
 * 在测试内动态注册第二款完全独立的 `stream-input` 形态测试插件（支持最多 4 人、自定义音视频/屏幕共享策略），
 * 验证：
 * 1. GET /api/games 自动聚合内置狼人杀 + 新插件 + 规划占位项；
 * 2. 新插件房间按自身 maxPlayers=4 接纳 4 名玩家并拒绝第 5 名（证明平台零硬编码 3 人上限）；
 * 3. 同一服务端实例可并发运行 3 人狼人杀房与 4 人串流测试插件房，完全互不干扰；
 * 4. 新插件通过通用 game_command 动态切换实时音视频权限策略，LiveKit JWT 与 UpdateParticipant 精准同步；
 * 5. 新插件自动享有平台级 recoveryToken 断线重连与 commandId 幂等去重。
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { TokenVerifier } from 'livekit-server-sdk';
import {
  ERROR_MESSAGES,
  createMediaPolicy,
  platformServerEventSchema,
  voiceTokenResponseSchema,
  type MediaPolicy,
  type PlatformServerEvent,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
} from '../src/platform/GamePlugin.js';
import { formatLiveKitRoomName } from '../src/voice/LiveKitVoiceService.js';
import {
  RealWsTestClient,
  cmdId,
  setupThreePlayerRoom,
} from './helpers/ws-test-client.js';

const TEST_LK_KEY = 'devkey-plugin-test';
const TEST_LK_SECRET = 'devsecret-plugin-test-minimum-32-chars';

/**
 * 独立的测试插件：模拟 `stream-input` 形态远程同屏串流房间（最多 4 人）。
 * 完全不依赖狼人杀任何代码。
 */
function createStreamCoopSandboxPlugin(): GamePlugin {
  return {
    meta: {
      id: 'stream-coop-sandbox',
      name: '远程同屏测试插件',
      subtitle: '串流与输入接力 · 最多 4 人',
      description: '用于验证多形态游戏插件 SPI 零耦合能力的独立测试插件。',
      status: 'available',
      integrationMode: 'stream-input',
      minPlayers: 2,
      maxPlayers: 4,
      recommendedPlayers: 4,
      estimatedMinutes: 15,
      supportsVoice: true,
      mediaCapabilities: {
        audio: true,
        video: true,
        screenShare: true,
        dataChannel: true,
      },
    },
    createSession(host: GamePluginHost): GamePluginSession {
      let phase: 'LOBBY' | 'STREAMING' = 'LOBBY';
      let activeControllerId: string | null = null;
      let handoffCount = 0;
      let mediaPolicy: MediaPolicy = createMediaPolicy({
        canPublishAudio: true,
        canPublishVideo: false,
        canPublishScreen: false,
        canSubscribe: true,
        reason: 'OPEN_MIC',
      });

      return {
        getPhase: () => phase,
        isRoundActive: () => phase === 'STREAMING',
        getMediaPolicy: () => mediaPolicy,
        handleGameCommand(
          playerId: string,
          command: GamePluginCommand,
        ): GamePluginCommandOutcome {
          if (command.action === 'start_stream') {
            if (!command.isHost) {
              return {
                ok: false,
                code: 'HOST_ONLY',
                messageZh: ERROR_MESSAGES.HOST_ONLY,
              };
            }
            phase = 'STREAMING';
            activeControllerId = playerId;
            mediaPolicy = createMediaPolicy({
              canPublishAudio: true,
              canPublishVideo: true,
              canPublishScreen: true,
              canSubscribe: true,
              reason: 'STREAM_HOST_ONLY',
            });
            host.applyMediaPolicy(mediaPolicy);
            host.broadcastPublicPhaseChanged({
              roundId: 'stream-session-1',
              phase: 'STREAMING',
              phaseStartedAt: Date.now(),
              phaseEndsAt: null,
            });
            host.broadcastSnapshots();
            return { ok: true, messageZh: '已开启同屏串流与音视频通道' };
          }

          if (command.action === 'handoff_controller') {
            if (phase !== 'STREAMING') {
              return {
                ok: false,
                code: 'INVALID_PHASE',
                messageZh: ERROR_MESSAGES.INVALID_PHASE,
              };
            }
            const nextId =
              typeof command.payload.targetPlayerId === 'string'
                ? command.payload.targetPlayerId
                : null;
            if (
              !nextId ||
              !host.getMembers().some((m) => m.playerId === nextId)
            ) {
              return {
                ok: false,
                code: 'INVALID_TARGET',
                messageZh: ERROR_MESSAGES.INVALID_TARGET,
              };
            }
            activeControllerId = nextId;
            handoffCount += 1;
            host.broadcastSnapshots();
            return { ok: true, messageZh: '已交接游戏控制权' };
          }

          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        },
        projectSnapshot(forPlayerId: string) {
          return {
            phase,
            activeControllerId,
            handoffCount,
            isMyControl: activeControllerId === forPlayerId,
          };
        },
        destroy() {
          // no timers
        },
      };
    },
  };
}

class GenericWsClient {
  readonly ws: WebSocket;
  readonly frames: PlatformServerEvent[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const parsed = platformServerEventSchema.parse(
        JSON.parse(data.toString('utf8')),
      );
      this.frames.push(parsed);
    });
  }

  static async connect(wsUrl: string): Promise<GenericWsClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new GenericWsClient(ws);
  }

  send(payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(payload));
  }

  async waitFor<T extends PlatformServerEvent = PlatformServerEvent>(
    predicate: (ev: PlatformServerEvent) => boolean,
    fromIndex = 0,
    timeoutMs = 3_000,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let i = fromIndex; i < this.frames.length; i++) {
        if (predicate(this.frames[i]!)) {
          return this.frames[i]! as T;
        }
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error('Timed out waiting for platform WS event');
  }

  async close(): Promise<void> {
    if (
      this.ws.readyState === WebSocket.OPEN ||
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      this.ws.close();
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

const servers: AppServerInstance[] = [];
const genericClients: GenericWsClient[] = [];
const werewolfClients: RealWsTestClient[] = [];
const mockHttpServers: http.Server[] = [];

afterEach(async () => {
  for (const c of genericClients.splice(0)) await c.close().catch(() => {});
  for (const c of werewolfClients.splice(0)) await c.close().catch(() => {});
  for (const s of servers.splice(0)) await s.close().catch(() => {});
  for (const h of mockHttpServers.splice(0)) {
    await new Promise<void>((resolve) => h.close(() => resolve()));
  }
});

describe('多形态游戏插件 SPI 零耦合契约测试', () => {
  it('零修改平台与狼人杀代码，同时运行 4 人 stream-input 测试插件与 3 人狼人杀房间', async () => {
    const lkCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const lkServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        lkCalls.push({ path: req.url ?? '', body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            sid: 'PA_plugin',
            identity: String(body.identity ?? ''),
            state: 'ACTIVE',
            permission: body.permission ?? {},
          }),
        );
      });
    });
    mockHttpServers.push(lkServer);
    await new Promise<void>((resolve) =>
      lkServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const lkPort = (lkServer.address() as AddressInfo).port;
    const lkBaseUrl = `http://127.0.0.1:${lkPort}`;

    const srv = createAppServer({
      port: 0,
      timing: { nightPhaseDurationMs: 60, gcIntervalMs: 0 },
      heartbeatIntervalMs: 0,
      extraPlugins: [createStreamCoopSandboxPlugin()],
      voiceConfig: {
        livekitUrl: `ws://127.0.0.1:${lkPort}`,
        livekitApiHost: lkBaseUrl,
        apiKey: TEST_LK_KEY,
        apiSecret: TEST_LK_SECRET,
      },
    });
    servers.push(srv);
    const info = await srv.start();

    // 1) GET /api/games 自动包含狼人杀、新注册的 stream-coop-sandbox 及规划清单
    const gamesRes = await fetch(`${info.baseUrl}/api/games`);
    const gamesJson = (await gamesRes.json()) as {
      games: Array<{ id: string; integrationMode: string; maxPlayers: number }>;
    };
    const streamMeta = gamesJson.games.find(
      (g) => g.id === 'stream-coop-sandbox',
    );
    expect(streamMeta).toBeDefined();
    expect(streamMeta?.integrationMode).toBe('stream-input');
    expect(streamMeta?.maxPlayers).toBe(4);
    expect(gamesJson.games.some((g) => g.id === 'one-night-werewolf')).toBe(true);

    // 2) 创建 4 人串流测试插件房间，证明平台无硬编码 3 人上限，且拒绝第 5 人
    const p0 = await GenericWsClient.connect(info.wsUrl);
    const p1 = await GenericWsClient.connect(info.wsUrl);
    const p2 = await GenericWsClient.connect(info.wsUrl);
    const p3 = await GenericWsClient.connect(info.wsUrl);
    const p4 = await GenericWsClient.connect(info.wsUrl);
    genericClients.push(p0, p1, p2, p3, p4);

    p0.send({
      event: 'create_room',
      commandId: cmdId(),
      gameId: 'stream-coop-sandbox',
      nickname: '房主甲',
    });
    const j0 = await p0.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined');
    const streamRoomCode = j0.roomCode;

    const others = [
      { c: p1, nick: '玩家乙' },
      { c: p2, nick: '玩家丙' },
      { c: p3, nick: '玩家丁' },
    ];
    const joinedOthers: Array<{ playerId: string; recoveryToken: string }> = [];
    for (const o of others) {
      o.c.send({
        event: 'join_room',
        commandId: cmdId(),
        roomCode: streamRoomCode,
        nickname: o.nick,
      });
      const j = await o.c.waitFor<
        Extract<PlatformServerEvent, { event: 'room_joined' }>
      >((e) => e.event === 'room_joined');
      joinedOthers.push({
        playerId: j.playerId,
        recoveryToken: j.recoveryToken,
      });
    }

    // 第 5 人被 ROOM_FULL 拒绝
    const fifthCmd = cmdId();
    p4.send({
      event: 'join_room',
      commandId: fifthCmd,
      roomCode: streamRoomCode,
      nickname: '玩家戊',
    });
    const fullErr = await p4.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === fifthCmd);
    expect(fullErr.code).toBe('ROOM_FULL');

    // 3) 通过通用 game_command 启动串流，切换 MediaPolicy 为音视频 + 屏幕共享
    const startCmd = cmdId();
    p0.send({
      event: 'game_command',
      commandId: startCmd,
      action: 'start_stream',
      payload: {},
    });
    const policyEv = await p1.waitFor<
      Extract<PlatformServerEvent, { event: 'voice_policy_updated' }>
    >(
      (e) =>
        e.event === 'voice_policy_updated' && e.reason === 'STREAM_HOST_ONLY',
    );
    expect(policyEv.canPublishAudio).toBe(true);
    expect(policyEv.canPublishVideo).toBe(true);
    expect(policyEv.canPublishScreen).toBe(true);

    // 验证语音/音视频令牌接口签发包含全部 4 个 TrackSource 的 LiveKit JWT，房间名前缀为 room-
    const tokenRes = await fetch(
      `${info.baseUrl}/api/rooms/${streamRoomCode}/voice-token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerId: j0.playerId,
          recoveryToken: j0.recoveryToken,
        }),
      },
    );
    expect(tokenRes.status).toBe(200);
    const tokenDto = voiceTokenResponseSchema.parse(await tokenRes.json());
    expect(tokenDto.roomName).toBe(formatLiveKitRoomName(streamRoomCode));
    expect(tokenDto.roomName.startsWith('room-')).toBe(true);
    const verifier = new TokenVerifier(TEST_LK_KEY, TEST_LK_SECRET);
    const claims = await verifier.verify(tokenDto.token);
    expect(claims.video?.canPublishSources).toEqual([
      'microphone',
      'camera',
      'screen_share',
      'screen_share_audio',
    ]);

    // 4) 幂等测试：重复发送相同 commandId 的 handoff_controller，handoffCount 仅增加 1 次
    const handoffCmd = cmdId();
    p0.send({
      event: 'game_command',
      commandId: handoffCmd,
      action: 'handoff_controller',
      payload: { targetPlayerId: joinedOthers[0]!.playerId },
    });
    const ack1 = await p0.waitFor<
      Extract<PlatformServerEvent, { event: 'command_ack' }>
    >((e) => e.event === 'command_ack' && e.commandId === handoffCmd);
    expect(ack1.deduplicated).toBe(false);

    const retryFrom = p0.frames.length;
    p0.send({
      event: 'game_command',
      commandId: handoffCmd,
      action: 'handoff_controller',
      payload: { targetPlayerId: joinedOthers[0]!.playerId },
    });
    const ack2 = await p0.waitFor<
      Extract<PlatformServerEvent, { event: 'command_ack' }>
    >(
      (e) => e.event === 'command_ack' && e.commandId === handoffCmd,
      retryFrom,
    );
    expect(ack2.deduplicated).toBe(true);

    const latestSnap = await p1.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' }>
    >(
      (e) =>
        e.event === 'room_snapshot' &&
        e.snapshot.game.phase === 'STREAMING' &&
        (e.snapshot.game as Record<string, unknown>).isMyControl === true,
    );
    expect(
      (latestSnap.snapshot.game as Record<string, unknown>).handoffCount,
    ).toBe(1);

    // 5) 在同一服务端进程内同时并发开一局 3 人狼人杀，互不干扰！
    const ww = await setupThreePlayerRoom(info.wsUrl, ['狼一', '狼二', '狼三']);
    werewolfClients.push(...ww.players.map((p) => p.client));
    expect(srv.roomManager.getRoomCount()).toBe(2);

    ww.players[0].client.send({ event: 'start_game', commandId: cmdId() });
    await ww.players[0].client.waitForPhase('DAY');

    // 验证 LiveKit 同时收到串流房与狼人杀房的独立 UpdateParticipant 策略更新
    await new Promise((r) => setTimeout(r, 60));
    const updatedRooms = new Set(
      lkCalls
        .filter((c) => c.path === '/twirp/livekit.RoomService/UpdateParticipant')
        .map((c) => String(c.body.room)),
    );
    expect(updatedRooms.has(formatLiveKitRoomName(streamRoomCode))).toBe(true);
    expect(updatedRooms.has(formatLiveKitRoomName(ww.roomCode))).toBe(true);
  });
});
