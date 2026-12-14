/**
 * 「火拼泡泡龙（bubble-battle）」全套自动化测试：
 * 1. 共享确定性六边形物理引擎单测（奇偶行 6 邻接对称性、墙壁多重反弹、同色 >= 3 消除、
 *    悬空整片 BFS 掉落、bomb 2 圈爆破、rainbow 万能多团消除、ice 6 秒冰霜、第 12 行越界 KO 与绝境救球、
 *    顶部攻击行压入与越界判定）；
 * 2. 真实 HTTP + 真实 WebSocket 多人联机集成测试（零 mock）：
 *    - 2 人同种子公平开局、难度预设切换、交换备用泡泡、轻量 `update_aim` 广播不刷大快照；
 *    - 连击/塌方触发攻击顶行 + 对手先抵消待落攻击行；
 *    - 待落攻击行 2 发射击未抵消自动压入 + 冰冻泡泡施加 6 秒减速与 1100ms 冷却拦截及解冻恢复；
 *    - 3 人联机首位 KO 淘汰观战禁射、终局夺冠排名与 `return_to_lobby`；
 *    - 自然定时压顶波次（`bubble_pressure_wave`）同步越界按得分公平分胜负。
 */

import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  BUBBLE_BATTLE_GAME_ID,
  BUBBLE_BOARD_WIDTH,
  BUBBLE_FREEZE_DURATION_MS,
  BUBBLE_GRID_COLS,
  BUBBLE_GRID_ROWS,
  BUBBLE_RADIUS,
  applyGarbageRows,
  computeBubbleTrajectory,
  countBubblesInGrid,
  createEmptyBubbleGrid,
  createInitialBubbleGrid,
  getBubbleNeighborCoords,
  getBubbleRowCols,
  gridToBoardPos,
  platformServerEventSchema,
  resolveBubbleShot,
  type BubbleBattleSnapshot,
  type BubbleGrid,
  type BubbleKind,
  type PlatformServerEvent,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import { createBubbleBattlePlugin } from '../src/plugins/bubble-battle/BubbleBattlePlugin.js';
import type { BubbleBattleSessionOptions } from '../src/plugins/bubble-battle/BubbleBattleSession.js';

function cmdId(): string {
  return crypto.randomUUID();
}

function makeAvalancheTestGrid(): BubbleGrid {
  const grid = createEmptyBubbleGrid();
  // 左上角锚定一颗不相关泡泡，便于区分悬空掉落与保留锚定泡泡
  grid[0]![0] = 'amber';
  // 顶部一对红泡，正下方 (1, 3) 为直瞄落点
  grid[0]![3] = 'crimson';
  grid[0]![4] = 'crimson';
  // 仅通过 (0, 3) 挂靠的 3 颗悬空团块（全部位于 x <= 120，绝不遮挡正上方 x=160 射线）
  grid[1]![2] = 'azure';
  grid[2]![2] = 'emerald';
  grid[2]![1] = 'violet';
  return grid;
}

function makeCenterOverflowStackGrid(): BubbleGrid {
  const grid = createEmptyBubbleGrid();
  for (let row = 0; row < BUBBLE_GRID_ROWS; row++) {
    grid[row]![3] = row % 2 === 0 ? 'emerald' : 'azure';
  }
  return grid;
}

