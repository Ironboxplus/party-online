// 插件 1：一夜狼人杀。把定稿 v2 的议事台、阶段轨与底栏接到服务端真实 WerewolfSnapshot 与权威命令。
import {
  isPlayerSeatId,
  type NightActionPayload,
  type PlayerSeatId,
  type PublicRoomMeta,
  type SeatId,
  type WerewolfSnapshot,
} from '@online/shared';
import { ArrowLeftRight, Eye } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../../components/Toast';
import { computePhaseClock, useServerNow } from '../../lib/time';
import type { GameStageProps } from '../types';
import { ActionCenter, MemoryStrip } from './BottomBar';
import { CouncilStage } from './CouncilStage';
import type { SeatVoice } from '../../components/SeatMarks';
import { PhaseRail } from './PhaseRail';
import {
  chipsFrom,
  cueForRecord,
  interactionFor,
  layoutSeats,
  revealFrom,
  seatLabel,
  stagePhaseOf,
  stickersFrom,
  type Flash,
  type Flight,
  type SeatInfo,
} from './view-model';

export function WerewolfStage({ snapshot, room, client, voice, clockOffsetMs, busy, footerDock }: GameStageProps<WerewolfSnapshot>) {
  const say = useToast();
  const seats = useMemo(() => layoutSeats(snapshot, room), [snapshot, room]);
  const stage = stagePhaseOf(snapshot);
  const me = seats.find((s) => s.isMe) ?? null;
  const isHost = room.hostPlayerId === snapshot.myPlayerId;
  const roundId = snapshot.roundId;

  const [draft, setDraft] = useState<SeatId[]>([]);
  const [aim, setAim] = useState<PlayerSeatId | null>(null);
  const [covered, setCovered] = useState(false);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [flight, setFlight] = useState<Flight | null>(null);
  const pendingFlash = useRef<Flash | null>(null);
  const seq = useRef(1);

  // 阶段切换：清理临时选择
  const phaseKey = `${roundId}|${snapshot.phase}|${snapshot.currentNightPhaseId}`;
  useEffect(() => {
    setDraft([]);
    setAim(null);
  }, [phaseKey]);

  // 新一局：解除遮挡
  useEffect(() => {
    setCovered(false);
    setFlash(null);
    setFlight(null);
  }, [roundId]);

  // 狼同伴：快照只在狼人回合窗口内给出同伴 ID，按轮次记住，供之后的席位印记使用
  const [wolfAllies, setWolfAllies] = useState<{ roundId: string | null; ids: readonly string[] }>({ roundId: null, ids: [] });
  const fellow = snapshot.myActionWindow?.fellowWolfPlayerIds;
  useEffect(() => {
    if (fellow && fellow.length > 0 && roundId) setWolfAllies({ roundId, ids: fellow });
  }, [fellow, roundId]);
  const wolfAllyPlayerIds = wolfAllies.roundId === roundId ? wolfAllies.ids : [];
  const wolfAllySeats = seats
    .filter((s) => s.playerId !== null && wolfAllyPlayerIds.includes(s.playerId))
    .map((s) => s.seatId);

  // 新增夜晚记录 → 揭示 / 对飞动画（首个快照里已有的记录不重放，例如刷新重连后）
  const seenRecords = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids = snapshot.myPrivateKnowledge.map((k) => k.id);
    if (seenRecords.current === null) {
      seenRecords.current = new Set(ids);
      return;
    }
    const fresh = snapshot.myPrivateKnowledge.filter((k) => !seenRecords.current!.has(k.id));
    for (const k of fresh) seenRecords.current.add(k.id);
    const latest = fresh[fresh.length - 1];
    if (!latest) return;
    const cue = cueForRecord(latest, snapshot.mySeatId);
    const id = seq.current;
    seq.current += 2;
    if (cue.flash) {
      setFlash({ key: id, ...cue.flash });
      say({ icon: <Eye className="size-4 text-[#e2a73e]" />, text: '已记下，仅你可见' });
    }
    if (cue.flight) {
      setFlight({ key: id, ...cue.flight });
      pendingFlash.current = cue.afterFlight ? { key: id + 1, ...cue.afterFlight } : null;
      say({
        icon: <ArrowLeftRight className="size-4 text-[#e2a73e]" />,
        text:
          latest.kind === 'ROBBER_SWAP'
            ? `已窃取${seatLabel(cue.flight.b, seats)}的身份`
            : `已调换${seatLabel(cue.flight.a, seats)}和${seatLabel(cue.flight.b, seats)}的身份`,
      });
    }
  }, [snapshot.myPrivateKnowledge, snapshot.mySeatId, seats, say]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2400);
    return () => clearTimeout(t);
  }, [flash]);

  const onFlightDone = useCallback(() => {
    setFlight(null);
    if (pendingFlash.current) setFlash(pendingFlash.current);
    pendingFlash.current = null;
  }, []);

  const interaction = useMemo(() => interactionFor(snapshot, seats, draft), [snapshot, seats, draft]);
  const memoryCtx = useMemo(
    () => ({
      seats,
      schedule: snapshot.publicNightSchedule,
      mySeat: snapshot.mySeatId,
      myInitialRole: snapshot.myInitialRole,
      wolfAllyPlayerIds,
    }),
    [seats, snapshot.publicNightSchedule, snapshot.mySeatId, snapshot.myInitialRole, wolfAllyPlayerIds],
  );
  const reveal = useMemo(() => revealFrom(snapshot, seats), [snapshot, seats]);
  const stickers = useMemo(() => (reveal ? {} : stickersFrom(snapshot.myPrivateKnowledge, memoryCtx)), [reveal, snapshot.myPrivateKnowledge, memoryCtx]);
  const chips = useMemo(() => chipsFrom(snapshot.myPrivateKnowledge, memoryCtx), [snapshot.myPrivateKnowledge, memoryCtx]);

  const readyToVote = useMemo(() => new Set(snapshot.readyToVotePlayerIds), [snapshot.readyToVotePlayerIds]);
  const voted = useMemo(() => new Set(snapshot.votedPlayerIds), [snapshot.votedPlayerIds]);

  const nightLock = stage.startsWith('PHASE_') || voice.summary.muteStatus === 'server_night_muted';
  const voiceOf = useCallback(
    (s: SeatInfo): SeatVoice => ({
      speaking: s.playerId !== null && voice.activeSpeakerIds.has(s.playerId) && !nightLock,
      selfMuted: s.member?.voiceMutedByUser ?? false,
      nightLock,
    }),
    [voice.activeSpeakerIds, nightLock],
  );

  const now = useServerNow(clockOffsetMs);
  const clock = computePhaseClock(snapshot.phaseStartedAt, snapshot.phaseEndsAt, now);

  // ---------------------------------------------------------------- 命令

  const submitNight = (action: NightActionPayload) => {
    const w = snapshot.myActionWindow;
    if (!w) return;
    client.send({ event: 'submit_night_action', roundId: w.roundId, phaseId: w.phaseId, action });
    setDraft([]);
  };

  const onSlot = (slot: SeatId) => {
    const it = interaction.intent(slot);
    switch (it.kind) {
      case 'draft':
        setDraft((d) => [...d, it.seat]);
        break;
      case 'undraft':
        setDraft((d) => d.filter((s) => s !== it.seat));
        break;
      case 'night':
        submitNight(it.action);
        break;
      case 'aim':
        setAim((a) => (a === it.seat ? null : it.seat));
        break;
      case 'none':
        break;
    }
  };

  const toggleReady = () => client.send({ event: 'toggle_ready', ready: !(me?.member?.isReady ?? false) });
  const start = () => client.send({ event: 'start_game' });
  const dayReady = () => {
    if (!roundId || !me?.playerId) return;
    client.send({ event: 'ready_to_vote', roundId, ready: !readyToVote.has(me.playerId) });
  };
  const lockVote = () => {
    if (!roundId || !aim || !isPlayerSeatId(aim)) return;
    client.send({ event: 'submit_vote', roundId, targetSeatId: aim });
  };
  const returnLobby = () => {
    if (roundId) client.send({ event: 'return_to_lobby', roundId });
  };

  const allowed = new Set(snapshot.myActionWindow?.allowedActionTypes ?? []);
  const myFinal =
    reveal && snapshot.mySeatId ? { initial: reveal.initialRole[snapshot.mySeatId], final: reveal.currentRole[snapshot.mySeatId] } : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b bg-base-950/80 px-3 pb-1.5 pt-2 md:px-5">
        <div className="mx-auto max-w-[980px]">
          <PhaseRail
            phase={snapshot.phase}
            nightPhaseId={snapshot.currentNightPhaseId}
            stage={stage}
            schedule={snapshot.publicNightSchedule}
            remainingMs={clock.remainingMs}
            durationMs={clock.durationMs}
          />
        </div>
      </div>

      <main className="relative min-h-0 flex-1">
        <CouncilStage
          stage={stage}
          seats={seats}
          deck={snapshot.deck}
          myInitialRole={snapshot.myInitialRole}
          knowledge={snapshot.myPrivateKnowledge}
          readyToVote={readyToVote}
          voted={voted}
          myVote={snapshot.myVoteTargetSeatId}
          voiceOf={voiceOf}
          interaction={interaction}
          draft={draft}
          aim={aim}
          covered={covered}
          flash={flash}
          flight={flight}
          stickers={stickers}
          wolfAllySeats={wolfAllySeats}
          reveal={reveal}
          isHost={isHost}
          onSlot={onSlot}
          onToggleCover={() => setCovered((c) => !c)}
          onToggleReady={isHost ? null : toggleReady}
          onFlightDone={onFlightDone}
          onReturnLobby={returnLobby}
        />
      </main>

      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="flex flex-col gap-2 md:grid md:grid-cols-[1fr_auto_1fr] md:items-center md:gap-4">
          <div className="min-w-0 md:justify-self-start">
            <MemoryStrip myInitialRole={snapshot.myInitialRole} covered={covered} chips={chips} seats={seats} showChips={!reveal} />
          </div>
          <div className="flex min-w-0 items-center gap-2 md:contents">
            <div className="min-w-0 flex-1 md:flex-none">
              <ActionCenter
                stage={stage}
                nightPhaseId={snapshot.currentNightPhaseId}
                seats={seats}
                isHost={isHost}
                myInitialRole={snapshot.myInitialRole}
                hasWindow={snapshot.myActionWindow !== null}
                canConfirmAllies={allowed.has('VIEW_FELLOW_WOLVES')}
                interaction={interaction}
                draft={draft}
                aim={aim}
                myVoted={snapshot.myVoteTargetSeatId !== null}
                voted={voted}
                readyToVote={readyToVote}
                myFinal={myFinal}
                busy={busy}
                onReady={toggleReady}
                onStart={start}
                onSkip={() => submitNight({ actionType: 'SKIP_ACTION' })}
                onConfirmAllies={() => submitNight({ actionType: 'VIEW_FELLOW_WOLVES' })}
                onDayReady={dayReady}
                onLock={lockVote}
                onClearAim={() => setAim(null)}
              />
            </div>
            <div className="md:justify-self-end">{footerDock}</div>
          </div>
        </div>
      </footer>
    </div>
  );
}

export function isWerewolfSnapshot(game: { phase: string }, room: PublicRoomMeta): game is WerewolfSnapshot {
  return room.gameId === 'one-night-werewolf' && 'publicNightSchedule' in game;
}
