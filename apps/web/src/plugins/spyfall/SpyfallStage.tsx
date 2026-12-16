// 插件 2：谁是间谍。沿用「同游」深色雷达星盘美学：本人秘密徽章 + 圆形成员席位 + 24 场景图谱，
// 指认表决浮层、终局指认、间谍猜地反杀与真相揭晓，全部由服务端 SpyfallSnapshot 驱动。
import { SPYFALL_META, type SpyfallLocationSummary, type SpyfallSnapshot } from '@online/shared';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Crosshair, Eye, EyeOff, Hourglass, Lock, MapPin, RotateCcw, ThumbsDown, ThumbsUp, Trophy, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { AutoMarquee } from '../../components/AutoMarquee';
import { GoldButton, LobbyReadyStart } from '../../components/LobbyControls';
import { MemberSeat, seatVoiceOf } from '../../components/MemberSeat';
import { PhaseTimerBar } from '../../components/PhaseTimerBar';
import { getGameAudio, type CueId } from '../../lib/game-audio';
import { useCountdownTicks, useSnapshotBeats } from '../../lib/stage-fx';
import { computePhaseClock, formatCountdown, useServerNow } from '../../lib/time';
import { tintOf } from '../../lib/player-colors';
import { cn } from '../../lib/utils';
import type { GameStageProps } from '../types';
import { spyfallBeats } from './narration';
import { buildSpyfallView, resolutionTitle, type SpyfallView } from './view-model';

