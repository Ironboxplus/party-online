// 你画我猜画板：透明 <canvas>（画纸底色由 CSS 提供，橡皮擦用 destination-out 擦回底色）。
// 画手按下 → 移动采样 → 抬手提交；所有笔迹按归一化坐标渲染，尺寸变化时整体重绘。
// 按下时缓存画布矩形（一笔之内不再每次移动强制同步布局）；抬手 / 取消 / 意外丢失指针捕获都会结束本笔，避免卡在作画态。
import type { DrawPoint, DrawStroke } from '@online/shared';
import { useCallback, useEffect, useRef } from 'react';
import { cn } from '../../lib/utils';
import { WIDTH_REFERENCE_PX, drawOne, drawStrokes, normalizePoint, shouldAppend } from './canvas-model';

type CanvasRect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

interface LiveStroke {
  readonly pointerId: number;
  readonly points: DrawPoint[];
  readonly brush: BrushSettings;
  /** 按下时读取的画布矩形；仅在滚动 / 尺寸变化时刷新，pointermove 不再触发强制同步布局。 */
  rect: CanvasRect;
}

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
  const liveRef = useRef<LiveStroke | null>(null);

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
      if (liveRef.current) liveRef.current.rect = rect;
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

  // 作画中页面滚动（例如滚轮）会移动画布：只在滚动时刷新缓存矩形
  useEffect(() => {
    const onScroll = () => {
      const live = liveRef.current;
      const canvas = canvasRef.current;
      if (live && canvas) live.rect = canvas.getBoundingClientRect();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', onScroll, { capture: true });
  }, []);

  // 失去作画权（回合结束等）时丢弃进行中的笔迹
  useEffect(() => {
    if (!canDraw && liveRef.current) {
      liveRef.current = null;
      repaint();
    }
  }, [canDraw, repaint]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canDraw || liveRef.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    liveRef.current = { pointerId: e.pointerId, points: [normalizePoint(e.clientX, e.clientY, rect)], brush, rect };
    repaint();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const live = liveRef.current;
    if (!live || live.pointerId !== e.pointerId) return;
    const p = normalizePoint(e.clientX, e.clientY, live.rect);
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
      onLostPointerCapture={finish}
      className={cn('block size-full touch-none select-none', canDraw ? 'cursor-crosshair' : 'cursor-default')}
    />
  );
}
