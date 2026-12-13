import { describe, expect, it } from 'vitest';
import {
  appendWebrtcStatsSnapshot,
  createWebrtcStatsSeries,
  type AudioWebrtcStatsSnapshot,
} from '../src/audio-webrtc-stats.js';
import {
  buildSanitizedDiagnosticsExport,
  classifyReselectionTransition,
  concealmentChartPoints,
  hasAnyMeasuredPoint,
  jitterChartPoints,
  latencyChartPoints,
  latestAudioRawSample,
  lossRateChartPoints,
  receiveBitrateChartPoints,
  reselectionMarks,
  sendBitrateChartPoints,
  summarizeAudioTraffic,
  summarizeLatency,
  summarizeTransportNow,
  transportViewsAgree,
} from '../src/observability-presentation.js';

function snap(
  overrides: Partial<AudioWebrtcStatsSnapshot> = {},
): AudioWebrtcStatsSnapshot {
  return {
    sampleAt: 1_000,
    selectedPairId: 'pair-direct',
    transportPath: 'direct',
    localCandidateType: 'host',
    remoteCandidateType: 'srflx',
    localProtocol: 'udp',
    remoteProtocol: 'udp',
    roundTripTimeMs: 36,
    availableOutgoingBitrateBps: 500_000,
    audioBytesReceived: 10_000,
    audioBytesSent: 8_000,
    packetsReceived: 100,
    packetsLost: 0,
    jitterMs: 8,
    concealedSamples: 0,
    totalSamplesReceived: 48_000,
    jitterBufferDelay: 1.0,
    jitterBufferEmittedCount: 50,
    ...overrides,
  };
}

