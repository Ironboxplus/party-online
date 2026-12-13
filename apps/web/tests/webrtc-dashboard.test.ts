// 实时监控台数据层单测：60 秒滚动历史、按成员关联流、缺测空洞不补 0、事件记录与 ICE 切路去重、脱敏导出、源码守卫覆盖。
import { buildSanitizedDiagnosticsExport, type RTCStatsEntryLike, type RTCStatsReportLike } from '@online/webrtc';
import { describe, expect, it } from 'vitest';
import { measuredSegments, niceCeil, pointStats } from '../src/components/webrtc/chart-geometry';
import { pathChipText } from '../src/components/webrtc/types';
import { DASHBOARD_EVENT_LIMIT, DASHBOARD_WINDOW_MS } from '../src/voice/voice-dashboard';
import { EMPTY_STATS_STATE, STATS_SERIES_LIMIT, stepVoiceStats, type TrackStatsReport, type VoiceStatsState } from '../src/voice/voice-stats';
import { VoiceStatsStore } from '../src/voice/voice-stats-store';

const report = (entries: RTCStatsEntryLike[]): RTCStatsReportLike => ({ values: () => entries.values() });

interface ReportSpec {
  readonly pairId?: string;
  readonly localType?: string;
  readonly protocol?: string;
  readonly rttSec?: number | null;
  readonly ssrc: number;
  readonly received: number;
  readonly lost?: number;
}

function inboundReport(t: number, spec: ReportSpec): RTCStatsReportLike {
  const pairId = spec.pairId ?? 'CP1';
  return report([
    { id: 'T1', type: 'transport', timestamp: t, selectedCandidatePairId: pairId },
    {
      id: pairId,
      type: 'candidate-pair',
      timestamp: t,
      localCandidateId: `L-${pairId}`,
      remoteCandidateId: `R-${pairId}`,
      nominated: true,
      state: 'succeeded',
      ...(spec.rttSec === null ? {} : { currentRoundTripTime: spec.rttSec ?? 0.04 }),
    },
    { id: `L-${pairId}`, type: 'local-candidate', timestamp: t, candidateType: spec.localType ?? 'host', protocol: spec.protocol ?? 'udp' },
    { id: `R-${pairId}`, type: 'remote-candidate', timestamp: t, candidateType: 'host', protocol: spec.protocol ?? 'udp' },
    {
      id: `IN-${spec.ssrc}`,
      type: 'inbound-rtp',
      kind: 'audio',
      timestamp: t,
      ssrc: spec.ssrc,
      packetsReceived: spec.received,
      packetsLost: spec.lost ?? 0,
      jitter: 0.01,
      bytesReceived: spec.received * 120,
    },
  ]);
}

function outboundReport(t: number, bytesSent: number): RTCStatsReportLike {
  return report([
    { id: 'T2', type: 'transport', timestamp: t, selectedCandidatePairId: 'CPX' },
    { id: 'CPX', type: 'candidate-pair', timestamp: t, localCandidateId: 'LX', remoteCandidateId: 'RX', nominated: true, state: 'succeeded', currentRoundTripTime: 0.03 },
    { id: 'LX', type: 'local-candidate', timestamp: t, candidateType: 'srflx', protocol: 'udp' },
    { id: 'RX', type: 'remote-candidate', timestamp: t, candidateType: 'host', protocol: 'udp' },
    { id: 'OUT-9', type: 'outbound-rtp', kind: 'audio', timestamp: t, ssrc: 9, bytesSent },
  ]);
}

/** 依次推进若干轮采样并全部发布进存储。 */
function feed(store: VoiceStatsStore, rounds: readonly ((t: number) => TrackStatsReport[])[], startAt = 1_000) {
  let state: VoiceStatsState = EMPTY_STATS_STATE;
  rounds.forEach((make, i) => {
    const t = startAt + i * 1_000;
    const step = stepVoiceStats(state, make(t), t);
    state = step.state;
    store.publish(step);
  });
  return state;
}

describe('60 秒滚动历史', () => {
  it('每条序列与房间级趋势都只保留最近 60 秒', () => {
    expect(STATS_SERIES_LIMIT).toBe(60);
    const store = new VoiceStatsStore();
    const rounds = Array.from({ length: 75 }, (_, i) => (t: number): TrackStatsReport[] => [
      { trackKey: 'A', direction: 'inbound', report: inboundReport(t, { ssrc: 1, received: 100 + i * 50 }) },
    ]);
    const state = feed(store, rounds);
    const data = store.getDashboard();
    const last = 1_000 + 74 * 1_000;
    for (const points of Object.values(data.history)) {
      expect(points.length).toBeLessThanOrEqual(STATS_SERIES_LIMIT);
      expect(points[0]!.at).toBeGreaterThan(last - DASHBOARD_WINDOW_MS);
      expect(points[points.length - 1]!.at).toBe(last);
    }
    expect(state.streams.get('inbound:A:1')!.entries.length).toBeLessThanOrEqual(STATS_SERIES_LIMIT);
    expect(data.sampleCount).toBe(STATS_SERIES_LIMIT);
    // 旧聚合视图字段保持兼容
    expect(store.get().latest?.audioBytesReceived).toBe((100 + 74 * 50) * 120);
  });
});

