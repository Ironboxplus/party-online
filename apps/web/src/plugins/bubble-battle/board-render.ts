// 火拼泡泡龙 Canvas 渲染与特效引擎（主盘面与对手缩略盘面共用同一套绘制，只是缩放与粒子密度不同）。
// 坐标一律使用 @online/shared 的棋盘逻辑坐标（320×540，发射口 160,500），绘制时整体缩放到画布；
// 轨迹 / 吸附位置直接来自共享物理引擎与服务端 bubble_shot_fx 载荷，这里只负责「怎么画」。
import {
  BUBBLE_BOARD_HEIGHT,
  BUBBLE_BOARD_WIDTH,
  BUBBLE_DANGER_LINE_Y,
  BUBBLE_GRID_ROWS,
  BUBBLE_RADIUS,
  BUBBLE_ROW_HEIGHT,
  BUBBLE_SHOOTER_X,
  BUBBLE_SHOOTER_Y,
  BUBBLE_VISUAL_META,
  aimAngleToDirection,
  gridToBoardPos,
  type BubbleBoardPoint,
  type BubbleCellEvent,
  type BubbleKind,
  type BubbleShotFxPayload,
  type BubbleTrajectoryResult,
  type ReadonlyBubbleGrid,
} from '@online/shared';
import type { CanvasSurface } from '../../lib/canvas-surface';
import type { BubbleSfx } from './sound';
import { shotCallouts, type ShotCallout } from './view-model';

// ------------------------------------------------------------------ 视口：棋盘逻辑坐标 ↔ 画布像素

export interface BoardView {
  readonly scale: number;
  readonly ox: number;
  readonly oy: number;
}

/** 等比缩放把 320×540 棋盘放进 w×h（居中留边）。 */
export function fitBoard(w: number, h: number, pad = 0): BoardView {
  const scale = Math.max(0.01, Math.min((w - pad * 2) / BUBBLE_BOARD_WIDTH, (h - pad * 2) / BUBBLE_BOARD_HEIGHT));
  return { scale, ox: (w - BUBBLE_BOARD_WIDTH * scale) / 2, oy: (h - BUBBLE_BOARD_HEIGHT * scale) / 2 };
}

export function toBoardPoint(view: BoardView, x: number, y: number): BubbleBoardPoint {
  return { x: (x - view.ox) / view.scale, y: (y - view.oy) / view.scale };
}

// ------------------------------------------------------------------ 泡泡精灵缓存（静态光泽球体预渲染，特殊泡泡的动态部分每帧叠加）

const SHADE_DARK: Record<BubbleKind, string> = {
  crimson: '#7f1d1d',
  amber: '#92400e',
  emerald: '#065f46',
  azure: '#1e3a8a',
  violet: '#4c1d95',
  rose: '#831843',
  bomb: '#030712',
  rainbow: '#7c2d12',
  ice: '#155e75',
};

export class BubbleSprites {
  private static readonly MAX_ENTRIES = 64;
  private readonly cache = new Map<string, HTMLCanvasElement>();

