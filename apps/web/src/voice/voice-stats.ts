/**
 * 真实 RTCStatsReport → 界面诊断数据。解析、差分与单路健康评估全部复用 @online/webrtc；
 * 这里只负责「按流分序列」与「多路聚合」：
 *
 * - 每条音频 RTP 流（远端音轨的 inbound-rtp、本端麦克风的 outbound-rtp）按「音轨键 + SSRC」独立维护
 *   最近 STATS_SERIES_LIMIT 条样本的差分序列，增减音轨或 SSRC 变更都不会跨流做差；
 * - 本轮不再出现的流连同其序列一起丢弃；
 * - 聚合健康度取最差一路：丢包率 / 补偿比例 / 抖动 / 往返延迟取各路有效值的最大值，判读取 degraded > healthy > unknown；
 * - audioBytesReceived / packetsReceived 为活跃远端音轨累计值之和；
 * - 每轮同时产出监控台所需的「本轮明细」：按流拆分的明细行、房间级趋势采样点与本轮新出现的 ICE 切路；
 * - 缺测恒为 null，绝不置 0。
 */
import {
  appendWebrtcStatsSnapshot,
  assessAudioLinkHealth,
  createWebrtcStatsSeries,
  extractAudioWebrtcStatsSnapshot,
  reselectionMarks,
  type AudioHealthReading,
  type AudioWebrtcStatsRates,
  type AudioWebrtcStatsSnapshot,
  type ReselectionMark,
  type RTCStatsReportLike,
  type TransportPath,
  type WebrtcStatsSeries,
  type WebrtcStatsSeriesEvent,
} from '@online/webrtc';

/** 每路保留的最近时序条数（1Hz 采样约 60 秒），避免长局内存无限增长。 */
export const STATS_SERIES_LIMIT = 60;

export type StreamDirection = 'inbound' | 'outbound';

/** 一份待采样的音轨统计报告。inbound = 远端音轨（订阅端），outbound = 本端麦克风（发布端）。 */
export interface TrackStatsReport {
  /** 音轨的稳定标识（LiveKit track sid 等）。 */
  readonly trackKey: string;
  readonly direction: StreamDirection;
  readonly report: RTCStatsReportLike;
  /** 音轨所属成员的 LiveKit identity（即平台 playerId）。 */
  readonly participantIdentity?: string;
  /** 成员中文昵称（由房间成员表映射）。 */
  readonly participantLabel?: string;
  /** 成员固定身份色。 */
  readonly participantColor?: string;
}

