/**
 * 服务端 WebRTC 全局实时监控大盘（REST `/api/webrtc/overview` + SSE `/api/webrtc/stream`）自动化测试。
 *
 * 覆盖：
 * 1. 零泄露隐私审计：活跃狼人杀夜晚对局中，REST 与 SSE 首帧文本绝不含 recoveryToken、秘密角色或 API 密钥；
 * 2. 可选口令保护（dashboardToken）：无口令/错口令返 401 authRequired: true，Bearer 与 ?token= 均返 200；
 * 3. 本地模拟 LiveKit Twirp SFU（ListRooms / ListParticipants）聚合、SSE 实时推送与 server.close() 零悬挂释放；
 * 4. 当 CI 设置 LIVEKIT_URL 时自动运行针对真实 livekit-server v1.14.0 的 collectSfuOverview 集成校验。
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  webrtcDashboardOverviewSchema,
  type RoleId,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import {
  LiveKitVoiceService,
  formatLiveKitRoomName,
  loadVoiceConfigFromEnv,
} from '../src/voice/LiveKitVoiceService.js';
import {
  RealWsTestClient,
  cmdId,
  setupThreePlayerRoom,
} from './helpers/ws-test-client.js';

const TEST_LK_KEY = 'devkey-dash-test';
const TEST_LK_SECRET = 'devsecret-dash-test-minimum-32-chars-ok';

const servers: AppServerInstance[] = [];
const clients: RealWsTestClient[] = [];
const httpServers: http.Server[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const s of servers.splice(0)) await s.close().catch(() => {});
  for (const h of httpServers.splice(0)) {
    await new Promise<void>((resolve) => h.close(() => resolve()));
  }
});

async function readFirstSseEvent(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; eventName: string; dataText: string }> {
  const controller = new AbortController();
  try {
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
    });
    if (res.status !== 200 || !res.body) {
      const text = await res.text().catch(() => '');
      return { status: res.status, eventName: '', dataText: text };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const sepIdx = buffer.indexOf('\n\n');
      if (sepIdx !== -1) {
        const chunk = buffer.slice(0, sepIdx);
        let eventName = '';
        let dataText = '';
        for (const line of chunk.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          if (line.startsWith('data:')) dataText += line.slice(5).trim();
        }
        return { status: res.status, eventName, dataText };
      }
    }

    return { status: res.status, eventName: '', dataText: buffer };
  } finally {
    controller.abort();
  }
}

describe('WebRTC 全局监控大盘 REST / SSE / 零泄露与鉴权测试', () => {
  it('零泄露审计：活跃狼人杀夜晚对局中 REST 与 SSE 绝不含 recoveryToken、底牌或密钥，并正确聚合 SFU 参与者', async () => {
    let activeLiveKitRoomName = '';
    let activePlayerIds: string[] = [];

    const mockSfu = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url === '/twirp/livekit.RoomService/ListRooms') {
          res.end(
            JSON.stringify({
              rooms: activeLiveKitRoomName
                ? [{ sid: 'RM_1', name: activeLiveKitRoomName }]
                : [],
            }),
          );
          return;
        }
        if (req.url === '/twirp/livekit.RoomService/ListParticipants') {
          res.end(
            JSON.stringify({
              participants: activePlayerIds.map((pid, idx) => ({
                sid: `PA_${idx}`,
                identity: pid,
                name: `玩家${idx}`,
                state: 'ACTIVE',
                joinedAt: String(Math.floor(Date.now() / 1_000)),
                permission: {
                  canPublish: false,
                  canSubscribe: true,
                  canPublishSources: [],
                },
                tracks: [
                  {
                    sid: `TR_${idx}`,
                    type: 'AUDIO',
                    source: 'MICROPHONE',
                    muted: true,
                  },
                ],
              })),
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            sid: 'PA_ok',
            identity: 'u',
            state: 'ACTIVE',
            permission: {},
            tracks: [],
          }),
        );
      });
    });
    httpServers.push(mockSfu);
    await new Promise<void>((resolve) =>
      mockSfu.listen(0, '127.0.0.1', () => resolve()),
    );
    const sfuPort = (mockSfu.address() as AddressInfo).port;

    const deal: RoleId[] = [
      'WEREWOLF',
      'SEER',
      'ROBBER',
      'TROUBLEMAKER',
      'WEREWOLF',
      'VILLAGER',
    ];
    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 0,
      dashboardSseIntervalMs: 200,
      timing: { nightPhaseDurationMs: 2_000, gcIntervalMs: 0 },
      fixedDealProvider: () => deal,
      voiceConfig: {
        livekitUrl: `ws://127.0.0.1:${sfuPort}`,
        livekitApiHost: `http://127.0.0.1:${sfuPort}`,
        apiKey: TEST_LK_KEY,
        apiSecret: TEST_LK_SECRET,
      },
    });
    servers.push(srv);
    const info = await srv.start();

    const { roomCode, players } = await setupThreePlayerRoom(info.wsUrl);
    clients.push(...players.map((p) => p.client));
    activeLiveKitRoomName = formatLiveKitRoomName(roomCode);
    activePlayerIds = players.map((p) => p.playerId);

    // 开局进入 NIGHT（此时 3 名玩家各自持有秘密底牌且全房进入服务端禁言）
    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    await players[0].client.waitForPhase('NIGHT', 'PHASE_WEREWOLVES');
    await new Promise((r) => setTimeout(r, 80));

    // 1) REST /api/webrtc/overview
    const restRes = await fetch(`${info.baseUrl}/api/webrtc/overview`);
    expect(restRes.status).toBe(200);
    const restRaw = await restRes.text();
    const overview = webrtcDashboardOverviewSchema.parse(JSON.parse(restRaw));

    expect(overview.voiceEnabled).toBe(true);
    expect(overview.authRequired).toBe(false);
    expect(overview.activeGameRooms).toBe(1);
    expect(overview.totalConnectedPlayers).toBe(3);
    expect(overview.sfuReachable).toBe(true);
    expect(overview.sfuRoomsCount).toBe(1);
    expect(overview.sfuTotalParticipants).toBe(3);
    expect(overview.sfuTotalPublishedTracks).toBe(3);
    expect(overview.policyEnforcementCount).toBeGreaterThanOrEqual(1);
    expect(overview.rooms[0]?.roomCode).toBe(roomCode);
    expect(overview.rooms[0]?.sfuActive).toBe(true);
    expect(overview.rooms[0]?.sfuParticipants).toHaveLength(3);
    expect(overview.rooms[0]?.mediaPolicy.canPublish).toBe(false);

    // 2) SSE /api/webrtc/stream 首帧校验
    const sseFirst = await readFirstSseEvent(`${info.baseUrl}/api/webrtc/stream`);
    expect(sseFirst.status).toBe(200);
    expect(sseFirst.eventName).toBe('overview');
    const sseOverview = webrtcDashboardOverviewSchema.parse(
      JSON.parse(sseFirst.dataText),
    );
    expect(sseOverview.rooms[0]?.roomCode).toBe(roomCode);

    // 3) 严格零泄露审计：REST 与 SSE 载荷绝不含任何玩家 recoveryToken、任何狼人杀底牌或 API 密钥！
    for (const rawPayload of [restRaw, sseFirst.dataText]) {
      for (const p of players) {
        expect(rawPayload).not.toContain(p.recoveryToken);
      }
      expect(rawPayload).not.toContain(TEST_LK_SECRET);
      expect(rawPayload).not.toContain('WEREWOLF');
      expect(rawPayload).not.toContain('SEER');
      expect(rawPayload).not.toContain('ROBBER');
      expect(rawPayload).not.toContain('TROUBLEMAKER');
      expect(rawPayload).not.toContain('initialRole');
      expect(rawPayload).not.toContain('myInitialRole');
    }
  });

  it('dashboardToken 鉴权保护：无口令/错口令返 401 authRequired:true，Bearer 与 ?token= 放行', async () => {
    const secretPass = 'dash-guard-secret-2026';
    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 0,
      dashboardToken: secretPass,
      dashboardSseIntervalMs: 200,
      timing: { gcIntervalMs: 0 },
    });
    servers.push(srv);
    const info = await srv.start();

    // 无口令 -> 401
    const noAuthRest = await fetch(`${info.baseUrl}/api/webrtc/overview`);
    expect(noAuthRest.status).toBe(401);
    const noAuthJson = (await noAuthRest.json()) as {
      code: string;
      authRequired: boolean;
      messageZh: string;
    };
    expect(noAuthJson.code).toBe('UNAUTHORIZED');
    expect(noAuthJson.authRequired).toBe(true);
    expect(noAuthJson.messageZh).toMatch(/[\u4e00-\u9fa5]/);

    // 错口令 SSE -> 401
    const badSse = await readFirstSseEvent(
      `${info.baseUrl}/api/webrtc/stream?token=wrong-pass`,
    );
    expect(badSse.status).toBe(401);

    // 合法 Bearer Header -> 200
    const bearerRes = await fetch(`${info.baseUrl}/api/webrtc/overview`, {
      headers: { Authorization: `Bearer ${secretPass}` },
    });
    expect(bearerRes.status).toBe(200);
    const parsedBearer = webrtcDashboardOverviewSchema.parse(
      await bearerRes.json(),
    );
    expect(parsedBearer.authRequired).toBe(true);

    // 合法 Query ?token= -> SSE 200
    const querySse = await readFirstSseEvent(
      `${info.baseUrl}/api/webrtc/stream?token=${encodeURIComponent(secretPass)}`,
    );
    expect(querySse.status).toBe(200);
    expect(querySse.eventName).toBe('overview');
  });

  it('活跃 SSE 连接在 server.close() 时干净结束且无句柄泄漏', async () => {
    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 0,
      dashboardSseIntervalMs: 120,
      timing: { gcIntervalMs: 0 },
    });
    const info = await srv.start();

    // 建立长连接 SSE 流并持续读取直至 server.close() 主动结束响应
    const res = await fetch(`${info.baseUrl}/api/webrtc/stream`);
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);

    // 关闭服务端应立即终止 SSE 连接，不悬挂
    await srv.close();
    const tail = await reader.read();
    expect(tail.done).toBe(true);
  });
});

// CI 真实 livekit-server v1.14.0 集成验证
describe.skipIf(!process.env.LIVEKIT_URL)(
  '真实 livekit-server SFU 全局采集集成测试',
  () => {
    it('collectSfuOverview 与 /api/webrtc/overview 连通真实 LiveKit SFU 并准确统计活跃房间', async () => {
      const cfg = loadVoiceConfigFromEnv();
      const voiceSvc = new LiveKitVoiceService(cfg);
      await voiceSvc.ensureRoomExists('DS99');

      const sfu = await voiceSvc.collectSfuOverview();
      expect(sfu.sfuReachable).toBe(true);
      expect(sfu.sfuRoomsCount).toBeGreaterThanOrEqual(1);
      expect(sfu.activeLiveKitRoomNames.has(formatLiveKitRoomName('DS99'))).toBe(
        true,
      );

      const srv = createAppServer({
        port: 0,
        heartbeatIntervalMs: 0,
        voiceConfig: cfg,
        timing: { gcIntervalMs: 0 },
      });
      servers.push(srv);
      const info = await srv.start();

      const res = await fetch(`${info.baseUrl}/api/webrtc/overview`);
      expect(res.status).toBe(200);
      const overview = webrtcDashboardOverviewSchema.parse(await res.json());
      expect(overview.voiceEnabled).toBe(true);
      expect(overview.sfuReachable).toBe(true);
      expect(overview.sfuRoomsCount).toBeGreaterThanOrEqual(1);
    });
  },
);
