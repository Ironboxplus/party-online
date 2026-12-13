/**
 * 安全加固与高价值 P0/P1 根因回归测试套件：
 * - P0-2：单 Socket 切换房间/建新房彻底下线旧房（零幽灵成员、零跨房事件串流）；
 * - P0-3：WS maxPayload 超载帧拒绝、单连接令牌桶限频（RATE_LIMITED + 1008）、maxRooms 房间上限（SERVER_BUSY）；
 * - P0-4：故障插件 throw Error 进程级异常隔离（返回中文 INTERNAL_ERROR 且不伤及其他正常房间）；
 * - P0-5：LiveKit 房间级并发策略串行保序 + 过期策略丢弃 + 验签 /api/voice/livekit-webhook participant_joined 补齐夜晚禁言；
 * - P1-1/P1-2/P1-3：你画我猜错猜不重发全量 strokes 快照、stroke.id 幂等去重、按成员分桶 commandAcks 防挤出、零宽/BiDi 字符防绕过。
 */

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { AccessToken } from 'livekit-server-sdk';
import {
  DRAW_GUESS_WORDS,
  createMediaPolicy,
  platformServerEventSchema,
  type DrawStroke,
  type PlatformServerEvent,
  type ServerEvent,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import type { GamePlugin } from '../src/platform/GamePlugin.js';
import {
  LiveKitVoiceService,
  formatLiveKitRoomName,
} from '../src/voice/LiveKitVoiceService.js';
import {
  RealWsTestClient,
  cmdId,
  setupThreePlayerRoom,
} from './helpers/ws-test-client.js';

const TEST_LK_KEY = 'devkey-hardening';
const TEST_LK_SECRET = 'devsecret-hardening-minimum-32-chars-ok';

const servers: AppServerInstance[] = [];
const clients: RealWsTestClient[] = [];
const rawSockets: WebSocket[] = [];
const httpServers: http.Server[] = [];

afterEach(async () => {
  for (const s of rawSockets.splice(0)) {
    try {
      s.terminate();
    } catch {
      // ignore
    }
  }
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const s of servers.splice(0)) await s.close().catch(() => {});
  for (const h of httpServers.splice(0)) {
    await new Promise<void>((resolve) => h.close(() => resolve()));
  }
});

async function signLiveKitWebhook(
  body: string,
  apiKey: string,
  apiSecret: string,
): Promise<string> {
  const token = new AccessToken(apiKey, apiSecret, { ttl: '5m' });
  token.sha256 = crypto.createHash('sha256').update(body, 'utf8').digest('base64');
  return token.toJwt();
}

