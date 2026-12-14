// 大屏扫雷 Canvas 渲染：按视口裁剪逐格绘制（石墨凸起格、占领者色调翻开格、发光数字、金边旗帜、地雷），
// 叠加特效（翻格涟漪、插旗落定、爆炸冲击波与碎屑、误标抖动、屏震）、他人光标与长按进度环。
// 格子图元按「设备像素格宽」预渲染缓存，缩放变化时整体重建；空闲帧由调用方按 needsFrame() 跳过。
import type { MegaMinesweeperCellView } from '@online/shared';
import type { CanvasSurface } from '../../lib/canvas-surface';
import { initialOf, tintOf } from '../../lib/player-colors';
import { cellPx, type Camera, type CursorMark, type MinesweeperFx } from './view-model';

const NUMBER_COLORS = ['', '#60a5fa', '#34d399', '#f87171', '#a78bfa', '#fb923c', '#22d3ee', '#f472b6', '#e5e7eb'] as const;
const GOLD = '#d0ad66';
const BOARD_BG = '#11161d';

// ------------------------------------------------------------------ 图元缓存

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return [c, c.getContext('2d')];
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

class CellSprites {
  private px = 0;
  private hidden: HTMLCanvasElement | null = null;
  private mine: HTMLCanvasElement | null = null;
  private numbers: (HTMLCanvasElement | null)[] = [];
  /** 按身份色缓存的旗帜图元。 */
  private readonly flags = new Map<string, HTMLCanvasElement>();

  /** 设备像素格宽变化时重建全部图元。 */
  ensure(px: number) {
    const size = Math.max(4, Math.round(px));
    if (size === this.px) return;
    this.px = size;
    this.hidden = this.buildHidden(size);
    this.mine = this.buildMine(size);
    this.numbers = NUMBER_COLORS.map((color, n) => (n === 0 ? null : this.buildNumber(size, n, color)));
    this.flags.clear();
  }

  get size() {
    return this.px;
  }
  hiddenTile() {
    return this.hidden;
  }
  mineGlyph() {
    return this.mine;
  }
  numberGlyph(n: number) {
    return this.numbers[n] ?? null;
  }
  flagGlyph(colorIndex: number) {
    const color = tintOf(colorIndex).color;
    let c = this.flags.get(color);
    if (!c) {
      c = this.buildFlag(this.px, color);
      this.flags.set(color, c);
    }
    return c;
  }

  private buildHidden(s: number) {
    const [c, g] = makeCanvas(s);
    if (!g) return c;
    const inset = Math.max(0.5, s * 0.05);
    const r = s * 0.16;
    const grad = g.createLinearGradient(0, 0, 0, s);
    grad.addColorStop(0, '#454c57');
    grad.addColorStop(0.55, '#323841');
    grad.addColorStop(1, '#262a31');
    roundRectPath(g, inset, inset, s - inset * 2, s - inset * 2, r);
    g.fillStyle = grad;
    g.fill();
    if (s >= 10) {
      g.lineWidth = Math.max(1, s * 0.045);
      g.strokeStyle = 'rgba(255,255,255,0.13)';
      g.beginPath();
      g.moveTo(inset + r, inset + g.lineWidth / 2);
      g.lineTo(s - inset - r, inset + g.lineWidth / 2);
      g.stroke();
      g.strokeStyle = 'rgba(0,0,0,0.38)';
      g.beginPath();
      g.moveTo(inset + r, s - inset - g.lineWidth / 2);
      g.lineTo(s - inset - r, s - inset - g.lineWidth / 2);
      g.stroke();
    }
    return c;
  }

