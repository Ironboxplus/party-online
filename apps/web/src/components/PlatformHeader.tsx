// 统一平台顶栏：标识「同游」、当前游戏、房间码一键复制、邀请链接复制、声音设置、实时连接监控入口、控制面连接状态与离开房间。
// 390px 手机上九个元素同排：移动端间距收紧为 4px，所有图标按钮固定 36px 宽，房间码只留四位码与复制图标。
import * as Dialog from '@radix-ui/react-dialog';
import { Activity, BookOpen, Copy, Link2, LogOut, Wifi, WifiOff } from 'lucide-react';
import { useState } from 'react';
import { WEBRTC_PATH } from '../lib/app-route';
import { copyText } from '../lib/clipboard';
import { cn } from '../lib/utils';
import type { WsStatus } from '../net/platform-client';
import { AudioSettingsButton } from './AudioSettings';
import { AutoMarquee } from './AutoMarquee';
import { useToast } from './Toast';

const WS_LABEL: Record<WsStatus, string> = {
  connecting: '连接中',
  open: '已连接',
  reconnecting: '重连中',
  replaced: '已在别处登录',
};

/** 平台标识；compact 时窄屏只留徽标（房内顶栏按钮多，给它们让出宽度）。 */
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <span className="relative grid size-8 place-items-center rounded-lg bg-gradient-to-br from-[#2a3142] to-[#161a23] ring-1 ring-ivory-200/15">
        <svg viewBox="0 0 24 24" className="size-[18px]" aria-hidden>
          <circle cx={9} cy={12} r={5.5} fill="none" stroke="#d0ad66" strokeWidth={2} />
          <circle cx={15} cy={12} r={5.5} fill="none" stroke="#8ea6e6" strokeWidth={2} />
        </svg>
      </span>
      <span className={cn('text-[16px] font-bold tracking-[0.18em] text-ivory-50', compact && 'hidden sm:inline')}>同游</span>
    </div>
  );
}

export function WsStatusBadge({ status, compact }: { status: WsStatus; compact?: boolean }) {
  const ok = status === 'open';
  return (
    <span
      data-testid="ws-status-badge"
      data-status={status}
      title={`游戏连接：${WS_LABEL[status]}`}
      className={cn(
        'flex h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] font-semibold ring-1',
        ok ? 'text-speak ring-speak/30' : status === 'replaced' ? 'text-bad ring-bad/40' : 'text-warn ring-warn/40',
      )}
    >
      {ok ? <Wifi className="size-4" /> : <WifiOff className={cn('size-4', !ok && status !== 'replaced' && 'animate-pulse')} />}
      <span className={cn(compact ? 'hidden md:inline' : 'inline')}>{WS_LABEL[status]}</span>
    </span>
  );
}

export interface PlatformHeaderProps {
  readonly roomCode: string;
  readonly gameName: string;
  readonly wsStatus: WsStatus;
  readonly roundActive: boolean;
  readonly onLeave: () => void;
  /** 打开 /webrtc 全局实时监控（本页内切换，语音与对局不中断）。 */
  readonly onOpenWebrtc: () => void;
  /** 打开当前游戏的玩法教程抽屉；当前游戏没有教程时不显示入口。 */
  readonly onOpenGuide: (() => void) | null;
}

export function GuideButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      data-testid="header-guide-btn"
      aria-label="玩法教程"
      title="玩法教程"
      onClick={onOpen}
      className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-semibold text-gold ring-1 ring-gold/35 transition hover:bg-gold/10 hover:text-ivory-50"
    >
      <BookOpen className="size-4" />
      <span className="hidden md:inline">玩法教程</span>
    </button>
  );
}

