import type { MegaMinesweeperCellView, MegaMinesweeperDeltaEventPayload } from '@online/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_ZOOM,
  MinesweeperBoardStore,
  canChord,
  cellAtPoint,
  cellPx,
  clampCamera,
  durationLabel,
  homeCamera,
  isCellView,
  isMegaMinesweeperSnapshot,
  multiplierLabel,
  neighborIndices,
  panBy,
  parseMinesweeperEvent,
  phaseRemainingMs,
  pinchCamera,
  presetSpec,
  presetTitle,
  presetsForMode,
  rankedPlayers,
  stunRemainingMs,
  winnersOf,
  zoomAt,
  type ViewBox,
} from '../src/plugins/mega-minesweeper/view-model';
import { P0, P1, minesweeperPlayer, minesweeperProgress, minesweeperSnapshot, room } from './fixtures';

const H: MegaMinesweeperCellView = { s: 'H' };
const R = (n: number, o = P0): MegaMinesweeperCellView => ({ s: 'R', n, o });
const F = (o = P0): MegaMinesweeperCellView => ({ s: 'F', o });
const X = (o = P0): MegaMinesweeperCellView => ({ s: 'X', o });

/** 4×4 雷盘：除指定格外全部未翻开。 */
const board = (set: Record<number, MegaMinesweeperCellView>): MegaMinesweeperCellView[] =>
  Array.from({ length: 16 }, (_, i) => set[i] ?? H);

const delta = (extra: Partial<MegaMinesweeperDeltaEventPayload>) => ({
  gameId: 'mega-minesweeper',
  kind: 'minesweeper_delta',
  payload: {
    roundId: 'r1',
    mode: 'territory',
    action: 'reveal',
    actorPlayerId: P1,
    actorNickname: '乙',
    actorColorIndex: 1,
    pointsDelta: 3,
    changedCells: [],
    explosion: null,
    wrongFlag: null,
    boardProgress: minesweeperProgress(),
    players: [minesweeperPlayer(0), minesweeperPlayer(1, { score: 3 })],
    timestamp: 5,
    ...extra,
  },
});

const cursor = (playerId: string, row: number, col: number, roundId = 'r1') => ({
  gameId: 'mega-minesweeper',
  kind: 'minesweeper_cursor',
  payload: { roundId, playerId, nickname: playerId === P0 ? '甲' : '乙', colorIndex: 1, row, col, timestamp: 1 },
});

function apply(store: MinesweeperBoardStore, e: { gameId?: string; kind: string; payload: unknown }): boolean {
  const ev = parseMinesweeperEvent(e);
  expect(ev).not.toBeNull();
  return store.applyEvent(ev!);
}

describe('大屏扫雷快照守卫与文案', () => {
  it('只认扫雷房间且结构完整的快照', () => {
    expect(isMegaMinesweeperSnapshot(minesweeperSnapshot(), room('mega-minesweeper'))).toBe(true);
    expect(isMegaMinesweeperSnapshot(minesweeperSnapshot(), room('bubble-battle'))).toBe(false);
    const partial = { phase: 'LOBBY', players: [] };
    expect(isMegaMinesweeperSnapshot(partial, room('mega-minesweeper'))).toBe(false);
  });

  it('地图预设按模式分组，标题与尺寸分开展示', () => {
    expect(presetsForMode('territory').map((p) => p.id)).toEqual(['standard', 'mega', 'colossal']);
    expect(presetsForMode('race').map((p) => p.id)).toEqual(['race-standard']);
    expect(presetTitle('standard')).toBe('标准大雷区');
    expect(presetSpec({ cols: 28, rows: 16, mineCount: 75 })).toBe('28×16 · 75 雷');
    expect(durationLabel(180)).toBe('3 分钟');
    expect(durationLabel(210)).toBe('3 分 30 秒');
  });

  it('倍率、眩晕与倒计时', () => {
    expect(multiplierLabel(1)).toBe('×1.0');
    expect(multiplierLabel(1.25)).toBe('×1.25');
    expect(multiplierLabel(2)).toBe('×2.0');
    expect(stunRemainingMs({ stunnedUntil: 5_000 }, 3_000)).toBe(2_000);
    expect(stunRemainingMs({ stunnedUntil: 5_000 }, 9_000)).toBe(0);
    expect(stunRemainingMs({ stunnedUntil: null }, 0)).toBe(0);
    expect(stunRemainingMs(null, 0)).toBe(0);
    expect(phaseRemainingMs(10_000, 4_000)).toBe(6_000);
    expect(phaseRemainingMs(null, 4_000)).toBeNull();
  });

  it('排行按名次排序；并列冠军都列出，未知玩家忽略', () => {
    const players = [minesweeperPlayer(1, { rank: 2, score: 5 }), minesweeperPlayer(0, { rank: 1, score: 9 })];
    expect(rankedPlayers(players).map((p) => p.playerId)).toEqual([P0, P1]);
    expect(winnersOf({ players, winnerPlayerIds: [P1, 'player-99', P0] }).map((p) => p.playerId)).toEqual([P1, P0]);
  });
});

