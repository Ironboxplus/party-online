/**
 * 真实 RTCStatsReport → 界面诊断数据。解析、差分与单路健康评估全部复用 @online/webrtc；
 * 这里只负责「按流分序列」与「多路聚合」：
 *
 * - 每条音频 RTP 流（远端音轨的 inbound-rtp、本端麦克风的 outbound-rtp）按「音轨键 + SSRC」独立维护
 *   最近 STATS_SERIES_LIMIT 条样本的差分序列，增减音轨或 SSRC 变更都不会跨流做差；
 * - 本轮不再出现的流连同其序列一起丢弃；
 * - 聚合健康度取最差一路：丢包率 / 补偿比例 / 抖动 / 往返延迟取各路有效值的最大值，判读取 degraded > healthy > unknown；
 * - audioBytesReceived / packetsReceived 为活跃远端音轨累计值之和；
 * - 缺测恒为 null，绝不置 0。
 */
import {
  appendWebrtcStatsSnapshot,
  assessAudioLinkHealth,
  createWebrtcStatsSeries,
  extractAudioWebrtcStatsSnapshot,
  type AudioHealthReading,
  type AudioWebrtcStatsRates,
  type AudioWebrtcStatsSnapshot,
  type RTCStatsReportLike,
  type TransportPath,
  type WebrtcStatsSeries,
} from '@online/webrtc';

/** 每路保留的最近时序条数（约 30 秒），避免长局内存无限增长。 */
export const STATS_SERIES_LIMIT = 30;

/** 一份待采样的音轨统计报告。inbound = 远端音轨（订阅端），outbound = 本端麦克风（发布端）。 */
export interface TrackStatsReport {
  /** 音轨的稳定标识（LiveKit track sid 等）。 */
  readonly trackKey: string;
  readonly direction: 'inbound' | 'outbound';
  readonly report: RTCStatsReportLike;
}

interface StreamSample {
  readonly direction: TrackStatsReport['direction'];
  readonly snapshot: AudioWebrtcStatsSnapshot;
  readonly rates: AudioWebrtcStatsRates | null;
  readonly reading: AudioHealthReading;
}

/** 多路统计状态：每条流一条独立序列。 */
export interface VoiceStatsState {
  readonly streams: ReadonlyMap<string, WebrtcStatsSeries>;
  /** 已完成的聚合采样轮数（封顶 STATS_SERIES_LIMIT，与单路序列长度口径一致）。 */
  readonly sampleCount: number;
}

export const EMPTY_STATS_STATE: VoiceStatsState = { streams: new Map(), sampleCount: 0 };

/** 诊断面板四项指标（百分比字段已换算）。 */
export interface DiagnosticsMeters {
  readonly rttMs: number | null;
  readonly lossPct: number | null;
  readonly jitterMs: number | null;
  readonly concealPct: number | null;
}

export const EMPTY_METERS: DiagnosticsMeters = { rttMs: null, lossPct: null, jitterMs: null, concealPct: null };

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

/** 诊断面板 / 观测钩子读取的聚合视图。 */
export interface VoiceStatsView {
  readonly sampleCount: number;
  readonly streamCount: number;
  readonly meters: DiagnosticsMeters;
  readonly latest: DebugLatestStats | null;
  readonly reading: AudioHealthReading;
  readonly transportPath: TransportPath;
}

export const EMPTY_STATS_VIEW: VoiceStatsView = {
  sampleCount: 0,
  streamCount: 0,
  meters: EMPTY_METERS,
  latest: null,
  reading: 'unknown',
  transportPath: 'unknown',
};

export interface VoiceStatsStep {
  readonly state: VoiceStatsState;
  readonly view: VoiceStatsView;
}

/** 报告中某方向全部音频 RTP 流的 SSRC（缺 ssrc 字段的流以 null 表示，整份报告视为一路）。 */
function audioSsrcsOf(report: RTCStatsReportLike, direction: TrackStatsReport['direction']): (number | null)[] {
  const type = direction === 'inbound' ? 'inbound-rtp' : 'outbound-rtp';
  const out: (number | null)[] = [];
  for (const stat of report.values()) {
    if (stat.type !== type || (stat.kind ?? stat.mediaType) !== 'audio') continue;
    const ssrc = typeof stat.ssrc === 'number' ? stat.ssrc : null;
    if (!out.includes(ssrc)) out.push(ssrc);
  }
  return out;
}

