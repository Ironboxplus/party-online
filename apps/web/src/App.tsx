// 「同游」平台壳层：权威 WebSocket 连接 + 大厅 / 恢复中 / 房间三态；
// 房间内由 room.gameId 选择游戏舞台，LiveKit 语音与语音胶囊在壳层统一挂载。
import { findGameCatalogEntry, type PlayableGameId } from '@online/shared';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Loader2, MonitorSmartphone } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { LobbyView } from './components/LobbyView';
import { PlatformHeader } from './components/PlatformHeader';
import { ToastProvider, useToast } from './components/Toast';
import { VoiceDock } from './components/VoiceDock';
import { initialOf, tintOf } from './lib/player-colors';
import { browserSessionStorage, loadNickname, saveNickname } from './net/credentials';
import { usePlatformSocket, type PlatformSocket } from './net/usePlatformSocket';
import { DrawGuessStage } from './plugins/draw-guess/DrawGuessStage';
import { isDrawGuessSnapshot } from './plugins/draw-guess/useCanvasSync';
import { SpyfallStage } from './plugins/spyfall/SpyfallStage';
import { isSpyfallSnapshot } from './plugins/spyfall/view-model';
import type { GameStageProps } from './plugins/types';
import { WerewolfStage, isWerewolfSnapshot } from './plugins/werewolf/WerewolfStage';
import { useLiveKitVoice } from './voice/useLiveKitVoice';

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
    body = <RoomShell socket={socket} />;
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

function RoomShell({ socket }: { socket: PlatformSocket }) {
  const { client, status, session, snapshot, voicePolicy, clockOffsetMs, inFlightCommandId } = socket;
  const room = snapshot!.room;
  const game = snapshot!.game;
  const me = room.members.find((m) => m.playerId === session?.playerId);

  const voice = useLiveKitVoice({
    session,
    policyCanPublishAudio: voicePolicy?.canPublishAudio ?? null,
    userDesiredMicEnabled: !(me?.voiceMutedByUser ?? false),
    onSetUserMuted: useCallback((muted: boolean) => void client.send({ event: 'set_voice_mute_preference', muted }), [client]),
  });

  const meta = findGameCatalogEntry(room.gameId);
  const footerDock = <VoiceDock voice={voice} meColor={tintOf(me?.colorIndex).color} meInitial={initialOf(me?.nickname)} />;
  const common: Omit<GameStageProps<never>, 'snapshot'> = {
    room,
    client,
    voice,
    clockOffsetMs,
    busy: inFlightCommandId !== null,
    footerDock,
  };

  let stage: ReactNode;
  if (isWerewolfSnapshot(game, room)) stage = <WerewolfStage snapshot={game} {...common} />;
  else if (isSpyfallSnapshot(game, room)) stage = <SpyfallStage snapshot={game} {...common} />;
  else if (isDrawGuessSnapshot(game, room)) stage = <DrawGuessStage snapshot={game} {...common} />;
  else stage = <UnsupportedGame />;

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <PlatformHeader
        roomCode={room.roomCode}
        gameName={meta?.name ?? '未知游戏'}
        wsStatus={status}
        roundActive={game.phase !== 'LOBBY'}
        onLeave={() => client.leaveRoom()}
      />
      <div className="relative min-h-0 flex-1">{stage}</div>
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
