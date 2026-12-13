/**
 * 复用并适配自 homeassitant:
 * apps/dashboard/src/domain/camera/camera-observability-presentation.ts
 *
 * 职责：面向实时 WebRTC 监控 Dashboard 的纯函数时序聚合、图表空洞点、
 * 候选对降级/升级识别、双视角一致性比对与脱敏诊断导出。
 *
 * 严格约束：
 * - 纯函数、零 DOM/React/定时器依赖；
 * - 任何缺失值恒保留 `null`，折线点显式留空洞，绝不默认置 0；
 * - 脱敏导出递归剔除所有凭据/密钥/JWT 字段，绝不泄露敏感信息。
 */

import {
  toAudioRawStatsSample,
  type AudioWebrtcRawStatsSample,
  type TransportPath,
  type WebrtcStatsSeries,
  type WebrtcStatsSeriesEvent,
} from './audio-webrtc-stats.js';

type SampleEvent = Extract<WebrtcStatsSeriesEvent, { kind: 'sample' }>;
type IceReselectedEvent = Extract<
  WebrtcStatsSeriesEvent,
  { kind: 'ice-reselected' }
>;

function sampleEntries(series: WebrtcStatsSeries): readonly SampleEvent[] {
  return series.entries.filter(
    (entry): entry is SampleEvent => entry.kind === 'sample',
  );
}

function reselectionEntries(
  series: WebrtcStatsSeries,
): readonly IceReselectedEvent[] {
  return series.entries.filter(
    (entry): entry is IceReselectedEvent => entry.kind === 'ice-reselected',
  );
}

export type ReselectionTransition = 'downgrade' | 'upgrade' | 'lateral';

/**
 * 区分 ICE 重选是否构成「直连→中继」降级、「中继→直连」升级或同层切换。
 */
export function classifyReselectionTransition(
  previousPath: TransportPath,
  nextPath: TransportPath,
): ReselectionTransition {
  if (previousPath !== 'relay' && nextPath === 'relay') return 'downgrade';
  if (previousPath === 'relay' && nextPath !== 'relay') return 'upgrade';
  return 'lateral';
}

export type TransportNowSummary = {
  readonly transportPath: TransportPath;
  readonly localCandidateType: string | null;
  readonly remoteCandidateType: string | null;
  readonly localProtocol: string | null;
  readonly remoteProtocol: string | null;
  readonly sampledAt: number;
  readonly downgradedThisSession: boolean;
  readonly upgradedThisSession: boolean;
  readonly reselectionCount: number;
};

/**
 * 汇总当前链路路径、候选类型、传输协议（UDP/TCP）及本会话内降级/升级计数。
 * 无样本时返回 null（绝不编造默认值）。
 */
export function summarizeTransportNow(
  series: WebrtcStatsSeries,
): TransportNowSummary | null {
  const samples = sampleEntries(series);
  const last = samples.at(-1);
  if (!last) return null;

  const reselections = reselectionEntries(series);
  let downgradedThisSession = false;
  let upgradedThisSession = false;
  for (const event of reselections) {
    const transition = classifyReselectionTransition(
      event.previousPath,
      event.nextPath,
    );
    if (transition === 'downgrade') downgradedThisSession = true;
    if (transition === 'upgrade') upgradedThisSession = true;
  }

  return {
    transportPath: last.snapshot.transportPath,
    localCandidateType: last.snapshot.localCandidateType,
    remoteCandidateType: last.snapshot.remoteCandidateType,
    localProtocol: last.snapshot.localProtocol,
    remoteProtocol: last.snapshot.remoteProtocol,
    sampledAt: last.snapshot.sampleAt,
    downgradedThisSession,
    upgradedThisSession,
    reselectionCount: reselections.length,
  };
}

export type LatencyAnalysis = {
  readonly totalSampleCount: number;
  readonly measuredCount: number;
  readonly minMs: number | null;
  readonly maxMs: number | null;
  readonly avgMs: number | null;
  readonly lastMs: number | null;
  readonly lastSampleAt: number | null;
};

