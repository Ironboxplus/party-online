// 实时连接拓扑：本机节点 ⇄ 语音转发服务（中枢）⇄ 每位远端成员。
// - 本机节点带候选类型与传输协议胶囊（如「直连 · 本地候选 · UDP」「中转 · TURN · TCP」）；
// - 链路颜色直接表达因果：良好翠绿流动、告警琥珀、严重或断连朱红虚线 + 告警图标、无音轨灰色点线；
// - 本机→中枢链路标注实时上行码率；每位成员节点下标注其下行码率与丢包告警；
// - 成员带固定身份色、说话翠绿波纹、夜晚禁言紫锁。
// 宽屏横向排布；窄屏（含 390px 手机）纵向排布，按实际像素绘制，零横向溢出。
import type { TransportNowSummary } from '@online/webrtc';
import { Lock, Server, TriangleAlert } from 'lucide-react';
import { initialOf } from '../../lib/player-colors';
import { formatMetric, meterLevel, METER_SPECS } from '../../voice/metric-specs';
import type { StreamDetail } from '../../voice/voice-stats';
import { pathChipText, STATUS_COLORS, type DashboardMember } from './types';
import { useElementWidth } from './useElementWidth';

/** 语音链路整体状态：live 已连通、connecting 建链 / 重连中、lost 已断开、off 未加入或未启用。 */
export type VoiceLinkState = 'live' | 'connecting' | 'lost' | 'off';

type Tone = 'good' | 'warn' | 'bad' | 'idle';

const TONE_COLOR: Record<Tone, string> = {
  good: STATUS_COLORS.good,
  warn: STATUS_COLORS.warn,
  bad: STATUS_COLORS.bad,
  idle: STATUS_COLORS.idle,
};

const UNIT_KBPS = 'kbps';
const WIDE_MIN = 560;

export interface TopologyGraphProps {
  readonly streams: readonly StreamDetail[];
  readonly members: readonly DashboardMember[];
  readonly selfId: string | null;
  readonly speakingIds: ReadonlySet<string>;
  readonly nightLock: boolean;
  readonly linkState: VoiceLinkState;
  readonly transport: TransportNowSummary | null;
}

interface RemoteNode {
  readonly id: string;
  readonly nickname: string;
  readonly color: string;
  readonly isConnected: boolean;
  readonly stream: StreamDetail | null;
}

/** 估算文字像素宽度（中文按一个字号宽，其余按 0.6 字号）。 */
function textWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += (ch.codePointAt(0) ?? 0) > 0x2e80 ? fontSize : fontSize * 0.6;
  return w;
}

function shortName(name: string, max = 6): string {
  const chars = Array.from(name);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : name;
}

function streamTone(stream: StreamDetail | null, linkState: VoiceLinkState): Tone {
  if (linkState === 'lost') return 'bad';
  if (linkState !== 'live' || stream === null) return 'idle';
  if (stream.lossPct !== null && meterLevel(METER_SPECS.lossPct, stream.lossPct) === 'bad') return 'bad';
  if (stream.reading === 'degraded') return 'warn';
  if (stream.reading === 'healthy') return 'good';
  return stream.bitrateKbps !== null && stream.bitrateKbps > 0 ? 'good' : 'idle';
}

/** 同一成员多条下行流时取最差的一条代表节点状态。 */
function worstStream(list: readonly StreamDetail[]): StreamDetail | null {
  const rank = (s: StreamDetail) => (s.reading === 'degraded' ? 2 : s.reading === 'healthy' ? 1 : 0) * 1_000 + (s.lossPct ?? 0);
  return list.reduce<StreamDetail | null>((worst, s) => (worst === null || rank(s) > rank(worst) ? s : worst), null);
}

function remoteNodes(streams: readonly StreamDetail[], members: readonly DashboardMember[], selfId: string | null): RemoteNode[] {
  const inbound = streams.filter((s) => s.direction === 'inbound');
  const nodes: RemoteNode[] = members
    .filter((m) => m.playerId !== selfId)
    .map((m) => ({
      id: m.playerId,
      nickname: m.nickname,
      color: m.color,
      isConnected: m.isConnected,
      stream: worstStream(inbound.filter((s) => s.participantIdentity === m.playerId)),
    }));
  const known = new Set(members.map((m) => m.playerId));
  for (const s of inbound) {
    if (s.participantIdentity !== null && known.has(s.participantIdentity)) continue;
    nodes.push({ id: s.streamKey, nickname: s.label, color: s.color ?? STATUS_COLORS.idle, isConnected: true, stream: s });
  }
  return nodes;
}

