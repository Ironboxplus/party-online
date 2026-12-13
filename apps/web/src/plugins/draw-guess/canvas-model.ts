/**
 * 你画我猜画板纯逻辑（单测覆盖）：
 * - 以服务端快照 strokes 为权威基线，叠加 plugin_event 增量（canvas_stroke / canvas_undo / canvas_clear）；
 * - 画手本地笔迹在服务端回显前作为「待确认」层显示，回显或新快照包含后移除；
 * - 笔迹点数按 @online/shared 上限切段，坐标归一化到 0..1。
 */
import {
  DRAW_MAX_POINTS_PER_STROKE,
  drawGuessStrokePayloadSchema,
  drawGuessTurnRefPayloadSchema,
  type DrawPoint,
  type DrawStroke,
} from '@online/shared';

export interface TurnRef {
  readonly roundId: string;
  readonly turnIndex: number;
}

export interface CanvasModel {
  readonly turn: TurnRef | null;
  /** 服务端已确认的笔迹（快照基线 + 增量）。 */
  readonly strokes: readonly DrawStroke[];
  /** 画手本地已提交、尚未回显的笔迹。 */
  readonly pending: readonly DrawStroke[];
}

export const EMPTY_CANVAS: CanvasModel = { turn: null, strokes: [], pending: [] };

export const sameTurn = (a: TurnRef | null, b: TurnRef | null): boolean =>
  a !== null && b !== null && a.roundId === b.roundId && a.turnIndex === b.turnIndex;

/** 新快照到达：权威笔迹整体替换，待确认层去掉已包含的笔迹；换回合时清空待确认层。 */
export function applySnapshot(model: CanvasModel, turn: TurnRef | null, strokes: readonly DrawStroke[]): CanvasModel {
  const ids = new Set(strokes.map((s) => s.id));
  const pending = sameTurn(model.turn, turn) ? model.pending.filter((p) => !ids.has(p.id)) : [];
  return { turn, strokes: [...strokes], pending };
}

export type CanvasEvent =
  | { readonly kind: 'canvas_stroke'; readonly turn: TurnRef; readonly stroke: DrawStroke }
  | { readonly kind: 'canvas_undo'; readonly turn: TurnRef; readonly removedStrokeId: string | null }
  | { readonly kind: 'canvas_clear'; readonly turn: TurnRef };

export function applyCanvasEvent(model: CanvasModel, event: CanvasEvent): CanvasModel {
  if (!sameTurn(model.turn, event.turn)) return model;
  switch (event.kind) {
    case 'canvas_stroke': {
      const pending = model.pending.filter((p) => p.id !== event.stroke.id);
      if (model.strokes.some((s) => s.id === event.stroke.id)) return { ...model, pending };
      return { ...model, strokes: [...model.strokes, event.stroke], pending };
    }
    case 'canvas_undo':
      if (event.removedStrokeId === null) return model;
      return { ...model, strokes: model.strokes.filter((s) => s.id !== event.removedStrokeId) };
    case 'canvas_clear':
      return { ...model, strokes: [], pending: [] };
  }
}

export function addPending(model: CanvasModel, stroke: DrawStroke): CanvasModel {
  return { ...model, pending: [...model.pending, stroke] };
}

/** 把 plugin_event 载荷解析为画板事件；不属于画板的事件返回 null。 */
export function parseCanvasEvent(kind: string, payload: Record<string, unknown>): CanvasEvent | null {
  if (kind === 'canvas_stroke') {
    const parsed = drawGuessStrokePayloadSchema.safeParse(payload);
    if (!parsed.success) return null;
    const { roundId, turnIndex, stroke } = parsed.data;
    return { kind, turn: { roundId, turnIndex }, stroke };
  }
  const ref = drawGuessTurnRefPayloadSchema.safeParse(payload);
  if (!ref.success) return null;
  const turn = ref.data;
  if (kind === 'canvas_undo') {
    return { kind, turn, removedStrokeId: typeof payload.removedStrokeId === 'string' ? payload.removedStrokeId : null };
  }
  if (kind === 'canvas_clear') return { kind, turn };
  return null;
}

// ------------------------------------------------------------------ 采样与切段

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function normalizePoint(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }): DrawPoint {
  return {
    x: clamp01((clientX - rect.left) / Math.max(1, rect.width)),
    y: clamp01((clientY - rect.top) / Math.max(1, rect.height)),
  };
}

/** 两点距离小于阈值时丢弃（归一化坐标），减少无效点。 */
export const MIN_POINT_GAP = 0.0025;

export function shouldAppend(last: DrawPoint | undefined, next: DrawPoint): boolean {
  if (!last) return true;
  return Math.hypot(next.x - last.x, next.y - last.y) >= MIN_POINT_GAP;
}

/** 超过单笔点数上限时切成多段，相邻段共享衔接点保证线条连续。 */
export function splitPoints(points: readonly DrawPoint[], max = DRAW_MAX_POINTS_PER_STROKE): DrawPoint[][] {
  if (points.length <= max) return [points.slice()];
  const out: DrawPoint[][] = [];
  let start = 0;
  while (start < points.length - 1) {
    const end = Math.min(points.length, start + max);
    out.push(points.slice(start, end));
    if (end === points.length) break;
    start = end - 1;
  }
  return out;
}

// ------------------------------------------------------------------ 绘制

/** 笔宽以 800 像素宽画布为基准，按实际宽度等比缩放。 */
export const WIDTH_REFERENCE_PX = 800;

export function drawStrokes(
  ctx: CanvasRenderingContext2D,
  strokes: readonly DrawStroke[],
  cssWidth: number,
  cssHeight: number,
  dpr: number,
): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  const scale = cssWidth / WIDTH_REFERENCE_PX;
  for (const s of strokes) drawOne(ctx, s, cssWidth, cssHeight, scale);
  ctx.restore();
}

export function drawOne(ctx: CanvasRenderingContext2D, s: DrawStroke, w: number, h: number, scale: number): void {
  const pts = s.points;
  const first = pts[0];
  if (!first) return;
  ctx.globalCompositeOperation = s.tool === 'eraser' ? 'destination-out' : 'source-over';
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1, s.width * scale);
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(first.x * w, first.y * h, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(first.x * w, first.y * h);
  // 二次贝塞尔经过相邻点中点，线条更顺滑
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const n = pts[i + 1]!;
    ctx.quadraticCurveTo(p.x * w, p.y * h, ((p.x + n.x) / 2) * w, ((p.y + n.y) / 2) * h);
  }
  const last = pts[pts.length - 1]!;
  ctx.lineTo(last.x * w, last.y * h);
  ctx.stroke();
}