export function summarizeLatency(
  series: WebrtcStatsSeries,
): LatencyAnalysis | null {
  const samples = sampleEntries(series);
  if (samples.length === 0) return null;
  const values = samples
    .map((entry) => entry.snapshot.roundTripTimeMs)
    .filter((value): value is number => value !== null);
  const last = samples.at(-1)!;
  return {
    totalSampleCount: samples.length,
    measuredCount: values.length,
    minMs: values.length > 0 ? Math.min(...values) : null,
    maxMs: values.length > 0 ? Math.max(...values) : null,
    avgMs:
      values.length > 0
        ? values.reduce((sum, value) => sum + value, 0) / values.length
        : null,
    lastMs: last.snapshot.roundTripTimeMs,
    lastSampleAt: last.snapshot.sampleAt,
  };
}

export type AudioTrafficAnalysis = {
  readonly totalSampleCount: number;
  readonly measuredReceiveCount: number;
  readonly measuredSendCount: number;
  readonly avgReceiveBps: number | null;
  readonly avgSendBps: number | null;
  readonly lastReceiveBps: number | null;
  readonly lastSendBps: number | null;
};

export function summarizeAudioTraffic(
  series: WebrtcStatsSeries,
): AudioTrafficAnalysis | null {
  const samples = sampleEntries(series);
  if (samples.length === 0) return null;
  const receiveValues = samples
    .map((entry) => entry.rates?.audioReceiveBitrateBps ?? null)
    .filter((value): value is number => value !== null);
  const sendValues = samples
    .map((entry) => entry.rates?.audioSendBitrateBps ?? null)
    .filter((value): value is number => value !== null);
  const last = samples.at(-1)!;

  return {
    totalSampleCount: samples.length,
    measuredReceiveCount: receiveValues.length,
    measuredSendCount: sendValues.length,
    avgReceiveBps:
      receiveValues.length > 0
        ? receiveValues.reduce((sum, value) => sum + value, 0) /
          receiveValues.length
        : null,
    avgSendBps:
      sendValues.length > 0
        ? sendValues.reduce((sum, value) => sum + value, 0) / sendValues.length
        : null,
    lastReceiveBps: last.rates?.audioReceiveBitrateBps ?? null,
    lastSendBps: last.rates?.audioSendBitrateBps ?? null,
  };
}

// ============================================================
// 折线图数据点（缺测显式保留 null 作为断开空洞，绝不补 0）
// ============================================================

export type ChartPoint = {
  readonly at: number;
  readonly value: number | null;
};

export function hasAnyMeasuredPoint(points: readonly ChartPoint[]): boolean {
  return points.some((point) => point.value !== null);
}

export function latencyChartPoints(
  series: WebrtcStatsSeries,
): readonly ChartPoint[] {
  return sampleEntries(series).map((entry) => ({
    at: entry.snapshot.sampleAt,
    value: entry.snapshot.roundTripTimeMs,
  }));
}

export function lossRateChartPoints(
  series: WebrtcStatsSeries,
): readonly ChartPoint[] {
  return sampleEntries(series).map((entry) => ({
    at: entry.snapshot.sampleAt,
    value: entry.rates?.packetLossRate ?? null,
  }));
}

export function jitterChartPoints(
  series: WebrtcStatsSeries,
): readonly ChartPoint[] {
  return sampleEntries(series).map((entry) => ({
    at: entry.snapshot.sampleAt,
    value: entry.snapshot.jitterMs,
  }));
}

export function concealmentChartPoints(
  series: WebrtcStatsSeries,
): readonly ChartPoint[] {
  return sampleEntries(series).map((entry) => ({
    at: entry.snapshot.sampleAt,
    value: entry.rates?.concealmentRatio ?? null,
  }));
}

export function receiveBitrateChartPoints(
  series: WebrtcStatsSeries,
): readonly ChartPoint[] {
  return sampleEntries(series).map((entry) => ({
    at: entry.snapshot.sampleAt,
    value: entry.rates?.audioReceiveBitrateBps ?? null,
  }));
}

