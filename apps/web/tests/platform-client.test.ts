import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSession, saveSession, type KeyValueStorage } from '../src/net/credentials';
import { PlatformClient, RECONNECT_BACKOFF_MS, resolveWsUrl, type WebSocketLike } from '../src/net/platform-client';
import { presentServerError } from '../src/net/server-text';
import { P0, drawGuessSnapshot, room } from './fixtures';

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: WebSocketLike['onopen'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onerror: WebSocketLike['onerror'] = null;
  readonly sent: Record<string, unknown>[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  last(event: string) {
    return [...this.sent].reverse().find((m) => m.event === event);
  }
}

function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

const TOKEN = 'recovery-token-0123456789';
const snapshotOf = (stateVersion: number, game = drawGuessSnapshot()) => ({ stateVersion, serverTime: 1, room: room('draw-guess'), game });

function setup(storage = memoryStorage()) {
  const sockets: FakeSocket[] = [];
  const client = new PlatformClient({
    url: 'ws://test/ws',
    storage,
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1_000,
  });
  return { client, sockets, storage };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('平台控制面客户端', () => {
  it('建房成功后保存恢复凭证并进入房间快照', () => {
    const { client, sockets, storage } = setup();
    client.start();
    sockets[0]!.open();
    client.createRoom('draw-guess', '甲');
    expect(client.getState().entryPending).toBe('create');
    const cmd = sockets[0]!.last('create_room')!;
    sockets[0]!.receive({ event: 'room_joined', commandId: cmd.commandId, roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN, snapshot: snapshotOf(1) });
    const st = client.getState();
    expect(st.entryPending).toBeNull();
    expect(st.snapshot?.room.roomCode).toBe('AB23');
    expect(loadSession(storage)).toEqual({ roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN, nickname: '甲' });
  });

  it('断线按退避间隔重连，并自动发送 reconnect_room', () => {
    const storage = memoryStorage();
    saveSession(storage, { roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN, nickname: '甲' });
    const { client, sockets } = setup(storage);
    client.start();
    sockets[0]!.open();
    expect(sockets[0]!.last('reconnect_room')).toMatchObject({ roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN });

    sockets[0]!.drop();
    expect(client.getState().status).toBe('reconnecting');
    vi.advanceTimersByTime(RECONNECT_BACKOFF_MS[0] - 1);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.drop();
    vi.advanceTimersByTime(RECONNECT_BACKOFF_MS[1]);
    expect(sockets).toHaveLength(3);
    sockets[2]!.open();
    expect(client.getState().status).toBe('open');
    expect(sockets[2]!.last('reconnect_room')).toBeTruthy();
  });

  it('恢复凭证失效时清除会话回到大厅，并给出中文提示', () => {
    const storage = memoryStorage();
    saveSession(storage, { roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN, nickname: '甲' });
    const { client, sockets } = setup(storage);
    client.start();
    sockets[0]!.open();
    const cmd = sockets[0]!.last('reconnect_room')!;
    sockets[0]!.receive({ event: 'command_error', commandId: cmd.commandId, code: 'ROOM_NOT_FOUND', messageZh: '房间不存在' });
    expect(client.getState().session).toBeNull();
    expect(loadSession(storage)).toBeNull();
    expect(client.getState().notice?.text).toBe('原房间已失效，已返回大厅');
  });

  it('被另一处连接顶替（4001）后不自动重连，用户可主动接管', () => {
    const { client, sockets } = setup();
    client.start();
    sockets[0]!.open();
    sockets[0]!.drop(4001);
    expect(client.getState().status).toBe('replaced');
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    client.retakeSession();
    expect(sockets).toHaveLength(2);
  });

  it('旧版本快照被丢弃；plugin_event 分发给订阅者', () => {
    const { client, sockets } = setup();
    client.start();
    sockets[0]!.open();
    client.joinRoom('AB23', '甲');
    const cmd = sockets[0]!.last('join_room')!;
    sockets[0]!.receive({ event: 'room_joined', commandId: cmd.commandId, roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN, snapshot: snapshotOf(5) });
    sockets[0]!.receive({ event: 'room_snapshot', snapshot: snapshotOf(4, drawGuessSnapshot({ phase: 'DRAWING' })) });
    expect(client.getState().snapshot?.stateVersion).toBe(5);
    sockets[0]!.receive({ event: 'room_snapshot', snapshot: snapshotOf(6, drawGuessSnapshot({ phase: 'DRAWING' })) });
    expect(client.getState().snapshot?.game.phase).toBe('DRAWING');

    const seen: string[] = [];
    const off = client.onPluginEvent((e) => seen.push(e.kind));
    sockets[0]!.receive({ event: 'plugin_event', gameId: 'draw-guess', kind: 'canvas_clear', payload: { roundId: 'r1', turnIndex: 0 } });
    off();
    sockets[0]!.receive({ event: 'plugin_event', gameId: 'draw-guess', kind: 'canvas_clear', payload: { roundId: 'r1', turnIndex: 0 } });
    expect(seen).toEqual(['canvas_clear']);
  });

  it('命令带幂等 commandId，回执后解除忙碌；未连接时返回 null 并提示', () => {
    const { client, sockets } = setup();
    client.start();
    expect(client.gameCommand('start_round', {})).toBeNull();
    expect(client.getState().notice?.tone).toBe('error');
    sockets[0]!.open();
    const id = client.gameCommand('start_round', {});
    expect(id).toBeTruthy();
    expect(client.getState().inFlightCommandId).toBe(id);
    sockets[0]!.receive({ event: 'command_ack', commandId: id, ok: true, deduplicated: false });
    expect(client.getState().inFlightCommandId).toBeNull();
  });

  it('?ws= 覆盖连接地址，https 页面使用 wss', () => {
    expect(resolveWsUrl({ protocol: 'https:', host: 'example.test', search: '' })).toBe('wss://example.test/ws');
    expect(resolveWsUrl({ protocol: 'http:', host: 'h', search: '?ws=ws://other/ws' })).toBe('ws://other/ws');
  });
});

describe('服务端错误文案呈现', () => {
  it('普通错误原样展示服务端中文', () => {
    expect(presentServerError('ROOM_NOT_FOUND', '房间不存在')).toBe('房间不存在');
  });

  it('含桌游原词的狼人杀错误改为界面措辞', () => {
    const legacy = `不能投给中央${String.fromCodePoint(0x724c)}`;
    expect(presentServerError('CANNOT_VOTE_CENTER', legacy)).toBe('不能投给中央封印，请选择一名玩家');
    expect(presentServerError('NOT_A_CODE', legacy)).toBe('操作未能完成，请重试');
  });
});
