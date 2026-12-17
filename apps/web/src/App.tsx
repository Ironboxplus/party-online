// 「同游」平台壳层：权威 WebSocket 连接 + 大厅 / 恢复中 / 房间三态；
// 房间内由 room.gameId 选择游戏舞台；LiveKit 语音、语音胶囊、房间公屏与玩法教程在壳层统一挂载。
// 七个游戏舞台按需懒加载：大厅首屏只含壳层、大厅与快照守卫（守卫在各自 view-model 中，不牵连舞台分包）。
// /webrtc 全局实时监控页同样懒加载；在房内打开时房间壳层（含语音会话与游戏舞台）保持挂载，只是隐藏。
// 房内舞台区叠加全局电影级特效层（转场幕布 / 法官字幕 / 冲击闪光 / 礼花，均不接收指针事件），同样懒加载。
import { findGameCatalogEntry, isPlayableGameId, type PlayableGameId } from '@online/shared';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Loader2, MonitorSmartphone } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BotCompanionControl } from './components/BotCompanionControl';
import { GuideIntroStrip, GuideSheetHost } from './components/GameGuideEntry';
import { LobbyView } from './components/LobbyView';
import { PlatformHeader } from './components/PlatformHeader';
import { RoomChatPanel, useChatArrivalCue, useRoomChatUnread } from './components/RoomChatPanel';
import { ToastProvider, useToast } from './components/Toast';
import { VoiceDock } from './components/VoiceDock';
import { useAppRoute, type AppRoute } from './lib/app-route';
import { getGameAudio } from './lib/game-audio';
import { serverMuteCopy } from './lib/media-policy-text';
import { cancelPendingBeats } from './lib/stage-fx';
import { initialOf, tintOf } from './lib/player-colors';
import { browserSessionStorage, loadNickname, saveNickname, type StoredSession } from './net/credentials';
import { usePlatformSocket, type PlatformSocket } from './net/usePlatformSocket';
import { isAvalonSnapshot } from './plugins/avalon/view-model';
import { isBubbleBattleSnapshot } from './plugins/bubble-battle/view-model';
import { isClassicWerewolfSnapshot } from './plugins/classic-werewolf/view-model';
import { isDrawGuessSnapshot } from './plugins/draw-guess/view-model';
import { isMegaMinesweeperSnapshot } from './plugins/mega-minesweeper/view-model';
import { isSpyfallSnapshot } from './plugins/spyfall/view-model';
import type { GameStageProps } from './plugins/types';
import { isWerewolfSnapshot } from './plugins/werewolf/view-model';
import type { DashboardMember } from './components/webrtc/types';
import { useLiveKitVoice, type VoiceMemberInfo } from './voice/useLiveKitVoice';

const WerewolfStage = lazy(() => import('./plugins/werewolf/WerewolfStage').then((m) => ({ default: m.WerewolfStage })));
const ClassicWerewolfStage = lazy(() =>
  import('./plugins/classic-werewolf/ClassicWerewolfStage').then((m) => ({ default: m.ClassicWerewolfStage })),
);
const SpyfallStage = lazy(() => import('./plugins/spyfall/SpyfallStage').then((m) => ({ default: m.SpyfallStage })));
const DrawGuessStage = lazy(() => import('./plugins/draw-guess/DrawGuessStage').then((m) => ({ default: m.DrawGuessStage })));
const AvalonStage = lazy(() => import('./plugins/avalon/AvalonStage').then((m) => ({ default: m.AvalonStage })));
const BubbleBattleStage = lazy(() => import('./plugins/bubble-battle/BubbleBattleStage').then((m) => ({ default: m.BubbleBattleStage })));
const MegaMinesweeperStage = lazy(() =>
  import('./plugins/mega-minesweeper/MegaMinesweeperStage').then((m) => ({ default: m.MegaMinesweeperStage })),
);
const GlobalWebrtcPage = lazy(() => import('./components/webrtc/GlobalWebrtcPage').then((m) => ({ default: m.GlobalWebrtcPage })));
const StageEffectsLayer = lazy(() => import('./components/StageEffects').then((m) => ({ default: m.StageEffectsLayer })));

export default function App() {
  return (
    <Tooltip.Provider delayDuration={150}>
      <ToastProvider>
        <Platform />
      </ToastProvider>
    </Tooltip.Provider>
  );
}

