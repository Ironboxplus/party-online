/**
 * 1Hz 音频统计的外部订阅源：统计刷新只通知订阅者（语音诊断浮层、只读观测钩子），
 * 不经过 React 状态，因而不会让平台壳层与游戏舞台随之整树重渲染。
 */
import { useSyncExternalStore } from 'react';
import { EMPTY_STATS_VIEW, type VoiceStatsView } from './voice-stats';

export class VoiceStatsStore {
  private view: VoiceStatsView = EMPTY_STATS_VIEW;
  private readonly listeners = new Set<() => void>();

  get = (): VoiceStatsView => this.view;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  set(view: VoiceStatsView): void {
    if (view === this.view) return;
    this.view = view;
    for (const fn of this.listeners) fn();
  }

  reset(): void {
    this.set(EMPTY_STATS_VIEW);
  }
}

export function useVoiceStats(store: VoiceStatsStore): VoiceStatsView {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