  private buildNumber(s: number, n: number, color: string) {
    const [c, g] = makeCanvas(s);
    if (!g) return c;
    g.font = `800 ${Math.round(s * 0.62)}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowColor = color;
    g.shadowBlur = s * 0.18;
    g.fillStyle = color;
    g.fillText(String(n), s / 2, s / 2 + s * 0.04);
    g.shadowBlur = 0;
    g.fillText(String(n), s / 2, s / 2 + s * 0.04);
    return c;
  }

  private buildMine(s: number) {
    const [c, g] = makeCanvas(s);
    if (!g) return c;
    const cx = s / 2;
    const cy = s / 2;
    const r = s * 0.22;
    g.strokeStyle = '#0b0d10';
    g.lineCap = 'round';
    g.lineWidth = Math.max(1, s * 0.075);
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r * 0.6, cy + Math.sin(a) * r * 0.6);
      g.lineTo(cx + Math.cos(a) * r * 1.55, cy + Math.sin(a) * r * 1.55);
      g.stroke();
    }
    const body = g.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.1, cx, cy, r);
    body.addColorStop(0, '#5b6470');
    body.addColorStop(1, '#0d0f13');
    g.fillStyle = body;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.beginPath();
    g.arc(cx - r * 0.38, cy - r * 0.38, r * 0.22, 0, Math.PI * 2);
    g.fill();
    return c;
  }

  private buildFlag(s: number, color: string) {
    const [c, g] = makeCanvas(s);
    if (!g) return c;
    const poleX = s * 0.38;
    const top = s * 0.2;
    const bottom = s * 0.76;
    // 底座
    g.fillStyle = '#1b1e24';
    roundRectPath(g, s * 0.24, bottom - s * 0.02, s * 0.42, s * 0.09, s * 0.04);
    g.fill();
    // 旗杆
    g.strokeStyle = '#efe6d2';
    g.lineCap = 'round';
    g.lineWidth = Math.max(1, s * 0.06);
    g.beginPath();
    g.moveTo(poleX, top);
    g.lineTo(poleX, bottom);
    g.stroke();
    // 旗面：身份色 + 金边
    g.beginPath();
    g.moveTo(poleX + s * 0.02, top);
    g.lineTo(s * 0.78, top + s * 0.17);
    g.lineTo(poleX + s * 0.02, top + s * 0.34);
    g.closePath();
    g.fillStyle = color;
    g.shadowColor = color;
    g.shadowBlur = s * 0.12;
    g.fill();
    g.shadowBlur = 0;
    g.lineJoin = 'round';
    g.lineWidth = Math.max(1, s * 0.05);
    g.strokeStyle = GOLD;
    g.stroke();
    return c;
  }
}

// ------------------------------------------------------------------ 特效

interface Ring {
  x: number;
  y: number;
  start: number;
  dur: number;
  from: number;
  to: number;
  color: string;
  width: number;
}
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  color: string;
  size: number;
}
interface FloatText {
  x: number;
  y: number;
  text: string;
  color: string;
  start: number;
  dur: number;
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

const REVEAL_FLASH_MS = 320;
const REVEAL_STAGGER_MS = 7;
const REVEAL_STAGGER_CAP_MS = 320;
const FLAG_DROP_MS = 240;
const WRONG_FLAG_MS = 520;
const EXPLOSION_FLASH_MS = 260;

export class BoardEffects {
  private readonly revealAt = new Map<number, number>();
  private readonly flagAt = new Map<number, number>();
  private readonly wrongAt = new Map<number, number>();
  private readonly explodedAt = new Map<number, number>();
  private readonly denyAt = new Map<number, number>();
  private rings: Ring[] = [];
  private particles: Particle[] = [];
  private texts: FloatText[] = [];
  private shakeMag = 0;
  private shakeUntil = 0;

  constructor(private readonly myPlayerId: () => string) {}

  get active(): boolean {
    return (
      this.revealAt.size > 0 ||
      this.flagAt.size > 0 ||
      this.wrongAt.size > 0 ||
      this.explodedAt.size > 0 ||
      this.denyAt.size > 0 ||
      this.rings.length > 0 ||
      this.particles.length > 0 ||
      this.texts.length > 0 ||
      this.shakeMag > 0
    );
  }

  clear() {
    this.revealAt.clear();
    this.flagAt.clear();
    this.wrongAt.clear();
    this.explodedAt.clear();
    this.denyAt.clear();
    this.rings = [];
    this.particles = [];
    this.texts = [];
    this.shakeMag = 0;
  }

  push(fx: MinesweeperFx, cols: number, now: number) {
    const at = (idx: number) => ({ x: (idx % cols) + 0.5, y: Math.floor(idx / cols) + 0.5 });
    const color = tintOf(fx.colorIndex).color;
    const mine = fx.playerId === this.myPlayerId();
    const pts = (n: number) => (n > 0 ? `+${n}` : String(n));
    switch (fx.type) {
      case 'reveal': {
        const first = fx.cells[0];
        fx.cells.forEach((idx, i) => this.revealAt.set(idx, now + Math.min(REVEAL_STAGGER_CAP_MS, i * REVEAL_STAGGER_MS)));
        if (first !== undefined) {
          const p = at(first);
          if (fx.chord) this.rings.push({ ...p, start: now, dur: 360, from: 0.4, to: 1.9, color, width: 2 });
          if (fx.points !== 0) this.texts.push({ x: p.x, y: p.y, text: pts(fx.points), color, start: now, dur: 820 });
        }
        return;
      }
      case 'flag': {
        const p = at(fx.idx);
        this.flagAt.set(fx.idx, now);
        this.rings.push({ ...p, start: now + 60, dur: 420, from: 0.35, to: 1.25, color: GOLD, width: 2.5 });
        this.texts.push({ x: p.x, y: p.y, text: pts(fx.points), color: GOLD, start: now, dur: 900 });
        return;
      }
      case 'explosion': {
        const p = at(fx.idx);
        this.explodedAt.set(fx.idx, now);
        this.rings.push({ ...p, start: now, dur: 620, from: 0.3, to: 3.6, color: '#ff5a3c', width: 4 });
        this.rings.push({ ...p, start: now + 80, dur: 820, from: 0.3, to: 5.2, color: '#ffb347', width: 2.5 });
        this.rings.push({ ...p, start: now + 170, dur: 980, from: 0.3, to: 6.8, color: 'rgba(255,90,60,0.6)', width: 1.5 });
        const debris = ['#ff5a3c', '#ffb347', '#ffd166', '#7a1f12', '#2b2f36'];
        for (let i = 0; i < 30; i++) {
          const a = Math.random() * Math.PI * 2;
          const sp = 0.003 + Math.random() * 0.01;
          const max = 650 + Math.random() * 500;
          this.particles.push({ x: p.x, y: p.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 0.003, life: max, max, color: debris[i % debris.length]!, size: 0.07 + Math.random() * 0.1 });
        }
        this.texts.push({ x: p.x, y: p.y - 0.2, text: pts(fx.points), color: '#ff6b57', start: now, dur: 1100 });
        this.shake(mine ? 10 : 3.5, now + (mine ? 480 : 260));
        return;
      }
      case 'wrong_flag': {
        const p = at(fx.idx);
        this.wrongAt.set(fx.idx, now);
        this.rings.push({ ...p, start: now, dur: 360, from: 0.3, to: 1.1, color: '#f87171', width: 2 });
        this.texts.push({ x: p.x, y: p.y, text: pts(fx.points), color: '#f87171', start: now, dur: 900 });
        if (mine) this.shake(3, now + 200);
        return;
      }
    }
  }

  /** 本地前置判断不满足（例如数字周围旗数不够）时，给 3×3 一个短促的提示闪烁。 */
  deny(indices: readonly number[], now: number) {
    for (const idx of indices) this.denyAt.set(idx, now);
  }

  private shake(mag: number, until: number) {
    if (mag >= this.shakeMag) {
      this.shakeMag = mag;
      this.shakeUntil = until;
    }
  }

  update(now: number, dt: number) {
    for (const [idx, t] of this.revealAt) if (now - t > REVEAL_FLASH_MS) this.revealAt.delete(idx);
    for (const [idx, t] of this.flagAt) if (now - t > FLAG_DROP_MS) this.flagAt.delete(idx);
    for (const [idx, t] of this.wrongAt) if (now - t > WRONG_FLAG_MS) this.wrongAt.delete(idx);
    for (const [idx, t] of this.explodedAt) if (now - t > EXPLOSION_FLASH_MS * 3) this.explodedAt.delete(idx);
    for (const [idx, t] of this.denyAt) if (now - t > 380) this.denyAt.delete(idx);
    this.rings = this.rings.filter((r) => now - r.start < r.dur);
    this.texts = this.texts.filter((t) => now - t.start < t.dur);
    const alive: Particle[] = [];
    for (const p of this.particles) {
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy += 0.000012 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.985;
      alive.push(p);
    }
    this.particles = alive;
    if (now >= this.shakeUntil) this.shakeMag = 0;
  }

  shakeOffset(now: number): { x: number; y: number } {
    if (this.shakeMag <= 0) return { x: 0, y: 0 };
    const k = Math.max(0, Math.min(1, (this.shakeUntil - now) / 400));
    const m = this.shakeMag * k;
    return { x: Math.sin(now * 0.09) * m, y: Math.cos(now * 0.113) * m * 0.7 };
  }

  revealProgress(idx: number, now: number): number | null {
    const t = this.revealAt.get(idx);
    if (t === undefined) return null;
    return Math.max(0, Math.min(1, (now - t) / REVEAL_FLASH_MS));
  }
  revealPending(idx: number, now: number): boolean {
    const t = this.revealAt.get(idx);
    return t !== undefined && now < t;
  }
  flagProgress(idx: number, now: number): number | null {
    const t = this.flagAt.get(idx);
    return t === undefined ? null : Math.min(1, (now - t) / FLAG_DROP_MS);
  }
  wrongProgress(idx: number, now: number): number | null {
    const t = this.wrongAt.get(idx);
    return t === undefined ? null : Math.min(1, (now - t) / WRONG_FLAG_MS);
  }
  explosionProgress(idx: number, now: number): number | null {
    const t = this.explodedAt.get(idx);
    return t === undefined ? null : Math.min(1, (now - t) / EXPLOSION_FLASH_MS);
  }
  denyProgress(idx: number, now: number): number | null {
    const t = this.denyAt.get(idx);
    return t === undefined ? null : Math.min(1, (now - t) / 380);
  }

  drawOverlay(ctx: CanvasRenderingContext2D, toScreen: (x: number, y: number) => { x: number; y: number }, cell: number, now: number) {
    for (const r of this.rings) {
      const t = (now - r.start) / r.dur;
      if (t < 0) continue;
      const p = toScreen(r.x, r.y);
      const e = easeOut(t);
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width * (1 - t * 0.5);
      ctx.beginPath();
      ctx.arc(p.x, p.y, (r.from + (r.to - r.from) * e) * cell, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const q of this.particles) {
      const p = toScreen(q.x, q.y);
      ctx.globalAlpha = Math.min(1, q.life / q.max + 0.15);
      ctx.fillStyle = q.color;
      const sz = Math.max(1.5, q.size * cell);
      ctx.fillRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
    }
    ctx.globalAlpha = 1;
    const font = Math.round(Math.max(12, Math.min(22, cell * 0.62)));
    ctx.font = `800 ${font}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      const k = (now - t.start) / t.dur;
      if (k < 0) continue;
      const p = toScreen(t.x, t.y);
      const y = p.y - cell * 0.4 - easeOut(k) * Math.max(18, cell * 0.9);
      ctx.globalAlpha = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(8,10,14,0.85)';
      ctx.strokeText(t.text, p.x, y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, p.x, y);
    }
    ctx.globalAlpha = 1;
  }
}

