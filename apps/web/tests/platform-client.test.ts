import { platformServerEventSchema } from '@online/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSession, saveSession } from '../src/net/credentials';
import { PLUGIN_BACKLOG_CAP, RECONNECT_BACKOFF_MS, resolveWsUrl } from '../src/net/platform-client';
import { presentServerError } from '../src/net/server-text';
import { createTestClient, memoryStorage } from './fake-socket';
import { OPEN_POLICY, P0, drawGuessSnapshot, room } from './fixtures';

const TOKEN = 'recovery-token-0123456789';
const snapshotOf = (stateVersion: number, game = drawGuessSnapshot()) => ({ stateVersion, serverTime: 1, room: room('draw-guess'), game });

const setup = createTestClient;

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

  it('gameSignal 不占用命令在途状态，回执与拒绝都静默消化；普通命令的结果通过 onCommandSettled 通知', () => {
    const { client, sockets } = setup();
    client.start();
    expect(client.gameSignal('move_cursor', { row: 1, col: 2 })).toBe(false);
    expect(client.getState().notice).toBeNull();
    sockets[0]!.open();
    const settled = vi.fn();
    client.onCommandSettled(settled);

    expect(client.gameSignal('move_cursor', { row: 1, col: 2 })).toBe(true);
    const sig = sockets[0]!.last('game_command')!;
    expect(sig).toMatchObject({ action: 'move_cursor', payload: { row: 1, col: 2 } });
    expect(client.getState().inFlightCommandId).toBeNull();
    sockets[0]!.receive({ event: 'command_error', commandId: sig.commandId, code: 'FORBIDDEN', messageZh: '当前阶段不能移动光标' });
    expect(client.getState().notice).toBeNull();
    expect(settled).not.toHaveBeenCalled();

    const ok = client.gameCommand('fire_bubble', {});
    sockets[0]!.receive({ event: 'command_ack', commandId: ok, ok: true, deduplicated: false });
    const bad = client.gameCommand('fire_bubble', {});
    sockets[0]!.receive({ event: 'command_error', commandId: bad, code: 'FORBIDDEN', messageZh: '冷却中' });
    expect(settled.mock.calls).toEqual([
      [ok, true],
      [bad, false],
    ]);
    expect(client.getState().notice?.tone).toBe('error');
  });

  it('replaySinceSnapshot 补发最近一份快照之后的增量；新快照清空积压，旧版本快照不清空', () => {
    const { client, sockets } = setup();
    client.start();
    sockets[0]!.open();
    client.joinRoom('AB23', '甲');
    const cmd = sockets[0]!.last('join_room')!;
    sockets[0]!.receive({ event: 'room_joined', commandId: cmd.commandId, roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN, snapshot: snapshotOf(1) });
    const clear = (turnIndex: number) => ({ event: 'plugin_event', gameId: 'draw-guess', kind: 'canvas_clear', payload: { roundId: 'r1', turnIndex } });
    const turns = (opts?: { replaySinceSnapshot: boolean }) => {
      const seen: number[] = [];
      client.onPluginEvent((e) => seen.push((e.payload as { turnIndex: number }).turnIndex), opts);
      return seen;
    };

    sockets[0]!.receive(clear(1));
    sockets[0]!.receive(clear(2));
    expect(turns({ replaySinceSnapshot: true })).toEqual([1, 2]);
    expect(turns()).toEqual([]);

    sockets[0]!.receive({ event: 'room_snapshot', snapshot: snapshotOf(2) });
    sockets[0]!.receive(clear(3));
    expect(turns({ replaySinceSnapshot: true })).toEqual([3]);

    sockets[0]!.receive({ event: 'room_snapshot', snapshot: snapshotOf(1) });
    expect(turns({ replaySinceSnapshot: true })).toEqual([3]);
  });

  it('积压超过上限后不再补发（只能等下一份快照重新同步），下一份快照后恢复', () => {
    const { client, sockets } = setup();
    client.start();
    sockets[0]!.open();
    client.joinRoom('AB23', '甲');
    const cmd = sockets[0]!.last('join_room')!;
    sockets[0]!.receive({ event: 'room_joined', commandId: cmd.commandId, roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN, snapshot: snapshotOf(1) });
    const ev = { event: 'plugin_event', gameId: 'draw-guess', kind: 'canvas_clear', payload: { roundId: 'r1', turnIndex: 0 } };
    for (let i = 0; i <= PLUGIN_BACKLOG_CAP; i++) sockets[0]!.receive(ev);
    const replayed = vi.fn();
    client.onPluginEvent(replayed, { replaySinceSnapshot: true });
    expect(replayed).not.toHaveBeenCalled();

    sockets[0]!.receive({ event: 'room_snapshot', snapshot: snapshotOf(2) });
    sockets[0]!.receive(ev);
    const after = vi.fn();
    client.onPluginEvent(after, { replaySinceSnapshot: true });
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('默认同源 /ws，https 页面使用 wss', () => {
    const prod = { allowCrossOrigin: false };
    expect(resolveWsUrl({ protocol: 'https:', host: 'example.test', search: '' }, prod)).toBe('wss://example.test/ws');
    expect(resolveWsUrl({ protocol: 'http:', host: 'h:5173', search: '' }, prod)).toBe('ws://h:5173/ws');
  });

  it('生产构建拒绝异源 ?ws= 覆盖（防钓鱼链接截获恢复凭证），只接受同源覆盖', () => {
    const prod = { allowCrossOrigin: false };
    const page = { protocol: 'https:', host: 'game.test' } as const;
    expect(resolveWsUrl({ ...page, search: '?ws=wss://evil.test/ws' }, prod)).toBe('wss://game.test/ws');
    // 同主机不同端口 / 降级到明文 ws 也算异源
    expect(resolveWsUrl({ ...page, search: '?ws=wss://game.test:8443/ws' }, prod)).toBe('wss://game.test/ws');
    expect(resolveWsUrl({ ...page, search: '?ws=ws://game.test/ws' }, prod)).toBe('wss://game.test/ws');
    // 非 WebSocket 协议与无法解析的地址一律回退
    expect(resolveWsUrl({ ...page, search: '?ws=javascript:alert(1)' }, prod)).toBe('wss://game.test/ws');
    expect(resolveWsUrl({ ...page, search: '?ws=' + encodeURIComponent('wss://[bad') }, prod)).toBe('wss://game.test/ws');
    // 同源覆盖（含相对路径）生效
    expect(resolveWsUrl({ ...page, search: '?ws=wss://game.test/ws2' }, prod)).toBe('wss://game.test/ws2');
    expect(resolveWsUrl({ ...page, search: '?ws=/alt/ws' }, prod)).toBe('wss://game.test/alt/ws');
  });

  it('开发构建允许 ?ws= 指向其它源', () => {
    expect(resolveWsUrl({ protocol: 'http:', host: 'h', search: '?ws=ws://other/ws' }, { allowCrossOrigin: true })).toBe('ws://other/ws');
  });

  it('丢弃非当前房间的 voice_policy_updated（离房 / 换房后的迟到事件不改写发言权）', () => {
    const { client, sockets } = setup();
    client.start();
    sockets[0]!.open();
    // 尚未进房：任何房间的策略都不接受
    sockets[0]!.receive({ event: 'voice_policy_updated', roomCode: 'AB23', ...OPEN_POLICY, canPublishAudio: false, updatedAt: 50 });
    expect(client.getState().voicePolicy).toBeNull();

    client.joinRoom('AB23', '甲');
    const cmd = sockets[0]!.last('join_room')!;
    sockets[0]!.receive({ event: 'room_joined', commandId: cmd.commandId, roomCode: 'AB23', playerId: P0, recoveryToken: TOKEN, snapshot: snapshotOf(1) });
    expect(client.getState().voicePolicy?.canPublishAudio).toBe(true);

    // 旧房间 ZZ99 的夜晚禁言迟到（时间戳更新也不行）
    const stale = { event: 'voice_policy_updated', roomCode: 'ZZ99', ...OPEN_POLICY, canPublishAudio: false, reason: 'NIGHT_MUTE', updatedAt: 99 };
    expect(platformServerEventSchema.safeParse(stale).success).toBe(true); // 确保是因房间不符被丢弃，而非载荷非法
    sockets[0]!.receive(stale);
    expect(client.getState().voicePolicy?.canPublishAudio).toBe(true);

    // 当前房间的策略照常生效
    sockets[0]!.receive({ event: 'voice_policy_updated', roomCode: 'AB23', ...OPEN_POLICY, canPublishAudio: false, reason: 'NIGHT_MUTE', updatedAt: 99 });
    expect(client.getState().voicePolicy).toMatchObject({ canPublishAudio: false, updatedAt: 99 });
  });
});

describe('服务端错误文案呈现', () => {
  it('普通错误原样展示服务端中文', () => {
    expect(presentServerError('ROOM_NOT_FOUND', '房间不存在')).toBe('房间不存在');
  });

  it('含桌游原词的狼人杀错误改为界面措辞', () => {
    const legacy = `不能投给中央${String.fromCodePoint(0x724c)}`;
    expect(presentServerError('CANNOT_VOTE_CENTER', legacy)).toBe('不能投给中央席，请选择一名玩家');
    expect(presentServerError('NOT_A_CODE', legacy)).toBe('操作未能完成，请重试');
  });

  it('身份池校验错误保留服务端针对经典 / 一夜的精确说明，只替换用词', () => {
    const legacy = `狼人${String.fromCodePoint(0x724c)}最多只能配置 4 张`;
    expect(presentServerError('INVALID_ROLE_CONFIG', legacy)).toBe('狼人身份最多只能配置 4 张');
    expect(presentServerError('INVALID_ROLE_CONFIG', '9 人局必须恰好配置 9 张角色（当前 8 张）')).toBe('9 人局必须恰好配置 9 张角色（当前 8 张）');
  });
});
