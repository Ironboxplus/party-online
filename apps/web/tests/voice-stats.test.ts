import type { RTCStatsEntryLike, RTCStatsReportLike } from '@online/webrtc';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_STATS_STATE,
  STATS_SERIES_LIMIT,
  stepVoiceStats,
  type TrackStatsReport,
  type VoiceStatsState,
} from '../src/voice/voice-stats';

const report = (entries: RTCStatsEntryLike[]): RTCStatsReportLike => ({ values: () => entries.values() });

interface InboundSpec {
  readonly ssrc: number;
  readonly received: number;
  readonly lost: number;
  readonly jitter?: number;
  readonly concealed?: number;
  readonly samples?: number;
}

/** 订阅端报告：传输层 + 选中候选对 + 若干条 inbound-rtp 音频流。 */
function subscriberReport(t: number, streams: readonly InboundSpec[], rttSec = 0.05): RTCStatsReportLike {
  return report([
    { id: 'T1', type: 'transport', timestamp: t, selectedCandidatePairId: 'CP1' },
    { id: 'CP1', type: 'candidate-pair', timestamp: t, localCandidateId: 'L1', remoteCandidateId: 'R1', currentRoundTripTime: rttSec, nominated: true, state: 'succeeded' },
    { id: 'L1', type: 'local-candidate', timestamp: t, candidateType: 'host' },
    { id: 'R1', type: 'remote-candidate', timestamp: t, candidateType: 'srflx' },
    ...streams.map(
      (s): RTCStatsEntryLike => ({
        id: `IN-${s.ssrc}`,
        type: 'inbound-rtp',
        kind: 'audio',
        timestamp: t,
        ssrc: s.ssrc,
        packetsReceived: s.received,
        packetsLost: s.lost,
        jitter: s.jitter ?? 0.012,
        bytesReceived: s.received * 100,
        ...(s.concealed !== undefined ? { concealedSamples: s.concealed, totalSamplesReceived: s.samples } : {}),
      }),
    ),
  ]);
}

const inbound = (trackKey: string, t: number, spec: InboundSpec): TrackStatsReport => ({
  trackKey,
  direction: 'inbound',
  report: subscriberReport(t, [spec]),
});

function run(rounds: readonly (readonly TrackStatsReport[])[], start: VoiceStatsState = EMPTY_STATS_STATE) {
  let state = start;
  let view = null as ReturnType<typeof stepVoiceStats>['view'] | null;
  rounds.forEach((reports, i) => {
    const step = stepVoiceStats(state, reports, (i + 1) * 1_000);
    state = step.state;
    view = step.view;
  });
  return { state, view: view! };
}