describe('雷盘几何与快开判定', () => {
  it('邻格：角落 3 个，中间 8 个', () => {
    expect(neighborIndices(0, 4, 4).sort((a, b) => a - b)).toEqual([1, 4, 5]);
    expect(neighborIndices(5, 4, 4).sort((a, b) => a - b)).toEqual([0, 1, 2, 4, 6, 8, 9, 10]);
    expect(neighborIndices(15, 4, 4).sort((a, b) => a - b)).toEqual([10, 11, 14]);
  });

  it('已确认的雷（旗子与已引爆）等于数字、且还有未翻开邻格时才能快开', () => {
    expect(canChord(board({ 0: R(1), 1: F() }), 0, 4, 4)).toBe(true);
    expect(canChord(board({ 0: R(1), 4: X() }), 0, 4, 4)).toBe(true);
    expect(canChord(board({ 0: R(1) }), 0, 4, 4)).toBe(false);
    expect(canChord(board({ 0: R(1), 1: F(), 4: F() }), 0, 4, 4)).toBe(false);
    expect(canChord(board({ 0: R(1), 1: F(), 4: R(1), 5: R(2) }), 0, 4, 4)).toBe(false);
    expect(canChord(board({ 0: R(0) }), 0, 4, 4)).toBe(false);
    expect(canChord(board({}), 0, 4, 4)).toBe(false);
  });

  it('格子视图校验', () => {
    expect(isCellView(H)).toBe(true);
    expect(isCellView(R(3))).toBe(true);
    expect(isCellView({ s: 'R', n: 9, o: P0 })).toBe(false);
    expect(isCellView({ s: 'F' })).toBe(false);
    expect(isCellView({ s: 'Q' })).toBe(false);
    expect(isCellView(null)).toBe(false);
  });
});

describe('plugin_event 解析', () => {
  it('增量：结构完整才接收，缺省的昵称 / 特效补默认值', () => {
    const ev = parseMinesweeperEvent(delta({ changedCells: [{ idx: 0, cell: R(0, P1) }] }));
    expect(ev?.type).toBe('delta');
    expect(parseMinesweeperEvent(delta({ changedCells: [{ idx: 0, cell: { s: 'R', n: 1 } as unknown as MegaMinesweeperCellView }] }))).toBeNull();
    const { boardProgress: _b, ...noProgress } = delta({}).payload;
    expect(parseMinesweeperEvent({ kind: 'minesweeper_delta', payload: noProgress })).toBeNull();
  });

  it('竞速进度与光标', () => {
    const race = parseMinesweeperEvent({
      kind: 'minesweeper_race_progress',
      payload: { roundId: 'r1', actorPlayerId: P1, action: 'reveal', pointsDelta: 2, players: [minesweeperPlayer(0)] },
    });
    expect(race?.type).toBe('race');
    expect(parseMinesweeperEvent(cursor(P1, 2, 3))?.type).toBe('cursor');
    expect(parseMinesweeperEvent({ kind: 'minesweeper_cursor', payload: { roundId: 'r1', playerId: P1, row: 'a', col: 1 } })).toBeNull();
  });

  it('其它游戏、缺少对局号或未知类型一律丢弃', () => {
    expect(parseMinesweeperEvent({ ...cursor(P1, 0, 0), gameId: 'bubble-battle' })).toBeNull();
    expect(parseMinesweeperEvent({ kind: 'minesweeper_cursor', payload: { playerId: P1, row: 0, col: 0 } })).toBeNull();
    expect(parseMinesweeperEvent({ kind: 'minesweeper_unknown', payload: { roundId: 'r1' } })).toBeNull();
  });
});

