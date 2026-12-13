import { describe, expect, it } from 'vitest';
import {
  arc,
  labelCenterY,
  placeRing,
  pointAt,
  ringLabelCaps,
  ringSlots,
  SEAT_TIER_PX,
  seatTierOf,
  WIDE_STAGE,
  type Curve,
} from '../src/lib/geometry';
import { computePhaseClock, formatCountdown } from '../src/lib/time';
import { LANES, assignLanes } from '../src/plugins/werewolf/CouncilStage';

describe('圆台席位环', () => {
  it('本人（anchor）固定在正下方，其余按座位顺序顺时针排开', () => {
    expect(ringSlots(0)).toEqual([]);
    const four = ringSlots(4, 2);
    expect(four.map((s) => s.angleDeg)).toEqual([270, 0, 90, 180]);
    expect(four[2]).toMatchObject({ index: 2, ux: 0, uy: 1 });
    expect(four[0]).toMatchObject({ ux: 0, uy: -1 });
    expect(ringSlots(12, 0)[1]!.angleDeg).toBe(120);
  });

  it('人数越多圆盘越小：≤3 / 4–5 / 6–7 / 8 人及以上四档', () => {
    expect([3, 4, 5, 6, 7, 8, 10, 12].map(seatTierOf)).toEqual(['lg', 'md', 'md', 'sm', 'sm', 'xs', 'xs', 'xs']);
    expect(SEAT_TIER_PX.lg.seat).toBeGreaterThan(SEAT_TIER_PX.xs.seat);
  });

  it('同一行相邻名字按水平间距收窄，最窄 40；不同行互不影响', () => {
    expect(ringLabelCaps([{ x: 100, labelY: 50 }, { x: 150, labelY: 60 }], [100, 100])).toEqual([44, 44]);
    expect(ringLabelCaps([{ x: 100, labelY: 50 }, { x: 150, labelY: 90 }], [100, 100])).toEqual([100, 100]);
    expect(ringLabelCaps([{ x: 100, labelY: 50 }, { x: 120, labelY: 50 }], [100, 100])).toEqual([40, 40]);
  });

  // 390px 手机宽度、一夜 3–10 人与经典 6–12 人：圆盘与名字都不出左右边界，同一行的名字互不压叠
  for (let n = 3; n <= 12; n += 1) {
    it(`${n} 人在 390px 宽舞台不横向溢出、名字不重叠`, () => {
      const w = 390;
      const slots = ringSlots(n, 0);
      const layout = placeRing(w, 560, slots, slots.map((_, i) => i === 0), { label: 30 });
      expect(layout.wide).toBe(false);
      const me = layout.places[0]!;
      expect(me.diameter).toBe(layout.size.me);
      expect(me.above).toBe(false);
      const labels = layout.places.map((p) => ({ ...p, labelY: labelCenterY(p.y, p.diameter, p.above) }));
      for (const p of labels) {
        expect(p.x - p.diameter / 2).toBeGreaterThanOrEqual(0);
        expect(p.x + p.diameter / 2).toBeLessThanOrEqual(w);
        expect(p.x - p.labelWidth / 2).toBeGreaterThanOrEqual(0);
        expect(p.x + p.labelWidth / 2).toBeLessThanOrEqual(w);
      }
      labels.forEach((a, i) =>
        labels.forEach((b, j) => {
          if (j <= i || Math.abs(a.labelY - b.labelY) >= 28) return;
          expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual((a.labelWidth + b.labelWidth) / 2);
        }),
      );
    });
  }

  it('顶部预留（结算横幅）把圆台整体下移；宽屏改用大一号尺寸档', () => {
    const slots = ringSlots(6, 0);
    const isMe = slots.map((_, i) => i === 0);
    const plain = placeRing(390, 560, slots, isMe, { label: 30 });
    const reserved = placeRing(390, 560, slots, isMe, { label: 30, topReserve: 84 });
    expect(reserved.frame.cy).toBeGreaterThan(plain.frame.cy);
    const wide = placeRing(WIDE_STAGE, 560, slots, isMe, { label: 30 });
    expect(wide.wide).toBe(true);
    expect(wide.size.seat).toBeGreaterThan(plain.size.seat);
  });
});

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
