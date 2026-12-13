import type { RTCStatsEntryLike, RTCStatsReportLike } from '@online/webrtc';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_METERS,
  STATS_SERIES_LIMIT,
  countSamples,
  debugStatsFrom,
  emptyStatsSeries,
  mergeStatsReports,
  metersFromSample,
  stepStatsSeries,
} from '../src/voice/voice-stats';

const report = (entries: RTCStatsEntryLike[]): RTCStatsReportLike => ({ values: () => entries.values() });

function linkReport(t: number, received: number, lost: number): RTCStatsReportLike {
  return report([
    { id: 'T1', type: 'transport', timestamp: t, selectedCandidatePairId: 'CP1' },
    { id: 'CP1', type: 'candidate-pair', timestamp: t, localCandidateId: 'L1', remoteCandidateId: 'R1', currentRoundTripTime: 0.05, nominated: true, state: 'succeeded' },
    { id: 'L1', type: 'local-candidate', timestamp: t, candidateType: 'host' },
    { id: 'R1', type: 'remote-candidate', timestamp: t, candidateType: 'srflx' },
    { id: 'IN1', type: 'inbound-rtp', kind: 'audio', timestamp: t, packetsReceived: received, packetsLost: lost, jitter: 0.012, bytesReceived: received * 100 },
  ]);
}

describe('语音链路统计', () => {
  it('合并多份报告时同 id 取首次出现（订阅端优先）', () => {
    const merged = mergeStatsReports([
      report([{ id: 'A', type: 'candidate-pair', timestamp: 1, from: 'remote' }]),
      report([
        { id: 'A', type: 'candidate-pair', timestamp: 2, from: 'local' },
        { id: 'B', type: 'outbound-rtp', timestamp: 2 },
      ]),
    ]);
    const all = [...merged.values()];
    expect(all.map((e) => e.id)).toEqual(['A', 'B']);
    expect(all[0]!.from).toBe('remote');
    // 可重复遍历（共享解析逻辑会多次读取 values()）
    expect([...merged.values()]).toHaveLength(2);
  });

  it('首个样本没有差分：丢包为 null 而不是 0；往返延迟与抖动来自真实字段', () => {
    const s1 = stepStatsSeries(emptyStatsSeries('k'), linkReport(1_000, 100, 0), 1_000);
    const m = metersFromSample(s1.sample);
    expect(m.rttMs).toBeCloseTo(50);
    expect(m.jitterMs).toBeCloseTo(12);
    expect(m.lossPct).toBeNull();
    expect(m.concealPct).toBeNull();
  });

  it('第二个样本按计数差分得到丢包百分比', () => {
    const s1 = stepStatsSeries(emptyStatsSeries('k'), linkReport(1_000, 100, 0), 1_000);
    const s2 = stepStatsSeries(s1.series, linkReport(2_000, 190, 10), 2_000);
    expect(metersFromSample(s2.sample).lossPct).toBeCloseTo(10);
    expect(countSamples(s2.series)).toBe(2);
    const dbg = debugStatsFrom(s2.snapshot, s2.sample);
    expect(dbg).toMatchObject({ packetsReceived: 190, audioBytesReceived: 19_000 });
    expect(dbg?.packetLossRate).toBeCloseTo(0.1);
  });

  it('时序只保留最近若干条，空样本返回全空指标', () => {
    let series = emptyStatsSeries('k');
    for (let i = 0; i < STATS_SERIES_LIMIT + 5; i++) series = stepStatsSeries(series, linkReport(i * 1_000, 100 + i, 0), i * 1_000).series;
    expect(series.entries.length).toBeLessThanOrEqual(STATS_SERIES_LIMIT);
    expect(metersFromSample(null)).toBe(EMPTY_METERS);
    expect(debugStatsFrom(null, null)).toBeNull();
  });
});