describe('本地雷盘', () => {
  function setup(cells?: readonly MegaMinesweeperCellView[]) {
    let now = 100;
    const store = new MinesweeperBoardStore(() => now);
    store.syncSnapshot(minesweeperSnapshot({}, cells));
    return { store, tick: (t: number) => (now = t) };
  }

  it('快照整盘同步；本地尚无对局时丢弃增量', () => {
    const empty = new MinesweeperBoardStore(() => 0);
    expect(empty.applyEvent(parseMinesweeperEvent(cursor(P1, 0, 0))!)).toBe(false);
    const { store } = setup();
    expect(store.roundId).toBe('r1');
    expect([store.cols, store.rows, store.cells.length]).toEqual([4, 4, 16]);
    expect(store.getHud().players).toHaveLength(2);
  });

  it('翻格增量：逐格套用、递增版本、排入特效并通知订阅者', () => {
    const { store } = setup();
    const listener = vi.fn();
    store.subscribe(listener);
    const v0 = store.version;
    const hud0 = store.getHud();
    expect(apply(store, delta({ changedCells: [{ idx: 0, cell: R(0, P1) }, { idx: 1, cell: R(1, P1) }] }))).toBe(true);
    expect(store.cells[0]).toEqual(R(0, P1));
    expect(store.cells[2]).toEqual(H);
    expect(store.version).toBe(v0 + 1);
    expect(store.minesGenerated).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getHud()).not.toBe(hud0);
    expect(store.getHud().players[1]!.score).toBe(3);
    expect(store.takeFx()).toEqual([{ type: 'reveal', cells: [0, 1], chord: false, playerId: P1, colorIndex: 1, points: 3 }]);
    expect(store.takeFx()).toEqual([]);
  });

  it('插旗、踩雷、误标各自产生对应特效；误标不留下假旗', () => {
    const { store } = setup();
    apply(store, delta({ action: 'flag_correct', pointsDelta: 5, changedCells: [{ idx: 7, cell: F(P1) }] }));
    apply(
      store,
      delta({ action: 'mine_exploded', pointsDelta: -8, changedCells: [{ idx: 5, cell: X(P1) }], explosion: { idx: 5, row: 1, col: 1, playerId: P1, stunnedUntil: 9_000 } }),
    );
    apply(store, delta({ action: 'flag_wrong', pointsDelta: -2, changedCells: [], wrongFlag: { idx: 3, row: 0, col: 3, playerId: P1 } }));
    expect(store.cells[7]).toEqual(F(P1));
    expect(store.cells[5]).toEqual(X(P1));
    expect(store.cells[3]).toEqual(H);
    expect(store.takeFx().map((f) => f.type)).toEqual(['flag', 'explosion', 'wrong_flag']);
  });

  it('其它对局的迟到增量被丢弃', () => {
    const { store } = setup();
    const v0 = store.version;
    expect(apply(store, delta({ roundId: 'r0', changedCells: [{ idx: 0, cell: R(0) }] }))).toBe(false);
    expect(store.cells[0]).toEqual(H);
    expect(store.version).toBe(v0);
  });

  it('光标：忽略自己的，记录他人的并带本地接收时间', () => {
    const { store, tick } = setup();
    tick(250);
    expect(apply(store, cursor(P0, 1, 1))).toBe(false);
    expect(apply(store, cursor(P1, 2, 3))).toBe(true);
    expect(store.cursors.get(P1)).toMatchObject({ row: 2, col: 3, receivedAt: 250 });
    expect(store.cursors.has(P0)).toBe(false);
  });

  it('竞速进度只刷新排行，不触发雷盘重绘', () => {
    const { store } = setup();
    const v0 = store.version;
    const ok = apply(store, {
      kind: 'minesweeper_race_progress',
      payload: { roundId: 'r1', actorPlayerId: P1, action: 'reveal', pointsDelta: 2, players: [minesweeperPlayer(1, { rank: 1, score: 2 })] },
    });
    expect(ok).toBe(true);
    expect(store.version).toBe(v0);
    expect(store.getHud().players.map((p) => p.playerId)).toEqual([P1]);
  });

  it('同局重同步保留光标；换局清空光标与未播特效', () => {
    const { store } = setup();
    apply(store, cursor(P1, 2, 3));
    apply(store, delta({ changedCells: [{ idx: 0, cell: R(0, P1) }] }));
    store.syncSnapshot(minesweeperSnapshot({}, board({ 0: R(0, P1) })));
    expect(store.cursors.has(P1)).toBe(true);
    expect(store.cells[0]).toEqual(R(0, P1));
    store.syncSnapshot(minesweeperSnapshot({ roundId: 'r2' }));
    expect(store.cursors.size).toBe(0);
    expect(store.takeFx()).toEqual([]);
    expect(store.cells[0]).toEqual(H);
  });

  it('快照中的光标排除本人', () => {
    const store = new MinesweeperBoardStore(() => 7);
    store.syncSnapshot(
      minesweeperSnapshot({
        cursors: [
          { playerId: P0, nickname: '甲', colorIndex: 0, row: 0, col: 0, timestamp: 1 },
          { playerId: P1, nickname: '乙', colorIndex: 1, row: 1, col: 2, timestamp: 1 },
        ],
      }),
    );
    expect([...store.cursors.keys()]).toEqual([P1]);
    expect(store.cursors.get(P1)?.receivedAt).toBe(7);
  });
});

