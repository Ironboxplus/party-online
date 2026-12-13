import { describe, expect, it } from 'vitest';
import {
  appendWebrtcStatsSnapshot,
  assessAudioLinkHealth,
  classifyTransportPath,
  createWebrtcStatsSeries,
  diffAudioWebrtcStatsSnapshots,
  metric,
  nonNegativeDelta,
  summarizeTransportPathForElder,
  toAudioRawStatsSample,
  type AudioWebrtcStatsSnapshot,
} from '../src/audio-webrtc-stats.js';

function makeSnapshot(
  overrides: Partial<AudioWebrtcStatsSnapshot> = {},
): AudioWebrtcStatsSnapshot {
  return {
    sampleAt: 1_000,
    selectedPairId: 'pair-1',
    transportPath: 'direct',
    localCandidateType: 'host',
    remoteCandidateType: 'srflx',
    localProtocol: 'udp',
    remoteProtocol: 'udp',
    roundTripTimeMs: 42,
    availableOutgoingBitrateBps: 500_000,
    audioBytesReceived: 10_000,
    audioBytesSent: 8_000,
    packetsReceived: 100,
    packetsLost: 2,
    jitterMs: 8,
    concealedSamples: 100,
    totalSamplesReceived: 48_000,
    jitterBufferDelay: 1.0,
    jitterBufferEmittedCount: 50,
    ...overrides,
  };
}