describe('按成员关联流', () => {
  it('明细区分本端上行与每位成员下行，并带昵称、身份色与路径协议', () => {
    const store = new VoiceStatsStore();
    feed(store, [1, 2].map((n) => (t: number): TrackStatsReport[] => [
      {
        trackKey: 'TR_bob',
        direction: 'inbound',
        report: inboundReport(t, { ssrc: 11, received: n * 100, localType: 'relay', protocol: 'tcp' }),
        participantIdentity: 'p-bob',
        participantLabel: '小红',
        participantColor: '#3fb4cc',
      },
      { trackKey: 'TR_me', direction: 'outbound', report: outboundReport(t, n * 4_000), participantIdentity: 'p-me', participantLabel: '阿明' },
    ]));
    const { streamDetails, transportSummary } = store.getDashboard();
    const inbound = streamDetails.find((s) => s.direction === 'inbound')!;
    const outbound = streamDetails.find((s) => s.direction === 'outbound')!;
    expect(inbound).toMatchObject({ participantIdentity: 'p-bob', label: '小红', color: '#3fb4cc', ssrc: 11, transportPath: 'relay', localProtocol: 'tcp' });
    expect(outbound).toMatchObject({ participantIdentity: 'p-me', label: '阿明', ssrc: 9, transportPath: 'direct' });
    expect(outbound.bitrateKbps).toBeCloseTo(32, 5);
    // 发布端报告没有收包 / 丢包统计：保持缺测而不是 0
    expect(outbound.lossPct).toBeNull();
    expect(outbound.packetsTotal).toBeNull();
    // 选路代表序列优先取订阅端
    expect(transportSummary?.transportPath).toBe('relay');
    expect(pathChipText('relay', 'relay', 'tcp')).toBe('中转 · TURN · TCP');
    expect(pathChipText('direct', 'host', 'udp')).toBe('直连 · 本地候选 · UDP');
  });

  it('未提供成员信息时使用中文兜底名称', () => {
    const step = stepVoiceStats(EMPTY_STATS_STATE, [{ trackKey: 'X', direction: 'inbound', report: inboundReport(1_000, { ssrc: 3, received: 10 }) }], 1_000);
    expect(step.round.streams[0]).toMatchObject({ label: '未识别成员', participantIdentity: null, color: null });
  });
});

describe('缺测空洞不补 0', () => {
  it('趋势点保留 null，折线在 null 与时间断档处断开，统计只取实测值', () => {
    const store = new VoiceStatsStore();
    feed(store, [0.0625, null, 0.125].map((rtt, i) => (t: number): TrackStatsReport[] => [
      { trackKey: 'A', direction: 'inbound', report: inboundReport(t, { ssrc: 1, received: 100 + i * 10, rttSec: rtt }) },
    ]));
    const rtt = store.getDashboard().history.rttMs;
    expect(rtt.map((p) => p.value)).toEqual([62.5, null, 125]);
    // 首轮没有上一条样本，码率无法差分：保持 null
    expect(store.getDashboard().history.receiveKbps[0]!.value).toBeNull();

    const segments = measuredSegments(rtt);
    expect(segments.map((s) => s.map((p) => p.value))).toEqual([[62.5], [125]]);
    expect(segments.flat().some((p) => p.value === 0)).toBe(false);

    const gapped = measuredSegments([
      { at: 1_000, value: 10 },
      { at: 2_000, value: 12 },
      { at: 9_000, value: 14 },
    ]);
    expect(gapped.length).toBe(2);

    expect(pointStats(rtt)).toEqual({ latest: 125, avg: 93.75, min: 62.5, max: 125, measuredCount: 2 });
    expect(pointStats([{ at: 1, value: null }])).toEqual({ latest: null, avg: null, min: null, max: null, measuredCount: 0 });
    expect(niceCeil(null, 187.5)).toBe(200);
  });
});

