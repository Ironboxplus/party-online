/**
 * 「谁是间谍（spyfall）」插件全链路自动化测试（真实 HTTP + 真实 WebSocket，零 mock）。
 *
 * 覆盖：
 * 1. 逐帧零泄露隐私审计（间谍绝不收到真实地点字段，好人帧绝不泄露间谍身份，自由语音 OPEN_MIC）；
 * 2. 间谍随时猜地反杀（猜对胜 / 猜错好人胜）及非间谍伪造猜地拒绝；
 * 3. 讨论中发起指认投票（未通过恢复讨论 / 投错好人立即间谍胜 / 投中真间谍进 SPY_LAST_GUESS 反杀或失败/超时）；
 * 4. 倒计时结束进入 FINAL_VOTE 全员指认、断线重连快照一致与 return_to_lobby 轮次隔离。
 */

import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  platformServerEventSchema,
  type PlatformServerEvent,
  type SpyfallSnapshot,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import type { SpyfallSessionOptions } from '../src/plugins/spyfall/SpyfallSession.js';

function cmdId(): string {
  return crypto.randomUUID();
}

class SpyfallWsClient {
  readonly ws: WebSocket;
  readonly frames: PlatformServerEvent[] = [];
  readonly rawFrames: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const text = data.toString('utf8');
      this.rawFrames.push(text);
      this.frames.push(platformServerEventSchema.parse(JSON.parse(text)));
    });
  }

  static async connect(wsUrl: string): Promise<SpyfallWsClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new SpyfallWsClient(ws);
  }

  send(payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(payload));
  }

  sendGameCommand(
    action: string,
    payload: Record<string, unknown> = {},
    id = cmdId(),
  ): string {
    this.send({
      event: 'game_command',
      commandId: id,
      action,
      payload,
    });
    return id;
  }

  async waitFor<T extends PlatformServerEvent = PlatformServerEvent>(
    predicate: (ev: PlatformServerEvent) => boolean,
    fromIndex = 0,
    timeoutMs = 5_000,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let i = fromIndex; i < this.frames.length; i++) {
        const frame = this.frames[i]!;
        if (predicate(frame)) return frame as T;
      }
      await new Promise((r) => setTimeout(r, 12));
    }
    throw new Error(`Timed out waiting for Spyfall WS event (received ${this.frames.length} frames)`);
  }

  async waitForPhase(
    phase: SpyfallSnapshot['phase'],
    fromIndex = 0,
    timeoutMs = 5_000,
  ): Promise<SpyfallSnapshot> {
    const ev = await this.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' | 'room_joined' }>
    >(
      (e) =>
        (e.event === 'room_snapshot' || e.event === 'room_joined') &&
        e.snapshot.game.phase === phase,
      fromIndex,
      timeoutMs,
    );
    return ev.snapshot.game as unknown as SpyfallSnapshot;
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

interface JoinedSpyPlayer {
  readonly nickname: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  client: SpyfallWsClient;
}

const servers: AppServerInstance[] = [];
const clients: SpyfallWsClient[] = [];

async function bootSpyfallServer(spyfallOptions: SpyfallSessionOptions = {}) {
  const srv = createAppServer({
    port: 0,
    heartbeatIntervalMs: 0,
    timing: { gcIntervalMs: 0 },
    spyfallOptions: {
      timing: {
        discussionDurationMs: 10_000,
        accusationDurationMs: 2_000,
        finalVoteDurationMs: 2_000,
        spyLastGuessDurationMs: 2_000,
        ...spyfallOptions.timing,
      },
      ...spyfallOptions,
    },
  });
  servers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

async function setupSpyfallRoom(
  wsUrl: string,
  nicknames: readonly string[],
): Promise<{ roomCode: string; players: JoinedSpyPlayer[] }> {
  const players: JoinedSpyPlayer[] = [];
  let roomCode = '';

  for (let i = 0; i < nicknames.length; i++) {
    const c = await SpyfallWsClient.connect(wsUrl);
    clients.push(c);
    const id = cmdId();
    if (i === 0) {
      c.send({
        event: 'create_room',
        commandId: id,
        gameId: 'spyfall',
        nickname: nicknames[i],
      });
    } else {
      c.send({
        event: 'join_room',
        commandId: id,
        roomCode,
        nickname: nicknames[i],
      });
    }
    const joined = await c.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined' && e.commandId === id);
    if (i === 0) roomCode = joined.roomCode;
    players.push({
      nickname: nicknames[i]!,
      playerId: joined.playerId,
      recoveryToken: joined.recoveryToken,
      client: c,
    });
  }

  await players[0]!.client.waitFor(
    (e) =>
      (e.event === 'room_snapshot' || e.event === 'room_joined') &&
      e.snapshot.room.members.length === nicknames.length,
  );
  return { roomCode, players };
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const s of servers.splice(0)) await s.close().catch(() => {});
});

