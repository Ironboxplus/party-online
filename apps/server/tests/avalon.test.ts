/**
 * 「阿瓦隆（avalon，5–10 人社交推理）」全链路自动化测试（真实 HTTP + 真实 WebSocket，零 mock）。
 *
 * 覆盖：
 * 1. 官方 5–10 人规则表、阵营配比、5 轮出车人数、第 4 轮双败人数表、全 8 角色词典与 8 条命令 Zod Schema；
 * 2. 5 人完整对局：权限/防重投/防非法选人校验、蓝方在 QUEST_VOTE 严格禁止投失败、刺客刺中梅林逆转获胜、return_to_lobby 轮次隔离；
 * 3. 7 人完整对局：第 4 轮双败规则（1 票失败仍成功）、湖中仙女查验私有隔离与令牌传递（不可回查曾持有者）、刺客刺偏蓝方获胜；
 * 4. 7 人第 4 轮收到 2 票失败判败（红方三败直胜）+ 6 人连续 5 次否决（含 3:3 平票判否）红方直接获胜；
 * 5. 10 人满编局 + 含 MINION 局的**严格零泄露属性测试**：遍历全部 8 角色在所有进行中阶段的快照与原始 WS 帧，断言绝不泄露任何越权秘密；
 * 6. 断线重连恢复与全阶段（TEAM_PROPOSE / TEAM_VOTE / QUEST_VOTE / LADY_CHECK / ASSASSINATE）防卡死超时自动推进。
 */

import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  AVALON_CAMP_COUNTS,
  AVALON_GAME_ID,
  AVALON_META,
  AVALON_QUEST_FAILS_REQUIRED,
  AVALON_RECOMMENDED_CONFIGS,
  AVALON_ROLE_DICTIONARY,
  AVALON_ROLE_IDS,
  AVALON_TEAM_SIZES,
  avalonAssassinatePayloadSchema,
  avalonConfigureGamePayloadSchema,
  avalonFailsRequired,
  avalonLadyCheckPayloadSchema,
  avalonProposeTeamPayloadSchema,
  avalonQuestTeamSize,
  avalonReturnToLobbyPayloadSchema,
  avalonStartRoundPayloadSchema,
  avalonTwoFailsRequired,
  avalonVoteQuestPayloadSchema,
  avalonVoteTeamPayloadSchema,
  buildAvalonRolePool,
  platformServerEventSchema,
  validateAvalonConfig,
  type AvalonAlignment,
  type AvalonLadyPrivateFinding,
  type AvalonRoleId,
  type AvalonRoomConfig,
  type AvalonSnapshot,
  type PlatformServerEvent,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import {
  createAvalonPlugin,
  type AvalonSessionOptions,
} from '../src/plugins/avalon/AvalonPlugin.js';

function cmdId(): string {
  return crypto.randomUUID();
}

class AvalonWsClient {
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

  static async connect(wsUrl: string): Promise<AvalonWsClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new AvalonWsClient(ws);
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
    timeoutMs = 6_000,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let i = fromIndex; i < this.frames.length; i++) {
        const frame = this.frames[i]!;
        if (predicate(frame)) return frame as T;
      }
      await new Promise((r) => setTimeout(r, 12));
    }
    throw new Error(
      `Timed out waiting for avalon WS event (received ${this.frames.length} frames)`,
    );
  }

  async waitForGameState(
    predicate: (game: AvalonSnapshot) => boolean,
    fromIndex = 0,
    timeoutMs = 6_000,
  ): Promise<AvalonSnapshot> {
    const ev = await this.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' | 'room_joined' }>
    >(
      (e) =>
        (e.event === 'room_snapshot' || e.event === 'room_joined') &&
        predicate(e.snapshot.game as unknown as AvalonSnapshot),
      fromIndex,
      timeoutMs,
    );
    return ev.snapshot.game as unknown as AvalonSnapshot;
  }

  async waitForCommandResult(
    commandId: string,
    fromIndex = 0,
    timeoutMs = 6_000,
  ): Promise<
    Extract<PlatformServerEvent, { event: 'command_ack' | 'command_error' }>
  > {
    return this.waitFor<
      Extract<PlatformServerEvent, { event: 'command_ack' | 'command_error' }>
    >(
      (e) =>
        (e.event === 'command_ack' || e.event === 'command_error') &&
        e.commandId === commandId,
      fromIndex,
      timeoutMs,
    );
  }

  latestSnapshot(): AvalonSnapshot | null {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const ev = this.frames[i]!;
      if (ev.event === 'room_snapshot' || ev.event === 'room_joined') {
        return ev.snapshot.game as unknown as AvalonSnapshot;
      }
    }
    return null;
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

interface AvalonSeatedPlayer {
  readonly seatIndex: number;
  readonly nickname: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  client: AvalonWsClient;
}

const activeServers: AppServerInstance[] = [];
const activeClients: AvalonWsClient[] = [];

afterEach(async () => {
  for (const c of activeClients.splice(0)) {
    await c.close().catch(() => {});
  }
  for (const s of activeServers.splice(0)) {
    await s.close().catch(() => {});
  }
});

