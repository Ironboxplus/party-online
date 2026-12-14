/**
 * 「大屏竞技扫雷（mega-minesweeper）」核心引擎单测与全链路真实 WebSocket 集成测试。
 *
 * 覆盖清单：
 * 1. 元数据与预设规格、连击倍率与泛洪计分算法、确定性同种子雷盘与首击 3×3 安全区单测；
 * 2. 首击 3×3 安全区保证 + BFS 零格泛洪 + Chording 和弦快开（含未满雷旗拒绝与已爆雷计数）；
 * 3. 严格零透视安全审计：逐帧检查所有 WS 原始 JSON 帧，未翻开格仅含 `{ s: 'H' }`，绝不泄露雷位与种子，
 *    直到 RESULT 才通过 `revealedMineIndices` 公开全部雷位；
 * 4. 阵地争夺战完整闭环：房主配置权限、安全占领加分与 5 连击倍率、精准插旗 +5 锁定、误标安全格 -2
 *    清连击且不留假旗、踩雷 -8 + 眩晕期 FORBIDDEN 拒绝操作与恢复、60ms 光标节流且零全量快照、
 *    中途断线重连 100% 恢复、清雷结算排行与 return_to_lobby；
 * 5. 同种子极速竞速完整闭环：双人同种子完全一致雷位、对手仅收进度榜零格子坐标泄露、独立进度互不干扰、
 *    踩雷 -5 与眩晕惩罚、率先 100% 清盘立即夺冠与超时结算。
 */

import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  MEGA_MINESWEEPER_GAME_ID,
  MEGA_MINESWEEPER_META,
  MEGA_MINESWEEPER_PRESET_CONFIGS,
  computeComboMultiplier,
  computeSafeRevealBasePoints,
  computeSafeRevealPoints,
  platformServerEventSchema,
  type MegaMinesweeperCellView,
  type MegaMinesweeperDeltaEventPayload,
  type MegaMinesweeperSnapshot,
  type PlatformServerEvent,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import { createMegaMinesweeperPlugin } from '../src/plugins/mega-minesweeper/MegaMinesweeperPlugin.js';
import {
  createSeededRng,
  generateAuthoritativeMinefield,
  type MegaMinesweeperSessionOptions,
} from '../src/plugins/mega-minesweeper/MegaMinesweeperSession.js';

function cmdId(): string {
  return crypto.randomUUID();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class MinesweeperWsClient {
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

  static async connect(wsUrl: string): Promise<MinesweeperWsClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new MinesweeperWsClient(ws);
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
      await delay(10);
    }
    throw new Error(
      `Timed out waiting for MegaMinesweeper WS event (received ${this.frames.length} frames)`,
    );
  }

  async waitForAck(commandId: string): Promise<
    Extract<PlatformServerEvent, { event: 'command_ack' }>
  > {
    return this.waitFor<Extract<PlatformServerEvent, { event: 'command_ack' }>>(
      (e) => e.event === 'command_ack' && e.commandId === commandId,
    );
  }

  async waitForError(commandId: string): Promise<
    Extract<PlatformServerEvent, { event: 'command_error' }>
  > {
    return this.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === commandId);
  }

  async waitForPhase(
    phase: MegaMinesweeperSnapshot['phase'],
    fromIndex = 0,
    timeoutMs = 5_000,
  ): Promise<MegaMinesweeperSnapshot> {
    const ev = await this.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' | 'room_joined' }>
    >(
      (e) =>
        (e.event === 'room_snapshot' || e.event === 'room_joined') &&
        e.snapshot.game.phase === phase,
      fromIndex,
      timeoutMs,
    );
    return ev.snapshot.game as unknown as MegaMinesweeperSnapshot;
  }

  async waitForDelta(
    predicate: (payload: MegaMinesweeperDeltaEventPayload) => boolean,
    fromIndex = 0,
    timeoutMs = 5_000,
  ): Promise<MegaMinesweeperDeltaEventPayload> {
    const ev = await this.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) =>
        e.event === 'plugin_event' &&
        e.gameId === MEGA_MINESWEEPER_GAME_ID &&
        e.kind === 'minesweeper_delta' &&
        predicate(e.payload as unknown as MegaMinesweeperDeltaEventPayload),
      fromIndex,
      timeoutMs,
    );
    return ev.payload as unknown as MegaMinesweeperDeltaEventPayload;
  }

  getLatestSnapshot(): MegaMinesweeperSnapshot | null {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const frame = this.frames[i]!;
      if (frame.event === 'room_snapshot' || frame.event === 'room_joined') {
        return frame.snapshot.game as unknown as MegaMinesweeperSnapshot;
      }
    }
    return null;
  }

  async close(): Promise<void> {
    if (
      this.ws.readyState === WebSocket.OPEN ||
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      await new Promise<void>((resolve) => {
        this.ws.once('close', () => resolve());
        this.ws.close();
      });
    }
  }
}

interface JoinedMinesweeperPlayer {
  readonly nickname: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  client: MinesweeperWsClient;
}

const servers: AppServerInstance[] = [];
const clients: MinesweeperWsClient[] = [];

