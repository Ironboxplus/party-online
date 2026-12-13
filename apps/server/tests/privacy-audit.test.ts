/**
 * 逐帧 WebSocket 零泄露隐私审计测试。
 *
 * 分别使用「双狼在玩家位 / 孤狼 1 狼在中央 / 双狼全在中央」三种分布跑完整个夜晚，
 * 录制全部 3 个真实 WS 客户端收到的每一条原始 JSON 帧，证明：
 * 1. 三局公开广播的阶段序列与各阶段公开时长完全一致（零时序泄露）；
 * 2. 任意玩家提交夜晚行动时，其他玩家收到 0 条泄露消息，全程绝不出现 actingPlayerId / player_acted；
 * 3. 进入结算前，任意客户端帧中绝不含其他玩家的 recoveryToken、绝不含他人的 initialRole 或任何座位的当前底牌；
 * 4. 投票阶段绝不泄露其他玩家的投票目标。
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

interface RecordedScenario {
  readonly publicPhaseSequence: string[];
  readonly publicNightDurations: number[];
}

async function runAndAuditNightScenario(
  deal: readonly RoleId[],
  performActions: boolean,
): Promise<RecordedScenario> {
  const fixedDurationMs = 110;
  const srv = createAppServer({
    port: 0,
    timing: {
      nightPhaseDurationMs: fixedDurationMs,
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

  // 在各个夜晚阶段里，若开启 performActions，则由真实合法行动者提交技能
  if (performActions) {
    // PHASE_WEREWOLVES
    await Promise.all(
      players.map((p) => p.client.waitForPhase('NIGHT', 'PHASE_WEREWOLVES')),
    );
    for (const p of players) {
      const snap = p.client.getLatestSnapshot()!;
      if (snap.game.myActionWindow?.isLoneWolf) {
        p.client.send({
          event: 'submit_night_action',
          commandId: cmdId(),
          roundId: snap.game.roundId!,
          phaseId: 'PHASE_WEREWOLVES',
          action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_0' },
        });
      }
    }

    // PHASE_SEER
    await Promise.all(
      players.map((p) => p.client.waitForPhase('NIGHT', 'PHASE_SEER')),
    );
    for (const p of players) {
      const snap = p.client.getLatestSnapshot()!;
      if (snap.game.myActionWindow?.phaseId === 'PHASE_SEER') {
        p.client.send({
          event: 'submit_night_action',
          commandId: cmdId(),
          roundId: snap.game.roundId!,
          phaseId: 'PHASE_SEER',
          action: {
            actionType: 'VIEW_TWO_CENTER_CARDS',
            targetSeatId1: 'CENTER_0',
            targetSeatId2: 'CENTER_1',
          },
        });
      }
    }

    // PHASE_ROBBER
    await Promise.all(
      players.map((p) => p.client.waitForPhase('NIGHT', 'PHASE_ROBBER')),
    );
    for (const p of players) {
      const snap = p.client.getLatestSnapshot()!;
      if (snap.game.myActionWindow?.phaseId === 'PHASE_ROBBER') {
        const otherSeat = snap.game.seats.find(
          (s) => !s.isCenter && s.occupantPlayerId !== p.playerId,
        )!.seatId;
        p.client.send({
          event: 'submit_night_action',
          commandId: cmdId(),
          roundId: snap.game.roundId!,
          phaseId: 'PHASE_ROBBER',
          action: {
            actionType: 'SWAP_WITH_PLAYER_THEN_PEEK',
            targetSeatId: otherSeat,
          },
        });
      }
    }

    // PHASE_TROUBLEMAKER
    await Promise.all(
      players.map((p) => p.client.waitForPhase('NIGHT', 'PHASE_TROUBLEMAKER')),
    );
    for (const p of players) {
      const snap = p.client.getLatestSnapshot()!;
      if (snap.game.myActionWindow?.phaseId === 'PHASE_TROUBLEMAKER') {
        const others = snap.game.seats
          .filter((s) => !s.isCenter && s.occupantPlayerId !== p.playerId)
          .map((s) => s.seatId);
        p.client.send({
          event: 'submit_night_action',
          commandId: cmdId(),
          roundId: snap.game.roundId!,
          phaseId: 'PHASE_TROUBLEMAKER',
          action: {
            actionType: 'SWAP_TWO_OTHER_PLAYERS',
            targetSeatId1: others[0]!,
            targetSeatId2: others[1]!,
          },
        });
      }
    }
  }

  // 等待全部 3 名玩家收到 DAY 阶段
  await Promise.all(players.map((p) => p.client.waitForPhase('DAY')));

  // 审计每一名玩家收到的每一条原始帧
  for (let i = 0; i < players.length; i++) {
    const me = players[i]!;
    const otherTokens = players
      .filter((_, idx) => idx !== i)
      .map((p) => p.recoveryToken);

    for (const raw of me.client.rawFrames) {
      // 绝不出现 actingPlayerId / player_acted / currentRoleId / revealedRoleId
      expect(raw).not.toContain('actingPlayerId');
      expect(raw).not.toContain('player_acted');
      expect(raw).not.toContain('currentRoleId');
      expect(raw).not.toContain('revealedRoleId');

      // 绝不泄露其他玩家的 recoveryToken
      for (const tok of otherTokens) {
        expect(raw).not.toContain(tok);
      }
    }

    // 校验所有收到的快照：在 DAY 及之前 resolutionResult 必为 null，seats 不含任何角色字段
    for (const frame of me.client.frames) {
      if (frame.event === 'room_snapshot' || frame.event === 'room_joined') {
        const snap = frame.snapshot;
        expect(snap.game.myPlayerId).toBe(me.playerId);
        expect(snap.game.resolutionResult).toBeNull();
        for (const seat of snap.game.seats) {
          expect(Object.keys(seat).sort()).toEqual([
            'colorIndex',
            'isCenter',
            'occupantNickname',
            'occupantPlayerId',
            'seatId',
          ]);
        }
        // 非行动者绝不能收到其他阶段的 myActionWindow
        if (snap.game.myActionWindow) {
          const expectedPhaseByRole: Record<string, string> = {
            WEREWOLF: 'PHASE_WEREWOLVES',
            SEER: 'PHASE_SEER',
            ROBBER: 'PHASE_ROBBER',
            TROUBLEMAKER: 'PHASE_TROUBLEMAKER',
          };
          expect(snap.game.myActionWindow.phaseId).toBe(
            expectedPhaseByRole[snap.game.myInitialRole!],
          );
        }
      }
    }
  }

  // 验证 3 名客户端看到的公开广播事件序列完全一致
  const seqPerPlayer = players.map((p) =>
    p.client.frames
      .filter(
        (e): e is Extract<ServerEvent, { event: 'public_phase_changed' }> =>
          e.event === 'public_phase_changed',
      )
      .map((e) => `${e.phase}:${e.nightPhaseId ?? 'null'}`),
  );
  expect(seqPerPlayer[0]).toEqual(seqPerPlayer[1]);
  expect(seqPerPlayer[1]).toEqual(seqPerPlayer[2]);

  const nightDurations = players[0].client.frames
    .filter(
      (e): e is Extract<ServerEvent, { event: 'public_phase_changed' }> =>
        e.event === 'public_phase_changed' && e.phase === 'NIGHT',
    )
    .map((e) => e.phaseEndsAt! - e.phaseStartedAt!);

  return {
    publicPhaseSequence: seqPerPlayer[0]!,
    publicNightDurations: nightDurations,
  };
}

describe('逐帧 WS 零泄露隐私审计', () => {
  it('双狼在玩家位 / 1 狼在中央 / 双狼全在中央三局公开广播事件序列与阶段时长完全一致', async () => {
    const twoWolvesInSeats = await runAndAuditNightScenario(
      ['WEREWOLF', 'WEREWOLF', 'SEER', 'ROBBER', 'TROUBLEMAKER', 'VILLAGER'],
      true,
    );
    const loneWolfInSeat = await runAndAuditNightScenario(
      ['WEREWOLF', 'SEER', 'ROBBER', 'WEREWOLF', 'TROUBLEMAKER', 'VILLAGER'],
      true,
    );
    const bothWolvesInCenter = await runAndAuditNightScenario(
      ['SEER', 'ROBBER', 'TROUBLEMAKER', 'WEREWOLF', 'WEREWOLF', 'VILLAGER'],
      true,
    );

    const expectedSequence = [
      'NIGHT:PHASE_WEREWOLVES',
      'NIGHT:PHASE_SEER',
      'NIGHT:PHASE_ROBBER',
      'NIGHT:PHASE_TROUBLEMAKER',
      'DAY:null',
    ];

    expect(twoWolvesInSeats.publicPhaseSequence).toEqual(expectedSequence);
    expect(loneWolfInSeat.publicPhaseSequence).toEqual(expectedSequence);
    expect(bothWolvesInCenter.publicPhaseSequence).toEqual(expectedSequence);

    // 三局每个阶段的公开声明时长完全一致（110ms）
    expect(twoWolvesInSeats.publicNightDurations).toEqual([110, 110, 110, 110]);
    expect(loneWolfInSeat.publicNightDurations).toEqual([110, 110, 110, 110]);
    expect(bothWolvesInCenter.publicNightDurations).toEqual([110, 110, 110, 110]);
  });

  it('投票阶段仅公开已锁票玩家 ID，绝不向其他玩家泄露投票目标', async () => {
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

    // p0 投票给 SEAT_1
    players[0].client.send({
      event: 'submit_vote',
      commandId: cmdId(),
      roundId,
      targetSeatId: 'SEAT_1',
    });

    // p1 收到快照更新：能看到 p0 已锁票，但 p1 自己的 myVoteTargetSeatId 为 null，且看不到 p0 投给了谁
    const p1VotingSnap = await players[1].client.waitForSnapshot(
      (s) =>
        s.game.phase === 'VOTING' &&
        s.game.votedPlayerIds.includes(players[0].playerId),
    );
    expect(p1VotingSnap.game.votedPlayerIds).toEqual([players[0].playerId]);
    expect(p1VotingSnap.game.myVoteTargetSeatId).toBeNull();
    expect(p1VotingSnap.game.resolutionResult).toBeNull();

    // p0 自己能看到自己的 myVoteTargetSeatId
    const p0VotingSnap = await players[0].client.waitForSnapshot(
      (s) =>
        s.game.phase === 'VOTING' && s.game.myVoteTargetSeatId === 'SEAT_1',
    );
    expect(p0VotingSnap.game.myVoteTargetSeatId).toBe('SEAT_1');
  });

  it('P0-1 严格帧序列不可区分测试：非行动者收到的公开广播与快照序列（含 stateVersion 增量）在有人行动与无人行动两局完全一致', async () => {
    async function recordVillagerFramesFromNightToDay(
      deal: readonly RoleId[],
      submitActions: boolean,
    ) {
      const srv = createAppServer({
        port: 0,
        heartbeatIntervalMs: 0,
        timing: {
          nightPhaseDurationMs: 110,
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

      const startIdxP0 = players[0].client.frames.length;
      players[0].client.send({ event: 'start_game', commandId: cmdId() });

      if (submitActions) {
        await Promise.all(
          players.map((p) => p.client.waitForPhase('NIGHT', 'PHASE_SEER')),
        );
        const seerSnap = players[1].client.getLatestSnapshot()!;
        players[1].client.send({
          event: 'submit_night_action',
          commandId: cmdId(),
          roundId: seerSnap.game.roundId!,
          phaseId: 'PHASE_SEER',
          action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: 'SEAT_0' },
        });

        await Promise.all(
          players.map((p) => p.client.waitForPhase('NIGHT', 'PHASE_ROBBER')),
        );
        const robberSnap = players[2].client.getLatestSnapshot()!;
        players[2].client.send({
          event: 'submit_night_action',
          commandId: cmdId(),
          roundId: robberSnap.game.roundId!,
          phaseId: 'PHASE_ROBBER',
          action: {
            actionType: 'SWAP_WITH_PLAYER_THEN_PEEK',
            targetSeatId: 'SEAT_0',
          },
        });
      }

      await players[0].client.waitForPhase('DAY');

      // 仅抹去动态时间戳与随机标识，严格保留 stateVersion、事件顺序、字段结构与所有阶段字段
      return players[0].client.frames
        .slice(startIdxP0)
        .filter((f) => f.event !== 'command_ack')
        .map((f) => {
          if (f.event === 'voice_policy_updated') {
            return {
              event: f.event,
              canPublish: f.canPublish,
              canPublishAudio: f.canPublishAudio,
              reason: f.reason,
            };
          }
          if (f.event === 'public_phase_changed') {
            return {
              event: f.event,
              phase: f.phase,
              nightPhaseId: f.nightPhaseId,
              nightPhaseIndex: f.nightPhaseIndex,
              durationMs:
                f.phaseEndsAt !== null && f.phaseStartedAt !== null
                  ? f.phaseEndsAt - f.phaseStartedAt
                  : null,
            };
          }
          if (f.event === 'room_snapshot') {
            return {
              event: f.event,
              stateVersion: f.snapshot.stateVersion,
              phase: f.snapshot.game.phase,
              currentNightPhaseId: f.snapshot.game.currentNightPhaseId,
              currentNightPhaseIndex: f.snapshot.game.currentNightPhaseIndex,
              myInitialRole: f.snapshot.game.myInitialRole,
              myActionWindow: f.snapshot.game.myActionWindow,
              myPrivateKnowledgeCount:
                f.snapshot.game.myPrivateKnowledge.length,
            };
          }
          return { event: f.event };
        });
    }

    // 局 A：P0=VILLAGER, P1=SEER, P2=ROBBER，且预言家与强盗都在夜晚提交了行动
    const seqWithActions = await recordVillagerFramesFromNightToDay(
      ['VILLAGER', 'SEER', 'ROBBER', 'WEREWOLF', 'WEREWOLF', 'TROUBLEMAKER'],
      true,
    );

    // 局 B：P0=VILLAGER, P1=WEREWOLF, P2=WEREWOLF，但本局预言家与强盗均在中央且无人提交任何行动
    const seqWithoutActions = await recordVillagerFramesFromNightToDay(
      ['VILLAGER', 'WEREWOLF', 'WEREWOLF', 'SEER', 'ROBBER', 'TROUBLEMAKER'],
      false,
    );

    // 断言 P0 收到的完整帧序列与每一个 stateVersion 严格完全一致（零侧信道泄露！）
    expect(seqWithActions).toEqual(seqWithoutActions);
    const versions = seqWithActions
      .filter((f) => f.event === 'room_snapshot')
      .map((f) => (f as { stateVersion: number }).stateVersion);
    // 严格 +1 连续单调递增，无任何因他人行动造成的跳号 (+2)
    for (let i = 1; i < versions.length; i++) {
      expect(versions[i]! - versions[i - 1]!).toBe(1);
    }
  });
});