async function bootAvalonServer(options: AvalonSessionOptions = {}) {
  const mergedOptions: AvalonSessionOptions = {
    ...options,
    timing: {
      questVoteRevealDelayMs: 0,
      ...options.timing,
    },
  };
  const srv = createAppServer({
    port: 0,
    heartbeatIntervalMs: 0,
    timing: { gcIntervalMs: 0 },
    wsRateLimit: false,
    extraPlugins: [createAvalonPlugin(mergedOptions)],
  });
  activeServers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

async function setupAvalonRoom(
  wsUrl: string,
  count: number,
): Promise<{ roomCode: string; players: AvalonSeatedPlayer[] }> {
  const players: AvalonSeatedPlayer[] = [];
  let roomCode = '';

  for (let i = 0; i < count; i++) {
    const c = await AvalonWsClient.connect(wsUrl);
    activeClients.push(c);
    const id = cmdId();
    const nickname = `圆桌骑士${i + 1}`;
    if (i === 0) {
      c.send({
        event: 'create_room',
        commandId: id,
        gameId: AVALON_GAME_ID,
        nickname,
      });
    } else {
      c.send({
        event: 'join_room',
        commandId: id,
        roomCode,
        nickname,
      });
    }
    const joined = await c.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined' && e.commandId === id);
    if (i === 0) roomCode = joined.roomCode;
    players.push({
      seatIndex: i,
      nickname,
      playerId: joined.playerId,
      recoveryToken: joined.recoveryToken,
      client: c,
    });
  }

  await Promise.all(
    players.map((p) =>
      p.client.waitFor(
        (e) =>
          (e.event === 'room_snapshot' || e.event === 'room_joined') &&
          e.snapshot.room.members.length === count,
      ),
    ),
  );

  return { roomCode, players };
}

function marksOf(players: readonly AvalonSeatedPlayer[]): number[] {
  return players.map((p) => p.client.frames.length);
}

async function waitAllSnapshots(
  players: readonly AvalonSeatedPlayer[],
  marks: readonly number[],
  predicate: (snap: AvalonSnapshot) => boolean,
): Promise<AvalonSnapshot[]> {
  return Promise.all(
    players.map((p, idx) => p.client.waitForGameState(predicate, marks[idx] ?? 0)),
  );
}

async function runCompleteQuestRound(
  players: readonly AvalonSeatedPlayer[],
  roundId: string,
  teamSeatIndices: readonly number[],
  questVotesBySeat: ReadonlyMap<number, boolean>,
): Promise<AvalonSnapshot[]> {
  const hostSnap = players[0]!.client.latestSnapshot()!;
  const leader = players.find((p) => p.playerId === hostSnap.leaderPlayerId)!;
  const teamIds = teamSeatIndices.map((s) => players[s]!.playerId);

  const proposeMarks = marksOf(players);
  const propId = leader.client.sendGameCommand('propose_team', {
    roundId,
    teamPlayerIds: teamIds,
  });
  const propRes = await leader.client.waitForCommandResult(propId);
  expect(propRes.event).toBe('command_ack');
  await waitAllSnapshots(players, proposeMarks, (s) => s.phase === 'TEAM_VOTE');

  const voteMarks = marksOf(players);
  await Promise.all(
    players.map(async (p) => {
      const vid = p.client.sendGameCommand('vote_team', {
        roundId,
        approve: true,
      });
      const vres = await p.client.waitForCommandResult(vid);
      expect(vres.event).toBe('command_ack');
    }),
  );
  await waitAllSnapshots(players, voteMarks, (s) => s.phase === 'QUEST_VOTE');

  const questMarks = marksOf(players);
  await Promise.all(
    teamSeatIndices.map(async (seat) => {
      const member = players[seat]!;
      const success = questVotesBySeat.get(seat) ?? true;
      const qid = member.client.sendGameCommand('vote_quest', {
        roundId,
        success,
      });
      const qres = await member.client.waitForCommandResult(qid);
      expect(qres.event).toBe('command_ack');
    }),
  );
  return waitAllSnapshots(
    players,
    questMarks,
    (s) => s.phase !== 'QUEST_VOTE',
  );
}

/**
 * 严格零泄露属性断言：验证在任意未结算阶段（phase !== 'GAME_OVER'），
 * 全部 N 名玩家的私有快照与原始 WebSocket 帧严格满足角色视野最小特权边界。
 */
function assertZeroLeakInActivePhase(
  players: readonly AvalonSeatedPlayer[],
  rolesByPlayerId: ReadonlyMap<string, AvalonRoleId>,
  expectedLadyFindingsByInspector: ReadonlyMap<
    string,
    readonly { readonly questNumber: number; readonly targetPlayerId: string; readonly alignment: AvalonAlignment }[]
  >,
): void {
  const canonicalRoles = [...rolesByPlayerId.values()].sort(
    (a, b) => AVALON_ROLE_IDS.indexOf(a) - AVALON_ROLE_IDS.indexOf(b),
  );

  for (const viewer of players) {
    const snap = viewer.client.latestSnapshot();
    expect(snap).not.toBeNull();
    if (!snap) continue;

    expect(snap.phase).not.toBe('GAME_OVER');
    expect(snap.gameOver).toBeNull();

    const myRole = rolesByPlayerId.get(viewer.playerId)!;
    const myAlign = AVALON_ROLE_DICTIONARY[myRole].alignment;
    expect(snap.myRole).toBe(myRole);
    expect(snap.myAlignment).toBe(myAlign);

    // 1) plannedRoles 严格按规范词典序排列，绝不暴露座位序
    expect(snap.plannedRoles).toEqual(canonicalRoles);

    // 2) 公共 players 列表绝不携带 role / alignment
    for (const pv of snap.players) {
      expect('role' in pv).toBe(false);
      expect('alignment' in pv).toBe(false);
    }

    // 3) 按全部 8 角色规则精确核对 knownPlayers 集合、标签与座位序盲化
    const expectedIds: string[] = [];
    let expectedRelation: 'evil' | 'merlin_or_morgana' | null = null;
    let expectedLabelZh: string | null = null;

    for (const other of players) {
      if (other.playerId === viewer.playerId) continue;
      const otherRole = rolesByPlayerId.get(other.playerId)!;
      const otherAlign = AVALON_ROLE_DICTIONARY[otherRole].alignment;

      if (myRole === 'MERLIN') {
        if (otherAlign === 'evil' && otherRole !== 'MORDRED') {
          expectedIds.push(other.playerId);
        }
        expectedRelation = 'evil';
        expectedLabelZh = '红方潜伏者';
      } else if (myRole === 'PERCIVAL') {
        if (otherRole === 'MERLIN' || otherRole === 'MORGANA') {
          expectedIds.push(other.playerId);
        }
        expectedRelation = 'merlin_or_morgana';
        expectedLabelZh = '梅林 / 莫甘娜人影';
      } else if (
        myRole === 'ASSASSIN' ||
        myRole === 'MORGANA' ||
        myRole === 'MORDRED' ||
        myRole === 'MINION'
      ) {
        if (otherAlign === 'evil' && otherRole !== 'OBERON') {
          expectedIds.push(other.playerId);
        }
        expectedRelation = 'evil';
        expectedLabelZh = '红方同伴';
      }
      // LOYAL_SERVANT 与 OBERON 视野严格为空
    }

    expect(snap.knownPlayers.map((k) => k.playerId)).toEqual(expectedIds);
    for (let i = 0; i < snap.knownPlayers.length; i++) {
      const k = snap.knownPlayers[i]!;
      expect(k.relation).toBe(expectedRelation);
      expect(k.labelZh).toBe(expectedLabelZh);
      if (i > 0) {
        expect(k.seatIndex).toBeGreaterThan(snap.knownPlayers[i - 1]!.seatIndex);
      }
    }

    // 4) 历史任务绝不泄露单个出车成员的任务投票内容
    for (const q of snap.questHistory) {
      expect('votes' in q).toBe(false);
    }

    // 5) 湖中仙女公共历史绝不泄露阵营，私有查验记录严格隔离
    for (const lh of snap.ladyHistory) {
      expect('alignment' in lh).toBe(false);
      expect('alignmentLabelZh' in lh).toBe(false);
    }
    const expectedFindings =
      expectedLadyFindingsByInspector.get(viewer.playerId) ?? [];
    expect(
      snap.myLadyFindings.map((f: AvalonLadyPrivateFinding) => ({
        questNumber: f.questNumber,
        targetPlayerId: f.targetPlayerId,
        alignment: f.alignment,
      })),
    ).toEqual(expectedFindings);

    // 6) ASSASSINATE 阶段绝不向非刺客暴露谁是刺客
    if (snap.phase === 'ASSASSINATE') {
      expect(snap.canIMakeDecision).toBe(myRole === 'ASSASSIN');
    }

    // 7) 原始 WS 帧审计：绝不包含 revealedRoles、他人 recoveryToken，且未查验者帧绝不出现湖中仙女私有结论字段
    for (const raw of viewer.client.rawFrames) {
      expect(raw).not.toContain('revealedRoles');
      if (expectedFindings.length === 0) {
        expect(raw).not.toContain('alignmentLabelZh');
      }
      for (const other of players) {
        if (other.playerId !== viewer.playerId) {
          expect(raw).not.toContain(other.recoveryToken);
        }
      }
    }
  }
}

describe('阿瓦隆（avalon，5–10 人）共享规则表与配置校验', () => {
  it('官方 5–10 人阵营配比、5 轮出车表、第 4 轮双败表、全 8 角色与 8 条命令 Schema 完整正确', () => {
    expect(AVALON_GAME_ID).toBe('avalon');
    expect(AVALON_META.name).toBe('阿瓦隆');
    expect(AVALON_META.minPlayers).toBe(5);
    expect(AVALON_META.maxPlayers).toBe(10);
    expect(AVALON_META.recommendedPlayers).toBe(7);

    // 严禁包含「卡牌 / 扑克 / 发牌」字样
    const metaText = JSON.stringify(AVALON_META);
    expect(metaText).not.toMatch(/卡牌|扑克|发牌/);
    const dictText = JSON.stringify(AVALON_ROLE_DICTIONARY);
    expect(dictText).not.toMatch(/卡牌|扑克|发牌/);

    expect(AVALON_ROLE_IDS).toEqual([
      'MERLIN',
      'PERCIVAL',
      'LOYAL_SERVANT',
      'ASSASSIN',
      'MORGANA',
      'MORDRED',
      'OBERON',
      'MINION',
    ]);

    for (let n = 5; n <= 10; n++) {
      const camp = AVALON_CAMP_COUNTS[n]!;
      expect(camp.good + camp.evil).toBe(n);

      const teamSizes = AVALON_TEAM_SIZES[n]!;
      expect(teamSizes).toHaveLength(5);
      for (let q = 1; q <= 5; q++) {
        expect(avalonQuestTeamSize(n, q)).toBe(teamSizes[q - 1]);
        const expectedFails = n >= 7 && q === 4 ? 2 : 1;
        expect(AVALON_QUEST_FAILS_REQUIRED[n]![q - 1]).toBe(expectedFails);
        expect(avalonFailsRequired(n, q)).toBe(expectedFails);
        expect(avalonTwoFailsRequired(n, q)).toBe(n >= 7 && q === 4);
      }

      const rec = AVALON_RECOMMENDED_CONFIGS[n]!;
      expect(validateAvalonConfig(n, rec).valid).toBe(true);
      const pool = buildAvalonRolePool(n, rec);
      expect(pool).toHaveLength(n);
      expect(
        pool.filter((r) => AVALON_ROLE_DICTIONARY[r].alignment === 'good'),
      ).toHaveLength(camp.good);
      expect(
        pool.filter((r) => AVALON_ROLE_DICTIONARY[r].alignment === 'evil'),
      ).toHaveLength(camp.evil);
    }

    // 5–6 人局禁止开启湖中仙女；5 人局仅 1 个额外红方特职席位
    expect(
      validateAvalonConfig(5, {
        usePercivalMorgana: true,
        useMordred: false,
        useOberon: false,
        enableLadyOfLake: true,
      }).valid,
    ).toBe(false);
    expect(
      validateAvalonConfig(6, {
        usePercivalMorgana: true,
        useMordred: false,
        useOberon: false,
        enableLadyOfLake: true,
      }).valid,
    ).toBe(false);
    expect(
      validateAvalonConfig(5, {
        usePercivalMorgana: true,
        useMordred: true,
        useOberon: false,
        enableLadyOfLake: false,
      }).valid,
    ).toBe(false);

    // 全 8 条命令 Zod Schema 校验
    expect(
      avalonConfigureGamePayloadSchema.safeParse({
        usePercivalMorgana: true,
        enableLadyOfLake: true,
      }).success,
    ).toBe(true);
    expect(
      avalonStartRoundPayloadSchema.safeParse({
        config: { useMordred: true },
      }).success,
    ).toBe(true);
    expect(
      avalonProposeTeamPayloadSchema.safeParse({
        roundId: 'r-1',
        teamPlayerIds: ['p1', 'p2'],
      }).success,
    ).toBe(true);
    expect(
      avalonProposeTeamPayloadSchema.safeParse({
        roundId: '   ',
        teamPlayerIds: ['p1'],
      }).success,
    ).toBe(false);
    expect(
      avalonVoteTeamPayloadSchema.safeParse({ roundId: 'r-1', approve: true })
        .success,
    ).toBe(true);
    expect(
      avalonVoteQuestPayloadSchema.safeParse({ roundId: 'r-1', success: false })
        .success,
    ).toBe(true);
    expect(
      avalonLadyCheckPayloadSchema.safeParse({
        roundId: 'r-1',
        targetPlayerId: 'p2',
      }).success,
    ).toBe(true);
    expect(
      avalonAssassinatePayloadSchema.safeParse({
        roundId: 'r-1',
        targetPlayerId: 'p3',
      }).success,
    ).toBe(true);
    expect(
      avalonReturnToLobbyPayloadSchema.safeParse({ roundId: 'r-1' }).success,
    ).toBe(true);
  });
});

describe('阿瓦隆（avalon）端到端全流程集成测试', () => {
  it('5 人完整对局：权限/防重投/选人校验、蓝方禁止投失败、刺客刺中梅林逆转获胜与返回大厅', async () => {
    const roles5: readonly AvalonRoleId[] = [
      'MERLIN',
      'PERCIVAL',
      'LOYAL_SERVANT',
      'ASSASSIN',
      'MORGANA',
    ];
    const { info } = await bootAvalonServer({
      fixedRoleProvider: () => roles5,
      fixedInitialLeaderIndex: 0,
    });

    // 验证 /api/games 暴露阿瓦隆元数据
    const gamesRes = await fetch(`${info.baseUrl}/api/games`);
    expect(gamesRes.status).toBe(200);
    const gamesJson = (await gamesRes.json()) as {
      games: Array<{ id: string; name: string; minPlayers: number; maxPlayers: number }>;
    };
    const avalonEntry = gamesJson.games.find((g) => g.id === 'avalon');
    expect(avalonEntry).toBeDefined();
    expect(avalonEntry?.name).toBe('阿瓦隆');
    expect(avalonEntry?.minPlayers).toBe(5);
    expect(avalonEntry?.maxPlayers).toBe(10);

    const { players } = await setupAvalonRoom(info.wsUrl, 5);
    const [p0, p1, p2, p3, p4] = players as [
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
    ];

    // 非房主修改配置拒绝
    const badHostCfgId = p1.client.sendGameCommand('configure_game', {
      usePercivalMorgana: false,
    });
    const badHostCfgRes = await p1.client.waitForCommandResult(badHostCfgId);
    expect(badHostCfgRes.event).toBe('command_error');
    if (badHostCfgRes.event === 'command_error') {
      expect(badHostCfgRes.code).toBe('HOST_ONLY');
    }

    // 5 人局尝试开启湖中仙女拒绝
    const badLadyId = p0.client.sendGameCommand('configure_game', {
      enableLadyOfLake: true,
    });
    const badLadyRes = await p0.client.waitForCommandResult(badLadyId);
    expect(badLadyRes.event).toBe('command_error');
    if (badLadyRes.event === 'command_error') {
      expect(badLadyRes.code).toBe('INVALID_ROLE_CONFIG');
    }

    // 合法配置并开局
    const cfgId = p0.client.sendGameCommand('configure_game', {
      usePercivalMorgana: true,
      useMordred: false,
      useOberon: false,
      enableLadyOfLake: false,
    });
    expect((await p0.client.waitForCommandResult(cfgId)).event).toBe(
      'command_ack',
    );

    const startMarks = marksOf(players);
    const startId = p0.client.sendGameCommand('start_round');
    expect((await p0.client.waitForCommandResult(startId)).event).toBe(
      'command_ack',
    );
    const startSnaps = await waitAllSnapshots(
      players,
      startMarks,
      (s) => s.phase === 'TEAM_PROPOSE',
    );
    const roundId = startSnaps[0]!.roundId!;
    expect(startSnaps[0]!.questTeamSizes).toEqual([2, 3, 2, 3, 3]);
    expect(startSnaps[0]!.teamSizeRequired).toBe(2);
    expect(startSnaps[0]!.twoFailsRequired).toBe(false);
    expect(startSnaps[0]!.leaderPlayerId).toBe(p0.playerId);

    // 非队长组队拒绝
    const nonLeaderId = p1.client.sendGameCommand('propose_team', {
      roundId,
      teamPlayerIds: [p0.playerId, p1.playerId],
    });
    const nonLeaderRes = await p1.client.waitForCommandResult(nonLeaderId);
    expect(nonLeaderRes.event).toBe('command_error');
    if (nonLeaderRes.event === 'command_error') {
      expect(nonLeaderRes.code).toBe('NOT_ELIGIBLE_ACTOR');
    }

    // 重复选人拒绝
    const dupTeamId = p0.client.sendGameCommand('propose_team', {
      roundId,
      teamPlayerIds: [p0.playerId, p0.playerId],
    });
    const dupTeamRes = await p0.client.waitForCommandResult(dupTeamId);
    expect(dupTeamRes.event).toBe('command_error');
    if (dupTeamRes.event === 'command_error') {
      expect(dupTeamRes.code).toBe('TARGETS_MUST_BE_DISTINCT');
    }

    // 人数错误拒绝
    const wrongSizeId = p0.client.sendGameCommand('propose_team', {
      roundId,
      teamPlayerIds: [p0.playerId, p1.playerId, p2.playerId],
    });
    const wrongSizeRes = await p0.client.waitForCommandResult(wrongSizeId);
    expect(wrongSizeRes.event).toBe('command_error');
    if (wrongSizeRes.event === 'command_error') {
      expect(wrongSizeRes.code).toBe('INVALID_TARGET');
    }

    // 第 1 轮队长提名 [p0(梅林), p1(派西维尔)]
    const propMarks = marksOf(players);
    const propId = p0.client.sendGameCommand('propose_team', {
      roundId,
      teamPlayerIds: [p0.playerId, p1.playerId],
    });
    expect((await p0.client.waitForCommandResult(propId)).event).toBe(
      'command_ack',
    );
    await waitAllSnapshots(players, propMarks, (s) => s.phase === 'TEAM_VOTE');

    // p0 先投赞成，校验防重投且未全员投毕前不泄露票型
    const partialMarks = marksOf(players);
    const v0 = p0.client.sendGameCommand('vote_team', {
      roundId,
      approve: true,
    });
    expect((await p0.client.waitForCommandResult(v0)).event).toBe('command_ack');
    const partialSnaps = await waitAllSnapshots(
      players,
      partialMarks,
      (s) => s.teamVoteSubmittedIds.includes(p0.playerId),
    );
    expect(partialSnaps[0]!.myTeamVote).toBe(true);
    expect(partialSnaps[1]!.myTeamVote).toBeNull();
    expect(partialSnaps[1]!.voteHistory).toHaveLength(0);

    const dupVote = p0.client.sendGameCommand('vote_team', {
      roundId,
      approve: false,
    });
    const dupVoteRes = await p0.client.waitForCommandResult(dupVote);
    expect(dupVoteRes.event).toBe('command_error');
    if (dupVoteRes.event === 'command_error') {
      expect(dupVoteRes.code).toBe('VOTE_ALREADY_SUBMITTED');
    }

    // 其余 4 人投票（3 赞成 2 反对 -> 通过）
    const voteEndMarks = marksOf(players);
    const remainingVotes: Array<[AvalonSeatedPlayer, boolean]> = [
      [p1, true],
      [p2, true],
      [p3, false],
      [p4, false],
    ];
    for (const [pl, approve] of remainingVotes) {
      const vid = pl.client.sendGameCommand('vote_team', { roundId, approve });
      expect((await pl.client.waitForCommandResult(vid)).event).toBe(
        'command_ack',
      );
    }
    const q1Snaps = await waitAllSnapshots(
      players,
      voteEndMarks,
      (s) => s.phase === 'QUEST_VOTE',
    );
    expect(q1Snaps[0]!.voteHistory).toHaveLength(1);
    expect(q1Snaps[0]!.voteHistory[0]!.approveCount).toBe(3);
    expect(q1Snaps[0]!.voteHistory[0]!.rejectCount).toBe(2);
    expect(q1Snaps[0]!.voteHistory[0]!.approved).toBe(true);

    // 非出车成员禁止投任务票
    const nonTeamQuestId = p3.client.sendGameCommand('vote_quest', {
      roundId,
      success: false,
    });
    const nonTeamQuestRes =
      await p3.client.waitForCommandResult(nonTeamQuestId);
    expect(nonTeamQuestRes.event).toBe('command_error');
    if (nonTeamQuestRes.event === 'command_error') {
      expect(nonTeamQuestRes.code).toBe('NOT_ELIGIBLE_ACTOR');
    }

    // 关键规则：蓝方在 QUEST_VOTE 严禁投失败（FORBIDDEN）
    const blueFail0 = p0.client.sendGameCommand('vote_quest', {
      roundId,
      success: false,
    });
    const blueFail0Res = await p0.client.waitForCommandResult(blueFail0);
    expect(blueFail0Res.event).toBe('command_error');
    if (blueFail0Res.event === 'command_error') {
      expect(blueFail0Res.code).toBe('FORBIDDEN');
    }

    const blueFail1 = p1.client.sendGameCommand('vote_quest', {
      roundId,
      success: false,
    });
    const blueFail1Res = await p1.client.waitForCommandResult(blueFail1);
    expect(blueFail1Res.event).toBe('command_error');
    if (blueFail1Res.event === 'command_error') {
      expect(blueFail1Res.code).toBe('FORBIDDEN');
    }

    // p0 投成功 + 防重投，随后 p1 投成功 -> 第 1 轮任务成功
    const q1FinishMarks = marksOf(players);
    const qv0 = p0.client.sendGameCommand('vote_quest', {
      roundId,
      success: true,
    });
    expect((await p0.client.waitForCommandResult(qv0)).event).toBe(
      'command_ack',
    );
    const qv0Dup = p0.client.sendGameCommand('vote_quest', {
      roundId,
      success: true,
    });
    const qv0DupRes = await p0.client.waitForCommandResult(qv0Dup);
    expect(qv0DupRes.event).toBe('command_error');
    if (qv0DupRes.event === 'command_error') {
      expect(qv0DupRes.code).toBe('VOTE_ALREADY_SUBMITTED');
    }

    const qv1 = p1.client.sendGameCommand('vote_quest', {
      roundId,
      success: true,
    });
    expect((await p1.client.waitForCommandResult(qv1)).event).toBe(
      'command_ack',
    );
    const afterQ1 = await waitAllSnapshots(
      players,
      q1FinishMarks,
      (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 2,
    );
    expect(afterQ1[0]!.goodWins).toBe(1);
    expect(afterQ1[0]!.leaderPlayerId).toBe(p1.playerId);

    // 第 2 轮（3 人车）与第 3 轮（2 人车）蓝方全部成功 -> 进入 ASSASSINATE
    const afterQ2 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 1, 2],
      new Map(),
    );
    expect(afterQ2[0]!.phase).toBe('TEAM_PROPOSE');
    expect(afterQ2[0]!.currentQuestNumber).toBe(3);
    expect(afterQ2[0]!.goodWins).toBe(2);

    const afterQ3 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 2],
      new Map(),
    );
    expect(afterQ3[0]!.phase).toBe('ASSASSINATE');
    expect(afterQ3[0]!.goodWins).toBe(3);

    // 非刺客尝试刺杀被拒；刺客自杀被拒
    const nonAssId = p0.client.sendGameCommand('assassinate', {
      roundId,
      targetPlayerId: p3.playerId,
    });
    const nonAssRes = await p0.client.waitForCommandResult(nonAssId);
    expect(nonAssRes.event).toBe('command_error');
    if (nonAssRes.event === 'command_error') {
      expect(nonAssRes.code).toBe('NOT_ELIGIBLE_ACTOR');
    }

    const selfAssId = p3.client.sendGameCommand('assassinate', {
      roundId,
      targetPlayerId: p3.playerId,
    });
    const selfAssRes = await p3.client.waitForCommandResult(selfAssId);
    expect(selfAssRes.event).toBe('command_error');
    if (selfAssRes.event === 'command_error') {
      expect(selfAssRes.code).toBe('CANNOT_TARGET_SELF');
    }

    // 刺客 p3 精准刺杀梅林 p0 -> 红方反杀获胜
    const overMarks = marksOf(players);
    const hitId = p3.client.sendGameCommand('assassinate', {
      roundId,
      targetPlayerId: p0.playerId,
    });
    expect((await p3.client.waitForCommandResult(hitId)).event).toBe(
      'command_ack',
    );
    const overSnaps = await waitAllSnapshots(
      players,
      overMarks,
      (s) => s.phase === 'GAME_OVER',
    );
    const summary = overSnaps[0]!.gameOver!;
    expect(summary.winner).toBe('evil');
    expect(summary.winReason).toBe('ASSASSIN_HIT_MERLIN');
    expect(summary.assassinPlayerId).toBe(p3.playerId);
    expect(summary.assassinTargetPlayerId).toBe(p0.playerId);
    for (let i = 0; i < 5; i++) {
      expect(summary.revealedRoles[players[i]!.playerId]).toBe(roles5[i]);
    }

    // 返回大厅并验证旧 roundId 隔离
    const lobbyMarks = marksOf(players);
    const retId = p0.client.sendGameCommand('return_to_lobby', { roundId });
    expect((await p0.client.waitForCommandResult(retId)).event).toBe(
      'command_ack',
    );
    await waitAllSnapshots(players, lobbyMarks, (s) => s.phase === 'LOBBY');

    const staleCmd = p0.client.sendGameCommand('propose_team', {
      roundId,
      teamPlayerIds: [p0.playerId, p1.playerId],
    });
    const staleRes = await p0.client.waitForCommandResult(staleCmd);
    expect(staleRes.event).toBe('command_error');
    if (staleRes.event === 'command_error') {
      expect(staleRes.code).toBe('INVALID_PHASE');
    }
  });

  it('7 人完整对局：第 4 轮双败规则（1 败仍成功）、湖中仙女查验私有隔离与传递、刺客刺偏蓝方胜', async () => {
    const roles7: readonly AvalonRoleId[] = [
      'MERLIN',
      'PERCIVAL',
      'LOYAL_SERVANT',
      'LOYAL_SERVANT',
      'ASSASSIN',
      'MORGANA',
      'OBERON',
    ];
    const { info } = await bootAvalonServer({
      fixedRoleProvider: () => roles7,
      fixedInitialLeaderIndex: 0,
    });
    const { players } = await setupAvalonRoom(info.wsUrl, 7);
    const [p0, p1, , , p4, , p6] = players as [
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
      AvalonSeatedPlayer,
    ];

    // 使用 7 人官方推荐配置（含派西维尔+莫甘娜+奥伯伦+湖中仙女）
    const startMarks = marksOf(players);
    const startId = p0.client.sendGameCommand('start_round', {
      config: {
        usePercivalMorgana: true,
        useMordred: false,
        useOberon: true,
        enableLadyOfLake: true,
      },
    });
    expect((await p0.client.waitForCommandResult(startId)).event).toBe(
      'command_ack',
    );
    const startSnaps = await waitAllSnapshots(
      players,
      startMarks,
      (s) => s.phase === 'TEAM_PROPOSE',
    );
    const roundId = startSnaps[0]!.roundId!;

    // 初始湖中仙女持有者为首任队长右手位（座位 6）
    expect(startSnaps[0]!.ladyHolderPlayerId).toBe(p6.playerId);
    expect(startSnaps[0]!.ladyCheckedPlayerIds).toEqual([]);
    expect(startSnaps[0]!.ladyIneligiblePlayerIds).toEqual([p6.playerId]);

    // 第 1 轮（2 人）：红方投 1 败 -> 任务失败（不触发湖中仙女）
    const afterQ1 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 4],
      new Map([[4, false]]),
    );
    expect(afterQ1[0]!.phase).toBe('TEAM_PROPOSE');
    expect(afterQ1[0]!.currentQuestNumber).toBe(2);
    expect(afterQ1[0]!.evilWins).toBe(1);

    // 第 2 轮（3 人）：全蓝成功 -> 触发湖中仙女（持有者 p6）
    const afterQ2 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 1, 2],
      new Map(),
    );
    expect(afterQ2[0]!.phase).toBe('LADY_CHECK');
    expect(afterQ2[0]!.goodWins).toBe(1);

    // 非持有者禁止查验；持有者禁止自查
    const badActorLady = p0.client.sendGameCommand('lady_check', {
      roundId,
      targetPlayerId: p1.playerId,
    });
    const badActorLadyRes = await p0.client.waitForCommandResult(badActorLady);
    expect(badActorLadyRes.event).toBe('command_error');
    if (badActorLadyRes.event === 'command_error') {
      expect(badActorLadyRes.code).toBe('NOT_ELIGIBLE_ACTOR');
    }

    const selfLady = p6.client.sendGameCommand('lady_check', {
      roundId,
      targetPlayerId: p6.playerId,
    });
    const selfLadyRes = await p6.client.waitForCommandResult(selfLady);
    expect(selfLadyRes.event).toBe('command_error');
    if (selfLadyRes.event === 'command_error') {
      expect(selfLadyRes.code).toBe('CANNOT_TARGET_SELF');
    }

    // p6 查验 p0（梅林 -> 蓝方），令牌传给 p0
    const lady1Marks = marksOf(players);
    const lady1Id = p6.client.sendGameCommand('lady_check', {
      roundId,
      targetPlayerId: p0.playerId,
    });
    expect((await p6.client.waitForCommandResult(lady1Id)).event).toBe(
      'command_ack',
    );
    const afterLady1 = await waitAllSnapshots(
      players,
      lady1Marks,
      (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 3,
    );

    // 校验湖中仙女查验结果严格仅查验者 p6 私有可见
    expect(afterLady1[6]!.myLadyFindings).toHaveLength(1);
    expect(afterLady1[6]!.myLadyFindings[0]!.targetPlayerId).toBe(p0.playerId);
    expect(afterLady1[6]!.myLadyFindings[0]!.alignment).toBe('good');
    for (let i = 0; i < 6; i++) {
      expect(afterLady1[i]!.myLadyFindings).toEqual([]);
    }
    expect(afterLady1[0]!.ladyHolderPlayerId).toBe(p0.playerId);
    expect(afterLady1[0]!.ladyCheckedPlayerIds).toEqual([p0.playerId]);
    expect(afterLady1[0]!.ladyIneligiblePlayerIds).toEqual([
      p6.playerId,
      p0.playerId,
    ]);
    expect(afterLady1[0]!.ladyHistory).toHaveLength(1);
    expect('alignment' in afterLady1[0]!.ladyHistory[0]!).toBe(false);

    // 第 3 轮（3 人）：莫甘娜 p5 投 1 败 -> 任务失败（2 败 1 胜），触发第 2 次湖中仙女（持有者 p0）
    const afterQ3 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 1, 5],
      new Map([[5, false]]),
    );
    expect(afterQ3[0]!.phase).toBe('LADY_CHECK');
    expect(afterQ3[0]!.evilWins).toBe(2);

    // p0 不能回查曾持有令牌的 p6
    const recheckOldHolder = p0.client.sendGameCommand('lady_check', {
      roundId,
      targetPlayerId: p6.playerId,
    });
    const recheckRes = await p0.client.waitForCommandResult(recheckOldHolder);
    expect(recheckRes.event).toBe('command_error');
    if (recheckRes.event === 'command_error') {
      expect(recheckRes.code).toBe('INVALID_TARGET');
    }

    // p0 查验 p4（刺客 -> 红方），令牌传给 p4
    const lady2Marks = marksOf(players);
    const lady2Id = p0.client.sendGameCommand('lady_check', {
      roundId,
      targetPlayerId: p4.playerId,
    });
    expect((await p0.client.waitForCommandResult(lady2Id)).event).toBe(
      'command_ack',
    );
    const afterLady2 = await waitAllSnapshots(
      players,
      lady2Marks,
      (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 4,
    );
    expect(afterLady2[0]!.myLadyFindings).toHaveLength(1);
    expect(afterLady2[0]!.myLadyFindings[0]!.targetPlayerId).toBe(p4.playerId);
    expect(afterLady2[0]!.myLadyFindings[0]!.alignment).toBe('evil');
    expect(afterLady2[6]!.myLadyFindings).toHaveLength(1);
    expect(afterLady2[6]!.myLadyFindings[0]!.targetPlayerId).toBe(p0.playerId);
    for (const idx of [1, 2, 3, 4, 5]) {
      expect(afterLady2[idx]!.myLadyFindings).toEqual([]);
    }

    // 第 4 轮（4 人）：7 人局双败规则生效！仅 1 张失败票仍判定成功！
    expect(afterLady2[0]!.teamSizeRequired).toBe(4);
    expect(afterLady2[0]!.twoFailsRequired).toBe(true);
    const afterQ4 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 1, 2, 4],
      new Map([[4, false]]),
    );
    expect(afterQ4[0]!.phase).toBe('LADY_CHECK');
    expect(afterQ4[0]!.goodWins).toBe(2);
    expect(afterQ4[0]!.evilWins).toBe(2);
    const q4Rec = afterQ4[0]!.questHistory[3]!;
    expect(q4Rec.questNumber).toBe(4);
    expect(q4Rec.twoFailsRequired).toBe(true);
    expect(q4Rec.successCount).toBe(3);
    expect(q4Rec.failCount).toBe(1);
    expect(q4Rec.outcome).toBe('success');

    // 第 3 次湖中仙女：p4 查验 p1（派西维尔 -> 蓝方）
    const lady3Marks = marksOf(players);
    const lady3Id = p4.client.sendGameCommand('lady_check', {
      roundId,
      targetPlayerId: p1.playerId,
    });
    expect((await p4.client.waitForCommandResult(lady3Id)).event).toBe(
      'command_ack',
    );
    const afterLady3 = await waitAllSnapshots(
      players,
      lady3Marks,
      (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 5,
    );
    expect(afterLady3[4]!.myLadyFindings).toHaveLength(1);
    expect(afterLady3[4]!.myLadyFindings[0]!.alignment).toBe('good');
    expect(afterLady3[0]!.ladyHolderPlayerId).toBe(p1.playerId);

    // 第 5 轮（4 人）：全蓝成功 -> 蓝方 3 胜进 ASSASSINATE
    const afterQ5 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 1, 2, 3],
      new Map(),
    );
    expect(afterQ5[0]!.phase).toBe('ASSASSINATE');
    expect(afterQ5[0]!.goodWins).toBe(3);

    // 刺客 p4 刺偏（选派西维尔 p1）-> 蓝方获胜
    const overMarks = marksOf(players);
    const missId = p4.client.sendGameCommand('assassinate', {
      roundId,
      targetPlayerId: p1.playerId,
    });
    expect((await p4.client.waitForCommandResult(missId)).event).toBe(
      'command_ack',
    );
    const overSnaps = await waitAllSnapshots(
      players,
      overMarks,
      (s) => s.phase === 'GAME_OVER',
    );
    expect(overSnaps[0]!.gameOver!.winner).toBe('good');
    expect(overSnaps[0]!.gameOver!.winReason).toBe('ASSASSIN_MISSED');
    expect(overSnaps[0]!.gameOver!.assassinTargetPlayerId).toBe(p1.playerId);
    for (let i = 0; i < 7; i++) {
      expect(overSnaps[0]!.gameOver!.revealedRoles[players[i]!.playerId]).toBe(
        roles7[i],
      );
    }
  });

  it('7 人第 4 轮双败（2 票失败判败红方三败直胜）与 6 人连续 5 次否决（含平票判否）红方直胜', async () => {
    // 子场景 A：7 人第 4 轮收到 2 票失败 -> 判定失败 -> 红方 3 败直胜
    {
      const roles7: readonly AvalonRoleId[] = [
        'MERLIN',
        'PERCIVAL',
        'LOYAL_SERVANT',
        'LOYAL_SERVANT',
        'ASSASSIN',
        'MORGANA',
        'MINION',
      ];
      const { info } = await bootAvalonServer({
        fixedRoleProvider: () => roles7,
        fixedInitialLeaderIndex: 0,
      });
      const { players } = await setupAvalonRoom(info.wsUrl, 7);

      const startMarks = marksOf(players);
      const sid = players[0]!.client.sendGameCommand('start_round', {
        config: {
          usePercivalMorgana: true,
          useMordred: false,
          useOberon: false,
          enableLadyOfLake: false,
        },
      });
      expect((await players[0]!.client.waitForCommandResult(sid)).event).toBe(
        'command_ack',
      );
      const startSnaps = await waitAllSnapshots(
        players,
        startMarks,
        (s) => s.phase === 'TEAM_PROPOSE',
      );
      const roundId = startSnaps[0]!.roundId!;

      // Q1 失败，Q2 成功（关闭湖中仙女直接跳至 Q3），Q3 失败
      await runCompleteQuestRound(
        players,
        roundId,
        [0, 4],
        new Map([[4, false]]),
      );
      const afterQ2 = await runCompleteQuestRound(
        players,
        roundId,
        [0, 1, 2],
        new Map(),
      );
      expect(afterQ2[0]!.phase).toBe('TEAM_PROPOSE');
      expect(afterQ2[0]!.currentQuestNumber).toBe(3);

      await runCompleteQuestRound(
        players,
        roundId,
        [0, 1, 5],
        new Map([[5, false]]),
      );

      // Q4（双败轮）：p4 与 p5 双投失败 -> failCount === 2 -> 任务失败 -> 红方 3 胜结束
      const afterQ4 = await runCompleteQuestRound(
        players,
        roundId,
        [0, 1, 4, 5],
        new Map([
          [4, false],
          [5, false],
        ]),
      );
      expect(afterQ4[0]!.phase).toBe('GAME_OVER');
      expect(afterQ4[0]!.questHistory[3]!.failCount).toBe(2);
      expect(afterQ4[0]!.questHistory[3]!.outcome).toBe('fail');
      expect(afterQ4[0]!.gameOver!.winner).toBe('evil');
      expect(afterQ4[0]!.gameOver!.winReason).toBe('THREE_QUESTS_EVIL');
    }

    // 子场景 B：6 人局连续 5 次否决（第 1 次为 3:3 平票判否）-> 红方直接获胜
    {
      const roles6: readonly AvalonRoleId[] = [
        'MERLIN',
        'PERCIVAL',
        'LOYAL_SERVANT',
        'LOYAL_SERVANT',
        'ASSASSIN',
        'MORGANA',
      ];
      const { info } = await bootAvalonServer({
        fixedRoleProvider: () => roles6,
        fixedInitialLeaderIndex: 0,
      });
      const { players } = await setupAvalonRoom(info.wsUrl, 6);

      const startMarks = marksOf(players);
      const sid = players[0]!.client.sendGameCommand('start_round', {
        config: {
          usePercivalMorgana: true,
          useMordred: false,
          useOberon: false,
          enableLadyOfLake: false,
        },
      });
      expect((await players[0]!.client.waitForCommandResult(sid)).event).toBe(
        'command_ack',
      );
      const startSnaps = await waitAllSnapshots(
        players,
        startMarks,
        (s) => s.phase === 'TEAM_PROPOSE',
      );
      const roundId = startSnaps[0]!.roundId!;

      for (let attempt = 1; attempt <= 5; attempt++) {
        const curSnap = players[0]!.client.latestSnapshot()!;
        const leaderIdx = (attempt - 1) % 6;
        expect(curSnap.leaderPlayerId).toBe(players[leaderIdx]!.playerId);

        const propMarks = marksOf(players);
        const propId = players[leaderIdx]!.client.sendGameCommand(
          'propose_team',
          {
            roundId,
            teamPlayerIds: [players[0]!.playerId, players[1]!.playerId],
          },
        );
        expect(
          (await players[leaderIdx]!.client.waitForCommandResult(propId)).event,
        ).toBe('command_ack');
        await waitAllSnapshots(
          players,
          propMarks,
          (s) => s.phase === 'TEAM_VOTE',
        );

        const voteMarks = marksOf(players);
        for (let i = 0; i < 6; i++) {
          // 第 1 次为 3:3 平票（严格过半规则下判否），其余全员反对
          const approve = attempt === 1 ? i < 3 : false;
          const vid = players[i]!.client.sendGameCommand('vote_team', {
            roundId,
            approve,
          });
          expect(
            (await players[i]!.client.waitForCommandResult(vid)).event,
          ).toBe('command_ack');
        }

        if (attempt < 5) {
          const nextSnaps = await waitAllSnapshots(
            players,
            voteMarks,
            (s) => s.phase === 'TEAM_PROPOSE' && s.rejectedCount === attempt,
          );
          expect(nextSnaps[0]!.voteHistory).toHaveLength(attempt);
          expect(nextSnaps[0]!.voteHistory[attempt - 1]!.approved).toBe(false);
        } else {
          const overSnaps = await waitAllSnapshots(
            players,
            voteMarks,
            (s) => s.phase === 'GAME_OVER',
          );
          expect(overSnaps[0]!.rejectedCount).toBe(5);
          expect(overSnaps[0]!.voteHistory).toHaveLength(5);
          expect(overSnaps[0]!.voteHistory[0]!.approveCount).toBe(3);
          expect(overSnaps[0]!.voteHistory[0]!.rejectCount).toBe(3);
          expect(overSnaps[0]!.gameOver!.winner).toBe('evil');
          expect(overSnaps[0]!.gameOver!.winReason).toBe('FIVE_REJECTIONS');
        }
      }
    }
  });

  it('10 人满编局 + 含 MINION 局：遍历全部 8 角色在所有进行中阶段的严格零泄露属性测试', async () => {
    const auditedRoles = new Set<AvalonRoleId>();

    async function runFullPhaseZeroLeakAudit(
      playerCount: number,
      roles: readonly AvalonRoleId[],
      config: AvalonRoomConfig,
    ): Promise<void> {
      const { info } = await bootAvalonServer({
        fixedRoleProvider: () => roles,
        fixedInitialLeaderIndex: 0,
      });
      const { players } = await setupAvalonRoom(info.wsUrl, playerCount);
      const roleMap = new Map<string, AvalonRoleId>();
      for (let i = 0; i < playerCount; i++) {
        roleMap.set(players[i]!.playerId, roles[i]!);
        auditedRoles.add(roles[i]!);
      }

      const expectedFindings = new Map<
        string,
        Array<{ questNumber: number; targetPlayerId: string; alignment: AvalonAlignment }>
      >();

      // 启动对局 -> TEAM_PROPOSE 审计
      const startMarks = marksOf(players);
      const sid = players[0]!.client.sendGameCommand('start_round', { config });
      expect((await players[0]!.client.waitForCommandResult(sid)).event).toBe(
        'command_ack',
      );
      const startSnaps = await waitAllSnapshots(
        players,
        startMarks,
        (s) => s.phase === 'TEAM_PROPOSE',
      );
      const roundId = startSnaps[0]!.roundId!;
      assertZeroLeakInActivePhase(players, roleMap, expectedFindings);

      // 特别验证：派西维尔在莫甘娜座位号小于梅林时，仍严格按座位序排列人影（绝不梅林优先）
      const percival = players.find((p) => roleMap.get(p.playerId) === 'PERCIVAL');
      const merlin = players.find((p) => roleMap.get(p.playerId) === 'MERLIN');
      const morgana = players.find((p) => roleMap.get(p.playerId) === 'MORGANA');
      if (percival && merlin && morgana) {
        const pSnap = percival.client.latestSnapshot()!;
        const expectedOrder = [merlin, morgana]
          .sort((a, b) => a.seatIndex - b.seatIndex)
          .map((x) => x.playerId);
        expect(pSnap.knownPlayers.map((k) => k.playerId)).toEqual(expectedOrder);
      }

      // 第 1 轮：检查 TEAM_VOTE（半途未投毕）与 QUEST_VOTE（半途未投毕）零泄露
      const goodSeats = players
        .filter((p) => AVALON_ROLE_DICTIONARY[roleMap.get(p.playerId)!].alignment === 'good')
        .map((p) => p.seatIndex);
      const q1Size = avalonQuestTeamSize(playerCount, 1);
      const q1Team = goodSeats.slice(0, q1Size);

      const propMarks = marksOf(players);
      const propId = players[0]!.client.sendGameCommand('propose_team', {
        roundId,
        teamPlayerIds: q1Team.map((s) => players[s]!.playerId),
      });
      expect((await players[0]!.client.waitForCommandResult(propId)).event).toBe(
        'command_ack',
      );
      await waitAllSnapshots(players, propMarks, (s) => s.phase === 'TEAM_VOTE');
      assertZeroLeakInActivePhase(players, roleMap, expectedFindings);

      // 半数玩家先投表决票 -> 审计投票中途不暴露他人赞成/反对
      const halfCount = Math.floor(playerCount / 2);
      const halfVoteMarks = marksOf(players);
      for (let i = 0; i < halfCount; i++) {
        const vid = players[i]!.client.sendGameCommand('vote_team', {
          roundId,
          approve: true,
        });
        expect((await players[i]!.client.waitForCommandResult(vid)).event).toBe(
          'command_ack',
        );
      }
      await waitAllSnapshots(
        players,
        halfVoteMarks,
        (s) => s.teamVoteSubmittedIds.length === halfCount,
      );
      for (let i = halfCount; i < playerCount; i++) {
        expect(players[i]!.client.latestSnapshot()!.myTeamVote).toBeNull();
        expect(players[i]!.client.latestSnapshot()!.voteHistory).toHaveLength(0);
      }
      assertZeroLeakInActivePhase(players, roleMap, expectedFindings);

      // 剩余玩家投赞成进入 QUEST_VOTE
      const restVoteMarks = marksOf(players);
      for (let i = halfCount; i < playerCount; i++) {
        const vid = players[i]!.client.sendGameCommand('vote_team', {
          roundId,
          approve: true,
        });
        expect((await players[i]!.client.waitForCommandResult(vid)).event).toBe(
          'command_ack',
        );
      }
      await waitAllSnapshots(
        players,
        restVoteMarks,
        (s) => s.phase === 'QUEST_VOTE',
      );
      assertZeroLeakInActivePhase(players, roleMap, expectedFindings);

      // 仅 1 名出车成员投任务成功 -> 审计暗投中途零泄露
      const partialQuestMarks = marksOf(players);
      const firstTeamMember = players[q1Team[0]!]!;
      const qvFirst = firstTeamMember.client.sendGameCommand('vote_quest', {
        roundId,
        success: true,
      });
      expect(
        (await firstTeamMember.client.waitForCommandResult(qvFirst)).event,
      ).toBe('command_ack');
      await waitAllSnapshots(
        players,
        partialQuestMarks,
        (s) => s.questVoteSubmittedIds.length === 1,
      );
      for (const other of players) {
        if (other.playerId !== firstTeamMember.playerId) {
          expect(other.client.latestSnapshot()!.myQuestVote).toBeNull();
        }
      }
      assertZeroLeakInActivePhase(players, roleMap, expectedFindings);

      // 完成第 1 轮其余任务投票 -> 第 2 轮
      const finishQ1Marks = marksOf(players);
      for (let k = 1; k < q1Team.length; k++) {
        const m = players[q1Team[k]!]!;
        const qvk = m.client.sendGameCommand('vote_quest', {
          roundId,
          success: true,
        });
        expect((await m.client.waitForCommandResult(qvk)).event).toBe(
          'command_ack',
        );
      }
      await waitAllSnapshots(
        players,
        finishQ1Marks,
        (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 2,
      );

      // 第 2 轮完成 -> 进入 LADY_CHECK 并审计湖中仙女查验前后零泄露
      const q2Team = goodSeats.slice(0, avalonQuestTeamSize(playerCount, 2));
      const afterQ2 = await runCompleteQuestRound(
        players,
        roundId,
        q2Team,
        new Map(),
      );
      expect(afterQ2[0]!.phase).toBe('LADY_CHECK');
      assertZeroLeakInActivePhase(players, roleMap, expectedFindings);

      const holderId = afterQ2[0]!.ladyHolderPlayerId!;
      const holder = players.find((p) => p.playerId === holderId)!;
      const target = players.find(
        (p) =>
          p.playerId !== holderId &&
          !afterQ2[0]!.ladyIneligiblePlayerIds.includes(p.playerId),
      )!;
      const targetAlign =
        AVALON_ROLE_DICTIONARY[roleMap.get(target.playerId)!].alignment;

      const ladyMarks = marksOf(players);
      const lid = holder.client.sendGameCommand('lady_check', {
        roundId,
        targetPlayerId: target.playerId,
      });
      expect((await holder.client.waitForCommandResult(lid)).event).toBe(
        'command_ack',
      );
      await waitAllSnapshots(
        players,
        ladyMarks,
        (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 3,
      );
      expectedFindings.set(holderId, [
        { questNumber: 2, targetPlayerId: target.playerId, alignment: targetAlign },
      ]);
      assertZeroLeakInActivePhase(players, roleMap, expectedFindings);

      // 第 3 轮全蓝成功 -> 进入 ASSASSINATE 并审计终局前零泄露
      const q3Team = goodSeats.slice(0, avalonQuestTeamSize(playerCount, 3));
      const afterQ3 = await runCompleteQuestRound(
        players,
        roundId,
        q3Team,
        new Map(),
      );
      expect(afterQ3[0]!.phase).toBe('ASSASSINATE');
      assertZeroLeakInActivePhase(players, roleMap, expectedFindings);

      // 刺客完成刺杀 -> 仅 GAME_OVER 才公开全员角色
      const assassin = players.find(
        (p) => roleMap.get(p.playerId) === 'ASSASSIN',
      )!;
      const merlinTarget = players.find(
        (p) => roleMap.get(p.playerId) === 'MERLIN',
      )!;
      const overMarks = marksOf(players);
      const aid = assassin.client.sendGameCommand('assassinate', {
        roundId,
        targetPlayerId: merlinTarget.playerId,
      });
      expect((await assassin.client.waitForCommandResult(aid)).event).toBe(
        'command_ack',
      );
      const overSnaps = await waitAllSnapshots(
        players,
        overMarks,
        (s) => s.phase === 'GAME_OVER',
      );
      expect(Object.keys(overSnaps[0]!.gameOver!.revealedRoles)).toHaveLength(
        playerCount,
      );
      for (const p of players) {
        expect(overSnaps[0]!.gameOver!.revealedRoles[p.playerId]).toBe(
          roleMap.get(p.playerId),
        );
      }
    }

    // 场景 A：10 人满编（MORGANA 座位 0 < MERLIN 座位 4；含 MORDRED 与 OBERON）
    await runFullPhaseZeroLeakAudit(
      10,
      [
        'MORGANA',
        'PERCIVAL',
        'LOYAL_SERVANT',
        'ASSASSIN',
        'MERLIN',
        'MORDRED',
        'OBERON',
        'LOYAL_SERVANT',
        'LOYAL_SERVANT',
        'LOYAL_SERVANT',
      ],
      {
        usePercivalMorgana: true,
        useMordred: true,
        useOberon: true,
        enableLadyOfLake: true,
      },
    );

    // 场景 B：8 人局覆盖 MINION（普通红方爪牙）与湖中仙女
    await runFullPhaseZeroLeakAudit(
      8,
      [
        'MERLIN',
        'PERCIVAL',
        'LOYAL_SERVANT',
        'LOYAL_SERVANT',
        'LOYAL_SERVANT',
        'ASSASSIN',
        'MORGANA',
        'MINION',
      ],
      {
        usePercivalMorgana: true,
        useMordred: false,
        useOberon: false,
        enableLadyOfLake: true,
      },
    );

    // 确认全部 8 个阿瓦隆角色均已覆盖零泄露属性断言
    expect([...auditedRoles].sort()).toEqual([...AVALON_ROLE_IDS].sort());
  });

  it('断线重连恢复与全阶段防卡死超时自动推进', async () => {
    const roles7: readonly AvalonRoleId[] = [
      'MERLIN',
      'PERCIVAL',
      'LOYAL_SERVANT',
      'LOYAL_SERVANT',
      'ASSASSIN',
      'MORGANA',
      'OBERON',
    ];
    const { info } = await bootAvalonServer({
      fixedRoleProvider: () => roles7,
      fixedInitialLeaderIndex: 0,
      timing: {
        teamProposeDurationMs: 400,
        teamVoteDurationMs: 400,
        questVoteDurationMs: 400,
        ladyCheckDurationMs: 400,
        assassinateDurationMs: 400,
      },
    });
    const { roomCode, players } = await setupAvalonRoom(info.wsUrl, 7);
    const p0 = players[0]!;

    const startMarks = marksOf(players);
    const sid = p0.client.sendGameCommand('start_round', {
      config: {
        usePercivalMorgana: true,
        useMordred: false,
        useOberon: true,
        enableLadyOfLake: true,
      },
    });
    expect((await p0.client.waitForCommandResult(sid)).event).toBe(
      'command_ack',
    );
    const startSnaps = await waitAllSnapshots(
      players,
      startMarks,
      (s) => s.phase === 'TEAM_PROPOSE',
    );
    const roundId = startSnaps[0]!.roundId!;
    expect(startSnaps[0]!.phaseEndsAt).not.toBeNull();

    // 1) 队长 p0 突然断线 -> TEAM_PROPOSE 超时自动提名（不卡死）进入 TEAM_VOTE
    const proposeTimeoutMarks = marksOf(players);
    await p0.client.close();
    const onlinePlayers = players.slice(1);
    const voteSnaps = await waitAllSnapshots(
      onlinePlayers,
      proposeTimeoutMarks.slice(1),
      (s) => s.phase === 'TEAM_VOTE',
    );
    expect(voteSnaps[0]!.proposedTeam).toHaveLength(2);
    // 优先挑选在线玩家出车
    expect(voteSnaps[0]!.proposedTeam).not.toContain(p0.playerId);

    // 2) 仅 4 名在线玩家投赞成（其余 3 人未投），等待 TEAM_VOTE 超时 -> 未投票默认反对，4:3 通过进 QUEST_VOTE
    const questMarks = marksOf(onlinePlayers);
    await Promise.all(
      onlinePlayers.slice(0, 4).map(async (pl) => {
        const vid = pl.client.sendGameCommand('vote_team', {
          roundId,
          approve: true,
        });
        expect((await pl.client.waitForCommandResult(vid)).event).toBe(
          'command_ack',
        );
      }),
    );
    await waitAllSnapshots(
      onlinePlayers,
      questMarks,
      (s) => s.phase === 'QUEST_VOTE',
    );

    // 3) 断线的 p0 凭 recoveryToken 重连，精确恢复身份与私有视野
    const reconnected = await AvalonWsClient.connect(info.wsUrl);
    activeClients.push(reconnected);
    p0.client = reconnected;
    const recId = cmdId();
    reconnected.send({
      event: 'reconnect_room',
      commandId: recId,
      roomCode,
      playerId: p0.playerId,
      recoveryToken: p0.recoveryToken,
    });
    const recJoined = await reconnected.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined' && e.commandId === recId);
    const recSnap = recJoined.snapshot.game as unknown as AvalonSnapshot;
    expect(recSnap.myRole).toBe('MERLIN');
    expect(recSnap.knownPlayers).toHaveLength(3); // ASSASSIN + MORGANA + OBERON

    // 4) QUEST_VOTE 无人投票 -> 超时默认全员成功（零阵营泄露），推进至第 2 轮 TEAM_PROPOSE
    const zeroMarks = players.map(() => 0);
    const afterQ1 = await waitAllSnapshots(
      players,
      zeroMarks,
      (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 2,
    );
    expect(afterQ1[0]!.goodWins).toBe(1);
    expect(afterQ1[0]!.questHistory[0]!.outcome).toBe('success');

    // 5) 手动完成第 2 轮进入 LADY_CHECK -> 不操作等待超时跳过查验推进至第 3 轮
    const afterQ2 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 1, 2],
      new Map(),
    );
    expect(afterQ2[0]!.phase).toBe('LADY_CHECK');

    const afterLadyTimeout = await waitAllSnapshots(
      players,
      zeroMarks,
      (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 3,
    );
    expect(afterLadyTimeout[0]!.ladyHistory).toHaveLength(0);

    // 6) 手动完成第 3 轮进入 ASSASSINATE -> 刺客不操作等待超时判蓝方胜
    const afterQ3 = await runCompleteQuestRound(
      players,
      roundId,
      [0, 1, 2],
      new Map(),
    );
    expect(afterQ3[0]!.phase).toBe('ASSASSINATE');

    const overSnaps = await waitAllSnapshots(
      players,
      zeroMarks,
      (s) => s.phase === 'GAME_OVER',
    );
    expect(overSnaps[0]!.gameOver!.winner).toBe('good');
    expect(overSnaps[0]!.gameOver!.winReason).toBe('ASSASSIN_MISSED');
    expect(overSnaps[0]!.gameOver!.assassinTargetPlayerId).toBeNull();
  });

  it('任务暗投匿名化他人提交进度且全员投毕后经过密封洗牌缓冲再开牌，防止最后点破坏立刻暴露', async () => {
    const fixedRoles: AvalonRoleId[] = [
      'MERLIN',
      'PERCIVAL',
      'LOYAL_SERVANT',
      'MORGANA',
      'ASSASSIN',
    ];
    const { info } = await bootAvalonServer({
      fixedRoleProvider: () => fixedRoles,
      fixedInitialLeaderIndex: 0,
      timing: { questVoteRevealDelayMs: 260 },
      rng: () => 0.5,
    });
    const { players } = await setupAvalonRoom(info.wsUrl, 5);
    const startMarks = marksOf(players);
    const sid = players[0]!.client.sendGameCommand('start_round', {});
    expect((await players[0]!.client.waitForCommandResult(sid)).event).toBe('command_ack');
    const startSnaps = await waitAllSnapshots(players, startMarks, (s) => s.phase === 'TEAM_PROPOSE');
    const roundId = startSnaps[0]!.roundId!;

    // 1号(蓝) 与 4号(红) 出车
    const proposeMarks = marksOf(players);
    const pid = players[0]!.client.sendGameCommand('propose_team', {
      roundId,
      teamPlayerIds: [players[0]!.playerId, players[3]!.playerId],
    });
    expect((await players[0]!.client.waitForCommandResult(pid)).event).toBe('command_ack');
    await waitAllSnapshots(players, proposeMarks, (s) => s.phase === 'TEAM_VOTE');

    const voteMarks = marksOf(players);
    await Promise.all(
      players.map(async (p) => {
        const vid = p.client.sendGameCommand('vote_team', { roundId, approve: true });
        expect((await p.client.waitForCommandResult(vid)).event).toBe('command_ack');
      }),
    );
    await waitAllSnapshots(players, voteMarks, (s) => s.phase === 'QUEST_VOTE');

    // 1号蓝方先投成功 -> 其他人快照中只看到数量为 1 且绝不包含 1号真实 playerId
    const m1 = marksOf(players);
    const q1 = players[0]!.client.sendGameCommand('vote_quest', { roundId, success: true });
    expect((await players[0]!.client.waitForCommandResult(q1)).event).toBe('command_ack');
    const afterFirst = await waitAllSnapshots(
      players,
      m1,
      (s) => s.questVoteSubmittedIds.length === 1,
    );
    expect(afterFirst[0]!.questVoteSubmittedIds).toContain(players[0]!.playerId);
    expect(afterFirst[1]!.questVoteSubmittedIds).not.toContain(players[0]!.playerId);
    expect(afterFirst[3]!.questVoteSubmittedIds).not.toContain(players[0]!.playerId);

    // 4号红方点击破坏 -> 不得立刻跳到下一阶段，须保留在 QUEST_VOTE 密封洗牌缓冲中，再自动结算
    const m2 = marksOf(players);
    const q2 = players[3]!.client.sendGameCommand('vote_quest', { roundId, success: false });
    const ack2 = await players[3]!.client.waitForCommandResult(q2);
    expect(ack2.event).toBe('command_ack');
    const shuffling = await waitAllSnapshots(
      players,
      m2,
      (s) => s.phase === 'QUEST_VOTE' && s.questVoteSubmittedIds.length === 2,
    );
    expect(shuffling[0]!.questHistory).toHaveLength(0);

    const revealed = await waitAllSnapshots(
      players,
      m2,
      (s) => s.phase === 'TEAM_PROPOSE' && s.currentQuestNumber === 2,
    );
    expect(revealed[0]!.questHistory[0]!.outcome).toBe('fail');
    expect(revealed[0]!.questHistory[0]!.failCount).toBe(1);
  });
});
