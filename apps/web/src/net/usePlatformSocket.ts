import type { BotDifficulty } from '@online/shared';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { browserSessionStorage } from './credentials';
import { PlatformClient, resolveWsUrl, type PlatformState, type PluginEvent } from './platform-client';

export interface PlatformSocket extends PlatformState {
  readonly client: PlatformClient;
  /** URL ?room=XXXX 邀请链接预填的房间码。 */
  readonly inviteRoomCode: string;
  readonly myPlayerId: string | null;
  readonly onPluginEvent: (fn: (e: PluginEvent) => void) => () => void;
  /** 发送房间公屏消息（内容为空时不发送，返回 null）。 */
  readonly sendRoomChat: (content: string) => string | null;
  readonly inviteBot: (difficulty?: BotDifficulty) => string | null;
  readonly fillBots: (difficulty?: BotDifficulty, targetCount?: number) => string | null;
  readonly removeBot: (playerId: string) => string | null;
  readonly clearBots: () => string | null;
}

function readInviteCode(search: string): string {
  const raw = new URLSearchParams(search).get('room') ?? '';
  return raw.trim().toUpperCase().slice(0, 4);
}

/**
 * 页面级唯一的权威控制面连接（App 根组件调用一次）。
 */
export function usePlatformSocket(): PlatformSocket {
  const client = useMemo(
    () =>
      new PlatformClient({
        url: resolveWsUrl(window.location, { allowCrossOrigin: import.meta.env.DEV }),
        storage: browserSessionStorage(),
      }),
    [],
  );
  useEffect(() => {
    client.start();
    return () => client.stop();
  }, [client]);

  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState);
  const inviteRoomCode = useMemo(() => readInviteCode(window.location.search), []);

  return {
    ...state,
    client,
    inviteRoomCode,
    myPlayerId: state.session?.playerId ?? null,
    onPluginEvent: (fn) => client.onPluginEvent(fn),
    sendRoomChat: (content) => client.sendRoomChat(content),
    inviteBot: (difficulty) => client.inviteBot(difficulty),
    fillBots: (difficulty, targetCount) => client.fillBots(difficulty, targetCount),
    removeBot: (playerId) => client.removeBot(playerId),
    clearBots: () => client.clearBots(),
  };
}
