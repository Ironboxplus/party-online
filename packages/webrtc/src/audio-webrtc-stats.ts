/**
 * 复用并扩展自 homeassitant: apps/dashboard/src/domain/camera/webrtc-stats.ts
 *
 * 完整保留原模块核心原则与函数：
 * 1. findSelectedCandidatePair（严格遵循 transport.selectedCandidatePairId -> nominated && succeeded，绝不读 Firefox 非标准 selected）
 * 2. classifyTransportPath / summarizeTransportPathForElder（直连 / 中转 / 连接中）
 * 3. nonNegativeDelta（计数缺失或回退恒返 null，绝不制造假 0）
 * 4. metric（缺测恒为 value: null, freshness: 'unavailable'，绝不默认置 0）
 * 5. WebrtcStatsSeries（按会话键串联时序并标记 ice-reselected 事件）
 *
 * 音频扩展：
 * - 提取音频 inbound-rtp / outbound-rtp（支持可选 ssrc / trackIdentifier / reportId 选择器）；
 * - 计算窗口丢包率 packetLossRate、抖动 jitterMs、声音补偿比例 concealmentRatio、
 *   每样本抖动缓冲停留时间 jitterBufferDelayMsPerSample、收发音频码率；
 * - 显式区分 Opus DTX / 静音零字节间隔，绝不将静音误判为掉线或网络劣化。
 */

import type { RTCStatsEntryLike, RTCStatsReportLike } from './types.js';

export type TransportPath = 'direct' | 'relay' | 'unknown';

type CandidateLike = RTCStatsEntryLike & {
  readonly candidateType?: string;
  readonly protocol?: string;
};

type CandidatePairLike = RTCStatsEntryLike & {
  readonly localCandidateId?: string;
  readonly remoteCandidateId?: string;
};

export type SelectedCandidatePair = {
  readonly pair: CandidatePairLike;
  readonly local: CandidateLike | null;
  readonly remote: CandidateLike | null;
};

/**
 * 按 W3C 标准优先级查找当前生效的 ICE 候选对：
 * 1. transport.selectedCandidatePairId
 * 2. nominated === true && state === 'succeeded'
 * 绝不读取 Firefox 非标准 candidate-pair.selected。
 */
export function findSelectedCandidatePair(
  report: RTCStatsReportLike,
): SelectedCandidatePair | null {
  const entries = [...report.values()];
  const byId = new Map<string, RTCStatsEntryLike>();
  for (const stat of entries) {
    byId.set(stat.id, stat);
  }

  const transport = entries.find((stat) => stat.type === 'transport') as
    | (RTCStatsEntryLike & { selectedCandidatePairId?: string })
    | undefined;

  const selected =
    (transport?.selectedCandidatePairId
      ? byId.get(transport.selectedCandidatePairId)
      : undefined) ??
    entries.find(
      (stat) =>
        stat.type === 'candidate-pair' &&
        (stat as { nominated?: boolean }).nominated === true &&
        (stat as { state?: string }).state === 'succeeded',
    );

  if (!selected) return null;

  const pair = selected as CandidatePairLike;
  const local = (
    pair.localCandidateId ? byId.get(pair.localCandidateId) : undefined
  ) as CandidateLike | undefined;
  const remote = (
    pair.remoteCandidateId ? byId.get(pair.remoteCandidateId) : undefined
  ) as CandidateLike | undefined;

  return { pair, local: local ?? null, remote: remote ?? null };
}

/**
 * 只要本地或远端任一候选类型为 relay，即判为中继；双端均缺失时返 unknown。
 */
export function classifyTransportPath(
  localCandidateType: string | null,
  remoteCandidateType: string | null,
): TransportPath {
  if (localCandidateType === null && remoteCandidateType === null) return 'unknown';
  return localCandidateType === 'relay' || remoteCandidateType === 'relay'
    ? 'relay'
    : 'direct';
}

export type ElderConnectionKind = '直连' | '中转' | '连接中';

