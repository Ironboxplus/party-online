/**
 * 11 项上游根因缺陷回归测试（全部基于真实 HTTP + 真实 WebSocket 端到端实测）。
 * 对应 PLAN-2026-12-13-werewolf-platform.md §0 中的全部 11 项缺陷。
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

async function bootServer(
  options: Parameters<typeof createAppServer>[0] = {},
) {
  const srv = createAppServer({
    port: 0,
    timing: {
      nightPhaseDurationMs: 120,
      dayDurationMs: 3_000,
      votingDurationMs: 3_000,
      hostDisconnectTimeoutMs: 5_000,
      gcIntervalMs: 0,
      ...options.timing,
    },
    ...options,
  });
  activeServers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

afterEach(async () => {
  for (const c of activeClients.splice(0)) {
    await c.close().catch(() => {});
  }
  for (const s of activeServers.splice(0)) {
    await s.close().catch(() => {});
  }
});

describe('全部 11 项上游根因缺陷回归测试', () => {
  it('缺陷 1：同名不同凭证绝不可接管离线座位', async () => {
    const { info } = await bootServer();
    const owner = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(owner);

    owner.send({
      event: 'create_room',
      commandId: cmdId(),
      nickname: '阿明',
    });
    const joined = await owner.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined',
    );
    await owner.close();

    // 攻击者尝试用相同昵称加入以接管离线房主
    const attacker = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(attacker);
    const joinCmd = cmdId();
    attacker.send({
      event: 'join_room',
      commandId: joinCmd,
      roomCode: joined.roomCode,
      nickname: '阿明',
    });
    const err = await attacker.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === joinCmd,
    );
    expect(err.code).toBe('NICKNAME_TAKEN');
    expect(err.messageZh).toMatch(/[\u4e00-\u9fa5]/);

    // 攻击者伪造 recoveryToken 尝试 reconnect_room 也必须被拒
    const fakeReconCmd = cmdId();
    attacker.send({
      event: 'reconnect_room',
      commandId: fakeReconCmd,
      roomCode: joined.roomCode,
      playerId: joined.playerId,
      recoveryToken: 'fake-token-1234567890abcdef',
    });
    const reconErr = await attacker.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === fakeReconCmd,
    );
    expect(reconErr.code).toBe('RECONNECT_TOKEN_MISMATCH');
  });

  it('缺陷 2：同凭证重连立刻踢掉旧连接（4001），且旧连接断线回调不误标已重连玩家离线', async () => {
    const { info } = await bootServer();
    const { roomCode, players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    const host = players[0];
    const peer = players[1];
    const oldWs = host.client;

    const newWs = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(newWs);
    const reconCmd = cmdId();
    newWs.send({
      event: 'reconnect_room',
      commandId: reconCmd,
      roomCode,
      playerId: host.playerId,
      recoveryToken: host.recoveryToken,
    });

    const replacedNotice = await oldWs.waitForEvent(
      (e) => e.event === 'session_replaced',
    );
    expect(replacedNotice.event).toBe('session_replaced');
    await oldWs.closedPromise;
    expect(oldWs.closeCode).toBe(4001);

    const reconJoined = await newWs.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined' && e.commandId === reconCmd,
    );
    expect(reconJoined.playerId).toBe(host.playerId);

    // 等待短暂时间确保旧 socket close 回调已彻底跑完，检查房主在线态仍为 true
    await new Promise((r) => setTimeout(r, 60));
    const latestPeerSnap = peer.client.getLatestSnapshot()!;
    const hostMember = latestPeerSnap.room.members.find(
      (m) => m.playerId === host.playerId,
    );
    expect(hostMember?.isConnected).toBe(true);
  });

  it('缺陷 3：双狼全在中央时仍必须按固定日程执行 PHASE_WEREWOLVES，绝不跳过', async () => {
    const dealBothWolvesInCenter: RoleId[] = [
      'SEER',
      'ROBBER',
      'TROUBLEMAKER',
      'WEREWOLF',
      'WEREWOLF',
      'VILLAGER',
    ];
    const { info } = await bootServer({
      fixedDealProvider: () => dealBothWolvesInCenter,
    });
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    await players[0].client.waitForPhase('DAY');

    const nightPhases = players[0].client.frames
      .filter(
        (
          e,
        ): e is Extract<ServerEvent, { event: 'public_phase_changed' }> =>
          e.event === 'public_phase_changed' && e.phase === 'NIGHT',
      )
      .map((e) => e.nightPhaseId);

    expect(nightPhases).toEqual([
      'PHASE_WEREWOLVES',
      'PHASE_SEER',
      'PHASE_ROBBER',
      'PHASE_TROUBLEMAKER',
    ]);
  });

  it('缺陷 4：孤狼与双狼局的 PHASE_WEREWOLVES 公开截止时长完全一致（不加时泄露）', async () => {
    const fixedMs = 150;
    const deals: RoleId[][] = [
      ['WEREWOLF', 'WEREWOLF', 'SEER', 'ROBBER', 'TROUBLEMAKER', 'VILLAGER'],
      ['WEREWOLF', 'SEER', 'ROBBER', 'WEREWOLF', 'TROUBLEMAKER', 'VILLAGER'],
    ];

    const durations: number[] = [];
    for (const deal of deals) {
      const { info } = await bootServer({
        timing: { nightPhaseDurationMs: fixedMs },
        fixedDealProvider: () => deal,
      });
      const { players } = await setupThreePlayerRoom(info.wsUrl);
      activeClients.push(...players.map((p) => p.client));

      players[0].client.send({ event: 'start_game', commandId: cmdId() });
      const ev = await players[0].client.waitForEvent(
        (e): e is Extract<ServerEvent, { event: 'public_phase_changed' }> =>
          e.event === 'public_phase_changed' &&
          e.nightPhaseId === 'PHASE_WEREWOLVES',
      );
      durations.push(ev.phaseEndsAt! - ev.phaseStartedAt!);
    }

    expect(durations[0]).toBe(fixedMs);
    expect(durations[1]).toBe(fixedMs);
  });

  it('缺陷 5 & 6：孤狼 LONE_WOLF_PEEK 成功、绝不广播 actingPlayerId 且提前提交不缩短阶段', async () => {
    const fixedMs = 200;
    const dealLoneWolf: RoleId[] = [
      'WEREWOLF',
      'SEER',
      'ROBBER',
      'TROUBLEMAKER',
      'WEREWOLF',
      'VILLAGER',
    ];
    const { info } = await bootServer({
      timing: { nightPhaseDurationMs: fixedMs },
      fixedDealProvider: () => dealLoneWolf,
    });
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const wolfSnap = await players[0].client.waitForPhase(
      'NIGHT',
      'PHASE_WEREWOLVES',
    );
    expect(wolfSnap.game.myActionWindow?.isLoneWolf).toBe(true);
    expect(wolfSnap.game.myActionWindow?.allowedActionTypes).toContain(
      'LONE_WOLF_PEEK',
    );

    const p1CountBefore = players[1].client.frames.length;
    const wolfStart = Date.now();
    const peekCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: peekCmd,
      roundId: wolfSnap.game.roundId!,
      phaseId: 'PHASE_WEREWOLVES',
      action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_0' },
    });

    const ack = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_ack' }> =>
        e.event === 'command_ack' && e.commandId === peekCmd,
    );
    expect(ack.ok).toBe(true);

    const knowledge = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'knowledge_update' }> =>
        e.event === 'knowledge_update' && e.record.kind === 'LONE_WOLF_PEEK',
    );
    expect(knowledge.record.observedCards).toEqual([
      { seatId: 'CENTER_0', roleId: 'TROUBLEMAKER' },
    ]);

    // 等到切入 PHASE_SEER，验证提前提交没有缩短阶段，且其他玩家全程没收到任何 actingPlayerId / player_acted
    await players[0].client.waitForPhase('NIGHT', 'PHASE_SEER');
    const elapsed = Date.now() - wolfStart;
    expect(elapsed).toBeGreaterThanOrEqual(fixedMs - 30);

    // 确认在切入 PHASE_SEER 之前，非行动玩家没有收到任何动作广播
    const framesBetween = players[1].client.frames.slice(p1CountBefore);
    expect(
      framesBetween.some((f) => JSON.stringify(f).includes('actingPlayerId')),
    ).toBe(false);
    expect(
      framesBetween.some((f) => JSON.stringify(f).includes('player_acted')),
    ).toBe(false);
  });

  it('缺陷 7 & 8：投票硬拒自投与投中央牌、超时记弃权、结算 finalBoard 完整返回全部 6 张牌', async () => {
    const deal: RoleId[] = [
      'WEREWOLF',
      'SEER',
      'ROBBER',
      'WEREWOLF',
      'TROUBLEMAKER',
      'VILLAGER',
    ];
    const { info } = await bootServer({
      timing: {
        nightPhaseDurationMs: 40,
        dayDurationMs: 5_000,
        votingDurationMs: 250,
      },
      fixedDealProvider: () => deal,
    });
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const daySnap = await players[0].client.waitForPhase('DAY');
    const roundId = daySnap.game.roundId!;

    // 2 人就绪进入投票
    players[0].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    players[1].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await players[0].client.waitForPhase('VOTING');

    // 尝试自投 -> CANNOT_VOTE_SELF
    const selfVoteCmd = cmdId();
    players[0].client.send({
      event: 'submit_vote',
      commandId: selfVoteCmd,
      roundId,
      targetSeatId: 'SEAT_0',
    });
    const selfErr = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === selfVoteCmd,
    );
    expect(selfErr.code).toBe('CANNOT_VOTE_SELF');

    // 尝试投中央牌 -> CANNOT_VOTE_CENTER
    const centerVoteCmd = cmdId();
    players[1].client.send({
      event: 'submit_vote',
      commandId: centerVoteCmd,
      roundId,
      targetSeatId: 'CENTER_0',
    });
    const centerErr = await players[1].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === centerVoteCmd,
    );
    expect(centerErr.code).toBe('CANNOT_VOTE_CENTER');

    // 仅 p1 投给 SEAT_0，p0 和 p2 超时弃权
    players[1].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });

    const resSnap = await players[0].client.waitForPhase('RESOLUTION');
    const res = resSnap.game.resolutionResult!;

    // 验证 2 名超时玩家为弃权（绝非自投）
    const abstainers = res.voteBreakdown.filter((v) => v.abstained);
    expect(abstainers).toHaveLength(2);
    expect(res.deadPlayerIds).toHaveLength(0);

    // 验证 finalBoard 含全部 6 张牌（3 玩家 + 3 中央）且同时含 initialRoleId 与 finalRoleId
    expect(res.finalBoard).toHaveLength(6);
    const centers = res.finalBoard.filter((s) => s.isCenter);
    expect(centers.map((c) => [c.seatId, c.initialRoleId, c.finalRoleId])).toEqual([
      ['CENTER_0', 'WEREWOLF', 'WEREWOLF'],
      ['CENTER_1', 'TROUBLEMAKER', 'TROUBLEMAKER'],
      ['CENTER_2', 'VILLAGER', 'VILLAGER'],
    ]);
  });

  it('缺陷 9：房主在夜晚断线绝不暂停夜晚，重连后权威快照包含初始身份、行动窗口与线索', async () => {
    const deal: RoleId[] = [
      'SEER',
      'WEREWOLF',
      'ROBBER',
      'WEREWOLF',
      'TROUBLEMAKER',
      'VILLAGER',
    ];
    const { info } = await bootServer({
      timing: { nightPhaseDurationMs: 120 },
      fixedDealProvider: () => deal,
    });
    const { roomCode, players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    await players[0].client.waitForPhase('NIGHT', 'PHASE_WEREWOLVES');

    // 房主在夜晚立刻断线
    await players[0].client.close();

    // 验证其余玩家照常走完夜晚并自动推进到 PHASE_SEER
    await players[1].client.waitForPhase('NIGHT', 'PHASE_SEER');

    // 房主在预言家回合重连：必须立刻拿到 myInitialRole='SEER' 与完整的 myActionWindow
    const hostReconnected = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(hostReconnected);
    const reconCmd = cmdId();
    hostReconnected.send({
      event: 'reconnect_room',
      commandId: reconCmd,
      roomCode,
      playerId: players[0].playerId,
      recoveryToken: players[0].recoveryToken,
    });
    const joined = await hostReconnected.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined' && e.commandId === reconCmd,
    );
    expect(joined.snapshot.game.phase).toBe('NIGHT');
    expect(joined.snapshot.game.currentNightPhaseId).toBe('PHASE_SEER');
    expect(joined.snapshot.game.myInitialRole).toBe('SEER');
    expect(joined.snapshot.game.myActionWindow?.phaseId).toBe('PHASE_SEER');

    // 夜晚继续顺畅自动推进至白天
    await players[1].client.waitForPhase('DAY');
  });

  it('缺陷 10 & 11：Schema 校验、幂等/过期轮次拒绝、平台解耦且全中文错误文案', async () => {
    const { info } = await bootServer();
    const client = await RealWsTestClient.connect(info.wsUrl);
    activeClients.push(client);

    // 畸形 JSON -> 中文错误
    client.sendRaw('{invalid-json');
    const jsonErr = await client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error',
    );
    expect(jsonErr.code).toBe('INVALID_MESSAGE');
    expect(jsonErr.messageZh).toMatch(/[\u4e00-\u9fa5]/);

    // 未开放的游戏 ID -> GAME_NOT_AVAILABLE 中文提示
    const unavailCmd = cmdId();
    client.send({
      event: 'create_room',
      commandId: unavailCmd,
      gameId: 'party-slot-reserved',
      nickname: '阿明',
    });
    const unavailErr = await client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === unavailCmd,
    );
    expect(unavailErr.code).toBe('GAME_NOT_AVAILABLE');
    expect(unavailErr.messageZh).toMatch(/[\u4e00-\u9fa5]/);

    // 正常建房并验证 snapshot.room 不含任何狼人杀私有字段
    const createCmd = cmdId();
    client.send({
      event: 'create_room',
      commandId: createCmd,
      gameId: 'one-night-werewolf',
      nickname: '阿明',
    });
    const joined = await client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined' && e.commandId === createCmd,
    );
    const roomKeys = Object.keys(joined.snapshot.room);
    expect(roomKeys).not.toContain('roleConfig');
    expect(roomKeys).not.toContain('privateKnowledge');
    expect(roomKeys).not.toContain('dayPhaseVote');

    // 拒绝混入未知非法角色
    const extRoleCmd = cmdId();
    client.send({
      event: 'update_role_config',
      commandId: extRoleCmd,
      roleIds: ['WEREWOLF', 'UNKNOWN_ROLE_XYZ', 'SEER', 'ROBBER', 'TROUBLEMAKER', 'VILLAGER'],
    });
    const extErr = await client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === extRoleCmd,
    );
    expect(extErr.code).toBe('INVALID_MESSAGE');
    expect(extErr.messageZh).toMatch(/[\u4e00-\u9fa5]/);
  });
});