function Platform() {
  const socket = usePlatformSocket();
  const { client, status, session, snapshot, notice } = socket;
  const say = useToast();
  const [route, navigate] = useAppRoute();

  useEffect(() => {
    if (!notice) return;
    say({ text: notice.text, tone: notice.tone });
    client.dismissNotice(notice.id);
  }, [notice, say, client]);

  const storage = useMemo(() => browserSessionStorage(), []);
  const [nickname, setNickname] = useState(() => loadNickname(storage));
  const changeNickname = useCallback(
    (v: string) => {
      setNickname(v);
      saveNickname(storage, v);
    },
    [storage],
  );

  let body: ReactNode;
  if (snapshot && session) {
    body = <RoomShell socket={socket} session={session} route={route} navigate={navigate} />;
  } else if (route === 'webrtc') {
    body = (
      <Suspense fallback={<PageLoading text="正在载入实时监控…" />}>
        <GlobalWebrtcPage room={null} onBack={() => navigate('main')} />
      </Suspense>
    );
  } else if (session) {
    body = <Restoring />;
  } else {
    body = (
      <LobbyView
        wsStatus={status}
        nickname={nickname}
        onNicknameChange={changeNickname}
        initialRoomCode={socket.inviteRoomCode}
        pending={socket.entryPending}
        onCreate={(gameId: PlayableGameId) => client.createRoom(gameId, nickname.trim())}
        onJoin={(code) => client.joinRoom(code, nickname.trim())}
        onOpenWebrtc={() => navigate('webrtc')}
      />
    );
  }

  return (
    <>
      {body}
      <ReplacedDialog open={status === 'replaced'} onRetake={() => client.retakeSession()} />
    </>
  );
}

function Restoring() {
  return (
    <div className="hall grid h-full place-items-center">
      <div className="flex items-center gap-2 text-[14px] text-ivory-200/80">
        <Loader2 className="size-4 animate-spin" />
        正在恢复房间…
      </div>
    </div>
  );
}

function RoomShell({ socket, session, route, navigate }: { socket: PlatformSocket; session: StoredSession; route: AppRoute; navigate: (r: AppRoute) => void }) {
  const { client, status, snapshot, voicePolicy, clockOffsetMs, inFlightCommandId, chatMessages } = socket;
  const room = snapshot!.room;
  const game = snapshot!.game;
  const selfId = session.playerId;
  const me = room.members.find((m) => m.playerId === selfId);

  // 成员表只在成员变化时重建：语音采样据此把音轨关联到昵称与身份色，监控台据此画拓扑节点
  const dashboardMembers = useMemo<DashboardMember[]>(
    () => room.members.map((m) => ({ playerId: m.playerId, nickname: m.nickname, color: tintOf(m.colorIndex).color, isConnected: m.isConnected })),
    [room.members],
  );
  const memberDirectory = useMemo(() => {
    const directory = new Map<string, VoiceMemberInfo>();
    for (const m of dashboardMembers) directory.set(m.playerId, { nickname: m.nickname, color: m.color });
    return directory;
  }, [dashboardMembers]);

  const meta = findGameCatalogEntry(room.gameId);
  const guideGameId: PlayableGameId | null = isPlayableGameId(room.gameId) ? room.gameId : null;
  const [guideOpen, setGuideOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInputFocused, setChatInputFocused] = useState(false);
  const isTouchPointer =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const handleChatOpenChange = useCallback((next: boolean) => {
    setChatOpen(next);
    if (!next) setChatInputFocused(false);
  }, []);

  const voice = useLiveKitVoice({
    session,
    policyCanPublishAudio: voicePolicy?.canPublishAudio ?? null,
    userDesiredMicEnabled: !(me?.voiceMutedByUser ?? false),
    // 触屏手机聚焦公屏输入框时临时释放硬件麦克风，让系统输入法「语音转文字」不再因麦克风被占而报错
    suspendMic: isTouchPointer && chatOpen && chatInputFocused,
    onSetUserMuted: useCallback((muted: boolean) => void client.send({ event: 'set_voice_mute_preference', muted }), [client]),
    memberDirectory,
  });

  const chatUnread = useRoomChatUnread(chatMessages, selfId, chatOpen);
  useChatArrivalCue(chatMessages, selfId);
  // 离房或对局回到大厅时立刻清掉未触发的延迟节拍与残留法官播报
  useEffect(() => {
    if (isPlayableGameId(room.gameId)) getGameAudio().preloadGame(room.gameId);
  }, [room.gameId]);
  useEffect(() => {
    if (game.phase === 'LOBBY') {
      cancelPendingBeats();
      getGameAudio().stopNarration();
    }
  }, [game.phase]);
  useEffect(
    () => () => {
      cancelPendingBeats();
      getGameAudio().stopNarration();
    },
    [],
  );
  // 公屏与语音共用本人有效发言权：服务端关闭发言（夜晚 / 出局亡灵）时同时禁用聊天输入
  const chatMuted = voicePolicy && !voicePolicy.canPublishAudio ? serverMuteCopy(voicePolicy.reason) : null;

  const footerDock = (
    <div className="flex shrink-0 items-center gap-2">
      <BotCompanionControl
        room={room}
        isHost={room.hostPlayerId === selfId}
        phase={game.phase}
        minPlayers={meta?.minPlayers ?? 2}
        maxPlayers={meta?.maxPlayers ?? 12}
        busy={inFlightCommandId !== null}
        onInvite={(d) => void socket.inviteBot(d)}
        onFill={(d) => void socket.fillBots(d)}
        onRemove={(pid) => void socket.removeBot(pid)}
        onClear={() => void socket.clearBots()}
      />
      <RoomChatPanel
        messages={chatMessages}
        selfId={selfId}
        open={chatOpen}
        onOpenChange={handleChatOpenChange}
        onInputFocusChange={setChatInputFocused}
        unread={chatUnread}
        muted={chatMuted}
        onSend={socket.sendRoomChat}
      />
      <VoiceDock
        voice={voice}
        meColor={tintOf(me?.colorIndex).color}
        meInitial={initialOf(me?.nickname)}
        members={dashboardMembers}
        selfId={selfId}
        policyReason={voicePolicy?.reason ?? null}
      />
    </div>
  );
  const common: Omit<GameStageProps<never>, 'snapshot'> = {
    room,
    myPlayerId: selfId,
    client,
    voice,
    clockOffsetMs,
    busy: inFlightCommandId !== null,
    footerDock,
  };

  let stage: ReactNode;
  if (isClassicWerewolfSnapshot(game, room)) stage = <ClassicWerewolfStage snapshot={game} {...common} />;
  else if (isWerewolfSnapshot(game, room)) stage = <WerewolfStage snapshot={game} {...common} />;
  else if (isSpyfallSnapshot(game, room)) stage = <SpyfallStage snapshot={game} {...common} />;
  else if (isDrawGuessSnapshot(game, room)) stage = <DrawGuessStage snapshot={game} {...common} />;
  else if (isAvalonSnapshot(game, room)) stage = <AvalonStage snapshot={game} {...common} />;
  else if (isBubbleBattleSnapshot(game, room)) stage = <BubbleBattleStage snapshot={game} {...common} />;
  else if (isMegaMinesweeperSnapshot(game, room)) stage = <MegaMinesweeperStage snapshot={game} {...common} />;
  else stage = <UnsupportedGame />;

  const onWebrtc = route === 'webrtc';
  return (
    <>
      <div className="flex h-dvh flex-col overflow-hidden" hidden={onWebrtc}>
        <PlatformHeader
          roomCode={room.roomCode}
          gameName={meta?.name ?? '未知游戏'}
          wsStatus={status}
          roundActive={game.phase !== 'LOBBY'}
          onLeave={() => client.leaveRoom()}
          onOpenWebrtc={() => navigate('webrtc')}
          onOpenGuide={guideGameId ? () => setGuideOpen(true) : null}
        />
        {guideGameId && <GuideIntroStrip gameId={guideGameId} onOpenGuide={() => setGuideOpen(true)} />}
        <div className="relative min-h-0 flex-1">
          <Suspense fallback={<PageLoading text="正在载入游戏…" />}>{stage}</Suspense>
          <Suspense fallback={null}>
            <StageEffectsLayer />
          </Suspense>
        </div>
      </div>
      <GuideSheetHost gameId={guideGameId} open={guideOpen} onOpenChange={setGuideOpen} />
      {onWebrtc && (
        <Suspense fallback={<PageLoading text="正在载入实时监控…" />}>
          <GlobalWebrtcPage
            room={{ roomCode: room.roomCode, voice, members: dashboardMembers, selfId }}
            onBack={() => navigate('main')}
          />
        </Suspense>
      )}
    </>
  );
}