describe('语音链路统计：按音轨 / SSRC 独立序列', () => {
  it('首个样本没有差分：丢包与补偿为 null 而不是 0；往返延迟与抖动来自真实字段', () => {
    const { view } = run([[inbound('A', 1_000, { ssrc: 1, received: 100, lost: 0 })]]);
    expect(view.meters.rttMs).toBeCloseTo(50);
    expect(view.meters.jitterMs).toBeCloseTo(12);
    expect(view.meters.lossPct).toBeNull();
    expect(view.meters.concealPct).toBeNull();
    expect(view.transportPath).toBe('direct');
    expect(view.latest).toMatchObject({ packetsReceived: 100, audioBytesReceived: 10_000, audioBytesSent: null });
  });

  it('同一路第二个样本按计数差分得到丢包率', () => {
    const { view, state } = run([
      [inbound('A', 1_000, { ssrc: 1, received: 100, lost: 0 })],
      [inbound('A', 2_000, { ssrc: 1, received: 190, lost: 10 })],
    ]);
    expect(view.meters.lossPct).toBeCloseTo(10);
    expect(view.latest?.packetLossRate).toBeCloseTo(0.1);
    expect(state.streams.size).toBe(1);
    expect(view.sampleCount).toBe(2);
  });

  it('增减音轨不跨流做差：新加入的音轨首样本无差分，原有音轨差分不受影响', () => {
    // 第 1 轮只有 A（计数小）；第 2 轮 B（计数大）先于 A 出现在报告列表里
    const { view } = run([
      [inbound('A', 1_000, { ssrc: 1, received: 100, lost: 0 })],
      [inbound('B', 2_000, { ssrc: 2, received: 50_000, lost: 0 }), inbound('A', 2_000, { ssrc: 1, received: 198, lost: 2 })],
    ]);
    // 旧实现会拿 B 的 50000 与 A 的 100 做差；按流独立后只有 A 有差分：2 / 100 = 2%
    expect(view.meters.lossPct).toBeCloseTo(2);
    expect(view.streamCount).toBe(2);
    // 累计收包 / 字节为活跃远端音轨之和
    expect(view.latest).toMatchObject({ packetsReceived: 50_198, audioBytesReceived: 5_019_800 });
  });

  it('音轨离开后其序列被丢弃；再次出现时重新起算，不与离开前的计数做差', () => {
    const r1 = [inbound('A', 1_000, { ssrc: 1, received: 100, lost: 0 }), inbound('B', 1_000, { ssrc: 2, received: 900, lost: 0 })];
    const r2 = [inbound('A', 2_000, { ssrc: 1, received: 200, lost: 0 })];
    const r3 = [inbound('A', 3_000, { ssrc: 1, received: 300, lost: 0 }), inbound('B', 3_000, { ssrc: 2, received: 10, lost: 40 })];
    const { state: afterR2 } = run([r1, r2]);
    expect([...afterR2.streams.keys()]).toEqual(['inbound:A:1']);
    const { view } = run([r1, r2, r3]);
    // B 回来时是新流（例如重新订阅后计数归零），首样本无差分；A 这一路 0 丢包
    expect(view.meters.lossPct).toBeCloseTo(0);
    expect(view.latest?.packetsReceived).toBe(310);
  });

  it('同一份报告里的多条 inbound-rtp 按 SSRC 拆分为独立序列', () => {
    const both = (t: number, a: number, b: number, lostB: number): TrackStatsReport => ({
      trackKey: 'pc',
      direction: 'inbound',
      report: subscriberReport(t, [
        { ssrc: 11, received: a, lost: 0 },
        { ssrc: 22, received: b, lost: lostB },
      ]),
    });
    const { view, state } = run([[both(1_000, 100, 1_000, 0)], [both(2_000, 200, 1_080, 20)]]);
    expect([...state.streams.keys()].sort()).toEqual(['inbound:pc:11', 'inbound:pc:22']);
    // 最差一路：SSRC 22 丢包 20 / 100 = 20%
    expect(view.meters.lossPct).toBeCloseTo(20);
    expect(view.reading).toBe('degraded');
  });

  it('聚合取最差一路：补偿比例取最大、判读 degraded 优先于 healthy', () => {
    const { view } = run([
      [
        inbound('A', 1_000, { ssrc: 1, received: 100, lost: 0, concealed: 0, samples: 48_000 }),
        inbound('B', 1_000, { ssrc: 2, received: 100, lost: 0, concealed: 0, samples: 48_000 }),
      ],
      [
        inbound('A', 2_000, { ssrc: 1, received: 150, lost: 0, concealed: 480, samples: 96_000 }),
        inbound('B', 2_000, { ssrc: 2, received: 150, lost: 0, concealed: 9_600, samples: 96_000 }),
      ],
    ]);
    expect(view.meters.concealPct).toBeCloseTo(20);
    expect(view.reading).toBe('degraded');
  });

  it('本端发布流只贡献发送字节与往返延迟，不参与接收侧聚合', () => {
    const outbound: TrackStatsReport = {
      trackKey: 'mic',
      direction: 'outbound',
      report: report([
        { id: 'OUT', type: 'outbound-rtp', kind: 'audio', timestamp: 1, ssrc: 7, bytesSent: 4_321 },
        { id: 'RIN', type: 'remote-inbound-rtp', kind: 'audio', timestamp: 1, ssrc: 7, roundTripTime: 0.2 },
      ]),
    };
    const { view } = run([[inbound('A', 1_000, { ssrc: 1, received: 100, lost: 0 }), outbound]]);
    expect(view.latest).toMatchObject({ audioBytesSent: 4_321, packetsReceived: 100 });
    expect(view.meters.rttMs).toBeCloseTo(200); // 取各路有效值的最大
  });

  it('没有任何音频流时所有指标为 null，绝不置 0', () => {
    const { view } = run([[]]);
    expect(view.latest).toBeNull();
    expect(view.meters).toEqual({ rttMs: null, lossPct: null, jitterMs: null, concealPct: null });
    const onlyMic = run([[{ trackKey: 'mic', direction: 'outbound', report: report([{ id: 'OUT', type: 'outbound-rtp', kind: 'audio', timestamp: 1, ssrc: 7, bytesSent: 10 }]) }]]);
    expect(onlyMic.view.latest).toMatchObject({ audioBytesReceived: null, packetsReceived: null, packetLossRate: null });
  });

  it('每路序列只保留最近若干条，采样计数封顶', () => {
    const rounds = Array.from({ length: STATS_SERIES_LIMIT + 5 }, (_, i) => [inbound('A', (i + 1) * 1_000, { ssrc: 1, received: 100 + i, lost: 0 })]);
    const { state, view } = run(rounds);
    expect(state.streams.get('inbound:A:1')!.entries.length).toBeLessThanOrEqual(STATS_SERIES_LIMIT);
    expect(view.sampleCount).toBe(STATS_SERIES_LIMIT);
  });
});