function Link({
  x1,
  y1,
  x2,
  y2,
  tone,
  flowing,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  tone: Tone;
  flowing: boolean;
}) {
  const color = TONE_COLOR[tone];
  const dash = tone === 'idle' ? '2 6' : tone === 'bad' ? '7 6' : flowing ? '8 4' : undefined;
  return (
    <g>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeOpacity={0.18} strokeWidth={7} strokeLinecap="round" />
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeDasharray={dash}
        className={flowing && (tone === 'good' || tone === 'warn') ? 'link-flow' : undefined}
      />
      {(tone === 'bad' || tone === 'warn') && (
        <g transform={`translate(${(x1 + x2) / 2 - 8} ${(y1 + y2) / 2 - 8})`}>
          <circle cx={8} cy={8} r={9} fill="#12151b" stroke={color} strokeWidth={1.2} />
          <TriangleAlert x={3} y={3} width={10} height={10} color={color} strokeWidth={2.6} />
        </g>
      )}
    </g>
  );
}

function Pill({ x, y, text, anchor, color }: { x: number; y: number; text: string; anchor: 'start' | 'middle'; color?: string }) {
  const w = textWidth(text, 10.5) + 12;
  const left = anchor === 'middle' ? x - w / 2 : x;
  return (
    <g>
      <rect x={left} y={y - 9} width={w} height={18} rx={9} fill="#0c0e12" fillOpacity={0.92} stroke={color ?? 'rgba(207,202,192,0.18)'} />
      <text x={left + w / 2} y={y + 3.6} textAnchor="middle" fontSize={10.5} fill="#e9e6df" className="tabular">
        {text}
      </text>
    </g>
  );
}

function NightLockBadge({ cx, cy }: { cx: number; cy: number }) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={8} fill={STATUS_COLORS.nightlock} stroke="#12151b" strokeWidth={2} />
      <Lock x={cx - 4.5} y={cy - 4.5} width={9} height={9} color="#f6f4ef" strokeWidth={3} />
    </g>
  );
}

function MemberNode({ node, x, y, speaking, nightLock, linkState }: { node: RemoteNode; x: number; y: number; speaking: boolean; nightLock: boolean; linkState: VoiceLinkState }) {
  const s = node.stream;
  const lossLevel = s ? meterLevel(METER_SPECS.lossPct, s.lossPct) : 'none';
  const downText = !node.isConnected ? '离线' : s ? `↓ ${formatMetric(s.bitrateKbps, 1)} ${s.bitrateKbps === null ? '' : UNIT_KBPS}`.trim() : linkState === 'live' ? '无音轨' : '—';
  return (
    <g opacity={node.isConnected ? 1 : 0.5}>
      {speaking && !nightLock && <circle cx={x} cy={y} r={20} fill="none" stroke={STATUS_COLORS.good} strokeWidth={2.5} className="speak-ripple" />}
      <circle cx={x} cy={y} r={20} fill="#181c24" stroke={node.color} strokeWidth={2.5} />
      <text x={x} y={y + 5.5} textAnchor="middle" fontSize={15} fontWeight={700} fill={node.color}>
        {initialOf(node.nickname)}
      </text>
      {nightLock && <NightLockBadge cx={x + 15} cy={y - 15} />}
      <text x={x} y={y + 36} textAnchor="middle" fontSize={12} fontWeight={600} fill="#f6f4ef">
        {shortName(node.nickname)}
      </text>
      <text x={x} y={y + 50} textAnchor="middle" fontSize={10.5} fill="#cfcac0" fillOpacity={0.75} className="tabular">
        {downText}
      </text>
      {(lossLevel === 'warn' || lossLevel === 'bad') && s && (
        <g>
          <TriangleAlert x={x - 30} y={y + 55} width={10} height={10} color={lossLevel === 'bad' ? STATUS_COLORS.bad : STATUS_COLORS.warn} strokeWidth={2.6} />
          <text x={x - 17} y={y + 64} fontSize={10.5} fill="#f6f4ef" className="tabular">
            丢包 {formatMetric(s.lossPct, 1)}%
          </text>
        </g>
      )}
    </g>
  );
}

