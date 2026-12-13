// 当前房间的实时监控主体（房内监控抽屉与 /webrtc「当前房间详图」共用）：
// 状态带 + 线路切换 / 重新连接 / 脱敏导出 → 连接拓扑 → 四张 60 秒趋势图 → 按流明细与事件时间线。
// 1Hz 数据只在这里经 useVoiceDashboard 订阅；游戏舞台不随之重渲染。
import { CONNECTION_ROUTE_LABELS_ZH, CONNECTION_ROUTES, type ConnectionRoute, type DashboardTimelineEvent } from '@online/webrtc';
import { ArrowLeftRight, Download, RotateCw, Server, Sparkles } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { formatMetric } from '../../voice/metric-specs';
import type { LiveKitVoice } from '../../voice/useLiveKitVoice';
import { useVoiceDashboard } from '../../voice/voice-stats-store';
import { useToast } from '../Toast';
import { useRouteSwitch } from '../useRouteSwitch';
import { EVENT_STYLES } from './event-style';
import { StreamBreakdown } from './StreamBreakdown';
import { TelemetryCharts } from './TelemetryCharts';
import { TopologyGraph, type VoiceLinkState } from './TopologyGraph';
import { formatClock, PATH_LABELS_ZH, type DashboardMember } from './types';

const ROUTE_ICON: Record<ConnectionRoute, ReactNode> = {
  auto: <Sparkles className="size-3.5" />,
  direct: <ArrowLeftRight className="size-3.5" />,
  relay: <Server className="size-3.5" />,
};

export function linkStateOf(voice: LiveKitVoice): VoiceLinkState {
  if (voice.availability === 'error') return 'lost';
  if (voice.availability !== 'active' && voice.availability !== 'checking') return 'off';
  const lc = voice.observer.lifecycle;
  if (lc === 'connected') return 'live';
  if (lc === 'connection-lost') return 'lost';
  return 'connecting';
}

export interface RoomTelemetryPanelProps {
  readonly voice: LiveKitVoice;
  readonly members: readonly DashboardMember[];
  readonly selfId: string | null;
}

