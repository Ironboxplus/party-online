/**
 * LiveKit 语音控制面测试：
 * 1. 本地真实 HTTP Twirp 接收服务器验证：
 *    - POST /api/rooms/:roomCode/voice-token 鉴权、短 TTL JWT 签发与 TokenVerifier 验签、外接 Coturn TURN ICE 服务器；
 *    - 进入 NIGHT 瞬间服务端并行调用 RoomServiceClient.updateParticipant 强制全员 canPublish=false，并广播 voice_policy_updated；
 *    - 夜晚中途领令牌自带 canPublish=false；
 *    - 天亮进入 DAY 瞬间服务端恢复全员 canPublish=true；
 *    - LiveKit 服务不可用（故障断连）绝不中断游戏 WebSocket 控制面。
 * 2. 当环境变量 LIVEKIT_URL 设置时，自动运行针对真实 livekit-server 的集成测试。
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { TokenVerifier } from 'livekit-server-sdk';
import { voiceTokenResponseSchema, type RoleId, type ServerEvent } from '@online/shared';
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

const TEST_LK_KEY = 'devkey-test-only';
const TEST_LK_SECRET = 'devsecret-test-only-minimum-32-chars-ok';

interface CapturedTwirpCall {
  readonly path: string;
  readonly authHeader: string | undefined;
  readonly body: Record<string, unknown>;
}

interface MockLiveKitHttpServer {
  readonly baseUrl: string;
  readonly calls: CapturedTwirpCall[];
  close(): Promise<void>;
}

async function startMockLiveKitTwirpServer(): Promise<MockLiveKitHttpServer> {
  const calls: CapturedTwirpCall[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let parsed: Record<string, unknown> = {};
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        parsed = {};
      }
      calls.push({
        path: req.url ?? '',
        authHeader: req.headers.authorization,
        body: parsed,
      });

      // 返回合法的 LiveKit ParticipantInfo JSON，含 1 条正在发布的未静音麦克风轨道
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/twirp/livekit.RoomService/MutePublishedTrack') {
        res.end(
          JSON.stringify({
            track: {
              sid: typeof parsed.trackSid === 'string' ? parsed.trackSid : 'TR_MIC_1',
              type: 'AUDIO',
              source: 'MICROPHONE',
              muted: Boolean(parsed.muted),
            },
          }),
        );
        return;
      }

      res.end(
        JSON.stringify({
          sid: 'PA_test',
          identity: typeof parsed.identity === 'string' ? parsed.identity : '',
          state: 'ACTIVE',
          permission: parsed.permission ?? {},
          tracks: [
            {
              sid: `TR_MIC_${typeof parsed.identity === 'string' ? parsed.identity : 'x'}`,
              type: 'AUDIO',
              source: 'MICROPHONE',
              muted: false,
            },
          ],
        }),
      );
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

const activeServers: AppServerInstance[] = [];
const activeClients: RealWsTestClient[] = [];
const activeLkServers: MockLiveKitHttpServer[] = [];

afterEach(async () => {
  for (const c of activeClients.splice(0)) {
    await c.close().catch(() => {});
  }
  for (const s of activeServers.splice(0)) {
    await s.close().catch(() => {});
  }
  for (const lk of activeLkServers.splice(0)) {
    await lk.close().catch(() => {});
  }
});

describe('LiveKit 语音控制面与夜晚服务端强制禁言（本地真实 HTTP 协议验证）', () => {
  it('鉴权签发 10 分钟短 TTL JWT + Coturn TURN，入夜服务端强制 canPublish=false，天亮恢复 canPublish=true', async () => {
    const lkMock = await startMockLiveKitTwirpServer();
    activeLkServers.push(lkMock);

    const deal: RoleId[] = [
      'WEREWOLF',
      'SEER',
      'ROBBER',
      'WEREWOLF',
      'TROUBLEMAKER',
      'VILLAGER',
    ];
    const srv = createAppServer({
      port: 0,
      timing: {
        nightPhaseDurationMs: 110,
        dayDurationMs: 5_000,
        votingDurationMs: 5_000,
        gcIntervalMs: 0,
      },
      fixedDealProvider: () => deal,
      voiceConfig: {
        livekitUrl: lkMock.baseUrl.replace('http://', 'ws://'),
        livekitApiHost: lkMock.baseUrl,
        apiKey: TEST_LK_KEY,
        apiSecret: TEST_LK_SECRET,
        tokenTtlSeconds: 600,
        stunUrls: ['stun:stun.example.com:3478'],
        turnUrls: ['turn:198.51.100.10:3478?transport=udp'],
        turnSecret: 'test-coturn-shared-secret',
        turnTtlSeconds: 600,
      },
    });
    activeServers.push(srv);
    const info = await srv.start();
    const { roomCode, players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    // 1) 未授权凭证 -> 401 中文错误
    const unauthRes = await fetch(
      `${info.baseUrl}/api/rooms/${roomCode}/voice-token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerId: players[0].playerId,
          recoveryToken: 'wrong-recovery-token-1234567890',
        }),
      },
    );
    expect(unauthRes.status).toBe(401);
    const unauthBody = (await unauthRes.json()) as { messageZh: string };
    expect(unauthBody.messageZh).toMatch(/[\u4e00-\u9fa5]/);

    // 2) LOBBY 阶段合法领令牌 -> canPublish=true，验证真实 JWT 签名与声明 + Coturn TURN
    const lobbyRes = await fetch(
      `${info.baseUrl}/api/rooms/${roomCode}/voice-token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerId: players[0].playerId,
          recoveryToken: players[0].recoveryToken,
        }),
      },
    );
    expect(lobbyRes.status).toBe(200);
    const lobbyDto = voiceTokenResponseSchema.parse(await lobbyRes.json());
    expect(lobbyDto.canPublish).toBe(true);
    expect(lobbyDto.roomName).toBe(formatLiveKitRoomName(roomCode));
    expect(lobbyDto.roomName.startsWith('room-')).toBe(true);
    expect(lobbyDto.mediaPolicy?.canPublishAudio).toBe(true);
    expect(lobbyDto.mediaPolicy?.canPublishVideo).toBe(false);
    expect(lobbyDto.iceServers).toHaveLength(2);
    expect(lobbyDto.iceServers[1]?.username).toMatch(/^\d+:voice:/);

    const verifier = new TokenVerifier(TEST_LK_KEY, TEST_LK_SECRET);
    const lobbyClaims = await verifier.verify(lobbyDto.token);
    expect(lobbyClaims.sub).toBe(players[0].playerId);
    expect(lobbyClaims.video?.roomJoin).toBe(true);
    expect(lobbyClaims.video?.room).toBe(formatLiveKitRoomName(roomCode));
    expect(lobbyClaims.video?.canPublish).toBe(true);
    expect(lobbyClaims.video?.canPublishSources).toEqual(['microphone']);
    expect(lobbyClaims.video?.canSubscribe).toBe(true);
    expect(lobbyClaims.video?.canPublishData).toBe(false);

    // 3) 开始对局进入 NIGHT -> 广播 voice_policy_updated(false) + 并行调用 3 次 UpdateParticipant(canPublish=false)
    players[0].client.send({ event: 'start_game', commandId: cmdId() });

    const muteEvents = await Promise.all(
      players.map((p) =>
        p.client.waitForEvent(
          (e): e is Extract<ServerEvent, { event: 'voice_policy_updated' }> =>
            e.event === 'voice_policy_updated' && e.canPublish === false,
        ),
      ),
    );
    for (const ev of muteEvents) {
      expect(ev.reason).toBe('NIGHT_MUTE');
    }

    // 夜晚中途领取新令牌 -> JWT 自身即强制 canPublish=false，彻底防绕过
    const nightTokenRes = await fetch(
      `${info.baseUrl}/api/rooms/${roomCode}/voice-token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerId: players[1].playerId,
          recoveryToken: players[1].recoveryToken,
        }),
      },
    );
    expect(nightTokenRes.status).toBe(200);
    const nightDto = voiceTokenResponseSchema.parse(await nightTokenRes.json());
    expect(nightDto.canPublish).toBe(false);
    const nightClaims = await verifier.verify(nightDto.token);
    expect(nightClaims.video?.canPublish).toBe(false);
    expect(nightClaims.video?.canPublishSources).toEqual([]);
    expect(nightClaims.video?.canSubscribe).toBe(true);
    expect(nightClaims.video?.canPublishData).toBe(false);

    // 等待夜晚全部走完进入 DAY -> 广播 voice_policy_updated(true) + 恢复 3 次 UpdateParticipant(canPublish=true)
    const unmuteEvents = await Promise.all(
      players.map((p) =>
        p.client.waitForEvent(
          (e): e is Extract<ServerEvent, { event: 'voice_policy_updated' }> =>
            e.event === 'voice_policy_updated' && e.canPublish === true,
        ),
      ),
    );
    for (const ev of unmuteEvents) {
      expect(ev.reason).toBe('OPEN_MIC');
    }

    // 稍等片刻让异步 RPC 全部落盘
    await new Promise((r) => setTimeout(r, 80));

    const updateCalls = lkMock.calls.filter(
      (c) => c.path === '/twirp/livekit.RoomService/UpdateParticipant',
    );
    expect(updateCalls.length).toBeGreaterThanOrEqual(6);

    // 验证所有请求都带合法 Bearer JWT
    for (const call of updateCalls) {
      expect(call.authHeader).toMatch(/^Bearer /);
      expect(call.body.room).toBe(formatLiveKitRoomName(roomCode));
    }

    // 前 3 次为入夜禁言（protobuf3 JSON 中 canPublish=false 会被省略或显式 false，canSubscribe=true）
    const nightMuteCalls = updateCalls.slice(0, 3);
    expect(
      new Set(nightMuteCalls.map((c) => c.body.identity)),
    ).toEqual(new Set(players.map((p) => p.playerId)));
    for (const call of nightMuteCalls) {
      const perm = call.body.permission as Record<string, unknown>;
      expect(perm.canPublish ?? false).toBe(false);
      expect(perm.canSubscribe).toBe(true);
      expect(perm.canPublishData ?? false).toBe(false);
    }

    // 后 3 次为天亮解禁（canPublish=true + MICROPHONE）
    const dayUnmuteCalls = updateCalls.slice(3, 6);
    expect(
      new Set(dayUnmuteCalls.map((c) => c.body.identity)),
    ).toEqual(new Set(players.map((p) => p.playerId)));
    for (const call of dayUnmuteCalls) {
      const perm = call.body.permission as Record<string, unknown>;
      expect(perm.canPublish).toBe(true);
      expect(perm.canPublishSources).toEqual(['MICROPHONE']);
      expect(perm.canSubscribe).toBe(true);
      expect(perm.canPublishData ?? false).toBe(false);
    }

    // 入夜禁言时，服务端必须同时对已发布的未静音麦克风轨道下发 MutePublishedTrack(muted: true) 防止滞后漏音
    const muteTrackCalls = lkMock.calls.filter(
      (c) => c.path === '/twirp/livekit.RoomService/MutePublishedTrack',
    );
    expect(muteTrackCalls).toHaveLength(3);
    expect(new Set(muteTrackCalls.map((c) => c.body.identity))).toEqual(
      new Set(players.map((p) => p.playerId)),
    );
    for (const call of muteTrackCalls) {
      expect(call.body.room).toBe(formatLiveKitRoomName(roomCode));
      expect(call.body.muted).toBe(true);
      expect(String(call.body.trackSid)).toMatch(/^TR_MIC_/);
    }
  });

  it('语音控制面故障（LiveKit 不可达）绝不中断游戏控制面推进', async () => {
    // 先起一个临时端口再立刻关闭，确保连接被确定性拒绝
    const closedLk = await startMockLiveKitTwirpServer();
    const deadBaseUrl = closedLk.baseUrl;
    await closedLk.close();

    const deal: RoleId[] = [
      'WEREWOLF',
      'SEER',
      'ROBBER',
      'WEREWOLF',
      'TROUBLEMAKER',
      'VILLAGER',
    ];
    const srv = createAppServer({
      port: 0,
      timing: {
        nightPhaseDurationMs: 40,
        dayDurationMs: 5_000,
        votingDurationMs: 5_000,
        gcIntervalMs: 0,
      },
      fixedDealProvider: () => deal,
      voiceConfig: {
        livekitUrl: deadBaseUrl.replace('http://', 'ws://'),
        livekitApiHost: deadBaseUrl,
        apiKey: TEST_LK_KEY,
        apiSecret: TEST_LK_SECRET,
      },
    });
    activeServers.push(srv);
    const info = await srv.start();
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const daySnap = await players[0].client.waitForPhase('DAY');
    const roundId = daySnap.game.roundId!;

    players[0].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    players[1].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await players[0].client.waitForPhase('VOTING');

    players[0].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_1',
    });
    players[1].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });
    players[2].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });

    const resSnap = await players[0].client.waitForPhase('RESOLUTION');
    expect(resSnap.game.resolutionResult?.winningTeams).toEqual([
      'STRAT_VILLAGE',
    ]);
  });
});

// 当 CI 或本地设置 LIVEKIT_URL 时自动执行真实 livekit-server 集成验证
describe.skipIf(!process.env.LIVEKIT_URL)(
  '真实 livekit-server 进程集成测试',
  () => {
    it('向真实 LiveKit SFU 创建房间、签发验签短 TTL 令牌并执行服务端权限更新', async () => {
      const cfg = loadVoiceConfigFromEnv();
      const service = new LiveKitVoiceService(cfg);
      expect(service.isEnabled()).toBe(true);

      const roomCode = 'LK99';
      await service.ensureRoomExists(roomCode);

      const tokenRes = await service.issueVoiceToken({
        roomCode,
        playerId: 'integration-player-1',
        nickname: '集成测试玩家',
        canPublish: false,
      });

      const verifier = new TokenVerifier(cfg.apiKey!, cfg.apiSecret!);
      const claims = await verifier.verify(tokenRes.token);
      expect(claims.video?.canPublish).toBe(false);
      expect(claims.video?.room).toBe(formatLiveKitRoomName(roomCode));

      // 对尚未加入的参与者调用 enforceRoomVoicePolicy 必须优雅分类为 not_in_room 且不抛异常
      const report = await service.enforceRoomVoicePolicy(
        roomCode,
        ['integration-player-1'],
        false,
      );
      expect(report.applied).toBe(true);
      expect(report.results[0]?.status).toBe('not_in_room');
    });
  },
);