  /** 取半径 radiusPx（设备像素）的球体精灵。 */
  get(kind: BubbleKind, radiusPx: number): HTMLCanvasElement {
    const r = Math.max(4, Math.ceil(radiusPx));
    const key = `${kind}|${r}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (this.cache.size >= BubbleSprites.MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        const old = this.cache.get(oldestKey);
        if (old) {
          old.width = 0;
          old.height = 0;
        }
        this.cache.delete(oldestKey);
      }
    }
    const pad = Math.ceil(r * 0.25);
    const size = (r + pad) * 2;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    if (g) paintSphere(g, kind, size / 2, size / 2, r);
    this.cache.set(key, c);
    return c;
  }

  clear(): void {
    for (const c of this.cache.values()) {
      c.width = 0;
      c.height = 0;
    }
    this.cache.clear();
  }

  /** 精灵外扩留白占半径的比例（绘制时据此放大目标矩形）。 */
  static readonly PAD_RATIO = 1.25;
}

function paintSphere(g: CanvasRenderingContext2D, kind: BubbleKind, cx: number, cy: number, r: number) {
  const meta = BUBBLE_VISUAL_META[kind];
  // 外发光
  const glow = g.createRadialGradient(cx, cy, r * 0.7, cx, cy, r * 1.22);
  glow.addColorStop(0, `${meta.glowHex}55`);
  glow.addColorStop(1, `${meta.glowHex}00`);
  g.fillStyle = glow;
  g.beginPath();
  g.arc(cx, cy, r * 1.22, 0, Math.PI * 2);
  g.fill();
  // 球体主色：高光 → 主色 → 暗部
  const body = g.createRadialGradient(cx - r * 0.38, cy - r * 0.42, r * 0.08, cx, cy, r);
  body.addColorStop(0, meta.highlightHex);
  body.addColorStop(0.42, meta.fillHex);
  body.addColorStop(1, SHADE_DARK[kind]);
  g.fillStyle = body;
  g.beginPath();
  g.arc(cx, cy, r * 0.96, 0, Math.PI * 2);
  g.fill();
  // 底部反光
  const rim = g.createRadialGradient(cx + r * 0.2, cy + r * 0.55, 0, cx + r * 0.2, cy + r * 0.55, r * 0.55);
  rim.addColorStop(0, 'rgba(255,255,255,0.22)');
  rim.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = rim;
  g.beginPath();
  g.arc(cx, cy, r * 0.96, 0, Math.PI * 2);
  g.fill();
  // 镜面高光
  g.fillStyle = 'rgba(255,255,255,0.78)';
  g.beginPath();
  g.ellipse(cx - r * 0.34, cy - r * 0.42, r * 0.3, r * 0.17, -0.6, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = 'rgba(255,255,255,0.9)';
  g.beginPath();
  g.arc(cx - r * 0.12, cy - r * 0.6, r * 0.06, 0, Math.PI * 2);
  g.fill();
  // 冰冻泡泡：六角霜纹（静态部分）
  if (kind === 'ice') {
    g.strokeStyle = 'rgba(236,254,255,0.85)';
    g.lineWidth = Math.max(1, r * 0.07);
    g.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const ex = cx + Math.cos(a) * r * 0.62;
      const ey = cy + Math.sin(a) * r * 0.62;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(ex, ey);
      const bx = cx + Math.cos(a) * r * 0.38;
      const by = cy + Math.sin(a) * r * 0.38;
      for (const s of [-1, 1]) {
        g.moveTo(bx, by);
        g.lineTo(bx + Math.cos(a + s * 0.7) * r * 0.18, by + Math.sin(a + s * 0.7) * r * 0.18);
      }
      g.stroke();
    }
  }
  // 炸弹：引信口
  if (kind === 'bomb') {
    g.fillStyle = '#475569';
    g.fillRect(cx - r * 0.18, cy - r * 1.02, r * 0.36, r * 0.24);
  }
}

/** 在棋盘坐标 (x, y) 画一颗半径 r 的泡泡（ctx 已按棋盘缩放），t 为动画时间（毫秒）。 */
export function drawBubble(ctx: CanvasRenderingContext2D, sprites: BubbleSprites, kind: BubbleKind, x: number, y: number, r: number, pxPerUnit: number, t: number, alpha = 1) {
  const sprite = sprites.get(kind, r * pxPerUnit);
  const half = r * BubbleSprites.PAD_RATIO;
  if (alpha < 1) ctx.globalAlpha = alpha;
  ctx.drawImage(sprite, x - half, y - half, half * 2, half * 2);
  if (kind === 'bomb') drawBombFuse(ctx, x, y, r, t);
  else if (kind === 'rainbow') drawRainbowSheen(ctx, x, y, r, t);
  else if (kind === 'ice') drawIceGlint(ctx, x, y, r, t);
  if (alpha < 1) ctx.globalAlpha = 1;
}

function drawBombFuse(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, t: number) {
  const pulse = 0.5 + 0.5 * Math.sin(t / 110);
  ctx.save();
  ctx.lineWidth = r * 0.16;
  ctx.strokeStyle = `rgba(249,115,22,${0.45 + pulse * 0.5})`;
  ctx.shadowColor = '#fb923c';
  ctx.shadowBlur = r * (0.4 + pulse * 0.6);
  ctx.setLineDash([r * 0.32, r * 0.22]);
  ctx.lineDashOffset = -t / 40;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.72, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  // 引信火花
  ctx.fillStyle = pulse > 0.5 ? '#fde68a' : '#fb923c';
  ctx.beginPath();
  ctx.arc(x + r * 0.08, y - r * 1.08, r * (0.12 + pulse * 0.1), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

const RAINBOW_STOPS = ['#ef4444', '#f59e0b', '#facc15', '#10b981', '#38bdf8', '#8b5cf6', '#ec4899', '#ef4444'];

function drawRainbowSheen(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, t: number) {
  ctx.save();
  const start = (t / 600) % (Math.PI * 2);
  let fill: CanvasGradient;
  if (typeof ctx.createConicGradient === 'function') {
    fill = ctx.createConicGradient(start, x, y);
    RAINBOW_STOPS.forEach((c, i) => fill.addColorStop(i / (RAINBOW_STOPS.length - 1), c));
  } else {
    fill = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
    RAINBOW_STOPS.forEach((c, i) => fill.addColorStop(i / (RAINBOW_STOPS.length - 1), c));
  }
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = r * 0.26;
  ctx.strokeStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.78, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawIceGlint(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, t: number) {
  const k = (Math.sin(t / 260) + 1) / 2;
  ctx.save();
  ctx.strokeStyle = `rgba(207,250,254,${0.25 + k * 0.55})`;
  ctx.lineWidth = r * 0.08;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.98, -0.9 + k, 0.2 + k);
  ctx.stroke();
  ctx.restore();
}

// ------------------------------------------------------------------ 特效引擎（每个玩家盘面一份）

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  gravity: number;
}

interface Ring {
  x: number;
  y: number;
  r0: number;
  r1: number;
  life: number;
  max: number;
  color: string;
  width: number;
}

interface Faller {
  x: number;
  y: number;
  vx: number;
  vy: number;
  kind: BubbleKind;
  spin: number;
}

interface Ghost {
  readonly row: number;
  readonly col: number;
  readonly kind: BubbleKind;
  readonly until: number;
}

interface Flight {
  readonly kind: BubbleKind;
  readonly points: readonly BubbleBoardPoint[];
  readonly cumulative: readonly number[];
  readonly total: number;
  readonly start: number;
  readonly duration: number;
  nextBounce: number;
}

interface FloatText {
  readonly text: string;
  readonly tone: ShotCallout['tone'];
  x: number;
  y: number;
  life: number;
  readonly max: number;
  readonly delay: number;
}

interface Impact {
  readonly at: number;
  readonly fx: BubbleShotFxPayload;
}

/** 飞行速度（棋盘单位 / 毫秒）与飞行时长上下限：时长短于服务端 280ms 发射冷却，连续发射不排队。 */
const FLIGHT_SPEED = 2.2;
const FLIGHT_MIN_MS = 110;
const FLIGHT_MAX_MS = 260;
const GRAVITY = 0.0022;

const TEXT_COLOR: Record<ShotCallout['tone'], string> = {
  combo: '#fde68a',
  drop: '#a7f3d0',
  special: '#f9a8d4',
  attack: '#fca5a5',
  defend: '#bae6fd',
  out: '#e5e7eb',
};

export class BoardFx {
  private readonly sparks: Spark[] = [];
  private readonly rings: Ring[] = [];
  private readonly fallers: Faller[] = [];
  private ghosts: Ghost[] = [];
  private readonly flights: Flight[] = [];
  private readonly texts: FloatText[] = [];
  private impacts: Impact[] = [];
  private readonly hidden = new Map<string, number>();
  private shake = 0;
  /** 顶行下压动画：整盘向上偏移若干棋盘单位后回落。 */
  private slide = 0;
  /** 冰冻命中闪光。 */
  private frostFlash = 0;

  constructor(
    /** 粒子密度（缩略盘面降低）。 */
    private readonly density = 1,
    private readonly sfx: BubbleSfx | null = null,
  ) {}

  get active(): boolean {
    return (
      this.sparks.length + this.rings.length + this.fallers.length + this.flights.length + this.texts.length + this.impacts.length > 0 ||
      this.shake > 0.05 ||
      this.slide > 0.05 ||
      this.frostFlash > 0.01
    );
  }

  /** 一次发射：先播放飞行，命中时（now + 飞行时长）再爆裂、坠落、飘字。发射音由本机按下时即时播放，不在这里等服务端回传。 */
  onShot(fx: BubbleShotFxPayload, now: number): void {
    const pts = fx.trajectoryPoints.length >= 2 ? fx.trajectoryPoints : [{ x: BUBBLE_SHOOTER_X, y: BUBBLE_SHOOTER_Y }, fx.landingPos];
    const cumulative = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      total += Math.hypot(b.x - a.x, b.y - a.y);
      cumulative.push(total);
    }
    // 落点吸附段：轨迹终点到格子中心
    const last = pts[pts.length - 1]!;
    const snap = Math.hypot(fx.landingPos.x - last.x, fx.landingPos.y - last.y);
    const points = snap > 0.5 ? [...pts, fx.landingPos] : pts;
    if (snap > 0.5) {
      total += snap;
      cumulative.push(total);
    }
    const duration = Math.max(FLIGHT_MIN_MS, Math.min(FLIGHT_MAX_MS, total / FLIGHT_SPEED));
    const impactAt = now + duration;
    this.flights.push({ kind: fx.firedBubble, points, cumulative, total, start: now, duration, nextBounce: 1 });
    this.hidden.set(cellKey(fx.landingCell.row, fx.landingCell.col), impactAt);
    const ghosts = [...fx.poppedCells, ...fx.droppedCells].map((c) => ({ row: c.row, col: c.col, kind: c.kind, until: impactAt }));
    this.ghosts = [...this.ghosts.filter((g) => g.until > now), ...ghosts];
    this.impacts.push({ at: impactAt, fx });
  }

  /** 自然压顶 / 攻击行落下：整盘先上提一行再回落，并震动。 */
  onPressure(rows = 1): void {
    this.slide = Math.max(this.slide, BUBBLE_ROW_HEIGHT * Math.min(3, Math.max(1, rows)));
    this.shake = Math.max(this.shake, 3);
  }

  /** 被对手的冰冻泡泡命中。 */
  onFrozen(): void {
    this.frostFlash = 1;
    this.sfx?.ice();
  }

  isHidden(row: number, col: number, now: number): boolean {
    const until = this.hidden.get(cellKey(row, col));
    return until !== undefined && until > now;
  }

  ghostList(now: number): readonly Ghost[] {
    return this.ghosts.filter((g) => g.until > now);
  }

  update(now: number, dt: number): void {
    // 命中结算
    if (this.impacts.length > 0) {
      const due = this.impacts.filter((i) => i.at <= now);
      if (due.length > 0) {
        this.impacts = this.impacts.filter((i) => i.at > now);
        for (const d of due) this.applyImpact(d.fx);
      }
    }
    for (const [k, until] of this.hidden) if (until <= now) this.hidden.delete(k);
    if (this.ghosts.length > 0) this.ghosts = this.ghosts.filter((g) => g.until > now);

    // 飞行中的墙壁反弹音
    for (let i = this.flights.length - 1; i >= 0; i--) {
      const f = this.flights[i]!;
      const travelled = ((now - f.start) / f.duration) * f.total;
      while (f.nextBounce < f.points.length - 1 && travelled >= (f.cumulative[f.nextBounce] ?? Infinity)) {
        const p = f.points[f.nextBounce]!;
        if (p.x <= BUBBLE_RADIUS + 0.5 || p.x >= BUBBLE_BOARD_WIDTH - BUBBLE_RADIUS - 0.5) {
          this.sfx?.bounce();
          this.burst(p.x, p.y, '#e0f2fe', 4, 0.08, 220);
        }
        f.nextBounce += 1;
      }
      // 拖尾火花
      if (travelled < f.total && Math.random() < 0.8 * this.density) {
        const pos = pointAlong(f, travelled);
        this.sparks.push({
          x: pos.x + (Math.random() - 0.5) * 6,
          y: pos.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 0.02,
          vy: (Math.random() - 0.5) * 0.02,
          life: 0,
          max: 260,
          size: 2 + Math.random() * 2.5,
          color: BUBBLE_VISUAL_META[f.kind].glowHex,
          gravity: 0,
        });
      }
      if (now - f.start >= f.duration) this.flights.splice(i, 1);
    }

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i]!;
      s.life += dt;
      s.vy += s.gravity * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      if (s.life >= s.max) this.sparks.splice(i, 1);
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i]!;
      r.life += dt;
      if (r.life >= r.max) this.rings.splice(i, 1);
    }
    for (let i = this.fallers.length - 1; i >= 0; i--) {
      const f = this.fallers[i]!;
      f.vy += GRAVITY * dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.spin += dt * 0.01;
      if (f.y > BUBBLE_BOARD_HEIGHT - 6) {
        this.burst(f.x, BUBBLE_BOARD_HEIGHT - 8, BUBBLE_VISUAL_META[f.kind].glowHex, 6, 0.22, 420, -1);
        this.fallers.splice(i, 1);
      }
    }
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i]!;
      t.life += dt;
      if (t.life > t.delay) t.y -= dt * 0.03;
      if (t.life >= t.max + t.delay) this.texts.splice(i, 1);
    }
    this.shake *= Math.exp(-dt / 90);
    this.slide *= Math.exp(-dt / 110);
    this.frostFlash *= Math.exp(-dt / 260);
  }

  private applyImpact(fx: BubbleShotFxPayload): void {
    const landing = fx.landingPos;
    this.rings.push({ x: landing.x, y: landing.y, r0: BUBBLE_RADIUS * 0.6, r1: BUBBLE_RADIUS * 1.6, life: 0, max: 260, color: BUBBLE_VISUAL_META[fx.firedBubble].glowHex, width: 2.5 });
    for (const c of fx.poppedCells) this.popCell(c, fx.specialTriggered === 'rainbow');
    for (const c of fx.droppedCells) {
      const p = gridToBoardPos(c);
      this.fallers.push({ x: p.x, y: p.y, vx: (Math.random() - 0.5) * 0.12, vy: -0.08 - Math.random() * 0.12, kind: c.kind, spin: Math.random() * 6 });
    }
    if (fx.specialTriggered === 'bomb') {
      this.rings.push({ x: landing.x, y: landing.y, r0: BUBBLE_RADIUS, r1: BUBBLE_RADIUS * 6, life: 0, max: 520, color: '#fb923c', width: 6 });
      this.rings.push({ x: landing.x, y: landing.y, r0: BUBBLE_RADIUS * 0.5, r1: BUBBLE_RADIUS * 4, life: 0, max: 380, color: '#fde68a', width: 3 });
      this.burst(landing.x, landing.y, '#fb923c', 36, 0.35, 700);
      this.shake = Math.max(this.shake, 10);
      this.sfx?.bomb();
    } else if (fx.specialTriggered === 'ice') {
      this.rings.push({ x: landing.x, y: landing.y, r0: BUBBLE_RADIUS * 0.6, r1: BUBBLE_RADIUS * 3.4, life: 0, max: 480, color: '#a5f3fc', width: 4 });
      this.burst(landing.x, landing.y, '#cffafe', 24, 0.2, 640);
      this.sfx?.ice();
    } else if (fx.specialTriggered === 'rainbow') {
      this.rings.push({ x: landing.x, y: landing.y, r0: BUBBLE_RADIUS * 0.6, r1: BUBBLE_RADIUS * 3, life: 0, max: 460, color: '#f472b6', width: 4 });
    }
    if (fx.poppedCells.length > 0 && fx.specialTriggered !== 'bomb' && fx.specialTriggered !== 'ice') this.sfx?.match(fx.combo, fx.poppedCells.length);
    if (fx.droppedCells.length > 0) {
      this.sfx?.drop(fx.droppedCells.length);
      if (fx.droppedCells.length >= 8) this.shake = Math.max(this.shake, 6);
    }
    if (fx.garbageDroppedSelf > 0) {
      this.onPressure(fx.garbageDroppedSelf);
      this.sfx?.alarm();
    }
    shotCallouts(fx).forEach((c, i) => {
      this.texts.push({ text: c.text, tone: c.tone, x: BUBBLE_BOARD_WIDTH / 2, y: Math.min(330, landing.y + 24) - i * 30, life: 0, max: 900, delay: i * 90 });
    });
  }

  private popCell(c: BubbleCellEvent, rainbow: boolean) {
    const p = gridToBoardPos(c);
    const color = BUBBLE_VISUAL_META[c.kind].glowHex;
    const n = Math.round(10 * this.density);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = 0.06 + Math.random() * 0.16;
      this.sparks.push({
        x: p.x,
        y: p.y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 0.04,
        life: 0,
        max: 420 + Math.random() * 300,
        size: 2 + Math.random() * 3,
        color: rainbow ? RAINBOW_STOPS[Math.floor(Math.random() * 7)]! : color,
        gravity: 0.0004,
      });
    }
    this.rings.push({ x: p.x, y: p.y, r0: BUBBLE_RADIUS * 0.4, r1: BUBBLE_RADIUS * 1.3, life: 0, max: 300, color, width: 2 });
  }

  private burst(x: number, y: number, color: string, count: number, speed: number, life: number, dirY = 0) {
    const n = Math.max(1, Math.round(count * this.density));
    for (let i = 0; i < n; i++) {
      const a = dirY < 0 ? -Math.PI * (0.1 + Math.random() * 0.8) : Math.random() * Math.PI * 2;
      const v = speed * (0.4 + Math.random() * 0.8);
      this.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: life * (0.6 + Math.random() * 0.6), size: 1.6 + Math.random() * 2.6, color, gravity: 0.0006 });
    }
  }

  // ---------------------------------------------------------------- 绘制（ctx 已变换到棋盘坐标）

  offset(now: number): { dx: number; dy: number } {
    const s = this.shake;
    return { dx: s > 0.05 ? Math.sin(now / 17) * s : 0, dy: (s > 0.05 ? Math.cos(now / 23) * s * 0.6 : 0) - this.slide };
  }

  drawFlights(ctx: CanvasRenderingContext2D, sprites: BubbleSprites, pxPerUnit: number, now: number) {
    for (const f of this.flights) {
      const travelled = Math.min(f.total, ((now - f.start) / f.duration) * f.total);
      const head = pointAlong(f, travelled);
      // 发光拖尾
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let k = 1; k <= 5; k++) {
        const p = pointAlong(f, Math.max(0, travelled - k * 9));
        ctx.globalAlpha = 0.32 - k * 0.05;
        ctx.fillStyle = BUBBLE_VISUAL_META[f.kind].glowHex;
        ctx.beginPath();
        ctx.arc(p.x, p.y, BUBBLE_RADIUS * (1 - k * 0.12), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      drawBubble(ctx, sprites, f.kind, head.x, head.y, BUBBLE_RADIUS, pxPerUnit, now);
    }
  }

  drawGhosts(ctx: CanvasRenderingContext2D, sprites: BubbleSprites, pxPerUnit: number, now: number) {
    for (const g of this.ghosts) {
      if (g.until <= now) continue;
      const p = gridToBoardPos(g);
      drawBubble(ctx, sprites, g.kind, p.x, p.y, BUBBLE_RADIUS, pxPerUnit, now);
    }
  }

  drawParticles(ctx: CanvasRenderingContext2D, sprites: BubbleSprites, pxPerUnit: number, now: number) {
    for (const f of this.fallers) {
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(f.spin);
      drawBubble(ctx, sprites, f.kind, 0, 0, BUBBLE_RADIUS * 0.92, pxPerUnit, now);
      ctx.restore();
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const r of this.rings) {
      const k = r.life / r.max;
      ctx.globalAlpha = Math.max(0, 1 - k) * 0.9;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width * (1 - k * 0.6);
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * easeOut(k), 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const s of this.sparks) {
      const k = s.life / s.max;
      ctx.globalAlpha = Math.max(0, 1 - k);
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size * (1 - k * 0.5), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawTexts(ctx: CanvasRenderingContext2D, fontSize: number) {
    if (this.texts.length === 0) return;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${fontSize}px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`;
    for (const t of this.texts) {
      if (t.life < t.delay) continue;
      const k = (t.life - t.delay) / t.max;
      const pop = k < 0.15 ? 0.6 + (k / 0.15) * 0.55 : k < 0.25 ? 1.15 - ((k - 0.15) / 0.1) * 0.15 : 1;
      ctx.globalAlpha = k > 0.7 ? Math.max(0, 1 - (k - 0.7) / 0.3) : 1;
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.scale(pop, pop);
      ctx.lineWidth = fontSize * 0.22;
      ctx.strokeStyle = 'rgba(10,12,20,0.85)';
      ctx.strokeText(t.text, 0, 0);
      ctx.fillStyle = TEXT_COLOR[t.tone];
      ctx.shadowColor = TEXT_COLOR[t.tone];
      ctx.shadowBlur = fontSize * 0.5;
      ctx.fillText(t.text, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  drawFrostFlash(ctx: CanvasRenderingContext2D) {
    if (this.frostFlash < 0.02) return;
    ctx.save();
    ctx.globalAlpha = this.frostFlash * 0.45;
    ctx.fillStyle = '#a5f3fc';
    ctx.fillRect(0, 0, BUBBLE_BOARD_WIDTH, BUBBLE_BOARD_HEIGHT);
    ctx.restore();
  }
}

function cellKey(row: number, col: number): string {
  return `${row},${col}`;
}

function easeOut(k: number): number {
  return 1 - Math.pow(1 - Math.min(1, Math.max(0, k)), 3);
}

function pointAlong(f: Pick<Flight, 'points' | 'cumulative'>, d: number): BubbleBoardPoint {
  const pts = f.points;
  for (let i = 1; i < pts.length; i++) {
    const c0 = f.cumulative[i - 1] ?? 0;
    const c1 = f.cumulative[i] ?? 0;
    if (d <= c1 || i === pts.length - 1) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const seg = c1 - c0;
      const k = seg > 0 ? Math.min(1, Math.max(0, (d - c0) / seg)) : 1;
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    }
  }
  return pts[pts.length - 1] ?? { x: BUBBLE_SHOOTER_X, y: BUBBLE_SHOOTER_Y };
}

// ------------------------------------------------------------------ 整盘绘制

export interface BoardScene {
  readonly grid: ReadonlyBubbleGrid;
  readonly fx: BoardFx;
  /** 当前显示的瞄准角；null 表示不画发射器（例如已出局）。 */
  readonly aim: number | null;
  readonly trajectory: BubbleTrajectoryResult | null;
  readonly current: BubbleKind | null;
  readonly next: BubbleKind | null;
  readonly alive: boolean;
  /** 冰冻剩余比例 0..1（0 = 未冰冻）。 */
  readonly frozenRatio: number;
  /** 发射就绪进度 0..1（1 = 可发射）。 */
  readonly readyRatio: number;
  readonly pendingGarbage: number;
  readonly pendingCountdown: number;
  readonly danger: number;
  /** 缩略盘面：省略发射器细节与飘字。 */
  readonly mini: boolean;
}

/** 在 surface 尺寸的画布上画出整块盘面（含背景、泡泡、瞄准、特效与状态遮罩）。 */
export function renderBoard(ctx: CanvasRenderingContext2D, surface: CanvasSurface, view: BoardView, sprites: BubbleSprites, scene: BoardScene, now: number) {
  const { dpr } = surface;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, surface.w * dpr, surface.h * dpr);
  const pxPerUnit = view.scale * dpr;
  const off = scene.fx.offset(now);
  ctx.setTransform(pxPerUnit, 0, 0, pxPerUnit, (view.ox + off.dx * view.scale) * dpr, (view.oy + off.dy * view.scale) * dpr);

  drawBackdrop(ctx, scene, now);

  // 泡泡
  const grid = scene.grid;
  for (let row = 0; row < Math.min(grid.length, BUBBLE_GRID_ROWS); row++) {
    const r = grid[row];
    if (!r) continue;
    for (let col = 0; col < r.length; col++) {
      const kind = r[col];
      if (!kind || scene.fx.isHidden(row, col, now)) continue;
      const p = gridToBoardPos({ row, col });
      drawBubble(ctx, sprites, kind, p.x, p.y, BUBBLE_RADIUS, pxPerUnit, now);
    }
  }
  scene.fx.drawGhosts(ctx, sprites, pxPerUnit, now);

  if (scene.alive && scene.aim !== null && scene.trajectory) drawAimGuide(ctx, sprites, scene, pxPerUnit, now);
  scene.fx.drawFlights(ctx, sprites, pxPerUnit, now);
  if (scene.alive && scene.aim !== null) drawShooter(ctx, sprites, scene, pxPerUnit, now);
  scene.fx.drawParticles(ctx, sprites, pxPerUnit, now);
  if (scene.pendingGarbage > 0) drawGarbageWarning(ctx, scene, now);
  if (scene.frozenRatio > 0) drawFrostFrame(ctx, scene.frozenRatio, now);
  scene.fx.drawFrostFlash(ctx);
  if (!scene.mini) scene.fx.drawTexts(ctx, 24);
  if (!scene.alive) drawKnockedOut(ctx, scene.mini);
}

function drawBackdrop(ctx: CanvasRenderingContext2D, scene: BoardScene, now: number) {
  const W = BUBBLE_BOARD_WIDTH;
  const H = BUBBLE_BOARD_HEIGHT;
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#141a33');
  bg.addColorStop(0.55, '#0d1226');
  bg.addColorStop(1, '#0a0d1c');
  ctx.fillStyle = bg;
  roundRect(ctx, 0, 0, W, H, 14);
  ctx.fill();
  // 星轨：固定伪随机星点
  ctx.fillStyle = 'rgba(223,228,255,0.35)';
  for (let i = 0; i < (scene.mini ? 14 : 40); i++) {
    const x = frac(Math.sin(i * 12.9898) * 43758.5453) * W;
    const y = frac(Math.sin(i * 78.233) * 12345.678) * H;
    const tw = 0.5 + 0.5 * Math.sin(now / 700 + i);
    ctx.globalAlpha = 0.15 + tw * 0.35;
    ctx.fillRect(x, y, 1.4, 1.4);
  }
  ctx.globalAlpha = 1;
  // 左右墙光带
  for (const x of [1.5, W - 1.5]) {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(129,140,248,0.75)');
    g.addColorStop(1, 'rgba(56,189,248,0.25)');
    ctx.strokeStyle = g;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x, 8);
    ctx.lineTo(x, H - 8);
    ctx.stroke();
  }
  // 天花板
  const ceil = ctx.createLinearGradient(0, 0, 0, 10);
  ceil.addColorStop(0, 'rgba(208,173,102,0.75)');
  ceil.addColorStop(1, 'rgba(208,173,102,0)');
  ctx.fillStyle = ceil;
  ctx.fillRect(6, 0, W - 12, 10);
  // 危险底线：越接近越亮
  const pulse = 0.5 + 0.5 * Math.sin(now / 160);
  const k = Math.max(0, (scene.danger - 0.55) / 0.45);
  ctx.save();
  ctx.setLineDash([8, 6]);
  ctx.lineDashOffset = -now / 50;
  ctx.strokeStyle = `rgba(248,113,113,${0.3 + k * (0.4 + pulse * 0.3)})`;
  ctx.lineWidth = 1.6 + k * 1.6;
  if (k > 0) {
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 10 * k;
  }
  ctx.beginPath();
  ctx.moveTo(4, BUBBLE_DANGER_LINE_Y);
  ctx.lineTo(W - 4, BUBBLE_DANGER_LINE_Y);
  ctx.stroke();
  ctx.restore();
  if (k > 0) {
    const warn = ctx.createLinearGradient(0, BUBBLE_DANGER_LINE_Y, 0, H);
    warn.addColorStop(0, `rgba(239,68,68,${0.12 * k + pulse * 0.06 * k})`);
    warn.addColorStop(1, 'rgba(239,68,68,0)');
    ctx.fillStyle = warn;
    ctx.fillRect(0, BUBBLE_DANGER_LINE_Y, W, H - BUBBLE_DANGER_LINE_Y);
  }
}