describe('observability-presentation 观测呈现与脱敏导出', () => {
  it('classifyReselectionTransition 正确识别 downgrade / upgrade / lateral', () => {
    expect(classifyReselectionTransition('direct', 'relay')).toBe('downgrade');
    expect(classifyReselectionTransition('unknown', 'relay')).toBe('downgrade');
    expect(classifyReselectionTransition('relay', 'direct')).toBe('upgrade');
    expect(classifyReselectionTransition('relay', 'unknown')).toBe('upgrade');
    expect(classifyReselectionTransition('direct', 'direct')).toBe('lateral');
    expect(classifyReselectionTransition('relay', 'relay')).toBe('lateral');
  });

  it('summarizeTransportNow / summarizeLatency / summarizeAudioTraffic 正确聚合且空序列返 null', () => {
    const empty = createWebrtcStatsSeries('sess-empty');
    expect(summarizeTransportNow(empty)).toBeNull();
    expect(summarizeLatency(empty)).toBeNull();
    expect(summarizeAudioTraffic(empty)).toBeNull();
    expect(latestAudioRawSample(empty)).toBeNull();

    let series = createWebrtcStatsSeries('sess-1');
    series = appendWebrtcStatsSnapshot(
      series,
      snap({
        sampleAt: 1_000,
        selectedPairId: 'pair-1',
        transportPath: 'direct',
        localProtocol: 'udp',
        remoteProtocol: 'udp',
        roundTripTimeMs: 30,
        audioBytesReceived: 10_000,
        audioBytesSent: 10_000,
      }),
    );
    series = appendWebrtcStatsSnapshot(
      series,
      snap({
        sampleAt: 2_000,
        selectedPairId: 'pair-2',
        transportPath: 'relay',
        localCandidateType: 'relay',
        localProtocol: 'tcp',
        remoteProtocol: 'udp',
        roundTripTimeMs: null, // 缺测，不得按 0 计入均值
        audioBytesReceived: 14_000, // +32000 bps
        audioBytesSent: 12_000, // +16000 bps
        packetsReceived: 145,
        packetsLost: 5,
        concealedSamples: 960,
        totalSamplesReceived: 96_000,
      }),
    );
    series = appendWebrtcStatsSnapshot(
      series,
      snap({
        sampleAt: 3_000,
        selectedPairId: 'pair-3',
        transportPath: 'direct',
        localCandidateType: 'srflx',
        localProtocol: 'udp',
        remoteProtocol: 'udp',
        roundTripTimeMs: 50,
        audioBytesReceived: 18_000, // +32000 bps
        audioBytesSent: 16_000, // +32000 bps
        packetsReceived: 195,
        packetsLost: 5,
        concealedSamples: 960,
        totalSamplesReceived: 144_000,
      }),
    );

    const transport = summarizeTransportNow(series)!;
    expect(transport).toMatchObject({
      transportPath: 'direct',
      localCandidateType: 'srflx',
      localProtocol: 'udp',
      remoteProtocol: 'udp',
      downgradedThisSession: true,
      upgradedThisSession: true,
      reselectionCount: 2,
    });

    const latency = summarizeLatency(series)!;
    expect(latency).toMatchObject({
      totalSampleCount: 3,
      measuredCount: 2,
      minMs: 30,
      maxMs: 50,
      avgMs: 40,
      lastMs: 50,
    });

    const traffic = summarizeAudioTraffic(series)!;
    expect(traffic).toMatchObject({
      totalSampleCount: 3,
      measuredReceiveCount: 2,
      measuredSendCount: 2,
      avgReceiveBps: 32_000,
      avgSendBps: 24_000,
      lastReceiveBps: 32_000,
      lastSendBps: 32_000,
    });

    const marks = reselectionMarks(series);
    expect(marks).toHaveLength(2);
    expect(marks[0]?.transition).toBe('downgrade');
    expect(marks[1]?.transition).toBe('upgrade');
  });

  it('折线点显式保留 null 空洞绝不补 0，且 hasAnyMeasuredPoint 精准判断有无实测值', () => {
    let series = createWebrtcStatsSeries('sess-gaps');
    series = appendWebrtcStatsSnapshot(
      series,
      snap({
        sampleAt: 1_000,
        roundTripTimeMs: null,
        jitterMs: null,
        packetsReceived: null,
        packetsLost: null,
        concealedSamples: null,
        totalSamplesReceived: null,
        audioBytesReceived: null,
        audioBytesSent: null,
      }),
    );

    expect(latencyChartPoints(series)).toEqual([{ at: 1_000, value: null }]);
    expect(lossRateChartPoints(series)).toEqual([{ at: 1_000, value: null }]);
    expect(jitterChartPoints(series)).toEqual([{ at: 1_000, value: null }]);
    expect(concealmentChartPoints(series)).toEqual([{ at: 1_000, value: null }]);
    expect(receiveBitrateChartPoints(series)).toEqual([{ at: 1_000, value: null }]);
    expect(sendBitrateChartPoints(series)).toEqual([{ at: 1_000, value: null }]);
    expect(hasAnyMeasuredPoint(latencyChartPoints(series))).toBe(false);

    series = appendWebrtcStatsSnapshot(
      series,
      snap({ sampleAt: 2_000, roundTripTimeMs: 44, jitterMs: 7 }),
    );
    expect(latencyChartPoints(series)).toEqual([
      { at: 1_000, value: null },
      { at: 2_000, value: 44 },
    ]);
    expect(hasAnyMeasuredPoint(latencyChartPoints(series))).toBe(true);
  });

  it('transportViewsAgree 在任一侧未知时返 null，双侧已知时精准比对', () => {
    expect(transportViewsAgree('direct', 'direct')).toBe(true);
    expect(transportViewsAgree('direct', 'relay')).toBe(false);
    expect(transportViewsAgree('unknown', 'direct')).toBeNull();
    expect(transportViewsAgree('direct', null)).toBeNull();
  });

  it('buildSanitizedDiagnosticsExport 递归剥离敏感键与 JWT/Bearer 串，零凭据泄露', () => {
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0MTIzNCJ9.signaturepart1234';
    const exported = buildSanitizedDiagnosticsExport(
      {
        roomCode: 'AB23',
        recoveryToken: 'should-be-removed',
        token: fakeJwt,
        nested: {
          jwt: fakeJwt,
          secret: 'top-secret',
          password: 'pw',
          authorization: `Bearer ${fakeJwt}`,
          rawStringWithJwt: fakeJwt,
          safeMetricRttMs: 42,
        },
        list: [{ credential: 'drop-me', candidateType: 'host' }],
      },
      new Date('2026-12-13T12:00:00.000Z'),
    );

    const serialized = JSON.stringify(exported);
    expect(exported.sanitized).toBe(true);
    expect(exported.exportedAt).toBe('2026-12-13T12:00:00.000Z');
    expect(serialized).not.toContain('should-be-removed');
    expect(serialized).not.toContain('top-secret');
    expect(serialized).not.toContain('drop-me');
    expect(serialized).not.toContain('eyJhbGci');
    expect(serialized).toContain('"safeMetricRttMs":42');
    expect(serialized).toContain('"candidateType":"host"');
  });
});
