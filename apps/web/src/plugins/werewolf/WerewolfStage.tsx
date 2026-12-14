// 插件 1：一夜狼人杀（3–10 人、11 角色）。把定稿 v2 的议事台、阶段轨与底栏接到服务端真实 WerewolfSnapshot 与权威命令。
// 法官播报、阶段转场与音效由 narration.ts 按快照变化给出（入夜 / 各角色睁眼 / 天亮 / 投票 / 结算），投票最后 5 秒心跳倒计时。
import {
  isPlayerSeatId,
  type NightActionPayload,
  type PlayerSeatId,
  type RoleId,
  type SeatId,
  type WerewolfSnapshot,
} from '@online/shared';
import { ArrowLeftRight, Eye } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../../components/Toast';
import { getGameAudio } from '../../lib/game-audio';
import { useCountdownTicks, useSnapshotBeats } from '../../lib/stage-fx';
import { computePhaseClock, useServerNow } from '../../lib/time';
import type { GameStageProps } from '../types';
import { ActionCenter } from './BottomBar';
import { CouncilStage } from './CouncilStage';
import type { SeatVoice } from '../../components/SeatMarks';
import { IdentityFocusBar, ResolutionChain } from './IdentityFocus';
import { PhaseRail } from './PhaseRail';
import { RoleConfigSheet } from './RoleConfigSheet';
import { werewolfBeats } from './narration';
import {
  alliesFrom,
  chipsFrom,
  configPlayerCount,
  cueForRecord,
  focusCaption,
  identityFocusOf,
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
  const wolfAllyPlayerIds = useMemo(() => (wolfAllies.roundId === roundId ? wolfAllies.ids : []), [wolfAllies, roundId]);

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
      const { a, b } = cue.flight;
      const text =
        latest.kind === 'ROBBER_SWAP'
          ? `已窃取${seatLabel(b, seats)}的身份`
          : latest.kind === 'DRUNK_SWAP'
            ? `已与${seatLabel(isPlayerSeatId(a) ? b : a, seats)}盲换身份`
            : `已调换${seatLabel(a, seats)}和${seatLabel(b, seats)}的身份`;
      say({ icon: <ArrowLeftRight className="size-4 text-[#e2a73e]" />, text });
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
  const myInitialRole = snapshot.myInitialRole;
  const focus = useMemo(
    () => (myInitialRole ? identityFocusOf(myInitialRole, snapshot.myPrivateKnowledge, memoryCtx) : null),
    [myInitialRole, snapshot.myPrivateKnowledge, memoryCtx],
  );
  const allySeats = useMemo(() => (reveal ? [] : alliesFrom(snapshot.myPrivateKnowledge, memoryCtx)), [reveal, snapshot.myPrivateKnowledge, memoryCtx]);

  // 身份池：大厅期房主可调整（目标数量 = 房间人数 + 3）
  const [roleConfigOpen, setRoleConfigOpen] = useState(false);
  const configCount = configPlayerCount(room);
  const deckReady = snapshot.deck.length === configCount + 3;
  useEffect(() => {
    if (snapshot.phase !== 'LOBBY') setRoleConfigOpen(false);
  }, [snapshot.phase]);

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

  useSnapshotBeats(snapshot, werewolfBeats);
  useCountdownTicks(snapshot.phaseEndsAt, clockOffsetMs, snapshot.phase === 'VOTING');

  // ---------------------------------------------------------------- 命令

  const submitNight = (action: NightActionPayload) => {
    const w = snapshot.myActionWindow;
    if (!w) return;
    if (client.send({ event: 'submit_night_action', roundId: w.roundId, phaseId: w.phaseId, action }) !== null) {
      getGameAudio().playCue(action.actionType === 'SKIP_ACTION' ? 'ui_tap' : 'ui_confirm');
    }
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
    if (client.send({ event: 'ready_to_vote', roundId, ready: !readyToVote.has(me.playerId) }) !== null) getGameAudio().playCue('ui_tap');
  };
  const lockVote = () => {
    if (!roundId || !aim || !isPlayerSeatId(aim)) return;
    if (client.send({ event: 'submit_vote', roundId, targetSeatId: aim }) !== null) getGameAudio().playCue('vote_lock');
  };
  const returnLobby = () => {
    if (roundId) client.send({ event: 'return_to_lobby', roundId });
  };
  const saveRoleConfig = (roleIds: RoleId[]) => {
    client.send({ event: 'update_role_config', roleIds });
    setRoleConfigOpen(false);
  };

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

      {/* 对局中：我的身份焦点条；结算：因果链（两者都在圆台上方最醒目处，取代原底栏记忆胶囊） */}
      {reveal ? (
        <ResolutionChain reveal={reveal} seats={seats} mySeat={snapshot.mySeatId} />
      ) : (
        stage !== 'ready' &&
        focus && <IdentityFocusBar focus={focus} chips={chips} covered={covered} onToggleCover={() => setCovered((c) => !c)} />
      )}

      <main className="relative min-h-0 flex-1">
        <CouncilStage
          stage={stage}
          seats={seats}
          deck={snapshot.deck}
          deckTarget={configCount + 3}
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
          allySeats={allySeats}
          myCaption={focus && !covered ? focusCaption(focus) : null}
          reveal={reveal}
          isHost={isHost}
          onSlot={onSlot}
          onToggleCover={() => setCovered((c) => !c)}
          onToggleReady={isHost ? null : toggleReady}
          onOpenRoleConfig={() => setRoleConfigOpen(true)}
          onFlightDone={onFlightDone}
          onReturnLobby={returnLobby}
        />
      </main>

      <RoleConfigSheet
        open={roleConfigOpen && snapshot.phase === 'LOBBY'}
        onOpenChange={setRoleConfigOpen}
        deck={snapshot.deck}
        playerCount={configCount}
        isHost={isHost}
        busy={busy}
        onSave={saveRoleConfig}
      />

      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="flex flex-col gap-2 md:grid md:grid-cols-[1fr_auto_1fr] md:items-center md:gap-4">
          {/* 宽屏三栏的左栏留空，动作居中、语音坞靠右 */}
          <div className="hidden md:block" aria-hidden />
          <div className="flex min-w-0 items-center gap-2 md:contents">
            <div className="min-w-0 flex-1 md:flex-none">
              <ActionCenter
                stage={stage}
                nightPhaseId={snapshot.currentNightPhaseId}
                seats={seats}
                isHost={isHost}
                myInitialRole={snapshot.myInitialRole}
                hasWindow={snapshot.myActionWindow !== null}
                deckReady={deckReady}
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
                onConfirm={submitNight}
                onOpenRoleConfig={() => setRoleConfigOpen(true)}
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