interface StreamSample {
  readonly direction: StreamDirection;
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

/** 监控台按流明细的一行（缺测字段恒为 null）。 */
export interface StreamDetail {
  readonly streamKey: string;
  readonly direction: StreamDirection;
  readonly participantIdentity: string | null;
  readonly label: string;
  readonly color: string | null;
  readonly ssrc: number | null;
  readonly transportPath: TransportPath;
  readonly localCandidateType: string | null;
  readonly remoteCandidateType: string | null;
  readonly localProtocol: string | null;
  readonly remoteProtocol: string | null;
  /** 下行为接收码率、上行为发送码率。 */
  readonly bitrateKbps: number | null;
  readonly rttMs: number | null;
  readonly lossPct: number | null;
  readonly jitterMs: number | null;
  readonly concealPct: number | null;
  readonly jitterBufferMs: number | null;
  readonly dtxSilent: boolean;
  readonly reading: AudioHealthReading;
  /** 下行为累计接收字节、上行为累计发送字节。 */
  readonly bytesTotal: number | null;
  /** 下行为累计收包数；发布端报告不提供发包计数时为 null。 */
  readonly packetsTotal: number | null;
}

/** 房间级趋势图的一次采样（与 VoiceStatsView 的聚合口径一致；码率为同方向各流之和）。 */
export interface DashboardHistoryRow {
  readonly rttMs: number | null;
  readonly lossPct: number | null;
  readonly jitterMs: number | null;
  readonly concealPct: number | null;
  readonly receiveKbps: number | null;
  readonly sendKbps: number | null;
}

/** 一轮采样为监控台产出的全部增量。 */
export interface DashboardRound {
  readonly at: number;
  readonly row: DashboardHistoryRow;
  readonly streams: readonly StreamDetail[];
  /** 选路代表序列：优先订阅端（接收链路）已判明路径的流，其次发布端；无流时为 null。 */
  readonly primarySeries: WebrtcStatsSeries | null;
  /** 本轮新出现的 ICE 候选对重选（同一连接上多条流共用候选对，已按切换前后候选对去重）。 */
  readonly reselections: readonly ReselectionMark[];
}

export interface VoiceStatsStep {
  readonly state: VoiceStatsState;
  readonly view: VoiceStatsView;
  readonly round: DashboardRound;
}

/** 报告中某方向全部音频 RTP 流的 SSRC（缺 ssrc 字段的流以 null 表示，整份报告视为一路）。 */
function audioSsrcsOf(report: RTCStatsReportLike, direction: StreamDirection): (number | null)[] {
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

const toPct = (ratio: number | null): number | null => (ratio === null ? null : ratio * 100);
const toKbps = (bps: number | null): number | null => (bps === null ? null : bps / 1_000);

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
      lossPct: toPct(packetLossRate),
      jitterMs,
      concealPct: toPct(concealmentRatio),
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

function historyRowOf(view: VoiceStatsView, samples: readonly StreamSample[]): DashboardHistoryRow {
  return {
    ...view.meters,
    receiveKbps: toKbps(sumOf(samples.filter((s) => s.direction === 'inbound').map((s) => s.rates?.audioReceiveBitrateBps ?? null))),
    sendKbps: toKbps(sumOf(samples.filter((s) => s.direction === 'outbound').map((s) => s.rates?.audioSendBitrateBps ?? null))),
  };
}

function streamDetailOf(
  streamKey: string,
  input: TrackStatsReport,
  ssrc: number | null,
  sample: StreamSample,
): StreamDetail {
  const { snapshot, rates, direction } = sample;
  const inbound = direction === 'inbound';
  return {
    streamKey,
    direction,
    participantIdentity: input.participantIdentity ?? null,
    label: input.participantLabel ?? (inbound ? '未识别成员' : '我的麦克风'),
    color: input.participantColor ?? null,
    ssrc,
    transportPath: snapshot.transportPath,
    localCandidateType: snapshot.localCandidateType,
    remoteCandidateType: snapshot.remoteCandidateType,
    localProtocol: snapshot.localProtocol,
    remoteProtocol: snapshot.remoteProtocol,
    bitrateKbps: toKbps(inbound ? (rates?.audioReceiveBitrateBps ?? null) : (rates?.audioSendBitrateBps ?? null)),
    rttMs: snapshot.roundTripTimeMs,
    lossPct: inbound ? toPct(rates?.packetLossRate ?? null) : null,
    jitterMs: inbound ? snapshot.jitterMs : null,
    concealPct: inbound ? toPct(rates?.concealmentRatio ?? null) : null,
    jitterBufferMs: inbound ? (rates?.jitterBufferDelayMsPerSample ?? null) : null,
    dtxSilent: rates?.dtxSilentInterval ?? false,
    reading: sample.reading,
    bytesTotal: inbound ? snapshot.audioBytesReceived : snapshot.audioBytesSent,
    packetsTotal: inbound ? snapshot.packetsReceived : null,
  };
}

type IceReselectedEntry = Extract<WebrtcStatsSeriesEvent, { kind: 'ice-reselected' }>;

/** 本轮刚追加的候选对重选（序列末尾为「重选事件 + 本轮样本」）。 */
function freshReselection(series: WebrtcStatsSeries, sampleAt: number): IceReselectedEntry | null {
  const event = series.entries[series.entries.length - 2];
  return event && event.kind === 'ice-reselected' && event.at === sampleAt ? event : null;
}

/**
 * 推进一轮采样：每份报告按 SSRC 拆成独立流，分别追加到各自的序列并与该流上一条样本差分。
 */
export function stepVoiceStats(state: VoiceStatsState, reports: readonly TrackStatsReport[], sampleAt: number): VoiceStatsStep {
  const streams = new Map<string, WebrtcStatsSeries>();
  const samples: StreamSample[] = [];
  const details: StreamDetail[] = [];
  const reselections = new Map<string, ReselectionMark>();
  const ordered: { direction: StreamDirection; series: WebrtcStatsSeries; known: boolean }[] = [];

  for (const input of reports) {
    const { trackKey, direction, report } = input;
    for (const ssrc of audioSsrcsOf(report, direction)) {
      const key = `${direction}:${trackKey}:${ssrc ?? '-'}`;
      if (streams.has(key)) continue;
      const snapshot = extractAudioWebrtcStatsSnapshot(report, sampleAt, ssrc === null ? undefined : { ssrc });
      const appended = appendWebrtcStatsSnapshot(state.streams.get(key) ?? createWebrtcStatsSeries(key), snapshot);
      const series: WebrtcStatsSeries = { sessionKey: key, entries: appended.entries.slice(-STATS_SERIES_LIMIT) };
      streams.set(key, series);
      const last = series.entries[series.entries.length - 1];
      const rates = last && last.kind === 'sample' ? last.rates : null;
      const sample: StreamSample = { direction, snapshot, rates, reading: assessAudioLinkHealth(snapshot, rates) };
      samples.push(sample);
      details.push(streamDetailOf(key, input, ssrc, sample));

      ordered.push({ direction, series, known: snapshot.transportPath !== 'unknown' });

      const fresh = freshReselection(appended, sampleAt);
      if (fresh) {
        const dedupe = `${fresh.previousPairId ?? '-'}>${fresh.nextPairId ?? '-'}`;
        const mark = reselectionMarks({ sessionKey: key, entries: [fresh] })[0];
        if (mark && !reselections.has(dedupe)) reselections.set(dedupe, mark);
      }
    }
  }

  const sampleCount = Math.min(STATS_SERIES_LIMIT, state.sampleCount + 1);
  const view = aggregate(samples, sampleCount);
  // 与 aggregate 的选路口径一致：订阅端已判明路径 > 发布端已判明路径 > 任一流
  const primary =
    ordered.find((o) => o.direction === 'inbound' && o.known) ??
    ordered.find((o) => o.direction === 'outbound' && o.known) ??
    ordered.find((o) => o.direction === 'inbound') ??
    ordered[0];
  return {
    state: { streams, sampleCount },
    view,
    round: {
      at: sampleAt,
      row: historyRowOf(view, samples),
      streams: details,
      primarySeries: primary?.series ?? null,
      reselections: [...reselections.values()],
    },
  };
}

