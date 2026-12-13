/**
 * 真实 RTCStatsReport → 界面诊断数据。解析与差分全部复用 @online/webrtc，
 * 这里只负责把 LiveKit 多条音轨（订阅端 + 发布端 PeerConnection）的报告合并为一份，
 * 以及把归一化样本投影为诊断面板 / E2E 观测钩子需要的字段。缺测恒为 null，绝不置 0。
 */
import {
  appendWebrtcStatsSnapshot,
  assessAudioLinkHealth,
  createWebrtcStatsSeries,
  extractAudioWebrtcStatsSnapshot,
  toAudioRawStatsSample,
  type AudioHealthReading,
  type AudioWebrtcRawStatsSample,
  type AudioWebrtcStatsSnapshot,
  type RTCStatsEntryLike,
  type RTCStatsReportLike,
  type WebrtcStatsSeries,
} from '@online/webrtc';

/** 保留的最近时序条数（约 30 秒），避免长局内存无限增长。 */
export const STATS_SERIES_LIMIT = 30;

/**
 * 按传入顺序合并多份报告；同一 id 只保留首次出现的条目。
 * 调用方把订阅端（远端音轨）报告放在前面，使候选对 / 往返延迟优先取自接收链路。
 */
export function mergeStatsReports(reports: readonly RTCStatsReportLike[]): RTCStatsReportLike {
  const merged = new Map<string, RTCStatsEntryLike>();
  for (const report of reports) {
    for (const entry of report.values()) {
      if (!merged.has(entry.id)) merged.set(entry.id, entry);
    }
  }
  return { values: () => merged.values() };
}

export interface StatsStep {
  readonly series: WebrtcStatsSeries;
  readonly snapshot: AudioWebrtcStatsSnapshot;
  readonly sample: AudioWebrtcRawStatsSample;
  readonly reading: AudioHealthReading;
}

export function emptyStatsSeries(sessionKey: string): WebrtcStatsSeries {
  return createWebrtcStatsSeries(sessionKey);
}

export function stepStatsSeries(
  series: WebrtcStatsSeries,
  report: RTCStatsReportLike,
  sampleAt: number,
): StatsStep {
  const snapshot = extractAudioWebrtcStatsSnapshot(report, sampleAt);
  const appended = appendWebrtcStatsSnapshot(series, snapshot);
  const entries = appended.entries.slice(-STATS_SERIES_LIMIT);
  const last = entries[entries.length - 1];
  const rates = last && last.kind === 'sample' ? last.rates : null;
  return {
    series: { sessionKey: appended.sessionKey, entries },
    snapshot,
    sample: toAudioRawStatsSample(snapshot, rates),
    reading: assessAudioLinkHealth(snapshot, rates),
  };
}

export function countSamples(series: WebrtcStatsSeries): number {
  return series.entries.filter((e) => e.kind === 'sample').length;
}

/** 诊断面板四项指标（百分比字段已换算）。 */
export interface DiagnosticsMeters {
  readonly rttMs: number | null;
  readonly lossPct: number | null;
  readonly jitterMs: number | null;
  readonly concealPct: number | null;
}

export const EMPTY_METERS: DiagnosticsMeters = { rttMs: null, lossPct: null, jitterMs: null, concealPct: null };

const pct = (v: number | null) => (v === null ? null : v * 100);

export function metersFromSample(sample: AudioWebrtcRawStatsSample | null): DiagnosticsMeters {
  if (!sample) return EMPTY_METERS;
  return {
    rttMs: sample.roundTripTime.value,
    lossPct: pct(sample.packetLossRate.value),
    jitterMs: sample.jitter.value,
    concealPct: pct(sample.concealmentRatio.value),
  };
}

/** 只读 E2E 观测钩子中的最新统计（不含任何地址、凭证）。 */
export interface DebugLatestStats {
  readonly roundTripTimeMs: number | null;
  readonly packetLossRate: number | null;
  readonly jitterMs: number | null;
  readonly concealmentRatio: number | null;
  readonly audioBytesReceived: number | null;
  readonly audioBytesSent: number | null;
  readonly packetsReceived: number | null;
}

export function debugStatsFrom(
  snapshot: AudioWebrtcStatsSnapshot | null,
  sample: AudioWebrtcRawStatsSample | null,
): DebugLatestStats | null {
  if (!snapshot || !sample) return null;
  return {
    roundTripTimeMs: snapshot.roundTripTimeMs,
    packetLossRate: sample.packetLossRate.value,
    jitterMs: snapshot.jitterMs,
    concealmentRatio: sample.concealmentRatio.value,
    audioBytesReceived: snapshot.audioBytesReceived,
    audioBytesSent: snapshot.audioBytesSent,
    packetsReceived: snapshot.packetsReceived,
  };
}