describe('谁是间谍（spyfall）插件端到端测试', () => {
  it('逐帧零泄露隐私审计：间谍绝不收到真实地点，好人帧绝不泄露间谍，自由语音开麦', async () => {
    const { info } = await bootSpyfallServer({
      fixedSelectionProvider: () => ({
        locationId: 'hotpot-restaurant',
        spyPlayerIndex: 1,
      }),
    });

    // 验证 /api/games 暴露 spyfall 为 available (3–8 人)
    const gamesRes = await fetch(`${info.baseUrl}/api/games`);
    const gamesJson = (await gamesRes.json()) as {
      games: Array<{ id: string; status: string; minPlayers: number; maxPlayers: number }>;
    };
    const spyMeta = gamesJson.games.find((g) => g.id === 'spyfall');
    expect(spyMeta).toMatchObject({
      id: 'spyfall',
      status: 'available',
      minPlayers: 3,
      maxPlayers: 8,
    });

    const { players } = await setupSpyfallRoom(info.wsUrl, [
      '阿明',
      '间谍乙',
      '小红',
      '大壮',
    ]);

    players[0]!.client.sendGameCommand('start_round');

    const snaps = await Promise.all(
      players.map((p) => p.client.waitForPhase('DISCUSSING')),
    );

    const spySnap = snaps[1]!;
    expect(spySnap.myRole).toBe('SPY');
    expect(spySnap.myLocation).toBeNull();
    expect(spySnap.myOccupationZh).toBe('秘密间谍');
    expect(spySnap.candidateLocations).toHaveLength(24);
    expect(spySnap.resolution).toBeNull();

    // 审计间谍收到的每一条 WS 帧：剥离公开的 24 个 candidateLocations 后，绝不含 hotpot-restaurant 或 火锅店！
    for (const frame of players[1]!.client.frames) {
      if (frame.event === 'room_snapshot' || frame.event === 'room_joined') {
        const cloned = structuredClone(frame.snapshot.game) as Record<
          string,
          unknown
        >;
        delete cloned.candidateLocations;
        const serialized = JSON.stringify(cloned);
        expect(serialized).not.toContain('hotpot-restaurant');
        expect(serialized).not.toContain('火锅店');
      }
    }

    // 审计所有好人：都能看到真实地点「火锅店」、拥有互不重复的专属中文职业，且帧中绝不含间谍标识
    const civilianOccupations = new Set<string>();
    for (const idx of [0, 2, 3]) {
      const civSnap = snaps[idx]!;
      expect(civSnap.myRole).toBe('CIVILIAN');
      expect(civSnap.myLocation).toEqual({
        id: 'hotpot-restaurant',
        nameZh: '火锅店',
      });
      expect(civSnap.myOccupationZh).toBeTruthy();
      expect(civSnap.myOccupationZh).not.toBe('秘密间谍');
      civilianOccupations.add(civSnap.myOccupationZh!);

      for (const raw of players[idx]!.client.rawFrames) {
        expect(raw).not.toContain('"spyPlayerId"');
        expect(raw).not.toContain('"isSpy":true');
      }
    }
    expect(civilianOccupations.size).toBe(3);

    // 验证语音策略保持自由开麦 OPEN_MIC
    const voiceEv = await players[0]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'voice_policy_updated' }>
    >((e) => e.event === 'voice_policy_updated');
    expect(voiceEv.canPublishAudio).toBe(true);
    expect(voiceEv.reason).toBe('OPEN_MIC');
  });

  it('非间谍伪造猜地被拒；间谍随时猜地猜对立刻胜、猜错好人立刻胜', async () => {
    // 子场景 A：猜对反杀胜
    const srvA = await bootSpyfallServer({
      fixedSelectionProvider: () => ({
        locationId: 'space-station',
        spyPlayerIndex: 2,
      }),
    });
    const roomA = await setupSpyfallRoom(srvA.info.wsUrl, ['甲', '乙', '丙']);
    roomA.players[0]!.client.sendGameCommand('start_round');
    const discA = await roomA.players[0]!.client.waitForPhase('DISCUSSING');
    const roundA = discA.roundId!;

    // 好人甲试图伪造猜地 -> NOT_ELIGIBLE_ACTOR
    const badGuessCmd = roomA.players[0]!.client.sendGameCommand(
      'spy_guess_location',
      { roundId: roundA, locationId: 'space-station' },
    );
    const badGuessErr = await roomA.players[0]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === badGuessCmd);
    expect(badGuessErr.code).toBe('NOT_ELIGIBLE_ACTOR');

    // 真间谍丙精准猜中 space-station -> 间谍立刻胜
    roomA.players[2]!.client.sendGameCommand('spy_guess_location', {
      roundId: roundA,
      locationId: 'space-station',
    });
    const resA = await roomA.players[0]!.client.waitForPhase('RESOLUTION');
    expect(resA.resolution?.winner).toBe('SPY');
    expect(resA.resolution?.realLocation.id).toBe('space-station');
    expect(resA.resolution?.guessedLocation?.id).toBe('space-station');

    // 子场景 B：猜错地点 -> 好人立刻胜
    const srvB = await bootSpyfallServer({
      fixedSelectionProvider: () => ({
        locationId: 'magic-academy',
        spyPlayerIndex: 0,
      }),
    });
    const roomB = await setupSpyfallRoom(srvB.info.wsUrl, ['甲', '乙', '丙']);
    roomB.players[0]!.client.sendGameCommand('start_round');
    const discB = await roomB.players[0]!.client.waitForPhase('DISCUSSING');

    roomB.players[0]!.client.sendGameCommand('spy_guess_location', {
      roundId: discB.roundId!,
      locationId: 'cyber-cafe',
    });
    const resB = await roomB.players[1]!.client.waitForPhase('RESOLUTION');
    expect(resB.resolution?.winner).toBe('CIVILIANS');
    expect(resB.resolution?.realLocation.id).toBe('magic-academy');
    expect(resB.resolution?.guessedLocation?.id).toBe('cyber-cafe');
  });

  it('讨论指认表决：未通过恢复讨论；投错好人间谍胜；抓出真间谍进 SPY_LAST_GUESS 反杀与超时好人胜', async () => {
    // 场景 1：指认投错好人 -> 间谍直接胜
    const srvWrong = await bootSpyfallServer({
      fixedSelectionProvider: () => ({
        locationId: 'bank-vault',
        spyPlayerIndex: 2,
      }),
    });
    const rWrong = await setupSpyfallRoom(srvWrong.info.wsUrl, [
      '甲',
      '乙',
      '丙',
    ]);
    rWrong.players[0]!.client.sendGameCommand('start_round');
    const disc1 = await rWrong.players[0]!.client.waitForPhase('DISCUSSING');
    const round1 = disc1.roundId!;

    // 甲先错误指认好人乙 -> 丙（间谍）同意 -> 2/2 通过 -> 投错好人间谍胜
    rWrong.players[0]!.client.sendGameCommand('start_accusation', {
      roundId: round1,
      targetPlayerId: rWrong.players[1]!.playerId,
    });
    await rWrong.players[2]!.client.waitForPhase('ACCUSING');
    rWrong.players[2]!.client.sendGameCommand('cast_accusation_vote', {
      roundId: round1,
      agree: true,
    });
    const resWrong = await rWrong.players[0]!.client.waitForPhase('RESOLUTION');
    expect(resWrong.resolution?.winner).toBe('SPY');
    expect(resWrong.resolution?.accusedPlayerId).toBe(
      rWrong.players[1]!.playerId,
    );

    // 场景 2：先一次未通过指认恢复讨论，再成功抓出真间谍进入 SPY_LAST_GUESS 并在超时后好人胜
    const srvCatch = await bootSpyfallServer({
      timing: { spyLastGuessDurationMs: 220 },
      fixedSelectionProvider: () => ({
        locationId: 'ancient-tomb',
        spyPlayerIndex: 2,
      }),
    });
    const rCatch = await setupSpyfallRoom(srvCatch.info.wsUrl, [
      '甲',
      '乙',
      '丙',
    ]);
    rCatch.players[0]!.client.sendGameCommand('start_round');
    const disc2 = await rCatch.players[0]!.client.waitForPhase('DISCUSSING');
    const round2 = disc2.roundId!;

    // 间谍丙试图陷害甲，但乙投反对票 -> 回到 DISCUSSING
    rCatch.players[2]!.client.sendGameCommand('start_accusation', {
      roundId: round2,
      targetPlayerId: rCatch.players[0]!.playerId,
    });
    await rCatch.players[1]!.client.waitForPhase('ACCUSING');
    const resumeIdx = rCatch.players[0]!.client.frames.length;
    rCatch.players[1]!.client.sendGameCommand('cast_accusation_vote', {
      roundId: round2,
      agree: false,
    });
    await rCatch.players[0]!.client.waitForPhase('DISCUSSING', resumeIdx);

    // 接着甲指认真正的间谍丙，乙同意 -> 进入 SPY_LAST_GUESS -> 超时不猜 -> 好人胜！
    rCatch.players[0]!.client.sendGameCommand('start_accusation', {
      roundId: round2,
      targetPlayerId: rCatch.players[2]!.playerId,
    });
    await rCatch.players[1]!.client.waitForPhase('ACCUSING', resumeIdx);
    rCatch.players[1]!.client.sendGameCommand('cast_accusation_vote', {
      roundId: round2,
      agree: true,
    });
    await rCatch.players[2]!.client.waitForPhase('SPY_LAST_GUESS');

    const resTimeout =
      await rCatch.players[0]!.client.waitForPhase('RESOLUTION');
    expect(resTimeout.resolution?.winner).toBe('CIVILIANS');
    expect(resTimeout.resolution?.spyPlayerId).toBe(rCatch.players[2]!.playerId);
  });

  it('讨论超时自动进 FINAL_VOTE、抓中间谍后最后猜地反杀、断线重连快照一致与轮次隔离', async () => {
    const { info } = await bootSpyfallServer({
      timing: {
        discussionDurationMs: 180,
        finalVoteDurationMs: 3_000,
        spyLastGuessDurationMs: 3_000,
      },
      fixedSelectionProvider: () => ({
        locationId: 'submarine',
        spyPlayerIndex: 1,
      }),
    });
    const { roomCode, players } = await setupSpyfallRoom(info.wsUrl, [
      '甲',
      '乙',
      '丙',
    ]);

    players[0]!.client.sendGameCommand('start_round');
    const fvSnap = await players[0]!.client.waitForPhase('FINAL_VOTE');
    const round1Id = fvSnap.roundId!;

    // 间谍乙在 FINAL_VOTE 中途断线重连 -> 依然保持 SPY 身份且 myLocation 恒为 null
    await players[1]!.client.close();
    const reconSpy = await SpyfallWsClient.connect(info.wsUrl);
    clients.push(reconSpy);
    players[1]!.client = reconSpy;
    reconSpy.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: players[1]!.playerId,
      recoveryToken: players[1]!.recoveryToken,
    });
    const reconJoined = await reconSpy.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined');
    const reconGame = reconJoined.snapshot.game as unknown as SpyfallSnapshot;
    expect(reconGame.phase).toBe('FINAL_VOTE');
    expect(reconGame.myRole).toBe('SPY');
    expect(reconGame.myLocation).toBeNull();

    // 终局投票：甲和丙投间谍乙，乙投甲 -> 抓出真间谍进入 SPY_LAST_GUESS
    players[0]!.client.sendGameCommand('submit_final_vote', {
      roundId: round1Id,
      targetPlayerId: players[1]!.playerId,
    });
    players[1]!.client.sendGameCommand('submit_final_vote', {
      roundId: round1Id,
      targetPlayerId: players[0]!.playerId,
    });
    players[2]!.client.sendGameCommand('submit_final_vote', {
      roundId: round1Id,
      targetPlayerId: players[1]!.playerId,
    });

    await reconSpy.waitForPhase('SPY_LAST_GUESS');
    // 间谍最后时刻反杀猜中 submarine！
    reconSpy.sendGameCommand('spy_guess_location', {
      roundId: round1Id,
      locationId: 'submarine',
    });

    const resSnap = await players[0]!.client.waitForPhase('RESOLUTION');
    expect(resSnap.resolution?.winner).toBe('SPY');
    expect(resSnap.resolution?.realLocation.id).toBe('submarine');

    // 返回大厅开启第 2 局，验证旧 round1Id 被 STALE_ROUND 拒绝
    const backIdx = players[0]!.client.frames.length;
    players[0]!.client.sendGameCommand('return_to_lobby', {
      roundId: round1Id,
    });
    await players[0]!.client.waitForPhase('LOBBY', backIdx);

    const start2Idx = players[0]!.client.frames.length;
    players[0]!.client.sendGameCommand('start_round');
    const round2Snap = await players[0]!.client.waitForPhase(
      'DISCUSSING',
      start2Idx,
    );
    expect(round2Snap.roundId).not.toBe(round1Id);

    const staleCmd = reconSpy.sendGameCommand('spy_guess_location', {
      roundId: round1Id,
      locationId: 'submarine',
    });
    const staleErr = await reconSpy.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === staleCmd);
    expect(staleErr.code).toBe('STALE_ROUND');
  });
});