function drawAimGuide(ctx: CanvasRenderingContext2D, sprites: BubbleSprites, scene: BoardScene, pxPerUnit: number, now: number) {
  const tr = scene.trajectory!;
  const pts = tr.points;
  if (pts.length < 2) return;
  const segs = scene.mini ? Math.min(pts.length, 3) : pts.length;
  ctx.save();
  // 虚线主轨迹
  ctx.setLineDash(scene.mini ? [4, 5] : [7, 7]);
  ctx.lineDashOffset = -now / 22;
  ctx.lineWidth = scene.mini ? 2 : 2.2;
  ctx.strokeStyle = 'rgba(224,242,254,0.7)';
  ctx.shadowColor = '#7dd3fc';
  ctx.shadowBlur = scene.mini ? 0 : 6;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < segs; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
  ctx.stroke();
  ctx.setLineDash([]);
  if (!scene.mini) {
    // 流动光点
    const cumulative = [0];
    for (let i = 1; i < pts.length; i++) cumulative.push(cumulative[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y));
    const total = cumulative[cumulative.length - 1]!;
    const phase = (now / 9) % 34;
    ctx.fillStyle = '#e0f2fe';
    for (let d = phase; d < total; d += 34) {
      const p = pointAlong({ points: pts, cumulative }, d);
      ctx.globalAlpha = 0.85 * (1 - d / (total + 40));
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // 反弹点闪光
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i]!;
      const k = 0.5 + 0.5 * Math.sin(now / 120 + i);
      ctx.fillStyle = `rgba(186,230,253,${0.4 + k * 0.5})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.5 + k * 2, 0, Math.PI * 2);
      ctx.fill();
    }
    // 落点六边形预吸附虚影
    const lp = tr.landingPos;
    const overflow = tr.landingCell.row >= BUBBLE_GRID_ROWS;
    if (scene.current) drawBubble(ctx, sprites, scene.current, lp.x, lp.y, BUBBLE_RADIUS, pxPerUnit, now, 0.32);
    ctx.strokeStyle = overflow ? 'rgba(248,113,113,0.95)' : 'rgba(224,242,254,0.85)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    ctx.lineDashOffset = -now / 40;
    hexPath(ctx, lp.x, lp.y, BUBBLE_RADIUS * 1.08);
    ctx.stroke();
  }
  ctx.restore();
}

function drawShooter(ctx: CanvasRenderingContext2D, sprites: BubbleSprites, scene: BoardScene, pxPerUnit: number, now: number) {
  const x = BUBBLE_SHOOTER_X;
  const y = BUBBLE_SHOOTER_Y;
  const dir = aimAngleToDirection(scene.aim ?? 0);
  ctx.save();
  // 底座星盘
  const base = ctx.createRadialGradient(x, y + 8, 4, x, y + 8, 46);
  base.addColorStop(0, 'rgba(208,173,102,0.35)');
  base.addColorStop(1, 'rgba(208,173,102,0)');
  ctx.fillStyle = base;
  ctx.beginPath();
  ctx.arc(x, y + 8, 46, Math.PI, Math.PI * 2);
  ctx.fill();
  if (!scene.mini) {
    ctx.strokeStyle = 'rgba(208,173,102,0.55)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x, y, 34, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
  }
  // 炮管指针
  ctx.strokeStyle = '#f6f4ef';
  ctx.lineWidth = scene.mini ? 3 : 4;
  ctx.lineCap = 'round';
  ctx.shadowColor = '#d0ad66';
  ctx.shadowBlur = scene.mini ? 0 : 8;
  ctx.beginPath();
  ctx.moveTo(x + dir.dx * 24, y + dir.dy * 24);
  ctx.lineTo(x + dir.dx * 40, y + dir.dy * 40);
  ctx.stroke();
  ctx.restore();

  // 发射就绪环
  if (!scene.mini && scene.readyRatio < 1) {
    ctx.save();
    ctx.strokeStyle = 'rgba(253,230,138,0.85)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, BUBBLE_RADIUS + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * scene.readyRatio);
    ctx.stroke();
    ctx.restore();
  }
  if (scene.current) drawBubble(ctx, sprites, scene.current, x, y, BUBBLE_RADIUS, pxPerUnit, now);
  if (scene.next && !scene.mini) {
    const nx = 46;
    const ny = 512;
    ctx.save();
    ctx.fillStyle = 'rgba(12,14,18,0.6)';
    ctx.strokeStyle = 'rgba(207,202,192,0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(nx, ny, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    drawBubble(ctx, sprites, scene.next, nx, ny, 14, pxPerUnit, now);
    ctx.save();
    ctx.font = '600 10px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = 'rgba(207,202,192,0.75)';
    ctx.textAlign = 'center';
    ctx.fillText('备用', nx, ny - 25);
    ctx.restore();
  }
}

function drawGarbageWarning(ctx: CanvasRenderingContext2D, scene: BoardScene, now: number) {
  const rows = Math.min(4, scene.pendingGarbage);
  const pulse = 0.5 + 0.5 * Math.sin(now / 120);
  ctx.save();
  for (let i = 0; i < rows; i++) {
    const y = 4 + i * 9;
    ctx.fillStyle = `rgba(239,68,68,${0.25 + pulse * 0.35 - i * 0.04})`;
    roundRect(ctx, 8, y, BUBBLE_BOARD_WIDTH - 16, 6, 3);
    ctx.fill();
  }
  if (!scene.mini) {
    const y = 4 + rows * 9 + 12;
    ctx.font = '800 13px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fecaca';
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 8;
    ctx.fillText(`${scene.pendingGarbage} 行攻击来袭`, BUBBLE_BOARD_WIDTH / 2, y);
    // 倒计时点数：再发射几次就落下
    const dots = Math.max(0, scene.pendingCountdown);
    for (let i = 0; i < dots; i++) {
      ctx.beginPath();
      ctx.arc(BUBBLE_BOARD_WIDTH / 2 - ((dots - 1) * 12) / 2 + i * 12, y + 15, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#fca5a5';
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawFrostFrame(ctx: CanvasRenderingContext2D, ratio: number, now: number) {
  const W = BUBBLE_BOARD_WIDTH;
  const H = BUBBLE_BOARD_HEIGHT;
  ctx.save();
  const k = 0.6 + 0.4 * Math.sin(now / 300);
  const edge = 26;
  const grads: [number, number, number, number, number, number, number, number][] = [
    [0, 0, 0, edge, 0, 0, W, edge],
    [0, H, 0, H - edge, 0, H - edge, W, edge],
    [0, 0, edge, 0, 0, 0, edge, H],
    [W, 0, W - edge, 0, W - edge, 0, edge, H],
  ];
  for (const [x0, y0, x1, y1, rx, ry, rw, rh] of grads) {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, `rgba(165,243,252,${0.55 * k})`);
    g.addColorStop(1, 'rgba(165,243,252,0)');
    ctx.fillStyle = g;
    ctx.fillRect(rx, ry, rw, rh);
  }
  // 角落冰晶
  ctx.strokeStyle = 'rgba(236,254,255,0.8)';
  ctx.lineWidth = 1.4;
  for (const [cx, cy] of [
    [14, 14],
    [W - 14, 14],
    [14, H - 14],
    [W - 14, H - 14],
  ] as const) {
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * 9, cy + Math.sin(a) * 9);
      ctx.stroke();
    }
  }
  // 发射口冰冻倒计时环
  ctx.strokeStyle = '#67e8f9';
  ctx.lineWidth = 3.5;
  ctx.shadowColor = '#22d3ee';
  ctx.shadowBlur = 8;
  ctx.beginPath();
  ctx.arc(BUBBLE_SHOOTER_X, BUBBLE_SHOOTER_Y, BUBBLE_RADIUS + 11, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
  ctx.stroke();
  ctx.restore();
}

function drawKnockedOut(ctx: CanvasRenderingContext2D, mini: boolean) {
  ctx.save();
  ctx.fillStyle = 'rgba(12,14,18,0.62)';
  roundRect(ctx, 0, 0, BUBBLE_BOARD_WIDTH, BUBBLE_BOARD_HEIGHT, 14);
  ctx.fill();
  ctx.font = `900 ${mini ? 64 : 40}px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e5e7eb';
  ctx.fillText('出局', BUBBLE_BOARD_WIDTH / 2, BUBBLE_BOARD_HEIGHT / 2);
  ctx.restore();
}

function hexPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function frac(v: number): number {
  return v - Math.floor(v);
}