describe('P0/P1 安全加固与高可用回归测试', () => {
  it('P0-2：同一 Socket 先建房 A 再建房 B / 加房 B，房 A 原成员立刻标离线且零跨房事件串流', async () => {
    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 0,
      timing: { gcIntervalMs: 0, hostDisconnectTimeoutMs: 120 },
    });
    servers.push(srv);
    const info = await srv.start();

    // 建房 A（成员：跳槽甲 + 留守乙）
    const switcher = await RealWsTestClient.connect(info.wsUrl);
    const observerA = await RealWsTestClient.connect(info.wsUrl);
    clients.push(switcher, observerA);

    switcher.send({ event: 'create_room', commandId: cmdId(), nickname: '跳槽甲' });
    const joinedA = await switcher.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    const roomA = joinedA.roomCode;

    observerA.send({
      event: 'join_room',
      commandId: cmdId(),
      roomCode: roomA,
      nickname: '留守乙',
    });
    await observerA.waitForEvent((e) => e.event === 'room_joined');
    // 等待 switcher 先收到留守乙入房快照，再发起切房
    await switcher.waitForSnapshot((s) => s.room.members.length === 2);

    // 同一 socket 未发 leave_room 直接创建新房 B
    const createBCmd = cmdId();
    switcher.send({
      event: 'create_room',
      commandId: createBCmd,
      nickname: '跳槽甲',
    });
    const joinedB = await switcher.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined' && e.commandId === createBCmd,
    );
    expect(joinedB.roomCode).not.toBe(roomA);
    const framesAfterSwitch = switcher.frames.length;

    // 留守乙必须立刻看到房 A 的跳槽甲已标为 isConnected=false，绝不是幽灵在线成员！
    const offlineSnap = await observerA.waitForSnapshot((s) =>
      s.room.members.some(
        (m) => m.playerId === joinedA.playerId && m.isConnected === false,
      ),
    );
    expect(
      offlineSnap.room.members.find((m) => m.playerId === joinedA.playerId)
        ?.isConnected,
    ).toBe(false);

    // 超时后留守乙自动顺延为房 A 房主，且留守乙在房 A 触发事件绝不串流到 switcher
    await observerA.waitForSnapshot(
      (s) => s.room.hostPlayerId === s.game.myPlayerId,
    );
    observerA.send({ event: 'toggle_ready', commandId: cmdId(), ready: true });
    await new Promise((r) => setTimeout(r, 60));

    const leakedFromA = switcher.frames
      .slice(framesAfterSwitch)
      .filter(
        (f) =>
          (f.event === 'room_snapshot' && f.snapshot.room.roomCode === roomA) ||
          (f.event === 'voice_policy_updated' && f.roomCode === roomA),
      );
    expect(leakedFromA).toEqual([]);
  });

  it('P0-3：校验 WS maxPayload 超载帧拒绝、令牌桶限频拦截与 maxRooms 上限', async () => {
    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 0,
      maxWsPayloadBytes: 1024,
      wsRateLimit: { refillPerSecond: 1, burst: 3 },
      maxRooms: 2,
      timing: { gcIntervalMs: 0 },
    });
    servers.push(srv);
    const info = await srv.start();

    // 1) 超载帧（> 1024 bytes）被 ws 协议层以 1009 拒绝关闭，服务端不崩溃
    const bigWs = new WebSocket(info.wsUrl);
    rawSockets.push(bigWs);
    await new Promise<void>((resolve, reject) => {
      bigWs.once('open', () => resolve());
      bigWs.once('error', reject);
    });
    const bigClosed = new Promise<number>((resolve) => {
      bigWs.once('close', (code) => resolve(code));
    });
    bigWs.send('x'.repeat(2048));
    expect(await bigClosed).toBe(1009);

    // 2) 单连接高频发包超出 burst=3 触发中文 RATE_LIMITED 并以 1008 关闭
    const spammer = await RealWsTestClient.connect(info.wsUrl);
    clients.push(spammer);
    for (let i = 0; i < 6; i++) {
      if (spammer.ws.readyState === WebSocket.OPEN) {
        spammer.send({ event: 'ping', clientTime: i });
      }
    }
    const rateErr = await spammer.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.code === 'RATE_LIMITED',
    );
    expect(rateErr.messageZh).toMatch(/频繁/);
    await spammer.closedPromise;
    expect(spammer.closeCode).toBe(1008);

    // 3) maxRooms = 2：创建第 3 个房间被中文 SERVER_BUSY 拒绝
    const c1 = await RealWsTestClient.connect(info.wsUrl);
    const c2 = await RealWsTestClient.connect(info.wsUrl);
    const c3 = await RealWsTestClient.connect(info.wsUrl);
    clients.push(c1, c2, c3);

    c1.send({ event: 'create_room', commandId: cmdId(), nickname: '房一' });
    await c1.waitForEvent((e) => e.event === 'room_joined');

    c2.send({ event: 'create_room', commandId: cmdId(), nickname: '房二' });
    await c2.waitForEvent((e) => e.event === 'room_joined');

    const busyCmd = cmdId();
    c3.send({ event: 'create_room', commandId: busyCmd, nickname: '房三' });
    const busyErr = await c3.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === busyCmd,
    );
    expect(busyErr.code).toBe('SERVER_BUSY');
    expect(busyErr.messageZh).toMatch(/上限/);
  });

  it('P0-4：故障插件 throw Error 进程级异常隔离（返回中文 INTERNAL_ERROR 且同进程其他房间完好）', async () => {
    const crashingPlugin: GamePlugin = {
      meta: {
        id: 'buggy-crash-plugin',
        name: '故障测试插件',
        subtitle: '仅用于异常隔离测试',
        description: '故意抛出未捕获异常。',
        status: 'available',
        integrationMode: 'web-native',
        minPlayers: 1,
        maxPlayers: 2,
        recommendedPlayers: 1,
        estimatedMinutes: 1,
        supportsVoice: false,
        mediaCapabilities: {
          audio: false,
          video: false,
          screenShare: false,
          dataChannel: false,
        },
      },
      createSession() {
        return {
          getPhase: () => 'LOBBY',
          isRoundActive: () => false,
          getMediaPolicy: () =>
            createMediaPolicy({ canPublishAudio: false, reason: 'CUSTOM' }),
          handleGameCommand() {
            throw new Error('boom-secret-internal-stack');
          },
          projectSnapshot: () => ({ phase: 'LOBBY' }),
          destroy() {},
        };
      },
    };

    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 0,
      timing: { gcIntervalMs: 0 },
      extraPlugins: [crashingPlugin],
    });
    servers.push(srv);
    const info = await srv.start();

    // 先在同进程开一间正常的狼人杀房
    const normalRoom = await setupThreePlayerRoom(info.wsUrl);
    clients.push(...normalRoom.players.map((p) => p.client));

    // 再开一间故障插件房并触发 throw Error('boom-secret-internal-stack')
    const crashWs = new WebSocket(info.wsUrl);
    rawSockets.push(crashWs);
    const crashFrames: PlatformServerEvent[] = [];
    crashWs.on('message', (data) => {
      crashFrames.push(
        platformServerEventSchema.parse(JSON.parse(data.toString('utf8'))),
      );
    });
    await new Promise<void>((resolve, reject) => {
      crashWs.once('open', () => resolve());
      crashWs.once('error', reject);
    });

    const createCmd = cmdId();
    crashWs.send(
      JSON.stringify({
        event: 'create_room',
        commandId: createCmd,
        gameId: 'buggy-crash-plugin',
        nickname: '测试员',
      }),
    );
    await new Promise((r) => setTimeout(r, 60));

    const boomCmd = cmdId();
    crashWs.send(
      JSON.stringify({
        event: 'game_command',
        commandId: boomCmd,
        action: 'explode',
        payload: {},
      }),
    );

    const deadline = Date.now() + 2_000;
    while (
      Date.now() < deadline &&
      !crashFrames.some(
        (f) => f.event === 'command_error' && f.commandId === boomCmd,
      )
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }

    const errFrame = crashFrames.find(
      (f): f is Extract<PlatformServerEvent, { event: 'command_error' }> =>
        f.event === 'command_error' && f.commandId === boomCmd,
    );
    expect(errFrame?.code).toBe('INTERNAL_ERROR');
    expect(errFrame?.messageZh).toMatch(/[\u4e00-\u9fa5]/);
    expect(errFrame?.messageZh).not.toContain('boom');

    // 验证同进程的正常狼人杀房毫发无损，可照常切换准备态
    const readyCmd = cmdId();
    normalRoom.players[1].client.send({
      event: 'toggle_ready',
      commandId: readyCmd,
      ready: true,
    });
    const ack = await normalRoom.players[1].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_ack' }> =>
        e.event === 'command_ack' && e.commandId === readyCmd,
    );
    expect(ack.ok).toBe(true);
  });

  it('P0-5：LiveKit 房间级策略串行保序 + 过期策略丢弃 + 签名校验 webhook participant_joined 补齐夜晚禁言', async () => {
    const appliedCalls: Array<{
      path: string;
      identity: string;
      canPublish: boolean;
      muted?: boolean;
    }> = [];
    let delayFirstUpdate = true;

    const lkMock = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const parsed = JSON.parse(
          Buffer.concat(chunks).toString('utf8') || '{}',
        ) as Record<string, unknown>;
        const perm = (parsed.permission ?? {}) as Record<string, unknown>;

        const respond = () => {
          appliedCalls.push({
            path: req.url ?? '',
            identity: String(parsed.identity ?? ''),
            canPublish: Boolean(perm.canPublish),
            muted:
              typeof parsed.muted === 'boolean' ? parsed.muted : undefined,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          if (req.url === '/twirp/livekit.RoomService/MutePublishedTrack') {
            res.end(
              JSON.stringify({
                track: {
                  sid: String(parsed.trackSid ?? 'TR_MIC_WH'),
                  type: 'AUDIO',
                  source: 'MICROPHONE',
                  muted: true,
                },
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              sid: 'PA_wh',
              identity: String(parsed.identity ?? ''),
              state: 'ACTIVE',
              permission: perm,
              tracks: [
                {
                  sid: `TR_MIC_${String(parsed.identity ?? 'u')}`,
                  type: 'AUDIO',
                  source: 'MICROPHONE',
                  muted: false,
                },
              ],
            }),
          );
        };

        // 故意让第 1 次 UpdateParticipant 慢 120ms，验证串行队列确保第 2 次不会乱序反超
        if (
          delayFirstUpdate &&
          req.url === '/twirp/livekit.RoomService/UpdateParticipant'
        ) {
          delayFirstUpdate = false;
          setTimeout(respond, 120);
        } else {
          respond();
        }
      });
    });
    httpServers.push(lkMock);
    await new Promise<void>((resolve) =>
      lkMock.listen(0, '127.0.0.1', () => resolve()),
    );
    const lkPort = (lkMock.address() as AddressInfo).port;
    const lkBaseUrl = `http://127.0.0.1:${lkPort}`;

    // A) 验证串行保序与过期时间戳丢弃
    const voiceSvc = new LiveKitVoiceService({
      livekitUrl: `ws://127.0.0.1:${lkPort}`,
      livekitApiHost: lkBaseUrl,
      apiKey: TEST_LK_KEY,
      apiSecret: TEST_LK_SECRET,
    });

    const p1Promise = voiceSvc.enforceRoomMediaPolicy(
      'ORD1',
      ['u1'],
      createMediaPolicy({
        canPublishAudio: false,
        reason: 'NIGHT_MUTE',
        updatedAt: 2_000,
      }),
    );
    const p2Promise = voiceSvc.enforceRoomMediaPolicy(
      'ORD1',
      ['u1'],
      createMediaPolicy({
        canPublishAudio: true,
        reason: 'OPEN_MIC',
        updatedAt: 3_000,
      }),
    );
    // 迟到乱序旧策略（updatedAt=1000 < 3000）必须被立刻丢弃
    const staleReport = await voiceSvc.enforceRoomMediaPolicy(
      'ORD1',
      ['u1'],
      createMediaPolicy({
        canPublishAudio: false,
        reason: 'NIGHT_MUTE',
        updatedAt: 1_000,
      }),
    );
    expect(staleReport.applied).toBe(false);
    expect(staleReport.stale).toBe(true);

    const [r1, r2] = await Promise.all([p1Promise, p2Promise]);
    // p1 正在排队时已被 p2 取代或严格在 p2 之前执行；无论哪种，最终生效的必定是 p2 (canPublish=true)
    expect(r2.applied).toBe(true);
    expect(r1.applied || r1.superseded).toBe(true);
    const updateHistory = appliedCalls.filter(
      (c) => c.path === '/twirp/livekit.RoomService/UpdateParticipant',
    );
    expect(updateHistory.at(-1)?.canPublish).toBe(true);

    // B) 验证 /api/voice/livekit-webhook 签名校验 + participant_joined 自动补齐夜晚禁言
    appliedCalls.length = 0;
    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 0,
      timing: {
        nightPhaseDurationMs: 2_000,
        gcIntervalMs: 0,
      },
      voiceConfig: {
        livekitUrl: `ws://127.0.0.1:${lkPort}`,
        livekitApiHost: lkBaseUrl,
        apiKey: TEST_LK_KEY,
        apiSecret: TEST_LK_SECRET,
      },
    });
    servers.push(srv);
    const info = await srv.start();
    const { roomCode, players } = await setupThreePlayerRoom(info.wsUrl);
    clients.push(...players.map((p) => p.client));

    // 开局进入 NIGHT（此时全房策略为 NIGHT_MUTE）
    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    await players[0].client.waitForPhase('NIGHT', 'PHASE_WEREWOLVES');
    await new Promise((r) => setTimeout(r, 60));
    appliedCalls.length = 0;

    // 1) 未签名/伪造签名的 webhook 请求必须返回 401
    const webhookPayload = JSON.stringify({
      event: 'participant_joined',
      room: { name: formatLiveKitRoomName(roomCode) },
      participant: { identity: players[2].playerId },
    });
    const badWh = await fetch(`${info.baseUrl}/api/voice/livekit-webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/webhook+json',
        Authorization: 'invalid-jwt',
      },
      body: webhookPayload,
    });
    expect(badWh.status).toBe(401);

    // 2) 合法签名的 participant_joined webhook -> 立即对携带旧白天令牌重连的 P2 补齐夜晚禁言 + 强制静轨！
    const validAuth = await signLiveKitWebhook(
      webhookPayload,
      TEST_LK_KEY,
      TEST_LK_SECRET,
    );
    const goodWh = await fetch(`${info.baseUrl}/api/voice/livekit-webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/webhook+json',
        Authorization: validAuth,
      },
      body: webhookPayload,
    });
    expect(goodWh.status).toBe(200);
    const whJson = (await goodWh.json()) as { ok: boolean; enforced: boolean };
    expect(whJson).toMatchObject({ ok: true, enforced: true });

    const whUpdate = appliedCalls.find(
      (c) =>
        c.path === '/twirp/livekit.RoomService/UpdateParticipant' &&
        c.identity === players[2].playerId,
    );
    const whMute = appliedCalls.find(
      (c) =>
        c.path === '/twirp/livekit.RoomService/MutePublishedTrack' &&
        c.identity === players[2].playerId,
    );
    expect(whUpdate?.canPublish).toBe(false);
    expect(whMute?.muted).toBe(true);
  });

  it('P1-1 / P1-2 / P1-3：错猜不重发全量 strokes 快照、stroke.id 幂等去重、按成员分桶幂等、零宽与 BiDi 防绕过', async () => {
    const w1 = DRAW_GUESS_WORDS[0]!; // 大熊猫
    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 0,
      wsRateLimit: false,
      timing: { gcIntervalMs: 0 },
      drawGuessOptions: {
        timing: {
          chooseWordDurationMs: 10_000,
          drawDurationMs: 20_000,
          turnRevealDurationMs: 1_000,
        },
        fixedWordSequenceProvider: () => [w1.id, 'word-2', 'word-3'],
      },
    });
    servers.push(srv);
    const info = await srv.start();

    const connectGeneric = async () => {
      const ws = new WebSocket(info.wsUrl);
      rawSockets.push(ws);
      const frames: PlatformServerEvent[] = [];
      ws.on('message', (d) => {
        frames.push(
          platformServerEventSchema.parse(JSON.parse(d.toString('utf8'))),
        );
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const waitFor = async <T extends PlatformServerEvent>(
        pred: (ev: PlatformServerEvent) => boolean,
        from = 0,
      ): Promise<T> => {
        const dl = Date.now() + 3_000;
        while (Date.now() < dl) {
          for (let i = from; i < frames.length; i++) {
            if (pred(frames[i]!)) return frames[i]! as T;
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error('Timed out waiting for event');
      };
      return { ws, frames, waitFor };
    };

    const drawer = await connectGeneric();
    const guesser = await connectGeneric();
    const attacker = await connectGeneric();

    drawer.ws.send(
      JSON.stringify({
        event: 'create_room',
        commandId: cmdId(),
        gameId: 'draw-guess',
        nickname: '阿明',
      }),
    );
    const j0 = await drawer.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined');

    // P1-3：含零宽空格与 BiDi 控制符的伪装同名必须被 NICKNAME_TAKEN 拦截！
    const spoofCmd = cmdId();
    attacker.ws.send(
      JSON.stringify({
        event: 'join_room',
        commandId: spoofCmd,
        roomCode: j0.roomCode,
        nickname: '阿\u200B\u202E明',
      }),
    );
    const spoofErr = await attacker.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === spoofCmd);
    expect(spoofErr.code).toBe('NICKNAME_TAKEN');

    // 正常猜词者加入
    guesser.ws.send(
      JSON.stringify({
        event: 'join_room',
        commandId: cmdId(),
        roomCode: j0.roomCode,
        nickname: '小红',
      }),
    );
    const j1 = await guesser.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined');

    // 开始并选词 w1（大熊猫）
    drawer.ws.send(
      JSON.stringify({
        event: 'game_command',
        commandId: cmdId(),
        action: 'start_round',
        payload: { roundsPerPlayer: 1 },
      }),
    );
    const chooseSnap = await drawer.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' }>
    >(
      (e) =>
        e.event === 'room_snapshot' &&
        e.snapshot.game.phase === 'CHOOSING_WORD',
    );
    const roundId = String(chooseSnap.snapshot.game.roundId);

    drawer.ws.send(
      JSON.stringify({
        event: 'game_command',
        commandId: cmdId(),
        action: 'choose_word',
        payload: { roundId, turnIndex: 0, wordId: w1.id },
      }),
    );
    await guesser.waitFor(
      (e) =>
        e.event === 'room_snapshot' && e.snapshot.game.phase === 'DRAWING',
    );

    // 1) 猜词者先发一条未命中猜测（记录其 commandId）
    const guesserFirstCmd = cmdId();
    const guesserSnapCountBeforeWrong = guesser.frames.filter(
      (f) => f.event === 'room_snapshot',
    ).length;

    // P1-3：含零宽与 BiDi 字符的剧透尝试「这是大\u200B熊\u202E猫吧」必须被打码防剧透！
    guesser.ws.send(
      JSON.stringify({
        event: 'game_command',
        commandId: guesserFirstCmd,
        action: 'submit_guess',
        payload: { roundId, turnIndex: 0, text: `这是大\u200B熊\u202E猫吧` },
      }),
    );
    const guessMsgEv = await drawer.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >((e) => e.event === 'plugin_event' && e.kind === 'guess_message');
    const entry = guessMsgEv.payload.entry as { text: string; masked: boolean };
    expect(entry.masked).toBe(true);
    expect(entry.text).toContain('＊');
    expect(entry.text).not.toContain('大熊猫');

    await new Promise((r) => setTimeout(r, 40));
    // P1-1：未命中猜测仅推送轻量 plugin_event，绝不触发全量 room_snapshot 放大重发 strokes！
    const guesserSnapCountAfterWrong = guesser.frames.filter(
      (f) => f.event === 'room_snapshot',
    ).length;
    expect(guesserSnapCountAfterWrong).toBe(guesserSnapCountBeforeWrong);

    // 2) P1-2：画手高频连发 140 笔（远超单人 128 缓存桶），且重复发送相同 stroke.id='dup-stroke'
    const dupStroke: DrawStroke = {
      id: 'dup-stroke',
      tool: 'pen',
      color: '#112233',
      width: 3,
      points: [{ x: 0.2, y: 0.2 }],
    };
    drawer.ws.send(
      JSON.stringify({
        event: 'game_command',
        commandId: cmdId(),
        action: 'draw_stroke',
        payload: { roundId, turnIndex: 0, stroke: dupStroke },
      }),
    );
    drawer.ws.send(
      JSON.stringify({
        event: 'game_command',
        commandId: cmdId(), // 不同 commandId 但相同 stroke.id
        action: 'draw_stroke',
        payload: { roundId, turnIndex: 0, stroke: dupStroke },
      }),
    );
    for (let i = 0; i < 135; i++) {
      drawer.ws.send(
        JSON.stringify({
          event: 'game_command',
          commandId: cmdId(),
          action: 'draw_stroke',
          payload: {
            roundId,
            turnIndex: 0,
            stroke: {
              id: `bulk-${i}`,
              tool: 'pen',
              color: '#00AAFF',
              width: 2,
              points: [{ x: 0.1, y: 0.1 }],
            },
          },
        }),
      );
    }
    await guesser.waitFor(
      (e) =>
        e.event === 'plugin_event' &&
        e.kind === 'canvas_stroke' &&
        (e.payload.stroke as DrawStroke).id === 'bulk-134',
    );

    // 验证 dup-stroke 仅在画布中出现 1 次（重连拉全量快照核对）
    const reconWs = await connectGeneric();
    reconWs.ws.send(
      JSON.stringify({
        event: 'reconnect_room',
        commandId: cmdId(),
        roomCode: j0.roomCode,
        playerId: j1.playerId,
        recoveryToken: j1.recoveryToken,
      }),
    );
    const reconJoined = await reconWs.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined');
    const strokes = (reconJoined.snapshot.game as Record<string, unknown>)
      .strokes as DrawStroke[];
    expect(strokes.filter((s) => s.id === 'dup-stroke')).toHaveLength(1);
    expect(strokes).toHaveLength(136);

    // P1-2：画手发了 137 条命令后，小红自己的分桶幂等缓存绝不被挤出，重发 guesserFirstCmd 仍返 deduplicated: true！
    reconWs.ws.send(
      JSON.stringify({
        event: 'game_command',
        commandId: guesserFirstCmd,
        action: 'submit_guess',
        payload: { roundId, turnIndex: 0, text: `这是大\u200B熊\u202E猫吧` },
      }),
    );
    const dedupAck = await reconWs.waitFor<
      Extract<PlatformServerEvent, { event: 'command_ack' }>
    >((e) => e.event === 'command_ack' && e.commandId === guesserFirstCmd);
    expect(dedupAck.deduplicated).toBe(true);

    // P1-2：公屏文字聊天独立滑动窗口限频（3 秒最多 5 条，第 6 条返 RATE_LIMITED）
    for (let i = 0; i < 5; i++) {
      reconWs.ws.send(
        JSON.stringify({
          event: 'send_room_chat',
          commandId: cmdId(),
          content: `公屏发言${i}`,
        }),
      );
    }
    const sixthChatCmd = cmdId();
    reconWs.ws.send(
      JSON.stringify({
        event: 'send_room_chat',
        commandId: sixthChatCmd,
        content: '第6条公屏刷屏',
      }),
    );
    const chatRateErr = await reconWs.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === sixthChatCmd);
    expect(chatRateErr.code).toBe('RATE_LIMITED');
  });
});
