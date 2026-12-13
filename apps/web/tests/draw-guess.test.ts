import { DRAW_MAX_POINTS_PER_STROKE, type DrawPoint, type DrawStroke } from '@online/shared';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_CANVAS,
  addPending,
  applyCanvasEvent,
  applySnapshot,
  normalizePoint,
  parseCanvasEvent,
  shouldAppend,
  splitPoints,
} from '../src/plugins/draw-guess/canvas-model';
import { buildDrawGuessView } from '../src/plugins/draw-guess/view-model';
import { P0, P1, drawGuessSnapshot, room } from './fixtures';

const T = { roundId: 'r1', turnIndex: 0 };
const stroke = (id: string): DrawStroke => ({ id, tool: 'pen', color: '#262a33', width: 9, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.3 }] });

describe('画板模型：快照基线 + 增量事件', () => {
  it('快照整体替换已确认笔迹；同回合保留未回显的本地笔迹', () => {
    let m = applySnapshot(EMPTY_CANVAS, T, [stroke('a')]);
    m = addPending(m, stroke('local'));
    m = applySnapshot(m, T, [stroke('a'), stroke('b')]);
    expect(m.strokes.map((s) => s.id)).toEqual(['a', 'b']);
    expect(m.pending.map((s) => s.id)).toEqual(['local']);
  });

  it('新快照包含本地笔迹时移出待确认层；换回合时清空待确认层', () => {
    let m = addPending(applySnapshot(EMPTY_CANVAS, T, []), stroke('local'));
    m = applySnapshot(m, T, [stroke('local')]);
    expect(m.pending).toEqual([]);
    m = addPending(m, stroke('x'));
    m = applySnapshot(m, { roundId: 'r1', turnIndex: 1 }, []);
    expect(m.pending).toEqual([]);
    expect(m.strokes).toEqual([]);
  });

  it('canvas_stroke 回显：追加到已确认层并移出待确认层，重复回显去重', () => {
    let m = addPending(applySnapshot(EMPTY_CANVAS, T, []), stroke('s1'));
    m = applyCanvasEvent(m, { kind: 'canvas_stroke', turn: T, stroke: stroke('s1') });
    m = applyCanvasEvent(m, { kind: 'canvas_stroke', turn: T, stroke: stroke('s1') });
    expect(m.strokes.map((s) => s.id)).toEqual(['s1']);
    expect(m.pending).toEqual([]);
  });

  it('过期回合的事件被忽略', () => {
    const m = applySnapshot(EMPTY_CANVAS, T, []);
    const next = applyCanvasEvent(m, { kind: 'canvas_stroke', turn: { roundId: 'r0', turnIndex: 0 }, stroke: stroke('old') });
    expect(next).toBe(m);
  });

  it('canvas_undo 按 removedStrokeId 删除；canvas_clear 清空两层', () => {
    let m = applySnapshot(EMPTY_CANVAS, T, [stroke('a'), stroke('b')]);
    m = applyCanvasEvent(m, { kind: 'canvas_undo', turn: T, removedStrokeId: 'b' });
    expect(m.strokes.map((s) => s.id)).toEqual(['a']);
    m = addPending(m, stroke('p'));
    m = applyCanvasEvent(m, { kind: 'canvas_clear', turn: T });
    expect(m.strokes).toEqual([]);
    expect(m.pending).toEqual([]);
  });

  it('plugin_event 载荷按共享 Schema 校验，非法笔迹与非画板事件返回 null', () => {
    expect(parseCanvasEvent('canvas_stroke', { ...T, stroke: stroke('ok') })).toEqual({ kind: 'canvas_stroke', turn: T, stroke: stroke('ok') });
    expect(parseCanvasEvent('canvas_stroke', { ...T, stroke: { ...stroke('bad'), color: 'red' } })).toBeNull();
    expect(parseCanvasEvent('canvas_undo', { ...T, removedStrokeId: 'a' })).toEqual({ kind: 'canvas_undo', turn: T, removedStrokeId: 'a' });
    expect(parseCanvasEvent('canvas_clear', { ...T })).toEqual({ kind: 'canvas_clear', turn: T });
    expect(parseCanvasEvent('guess_correct', { ...T, playerId: P1 })).toBeNull();
    expect(parseCanvasEvent('canvas_clear', { roundId: 'r1' })).toBeNull();
  });
});