export function summarizeTransportPathForElder(
  path: TransportPath,
): ElderConnectionKind {
  switch (path) {
    case 'direct':
      return '直连';
    case 'relay':
      return '中转';
    case 'unknown':
      return '连接中';
  }
}

export interface AudioStatsSelector {
  readonly reportId?: string;
  readonly ssrc?: number;
  readonly trackIdentifier?: string;
}

function findAudioReport(
  report: RTCStatsReportLike,
  type: 'inbound-rtp' | 'outbound-rtp' | 'remote-inbound-rtp',
  selector?: AudioStatsSelector,
): RTCStatsEntryLike | null {
  for (const stat of report.values()) {
    if (stat.type !== type) continue;
    const kind = stat.kind ?? stat.mediaType;
    if (kind !== 'audio') continue;
    if (selector?.reportId !== undefined && stat.id !== selector.reportId) continue;
    if (selector?.ssrc !== undefined && stat.ssrc !== selector.ssrc) continue;
    if (
      selector?.trackIdentifier !== undefined &&
      stat.trackIdentifier !== selector.trackIdentifier
    ) {
      continue;
    }
    return stat;
  }
  return null;
}

function readNumber(stat: RTCStatsEntryLike | null, field: string): number | null {
  if (stat === null) return null;
  const value = stat[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * 归一化单次音频 WebRTC 统计快照。
 * 所有数值字段均为 `number | null`，绝不以 `0` 替代缺失值。
 */
export type AudioWebrtcStatsSnapshot = {
  readonly sampleAt: number;
  readonly selectedPairId: string | null;
  readonly transportPath: TransportPath;
  readonly localCandidateType: string | null;
  readonly remoteCandidateType: string | null;
  readonly localProtocol: string | null;
  readonly remoteProtocol: string | null;
  /** ms，来自 candidate-pair.currentRoundTripTime（或双工音频 remote-inbound-rtp.roundTripTime）。 */
  readonly roundTripTimeMs: number | null;
  /** bps，来自 candidate-pair.availableOutgoingBitrate（参考值，合法缺失时为 null）。 */
  readonly availableOutgoingBitrateBps: number | null;
  /** 累计字节数：inbound-rtp (audio).bytesReceived */
  readonly audioBytesReceived: number | null;
  /** 累计字节数：outbound-rtp (audio).bytesSent */
  readonly audioBytesSent: number | null;
  /** 累计收包数：inbound-rtp (audio).packetsReceived */
  readonly packetsReceived: number | null;
  /** 累计丢包数：inbound-rtp (audio).packetsLost */
  readonly packetsLost: number | null;
  /** ms，瞬时抖动：inbound-rtp (audio).jitter * 1000 */
  readonly jitterMs: number | null;
  /** 累计补偿样本数：inbound-rtp (audio).concealedSamples */
  readonly concealedSamples: number | null;
  /** 累计接收样本总数：inbound-rtp (audio).totalSamplesReceived */
  readonly totalSamplesReceived: number | null;
  /** 累计秒数：inbound-rtp (audio).jitterBufferDelay */
  readonly jitterBufferDelay: number | null;
  /** 累计输出样本数：inbound-rtp (audio).jitterBufferEmittedCount */
  readonly jitterBufferEmittedCount: number | null;
};

/**
 * 从真实浏览器 RTCStatsReport 一次性提取音频归一化快照。
 */
export function extractAudioWebrtcStatsSnapshot(
  report: RTCStatsReportLike,
  sampleAt: number,
  selector?: AudioStatsSelector,
): AudioWebrtcStatsSnapshot {
  const selected = findSelectedCandidatePair(report);
  const localCandidateType = selected?.local?.candidateType ?? null;
  const remoteCandidateType = selected?.remote?.candidateType ?? null;
  const localProtocol =
    typeof selected?.local?.protocol === 'string' &&
    selected.local.protocol.trim().length > 0
      ? selected.local.protocol.trim().toLowerCase()
      : null;
  const remoteProtocol =
    typeof selected?.remote?.protocol === 'string' &&
    selected.remote.protocol.trim().length > 0
      ? selected.remote.protocol.trim().toLowerCase()
      : null;
  const pairStat = selected?.pair ?? null;

  const inboundAudio = findAudioReport(report, 'inbound-rtp', selector);
  const outboundAudio = findAudioReport(report, 'outbound-rtp', selector);
  const remoteInboundAudio = findAudioReport(report, 'remote-inbound-rtp', selector);

  const pairRttSec = readNumber(pairStat, 'currentRoundTripTime');
  const remoteRttSec = readNumber(remoteInboundAudio, 'roundTripTime');
  const effectiveRttSec = pairRttSec ?? remoteRttSec;
  const roundTripTimeMs = effectiveRttSec !== null ? effectiveRttSec * 1_000 : null;

  const jitterSec = readNumber(inboundAudio, 'jitter');
  const jitterMs = jitterSec !== null ? jitterSec * 1_000 : null;

  return {
    sampleAt,
    selectedPairId: pairStat?.id ?? null,
    transportPath: classifyTransportPath(localCandidateType, remoteCandidateType),
    localCandidateType,
    remoteCandidateType,
    localProtocol,
    remoteProtocol,
    roundTripTimeMs,
    availableOutgoingBitrateBps: readNumber(pairStat, 'availableOutgoingBitrate'),
    audioBytesReceived: readNumber(inboundAudio, 'bytesReceived'),
    audioBytesSent: readNumber(outboundAudio, 'bytesSent'),
    packetsReceived: readNumber(inboundAudio, 'packetsReceived'),
    packetsLost: readNumber(inboundAudio, 'packetsLost'),
    jitterMs,
    concealedSamples: readNumber(inboundAudio, 'concealedSamples'),
    totalSamplesReceived: readNumber(inboundAudio, 'totalSamplesReceived'),
    jitterBufferDelay: readNumber(inboundAudio, 'jitterBufferDelay'),
    jitterBufferEmittedCount: readNumber(inboundAudio, 'jitterBufferEmittedCount'),
  };
}

/**
 * 累计计数差分保护：任一侧缺失，或计数回退（重连/切换 SSRC/乱序包修正）时返回 null。
 */
export function nonNegativeDelta(
  current: number | null,
  previous: number | null,
): number | null {
  if (current === null || previous === null) return null;
  const delta = current - previous;
  return delta >= 0 ? delta : null;
}

export type AudioWebrtcStatsRates = {
  readonly sampleAt: number;
  readonly intervalMs: number | null;
  readonly audioReceiveBitrateBps: number | null;
  readonly audioSendBitrateBps: number | null;
  readonly packetsLostDelta: number | null;
  readonly packetsReceivedDelta: number | null;
  /** 窗口丢包率 [0, 1]；无有效包活动或计数异常时恒为 null。 */
  readonly packetLossRate: number | null;
  /** 音频丢包隐藏/补偿比例 [0, 1]；totalSamplesReceived 增量为 0 时恒为 null。 */
  readonly concealmentRatio: number | null;
  /** 每样本平均抖动缓冲停留时间（ms）；jitterBufferEmittedCount 增量为 0 时恒为 null。 */
  readonly jitterBufferDelayMsPerSample: number | null;
  /**
   * 标记当前窗口是否处于 Opus DTX / 静音零字节间隔：
   * 当采样间隔有效且已知收发计数平稳未递增（增量为 0 且未发生计数回退）时为 true，
   * 下游据此避免将安静未说话误判为语音掉线。
   */
  readonly dtxSilentInterval: boolean;
};

/**
 * 将两条相邻音频统计快照差分为窗口速率与质量比率。
 */
export function diffAudioWebrtcStatsSnapshots(
  previous: AudioWebrtcStatsSnapshot,
  current: AudioWebrtcStatsSnapshot,
): AudioWebrtcStatsRates {
  const intervalMs =
    current.sampleAt > previous.sampleAt
      ? current.sampleAt - previous.sampleAt
      : null;

  const bitrateBps = (deltaBytes: number | null): number | null => {
    if (deltaBytes === null || intervalMs === null || intervalMs === 0) return null;
    return (deltaBytes * 8 * 1_000) / intervalMs;
  };

  const receivedBytesDelta = nonNegativeDelta(
    current.audioBytesReceived,
    previous.audioBytesReceived,
  );
  const sentBytesDelta = nonNegativeDelta(
    current.audioBytesSent,
    previous.audioBytesSent,
  );

  const packetsReceivedDelta = nonNegativeDelta(
    current.packetsReceived,
    previous.packetsReceived,
  );
  const packetsLostDelta = nonNegativeDelta(
    current.packetsLost,
    previous.packetsLost,
  );

  let packetLossRate: number | null = null;
  if (packetsReceivedDelta !== null && packetsLostDelta !== null) {
    const totalPackets = packetsReceivedDelta + packetsLostDelta;
    if (totalPackets > 0) {
      packetLossRate = packetsLostDelta / totalPackets;
    }
  }

  const concealedDelta = nonNegativeDelta(
    current.concealedSamples,
    previous.concealedSamples,
  );
  const totalSamplesDelta = nonNegativeDelta(
    current.totalSamplesReceived,
    previous.totalSamplesReceived,
  );
  const concealmentRatio =
    concealedDelta !== null && totalSamplesDelta !== null && totalSamplesDelta > 0
      ? Math.min(1, concealedDelta / totalSamplesDelta)
      : null;

  const delayDelta = nonNegativeDelta(
    current.jitterBufferDelay,
    previous.jitterBufferDelay,
  );
  const emittedDelta = nonNegativeDelta(
    current.jitterBufferEmittedCount,
    previous.jitterBufferEmittedCount,
  );
  const jitterBufferDelayMsPerSample =
    delayDelta !== null && emittedDelta !== null && emittedDelta > 0
      ? (delayDelta / emittedDelta) * 1_000
      : null;

  const hasMeasuredTrafficDelta =
    receivedBytesDelta !== null ||
    sentBytesDelta !== null ||
    packetsReceivedDelta !== null;

  const noMediaActivity =
    (receivedBytesDelta === null || receivedBytesDelta === 0) &&
    (sentBytesDelta === null || sentBytesDelta === 0) &&
    (packetsReceivedDelta === null || packetsReceivedDelta === 0) &&
    (packetsLostDelta === null || packetsLostDelta === 0);

  const dtxSilentInterval =
    intervalMs !== null &&
    intervalMs > 0 &&
    hasMeasuredTrafficDelta &&
    noMediaActivity;

  return {
    sampleAt: current.sampleAt,
    intervalMs,
    audioReceiveBitrateBps: bitrateBps(receivedBytesDelta),
    audioSendBitrateBps: bitrateBps(sentBytesDelta),
    packetsLostDelta,
    packetsReceivedDelta,
    packetLossRate,
    concealmentRatio,
    jitterBufferDelayMsPerSample,
    dtxSilentInterval,
  };
}

export type WebrtcMetricUnit = 'bps' | 'ms' | 'ratio' | 'count' | 'pkt/s';

export type WebrtcMetric = {
  readonly value: number | null;
  readonly unit: WebrtcMetricUnit;
  readonly sampleAt: number;
  readonly freshness: 'measured' | 'unavailable';
};

/**
 * 统一构造带单位与新鲜度标记的指标；缺测恒为 null + 'unavailable'，绝不默认置 0。
 */
export function metric(
  value: number | null,
  unit: WebrtcMetricUnit,
  sampleAt: number,
): WebrtcMetric {
  return {
    value,
    unit,
    sampleAt,
    freshness: value === null ? 'unavailable' : 'measured',
  };
}

export type AudioWebrtcRawStatsSample = {
  readonly sampleAt: number;
  readonly transportPath: TransportPath;
  readonly elderSummary: ElderConnectionKind;
  readonly localCandidateType: string | null;
  readonly remoteCandidateType: string | null;
  readonly localProtocol: string | null;
  readonly remoteProtocol: string | null;
  readonly roundTripTime: WebrtcMetric;
  readonly availableOutgoingBitrate: WebrtcMetric;
  readonly audioReceiveBitrate: WebrtcMetric;
  readonly audioSendBitrate: WebrtcMetric;
  readonly packetsLost: WebrtcMetric;
  readonly packetsReceived: WebrtcMetric;
  readonly packetLossRate: WebrtcMetric;
  readonly jitter: WebrtcMetric;
  readonly concealedSamples: WebrtcMetric;
  readonly totalSamplesReceived: WebrtcMetric;
  readonly concealmentRatio: WebrtcMetric;
  readonly jitterBufferDelayPerSample: WebrtcMetric;
  readonly dtxSilentInterval: boolean;
};

export function toAudioRawStatsSample(
  snapshot: AudioWebrtcStatsSnapshot,
  rates: AudioWebrtcStatsRates | null,
): AudioWebrtcRawStatsSample {
  return {
    sampleAt: snapshot.sampleAt,
    transportPath: snapshot.transportPath,
    elderSummary: summarizeTransportPathForElder(snapshot.transportPath),
    localCandidateType: snapshot.localCandidateType,
    remoteCandidateType: snapshot.remoteCandidateType,
    localProtocol: snapshot.localProtocol,
    remoteProtocol: snapshot.remoteProtocol,
    roundTripTime: metric(snapshot.roundTripTimeMs, 'ms', snapshot.sampleAt),
    availableOutgoingBitrate: metric(
      snapshot.availableOutgoingBitrateBps,
      'bps',
      snapshot.sampleAt,
    ),
    audioReceiveBitrate: metric(
      rates?.audioReceiveBitrateBps ?? null,
      'bps',
      snapshot.sampleAt,
    ),
    audioSendBitrate: metric(
      rates?.audioSendBitrateBps ?? null,
      'bps',
      snapshot.sampleAt,
    ),
    packetsLost: metric(snapshot.packetsLost, 'count', snapshot.sampleAt),
    packetsReceived: metric(snapshot.packetsReceived, 'count', snapshot.sampleAt),
    packetLossRate: metric(
      rates?.packetLossRate ?? null,
      'ratio',
      snapshot.sampleAt,
    ),
    jitter: metric(snapshot.jitterMs, 'ms', snapshot.sampleAt),
    concealedSamples: metric(
      snapshot.concealedSamples,
      'count',
      snapshot.sampleAt,
    ),
    totalSamplesReceived: metric(
      snapshot.totalSamplesReceived,
      'count',
      snapshot.sampleAt,
    ),
    concealmentRatio: metric(
      rates?.concealmentRatio ?? null,
      'ratio',
      snapshot.sampleAt,
    ),
    jitterBufferDelayPerSample: metric(
      rates?.jitterBufferDelayMsPerSample ?? null,
      'ms',
      snapshot.sampleAt,
    ),
    dtxSilentInterval: rates?.dtxSilentInterval ?? false,
  };
}

export type AudioHealthReading = 'unknown' | 'healthy' | 'degraded';

export interface AudioHealthThresholds {
  readonly maxHealthyRttMs: number;
  readonly maxHealthyPacketLossRate: number;
  readonly maxHealthyJitterMs: number;
  readonly maxHealthyConcealmentRatio: number;
}

export const DEFAULT_AUDIO_HEALTH_THRESHOLDS: AudioHealthThresholds = {
  maxHealthyRttMs: 300,
  maxHealthyPacketLossRate: 0.05,
  maxHealthyJitterMs: 60,
  maxHealthyConcealmentRatio: 0.08,
};

/**
 * 基于已归一化快照与窗口速率评估单次采样健康度。
 * - DTX 静音零字节窗口绝不误判为 degraded；
 * - 所有质量指标均缺测时返回 'unknown'。
 */
export function assessAudioLinkHealth(
  snapshot: AudioWebrtcStatsSnapshot,
  rates: AudioWebrtcStatsRates | null,
  thresholds: AudioHealthThresholds = DEFAULT_AUDIO_HEALTH_THRESHOLDS,
): AudioHealthReading {
  if (rates?.dtxSilentInterval) {
    // 静音/DTX 期没有媒体包，若 RTT 明确超标才按传输层预警，否则绝不误判掉线
    if (
      snapshot.roundTripTimeMs !== null &&
      snapshot.roundTripTimeMs > thresholds.maxHealthyRttMs
    ) {
      return 'degraded';
    }
    return 'unknown';
  }

  const rtt = snapshot.roundTripTimeMs;
  const loss = rates?.packetLossRate ?? null;
  const jitter = snapshot.jitterMs;
  const concealment = rates?.concealmentRatio ?? null;

  if (rtt === null && loss === null && jitter === null && concealment === null) {
    return 'unknown';
  }

  if (
    (rtt !== null && rtt > thresholds.maxHealthyRttMs) ||
    (loss !== null && loss > thresholds.maxHealthyPacketLossRate) ||
    (jitter !== null && jitter > thresholds.maxHealthyJitterMs) ||
    (concealment !== null && concealment > thresholds.maxHealthyConcealmentRatio)
  ) {
    return 'degraded';
  }

  return 'healthy';
}

// ============================================================
// 时序系列管理（按 sessionKey 串联，保留 ice-reselected 事件）
// ============================================================

export type WebrtcStatsSeriesEvent =
  | {
      readonly kind: 'sample';
      readonly snapshot: AudioWebrtcStatsSnapshot;
      readonly rates: AudioWebrtcStatsRates | null;
    }
  | {
      readonly kind: 'ice-reselected';
      readonly at: number;
      readonly previousPairId: string | null;
      readonly nextPairId: string | null;
      readonly previousPath: TransportPath;
      readonly nextPath: TransportPath;
    };

export type WebrtcStatsSeries = {
  readonly sessionKey: string;
  readonly entries: readonly WebrtcStatsSeriesEvent[];
};

export function createWebrtcStatsSeries(sessionKey: string): WebrtcStatsSeries {
  return { sessionKey, entries: [] };
}

function lastSample(
  entries: readonly WebrtcStatsSeriesEvent[],
): Extract<WebrtcStatsSeriesEvent, { kind: 'sample' }> | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry && entry.kind === 'sample') return entry;
  }
  return null;
}

export function appendWebrtcStatsSnapshot(
  series: WebrtcStatsSeries,
  snapshot: AudioWebrtcStatsSnapshot,
): WebrtcStatsSeries {
  const previous = lastSample(series.entries);
  const rates = previous
    ? diffAudioWebrtcStatsSnapshots(previous.snapshot, snapshot)
    : null;

  const entries = [...series.entries];
  if (previous && previous.snapshot.selectedPairId !== snapshot.selectedPairId) {
    entries.push({
      kind: 'ice-reselected',
      at: snapshot.sampleAt,
      previousPairId: previous.snapshot.selectedPairId,
      nextPairId: snapshot.selectedPairId,
      previousPath: previous.snapshot.transportPath,
      nextPath: snapshot.transportPath,
    });
  }
  entries.push({ kind: 'sample', snapshot, rates });
  return { sessionKey: series.sessionKey, entries };
}

export function appendWebrtcStatsSample(
  series: WebrtcStatsSeries,
  report: RTCStatsReportLike,
  sampleAt: number,
  selector?: AudioStatsSelector,
): WebrtcStatsSeries {
  return appendWebrtcStatsSnapshot(
    series,
    extractAudioWebrtcStatsSnapshot(report, sampleAt, selector),
  );
}