function PageLoading({ text }: { text: string }) {
  return (
    <div className="grid h-full place-items-center">
      <div className="flex items-center gap-2 text-[14px] text-ivory-200/80">
        <Loader2 className="size-4 animate-spin" />
        {text}
      </div>
    </div>
  );
}

function UnsupportedGame() {
  return (
    <div className="grid h-full place-items-center p-6 text-center text-[14px] text-ivory-200/75">
      当前版本暂不支持这个游戏，请返回大厅换一个房间。
    </div>
  );
}

function ReplacedDialog({ open, onRetake }: { open: boolean; onRetake: () => void }) {
  return (
    <Dialog.Root open={open}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-base-950/70 backdrop-blur-sm" />
        <Dialog.Content className="glass fixed left-1/2 top-1/2 z-[81] flex w-[calc(100%-32px)] max-w-[380px] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-2xl p-5 shadow-[var(--shadow-float)]">
          <Dialog.Title className="flex items-center gap-2 text-[16px] font-bold text-ivory-50">
            <MonitorSmartphone className="size-5 text-amber" />
            账号已在另一处恢复连接
          </Dialog.Title>
          <Dialog.Description className="text-[13px] leading-relaxed text-ivory-200/75">
            同一位玩家只能保留一个连接。如需在这里继续游戏，点击下方按钮重新接管，另一处会断开。
          </Dialog.Description>
          <button
            type="button"
            onClick={onRetake}
            className="h-11 rounded-full bg-gold text-[14px] font-bold text-base-950 transition hover:brightness-110 active:scale-95"
          >
            在这里继续
          </button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
