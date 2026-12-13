// 复制自 docs/ui-research/proto/src/lib/geometry.ts（v2 定稿原型），弧线、车道避碰与标签放置算法原样保留；
// 另补多人圆台席位环（ringSlots / fitRing），供一夜 3–10 人与经典 6–12 人议事台共用。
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

// ------------------------------------------------------------------ 圆台席位环（一夜 3–10 人 / 经典 6–12 人共用）

export interface RingSlot {
  /** 在输入顺序中的下标（即座位顺序）。 */
  readonly index: number;
  /** 屏幕坐标角度：0° 正右、90° 正下，顺时针增大。 */
  readonly angleDeg: number;
  readonly ux: number;
  readonly uy: number;
}

/** 去掉三角函数的浮点尾差，便于比较与快照。 */
const snap = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);

/**
 * count 个席位均匀排在圆环上：第 anchor 个（本人）固定在正下方，其余按座位顺序顺时针依次排开。
 */
export function ringSlots(count: number, anchor = 0): RingSlot[] {
  const n = Math.max(0, Math.trunc(count));
  if (n === 0) return [];
  const a = ((Math.trunc(anchor) % n) + n) % n;
  return Array.from({ length: n }, (_, i) => {
    const step = (i - a + n) % n;
    const angleDeg = (90 + (step * 360) / n) % 360;
    const rad = (angleDeg * Math.PI) / 180;
    return { index: i, angleDeg, ux: snap(Math.cos(rad)), uy: snap(Math.sin(rad)) };
  });
}

/** 席位尺寸：其他人 / 本人圆盘直径，以及名字胶囊（含间距）的高度。 */
export interface RingSizing {
  readonly seat: number;
  readonly me: number;
  readonly label: number;
}

export interface RingFrame {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
}

export interface FitRingOptions {
  /** 顶部浮层（例如结算横幅）占用的高度。 */
  readonly topReserve?: number;
  /** 四周留白。 */
  readonly margin?: number;
}

/** 上半圈席位的名字放在席位上方（朝外），其余放下方。 */
export const labelAbove = (slot: Pick<RingSlot, 'uy'>) => slot.uy < -0.2;

/**
 * 在 w×h 舞台里为环形席位求椭圆圆心与半径：
 * - 横向：窄屏尽量铺开（0.36w），宽屏收拢（0.32w），且席位圆盘不出左右边界；
 * - 纵向：上半圈留出「席位半径 + 名字胶囊」，正下方本人留出「本人半径 + 名字胶囊」，
 *   半径不超过 0.36h，剩余空间上下均分，圆台整体居中。
 */
export function fitRing(w: number, h: number, slots: readonly RingSlot[], size: RingSizing, opts: FitRingOptions = {}): RingFrame {
  const margin = opts.margin ?? 6;
  const top = (opts.topReserve ?? 0) + margin;
  const rxCap = w / 2 - size.seat / 2 - margin;
  const rx = Math.max(0, Math.min(rxCap, w * (w < 640 ? 0.36 : 0.32)));
  const minUy = slots.reduce((m, s) => Math.min(m, s.uy), 0);
  const maxUy = slots.reduce((m, s) => Math.max(m, s.uy), 0);
  const upReach = -minUy;
  const avail = h - top - margin;
  const fixedTop = upReach > 0 ? size.seat / 2 + size.label : 0;
  const fixedBottom = maxUy > 0 ? size.me / 2 + size.label : 0;
  const span = upReach + maxUy;
  const ry = Math.max(0, Math.min(h * 0.36, span > 0 ? (avail - fixedTop - fixedBottom) / span : 0));
  const topNeed = ry * upReach + fixedTop;
  const bottomNeed = ry * maxUy + fixedBottom;
  const free = Math.max(0, avail - topNeed - bottomNeed);
  return { cx: w / 2, cy: top + topNeed + free / 2, rx, ry };
}

export function ringPoint(frame: RingFrame, slot: Pick<RingSlot, 'ux' | 'uy'>): Pt {
  return { x: frame.cx + slot.ux * frame.rx, y: frame.cy + slot.uy * frame.ry };
}

/** 名字胶囊限宽：不超过档位上限，也不越过舞台左右边缘。 */
export function labelMaxWidth(x: number, w: number, cap: number): number {
  return Math.max(48, Math.min(cap, 2 * Math.min(x, w - x) - 8));
}

