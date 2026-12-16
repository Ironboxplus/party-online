// 插件 3：你画我猜。同游深色调 + 暖色画纸：状态条（阶段 / 画手 / 线索 / 倒计时）、
// 实时矢量画板（抬手提交 draw_stroke，增量监听 plugin_event，重连按快照 strokes 完整重绘）、
// 画手工具条、猜词输入与猜词流（快照基线 + guess_message 增量）、积分榜，以及选词 / 揭晓 / 终局浮层。
// 全部由 DrawGuessSnapshot 与插件增量事件驱动。
import { DRAW_GUESS_META, type DrawGuessFeedEntry, type DrawGuessSnapshot, type DrawPoint, type PublicRoomMeta } from '@online/shared';
import { AnimatePresence, motion } from 'motion/react';
import { Brush, Check, Eraser, Hourglass, Lightbulb, Paintbrush, RotateCcw, Send, Trash2, Trophy, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AutoMarquee } from '../../components/AutoMarquee';
import { DrawArt } from '../../components/GameArt';
import { GoldButton, LobbyReadyStart } from '../../components/LobbyControls';
import { PhaseTimerBar } from '../../components/PhaseTimerBar';
import { createCommandId } from '../../lib/command-id';
import { useCountdownTicks, useSnapshotBeats } from '../../lib/stage-fx';
import { initialOf, tintOf } from '../../lib/player-colors';
import { computePhaseClock, useServerNow } from '../../lib/time';
import { cn } from '../../lib/utils';
import type { GameStageProps } from '../types';
import { splitPoints } from './canvas-model';
import { DrawCanvas, type BrushSettings } from './DrawCanvas';
import { drawGuessBeats } from './narration';
import { useDrawGuessSync } from './useDrawGuessSync';
import { DRAW_PALETTE, DRAW_WIDTHS, buildDrawGuessView, type DrawGuessView } from './view-model';

