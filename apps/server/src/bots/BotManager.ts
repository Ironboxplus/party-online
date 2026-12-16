/**
 * 平台内置智能陪玩调度中心：
 * - 统一监听 PlatformRoomManager 的快照广播、公屏聊天与房间销毁事件；
 * - 为每个房间管理独立定时器表与防重入状态，确保退房/切阶段/关服时零定时残留；
 * - 所有游戏驱动仅能拿到 `bridge.getPrivateSnapshot(roomCode, botId)`，物理杜绝偷看底牌。
 */

import type { PlayableGameId, RoomChatMessage } from '@online/shared';
import { FreeGlmClient, type FreeGlmClientOptions } from './FreeGlmClient.js';
import type { BotRoomBridge, GameBotDriver } from './types.js';

export class BotManager {
  private readonly llm: FreeGlmClient;
  private readonly drivers = new Map<PlayableGameId, GameBotDriver>();
  private readonly roomTimers = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();
  private bridge: BotRoomBridge | null = null;
  private closed = false;

  constructor(options: { readonly llm?: FreeGlmClient; readonly llmOptions?: FreeGlmClientOptions; readonly drivers?: readonly GameBotDriver[] } = {}) {
    this.llm = options.llm ?? new FreeGlmClient(options.llmOptions);
    if (options.drivers) {
      for (const d of options.drivers) this.registerDriver(d);
    }
  }

  attachBridge(bridge: BotRoomBridge): void {
    this.bridge = bridge;
  }

  registerDriver(driver: GameBotDriver): void {
    this.drivers.set(driver.gameId, driver);
  }

  isLlmConfigured(): boolean {
    return this.llm.isConfigured();
  }

  private schedule = (roomCode: string, key: string, delayMs: number, fn: () => void | Promise<void>): void => {
    if (this.closed) return;
    let map = this.roomTimers.get(roomCode);
    if (!map) {
      map = new Map();
      this.roomTimers.set(roomCode, map);
    }
    const prev = map.get(key);
    if (prev !== undefined) clearTimeout(prev);
    const timer = setTimeout(() => {
      map?.delete(key);
      if (this.closed) return;
      Promise.resolve()
        .then(() => fn())
        .catch(() => {
          // 隔离陪玩推理/调度异常，绝不影响主游戏房间
        });
    }, Math.max(0, delayMs));
    timer.unref();
    map.set(key, timer);
  };

  private hasScheduled = (roomCode: string, key: string): boolean => {
    return this.roomTimers.get(roomCode)?.has(key) ?? false;
  };

  private scheduleIfIdle = (roomCode: string, key: string, delayMs: number, fn: () => void | Promise<void>): void => {
    if (this.hasScheduled(roomCode, key)) return;
    this.schedule(roomCode, key, delayMs, fn);
  };

  private clearRoomTimers = (roomCode: string, prefix?: string): void => {
    const map = this.roomTimers.get(roomCode);
    if (!map) return;
    for (const [k, t] of [...map.entries()]) {
      if (!prefix || k.startsWith(prefix)) {
        clearTimeout(t);
        map.delete(k);
      }
    }
    if (map.size === 0) this.roomTimers.delete(roomCode);
  };

  onRoomSnapshot(roomCode: string, gameId: string): void {
    if (this.closed || !this.bridge || !this.bridge.hasConnectedHuman(roomCode)) return;
    const driver = this.drivers.get(gameId as PlayableGameId);
    if (!driver) return;
    const bots = this.bridge.getRoomBots(roomCode);
    if (bots.length === 0) return;

    for (const bot of bots) {
      const snapshot = this.bridge.getPrivateSnapshot(roomCode, bot.playerId);
      if (!snapshot) continue;
      try {
        driver.onSnapshot({
          roomCode,
          gameId: driver.gameId,
          bot,
          snapshot,
          bridge: this.bridge,
          llm: this.llm,
          schedule: this.schedule,
          scheduleIfIdle: this.scheduleIfIdle,
          hasScheduled: this.hasScheduled,
          clearRoomTimers: this.clearRoomTimers,
        });
      } catch {
        // 单个陪玩异常隔离
      }
    }
  }

  onRoomChat(roomCode: string, gameId: string, message: RoomChatMessage): void {
    if (this.closed || !this.bridge || !this.bridge.hasConnectedHuman(roomCode)) return;
    const driver = this.drivers.get(gameId as PlayableGameId);
    if (!driver?.onChat) return;
    const bots = this.bridge.getRoomBots(roomCode);
    if (bots.length === 0) return;

    for (const bot of bots) {
      if (bot.playerId === message.playerId) continue;
      const snapshot = this.bridge.getPrivateSnapshot(roomCode, bot.playerId);
      if (!snapshot) continue;
      try {
        driver.onChat(
          {
            roomCode,
            gameId: driver.gameId,
            bot,
            snapshot,
            bridge: this.bridge,
            llm: this.llm,
            schedule: this.schedule,
            scheduleIfIdle: this.scheduleIfIdle,
            hasScheduled: this.hasScheduled,
            clearRoomTimers: this.clearRoomTimers,
          },
          message,
        );
      } catch {
        // 忽略
      }
    }
  }

  onPluginEvent(roomCode: string, gameId: string, kind: string, targetPlayerId?: string): void {
    if (this.closed || !this.bridge || !this.bridge.hasConnectedHuman(roomCode)) return;
    const driver = this.drivers.get(gameId as PlayableGameId);
    if (!driver?.onPluginEvent) return;
    const bots = this.bridge.getRoomBots(roomCode);
    if (bots.length === 0) return;

    for (const bot of bots) {
      if (targetPlayerId && bot.playerId !== targetPlayerId) continue;
      const snapshot = this.bridge.getPrivateSnapshot(roomCode, bot.playerId);
      if (!snapshot) continue;
      try {
        driver.onPluginEvent(
          {
            roomCode,
            gameId: driver.gameId,
            bot,
            snapshot,
            bridge: this.bridge,
            llm: this.llm,
            schedule: this.schedule,
            scheduleIfIdle: this.scheduleIfIdle,
            hasScheduled: this.hasScheduled,
            clearRoomTimers: this.clearRoomTimers,
          },
          kind,
        );
      } catch {
        // 忽略
      }
    }
  }

  onNewRound(roomCode: string): void {
    this.clearRoomTimers(roomCode);
    for (const d of this.drivers.values()) {
      try {
        d.onRoomCleanup?.(roomCode);
      } catch {
        /* 忽略 */
      }
    }
  }

  onRoomDestroyed(roomCode: string): void {
    this.clearRoomTimers(roomCode);
    for (const d of this.drivers.values()) {
      try {
        d.onRoomCleanup?.(roomCode);
      } catch {
        /* 忽略 */
      }
    }
  }

  close(): void {
    this.closed = true;
    for (const roomCode of [...this.roomTimers.keys()]) {
      this.onRoomDestroyed(roomCode);
    }
    this.roomTimers.clear();
  }
}
