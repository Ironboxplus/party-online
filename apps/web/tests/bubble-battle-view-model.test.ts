import { BUBBLE_GRID_ROWS, createEmptyBubbleGrid, type BubbleCellEvent, type BubbleShotFxPayload } from '@online/shared';
import { describe, expect, it } from 'vitest';
import {
  AVALANCHE_DROP_COUNT,
  bubbleOpponents,
  bubbleStandings,
  championOf,
  chineseCount,
  comboCallout,
  dangerLevel,
  difficultyLabel,
  fireCooldownFor,
  frozenRemainingMs,
  isBubbleBattleSnapshot,
  isFrozen,
  lowestBubbleRow,
  myBubblePlayer,
  parseBubbleEvent,
  pressureRemainingMs,
  shotCallouts,
} from '../src/plugins/bubble-battle/view-model';
import { P0, P1, bubblePlayer, bubbleSnapshot, pid, room } from './fixtures';

const cells = (n: number): BubbleCellEvent[] => Array.from({ length: n }, (_, i) => ({ row: 0, col: i % 8, kind: 'crimson' }));

const shot = (extra: Partial<BubbleShotFxPayload> = {}): BubbleShotFxPayload => ({
  roundId: 'r1',
  playerId: P0,
  firedBubble: 'crimson',
  trajectoryPoints: [
    { x: 160, y: 500 },
    { x: 160, y: 40 },
  ],
  landingCell: { row: 1, col: 3 },
  landingPos: { x: 160, y: 54 },
  poppedCells: cells(3),
  droppedCells: [],
  specialTriggered: null,
  combo: 1,
  scoreDelta: 300,
  offsetCount: 0,
  attackTargetId: null,
  attackCount: 0,
  freezeAppliedMs: 0,
  garbageDroppedSelf: 0,
  eliminated: false,
  timestamp: 1,
  ...extra,
});

describe('火拼泡泡龙快照守卫与名称', () => {
  it('只认泡泡龙房间且结构完整的快照', () => {
    expect(isBubbleBattleSnapshot(bubbleSnapshot(), room('bubble-battle'))).toBe(true);
    expect(isBubbleBattleSnapshot(bubbleSnapshot(), room('avalon'))).toBe(false);
    const partial = { phase: 'LOBBY', players: [] };
    expect(isBubbleBattleSnapshot(partial, room('bubble-battle'))).toBe(false);
  });

  it('难度名取自共享表', () => {
    expect(difficultyLabel('casual')).toBe('休闲畅玩');
    expect(difficultyLabel('hyper')).toBe('极速狂飙');
  });
});