/** 顶栏 / 大厅右上角的紧凑监控入口：真实链接（可新标签打开），站内点击走 history 导航。 */
export function WebrtcMonitorLink({ onOpen }: { onOpen: () => void }) {
  return (
    <a
      href={WEBRTC_PATH}
      data-testid="open-webrtc-dashboard-link"
      aria-label="打开实时连接监控"
      title="实时连接监控"
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onOpen();
      }}
      className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-semibold text-[#7cc4e0] ring-1 ring-[#2f9cc8]/40 transition hover:bg-[#2f9cc8]/10 hover:text-ivory-50"
    >
      <Activity className="size-4" />
      <span className="hidden md:inline">连接监控</span>
    </a>
  );
}

export function PlatformHeader({ roomCode, gameName, wsStatus, roundActive, onLeave, onOpenWebrtc, onOpenGuide }: PlatformHeaderProps) {
  const say = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const invite = `${window.location.origin}${window.location.pathname}?room=${roomCode}`;

  const copy = (text: string, done: string) =>
    copyText(text).then(
      () => say({ text: done }),
      () => say({ text: '复制失败，请手动记下', tone: 'error' }),
    );

  return (
    <header className="relative z-30 flex h-[52px] shrink-0 items-center gap-1 border-b bg-base-950/95 px-2 sm:gap-1.5 md:h-[60px] md:gap-3 md:px-5">
      <Brand compact />
      <AutoMarquee className="hidden min-w-0 text-[13px] text-ivory-200/60 md:block">· {gameName}</AutoMarquee>
      <div className="min-w-0 flex-1" />
      {onOpenGuide && <GuideButton onOpen={onOpenGuide} />}
      <button
        type="button"
        data-testid="room-code-badge"
        aria-label="复制房间码"
        onClick={() => void copy(roomCode, '房间码已复制')}
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-base-800 px-2 text-[12px] text-ivory-200/70 ring-1 ring-ivory-200/12 transition hover:text-ivory-50 md:px-2.5"
      >
        <span className="hidden sm:inline">房间</span>
        <span className="tabular font-mono text-[14px] font-bold tracking-[0.2em] text-ivory-50">{roomCode}</span>
        <Copy className="size-3.5 text-ivory-200/45" />
      </button>
      <button
        type="button"
        aria-label="复制邀请链接"
        title="复制邀请链接"
        onClick={() => void copy(invite, '邀请链接已复制')}
        className="grid size-9 shrink-0 place-items-center rounded-lg text-ivory-200/75 ring-1 ring-ivory-200/15 transition hover:text-ivory-50"
      >
        <Link2 className="size-4" />
      </button>
      <AudioSettingsButton />
      <WebrtcMonitorLink onOpen={onOpenWebrtc} />
      <WsStatusBadge status={wsStatus} compact />
      <button
        type="button"
        data-testid="leave-room-btn"
        aria-label="离开房间"
        onClick={() => (roundActive ? setConfirmOpen(true) : onLeave())}
        className="flex h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-[13px] text-ivory-200/75 ring-1 ring-ivory-200/15 transition hover:text-ivory-50"
      >
        <LogOut className="size-4" />
        <span className="hidden md:inline">离开</span>
      </button>

      <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/60" />
          <Dialog.Content className="glass fixed left-1/2 top-1/2 z-[71] w-[min(360px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl p-4 text-ivory-100 shadow-[var(--shadow-float)]">
            <Dialog.Title className="text-[16px] font-bold">离开正在进行的对局？</Dialog.Title>
            <Dialog.Description className="mt-1.5 text-[13px] text-ivory-200/70">
              离开后你的席位会被移出房间，本局其他玩家仍会继续。
            </Dialog.Description>
            <div className="mt-4 flex justify-end gap-2">
              <Dialog.Close asChild>
                <button type="button" className="h-9 rounded-lg px-3 text-[13px] text-ivory-200/80 ring-1 ring-ivory-200/15">
                  留在房间
                </button>
              </Dialog.Close>
              <button
                type="button"
                onClick={() => {
                  setConfirmOpen(false);
                  onLeave();
                }}
                className="h-9 rounded-lg bg-bad px-3 text-[13px] font-bold text-base-950"
              >
                确认离开
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </header>
  );
}
