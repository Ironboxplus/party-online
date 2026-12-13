/**
 * 画板同步：直接订阅 PlatformClient，按 WebSocket 到达顺序依次套用快照与 plugin_event。
 * 不在 React effect 里套用快照——effect 可能晚于下一条增量事件执行，会用旧快照覆盖刚到的笔迹。
 */
import { DRAW_GUESS_GAME_ID, type DrawGuessSnapshot, type DrawStroke, type PublicRoomMeta } from '@online/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformClient } from '../../net/platform-client';
import { EMPTY_CANVAS, addPending, applyCanvasEvent, applySnapshot, parseCanvasEvent, type CanvasModel } from './canvas-model';

export function isDrawGuessSnapshot(game: { phase: string }, room: PublicRoomMeta): game is DrawGuessSnapshot {
  return room.gameId === DRAW_GUESS_GAME_ID && Array.isArray((game as { strokes?: unknown }).strokes);
}

export function useCanvasSync(client: PlatformClient): {
  readonly strokes: readonly DrawStroke[];
  readonly addLocalStroke: (stroke: DrawStroke) => void;
} {
  const modelRef = useRef<CanvasModel>(EMPTY_CANVAS);
  const [model, setModel] = useState<CanvasModel>(EMPTY_CANVAS);

  const commit = useCallback((next: CanvasModel) => {
    if (next === modelRef.current) return;
    modelRef.current = next;
    setModel(next);
  }, []);

  useEffect(() => {
    let lastSnapshot: unknown = null;
    const syncSnapshot = () => {
      const snap = client.getState().snapshot;
      if (!snap || snap === lastSnapshot) return;
      lastSnapshot = snap;
      const game = snap.game;
      if (!isDrawGuessSnapshot(game, snap.room)) return;
      const turn = game.roundId !== null ? { roundId: game.roundId, turnIndex: game.turnIndex } : null;
      commit(applySnapshot(modelRef.current, turn, game.strokes));
    };
    syncSnapshot();
    const offState = client.subscribe(syncSnapshot);
    const offPlugin = client.onPluginEvent((e) => {
      if (e.gameId !== DRAW_GUESS_GAME_ID) return;
      const ev = parseCanvasEvent(e.kind, e.payload);
      if (ev) commit(applyCanvasEvent(modelRef.current, ev));
    });
    return () => {
      offState();
      offPlugin();
    };
  }, [client, commit]);

  const addLocalStroke = useCallback((stroke: DrawStroke) => commit(addPending(modelRef.current, stroke)), [commit]);
  const strokes = useMemo(() => (model.pending.length ? [...model.strokes, ...model.pending] : model.strokes), [model]);
  return { strokes, addLocalStroke };
}