export function SpyfallStage({ snapshot, room, client, voice, clockOffsetMs, busy, footerDock }: GameStageProps<SpyfallSnapshot>) {
  const view = useMemo(() => buildSpyfallView(snapshot, room), [snapshot, room]);
  const roundId = snapshot.roundId;
  const [concealed, setConcealed] = useState(false);
  const [crossed, setCrossed] = useState<ReadonlySet<string>>(new Set());
  const [guess, setGuess] = useState<string | null>(null);

  useEffect(() => {
    setCrossed(new Set());
    setGuess(null);
    setConcealed(false);
  }, [roundId]);

  const now = useServerNow(clockOffsetMs);
  const clock = computePhaseClock(snapshot.phaseStartedAt, snapshot.phaseEndsAt, now);

  // 法官播报：开局 / 指认 / 终局指认 / 间谍反杀 / 揭晓；限时阶段最后 5 秒心跳倒计时
  useSnapshotBeats(snapshot, spyfallBeats);
  const timed = snapshot.phase === 'DISCUSSING' || snapshot.phase === 'FINAL_VOTE' || snapshot.phase === 'SPY_LAST_GUESS';
  useCountdownTicks(snapshot.phaseEndsAt, clockOffsetMs, timed);

  const cmd = (action: string, payload: Record<string, unknown>, cue?: CueId) => {
    const sent = client.gameCommand(action, payload);
    if (sent !== null && cue) getGameAudio().playCue(cue);
    return sent;
  };
  const startRound = () => cmd('start_round', {});
  const accuse = (targetPlayerId: string) => roundId && cmd('start_accusation', { roundId, targetPlayerId });
  const castVote = (agree: boolean) => roundId && cmd('cast_accusation_vote', { roundId, agree }, 'vote_lock');
  const finalVote = (targetPlayerId: string) => roundId && cmd('submit_final_vote', { roundId, targetPlayerId }, 'vote_lock');
  const confirmGuess = () => roundId && guess && cmd('spy_guess_location', { roundId, locationId: guess }, 'ui_confirm');
  const returnLobby = () => roundId && cmd('return_to_lobby', { roundId });

  const onLocation = (id: string) => {
    if (view.canSpyGuess) {
      setGuess((g) => (g === id ? null : id));
      return;
    }
    if (!view.isSpy && view.roleKnown) {
      setCrossed((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }
  };

  const res = snapshot.resolution;
  const speaking = voice.activeSpeakerIds;
  const me = room.members.find((m) => m.playerId === snapshot.myPlayerId);

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {/* 状态条 + 倒计时细条 */}
      <div
        data-testid="spyfall-phase"
        data-phase={snapshot.phase}
        className="shrink-0 border-b bg-base-950/80 px-3 py-2 md:px-5"
      >
        <div className="mx-auto flex max-w-[1060px] items-center gap-3">
          <span className="flex shrink-0 items-center gap-1.5 text-[14px] font-bold text-ivory-50">
            <Crosshair className="size-4 text-[#6fe0c8]" />
            {view.phaseLabel}
          </span>
          <PhaseTimerBar clock={clock} accentClass="bg-[#6fe0c8]" />
        </div>
      </div>

      <main className="spy-field relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="mx-auto flex max-w-[1060px] flex-col gap-4 px-3 py-4 md:grid md:grid-cols-[300px_1fr] md:gap-5 md:px-5 md:py-5">
          <div className="flex min-w-0 flex-col gap-4">
            {view.roleKnown ? (
              <SecretBadge snapshot={snapshot} concealed={concealed} onToggle={() => setConcealed((c) => !c)} />
            ) : (
              <LobbyIntro />
            )}

            <section aria-label="成员" className="rounded-2xl bg-base-900/70 p-3 ring-1 ring-ivory-200/8">
              <div className="mb-2 flex items-center justify-between text-[12px] text-ivory-200/60">
                <span>成员 {room.members.length}/{SPYFALL_META.maxPlayers}</span>
                {snapshot.phase === 'FINAL_VOTE' && <span className="text-amber">点一位成员锁定终局指认</span>}
              </div>
              <div className="flex flex-wrap justify-center gap-x-1 gap-y-3">
                {room.members.map((m) => {
                  const isMe = m.playerId === snapshot.myPlayerId;
                  const locked = view.finalVoteLocked.has(m.playerId);
                  const canPick = view.canFinalVote && !isMe;
                  const accusable = view.canAccuse && !isMe;
                  const roleAtEnd = res?.allRoles.find((r) => r.playerId === m.playerId);
                  return (
                    <MemberSeat
                      key={m.playerId}
                      member={m}
                      isMe={isMe}
                      size="sm"
                      voice={seatVoiceOf(m, speaking)}
                      ready={snapshot.phase === 'LOBBY' ? m.isReady : null}
                      selected={view.myFinalVoteTargetId === m.playerId || view.accusation?.targetId === m.playerId}
                      aimable={canPick}
                      testId={canPick ? `spyfall-final-vote-btn-${m.playerId}` : undefined}
                      onClick={canPick ? () => finalVote(m.playerId) : undefined}
                      badge={
                        locked && snapshot.phase === 'FINAL_VOTE' ? (
                          <span className="grid size-[20px] place-items-center rounded-full bg-[#8e2f22] text-[#f3dcb0] ring-2 ring-base-950" title="已锁定">
                            <Lock className="size-3" strokeWidth={2.8} />
                          </span>
                        ) : undefined
                      }
                      face={roleAtEnd?.isSpy ? <SpyGlyph className="size-[70%]" /> : undefined}
                      caption={
                        accusable ? (
                          <button
                            type="button"
                            data-testid={`spyfall-accuse-btn-${m.playerId}`}
                            onClick={() => accuse(m.playerId)}
                            className="flex h-7 max-w-full items-center gap-1 rounded-full bg-bad/15 px-2 text-[11px] font-bold text-bad ring-1 ring-bad/40 transition hover:bg-bad/25"
                          >
                            <Crosshair className="size-3 shrink-0" />
                            <AutoMarquee>指认 {m.nickname}</AutoMarquee>
                          </button>
                        ) : roleAtEnd ? (
                          <AutoMarquee className="max-w-full text-[11px] text-ivory-200/70">{roleAtEnd.isSpy ? '间谍' : roleAtEnd.occupationZh}</AutoMarquee>
                        ) : undefined
                      }
                    />
                  );
                })}
              </div>
              {snapshot.phase === 'DISCUSSING' && snapshot.myAccusationUsed && (
                <p className="mt-2 text-center text-[11px] text-ivory-200/50">本局你已用过一次指认</p>
              )}
            </section>
          </div>

          <LocationAtlas
            view={view}
            snapshot={snapshot}
            crossed={crossed}
            guess={guess}
            onPick={onLocation}
            onConfirmGuess={confirmGuess}
            busy={busy}
          />
        </div>
      </main>

      <AnimatePresence>
        {view.accusation && snapshot.phase === 'ACCUSING' && (
          <AccusationPanel key="acc" view={view} room={room} serverNow={now} onVote={castVote} />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {res && snapshot.phase === 'RESOLUTION' && (
          <motion.div
            key="res"
            data-testid="spyfall-resolution-banner"
            initial={{ y: -30, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -30, opacity: 0 }}
            className="glass absolute left-1/2 top-14 z-40 flex w-[calc(100%-16px)] max-w-[520px] -translate-x-1/2 flex-col gap-2 rounded-2xl p-3 shadow-[var(--shadow-float)]"
          >
            <div className="flex items-center gap-2.5">
              <span className="grid size-11 shrink-0 place-items-center rounded-full ring-2" style={{ ['--tw-ring-color' as string]: res.winner === 'SPY' ? '#e06a55' : '#6fe0c8' }}>
                {res.winner === 'SPY' ? <SpyGlyph className="size-8" /> : <MapPin className="size-6 text-[#6fe0c8]" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-serif text-[18px] font-bold tracking-wider text-ivory-50">{resolutionTitle(res.winner)}</span>
                  {me && (
                    <span
                      className={cn(
                        'flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-bold',
                        (res.winner === 'SPY') === (res.spyPlayerId === me.playerId) ? 'bg-gold text-base-950' : 'bg-[#4b545d] text-ivory-100',
                      )}
                    >
                      {(res.winner === 'SPY') === (res.spyPlayerId === me.playerId) ? <Trophy className="size-3" /> : <X className="size-3" />}
                      {(res.winner === 'SPY') === (res.spyPlayerId === me.playerId) ? '你赢了' : '你输了'}
                    </span>
                  )}
                </div>
                <div className="text-[12px] text-ivory-200/75">{res.winReasonZh}</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="flex items-center gap-1 rounded-full bg-base-950/60 px-2 py-1 ring-1 ring-ivory-200/10">
                <MapPin className="size-3.5 text-[#6fe0c8]" />
                真实地点：<b className="text-ivory-50">{res.realLocation.nameZh}</b>
              </span>
              <span className="flex items-center gap-1 rounded-full bg-base-950/60 px-2 py-1 ring-1 ring-ivory-200/10">
                <SpyGlyph className="size-3.5" />
                间谍：<b className="text-ivory-50">{res.spyNickname}</b>
              </span>
              {res.guessedLocation && (
                <span className="flex items-center gap-1 rounded-full bg-base-950/60 px-2 py-1 ring-1 ring-ivory-200/10">
                  <Crosshair className="size-3.5 text-bad" />
                  间谍猜：{res.guessedLocation.nameZh}
                </span>
              )}
            </div>
            <div className="flex justify-end">
              {view.isHost ? (
                <GoldButton testId="return-lobby-btn" onClick={() => void returnLobby()} icon={<RotateCcw className="size-4" strokeWidth={2.5} />}>
                  再来一局
                </GoldButton>
              ) : (
                <span className="flex h-10 items-center gap-1 rounded-xl px-2 text-[12px] text-ivory-200/65 ring-1 ring-ivory-200/15">
                  <Hourglass className="size-3.5" />
                  等房主开局
                </span>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="mx-auto flex max-w-[1060px] items-center gap-2">
          <div className="flex min-w-0 flex-1 justify-center">
            {snapshot.phase === 'LOBBY' ? (
              <LobbyReadyStart
                room={room}
                myPlayerId={snapshot.myPlayerId}
                minPlayers={SPYFALL_META.minPlayers}
                maxPlayers={SPYFALL_META.maxPlayers}
                busy={busy}
                onToggleReady={() => client.send({ event: 'toggle_ready', ready: !(me?.isReady ?? false) })}
                onStart={() => void startRound()}
              />
            ) : (
              <PhaseHint view={view} snapshot={snapshot} />
            )}
          </div>
          {footerDock}
        </div>
      </footer>
    </div>
  );
}

function PhaseHint({ view, snapshot }: { view: SpyfallView; snapshot: SpyfallSnapshot }) {
  let text: string;
  switch (snapshot.phase) {
    case 'DISCUSSING':
      text = view.isSpy ? '听清线索，猜出地点即可反杀' : '轮流提问，揪出不知道地点的人';
      break;
    case 'ACCUSING':
      text = '指认表决进行中';
      break;
    case 'FINAL_VOTE':
      text = view.myFinalVoteTargetId ? '已锁定，等其他人' : '时间到！点一位成员锁定终局指认';
      break;
    case 'SPY_LAST_GUESS':
      text = view.isSpy ? '你被识破了！最后一次机会：猜出地点' : '间谍正在猜地点';
      break;
    default:
      text = '本局结束';
  }
  return <AutoMarquee className="rounded-full bg-base-950/60 px-4 py-2.5 text-[13px] font-semibold text-ivory-100 ring-1 ring-ivory-200/15">{text}</AutoMarquee>;
}

/** 间谍纹章：放大镜 + 兜帽剪影（复用大厅 SpyArt 纹章语汇）。 */
function SpyGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <circle cx={27} cy={27} r={14} fill="#dff5ef" stroke="#1d3436" strokeWidth={4} />
      <circle cx={27} cy={27} r={6} fill="#2f7f74" />
      <circle cx={27} cy={27} r={2.6} fill="#13201f" />
      <path d="M37.5 37.5 L50 50" stroke="#1d3436" strokeWidth={7} strokeLinecap="round" />
      <path d="M38.5 38.5 L49 49" stroke="#b98a4a" strokeWidth={3.5} strokeLinecap="round" />
    </svg>
  );
}

function LobbyIntro() {
  return (
    <section className="flex items-center gap-3 rounded-2xl bg-base-900/70 p-3 ring-1 ring-ivory-200/8">
      <span className="grid size-14 shrink-0 place-items-center rounded-full bg-[radial-gradient(circle_at_38%_32%,#fbf9f4,#e3ddcf_70%,#cfc6b2)] p-2 ring-[3px] ring-[#6fe0c8]">
        <SpyGlyph className="size-full" />
      </span>
      <div className="min-w-0 text-[13px] leading-relaxed text-ivory-200/75">
        开局后除一名间谍外，所有人都会知道同一个秘密地点和自己的职业。用语音互相试探，找出间谍；间谍猜中地点即可反杀。
      </div>
    </section>
  );
}

function SecretBadge({ snapshot, concealed, onToggle }: { snapshot: SpyfallSnapshot; concealed: boolean; onToggle: () => void }) {
  const isSpy = snapshot.myRole === 'SPY';
  return (
    <section
      data-testid="spyfall-my-role"
      data-role={snapshot.myRole ?? ''}
      className={cn('relative flex items-center gap-3 rounded-2xl p-3 ring-1', isSpy ? 'bg-[#2a1614]/80 ring-bad/40' : 'bg-[#0f2a2a]/80 ring-[#6fe0c8]/35')}
    >
      <span
        className={cn(
          'grid size-16 shrink-0 place-items-center rounded-full p-2 ring-[3px]',
          'bg-[radial-gradient(circle_at_38%_32%,#fbf9f4,#e3ddcf_70%,#cfc6b2)]',
          isSpy ? 'ring-bad' : 'ring-[#6fe0c8]',
        )}
      >
        {isSpy ? <SpyGlyph className="size-full" /> : <MapPin className="size-8 text-[#1d3436]" strokeWidth={2.4} />}
      </span>
      <div className={cn('min-w-0 flex-1 transition', concealed && 'select-none blur-md')}>
        <div className="text-[11px] tracking-[0.2em] text-ivory-200/55">{isSpy ? '你的身份' : '秘密地点'}</div>
        <AutoMarquee as="div" className="font-serif text-[20px] font-bold text-ivory-50">{isSpy ? '你是间谍' : (snapshot.myLocation?.nameZh ?? '')}</AutoMarquee>
        <AutoMarquee as="div" className="text-[12px] text-ivory-200/75">
          {isSpy ? '不知道地点，靠对话推断' : `你的职业：${snapshot.myOccupationZh ?? ''}`}
        </AutoMarquee>
      </div>
      <button
        type="button"
        onClick={onToggle}
        aria-label={concealed ? '显示身份' : '遮住身份防偷看'}
        title={concealed ? '显示身份' : '遮住身份防偷看'}
        className="grid size-9 shrink-0 place-items-center rounded-full bg-base-950/60 text-ivory-200/75 ring-1 ring-ivory-200/15 hover:text-ivory-50"
      >
        {concealed ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
      </button>
    </section>
  );
}

function LocationAtlas({
  view,
  snapshot,
  crossed,
  guess,
  onPick,
  onConfirmGuess,
  busy,
}: {
  view: SpyfallView;
  snapshot: SpyfallSnapshot;
  crossed: ReadonlySet<string>;
  guess: string | null;
  onPick: (id: string) => void;
  onConfirmGuess: () => void;
  busy: boolean;
}) {
  const res = snapshot.resolution;
  const lastChance = snapshot.phase === 'SPY_LAST_GUESS' && view.isSpy;
  const guessName = view.locations.find((l) => l.id === guess)?.nameZh;
  return (
    <section
      aria-label="场景图谱"
      className={cn('min-w-0 rounded-2xl bg-base-900/70 p-3 ring-1 transition', lastChance ? 'ring-2 ring-bad shadow-[0_0_30px_rgba(224,106,85,0.35)]' : 'ring-ivory-200/8')}
    >
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-bold text-ivory-50">场景图谱</span>
        <span className="text-[11px] text-ivory-200/55">
          {view.canSpyGuess ? '选一个地点后确认反杀' : view.roleKnown && !view.isSpy ? '轻点可把排除的地点标灰' : `${view.locations.length} 个候选地点`}
        </span>
        <div className="flex-1" />
        {view.canSpyGuess && (
          <GoldButton
            testId="spyfall-guess-confirm-btn"
            onClick={onConfirmGuess}
            disabled={!guess || busy}
            icon={<Crosshair className="size-4" />}
            className={cn('h-9 text-[13px]', lastChance && 'bg-bad text-base-950')}
          >
            <AutoMarquee className="max-w-[9rem]">{guessName ? `猜「${guessName}」反杀` : '猜此地点反杀'}</AutoMarquee>
          </GoldButton>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {view.locations.map((l, i) => (
          <LocationNode
            key={l.id}
            loc={l}
            index={i}
            crossed={crossed.has(l.id)}
            selected={guess === l.id}
            real={res?.realLocation.id === l.id}
            guessed={res?.guessedLocation?.id === l.id}
            interactive={view.canSpyGuess || (view.roleKnown && !view.isSpy && snapshot.phase !== 'RESOLUTION')}
            onPick={() => onPick(l.id)}
          />
        ))}
      </div>
    </section>
  );
}

function LocationNode({
  loc,
  index,
  crossed,
  selected,
  real,
  guessed,
  interactive,
  onPick,
}: {
  loc: SpyfallLocationSummary;
  index: number;
  crossed: boolean;
  selected: boolean;
  real: boolean;
  guessed: boolean;
  interactive: boolean;
  onPick: () => void;
}) {
  const hue = tintOf(index).color;
  return (
    <button
      type="button"
      data-testid={`spyfall-location-card-${loc.id}`}
      aria-pressed={selected || crossed}
      disabled={!interactive}
      onClick={onPick}
      className={cn(
        'relative flex h-12 min-w-0 items-center gap-2 rounded-full bg-base-950/60 pl-1.5 pr-3 text-left ring-1 ring-ivory-200/10 transition',
        interactive && 'hover:ring-ivory-200/30',
        crossed && 'opacity-35',
        selected && 'bg-bad/15 ring-2 ring-bad',
        real && 'bg-[#6fe0c8]/15 ring-2 ring-[#6fe0c8]',
        guessed && !real && 'ring-2 ring-bad',
      )}
    >
      <span className="relative grid size-9 shrink-0 place-items-center rounded-full ring-1" style={{ ['--tw-ring-color' as string]: `${hue}88`, background: `radial-gradient(circle, ${hue}33, transparent 70%)` }}>
        <span className="absolute inset-[3px] rounded-full border border-dashed" style={{ borderColor: `${hue}66` }} />
        <span className="text-[13px] font-bold" style={{ color: hue }}>
          {Array.from(loc.nameZh)[0]}
        </span>
      </span>
      <AutoMarquee className={cn('min-w-0 flex-1 text-[13px] font-medium text-ivory-100', crossed && 'line-through')}>{loc.nameZh}</AutoMarquee>
      {selected && <Check className="ml-auto size-4 shrink-0 text-bad" strokeWidth={3} />}
      {real && <MapPin className="ml-auto size-4 shrink-0 text-[#6fe0c8]" />}
    </button>
  );
}

function AccusationPanel({
  view,
  room,
  serverNow,
  onVote,
}: {
  view: SpyfallView;
  room: GameStageProps<SpyfallSnapshot>['room'];
  serverNow: number;
  onVote: (agree: boolean) => void;
}) {
  const acc = view.accusation!;
  const colorOf = (id: string) => tintOf(room.members.find((m) => m.playerId === id)?.colorIndex).color;
  return (
    <motion.div
      initial={{ y: 30, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ y: 30, opacity: 0 }}
      className="glass absolute bottom-[76px] left-1/2 z-40 flex w-[calc(100%-16px)] max-w-[460px] -translate-x-1/2 flex-col gap-2.5 rounded-2xl p-3 shadow-[var(--shadow-float)] md:bottom-[88px]"
    >
      <div className="flex items-center gap-2 text-[14px]">
        <Crosshair className="size-5 shrink-0 text-bad" />
        <span className="min-w-0 flex-1">
          <b style={{ color: colorOf(acc.accuserId) }}>{acc.accuserName}</b> 指认 <b style={{ color: colorOf(acc.targetId) }}>{acc.targetName}</b> 是间谍
        </span>
        <span className="tabular shrink-0 font-mono text-[12px] text-ivory-200/70">{formatCountdown(Math.max(0, acc.endsAt - serverNow))}</span>
      </div>
      <div className="flex items-center gap-1.5">
        {acc.voters.map((v) => (
          <span
            key={v.playerId}
            title={room.members.find((m) => m.playerId === v.playerId)?.nickname}
            className={cn(
              'grid size-6 place-items-center rounded-full ring-2',
              v.stance === 'agree' ? 'bg-speak/80 text-base-950' : v.stance === 'disagree' ? 'bg-bad/80 text-base-950' : 'bg-base-950 text-ivory-200/40',
            )}
            style={{ ['--tw-ring-color' as string]: colorOf(v.playerId) }}
          >
            {v.stance === 'agree' ? <Check className="size-3.5" strokeWidth={3} /> : v.stance === 'disagree' ? <X className="size-3.5" strokeWidth={3} /> : null}
          </span>
        ))}
        <span className="ml-1 text-[12px] text-ivory-200/60">
          同意 {acc.voters.filter((v) => v.stance === 'agree').length} · 反对 {acc.voters.filter((v) => v.stance === 'disagree').length}
        </span>
      </div>
      {acc.myStance === 'pending' ? (
        <div className="grid grid-cols-2 gap-2">
          <GoldButton testId="spyfall-accusation-agree" onClick={() => onVote(true)} icon={<ThumbsUp className="size-4" />}>
            同意
          </GoldButton>
          <GoldButton testId="spyfall-accusation-disagree" tone="quiet" onClick={() => onVote(false)} icon={<ThumbsDown className="size-4" />}>
            反对
          </GoldButton>
        </div>
      ) : (
        <div className="text-center text-[12px] text-ivory-200/65">
          {acc.myStance === 'ineligible' ? '你是被指认者，不参与表决' : '已表决，等待其他人'}
        </div>
      )}
    </motion.div>
  );
}