describe('画板采样', () => {
  it('坐标归一化并夹到 0..1', () => {
    const rect = { left: 100, top: 50, width: 400, height: 300 };
    expect(normalizePoint(300, 200, rect)).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizePoint(0, 1000, rect)).toEqual({ x: 0, y: 1 });
  });

  it('过近的点被丢弃', () => {
    expect(shouldAppend(undefined, { x: 0, y: 0 })).toBe(true);
    expect(shouldAppend({ x: 0.5, y: 0.5 }, { x: 0.5001, y: 0.5 })).toBe(false);
    expect(shouldAppend({ x: 0.5, y: 0.5 }, { x: 0.51, y: 0.5 })).toBe(true);
  });

  it('超长笔迹切段：每段不超上限，相邻段共享衔接点，覆盖全部点', () => {
    const pts: DrawPoint[] = Array.from({ length: 600 }, (_, i) => ({ x: i / 600, y: 0.5 }));
    const segs = splitPoints(pts);
    expect(segs.length).toBe(3);
    for (const s of segs) expect(s.length).toBeLessThanOrEqual(DRAW_MAX_POINTS_PER_STROKE);
    for (let i = 1; i < segs.length; i++) expect(segs[i]![0]).toEqual(segs[i - 1]![segs[i - 1]!.length - 1]);
    expect(segs[0]![0]).toEqual(pts[0]);
    expect(segs[segs.length - 1]!.at(-1)).toEqual(pts.at(-1));
    expect(splitPoints(pts.slice(0, 10))).toEqual([pts.slice(0, 10)]);
  });
});

describe('你画我猜视图', () => {
  const word = { id: 'word-1', text: '大熊猫', category: '动物' as const };

  it('画手看到秘密词且可作画，不可猜', () => {
    const v = buildDrawGuessView(
      drawGuessSnapshot({ phase: 'DRAWING', roundId: 'r1', isMyTurnToDraw: true, mySecretWord: word, totalTurns: 3, currentDrawerNickname: '甲' }),
      room('draw-guess'),
    );
    expect(v.canDraw).toBe(true);
    expect(v.canGuess).toBe(false);
    expect(v.clueZh).toBe('大熊猫');
    expect(v.turnLabel).toBe('第 1/3 笔');
  });

  it('观画者在线索公布前只看到提示语，公布后看到字数与类别；猜中后不可再猜', () => {
    const base = { phase: 'DRAWING' as const, roundId: 'r1', myPlayerId: P1, currentDrawerId: P0, currentDrawerNickname: '甲' };
    const before = buildDrawGuessView(drawGuessSnapshot(base), room('draw-guess'));
    expect(before.canGuess).toBe(true);
    expect(before.clueZh).not.toContain('大熊猫');
    const after = buildDrawGuessView(drawGuessSnapshot({ ...base, hintRevealed: true, wordLengthHint: 3, wordCategoryHint: '动物' }), room('draw-guess'));
    expect(after.clueZh).toBe('3 个字 · 动物');
    const guessed = buildDrawGuessView(drawGuessSnapshot({ ...base, guessedPlayerIds: [P1] }), room('draw-guess'));
    expect(guessed.canGuess).toBe(false);
    expect(guessed.iGuessed).toBe(true);
  });

  it('房主识别与回合引用', () => {
    const v = buildDrawGuessView(drawGuessSnapshot({ roundId: 'r9', turnIndex: 2 }), room('draw-guess'));
    expect(v.isHost).toBe(true);
    expect(v.turn).toEqual({ roundId: 'r9', turnIndex: 2 });
    expect(buildDrawGuessView(drawGuessSnapshot(), room('draw-guess')).turn).toBeNull();
  });
});