const READING_RANK: Record<AudioHealthReading, number> = { unknown: 0, healthy: 1, degraded: 2 };

function maxOf(values: readonly (number | null)[]): number | null {
  let best: number | null = null;
  for (const v of values) if (v !== null && (best === null || v > best)) best = v;
  return best;
}

function sumOf(values: readonly (number | null)[]): number | null {
  let total: number | null = null;
  for (const v of values) if (v !== null) total = (total ?? 0) + v;
  return total;
}

function aggregate(samples: readonly StreamSample[], sampleCount: number): VoiceStatsView {
  if (samples.length === 0) return { ...EMPTY_STATS_VIEW, sampleCount };
  const inbound = samples.filter((s) => s.direction === 'inbound');
  const outbound = samples.filter((s) => s.direction === 'outbound');

  const rttMs = maxOf(samples.map((s) => s.snapshot.roundTripTimeMs));
  const packetLossRate = maxOf(inbound.map((s) => s.rates?.packetLossRate ?? null));
  const concealmentRatio = maxOf(inbound.map((s) => s.rates?.concealmentRatio ?? null));
  const jitterMs = maxOf(inbound.map((s) => s.snapshot.jitterMs));

  let reading: AudioHealthReading = 'unknown';
  for (const s of samples) if (READING_RANK[s.reading] > READING_RANK[reading]) reading = s.reading;

  // 选路优先取订阅端（接收链路），其次发布端
  const transportPath = [...inbound, ...outbound].map((s) => s.snapshot.transportPath).find((p) => p !== 'unknown') ?? 'unknown';

  return {
    sampleCount,
    streamCount: samples.length,
    meters: {
      rttMs,
      lossPct: packetLossRate === null ? null : packetLossRate * 100,
      jitterMs,
      concealPct: concealmentRatio === null ? null : concealmentRatio * 100,
    },
    latest: {
      roundTripTimeMs: rttMs,
      packetLossRate,
      jitterMs,
      concealmentRatio,
      audioBytesReceived: sumOf(inbound.map((s) => s.snapshot.audioBytesReceived)),
      audioBytesSent: sumOf(outbound.map((s) => s.snapshot.audioBytesSent)),
      packetsReceived: sumOf(inbound.map((s) => s.snapshot.packetsReceived)),
    },
    reading,
    transportPath,
  };
}

/**
 * 推进一轮采样：每份报告按 SSRC 拆成独立流，分别追加到各自的序列并与该流上一条样本差分。
 */
export function stepVoiceStats(state: VoiceStatsState, reports: readonly TrackStatsReport[], sampleAt: number): VoiceStatsStep {
  const streams = new Map<string, WebrtcStatsSeries>();
  const samples: StreamSample[] = [];
  for (const { trackKey, direction, report } of reports) {
    for (const ssrc of audioSsrcsOf(report, direction)) {
      const key = `${direction}:${trackKey}:${ssrc ?? '-'}`;
      if (streams.has(key)) continue;
      const snapshot = extractAudioWebrtcStatsSnapshot(report, sampleAt, ssrc === null ? undefined : { ssrc });
      const appended = appendWebrtcStatsSnapshot(state.streams.get(key) ?? createWebrtcStatsSeries(key), snapshot);
      const entries = appended.entries.slice(-STATS_SERIES_LIMIT);
      streams.set(key, { sessionKey: key, entries });
      const last = entries[entries.length - 1];
      const rates = last && last.kind === 'sample' ? last.rates : null;
      samples.push({ direction, snapshot, rates, reading: assessAudioLinkHealth(snapshot, rates) });
    }
  }
  const sampleCount = Math.min(STATS_SERIES_LIMIT, state.sampleCount + 1);
  return { state: { streams, sampleCount }, view: aggregate(samples, sampleCount) };
}
