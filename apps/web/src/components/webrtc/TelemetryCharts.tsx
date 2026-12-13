// 60 秒实时趋势图（零外部图表库）：往返延迟 / 丢包率 / 网络抖动 / 收发码率四张。
// - 折线遇缺测或断档显式断开，绝不补 0；整条曲线尚无实测点时只显示「等待实测样本」，不画空坐标架；
// - 三段健康色带（良好 / 告警 / 严重）与诊断弹出层仪表同一阈值；
// - 时间线事件（ICE 切路、重连、夜晚禁言、手动换线等）以虚竖线 + 小图标同步标在每张图上；
// - 鼠标悬停或触屏拖动查看任一时刻的精确读数与该时刻附近的事件。
import { hasAnyMeasuredPoint, type ChartPoint, type DashboardTimelineEvent } from '@online/webrtc';
import { Hourglass } from 'lucide-react';
import { useId, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { cn } from '../../lib/utils';
import { formatMetric, METER_SPECS, type MeterSpec } from '../../voice/metric-specs';
import { DASHBOARD_WINDOW_MS, type VoiceDashboardData } from '../../voice/voice-dashboard';
import { measuredSegments, nearestIndex, niceCeil, pointStats, type MeasuredPoint } from './chart-geometry';
import { EVENT_STYLES } from './event-style';
import { formatClock, SERIES_COLORS, STATUS_COLORS } from './types';
import { useElementWidth } from './useElementWidth';

const PLOT_H = 112;
const PAD = { top: 18, right: 34, bottom: 18, left: 34 } as const;
const SVG_H = PLOT_H + PAD.top + PAD.bottom;
/** 悬停读数时，与该时刻相距不超过此值的事件一并列出。 */
const EVENT_HOVER_MS = 1_500;
const UNIT_KBPS = 'kbps';

export interface ChartSeries {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly points: readonly ChartPoint[];
}

interface TrendChartProps {
  readonly testId: string;
  readonly title: string;
  readonly unit: string;
  readonly digits: number;
  readonly series: readonly ChartSeries[];
  readonly events: readonly DashboardTimelineEvent[];
  readonly domainEnd: number;
  /** 纵轴上限下限，避免平稳小值被放大成剧烈波动。 */
  readonly floor: number;
  readonly bands?: Pick<MeterSpec, 'warn' | 'bad'>;
}

/** 图表时间窗口右端：最近一次采样或事件的时刻。 */
export function chartDomainEnd(data: VoiceDashboardData): number {
  const lastPoint = data.history.rttMs[data.history.rttMs.length - 1]?.at ?? 0;
  const lastEvent = data.events[data.events.length - 1]?.at ?? 0;
  return Math.max(lastPoint, lastEvent);
}

function linePath(seg: readonly MeasuredPoint[], x: (at: number) => number, y: (v: number) => number): string {
  return seg.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.at).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
}