// ------------------------------------------------------------------ 主渲染器

export interface BoardSceneInput {
  readonly cols: number;
  readonly rows: number;
  readonly cells: readonly MegaMinesweeperCellView[];
  readonly colorOf: (playerId: string) => number;
  /** 结算阶段公开的全部雷位。 */
  readonly revealedMines: ReadonlySet<number>;
  readonly cursors: ReadonlyMap<string, CursorMark>;
  readonly recommendedStart: { readonly row: number; readonly col: number } | null;
  readonly myColorIndex: number;
  readonly hoverIdx: number | null;
  /** 按住数字格时高亮其 3×3。 */
  readonly pressedIdx: number | null;
  readonly stunned: boolean;
  /** 手机长按插旗的进度环（屏幕坐标）。 */
  readonly longPress: { readonly x: number; readonly y: number; readonly progress: number } | null;
}

interface ShownCursor {
  x: number;
  y: number;
}

const CURSOR_IDLE_MS = 8_000;

export class MinesweeperRenderer {
  readonly fx: BoardEffects;
  private readonly sprites = new CellSprites();
  private readonly shownCursors = new Map<string, ShownCursor>();
  private cursorsMoving = false;

  constructor(myPlayerId: () => string) {
    this.fx = new BoardEffects(myPlayerId);
  }

