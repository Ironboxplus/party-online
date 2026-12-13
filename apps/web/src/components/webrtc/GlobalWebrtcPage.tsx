// /webrtc 全局实时监控大盘（懒加载分包）：服务端视角的全部活跃房间与媒体中枢核对。
// - 指标带：运行时长、活跃房间、在线玩家、媒体中枢状态、媒体活跃人数、活跃音轨、策略下发与回补禁言次数；
// - 房间卡片矩阵：阶段、媒体权限策略徽标、每位成员的在线态与媒体中枢中的发言许可 / 音轨核对；
// - 服务端控制事件流；SSE 实时推送，口令保护时显示中文口令解锁卡片（口令只存本标签页会话存储）；
// - 本标签页正在房间内时，可切到「当前房间详图」查看客户端视角的实时链路。
import {
  DRAW_GUESS_PHASE_LABELS,
  GAME_PHASE_LABELS,
  SPYFALL_PHASE_LABELS,
  type SfuParticipantOverview,
  type WebrtcDashboardEvent,
  type WebrtcDashboardEventKind,
  type WebrtcDashboardOverview,
  type WebrtcDashboardRoom,
} from '@online/shared';
import { ArrowLeft, Crown, KeyRound, Loader2, Lock, Mic, MicOff, Moon, Radio, ShieldAlert, Wifi, WifiOff } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { tintOf } from '../../lib/player-colors';
import { cn } from '../../lib/utils';
import { browserSessionStorage } from '../../net/credentials';
import type { LiveKitVoice } from '../../voice/useLiveKitVoice';
import { Brand } from '../PlatformHeader';
import { RoomTelemetryPanel } from './RoomTelemetryPanel';
import { formatClock, STATUS_COLORS, type DashboardMember } from './types';
import { useWebrtcOverview, type SseState } from './useWebrtcOverview';

const TOKEN_KEY = 'party-online.webrtc-dashboard-pass';

export interface GlobalWebrtcRoomContext {
  readonly roomCode: string;
  readonly voice: LiveKitVoice;
  readonly members: readonly DashboardMember[];
  readonly selfId: string | null;
}

export interface GlobalWebrtcPageProps {
  readonly onBack: () => void;
  /** 本标签页当前所在的游戏房（不在房内时为 null）。 */
  readonly room: GlobalWebrtcRoomContext | null;
}

type Tab = 'global' | 'room';