/** 席位尺寸档：人越多圆盘越小（≤3 / 4–5 / 6–7 / 8 人及以上）。 */
export type SeatTier = 'lg' | 'md' | 'sm' | 'xs';

export function seatTierOf(playerCount: number): SeatTier {
  if (playerCount <= 3) return 'lg';
  if (playerCount <= 5) return 'md';
  if (playerCount <= 7) return 'sm';
  return 'xs';
}

export interface SeatTierSize {
  readonly seat: number;
  readonly me: number;
  readonly labelCap: number;
}

/** 窄屏（手机）各档圆盘直径与名字胶囊上限（像素）。 */
export const SEAT_TIER_PX: Record<SeatTier, SeatTierSize> = {
  lg: { seat: 74, me: 82, labelCap: 150 },
  md: { seat: 62, me: 70, labelCap: 112 },
  sm: { seat: 54, me: 62, labelCap: 96 },
  xs: { seat: 48, me: 56, labelCap: 84 },
};

/** 宽屏各档尺寸。 */
export const SEAT_TIER_PX_WIDE: Record<SeatTier, SeatTierSize> = {
  lg: { seat: 92, me: 104, labelCap: 180 },
  md: { seat: 82, me: 92, labelCap: 150 },
  sm: { seat: 74, me: 84, labelCap: 132 },
  xs: { seat: 68, me: 78, labelCap: 120 },
};

/** 名字胶囊中心的纵坐标：上半圈在席位上方，其余在下方（胶囊高 24、与圆盘间距 6）。 */
export function labelCenterY(y: number, diameter: number, above: boolean): number {
  return above ? y - diameter / 2 - 18 : y + diameter / 2 + 18;
}

/**
 * 相邻名字胶囊落在同一行（纵向距离小于 rowHeight）时，按两者水平间距收窄：
 * 每个胶囊宽度不超过「水平间距 − gap」，两枚居中的胶囊就不会互相压住（11–12 人顶部最常见）。
 */
export function ringLabelCaps(
  points: readonly { readonly x: number; readonly labelY: number }[],
  caps: readonly number[],
  rowHeight = 28,
  gap = 6,
): number[] {
  return points.map((p, i) => {
    let cap = caps[i] ?? 0;
    points.forEach((q, j) => {
      if (j !== i && Math.abs(p.labelY - q.labelY) < rowHeight) cap = Math.min(cap, Math.abs(p.x - q.x) - gap);
    });
    return Math.max(40, cap);
  });
}

/** 舞台宽度达到该值后改用宽屏尺寸档。 */
export const WIDE_STAGE = 720;

export interface RingPlace {
  readonly x: number;
  readonly y: number;
  readonly diameter: number;
  readonly above: boolean;
  readonly labelWidth: number;
}

export interface RingLayout {
  readonly frame: RingFrame;
  readonly places: readonly RingPlace[];
  readonly size: SeatTierSize;
  readonly wide: boolean;
}

/**
 * 圆台席位完整排布：按人数取尺寸档 → fitRing 求椭圆 → 各席位圆心、名字朝向与名字限宽。
 * slots 与 isMe 一一对应（本人用大一号圆盘）；label 为名字胶囊（含间距及其下方附挂物）的高度。
 */
export function placeRing(
  w: number,
  h: number,
  slots: readonly RingSlot[],
  isMe: readonly boolean[],
  opts: { readonly label: number; readonly topReserve?: number },
): RingLayout {
  const wide = w >= WIDE_STAGE;
  const size = (wide ? SEAT_TIER_PX_WIDE : SEAT_TIER_PX)[seatTierOf(slots.length)];
  const frame = fitRing(w, h, slots, { seat: size.seat, me: size.me, label: opts.label }, { topReserve: opts.topReserve ?? 0 });
  const raw = slots.map((slot, i) => {
    const pt = ringPoint(frame, slot);
    const diameter = isMe[i] ? size.me : size.seat;
    const above = labelAbove(slot);
    return { ...pt, diameter, above, labelY: labelCenterY(pt.y, diameter, above) };
  });
  const caps = ringLabelCaps(
    raw,
    raw.map((r) => labelMaxWidth(r.x, w, size.labelCap)),
  );
  return {
    frame,
    places: raw.map((r, i) => ({ x: r.x, y: r.y, diameter: r.diameter, above: r.above, labelWidth: caps[i]! })),
    size,
    wide,
  };
}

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
