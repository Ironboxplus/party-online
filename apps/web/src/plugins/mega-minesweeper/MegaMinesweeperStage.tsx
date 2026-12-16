// 插件：大屏多人竞技扫雷（2–12 人）。大厅选模式 / 雷区 → Canvas 实时扫雷（本地可变雷盘按增量更新）→ 战果复盘。
// 电脑：左键翻开、右键插旗、双击或中键数字快开、滚轮以鼠标为中心缩放、右键或空格拖动平移。
// 手机：翻开 / 插旗 / 拖动三种工具，单指拖动平移、双指捏合缩放，轻点数字快开，长按未翻开格 400ms 插旗。
// 声画反馈：开局 / 冠军播报（narration.ts），本人每次翻格 / 泛洪 / 插旗 / 误标 / 踩雷各有音效，踩雷另有屏震与红色冲击闪光；最后 5 秒心跳倒计时。
import {
  MEGA_MINESWEEPER_CURSOR_THROTTLE_MS,
  MEGA_MINESWEEPER_MAX_PLAYERS,
  MEGA_MINESWEEPER_MIN_PLAYERS,
  MEGA_MINESWEEPER_MODES,
  type MegaMinesweeperMode,
  type MegaMinesweeperPlayerView,
  type MegaMinesweeperSnapshot,
} from '@online/shared';
import { Bomb, Eye, Flag, Hourglass, LocateFixed, Move, Pickaxe, RotateCcw, Trophy, Zap, ZoomIn, ZoomOut } from 'lucide-react';
import { motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { AutoMarquee } from '../../components/AutoMarquee';
import { GoldButton, LobbyReadyStart } from '../../components/LobbyControls';
import { MemberSeat, seatVoiceOf } from '../../components/MemberSeat';
import { PhaseTimerBar } from '../../components/PhaseTimerBar';
import { isEditableTarget, useAnimationLoop, useCanvasSurface } from '../../lib/canvas-surface';
import { performBeats, useCountdownTicks, useSnapshotBeats } from '../../lib/stage-fx';
import { tintOf } from '../../lib/player-colors';
import { computePhaseClock, useServerNow } from '../../lib/time';
import { cn } from '../../lib/utils';
import type { PlatformClient } from '../../net/platform-client';
import type { GameStageProps } from '../types';
import { MinesweeperRenderer } from './board-render';
import { minesweeperBeats, minesweeperDeltaBeats } from './narration';
import {
  MINESWEEPER_END_REASON_ZH,
  MINESWEEPER_MODE_DETAIL_ZH,
  MINESWEEPER_MODE_SHORT_ZH,
  MINESWEEPER_MODE_ZH,
  MinesweeperBoardStore,
  canChord,
  cellAtPoint,
  clampCamera,
  durationLabel,
  homeCamera,
  isMegaMinesweeperSnapshot,
  multiplierLabel,
  neighborIndices,
  panBy,
  parseMinesweeperEvent,
  pinchCamera,
  playerById,
  presetSpec,
  presetTitle,
  presetsForMode,
  rankedPlayers,
  stunRemainingMs,
  winnersOf,
  zoomAt,
  type Camera,
  type MinesweeperHud,
  type ViewBox,
} from './view-model';

type Tool = 'reveal' | 'flag' | 'pan';

/** 长按插旗阈值（毫秒）。 */
const LONG_PRESS_MS = 400;
/** 长按进度环在按下多久后才出现，避免普通轻点闪一下。 */
const LONG_PRESS_RING_DELAY_MS = 110;
/** 手指移动超过这个距离（像素）视为拖动平移，不再算轻点。 */
const TOUCH_SLOP_PX = 8;
/** 鼠标右键移动超过这个距离（像素）视为拖动平移，不再插旗。 */
const MOUSE_SLOP_PX = 4;
const ZOOM_STEP = 1.25;

/**
 * 本人操作的音效与踩雷冲击：单独订阅、不回放积压增量（进房或重连时不把旧操作重新响一遍），
 * 只处理当前对局的 minesweeper_delta。
 */
function useMinesweeperCues(client: PlatformClient, myPlayerId: string, roundId: string | null) {
  useEffect(() => {
    if (!roundId) return;
    return client.onPluginEvent((e) => {
      const ev = parseMinesweeperEvent(e);
      if (ev?.type === 'delta' && ev.payload.roundId === roundId) performBeats(minesweeperDeltaBeats(ev.payload, myPlayerId));
    });
  }, [client, myPlayerId, roundId]);
}

/** 订阅顺序与 WebSocket 到达顺序一致：快照整盘重同步，随后（含懒加载空窗期积压的）增量逐条套用。 */
function useMinesweeperSync(client: PlatformClient, store: MinesweeperBoardStore) {
  useEffect(() => {
    let last: unknown = null;
    const sync = () => {
      const snap = client.getState().snapshot;
      if (!snap || snap === last) return;
      last = snap;
      if (isMegaMinesweeperSnapshot(snap.game, snap.room)) store.syncSnapshot(snap.game);
    };
    sync();
    const offState = client.subscribe(sync);
    const offPlugin = client.onPluginEvent(
      (e) => {
        const ev = parseMinesweeperEvent(e);
        if (ev) store.applyEvent(ev);
      },
      { replaySinceSnapshot: true },
    );
    return () => {
      offState();
      offPlugin();
    };
  }, [client, store]);
}

export function MegaMinesweeperStage({ snapshot: s, room, client, voice, clockOffsetMs, busy, footerDock }: GameStageProps<MegaMinesweeperSnapshot>) {
  const isHost = room.hostPlayerId === s.myPlayerId;
  const store = useMemo(() => new MinesweeperBoardStore(), []);
  useMinesweeperSync(client, store);
  const hud = useSyncExternalStore(store.subscribe, store.getHud);
  useSnapshotBeats(s, minesweeperBeats);
  useMinesweeperCues(client, s.myPlayerId, s.phase === 'PLAYING' ? s.roundId : null);
  useCountdownTicks(s.phaseEndsAt, clockOffsetMs, s.phase === 'PLAYING');
  return (
    <div data-testid="minesweeper-phase" data-phase={s.phase} data-mode={s.config.mode} className="relative flex h-full min-h-0 flex-col">
      {s.phase === 'LOBBY' ? (
        <MinesweeperLobby s={s} room={room} client={client} voice={voice} busy={busy} isHost={isHost} footerDock={footerDock} />
      ) : (
        <MinesweeperArena s={s} hud={hud} store={store} client={client} clockOffsetMs={clockOffsetMs} busy={busy} isHost={isHost} footerDock={footerDock} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 大厅

function MinesweeperLobby({
  s,
  room,
  client,
  voice,
  busy,
  isHost,
  footerDock,
}: {
  s: MegaMinesweeperSnapshot;
  room: GameStageProps<MegaMinesweeperSnapshot>['room'];
  client: PlatformClient;
  voice: GameStageProps<MegaMinesweeperSnapshot>['voice'];
  busy: boolean;
  isHost: boolean;
  footerDock: ReactNode;
}) {
  const me = room.members.find((m) => m.playerId === s.myPlayerId);
  const mode = s.config.mode;
  const count = room.members.length;
  const configure = (next: MegaMinesweeperMode, boardPreset?: string) => client.gameCommand('configure_game', boardPreset ? { mode: next, boardPreset } : { mode: next });
  const prompt =
    count < MEGA_MINESWEEPER_MIN_PLAYERS
      ? `大屏扫雷需要 ${MEGA_MINESWEEPER_MIN_PLAYERS}–${MEGA_MINESWEEPER_MAX_PLAYERS} 人，邀请好友加入房间`
      : count > MEGA_MINESWEEPER_MAX_PLAYERS
        ? `最多 ${MEGA_MINESWEEPER_MAX_PLAYERS} 人同场`
        : isHost
          ? '选好模式和雷区，等大家准备后开局'
          : '准备好就点「准备」，房主开局后立即开扫';
  return (
    <>
      <main className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 md:px-6 md:py-6">
        <div className="mx-auto flex max-w-[900px] flex-col gap-5">
          <section aria-label="成员" className="rounded-2xl bg-base-900/70 p-3 ring-1 ring-ivory-200/8">
            <div className="mb-2 text-[12px] text-ivory-200/60">
              成员 {count}/{MEGA_MINESWEEPER_MAX_PLAYERS}
            </div>
            <div className="flex flex-wrap justify-center gap-x-1 gap-y-3">
              {room.members.map((m) => (
                <MemberSeat key={m.playerId} member={m} isMe={m.playerId === s.myPlayerId} size="sm" voice={seatVoiceOf(m, voice.activeSpeakerIds)} ready={m.isReady} />
              ))}
            </div>
          </section>

          <section aria-label="模式" className="flex flex-col gap-2">
            <h2 className="text-[13px] font-semibold tracking-wider text-ivory-200/65">模式{isHost ? '' : '（房主选择）'}</h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {MEGA_MINESWEEPER_MODES.map((m) => {
                const active = mode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    data-testid={`minesweeper-mode-${m}`}
                    aria-pressed={active}
                    disabled={!isHost || busy}
                    onClick={() => configure(m)}
                    className={cn(
                      'flex min-h-[64px] min-w-0 flex-col items-start gap-1 rounded-xl px-3 py-2 text-left ring-1 transition disabled:cursor-default',
                      active ? 'bg-gold/15 ring-gold/70' : 'bg-base-950/55 ring-ivory-200/12 enabled:hover:bg-base-800',
                    )}
                  >
                    <span className={cn('flex items-center gap-1.5 text-[14px] font-bold', active ? 'text-gold' : 'text-ivory-50')}>
                      {m === 'territory' ? <Flag className="size-4" /> : <Zap className="size-4" />}
                      {MINESWEEPER_MODE_ZH[m]}
                    </span>
                    <span className="text-[12px] leading-snug text-ivory-200/65">{MINESWEEPER_MODE_DETAIL_ZH[m]}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section aria-label="雷区" className="flex flex-col gap-2">
            <h2 className="text-[13px] font-semibold tracking-wider text-ivory-200/65">雷区 · 限时 {durationLabel(s.config.durationSec)}</h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {presetsForMode(mode).map((p) => {
                const active = s.config.boardPreset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`minesweeper-preset-${p.id}`}
                    aria-pressed={active}
                    disabled={!isHost || busy}
                    onClick={() => configure(mode, p.id)}
                    className={cn(
                      'flex min-h-[52px] min-w-0 items-center justify-between gap-2 rounded-xl px-3 py-2 text-left ring-1 transition disabled:cursor-default',
                      active ? 'bg-gold/15 ring-gold/70' : 'bg-base-950/55 ring-ivory-200/12 enabled:hover:bg-base-800',
                    )}
                  >
                    <AutoMarquee className={cn('text-[14px] font-bold', active ? 'text-gold' : 'text-ivory-50')}>{presetTitle(p.id)}</AutoMarquee>
                    <span className="tabular shrink-0 text-[12px] text-ivory-200/65">{presetSpec(p)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section aria-label="操作速览" className="grid grid-cols-1 gap-2 text-[12px] leading-relaxed text-ivory-200/75 sm:grid-cols-2">
            <p className="rounded-xl bg-base-950/50 px-3 py-2 ring-1 ring-ivory-200/8">
              <span className="font-semibold text-ivory-50">手机：</span>底部切换「翻开 / 插旗 / 拖动」；单指拖动平移，双指捏合缩放；轻点数字快开，长按未翻开格插旗。
            </p>
            <p className="rounded-xl bg-base-950/50 px-3 py-2 ring-1 ring-ivory-200/8">
              <span className="font-semibold text-ivory-50">电脑：</span>左键翻开，右键插旗；双击或中键数字快开；滚轮缩放，右键或按住空格拖动平移。
            </p>
          </section>
        </div>
      </main>
      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="mx-auto flex max-w-[900px] flex-col gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <p className="line-clamp-2 min-w-0 flex-1 text-[12.5px] leading-snug text-ivory-200/85">{prompt}</p>
            <div className="shrink-0">{footerDock}</div>
          </div>
          <LobbyReadyStart
            room={room}
            myPlayerId={s.myPlayerId}
            minPlayers={MEGA_MINESWEEPER_MIN_PLAYERS}
            maxPlayers={MEGA_MINESWEEPER_MAX_PLAYERS}
            busy={busy}
            onToggleReady={() => client.send({ event: 'toggle_ready', ready: !(me?.isReady ?? false) })}
            onStart={() => client.gameCommand('start_round', {})}
          />
        </div>
      </footer>
    </>
  );
}

// ------------------------------------------------------------------ 对局 / 复盘

type Gesture =
  | { readonly kind: 'none' }
  | { readonly kind: 'mouse-left'; readonly id: number }
  | { readonly kind: 'mouse-right'; readonly id: number; readonly startX: number; readonly startY: number; lastX: number; lastY: number; panning: boolean }
  | { readonly kind: 'mouse-pan'; readonly id: number; lastX: number; lastY: number }
  | { readonly kind: 'touch'; readonly id: number; readonly startX: number; readonly startY: number; lastX: number; lastY: number; panning: boolean; longFired: boolean }
  | {
      readonly kind: 'pinch';
      readonly startCam: Camera;
      readonly startMid: { readonly x: number; readonly y: number };
      readonly startDist: number;
    };

interface Pt {
  readonly x: number;
  readonly y: number;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function MinesweeperArena({
  s,
  hud,
  store,
  client,
  clockOffsetMs,
  busy,
  isHost,
  footerDock,
}: {
  s: MegaMinesweeperSnapshot;
  hud: MinesweeperHud;
  store: MinesweeperBoardStore;
  client: PlatformClient;
  clockOffsetMs: number;
  busy: boolean;
  isHost: boolean;
  footerDock: ReactNode;
}) {
  const serverNow = useServerNow(clockOffsetMs, 250);
  const playing = s.phase === 'PLAYING';
  const me = playerById(hud.players, s.myPlayerId);
  const participant = me !== null;
  const stunMs = playing ? stunRemainingMs(me, serverNow) : 0;
  const [tool, setTool] = useState<Tool>('reveal');
  const [stunNudge, setStunNudge] = useState(0);

  // 事件回调与渲染循环读取的最新值
  const live = useRef({ s, hud, participant, tool, clockOffsetMs });
  live.current = { s, hud, participant, tool, clockOffsetMs };

  const renderer = useMemo(() => new MinesweeperRenderer(() => live.current.s.myPlayerId), []);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camRef = useRef<Camera | null>(null);
  const camKey = useRef('');
  const needsDraw = useRef(true);
  const lastVersion = useRef(-1);
  const hoverRef = useRef<number | null>(null);
  const pressedRef = useRef<number | null>(null);
  const numberDownRef = useRef<number | null>(null);
  const longPressRef = useRef<{ x: number; y: number; start: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const gesture = useRef<Gesture>({ kind: 'none' });
  const touches = useRef(new Map<number, Pt>());
  const spaceHeld = useRef(false);

  const surface = useCanvasSurface(canvasRef, (sf) => {
    if (camRef.current) camRef.current = clampCamera(camRef.current, { w: sf.w, h: sf.h, cols: store.cols, rows: store.rows });
    needsDraw.current = true;
  });

  const view = useCallback((): ViewBox => ({ w: surface.current.w, h: surface.current.h, cols: store.cols, rows: store.rows }), [surface, store]);
  const setCam = useCallback((next: Camera) => {
    camRef.current = next;
    needsDraw.current = true;
  }, []);

  // ---------------------------------------------------------------- 光标同步（阵地战，节流且只在换格时发送）
  const cursorSignal = useRef<{ last: number; timer: ReturnType<typeof setTimeout> | null; pending: { row: number; col: number } | null; sentKey: string }>({
    last: 0,
    timer: null,
    pending: null,
    sentKey: '',
  });
  const flushCursor = useCallback(() => {
    const st = cursorSignal.current;
    st.timer = null;
    const { s: snap, participant: inRound } = live.current;
    const p = st.pending;
    if (!p || snap.phase !== 'PLAYING' || snap.config.mode !== 'territory' || !snap.roundId || !inRound) return;
    const key = `${snap.roundId}:${p.row}:${p.col}`;
    if (key === st.sentKey) return;
    st.sentKey = key;
    st.last = performance.now();
    client.gameSignal('move_cursor', { roundId: snap.roundId, row: p.row, col: p.col });
  }, [client]);
  const sendCursor = useCallback(
    (row: number, col: number) => {
      const st = cursorSignal.current;
      st.pending = { row, col };
      if (st.timer !== null) return;
      const wait = MEGA_MINESWEEPER_CURSOR_THROTTLE_MS - (performance.now() - st.last);
      if (wait <= 0) flushCursor();
      else st.timer = setTimeout(flushCursor, wait);
    },
    [flushCursor],
  );
  useEffect(
    () => () => {
      const t = cursorSignal.current.timer;
      if (t !== null) clearTimeout(t);
      const lp = longPressRef.current;
      if (lp) clearTimeout(lp.timer);
    },
    [],
  );

  // ---------------------------------------------------------------- 格子操作（本地先按权威数据过滤无效点击，服务端仍做最终判定）
  const act = useCallback(
    (kind: 'reveal' | 'flag' | 'chord', idx: number) => {
      const { s: snap, hud: h, participant: inRound, clockOffsetMs: offset } = live.current;
      if (snap.phase !== 'PLAYING' || !snap.roundId || !inRound) return;
      const cols = store.cols;
      const row = Math.floor(idx / cols);
      const col = idx % cols;
      const cell = store.cells[idx];
      if (!cell) return;
      if (stunRemainingMs(playerById(h.players, snap.myPlayerId), Date.now() + offset) > 0) {
        setStunNudge((n) => n + 1);
        return;
      }
      if (kind === 'chord') {
        if (!canChord(store.cells, idx, cols, store.rows)) {
          renderer.fx.deny(
            neighborIndices(idx, cols, store.rows).filter((n) => store.cells[n]?.s === 'H'),
            performance.now(),
          );
          needsDraw.current = true;
          return;
        }
        client.gameCommand('chord_reveal', { roundId: snap.roundId, row, col });
      } else {
        if (cell.s !== 'H') return;
        client.gameCommand(kind === 'reveal' ? 'reveal_cell' : 'toggle_flag', { roundId: snap.roundId, row, col });
      }
      sendCursor(row, col);
    },
    [client, renderer, sendCursor, store],
  );

  const isNumberCell = (idx: number) => {
    const c = store.cells[idx];
    return c !== undefined && c.s === 'R' && c.n > 0;
  };

  // ---------------------------------------------------------------- 缩放按钮 / 快捷键
  const zoomBy = useCallback(
    (factor: number) => {
      const cam = camRef.current;
      const v = view();
      if (!cam || v.w <= 0) return;
      setCam(zoomAt(cam, cam.zoom * factor, v.w / 2, v.h / 2, v));
    },
    [setCam, view],
  );
  const resetView = useCallback(() => {
    const v = view();
    if (v.w <= 0) return;
    setCam(homeCamera(v, store.recommendedStart));
  }, [setCam, store, view]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === ' ' || e.key === 'Spacebar') {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        if (!spaceHeld.current) {
          spaceHeld.current = true;
          if (canvasRef.current) canvasRef.current.style.cursor = 'grab';
        }
        return;
      }
      if (e.key === '+' || e.key === '=') zoomBy(ZOOM_STEP);
      else if (e.key === '-' || e.key === '_') zoomBy(1 / ZOOM_STEP);
      else if (e.key === '0') resetView();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== ' ' && e.key !== 'Spacebar') return;
      spaceHeld.current = false;
      if (canvasRef.current) canvasRef.current.style.cursor = '';
    };
    const resetPointers = () => {
      spaceHeld.current = false;
      if (canvasRef.current) canvasRef.current.style.cursor = '';
      touches.current.clear();
      gesture.current = { kind: 'none' };
      numberDownRef.current = null;
      if (longPressRef.current) {
        clearTimeout(longPressRef.current.timer);
        longPressRef.current = null;
      }
      setPressed(null);
      needsDraw.current = true;
    };
    const onVisibility = () => {
      if (document.hidden) resetPointers();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', resetPointers);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', resetPointers);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [resetView, zoomBy]);

  // 滚轮缩放：React 的 wheel 监听是被动的，无法阻止页面滚动，这里直接挂原生非被动监听
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cam = camRef.current;
      const v = view();
      if (!cam || v.w <= 0) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? v.h : 1;
      const rect = canvas.getBoundingClientRect();
      setCam(zoomAt(cam, cam.zoom * Math.exp(-e.deltaY * unit * 0.0018), e.clientX - rect.left, e.clientY - rect.top, v));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [setCam, view]);

  // ---------------------------------------------------------------- 指针：鼠标 / 触控 / 双指
  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvasRef.current?.getBoundingClientRect();
    return r ? { x: e.clientX - r.left, y: e.clientY - r.top } : { x: 0, y: 0 };
  };
  const cellAt = (p: Pt) => (camRef.current ? cellAtPoint(camRef.current, p.x, p.y, store.cols, store.rows) : null);
  const setPressed = (idx: number | null) => {
    if (pressedRef.current === idx) return;
    pressedRef.current = idx;
    needsDraw.current = true;
  };
  const cancelLongPress = () => {
    const lp = longPressRef.current;
    if (!lp) return;
    clearTimeout(lp.timer);
    longPressRef.current = null;
    needsDraw.current = true;
  };
  const updateHover = (p: Pt | null) => {
    const hit = p ? cellAt(p) : null;
    const idx = hit?.idx ?? null;
    if (hoverRef.current === idx) return;
    hoverRef.current = idx;
    needsDraw.current = true;
    if (hit) sendCursor(hit.row, hit.col);
  };
  const tap = (p: Pt) => {
    const hit = cellAt(p);
    if (!hit) return;
    sendCursor(hit.row, hit.col);
    const t = live.current.tool;
    if (t === 'pan') return;
    const c = store.cells[hit.idx];
    if (!c) return;
    if (c.s === 'H') act(t === 'flag' ? 'flag' : 'reveal', hit.idx);
    else if (c.s === 'R' && c.n > 0) act('chord', hit.idx);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = local(e);
    if (e.pointerType === 'mouse') {
      if (e.button === 1) {
        e.preventDefault();
        const hit = cellAt(p);
        if (hit && isNumberCell(hit.idx)) act('chord', hit.idx);
        return;
      }
      if (e.button !== 0 && e.button !== 2) return;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      if (e.button === 2) {
        gesture.current = { kind: 'mouse-right', id: e.pointerId, startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, panning: false };
        return;
      }
      if (spaceHeld.current || live.current.tool === 'pan') {
        gesture.current = { kind: 'mouse-pan', id: e.pointerId, lastX: p.x, lastY: p.y };
        e.currentTarget.style.cursor = 'grabbing';
        return;
      }
      const hit = cellAt(p);
      gesture.current = { kind: 'mouse-left', id: e.pointerId };
      numberDownRef.current = hit && isNumberCell(hit.idx) ? hit.idx : null;
      setPressed(numberDownRef.current);
      return;
    }
    // 触控 / 手写笔
    e.currentTarget.setPointerCapture?.(e.pointerId);
    touches.current.set(e.pointerId, p);
    numberDownRef.current = null;
    if (touches.current.size === 1) {
      gesture.current = { kind: 'touch', id: e.pointerId, startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, panning: false, longFired: false };
      const hit = cellAt(p);
      if (!hit) return;
      const c = store.cells[hit.idx];
      if (c?.s === 'H' && live.current.participant && live.current.s.phase === 'PLAYING' && live.current.tool !== 'pan') {
        const id = e.pointerId;
        const target = hit.idx;
        longPressRef.current = {
          x: p.x,
          y: p.y,
          start: performance.now(),
          timer: setTimeout(() => {
            const g = gesture.current;
            longPressRef.current = null;
            needsDraw.current = true;
            if (g.kind !== 'touch' || g.id !== id || g.panning) return;
            g.longFired = true;
            act('flag', target);
            navigator.vibrate?.(15);
          }, LONG_PRESS_MS),
        };
      } else if (c && c.s === 'R' && c.n > 0) {
        setPressed(hit.idx);
      }
      return;
    }
    if (touches.current.size === 2 && camRef.current) {
      cancelLongPress();
      setPressed(null);
      const [a, b] = [...touches.current.values()] as [Pt, Pt];
      gesture.current = { kind: 'pinch', startCam: camRef.current, startMid: midpoint(a, b), startDist: dist(a, b) };
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = local(e);
    const g = gesture.current;
    const cam = camRef.current;
    if (e.pointerType === 'mouse') {
      if (g.kind === 'none' || g.kind === 'mouse-left') updateHover(p);
      if (!cam) return;
      if (g.kind === 'mouse-right' && g.id === e.pointerId) {
        if (!g.panning && dist(p, { x: g.startX, y: g.startY }) > MOUSE_SLOP_PX) {
          g.panning = true;
          e.currentTarget.style.cursor = 'grabbing';
        }
        if (g.panning) setCam(panBy(cam, p.x - g.lastX, p.y - g.lastY, view()));
        g.lastX = p.x;
        g.lastY = p.y;
      } else if (g.kind === 'mouse-pan' && g.id === e.pointerId) {
        setCam(panBy(cam, p.x - g.lastX, p.y - g.lastY, view()));
        g.lastX = p.x;
        g.lastY = p.y;
      }
      return;
    }
    if (!touches.current.has(e.pointerId)) return;
    touches.current.set(e.pointerId, p);
    if (!cam) return;
    if (g.kind === 'touch' && g.id === e.pointerId) {
      if (g.longFired) return;
      if (!g.panning && dist(p, { x: g.startX, y: g.startY }) > TOUCH_SLOP_PX) {
        g.panning = true;
        cancelLongPress();
        setPressed(null);
      }
      if (g.panning) setCam(panBy(cam, p.x - g.lastX, p.y - g.lastY, view()));
      g.lastX = p.x;
      g.lastY = p.y;
    } else if (g.kind === 'pinch') {
      const [a, b] = [...touches.current.values()] as [Pt, Pt];
      if (a && b) setCam(pinchCamera(g.startCam, g.startMid, g.startDist, midpoint(a, b), dist(a, b), view()));
    }
  };

  const endPointer = (e: ReactPointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    const p = local(e);
    const g = gesture.current;
    if (e.pointerType === 'mouse') {
      if (g.kind === 'none' || !('id' in g) || g.id !== e.pointerId) return;
      gesture.current = { kind: 'none' };
      e.currentTarget.style.cursor = spaceHeld.current ? 'grab' : '';
      setPressed(null);
      if (cancelled) return;
      const hit = cellAt(p);
      if (!hit) return;
      // 左键跟随当前工具：选了「插旗」时左键插旗，不会误翻；右键始终插旗
      if (g.kind === 'mouse-left' && store.cells[hit.idx]?.s === 'H') act(live.current.tool === 'flag' ? 'flag' : 'reveal', hit.idx);
      else if (g.kind === 'mouse-right' && !g.panning && store.cells[hit.idx]?.s === 'H') act('flag', hit.idx);
      return;
    }
    if (!touches.current.delete(e.pointerId)) return;
    if (g.kind === 'touch' && g.id === e.pointerId) {
      cancelLongPress();
      setPressed(null);
      gesture.current = { kind: 'none' };
      if (!cancelled && !g.panning && !g.longFired) tap(p);
      return;
    }
    if (g.kind === 'pinch') {
      const rest = [...touches.current.entries()][0];
      // 双指松开一指：剩下的手指继续平移，不会误触成轻点
      gesture.current = rest ? { kind: 'touch', id: rest[0], startX: rest[1].x, startY: rest[1].y, lastX: rest[1].x, lastY: rest[1].y, panning: true, longFired: false } : { kind: 'none' };
    }
  };

  const onDoubleClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const hit = cellAt(local(e));
    // 只对第一次按下时就已是数字的格子快开：双击未翻开格不会顺带触发快开
    if (hit && hit.idx === numberDownRef.current) act('chord', hit.idx);
  };

  // ---------------------------------------------------------------- 渲染循环
  const colorMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of hud.players) m.set(p.playerId, p.colorIndex);
    return m;
  }, [hud.players]);
  const colorMapRef = useRef(colorMap);
  colorMapRef.current = colorMap;
  useEffect(() => {
    needsDraw.current = true;
  }, [colorMap, s.phase]);

  useAnimationLoop(true, (now, dt) => {
    const canvas = canvasRef.current;
    const sf = surface.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || sf.w <= 0 || sf.h <= 0) return;
    const { s: snap, hud: h, clockOffsetMs: offset } = live.current;
    const v = view();
    const key = `${store.roundId ?? ''}|${store.cols}x${store.rows}`;
    if (!camRef.current || camKey.current !== key) {
      camKey.current = key;
      camRef.current = homeCamera(v, store.recommendedStart);
      renderer.fx.clear();
      renderer.resetCursors();
      needsDraw.current = true;
    }
    const fxs = store.takeFx();
    for (const fx of fxs) renderer.fx.push(fx, store.cols, now);
    const mine = playerById(h.players, snap.myPlayerId);
    const stunned = snap.phase === 'PLAYING' && stunRemainingMs(mine, Date.now() + offset) > 0;
    const lp = longPressRef.current;
    const lpProgress = lp ? (now - lp.start - LONG_PRESS_RING_DELAY_MS) / (LONG_PRESS_MS - LONG_PRESS_RING_DELAY_MS) : 0;
    const longPress = lp && lpProgress > 0 ? { x: lp.x, y: lp.y, progress: Math.min(1, lpProgress) } : null;
    const rs = store.recommendedStart;
    const recommendedStart = snap.phase === 'PLAYING' && rs && store.cells[rs.row * store.cols + rs.col]?.s === 'H' ? rs : null;
    const scene = {
      cols: store.cols,
      rows: store.rows,
      cells: store.cells,
      colorOf: (pid: string) => colorMapRef.current.get(pid) ?? 0,
      revealedMines: store.revealedMines,
      cursors: store.cursors,
      recommendedStart,
      myColorIndex: mine?.colorIndex ?? 0,
      hoverIdx: snap.phase === 'PLAYING' ? hoverRef.current : null,
      pressedIdx: pressedRef.current,
      stunned,
      longPress,
    };
    const animating = renderer.animating(scene) || fxs.length > 0 || lp !== null;
    if (!needsDraw.current && store.version === lastVersion.current && !animating) return;
    needsDraw.current = false;
    lastVersion.current = store.version;
    renderer.draw(ctx, sf, camRef.current, scene, now, dt);
  });

  // ---------------------------------------------------------------- 布局
  const clock = computePhaseClock(s.phaseStartedAt, s.phaseEndsAt, serverNow);
  const ranked = rankedPlayers(hud.players);
  const noBoard = store.cells.length === 0;

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row md:gap-3 md:p-3">
        {playing ? (
          <Leaderboard players={ranked} hud={hud} myPlayerId={s.myPlayerId} serverNow={serverNow} clock={clock} footerDock={footerDock} />
        ) : (
          <ResultPanel s={s} />
        )}
        <div className="relative min-h-[240px] min-w-0 flex-1 touch-none select-none overflow-hidden md:rounded-2xl md:ring-1 md:ring-ivory-200/10">
          <canvas
            ref={canvasRef}
            data-testid="minesweeper-canvas"
            aria-label={playing ? '雷区：点击翻开、右键或长按插旗、双指缩放' : '雷区复盘：拖动查看全部雷位'}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => endPointer(e, false)}
            onPointerCancel={(e) => endPointer(e, true)}
            onLostPointerCapture={(e) => endPointer(e, true)}
            onPointerLeave={(e) => {
              if (e.pointerType === 'mouse') updateHover(null);
            }}
            onMouseDown={(e) => {
              // 阻止中键自动滚动
              if (e.button === 1) e.preventDefault();
            }}
            onDoubleClick={onDoubleClick}
            onContextMenu={(e) => e.preventDefault()}
            className="block size-full touch-none select-none"
          />
          {playing && hud.mode === 'race' && <RaceProgress players={ranked} myPlayerId={s.myPlayerId} />}
          {playing && hud.mode === 'territory' && <TerritoryBar players={ranked} progress={hud.progress?.progressPercent ?? 0} />}
          {playing && stunMs > 0 && (
            <motion.div
              key={stunNudge}
              data-testid="minesweeper-stun-overlay"
              role="status"
              initial={stunNudge > 0 ? { x: 0 } : false}
              animate={stunNudge > 0 ? { x: [0, -8, 8, -5, 5, 0] } : undefined}
              transition={{ duration: 0.35 }}
              className="pointer-events-none absolute inset-x-0 top-[22%] mx-auto flex w-max max-w-[90%] items-center gap-2 rounded-2xl bg-[#3a0d0a]/90 px-4 py-2.5 text-[#ffd4c4] shadow-[0_0_32px_rgba(220,38,38,0.45)] ring-1 ring-[#f87171]/60"
            >
              <Zap className="size-5 shrink-0 text-[#fca5a5]" />
              <span className="text-[14px] font-bold">踩雷眩晕中</span>
              <span className="tabular font-mono text-[20px] font-black text-ivory-50">{Math.ceil(stunMs / 1000)}</span>
              <span className="text-[12px]">秒后可继续操作</span>
            </motion.div>
          )}
          {playing && !participant && (
            <span className="pointer-events-none absolute left-2 top-10 flex h-7 items-center gap-1 rounded-full bg-base-950/85 px-2.5 text-[12px] text-ivory-100 ring-1 ring-ivory-200/20">
              <Eye className="size-3.5" />
              你未参与本局，正在观战
            </span>
          )}
          {noBoard && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center px-6 text-center text-[13px] leading-relaxed text-ivory-200/70">
              {hud.mode === 'race' ? '竞速赛每人一张独立雷盘，观战时只能看到上方进度。' : '雷区加载中…'}
            </div>
          )}
        </div>
      </div>

      {playing ? (
        <ToolBar tool={tool} onTool={setTool} onZoomIn={() => zoomBy(ZOOM_STEP)} onZoomOut={() => zoomBy(1 / ZOOM_STEP)} onReset={resetView} />
      ) : (
        <ResultFooter s={s} client={client} busy={busy} isHost={isHost} footerDock={footerDock} onZoomIn={() => zoomBy(ZOOM_STEP)} onZoomOut={() => zoomBy(1 / ZOOM_STEP)} onReset={resetView} />
      )}
    </>
  );
}

// ------------------------------------------------------------------ 排行榜（手机顶部紧凑条 / 电脑右侧栏，同一元素按断点换排布）

function Leaderboard({
  players,
  hud,
  myPlayerId,
  serverNow,
  clock,
  footerDock,
}: {
  players: readonly MegaMinesweeperPlayerView[];
  hud: MinesweeperHud;
  myPlayerId: string;
  serverNow: number;
  clock: ReturnType<typeof computePhaseClock>;
  footerDock: ReactNode;
}) {
  const me = playerById(players, myPlayerId);
  const race = hud.mode === 'race';
  return (
    <aside
      data-testid="minesweeper-leaderboard"
      aria-label="排行榜"
      className="order-first flex shrink-0 flex-col gap-1.5 border-b bg-base-950/75 px-3 py-1.5 md:order-last md:w-[300px] md:gap-3 md:overflow-hidden md:rounded-2xl md:border md:p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="hidden h-7 shrink-0 items-center gap-1 rounded-full bg-gold/15 px-2 text-[12px] font-semibold text-gold ring-1 ring-gold/40 sm:flex">
          {race ? <Zap className="size-3.5" /> : <Flag className="size-3.5" />}
          {MINESWEEPER_MODE_SHORT_ZH[hud.mode]}
        </span>
        <div data-testid="minesweeper-countdown" className="flex min-w-[96px] flex-1 items-center gap-2">
          <PhaseTimerBar clock={clock} accentClass="bg-gold" />
        </div>
        <span data-testid="minesweeper-mines-left" className="tabular flex h-7 shrink-0 items-center gap-1 rounded-full bg-base-900/90 px-2 text-[12px] text-ivory-100 ring-1 ring-ivory-200/15">
          <Bomb className="size-3.5 text-[#f87171]" />
          剩 {hud.progress?.remainingMines ?? '—'} 雷
        </span>
        {me && (
          <span className="tabular hidden h-7 shrink-0 items-center gap-1 rounded-full bg-amber/15 px-2 text-[12px] font-semibold text-amber ring-1 ring-amber/40 sm:flex">
            连击 {multiplierLabel(me.comboMultiplier)}
          </span>
        )}
        <div className="ml-auto shrink-0">{footerDock}</div>
      </div>
      <ol className="flex min-w-0 gap-1.5 overflow-x-auto overflow-y-hidden pb-0.5 md:min-h-0 md:flex-1 md:flex-col md:overflow-y-auto md:overflow-x-hidden">
        {players.map((p) => {
          const isMe = p.playerId === myPlayerId;
          const stunned = stunRemainingMs(p, serverNow) > 0;
          const tint = tintOf(p.colorIndex);
          return (
            <li
              key={p.playerId}
              data-testid={`minesweeper-rank-${p.playerId}`}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-xl px-2 py-1 ring-1 md:flex-col md:items-stretch md:gap-1 md:py-1.5',
                isMe ? 'bg-gold/10 ring-gold/45' : 'bg-base-900/80 ring-ivory-200/10',
              )}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="tabular w-4 shrink-0 text-center font-mono text-[12px] font-bold text-ivory-200/70">{p.rank}</span>
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: tint.color }} />
                <AutoMarquee className="max-w-[64px] text-[12px] font-semibold text-ivory-50 md:max-w-none md:flex-1 md:text-[13px]">{p.nickname}</AutoMarquee>
                {stunned && <Zap className="size-3.5 shrink-0 text-[#f87171]" aria-label="眩晕中" />}
                {race && p.finishedAt !== null && <Trophy className="size-3.5 shrink-0 text-gold" aria-label="已清盘" />}
                <span className="tabular shrink-0 font-mono text-[13px] font-bold text-ivory-50 md:ml-auto">{p.score}</span>
                {p.comboMultiplier > 1 && <span className="tabular shrink-0 text-[11px] font-semibold text-amber md:hidden">{multiplierLabel(p.comboMultiplier)}</span>}
              </div>
              <div className="hidden min-w-0 items-center gap-2 pl-[22px] text-[11px] text-ivory-200/60 md:flex">
                <span>占领 {p.safeCellsClaimed}</span>
                <span>排雷 {p.flagsCorrect}</span>
                {p.minesHit > 0 && <span className="text-[#fca5a5]">踩雷 {p.minesHit}</span>}
                <span className="ml-auto text-amber">{multiplierLabel(p.comboMultiplier)}</span>
              </div>
              {race && (
                <div className="hidden h-1.5 overflow-hidden rounded-full bg-ivory-200/10 md:block">
                  <span className="block h-full rounded-full" style={{ width: `${Math.round(p.progressPercent)}%`, background: tint.color }} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

/** 竞速赛：全员进度轨道（只有百分比，不含任何格子信息）。 */
function RaceProgress({ players, myPlayerId }: { players: readonly MegaMinesweeperPlayerView[]; myPlayerId: string }) {
  return (
    <div data-testid="minesweeper-race-progress" aria-label="全员清盘进度" className="pointer-events-none absolute inset-x-2 top-2 rounded-xl bg-base-950/80 px-3 pb-1.5 pt-1 ring-1 ring-ivory-200/12">
      <div className="mb-1 flex items-center justify-between text-[11px] text-ivory-200/65">
        <span>清盘进度</span>
        <span>率先到达终点者夺冠</span>
      </div>
      <div className="relative h-5">
        <div className="absolute inset-x-2 top-1/2 h-1 -translate-y-1/2 rounded-full bg-ivory-200/12" />
        {players.map((p) => {
          const pct = Math.max(0, Math.min(100, p.progressPercent));
          const isMe = p.playerId === myPlayerId;
          return (
            <span
              key={p.playerId}
              className={cn('absolute top-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full text-[9px] font-black text-base-950 ring-2', isMe ? 'z-10 size-5 ring-ivory-50' : 'size-4 ring-base-950')}
              style={{ left: `calc(8px + (100% - 16px) * ${pct / 100})`, background: tintOf(p.colorIndex).color, transition: 'left 0.3s ease-out' }}
              title={`${p.nickname} ${Math.round(pct)}%`}
            >
              {p.rank}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** 阵地战：各玩家占领安全格的占比色带 + 雷盘整体进度。 */
function TerritoryBar({ players, progress }: { players: readonly MegaMinesweeperPlayerView[]; progress: number }) {
  return (
    <div data-testid="minesweeper-territory-bar" aria-label="阵地占领" className="pointer-events-none absolute inset-x-2 top-2 flex items-center gap-2 rounded-full bg-base-950/75 px-2 py-1 ring-1 ring-ivory-200/12">
      <div className="flex h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-ivory-200/10">
        {players.map((p) =>
          p.progressPercent > 0 ? <span key={p.playerId} className="h-full" style={{ width: `${p.progressPercent}%`, background: tintOf(p.colorIndex).color }} /> : null,
        )}
      </div>
      <span className="tabular shrink-0 font-mono text-[11px] text-ivory-100">{Math.round(progress)}%</span>
    </div>
  );
}

// ------------------------------------------------------------------ 底部操控栏

function ToolBar({ tool, onTool, onZoomIn, onZoomOut, onReset }: { tool: Tool; onTool: (t: Tool) => void; onZoomIn: () => void; onZoomOut: () => void; onReset: () => void }) {
  const tools: { id: Tool; label: string; icon: ReactNode }[] = [
    { id: 'reveal', label: '翻开', icon: <Pickaxe className="size-4" /> },
    { id: 'flag', label: '插旗', icon: <Flag className="size-4" /> },
    { id: 'pan', label: '拖动', icon: <Move className="size-4" /> },
  ];
  return (
    <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-2.5">
      <div className="mx-auto flex max-w-[760px] items-center justify-between gap-2">
        <div role="group" aria-label="操作工具" className="flex min-w-0 gap-1.5">
          {tools.map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`minesweeper-tool-${t.id}`}
              aria-pressed={tool === t.id}
              onClick={() => onTool(t.id)}
              className={cn(
                'flex h-11 min-w-[56px] items-center justify-center gap-1 rounded-full px-2.5 text-[13px] font-semibold ring-1 transition active:scale-95',
                tool === t.id ? 'bg-gold text-base-950 ring-gold' : 'bg-base-800 text-ivory-100 ring-ivory-200/20',
              )}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="缩放" className="flex shrink-0 gap-1.5">
          <ZoomButtons onZoomIn={onZoomIn} onZoomOut={onZoomOut} onReset={onReset} />
        </div>
      </div>
      <p className="mt-1.5 hidden text-center text-[11px] text-ivory-200/55 md:block">
        左键翻开 · 右键插旗 · 双击或中键数字快开 · 滚轮缩放 · 右键或按住空格拖动平移 · 加减号缩放、零键复位
      </p>
    </footer>
  );
}

function ZoomButtons({ onZoomIn, onZoomOut, onReset }: { onZoomIn: () => void; onZoomOut: () => void; onReset: () => void }) {
  const cls = 'grid size-11 place-items-center rounded-full bg-base-800 text-ivory-100 ring-1 ring-ivory-200/20 transition active:scale-95';
  return (
    <>
      <button type="button" data-testid="minesweeper-zoom-out" aria-label="缩小" onClick={onZoomOut} className={cls}>
        <ZoomOut className="size-5" />
      </button>
      <button type="button" data-testid="minesweeper-zoom-reset" aria-label="复位视角" onClick={onReset} className={cls}>
        <LocateFixed className="size-5" />
      </button>
      <button type="button" data-testid="minesweeper-zoom-in" aria-label="放大" onClick={onZoomIn} className={cls}>
        <ZoomIn className="size-5" />
      </button>
    </>
  );
}

// ------------------------------------------------------------------ 结算

function ResultPanel({ s }: { s: MegaMinesweeperSnapshot }) {
  const ranked = rankedPlayers(s.players);
  const winners = winnersOf(s);
  const mine = playerById(s.players, s.myPlayerId);
  return (
    <section
      data-testid="minesweeper-result-banner"
      data-winner={s.winnerPlayerId ?? ''}
      className="order-first flex max-h-[45dvh] shrink-0 flex-col gap-3 overflow-y-auto overflow-x-hidden border-b bg-base-950/80 px-3 py-3 md:order-last md:max-h-none md:w-[380px] md:rounded-2xl md:border md:p-4"
    >
      <div className="flex items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-gold/20 text-gold ring-2 ring-gold/60">
          <Trophy className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] tracking-[0.2em] text-ivory-200/60">{winners.length > 1 ? '并列冠军' : '本局冠军'}</div>
          <AutoMarquee as="div" className="font-serif text-[20px] font-bold tracking-wider text-ivory-50">{winners.length ? winners.map((w) => w.nickname).join('、') : '无人'}</AutoMarquee>
          <div className="text-[12px] text-ivory-200/70">
            {s.endReason ? MINESWEEPER_END_REASON_ZH[s.endReason] : '对局结束'}
            {mine && ` · 你第 ${mine.rank} 名 · ${mine.score} 分`}
          </div>
        </div>
      </div>
      <div role="table" aria-label="战绩表" className="flex flex-col gap-1">
        <div role="row" className="grid grid-cols-[24px_minmax(0,1fr)_40px_40px_40px_48px] gap-1.5 px-2 text-[11px] text-ivory-200/55">
          <span role="columnheader">名次</span>
          <span role="columnheader">玩家</span>
          <span role="columnheader" className="text-right">
            占领
          </span>
          <span role="columnheader" className="text-right">
            排雷
          </span>
          <span role="columnheader" className="text-right">
            踩雷
          </span>
          <span role="columnheader" className="text-right">
            总分
          </span>
        </div>
        {ranked.map((p) => (
          <div
            key={p.playerId}
            role="row"
            data-testid={`minesweeper-result-row-${p.playerId}`}
            className={cn(
              'grid grid-cols-[24px_minmax(0,1fr)_40px_40px_40px_48px] items-center gap-1.5 rounded-xl px-2 py-1.5 ring-1',
              s.winnerPlayerIds.includes(p.playerId) ? 'bg-gold/10 ring-gold/40' : 'bg-base-900/70 ring-ivory-200/10',
            )}
          >
            <span role="cell" className="tabular text-center font-mono text-[13px] font-bold text-ivory-100">
              {p.rank}
            </span>
            <span role="cell" className="flex min-w-0 items-center gap-1.5">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: tintOf(p.colorIndex).color }} />
              <span className="min-w-0 truncate text-[13px] font-semibold text-ivory-50">{p.nickname}</span>
              {p.playerId === s.myPlayerId && <span className="shrink-0 rounded-full bg-gold px-1 text-[10px] font-bold text-base-950">你</span>}
            </span>
            <span role="cell" className="tabular text-right font-mono text-[12px] text-ivory-100">
              {p.safeCellsClaimed}
            </span>
            <span role="cell" className="tabular text-right font-mono text-[12px] text-ivory-100">
              {p.flagsCorrect}
            </span>
            <span role="cell" className={cn('tabular text-right font-mono text-[12px]', p.minesHit > 0 ? 'text-[#fca5a5]' : 'text-ivory-100')}>
              {p.minesHit}
            </span>
            <span role="cell" className="tabular text-right font-mono text-[13px] font-bold text-ivory-50">
              {p.score}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function ResultFooter({
  s,
  client,
  busy,
  isHost,
  footerDock,
  onZoomIn,
  onZoomOut,
  onReset,
}: {
  s: MegaMinesweeperSnapshot;
  client: PlatformClient;
  busy: boolean;
  isHost: boolean;
  footerDock: ReactNode;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}) {
  return (
    <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
      <div className="mx-auto flex max-w-[900px] items-center gap-2">
        <div className="hidden shrink-0 gap-1.5 sm:flex">
          <ZoomButtons onZoomIn={onZoomIn} onZoomOut={onZoomOut} onReset={onReset} />
        </div>
        <div className="flex min-w-0 flex-1 justify-center">
          {isHost ? (
            <GoldButton testId="return-lobby-btn" onClick={() => s.roundId && client.gameCommand('return_to_lobby', { roundId: s.roundId })} disabled={busy || !s.roundId} icon={<RotateCcw className="size-4" strokeWidth={2.5} />}>
              再来一局
            </GoldButton>
          ) : (
            <span className="flex h-11 items-center gap-1 rounded-full px-3 text-[12px] text-ivory-200/65 ring-1 ring-ivory-200/15">
              <Hourglass className="size-3.5" />
              等房主开局
            </span>
          )}
        </div>
        <div className="shrink-0">{footerDock}</div>
      </div>
    </footer>
  );
}