class BubbleWsClient {
  readonly ws: WebSocket;
  readonly frames: PlatformServerEvent[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const text = data.toString('utf8');
      this.frames.push(platformServerEventSchema.parse(JSON.parse(text)));
    });
  }

  static async connect(wsUrl: string): Promise<BubbleWsClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new BubbleWsClient(ws);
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
    for (let i = fromIndex; i < this.frames.length; i++) {
      const ev = this.frames[i]!;
      if (predicate(ev)) return ev as T;
    }

    return new Promise<T>((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const timer = setInterval(() => {
        for (let i = fromIndex; i < this.frames.length; i++) {
          const ev = this.frames[i]!;
          if (predicate(ev)) {
            clearInterval(timer);
            resolve(ev as T);
            return;
          }
        }
        if (Date.now() > deadline) {
          clearInterval(timer);
          reject(
            new Error(
              `等待火拼泡泡龙 WS 帧超时 (${timeoutMs}ms)，已收到 ${this.frames.length} 帧`,
            ),
          );
        }
      }, 15);
    });
  }

  latestGameSnapshot(): BubbleBattleSnapshot {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const ev = this.frames[i]!;
      if (ev.event === 'room_snapshot' || ev.event === 'room_joined') {
        return ev.snapshot.game as BubbleBattleSnapshot;
      }
    }
    throw new Error('客户端尚未收到任何房间快照');
  }

  countSnapshots(): number {
    return this.frames.filter(
      (ev) => ev.event === 'room_snapshot' || ev.event === 'room_joined',
    ).length;
  }

  async close(): Promise<void> {
    if (
      this.ws.readyState === WebSocket.CLOSED ||
      this.ws.readyState === WebSocket.CLOSING
    ) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

interface JoinedBubblePlayer {
  readonly nickname: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  readonly client: BubbleWsClient;
}

const servers: AppServerInstance[] = [];
const clients: BubbleWsClient[] = [];

async function bootBubbleServer(
  bubbleOptions: BubbleBattleSessionOptions = {},
) {
  const srv = createAppServer({
    port: 0,
    heartbeatIntervalMs: 0,
    wsRateLimit: false,
    extraPlugins: [createBubbleBattlePlugin(bubbleOptions)],
  });
  servers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

async function setupBubbleRoom(
  wsUrl: string,
  nicknames: readonly string[],
): Promise<{ roomCode: string; players: JoinedBubblePlayer[] }> {
  const players: JoinedBubblePlayer[] = [];
  let roomCode = '';

  for (let i = 0; i < nicknames.length; i++) {
    const c = await BubbleWsClient.connect(wsUrl);
    clients.push(c);
    const id = cmdId();
    if (i === 0) {
      c.send({
        event: 'create_room',
        commandId: id,
        gameId: BUBBLE_BATTLE_GAME_ID,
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
  for (const c of clients.splice(0)) {
    await c.close().catch(() => {});
  }
  for (const srv of servers.splice(0)) {
    await srv.close().catch(() => {});
  }
});

// ============================================================
// 第一部分：共享确定性六边形蜂窝物理引擎单测
// ============================================================

describe('火拼泡泡龙共享六边形物理引擎单测', () => {
  it('偶/奇数行蜂窝 6 邻接完全对称且相邻圆心距恒等于 2R', () => {
    expect(getBubbleRowCols(0)).toBe(BUBBLE_GRID_COLS);
    expect(getBubbleRowCols(1)).toBe(BUBBLE_GRID_COLS - 1);

    const evenNeighbors = getBubbleNeighborCoords({ row: 2, col: 3 });
    expect(evenNeighbors).toEqual([
      { row: 1, col: 2 },
      { row: 1, col: 3 },
      { row: 2, col: 2 },
      { row: 2, col: 4 },
      { row: 3, col: 2 },
      { row: 3, col: 3 },
    ]);

    const oddNeighbors = getBubbleNeighborCoords({ row: 1, col: 3 });
    expect(oddNeighbors).toEqual([
      { row: 0, col: 3 },
      { row: 0, col: 4 },
      { row: 1, col: 2 },
      { row: 1, col: 4 },
      { row: 2, col: 3 },
      { row: 2, col: 4 },
    ]);

    // 全盘双向邻接对称 + 严格六边形几何等距验证
    for (let row = 0; row < BUBBLE_GRID_ROWS; row++) {
      for (let col = 0; col < getBubbleRowCols(row); col++) {
        const origin = { row, col };
        const originPos = gridToBoardPos(origin);
        for (const n of getBubbleNeighborCoords(origin)) {
          const back = getBubbleNeighborCoords(n);
          expect(back.some((b) => b.row === row && b.col === col)).toBe(true);
          const nPos = gridToBoardPos(n);
          const dist = Math.hypot(originPos.x - nPos.x, originPos.y - nPos.y);
          expect(dist).toBeCloseTo(BUBBLE_RADIUS * 2, 6);
        }
      }
    }
  });

  it('同种子 createInitialBubbleGrid 100% 确定性一致，不同种子盘面不同', () => {
    const g1 = createInitialBubbleGrid(20261214, 5);
    const g2 = createInitialBubbleGrid(20261214, 5);
    const g3 = createInitialBubbleGrid(999999, 5);

    expect(g1).toEqual(g2);
    expect(g1).not.toEqual(g3);
    expect(g1.length).toBe(BUBBLE_GRID_ROWS);
    expect(g1[0]!.every((c) => c !== null)).toBe(true);
    expect(g1[4]!.every((c) => c !== null)).toBe(true);
    expect(g1[5]!.every((c) => c === null)).toBe(true);
  });

  it('墙壁多重反弹轨迹精确折返并正确吸附目标网格', () => {
    const empty = createEmptyBubbleGrid();

    const straight = computeBubbleTrajectory(empty, 0);
    expect(straight.bounces).toBe(0);
    expect(straight.points.length).toBe(2);
    expect(straight.landingCell).toEqual({ row: 0, col: 3 });

    const banked = computeBubbleTrajectory(empty, 0.9);
    expect(banked.bounces).toBe(2);
    expect(banked.points.length).toBe(4);
    expect(banked.points[1]!.x).toBeCloseTo(
      BUBBLE_BOARD_WIDTH - BUBBLE_RADIUS,
      5,
    );
    expect(banked.points[2]!.x).toBeCloseTo(BUBBLE_RADIUS, 5);
    expect(banked.landingCell.row).toBe(0);
  });

  it('同色 >= 3 消除并触发悬空整片 BFS 掉落，同时换算攻击顶行与高额加分', () => {
    const grid = makeAvalancheTestGrid();
    const res = resolveBubbleShot(grid, {
      angleRad: 0,
      bubble: 'crimson',
      currentCombo: 0,
    });

    expect(res.landingCell).toEqual({ row: 1, col: 3 });
    expect(res.poppedCells).toHaveLength(3);
    expect(res.droppedCells).toHaveLength(3);
    expect(
      res.droppedCells.map((c) => `${c.row},${c.col}`),
    ).toEqual(['1,2', '2,1', '2,2']);
    expect(res.nextGrid[0]![0]).toBe('amber');
    expect(countBubblesInGrid(res.nextGrid)).toBe(1);
    expect(res.nextCombo).toBe(1);
    expect(res.garbageProduced).toBe(1);
    expect(res.scoreDelta).toBe(3 * 100 + 3 * 220);
    expect(res.overflowed).toBe(false);

    // 连击 combo >= 2 时即使纯 3 消无掉落也应产生攻击顶行
    const simpleGrid = createEmptyBubbleGrid();
    simpleGrid[0]![0] = 'amber';
    simpleGrid[0]![3] = 'crimson';
    simpleGrid[0]![4] = 'crimson';
    const comboRes = resolveBubbleShot(simpleGrid, {
      angleRad: 0,
      bubble: 'crimson',
      currentCombo: 1,
    });
    expect(comboRes.nextCombo).toBe(2);
    expect(comboRes.garbageProduced).toBeGreaterThanOrEqual(1);
  });

  it('bomb 炸弹引爆周围 2 圈内全部泡泡（含跨越空位的 2 圈），并保留 3 圈外安全泡', () => {
    const grid = createEmptyBubbleGrid();
    grid[0]![0] = 'amber'; // 距离 (1,3) 为 3 圈，必须存活
    grid[0]![2] = 'emerald'; // 2 圈
    grid[0]![3] = 'crimson'; // 1 圈
    grid[0]![4] = 'azure'; // 1 圈
    grid[0]![5] = 'violet'; // 2 圈
    grid[1]![1] = 'rose'; // 隔着空位 (1,2) 处于 2 圈内，必须被炸毁

    const res = resolveBubbleShot(grid, { angleRad: 0, bubble: 'bomb' });
    expect(res.specialTriggered).toBe('bomb');
    expect(res.landingCell).toEqual({ row: 1, col: 3 });
    expect(res.poppedCells).toHaveLength(6);
    expect(res.nextGrid[0]![0]).toBe('amber');
    expect(countBubblesInGrid(res.nextGrid)).toBe(1);
    expect(res.garbageProduced).toBeGreaterThanOrEqual(1);
  });

  it('rainbow 彩虹万能消除邻接全部 >= 2 的同色团块，未达标单颗不误消而走悬空掉落', () => {
    const grid = createEmptyBubbleGrid();
    grid[0]![0] = 'amber'; // 远端锚定保留
    grid[0]![2] = 'crimson';
    grid[0]![3] = 'crimson';
    grid[0]![4] = 'azure';
    grid[0]![5] = 'azure';
    grid[1]![2] = 'emerald'; // 邻接 (1,3) 的单颗绿泡，仅挂靠于 (0,2)/(0,3)

    const res = resolveBubbleShot(grid, { angleRad: 0, bubble: 'rainbow' });
    expect(res.specialTriggered).toBe('rainbow');
    expect(res.landingCell).toEqual({ row: 1, col: 3 });
    expect(res.poppedCells).toHaveLength(5);
    expect(res.droppedCells).toEqual([
      { row: 1, col: 2, kind: 'emerald' },
    ]);
    expect(res.nextGrid[0]![0]).toBe('amber');
    expect(countBubblesInGrid(res.nextGrid)).toBe(1);
  });

  it('ice 冰冻泡泡触发 1 圈霜爆并返回 6000ms 冰霜减速时长', () => {
    const grid = createEmptyBubbleGrid();
    grid[0]![0] = 'amber';
    grid[0]![3] = 'crimson';
    grid[0]![4] = 'azure';

    const res = resolveBubbleShot(grid, { angleRad: 0, bubble: 'ice' });
    expect(res.specialTriggered).toBe('ice');
    expect(res.freezeTargetMs).toBe(BUBBLE_FREEZE_DURATION_MS);
    expect(res.poppedCells).toHaveLength(3);
    expect(res.nextGrid[0]![0]).toBe('amber');
  });

  it('第 12 行越界触发 KO，但落于第 12 行成功三消可完成绝境救球；顶部压入攻击行带缺口且准确判 KO', () => {
    // 1. 普通射偏落入第 12 行 -> overflowed = true
    const stack = makeCenterOverflowStackGrid();
    const koRes = resolveBubbleShot(stack, { angleRad: 0, bubble: 'crimson' });
    expect(koRes.landingCell.row).toBe(BUBBLE_GRID_ROWS);
    expect(koRes.overflowed).toBe(true);

    // 2. 落入第 12 行刚好凑齐同色三消 -> 绝境救球 overflowed = false
    const clutchGrid = makeCenterOverflowStackGrid();
    clutchGrid[10]![3] = 'crimson';
    clutchGrid[11]![3] = 'crimson';
    const saveRes = resolveBubbleShot(clutchGrid, {
      angleRad: 0,
      bubble: 'crimson',
    });
    expect(saveRes.poppedCells).toHaveLength(3);
    expect(saveRes.overflowed).toBe(false);

    // 3. applyGarbageRows 顶部压入：带 1 个随机缺口且防水平同色三连；第 11 行被推越界则 KO
    const empty = createEmptyBubbleGrid();
    const pushed = applyGarbageRows(empty, 2, 12345);
    expect(pushed.overflowed).toBe(false);
    expect(pushed.rowsAdded).toBe(2);
    expect(pushed.nextGrid[0]!.filter((c) => c === null)).toHaveLength(1);
    expect(pushed.nextGrid[1]!.filter((c) => c === null)).toHaveLength(1);

    const nearFull = createEmptyBubbleGrid();
    nearFull[BUBBLE_GRID_ROWS - 1]![2] = 'violet';
    const pushedKo = applyGarbageRows(nearFull, 1, 54321);
    expect(pushedKo.overflowed).toBe(true);
  });
});

// ============================================================
// 第二部分：2 人与 3 人真实 WebSocket 联机对局集成测试
// ============================================================

describe('火拼泡泡龙多人 WS 实时对战集成测试', () => {
  it('1 人开房开局返回 INVALID_PLAYER_COUNT；2 人同种子公平开局、难度配置、交换泡泡与轻量瞄准同步', async () => {
    let fakeNow = 10_000;
    const { info } = await bootBubbleServer({
      seedProvider: () => 20261214,
      now: () => fakeNow,
      pressureIntervalMs: 0,
    });

    // 1 人尝试开局被拦截
    const soloClient = await BubbleWsClient.connect(info.wsUrl);
    clients.push(soloClient);
    const createId = cmdId();
    soloClient.send({
      event: 'create_room',
      commandId: createId,
      gameId: BUBBLE_BATTLE_GAME_ID,
      nickname: '单人测试',
    });
    await soloClient.waitFor(
      (e) => e.event === 'room_joined' && e.commandId === createId,
    );
    const soloStartId = soloClient.sendGameCommand('start_round');
    const soloErr = await soloClient.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === soloStartId);
    expect(soloErr.code).toBe('INVALID_PLAYER_COUNT');

    // 2 人正常建房与开局
    const { players } = await setupBubbleRoom(info.wsUrl, ['赤龙', '苍龙']);
    const [p1, p2] = players as [JoinedBubblePlayer, JoinedBubblePlayer];

    // 非房主配置难度返回 HOST_ONLY
    const badCfgId = p2.client.sendGameCommand('configure_game', {
      difficulty: 'hyper',
    });
    const cfgErr = await p2.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === badCfgId);
    expect(cfgErr.code).toBe('HOST_ONLY');

    // 房主配置为 hyper 后再切回 classic
    const cfgId = p1.client.sendGameCommand('configure_game', {
      difficulty: 'hyper',
    });
    await p1.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === cfgId,
    );
    expect(p1.client.latestGameSnapshot().difficulty).toBe('hyper');

    const startId = p1.client.sendGameCommand('start_round', {
      difficulty: 'classic',
    });
    await p1.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === startId,
    );
    await p2.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).phase === 'PLAYING',
    );

    const snap1 = p1.client.latestGameSnapshot();
    const snap2 = p2.client.latestGameSnapshot();
    expect(snap1.phase).toBe('PLAYING');
    expect(snap1.difficulty).toBe('classic');
    expect(snap1.roundId).toBeTruthy();

    // 同种子公平开局：双方初始盘面、当前泡与下一颗备用泡完全一致
    const v1 = snap1.players.find((p) => p.playerId === p1.playerId)!;
    const v2 = snap2.players.find((p) => p.playerId === p2.playerId)!;
    expect(v1.grid).toEqual(v2.grid);
    expect(v1.currentBubble).toBe(v2.currentBubble);
    expect(v1.nextBubble).toBe(v2.nextBubble);

    // 交换当前与备用泡泡（先等待对手收到 swap 快照，确保后续 update_aim 零快照断言严格无竞态）
    const beforeCur = v1.currentBubble;
    const beforeNext = v1.nextBubble;
    const p2IdxBeforeSwap = p2.client.frames.length;
    const swapId = p1.client.sendGameCommand('swap_bubble', {
      roundId: snap1.roundId,
    });
    await p1.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === swapId,
    );
    await p2.client.waitFor(
      (e) => e.event === 'room_snapshot',
      p2IdxBeforeSwap,
    );
    const afterSwapV1 = p1.client
      .latestGameSnapshot()
      .players.find((p) => p.playerId === p1.playerId)!;
    expect(afterSwapV1.currentBubble).toBe(beforeNext);
    expect(afterSwapV1.nextBubble).toBe(beforeCur);

    // 高频 update_aim 仅广播轻量 plugin_event，不刷大快照
    const snapCountBeforeAim = p2.client.countSnapshots();
    const aimFrameIdx = p2.client.frames.length;
    fakeNow += 50;
    const aimId = p1.client.sendGameCommand('update_aim', {
      roundId: snap1.roundId,
      angleRad: 0.45,
    });
    await p1.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === aimId,
    );
    const aimEvent = await p2.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) => e.event === 'plugin_event' && e.kind === 'bubble_aim_updated',
      aimFrameIdx,
    );
    expect(aimEvent.payload.playerId).toBe(p1.playerId);
    expect(aimEvent.payload.angleRad).toBeCloseTo(0.45, 5);
    expect(p2.client.countSnapshots()).toBe(snapCountBeforeAim);
  });

  it('2 人火拼攻防闭环：连击/塌方发攻击顶行 -> 对手消除优先抵消 -> 2 次未抵消压入盘面 + 冰冻 1100ms 冷却拦截', async () => {
    let fakeNow = 20_000;
    const queue: readonly BubbleKind[] = [
      'crimson',
      'ice',
      'rose',
      'amber',
      'violet',
    ];
    const { info } = await bootBubbleServer({
      seedProvider: () => 4242,
      now: () => fakeNow,
      pressureIntervalMs: 0,
      fixedInitialGridProvider: () => makeAvalancheTestGrid(),
      forcedBubbleQueueProvider: () => queue,
    });

    const { players } = await setupBubbleRoom(info.wsUrl, ['火龙', '冰龙']);
    const [alice, bob] = players as [JoinedBubblePlayer, JoinedBubblePlayer];

    const startId = alice.client.sendGameCommand('start_round');
    await alice.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === startId,
    );
    await bob.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).phase === 'PLAYING',
    );
    const roundId = alice.client.latestGameSnapshot().roundId!;

    // 1. Alice 发射红泡触发 3 消 + 3 悬空掉落，向 Bob 发送 1 行预警攻击顶行
    const fxIdx1 = bob.client.frames.length;
    const f1 = alice.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0,
    });
    await alice.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === f1,
    );
    const fx1 = await bob.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) => e.event === 'plugin_event' && e.kind === 'bubble_shot_fx',
      fxIdx1,
    );
    expect(fx1.payload.playerId).toBe(alice.playerId);
    expect(fx1.payload.attackTargetId).toBe(bob.playerId);
    expect(fx1.payload.attackCount).toBe(1);

    await bob.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).players.find(
          (p) => p.playerId === bob.playerId,
        )?.pendingGarbage === 1,
    );

    // 2. Bob 立即触发自身 3 消 + 3 掉落，经典火拼反击：先抵消 1 行待落攻击，自己盘面零压行！
    const fxIdx2 = alice.client.frames.length;
    const f2 = bob.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0,
    });
    await bob.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === f2,
    );
    const fx2 = await alice.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) => e.event === 'plugin_event' && e.kind === 'bubble_shot_fx',
      fxIdx2,
    );
    expect(fx2.payload.playerId).toBe(bob.playerId);
    expect(fx2.payload.offsetCount).toBe(1);
    expect(fx2.payload.attackCount).toBe(0);
    expect(fx2.payload.garbageDroppedSelf).toBe(0);

    const bobAfterOffset = bob.client
      .latestGameSnapshot()
      .players.find((p) => p.playerId === bob.playerId)!;
    expect(bobAfterOffset.pendingGarbage).toBe(0);

    // 3. Alice 连射拦截测试（正常冷却 280ms）：仅过 100ms 应被 RATE_LIMITED
    fakeNow += 100;
    const fastId = alice.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0,
    });
    const fastErr = await alice.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === fastId);
    expect(fastErr.code).toBe('RATE_LIMITED');

    // 4. 冷却后 Alice 发射冰冻泡泡（此时处于 combo 2 -> 产生 1 行攻击 + 6000ms 冰霜减速！）
    fakeNow += 300; // 距上次 400ms > 280ms
    const fxIdx3 = bob.client.frames.length;
    const f3 = alice.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0,
    });
    await alice.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === f3,
    );
    const fx3 = await bob.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) => e.event === 'plugin_event' && e.kind === 'bubble_shot_fx',
      fxIdx3,
    );
    expect(fx3.payload.specialTriggered).toBe('ice');
    expect(fx3.payload.attackTargetId).toBe(bob.playerId);
    expect(fx3.payload.freezeAppliedMs).toBe(BUBBLE_FREEZE_DURATION_MS);
    expect(fx3.payload.attackCount).toBe(1);

    await bob.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).players.find(
          (p) => p.playerId === bob.playerId,
        )?.frozenUntil ===
          fakeNow + BUBBLE_FREEZE_DURATION_MS,
    );

    // 5. Bob 处于冰冻状态且手握 1 行 pendingGarbage（countdown = 2）
    // 先把冰泡换到备用槽，连续发射 2 发未消除泡泡验证：
    //   a) 冰冻期 500ms 间隔仍被 1100ms 冷却拦截；
    //   b) 第 2 发未抵消后待落攻击行自动压入 Bob 盘面！
    const swapBobId = bob.client.sendGameCommand('swap_bubble', { roundId });
    await bob.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === swapBobId,
    );
    const bobBubblesBeforeMiss = countBubblesInGrid(
      bob.client
        .latestGameSnapshot()
        .players.find((p) => p.playerId === bob.playerId)!.grid,
    );

    fakeNow += 800; // 距 Bob 上次发射（20000）已过 1200ms > 1100ms 冰冻冷却，本次发射成功（记作第 1 次未抵消）
    const miss1 = bob.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0.28,
    });
    await bob.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === miss1,
    );

    // 冰冻期间隔 500ms（大于 280ms 但小于 1100ms）必须被 RATE_LIMITED 拦截
    fakeNow += 500;
    const frozenBlockedId = bob.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0.2,
    });
    const frozenErr = await bob.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === frozenBlockedId);
    expect(frozenErr.code).toBe('RATE_LIMITED');

    // 等待超过 1100ms 冷却后，再把冰泡换走（换回 amber）发射第 2 次未抵消 -> 攻击行落入盘面！
    const swapBob2 = bob.client.sendGameCommand('swap_bubble', { roundId });
    await bob.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === swapBob2,
    );
    fakeNow += 700; // 距 miss1 共 1200ms > 1100ms
    const fxIdxDrop = bob.client.frames.length;
    const miss2 = bob.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0.2,
    });
    await bob.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === miss2,
    );
    const fxDrop = await bob.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) => e.event === 'plugin_event' && e.kind === 'bubble_shot_fx',
      fxIdxDrop,
    );
    expect(fxDrop.payload.garbageDroppedSelf).toBe(1);

    const bobAfterDrop = bob.client
      .latestGameSnapshot()
      .players.find((p) => p.playerId === bob.playerId)!;
    expect(bobAfterDrop.pendingGarbage).toBe(0);
    // 原有泡泡 + 2 发未消射出 + 1 攻击行（8 格减去 1 缺口 = 7 颗）
    expect(countBubblesInGrid(bobAfterDrop.grid)).toBe(
      bobBubblesBeforeMiss + 2 + 7,
    );

    // 6. 冰冻过期后（> 6000ms）恢复 280ms 正常发射冷却
    fakeNow += BUBBLE_FREEZE_DURATION_MS + 100;
    const afterThaw1 = bob.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: -0.25,
    });
    await bob.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === afterThaw1,
    );
    fakeNow += 350; // > 280ms 且 < 1100ms
    const afterThaw2 = bob.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: -0.15,
    });
    await bob.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === afterThaw2,
    );
  });

  it('3 人联机火拼：首位 KO 淘汰观战禁射、次位 KO 触发 RESULT 排名与 return_to_lobby', async () => {
    let fakeNow = 30_000;
    const { info } = await bootBubbleServer({
      seedProvider: () => 7777,
      now: () => fakeNow,
      pressureIntervalMs: 0,
      fixedInitialGridProvider: () => makeCenterOverflowStackGrid(),
      forcedBubbleQueueProvider: () => ['crimson', 'amber', 'rose'],
    });

    const { players } = await setupBubbleRoom(info.wsUrl, [
      '房主甲',
      '玩家乙',
      '玩家丙',
    ]);
    const [pA, pB, pC] = players as [
      JoinedBubblePlayer,
      JoinedBubblePlayer,
      JoinedBubblePlayer,
    ];

    const startId = pA.client.sendGameCommand('start_round');
    await pA.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === startId,
    );
    await pC.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).phase === 'PLAYING',
    );
    const roundId = pA.client.latestGameSnapshot().roundId!;

    // 玩家丙直瞄中央满列越界 KO，剩余 2 人对局继续
    const koC = pC.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0,
    });
    await pC.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === koC,
    );
    await pA.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).players.find(
          (p) => p.playerId === pC.playerId,
        )?.alive === false,
    );
    const midSnap = pA.client.latestGameSnapshot();
    expect(midSnap.phase).toBe('PLAYING');
    expect(
      midSnap.players.find((p) => p.playerId === pC.playerId)?.alive,
    ).toBe(false);

    // 已淘汰玩家丙再次发射必须被 FORBIDDEN 拦截
    fakeNow += 500;
    const deadFireId = pC.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0,
    });
    const deadErr = await pC.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === deadFireId);
    expect(deadErr.code).toBe('FORBIDDEN');

    // 玩家乙随后越界 KO -> 仅剩房主甲存活，自动进 RESULT 结算排名
    const koB = pB.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0,
    });
    await pB.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === koB,
    );
    await pA.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).phase === 'RESULT',
    );

    const resultSnap = pA.client.latestGameSnapshot();
    expect(resultSnap.phase).toBe('RESULT');
    expect(resultSnap.winnerPlayerId).toBe(pA.playerId);
    expect(resultSnap.rankings.map((r) => r.playerId)).toEqual([
      pA.playerId,
      pB.playerId,
      pC.playerId,
    ]);
    expect(resultSnap.rankings.map((r) => r.rank)).toEqual([1, 2, 3]);

    // 非房主 return_to_lobby -> HOST_ONLY
    const badRet = pB.client.sendGameCommand('return_to_lobby', { roundId });
    const badRetErr = await pB.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === badRet);
    expect(badRetErr.code).toBe('HOST_ONLY');

    // 房主携带过期 roundId -> STALE_ROUND
    const staleRet = pA.client.sendGameCommand('return_to_lobby', {
      roundId: 'stale-round-id',
    });
    const staleErr = await pA.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === staleRet);
    expect(staleErr.code).toBe('STALE_ROUND');

    // 房主正确返回大厅
    const okRet = pA.client.sendGameCommand('return_to_lobby', { roundId });
    await pA.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === okRet,
    );
    expect(pA.client.latestGameSnapshot().phase).toBe('LOBBY');
  });

  it('自然定时压顶波次触发双人同时越界时，按总分公平决出冠军并广播 bubble_pressure_wave', async () => {
    const grid = createEmptyBubbleGrid();
    // 左侧最边缘直立到第 11 行（下一次压顶即同步越界）
    for (let row = 0; row < BUBBLE_GRID_ROWS; row++) {
      grid[row]![0] = row % 2 === 0 ? 'emerald' : 'azure';
    }
    // 右上角留一对红泡，房主开局秒射得分拉开分差
    grid[0]![6] = 'crimson';
    grid[0]![7] = 'crimson';

    const { info } = await bootBubbleServer({
      seedProvider: () => 8888,
      pressureIntervalMs: 450,
      minPressureIntervalMs: 450,
      fixedInitialGridProvider: () => grid,
      forcedBubbleQueueProvider: () => ['crimson', 'amber', 'rose'],
    });

    const { players } = await setupBubbleRoom(info.wsUrl, ['高分王', '零分仔']);
    const [p1, p2] = players as [JoinedBubblePlayer, JoinedBubblePlayer];

    const startId = p1.client.sendGameCommand('start_round');
    await p1.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === startId,
    );
    await p1.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).phase === 'PLAYING',
    );
    const roundId = p1.client.latestGameSnapshot().roundId!;

    // 房主在自然压顶到达前迅速右瞄三消拿到 300 分
    const scoreShot = p1.client.sendGameCommand('fire_bubble', {
      roundId,
      angleRad: 0.245,
    });
    await p1.client.waitFor(
      (e) => e.event === 'command_ack' && e.commandId === scoreShot,
    );

    // 等待自然压顶波次同时把双方第 11 行推越界
    const waveEvent = await p2.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >((e) => e.event === 'plugin_event' && e.kind === 'bubble_pressure_wave');
    expect(waveEvent.payload.pressureLevel).toBe(1);
    expect(waveEvent.payload.eliminatedPlayerIds).toEqual([
      p1.playerId,
      p2.playerId,
    ]);

    await p1.client.waitFor(
      (e) =>
        e.event === 'room_snapshot' &&
        (e.snapshot.game as BubbleBattleSnapshot).phase === 'RESULT',
    );
    const finalSnap = p1.client.latestGameSnapshot();
    expect(finalSnap.winnerPlayerId).toBe(p1.playerId);
    expect(finalSnap.rankings[0]!.score).toBeGreaterThan(
      finalSnap.rankings[1]!.score,
    );
  });
});