export function DrawGuessStage({ snapshot, room, client, clockOffsetMs, busy, footerDock }: GameStageProps<DrawGuessSnapshot>) {
  const view = useMemo(() => buildDrawGuessView(snapshot, room), [snapshot, room]);
  const { strokes, addLocalStroke, guesses } = useDrawGuessSync(client);
  const [brush, setBrush] = useState<BrushSettings>({ tool: 'pen', color: DRAW_PALETTE[0], width: DRAW_WIDTHS[1].width });
  const [rounds, setRounds] = useState(1);
  const now = useServerNow(clockOffsetMs);
  const clock = computePhaseClock(snapshot.phaseStartedAt, snapshot.phaseEndsAt, now);
  const me = room.members.find((m) => m.playerId === snapshot.myPlayerId);

  // 法官播报：轮换画师 / 开画 / 有人猜中（金色飘字）/ 揭晓 / 冠军；绘画期最后 5 秒心跳倒计时
  useSnapshotBeats(snapshot, drawGuessBeats);
  useCountdownTicks(snapshot.phaseEndsAt, clockOffsetMs, snapshot.phase === 'DRAWING');

  const cmd = (action: string, payload: Record<string, unknown>) => client.gameCommand(action, payload);
  const turnRef = view.turn;

  const commitStroke = (points: DrawPoint[], b: BrushSettings) => {
    if (!turnRef || !view.canDraw) return;
    for (const seg of splitPoints(points)) {
      const stroke = { id: createCommandId(), tool: b.tool, color: b.color, width: b.width, points: seg };
      if (cmd('draw_stroke', { ...turnRef, stroke }) !== null) addLocalStroke(stroke);
    }
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div data-testid="draw-guess-phase" data-phase={snapshot.phase} className="shrink-0 border-b bg-base-950/80 px-3 py-2 md:px-5">
        <div className="mx-auto flex max-w-[1100px] flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="flex shrink-0 items-center gap-1.5 text-[14px] font-bold text-ivory-50">
            <Paintbrush className="size-4 text-[#f0a35e]" />
            {view.phaseLabel}
          </span>
          {view.turnLabel && snapshot.phase !== 'LOBBY' && <span className="shrink-0 text-[12px] text-ivory-200/60">{view.turnLabel}</span>}
          <ClueChip view={view} snapshot={snapshot} />
          <div className="flex min-w-[120px] flex-1 items-center gap-3">
            <PhaseTimerBar clock={clock} accentClass="bg-[#f0a35e]" />
          </div>
        </div>
      </div>

      <main className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="mx-auto flex max-w-[1100px] flex-col gap-3 px-3 py-3 md:grid md:grid-cols-[1fr_300px] md:gap-5 md:px-5 md:py-5">
          <div className="flex min-w-0 flex-col gap-2.5">
            <div className="draw-paper relative aspect-[4/3] w-full overflow-hidden rounded-2xl shadow-[var(--shadow-float)] ring-1 ring-ivory-200/15">
              <DrawCanvas strokes={strokes} canDraw={view.canDraw} brush={brush} onCommit={commitStroke} />
              <AnimatePresence>
                {snapshot.phase !== 'DRAWING' && (
                  <motion.div
                    key={snapshot.phase}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="absolute inset-0 grid place-items-center bg-base-950/70 p-4 backdrop-blur-[2px]"
                  >
                    <CanvasOverlay
                      view={view}
                      snapshot={snapshot}
                      busy={busy}
                      onChoose={(wordId) => turnRef && cmd('choose_word', { ...turnRef, wordId })}
                      onReturnLobby={() => snapshot.roundId && cmd('return_to_lobby', { roundId: snapshot.roundId })}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            {view.canDraw && turnRef && (
              <DrawToolbar
                brush={brush}
                onBrush={setBrush}
                onUndo={() => cmd('undo_stroke', turnRef)}
                onClear={() => cmd('clear_canvas', turnRef)}
              />
            )}
          </div>

          <aside className="flex min-w-0 flex-col gap-3">
            <GuessBox view={view} onSubmit={(text) => turnRef !== null && cmd('submit_guess', { ...turnRef, text }) !== null} />
            <GuessFeed entries={guesses} room={room} />
            <Leaderboard snapshot={snapshot} room={room} />
          </aside>
        </div>
      </main>

      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="mx-auto flex max-w-[1100px] items-center gap-2">
          <div className="flex min-w-0 flex-1 justify-center">
            {snapshot.phase === 'LOBBY' ? (
              <LobbyReadyStart
                room={room}
                myPlayerId={snapshot.myPlayerId}
                minPlayers={DRAW_GUESS_META.minPlayers}
                maxPlayers={DRAW_GUESS_META.maxPlayers}
                busy={busy}
                onToggleReady={() => client.send({ event: 'toggle_ready', ready: !(me?.isReady ?? false) })}
                onStart={() => void cmd('start_round', { roundsPerPlayer: rounds })}
                extra={view.isHost ? <RoundsPicker value={rounds} onChange={setRounds} /> : undefined}
              />
            ) : (
              <AutoMarquee className="rounded-full bg-base-950/60 px-4 py-2.5 text-[13px] font-semibold text-ivory-100 ring-1 ring-ivory-200/15">
                {phaseHint(view, snapshot)}
              </AutoMarquee>
            )}
          </div>
          {footerDock}
        </div>
      </footer>
    </div>
  );
}

function phaseHint(view: DrawGuessView, s: DrawGuessSnapshot): string {
  switch (s.phase) {
    case 'CHOOSING_WORD':
      return view.isDrawer ? '选一个你有把握画出来的词' : `${view.drawerName} 正在选词`;
    case 'DRAWING':
      if (view.isDrawer) return '用画面表达，别写字哦';
      return view.iGuessed ? '你已猜中，等其他人' : '看图猜词，越快得分越高';
    case 'TURN_REVEAL':
      return '本笔揭晓，马上轮到下一位';
    default:
      return '本局结束';
  }
}

function ClueChip({ view, snapshot }: { view: DrawGuessView; snapshot: DrawGuessSnapshot }) {
  if (snapshot.phase === 'DRAWING' && view.isDrawer && snapshot.mySecretWord) {
    return (
      <span data-testid="draw-secret-word" className="flex min-w-0 items-center gap-1.5 rounded-full bg-[#f0a35e]/15 px-2.5 py-1 text-[13px] text-ivory-50 ring-1 ring-[#f0a35e]/50">
        <Brush className="size-3.5 shrink-0 text-[#f0a35e]" />
        <span className="shrink-0 text-ivory-200/70">题目</span>
        <AutoMarquee as="b">{snapshot.mySecretWord.text}</AutoMarquee>
        <span className="shrink-0 text-[11px] text-ivory-200/55">{snapshot.mySecretWord.category}</span>
      </span>
    );
  }
  if (snapshot.phase === 'DRAWING') {
    return (
      <span className="flex min-w-0 items-center gap-1.5 rounded-full bg-base-900/80 px-2.5 py-1 text-[12px] text-ivory-200/80 ring-1 ring-ivory-200/10">
        <Lightbulb className={cn('size-3.5 shrink-0', snapshot.hintRevealed ? 'text-amber' : 'text-ivory-200/40')} />
        <AutoMarquee>
          {view.drawerName} 作画 · {view.clueZh}
        </AutoMarquee>
      </span>
    );
  }
  return null;
}

function CanvasOverlay({
  view,
  snapshot,
  busy,
  onChoose,
  onReturnLobby,
}: {
  view: DrawGuessView;
  snapshot: DrawGuessSnapshot;
  busy: boolean;
  onChoose: (wordId: string) => void;
  onReturnLobby: () => void;
}) {
  switch (snapshot.phase) {
    case 'LOBBY':
      return (
        <div className="flex max-w-[420px] flex-col items-center gap-3 text-center">
          <div className="size-20 overflow-hidden rounded-full ring-[3px] ring-[#f0a35e]">
            <DrawArt />
          </div>
          <p className="text-[13px] leading-relaxed text-ivory-100/85">
            轮流执笔：画手从三个词里选一个画出来，其他人在右侧输入猜测。猜得越快得分越高，画手也会随猜中人数加分。
          </p>
        </div>
      );
    case 'CHOOSING_WORD':
      return view.isDrawer ? (
        <div className="flex w-full max-w-[460px] flex-col items-center gap-3">
          <span className="text-[14px] font-bold text-ivory-50">选一个词来画</span>
          <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-3">
            {snapshot.candidateWords.map((w, i) => (
              <button
                key={w.id}
                type="button"
                data-testid={`draw-word-option-${i}`}
                disabled={busy}
                onClick={() => onChoose(w.id)}
                className="flex flex-col items-center gap-0.5 rounded-2xl bg-base-900/90 px-3 py-3 ring-1 ring-[#f0a35e]/40 transition hover:bg-base-800 hover:ring-[#f0a35e] active:scale-95 disabled:opacity-50"
              >
                <span className="text-[18px] font-bold text-ivory-50">{w.text}</span>
                <span className="text-[11px] text-ivory-200/60">{w.category}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-[14px] text-ivory-100">
          <Hourglass className="size-4 animate-pulse text-[#f0a35e]" />
          <b>{view.drawerName}</b> 正在选词…
        </div>
      );
    case 'TURN_REVEAL':
      return (
        <div className="flex flex-col items-center gap-1.5 text-center">
          <span className="text-[12px] tracking-[0.2em] text-ivory-200/60">答案揭晓</span>
          <span className="font-serif text-[30px] font-bold text-ivory-50">{snapshot.revealedWord?.text ?? ''}</span>
          <span className="text-[12px] text-ivory-200/70">
            {snapshot.guessedPlayerIds.length > 0 ? `${snapshot.guessedPlayerIds.length} 人猜中` : '这一笔无人猜中'}
          </span>
        </div>
      );
    case 'GAME_OVER': {
      const top = snapshot.scores.slice(0, 3);
      return (
        <div className="flex flex-col items-center gap-3">
          <span className="flex items-center gap-1.5 font-serif text-[20px] font-bold text-ivory-50">
            <Trophy className="size-5 text-gold" />
            总分排行
          </span>
          <ol className="flex items-end gap-3">
            {top.map((s) => (
              <li key={s.playerId} className="flex flex-col items-center gap-1">
                <AutoMarquee className="max-w-[6rem] text-[13px] font-bold text-ivory-50">{s.nickname}</AutoMarquee>
                <span
                  className={cn('grid w-16 place-items-center rounded-t-xl bg-base-900/90 font-mono text-[15px] font-bold ring-1 ring-ivory-200/15', s.rank === 1 ? 'h-20 text-gold' : s.rank === 2 ? 'h-14 text-ivory-100' : 'h-10 text-ivory-200/80')}
                >
                  {s.score}
                </span>
              </li>
            ))}
          </ol>
          {view.isHost ? (
            <GoldButton testId="return-lobby-btn" onClick={onReturnLobby} icon={<RotateCcw className="size-4" strokeWidth={2.5} />}>
              再来一局
            </GoldButton>
          ) : (
            <span className="flex h-10 items-center gap-1 rounded-xl px-2 text-[12px] text-ivory-200/65 ring-1 ring-ivory-200/15">
              <Hourglass className="size-3.5" />
              等房主开局
            </span>
          )}
        </div>
      );
    }
    default:
      return null;
  }
}

function DrawToolbar({
  brush,
  onBrush,
  onUndo,
  onClear,
}: {
  brush: BrushSettings;
  onBrush: (b: BrushSettings) => void;
  onUndo: () => void;
  onClear: () => void;
}) {
  const toolBtn = 'grid size-9 shrink-0 place-items-center rounded-full ring-1 transition active:scale-95';
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-base-900/70 p-2 ring-1 ring-ivory-200/8">
      <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="画笔颜色">
        {DRAW_PALETTE.map((c) => {
          const active = brush.tool === 'pen' && brush.color === c;
          return (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={`颜色 ${c}`}
              onClick={() => onBrush({ ...brush, tool: 'pen', color: c })}
              className={cn('size-7 rounded-full ring-2 ring-offset-2 ring-offset-base-900 transition', active ? 'ring-ivory-50' : 'ring-transparent')}
              style={{ background: c }}
            />
          );
        })}
      </div>
      <div className="flex items-center gap-1" role="radiogroup" aria-label="笔宽">
        {DRAW_WIDTHS.map((w) => (
          <button
            key={w.id}
            type="button"
            role="radio"
            aria-checked={brush.width === w.width}
            aria-label={`${w.label}笔`}
            onClick={() => onBrush({ ...brush, width: w.width })}
            className={cn(toolBtn, brush.width === w.width ? 'bg-ivory-100/15 ring-ivory-100/60' : 'ring-ivory-200/15')}
          >
            <span className="rounded-full bg-ivory-100" style={{ width: Math.max(3, w.width / 1.4), height: Math.max(3, w.width / 1.4) }} />
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-pressed={brush.tool === 'eraser'}
        aria-label="橡皮擦"
        title="橡皮擦"
        onClick={() => onBrush({ ...brush, tool: brush.tool === 'eraser' ? 'pen' : 'eraser' })}
        className={cn(toolBtn, brush.tool === 'eraser' ? 'bg-ivory-100/15 ring-ivory-100/60 text-ivory-50' : 'text-ivory-200/80 ring-ivory-200/15')}
      >
        <Eraser className="size-4" />
      </button>
      <div className="flex-1" />
      <button type="button" data-testid="draw-undo-btn" aria-label="撤销上一笔" title="撤销上一笔" onClick={onUndo} className={cn(toolBtn, 'text-ivory-100 ring-ivory-200/20 hover:bg-base-800')}>
        <Undo2 className="size-4" />
      </button>
      <button type="button" data-testid="draw-clear-btn" aria-label="清空画板" title="清空画板" onClick={onClear} className={cn(toolBtn, 'text-bad ring-bad/40 hover:bg-bad/15')}>
        <Trash2 className="size-4" />
      </button>
    </div>
  );
}

function GuessBox({ view, onSubmit }: { view: DrawGuessView; onSubmit: (text: string) => boolean }) {
  const [text, setText] = useState('');
  const turnKey = view.turn ? `${view.turn.roundId}:${view.turn.turnIndex}` : '';
  useEffect(() => setText(''), [turnKey]);
  const placeholder = view.isDrawer && view.phase === 'DRAWING' ? '你是画手，专心作画' : view.iGuessed ? '你已猜中' : view.canGuess ? '输入你的猜测' : '作画开始后可以猜词';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || !view.canGuess) return;
    if (onSubmit(t)) setText('');
  };
  return (
    <form onSubmit={submit} className="flex items-center gap-2 rounded-2xl bg-base-900/70 p-2 ring-1 ring-ivory-200/8">
      <input
        data-testid="draw-guess-input"
        value={text}
        maxLength={40}
        disabled={!view.canGuess}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label="猜词"
        className="h-10 min-w-0 flex-1 rounded-xl bg-base-950/70 px-3 text-[14px] text-ivory-50 outline-none ring-1 ring-ivory-200/15 placeholder:text-ivory-200/40 focus:ring-[#f0a35e]/70 disabled:opacity-60"
      />
      <button
        type="submit"
        data-testid="draw-guess-submit"
        disabled={!view.canGuess || text.trim() === ''}
        aria-label="提交猜测"
        className="grid size-10 shrink-0 place-items-center rounded-xl bg-gold text-base-950 transition active:scale-95 disabled:opacity-45"
      >
        <Send className="size-4" />
      </button>
    </form>
  );
}

function GuessFeed({ entries, room }: { entries: readonly DrawGuessFeedEntry[]; room: PublicRoomMeta }) {
  const colorOf = (id: string | null) => tintOf(room.members.find((m) => m.playerId === id)?.colorIndex).color;
  return (
    <section aria-label="猜词流" className="rounded-2xl bg-base-900/70 p-2.5 ring-1 ring-ivory-200/8">
      <div className="mb-1.5 text-[12px] text-ivory-200/60">猜词流</div>
      <ol data-testid="draw-guess-feed" className="flex max-h-[180px] flex-col-reverse gap-1 overflow-y-auto md:max-h-[260px]">
        {entries.length === 0 && <li className="text-[12px] text-ivory-200/40">还没有人猜</li>}
        {[...entries].reverse().map((e) => (
          <li
            key={e.id}
            className={cn(
              'break-words rounded-lg px-2 py-1 text-[13px] leading-snug',
              e.kind === 'correct' ? 'bg-speak/15 font-semibold text-speak' : e.kind === 'system' ? 'text-ivory-200/60' : 'text-ivory-100',
            )}
          >
            {e.kind === 'guess' && e.nickname && (
              <b className="mr-1" style={{ color: colorOf(e.playerId) }}>
                {e.nickname}：
              </b>
            )}
            {e.kind === 'correct' && <Check className="mr-1 inline size-3.5 align-[-2px]" strokeWidth={3} />}
            {e.text}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Leaderboard({ snapshot, room }: { snapshot: DrawGuessSnapshot; room: PublicRoomMeta }) {
  const scoreOf = new Map(snapshot.scores.map((s) => [s.playerId, s.score]));
  const rows = [...room.members].sort((a, b) => (scoreOf.get(b.playerId) ?? 0) - (scoreOf.get(a.playerId) ?? 0));
  const guessed = new Set(snapshot.guessedPlayerIds);
  return (
    <section aria-label="积分榜" className="rounded-2xl bg-base-900/70 p-2.5 ring-1 ring-ivory-200/8">
      <div className="mb-1.5 flex items-center justify-between text-[12px] text-ivory-200/60">
        <span>积分榜</span>
        <span>
          {room.members.length}/{DRAW_GUESS_META.maxPlayers} 人
        </span>
      </div>
      <ol data-testid="draw-leaderboard" className="flex flex-col gap-1">
        {rows.map((m, i) => {
          const tint = tintOf(m.colorIndex);
          const isDrawer = snapshot.currentDrawerId === m.playerId && snapshot.phase !== 'LOBBY' && snapshot.phase !== 'GAME_OVER';
          return (
            <li key={m.playerId} className={cn('flex items-center gap-2 rounded-xl px-1.5 py-1', m.playerId === snapshot.myPlayerId && 'bg-ivory-100/5')}>
              <span className="tabular w-4 shrink-0 text-center font-mono text-[12px] text-ivory-200/50">{i + 1}</span>
              <span className="grid size-7 shrink-0 place-items-center rounded-full text-[12px] font-bold text-base-950" style={{ background: tint.color }}>
                {initialOf(m.nickname)}
              </span>
              <span className={cn('min-w-0 flex-1 truncate text-[13px]', m.isConnected ? 'text-ivory-100' : 'text-ivory-200/45')}>
                {m.nickname}
                {m.playerId === snapshot.myPlayerId && <span className="text-ivory-200/50">（你）</span>}
              </span>
              {isDrawer && <Paintbrush className="size-3.5 shrink-0 text-[#f0a35e]" aria-label="画手" />}
              {guessed.has(m.playerId) && <Check className="size-3.5 shrink-0 text-speak" strokeWidth={3} aria-label="已猜中" />}
              <span className="tabular w-10 shrink-0 text-right font-mono text-[13px] font-bold text-ivory-50">{scoreOf.get(m.playerId) ?? 0}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function RoundsPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="flex h-11 items-center gap-0.5 rounded-full bg-base-950/70 p-1 ring-1 ring-ivory-200/15" role="radiogroup" aria-label="每人作画次数">
      <span className="pl-2 pr-1 text-[12px] text-ivory-200/60">每人</span>
      {[1, 2, 3].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          onClick={() => onChange(n)}
          className={cn('h-full rounded-full px-3 text-[13px] font-semibold transition', value === n ? 'bg-ivory-100 text-base-950' : 'text-ivory-200/75 hover:text-ivory-50')}
        >
          {n} 次
        </button>
      ))}
    </div>
  );
}