export function RoomTelemetryPanel({ voice, members, selfId }: RoomTelemetryPanelProps) {
  const data = useVoiceDashboard(voice.statsStore);
  const say = useToast();
  const onRoute = useRouteSwitch(voice);
  const [exporting, setExporting] = useState(false);
  const linkState = linkStateOf(voice);
  const nightLock = voice.summary.muteStatus === 'server_night_muted';
  const t = data.transportSummary;
  const lat = data.latencySummary;

  const statusLine =
    voice.availability === 'active' || voice.availability === 'checking'
      ? `${voice.summary.statusLabelZh} · ${voice.summary.muteLabelZh}`
      : (voice.availabilityZh ?? '语音未加入');

  const doExport = () => {
    if (exporting) return;
    setExporting(true);
    voice
      .exportDiagnosticsJson()
      .then(
        (r) =>
          say({
            text: r.copied ? '已导出脱敏诊断快照（已复制并下载）' : r.downloaded ? '已导出脱敏诊断快照（已下载）' : '已导出脱敏诊断快照',
          }),
        () => say({ text: '诊断快照导出失败，请稍后重试', tone: 'error' }),
      )
      .finally(() => setExporting(false));
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <section className="flex min-w-0 flex-col gap-2.5 rounded-2xl bg-base-900/80 p-3 ring-1 ring-ivory-200/8">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-ivory-200/70">
          <span className="font-semibold text-ivory-50">{statusLine}</span>
          <span className="tabular">采样 {data.sampleCount}</span>
          <span className="tabular">音频流 {data.streamDetails.length}</span>
          <span className="tabular">重连 {voice.reconnectCount}</span>
          {t && (
            <span className="tabular">
              当前{PATH_LABELS_ZH[t.transportPath]} · 切路 {t.reselectionCount} 次{t.downgradedThisSession ? ' · 曾降级中转' : ''}
              {t.upgradedThisSession ? ' · 曾恢复直连' : ''}
            </span>
          )}
          {lat && (
            <span className="tabular">
              接收链路往返 最新 {formatMetric(lat.lastMs, 0)} · 均值 {formatMetric(lat.avgMs, 0)} 毫秒
            </span>
          )}
        </div>
        {voice.micErrorZh && <div className="rounded-lg bg-warn/10 px-2 py-1 text-[12px] text-warn">{voice.micErrorZh}</div>}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="grid h-9 min-w-0 flex-1 grid-cols-3 rounded-xl bg-base-950/70 p-0.5 ring-1 ring-ivory-200/10 sm:max-w-[300px]" role="radiogroup" aria-label="线路">
            {CONNECTION_ROUTES.map((r) => {
              const unavailable = r === 'relay' && voice.relayAvailable === false;
              const active = voice.route === r;
              return (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={unavailable}
                  title={unavailable ? '服务端未配置中继服务器' : undefined}
                  onClick={() => onRoute(r)}
                  className={cn(
                    'flex items-center justify-center gap-1 rounded-[10px] text-[12px] font-semibold transition',
                    active ? 'bg-ivory-50 text-base-950' : 'text-ivory-200/70 hover:text-ivory-50',
                    unavailable && 'opacity-40',
                  )}
                >
                  {ROUTE_ICON[r]}
                  {CONNECTION_ROUTE_LABELS_ZH[r]}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={voice.reconnect}
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[12px] font-semibold text-ivory-200/85 ring-1 ring-ivory-200/15 transition hover:text-ivory-50 active:scale-95"
          >
            <RotateCw className="size-3.5" />
            重新连接
          </button>
          <button
            type="button"
            data-testid="webrtc-export-btn"
            onClick={doExport}
            disabled={exporting}
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-ivory-50 px-3 text-[12px] font-bold text-base-950 transition hover:brightness-95 active:scale-95 disabled:opacity-60"
          >
            <Download className="size-3.5" />
            导出脱敏快照
          </button>
        </div>
      </section>

      <TopologyGraph
        streams={data.streamDetails}
        members={members}
        selfId={selfId}
        speakingIds={voice.activeSpeakerIds}
        nightLock={nightLock}
        linkState={linkState}
        transport={t}
      />

      <TelemetryCharts data={data} />

      <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col gap-2">
          <h4 className="text-[13px] font-bold text-ivory-50">按流明细</h4>
          <StreamBreakdown streams={data.streamDetails} />
        </section>
        <section className="flex min-w-0 flex-col gap-2">
          <h4 className="text-[13px] font-bold text-ivory-50">事件时间线</h4>
          <EventTimeline events={data.events} />
        </section>
      </div>
    </div>
  );
}

function EventTimeline({ events }: { events: readonly DashboardTimelineEvent[] }) {
  const newestFirst = [...events].reverse();
  return (
    <ol
      data-testid="webrtc-event-timeline"
      aria-label="事件时间线"
      className="flex max-h-[360px] min-h-[64px] min-w-0 flex-col gap-1 overflow-y-auto rounded-2xl bg-base-900/80 p-2 ring-1 ring-ivory-200/8"
    >
      {newestFirst.length === 0 ? (
        <li className="px-2 py-3 text-center text-[12px] text-ivory-200/50">暂无事件：切路、重连、禁言与换线会实时记录在这里</li>
      ) : (
        newestFirst.map((e) => {
          const style = EVENT_STYLES[e.kind];
          const Icon = style.icon;
          return (
            <li key={e.id} className="flex min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-ivory-200/5">
              <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full ring-1" style={{ color: style.color, boxShadow: `inset 0 0 0 1px ${style.color}55` }}>
                <Icon className="size-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[13px] font-semibold text-ivory-50">{e.labelZh}</span>
                  <span className="tabular shrink-0 font-mono text-[11px] text-ivory-200/50">{formatClock(e.at)}</span>
                </div>
                {e.detailZh && <div className="text-[12px] leading-snug text-ivory-200/65">{e.detailZh}</div>}
              </div>
            </li>
          );
        })
      )}
    </ol>
  );
}