export function TopologyGraph({ streams, members, selfId, speakingIds, nightLock, linkState, transport }: TopologyGraphProps) {
  const [wrapRef, width] = useElementWidth<HTMLDivElement>();
  const me = members.find((m) => m.playerId === selfId) ?? null;
  const outbound = streams.find((s) => s.direction === 'outbound') ?? null;
  const nodes = remoteNodes(streams, members, selfId);

  const chip = transport
    ? pathChipText(transport.transportPath, transport.localCandidateType, transport.localProtocol)
    : outbound
      ? pathChipText(outbound.transportPath, outbound.localCandidateType, outbound.localProtocol)
      : linkState === 'live' || linkState === 'connecting'
        ? '连接中'
        : '未连接';
  const upTone = streamTone(outbound, linkState);
  const upText =
    linkState === 'lost'
      ? '连接中断'
      : outbound
        ? `↑ ${formatMetric(outbound.bitrateKbps, 1)} ${outbound.bitrateKbps === null ? '' : UNIT_KBPS}`.trim()
        : nightLock
          ? '夜晚禁言'
          : linkState === 'live'
            ? '未发布麦克风'
            : '—';
  const hubColor = linkState === 'lost' ? STATUS_COLORS.bad : linkState === 'live' ? '#2f9cc8' : STATUS_COLORS.idle;

  const wide = width >= WIDE_MIN;
  const perRow = 4;
  const rows = Math.max(1, Math.ceil(nodes.length / perRow));
  const height = wide ? Math.max(230, nodes.length * 78 + 40) : 246 + rows * 96;

  const chipW = textWidth(chip, 10.5) + 12;
  const meX = wide ? Math.max(64, chipW / 2 + 8) : width / 2;
  const meY = wide ? height / 2 - 10 : 40;
  const hubX = wide ? Math.max(meX + 150, width * 0.48) : width / 2;
  const hubY = wide ? height / 2 : 174;

  const position = (i: number): { x: number; y: number } => {
    if (wide) return { x: width - 72, y: height / 2 + (i - (nodes.length - 1) / 2) * 78 - 10 };
    const row = Math.floor(i / perRow);
    const inRow = Math.min(perRow, nodes.length - row * perRow);
    const col = i - row * perRow;
    return { x: (width * (col + 0.5)) / inRow, y: 270 + row * 96 };
  };

  return (
    <div ref={wrapRef} className="w-full min-w-0 rounded-2xl bg-base-900/80 ring-1 ring-ivory-200/8" style={{ height }}>
      {width > 0 && (
        <svg data-testid="webrtc-topology-svg" width={width} height={height} className="block" role="img" aria-label="实时连接拓扑图">
          {/* 链路 */}
          <Link x1={meX} y1={meY} x2={hubX} y2={hubY} tone={upTone} flowing={outbound !== null && (outbound.bitrateKbps ?? 0) > 0} />
          {nodes.map((n, i) => {
            const p = position(i);
            const tone = n.isConnected ? streamTone(n.stream, linkState) : 'idle';
            return <Link key={n.id} x1={hubX} y1={hubY} x2={p.x} y2={p.y} tone={tone} flowing={(n.stream?.bitrateKbps ?? 0) > 0} />;
          })}

          {/* 上行码率标注 */}
          {wide ? (
            <Pill x={(meX + hubX) / 2} y={(meY + hubY) / 2 - 18} text={upText} anchor="middle" color={TONE_COLOR[upTone]} />
          ) : (
            <Pill x={meX + 14} y={(meY + hubY) / 2 + 12} text={upText} anchor="start" color={TONE_COLOR[upTone]} />
          )}

          {/* 中枢 */}
          <g>
            <rect x={hubX - 66} y={hubY - 20} width={132} height={40} rx={12} fill="#12151b" stroke={hubColor} strokeWidth={1.6} />
            <Server x={hubX - 56} y={hubY - 8} width={16} height={16} color={hubColor} strokeWidth={2.2} />
            <text x={hubX - 34} y={hubY + 4.5} fontSize={12} fontWeight={600} fill="#f6f4ef">
              语音转发服务
            </text>
          </g>

          {/* 本机 */}
          <g>
            {selfId !== null && speakingIds.has(selfId) && !nightLock && (
              <circle cx={meX} cy={meY} r={24} fill="none" stroke={STATUS_COLORS.good} strokeWidth={2.5} className="speak-ripple" />
            )}
            <circle cx={meX} cy={meY} r={24} fill={me?.color ?? '#cfcac0'} stroke="#12151b" strokeWidth={3} />
            <text x={meX} y={meY + 6} textAnchor="middle" fontSize={17} fontWeight={800} fill="#0c0e12">
              {initialOf(me?.nickname)}
            </text>
            {nightLock && <NightLockBadge cx={meX + 18} cy={meY - 18} />}
            {wide ? (
              <>
                <text x={meX} y={meY + 41} textAnchor="middle" fontSize={12} fontWeight={600} fill="#f6f4ef">
                  {`本机 · ${shortName(me?.nickname ?? '我')}`}
                </text>
                <Pill x={meX} y={meY + 60} text={chip} anchor="middle" />
              </>
            ) : (
              <>
                <text x={meX + 34} y={meY - 4} fontSize={12} fontWeight={600} fill="#f6f4ef">
                  {`本机 · ${shortName(me?.nickname ?? '我')}`}
                </text>
                <Pill x={Math.min(meX + 32, width - chipW - 4)} y={meY + 14} text={chip} anchor="start" />
              </>
            )}
          </g>

          {/* 远端成员 */}
          {nodes.map((n, i) => {
            const p = position(i);
            return <MemberNode key={n.id} node={n} x={p.x} y={p.y} speaking={speakingIds.has(n.id)} nightLock={nightLock} linkState={linkState} />;
          })}

          {nodes.length === 0 && (
            <text x={wide ? width - 120 : width / 2} y={wide ? hubY + 4 : 280} textAnchor="middle" fontSize={12} fill="#cfcac0" fillOpacity={0.55}>
              暂无其他成员
            </text>
          )}
        </svg>
      )}
    </div>
  );
}