describe('audio-webrtc-stats 归一化快照与纯函数差分', () => {
  it('classifyTransportPath 与 summarizeTransportPathForElder 正确分类直连/中转/连接中', () => {
    expect(classifyTransportPath('host', 'srflx')).toBe('direct');
    expect(classifyTransportPath('relay', 'host')).toBe('relay');
    expect(classifyTransportPath('host', 'relay')).toBe('relay');
    expect(classifyTransportPath(null, null)).toBe('unknown');

    expect(summarizeTransportPathForElder('direct')).toBe('直连');
    expect(summarizeTransportPathForElder('relay')).toBe('中转');
    expect(summarizeTransportPathForElder('unknown')).toBe('连接中');
  });

  it('缺失指标恒为 null 且 freshness 为 unavailable，绝不默认置 0', () => {
    const emptySnapshot = makeSnapshot({
      selectedPairId: null,
      transportPath: 'unknown',
      localCandidateType: null,
      remoteCandidateType: null,
      localProtocol: null,
      remoteProtocol: null,
      roundTripTimeMs: null,
      availableOutgoingBitrateBps: null,
      audioBytesReceived: null,
      audioBytesSent: null,
      packetsReceived: null,
      packetsLost: null,
      jitterMs: null,
      concealedSamples: null,
      totalSamplesReceived: null,
      jitterBufferDelay: null,
      jitterBufferEmittedCount: null,
    });
    const raw = toAudioRawStatsSample(emptySnapshot, null);
    expect(raw.elderSummary).toBe('连接中');
    expect(raw.roundTripTime).toEqual(metric(null, 'ms', 1_000));
    expect(raw.roundTripTime.value).toBeNull();
    expect(raw.roundTripTime.freshness).toBe('unavailable');
    expect(raw.packetLossRate.value).toBeNull();
    expect(raw.packetLossRate.freshness).toBe('unavailable');
    expect(raw.concealmentRatio.value).toBeNull();
    expect(raw.jitter.value).toBeNull();
    expect(raw.audioReceiveBitrate.value).toBeNull();
    expect(assessAudioLinkHealth(emptySnapshot, null)).toBe('unknown');
  });

  it('正确计算音频码率、窗口丢包率、音频补偿比例与抖动缓冲停留时间', () => {
    const prev = makeSnapshot({
      sampleAt: 1_000,
      audioBytesReceived: 10_000,
      audioBytesSent: 8_000,
      packetsReceived: 100,
      packetsLost: 2,
      concealedSamples: 100,
      totalSamplesReceived: 48_000,
      jitterBufferDelay: 1.0,
      jitterBufferEmittedCount: 50,
    });
    const next = makeSnapshot({
      sampleAt: 2_000,
      audioBytesReceived: 14_000, // +4000 bytes / 1s = 32000 bps
      audioBytesSent: 12_000, // +4000 bytes / 1s = 32000 bps
      packetsReceived: 145, // +45
      packetsLost: 7, // +5 -> loss = 5 / 50 = 0.10
      concealedSamples: 1_060, // +960
      totalSamplesReceived: 96_000, // +48000 -> concealmentRatio = 0.02
      jitterBufferDelay: 2.5, // +1.5s
      jitterBufferEmittedCount: 100, // +50 -> 30ms per emitted unit
    });

    const rates = diffAudioWebrtcStatsSnapshots(prev, next);
    expect(rates.intervalMs).toBe(1_000);
    expect(rates.audioReceiveBitrateBps).toBe(32_000);
    expect(rates.audioSendBitrateBps).toBe(32_000);
    expect(rates.packetLossRate).toBeCloseTo(0.1, 6);
    expect(rates.concealmentRatio).toBeCloseTo(0.02, 6);
    expect(rates.jitterBufferDelayMsPerSample).toBeCloseTo(30, 6);
    expect(rates.dtxSilentInterval).toBe(false);
    // 10% 丢包超过 5% 阈值 -> degraded
    expect(assessAudioLinkHealth(next, rates)).toBe('degraded');
  });

  it('计数回退（重连或 SSRC 切换）与乱序时间戳返回 null 而非负值或假 0', () => {
    expect(nonNegativeDelta(10, 50)).toBeNull();
    expect(nonNegativeDelta(null, 50)).toBeNull();
    expect(nonNegativeDelta(50, 50)).toBe(0);

    const prev = makeSnapshot({
      sampleAt: 5_000,
      audioBytesReceived: 50_000,
      packetsReceived: 500,
      packetsLost: 10,
      concealedSamples: 500,
      totalSamplesReceived: 200_000,
    });
    const resetAfterReconnect = makeSnapshot({
      sampleAt: 6_000,
      audioBytesReceived: 1_000,
      packetsReceived: 10,
      packetsLost: 0,
      concealedSamples: 0,
      totalSamplesReceived: 4_800,
    });
    const rates = diffAudioWebrtcStatsSnapshots(prev, resetAfterReconnect);
    expect(rates.audioReceiveBitrateBps).toBeNull();
    expect(rates.packetLossRate).toBeNull();
    expect(rates.concealmentRatio).toBeNull();
  });

  it('Opus DTX / 静音零字节间隔绝不误判为掉线或网络劣化', () => {
    const prev = makeSnapshot({
      sampleAt: 1_000,
      roundTripTimeMs: 35,
      jitterMs: 5,
      audioBytesReceived: 20_000,
      audioBytesSent: 15_000,
      packetsReceived: 200,
      packetsLost: 1,
      concealedSamples: 40,
      totalSamplesReceived: 96_000,
    });
    const silentNext = makeSnapshot({
      sampleAt: 2_000,
      roundTripTimeMs: 38,
      jitterMs: 5,
      // 静音期间未产生新音频字节或新音频包
      audioBytesReceived: 20_000,
      audioBytesSent: 15_000,
      packetsReceived: 200,
      packetsLost: 1,
      concealedSamples: 40,
      totalSamplesReceived: 96_000,
    });

    const rates = diffAudioWebrtcStatsSnapshots(prev, silentNext);
    expect(rates.dtxSilentInterval).toBe(true);
    expect(rates.packetLossRate).toBeNull();
    expect(rates.concealmentRatio).toBeNull();
    // 静音期不报 degraded
    expect(assessAudioLinkHealth(silentNext, rates)).toBe('unknown');
  });

  it('WebrtcStatsSeries 在 ICE 切换候选对时插入 ice-reselected 事件且保持连续差分', () => {
    let series = createWebrtcStatsSeries('lk-session-1');
    const s1 = makeSnapshot({
      sampleAt: 1_000,
      selectedPairId: 'pair-direct',
      transportPath: 'direct',
      audioBytesReceived: 10_000,
    });
    const s2 = makeSnapshot({
      sampleAt: 2_000,
      selectedPairId: 'pair-relay',
      transportPath: 'relay',
      localCandidateType: 'relay',
      audioBytesReceived: 12_000,
    });

    series = appendWebrtcStatsSnapshot(series, s1);
    series = appendWebrtcStatsSnapshot(series, s2);

    expect(series.entries).toHaveLength(3);
    expect(series.entries[1]).toEqual({
      kind: 'ice-reselected',
      at: 2_000,
      previousPairId: 'pair-direct',
      nextPairId: 'pair-relay',
      previousPath: 'direct',
      nextPath: 'relay',
    });
    const secondSample = series.entries[2];
    expect(secondSample?.kind).toBe('sample');
    if (secondSample?.kind === 'sample') {
      expect(secondSample.rates?.audioReceiveBitrateBps).toBe(16_000);
    }
  });
});
