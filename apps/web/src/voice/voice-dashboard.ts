/**
 * 实时监控台数据（纯函数归约，零 DOM / React / 定时器依赖）：
 *
 * - history：房间级最近 60 秒趋势（往返延迟 / 丢包率 / 抖动 / 补偿比例 / 收发码率），每个点都是
 *   @online/webrtc 的 ChartPoint，缺测保留 null；语音断开期间没有采样，图上按时间间隔自然断开；
 * - streamDetails：本轮按流拆分的明细（本端上行麦克风 + 每位远端成员下行）；
 * - transportSummary / latencySummary / trafficSummary：直接复用 @online/webrtc 的
 *   summarizeTransportNow / summarizeLatency / summarizeAudioTraffic，作用于选路代表序列；
 * - events：最近 60 条时间线事件（ICE 切路、重连、夜晚禁言、手动换线等），同步画在全部趋势图上。
 *
 * 语音会话重建（换线、重新连接）只清空「当前」明细与汇总，趋势与事件保留，便于对照切换前后。
 */
import {
  summarizeAudioTraffic,
  summarizeLatency,
  summarizeTransportNow,
  type AudioTrafficAnalysis,
  type ChartPoint,
  type DashboardTimelineEvent,
  type DashboardTimelineEventKind,
  type LatencyAnalysis,
  type ReselectionMark,
  type TransportNowSummary,
} from '@online/webrtc';
import { STATS_SERIES_LIMIT, type DashboardHistoryRow, type DashboardRound, type StreamDetail } from './voice-stats';

/** 趋势图时间窗口。 */
export const DASHBOARD_WINDOW_MS = 60_000;
/** 时间线保留条数。 */
export const DASHBOARD_EVENT_LIMIT = 60;

export type DashboardHistory = { readonly [K in keyof DashboardHistoryRow]: readonly ChartPoint[] };

export const HISTORY_KEYS: readonly (keyof DashboardHistoryRow)[] = ['rttMs', 'lossPct', 'jitterMs', 'concealPct', 'receiveKbps', 'sendKbps'];

export interface VoiceDashboardData {
  readonly sampleCount: number;
  readonly history: DashboardHistory;
  readonly streamDetails: readonly StreamDetail[];
  readonly transportSummary: TransportNowSummary | null;
  readonly latencySummary: LatencyAnalysis | null;
  readonly trafficSummary: AudioTrafficAnalysis | null;
  readonly events: readonly DashboardTimelineEvent[];
}

const EMPTY_HISTORY: DashboardHistory = {
  rttMs: [],
  lossPct: [],
  jitterMs: [],
  concealPct: [],
  receiveKbps: [],
  sendKbps: [],
};

export const EMPTY_DASHBOARD: VoiceDashboardData = {
  sampleCount: 0,
  history: EMPTY_HISTORY,
  streamDetails: [],
  transportSummary: null,
  latencySummary: null,
  trafficSummary: null,
  events: [],
};

/** 时间线事件的统一中文标题。 */
export const DASHBOARD_EVENT_LABELS_ZH: Readonly<Record<DashboardTimelineEventKind, string>> = {
  'ice-reselected': 'ICE 切路',
  downgrade: '降级中转',
  upgrade: '恢复直连',
  reconnecting: 'SDK 重连',
  reconnected: '重连成功',
  'night-mute': '夜晚禁言',
  'open-mic': '恢复开麦',
  'route-change': '手动换线',
};

/** 窗口裁剪：只保留最近 60 秒且至多 STATS_SERIES_LIMIT 个点。 */
function trimWindow(points: readonly ChartPoint[], now: number): readonly ChartPoint[] {
  const from = now - DASHBOARD_WINDOW_MS;
  return points.filter((p) => p.at > from).slice(-STATS_SERIES_LIMIT);
}

function appendHistory(history: DashboardHistory, at: number, row: DashboardHistoryRow): DashboardHistory {
  const next = {} as { -readonly [K in keyof DashboardHistoryRow]: readonly ChartPoint[] };
  for (const key of HISTORY_KEYS) next[key] = trimWindow([...history[key], { at, value: row[key] }], at);
  return next;
}

export function appendDashboardEvent(data: VoiceDashboardData, event: DashboardTimelineEvent): VoiceDashboardData {
  return { ...data, events: [...data.events, event].slice(-DASHBOARD_EVENT_LIMIT) };
}

/** ICE 重选标记 → 时间线事件：直连→中继记为降级，中继→直连记为恢复，其余同层切换记为 ICE 切路。 */
export function timelineEventFromReselection(mark: ReselectionMark, id: string): DashboardTimelineEvent {
  const kind: DashboardTimelineEventKind =
    mark.transition === 'downgrade' ? 'downgrade' : mark.transition === 'upgrade' ? 'upgrade' : 'ice-reselected';
  return { id, at: mark.at, kind, labelZh: DASHBOARD_EVENT_LABELS_ZH[kind], detailZh: mark.label };
}

/** 并入一轮采样：追加趋势点、替换当前明细与汇总、记录本轮 ICE 重选事件。 */
export function appendDashboardRound(
  data: VoiceDashboardData,
  round: DashboardRound,
  sampleCount: number,
  nextEventId: () => string,
): VoiceDashboardData {
  const series = round.primarySeries;
  let next: VoiceDashboardData = {
    ...data,
    sampleCount,
    history: appendHistory(data.history, round.at, round.row),
    streamDetails: round.streams,
    transportSummary: series ? summarizeTransportNow(series) : null,
    latencySummary: series ? summarizeLatency(series) : null,
    trafficSummary: series ? summarizeAudioTraffic(series) : null,
  };
  for (const mark of round.reselections) next = appendDashboardEvent(next, timelineEventFromReselection(mark, nextEventId()));
  return next;
}

/** 语音会话结束：清空当前明细与汇总，保留趋势与事件。 */
export function clearDashboardLive(data: VoiceDashboardData): VoiceDashboardData {
  if (data.streamDetails.length === 0 && data.transportSummary === null && data.sampleCount === 0) return data;
  return { ...data, sampleCount: 0, streamDetails: [], transportSummary: null, latencySummary: null, trafficSummary: null };
}
