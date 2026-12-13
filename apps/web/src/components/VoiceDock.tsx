// 右下角共享语音胶囊（移植自定稿原型 VoiceDock）：开闭麦 + 链路徽标；徽标点开真实音频诊断弹出层。
// 三款游戏共用；数据全部来自 useLiveKitVoice（@online/webrtc 采集），缺测一律显示「—」。
// 1Hz 统计只由打开的诊断弹出层经 useVoiceStats 订阅，胶囊本身与游戏舞台不随统计刷新重渲染。
// 诊断弹出层可一键展开房内实时监控台（懒加载分包，打开后才下载图表代码）。
import * as Popover from '@radix-ui/react-popover';
import type { MediaPolicyReason } from '@online/shared';
import { CONNECTION_ROUTE_LABELS_ZH, CONNECTION_ROUTES, type ConnectionRoute } from '@online/webrtc';
import { motion } from 'motion/react';
import {
  Activity,
  ArrowLeftRight,
  CheckCircle2,
  Ghost,
  Loader2,
  Lock,
  Mic,
  MicOff,
  Moon,
  RotateCw,
  Server,
  Sparkles,
  TriangleAlert,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import { serverMuteCopy, type ServerMuteCopy } from '../lib/media-policy-text';
import { cn } from '../lib/utils';
import { meterLevel, METERS, type MeterSpec } from '../voice/metric-specs';
import type { LiveKitVoice } from '../voice/useLiveKitVoice';
import { useVoiceStats } from '../voice/voice-stats-store';
import { useRouteSwitch } from './useRouteSwitch';
import type { DashboardMember } from './webrtc/types';

const InRoomWebrtcDashboard = lazy(() => import('./webrtc/InRoomWebrtcDashboard').then((m) => ({ default: m.InRoomWebrtcDashboard })));

type LinkState = 'direct' | 'relay' | 'connecting' | 'off';

const LINK_STYLE: Record<LinkState, { cls: string; icon: ReactNode }> = {
  direct: { cls: 'bg-speak/15 text-speak ring-speak/40', icon: <ArrowLeftRight className="size-3.5" strokeWidth={2.6} /> },
  relay: { cls: 'bg-warn/15 text-warn ring-warn/40', icon: <Server className="size-3.5" strokeWidth={2.4} /> },
  connecting: { cls: 'bg-ivory-200/10 text-ivory-200/70 ring-ivory-200/25', icon: <Loader2 className="size-3.5 animate-spin" strokeWidth={2.6} /> },
  off: { cls: 'bg-ivory-200/8 text-ivory-200/55 ring-ivory-200/15', icon: <VolumeX className="size-3.5" strokeWidth={2.4} /> },
};

function linkOf(voice: LiveKitVoice): { state: LinkState; label: string } {
  if (voice.availability === 'disabled') return { state: 'off', label: '未启用' };
  if (voice.availability === 'error') return { state: 'off', label: '语音异常' };
  if (voice.availability === 'idle') return { state: 'off', label: '未加入' };
  const lc = voice.observer.lifecycle;
  if (lc === 'connected' && voice.observer.path === 'direct') return { state: 'direct', label: voice.summary.transportLabelZh };
  if (lc === 'connected' && voice.observer.path === 'relay') return { state: 'relay', label: voice.summary.transportLabelZh };
  if (lc === 'connection-lost') return { state: 'off', label: '已断开' };
  return { state: 'connecting', label: '连接中' };
}

export interface VoiceDockProps {
  readonly voice: LiveKitVoice;
  readonly meColor: string;
  readonly meInitial: string;
  /** 本房成员（拓扑图节点与按流明细关联用）。 */
  readonly members: readonly DashboardMember[];
  readonly selfId: string | null;
  /** 平台下发的本人媒体策略原因：区分夜晚全员禁言与出局亡灵观战静音。 */
  readonly policyReason: MediaPolicyReason | null;
}

export function VoiceDock({ voice, meColor, meInitial, members, selfId, policyReason }: VoiceDockProps) {
  const [open, setOpen] = useState(false);
  const [dashboardOpen, setDashboardOpen] = useState(false);
  const [dashboardMounted, setDashboardMounted] = useState(false);
  const openDashboard = () => {
    setOpen(false);
    setDashboardMounted(true);
    setDashboardOpen(true);
  };
  const link = linkOf(voice);
  const ls = LINK_STYLE[link.state];
  const muteStatus = voice.summary.muteStatus;
  // 观测层只知道「服务端禁止发布」；具体是夜晚禁言还是亡灵观战静音以平台策略原因为准
  const serverMute = muteStatus === 'server_night_muted' ? serverMuteCopy(policyReason) : null;
  const ghostLock = serverMute?.kind === 'dead';
  const selfMuted = !voice.observer.userDesiredMicEnabled;

  const changeRoute = useRouteSwitch(voice);

  const micLabel = serverMute ? (selfMuted ? `${serverMute.micLabel}（你也已闭麦）` : serverMute.micLabel) : selfMuted ? '开麦' : '闭麦';

  return (
    <div className="glass relative flex h-[48px] shrink-0 items-center gap-1 rounded-full p-1 shadow-[var(--shadow-float)]">
      {ghostLock && (
        <span
          data-testid="voice-dead-spectator-badge"
          className="pointer-events-none absolute bottom-full right-1 mb-1.5 flex h-6 items-center gap-1 whitespace-nowrap rounded-full bg-base-900/95 px-2 text-[11px] font-semibold text-ivory-200/85 ring-1 ring-ivory-200/20"
        >
          <Ghost className="size-3" />
          {serverMute.badge}
        </span>
      )}
      <button
        type="button"
        data-testid="voice-mic-toggle"
        data-mute-status={muteStatus}
        data-mute-reason={serverMute?.kind}
        onClick={voice.toggleMic}
        aria-label={micLabel}
        title={micLabel}
        aria-pressed={!selfMuted}
        className={cn(
          'relative grid size-[40px] place-items-center rounded-full transition active:scale-95',
          ghostLock ? 'bg-[#4a505b] text-ivory-100' : serverMute ? 'bg-nightlock/80 text-ivory-50' : selfMuted ? 'bg-[#59616a] text-ivory-50' : 'bg-ivory-50 text-base-950',
        )}
      >
        {ghostLock ? (
          <span className="relative">
            <Ghost className="size-[17px]" />
            <Lock className="absolute -bottom-1 -right-1.5 size-[10px]" strokeWidth={3} />
          </span>
        ) : serverMute ? (
          <span className="relative">
            <Moon className="size-[17px] fill-ivory-50" />
            <Lock className="absolute -bottom-1 -right-1.5 size-[10px]" strokeWidth={3} />
          </span>
        ) : selfMuted ? (
          <MicOff className="size-[18px]" strokeWidth={2.4} />
        ) : (
          <Mic className="size-[18px]" strokeWidth={2.4} />
        )}
        {serverMute && selfMuted && (
          <span className="absolute -right-0.5 -top-0.5 grid size-[16px] place-items-center rounded-full bg-[#59616a] ring-2 ring-base-900">
            <MicOff className="size-[9px] text-ivory-50" strokeWidth={3} />
          </span>
        )}
      </button>
      {voice.availability === 'error' && (
        <button
          type="button"
          data-testid="voice-reconnect"
          onClick={voice.reconnect}
          aria-label="重新连接语音"
          title="重新连接语音"
          className="grid size-[40px] place-items-center rounded-full bg-bad/20 text-bad ring-1 ring-bad/40 transition active:scale-95"
        >
          <RotateCw className="size-[17px]" strokeWidth={2.4} />
        </button>
      )}
      {voice.audioBlocked && (
        <button
          type="button"
          onClick={voice.resumeAudio}
          aria-label="点击启用声音"
          title="浏览器拦截了自动播放，点击启用声音"
          className="grid size-[40px] place-items-center rounded-full bg-warn/20 text-warn ring-1 ring-warn/40"
        >
          <Volume2 className="size-[18px]" />
        </button>
      )}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            data-testid="voice-diag-trigger"
            aria-label={`音频诊断：${link.label}`}
            className={cn(
              'flex h-[40px] min-w-[40px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[13px] font-bold ring-1 transition hover:brightness-125 min-[420px]:px-3',
              ls.cls,
            )}
          >
            {ls.icon}
            {/* 窄屏只留链路图标，给左侧公屏开关与动作区让出宽度 */}
            <span className="hidden min-[420px]:inline">{link.label}</span>
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            data-testid="voice-diag-popover"
            side="top"
            align="end"
            sideOffset={10}
            collisionPadding={8}
            className="glass z-50 w-[min(340px,calc(100vw-16px))] rounded-2xl p-3 text-ivory-100 shadow-[var(--shadow-float)] outline-none"
          >
            <AudioDiagnosticsPopover voice={voice} link={link} meColor={meColor} meInitial={meInitial} serverMute={serverMute} onRoute={changeRoute} />
            <button
              type="button"
              data-testid="voice-open-dashboard-btn"
              onClick={openDashboard}
              className="mt-2.5 flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-[#2f9cc8]/15 text-[13px] font-bold text-[#8fd3ec] ring-1 ring-[#2f9cc8]/45 transition hover:bg-[#2f9cc8]/25 active:scale-[0.98]"
            >
              <Activity className="size-4" />
              打开实时监控台
            </button>
            <Popover.Arrow className="fill-[#18242b]" />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {dashboardMounted && (
        <Suspense fallback={null}>
          <InRoomWebrtcDashboard
            open={dashboardOpen}
            onOpenChange={setDashboardOpen}
            voice={voice}
            members={members}
            selfId={selfId}
          />
        </Suspense>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 诊断弹出层

function Meter({ spec, value }: { spec: MeterSpec; value: number | null }) {
  const level = meterLevel(spec, value);
  const pos = value === null ? 0 : Math.min(1, value / spec.max);
  const color = level === 'bad' ? '#e06a55' : level === 'warn' ? '#e0a84a' : '#3ddc97';
  return (
    <div className="rounded-xl bg-base-950/55 p-2 ring-1 ring-ivory-200/8">
      <div className="flex items-center justify-between text-[11px] text-ivory-200/65">
        {spec.label}
        {level === 'good' && <CheckCircle2 className="size-3.5 text-speak" />}
        {level === 'warn' && <TriangleAlert className="size-3.5 text-warn" />}
        {level === 'bad' && <TriangleAlert className="size-3.5 text-bad" />}
      </div>
      <div className="tabular mt-0.5 flex items-baseline gap-0.5 font-mono">
        <span className={cn('text-[19px] font-semibold', value === null ? 'text-ivory-200/40' : 'text-ivory-50')}>
          {value === null ? '—' : value.toFixed(spec.digits)}
        </span>
        {value !== null && <span className="text-[11px] text-ivory-200/55">{spec.unit}</span>}
      </div>
      <div className="relative mt-1.5 h-[6px] rounded-full bg-ivory-200/10">
        <div className="absolute inset-y-0 left-0 rounded-l-full bg-speak/25" style={{ width: `${(spec.warn / spec.max) * 100}%` }} />
        <div
          className="absolute inset-y-0 bg-warn/25"
          style={{ left: `${(spec.warn / spec.max) * 100}%`, width: `${((spec.bad - spec.warn) / spec.max) * 100}%` }}
        />
        <div className="absolute inset-y-0 right-0 rounded-r-full bg-bad/25" style={{ left: `${(spec.bad / spec.max) * 100}%` }} />
        {value !== null && (
          <motion.div
            className="absolute top-1/2 size-[10px] -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-base-950"
            style={{ background: color }}
            initial={false}
            animate={{ left: `${pos * 100}%` }}
            transition={{ type: 'spring', stiffness: 200, damping: 22 }}
          />
        )}
      </div>
    </div>
  );
}

function RouteDiagram({ link, meColor, meInitial }: { link: LinkState; meColor: string; meInitial: string }) {
  const stroke = link === 'direct' ? '#3ddc97' : link === 'relay' ? '#e0a84a' : 'rgba(226,212,179,0.35)';
  return (
    <div className="relative flex h-[44px] items-center justify-between px-1">
      <svg
        className="absolute inset-x-6 top-1/2 h-4 w-[calc(100%-48px)] -translate-y-1/2 overflow-visible"
        preserveAspectRatio="none"
        viewBox="0 0 100 10"
        aria-hidden
      >
        <motion.line
          x1={0}
          y1={5}
          x2={100}
          y2={5}
          stroke={stroke}
          strokeWidth={2.5}
          vectorEffect="non-scaling-stroke"
          strokeDasharray={link === 'direct' ? undefined : '5 5'}
          animate={link === 'connecting' ? { strokeDashoffset: [0, -20] } : { strokeDashoffset: 0 }}
          transition={link === 'connecting' ? { duration: 0.8, repeat: Infinity, ease: 'linear' } : undefined}
        />
      </svg>
      <span className="relative grid size-9 place-items-center rounded-full text-[14px] font-bold text-base-950" style={{ background: meColor }}>
        {meInitial}
      </span>
      {link === 'relay' && (
        <span className="relative grid size-8 place-items-center rounded-lg bg-base-900 text-warn ring-1 ring-warn/50" title="中继服务器">
          <Server className="size-4" />
        </span>
      )}
      {link === 'connecting' && <Loader2 className="relative size-5 animate-spin text-ivory-200/70" />}
      <span className="relative grid size-9 place-items-center rounded-full bg-base-900 text-ivory-100 ring-1 ring-ivory-200/25" title="语音房间">
        <Users className="size-4" />
      </span>
    </div>
  );
}

const ROUTE_ICON: Record<ConnectionRoute, ReactNode> = {
  auto: <Sparkles className="size-3.5" />,
  direct: <ArrowLeftRight className="size-3.5" />,
  relay: <Server className="size-3.5" />,
};

export function AudioDiagnosticsPopover({
  voice,
  link,
  meColor,
  meInitial,
  serverMute,
  onRoute,
}: {
  voice: LiveKitVoice;
  link: { state: LinkState; label: string };
  meColor: string;
  meInitial: string;
  serverMute: ServerMuteCopy | null;
  onRoute: (r: ConnectionRoute) => void;
}) {
  const statusLine =
    voice.availability === 'active' || voice.availability === 'checking'
      ? `${voice.summary.statusLabelZh} · ${serverMute?.micLabel ?? voice.summary.muteLabelZh}`
      : (voice.availabilityZh ?? '语音未加入');
  const stats = useVoiceStats(voice.statsStore);
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-bold">音频诊断</span>
        <span className="tabular truncate text-[11px] text-ivory-200/50">
          采样 {stats.sampleCount} · 音轨 {stats.streamCount} · 重连 {voice.reconnectCount}
        </span>
      </div>
      <div className="text-[12px] text-ivory-200/75">{statusLine}</div>
      {voice.micErrorZh && <div className="rounded-lg bg-warn/10 px-2 py-1 text-[12px] text-warn">{voice.micErrorZh}</div>}
      {voice.availability === 'error' && (
        <button
          type="button"
          data-testid="voice-reconnect-diag"
          onClick={voice.reconnect}
          className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-ivory-50 text-[13px] font-bold text-base-950 transition hover:brightness-95 active:scale-95"
        >
          <RotateCw className="size-4" strokeWidth={2.4} />
          重新连接语音
        </button>
      )}
      <RouteDiagram link={link.state} meColor={meColor} meInitial={meInitial} />
      <div className="grid grid-cols-2 gap-2">
        {METERS.map((m) => (
          <Meter key={m.key} spec={m} value={stats.meters[m.key]} />
        ))}
      </div>
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-[12px] text-ivory-200/65">线路</span>
        <div className="grid flex-1 grid-cols-3 rounded-xl bg-base-950/70 p-0.5 ring-1 ring-ivory-200/10" role="radiogroup" aria-label="线路">
          {CONNECTION_ROUTES.map((r) => {
            const unavailable = r === 'relay' && voice.relayAvailable === false;
            return (
              <button
                key={r}
                type="button"
                role="radio"
                data-testid={`route-btn-${r}`}
                aria-checked={voice.route === r}
                disabled={unavailable}
                title={unavailable ? '服务端未配置中继服务器' : undefined}
                onClick={() => onRoute(r)}
                className={cn(
                  'relative flex h-8 items-center justify-center gap-1 rounded-[10px] text-[12px] font-semibold transition',
                  voice.route === r ? 'text-base-950' : 'text-ivory-200/70 hover:text-ivory-50',
                  unavailable && 'opacity-40',
                )}
              >
                {voice.route === r && (
                  <motion.span layoutId="route-pill" className="absolute inset-0 rounded-[10px] bg-ivory-50" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />
                )}
                <span className="relative flex items-center gap-1">
                  {ROUTE_ICON[r]}
                  {CONNECTION_ROUTE_LABELS_ZH[r]}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
