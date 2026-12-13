/**
 * 趋势图纯几何（零 DOM 依赖，便于单测）：
 * - 折线遇到 null 或采样时间间隔过大（语音断开期间无采样）一律断开成独立线段，绝不补 0、绝不跨洞连线；
 * - 统计只取实测点；无实测点时全部为 null。
 */
import type { ChartPoint } from '@online/webrtc';

/** 相邻两点时间间隔超过该值即视为断档（1Hz 采样，容忍一次偶发延迟）。 */
export const CHART_GAP_MS = 2_500;

export interface MeasuredPoint {
  readonly at: number;
  readonly value: number;
}

/** 把序列切成连续实测线段：null 点与时间断档处断开。 */
export function measuredSegments(points: readonly ChartPoint[], gapMs: number = CHART_GAP_MS): MeasuredPoint[][] {
  const segments: MeasuredPoint[][] = [];
  let current: MeasuredPoint[] = [];
  let prevAt: number | null = null;
  for (const p of points) {
    const broken = p.value === null || (prevAt !== null && p.at - prevAt > gapMs);
    if (broken && current.length > 0) {
      segments.push(current);
      current = [];
    }
    if (p.value !== null) current.push({ at: p.at, value: p.value });
    prevAt = p.at;
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export interface PointStats {
  /** 最后一个采样点的值（最后一轮缺测时为 null，不回退到更早的值）。 */
  readonly latest: number | null;
  readonly avg: number | null;
  readonly min: number | null;
  readonly max: number | null;
  readonly measuredCount: number;
}

export function pointStats(points: readonly ChartPoint[]): PointStats {
  let sum = 0;
  let count = 0;
  let min: number | null = null;
  let max: number | null = null;
  for (const p of points) {
    if (p.value === null) continue;
    sum += p.value;
    count += 1;
    if (min === null || p.value < min) min = p.value;
    if (max === null || p.value > max) max = p.value;
  }
  return {
    latest: points.length > 0 ? (points[points.length - 1]!.value ?? null) : null,
    avg: count > 0 ? sum / count : null,
    min,
    max,
    measuredCount: count,
  };
}

/** 纵轴上限：取实测最大值留 20% 余量后按 1/2/2.5/5×10ⁿ 取整，且不低于 floor。 */
export function niceCeil(maxValue: number | null, floor: number): number {
  const target = Math.max(floor, (maxValue ?? 0) * 1.2);
  if (target <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * magnitude >= target) return step * magnitude;
  }
  return 10 * magnitude;
}

/** 在时间序列中找离 at 最近的点下标（序列按时间递增）；空序列返回 -1。 */
export function nearestIndex(points: readonly ChartPoint[], at: number): number {
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = Math.abs(points[i]!.at - at);
    if (d < bestDist) {
      best = i;
      bestDist = d;
    }
  }
  return best;
}
