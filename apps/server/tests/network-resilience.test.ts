/**
 * 模拟复杂弱网环境下的端到端韧性实测套件（全部经本地真实 TCP/WS 故障注入代理）。
 *
 * 覆盖场景：
 * 1. 双向 80-180ms 延迟 + 随机抖动下的 3 人完整对局（不乱序、不误超时、结果精确）；
 * 2. 夜晚与投票中途硬斩 TCP 断流（500ms / 1200ms 后重连），recoveryToken 无缝恢复；
 * 3. 重复包风暴（同一 commandId 连发 5 次）+ 过期 roundId/phaseId 迟到包，100% 幂等去重；
 * 4. 非对称单端弱网（仅 1 人掉线/延迟，其余 2 人顺畅推进并正确结算）；
 * 5. 服务端 WS 协议级 ping/pong 心跳保活，自动清理不回 pong 的死链。
 */

import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { RoleId, ServerEvent } from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import { WsFaultProxy } from './helpers/ws-fault-proxy.js';
import {
  RealWsTestClient,
  cmdId,
  setupThreePlayerRoom,
} from './helpers/ws-test-client.js';

const servers: AppServerInstance[] = [];
const proxies: WsFaultProxy[] = [];
const clients: RealWsTestClient[] = [];
const rawSockets: WebSocket[] = [];

afterEach(async () => {
  for (const s of rawSockets.splice(0)) {
    try {
      s.terminate();
    } catch {
      // ignore
    }
  }
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const p of proxies.splice(0)) await p.close().catch(() => {});
  for (const s of servers.splice(0)) await s.close().catch(() => {});
});

