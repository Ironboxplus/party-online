import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { GenericRoomSnapshot } from '@online/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrawCanvas, type BrushSettings } from '../src/plugins/draw-guess/DrawCanvas';
import { DrawGuessStage } from '../src/plugins/draw-guess/DrawGuessStage';
import type { LiveKitVoice } from '../src/voice/useLiveKitVoice';
import { createTestClient } from './fake-socket';
import { P0, P1, P2, drawGuessSnapshot, room } from './fixtures';

const BRUSH: BrushSettings = { tool: 'pen', color: '#262a33', width: 9 };
const RECT = { left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;

beforeEach(() => {
  // jsdom 未实现 2D 画布；返回 null 时画板跳过绘制，只验证指针与提交逻辑
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // jsdom 对合成指针事件没有「活动指针」，setPointerCapture 会抛 NotFoundError；捕获本身由浏览器负责，这里只验证组件逻辑
  vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DrawCanvas 指针健壮性', () => {
  function setup() {
    const rectSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
    const onCommit = vi.fn();
    render(<DrawCanvas strokes={[]} canDraw brush={BRUSH} onCommit={onCommit} />);
    return { canvas: screen.getByTestId('draw-canvas'), rectSpy, onCommit };
  }

  it('按下时读取一次画布矩形，移动过程中不再强制同步布局', () => {
    const { canvas, rectSpy, onCommit } = setup();
    const before = rectSpy.mock.calls.length;
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 20, clientY: 10 });
    expect(rectSpy.mock.calls.length).toBe(before + 1);
    for (let i = 1; i <= 5; i++) fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 20 + i * 10, clientY: 10 + i * 5 });
    expect(rectSpy.mock.calls.length).toBe(before + 1);
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    const [points] = onCommit.mock.calls[0]!;
    expect(points[0]).toEqual({ x: 0.1, y: 0.1 });
    expect(points.at(-1)).toEqual({ x: 0.35, y: 0.35 });
  });

  it('意外丢失指针捕获时结束本笔（提交已画部分），之后可以继续作画而不会卡住', () => {
    const { canvas, onCommit } = setup();
    fireEvent.pointerDown(canvas, { pointerId: 7, pointerType: 'touch', clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas, { pointerId: 7, clientX: 60, clientY: 40 });
    fireEvent.lostPointerCapture(canvas, { pointerId: 7 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0]![0]).toHaveLength(2);

    // 丢失捕获后的残余事件不会续写上一笔
    fireEvent.pointerMove(canvas, { pointerId: 7, clientX: 90, clientY: 90 });
    fireEvent.pointerUp(canvas, { pointerId: 7 });
    expect(onCommit).toHaveBeenCalledTimes(1);

    // 新一笔照常开始与提交
    fireEvent.pointerDown(canvas, { pointerId: 8, pointerType: 'touch', clientX: 100, clientY: 50 });
    fireEvent.pointerUp(canvas, { pointerId: 8 });
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit.mock.calls[1]![0]).toEqual([{ x: 0.5, y: 0.5 }]);
  });

  it('正常抬手后随之而来的 lostpointercapture 不会重复提交', () => {
    const { canvas, onCommit } = setup();
    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(canvas, { pointerId: 3 });
    fireEvent.lostPointerCapture(canvas, { pointerId: 3 });
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});

describe('你画我猜猜词流增量渲染', () => {
  it('仅凭 guess_message 增量（无新快照）即可在 draw-guess-feed 看到打码后的猜测', () => {
    const { client, sockets } = createTestClient();
    client.start();
    sockets[0]!.open();
    client.joinRoom('AB23', '乙');
    const join = sockets[0]!.last('join_room')!;
    const game = drawGuessSnapshot({
      phase: 'DRAWING',
      roundId: 'r1',
      turnIndex: 0,
      totalTurns: 3,
      currentDrawerId: P0,
      currentDrawerNickname: '甲',
      myPlayerId: P1,
      recentGuesses: [{ id: 'g1', kind: 'guess', playerId: P1, nickname: '乙', text: '熊', timestamp: 1 }],
    });
    sockets[0]!.receive({
      event: 'room_joined',
      commandId: join.commandId,
      roomCode: 'AB23',
      playerId: P1,
      recoveryToken: 'unit-test-recovery-token-000001',
      snapshot: { stateVersion: 1, serverTime: 1, room: room('draw-guess'), game },
    });
    const snap = client.getState().snapshot as GenericRoomSnapshot;
    expect(snap).not.toBeNull();

    render(
      <DrawGuessStage
        snapshot={game}
        room={snap.room}
        myPlayerId={P1}
        client={client}
        voice={{} as LiveKitVoice}
        clockOffsetMs={0}
        busy={false}
        footerDock={null}
      />,
    );
    const feed = screen.getByTestId('draw-guess-feed');
    expect(feed.textContent).toContain('熊');

    const versionBefore = client.getState().snapshot?.stateVersion;
    const guess = (id: string, turnIndex: number, text: string) => ({
      event: 'plugin_event',
      gameId: 'draw-guess',
      kind: 'guess_message',
      payload: { roundId: 'r1', turnIndex, entry: { id, kind: 'guess', playerId: P2, nickname: '丙', text, masked: true, timestamp: 5 } },
    });
    act(() => sockets[0]!.receive(guess('g2', 0, '大＊猫')));
    expect(client.getState().snapshot?.stateVersion).toBe(versionBefore); // 没有新快照
    expect(feed.textContent).toContain('丙：');
    expect(feed.textContent).toContain('大＊猫');
    expect(feed.querySelectorAll('li')).toHaveLength(2);

    // 重复投递与其它回合的迟到消息都不会追加
    act(() => sockets[0]!.receive(guess('g2', 0, '大＊猫')));
    act(() => sockets[0]!.receive(guess('g3', 1, '下一笔的猜测')));
    expect(feed.querySelectorAll('li')).toHaveLength(2);
    expect(feed.textContent).not.toContain('下一笔的猜测');

    client.stop();
  });
});
