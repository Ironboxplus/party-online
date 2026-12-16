// 插件：火拼泡泡龙（2–4 人实时同场对战）。大厅选难度 → 60fps Canvas 对战（共享物理引擎预测瞄准、
// 服务端 bubble_shot_fx 驱动飞行 / 爆裂 / 塌方 / 屏震 / 冰霜特效）→ 战绩结算。
// 操控：电脑鼠标瞄准、左键发射、右键或空格交换、A/D 或方向键微调、回车发射；
// 手机单指按住拖动瞄准、松手发射（拖回发射口下方松手取消），底部大号操控栏兜底。
// 声画：逐发音效经全局音景引擎合成（操控栏喇叭键即全局「游戏音效」开关）；开局 / 出局 / 冠军播报与 3 连击以上的剧场光晕见 narration.ts。
import {
  BUBBLE_BATTLE_DIFFICULTIES,
  BUBBLE_BATTLE_META,
  BUBBLE_FREEZE_DURATION_MS,
  BUBBLE_SHOOTER_Y,
  boardPointToAimAngle,
  clampBubbleAimAngle,
  computeBubbleTrajectory,
  type BubbleBattlePlayerView,
  type BubbleBattleSnapshot,
  type BubbleTrajectoryResult,
  type ReadonlyBubbleGrid,
} from '@online/shared';
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Flame,
  Hourglass,
  Keyboard,
  RotateCcw,
  Snowflake,
  Trophy,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { AutoMarquee } from '../../components/AutoMarquee';
import { GoldButton, LobbyReadyStart } from '../../components/LobbyControls';
import { MemberSeat, seatVoiceOf } from '../../components/MemberSeat';
import { isEditableTarget, useAnimationLoop, useCanvasSurface, type CanvasSurface } from '../../lib/canvas-surface';
import { getGameAudio, useAudioPrefs } from '../../lib/game-audio';
import { tintOf } from '../../lib/player-colors';
import { performBeats, useSnapshotBeats } from '../../lib/stage-fx';
import { useServerNow } from '../../lib/time';
import { cn } from '../../lib/utils';
import type { PlatformClient } from '../../net/platform-client';
import type { GameStageProps } from '../types';
import { BoardFx, BubbleSprites, fitBoard, renderBoard, toBoardPoint } from './board-render';
import { bubbleBeats, bubbleComboBeats } from './narration';
import { createBubbleSfx, type BubbleSfx } from './sound';
import {
  BUBBLE_PHASE_ZH,
  bubbleOpponents,
  bubbleStandings,
  championOf,
  dangerLevel,
  difficultyDescription,
  difficultyLabel,
  fireCooldownFor,
  frozenRemainingMs,
  myBubblePlayer,
  parseBubbleEvent,
  pressureRemainingMs,
} from './view-model';

/** 瞄准角度同步节流（毫秒）：既让对手看到流畅的瞄准线，又不刷屏。 */
const AIM_SIGNAL_MS = 70;
/** 键盘 / 操控栏每次微调的角度（弧度）。 */
const AIM_STEP = 0.035;
/** 主盘面四周留白（像素）。 */
const BOARD_PAD = 4;

export function BubbleBattleStage({ snapshot: s, room, client, voice, clockOffsetMs, busy, footerDock }: GameStageProps<BubbleBattleSnapshot>) {
  const isHost = room.hostPlayerId === s.myPlayerId;
  const sfx = useMemo(() => createBubbleSfx(), []);
  // 快捷静音键与顶栏声音设置共用全局「游戏音效」开关（打开时借这次点击解锁音频）
  const muted = !useAudioPrefs().sfxEnabled;
  const toggleMute = () => getGameAudio().setPrefs({ sfxEnabled: muted });
  useSnapshotBeats(s, bubbleBeats);

  return (
    <div data-testid="bubble-battle-phase" data-phase={s.phase} className="bubble-field relative flex h-full min-h-0 flex-col">
      {s.phase === 'LOBBY' && <BubbleLobby s={s} room={room} client={client} voice={voice} busy={busy} isHost={isHost} footerDock={footerDock} />}
      {s.phase === 'PLAYING' && (
        <BubbleArena s={s} client={client} clockOffsetMs={clockOffsetMs} sfx={sfx} muted={muted} onToggleMute={toggleMute} footerDock={footerDock} />
      )}
      {s.phase === 'RESULT' && <BubbleResult s={s} client={client} busy={busy} isHost={isHost} footerDock={footerDock} />}
    </div>
  );
}

// ------------------------------------------------------------------ 大厅