  /** 是否还有动画在进行（光标滑动、特效、眩晕呼吸、长按进度）。 */
  animating(scene: Pick<BoardSceneInput, 'stunned' | 'longPress' | 'recommendedStart'>): boolean {
    return this.fx.active || this.cursorsMoving || scene.stunned || scene.longPress !== null || scene.recommendedStart !== null;
  }

  resetCursors() {
    this.shownCursors.clear();
  }

  draw(ctx: CanvasRenderingContext2D, surface: CanvasSurface, cam: Camera, scene: BoardSceneInput, now: number, dt: number) {
    const { w, h, dpr } = surface;
    this.fx.update(now, dt);
    const cell = cellPx(cam);
    const shake = this.fx.shakeOffset(now);
    const ox = -cam.x * cell + shake.x;
    const oy = -cam.y * cell + shake.y;
    const toScreen = (x: number, y: number) => ({ x: ox + x * cell, y: oy + y * cell });

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const bg = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.75);
    bg.addColorStop(0, '#121821');
    bg.addColorStop(1, '#07090d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 雷盘底板与金色描边
    const bw = scene.cols * cell;
    const bh = scene.rows * cell;
    ctx.fillStyle = BOARD_BG;
    ctx.fillRect(ox, oy, bw, bh);
    ctx.strokeStyle = 'rgba(208,173,102,0.38)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ox - 1.5, oy - 1.5, bw + 3, bh + 3);

    if (scene.cells.length === 0) return;
    this.sprites.ensure(cell * dpr);
    const hidden = this.sprites.hiddenTile();
    const mineGlyph = this.sprites.mineGlyph();

    const c0 = Math.max(0, Math.floor(cam.x - shake.x / cell) - 1);
    const r0 = Math.max(0, Math.floor(cam.y - shake.y / cell) - 1);
    const c1 = Math.min(scene.cols - 1, Math.ceil(cam.x + w / cell) + 1);
    const r1 = Math.min(scene.rows - 1, Math.ceil(cam.y + h / cell) + 1);
    const pressed = scene.pressedIdx;
    const pressRow = pressed === null ? -9 : Math.floor(pressed / scene.cols);
    const pressCol = pressed === null ? -9 : pressed % scene.cols;

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const idx = r * scene.cols + c;
        const v = scene.cells[idx];
        if (!v) continue;
        let x = ox + c * cell;
        const y = oy + r * cell;
        const wrong = this.fx.wrongProgress(idx, now);
        if (wrong !== null) x += Math.sin(wrong * Math.PI * 7) * (1 - wrong) * cell * 0.16;

        if (v.s === 'H' || (v.s === 'R' && this.fx.revealPending(idx, now))) {
          if (hidden) ctx.drawImage(hidden, x, y, cell, cell);
          const inPress = pressed !== null && Math.abs(r - pressRow) <= 1 && Math.abs(c - pressCol) <= 1 && idx !== pressed;
          if (inPress) {
            ctx.fillStyle = 'rgba(255,255,255,0.12)';
            ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
          }
          if (scene.revealedMines.has(idx) && mineGlyph) {
            ctx.globalAlpha = 0.92;
            ctx.drawImage(mineGlyph, x, y, cell, cell);
            ctx.globalAlpha = 1;
          }
        } else if (v.s === 'R') {
          ctx.fillStyle = '#161b22';
          ctx.fillRect(x, y, cell, cell);
          ctx.fillStyle = tintOf(scene.colorOf(v.o)).soft;
          ctx.fillRect(x, y, cell, cell);
          if (cell >= 8) {
            ctx.strokeStyle = 'rgba(255,255,255,0.035)';
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
          }
          if (v.n > 0) {
            const g = this.sprites.numberGlyph(v.n);
            if (g) ctx.drawImage(g, x, y, cell, cell);
          }
          const k = this.fx.revealProgress(idx, now);
          if (k !== null) {
            ctx.fillStyle = `rgba(255,255,255,${(0.38 * (1 - k)).toFixed(3)})`;
            const inset = (1 - easeOut(k)) * cell * 0.18;
            ctx.fillRect(x + inset, y + inset, cell - inset * 2, cell - inset * 2);
          }
        } else if (v.s === 'F') {
          if (hidden) ctx.drawImage(hidden, x, y, cell, cell);
          const flag = this.sprites.flagGlyph(scene.colorOf(v.o));
          const k = this.fx.flagProgress(idx, now);
          if (k === null) ctx.drawImage(flag, x, y, cell, cell);
          else {
            const s = 1.8 - 0.8 * easeOutBack(k);
            ctx.globalAlpha = Math.min(1, k * 2.5);
            ctx.drawImage(flag, x + (cell - cell * s) / 2, y + (cell - cell * s) / 2, cell * s, cell * s);
            ctx.globalAlpha = 1;
          }
        } else {
          // 已引爆地雷：暗红底 + 地雷 + 踩雷者色环
          const k = this.fx.explosionProgress(idx, now);
          const grad = ctx.createRadialGradient(x + cell / 2, y + cell / 2, 0, x + cell / 2, y + cell / 2, cell * 0.75);
          grad.addColorStop(0, k !== null && k < 1 ? '#ffd4a8' : '#a3261b');
          grad.addColorStop(1, '#3d0d0a');
          ctx.fillStyle = grad;
          ctx.fillRect(x, y, cell, cell);
          if (mineGlyph) ctx.drawImage(mineGlyph, x, y, cell, cell);
          if (cell >= 12) {
            ctx.strokeStyle = tintOf(scene.colorOf(v.o)).color;
            ctx.lineWidth = Math.max(1, cell * 0.07);
            ctx.strokeRect(x + ctx.lineWidth / 2, y + ctx.lineWidth / 2, cell - ctx.lineWidth, cell - ctx.lineWidth);
          }
        }

        if (wrong !== null) {
          // 误标：红色叉号闪现后淡出（服务端不会留下假旗）
          ctx.globalAlpha = 1 - wrong;
          ctx.strokeStyle = '#f87171';
          ctx.lineWidth = Math.max(1.5, cell * 0.1);
          ctx.lineCap = 'round';
          const m = cell * 0.28;
          ctx.beginPath();
          ctx.moveTo(x + m, y + m);
          ctx.lineTo(x + cell - m, y + cell - m);
          ctx.moveTo(x + cell - m, y + m);
          ctx.lineTo(x + m, y + cell - m);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        const deny = this.fx.denyProgress(idx, now);
        if (deny !== null) {
          ctx.strokeStyle = `rgba(248,113,113,${(0.85 * (1 - deny)).toFixed(3)})`;
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 1, y + 1, cell - 2, cell - 2);
        }
      }
    }

    // 竞速赛推荐开局点：金色呼吸环
    if (scene.recommendedStart) {
      const { row, col } = scene.recommendedStart;
      const v = scene.cells[row * scene.cols + col];
      if (v && v.s === 'H') {
        const p = toScreen(col + 0.5, row + 0.5);
        const pulse = 0.5 + 0.5 * Math.sin(now / 260);
        ctx.strokeStyle = GOLD;
        ctx.globalAlpha = 0.55 + 0.45 * pulse;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, cell * (0.55 + 0.12 * pulse), 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    // 悬停格
    if (scene.hoverIdx !== null) {
      const hr = Math.floor(scene.hoverIdx / scene.cols);
      const hc = scene.hoverIdx % scene.cols;
      const p = toScreen(hc, hr);
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fillRect(p.x, p.y, cell, cell);
      ctx.strokeStyle = tintOf(scene.myColorIndex).color;
      ctx.lineWidth = 2;
      ctx.strokeRect(p.x + 1, p.y + 1, cell - 2, cell - 2);
    }

    this.drawCursors(ctx, scene, toScreen, cell, now, dt);
    this.fx.drawOverlay(ctx, toScreen, cell, now);

    if (scene.stunned) {
      const pulse = 0.5 + 0.5 * Math.sin(now / 180);
      const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.72);
      vg.addColorStop(0, 'rgba(120,10,10,0)');
      vg.addColorStop(1, `rgba(150,20,16,${(0.38 + 0.18 * pulse).toFixed(3)})`);
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, w, h);
    }

    if (scene.longPress) {
      const { x, y, progress } = scene.longPress;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(8,10,14,0.6)';
      ctx.beginPath();
      ctx.arc(x, y, 30, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = GOLD;
      ctx.beginPath();
      ctx.arc(x, y, 30, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
      ctx.stroke();
    }
  }

  private drawCursors(
    ctx: CanvasRenderingContext2D,
    scene: BoardSceneInput,
    toScreen: (x: number, y: number) => { x: number; y: number },
    cell: number,
    now: number,
    dt: number,
  ) {
    let moving = false;
    const k = 1 - Math.exp(-dt / 60);
    for (const id of [...this.shownCursors.keys()]) if (!scene.cursors.has(id)) this.shownCursors.delete(id);
    const labelFont = Math.round(Math.max(10, Math.min(13, cell * 0.45)));
    ctx.font = `700 ${labelFont}px system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const c of scene.cursors.values()) {
      let shown = this.shownCursors.get(c.playerId);
      if (!shown) {
        shown = { x: c.col, y: c.row };
        this.shownCursors.set(c.playerId, shown);
      }
      shown.x += (c.col - shown.x) * k;
      shown.y += (c.row - shown.y) * k;
      if (Math.abs(c.col - shown.x) > 0.01 || Math.abs(c.row - shown.y) > 0.01) moving = true;
      else {
        shown.x = c.col;
        shown.y = c.row;
      }
      const idle = now - c.receivedAt;
      const alpha = idle < CURSOR_IDLE_MS ? 1 : Math.max(0.35, 1 - (idle - CURSOR_IDLE_MS) / 3000);
      const color = tintOf(c.colorIndex).color;
      const p = toScreen(shown.x, shown.y);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, cell * 0.09);
      roundRectPath(ctx, p.x + 1, p.y + 1, cell - 2, cell - 2, cell * 0.18);
      ctx.stroke();
      // 指针箭头
      const ax = p.x + cell * 0.78;
      const ay = p.y + cell * 0.78;
      const a = Math.max(8, cell * 0.42);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax + a * 0.28, ay + a);
      ctx.lineTo(ax + a * 0.45, ay + a * 0.6);
      ctx.lineTo(ax + a * 0.85, ay + a * 0.55);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(8,10,14,0.85)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // 昵称胶囊
      const name = c.nickname || initialOf(c.nickname);
      const text = name.length > 6 ? `${name.slice(0, 6)}…` : name;
      const tw = ctx.measureText(text).width;
      const lh = labelFont + 6;
      const lx = ax + a * 0.5;
      const ly = ay + a + 2;
      ctx.fillStyle = color;
      roundRectPath(ctx, lx, ly, tw + 10, lh, lh / 2);
      ctx.fill();
      ctx.fillStyle = '#0b0d10';
      ctx.fillText(text, lx + 5, ly + lh / 2 + 0.5);
    }
    ctx.globalAlpha = 1;
    this.cursorsMoving = moving;
  }
}