function TrendChart({ testId, title, unit, digits, series, events, domainEnd, floor, bands }: TrendChartProps) {
  const [wrapRef, width] = useElementWidth<HTMLDivElement>();
  const [hoverAt, setHoverAt] = useState<number | null>(null);
  const gradientId = useId();

  const stats = series.map((s) => pointStats(s.points));
  const measured = series.some((s) => hasAnyMeasuredPoint(s.points));
  const peak = stats.reduce<number | null>((m, s) => (s.max !== null && (m === null || s.max > m) ? s.max : m), null);
  const yMax = niceCeil(peak, floor);

  const start = domainEnd - DASHBOARD_WINDOW_MS;
  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const x = (at: number) => PAD.left + ((at - start) / DASHBOARD_WINDOW_MS) * innerW;
  const y = (v: number) => PAD.top + (1 - Math.min(Math.max(v, 0), yMax) / yMax) * PLOT_H;
  const visibleEvents = events.filter((e) => e.at >= start && e.at <= domainEnd);

  const timeline = series.find((s) => s.points.length > 0)?.points ?? [];
  const hoverIndex = hoverAt === null ? -1 : nearestIndex(timeline, hoverAt);
  const hoverPointAt = hoverIndex >= 0 ? timeline[hoverIndex]!.at : null;

  const onPointer = (e: ReactPointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setHoverAt(start + ratio * DASHBOARD_WINDOW_MS);
  };

  const single = series.length === 1 ? stats[0] : undefined;

  return (
    <section data-testid={testId} className="flex min-w-0 flex-col gap-1.5 rounded-2xl bg-base-900/80 p-3 ring-1 ring-ivory-200/8">
      <header className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="flex items-baseline gap-1.5 text-[13px] font-bold text-ivory-50">
          {title}
          <span className="text-[11px] font-normal text-ivory-200/50">{unit}</span>
        </h4>
        {single ? (
          <div className="tabular flex flex-wrap items-baseline gap-x-2.5 font-mono text-[11px] text-ivory-200/55">
            <span>
              最新 <b className="text-[14px] font-semibold text-ivory-50">{formatMetric(single.latest, digits)}</b>
            </span>
            <span>均值 {formatMetric(single.avg, digits)}</span>
            <span>
              极值 {formatMetric(single.min, digits)}～{formatMetric(single.max, digits)}
            </span>
          </div>
        ) : (
          <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ivory-200/70" aria-label="图例">
            {series.map((s, i) => (
              <li key={s.key} className="flex items-center gap-1.5">
                <span className="h-[3px] w-3.5 rounded-full" style={{ background: s.color }} />
                {s.label}
                <b className="tabular font-mono text-[13px] font-semibold text-ivory-50">{formatMetric(stats[i]?.latest ?? null, digits)}</b>
              </li>
            ))}
          </ul>
        )}
      </header>

      <div ref={wrapRef} className="relative w-full" style={{ height: SVG_H }}>
        {!measured ? (
          <div className="grid h-full place-items-center rounded-xl border border-dashed border-ivory-200/12 text-[12px] text-ivory-200/45">
            <span className="flex items-center gap-1.5">
              <Hourglass className="size-3.5 animate-pulse" />
              等待实测样本
            </span>
          </div>
        ) : (
          width > 0 && (
            <svg width={width} height={SVG_H} className="block select-none" role="img" aria-label={`${title}最近六十秒趋势`}>
              <defs>
                {series.map((s) => (
                  <linearGradient key={s.key} id={`${gradientId}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>

              {bands && (
                <g aria-hidden>
                  <rect x={PAD.left} width={innerW} y={y(Math.min(bands.warn, yMax))} height={y(0) - y(Math.min(bands.warn, yMax))} fill={STATUS_COLORS.good} opacity={0.05} />
                  {bands.warn < yMax && (
                    <rect x={PAD.left} width={innerW} y={y(Math.min(bands.bad, yMax))} height={y(bands.warn) - y(Math.min(bands.bad, yMax))} fill={STATUS_COLORS.warn} opacity={0.08} />
                  )}
                  {bands.bad < yMax && <rect x={PAD.left} width={innerW} y={y(yMax)} height={y(bands.bad) - y(yMax)} fill={STATUS_COLORS.bad} opacity={0.09} />}
                </g>
              )}

              <g aria-hidden className="text-ivory-200">
                {[0, yMax / 2, yMax].map((v) => (
                  <g key={v}>
                    <line x1={PAD.left} x2={PAD.left + innerW} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity={v === 0 ? 0.22 : 0.08} />
                    <text x={PAD.left - 5} y={y(v) + 3.5} textAnchor="end" fontSize={10} fill="currentColor" fillOpacity={0.45} className="tabular">
                      {Number.isInteger(v) ? v : v.toFixed(1)}
                    </text>
                  </g>
                ))}
                <text x={PAD.left} y={SVG_H - 4} fontSize={10} fill="currentColor" fillOpacity={0.4}>
                  -60秒
                </text>
                <text x={PAD.left + innerW / 2} y={SVG_H - 4} fontSize={10} fill="currentColor" fillOpacity={0.4} textAnchor="middle">
                  -30秒
                </text>
                <text x={PAD.left + innerW} y={SVG_H - 4} fontSize={10} fill="currentColor" fillOpacity={0.4} textAnchor="end">
                  现在
                </text>
              </g>

              <g aria-hidden>
                {visibleEvents.map((e) => {
                  const style = EVENT_STYLES[e.kind];
                  const ex = x(e.at);
                  const Icon = style.icon;
                  return (
                    <g key={e.id}>
                      <line x1={ex} x2={ex} y1={PAD.top} y2={PAD.top + PLOT_H} stroke={style.color} strokeOpacity={0.7} strokeDasharray="3 3" />
                      <circle cx={ex} cy={PAD.top - 8} r={7} fill="#12151b" stroke={style.color} strokeOpacity={0.6} />
                      <Icon x={ex - 4.5} y={PAD.top - 12.5} width={9} height={9} color={style.color} strokeWidth={2.6} />
                    </g>
                  );
                })}
              </g>

              {series.map((s) => {
                const segments = measuredSegments(s.points);
                return (
                  <g key={s.key}>
                    {series.length === 1 &&
                      segments
                        .filter((seg) => seg.length > 1)
                        .map((seg, i) => (
                          <path
                            key={`a${i}`}
                            d={`${linePath(seg, x, y)} L${x(seg[seg.length - 1]!.at).toFixed(1)} ${y(0)} L${x(seg[0]!.at).toFixed(1)} ${y(0)} Z`}
                            fill={`url(#${gradientId}-${s.key})`}
                          />
                        ))}
                    {segments.map((seg, i) =>
                      seg.length === 1 ? (
                        <circle key={`p${i}`} cx={x(seg[0]!.at)} cy={y(seg[0]!.value)} r={2.5} fill={s.color} />
                      ) : (
                        <path key={`l${i}`} d={linePath(seg, x, y)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                      ),
                    )}
                  </g>
                );
              })}

              {series.length > 1 && <EndLabels series={series} x={x} y={y} />}

              {hoverPointAt !== null && (
                <g aria-hidden>
                  <line x1={x(hoverPointAt)} x2={x(hoverPointAt)} y1={PAD.top} y2={PAD.top + PLOT_H} stroke="#f6f4ef" strokeOpacity={0.35} />
                  {series.map((s) => {
                    const v = s.points[hoverIndex]?.value ?? null;
                    return v === null ? null : <circle key={s.key} cx={x(hoverPointAt)} cy={y(v)} r={4} fill={s.color} stroke="#12151b" strokeWidth={2} />;
                  })}
                </g>
              )}

              <rect
                x={PAD.left}
                y={PAD.top}
                width={innerW}
                height={PLOT_H}
                fill="transparent"
                style={{ touchAction: 'pan-y' }}
                onPointerMove={onPointer}
                onPointerDown={onPointer}
                onPointerLeave={() => setHoverAt(null)}
              />
            </svg>
          )
        )}

        {measured && hoverPointAt !== null && (
          <HoverTip
            left={x(hoverPointAt)}
            width={width}
            at={hoverPointAt}
            rows={series.map((s) => ({ key: s.key, label: s.label, color: s.color, value: s.points[hoverIndex]?.value ?? null }))}
            unit={unit}
            digits={digits}
            events={visibleEvents.filter((e) => Math.abs(e.at - hoverPointAt) <= EVENT_HOVER_MS)}
          />
        )}
      </div>
    </section>
  );
}