function BubbleLobby({
  s,
  room,
  client,
  voice,
  busy,
  isHost,
  footerDock,
}: {
  s: BubbleBattleSnapshot;
  room: GameStageProps<BubbleBattleSnapshot>['room'];
  client: PlatformClient;
  voice: GameStageProps<BubbleBattleSnapshot>['voice'];
  busy: boolean;
  isHost: boolean;
  footerDock: ReactNode;
}) {
  const me = room.members.find((m) => m.playerId === s.myPlayerId);
  const empty = Math.max(0, BUBBLE_BATTLE_META.maxPlayers - room.members.length);
  const count = room.members.length;
  const prompt =
    count < BUBBLE_BATTLE_META.minPlayers
      ? `火拼泡泡龙需要 ${BUBBLE_BATTLE_META.minPlayers}–${BUBBLE_BATTLE_META.maxPlayers} 人，邀请好友加入房间`
      : count > BUBBLE_BATTLE_META.maxPlayers
        ? `最多 ${BUBBLE_BATTLE_META.maxPlayers} 人同场`
        : isHost
          ? '选好难度，等大家准备后开局'
          : '准备好就点「准备」，房主开局后立即开打';
  return (
    <>
      <main className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 md:px-6 md:py-6">
        <div className="mx-auto flex max-w-[880px] flex-col gap-5">
          <section aria-label="对战席位" className="flex flex-wrap items-start justify-center gap-4 md:gap-8">
            {room.members.map((m) => (
              <MemberSeat
                key={m.playerId}
                member={m}
                isMe={m.playerId === s.myPlayerId}
                voice={seatVoiceOf(m, voice.activeSpeakerIds)}
                ready={m.isReady}
                testId={`bubble-seat-${m.playerId}`}
              />
            ))}
            {Array.from({ length: empty }, (_, i) => (
              <div key={`empty-${i}`} className="flex w-[84px] flex-col items-center gap-1.5 md:w-[96px]">
                <span className="grid size-[64px] place-items-center rounded-full border-2 border-dashed border-ivory-200/20 text-[11px] text-ivory-200/40 md:size-[78px]">
                  空位
                </span>
                <span className="h-[22px] text-[12px] text-ivory-200/40">等待加入</span>
              </div>
            ))}
          </section>

          <section aria-label="难度" className="flex flex-col gap-2">
            <h2 className="text-[13px] font-semibold tracking-wider text-ivory-200/65">难度{isHost ? '' : '（房主选择）'}</h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {BUBBLE_BATTLE_DIFFICULTIES.map((d) => {
                const active = s.difficulty === d;
                return (
                  <button
                    key={d}
                    type="button"
                    data-testid={`bubble-difficulty-${d}`}
                    aria-pressed={active}
                    disabled={!isHost || busy}
                    onClick={() => client.gameCommand('configure_game', { difficulty: d })}
                    className={cn(
                      'flex min-h-[56px] min-w-0 flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-left ring-1 transition disabled:cursor-default',
                      active ? 'bg-gold/15 ring-gold/70' : 'bg-base-950/55 ring-ivory-200/12 enabled:hover:bg-base-800',
                    )}
                  >
                    <span className={cn('flex items-center gap-1.5 text-[14px] font-bold', active ? 'text-gold' : 'text-ivory-50')}>
                      <Flame className="size-4" />
                      {difficultyLabel(d)}
                    </span>
                    <span className="text-[12px] leading-snug text-ivory-200/65">{difficultyDescription(d)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section aria-label="操作速览" className="grid grid-cols-1 gap-2 text-[12px] leading-relaxed text-ivory-200/75 sm:grid-cols-2">
            <p className="rounded-xl bg-base-950/50 px-3 py-2 ring-1 ring-ivory-200/8">
              <span className="font-semibold text-ivory-50">手机：</span>单指按住画面拖动瞄准，松手发射；拖回发射口下方再松手可取消。底部操控栏可微调、交换与发射。
            </p>
            <p className="rounded-xl bg-base-950/50 px-3 py-2 ring-1 ring-ivory-200/8">
              <span className="font-semibold text-ivory-50">电脑：</span>移动鼠标瞄准，左键发射；右键或空格交换备用泡泡；A / D 或左右方向键微调，回车发射。
            </p>
          </section>
        </div>
      </main>
      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="mx-auto flex max-w-[880px] flex-col gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <p className="line-clamp-2 min-w-0 flex-1 text-[12.5px] leading-snug text-ivory-200/85">{prompt}</p>
            <div className="shrink-0">{footerDock}</div>
          </div>
          <LobbyReadyStart
            room={room}
            myPlayerId={s.myPlayerId}
            minPlayers={BUBBLE_BATTLE_META.minPlayers}
            maxPlayers={BUBBLE_BATTLE_META.maxPlayers}
            busy={busy}
            onToggleReady={() => client.send({ event: 'toggle_ready', ready: !(me?.isReady ?? false) })}
            onStart={() => client.gameCommand('start_round', {})}
          />
        </div>
      </footer>
    </>
  );
}

// ------------------------------------------------------------------ 对战

interface BoardTarget {
  readonly canvas: HTMLCanvasElement;
  readonly surface: { readonly current: CanvasSurface };
}

interface RemoteAim {
  target: number;
  shown: number;
}

interface TrajectoryCache {
  grid: ReadonlyBubbleGrid | null;
  aim: number;
  result: BubbleTrajectoryResult | null;
}

function trajectoryFor(cache: TrajectoryCache, grid: ReadonlyBubbleGrid, aim: number): BubbleTrajectoryResult {
  if (cache.result && cache.grid === grid && Math.abs(cache.aim - aim) < 1e-4) return cache.result;
  const result = computeBubbleTrajectory(grid, aim);
  cache.grid = grid;
  cache.aim = aim;
  cache.result = result;
  return result;
}

function BubbleArena({
  s,
  client,
  clockOffsetMs,
  sfx,
  muted,
  onToggleMute,
  footerDock,
}: {
  s: BubbleBattleSnapshot;
  client: PlatformClient;
  clockOffsetMs: number;
  sfx: BubbleSfx;
  muted: boolean;
  onToggleMute: () => void;
  footerDock: ReactNode;
}) {
  const me = myBubblePlayer(s);
  const opponents = me ? bubbleOpponents(s) : s.players;
  const alive = me?.alive ?? false;
  const serverNow = useServerNow(clockOffsetMs, 250);

  // 渲染循环读取的最新数据
  const snapRef = useRef(s);
  snapRef.current = s;
  const offsetRef = useRef(clockOffsetMs);
  offsetRef.current = clockOffsetMs;

  // 每个玩家一份特效引擎；换局清空
  const fxRef = useRef<{ roundId: string | null; map: Map<string, BoardFx> }>({ roundId: null, map: new Map() });
  const fxFor = useCallback(
    (playerId: string): BoardFx => {
      const reg = fxRef.current;
      if (reg.roundId !== snapRef.current.roundId) {
        reg.roundId = snapRef.current.roundId;
        reg.map.clear();
      }
      let fx = reg.map.get(playerId);
      if (!fx) {
        fx = playerId === snapRef.current.myPlayerId ? new BoardFx(1, sfx) : new BoardFx(0.45, null);
        reg.map.set(playerId, fx);
      }
      return fx;
    },
    [sfx],
  );

  // 瞄准：本人本地即时；对手由 bubble_aim_updated 驱动并平滑插值
  const aimRef = useRef(me?.aimAngleRad ?? 0);
  const remoteAimRef = useRef<{ roundId: string | null; map: Map<string, RemoteAim> }>({ roundId: null, map: new Map() });
  const remoteAim = useCallback((p: BubbleBattlePlayerView): RemoteAim => {
    const reg = remoteAimRef.current;
    if (reg.roundId !== snapRef.current.roundId) {
      reg.roundId = snapRef.current.roundId;
      reg.map.clear();
    }
    let a = reg.map.get(p.playerId);
    if (!a) {
      a = { target: p.aimAngleRad, shown: p.aimAngleRad };
      reg.map.set(p.playerId, a);
    }
    return a;
  }, []);

  // 发射节流：上一发收到回执后才开始计冷却（回执晚于服务端结算，按回执计时不会被服务端判为过快）
  const fireRef = useRef<{ pendingId: string | null; readyAt: number; cooldown: number }>({ pendingId: null, readyAt: 0, cooldown: s.fireCooldownMs });
  useEffect(() => {
    fireRef.current.pendingId = null;
  }, [s.roundId]);
  useEffect(
    () =>
      client.onCommandSettled((id, ok) => {
        const f = fireRef.current;
        if (id !== f.pendingId) return;
        f.pendingId = null;
        const snap = snapRef.current;
        const mine = myBubblePlayer(snap);
        f.cooldown = mine ? fireCooldownFor(snap, mine, Date.now() + offsetRef.current) : snap.fireCooldownMs;
        f.readyAt = performance.now() + (ok ? f.cooldown : 0);
      }),
    [client],
  );

  // 瞄准信号节流发送
  const aimSignal = useRef<{ lastSent: number; timer: ReturnType<typeof setTimeout> | null; sentAngle: number }>({ lastSent: 0, timer: null, sentAngle: NaN });
  const flushAim = useCallback(() => {
    const st = aimSignal.current;
    st.timer = null;
    const snap = snapRef.current;
    const mine = myBubblePlayer(snap);
    if (snap.phase !== 'PLAYING' || !snap.roundId || !mine?.alive) return;
    const angle = aimRef.current;
    if (Math.abs(angle - st.sentAngle) < 1e-4) return;
    st.sentAngle = angle;
    st.lastSent = performance.now();
    client.gameSignal('update_aim', { roundId: snap.roundId, angleRad: angle });
  }, [client]);
  useEffect(
    () => () => {
      const t = aimSignal.current.timer;
      if (t !== null) clearTimeout(t);
    },
    [],
  );

  const setAim = useCallback(
    (angle: number) => {
      aimRef.current = clampBubbleAimAngle(angle);
      const st = aimSignal.current;
      if (st.timer !== null) return;
      const wait = AIM_SIGNAL_MS - (performance.now() - st.lastSent);
      if (wait <= 0) flushAim();
      else st.timer = setTimeout(flushAim, wait);
    },
    [flushAim],
  );

  const fire = useCallback(() => {
    const snap = snapRef.current;
    const mine = myBubblePlayer(snap);
    const f = fireRef.current;
    if (snap.phase !== 'PLAYING' || !snap.roundId || !mine?.alive) return;
    if (f.pendingId !== null || performance.now() < f.readyAt) return;
    sfx.unlock();
    const id = client.gameCommand('fire_bubble', { roundId: snap.roundId, angleRad: aimRef.current });
    if (id) {
      f.pendingId = id;
      sfx.fire();
    }
  }, [client, sfx]);

  const swap = useCallback(() => {
    const snap = snapRef.current;
    const mine = myBubblePlayer(snap);
    if (snap.phase !== 'PLAYING' || !snap.roundId || !mine?.alive) return;
    sfx.unlock();
    if (client.gameCommand('swap_bubble', { roundId: snap.roundId })) sfx.swap();
  }, [client, sfx]);

  const nudge = useCallback((dir: -1 | 1) => setAim(aimRef.current + dir * AIM_STEP), [setAim]);

  // plugin_event → 特效
  useEffect(
    () =>
      client.onPluginEvent((e) => {
        const ev = parseBubbleEvent(e);
        if (!ev) return;
        const snap = snapRef.current;
        if (ev.payload.roundId !== snap.roundId) return;
        const t = performance.now();
        switch (ev.type) {
          case 'shot': {
            const p = ev.payload;
            fxFor(p.playerId).onShot(p, t);
            if (p.playerId === snap.myPlayerId) performBeats(bubbleComboBeats(p.combo));
            if (p.attackTargetId) {
              const targetFx = fxFor(p.attackTargetId);
              if (p.freezeAppliedMs > 0) targetFx.onFrozen();
              if (p.attackTargetId === snap.myPlayerId && p.attackCount > 0) sfx.alarm();
            }
            return;
          }
          case 'aim': {
            if (ev.payload.playerId === snap.myPlayerId) return;
            const player = snap.players.find((x) => x.playerId === ev.payload.playerId);
            if (player) remoteAim(player).target = ev.payload.angleRad;
            return;
          }
          case 'pressure': {
            for (const pid of ev.payload.affectedPlayerIds) fxFor(pid).onPressure(1);
            if (ev.payload.affectedPlayerIds.includes(snap.myPlayerId)) sfx.alarm();
            return;
          }
        }
      }),
    [client, fxFor, remoteAim, sfx],
  );

  // 键盘：A/D/方向键微调、空格交换、回车发射；在输入框里打字时不触发
  useEffect(() => {
    if (!alive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const onButton = e.target instanceof HTMLButtonElement;
      switch (e.key) {
        case 'a':
        case 'A':
        case 'ArrowLeft':
          e.preventDefault();
          nudge(-1);
          return;
        case 'd':
        case 'D':
        case 'ArrowRight':
          e.preventDefault();
          nudge(1);
          return;
        case ' ':
        case 'Spacebar':
          if (onButton) return;
          e.preventDefault();
          if (!e.repeat) swap();
          return;
        case 'Enter':
          if (onButton) return;
          e.preventDefault();
          if (!e.repeat) fire();
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [alive, nudge, swap, fire]);

  // ---------------------------------------------------------------- 画布与渲染循环

  const sprites = useMemo(() => new BubbleSprites(), []);
  useEffect(() => () => sprites.clear(), [sprites]);
  const mainRef = useRef<HTMLCanvasElement>(null);
  const mainSurface = useCanvasSurface(mainRef);
  const mainCache = useRef<TrajectoryCache>({ grid: null, aim: 0, result: null });
  const boards = useRef(new Map<string, BoardTarget>());
  const remoteCaches = useRef(new Map<string, TrajectoryCache>());
  const registerBoard = useCallback((key: string, target: BoardTarget | null) => {
    if (target) boards.current.set(key, target);
    else boards.current.delete(key);
  }, []);
  const frameNo = useRef(0);

  useAnimationLoop(true, (now, dt) => {
    const snap = snapRef.current;
    const sNow = Date.now() + offsetRef.current;
    const mine = myBubblePlayer(snap);
    for (const p of snap.players) fxFor(p.playerId).update(now, dt);

    // 主盘面
    const canvas = mainRef.current;
    const surface = mainSurface.current;
    const ctx = canvas?.getContext('2d');
    if (mine && canvas && ctx && surface.w > 0 && surface.h > 0) {
      const f = fireRef.current;
      const cooldown = Math.max(1, f.cooldown);
      const readyRatio = f.pendingId !== null ? 0 : Math.min(1, Math.max(0, 1 - (f.readyAt - now) / cooldown));
      const aim = aimRef.current;
      renderBoard(
        ctx,
        surface,
        fitBoard(surface.w, surface.h, BOARD_PAD),
        sprites,
        {
          grid: mine.grid,
          fx: fxFor(mine.playerId),
          aim: mine.alive ? aim : null,
          trajectory: mine.alive ? trajectoryFor(mainCache.current, mine.grid, aim) : null,
          current: mine.currentBubble,
          next: mine.nextBubble,
          alive: mine.alive,
          frozenRatio: Math.min(1, frozenRemainingMs(mine, sNow) / BUBBLE_FREEZE_DURATION_MS),
          readyRatio,
          pendingGarbage: mine.pendingGarbage,
          pendingCountdown: mine.pendingGarbageCountdown,
          danger: dangerLevel(mine.grid),
          mini: false,
        },
        now,
      );
    }

    // 对手缩略盘面：隔帧重绘，瞄准角平滑插值
    frameNo.current += 1;
    const smooth = 1 - Math.exp(-dt / 70);
    for (const p of snap.players) {
      if (mine && p.playerId === mine.playerId) continue;
      const a = remoteAim(p);
      a.shown += (a.target - a.shown) * smooth;
    }
    if (frameNo.current % 2 !== 0) return;
    for (const [key, target] of boards.current) {
      const pid = key.slice(0, key.lastIndexOf('|'));
      const p = snap.players.find((x) => x.playerId === pid);
      const tctx = target.canvas.getContext('2d');
      const ts = target.surface.current;
      if (!p || !tctx || ts.w <= 0 || ts.h <= 0) continue;
      let cache = remoteCaches.current.get(pid);
      if (!cache) {
        cache = { grid: null, aim: 0, result: null };
        remoteCaches.current.set(pid, cache);
      }
      const shown = remoteAim(p).shown;
      renderBoard(
        tctx,
        ts,
        fitBoard(ts.w, ts.h, 1),
        sprites,
        {
          grid: p.grid,
          fx: fxFor(p.playerId),
          aim: p.alive ? shown : null,
          trajectory: p.alive ? trajectoryFor(cache, p.grid, shown) : null,
          current: p.currentBubble,
          next: null,
          alive: p.alive,
          frozenRatio: Math.min(1, frozenRemainingMs(p, sNow) / BUBBLE_FREEZE_DURATION_MS),
          readyRatio: 1,
          pendingGarbage: p.pendingGarbage,
          pendingCountdown: p.pendingGarbageCountdown,
          danger: dangerLevel(p.grid),
          mini: true,
        },
        now,
      );
    }
  });

  // ---------------------------------------------------------------- 主盘面指针：鼠标瞄准 / 单指拖动瞄准松手发射
  const touchRef = useRef<{ pointerId: number; rect: DOMRect } | null>(null);
  const [touchHint, setTouchHint] = useState<'aiming' | 'cancel' | null>(null);
  const angleAt = (rect: DOMRect, clientX: number, clientY: number) => {
    const view = fitBoard(rect.width, rect.height, BOARD_PAD);
    const bp = toBoardPoint(view, clientX - rect.left, clientY - rect.top);
    return { angle: boardPointToAimAngle(bp.x, bp.y), boardY: bp.y };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    sfx.unlock();
    if (!alive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.pointerType === 'mouse') {
      if (e.button === 0) {
        setAim(angleAt(rect, e.clientX, e.clientY).angle);
        fire();
      } else if (e.button === 2) {
        e.preventDefault();
        swap();
      }
      return;
    }
    if (touchRef.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    touchRef.current = { pointerId: e.pointerId, rect };
    const hit = angleAt(rect, e.clientX, e.clientY);
    setAim(hit.angle);
    setTouchHint(hit.boardY < BUBBLE_SHOOTER_Y ? 'aiming' : 'cancel');
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!alive) return;
    if (e.pointerType === 'mouse') {
      setAim(angleAt(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY).angle);
      return;
    }
    const t = touchRef.current;
    if (!t || t.pointerId !== e.pointerId) return;
    const hit = angleAt(t.rect, e.clientX, e.clientY);
    setAim(hit.angle);
    const next = hit.boardY < BUBBLE_SHOOTER_Y ? 'aiming' : 'cancel';
    setTouchHint((prev) => (prev === next ? prev : next));
  };
  const endTouch = (e: ReactPointerEvent<HTMLCanvasElement>, shoot: boolean) => {
    const t = touchRef.current;
    if (!t || t.pointerId !== e.pointerId) return;
    touchRef.current = null;
    setTouchHint(null);
    if (!shoot) return;
    const hit = angleAt(t.rect, e.clientX, e.clientY);
    if (hit.boardY < BUBBLE_SHOOTER_Y) {
      setAim(hit.angle);
      fire();
    }
  };

  const pressureMs = pressureRemainingMs(s, serverNow);
  const frozenMs = me ? frozenRemainingMs(me, serverNow) : 0;

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b bg-base-950/80 px-3 py-1.5 md:px-5">
        <span className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-gold/15 px-2 text-[12px] font-semibold text-gold ring-1 ring-gold/40">
          <Flame className="size-3.5" />
          {difficultyLabel(s.difficulty)}
        </span>
        <AutoMarquee className="hidden text-[12px] text-ivory-200/65 sm:block">{BUBBLE_PHASE_ZH[s.phase]}</AutoMarquee>
        <span data-testid="bubble-pressure-timer" className="tabular flex h-7 shrink-0 items-center gap-1 rounded-full bg-base-950/70 px-2 font-mono text-[12px] text-ivory-100 ring-1 ring-ivory-200/15">
          <Hourglass className="size-3.5 text-amber" />
          <span className="font-sans">压顶</span>
          {pressureMs === null ? '—' : `${Math.ceil(pressureMs / 1000)}秒`}
        </span>
        {frozenMs > 0 && (
          <span className="tabular hidden h-7 shrink-0 items-center gap-1 rounded-full bg-[#0e3a44] sm:flex px-2 text-[12px] font-semibold text-[#a5f3fc] ring-1 ring-[#67e8f9]/50">
            <Snowflake className="size-3.5" />
            {Math.ceil(frozenMs / 1000)}秒
          </span>
        )}
        <div className="min-w-0 flex-1" />
        <div className="shrink-0">{footerDock}</div>
      </div>

      <OpponentStrip opponents={opponents} registerBoard={registerBoard} />

      <div className="flex min-h-0 flex-1 md:gap-4 md:px-4 md:py-3">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {me ? (
            <div className="relative min-h-0 flex-1 touch-none select-none">
              <canvas
                ref={mainRef}
                data-testid="bubble-canvas"
                aria-label="泡泡盘面：移动鼠标或单指拖动瞄准，点击或松手发射"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={(e) => endTouch(e, true)}
                onPointerCancel={(e) => endTouch(e, false)}
                onLostPointerCapture={(e) => endTouch(e, false)}
                onContextMenu={(e) => e.preventDefault()}
                className={cn('block size-full touch-none select-none', alive ? 'cursor-crosshair' : 'cursor-default')}
              />
              <MyHud me={me} />
              {touchHint === 'cancel' && (
                <span className="pointer-events-none absolute inset-x-0 bottom-[14%] mx-auto w-max rounded-full bg-base-950/85 px-3 py-1 text-[12px] text-ivory-100 ring-1 ring-ivory-200/20">
                  在发射口下方松手将取消发射
                </span>
              )}
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 place-items-center px-4 text-center text-[13px] text-ivory-200/70">你未参与本局，正在观战；对局结束后可加入下一局。</div>
          )}
          {me && (
            <ControlBar
              alive={alive}
              muted={muted}
              onNudge={nudge}
              onSwap={swap}
              onFire={fire}
              onToggleMute={onToggleMute}
              onUnlock={() => sfx.unlock()}
            />
          )}
        </div>
        <aside aria-label="对手盘面" className="hidden w-[248px] shrink-0 flex-col gap-3 overflow-y-auto overflow-x-hidden md:flex">
          {opponents.map((p) => (
            <OpponentCard key={p.playerId} p={p} registerBoard={registerBoard} />
          ))}
        </aside>
      </div>
    </>
  );
}

function MyHud({ me }: { me: BubbleBattlePlayerView }) {
  return (
    <div className="pointer-events-none absolute left-2 top-2 flex flex-col gap-1 md:left-3 md:top-3">
      <span className="tabular flex h-7 items-center gap-1.5 rounded-full bg-base-950/75 px-2.5 font-mono text-[14px] font-bold text-ivory-50 ring-1 ring-ivory-200/15">
        <span className="font-sans text-[11px] font-semibold text-ivory-200/65">积分</span>
        {me.score}
      </span>
      {me.combo >= 2 && (
        <span className="flex h-6 w-max items-center rounded-full bg-amber/20 px-2 text-[12px] font-bold text-amber ring-1 ring-amber/50">{me.combo} 连击</span>
      )}
    </div>
  );
}

function ControlBar({
  alive,
  muted,
  onNudge,
  onSwap,
  onFire,
  onToggleMute,
  onUnlock,
}: {
  alive: boolean;
  muted: boolean;
  onNudge: (dir: -1 | 1) => void;
  onSwap: () => void;
  onFire: () => void;
  onToggleMute: () => void;
  onUnlock: () => void;
}) {
  return (
    <div className="shrink-0 border-t bg-base-950/90 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:rounded-2xl md:border md:pb-2">
      <div className="mx-auto flex max-w-[440px] items-center gap-2" onPointerDown={onUnlock}>
        <HoldButton testId="bubble-aim-left" label="向左微调瞄准" disabled={!alive} onTrigger={() => onNudge(-1)}>
          <ChevronLeft className="size-6" strokeWidth={2.6} />
        </HoldButton>
        <button
          type="button"
          data-testid="bubble-swap-btn"
          aria-label="交换当前与备用泡泡"
          disabled={!alive}
          onClick={onSwap}
          className="flex h-12 shrink-0 items-center justify-center gap-1 rounded-2xl bg-base-800 px-3 text-[13px] font-semibold text-ivory-100 ring-1 ring-ivory-200/20 transition active:scale-95 disabled:opacity-40"
        >
          <ArrowLeftRight className="size-4" />
          交换
        </button>
        <button
          type="button"
          data-testid="bubble-fire-btn"
          aria-label="发射泡泡"
          disabled={!alive}
          onClick={onFire}
          className="flex h-12 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-gold text-[15px] font-black text-base-950 shadow-[0_0_18px_rgba(208,173,102,0.45)] transition active:scale-95 disabled:opacity-40"
        >
          <Crosshair className="size-5" strokeWidth={2.6} />
          发射
        </button>
        <HoldButton testId="bubble-aim-right" label="向右微调瞄准" disabled={!alive} onTrigger={() => onNudge(1)}>
          <ChevronRight className="size-6" strokeWidth={2.6} />
        </HoldButton>
        <button
          type="button"
          data-testid="bubble-sfx-toggle"
          aria-label={muted ? '打开音效' : '关闭音效'}
          aria-pressed={!muted}
          onClick={onToggleMute}
          className="grid size-12 shrink-0 place-items-center rounded-2xl bg-base-800 text-ivory-100 ring-1 ring-ivory-200/20 transition active:scale-95"
        >
          {muted ? <VolumeX className="size-5 text-ivory-200/60" /> : <Volume2 className="size-5" />}
        </button>
      </div>
      <p className="mt-1.5 hidden items-center justify-center gap-1.5 text-[11px] text-ivory-200/55 md:flex">
        <Keyboard className="size-3.5" />
        鼠标瞄准 · 左键发射 · 右键或空格交换 · 方向键或 A / D 微调 · 回车发射
      </p>
    </div>
  );
}

/** 按住连发的操控键：按下立即触发一次，按住 280ms 后每 45ms 重复；键盘回车 / 空格按一次触发一次。 */
function HoldButton({ testId, label, disabled, onTrigger, children }: { testId: string; label: string; disabled: boolean; onTrigger: () => void; children: ReactNode }) {
  const timers = useRef<{ delay: ReturnType<typeof setTimeout> | null; repeat: ReturnType<typeof setInterval> | null }>({ delay: null, repeat: null });
  const triggerRef = useRef(onTrigger);
  triggerRef.current = onTrigger;
  const stop = useCallback(() => {
    const t = timers.current;
    if (t.delay !== null) clearTimeout(t.delay);
    if (t.repeat !== null) clearInterval(t.repeat);
    t.delay = null;
    t.repeat = null;
  }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => {
    if (disabled) stop();
  }, [disabled, stop]);
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      disabled={disabled}
      onPointerDown={(e) => {
        if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        stop();
        triggerRef.current();
        timers.current.delay = setTimeout(() => {
          timers.current.repeat = setInterval(() => triggerRef.current(), 45);
        }, 280);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onClick={(e) => {
        // 指针按下时已经触发；只有键盘激活（detail 为 0）才在这里触发
        if (e.detail === 0) triggerRef.current();
      }}
      onContextMenu={(e) => e.preventDefault()}
      className="grid size-12 shrink-0 touch-none select-none place-items-center rounded-2xl bg-base-800 text-ivory-50 ring-1 ring-ivory-200/20 transition active:scale-95 active:bg-base-700 disabled:opacity-40"
    >
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ 对手盘面（桌面右侧卡片 / 手机顶部紧凑条）

function useBoardRegistration(key: string, registerBoard: (key: string, target: BoardTarget | null) => void) {
  const ref = useRef<HTMLCanvasElement>(null);
  const surface = useCanvasSurface(ref);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    registerBoard(key, { canvas, surface });
    return () => registerBoard(key, null);
  }, [key, registerBoard, surface]);
  return ref;
}

function OpponentCard({ p, registerBoard }: { p: BubbleBattlePlayerView; registerBoard: (key: string, target: BoardTarget | null) => void }) {
  const ref = useBoardRegistration(`${p.playerId}|side`, registerBoard);
  const tint = tintOf(p.colorIndex);
  return (
    <section
      data-testid={`bubble-opponent-${p.playerId}`}
      aria-label={`${p.nickname}的盘面`}
      className={cn('flex flex-col gap-1.5 rounded-2xl bg-base-950/60 p-2 ring-1', p.alive ? 'ring-ivory-200/12' : 'opacity-70 ring-ivory-200/8')}
    >
      <header className="flex min-w-0 items-center gap-1.5">
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: tint.color }} />
        <AutoMarquee className="min-w-0 flex-1 text-[13px] font-semibold text-ivory-50">{p.nickname}</AutoMarquee>
        <span className="tabular shrink-0 font-mono text-[13px] font-bold text-ivory-100">{p.score}</span>
      </header>
      <div className="relative aspect-[320/540] w-full touch-none select-none overflow-hidden rounded-xl">
        <canvas ref={ref} aria-label={`${p.nickname}的实时盘面`} className="block size-full" />
      </div>
      <footer className="flex min-w-0 items-center gap-1.5 text-[11px]">
        {p.alive ? (
          <>
            <span className="text-ivory-200/65">{p.combo >= 2 ? `${p.combo} 连击` : `最高 ${p.maxCombo} 连击`}</span>
            {p.pendingGarbage > 0 && <span className="ml-auto rounded-full bg-bad/20 px-1.5 font-semibold text-[#fca5a5]">{p.pendingGarbage} 行来袭</span>}
          </>
        ) : (
          <span className="flex items-center gap-1 text-ivory-200/60">
            <X className="size-3" />
            已出局
          </span>
        )}
      </footer>
    </section>
  );
}

function OpponentStrip({ opponents, registerBoard }: { opponents: readonly BubbleBattlePlayerView[]; registerBoard: (key: string, target: BoardTarget | null) => void }) {
  return (
    <div data-testid="bubble-opponent-strip" aria-label="对手" className="flex shrink-0 gap-2 overflow-x-auto overflow-y-hidden border-b bg-base-950/60 px-3 py-1.5 md:hidden">
      {opponents.map((p) => (
        <OpponentChip key={p.playerId} p={p} registerBoard={registerBoard} />
      ))}
    </div>
  );
}

function OpponentChip({ p, registerBoard }: { p: BubbleBattlePlayerView; registerBoard: (key: string, target: BoardTarget | null) => void }) {
  const ref = useBoardRegistration(`${p.playerId}|strip`, registerBoard);
  const tint = tintOf(p.colorIndex);
  const danger = dangerLevel(p.grid);
  return (
    <div className={cn('flex min-w-0 shrink-0 items-center gap-1.5 rounded-xl bg-base-900/80 py-1 pl-1 pr-2 ring-1 ring-ivory-200/10', !p.alive && 'opacity-60')}>
      <div className="h-[48px] w-[29px] shrink-0 touch-none select-none overflow-hidden rounded-md">
        <canvas ref={ref} aria-label={`${p.nickname}的实时盘面`} className="block size-full" />
      </div>
      <div className="flex w-[76px] min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1">
          <span className="size-2 shrink-0 rounded-full" style={{ background: tint.color }} />
          <AutoMarquee className="min-w-0 flex-1 text-[12px] font-semibold text-ivory-50">{p.nickname}</AutoMarquee>
        </span>
        <span className="tabular font-mono text-[12px] text-ivory-100">{p.alive ? p.score : '出局'}</span>
        <span className="h-1.5 w-full overflow-hidden rounded-full bg-ivory-200/10" title="血线压力">
          <span
            className="block h-full rounded-full"
            style={{ width: `${Math.round(danger * 100)}%`, background: danger > 0.75 ? '#ef4444' : danger > 0.5 ? '#f59e0b' : '#34d399' }}
          />
        </span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 结算

function BubbleResult({ s, client, busy, isHost, footerDock }: { s: BubbleBattleSnapshot; client: PlatformClient; busy: boolean; isHost: boolean; footerDock: ReactNode }) {
  const standings = bubbleStandings(s);
  const champ = championOf(s);
  const mine = standings.find((r) => r.isMe);
  return (
    <>
      <main className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 md:px-6 md:py-6">
        <div className="mx-auto flex max-w-[720px] flex-col gap-4">
          <section
            data-testid="bubble-result-banner"
            data-winner={s.winnerPlayerId ?? ''}
            className="glass relative flex items-center gap-3 overflow-hidden rounded-2xl p-4 shadow-[var(--shadow-float)]"
          >
            <span className="grid size-14 shrink-0 place-items-center rounded-full bg-gold/20 text-gold ring-2 ring-gold/60">
              <Trophy className="size-7" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] tracking-[0.2em] text-ivory-200/60">本局冠军</div>
              <AutoMarquee as="div" className="font-serif text-[22px] font-bold tracking-wider text-ivory-50">{champ?.nickname ?? '无人'}</AutoMarquee>
              {mine && <div className="mt-0.5 text-[12px] text-ivory-200/75">你获得第 {mine.rank} 名 · {mine.score} 分</div>}
            </div>
            <span className="hidden shrink-0 rounded-full bg-base-950/60 px-2 py-1 text-[11px] text-ivory-200/70 ring-1 ring-ivory-200/15 sm:block">{difficultyLabel(s.difficulty)}</span>
          </section>

          <section aria-label="排行">
            <div className="mb-2 grid grid-cols-[28px_minmax(0,1fr)_56px_44px_52px] gap-2 px-2 text-[11px] text-ivory-200/55">
              <span>名次</span>
              <span>玩家</span>
              <span className="text-right">积分</span>
              <span className="text-right">连击</span>
              <span className="text-right">消除</span>
            </div>
            <ol className="flex flex-col gap-1.5">
              {standings.map((r) => (
                <li
                  key={r.playerId}
                  data-testid={`bubble-rank-${r.rank}`}
                  className={cn(
                    'grid grid-cols-[28px_minmax(0,1fr)_56px_44px_52px] items-center gap-2 rounded-xl px-2 py-2 ring-1',
                    r.rank === 1 ? 'bg-gold/10 ring-gold/40' : 'bg-base-950/55 ring-ivory-200/10',
                  )}
                >
                  <span className="tabular text-center font-mono text-[14px] font-bold text-ivory-100">{r.rank}</span>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: tintOf(r.colorIndex).color }} />
                    <AutoMarquee className="min-w-0 flex-1 text-[13px] font-semibold text-ivory-50">{r.nickname}</AutoMarquee>
                    {r.isMe && <span className="shrink-0 rounded-full bg-gold px-1 text-[10px] font-bold text-base-950">你</span>}
                    {!r.alive && <span className="shrink-0 text-[10px] text-ivory-200/55">出局</span>}
                  </span>
                  <span className="tabular text-right font-mono text-[13px] font-bold text-ivory-50">{r.score}</span>
                  <span className="tabular text-right font-mono text-[13px] text-ivory-100">{r.maxCombo}</span>
                  <span className="tabular text-right font-mono text-[13px] text-ivory-100">{r.cleared}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </main>
      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="mx-auto flex max-w-[720px] items-center gap-2">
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
    </>
  );
}
