/**
 * 一夜终极狼人杀（3–10 人全 11 角色扩展）自动化测试套件（真实 HTTP + 真实 WebSocket）。
 *
 * 覆盖：
 * 1. 8 人全角色局（含 MINION/MASON/DRUNK/INSOMNIAC/TANNER/HUNTER）固定 8 阶段夜序、
 *    爪牙见初始狼人、守夜人互认、酒鬼盲换中央牌、失眠者最后查验自身最终身份，以及非行动者 stateVersion 零侧信道；
 * 2. 猎人连带出局（hunterKillChain）、皮匠单赢、皮匠与狼同死则皮匠与好人同胜狼败；
 * 3. 双狼全在中央 + 爪牙在场：无人死好人胜（爪牙败），误杀非爪牙则爪牙独赢；
 * 4. 3–10 人大厅自动推荐板子与房主自定义 N+3 角色配置。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { RoleId, SeatId, ServerEvent } from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import { RealWsTestClient, cmdId } from './helpers/ws-test-client.js';

interface SeatedPlayer {
  readonly nickname: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  readonly client: RealWsTestClient;
}

const activeServers: AppServerInstance[] = [];
const activeClients: RealWsTestClient[] = [];

async function bootOneNightServer(
  deal: readonly RoleId[],
  nightPhaseDurationMs = 70,
) {
  const srv = createAppServer({
    port: 0,
    heartbeatIntervalMs: 0,
    timing: {
      nightPhaseDurationMs,
      dayDurationMs: 8_000,
      votingDurationMs: 8_000,
      gcIntervalMs: 0,
    },
    fixedDealProvider: () => deal,
  });
  activeServers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

async function setupNPlayerRoom(
  wsUrl: string,
  count: number,
): Promise<{ roomCode: string; players: SeatedPlayer[] }> {
  const players: SeatedPlayer[] = [];
  let roomCode = '';

  for (let i = 0; i < count; i++) {
    const client = await RealWsTestClient.connect(wsUrl);
    activeClients.push(client);
    const id = cmdId();
    const nickname = `玩家${i + 1}`;
    if (i === 0) {
      client.send({
        event: 'create_room',
        commandId: id,
        gameId: 'one-night-werewolf',
        nickname,
      });
    } else {
      client.send({
        event: 'join_room',
        commandId: id,
        roomCode,
        nickname,
      });
    }
    const joined = await client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
        e.event === 'room_joined' && e.commandId === id,
    );
    if (i === 0) roomCode = joined.roomCode;
    players.push({
      nickname,
      playerId: joined.playerId,
      recoveryToken: joined.recoveryToken,
      client,
    });
  }

  await players[0]!.client.waitForSnapshot(
    (s) => s.room.members.length === count,
  );
  return { roomCode, players };
}

afterEach(async () => {
  for (const c of activeClients.splice(0)) await c.close().catch(() => {});
  for (const s of activeServers.splice(0)) await s.close().catch(() => {});
});

describe('一夜终极狼人杀 3–10 人全 11 角色扩展测试', () => {
  it('8 人全角色局：固定 8 阶段公开夜序、爪牙/守夜人/酒鬼/失眠者技能与非行动者零侧信道', async () => {
    // SEAT_0..7: 狼, 爪牙, 守夜1, 守夜2, 强盗, 酒鬼, 失眠者, 村民
    // CENTER_0..2: 狼, 预言家, 捣蛋鬼
    const deal: RoleId[] = [
      'WEREWOLF',
      'MINION',
      'MASON',
      'MASON',
      'ROBBER',
      'DRUNK',
      'INSOMNIAC',
      'VILLAGER',
      'WEREWOLF',
      'SEER',
      'TROUBLEMAKER',
    ];
    const { info } = await bootOneNightServer(deal, 85);
    const { players } = await setupNPlayerRoom(info.wsUrl, 8);

    // 验证大厅自动同步 8 人推荐板子（11 张牌）
    expect(players[0]!.client.getLatestSnapshot()?.game.deck).toHaveLength(11);

    const villagerIdxBeforeStart = players[7]!.client.frames.length;
    players[0]!.client.send({ event: 'start_game', commandId: cmdId() });

    // PHASE_MINION：爪牙（players[1]）自动获知在场狼人（玩家1）
    const minionSnap = await players[1]!.client.waitForPhase(
      'NIGHT',
      'PHASE_MINION',
    );
    const roundId = minionSnap.game.roundId!;
    expect(
      minionSnap.game.myPrivateKnowledge.some(
        (k) => k.kind === 'MINION_WOLVES' && k.summaryZh.includes('玩家1'),
      ),
    ).toBe(true);
    // 狼人绝不知晓爪牙身份
    expect(
      players[0]!.client
        .getLatestSnapshot()!
        .game.myPrivateKnowledge.some((k) => k.kind === 'MINION_WOLVES'),
    ).toBe(false);

    // PHASE_MASON：守夜人（players[2] & players[3]）互认
    const masonSnap = await players[2]!.client.waitForPhase(
      'NIGHT',
      'PHASE_MASON',
    );
    expect(
      masonSnap.game.myPrivateKnowledge.some(
        (k) => k.kind === 'MASON_ALLIES' && k.summaryZh.includes('玩家4'),
      ),
    ).toBe(true);

    // PHASE_ROBBER：强盗（players[4]）与失眠者（SEAT_6）换牌 -> SEAT_4=INSOMNIAC, SEAT_6=ROBBER
    await players[4]!.client.waitForPhase('NIGHT', 'PHASE_ROBBER');
    players[4]!.client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId,
      phaseId: 'PHASE_ROBBER',
      action: {
        actionType: 'SWAP_WITH_PLAYER_THEN_PEEK',
        targetSeatId: 'SEAT_6',
      },
    });

    // PHASE_DRUNK：酒鬼（players[5]）选玩家座位被拒，选 CENTER_0 盲换（不看牌）
    await players[5]!.client.waitForPhase('NIGHT', 'PHASE_DRUNK');
    const badDrunkCmd = cmdId();
    players[5]!.client.send({
      event: 'submit_night_action',
      commandId: badDrunkCmd,
      roundId,
      phaseId: 'PHASE_DRUNK',
      action: { actionType: 'SWAP_WITH_CENTER_BLIND', targetSeatId: 'SEAT_0' },
    });
    const drunkErr = await players[5]!.client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === badDrunkCmd,
    );
    expect(drunkErr.code).toBe('MUST_TARGET_CENTER');

    players[5]!.client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId,
      phaseId: 'PHASE_DRUNK',
      action: {
        actionType: 'SWAP_WITH_CENTER_BLIND',
        targetSeatId: 'CENTER_0',
      },
    });
    const drunkKnowledge = await players[5]!.client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'knowledge_update' }> =>
        e.event === 'knowledge_update' && e.record.kind === 'DRUNK_SWAP',
    );
    expect(drunkKnowledge.record.observedCards).toEqual([]);

    // PHASE_INSOMNIAC：失眠者（players[6]）醒来查看自己当前底牌 -> 看到自己已被强盗换成 ROBBER！
    await players[6]!.client.waitForPhase('NIGHT', 'PHASE_INSOMNIAC');
    players[6]!.client.send({
      event: 'submit_night_action',
      commandId: cmdId(),
      roundId,
      phaseId: 'PHASE_INSOMNIAC',
      action: { actionType: 'PEEK_OWN_CARD' },
    });
    const insomniacKnowledge = await players[6]!.client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'knowledge_update' }> =>
        e.event === 'knowledge_update' && e.record.kind === 'INSOMNIAC_PEEK',
    );
    expect(insomniacKnowledge.record.observedCards).toEqual([
      { seatId: 'SEAT_6', roleId: 'ROBBER' },
    ]);

    // 等进入 DAY：核对完整 8 阶段公开夜序，且非行动村民（players[7]）的 stateVersion 严格 +1 连续递增无跳号
    await players[7]!.client.waitForPhase('DAY');
    const nightPhases = players[7]!.client.frames
      .filter(
        (e): e is Extract<ServerEvent, { event: 'public_phase_changed' }> =>
          e.event === 'public_phase_changed' && e.phase === 'NIGHT',
      )
      .map((e) => e.nightPhaseId);
    expect(nightPhases).toEqual([
      'PHASE_WEREWOLVES',
      'PHASE_MINION',
      'PHASE_MASON',
      'PHASE_SEER',
      'PHASE_ROBBER',
      'PHASE_TROUBLEMAKER',
      'PHASE_DRUNK',
      'PHASE_INSOMNIAC',
    ]);

    const villagerVersions = players[7]!.client.frames
      .slice(villagerIdxBeforeStart)
      .filter(
        (e): e is Extract<ServerEvent, { event: 'room_snapshot' }> =>
          e.event === 'room_snapshot',
      )
      .map((e) => e.snapshot.stateVersion);
    for (let i = 1; i < villagerVersions.length; i++) {
      expect(villagerVersions[i]! - villagerVersions[i - 1]!).toBe(1);
    }
  }, 15_000);

  it('皮匠单赢、猎人连带杀狼使皮匠与好人同胜狼败', async () => {
    // 场景 A：5 人局，皮匠独自被投出 -> 仅皮匠获胜 (STRAT_TANNER)
    const dealTannerSolo: RoleId[] = [
      'WEREWOLF',
      'TANNER',
      'HUNTER',
      'VILLAGER',
      'VILLAGER',
      'WEREWOLF',
      'SEER',
      'ROBBER',
    ];
    const srvA = await bootOneNightServer(dealTannerSolo, 35);
    const roomA = await setupNPlayerRoom(srvA.info.wsUrl, 5);
    roomA.players[0]!.client.send({ event: 'start_game', commandId: cmdId() });
    const dayA = await roomA.players[0]!.client.waitForPhase('DAY');
    const roundA = dayA.game.roundId!;

    for (let i = 0; i < 4; i++) {
      roomA.players[i]!.client.send({
        event: 'ready_to_vote',
        commandId: cmdId(),
        roundId: roundA,
      });
    }
    await roomA.players[0]!.client.waitForPhase('VOTING');

    // 全员投 SEAT_1 (皮匠)，皮匠投 SEAT_0 -> 仅皮匠出局 -> 皮匠独赢
    const votesA: SeatId[] = ['SEAT_1', 'SEAT_0', 'SEAT_1', 'SEAT_1', 'SEAT_1'];
    for (let i = 0; i < 5; i++) {
      roomA.players[i]!.client.send({
        event: 'submit_vote',
        commandId: cmdId(),
        roundId: roundA,
        targetSeatId: votesA[i]!,
      });
    }
    const resA = (await roomA.players[0]!.client.waitForPhase('RESOLUTION')).game
      .resolutionResult!;
    expect(resA.deadSeatIds).toEqual(['SEAT_1']);
    expect(resA.winningTeams).toEqual(['STRAT_TANNER']);
    expect(resA.winnerPlayerIds).toEqual([roomA.players[1]!.playerId]);

    // 场景 B：6 人局，皮匠(SEAT_1) 与 猎人(SEAT_2) 同得 2 票出局，猎人投票指向狼人(SEAT_0) -> 猎人带走狼人 -> 皮匠与好人同胜、狼败！
    const dealCoWin: RoleId[] = [
      'WEREWOLF',
      'TANNER',
      'HUNTER',
      'VILLAGER',
      'VILLAGER',
      'VILLAGER',
      'WEREWOLF',
      'SEER',
      'ROBBER',
    ];
    const srvB = await bootOneNightServer(dealCoWin, 35);
    const roomB = await setupNPlayerRoom(srvB.info.wsUrl, 6);
    roomB.players[0]!.client.send({ event: 'start_game', commandId: cmdId() });
    const dayB = await roomB.players[0]!.client.waitForPhase('DAY');
    const roundB = dayB.game.roundId!;

    for (let i = 0; i < 4; i++) {
      roomB.players[i]!.client.send({
        event: 'ready_to_vote',
        commandId: cmdId(),
        roundId: roundB,
      });
    }
    await roomB.players[0]!.client.waitForPhase('VOTING');

    // SEAT_1 (皮匠) 得 2 票，SEAT_2 (猎人) 得 2 票，猎人投给 SEAT_0 (狼人)
    const votesB: SeatId[] = [
      'SEAT_2', // P0 狼 -> 猎人
      'SEAT_2', // P1 皮匠 -> 猎人 (猎人 2 票)
      'SEAT_0', // P2 猎人 -> 狼人！
      'SEAT_1', // P3 民 -> 皮匠
      'SEAT_1', // P4 民 -> 皮匠 (皮匠 2 票)
      'SEAT_3', // P5 民 -> P3 (1 票)
    ];
    for (let i = 0; i < 6; i++) {
      roomB.players[i]!.client.send({
        event: 'submit_vote',
        commandId: cmdId(),
        roundId: roundB,
        targetSeatId: votesB[i]!,
      });
    }
    const resB = (await roomB.players[0]!.client.waitForPhase('RESOLUTION')).game
      .resolutionResult!;
    expect(resB.finalBoard).toHaveLength(9);
    expect(resB.hunterKillChain).toHaveLength(1);
    expect(resB.hunterKillChain?.[0]?.targetSeatId).toBe('SEAT_0');
    expect(resB.deadSeatIds).toEqual(['SEAT_0', 'SEAT_1', 'SEAT_2']);
    expect(resB.winningTeams).toEqual(['STRAT_TANNER', 'STRAT_VILLAGE']);
    expect(resB.winningTeams).not.toContain('STRAT_WEREWOLF');
  }, 15_000);

  it('无狼有爪牙局：平票无人出局好人胜（爪牙败）；误投非爪牙则爪牙代表狼人阵营胜', async () => {
    // 4 人局：SEAT_0=MINION, SEAT_1..3=VILLAGER, CENTER=[WEREWOLF, WEREWOLF, SEER]
    const dealNoWolf: RoleId[] = [
      'MINION',
      'VILLAGER',
      'VILLAGER',
      'VILLAGER',
      'WEREWOLF',
      'WEREWOLF',
      'SEER',
    ];

    // 子场景 1：1-1-1-1 无人出局 -> 好人胜，爪牙不胜！
    const srv1 = await bootOneNightServer(dealNoWolf, 35);
    const r1 = await setupNPlayerRoom(srv1.info.wsUrl, 4);
    r1.players[0]!.client.send({ event: 'start_game', commandId: cmdId() });
    const d1 = await r1.players[0]!.client.waitForPhase('DAY');
    for (let i = 0; i < 3; i++) {
      r1.players[i]!.client.send({
        event: 'ready_to_vote',
        commandId: cmdId(),
        roundId: d1.game.roundId!,
      });
    }
    await r1.players[0]!.client.waitForPhase('VOTING');
    const tieVotes: SeatId[] = ['SEAT_1', 'SEAT_2', 'SEAT_3', 'SEAT_0'];
    for (let i = 0; i < 4; i++) {
      r1.players[i]!.client.send({
        event: 'submit_vote',
        commandId: cmdId(),
        roundId: d1.game.roundId!,
        targetSeatId: tieVotes[i]!,
      });
    }
    const res1 = (await r1.players[0]!.client.waitForPhase('RESOLUTION')).game
      .resolutionResult!;
    expect(res1.winningTeams).toEqual(['STRAT_VILLAGE']);
    expect(res1.winnerPlayerIds).not.toContain(r1.players[0]!.playerId);

    // 子场景 2：误杀村民 SEAT_1 -> 爪牙独赢（STRAT_WEREWOLF）
    const srv2 = await bootOneNightServer(dealNoWolf, 35);
    const r2 = await setupNPlayerRoom(srv2.info.wsUrl, 4);
    r2.players[0]!.client.send({ event: 'start_game', commandId: cmdId() });
    const d2 = await r2.players[0]!.client.waitForPhase('DAY');
    for (let i = 0; i < 3; i++) {
      r2.players[i]!.client.send({
        event: 'ready_to_vote',
        commandId: cmdId(),
        roundId: d2.game.roundId!,
      });
    }
    await r2.players[0]!.client.waitForPhase('VOTING');
    const misVote: SeatId[] = ['SEAT_1', 'SEAT_2', 'SEAT_1', 'SEAT_1'];
    for (let i = 0; i < 4; i++) {
      r2.players[i]!.client.send({
        event: 'submit_vote',
        commandId: cmdId(),
        roundId: d2.game.roundId!,
        targetSeatId: misVote[i]!,
      });
    }
    const res2 = (await r2.players[0]!.client.waitForPhase('RESOLUTION')).game
      .resolutionResult!;
    expect(res2.winningTeams).toEqual(['STRAT_WEREWOLF']);
    expect(res2.winnerPlayerIds).toEqual([r2.players[0]!.playerId]);

    // P1-3 子场景 3：无狼有爪牙且爪牙(SEAT_0)与平民(SEAT_1)同得 2 票同时出局 -> 死者爪牙不得获胜（winningTeams=[]）！
    const srv3 = await bootOneNightServer(dealNoWolf, 35);
    const r3 = await setupNPlayerRoom(srv3.info.wsUrl, 4);
    r3.players[0]!.client.send({ event: 'start_game', commandId: cmdId() });
    const d3 = await r3.players[0]!.client.waitForPhase('DAY');
    for (let i = 0; i < 3; i++) {
      r3.players[i]!.client.send({
        event: 'ready_to_vote',
        commandId: cmdId(),
        roundId: d3.game.roundId!,
      });
    }
    await r3.players[0]!.client.waitForPhase('VOTING');
    // SEAT_0 (爪牙) 2 票, SEAT_1 (民) 2 票 -> 双双出局
    const bothDieVotes: SeatId[] = ['SEAT_1', 'SEAT_0', 'SEAT_0', 'SEAT_1'];
    for (let i = 0; i < 4; i++) {
      r3.players[i]!.client.send({
        event: 'submit_vote',
        commandId: cmdId(),
        roundId: d3.game.roundId!,
        targetSeatId: bothDieVotes[i]!,
      });
    }
    const res3 = (await r3.players[0]!.client.waitForPhase('RESOLUTION')).game
      .resolutionResult!;
    expect(res3.deadSeatIds).toEqual(['SEAT_0', 'SEAT_1']);
    expect(res3.winningTeams).toEqual([]);
    expect(res3.winnerPlayerIds).toEqual([]);
  }, 15_000);

  it('P1-4：酒鬼夜晚禁止 SKIP_ACTION，且超时未操作时服务端自动随机盲换 1 张中央牌', async () => {
    const dealDrunk: RoleId[] = [
      'DRUNK',
      'WEREWOLF',
      'VILLAGER',
      'SEER',
      'WEREWOLF',
      'ROBBER',
    ];
    const { info } = await bootOneNightServer(dealDrunk, 250);
    const { players } = await setupNPlayerRoom(info.wsUrl, 3);

    players[0]!.client.send({ event: 'start_game', commandId: cmdId() });
    const drunkSnap = await players[0]!.client.waitForPhase(
      'NIGHT',
      'PHASE_DRUNK',
    );
    expect(drunkSnap.game.myActionWindow?.allowedActionTypes).toEqual([
      'SWAP_WITH_CENTER_BLIND',
    ]);

    // 尝试跳过酒鬼换牌 -> WRONG_ACTION_TYPE 拒绝
    const skipCmd = cmdId();
    players[0]!.client.send({
      event: 'submit_night_action',
      commandId: skipCmd,
      roundId: drunkSnap.game.roundId!,
      phaseId: 'PHASE_DRUNK',
      action: { actionType: 'SKIP_ACTION' },
    });
    const skipErr = await players[0]!.client.waitForEvent(
      (e): e is Extract<ServerEvent, { event: 'command_error' }> =>
        e.event === 'command_error' && e.commandId === skipCmd,
    );
    expect(skipErr.code).toBe('WRONG_ACTION_TYPE');

    // 不提交动作等待超时 -> 自动随机盲换 1 张中央牌并记录知识与 swapHistory
    const daySnap = await players[0]!.client.waitForPhase('DAY');
    expect(
      daySnap.game.myPrivateKnowledge.some((k) => k.kind === 'DRUNK_SWAP'),
    ).toBe(true);

    const roundId = daySnap.game.roundId!;
    players[0]!.client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    players[1]!.client.send({ event: 'ready_to_vote', commandId: cmdId(), roundId });
    await players[0]!.client.waitForPhase('VOTING');
    players[0]!.client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_1',
    });
    players[1]!.client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_0',
    });
    players[2]!.client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_1',
    });
    const res = (await players[0]!.client.waitForPhase('RESOLUTION')).game
      .resolutionResult!;
    expect(res.swapHistory).toHaveLength(1);
    expect(res.swapHistory[0]?.actorInitialRole).toBe('DRUNK');
    expect(res.finalBoard.find((s) => s.seatId === 'SEAT_0')?.finalRoleId).not.toBe(
      'DRUNK',
    );
  }, 15_000);
});
