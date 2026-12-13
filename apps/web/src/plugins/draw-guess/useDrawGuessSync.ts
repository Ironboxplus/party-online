/**
 * 你画我猜客户端同步：直接订阅 PlatformClient，按 WebSocket 到达顺序依次套用快照与 plugin_event，
 * 同时维护画板（canvas_stroke / canvas_undo / canvas_clear）与猜词流（guess_message）。
 * 不在 React effect 里套用快照——effect 可能晚于下一条增量事件执行，会用旧快照覆盖刚到的增量。
 */
import { DRAW_GUESS_GAME_ID, type DrawGuessFeedEntry, type DrawStroke } from '@online/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformClient } from '../../net/platform-client';
import { EMPTY_CANVAS, addPending, applyCanvasEvent, applySnapshot, parseCanvasEvent, type CanvasModel } from './canvas-model';
import { EMPTY_FEED, applyFeedSnapshot, applyGuessMessage, parseGuessMessage, type GuessFeedModel } from './feed-model';
import { isDrawGuessSnapshot } from './view-model';

export interface DrawGuessSync {
  readonly strokes: readonly DrawStroke[];
  readonly addLocalStroke: (stroke: DrawStroke) => void;
  readonly guesses: readonly DrawGuessFeedEntry[];
}

/** 引用相同即跳过的 ref + state 组合：ref 供订阅回调同步读取最新值，state 驱动渲染。 */
function useSyncedModel<T>(initial: T): [T, React.RefObject<T>, (next: T) => void] {
  const ref = useRef<T>(initial);
  const [model, setModel] = useState<T>(initial);
  const commit = useCallback((next: T) => {
    if (next === ref.current) return;
    ref.current = next;
    setModel(next);
  }, []);
  return [model, ref, commit];
}

export function useDrawGuessSync(client: PlatformClient): DrawGuessSync {
  const [canvas, canvasRef, commitCanvas] = useSyncedModel<CanvasModel>(EMPTY_CANVAS);
  const [feed, feedRef, commitFeed] = useSyncedModel<GuessFeedModel>(EMPTY_FEED);

  useEffect(() => {
    let lastSnapshot: unknown = null;
    const syncSnapshot = () => {
      const snap = client.getState().snapshot;
      if (!snap || snap === lastSnapshot) return;
      lastSnapshot = snap;
      const game = snap.game;
      if (!isDrawGuessSnapshot(game, snap.room)) return;
      const turn = game.roundId !== null ? { roundId: game.roundId, turnIndex: game.turnIndex } : null;
      commitCanvas(applySnapshot(canvasRef.current, turn, game.strokes));
      commitFeed(applyFeedSnapshot(feedRef.current, turn, game.recentGuesses));
    };
    syncSnapshot();
    const offState = client.subscribe(syncSnapshot);
    const offPlugin = client.onPluginEvent((e) => {
      if (e.gameId !== DRAW_GUESS_GAME_ID) return;
      const canvasEvent = parseCanvasEvent(e.kind, e.payload);
      if (canvasEvent) {
        commitCanvas(applyCanvasEvent(canvasRef.current, canvasEvent));
        return;
      }
      const guess = parseGuessMessage(e.kind, e.payload);
      if (guess) commitFeed(applyGuessMessage(feedRef.current, guess));
    });
    return () => {
      offState();
      offPlugin();
    };
  }, [client, canvasRef, feedRef, commitCanvas, commitFeed]);

  const addLocalStroke = useCallback((stroke: DrawStroke) => commitCanvas(addPending(canvasRef.current, stroke)), [canvasRef, commitCanvas]);
  const strokes = useMemo(() => (canvas.pending.length ? [...canvas.strokes, ...canvas.pending] : canvas.strokes), [canvas]);
  return { strokes, addLocalStroke, guesses: feed.entries };
}