describe('事件记录', () => {
  it('ICE 切路按候选对去重，直连→中继记为降级中转', () => {
    const store = new VoiceStatsStore();
    const round = (pairId: string, localType: string, n: number) => (t: number): TrackStatsReport[] => [
      { trackKey: 'A', direction: 'inbound', report: inboundReport(t, { ssrc: 1, received: n * 100, pairId, localType }) },
      { trackKey: 'B', direction: 'inbound', report: inboundReport(t, { ssrc: 2, received: n * 100, pairId, localType }) },
    ];
    feed(store, [round('CP1', 'host', 1), round('CP2', 'relay', 2), round('CP1', 'host', 3)]);
    const events = store.getDashboard().events;
    expect(events.map((e) => e.kind)).toEqual(['downgrade', 'upgrade']);
    expect(events.map((e) => e.labelZh)).toEqual(['降级中转', '恢复直连']);
    expect(events[0]!.detailZh).toBe('ICE 重选：直连 → 中转');
    expect(events[0]!.at).toBe(2_000);
  });

  it('手动记录的事件带中文标题、最多保留 60 条；会话结束只清当前明细', () => {
    const store = new VoiceStatsStore();
    feed(store, [1, 2].map((n) => (t: number): TrackStatsReport[] => [
      { trackKey: 'A', direction: 'inbound', report: inboundReport(t, { ssrc: 1, received: n * 100 }) },
    ]));
    store.recordEvent('night-mute', '房间入夜', 5_000);
    store.recordEvent('route-change', '自动 → 中继', 6_000);
    expect(store.getDashboard().events.slice(-2).map((e) => [e.kind, e.labelZh])).toEqual([
      ['night-mute', '夜晚禁言'],
      ['route-change', '手动换线'],
    ]);
    for (let i = 0; i < DASHBOARD_EVENT_LIMIT + 10; i++) store.recordEvent('reconnecting', undefined, 7_000 + i);
    expect(store.getDashboard().events.length).toBe(DASHBOARD_EVENT_LIMIT);
    expect(new Set(store.getDashboard().events.map((e) => e.id)).size).toBe(DASHBOARD_EVENT_LIMIT);

    const historyBefore = store.getDashboard().history;
    store.reset();
    const after = store.getDashboard();
    expect(after.streamDetails).toEqual([]);
    expect(after.transportSummary).toBeNull();
    expect(after.history).toBe(historyBefore);
    expect(after.events.length).toBe(DASHBOARD_EVENT_LIMIT);
    expect(store.get().latest).toBeNull();
  });

  it('只有所订阅的快照变化时引用才变化', () => {
    const store = new VoiceStatsStore();
    const view = store.get();
    store.recordEvent('open-mic');
    expect(store.get()).toBe(view);
  });
});

describe('脱敏导出', () => {
  it('剔除凭证字段与类 JWT 字符串，保留诊断数据', () => {
    const store = new VoiceStatsStore();
    feed(store, [1, 2].map((n) => (t: number): TrackStatsReport[] => [
      { trackKey: 'A', direction: 'inbound', report: inboundReport(t, { ssrc: 1, received: n * 100 }), participantIdentity: 'p1', participantLabel: '小红' },
    ]));
    const jwt = `eyJ${'a'.repeat(12)}.${'b'.repeat(12)}.${'c'.repeat(12)}`;
    const exported = buildSanitizedDiagnosticsExport({
      dashboard: store.getDashboard(),
      session: { roomCode: 'AB23', playerId: 'p1', recoveryToken: 'secret-recovery' },
      voiceToken: jwt,
      nested: [{ authorization: `Bearer ${jwt}`, note: jwt }],
    });
    const json = JSON.stringify(exported);
    expect(exported.sanitized).toBe(true);
    expect(json).not.toContain('recoveryToken');
    expect(json).not.toContain('secret-recovery');
    expect(json).not.toContain('eyJ');
    expect(json).toContain('小红');
    expect(JSON.parse(json).data.dashboard.streamDetails[0].participantIdentity).toBe('p1');
  });
});

describe('源码守卫覆盖新增监控台代码', () => {
  const sources = import.meta.glob<string>('../src/components/webrtc/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });
  const files = Object.entries(sources);

  it('监控台组件均在守卫扫描范围内', () => {
    const names = files.map(([p]) => p.split('/').pop());
    for (const name of ['TopologyGraph.tsx', 'TelemetryCharts.tsx', 'StreamBreakdown.tsx', 'InRoomWebrtcDashboard.tsx', 'GlobalWebrtcPage.tsx']) {
      expect(names).toContain(name);
    }
  });

  it('监控台不静态引入语音运行时（保持懒加载边界）', () => {
    for (const [path, text] of files) {
      expect(`${path}: ${/from 'livekit-client'/.test(text)}`).toBe(`${path}: false`);
    }
  });
});
