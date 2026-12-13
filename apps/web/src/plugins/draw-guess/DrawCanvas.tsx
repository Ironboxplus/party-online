// 你画我猜画板：透明 <canvas>（画纸底色由 CSS 提供，橡皮擦用 destination-out 擦回底色）。
// 画手按下 → 移动采样 → 抬手提交；所有笔迹按归一化坐标渲染，尺寸变化时整体重绘。
import type { DrawPoint, DrawStroke } from '@online/shared';
import { useCallback, useEffect, useRef } from 'react';
import { cn } from '../../lib/utils';
import { WIDTH_REFERENCE_PX, drawOne, drawStrokes, normalizePoint, shouldAppend } from './canvas-model';

export interface BrushSettings {
  readonly tool: 'pen' | 'eraser';
  readonly color: string;
  readonly width: number;
}

export function DrawCanvas({
  strokes,
  canDraw,
  brush,
  onCommit,
}: {
  strokes: readonly DrawStroke[];
  canDraw: boolean;
  brush: BrushSettings;
  /** 抬手时提交本笔全部采样点（由上层切段并发送）。 */
  onCommit: (points: DrawPoint[], brush: BrushSettings) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });
  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const liveRef = useRef<{ pointerId: number; points: DrawPoint[]; brush: BrushSettings } | null>(null);

  const repaint = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { w, h, dpr } = sizeRef.current;
    if (w === 0 || h === 0) return;
    drawStrokes(ctx, strokesRef.current, w, h, dpr);
    const live = liveRef.current;
    if (live) {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawOne(ctx, { id: 'live', tool: live.brush.tool, color: live.brush.color, width: live.brush.width, points: live.points }, w, h, w / WIDTH_REFERENCE_PX);
      ctx.restore();
    }
  }, []);

  // 尺寸跟随容器，按设备像素比设置位图大小
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      sizeRef.current = { w: rect.width, h: rect.height, dpr };
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      repaint();
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [repaint]);

  useEffect(repaint, [strokes, repaint]);

  // 失去作画权（回合结束等）时丢弃进行中的笔迹
  useEffect(() => {
    if (!canDraw && liveRef.current) {
      liveRef.current = null;
      repaint();
    }
  }, [canDraw, repaint]);

  const pointOf = (e: React.PointerEvent<HTMLCanvasElement>) => normalizePoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canDraw || liveRef.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    liveRef.current = { pointerId: e.pointerId, points: [pointOf(e)], brush };
    repaint();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const live = liveRef.current;
    if (!live || live.pointerId !== e.pointerId) return;
    const p = pointOf(e);
    if (!shouldAppend(live.points[live.points.length - 1], p)) return;
    live.points.push(p);
    repaint();
  };

  const finish = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const live = liveRef.current;
    if (!live || live.pointerId !== e.pointerId) return;
    liveRef.current = null;
    onCommit(live.points, live.brush);
  };

  return (
    <canvas
      ref={canvasRef}
      data-testid="draw-canvas"
      aria-label={canDraw ? '画板（按住拖动作画）' : '画板'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      className={cn('block size-full touch-none select-none', canDraw ? 'cursor-crosshair' : 'cursor-default')}
    />
  );
}
