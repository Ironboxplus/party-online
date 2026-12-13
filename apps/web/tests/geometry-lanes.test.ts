import { describe, expect, it } from 'vitest';
import { arc, pointAt, type Curve } from '../src/lib/geometry';
import { computePhaseClock, formatCountdown } from '../src/lib/time';
import { LANES, assignLanes } from '../src/plugins/werewolf/CouncilStage';

describe('弧线几何', () => {
  it('二次贝塞尔端点与中点：控制点位于法线方向 offset 处', () => {
    const q = arc({ x: 0, y: 0 }, { x: 100, y: 0 }, { offset: 40 });
    expect(q.p0).toEqual({ x: 0, y: 0 });
    expect(q.p1).toEqual({ x: 100, y: 0 });
    expect(Math.abs(q.c.y)).toBeCloseTo(40);
    expect(pointAt(q, 0.5).x).toBeCloseTo(50);
  });

  it('朝向台心 / 背离台心由 side 决定', () => {
    const center = { x: 50, y: 100 };
    const inward = arc({ x: 0, y: 0 }, { x: 100, y: 0 }, { offset: 30, center, side: 'in' });
    const outward = arc({ x: 0, y: 0 }, { x: 100, y: 0 }, { offset: 30, center, side: 'out' });
    expect(inward.c.y).toBeGreaterThan(0);
    expect(outward.c.y).toBeLessThan(0);
  });

  it('控制点被夹在舞台范围内', () => {
    const q = arc({ x: 10, y: 10 }, { x: 90, y: 10 }, { offset: 500, bounds: { w: 100, h: 100, margin: 5 } });
    expect(q.c.x).toBeGreaterThanOrEqual(5);
    expect(q.c.y).toBeGreaterThanOrEqual(5);
    expect(q.c.y).toBeLessThanOrEqual(95);
  });
});

describe('连线车道分配', () => {
  const fake = (lane: number): Curve => ({ p0: { x: 0, y: 0 }, c: { x: lane, y: lane }, p1: { x: 1, y: 1 } });

  it('同一对席位的多条线依次占用不同车道', () => {
    const out = assignLanes(
      [
        { a: 'SEAT_0', b: 'SEAT_1' },
        { a: 'SEAT_1', b: 'SEAT_0' },
        { a: 'SEAT_0', b: 'SEAT_2' },
      ],
      (_d, lane) => fake(lane),
      () => 0,
    );
    expect(out.map((o) => o.lane)).toEqual([0, 1, 0]);
  });

  it('跳过穿过其他节点的车道；全部穿过时取穿过最少的', () => {
    const blockedFirst = assignLanes([{ a: 'A', b: 'B' }], (_d, lane) => fake(lane), (c) => (c.c.x === 0 ? 2 : 0));
    expect(blockedFirst[0]!.lane).toBe(1);
    const allBlocked = assignLanes([{ a: 'A', b: 'B' }], (_d, lane) => fake(lane), (c) => (c.c.x === 3 ? 1 : 2));
    expect(allBlocked[0]!.lane).toBe(3);
  });

  it('车道用尽时不再生成连线', () => {
    const drafts = Array.from({ length: LANES.length + 1 }, () => ({ a: 'A', b: 'B' }));
    expect(assignLanes(drafts, (_d, lane) => fake(lane), () => 0)).toHaveLength(LANES.length);
  });
});

describe('阶段倒计时', () => {
  it('按服务端时间计算剩余与总时长', () => {
    expect(computePhaseClock(1_000, 31_000, 21_000)).toEqual({ remainingMs: 10_000, durationMs: 30_000 });
    expect(computePhaseClock(1_000, 31_000, 40_000).remainingMs).toBe(0);
    expect(computePhaseClock(null, null, 0)).toEqual({ remainingMs: null, durationMs: null });
  });

  it('m:ss 格式，向上取整，空值显示占位', () => {
    expect(formatCountdown(61_001)).toBe('1:02');
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(null)).toBe('—');
  });
});
