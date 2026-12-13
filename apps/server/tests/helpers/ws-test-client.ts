/**
 * 真实 WebSocket 客户端测试辅助器（拒绝 mock WS，全部经真实回环端口收发 JSON 帧）。
 * 每一条收到的服务端帧都会通过 @online/shared 的 serverEventSchema 严格校验。
 */

import crypto from 'node:crypto';
import WebSocket from 'ws';
import {
  serverEventSchema,
  type GamePhase,
  type NightPhaseId,
  type RoomSnapshot,
  type ServerEvent,
} from '@online/shared';

interface PendingWaiter {
  predicate: (event: ServerEvent) => boolean;
  resolve: (event: ServerEvent) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RealWsTestClient {
  readonly ws: WebSocket;
  readonly frames: ServerEvent[] = [];
  readonly rawFrames: string[] = [];
  closeCode: number | null = null;
  closeReason: string | null = null;
  private readonly waiters: PendingWaiter[] = [];
  private closedResolve: (() => void) | null = null;
  readonly closedPromise: Promise<void>;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.closedPromise = new Promise<void>((resolve) => {
      this.closedResolve = resolve;
    });

    ws.on('message', (data) => {
      const text =
        typeof data === 'string'
          ? data
          : Buffer.isBuffer(data)
            ? data.toString('utf8')
            : Buffer.from(data as ArrayBuffer).toString('utf8');
      this.rawFrames.push(text);
      const parsedJson = JSON.parse(text);
      const validated = serverEventSchema.parse(parsedJson);
      this.frames.push(validated);

      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const waiter = this.waiters[i]!;
        if (waiter.predicate(validated)) {
          clearTimeout(waiter.timer);
          this.waiters.splice(i, 1);
          waiter.resolve(validated);
        }
      }
    });

    ws.on('close', (code, reason) => {
      this.closeCode = code;
      this.closeReason = reason.toString('utf8');
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`WebSocket closed before matching event (code=${code})`));
      }
      this.closedResolve?.();
    });
  }

  static async connect(wsUrl: string): Promise<RealWsTestClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });
    return new RealWsTestClient(ws);
  }

  send(payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(payload));
  }

  sendRaw(raw: string): void {
    this.ws.send(raw);
  }

  waitForEvent<T extends ServerEvent = ServerEvent>(
    predicate: (event: ServerEvent) => event is T,
    fromIndex?: number,
    timeoutMs?: number,
  ): Promise<T>;
  waitForEvent(
    predicate: (event: ServerEvent) => boolean,
    fromIndex?: number,
    timeoutMs?: number,
  ): Promise<ServerEvent>;
  waitForEvent(
    predicate: (event: ServerEvent) => boolean,
    fromIndex = 0,
    timeoutMs = 5_000,
  ): Promise<ServerEvent> {
    for (let i = fromIndex; i < this.frames.length; i++) {
      const existing = this.frames[i]!;
      if (predicate(existing)) {
        return Promise.resolve(existing);
      }
    }

    return new Promise<ServerEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(
          new Error(
            `Timed out waiting for WS event after ${timeoutMs}ms (received ${this.frames.length} frames)`,
          ),
        );
      }, timeoutMs);

      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  async waitForSnapshot(
    predicate: (snapshot: RoomSnapshot) => boolean,
    fromIndex = 0,
    timeoutMs = 5_000,
  ): Promise<RoomSnapshot> {
    const ev = await this.waitForEvent(
      (e) =>
        (e.event === 'room_snapshot' && predicate(e.snapshot)) ||
        (e.event === 'room_joined' && predicate(e.snapshot)),
      fromIndex,
      timeoutMs,
    );
    if (ev.event === 'room_snapshot' || ev.event === 'room_joined') {
      return ev.snapshot;
    }
    throw new Error('Unexpected event');
  }

  async waitForPhase(
    phase: GamePhase,
    nightPhaseId?: NightPhaseId,
    fromIndex = 0,
    timeoutMs = 5_000,
  ): Promise<RoomSnapshot> {
    return this.waitForSnapshot(
      (snap) =>
        snap.game.phase === phase &&
        (nightPhaseId === undefined ||
          snap.game.currentNightPhaseId === nightPhaseId),
      fromIndex,
      timeoutMs,
    );
  }

  getLatestSnapshot(): RoomSnapshot | null {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const frame = this.frames[i]!;
      if (frame.event === 'room_snapshot' || frame.event === 'room_joined') {
        return frame.snapshot;
      }
    }
    return null;
  }

  async close(): Promise<void> {
    if (
      this.ws.readyState === WebSocket.OPEN ||
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      this.ws.close();
    }
    await this.closedPromise;
  }
}

export interface SeatedTestPlayer {
  readonly nickname: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  client: RealWsTestClient;
}

export function cmdId(): string {
  return crypto.randomUUID();
}

export async function setupThreePlayerRoom(
  wsUrl: string,
  nicknames: readonly [string, string, string] = ['阿明', '小红', '大壮'],
): Promise<{
  roomCode: string;
  players: [SeatedTestPlayer, SeatedTestPlayer, SeatedTestPlayer];
}> {
  const c0 = await RealWsTestClient.connect(wsUrl);
  const createCmd = cmdId();
  c0.send({
    event: 'create_room',
    commandId: createCmd,
    gameId: 'one-night-werewolf',
    nickname: nicknames[0],
  });
  const j0 = await c0.waitForEvent(
    (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
      e.event === 'room_joined' && e.commandId === createCmd,
  );
  const roomCode = j0.roomCode;

  const c1 = await RealWsTestClient.connect(wsUrl);
  const joinCmd1 = cmdId();
  c1.send({
    event: 'join_room',
    commandId: joinCmd1,
    roomCode,
    nickname: nicknames[1],
  });
  const j1 = await c1.waitForEvent(
    (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
      e.event === 'room_joined' && e.commandId === joinCmd1,
  );

  const c2 = await RealWsTestClient.connect(wsUrl);
  const joinCmd2 = cmdId();
  c2.send({
    event: 'join_room',
    commandId: joinCmd2,
    roomCode,
    nickname: nicknames[2],
  });
  const j2 = await c2.waitForEvent(
    (e): e is Extract<ServerEvent, { event: 'room_joined' }> =>
      e.event === 'room_joined' && e.commandId === joinCmd2,
  );

  // 确保房主已同步看到 3 人满员
  await c0.waitForSnapshot((snap) => snap.room.members.length === 3);

  return {
    roomCode,
    players: [
      {
        nickname: nicknames[0],
        playerId: j0.playerId,
        recoveryToken: j0.recoveryToken,
        client: c0,
      },
      {
        nickname: nicknames[1],
        playerId: j1.playerId,
        recoveryToken: j1.recoveryToken,
        client: c1,
      },
      {
        nickname: nicknames[2],
        playerId: j2.playerId,
        recoveryToken: j2.recoveryToken,
        client: c2,
      },
    ],
  };
}
