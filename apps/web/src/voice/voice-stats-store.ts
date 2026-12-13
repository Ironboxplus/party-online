/**
 * 1Hz 音频统计的外部订阅源：统计刷新只通知订阅者（语音诊断浮层、实时监控台、只读观测钩子），
 * 不经过 React 状态，因而不会让平台壳层与游戏舞台随之整树重渲染。
 *
 * 同一份存储提供两个快照：
 * - get()：轻量聚合视图 VoiceStatsView（诊断浮层与观测钩子，字段保持向后兼容）；
 * - getDashboard()：监控台完整数据 VoiceDashboardData（60 秒趋势、按流明细、事件时间线）。
 * 两者各自保持引用稳定，useSyncExternalStore 只在所订阅的快照变化时重渲染。
 */
import type { DashboardTimelineEventKind } from '@online/webrtc';
import { useSyncExternalStore } from 'react';
import {
  appendDashboardEvent,
  appendDashboardRound,
  clearDashboardLive,
  DASHBOARD_EVENT_LABELS_ZH,
  EMPTY_DASHBOARD,
  type VoiceDashboardData,
} from './voice-dashboard';
import { EMPTY_STATS_VIEW, type VoiceStatsStep, type VoiceStatsView } from './voice-stats';

export class VoiceStatsStore {
  private view: VoiceStatsView = EMPTY_STATS_VIEW;
  private dashboard: VoiceDashboardData = EMPTY_DASHBOARD;
  private eventSeq = 0;
  private readonly listeners = new Set<() => void>();

  get = (): VoiceStatsView => this.view;

  getDashboard = (): VoiceDashboardData => this.dashboard;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private readonly nextEventId = (): string => `ev-${++this.eventSeq}`;

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  /** 并入一轮采样结果（聚合视图 + 监控台增量）。 */
  publish(step: VoiceStatsStep): void {
    this.view = step.view;
    this.dashboard = appendDashboardRound(this.dashboard, step.round, step.view.sampleCount, this.nextEventId);
    this.emit();
  }

  /** 记录一条时间线事件（重连、禁言、换线等），同步出现在全部趋势图上。 */
  recordEvent(kind: DashboardTimelineEventKind, detailZh?: string, at: number = Date.now()): void {
    this.dashboard = appendDashboardEvent(this.dashboard, {
      id: this.nextEventId(),
      at,
      kind,
      labelZh: DASHBOARD_EVENT_LABELS_ZH[kind],
      ...(detailZh !== undefined ? { detailZh } : {}),
    });
    this.emit();
  }

  /** 语音会话结束：聚合视图归空；监控台只清当前明细，趋势与事件保留。 */
  reset(): void {
    const dashboard = clearDashboardLive(this.dashboard);
    if (this.view === EMPTY_STATS_VIEW && dashboard === this.dashboard) return;
    this.view = EMPTY_STATS_VIEW;
    this.dashboard = dashboard;
    this.emit();
  }
}

export function useVoiceStats(store: VoiceStatsStore): VoiceStatsView {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

export function useVoiceDashboard(store: VoiceStatsStore): VoiceDashboardData {
  return useSyncExternalStore(store.subscribe, store.getDashboard, store.getDashboard);
}