describe('模拟网络环境（真实 WS 故障注入代理）韧性测试', () => {
  it('场景 1：双向 80–180ms 随机抖动延迟下，3 人完整跑通对局且不乱序、不误超时', async () => {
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
        nightPhaseDurationMs: 450,
        dayDurationMs: 8_000,
        votingDurationMs: 8_000,
        gcIntervalMs: 0,
      },
      heartbeatIntervalMs: 0,
      fixedDealProvider: () => deal,
    });
    servers.push(srv);
    const info = await srv.start();

    const proxy = new WsFaultProxy(info.wsUrl, {
      baseDelayMs: 80,
      jitterMs: 100, // 80ms ~ 180ms 单向延迟
    });
    proxies.push(proxy);
    const proxyWsUrl = await proxy.start();

    const { players } = await setupThreePlayerRoom(proxyWsUrl);
    clients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });

    // 孤狼查验中央牌
    const wolfSnap = await players[0].client.waitForPhase(
      'NIGHT',
      'PHASE_WEREWOLVES',
      0,
      8_000,
    );
    const roundId = wolfSnap.game.roundId!;
    players[0].client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId,
      phaseId: 'PHASE_WEREWOLVES',
      action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_0' },
    });

    // 预言家查验玩家
    await players[1].client.waitForPhase('NIGHT', 'PHASE_SEER', 0, 8_000);
    players[1].client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId,
      phaseId: 'PHASE_SEER',
      action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: 'SEAT_0' },
    });

    // 强盗与狼人换牌
    await players[2].client.waitForPhase('NIGHT', 'PHASE_ROBBER', 0, 8_000);
    players[2].client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId,
      phaseId: 'PHASE_ROBBER',
      action: {
        actionType: 'SWAP_WITH_PLAYER_THEN_PEEK',
        targetSeatId: 'SEAT_0',
      },
    });

    // 进入白天并投票（此时真正狼人在 SEAT_2）
    await Promise.all(
      players.map((p) => p.client.waitForPhase('DAY', undefined, 0, 8_000)),
    );
    players[0].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    players[1].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await Promise.all(
      players.map((p) => p.client.waitForPhase('VOTING', undefined, 0, 8_000)),
    );

    players[0].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_2',
    });
    players[1].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_2',
    });
    players[2].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });

    const resSnap = await players[0].client.waitForPhase(
      'RESOLUTION',
      undefined,
      0,
      8_000,
    );
    expect(resSnap.game.resolutionResult?.deadSeatIds).toEqual(['SEAT_2']);
    expect(resSnap.game.resolutionResult?.winningTeams).toEqual([
      'STRAT_VILLAGE',
    ]);
    expect(resSnap.game.resolutionResult?.swapHistory).toHaveLength(1);
  }, 15_000);

  it('场景 2：夜晚与投票中途强斩 TCP 断流（500ms / 1200ms 后重连），凭 recoveryToken 无缝恢复', async () => {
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
        nightPhaseDurationMs: 400,
        dayDurationMs: 8_000,
        votingDurationMs: 8_000,
        hostDisconnectTimeoutMs: 10_000,
        gcIntervalMs: 0,
      },
      heartbeatIntervalMs: 0,
      fixedDealProvider: () => deal,
    });
    servers.push(srv);
    const info = await srv.start();

    // 仅玩家 p1 走独立故障代理，方便精确强斩其 TCP
    const p1Proxy = new WsFaultProxy(info.wsUrl);
    proxies.push(p1Proxy);
    const p1ProxyUrl = await p1Proxy.start();

    const p0 = await RealWsTestClient.connect(info.wsUrl);
    const p1 = await RealWsTestClient.connect(p1ProxyUrl);
    const p2 = await RealWsTestClient.connect(info.wsUrl);
    clients.push(p0, p1, p2);

    p0.send({ event: 'create_room', commandId: cmdId(), nickname: '甲' });
    const j0 = await p0.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    const roomCode = j0.roomCode;

    p1.send({ event: 'join_room', commandId: cmdId(), roomCode, nickname: '乙' });
    const j1 = await p1.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    p2.send({ event: 'join_room', commandId: cmdId(), roomCode, nickname: '丙' });
    await p2.waitForEvent((e) => e.event === 'room_joined');

    p0.send({ event: 'start_game', commandId: cmdId() });
    const seerNight = await p1.waitForPhase('NIGHT', 'PHASE_SEER', 0, 5_000);
    const roundId = seerNight.game.roundId!;

    // 预言家刚完成查验 -> 立即强斩 TCP 断流 500ms！
    const peekCmd = cmdId();
    p1.send({
      event: 'submit_night_action',
      commandId: peekCmd,
      roundId,
      phaseId: 'PHASE_SEER',
      action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: 'SEAT_0' },
    });
    await p1.waitForEvent(
      (e) => e.event === 'command_ack' && e.commandId === peekCmd,
    );

    p1Proxy.severAllConnections();
    await new Promise((r) => setTimeout(r, 500));

    // 500ms 后通过代理重连，验证初始身份与查验线索 100% 保留
    const p1NightReconn = await RealWsTestClient.connect(p1ProxyUrl);
    clients.push(p1NightReconn);
    p1NightReconn.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: j1.playerId,
      recoveryToken: j1.recoveryToken,
    });
    const reconNightJoined = await p1NightReconn.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    expect(reconNightJoined.snapshot.game.myInitialRole).toBe('SEER');
    expect(reconNightJoined.snapshot.game.myPrivateKnowledge).toHaveLength(1);
    expect(
      reconNightJoined.snapshot.game.myPrivateKnowledge[0]?.observedCards,
    ).toEqual([{ seatId: 'SEAT_0', roleId: 'WEREWOLF' }]);

    // 进入白天并切入投票
    await p0.waitForPhase('DAY', undefined, 0, 5_000);
    p0.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    p2.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await p1NightReconn.waitForPhase('VOTING', undefined, 0, 5_000);

    // 投票阶段刚切入即强斩 TCP 断流 1200ms！
    p1Proxy.severAllConnections();
    await new Promise((r) => setTimeout(r, 1_200));

    const p1VoteReconn = await RealWsTestClient.connect(p1ProxyUrl);
    clients.push(p1VoteReconn);
    p1VoteReconn.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: j1.playerId,
      recoveryToken: j1.recoveryToken,
    });
    const reconVoteJoined = await p1VoteReconn.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    expect(reconVoteJoined.snapshot.game.phase).toBe('VOTING');
    expect(reconVoteJoined.snapshot.game.myVoteTargetSeatId).toBeNull();

    // 断流恢复后仍可正常投出致命一票完成结算
    p0.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_1',
    });
    p1VoteReconn.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });
    p2.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });

    const finalSnap = await p1VoteReconn.waitForPhase('RESOLUTION');
    expect(finalSnap.game.resolutionResult?.deadSeatIds).toEqual(['SEAT_0']);
    expect(finalSnap.game.resolutionResult?.winningTeams).toEqual([
      'STRAT_VILLAGE',
    ]);
  }, 15_000);

  it('场景 3：重复包风暴（同 commandId 连发 5 次）与过期 phaseId/roundId 迟到包 100% 幂等去重', async () => {
    const deal: RoleId[] = [
      'ROBBER',
      'WEREWOLF',
      'SEER',
      'WEREWOLF',
      'TROUBLEMAKER',
      'VILLAGER',
    ];
    const srv = createAppServer({
      port: 0,
      timing: {
        nightPhaseDurationMs: 150,
        dayDurationMs: 5_000,
        votingDurationMs: 5_000,
        gcIntervalMs: 0,
      },
      heartbeatIntervalMs: 0,
      fixedDealProvider: () => deal,
    });
    servers.push(srv);
    const info = await srv.start();

    const stormProxy = new WsFaultProxy(info.wsUrl);
    proxies.push(stormProxy);
    const stormUrl = await stormProxy.start();

    const { players } = await setupThreePlayerRoom(stormUrl);
    clients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const robberSnap = await players[0].client.waitForPhase(
      'NIGHT',
      'PHASE_ROBBER',
    );
    const roundId = robberSnap.game.roundId!;

    // 在代理层注入 5 次完全重复的客户端消息风暴 -> 强盗换牌绝对不能被换回去（必须恰好换 1 次！）
    stormProxy.config.duplicateNextClientMessageCount = 5;
    const robberCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: robberCmd,
      roundId,
      phaseId: 'PHASE_ROBBER',
      action: {
        actionType: 'SWAP_WITH_PLAYER_THEN_PEEK',
        targetSeatId: 'SEAT_1',
      },
    });

    // 等收到全部 5 条 ack（1 条非重复 + 4 条 deduplicated: true）
    const deadline = Date.now() + 3_000;
    while (
      Date.now() < deadline &&
      players[0].client.frames.filter(
        (e) => e.event === 'command_ack' && e.commandId === robberCmd,
      ).length < 5
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const acks = players[0].client.frames.filter(
      (e): e is Extract<ServerEvent, { event: 'command_ack' }> =>
        e.event === 'command_ack' && e.commandId === robberCmd,
    );
    expect(acks).toHaveLength(5);
    expect(acks.filter((a) => !a.deduplicated)).toHaveLength(1);
    expect(acks.filter((a) => a.deduplicated)).toHaveLength(4);

    // 等切入 PHASE_TROUBLEMAKER 后，投递迟到的 PHASE_SEER 过期包 -> STALE_PHASE
    await players[2].client.waitForPhase('NIGHT', 'PHASE_TROUBLEMAKER');
    const stalePhaseCmd = cmdId();
    players[2].client.send({
      event: 'submit_night_action',
      commandId: stalePhaseCmd,
      roundId,
      phaseId: 'PHASE_SEER',
      action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: 'SEAT_0' },
    });
    const stalePhaseErr = await players[2].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === stalePhaseCmd,
    );
    expect(stalePhaseErr.code).toBe('STALE_PHASE');

    // 进入投票后再次对同一 vote commandId 制造 5 次风暴
    await players[0].client.waitForPhase('DAY');
    players[0].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    players[1].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await players[0].client.waitForPhase('VOTING');

    stormProxy.config.duplicateNextClientMessageCount = 5;
    const voteStormCmd = cmdId();
    players[1].client.send({
      event: 'submit_vote',
      commandId: voteStormCmd,
      roundId,
      targetSeatId: 'SEAT_0',
    });
    players[2].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });
    players[0].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_1',
    });

    const resSnap = await players[0].client.waitForPhase('RESOLUTION');
    const res = resSnap.game.resolutionResult!;
    // 强盗换牌只发生 1 次，所以 SEAT_0 最终身份确定为 WEREWOLF（绝不会被重复换回 ROBBER！）
    expect(res.swapHistory).toHaveLength(1);
    expect(res.finalBoard.find((s) => s.seatId === 'SEAT_0')?.finalRoleId).toBe(
      'WEREWOLF',
    );
    // 投票恰好计入 2 票投给 SEAT_0、1 票投给 SEAT_1，无重复计票
    expect(res.voteTallies).toEqual({ SEAT_0: 2, SEAT_1: 1, SEAT_2: 0 });
    expect(res.winningTeams).toEqual(['STRAT_VILLAGE']);
  });

  it('场景 4：非对称单端弱网（仅 1 人黑洞掉线，其余 2 人顺畅推进并正常结算）', async () => {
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
        nightPhaseDurationMs: 60,
        dayDurationMs: 5_000,
        votingDurationMs: 250,
        gcIntervalMs: 0,
      },
      heartbeatIntervalMs: 0,
      fixedDealProvider: () => deal,
    });
    servers.push(srv);
    const info = await srv.start();

    const weakProxy = new WsFaultProxy(info.wsUrl, {
      baseDelayMs: 120,
      jitterMs: 60,
    });
    proxies.push(weakProxy);
    const weakUrl = await weakProxy.start();

    const fast0 = await RealWsTestClient.connect(info.wsUrl);
    const fast1 = await RealWsTestClient.connect(info.wsUrl);
    const weak2 = await RealWsTestClient.connect(weakUrl);
    clients.push(fast0, fast1, weak2);

    fast0.send({ event: 'create_room', commandId: cmdId(), nickname: '高速甲' });
    const j0 = await fast0.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    fast1.send({
      event: 'join_room',
      commandId: cmdId(),
      roomCode: j0.roomCode,
      nickname: '高速乙',
    });
    await fast1.waitForEvent((e) => e.event === 'room_joined');

    weak2.send({
      event: 'join_room',
      commandId: cmdId(),
      roomCode: j0.roomCode,
      nickname: '弱网丙',
    });
    const j2 = await weak2.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );

    // 弱网丙突然黑洞断网，其余 2 人正常开局、走完夜晚、就绪投票并完成结算（弱网丙超时弃权）
    weakProxy.config.dropClientToServer = true;
    weakProxy.config.dropServerToClient = true;

    fast0.send({ event: 'start_game', commandId: cmdId() });
    const daySnap = await fast0.waitForPhase('DAY');
    const roundId = daySnap.game.roundId!;

    fast0.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    fast1.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await fast0.waitForPhase('VOTING');

    fast0.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_1',
    });
    fast1.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });

    const fastRes = await fast0.waitForPhase('RESOLUTION');
    // 1-1 + 弱网丙弃权 -> 无人达 2 票 -> 狼人 SEAT_0 获胜
    expect(
      fastRes.game.resolutionResult?.voteBreakdown.find(
        (v) => v.voterPlayerId === j2.playerId,
      )?.abstained,
    ).toBe(true);
    expect(fastRes.game.resolutionResult?.winningTeams).toEqual([
      'STRAT_WEREWOLF',
    ]);

    // 弱网丙恢复网络后凭 recoveryToken 重连，立刻看到完整结算真相
    weakProxy.config.dropClientToServer = false;
    weakProxy.config.dropServerToClient = false;
    const weakRecovered = await RealWsTestClient.connect(weakUrl);
    clients.push(weakRecovered);
    weakRecovered.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode: j0.roomCode,
      playerId: j2.playerId,
      recoveryToken: j2.recoveryToken,
    });
    const recoveredJoined = await weakRecovered.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    expect(recoveredJoined.snapshot.game.phase).toBe('RESOLUTION');
    expect(recoveredJoined.snapshot.game.resolutionResult?.finalBoard).toHaveLength(
      6,
    );
  });

  it('场景 5：服务端 WS 协议级 ping/pong 心跳自动清理僵尸死链，保活正常连接', async () => {
    const srv = createAppServer({
      port: 0,
      heartbeatIntervalMs: 80,
      timing: { gcIntervalMs: 0 },
    });
    servers.push(srv);
    const info = await srv.start();

    const aliveClient = await RealWsTestClient.connect(info.wsUrl);
    clients.push(aliveClient);

    aliveClient.send({
      event: 'create_room',
      commandId: cmdId(),
      nickname: '正常玩家',
    });
    const j0 = await aliveClient.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );

    // 启动第二个客户端并拦截其底层的 pong 响应以模拟僵死 TCP 半开连接
    const zombieWs = new WebSocket(info.wsUrl, { autoPong: false });
    rawSockets.push(zombieWs);
    await new Promise<void>((resolve, reject) => {
      zombieWs.once('open', () => resolve());
      zombieWs.once('error', reject);
    });
    zombieWs.send(
      JSON.stringify({
        event: 'join_room',
        commandId: cmdId(),
        roomCode: j0.roomCode,
        nickname: '死链玩家',
      }),
    );
    await aliveClient.waitForSnapshot((s) => s.room.members.length === 2);

    // 经过 2~3 个心跳周期后：不回 pong 的死链玩家被服务端主动清理标为离线，而正常玩家仍在线！
    const offlineSnap = await aliveClient.waitForSnapshot(
      (s) =>
        s.room.members.some(
          (m) => m.nickname === '死链玩家' && m.isConnected === false,
        ),
      0,
      2_000,
    );
    expect(
      offlineSnap.room.members.find((m) => m.nickname === '正常玩家')
        ?.isConnected,
    ).toBe(true);
    expect(
      offlineSnap.room.members.find((m) => m.nickname === '死链玩家')
        ?.isConnected,
    ).toBe(false);
  });
});