describe('玩家与排行', () => {
  it('区分本人与对手', () => {
    const s = bubbleSnapshot({ players: [bubblePlayer(0), bubblePlayer(1), bubblePlayer(2)], myPlayerId: P1 });
    expect(myBubblePlayer(s)?.playerId).toBe(P1);
    expect(bubbleOpponents(s).map((p) => p.playerId)).toEqual([P0, pid(2)]);
    expect(myBubblePlayer(bubbleSnapshot({ myPlayerId: 'player-99' }))).toBeNull();
  });

  it('对战中：存活优先，再比分数、消除数，最后按座位', () => {
    const s = bubbleSnapshot({
      phase: 'PLAYING',
      players: [
        bubblePlayer(0, { score: 500, alive: false }),
        bubblePlayer(1, { score: 200, poppedTotal: 3 }),
        bubblePlayer(2, { score: 200, poppedTotal: 5, droppedTotal: 1 }),
        bubblePlayer(3, { score: 900 }),
      ],
    });
    const st = bubbleStandings(s);
    expect(st.map((r) => r.playerId)).toEqual([pid(3), pid(2), pid(1), pid(0)]);
    expect(st.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(st[1]!.cleared).toBe(6);
    expect(st[3]!.isMe).toBe(true);
  });

  it('结算阶段以服务端权威排名为准，冠军取 winnerPlayerId', () => {
    const s = bubbleSnapshot({
      phase: 'RESULT',
      players: [bubblePlayer(0, { score: 9999 }), bubblePlayer(1)],
      winnerPlayerId: P1,
      rankings: [
        { rank: 1, playerId: P1, nickname: '乙', colorIndex: 1, alive: true, score: 100, maxCombo: 2, poppedTotal: 3, droppedTotal: 0 },
        { rank: 2, playerId: P0, nickname: '甲', colorIndex: 0, alive: false, score: 9999, maxCombo: 5, poppedTotal: 40, droppedTotal: 10 },
      ],
    });
    expect(bubbleStandings(s).map((r) => r.playerId)).toEqual([P1, P0]);
    expect(bubbleStandings(s)[1]!.cleared).toBe(50);
    expect(championOf(s)?.playerId).toBe(P1);
  });
});

describe('冷却、冰冻与压顶倒计时', () => {
  const s = bubbleSnapshot({ fireCooldownMs: 280, frozenFireCooldownMs: 1100, nextPressureAt: 10_000 });

  it('冰冻期间发射冷却延长，与服务端判定一致', () => {
    const frozen = { frozenUntil: 5_000 };
    expect(isFrozen(frozen, 4_000)).toBe(true);
    expect(isFrozen(frozen, 5_000)).toBe(false);
    expect(frozenRemainingMs(frozen, 4_000)).toBe(1_000);
    expect(frozenRemainingMs(frozen, 6_000)).toBe(0);
    expect(fireCooldownFor(s, frozen, 4_000)).toBe(1100);
    expect(fireCooldownFor(s, frozen, 6_000)).toBe(280);
  });

  it('压顶倒计时不为负，未安排时为 null', () => {
    expect(pressureRemainingMs(s, 7_500)).toBe(2_500);
    expect(pressureRemainingMs(s, 12_000)).toBe(0);
    expect(pressureRemainingMs(bubbleSnapshot(), 0)).toBeNull();
  });
});

describe('危险度', () => {
  it('空盘为 0；最低泡泡越靠近底线越危险', () => {
    const grid = createEmptyBubbleGrid();
    expect(lowestBubbleRow(grid)).toBe(-1);
    expect(dangerLevel(grid)).toBe(0);
    grid[0]![2] = 'amber';
    grid[5]![0] = 'crimson';
    expect(lowestBubbleRow(grid)).toBe(5);
    expect(dangerLevel(grid)).toBeCloseTo(6 / BUBBLE_GRID_ROWS);
    grid[BUBBLE_GRID_ROWS - 1]![0] = 'azure';
    expect(dangerLevel(grid)).toBe(1);
  });
});

describe('特效飘字', () => {
  it('中文数字', () => {
    expect([0, 3, 10, 11, 20, 47, 99, 150].map(chineseCount)).toEqual(['零', '三', '十', '十一', '二十', '四十七', '九十九', '九十九']);
  });

  it('连击飘字：1 连不提示，2 连为「双连击」', () => {
    expect(comboCallout(1)).toBeNull();
    expect(comboCallout(2)).toBe('双连击！');
    expect(comboCallout(3)).toBe('三连击！');
    expect(comboCallout(12)).toBe('十二连击！');
  });

  it('一次发射的飘字按连击 / 塌方 / 特效 / 抵消 / 反击 / 出局排列', () => {
    const texts = shotCallouts(
      shot({ combo: 3, droppedCells: cells(AVALANCHE_DROP_COUNT), specialTriggered: 'bomb', offsetCount: 1, attackCount: 2, eliminated: true }),
    ).map((c) => c.text);
    expect(texts).toEqual(['三连击！', '全屏塌方！', '炸弹爆破！', '抵消 1 行', '反击 2 行', '越界出局']);
    expect(shotCallouts(shot({ droppedCells: cells(4) })).map((c) => c.text)).toEqual(['悬空塌方 4 颗']);
    expect(shotCallouts(shot())).toEqual([]);
  });
});

describe('plugin_event 解析', () => {
  it('瞄准事件', () => {
    const ev = parseBubbleEvent({ gameId: 'bubble-battle', kind: 'bubble_aim_updated', payload: { roundId: 'r1', playerId: P1, angleRad: 0.4 } });
    expect(ev).toEqual({ type: 'aim', payload: { roundId: 'r1', playerId: P1, angleRad: 0.4 } });
  });

  it('发射事件：结构完整才接收，可缺省字段补默认值', () => {
    const { offsetCount: _o, attackCount: _a, ...partial } = shot({ specialTriggered: null });
    const ev = parseBubbleEvent({ gameId: 'bubble-battle', kind: 'bubble_shot_fx', payload: { ...partial, specialTriggered: 'not-a-kind' } });
    expect(ev?.type).toBe('shot');
    if (ev?.type !== 'shot') return;
    expect(ev.payload.specialTriggered).toBeNull();
    expect(ev.payload.offsetCount).toBe(0);
    expect(ev.payload.attackCount).toBe(0);
    expect(parseBubbleEvent({ kind: 'bubble_shot_fx', payload: { ...shot(), trajectoryPoints: [{ x: 1 }] } })).toBeNull();
    expect(parseBubbleEvent({ kind: 'bubble_shot_fx', payload: { ...shot(), firedBubble: 'gold' } })).toBeNull();
  });

  it('压顶事件过滤非法玩家标识', () => {
    const ev = parseBubbleEvent({
      kind: 'bubble_pressure_wave',
      payload: { roundId: 'r1', pressureLevel: 2, affectedPlayerIds: [P0, 3, ''], eliminatedPlayerIds: [P1], nextPressureAt: 'soon' },
    });
    expect(ev).toEqual({ type: 'pressure', payload: { roundId: 'r1', pressureLevel: 2, affectedPlayerIds: [P0], eliminatedPlayerIds: [P1], nextPressureAt: null } });
  });

  it('其它游戏、缺少对局号或未知类型一律丢弃', () => {
    expect(parseBubbleEvent({ gameId: 'mega-minesweeper', kind: 'bubble_aim_updated', payload: { roundId: 'r1', playerId: P1, angleRad: 0 } })).toBeNull();
    expect(parseBubbleEvent({ kind: 'bubble_aim_updated', payload: { playerId: P1, angleRad: 0 } })).toBeNull();
    expect(parseBubbleEvent({ kind: 'bubble_unknown', payload: { roundId: 'r1' } })).toBeNull();
    expect(parseBubbleEvent({ kind: 'bubble_aim_updated', payload: null })).toBeNull();
  });
});
