// 房间公屏聊天：语音胶囊左侧的气泡开关（未读红点）+ 向上弹出的聊天面板。
// 消息来自 PlatformClient.chatMessages（快照历史 + 实时增量按 id 合并）；发送走 send_room_chat。
// 服务端在本人有效发言权关闭（夜晚全员禁言 / 出局亡灵）时以 CHAT_MUTED 拒绝，界面同步禁用输入并说明原因。
// 别人发来新消息时轻响一声公屏提示音（音效引擎内按 600ms 节流，刷屏也不会连响）。
import * as Popover from '@radix-ui/react-popover';
import type { RoomChatMessage } from '@online/shared';
import { Ghost, MessageCircle, Moon, Send, VolumeX, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { getGameAudio } from '../lib/game-audio';
import type { ServerMuteCopy } from '../lib/media-policy-text';
import { tintOf } from '../lib/player-colors';
import { cn } from '../lib/utils';
import { ROOM_CHAT_MAX_LENGTH } from '../net/platform-client';
import { AutoMarquee } from './AutoMarquee';

/**
 * 未读计数：以「最后看过的那条消息 id」为界，只统计其后别人发的消息。
 * 列表由 mergeById 按发送时间稳定排序（同毫秒按到达顺序），因此按位置划界不会漏掉与已读消息同毫秒的新消息；
 * 已读消息若因上限被裁掉，剩下的都比它新，全部计入。
 * 状态放在房间壳层（舞台切换 / 懒加载重挂载时不丢失）；面板打开期间持续标记已读。
 */
export function useRoomChatUnread(messages: readonly RoomChatMessage[], selfId: string | null, open: boolean): number {
  const latestId = messages[messages.length - 1]?.id ?? null;
  const [seenId, setSeenId] = useState<string | null>(latestId);
  useEffect(() => {
    if (open && latestId !== null) setSeenId(latestId);
  }, [open, latestId]);
  if (open) return 0;
  const seenIndex = seenId === null ? -1 : messages.findIndex((m) => m.id === seenId);
  return messages.slice(seenIndex + 1).filter((m) => m.playerId !== selfId).length;
}

/**
 * 新消息提示音：以「上次处理到的最后一条消息 id」为界，其后有别人发的消息就响一次 chat_pop。
 * 首次挂载（进房、刷新、重连拿到的历史）只记录不响；该 id 被裁出列表时把剩余消息都视为新消息。
 * 由房间壳层调用一次，不随舞台切换重复挂载。
 */
export function useChatArrivalCue(messages: readonly RoomChatMessage[], selfId: string | null): void {
  const latestId = messages[messages.length - 1]?.id ?? null;
  const handled = useRef<{ id: string | null } | null>(null);
  useEffect(() => {
    const before = handled.current;
    handled.current = { id: latestId };
    if (before === null || before.id === latestId) return;
    const from = before.id === null ? -1 : messages.findIndex((m) => m.id === before.id);
    if (messages.slice(from + 1).some((m) => m.playerId !== selfId)) getGameAudio().playCue('chat_pop');
  }, [latestId, messages, selfId]);
}

const timeOf = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export interface RoomChatPanelProps {
  readonly messages: readonly RoomChatMessage[];
  readonly selfId: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** 输入框聚焦 / 失焦回调（用于手机端输入法语音转文字时临时让出通话麦克风）。 */
  readonly onInputFocusChange?: (focused: boolean) => void;
  readonly unread: number;
  /** 本人被服务端禁言时的原因文案；null 表示可以发送。 */
  readonly muted: ServerMuteCopy | null;
  /** 发送成功入队返回 commandId；连接未就绪或内容为空返回 null（保留输入）。 */
  readonly onSend: (content: string) => string | null;
}

interface ViewportDock {
  readonly narrow: boolean;
  readonly keyboardOpen: boolean;
  /** 是否属于 iOS Safari 这类只缩 visualViewport 不缩 layout viewport 的模式。 */
  readonly visualOnly: boolean;
  readonly top: number;
  readonly height: number;
}

/** 监听手机端 visualViewport 与基准视口高度，输入法弹起时返回精确可视区域，让聊天框底部严丝合缝贴齐输入法顶端。 */
function useMobileViewportDock(active: boolean): ViewportDock {
  const baselineHeightRef = useRef(0);

  const read = (): ViewportDock => {
    if (typeof window === 'undefined') {
      return { narrow: false, keyboardOpen: false, visualOnly: false, top: 0, height: 0 };
    }
    const narrow = window.innerWidth < 768;
    const vv = window.visualViewport;
    const currentHeight = vv ? vv.height : window.innerHeight;
    if (!active || currentHeight > baselineHeightRef.current) {
      baselineHeightRef.current = Math.max(window.innerHeight, currentHeight);
    }
    const visualOnly = Boolean(vv && window.innerHeight - vv.height > 100);
    const resizedLayout = baselineHeightRef.current - currentHeight > 100;
    return {
      narrow,
      keyboardOpen: visualOnly || resizedLayout,
      visualOnly,
      top: vv ? vv.offsetTop : 0,
      height: currentHeight,
    };
  };

  const [dock, setDock] = useState<ViewportDock>(read);

  useEffect(() => {
    if (!active || typeof window === 'undefined') {
      baselineHeightRef.current = 0;
      return;
    }
    baselineHeightRef.current = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);
    const sync = () => setDock(read());
    sync();
    const vv = window.visualViewport;
    window.addEventListener('resize', sync);
    vv?.addEventListener('resize', sync);
    vv?.addEventListener('scroll', sync);
    return () => {
      window.removeEventListener('resize', sync);
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
    };
  }, [active]);

  return dock;
}