async function bootMinesweeperServer(
  pluginOptions: MegaMinesweeperSessionOptions = {},
) {
  const srv = createAppServer({
    port: 0,
    heartbeatIntervalMs: 0,
    wsRateLimit: false,
    timing: { gcIntervalMs: 0 },
    extraPlugins: [createMegaMinesweeperPlugin(pluginOptions)],
  });
  servers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

async function setupMinesweeperRoom(
  wsUrl: string,
  nicknames: readonly string[],
): Promise<{ roomCode: string; players: JoinedMinesweeperPlayer[] }> {
  const players: JoinedMinesweeperPlayer[] = [];
  let roomCode = '';

  for (let i = 0; i < nicknames.length; i++) {
    const c = await MinesweeperWsClient.connect(wsUrl);
    clients.push(c);
    const id = cmdId();
    if (i === 0) {
      c.send({
        event: 'create_room',
        commandId: id,
        gameId: MEGA_MINESWEEPER_GAME_ID,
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

    if (i === 0) {
      roomCode = joined.roomCode;
    }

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

function assertHiddenCellsZeroLeak(
  cells: readonly MegaMinesweeperCellView[],
): void {
  for (const cell of cells) {
    if (cell.s === 'H') {
      expect(Object.keys(cell)).toEqual(['s']);
    }
  }
}

afterEach(async () => {
  for (const c of clients.splice(0)) {
    await c.close().catch(() => {});
  }
  for (const s of servers.splice(0)) {
    await s.close().catch(() => {});
  }
});

// ============================================================
// 1. 纯算法与元数据单测
// ============================================================

describe('MegaMinesweeper shared rules & pure minefield engine', () => {
  it('元数据、预设规格与连击/泛洪计分严格符合规范', () => {
    expect(MEGA_MINESWEEPER_META.id).toBe('mega-minesweeper');
    expect(MEGA_MINESWEEPER_META.name).toBe('大屏竞技扫雷');
    expect(MEGA_MINESWEEPER_META.minPlayers).toBe(2);
    expect(MEGA_MINESWEEPER_META.maxPlayers).toBe(12);
    expect(MEGA_MINESWEEPER_META.recommendedPlayers).toBe(4);
    expect(MEGA_MINESWEEPER_META.supportsVoice).toBe(true);

    const metaText = `${MEGA_MINESWEEPER_META.name}${MEGA_MINESWEEPER_META.subtitle}${MEGA_MINESWEEPER_META.description}`;
    expect(metaText).not.toMatch(/卡牌|扑克|发牌/);

    expect(MEGA_MINESWEEPER_PRESET_CONFIGS.standard).toMatchObject({
      cols: 28,
      rows: 16,
      mineCount: 75,
      defaultDurationSec: 180,
    });
    expect(MEGA_MINESWEEPER_PRESET_CONFIGS.mega).toMatchObject({
      cols: 40,
      rows: 22,
      mineCount: 155,
      defaultDurationSec: 210,
    });
    expect(MEGA_MINESWEEPER_PRESET_CONFIGS.colossal).toMatchObject({
      cols: 48,
      rows: 26,
      mineCount: 220,
      defaultDurationSec: 240,
    });
    expect(MEGA_MINESWEEPER_PRESET_CONFIGS['race-standard']).toMatchObject({
      cols: 20,
      rows: 14,
      mineCount: 45,
      defaultDurationSec: 180,
    });

    // 连击倍率：每 5 次 +0.25x，上限 2.0x
    expect(computeComboMultiplier(0)).toBe(1.0);
    expect(computeComboMultiplier(4)).toBe(1.0);
    expect(computeComboMultiplier(5)).toBe(1.25);
    expect(computeComboMultiplier(10)).toBe(1.5);
    expect(computeComboMultiplier(15)).toBe(1.75);
    expect(computeComboMultiplier(20)).toBe(2.0);
    expect(computeComboMultiplier(99)).toBe(2.0);

    // 泛洪基础分：1 + floor(sqrt(extraCells))
    expect(computeSafeRevealBasePoints(1)).toBe(1);
    expect(computeSafeRevealBasePoints(2)).toBe(2);
    expect(computeSafeRevealBasePoints(5)).toBe(3);
    expect(computeSafeRevealBasePoints(10)).toBe(4);
    expect(computeSafeRevealBasePoints(26)).toBe(6);

    // 连击最终分
    expect(computeSafeRevealPoints(1, 1)).toBe(1);
    expect(computeSafeRevealPoints(1, 5)).toBe(2);
    expect(computeSafeRevealPoints(10, 10)).toBe(6); // 4 * 1.5
    expect(computeSafeRevealPoints(10, 20)).toBe(8); // 4 * 2.0
  });

  it('首击 3×3 安全区、邻雷数计算与同种子可复现性 100% 正确', () => {
    const testCenters = [
      { row: 0, col: 0 },
      { row: 0, col: 27 },
      { row: 15, col: 0 },
      { row: 8, col: 14 },
    ];

    for (const safeCenter of testCenters) {
      const field = generateAuthoritativeMinefield({
        rows: 16,
        cols: 28,
        mineCount: 75,
        rng: createSeededRng(20261214 + safeCenter.row * 31 + safeCenter.col),
        safeCenter,
      });

      expect(field.mineCount).toBe(75);
      let countedMines = 0;
      for (let i = 0; i < field.mines.length; i++) {
        countedMines += field.mines[i] ?? 0;
      }
      expect(countedMines).toBe(75);

      // 首击 3×3 区域内绝无地雷，且首击格邻雷数恒为 0
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const r = safeCenter.row + dr;
          const c = safeCenter.col + dc;
          if (r >= 0 && r < 16 && c >= 0 && c < 28) {
            expect(field.mines[r * 28 + c]).toBe(0);
          }
        }
      }
      expect(
        field.neighborCounts[safeCenter.row * 28 + safeCenter.col],
      ).toBe(0);

      // 暴力校验所有 448 格邻雷数与权威矩阵完全一致
      for (let r = 0; r < 16; r++) {
        for (let c = 0; c < 28; c++) {
          let expected = 0;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if (dr === 0 && dc === 0) continue;
              const nr = r + dr;
              const nc = c + dc;
              if (nr >= 0 && nr < 16 && nc >= 0 && nc < 28) {
                expected += field.mines[nr * 28 + nc] ?? 0;
              }
            }
          }
          expect(field.neighborCounts[r * 28 + c]).toBe(expected);
        }
      }
    }

    // 同种子生成两次必须逐字节完全一致
    const a = generateAuthoritativeMinefield({
      rows: 14,
      cols: 20,
      mineCount: 45,
      rng: createSeededRng(99887766),
      safeCenter: { row: 7, col: 10 },
    });
    const b = generateAuthoritativeMinefield({
      rows: 14,
      cols: 20,
      mineCount: 45,
      rng: createSeededRng(99887766),
      safeCenter: { row: 7, col: 10 },
    });
    expect(Array.from(a.mines)).toEqual(Array.from(b.mines));
    expect(Array.from(a.neighborCounts)).toEqual(Array.from(b.neighborCounts));
  });
});

// ============================================================
// 2. 真实 WebSocket 集成测试
// ============================================================

describe('MegaMinesweeper real WebSocket integration', () => {
  it('标准 28×16 雷盘首击 3×3 安全区 + 零透视逐帧安全审计（直至 RESULT 才公开 revealedMineIndices）', async () => {
    const { info } = await bootMinesweeperServer({
      fixedSeedProvider: () => 424242,
      durationMsOverride: 600,
    });
    const { players } = await setupMinesweeperRoom(info.wsUrl, [
      '小红',
      '小蓝',
    ]);
    const host = players[0]!;
    const guest = players[1]!;

    // 1. 房主开局（默认 territory + standard 28×16, 75 雷）
    const startId = host.client.sendGameCommand('start_round', {});
    await host.client.waitForAck(startId);

    const [hostPlaySnap, guestPlaySnap] = await Promise.all([
      host.client.waitForPhase('PLAYING'),
      guest.client.waitForPhase('PLAYING'),
    ]);

    expect(hostPlaySnap.board?.cols).toBe(28);
    expect(hostPlaySnap.board?.rows).toBe(16);
    expect(hostPlaySnap.board?.mineCount).toBe(75);
    expect(hostPlaySnap.board?.cells).toHaveLength(28 * 16);
    expect(hostPlaySnap.revealedMineIndices).toEqual([]);
    expect(guestPlaySnap.revealedMineIndices).toEqual([]);
    assertHiddenCellsZeroLeak(hostPlaySnap.board!.cells);

    // 2. 首击 (8, 14)，保证 3×3 全安全并触发 BFS 零格泛洪
    const firstClickRow = 8;
    const firstClickCol = 14;
    const revealId = host.client.sendGameCommand('reveal_cell', {
      roundId: hostPlaySnap.roundId!,
      row: firstClickRow,
      col: firstClickCol,
    });
    await host.client.waitForAck(revealId);

    const delta = await guest.client.waitForDelta(
      (d) => d.action === 'reveal' && d.actorPlayerId === host.playerId,
    );
    expect(delta.explosion).toBeNull();
    expect(delta.changedCells.length).toBeGreaterThanOrEqual(9);

    const changedMap = new Map(delta.changedCells.map((c) => [c.idx, c.cell]));
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const idx = (firstClickRow + dr) * 28 + (firstClickCol + dc);
        const cell = changedMap.get(idx);
        expect(cell).toBeDefined();
        expect(cell?.s).toBe('R');
        if (cell?.s === 'R') {
          expect(cell.o).toBe(host.playerId);
        }
      }
    }
    const centerCell = changedMap.get(firstClickRow * 28 + firstClickCol);
    expect(centerCell).toEqual({ s: 'R', n: 0, o: host.playerId });

    // 3. 严苛零透视审计：遍历两人在 PLAYING 期间收到的全部原始 WS JSON 帧
    for (const p of players) {
      for (const raw of p.client.rawFrames) {
        expect(raw).not.toContain('"isMine"');
        expect(raw).not.toContain('"hasMine"');
        expect(raw).not.toContain('"neighborCounts"');
        expect(raw).not.toContain('"seed"');
      }
      for (const frame of p.client.frames) {
        if (frame.event === 'room_snapshot' || frame.event === 'room_joined') {
          const snap = frame.snapshot.game as unknown as MegaMinesweeperSnapshot;
          if (snap.phase !== 'RESULT') {
            expect(snap.revealedMineIndices).toEqual([]);
            if (snap.board) {
              assertHiddenCellsZeroLeak(snap.board.cells);
            }
          }
        }
      }
    }

    // 4. 等待短倒计时结束进入 RESULT，此时才公开全部 75 个雷位索引
    const [hostResult, guestResult] = await Promise.all([
      host.client.waitForPhase('RESULT'),
      guest.client.waitForPhase('RESULT'),
    ]);
    expect(hostResult.endReason).toBe('timeout');
    expect(hostResult.revealedMineIndices).toHaveLength(75);
    expect(guestResult.revealedMineIndices).toEqual(
      hostResult.revealedMineIndices,
    );

    // 验证公开的 75 个雷位与首击 3×3 安全区零重叠
    const revealedMineSet = new Set(hostResult.revealedMineIndices);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const idx = (firstClickRow + dr) * 28 + (firstClickCol + dc);
        expect(revealedMineSet.has(idx)).toBe(false);
      }
    }
  });

  it('BFS 泛洪 + Chording 和弦快开（支持已插旗 F 与已引爆 X 雷计数，最后安全格翻完直接结算）', async () => {
    // 5×6 雷盘，3 颗雷：(2,3)=15, (3,3)=21, (4,4)=28
    const fixedMines = [15, 21, 28];
    const { info } = await bootMinesweeperServer({
      boardOverride: { rows: 5, cols: 6, mineCount: 3 },
      fixedMineIndicesProvider: () => fixedMines,
      stunDurationMsOverride: 80,
    });
    const { players } = await setupMinesweeperRoom(info.wsUrl, [
      '和弦大师',
      '排雷搭档',
    ]);
    const p1 = players[0]!;
    const p2 = players[1]!;

    const startId = p1.client.sendGameCommand('start_round', {});
    await p1.client.waitForAck(startId);
    const snap = await p1.client.waitForPhase('PLAYING');
    const roundId = snap.roundId!;

    // 1. 首击 (0,0) -> BFS 泛洪打开 25 格，仅留安全格 (4,3)=27 与 (4,5)=29 未翻
    const r1 = p1.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 0,
      col: 0,
    });
    await p1.client.waitForAck(r1);
    const openDelta = await p1.client.waitForDelta((d) => d.action === 'reveal');
    expect(openDelta.changedCells).toHaveLength(25);
    expect(openDelta.boardProgress.revealedSafeCount).toBe(25);
    expect(openDelta.boardProgress.totalSafeCells).toBe(27);

    // 2. 在插旗前对 (3,5) [n=1] 执行 chord_reveal 必须拒绝 INVALID_TARGET
    const earlyChordId = p1.client.sendGameCommand('chord_reveal', {
      roundId,
      row: 3,
      col: 5,
    });
    const earlyErr = await p1.client.waitForError(earlyChordId);
    expect(earlyErr.code).toBe('INVALID_TARGET');

    // 3. 插旗 (4,4)=28（真雷）后，对 (3,5) 执行和弦快开 -> 一键翻开 (4,5)=29
    const flagId = p1.client.sendGameCommand('toggle_flag', {
      roundId,
      row: 4,
      col: 4,
    });
    await p1.client.waitForAck(flagId);
    await p1.client.waitForDelta((d) => d.action === 'flag_correct');

    const chord1Id = p1.client.sendGameCommand('chord_reveal', {
      roundId,
      row: 3,
      col: 5,
    });
    await p1.client.waitForAck(chord1Id);
    const chord1Delta = await p2.client.waitForDelta(
      (d) => d.action === 'chord',
    );
    expect(chord1Delta.changedCells).toEqual([
      { idx: 29, cell: { s: 'R', n: 1, o: p1.playerId } },
    ]);

    // 4. 搭档误踩 (3,3)=21（转为 'X'），p1 对 (4,2) [n=1] 和弦快开应识别 'X' 并翻开最后安全格 (4,3)=27 -> RESULT
    const hitId = p2.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 3,
      col: 3,
    });
    await p2.client.waitForAck(hitId);
    await p1.client.waitForDelta((d) => d.action === 'mine_exploded');

    const fromIdx = p1.client.frames.length;
    const chord2Id = p1.client.sendGameCommand('chord_reveal', {
      roundId,
      row: 4,
      col: 2,
    });
    await p1.client.waitForAck(chord2Id);

    const resultSnap = await p1.client.waitForPhase('RESULT', fromIdx);
    expect(resultSnap.endReason).toBe('all_safe_cleared');
    expect(resultSnap.revealedMineIndices).toEqual(fixedMines);
    expect(resultSnap.winnerPlayerId).toBe(p1.playerId);
  });

  it('阵地争夺战完整闭环：配置权限、5 连击加分、插旗 +5 / 误标 -2 无假旗、踩雷 -8 + 眩晕拒操与恢复、光标节流无全量快照、断线重连与 return_to_lobby', async () => {
    // 5×6 雷盘，8 颗雷：(0,2)=2,(1,2)=8,(2,0)=12,(2,1)=13,(2,2)=14,(2,4)=16,(4,1)=25,(4,4)=28
    const fixedMines = [2, 8, 12, 13, 14, 16, 25, 28];
    const { info } = await bootMinesweeperServer({
      boardOverride: { rows: 5, cols: 6, mineCount: 8 },
      fixedMineIndicesProvider: () => fixedMines,
      stunDurationMsOverride: 280,
      cursorThrottleMs: 250,
    });
    const { roomCode, players } = await setupMinesweeperRoom(info.wsUrl, [
      '房主阿雷',
      '对手阿旗',
    ]);
    const host = players[0]!;
    const guest = players[1]!;

    // 1. 非房主配置应返回 HOST_ONLY，房主配置合法
    const badCfgId = guest.client.sendGameCommand('configure_game', {
      mode: 'territory',
      boardPreset: 'mega',
    });
    expect((await guest.client.waitForError(badCfgId)).code).toBe('HOST_ONLY');

    const cfgFrom = host.client.frames.length;
    const okCfgId = host.client.sendGameCommand('configure_game', {
      mode: 'territory',
      boardPreset: 'mega',
      durationSec: 210,
    });
    await host.client.waitForAck(okCfgId);
    const cfgSnap = await host.client.waitForPhase('LOBBY', cfgFrom);
    expect(cfgSnap.config.boardPreset).toBe('mega');
    expect(cfgSnap.config.durationSec).toBe(210);

    // 2. 开局
    const startId = host.client.sendGameCommand('start_round', {});
    await host.client.waitForAck(startId);
    const playSnap = await host.client.waitForPhase('PLAYING');
    const roundId = playSnap.roundId!;

    // 未翻首格前直接插旗被拒（防首步前无雷可标）
    const preFlagId = host.client.sendGameCommand('toggle_flag', {
      roundId,
      row: 0,
      col: 2,
    });
    expect((await host.client.waitForError(preFlagId)).code).toBe('FORBIDDEN');

    // 3. 连续 5 次安全翻格验证连击倍率从 1.0× 升至 1.25×
    // Click 1: (0,0) 打开 4 格 -> base=2, combo=1 -> +2 (score=2)
    // Click 2..4: (3,0), (3,1), (3,2) 各 1 格 -> combo=2,3,4 -> 各 +1 (score=5)
    // Click 5: (3,3) 1 格 -> combo=5 (1.25×) -> ceil(1*1.25)=+2 (score=7)
    const comboCoords: Array<[number, number, number]> = [
      [0, 0, 2],
      [3, 0, 1],
      [3, 1, 1],
      [3, 2, 1],
      [3, 3, 2],
    ];
    for (let i = 0; i < comboCoords.length; i++) {
      const [row, col, expectedPoints] = comboCoords[i]!;
      const fromIdx = host.client.frames.length;
      const cid = host.client.sendGameCommand('reveal_cell', {
        roundId,
        row,
        col,
      });
      await host.client.waitForAck(cid);
      const d = await host.client.waitForDelta(
        (ev) => ev.action === 'reveal' && ev.actorPlayerId === host.playerId,
        fromIdx,
      );
      expect(d.pointsDelta).toBe(expectedPoints);
      const hostStats = d.players.find((p) => p.playerId === host.playerId)!;
      expect(hostStats.combo).toBe(i + 1);
      expect(hostStats.comboMultiplier).toBe(i + 1 >= 5 ? 1.25 : 1.0);
    }

    // 4. 误标安全格 (3,4)：-2 分、连击归零、且绝不留假旗（随后可直接安全翻开）
    const wrongFlagFrom = host.client.frames.length;
    const wrongFlagId = host.client.sendGameCommand('toggle_flag', {
      roundId,
      row: 3,
      col: 4,
    });
    await host.client.waitForAck(wrongFlagId);
    const wrongDelta = await host.client.waitForDelta(
      (ev) => ev.action === 'flag_wrong',
      wrongFlagFrom,
    );
    expect(wrongDelta.pointsDelta).toBe(-2);
    expect(wrongDelta.changedCells).toEqual([]);
    expect(wrongDelta.wrongFlag).toMatchObject({
      row: 3,
      col: 4,
      playerId: host.playerId,
    });
    const hostAfterWrong = wrongDelta.players.find(
      (p) => p.playerId === host.playerId,
    )!;
    expect(hostAfterWrong.score).toBe(5);
    expect(hostAfterWrong.combo).toBe(0);
    expect(hostAfterWrong.wrongFlags).toBe(1);

    // 证实 (3,4) 未留假旗，依然能正常翻开
    const revealAfterWrongId = host.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 3,
      col: 4,
    });
    await host.client.waitForAck(revealAfterWrongId);
    await host.client.waitForDelta(
      (ev) =>
        ev.action === 'reveal' &&
        ev.changedCells.some((c) => c.idx === 3 * 6 + 4),
    );

    // 5. 精准插旗真雷 (0,2)：+5 分并锁定为 { s: 'F', o: guest.playerId }
    const goodFlagFrom = guest.client.frames.length;
    const goodFlagId = guest.client.sendGameCommand('toggle_flag', {
      roundId,
      row: 0,
      col: 2,
    });
    await guest.client.waitForAck(goodFlagId);
    const goodDelta = await guest.client.waitForDelta(
      (ev) => ev.action === 'flag_correct',
      goodFlagFrom,
    );
    expect(goodDelta.pointsDelta).toBe(5);
    expect(goodDelta.changedCells).toEqual([
      { idx: 2, cell: { s: 'F', o: guest.playerId } },
    ]);

    // 锁定旗格不能被重复插旗或翻开
    const dupFlagId = host.client.sendGameCommand('toggle_flag', {
      roundId,
      row: 0,
      col: 2,
    });
    expect((await host.client.waitForError(dupFlagId)).code).toBe(
      'INVALID_TARGET',
    );

    // 6. 踩雷 (1,2)：-8 分 + 眩晕期拒绝 reveal / flag / chord（FORBIDDEN）+ 眩晕后恢复
    const boomFrom = guest.client.frames.length;
    const boomId = guest.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 1,
      col: 2,
    });
    await guest.client.waitForAck(boomId);
    const boomDelta = await guest.client.waitForDelta(
      (ev) => ev.action === 'mine_exploded',
      boomFrom,
    );
    expect(boomDelta.pointsDelta).toBe(-8);
    expect(boomDelta.changedCells).toEqual([
      { idx: 8, cell: { s: 'X', o: guest.playerId } },
    ]);
    expect(boomDelta.explosion?.playerId).toBe(guest.playerId);
    expect(boomDelta.explosion?.stunnedUntil).toBeGreaterThan(Date.now() - 10);
    const guestAfterBoom = boomDelta.players.find(
      (p) => p.playerId === guest.playerId,
    )!;
    expect(guestAfterBoom.score).toBe(-3); // 5 - 8
    expect(guestAfterBoom.minesHit).toBe(1);

    // 眩晕期间所有雷盘操作一律返回 FORBIDDEN
    const stunRevealId = guest.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 3,
      col: 5,
    });
    const stunFlagId = guest.client.sendGameCommand('toggle_flag', {
      roundId,
      row: 2,
      col: 0,
    });
    const stunChordId = guest.client.sendGameCommand('chord_reveal', {
      roundId,
      row: 0,
      col: 1,
    });
    expect((await guest.client.waitForError(stunRevealId)).code).toBe(
      'FORBIDDEN',
    );
    expect((await guest.client.waitForError(stunFlagId)).code).toBe(
      'FORBIDDEN',
    );
    expect((await guest.client.waitForError(stunChordId)).code).toBe(
      'FORBIDDEN',
    );

    // 等待眩晕结束后立刻恢复操作
    await delay(320);
    const recoverFrom = guest.client.frames.length;
    const recoverId = guest.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 3,
      col: 5,
    });
    await guest.client.waitForAck(recoverId);
    const recoverDelta = await guest.client.waitForDelta(
      (ev) => ev.action === 'reveal' && ev.actorPlayerId === guest.playerId,
      recoverFrom,
    );
    expect(recoverDelta.pointsDelta).toBe(1);

    // 7. 实时光标 60ms/120ms 节流广播 minesweeper_cursor，且绝不触发 room_snapshot
    const snapshotsBeforeCursor = guest.client.frames.filter(
      (f) => f.event === 'room_snapshot',
    ).length;
    const cursorsBefore = guest.client.frames.filter(
      (f) => f.event === 'plugin_event' && f.kind === 'minesweeper_cursor',
    ).length;

    const c1 = host.client.sendGameCommand('move_cursor', {
      roundId,
      row: 1,
      col: 1,
    });
    const c2 = host.client.sendGameCommand('move_cursor', {
      roundId,
      row: 1,
      col: 2,
    });
    const c3 = host.client.sendGameCommand('move_cursor', {
      roundId,
      row: 1,
      col: 3,
    });
    await Promise.all([
      host.client.waitForAck(c1),
      host.client.waitForAck(c2),
      host.client.waitForAck(c3),
    ]);
    await guest.client.waitFor(
      (f) => f.event === 'plugin_event' && f.kind === 'minesweeper_cursor',
    );
    await delay(40);
    const cursorsAfterBurst = guest.client.frames.filter(
      (f) => f.event === 'plugin_event' && f.kind === 'minesweeper_cursor',
    ).length;
    expect(cursorsAfterBurst - cursorsBefore).toBe(1);

    await delay(280);
    const c4 = host.client.sendGameCommand('move_cursor', {
      roundId,
      row: 4,
      col: 5,
    });
    await host.client.waitForAck(c4);
    await guest.client.waitFor(
      (f) =>
        f.event === 'plugin_event' &&
        f.kind === 'minesweeper_cursor' &&
        f.payload.row === 4 &&
        f.payload.col === 5,
    );
    const snapshotsAfterCursor = guest.client.frames.filter(
      (f) => f.event === 'room_snapshot',
    ).length;
    expect(snapshotsAfterCursor).toBe(snapshotsBeforeCursor);

    // 8. 断线重连 100% 恢复雷盘占领、排雷旗与得分，同时未翻格依旧零透视
    await guest.client.close();
    const reconnected = await MinesweeperWsClient.connect(info.wsUrl);
    clients.push(reconnected);
    guest.client = reconnected;
    const reconnId = cmdId();
    reconnected.send({
      event: 'reconnect_room',
      commandId: reconnId,
      roomCode,
      playerId: guest.playerId,
      recoveryToken: guest.recoveryToken,
    });
    const joinedBack = await reconnected.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined' && e.commandId === reconnId);
    const reconnSnap = joinedBack.snapshot
      .game as unknown as MegaMinesweeperSnapshot;
    expect(reconnSnap.phase).toBe('PLAYING');
    expect(reconnSnap.revealedMineIndices).toEqual([]);
    expect(reconnSnap.board!.cells[2]).toEqual({ s: 'F', o: guest.playerId });
    expect(reconnSnap.board!.cells[8]).toEqual({ s: 'X', o: guest.playerId });
    expect(reconnSnap.board!.cells[3 * 6 + 5]).toEqual({
      s: 'R',
      n: 2,
      o: guest.playerId,
    });
    assertHiddenCellsZeroLeak(reconnSnap.board!.cells);

    // 9. 标清剩余 6 颗雷 -> 触发 all_mines_resolved 进 RESULT 并排行
    const remainingMines: Array<[number, number]> = [
      [2, 0],
      [2, 1],
      [2, 2],
      [2, 4],
      [4, 1],
      [4, 4],
    ];
    const resultFrom = host.client.frames.length;
    for (const [r, c] of remainingMines) {
      const fid = host.client.sendGameCommand('toggle_flag', {
        roundId,
        row: r,
        col: c,
      });
      await host.client.waitForAck(fid);
    }

    const [hostResult, guestResult] = await Promise.all([
      host.client.waitForPhase('RESULT', resultFrom),
      guest.client.waitForPhase('RESULT'),
    ]);
    expect(hostResult.endReason).toBe('all_mines_resolved');
    expect(hostResult.revealedMineIndices).toEqual(fixedMines);
    expect(guestResult.revealedMineIndices).toEqual(fixedMines);
    expect(hostResult.winnerPlayerId).toBe(host.playerId);
    expect(hostResult.players[0]?.playerId).toBe(host.playerId);
    expect(hostResult.players[0]?.rank).toBe(1);
    expect(hostResult.players[1]?.rank).toBe(2);

    // 10. return_to_lobby 仅房主可执行，执行后回到 LOBBY
    const nonHostBack = guest.client.sendGameCommand('return_to_lobby', {
      roundId,
    });
    expect((await guest.client.waitForError(nonHostBack)).code).toBe(
      'HOST_ONLY',
    );

    const lobbyFrom = host.client.frames.length;
    const hostBack = host.client.sendGameCommand('return_to_lobby', { roundId });
    await host.client.waitForAck(hostBack);
    const lobbySnap = await host.client.waitForPhase('LOBBY', lobbyFrom);
    expect(lobbySnap.board).toBeNull();
    expect(lobbySnap.roundId).toBeNull();
    expect(lobbySnap.revealedMineIndices).toEqual([]);
  });

  it('同种子极速竞速完整闭环：相同雷位分布、零跨人泄露、独立进度互不干扰、踩雷 -5 眩晕、先清盘者立刻夺冠', async () => {
    // 4×4 雷盘，3 颗雷：(0,0)=0, (1,2)=6, (3,3)=15（13 格安全）
    const fixedMines = [0, 6, 15];
    const { info } = await bootMinesweeperServer({
      boardOverride: { rows: 4, cols: 4, mineCount: 3 },
      fixedMineIndicesProvider: () => fixedMines,
      stunDurationMsOverride: 280,
    });
    const { players } = await setupMinesweeperRoom(info.wsUrl, [
      '极速一号',
      '极速二号',
    ]);
    const p1 = players[0]!;
    const p2 = players[1]!;

    // 房主切换为 race 模式并开局
    const cfgId = p1.client.sendGameCommand('configure_game', {
      mode: 'race',
      boardPreset: 'race-standard',
    });
    await p1.client.waitForAck(cfgId);

    const startId = p1.client.sendGameCommand('start_round', {});
    await p1.client.waitForAck(startId);
    const [snap1, snap2] = await Promise.all([
      p1.client.waitForPhase('PLAYING'),
      p2.client.waitForPhase('PLAYING'),
    ]);
    const roundId = snap1.roundId!;
    expect(snap1.config.mode).toBe('race');
    expect(snap1.board?.cells).toHaveLength(16);
    expect(snap2.board?.cells).toHaveLength(16);

    // 1. p1 翻开 (0,1) -> 仅 p1 收到 minesweeper_delta(n=2)；p2 仅收到 minesweeper_race_progress（绝不含 changedCells 或坐标）
    const p2FramesBefore = p2.client.frames.length;
    const p1Open = p1.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 0,
      col: 1,
    });
    await p1.client.waitForAck(p1Open);
    const p1Delta = await p1.client.waitForDelta((d) => d.action === 'reveal');
    expect(p1Delta.changedCells).toEqual([
      { idx: 1, cell: { s: 'R', n: 2, o: p1.playerId } },
    ]);

    const p2ProgressEv = await p2.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) =>
        e.event === 'plugin_event' &&
        e.kind === 'minesweeper_race_progress' &&
        e.payload.actorPlayerId === p1.playerId,
      p2FramesBefore,
    );
    expect(p2ProgressEv.payload.changedCells).toBeUndefined();
    expect(p2ProgressEv.payload.explosion).toBeUndefined();
    const p2ReceivedForeignDelta = p2.client.frames
      .slice(p2FramesBefore)
      .some(
        (f) =>
          f.event === 'plugin_event' &&
          f.kind === 'minesweeper_delta' &&
          f.payload.actorPlayerId === p1.playerId,
      );
    expect(p2ReceivedForeignDelta).toBe(false);

    // 2. p2 翻开同一格 (0,1) -> 拿到完全相同的邻雷数 n=2，证明同图且独立进度互不干扰
    const p2Open = p2.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 0,
      col: 1,
    });
    await p2.client.waitForAck(p2Open);
    const p2Delta = await p2.client.waitForDelta((d) => d.action === 'reveal');
    expect(p2Delta.changedCells).toEqual([
      { idx: 1, cell: { s: 'R', n: 2, o: p2.playerId } },
    ]);

    // 3. p1 踩雷 (0,0) -> 竞速模式 -5 分 + 眩晕期拒操，但不影响 p2 雷盘
    const p1BoomFrom = p1.client.frames.length;
    const p1Boom = p1.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 0,
      col: 0,
    });
    await p1.client.waitForAck(p1Boom);
    const p1BoomDelta = await p1.client.waitForDelta(
      (d) => d.action === 'mine_exploded',
      p1BoomFrom,
    );
    expect(p1BoomDelta.pointsDelta).toBe(-5);
    const p1Stunned = p1.client.sendGameCommand('reveal_cell', {
      roundId,
      row: 3,
      col: 0,
    });
    expect((await p1.client.waitForError(p1Stunned)).code).toBe('FORBIDDEN');

    // 4. p2 独立清盘全部剩余安全格：(3,0) 泛洪开 8 格 + (0,2),(0,3),(1,3),(2,3) 4 格 -> 总计 13/13 立刻夺冠！
    const resultFrom = p2.client.frames.length;
    const finishMoves: Array<[number, number]> = [
      [3, 0],
      [0, 2],
      [0, 3],
      [1, 3],
      [2, 3],
    ];
    for (const [r, c] of finishMoves) {
      const cid = p2.client.sendGameCommand('reveal_cell', {
        roundId,
        row: r,
        col: c,
      });
      await p2.client.waitForAck(cid);
    }

    const [res1, res2] = await Promise.all([
      p1.client.waitForPhase('RESULT'),
      p2.client.waitForPhase('RESULT', resultFrom),
    ]);
    expect(res2.endReason).toBe('race_finished');
    expect(res2.winnerPlayerId).toBe(p2.playerId);
    expect(res1.winnerPlayerId).toBe(p2.playerId);
    expect(res2.players[0]?.playerId).toBe(p2.playerId);
    expect(res2.players[0]?.progressPercent).toBe(100);
    expect(res2.players[0]?.finishedAt).not.toBeNull();
    expect(res2.players[1]?.playerId).toBe(p1.playerId);
    expect(res2.players[1]?.progressPercent).toBeLessThan(100);

    // 两人结算揭晓的雷位完全相同
    expect(res1.revealedMineIndices).toEqual(fixedMines);
    expect(res2.revealedMineIndices).toEqual(fixedMines);
  });

  it('真实默认 race-standard（20×14, 45 雷）同随机种子下两人首击推荐开局点获得完全一致的泛洪结果', async () => {
    const { info } = await bootMinesweeperServer({
      fixedSeedProvider: () => 20261214,
      durationMsOverride: 600,
    });
    const { players } = await setupMinesweeperRoom(info.wsUrl, [
      '选手甲',
      '选手乙',
    ]);
    const p1 = players[0]!;
    const p2 = players[1]!;

    const startId = p1.client.sendGameCommand('start_round', {
      mode: 'race',
      boardPreset: 'race-standard',
    });
    await p1.client.waitForAck(startId);

    const [snap1, snap2] = await Promise.all([
      p1.client.waitForPhase('PLAYING'),
      p2.client.waitForPhase('PLAYING'),
    ]);
    expect(snap1.board?.cols).toBe(20);
    expect(snap1.board?.rows).toBe(14);
    expect(snap1.board?.mineCount).toBe(45);
    expect(snap1.board?.recommendedStartCell).toEqual({ row: 7, col: 10 });
    expect(snap2.board?.recommendedStartCell).toEqual({ row: 7, col: 10 });

    const startCell = snap1.board!.recommendedStartCell!;
    const c1 = p1.client.sendGameCommand('reveal_cell', {
      roundId: snap1.roundId!,
      row: startCell.row,
      col: startCell.col,
    });
    const c2 = p2.client.sendGameCommand('reveal_cell', {
      roundId: snap2.roundId!,
      row: startCell.row,
      col: startCell.col,
    });
    await Promise.all([p1.client.waitForAck(c1), p2.client.waitForAck(c2)]);

    const [d1, d2] = await Promise.all([
      p1.client.waitForDelta((d) => d.action === 'reveal'),
      p2.client.waitForDelta((d) => d.action === 'reveal'),
    ]);

    // 两人泛洪展开的格子索引与每个格子的邻雷数必须 100% 一致
    const normalize = (d: MegaMinesweeperDeltaEventPayload) =>
      d.changedCells.map((c) => ({
        idx: c.idx,
        s: c.cell.s,
        n: c.cell.s === 'R' ? c.cell.n : -1,
      }));
    expect(normalize(d1)).toEqual(normalize(d2));
    expect(d1.changedCells.length).toBeGreaterThanOrEqual(9);

    // 超时结算后，两人看到的 45 颗雷位完全一致
    const [r1, r2] = await Promise.all([
      p1.client.waitForPhase('RESULT'),
      p2.client.waitForPhase('RESULT'),
    ]);
    expect(r1.revealedMineIndices).toHaveLength(45);
    expect(r1.revealedMineIndices).toEqual(r2.revealedMineIndices);
  });
});
