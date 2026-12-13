/**
 * 完整 6 牌规则矩阵测试（真实 WS 全流程）：
 * 覆盖 0/1/2 狼、孤狼查验、预言家 2 种查验、强盗→捣蛋鬼连环换牌、
 * 1-1-1 平票、2-1 杀狼/杀民、双狼全在中央（好人胜 / 全员失败）、SKIP_ACTION 与再来一局。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { RoleId, SeatId, ServerEvent } from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import {
  RealWsTestClient,
  cmdId,
  setupThreePlayerRoom,
} from './helpers/ws-test-client.js';

const activeServers: AppServerInstance[] = [];
const activeClients: RealWsTestClient[] = [];

async function bootFastServer(deal: readonly RoleId[]) {
  const srv = createAppServer({
    port: 0,
    timing: {
      nightPhaseDurationMs: 90,
      dayDurationMs: 5_000,
      votingDurationMs: 5_000,
      hostDisconnectTimeoutMs: 5_000,
      gcIntervalMs: 0,
    },
    fixedDealProvider: () => deal,
  });
  activeServers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

async function advanceDayAndCastVotes(
  players: [
    { client: RealWsTestClient },
    { client: RealWsTestClient },
    { client: RealWsTestClient },
  ],
  roundId: string,
  votes: [SeatId, SeatId, SeatId],
) {
  players[0].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
  players[1].client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
  await players[0].client.waitForPhase('VOTING');

  for (let i = 0; i < 3; i++) {
    players[i]!.client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: votes[i]!,
    });
  }
  const snap = await players[0].client.waitForPhase('RESOLUTION');
  return snap.game.resolutionResult!;
}

afterEach(async () => {
  for (const c of activeClients.splice(0)) {
    await c.close().catch(() => {});
  }
  for (const s of activeServers.splice(0)) {
    await s.close().catch(() => {});
  }
});

describe('6 牌规则完整矩阵测试', () => {
  it('双狼在玩家位互认，禁止双狼用孤狼技能，2-1 杀掉一只狼 -> 好人阵营胜', async () => {
    const deal: RoleId[] = [
      'WEREWOLF',
      'WEREWOLF',
      'VILLAGER',
      'SEER',
      'ROBBER',
      'TROUBLEMAKER',
    ];
    const { info } = await bootFastServer(deal);
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const wolf0Snap = await players[0].client.waitForPhase(
      'NIGHT',
      'PHASE_WEREWOLVES',
    );
    const wolf1Snap = await players[1].client.waitForPhase(
      'NIGHT',
      'PHASE_WEREWOLVES',
    );
    const roundId = wolf0Snap.game.roundId!;

    // 双方均自动获得队友线索
    expect(
      wolf0Snap.game.myPrivateKnowledge.some((k) => k.kind === 'WOLF_ALLIES'),
    ).toBe(true);
    expect(
      wolf1Snap.game.myPrivateKnowledge.some((k) => k.kind === 'WOLF_ALLIES'),
    ).toBe(true);
    expect(wolf0Snap.game.myActionWindow?.fellowWolfPlayerIds).toEqual([
      players[1].playerId,
    ]);

    // 双狼不得使用孤狼看中央技能
    const badCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: badCmd,
      roundId,
      phaseId: 'PHASE_WEREWOLVES',
      action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_0' },
    });
    const err = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === badCmd,
    );
    expect(err.code).toBe('WRONG_ACTION_TYPE');

    await players[0].client.waitForPhase('DAY');
    // SEAT_0 与 SEAT_2 投 SEAT_1 (狼)，SEAT_1 投 SEAT_2 -> SEAT_1 出局
    const res = await advanceDayAndCastVotes(players, roundId, [
      'SEAT_1',
      'SEAT_2',
      'SEAT_1',
    ]);
    expect(res.deadSeatIds).toEqual(['SEAT_1']);
    expect(res.winningTeams).toEqual(['STRAT_VILLAGE']);
    expect(res.winnerPlayerIds).toEqual([players[2].playerId]);
  });

  it('双狼在玩家位，1-1-1 平票无人出局 -> 狼人阵营胜', async () => {
    const deal: RoleId[] = [
      'WEREWOLF',
      'WEREWOLF',
      'SEER',
      'ROBBER',
      'TROUBLEMAKER',
      'VILLAGER',
    ];
    const { info } = await bootFastServer(deal);
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const daySnap = await players[0].client.waitForPhase('DAY');
    const res = await advanceDayAndCastVotes(players, daySnap.game.roundId!, [
      'SEAT_1',
      'SEAT_2',
      'SEAT_0',
    ]);
    expect(res.deadSeatIds).toEqual([]);
    expect(res.winningTeams).toEqual(['STRAT_WEREWOLF']);
    expect(res.winnerPlayerIds).toEqual([
      players[0].playerId,
      players[1].playerId,
    ]);
  });

  it('预言家两种技能：查 1 玩家与查 2 中央（含非法目标拒绝）', async () => {
    const deal: RoleId[] = [
      'SEER',
      'WEREWOLF',
      'VILLAGER',
      'WEREWOLF',
      'ROBBER',
      'TROUBLEMAKER',
    ];
    const { info } = await bootFastServer(deal);
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const seerSnap = await players[0].client.waitForPhase('NIGHT', 'PHASE_SEER');
    const roundId = seerSnap.game.roundId!;

    // 预言家选两张相同的中央牌 -> TARGETS_MUST_BE_DISTINCT
    const sameCenterCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: sameCenterCmd,
      roundId,
      phaseId: 'PHASE_SEER',
      action: {
        actionType: 'VIEW_TWO_CENTER_CARDS',
        targetSeatId1: 'CENTER_0',
        targetSeatId2: 'CENTER_0',
      },
    });
    const dupErr = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === sameCenterCmd,
    );
    expect(dupErr.code).toBe('TARGETS_MUST_BE_DISTINCT');

    // 预言家查验自己 -> CANNOT_TARGET_SELF；用单人查验选中央牌 -> CANNOT_TARGET_CENTER
    const selfSeerCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: selfSeerCmd,
      roundId,
      phaseId: 'PHASE_SEER',
      action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: 'SEAT_0' },
    });
    const selfSeerErr = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === selfSeerCmd,
    );
    expect(selfSeerErr.code).toBe('CANNOT_TARGET_SELF');

    const centerSeerCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: centerSeerCmd,
      roundId,
      phaseId: 'PHASE_SEER',
      action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: 'CENTER_0' },
    });
    const centerSeerErr = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === centerSeerCmd,
    );
    expect(centerSeerErr.code).toBe('CANNOT_TARGET_CENTER');

    // 合法查验 2 张中央牌
    const validCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: validCmd,
      roundId,
      phaseId: 'PHASE_SEER',
      action: {
        actionType: 'VIEW_TWO_CENTER_CARDS',
        targetSeatId1: 'CENTER_0',
        targetSeatId2: 'CENTER_2',
      },
    });
    const k = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'knowledge_update' }> =>
        e.event === 'knowledge_update' && e.record.kind === 'SEER_CENTER_PEEK',
    );
    expect(k.record.observedCards).toEqual([
      { seatId: 'CENTER_0', roleId: 'WEREWOLF' },
      { seatId: 'CENTER_2', roleId: 'TROUBLEMAKER' },
    ]);

    await players[0].client.waitForPhase('DAY');
    // 2-1 误杀村民 SEAT_2 -> 狼人 SEAT_1 获胜
    const res = await advanceDayAndCastVotes(players, roundId, [
      'SEAT_2',
      'SEAT_2',
      'SEAT_1',
    ]);
    expect(res.deadSeatIds).toEqual(['SEAT_2']);
    expect(res.winningTeams).toEqual(['STRAT_WEREWOLF']);
    expect(res.winnerPlayerIds).toEqual([players[1].playerId]);
    // 预言家查看单个其他玩家底牌
    const seerPlayerDeal: RoleId[] = [
      'SEER',
      'WEREWOLF',
      'ROBBER',
      'WEREWOLF',
      'TROUBLEMAKER',
      'VILLAGER',
    ];
    const { info: info2 } = await bootFastServer(seerPlayerDeal);
    const { players: p2 } = await setupThreePlayerRoom(info2.wsUrl);
    activeClients.push(...p2.map((p) => p.client));
    p2[0].client.send({ event: 'start_game', commandId: cmdId() });
    const seer2Snap = await p2[0].client.waitForPhase('NIGHT', 'PHASE_SEER');
    p2[0].client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId: seer2Snap.game.roundId!,
      phaseId: 'PHASE_SEER',
      action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: 'SEAT_1' },
    });
    const playerPeek = await p2[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'knowledge_update' }> =>
        e.event === 'knowledge_update' && e.record.kind === 'SEER_PLAYER_PEEK',
    );
    expect(playerPeek.record.observedCards).toEqual([
      { seatId: 'SEAT_1', roleId: 'WEREWOLF' },
    ]);
  });

  it('强盗换狼后再被捣蛋鬼换走：强盗记忆保持「换得狼人」快照，最终胜负严格按实际底牌结算', async () => {
    // 初始：SEAT_0=ROBBER, SEAT_1=WEREWOLF, SEAT_2=TROUBLEMAKER
    const deal: RoleId[] = [
      'ROBBER',
      'WEREWOLF',
      'TROUBLEMAKER',
      'WEREWOLF',
      'SEER',
      'VILLAGER',
    ];
    const { info } = await bootFastServer(deal);
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });

    // 强盗（SEAT_0）与狼人（SEAT_1）换牌 -> 此时 SEAT_0=WEREWOLF, SEAT_1=ROBBER
    const robberSnap = await players[0].client.waitForPhase(
      'NIGHT',
      'PHASE_ROBBER',
    );
    const roundId = robberSnap.game.roundId!;
    players[0].client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId,
      phaseId: 'PHASE_ROBBER',
      action: {
        actionType: 'SWAP_WITH_PLAYER_THEN_PEEK',
        targetSeatId: 'SEAT_1',
      },
    });
    const robberKnowledge = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'knowledge_update' }> =>
        e.event === 'knowledge_update' && e.record.kind === 'ROBBER_SWAP',
    );
    expect(robberKnowledge.record.observedCards).toEqual([
      { seatId: 'SEAT_0', roleId: 'WEREWOLF' },
    ]);

    // 捣蛋鬼（SEAT_2）盲换 SEAT_0 与 SEAT_1 -> 换回 SEAT_0=ROBBER, SEAT_1=WEREWOLF！
    await players[2].client.waitForPhase('NIGHT', 'PHASE_TROUBLEMAKER');
    players[2].client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId,
      phaseId: 'PHASE_TROUBLEMAKER',
      action: {
        actionType: 'SWAP_TWO_OTHER_PLAYERS',
        targetSeatId1: 'SEAT_0',
        targetSeatId2: 'SEAT_1',
      },
    });
    const tmKnowledge = await players[2].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'knowledge_update' }> =>
        e.event === 'knowledge_update' &&
        e.record.kind === 'TROUBLEMAKER_SWAP',
    );
    expect(tmKnowledge.record.observedCards).toEqual([]);
    expect(tmKnowledge.record.swappedSeats).toEqual(['SEAT_0', 'SEAT_1']);

    // 进入白天：验证强盗的个人记忆没有被捣蛋鬼回溯改写！
    const robberDaySnap = await players[0].client.waitForPhase('DAY');
    expect(robberDaySnap.game.myInitialRole).toBe('ROBBER');
    expect(robberDaySnap.game.myPrivateKnowledge).toHaveLength(1);
    expect(robberDaySnap.game.myPrivateKnowledge[0]?.observedCards).toEqual([
      { seatId: 'SEAT_0', roleId: 'WEREWOLF' },
    ]);

    // 投票：大家投死 SEAT_0（以为他是狼，但实际上他已被换回 ROBBER，真正狼人是 SEAT_1！）
    const res = await advanceDayAndCastVotes(players, roundId, [
      'SEAT_1',
      'SEAT_0',
      'SEAT_0',
    ]);
    expect(res.swapHistory).toHaveLength(2);
    expect(res.swapHistory[0]?.actorInitialRole).toBe('ROBBER');
    expect(res.swapHistory[1]?.actorInitialRole).toBe('TROUBLEMAKER');

    // 最终底牌：SEAT_0=ROBBER（初始 ROBBER）, SEAT_1=WEREWOLF（初始 WEREWOLF）
    const seat0Board = res.finalBoard.find((s) => s.seatId === 'SEAT_0')!;
    const seat1Board = res.finalBoard.find((s) => s.seatId === 'SEAT_1')!;
    expect(seat0Board.finalRoleId).toBe('ROBBER');
    expect(seat1Board.finalRoleId).toBe('WEREWOLF');

    // 因为出局的是 ROBBER 而真正狼人 SEAT_1 存活 -> 狼人阵营（SEAT_1）胜！
    expect(res.deadSeatIds).toEqual(['SEAT_0']);
    expect(res.winningTeams).toEqual(['STRAT_WEREWOLF']);
    expect(res.winnerPlayerIds).toEqual([players[1].playerId]);
  });

  it('双狼全在中央 + 1-1-1 平票无人出局 -> 好人阵营全员胜', async () => {
    const deal: RoleId[] = [
      'SEER',
      'ROBBER',
      'TROUBLEMAKER',
      'WEREWOLF',
      'WEREWOLF',
      'VILLAGER',
    ];
    const { info } = await bootFastServer(deal);
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const daySnap = await players[0].client.waitForPhase('DAY');
    const res = await advanceDayAndCastVotes(players, daySnap.game.roundId!, [
      'SEAT_1',
      'SEAT_2',
      'SEAT_0',
    ]);
    expect(res.deadSeatIds).toEqual([]);
    expect(res.winningTeams).toEqual(['STRAT_VILLAGE']);
    expect(res.winnerPlayerIds).toEqual([
      players[0].playerId,
      players[1].playerId,
      players[2].playerId,
    ]);
  });

  it('双狼全在中央 + 2-1 误杀一名好人 -> 全员失败 (winningTeams=[])', async () => {
    const deal: RoleId[] = [
      'SEER',
      'ROBBER',
      'VILLAGER',
      'WEREWOLF',
      'WEREWOLF',
      'TROUBLEMAKER',
    ];
    const { info } = await bootFastServer(deal);
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const daySnap = await players[0].client.waitForPhase('DAY');
    const res = await advanceDayAndCastVotes(players, daySnap.game.roundId!, [
      'SEAT_2',
      'SEAT_2',
      'SEAT_0',
    ]);
    expect(res.deadSeatIds).toEqual(['SEAT_2']);
    expect(res.winningTeams).toEqual([]);
    expect(res.winnerPlayerIds).toEqual([]);
    expect(res.summaryZh).toContain('全员失败');
  });

  it('支持 SKIP_ACTION 及结算后房主 return_to_lobby 开启新一局（轮次隔离）', async () => {
    const deal: RoleId[] = [
      'SEER',
      'WEREWOLF',
      'ROBBER',
      'WEREWOLF',
      'TROUBLEMAKER',
      'VILLAGER',
    ];
    const { info } = await bootFastServer(deal);
    const { players } = await setupThreePlayerRoom(info.wsUrl);
    activeClients.push(...players.map((p) => p.client));

    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const seerSnap = await players[0].client.waitForPhase('NIGHT', 'PHASE_SEER');
    const round1Id = seerSnap.game.roundId!;

    // 预言家主动跳过
    const skipCmd = cmdId();
    players[0].client.send({
      event: 'submit_night_action',
      commandId: skipCmd,
      roundId: round1Id,
      phaseId: 'PHASE_SEER',
      action: { actionType: 'SKIP_ACTION' },
    });
    const skipAck = await players[0].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_ack' }> =>
        e.event === 'command_ack' && e.commandId === skipCmd,
    );
    expect(skipAck.ok).toBe(true);

    await players[0].client.waitForPhase('DAY');
    await advanceDayAndCastVotes(players, round1Id, [
      'SEAT_1',
      'SEAT_0',
      'SEAT_1',
    ]);

    // 非房主尝试 return_to_lobby 被拒
    const nonHostCmd = cmdId();
    players[1].client.send({
      event: 'return_to_lobby',
      commandId: nonHostCmd,
      roundId: round1Id,
    });
    const hostErr = await players[1].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === nonHostCmd,
    );
    expect(hostErr.code).toBe('HOST_ONLY');

    // 房主返回大厅并开始第二局
    const backIdx = players[0].client.frames.length;
    players[0].client.send({
      event: 'return_to_lobby',
      commandId: cmdId(),
      roundId: round1Id,
    });
    await players[0].client.waitForPhase('LOBBY', undefined, backIdx);

    const start2Idx = players[0].client.frames.length;
    players[0].client.send({ event: 'start_game', commandId: cmdId() });
    const round2Snap = await players[0].client.waitForPhase(
      'NIGHT',
      'PHASE_WEREWOLVES',
      start2Idx,
    );
    expect(round2Snap.game.roundId).not.toBe(round1Id);

    // 使用第 1 局的旧 roundId 发命令 -> STALE_ROUND
    const staleCmd = cmdId();
    players[1].client.send({
      event: 'submit_night_action',
      commandId: staleCmd,
      roundId: round1Id,
      phaseId: 'PHASE_WEREWOLVES',
      action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_0' },
    });
    const staleErr = await players[1].client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === staleCmd,
    );
    expect(staleErr.code).toBe('STALE_ROUND');
  });
});