export function RoomChatPanel({ messages, selfId, open, onOpenChange, onInputFocusChange, unread, muted, onSend }: RoomChatPanelProps) {
  const dock = useMobileViewportDock(open);
  const sheetRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) {
      onInputFocusChange?.(false);
      return;
    }
    if (!dock.narrow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (sheetRef.current?.contains(target) || toggleRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, dock.narrow, onOpenChange, onInputFocusChange]);

  const handleFocusChange = (focused: boolean) => {
    onInputFocusChange?.(focused);
  };

  // 窄屏手机用独立浮层，未弹键盘时浮在底栏上方不遮挡开关；弹出软键盘时原地贴齐输入法顶端（零重挂载不丢焦点）
  const useMobileSheet = dock.narrow;

  let mobileSheetStyle: CSSProperties | undefined;
  if (open && useMobileSheet) {
    if (dock.keyboardOpen && dock.height > 0) {
      const panelHeight = Math.min(420, Math.max(180, Math.floor(dock.height - 8)));
      if (dock.visualOnly) {
        const panelTop = Math.max(0, Math.round(dock.top + dock.height - panelHeight));
        mobileSheetStyle = {
          position: 'fixed',
          left: 0,
          right: 0,
          top: `${panelTop}px`,
          height: `${panelHeight}px`,
        };
      } else {
        mobileSheetStyle = {
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          height: `${panelHeight}px`,
        };
      }
    } else {
      const rect = toggleRef.current?.getBoundingClientRect();
      const aboveToggle =
        rect && typeof window !== 'undefined'
          ? Math.max(72, Math.ceil(window.innerHeight - rect.top + 10))
          : 96;
      mobileSheetStyle = {
        position: 'fixed',
        left: '8px',
        right: '8px',
        bottom: `${aboveToggle}px`,
        maxHeight: `min(440px, calc(100dvh - ${aboveToggle + 16}px))`,
      };
    }
  }

  const triggerButton = (
    <button
      ref={toggleRef}
      type="button"
      data-testid="room-chat-toggle"
      data-unread={unread}
      aria-label={unread > 0 ? `房间公屏，${unread} 条未读` : '房间公屏'}
      title="房间公屏"
      onClick={useMobileSheet ? () => onOpenChange(!open) : undefined}
      className={cn(
        'glass relative grid size-[48px] shrink-0 place-items-center rounded-full text-ivory-100 shadow-[var(--shadow-float)] transition hover:text-ivory-50 active:scale-95',
        open && 'ring-2 ring-gold/70',
      )}
    >
      <MessageCircle className="size-[19px]" strokeWidth={2.2} />
      {unread > 0 && (
        <span
          data-testid="room-chat-unread"
          className="tabular absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-bad px-1 font-mono text-[10px] font-bold text-ivory-50 ring-2 ring-base-950"
        >
          {unread > 9 ? '9+' : unread}
        </span>
      )}
    </button>
  );

  if (useMobileSheet) {
    return (
      <>
        {triggerButton}
        {open &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={sheetRef}
              data-testid="room-chat-panel"
              style={mobileSheetStyle}
              className={cn(
                'glass z-[60] flex flex-col overflow-hidden text-ivory-100 shadow-[var(--shadow-float)] outline-none',
                dock.keyboardOpen ? 'w-full rounded-t-2xl' : 'rounded-2xl',
              )}
            >
              <ChatBody
                messages={messages}
                selfId={selfId}
                muted={muted}
                onSend={onSend}
                onClose={() => onOpenChange(false)}
                onInputFocusChange={handleFocusChange}
                viewportKey={dock.height}
              />
            </div>,
            document.body,
          )}
      </>
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{triggerButton}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-testid="room-chat-panel"
          side="top"
          align="end"
          sideOffset={10}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="glass z-50 flex max-h-[min(460px,calc(100dvh-140px))] w-[min(360px,calc(100vw-16px))] flex-col overflow-hidden rounded-2xl text-ivory-100 shadow-[var(--shadow-float)] outline-none"
        >
          <ChatBody
            messages={messages}
            selfId={selfId}
            muted={muted}
            onSend={onSend}
            onClose={() => onOpenChange(false)}
            onInputFocusChange={handleFocusChange}
            viewportKey={dock.height}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ChatBody({
  messages,
  selfId,
  muted,
  onSend,
  onClose,
  onInputFocusChange,
  viewportKey,
}: {
  messages: readonly RoomChatMessage[];
  selfId: string | null;
  muted: ServerMuteCopy | null;
  onSend: (content: string) => string | null;
  onClose: () => void;
  onInputFocusChange: (focused: boolean) => void;
  viewportKey: number;
}) {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastId = messages[messages.length - 1]?.id;

  // 新消息到达、首次打开或软键盘高度变化时滚到底部，保证最新发言紧贴输入框上方
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId, viewportKey]);

  useEffect(() => {
    if (muted) return;
    // 仅桌面宽屏打开时自动聚焦；手机端等用户点输入框再弹键盘，避免挡住舞台
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 768;
    if (isDesktop) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [muted]);

  const canSend = !muted && draft.trim().length > 0;
  const submit = () => {
    if (!canSend) return;
    if (onSend(draft) !== null) setDraft('');
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-ivory-200/8 px-3 py-2">
        <MessageCircle className="size-4 text-gold" />
        <span className="text-[14px] font-bold">房间公屏</span>
        <span className="tabular font-mono text-[11px] text-ivory-200/45">{messages.length}</span>
        <div className="flex-1" />
        <button
          type="button"
          aria-label="收起公屏"
          onClick={onClose}
          className="grid size-8 place-items-center rounded-lg text-ivory-200/65 transition hover:text-ivory-50"
        >
          <X className="size-4" />
        </button>
      </div>

      {muted && (
        <div
          data-testid="room-chat-muted-banner"
          data-mute-reason={muted.kind}
          className={cn(
            'mx-3 mt-2 flex shrink-0 items-start gap-2 rounded-xl px-2.5 py-2 text-[12px] leading-relaxed ring-1',
            muted.kind === 'night' ? 'bg-nightlock/20 text-ivory-100 ring-nightlock/40' : 'bg-base-950/60 text-ivory-200/85 ring-ivory-200/15',
          )}
        >
          {muted.kind === 'night' ? (
            <Moon className="mt-0.5 size-3.5 shrink-0" />
          ) : muted.kind === 'dead' ? (
            <Ghost className="mt-0.5 size-3.5 shrink-0" />
          ) : (
            <VolumeX className="mt-0.5 size-3.5 shrink-0" />
          )}
          <span className="min-w-0">{muted.detail}</span>
        </div>
      )}

      <ol ref={listRef} data-testid="room-chat-list" className="flex min-h-[120px] flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden px-3 py-2.5">
        {messages.length === 0 ? (
          <li className="m-auto text-[12px] text-ivory-200/45">还没有消息，打个招呼吧</li>
        ) : (
          messages.map((m) => <ChatLine key={m.id} message={m} mine={m.playerId === selfId} />)
        )}
      </ol>

      <div className="flex shrink-0 items-center gap-2 border-t border-ivory-200/8 p-2">
        <input
          ref={inputRef}
          data-testid="room-chat-input"
          value={draft}
          maxLength={ROOM_CHAT_MAX_LENGTH}
          disabled={Boolean(muted)}
          placeholder={muted ? muted.badge : '说点什么，回车发送'}
          aria-label="公屏消息"
          enterKeyHint="send"
          autoComplete="off"
          onFocus={() => onInputFocusChange(true)}
          onBlur={() => onInputFocusChange(false)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          className="h-10 min-w-0 flex-1 rounded-xl bg-base-950/80 px-3 text-[16px] text-ivory-50 outline-none ring-1 ring-ivory-200/15 transition placeholder:text-ivory-200/35 focus:ring-2 focus:ring-gold disabled:opacity-60 md:text-[14px]"
        />
        {draft.length > ROOM_CHAT_MAX_LENGTH - 40 && (
          <span className="tabular shrink-0 font-mono text-[11px] text-warn">{ROOM_CHAT_MAX_LENGTH - draft.length}</span>
        )}
        <button
          type="button"
          data-testid="room-chat-send"
          aria-label="发送"
          disabled={!canSend}
          onPointerDown={(e) => e.preventDefault()}
          onClick={submit}
          className="grid size-10 shrink-0 place-items-center rounded-xl bg-gold text-base-950 transition hover:brightness-110 active:scale-95 disabled:bg-ivory-200/10 disabled:text-ivory-200/40 disabled:active:scale-100"
        >
          <Send className="size-4" strokeWidth={2.4} />
        </button>
      </div>
    </>
  );
}

function ChatLine({ message: m, mine }: { message: RoomChatMessage; mine: boolean }) {
  const tint = tintOf(m.colorIndex);
  return (
    <li className={cn('flex min-w-0 flex-col gap-0.5', mine && 'items-end')}>
      <span className="flex min-w-0 max-w-full items-center gap-1.5 text-[11px] text-ivory-200/55">
        <span className="size-1.5 shrink-0 rounded-full" style={{ background: tint.color }} />
        <AutoMarquee className="min-w-0 font-semibold" style={{ color: tint.color }}>
          {m.nickname}
        </AutoMarquee>
        {mine && <span className="shrink-0">（你）</span>}
        <span className="tabular shrink-0 font-mono">{timeOf(m.sentAt)}</span>
      </span>
      <span
        className={cn(
          'max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-1.5 text-[13px] leading-relaxed [overflow-wrap:anywhere]',
          mine ? 'rounded-tr-md bg-gold/15 text-ivory-50 ring-1 ring-gold/30' : 'rounded-tl-md bg-base-950/60 text-ivory-100 ring-1 ring-ivory-200/10',
        )}
      >
        {m.content}
      </span>
    </li>
  );
}