/** 多系列末端直接标注（文字用正文色，色块承担身份），两标签过近时上下错开。 */
function EndLabels({ series, x, y }: { series: readonly ChartSeries[]; x: (at: number) => number; y: (v: number) => number }) {
  const ends = series
    .map((s) => {
      const last = s.points[s.points.length - 1];
      return last && last.value !== null ? { key: s.key, label: s.label, color: s.color, px: x(last.at), py: y(last.value) } : null;
    })
    .filter((e): e is NonNullable<typeof e> => e !== null)
    .sort((a, b) => a.py - b.py);
  for (let i = 1; i < ends.length; i++) {
    const prev = ends[i - 1]!;
    const cur = ends[i]!;
    if (cur.py - prev.py < 11) cur.py = prev.py + 11;
  }
  return (
    <g aria-hidden>
      {ends.map((e) => (
        <g key={e.key}>
          <rect x={e.px + 4} y={e.py - 1.5} width={3} height={3} rx={1} fill={e.color} />
          <text x={e.px + 9} y={e.py + 3.5} fontSize={10} fill="#cfcac0">
            {e.label}
          </text>
        </g>
      ))}
    </g>
  );
}

interface TipRow {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly value: number | null;
}

function HoverTip({
  left,
  width,
  at,
  rows,
  unit,
  digits,
  events,
}: {
  left: number;
  width: number;
  at: number;
  rows: readonly TipRow[];
  unit: string;
  digits: number;
  events: readonly DashboardTimelineEvent[];
}) {
  const TIP_W = 156;
  const flip = left + 12 + TIP_W > width;
  const pos = flip ? Math.max(0, left - 12 - TIP_W) : left + 12;
  return (
    <div
      className="pointer-events-none absolute top-1 z-10 flex flex-col gap-1 rounded-lg bg-base-950/95 px-2.5 py-2 text-[11px] text-ivory-200/80 shadow-[var(--shadow-float)] ring-1 ring-ivory-200/15"
      style={{ left: pos, width: TIP_W }}
    >
      <div className="tabular font-mono text-ivory-200/55">{formatClock(at)}</div>
      {rows.map((r) => (
        <div key={r.key} className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ background: r.color }} />
            {r.label}
          </span>
          <span className={cn('tabular font-mono', r.value === null ? 'text-ivory-200/40' : 'font-semibold text-ivory-50')}>
            {formatMetric(r.value, digits)}
            {r.value !== null && <span className="ml-0.5 font-sans text-[10px] font-normal text-ivory-200/50">{unit}</span>}
          </span>
        </div>
      ))}
      {events.map((e) => (
        <div key={e.id} className="flex items-center gap-1.5 border-t border-ivory-200/10 pt-1 text-ivory-50">
          <span className="size-2 rounded-full" style={{ background: EVENT_STYLES[e.kind].color }} />
          {e.labelZh}
        </div>
      ))}
    </div>
  );
}

