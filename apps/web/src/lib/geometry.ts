// 复制自 docs/ui-research/proto/src/lib/geometry.ts（v2 定稿原型），弧线、车道避碰与标签放置算法原样保留。
export interface Pt {
  x: number;
  y: number;
}
export interface Box extends Pt {
  w: number;
  h: number;
}

export interface Curve {
  p0: Pt;
  c: Pt;
  p1: Pt;
}

const unit = (a: Pt, b: Pt): Pt => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
};

/** 从矩形中心沿方向 u 走到矩形边缘的距离。 */
function edgeDistance(u: Pt, w: number, h: number): number {
  const tx = Math.abs(u.x) > 1e-6 ? w / 2 / Math.abs(u.x) : Infinity;
  const ty = Math.abs(u.y) > 1e-6 ? h / 2 / Math.abs(u.y) : Infinity;
  return Math.min(tx, ty);
}

export interface ArcOptions {
  /** 控制点偏离弦中点的距离（像素）。负值弯向另一侧。 */
  offset: number;
  /** 弯向桌心（in）还是远离桌心（out）；不给 center 时弯向方向左侧。 */
  side?: "in" | "out";
  center?: Pt;
  /** 端点在节点边缘截断（矩形按边、圆形席位/封印按半径），箭头不被遮住。 */
  shapeA?: { w: number; h: number; round?: boolean };
  shapeB?: { w: number; h: number; round?: boolean };
  pad?: number;
  /** 控制点限制在舞台内，曲线就不会画出舞台（二次贝塞尔在控制多边形的凸包内）。 */
  bounds?: { w: number; h: number; margin: number };
}

export function arc(a: Pt, b: Pt, o: ArcOptions): Curve {
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const u = unit(a, b);
  let n = { x: u.y, y: -u.x };
  if (o.center && o.side) {
    const toCenter = { x: o.center.x - mid.x, y: o.center.y - mid.y };
    const facesCenter = n.x * toCenter.x + n.y * toCenter.y > 0;
    if (facesCenter !== (o.side === "in")) n = { x: -n.x, y: -n.y };
  }
  let c = { x: mid.x + n.x * o.offset, y: mid.y + n.y * o.offset };
  if (o.bounds) {
    const m = o.bounds.margin;
    c = { x: Math.min(o.bounds.w - m, Math.max(m, c.x)), y: Math.min(o.bounds.h - m, Math.max(m, c.y)) };
  }
  const pad = o.pad ?? 4;
  const trim = (p: Pt, s: ArcOptions["shapeA"]) => {
    if (!s) return p;
    const dir = unit(p, c);
    const t = (s.round ? Math.min(s.w, s.h) / 2 : edgeDistance(dir, s.w, s.h)) + pad;
    return { x: p.x + dir.x * t, y: p.y + dir.y * t };
  };
  return { p0: trim(a, o.shapeA), c, p1: trim(b, o.shapeB) };
}

export const pathOf = (q: Curve) => `M ${q.p0.x} ${q.p0.y} Q ${q.c.x} ${q.c.y} ${q.p1.x} ${q.p1.y}`;

export function pointAt(q: Curve, t: number): Pt {
  const s = 1 - t;
  return {
    x: s * s * q.p0.x + 2 * s * t * q.c.x + t * t * q.p1.x,
    y: s * s * q.p0.y + 2 * s * t * q.c.y + t * t * q.p1.y,
  };
}

export function sample(q: Curve, n: number): Pt[] {
  return Array.from({ length: n + 1 }, (_, i) => pointAt(q, i / n));
}

/** 两点连线是否接近水平（同一排的两个座位）。 */
export const isFlat = (a: Pt, b: Pt) => Math.abs(b.y - a.y) < Math.abs(b.x - a.x) * 0.5;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlapArea = (a: Rect, b: Rect) => {
  const w = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2);
  const h = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2);
  return w > 0 && h > 0 ? w * h : 0;
};

/** 在曲线上找压住障碍物和已放标签最少的位置（中心坐标），越靠中点越优先。 */
export function placeLabel(q: Curve, size: { w: number; h: number }, obstacles: Rect[]): Pt {
  let best = pointAt(q, 0.5);
  let bestCost = Infinity;
  for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82]) {
    const p = pointAt(q, t);
    const r = { x: p.x, y: p.y, w: size.w, h: size.h };
    const cost = obstacles.reduce((sum, o) => sum + overlapArea(r, o), 0);
    if (cost === 0) return p;
    if (cost < bestCost) {
      best = p;
      bestCost = cost;
    }
  }
  return best;
}