export function sendBitrateChartPoints(
  series: WebrtcStatsSeries,
): readonly ChartPoint[] {
  return sampleEntries(series).map((entry) => ({
    at: entry.snapshot.sampleAt,
    value: entry.rates?.audioSendBitrateBps ?? null,
  }));
}

export type ReselectionMark = {
  readonly at: number;
  readonly label: string;
  readonly transition: ReselectionTransition;
  readonly previousPath: TransportPath;
  readonly nextPath: TransportPath;
};

const PATH_LABEL_ZH: Record<TransportPath, string> = {
  direct: '直连',
  relay: '中转',
  unknown: '连接中',
};

export function reselectionMarks(
  series: WebrtcStatsSeries,
): readonly ReselectionMark[] {
  return reselectionEntries(series).map((event) => ({
    at: event.at,
    label: `ICE 重选：${PATH_LABEL_ZH[event.previousPath]} → ${PATH_LABEL_ZH[event.nextPath]}`,
    transition: classifyReselectionTransition(
      event.previousPath,
      event.nextPath,
    ),
    previousPath: event.previousPath,
    nextPath: event.nextPath,
  }));
}

export function latestAudioRawSample(
  series: WebrtcStatsSeries,
): AudioWebrtcRawStatsSample | null {
  const samples = sampleEntries(series);
  const last = samples.at(-1);
  if (!last) return null;
  return toAudioRawStatsSample(last.snapshot, last.rates);
}

/**
 * 对比客户端侧与服务端侧的链路判定是否一致；任一侧为 null/unknown 时返 null，不制造假分歧。
 */
export function transportViewsAgree(
  clientPath: TransportPath | null,
  serverPath: TransportPath | null,
): boolean | null {
  if (clientPath === null || serverPath === null) return null;
  if (clientPath === 'unknown' || serverPath === 'unknown') return null;
  return clientPath === serverPath;
}

// ============================================================
// Dashboard 事件时间线类型与脱敏诊断导出
// ============================================================

export type DashboardTimelineEventKind =
  | 'ice-reselected'
  | 'downgrade'
  | 'upgrade'
  | 'reconnecting'
  | 'reconnected'
  | 'night-mute'
  | 'open-mic'
  | 'route-change';

export interface DashboardTimelineEvent {
  readonly id: string;
  readonly at: number;
  readonly kind: DashboardTimelineEventKind;
  readonly labelZh: string;
  readonly detailZh?: string;
}

const SENSITIVE_KEY_PATTERN =
  /(^|[_-])(token|recoverytoken|secret|jwt|authorization|password|credential|apikey|cookie)($|[_-])|token$|secret$|password$|authorization$/i;
const JWT_VALUE_PATTERN =
  /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;
const BEARER_VALUE_PATTERN = /^Bearer\s+\S+/i;

function sanitizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (JWT_VALUE_PATTERN.test(value.trim()) || BEARER_VALUE_PATTERN.test(value.trim())) {
      return '[REDACTED]';
    }
    return value;
  }
  if (typeof value !== 'object') return value;

  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    out[key] = sanitizeValue(entry, seen);
  }
  return out;
}

export interface SanitizedDiagnosticsExport {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly sanitized: true;
  readonly data: Record<string, unknown>;
}

/**
 * 构造可安全复制/分享的脱敏 WebRTC 诊断 JSON 快照：
 * 递归剥离全部 token / recoveryToken / secret / jwt / authorization / password 键及类 JWT 字符串。
 */
export function buildSanitizedDiagnosticsExport(
  input: Record<string, unknown>,
  now: Date = new Date(),
): SanitizedDiagnosticsExport {
  const sanitizedData = sanitizeValue(input, new WeakSet<object>()) as Record<
    string,
    unknown
  >;
  return {
    schemaVersion: 1,
    exportedAt: now.toISOString(),
    sanitized: true,
    data: sanitizedData,
  };
}
