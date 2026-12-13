// 按流明细：本端上行（麦克风）与每位成员的远端下行各一行，一眼定位「是自己上行卡还是哪位朋友下行卡」。
// 每行：身份色点 + 昵称 + 方向、同步源标识、候选路径与传输协议、码率 / 往返延迟 / 丢包率 / 抖动 / 抖动缓冲 / 补偿比例、
// 静音省流标记与健康徽标；缺测恒显「—」。
import type { AudioHealthReading } from '@online/webrtc';
import { ArrowDownToLine, ArrowUpFromLine, CheckCircle2, CircleDashed, TriangleAlert, VolumeX } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { formatMetric } from '../../voice/metric-specs';
import type { StreamDetail } from '../../voice/voice-stats';
import { candidateLabelZh, pathChipText, READING_LABELS_ZH, STATUS_COLORS } from './types';

const UNIT_KBPS = 'kbps';

export function HealthBadge({ reading }: { reading: AudioHealthReading }) {
  const style: Record<AudioHealthReading, { icon: ReactNode; cls: string }> = {
    healthy: { icon: <CheckCircle2 className="size-3.5" />, cls: 'bg-speak/12 text-speak ring-speak/35' },
    degraded: { icon: <TriangleAlert className="size-3.5" />, cls: 'bg-warn/12 text-warn ring-warn/40' },
    unknown: { icon: <CircleDashed className="size-3.5" />, cls: 'bg-ivory-200/6 text-ivory-200/60 ring-ivory-200/15' },
  };
  const s = style[reading];
  return (
    <span className={cn('flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-semibold ring-1', s.cls)}>
      {s.icon}
      {READING_LABELS_ZH[reading]}
    </span>
  );
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  return `${(bytes / 1_024).toFixed(1)} KB`;
}

function Cell({ label, value, unit }: { label: string; value: string; unit: string }) {
  const missing = value === '—';
  return (
    <div className="min-w-0 rounded-lg bg-base-950/55 px-2 py-1.5">
      <div className="truncate text-[10px] text-ivory-200/50">{label}</div>
      <div className="tabular flex items-baseline gap-0.5 font-mono">
        <span className={cn('text-[14px] font-semibold', missing ? 'text-ivory-200/40' : 'text-ivory-50')}>{value}</span>
        {!missing && <span className="truncate font-sans text-[10px] text-ivory-200/50">{unit}</span>}
      </div>
    </div>
  );
}

function StreamRow({ stream }: { stream: StreamDetail }) {
  const outbound = stream.direction === 'outbound';
  return (
    <li
      data-testid="webrtc-stream-row"
      data-direction={stream.direction}
      className="flex min-w-0 flex-col gap-2 rounded-2xl bg-base-900/80 p-3 ring-1 ring-ivory-200/8"
      style={{ boxShadow: `inset 3px 0 0 ${stream.color ?? STATUS_COLORS.idle}` }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: stream.color ?? STATUS_COLORS.idle }} />
        <span className="min-w-0 truncate text-[14px] font-bold text-ivory-50">{stream.label}</span>
        <span
          className={cn(
            'flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-semibold',
            outbound ? 'bg-[#d06a9e]/14 text-[#e7a3c6]' : 'bg-[#2f9cc8]/14 text-[#8fd3ec]',
          )}
        >
          {outbound ? <ArrowUpFromLine className="size-3.5" /> : <ArrowDownToLine className="size-3.5" />}
          {outbound ? '本端上行（麦克风）' : '远端下行'}
        </span>
        <span className="flex-1" />
        <HealthBadge reading={stream.reading} />
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-ivory-200/70">
        <span className="tabular rounded-md bg-base-950/60 px-1.5 py-0.5 font-mono ring-1 ring-ivory-200/8">
          同步源 {stream.ssrc === null ? '—' : stream.ssrc}
        </span>
        <span className="rounded-md bg-base-950/60 px-1.5 py-0.5 ring-1 ring-ivory-200/8">
          {pathChipText(stream.transportPath, stream.localCandidateType, stream.localProtocol)}
        </span>
        <span className="rounded-md bg-base-950/60 px-1.5 py-0.5 ring-1 ring-ivory-200/8">对端 {candidateLabelZh(stream.remoteCandidateType)}</span>
        {stream.dtxSilent && (
          <span
            className="flex items-center gap-1 rounded-md bg-ivory-200/8 px-1.5 py-0.5 text-ivory-200/80"
            title="当前没有人说话，音频按静音省流暂停发送，并非掉线"
          >
            <VolumeX className="size-3" />
            静音省流
          </span>
        )}
      </div>

      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
        <Cell label="码率" value={formatMetric(stream.bitrateKbps, 1)} unit={UNIT_KBPS} />
        <Cell label="往返延迟" value={formatMetric(stream.rttMs, 0)} unit="毫秒" />
        <Cell label="丢包率" value={formatMetric(stream.lossPct, 1)} unit="%" />
        <Cell label="抖动" value={formatMetric(stream.jitterMs, 0)} unit="毫秒" />
        <Cell label="抖动缓冲" value={formatMetric(stream.jitterBufferMs, 0)} unit="毫秒" />
        <Cell label={outbound ? '累计发送' : '累计接收'} value={formatBytes(stream.bytesTotal)} unit="" />
      </div>
    </li>
  );
}

export function StreamBreakdown({ streams }: { streams: readonly StreamDetail[] }) {
  const ordered = [...streams].sort((a, b) =>
    a.direction === b.direction ? a.label.localeCompare(b.label, 'zh-CN') : a.direction === 'outbound' ? -1 : 1,
  );
  if (ordered.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-ivory-200/12 px-3 py-5 text-center text-[12px] text-ivory-200/50">
        暂无活跃音频流：语音尚未连接或正在完成首轮采样
      </div>
    );
  }
  return (
    <ul className="flex min-w-0 flex-col gap-2" aria-label="按流明细">
      {ordered.map((s) => (
        <StreamRow key={s.streamKey} stream={s} />
      ))}
    </ul>
  );
}
