/**
 * 语音链路四项质量指标的界面口径（单位、量程与三段健康阈值）。
 * 诊断弹出层的仪表与实时监控台的趋势图共用同一份阈值，避免两处色带判定不一致。
 */
import type { DiagnosticsMeters } from './voice-stats';

export interface MeterSpec {
  readonly key: keyof DiagnosticsMeters;
  readonly label: string;
  readonly unit: string;
  readonly max: number;
  readonly warn: number;
  readonly bad: number;
  readonly digits: number;
}

export const METER_SPECS: Readonly<Record<keyof DiagnosticsMeters, MeterSpec>> = {
  rttMs: { key: 'rttMs', label: '往返延迟', unit: '毫秒', max: 400, warn: 150, bad: 300, digits: 0 },
  lossPct: { key: 'lossPct', label: '丢包率', unit: '%', max: 10, warn: 2, bad: 5, digits: 1 },
  jitterMs: { key: 'jitterMs', label: '抖动', unit: '毫秒', max: 80, warn: 30, bad: 60, digits: 0 },
  concealPct: { key: 'concealPct', label: '补偿比例', unit: '%', max: 12, warn: 3, bad: 8, digits: 1 },
};

export const METERS: readonly MeterSpec[] = [METER_SPECS.rttMs, METER_SPECS.lossPct, METER_SPECS.jitterMs, METER_SPECS.concealPct];

export type MeterLevel = 'none' | 'good' | 'warn' | 'bad';

export function meterLevel(spec: Pick<MeterSpec, 'warn' | 'bad'>, value: number | null): MeterLevel {
  if (value === null) return 'none';
  if (value >= spec.bad) return 'bad';
  if (value >= spec.warn) return 'warn';
  return 'good';
}

/** 缺测恒显示「—」，绝不显示 0。 */
export function formatMetric(value: number | null, digits: number): string {
  return value === null ? '—' : value.toFixed(digits);
}