describe('视口相机', () => {
  const PHONE_BIG: ViewBox = { w: 390, h: 600, cols: 48, rows: 26 };

  it('雷盘比视口小时居中', () => {
    const cam = clampCamera({ x: 99, y: -99, zoom: 1 }, { w: 390, h: 600, cols: 4, rows: 4 });
    expect(cam.x).toBeCloseTo((4 - 390 / 26) / 2);
    expect(cam.y).toBeCloseTo((4 - 600 / 26) / 2);
  });

  it('雷盘比视口大时只能拖出 1.5 格余量', () => {
    expect(clampCamera({ x: -10, y: 0, zoom: 1 }, PHONE_BIG).x).toBeCloseTo(-1.5);
    expect(clampCamera({ x: 999, y: 0, zoom: 1 }, PHONE_BIG).x).toBeCloseTo(48 - 390 / 26 + 1.5);
  });

  it('以指针为中心缩放：指针下的格子不动；缩放倍数有上限', () => {
    const cam = { x: 0, y: 0, zoom: 1 };
    const before = cellAtPoint(cam, 143, 143, 48, 26);
    const zoomed = zoomAt(cam, 2, 143, 143, PHONE_BIG);
    expect(zoomed.zoom).toBe(2);
    expect(cellAtPoint(zoomed, 143, 143, 48, 26)).toEqual(before);
    expect(zoomAt(cam, 10, 0, 0, PHONE_BIG).zoom).toBe(MAX_ZOOM);
  });

  it('平移方向跟随手指；指到雷盘外返回 null', () => {
    expect(panBy({ x: 5, y: 2, zoom: 1 }, 26, -26, PHONE_BIG)).toEqual({ x: 4, y: 3, zoom: 1 });
    expect(cellAtPoint({ x: -1.5, y: 0, zoom: 1 }, 0, 0, 48, 26)).toBeNull();
    expect(cellAtPoint({ x: 0, y: 0, zoom: 1 }, 30, 60, 48, 26)).toEqual({ row: 2, col: 1, idx: 2 * 48 + 1 });
  });

  it('双指捏合：距离翻倍则放大一倍，中点下的格子不动', () => {
    const start = { x: 0, y: 0, zoom: 1 };
    const cam = pinchCamera(start, { x: 100, y: 100 }, 100, { x: 100, y: 100 }, 200, PHONE_BIG);
    expect(cam.zoom).toBe(2);
    expect(cam.x + 100 / cellPx(cam)).toBeCloseTo(100 / 26);
    expect(pinchCamera(start, { x: 0, y: 0 }, 0, { x: 0, y: 0 }, 50, PHONE_BIG).zoom).toBe(1);
  });

  it('首屏视角：小雷盘全览；手机看大雷区时放大到手指友好的格宽并对准焦点', () => {
    expect(homeCamera({ w: 390, h: 600, cols: 4, rows: 4 }).zoom).toBe(MAX_ZOOM);
    const desk = homeCamera({ w: 1200, h: 800, cols: 28, rows: 16 });
    expect(cellPx(desk) * 28).toBeLessThanOrEqual(1200);
    const phone = homeCamera(PHONE_BIG);
    expect(cellPx(phone)).toBeCloseTo(28);
    expect(phone.x + 390 / 2 / cellPx(phone)).toBeCloseTo(24);
    const focused = homeCamera(PHONE_BIG, { row: 3, col: 40 });
    expect(focused.x + 390 / 2 / cellPx(focused)).toBeCloseTo(40.5);
    expect(focused.y).toBeCloseTo(-1.5);
    expect(homeCamera({ w: 0, h: 0, cols: 4, rows: 4 })).toEqual({ x: 0, y: 0, zoom: 1 });
  });
});