export function TelemetryCharts({ data }: { data: VoiceDashboardData }) {
  const end = chartDomainEnd(data);
  const h = data.history;
  const ev = data.events;
  const { rttMs, lossPct, jitterMs } = METER_SPECS;
  return (
    <div className="grid min-w-0 gap-3 md:grid-cols-2">
      <TrendChart
        testId="webrtc-chart-rtt"
        title="往返延迟"
        unit={rttMs.unit}
        digits={rttMs.digits}
        series={[{ key: 'rtt', label: '往返延迟', color: SERIES_COLORS.receive, points: h.rttMs }]}
        events={ev}
        domainEnd={end}
        floor={rttMs.warn * 1.25}
        bands={rttMs}
      />
      <TrendChart
        testId="webrtc-chart-loss"
        title="丢包率"
        unit={lossPct.unit}
        digits={lossPct.digits}
        series={[{ key: 'loss', label: '丢包率', color: SERIES_COLORS.receive, points: h.lossPct }]}
        events={ev}
        domainEnd={end}
        floor={lossPct.warn * 1.25}
        bands={lossPct}
      />
      <TrendChart
        testId="webrtc-chart-jitter"
        title="网络抖动"
        unit={jitterMs.unit}
        digits={jitterMs.digits}
        series={[{ key: 'jitter', label: '网络抖动', color: SERIES_COLORS.receive, points: h.jitterMs }]}
        events={ev}
        domainEnd={end}
        floor={jitterMs.warn * 1.25}
        bands={jitterMs}
      />
      <TrendChart
        testId="webrtc-chart-bitrate"
        title="收发码率"
        unit={UNIT_KBPS}
        digits={1}
        series={[
          { key: 'down', label: '下行', color: SERIES_COLORS.receive, points: h.receiveKbps },
          { key: 'up', label: '上行', color: SERIES_COLORS.send, points: h.sendKbps },
        ]}
        events={ev}
        domainEnd={end}
        floor={40}
      />
    </div>
  );
}
