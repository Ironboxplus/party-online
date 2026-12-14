// 火拼泡泡龙与大屏扫雷共用的 Canvas 基础设施：
// - useCanvasSurface：位图尺寸跟随 CSS 尺寸与设备像素比（上限 2），ResizeObserver 驱动；
// - useAnimationLoop：仅在 active 时运行的 requestAnimationFrame 循环，回调始终取最新闭包；
// - isEditableTarget：键盘快捷键在输入框（如房间公屏）里打字时不得触发游戏操作。
import { useEffect, useRef, type RefObject } from 'react';

export interface CanvasSurface {
  /** CSS 像素宽高。 */
  readonly w: number;
  readonly h: number;
  readonly dpr: number;
}

export const EMPTY_SURFACE: CanvasSurface = { w: 0, h: 0, dpr: 1 };

/** 设备像素比上限：高分屏再高也只按 2 倍绘制，控制大盘面每帧填充量。 */
export const MAX_CANVAS_DPR = 2;

export function useCanvasSurface(canvasRef: RefObject<HTMLCanvasElement | null>, onResize?: (surface: CanvasSurface) => void): RefObject<CanvasSurface> {
  const surfaceRef = useRef<CanvasSurface>(EMPTY_SURFACE);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const read = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(MAX_CANVAS_DPR, window.devicePixelRatio || 1);
      const w = Math.max(0, rect.width);
      const h = Math.max(0, rect.height);
      const bw = Math.max(1, Math.round(w * dpr));
      const bh = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== bw) canvas.width = bw;
      if (canvas.height !== bh) canvas.height = bh;
      const prev = surfaceRef.current;
      if (prev.w === w && prev.h === h && prev.dpr === dpr) return;
      surfaceRef.current = { w, h, dpr };
      onResizeRef.current?.(surfaceRef.current);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [canvasRef]);
  return surfaceRef;
}

/** active 为真时每帧调用 frame(当前时间戳, 距上一帧毫秒数)；dt 上限 64ms，切后台回来不会一步跳过整段动画。 */
export function useAnimationLoop(active: boolean, frame: (now: number, dt: number) => void): void {
  const frameRef = useRef(frame);
  frameRef.current = frame;
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(64, Math.max(0, now - last));
      last = now;
      frameRef.current(now, dt);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active]);
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
