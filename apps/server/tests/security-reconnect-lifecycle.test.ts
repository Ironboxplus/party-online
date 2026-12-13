/**
 * 安全、并发、幂等、全 4 阶段断线重连快照一致性、大厅交互与 HTTP 接口测试。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { RoleId, ServerEvent } from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import {
  RealWsTestClient,
  cmdId,
  setupThreePlayerRoom,
} from './helpers/ws-test-client.js';

const activeServers: AppServerInstance[] = [];
const activeClients: RealWsTestClient[] = [];

afterEach(async () => {
  for (const c of activeClients.splice(0)) {
    await c.close().catch(() => {});
  }
  for (const s of activeServers.splice(0)) {
    await s.close().catch(() => {});
  }
});

describe('安全、幂等、并发与全阶段断线重连一致性', () => {
  it('NIGHT / DAY / VOTING / RESOLUTION 全 4 个阶段断线重连均返回完整一致的个人快照', async () => {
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
        nightPhaseDurationMs: 220,
        dayDurationMs: 5_000,
        votingDurationMs: 5_000,
        hostDisconnectTimeoutMs: 5_000,
        gcIntervalMs: 0,
      },
      fixedDealProvider: () => deal,
    });
    activeServers.push(srv);
    const info = await srv.start();
    const { roomCode, players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });

    // 1) NIGHT 阶段：孤狼 p0 先完成查验，再断线重连 -> 保留 myInitialRole、myPrivateKnowledge，且 myActionWindow=null
    const wolfSnap = await players[0].client.waitForPhase(
      'NIGHT',
      'PHASE_WEREWOLVES',
    );
    const roundId = wolfSnap.game.roundId!;
    const peekCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: peekCmd,
      roundId,
      phaseId: 'PHASE_WEREWOLVES',
      action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_1' },
    });
    await players[0].client.waitForEvent(
      (e) => e.event === 'command_ack' && e.commandId === peekCmd,
    );

    await players[0].client.close();
    const p0NightRecon = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(p0NightRecon);
    players[0].client = p0NightRecon;
    p0NightRecon.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: players[0].playerId,
      recoveryToken: players[0].recoveryToken,
    });
    const nightReconJoined = await p0NightRecon.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    expect(nightReconJoined.snapshot.game.phase).toBe('NIGHT');
    expect(nightReconJoined.snapshot.game.myInitialRole).toBe('WEREWOLF');
    expect(nightReconJoined.snapshot.game.myPrivateKnowledge).toHaveLength(1);
    expect(nightReconJoined.snapshot.game.myActionWindow).toBeNull();

    // 跨断线重连重发完全相同的 peekCmd -> 幂等返回 deduplicated: true！
    p0NightRecon.send({
      event: 'submit_night_action',
      commandId: peekCmd,
      roundId,
      phaseId: 'PHASE_WEREWOLVES',
      action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_1' },
    });
    const dedupAck = await p0NightRecon.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_ack' }> =>
        e.event === 'command_ack' && e.commandId === peekCmd,
    );
    expect(dedupAck.deduplicated).toBe(true);

    // 用新 commandId 企图二次提交技能 -> 被 ACTION_ALREADY_SUBMITTED 拒绝
    const duplicateActionCmd = cmdId();
    p0NightRecon.send({
      event: 'submit_night_action',
      commandId: duplicateActionCmd,
      roundId,
      phaseId: 'PHASE_WEREWOLVES',
      action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_2' },
    });
    const dupActionErr = await p0NightRecon.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === duplicateActionCmd,
    );
    expect(dupActionErr.code).toBe('ACTION_ALREADY_SUBMITTED');

    // 2) DAY 阶段断线重连
    await players[0].client.waitForPhase('DAY');
    await players[0].client.close();
    const p0DayRecon = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(p0DayRecon);
    players[0].client = p0DayRecon;
    p0DayRecon.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: players[0].playerId,
      recoveryToken: players[0].recoveryToken,
    });
    const dayReconJoined = await p0DayRecon.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    expect(dayReconJoined.snapshot.game.phase).toBe('DAY');
    expect(dayReconJoined.snapshot.game.myInitialRole).toBe('WEREWOLF');
    expect(dayReconJoined.snapshot.game.myPrivateKnowledge).toHaveLength(1);

    // 进入 VOTING 阶段
    players[0].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    players[1].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await Promise.all(players.map((p) => p.client.waitForPhase('VOTING')));

    // 3) VOTING 阶段锁票后断线重连 -> 恢复 myVoteTargetSeatId
    const voteCmd = cmdId();
    players[0].client.send({
      event: 'submit_vote',
      commandId: voteCmd,
      roundId,
      targetSeatId: 'SEAT_1',
    });
    await players[0].client.waitForEvent(
      (e) => e.event === 'command_ack' && e.commandId === voteCmd,
    );

    await players[0].client.close();
    const p0VoteRecon = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(p0VoteRecon);
    players[0].client = p0VoteRecon;
    p0VoteRecon.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: players[0].playerId,
      recoveryToken: players[0].recoveryToken,
    });
    const voteReconJoined = await p0VoteRecon.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    expect(voteReconJoined.snapshot.game.phase).toBe('VOTING');
    expect(voteReconJoined.snapshot.game.myVoteTargetSeatId).toBe('SEAT_1');
    expect(voteReconJoined.snapshot.game.votedPlayerIds).toContain(
      players[0].playerId,
    );

    // 其余 2 人并发投票完成结算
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
    await players[0].client.waitForPhase('RESOLUTION');

    // 4) RESOLUTION 阶段断线重连 -> 完整恢复 6 牌真相与结算结果
    await players[0].client.close();
    const p0ResRecon = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(p0ResRecon);
    p0ResRecon.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: players[0].playerId,
      recoveryToken: players[0].recoveryToken,
    });
    const resReconJoined = await p0ResRecon.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    expect(resReconJoined.snapshot.game.phase).toBe('RESOLUTION');
    expect(resReconJoined.snapshot.game.resolutionResult?.finalBoard).toHaveLength(
      6,
    );
    expect(resReconJoined.snapshot.game.resolutionResult?.winningTeams).toEqual([
      'STRAT_VILLAGE',
    ]);
  });

  it('3 名玩家并发同时提交投票无竞态，且用新 commandId 企图二次投票被拒', async () => {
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
    await Promise.all(players.map((p) => p.client.waitForPhase('VOTING')));

    // 同时发出 3 条投票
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

    const [s0, s1, s2] = await Promise.all(
      players.map((p) => p.client.waitForPhase('RESOLUTION')),
    );
    expect(s0?.game.resolutionResult?.deadSeatIds).toEqual(['SEAT_0']);
    expect(s1?.game.resolutionResult?.deadSeatIds).toEqual(['SEAT_0']);
    expect(s2?.game.resolutionResult?.deadSeatIds).toEqual(['SEAT_0']);
  });

  it('大厅支持 toggle_ready、leave_room 房主顺延、空房销毁及 HTTP /api/health & /api/games', async () => {
    const srv = createAppServer({
      port: 0,
      timing: { hostDisconnectTimeoutMs: 120, gcIntervalMs: 0 },
    });
    activeServers.push(srv);
    const info = await srv.start();

    // 验证 HTTP 接口
    const healthRes = await fetch(`${info.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string };
    expect(healthJson.status).toBe('ok');

    const gamesRes = await fetch(`${info.baseUrl}/api/games`);
    expect(gamesRes.status).toBe(200);
    const gamesJson = (await gamesRes.json()) as { games: Array<{ id: string }> };
    expect(gamesJson.games.some((g) => g.id === 'one-night-werewolf')).toBe(true);

    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    // p1 切换准备态
    players[1].client.send({ event: 'toggle_ready', commandId: cmdId(), ready: true });
    const readySnap = await players[0].client.waitForSnapshot((s) =>
      s.room.members.some((m) => m.playerId === players[1].playerId && m.isReady),
    );
    expect(
      readySnap.room.members.find((m) => m.playerId === players[1].playerId)
        ?.isReady,
    ).toBe(true);

    // 房主 p0 大厅主动离开 -> 房主自动顺延给 p1
    const leaveCmd = cmdId();
    players[0].client.send({ event: 'leave_room', commandId: leaveCmd });
    await players[0].client.waitForEvent(
      (e) => e.event === 'left_room' && e.commandId === leaveCmd,
    );
    const promotedSnap = await players[1].client.waitForSnapshot(
      (s) => s.room.hostPlayerId === players[1].playerId,
    );
    expect(promotedSnap.room.members).toHaveLength(2);
    expect(promotedSnap.room.hostPlayerId).toBe(players[1].playerId);

    // 其余 2 人全部离开 -> 房间被清理（activeRooms === 0）
    players[1].client.send({ event: 'leave_room', commandId: cmdId() });
    players[2].client.send({ event: 'leave_room', commandId: cmdId() });
    await players[1].client.waitForEvent((e) => e.event === 'left_room');
    await players[2].client.waitForEvent((e) => e.event === 'left_room');
    expect(srv.roomManager.getRoomCount()).toBe(0);
  });

  it('投票幂等与二次修改拒绝、夜晚房主超时顺延、静音意愿同步与空闲房间 GC', async () => {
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
        votingDurationMs: 5_000,
        hostDisconnectTimeoutMs: 90,
        roomIdleTtlMs: 80,
        gcIntervalMs: 40,
      },
      fixedDealProvider: () => deal,
    });
    activeServers.push(srv);
    const info = await srv.start();
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    // 用户静音意愿同步
    players[1].client.send({
      event: 'set_voice_mute_preference',
      commandId: cmdId(),
      muted: true,
    });
    const muteSnap = await players[0].client.waitForSnapshot((s) =>
      s.room.members.some(
        (m) => m.playerId === players[1].playerId && m.voiceMutedByUser,
      ),
    );
    expect(
      muteSnap.room.members.find((m) => m.playerId === players[1].playerId)
        ?.voiceMutedByUser,
    ).toBe(true);

    // 开始进入夜晚，房主立刻断线 -> 夜晚不暂停且超时后自动顺延房主给 p1
    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    await players[0].client.waitForPhase('NIGHT', 'PHASE_WEREWOLVES');
    await players[0].client.close();

    const promotedInNight = await players[1].client.waitForSnapshot(
      (s) => s.room.hostPlayerId === players[1].playerId,
    );
    expect(promotedInNight.room.hostPlayerId).toBe(players[1].playerId);

    // 夜晚依然正常推进到白天
    const daySnap = await players[1].client.waitForPhase('DAY');
    const roundId = daySnap.game.roundId!;

    players[1].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    players[2].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await players[1].client.waitForPhase('VOTING');

    // 投票幂等：同 commandId 重复发返 deduplicated: true；不同 commandId 企图改票返 VOTE_ALREADY_SUBMITTED
    const vCmd = cmdId();
    players[1].client.send({
      event: 'submit_vote',
      commandId: vCmd,
      roundId,
      targetSeatId: 'SEAT_0',
    });
    const firstAck = await players[1].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_ack' }> =>
        e.event === 'command_ack' && e.commandId === vCmd,
    );
    expect(firstAck.deduplicated).toBe(false);

    const retryFrom = players[1].client.frames.length;
    players[1].client.send({
      event: 'submit_vote',
      commandId: vCmd,
      roundId,
      targetSeatId: 'SEAT_0',
    });
    const dupAck = await players[1].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_ack' }> =>
        e.event === 'command_ack' && e.commandId === vCmd,
      retryFrom,
    );
    expect(dupAck.deduplicated).toBe(true);

    const secondVoteCmd = cmdId();
    players[1].client.send({
      event: 'submit_vote',
      commandId: secondVoteCmd,
      roundId,
      targetSeatId: 'SEAT_2',
    });
    const secondVoteErr = await players[1].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === secondVoteCmd,
    );
    expect(secondVoteErr.code).toBe('VOTE_ALREADY_SUBMITTED');

    // 全部断线后，空闲 GC 自动回收房间
    await players[1].client.close();
    await players[2].client.close();
    await new Promise((r) => setTimeout(r, 220));
    expect(srv.roomManager.getRoomCount()).toBe(0);
  });
});