export function GlobalWebrtcPage({ onBack, room }: GlobalWebrtcPageProps) {
  const storage = browserSessionStorage();
  const [token, setToken] = useState<string | null>(() => storage.getItem(TOKEN_KEY));
  const stream = useWebrtcOverview(token);
  const [tab, setTab] = useState<Tab>('global');
  const activeTab: Tab = room ? tab : 'global';

  const submitToken = (value: string) => {
    const v = value.trim();
    if (!v) return;
    storage.setItem(TOKEN_KEY, v);
    setToken(v);
  };

  return (
    <div data-testid="global-webrtc-page" className="hall h-dvh overflow-y-auto overflow-x-hidden">
      <div className="mx-auto flex w-full max-w-[1180px] min-w-0 flex-col gap-3 px-3 py-3 md:gap-4 md:px-6 md:py-5">
        <header className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            data-testid="sfu-back-lobby-btn"
            onClick={onBack}
            className="flex h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-[13px] text-ivory-200/80 ring-1 ring-ivory-200/15 transition hover:text-ivory-50"
          >
            <ArrowLeft className="size-4" />
            {room ? '返回房间' : '返回大厅'}
          </button>
          <span className="hidden sm:block">
            <Brand />
          </span>
          <h1 className="min-w-0 flex-1 truncate text-[15px] font-bold text-ivory-50 md:text-[17px]">实时连接监控</h1>
          <SseBadge state={stream.state} />
        </header>

        {room && (
          <div className="grid h-10 grid-cols-2 rounded-xl bg-base-900/80 p-1 ring-1 ring-ivory-200/10 sm:max-w-[360px]" role="tablist" aria-label="监控视角">
            {(['global', 'room'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={activeTab === t}
                onClick={() => setTab(t)}
                className={cn(
                  'rounded-lg text-[13px] font-semibold transition',
                  activeTab === t ? 'bg-ivory-50 text-base-950' : 'text-ivory-200/70 hover:text-ivory-50',
                )}
              >
                {t === 'global' ? '全局实时总览' : `当前房间详图 · ${room.roomCode}`}
              </button>
            ))}
          </div>
        )}

        {activeTab === 'room' && room ? (
          <RoomTelemetryPanel voice={room.voice} members={room.members} selfId={room.selfId} />
        ) : stream.state === 'auth-required' ? (
          <TokenCard rejected={stream.tokenRejected} onSubmit={submitToken} />
        ) : (
          <GlobalOverview overview={stream.overview} state={stream.state} invalidFrame={stream.invalidFrame} />
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 状态徽标与口令卡片

const SSE_LABEL: Record<SseState, string> = {
  connected: '实时推送中',
  connecting: '连接中',
  'auth-required': '需要口令',
  error: '推送中断，重试中',
};

function SseBadge({ state }: { state: SseState }) {
  const cls =
    state === 'connected'
      ? 'text-speak ring-speak/35'
      : state === 'connecting'
        ? 'text-ivory-200/70 ring-ivory-200/20'
        : state === 'auth-required'
          ? 'text-warn ring-warn/40'
          : 'text-bad ring-bad/40';
  return (
    <span
      data-testid="sfu-sse-status"
      data-state={state}
      className={cn('flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-semibold ring-1', cls)}
    >
      {state === 'connected' ? (
        <Radio className="size-4" />
      ) : state === 'connecting' ? (
        <Loader2 className="size-4 animate-spin" />
      ) : state === 'auth-required' ? (
        <KeyRound className="size-4" />
      ) : (
        <WifiOff className="size-4" />
      )}
      <span className="hidden sm:inline">{SSE_LABEL[state]}</span>
    </span>
  );
}

function TokenCard({ rejected, onSubmit }: { rejected: boolean; onSubmit: (v: string) => void }) {
  const [value, setValue] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(value);
  };
  return (
    <form onSubmit={submit} className="mx-auto mt-6 flex w-full max-w-[380px] flex-col gap-3 rounded-2xl bg-base-800/90 p-4 ring-1 ring-ivory-200/10">
      <div className="flex items-center gap-2 text-[15px] font-bold text-ivory-50">
        <KeyRound className="size-5 text-gold" />
        监控大盘需要访问口令
      </div>
      <p className="text-[12px] leading-relaxed text-ivory-200/65">口令由服务端管理员设置，只保存在当前标签页，关闭后需重新输入。</p>
      <input
        data-testid="sfu-token-input"
        type="password"
        value={value}
        autoComplete="current-password"
        placeholder="输入访问口令"
        aria-label="访问口令"
        onChange={(e) => setValue(e.target.value)}
        className="h-10 rounded-lg bg-base-950/80 px-3 text-[15px] text-ivory-50 outline-none ring-1 ring-ivory-200/15 placeholder:text-ivory-200/35 focus:ring-2 focus:ring-gold"
      />
      {rejected && <div className="text-[12px] text-bad">口令不正确，请重新输入</div>}
      <button
        type="submit"
        data-testid="sfu-token-submit"
        disabled={value.trim().length === 0}
        className="h-10 rounded-xl bg-ivory-50 text-[14px] font-bold text-base-950 transition hover:brightness-95 active:scale-[0.98] disabled:opacity-50"
      >
        解锁监控
      </button>
    </form>
  );
}

// ------------------------------------------------------------------ 全局总览

function formatUptime(sec: number): string {
  const h = Math.floor(sec / 3_600);
  const m = Math.floor((sec % 3_600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h} 时 ${m} 分`;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

function hubStatus(o: WebrtcDashboardOverview): { text: string; tone: 'good' | 'idle' | 'bad' } {
  if (!o.voiceEnabled) return { text: '未启用', tone: 'idle' };
  return o.sfuReachable ? { text: '已连通', tone: 'good' } : { text: '不可达', tone: 'bad' };
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'idle' | 'bad' }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-base-900/80 px-3 py-2 ring-1 ring-ivory-200/8">
      <span className="truncate text-[11px] text-ivory-200/55">{label}</span>
      <span
        className={cn(
          'tabular flex items-center gap-1.5 truncate font-mono text-[17px] font-semibold',
          value === '—' ? 'text-ivory-200/40' : 'text-ivory-50',
        )}
      >
        {tone && <span className="size-2 shrink-0 rounded-full" style={{ background: STATUS_COLORS[tone] }} />}
        {value}
      </span>
    </div>
  );
}

function GlobalOverview({ overview, state, invalidFrame }: { overview: WebrtcDashboardOverview | null; state: SseState; invalidFrame: boolean }) {
  const o = overview;
  const hub = o ? hubStatus(o) : null;
  const num = (v: number | undefined) => (v === undefined ? '—' : String(v));
  return (
    <div className="flex min-w-0 flex-col gap-3 md:gap-4">
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        <Stat label="服务运行时长" value={o ? formatUptime(o.serverUptimeSec) : '—'} />
        <Stat label="活跃房间" value={num(o?.activeGameRooms)} />
        <Stat label="在线玩家" value={num(o?.totalConnectedPlayers)} />
        <Stat label="媒体中枢" value={hub?.text ?? '—'} {...(hub ? { tone: hub.tone } : {})} />
        <Stat label="媒体活跃人数" value={num(o?.sfuTotalParticipants)} />
        <Stat label="活跃音轨" value={num(o?.sfuTotalPublishedTracks)} />
        <Stat label="策略下发" value={num(o?.policyEnforcementCount)} />
        <Stat label="回补禁言" value={num(o?.webhookBackstopCount)} />
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ivory-200/50">
        {o ? <span className="tabular">更新于 {formatClock(o.timestamp)}</span> : <span>{state === 'error' ? '暂时无法获取总览，正在重试' : '正在获取总览…'}</span>}
        {invalidFrame && <span className="text-warn">收到一帧格式异常的数据，已忽略</span>}
      </div>

      <section className="flex min-w-0 flex-col gap-2">
        <h2 className="text-[14px] font-bold text-ivory-50">活跃房间</h2>
        {o && o.rooms.length === 0 && (
          <div className="rounded-2xl border border-dashed border-ivory-200/12 px-3 py-6 text-center text-[13px] text-ivory-200/50">暂无活跃房间</div>
        )}
        <div className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {o?.rooms.map((r) => (
            <RoomCard key={r.roomCode} room={r} />
          ))}
        </div>
      </section>

      <section className="flex min-w-0 flex-col gap-2">
        <h2 className="text-[14px] font-bold text-ivory-50">服务端控制事件</h2>
        <ServerEvents events={o?.recentEvents ?? []} />
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ 房间卡片

function phaseLabel(room: WebrtcDashboardRoom): string {
  const maps: Record<string, Readonly<Record<string, string>>> = {
    'one-night-werewolf': GAME_PHASE_LABELS,
    spyfall: SPYFALL_PHASE_LABELS,
    'draw-guess': DRAW_GUESS_PHASE_LABELS,
  };
  return maps[room.gameId]?.[room.phase] ?? '进行中';
}

function PolicyBadge({ room }: { room: WebrtcDashboardRoom }) {
  const p = room.mediaPolicy;
  if (p.canPublishAudio) {
    return (
      <span className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-speak/12 px-2 text-[11px] font-semibold text-speak ring-1 ring-speak/35">
        <Mic className="size-3.5" />
        自由语音
      </span>
    );
  }
  return (
    <span className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-nightlock/25 px-2 text-[11px] font-semibold text-[#c9bcf5] ring-1 ring-nightlock/60">
      <Moon className="size-3.5" />
      {p.reason === 'NIGHT_MUTE' ? '夜晚全员禁言' : '服务端禁言'}
      <Lock className="size-3" />
    </span>
  );
}

/** 与 LiveKit 发布判定一致：canPublish 为真，且来源列表为空（不限）或包含麦克风。 */
function sfuCanSpeak(p: SfuParticipantOverview): boolean {
  if (!p.canPublish) return false;
  return p.canPublishSources.length === 0 || p.canPublishSources.some((s) => s.toLowerCase() === 'microphone' || s === '2');
}

function TrackDots({ active, muted }: { active: number; muted: number }) {
  const dots: ReactNode[] = [];
  for (let i = 0; i < Math.min(active, 3); i++) dots.push(<span key={`a${i}`} className="size-2 rounded-full bg-speak" />);
  for (let i = 0; i < Math.min(muted, 3); i++) dots.push(<span key={`m${i}`} className="size-2 rounded-full bg-ivory-200/35 ring-1 ring-ivory-200/40" />);
  return (
    <span className="flex shrink-0 items-center gap-1" title={`已发布音轨 ${active} 条，已静音音轨 ${muted} 条`}>
      {dots.length === 0 ? <span className="text-[11px] text-ivory-200/40">无音轨</span> : dots}
    </span>
  );
}

function SfuState({ participant }: { participant: SfuParticipantOverview | undefined }) {
  if (!participant) {
    return <span className="shrink-0 text-[11px] text-ivory-200/45">未进入语音</span>;
  }
  const speak = sfuCanSpeak(participant);
  return (
    <span className="flex shrink-0 items-center gap-2">
      <span
        className={cn(
          'flex h-6 items-center gap-1 rounded-full px-1.5 text-[11px] font-semibold ring-1',
          speak ? 'text-speak ring-speak/35' : 'bg-nightlock/20 text-[#c9bcf5] ring-nightlock/55',
        )}
      >
        {speak ? <Mic className="size-3" /> : <MicOff className="size-3" />}
        {speak ? '可发言' : '已禁言'}
      </span>
      <TrackDots active={participant.activeAudioTracks} muted={participant.mutedAudioTracks} />
    </span>
  );
}

function RoomCard({ room }: { room: WebrtcDashboardRoom }) {
  const byIdentity = new Map(room.sfuParticipants.map((p) => [p.identity, p]));
  const memberIds = new Set(room.members.map((m) => m.playerId));
  const strays = room.sfuParticipants.filter((p) => !memberIds.has(p.identity));
  return (
    <article
      data-testid={`sfu-room-card-${room.roomCode}`}
      className="flex min-w-0 flex-col gap-2.5 rounded-2xl bg-gradient-to-b from-base-700/90 to-base-800/90 p-3 ring-1 ring-ivory-200/10"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="tabular font-mono text-[17px] font-bold tracking-[0.2em] text-ivory-50">{room.roomCode}</span>
        <span className="min-w-0 truncate text-[13px] text-ivory-200/75">{room.gameNameZh}</span>
        <span className="flex-1" />
        <PolicyBadge room={room} />
      </header>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ivory-200/60">
        <span className="rounded-md bg-base-950/60 px-1.5 py-0.5 text-ivory-100 ring-1 ring-ivory-200/8">{phaseLabel(room)}</span>
        <span className="tabular">
          在线 {room.connectedMemberCount}/{room.memberCount}
        </span>
        <span className={cn('flex items-center gap-1', room.sfuActive ? 'text-[#8fd3ec]' : 'text-ivory-200/45')}>
          {room.sfuActive ? <Wifi className="size-3" /> : <WifiOff className="size-3" />}
          {room.sfuActive ? `媒体中枢 ${room.sfuParticipants.length} 人` : '媒体中枢未建房'}
        </span>
      </div>
      <ul className="flex min-w-0 flex-col gap-1">
        {room.members.map((m) => {
          const tint = tintOf(m.colorIndex);
          return (
            <li key={m.playerId} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-base-950/45 px-2 py-1.5">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: tint.color }} />
              <span className="min-w-0 max-w-[9rem] truncate text-[13px] font-semibold text-ivory-50">{m.nickname}</span>
              {m.isHost && <Crown className="size-3.5 shrink-0 text-gold" aria-label="房主" />}
              <span className={cn('shrink-0 text-[11px]', m.isConnected ? 'text-speak' : 'text-ivory-200/45')}>{m.isConnected ? '在线' : '离线'}</span>
              {m.voiceMutedByUser && <span className="shrink-0 text-[11px] text-ivory-200/55">自己闭麦</span>}
              <span className="flex-1" />
              <SfuState participant={byIdentity.get(m.playerId)} />
            </li>
          );
        })}
        {strays.map((p) => (
          <li key={p.identity} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-dashed border-ivory-200/12 px-2 py-1.5">
            <ShieldAlert className="size-3.5 shrink-0 text-warn" />
            <span className="min-w-0 max-w-[9rem] truncate text-[12px] text-ivory-200/75">未匹配成员的媒体连接</span>
            <span className="flex-1" />
            <SfuState participant={p} />
          </li>
        ))}
      </ul>
    </article>
  );
}

// ------------------------------------------------------------------ 服务端事件流

const EVENT_KIND: Record<WebrtcDashboardEventKind, { label: string; cls: string }> = {
  policy_enforced: { label: '策略下发', cls: 'text-[#8fd3ec] ring-[#2f9cc8]/45' },
  webhook_backstop: { label: '回补禁言', cls: 'text-[#c9bcf5] ring-nightlock/60' },
  token_issued: { label: '凭证签发', cls: 'text-ivory-200/75 ring-ivory-200/20' },
  policy_error: { label: '策略异常', cls: 'text-bad ring-bad/45' },
};

function ServerEvents({ events }: { events: readonly WebrtcDashboardEvent[] }) {
  const sorted = [...events].sort((a, b) => b.at - a.at);
  if (sorted.length === 0) {
    return <div className="rounded-2xl border border-dashed border-ivory-200/12 px-3 py-5 text-center text-[12px] text-ivory-200/50">暂无控制事件</div>;
  }
  return (
    <ol className="flex max-h-[420px] min-w-0 flex-col gap-1 overflow-y-auto rounded-2xl bg-base-900/80 p-2 ring-1 ring-ivory-200/8" aria-label="服务端控制事件">
      {sorted.map((e) => {
        const kind = EVENT_KIND[e.kind];
        return (
          <li key={e.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 hover:bg-ivory-200/5">
            <span className="tabular shrink-0 font-mono text-[11px] text-ivory-200/50">{formatClock(e.at)}</span>
            <span className={cn('shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-semibold ring-1', kind.cls)}>{kind.label}</span>
            <span className="tabular shrink-0 font-mono text-[12px] tracking-[0.12em] text-ivory-100">{e.roomCode}</span>
            <span className="min-w-0 flex-1 basis-[12rem] text-[12px] text-ivory-200/80">{e.summaryZh}</span>
            <span className="shrink-0 text-[11px] text-ivory-200/55">
              {e.canPublish ? '放行发言' : '收回发言'} · 影响 {e.affectedCount} 人
            </span>
          </li>
        );
      })}
    </ol>
  );
}
